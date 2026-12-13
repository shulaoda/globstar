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
    /// The folder to walk; default `.`. Made absolute at construction as
    /// Node's `path.resolve` does: `.` and `..` taken out as text, no
    /// symlink resolved, so a later `set_current_dir` does not move it.
    pub base: PathBuf,

    /// Whether wildcards match a leading `.`; default `false`.
    pub dot: bool,

    /// ASCII case-insensitive matching of patterns and ignore entries;
    /// default `false`. A literal head is opened as written: on a
    /// case-sensitive file system it misses a folder spelled otherwise
    /// (write `[Ss]rc/`), and on macOS or Windows it reaches one past an
    /// ignore entry that only `true` folds (`.GIT/config` past
    /// `**/.git/**`).
    pub case_insensitive: bool,

    /// Follow symlinks; default `true` (see [Symlinks](crate#symlinks)).
    /// An entry is judged when its folder is read, so `false` is no guard
    /// against a folder replaced by a link during the walk.
    pub follow_links: bool,

    /// Entries to leave out as if they were not there, a folder with
    /// everything below it, unread; default empty.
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
    /// Default options rooted at `base`.
    pub fn new(base: impl Into<PathBuf>) -> Self {
        Self {
            base: base.into(),
            ..Self::default()
        }
    }
}

// A blanket `impl<P: AsRef<Path>>` would conflict with core's
// `impl<T> From<T> for T`.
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
