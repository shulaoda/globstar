//! Glob matching for paths: compile a pattern once, then match paths as
//! bytes.
//!
//! A pattern can use `*`, `?`, `**`, classes such as `[a-z]` and
//! `[!a-z]`, braces such as `{a,b}`, `\` escapes, and a leading `!`
//! that negates it. The spec in the repository,
//! `references/spec/GLOB_SPEC.md`, defines every answer. The npm package
//! `@globstar/core` implements the same spec and gives the same answer
//! for every pattern and path. The `globstar-walk` crate walks the file
//! system with these patterns.
//!
//! # Example
//!
//! ```
//! use globstar::Glob;
//!
//! let glob = Glob::new("src/**/*.rs")?;
//! assert!(glob.is_match(b"src/engine/mod.rs"));
//! assert!(!glob.is_match(b"README.md"));
//!
//! // A walker that picks files goes into a folder only when a path
//! // below it can match.
//! assert!(glob.match_dir(b"src/engine").may_match_below());
//! assert!(!glob.match_dir(b"target").may_match_below());
//!
//! // A walker that ignores files skips a whole folder only when every
//! // path below it matches.
//! let ignore = Glob::union(["**/node_modules/**", "**/*.log"])?;
//! assert!(ignore.match_dir(b"node_modules").matches_all_below());
//! assert!(!ignore.match_dir(b"src").matches_all_below());
//! # Ok::<(), globstar::GlobError>(())
//! ```
//!
//! Patterns are `&str`. Paths are `&[u8]`, so a file name that is not
//! UTF-8 can match too. A `?` or a class matches one character: a UTF-8
//! code point, or a single byte that is not valid UTF-8.
//!
//! # Stability
//!
//! The supported API is the items at the crate root and the [`error`]
//! module. The `#[doc(hidden)]` modules and the `internals` feature are
//! for this repository's tests and tools, and can change in any release.

mod dir_match;
mod engine;
pub mod error;
mod fold;
mod fold_table;
#[doc(hidden)]
pub mod parse;
mod union;

pub use dir_match::DirMatch;
pub use error::GlobError;
pub use parse::{Split, escape, split_prefix};

use std::collections::HashSet;

use engine::bytes::is_sep;
use engine::literal::LiteralMatcher;
use engine::segment::SegmentMatcher;
use parse::ast::Node;
use union::factor_branches;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[non_exhaustive]
pub struct CompileOptions {
    pub dot: bool,
    pub case_insensitive: bool,
    #[cfg(feature = "internals")]
    force_nfa: bool,
}

impl Default for CompileOptions {
    fn default() -> Self {
        Self {
            dot: true,
            case_insensitive: false,
            #[cfg(feature = "internals")]
            force_nfa: false,
        }
    }
}

impl CompileOptions {
    pub fn dot(mut self, v: bool) -> Self {
        self.dot = v;
        self
    }

    pub fn case_insensitive(mut self, v: bool) -> Self {
        self.case_insensitive = v;
        self
    }
}

#[derive(Clone)]
pub struct Glob {
    engine: Engine,
    negated: bool,
}

#[derive(Debug, Clone)]
enum Engine {
    Literal(LiteralMatcher),
    Segment(Box<SegmentMatcher>),
}

pub trait Matcher {
    fn is_match(&self, path: &[u8]) -> bool;

    fn match_dir(&self, dir_path: &[u8]) -> DirMatch;

    fn static_prefixes(&self) -> Vec<Vec<u8>>;
}

impl std::fmt::Debug for Glob {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let engine = match &self.engine {
            Engine::Literal(_) => "Literal",
            Engine::Segment(_) => "Segment",
        };
        f.debug_struct("Glob")
            .field("engine", &engine)
            .field("negated", &self.negated)
            .finish()
    }
}

impl Glob {
    pub fn new(pattern: &str) -> Result<Self, GlobError> {
        Self::new_with(pattern, CompileOptions::default())
    }

    #[inline]
    pub fn new_with(pattern: &str, opts: CompileOptions) -> Result<Self, GlobError> {
        let ast = parse::parse(pattern.as_bytes())?;
        let fold = opts.case_insensitive && !pattern.is_ascii();
        Ok(Self::from_body(ast.body, ast.negated, opts, fold))
    }

    pub fn union<I, S>(patterns: I) -> Result<Self, GlobError>
    where
        I: IntoIterator<Item = S>,
        S: AsRef<str>,
    {
        Self::union_with(patterns, CompileOptions::default())
    }

    pub fn union_with<I, S>(patterns: I, opts: CompileOptions) -> Result<Self, GlobError>
    where
        I: IntoIterator<Item = S>,
        S: AsRef<str>,
    {
        let patterns: Vec<S> = patterns.into_iter().collect();
        let mut seen = (patterns.len() > 1).then(|| HashSet::with_capacity(patterns.len()));
        let mut bodies: Vec<Node> = Vec::with_capacity(patterns.len());
        let fold = opts.case_insensitive && !patterns.iter().all(|p| p.as_ref().is_ascii());
        for (index, pattern) in patterns.iter().enumerate() {
            let pattern = pattern.as_ref();
            if seen.as_mut().is_some_and(|seen| !seen.insert(pattern)) {
                continue;
            }
            let parsed = parse::parse(pattern.as_bytes()).map_err(|e| GlobError::InMember {
                index,
                error: Box::new(e),
            })?;
            if parsed.negated {
                return Err(GlobError::NegatedInUnion {
                    index,
                    pattern: pattern.to_string(),
                });
            }
            bodies.push(parsed.body);
        }
        let body = match bodies.len() {
            0 => return Err(GlobError::EmptyPatternSet),
            1 => bodies.pop().unwrap(),
            _ => factor_branches(bodies),
        };
        Ok(Self::from_body(body, false, opts, fold))
    }

    /// Under `case_insensitive`, a pattern past ASCII may have letters to
    /// spell out as classes (`fold`), which only the segment engine takes.
    fn from_body(body: Node, negated: bool, opts: CompileOptions, fold: bool) -> Self {
        let engine = match body.to_literal_bytes() {
            Some(lit) if !(fold && fold::has_cased(&lit)) => {
                Engine::Literal(LiteralMatcher::new(lit.into(), opts.case_insensitive))
            }
            _ => Engine::Segment(SegmentMatcher::build(body, opts, fold)),
        };
        Self { engine, negated }
    }

    #[inline]
    pub fn is_match(&self, path: &[u8]) -> bool {
        let raw = match &self.engine {
            Engine::Literal(m) => m.is_match(path),
            Engine::Segment(m) => m.is_match(path),
        };
        raw ^ self.negated
    }

    pub fn static_prefixes(&self) -> Vec<Vec<u8>> {
        if self.negated {
            return vec![Vec::new()];
        }
        match &self.engine {
            Engine::Literal(m) => m.static_prefixes(),
            Engine::Segment(m) => m.static_prefixes(),
        }
    }

    pub fn match_dir(&self, dir_path: &[u8]) -> DirMatch {
        // Trailing separators spell the same directory, and a path of
        // separators alone keeps its first (GLOB_SPEC §15.3).
        let dir_path = match dir_path {
            [.., last] if is_sep(*last) => {
                let end = dir_path.iter().rposition(|&b| !is_sep(b));
                &dir_path[..end.map_or(1, |i| i + 1)]
            }
            _ => dir_path,
        };
        let d = match &self.engine {
            Engine::Literal(m) => m.match_dir(dir_path),
            Engine::Segment(m) => m.match_dir(dir_path),
        };
        if !self.negated {
            return d;
        }
        DirMatch::new(!d.matches(), true, !d.may_match_below())
    }
}

impl Matcher for Glob {
    fn is_match(&self, path: &[u8]) -> bool {
        Glob::is_match(self, path)
    }

    fn match_dir(&self, dir_path: &[u8]) -> DirMatch {
        Glob::match_dir(self, dir_path)
    }

    fn static_prefixes(&self) -> Vec<Vec<u8>> {
        Glob::static_prefixes(self)
    }
}

// The `internals` feature: what the test suites and the tools force and
// read. Not part of the supported API.

#[cfg(feature = "internals")]
#[doc(hidden)]
impl CompileOptions {
    pub fn force_nfa(mut self, v: bool) -> Self {
        self.force_nfa = v;
        self
    }
}

#[cfg(feature = "internals")]
#[doc(hidden)]
impl Glob {
    pub fn shape(&self) -> String {
        match &self.engine {
            Engine::Literal(_) => "literal".into(),
            Engine::Segment(m) => m.shape(),
        }
    }
}
