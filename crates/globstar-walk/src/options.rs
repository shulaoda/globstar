use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};

/// Options of a [`Walk`](crate::Walk):
///
/// ```
/// use globstar_walk::WalkOptions;
///
/// let opts = WalkOptions { dot: true, ..WalkOptions::new("./src") };
/// # let _ = opts;
/// ```
#[derive(Debug, Clone)]
pub struct WalkOptions {
    /// The folder to search in. Patterns are relative to it.
    ///
    /// Default: `.`
    pub base: PathBuf,

    /// Whether `*`, `?` and `**` match names that start with `.`, like
    /// `.git`. A name written out in a pattern, like `.github/*`, matches
    /// either way.
    ///
    /// Default: `false`
    pub dot: bool,

    /// Whether matching ignores ASCII case, so `src` also matches `SRC`.
    /// It applies to `ignore` too.
    ///
    /// Default: `false`
    pub case_insensitive: bool,

    /// Whether to follow symlinks into the folders they point to. When
    /// `false`, a link is returned as it is and not entered, unless a
    /// pattern spells out its path: with `dist/**`, a link named `dist` is
    /// still entered.
    ///
    /// Default: `true`
    pub follow_links: bool,

    /// Patterns for entries to leave out, written like the main patterns.
    /// A folder that matches is skipped together with everything inside it.
    ///
    /// Default: empty
    pub ignore: Vec<String>,
}

impl Default for WalkOptions {
    fn default() -> Self {
        Self {
            base: PathBuf::from("."),
            dot: false,
            case_insensitive: false,
            follow_links: true,
            ignore: Vec::new(),
        }
    }
}

impl WalkOptions {
    pub fn new(base: impl Into<PathBuf>) -> Self {
        Self {
            base: base.into(),
            ..Self::default()
        }
    }
}

impl From<&str> for WalkOptions {
    fn from(base: &str) -> Self {
        Self::new(base)
    }
}
impl From<String> for WalkOptions {
    fn from(base: String) -> Self {
        Self::new(base)
    }
}
impl From<&Path> for WalkOptions {
    fn from(base: &Path) -> Self {
        Self::new(base)
    }
}
impl From<PathBuf> for WalkOptions {
    fn from(base: PathBuf) -> Self {
        Self::new(base)
    }
}
impl From<&PathBuf> for WalkOptions {
    fn from(base: &PathBuf) -> Self {
        Self::new(base.as_path())
    }
}
impl From<&String> for WalkOptions {
    fn from(base: &String) -> Self {
        Self::new(base.as_str())
    }
}
impl From<&OsStr> for WalkOptions {
    fn from(base: &OsStr) -> Self {
        Self::new(base)
    }
}
impl From<OsString> for WalkOptions {
    fn from(base: OsString) -> Self {
        Self::new(base)
    }
}
