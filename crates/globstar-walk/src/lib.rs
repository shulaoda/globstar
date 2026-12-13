//! A filesystem walker on [`globstar`]: the paths under a base folder
//! that match a glob, or a union of globs. It starts at each pattern's
//! literal head and skips every folder `match_dir` rules out, so
//! `src/**/*.ts` never reads the top-level tree.
//!
//! ```no_run
//! use globstar_walk::Walk;
//!
//! for entry in Walk::new("**/*.rs", ".")? {
//!     match entry {
//!         Ok(entry) => println!("{}", entry.relative()),
//!         Err(e) => eprintln!("walker error: {e}"),
//!     }
//! }
//! # Ok::<(), globstar_walk::WalkError>(())
//! ```
//!
//! # What is yielded
//!
//! The files and the folders that match, depth first, a folder's files
//! before its subfolders, each folder in `read_dir` order. FIFOs,
//! sockets, devices and names that are not UTF-8 never are. Patterns are
//! anchored at `base`: write `**/node_modules/` for any depth. A pattern
//! or ignore entry that ends in `/` matches folders only, by its written
//! end: `{src,dist}/` yields both folders, `{src/,dist/}` nothing.
//!
//! # Symlinks
//!
//! Followed by default. A link to a folder already reached through a
//! link on the way down is not descended, but a folder that links reach
//! by several routes is read once per route, so links can multiply the
//! work (fifteen folders, each holding two links to the next, give `**/f`
//! 32,767 paths). Walk a tree that others control with
//! `follow_links: false`: a link is yielded as itself and never
//! descended, except on a path a pattern spells out (`dist` in
//! `dist/**`).
//!
//! # Seeds
//!
//! A pattern's literal head is reached part by part, as written. A part
//! whose spelling could open another entry (a non-ASCII name; on Windows
//! a device name, a trailing `.` or space, a `:` or a `~`) counts only
//! when its folder lists it as written, as a walk from `base` would.

#![forbid(unsafe_code)]
#![warn(missing_docs)]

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
use globstar::{CompileOptions, Glob, GlobError};

/// An iterator over the entries under a base folder that match one or
/// more glob patterns.
#[derive(Debug)]
pub struct Walk {
    rules: Option<Rules>,
    base: PathBuf,
    // Seeded on the first `next()`, so the seeds see the tree the walk does.
    seeded: bool,
    stack: Vec<Frame>,
    reading: Option<Reading>,
    ready: Vec<Result<DirEntry, WalkError>>,
    rel: Vec<u8>,
}

#[derive(Debug)]
struct Reading {
    frame: Frame,
    entries: fs::ReadDir,
    // Where the folder's children start on the stack: turned once it is
    // read, so the first child is read first.
    mark: usize,
}

#[derive(Debug, Clone)]
struct Frame {
    absolute: PathBuf,
    relative: Vec<u8>,
    depth: usize,
    links: Links,
}

// Shared with the parent frame, so each link is held once.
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
    ignore: Option<Glob>,
    // The patterns that end in `/`, asked with the folder's `/`.
    dirs: Option<Glob>,
    follow_links: bool,
    // The paths the patterns spell out: a link there is read through
    // without `follow_links` too (WALKER_SPEC §10).
    named: Option<Glob>,
    // Every yielded path is `base`, one separator and the relative path:
    // `DirEntry::relative` slices from here.
    skip: usize,
}

struct Listed<'a> {
    name: &'a OsStr,
    file_type: fs::FileType,
    #[cfg(windows)]
    metadata: fs::Metadata,
}

impl Walk {
    /// A walker for one pattern.
    pub fn new(pattern: &str, opts: impl Into<WalkOptions>) -> Result<Self, WalkError> {
        Self::from_patterns([pattern], opts)
    }

    /// A walker for the union of `patterns`; an empty list yields
    /// nothing but a bad base's `Io` error.
    ///
    /// A leading `/` is stripped, never read as an absolute path, so a
    /// caller that forwards user input cannot be led out of `base`. A
    /// pattern with an odd count of leading `!` goes to the ignore set
    /// (`!!x` is `x`); a name that starts with `!` is written `\!foo`.
    pub fn from_patterns<I, S>(patterns: I, opts: impl Into<WalkOptions>) -> Result<Self, WalkError>
    where
        I: IntoIterator<Item = S>,
        S: AsRef<str>,
    {
        let opts = opts.into();
        let compile_opts = CompileOptions::default()
            .dot(opts.dot)
            .case_insensitive(opts.case_insensitive);

        // (written, normalized): an error names the pattern as written.
        let mut positives: Vec<(String, String)> = Vec::new();
        let mut negatives: Vec<(String, String)> = Vec::new();
        for pattern in patterns {
            let raw = pattern.as_ref();
            check_length(raw)?;
            let Some((bangs, body)) = split_bangs(raw) else {
                continue;
            };
            let entry = (raw.to_string(), body);
            if bangs & 1 == 1 {
                negatives.push(entry);
            } else {
                positives.push(entry);
            }
        }

        let matcher = compile_union(&positives, compile_opts)?;
        let dirs = compile_union(&folders_only(&positives), compile_opts)?;
        let mut ignore_patterns: Vec<(String, String)> = Vec::new();
        for raw in &opts.ignore {
            check_length(raw)?;
            let Some(body) = normalize_pattern(raw) else {
                continue;
            };
            if body.starts_with('!') {
                return Err(WalkError::InvalidPattern {
                    pattern: raw.clone(),
                    reason: "an ignore entry cannot start with `!` (it would ignore \
                             everything else); list what to ignore, and write `\\!` \
                             for a name that starts with `!`"
                        .to_string(),
                    source: None,
                });
            }
            ignore_patterns.push((raw.clone(), body));
        }
        ignore_patterns.extend(negatives);
        let ignore = compile_union(&ignore_patterns, compile_opts)?;
        let given: &Path = if opts.base.as_os_str().is_empty() {
            Path::new(".")
        } else {
            &opts.base
        };
        let base = path::absolute(given)
            .map(|p| lexical(&p))
            .map_err(|source| WalkError::Io {
                path: opts.base.clone(),
                source,
            })?;
        let named = if opts.follow_links {
            None
        } else {
            compile_union(&named_paths(&positives, compile_opts), compile_opts)?
        };
        let bytes = base.as_os_str().as_encoded_bytes();
        let skip =
            bytes.len() + usize::from(!bytes.last().is_some_and(|&b| path::is_separator(b.into())));
        let rules = matcher.map(|matcher| Rules {
            matcher,
            ignore,
            dirs,
            follow_links: opts.follow_links,
            named,
            skip,
        });
        Ok(Self {
            rules,
            base,
            seeded: false,
            stack: Vec::new(),
            reading: None,
            ready: Vec::new(),
            rel: Vec::new(),
        })
    }

    /// The absolute folder the walk is rooted at; every yielded path
    /// starts with it.
    pub fn base(&self) -> &Path {
        &self.base
    }

    // WALKER_SPEC §7: each part of a seed is judged as its folder's only
    // entry, its `lstat` standing in for the listing.
    fn init_from_prefixes(&mut self) {
        // A bad base fails whatever the patterns are.
        let base_error = match fs::metadata(&self.base) {
            Ok(meta) if meta.is_dir() => None,
            Ok(_) => Some(io::Error::new(
                io::ErrorKind::NotADirectory,
                "base is not a directory",
            )),
            Err(err) => Some(err),
        };
        if let Some(source) = base_error {
            self.ready.push(Err(WalkError::Io {
                path: self.base.clone(),
                source,
            }));
            return;
        }
        let Some(rules) = &self.rules else {
            return;
        };
        let mut listings = Listings::new();
        // The folders on the way to the previous prefix, each with its
        // frame or none: in byte order the prefixes under a folder follow
        // each other, so each folder is judged once.
        let mut trail: Vec<(PathBuf, Option<Frame>)> = Vec::new();
        for prefix in rules.matcher.static_prefixes() {
            let mut frame = Frame {
                absolute: self.base.clone(),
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
            // No walk from `base` reaches a `..`, `.` or empty part. On
            // Windows `\` splits too, as a listing never holds `a\b`.
            let parts: Vec<&str> = text.split(path::is_separator).collect();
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
                if opens_as_another(name) && !listed(&mut listings, &frame.absolute, name) {
                    break;
                }
                let meta = match fs::symlink_metadata(&path) {
                    Ok(m) => m,
                    Err(e) if nothing_there(&e, &mut listings, &frame.absolute, name) => break,
                    Err(source) => {
                        self.ready.push(Err(WalkError::Io { path, source }));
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
                let item = rules.judge(&frame, listed, &mut self.rel, &mut below);
                if last {
                    self.ready.extend(item.map(Ok));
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
        // Popped: the first seed walks first (WALKER_SPEC §6.2).
        self.ready.reverse();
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
        self.stack[done.mark..].reverse();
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
            // Gone since the listing, on a file system that types by `lstat`.
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(source) => return Err(fail(source)),
        };
        let listed = Listed {
            name: &name,
            file_type,
            // Free on Windows: `FindFirstFileW` filled it in.
            #[cfg(windows)]
            metadata: entry.metadata().map_err(fail)?,
        };
        Ok(self.judge(frame, listed, rel, children))
    }

    // WALKER_SPEC §6.1.
    fn judge(
        &self,
        frame: &Frame,
        listed: Listed,
        rel: &mut Vec<u8>,
        children: &mut Vec<Frame>,
    ) -> Option<DirEntry> {
        let Listed {
            name, file_type, ..
        } = listed;
        // A name that is not UTF-8 is skipped.
        let text = name.to_str()?;
        rel.clear();
        rel.extend_from_slice(&frame.relative);
        if !frame.relative.is_empty() {
            rel.push(b'/');
        }
        rel.extend_from_slice(text.as_bytes());

        // Before any stat: an ignored symlink costs no resolution.
        if self.ignore.as_ref().is_some_and(|ig| ig.is_match(rel)) {
            return None;
        }
        let path = || join(&frame.absolute, name);
        // A dangling or looping link stays a link, yielded like a file.
        let reads_through =
            || self.follow_links || self.named.as_ref().is_some_and(|n| n.is_match(rel));
        let target = (file_type.is_symlink() && reads_through())
            .then(|| fs::metadata(path()).ok())
            .flatten();
        let typed = target.as_ref().map_or(file_type, fs::Metadata::file_type);
        if is_special(typed) {
            return None;
        }
        let depth = frame.depth + 1;
        let entry = |path| DirEntry {
            path,
            skip: self.skip,
            file_type,
            is_dir: typed.is_dir(),
            depth,
            #[cfg(windows)]
            metadata: listed.metadata.clone(),
        };
        if !typed.is_dir() {
            return self.matcher.is_match(rel).then(|| entry(path()));
        }
        // `d/`, `d/*` and `d/**` prune the folder too (WALKER_SPEC §3.2).
        if folder_matches(self.ignore.as_ref(), rel) {
            return None;
        }
        let dir_match = self.matcher.match_dir(rel);
        let emitted =
            (dir_match.matches() || folder_matches(self.dirs.as_ref(), rel)).then(|| entry(path()));
        if !dir_match.may_match_below() {
            return emitted;
        }
        let path = path();
        let mut links = frame.links.clone();
        if let Some(target) = &target {
            match link_to_descend(&links, &path, target) {
                Some(link) => links.push(link),
                None => return emitted,
            }
        }
        children.push(Frame {
            absolute: path,
            relative: rel.clone(),
            depth,
            links,
        });
        emitted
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
        if let Some(item) = self.ready.pop() {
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
                        mark: self.stack.len(),
                    });
                }
                // Removed or made a file since its parent listed it.
                Err(e) if gone(&e) => {}
                Err(source) => {
                    return Some(Err(WalkError::Io {
                        path: frame.absolute,
                        source,
                    }));
                }
            }
        }
    }
}

// After the first `None`, `stack`, `reading` and `ready` stay empty.
impl std::iter::FusedIterator for Walk {}

// WALKER_SPEC §4.3. The written `""` stays, for the core to refuse.
fn normalize_pattern(raw: &str) -> Option<String> {
    let s = raw.trim_start_matches('/');
    let trailing = s.ends_with('/') || s.ends_with("/.");
    let segs: Vec<&str> = s
        .split('/')
        .filter(|seg| !seg.is_empty() && *seg != ".")
        .collect();
    if segs.is_empty() {
        return raw.is_empty().then(String::new);
    }
    let mut out = segs.join("/");
    if trailing {
        out.push('/');
    }
    Some(out)
}

// WALKER_SPEC §4.2: a `!` run that leaves its segment empty or `.`
// takes the `/` with it, and the run after counts too (`!/!x` is `!!x`).
fn split_bangs(raw: &str) -> Option<(usize, String)> {
    let mut body = normalize_pattern(raw)?;
    let mut rest = body.as_str();
    let mut bangs = 0;
    loop {
        let run = rest.bytes().take_while(|&b| b == b'!').count();
        if run == 0 {
            let cut = body.len() - rest.len();
            body.drain(..cut);
            return Some((bangs, body));
        }
        bangs += run;
        rest = &rest[run..];
        if rest.is_empty() {
            return Some((bangs, String::new()));
        }
        let left = rest.strip_prefix('.').unwrap_or(rest);
        if left.is_empty() || left.starts_with('/') {
            rest = left.strip_prefix('/').unwrap_or(left);
            if rest.is_empty() {
                return None;
            }
        }
    }
}

fn check_length(raw: &str) -> Result<(), WalkError> {
    if raw.len() <= MAX_PATTERN_LEN {
        return Ok(());
    }
    let source = GlobError::TooLong {
        len: raw.len(),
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
    let glob = Glob::union_with(patterns.iter().map(|(_, body)| body), opts);
    glob.map(Some).map_err(|e| {
        let (index, source) = match e {
            GlobError::InMember { index, error } => (index, *error),
            e => (0, e),
        };
        let (raw, body) = &patterns[index];
        let mut reason = source.to_string();
        if raw != body {
            reason = format!("{reason} (in '{body}', as the walker reads it)");
        }
        WalkError::InvalidPattern {
            pattern: raw.clone(),
            reason,
            source: Some(source),
        }
    })
}

fn folders_only(entries: &[(String, String)]) -> Vec<(String, String)> {
    entries
        .iter()
        .filter(|(_, body)| body.ends_with('/'))
        .cloned()
        .collect()
}

// Each pattern's own static prefixes and the folders on the way: the
// union's drop a prefix that a shorter one covers.
fn named_paths(patterns: &[(String, String)], opts: CompileOptions) -> Vec<(String, String)> {
    let mut named = Vec::new();
    for (raw, body) in patterns {
        // It compiles: the union of the patterns did.
        let Ok(glob) = Glob::new_with(body, opts) else {
            continue;
        };
        for prefix in glob.static_prefixes() {
            let Ok(prefix) = String::from_utf8(prefix) else {
                continue;
            };
            let prefix = literal(&prefix);
            let ends = prefix.match_indices('/').map(|(i, _)| i);
            for end in ends.chain([prefix.len()]).filter(|&end| end > 0) {
                named.push((raw.clone(), prefix[..end].to_string()));
            }
        }
    }
    named
}

// `path` as a pattern of its own. Not `escape`, which also escapes `,`
// `]` `}` for use inside a brace and can so double a path past the length
// limit: alone they are plain (GLOB_SPEC §4.1), and with them unescaped
// the result is never longer than the pattern the path came from.
fn literal(path: &str) -> String {
    let mut out = String::with_capacity(path.len());
    for (i, c) in path.char_indices() {
        if matches!(c, '*' | '?' | '\\' | '[' | '{') || (c == '!' && i == 0) {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

fn folder_matches(glob: Option<&Glob>, rel: &mut Vec<u8>) -> bool {
    glob.is_some_and(|g| {
        rel.push(b'/');
        let hit = g.is_match(rel);
        rel.pop();
        hit
    })
}

// WALKER_SPEC §9.4.
fn nothing_there(err: &io::Error, seen: &mut Listings, dir: &Path, name: &str) -> bool {
    let kind = err.kind();
    matches!(
        kind,
        io::ErrorKind::NotFound | io::ErrorKind::NotADirectory | io::ErrorKind::InvalidInput
    )
    // A path too long as a whole fails so too, though its folder lists
    // the entry.
    || kind == io::ErrorKind::InvalidFilename && !listed(seen, dir, name)
    // `ErrorKind::FilesystemLoop` cannot be named on stable Rust yet.
    || format!("{kind:?}") == "FilesystemLoop"
}

fn gone(err: &io::Error) -> bool {
    matches!(
        err.kind(),
        io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
    )
}

// One allocation, where `Path::join` takes two.
fn join(dir: &Path, name: &OsStr) -> PathBuf {
    let mut path = PathBuf::with_capacity(dir.as_os_str().len() + 1 + name.len());
    path.push(dir);
    path.push(name);
    path
}

// `None` when the target is on the way down already. A `(dev, ino)` hit
// is confirmed by canonical path: some file systems reuse inode numbers.
#[cfg(unix)]
fn link_to_descend(links: &Links, path: &Path, target: &fs::Metadata) -> Option<Link> {
    use std::os::unix::fs::MetadataExt;
    let id = (target.dev(), target.ino());
    let mut same = links.iter().filter(|l| l.id == id).peekable();
    if same.peek().is_some() {
        let here = fs::canonicalize(path).ok()?;
        if same.any(|l| fs::canonicalize(&l.path).is_ok_and(|p| p == here)) {
            return None;
        }
    }
    Some(Link {
        id,
        path: path.to_path_buf(),
    })
}

// Windows has no cheap identity in a `stat`.
#[cfg(not(unix))]
fn link_to_descend(links: &Links, path: &Path, _target: &fs::Metadata) -> Option<Link> {
    let canonical = fs::canonicalize(path).ok()?;
    (!links.iter().any(|l| l.canonical == canonical)).then_some(Link { canonical })
}

fn is_special(t: fs::FileType) -> bool {
    !t.is_dir() && !t.is_file() && !t.is_symlink()
}

// APFS opens an NFC spelling of a name stored NFD; Win32 drops a
// trailing `.` or space, opens device names as devices and `C:` as a
// drive; NTFS opens a long name by its 8.3 short name.
fn opens_as_another(name: &str) -> bool {
    !name.is_ascii() || (cfg!(windows) && win32_rewrites(name.as_bytes()))
}

// `None` for a folder that cannot be read.
type Listings = HashMap<PathBuf, Option<HashSet<OsString>>>;

// A folder that cannot be read leaves it to the `lstat`.
fn listed(seen: &mut Listings, dir: &Path, name: &str) -> bool {
    if !seen.contains_key(dir) {
        let names = fs::read_dir(dir).ok();
        let names = names.map(|entries| entries.flatten().map(|e| e.file_name()).collect());
        seen.insert(dir.to_owned(), names);
    }
    let names = seen[dir].as_ref();
    names.is_none_or(|names| names.contains(OsStr::new(name)))
}

fn win32_rewrites(seg: &[u8]) -> bool {
    if matches!(seg.last(), Some(b'.' | b' ')) || seg.contains(&b':') || seg.contains(&b'~') {
        return true;
    }
    let stem = seg.split(|&b| b == b'.').next().unwrap_or(seg);
    let stem = stem.trim_ascii_end().to_ascii_uppercase();
    match stem.as_slice() {
        b"CON" | b"PRN" | b"AUX" | b"NUL" => true,
        [b'C', b'O', b'M', d] | [b'L', b'P', b'T', d] => d.is_ascii_digit(),
        _ => false,
    }
}

// As Node's `path.resolve`: `..` at the root stays at the root.
fn lexical(p: &Path) -> PathBuf {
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
}

#[cfg(test)]
mod tests {
    use super::win32_rewrites;

    #[test]
    fn win32_rewritten_names() {
        for name in [
            "src.", "src ", "a.ts.", ".. ", "NUL", "nul", "con.txt", "Com1", "LPT9.log", "aux ",
            "C:", "a:b", "PROGRA~1", "git~1",
        ] {
            assert!(win32_rewrites(name.as_bytes()), "{name}");
        }
        for name in [
            "src", ".git", "a.ts", "nulls", "console", "com10", "lpt", "con-x",
        ] {
            assert!(!win32_rewrites(name.as_bytes()), "{name}");
        }
    }
}
