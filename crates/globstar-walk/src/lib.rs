#![doc = include_str!("../README.md")]

mod entry;
mod error;
mod options;

pub use entry::DirEntry;
pub use error::WalkError;
pub use options::WalkOptions;

use std::collections::{HashMap, HashSet};
use std::ffi::{OsStr, OsString};
use std::fs;
use std::io;
use std::path;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use globstar::error::MAX_PATTERN_LEN;
use globstar::{CompileOptions, DirMatch, Glob, GlobError};

#[derive(Debug)]
pub struct Walk {
    rules: Option<Rules>,
    cwd: PathBuf,
    seeded: bool,
    stack: Vec<Frame>,
    reading: Option<Reading>,
    seed_results: Vec<Result<DirEntry, WalkError>>,
    rel: Vec<u8>,
}

#[derive(Debug)]
struct Reading {
    frame: Frame,
    entries: fs::ReadDir,
    first_child: usize,
}

#[derive(Debug, Clone)]
struct Frame {
    absolute: PathBuf,
    relative: Vec<u8>,
    depth: usize,
    links: Links,
}

#[derive(Debug, Clone, Default)]
struct Links(Option<Arc<LinkNode>>);

#[derive(Debug)]
struct LinkNode {
    link: Link,
    up: Links,
}

#[derive(Debug)]
struct Link {
    #[cfg(unix)]
    id: (u64, u64),
    #[cfg(unix)]
    path: PathBuf,
    #[cfg(not(unix))]
    canonical: PathBuf,
}

#[derive(Debug)]
struct Rules {
    matcher: Glob,
    named: Option<Glob>,
    ignore: Option<Glob>,
    rel_start: usize,
    follow_symlinks: bool,
    case_insensitive: bool,
}

struct Listed<'a> {
    name: &'a OsStr,
    file_type: fs::FileType,
    #[cfg(windows)]
    metadata: fs::Metadata,
}

type Listings = HashMap<PathBuf, Option<HashSet<OsString>>>;

impl Walk {
    pub fn new(pattern: &str, opts: impl Into<WalkOptions>) -> Result<Self, WalkError> {
        Self::from_patterns([pattern], opts)
    }

    pub fn from_patterns<I, S>(patterns: I, opts: impl Into<WalkOptions>) -> Result<Self, WalkError>
    where
        I: IntoIterator<Item = S>,
        S: AsRef<str>,
    {
        let opts = opts.into();
        let compile_opts = CompileOptions::default()
            .dot(opts.dot)
            .case_insensitive(opts.case_insensitive);

        let mut positives: Vec<(String, String)> = Vec::new();
        let mut negatives: Vec<(String, String)> = Vec::new();
        for pattern in patterns {
            let raw = pattern.as_ref();
            check_length(raw, raw)?;
            let bangs = raw.bytes().take_while(|&b| b == b'!').count();
            let Some(body) = normalize_pattern(raw, bangs)? else {
                continue;
            };
            check_length(raw, &body)?;
            let entry = (raw.to_string(), body);
            if bangs & 1 == 1 {
                negatives.push(entry);
            } else {
                positives.push(entry);
            }
        }

        for raw in &opts.ignore {
            check_length(raw, raw)?;
            if raw.starts_with('!') {
                return Err(refused(raw, "ignore entries cannot start with `!`"));
            }
            let Some(body) = normalize_pattern(raw, 0)? else {
                continue;
            };
            check_length(raw, &body)?;
            negatives.push((raw.clone(), body));
        }

        let matcher = compile_union(&positives, compile_opts)?;
        let ignore = compile_union(&negatives, compile_opts.dot(true))?;
        let named = if opts.follow_symlinks {
            None
        } else {
            let mut paths = Vec::new();
            for (raw, body) in &positives {
                let Ok(glob) = Glob::new_with(body, compile_opts) else {
                    continue;
                };
                for prefix in glob.static_prefixes() {
                    let Ok(prefix) = String::from_utf8(prefix) else {
                        continue;
                    };
                    // `a/b/*` goes on below `a/b`, and `a/b` below `a`.
                    let folder = if glob.match_dir(prefix.as_bytes()).may_match_below() {
                        prefix.as_str()
                    } else {
                        prefix.rsplit_once('/').map_or("", |(folder, _)| folder)
                    };
                    let mut literal = String::with_capacity(folder.len());
                    for (i, c) in folder.char_indices() {
                        if matches!(c, '*' | '?' | '\\' | '[' | '{') || (c == '!' && i == 0) {
                            literal.push('\\');
                        }
                        literal.push(c);
                    }
                    if !literal.is_empty() {
                        paths.push((raw.clone(), literal));
                    }
                }
            }
            compile_union(&paths, compile_opts)?
        };

        let given: &Path = if opts.cwd.as_os_str().is_empty() {
            Path::new(".")
        } else {
            &opts.cwd
        };
        let cwd = path::absolute(given)
            .map(|p| {
                let mut out = PathBuf::new();
                for comp in p.components() {
                    match comp {
                        path::Component::CurDir => {}
                        path::Component::ParentDir => {
                            out.pop();
                        }
                        comp => out.push(comp),
                    }
                }
                out
            })
            .map_err(|source| WalkError::Io {
                path: opts.cwd.clone(),
                source,
            })?;
        let bytes = cwd.as_os_str().as_encoded_bytes();
        let rel_start =
            bytes.len() + usize::from(!bytes.last().is_some_and(|&b| path::is_separator(b.into())));

        let rules = matcher.map(|matcher| Rules {
            matcher,
            named,
            ignore,
            rel_start,
            follow_symlinks: opts.follow_symlinks,
            case_insensitive: opts.case_insensitive,
        });
        Ok(Self {
            rules,
            cwd,
            seeded: false,
            stack: Vec::new(),
            reading: None,
            seed_results: Vec::new(),
            rel: Vec::new(),
        })
    }

    pub fn cwd(&self) -> &Path {
        &self.cwd
    }

    fn init_from_prefixes(&mut self) {
        let cwd_error = match fs::metadata(&self.cwd) {
            Ok(meta) if meta.is_dir() => None,
            Ok(_) => Some(io::Error::new(
                io::ErrorKind::NotADirectory,
                "cwd is not a directory",
            )),
            Err(err) => Some(err),
        };
        if let Some(source) = cwd_error {
            self.seed_results.push(Err(WalkError::Io {
                path: self.cwd.clone(),
                source,
            }));
            return;
        }
        let Some(rules) = &self.rules else {
            return;
        };
        let mut listings = Listings::new();
        let mut trail: Vec<(PathBuf, Option<Frame>)> = Vec::new();
        // A spelling opens one name, and a folding matcher takes them all,
        // so a folding walk lists every name from `cwd` (WALKER_SPEC §7.3).
        let prefixes = if rules.case_insensitive {
            vec![Vec::new()]
        } else {
            rules.matcher.static_prefixes()
        };
        for prefix in prefixes {
            let mut frame = Frame {
                absolute: self.cwd.clone(),
                relative: Vec::new(),
                depth: 0,
                links: Links::default(),
            };
            if prefix.is_empty() {
                self.stack.push(frame);
                continue;
            }
            let Ok(text) = std::str::from_utf8(&prefix) else {
                continue;
            };
            let parts: Vec<&str> = text.split('/').collect();
            if parts
                .iter()
                .any(|&seg| seg.is_empty() || seg == ".." || seg == ".")
            {
                continue;
            }
            for (i, name) in parts.iter().enumerate() {
                let last = i + 1 == parts.len();
                let path = join(&frame.absolute, name.as_ref());
                if !last {
                    if trail.get(i).is_some_and(|(at, _)| *at == path) {
                        match &trail[i].1 {
                            Some(known) => frame = known.clone(),
                            None => break,
                        }
                        continue;
                    }
                    trail.truncate(i);
                    trail.push((path.clone(), None));
                }
                let opens_another = !name.is_ascii()
                    || (cfg!(windows) && {
                        let seg = name.as_bytes();
                        let stem = seg.split(|&b| b == b'.').next().unwrap_or(seg);
                        matches!(seg.last(), Some(b'.' | b' '))
                            || seg.contains(&b':')
                            || seg.contains(&b'~')
                            || matches!(
                                stem.trim_ascii_end().to_ascii_uppercase().as_slice(),
                                b"CON"
                                    | b"PRN"
                                    | b"AUX"
                                    | b"NUL"
                                    | [b'C', b'O', b'M', b'0'..=b'9']
                                    | [b'L', b'P', b'T', b'0'..=b'9']
                            )
                    });
                if opens_another && !listed(&mut listings, &frame.absolute, name) {
                    break;
                }
                let meta = match fs::symlink_metadata(&path) {
                    Ok(m) => m,
                    Err(e) if nothing_there(&e, &mut listings, &frame.absolute, name) => break,
                    Err(source) => {
                        self.seed_results.push(Err(WalkError::Io { path, source }));
                        break;
                    }
                };
                let listed = Listed {
                    name: name.as_ref(),
                    file_type: meta.file_type(),
                    #[cfg(windows)]
                    metadata: meta,
                };
                let mut below = Vec::new();
                let item = match rules.judge(&frame, listed, &mut self.rel, &mut below) {
                    Ok(item) => item,
                    Err(error) => {
                        self.seed_results.push(Err(error));
                        break;
                    }
                };
                if last {
                    self.seed_results.extend(item.map(Ok));
                    self.stack.extend(below);
                    break;
                }
                match below.pop() {
                    Some(child) => {
                        trail[i].1 = Some(child.clone());
                        frame = child;
                    }
                    None => break,
                }
            }
        }
        self.seed_results.reverse();
        self.stack.reverse();
    }

    fn read_next(&mut self) -> Option<Result<DirEntry, WalkError>> {
        let reading = self.reading.as_mut()?;
        let rules = self.rules.as_ref()?;
        for entry in reading.entries.by_ref() {
            if let Some(item) = rules
                .visit(entry, &reading.frame, &mut self.rel, &mut self.stack)
                .transpose()
            {
                return Some(item);
            }
        }
        let done = self.reading.take()?;
        self.stack[done.first_child..].reverse();
        None
    }
}

impl Rules {
    fn visit(
        &self,
        entry: io::Result<fs::DirEntry>,
        frame: &Frame,
        rel: &mut Vec<u8>,
        children: &mut Vec<Frame>,
    ) -> Result<Option<DirEntry>, WalkError> {
        let fail = |source| WalkError::Io {
            path: frame.absolute.clone(),
            source,
        };
        let entry = entry.map_err(fail)?;
        let name = entry.file_name();
        let file_type = match entry.file_type() {
            Ok(t) => t,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(source) => return Err(fail(source)),
        };
        let listed = Listed {
            name: &name,
            file_type,
            #[cfg(windows)]
            metadata: entry.metadata().map_err(fail)?,
        };
        self.judge(frame, listed, rel, children)
    }

    /// `ignore` leaves out the file at `rel`.
    fn ignores(&self, rel: &[u8]) -> bool {
        self.ignore.as_ref().is_some_and(|ig| ig.is_match(rel))
    }

    /// `ignore` leaves out everything below the folder at `rel`.
    fn ignores_below(&self, rel: &[u8]) -> bool {
        self.ignore
            .as_ref()
            .is_some_and(|ig| ig.match_dir(rel).matches_all_below())
    }

    fn judge(
        &self,
        frame: &Frame,
        listed: Listed,
        rel: &mut Vec<u8>,
        children: &mut Vec<Frame>,
    ) -> Result<Option<DirEntry>, WalkError> {
        let Listed {
            name, file_type, ..
        } = listed;
        // A name that is not UTF-8 is skipped.
        let Some(text) = name.to_str() else {
            return Ok(None);
        };
        rel.clear();
        rel.extend_from_slice(&frame.relative);
        if !frame.relative.is_empty() {
            rel.push(b'/');
        }
        rel.extend_from_slice(text.as_bytes());

        // Without `follow_symlinks` a link is returned as itself. One on a
        // named path, a folder that a pattern goes on below or one on the
        // way to it, is entered as well.
        let target = if file_type.is_symlink()
            && (self.follow_symlinks
                || (self
                    .named
                    .as_ref()
                    .is_some_and(|n| n.match_dir(rel) != DirMatch::Pruned)
                    && !self.ignores_below(rel)))
        {
            if (!self.matcher.is_match(rel) || self.ignores(rel))
                && (!self.matcher.match_dir(rel).may_match_below() || self.ignores_below(rel))
            {
                return Ok(None);
            }
            match fs::metadata(join(&frame.absolute, name)) {
                Ok(meta) => Some(meta).filter(|m| self.follow_symlinks || m.is_dir()),
                Err(e) if leads_nowhere(&e) => {
                    if self.follow_symlinks {
                        return Ok(None);
                    }
                    None
                }
                Err(source) => {
                    return Err(WalkError::Io {
                        path: join(&frame.absolute, name),
                        source,
                    });
                }
            }
        } else {
            None
        };
        let typed = target.as_ref().map_or(file_type, fs::Metadata::file_type);
        if !typed.is_dir() && !typed.is_file() && !typed.is_symlink() {
            return Ok(None);
        }
        let depth = frame.depth + 1;
        let shown = if self.follow_symlinks {
            typed
        } else {
            file_type
        };
        let found =
            (!shown.is_dir() && self.matcher.is_match(rel) && !self.ignores(rel)).then(|| {
                DirEntry {
                    path: join(&frame.absolute, name),
                    rel_start: self.rel_start,
                    file_type: shown,
                    depth,
                    #[cfg(windows)]
                    metadata: listed.metadata,
                }
            });
        if !typed.is_dir()
            || self.ignores_below(rel)
            || !self.matcher.match_dir(rel).may_match_below()
        {
            return Ok(found);
        }
        let path = join(&frame.absolute, name);
        let mut links = frame.links.clone();
        #[cfg(unix)]
        if let Some(target) = &target {
            use std::os::unix::fs::MetadataExt;
            let id = (target.dev(), target.ino());
            let mut same = frame.links.iter().filter(|l| l.id == id).peekable();
            if same.peek().is_some() {
                let Ok(here) = fs::canonicalize(&path) else {
                    return Ok(found);
                };
                if same.any(|l| fs::canonicalize(&l.path).is_ok_and(|p| p == here)) {
                    return Ok(found);
                }
            }
            links.push(Link {
                id,
                path: path.clone(),
            });
        }
        #[cfg(not(unix))]
        if target.is_some() {
            let Ok(canonical) = fs::canonicalize(&path) else {
                return Ok(found);
            };
            if frame.links.iter().any(|l| l.canonical == canonical) {
                return Ok(found);
            }
            links.push(Link { canonical });
        }
        children.push(Frame {
            absolute: path,
            relative: rel.clone(),
            depth,
            links,
        });
        Ok(found)
    }
}

impl Links {
    fn iter(&self) -> impl Iterator<Item = &Link> {
        std::iter::successors(self.0.as_deref(), |node| node.up.0.as_deref()).map(|node| &node.link)
    }

    fn push(&mut self, link: Link) {
        let up = Links(self.0.take());
        self.0 = Some(Arc::new(LinkNode { link, up }));
    }
}

impl Iterator for Walk {
    type Item = Result<DirEntry, WalkError>;

    fn next(&mut self) -> Option<Self::Item> {
        if !self.seeded {
            self.seeded = true;
            self.init_from_prefixes();
        }
        if let Some(item) = self.seed_results.pop() {
            return Some(item);
        }
        loop {
            if let Some(item) = self.read_next() {
                return Some(item);
            }
            let frame = self.stack.pop()?;
            match fs::read_dir(&frame.absolute) {
                Ok(entries) => {
                    self.reading = Some(Reading {
                        frame,
                        entries,
                        first_child: self.stack.len(),
                    });
                }
                Err(source) => {
                    if !matches!(
                        source.kind(),
                        io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
                    ) {
                        return Some(Err(WalkError::Io {
                            path: frame.absolute,
                            source,
                        }));
                    }
                }
            }
        }
    }
}

impl std::iter::FusedIterator for Walk {}

fn normalize_pattern(raw: &str, bangs: usize) -> Result<Option<String>, WalkError> {
    let rest = &raw[bangs..];
    if rest.starts_with('/') {
        return Err(refused(raw, "cannot start with `/`"));
    }
    let mut out = String::with_capacity(rest.len() + 2);
    for seg in rest.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                let start = out.rfind('/').map_or(0, |i| i + 1);
                let name = &out[start..];
                if name.is_empty() {
                    return Err(refused(raw, "cannot go above `cwd`"));
                }
                if name.contains(['*', '?', '[', ']', '{', '}', ',', '\\']) {
                    return Err(refused(raw, "`..` must follow a name without wildcards"));
                }
                out.truncate(start.saturating_sub(1));
            }
            _ => {
                if !out.is_empty() {
                    out.push('/');
                }
                out.push_str(seg);
            }
        }
    }
    // A folder stands for every file below it.
    let folder = rest.ends_with('/');
    if out.is_empty() {
        return Ok(if rest.is_empty() {
            Some(String::new())
        } else {
            folder.then(|| "**".to_string())
        });
    }
    if out.starts_with('!') {
        out.insert(0, '\\');
    }
    if folder {
        out.push_str("/**");
    }
    Ok(Some(out))
}

fn refused(raw: &str, reason: &str) -> WalkError {
    WalkError::InvalidPattern {
        pattern: raw.to_string(),
        reason: reason.to_string(),
        source: None,
    }
}

/// `text` is `raw` as written or as read, and an error names `raw`
/// (WALKER_SPEC §9.2).
fn check_length(raw: &str, text: &str) -> Result<(), WalkError> {
    if text.len() <= MAX_PATTERN_LEN {
        return Ok(());
    }
    let source = GlobError::TooLong {
        len: text.len(),
        max: MAX_PATTERN_LEN,
    };
    let head: String = raw.chars().take(64).collect();
    Err(WalkError::InvalidPattern {
        pattern: format!("{head}…"),
        reason: source.to_string(),
        source: Some(source),
    })
}

fn compile_union(
    patterns: &[(String, String)],
    opts: CompileOptions,
) -> Result<Option<Glob>, WalkError> {
    if patterns.is_empty() {
        return Ok(None);
    }
    Glob::union_with(patterns.iter().map(|(_, body)| body), opts)
        .map(Some)
        .map_err(|e| {
            let (index, source) = match e {
                GlobError::InMember { index, error } => (index, *error),
                e => (0, e),
            };
            let (raw, body) = &patterns[index];
            let reason = if raw == body {
                source.to_string()
            } else {
                format!("{source} (read as '{body}')")
            };
            WalkError::InvalidPattern {
                pattern: raw.clone(),
                reason,
                source: Some(source),
            }
        })
}

fn nothing_there(err: &io::Error, seen: &mut Listings, dir: &Path, name: &str) -> bool {
    leads_nowhere(err) || err.kind() == io::ErrorKind::InvalidFilename && !listed(seen, dir, name)
}

fn leads_nowhere(err: &io::Error) -> bool {
    let kind = err.kind();
    matches!(
        kind,
        io::ErrorKind::NotFound | io::ErrorKind::NotADirectory | io::ErrorKind::InvalidInput
    )
    // `ErrorKind::FilesystemLoop` cannot be named on stable Rust yet.
    || format!("{kind:?}") == "FilesystemLoop"
    // Windows reports a name that cannot exist as ERROR_INVALID_NAME or
    // ERROR_BAD_PATHNAME, which std calls InvalidFilename, as it does a name
    // too long, and libuv calls ENOENT (WALKER_SPEC §5.3).
    || cfg!(windows) && matches!(err.raw_os_error(), Some(123 | 161))
}

fn join(dir: &Path, name: &OsStr) -> PathBuf {
    let mut path = PathBuf::with_capacity(dir.as_os_str().len() + 1 + name.len());
    path.push(dir);
    path.push(name);
    path
}

fn listed(seen: &mut Listings, dir: &Path, name: &str) -> bool {
    if !seen.contains_key(dir) {
        let names = fs::read_dir(dir).ok();
        let names = names.map(|entries| entries.flatten().map(|e| e.file_name()).collect());
        seen.insert(dir.to_owned(), names);
    }
    let names = seen[dir].as_ref();
    names.is_none_or(|names| names.contains(OsStr::new(name)))
}
