use std::path::PathBuf;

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
    /// The folder to search in. Patterns are relative to it. Setting it
    /// does not change the process's current directory.
    ///
    /// Default: `.`
    pub cwd: PathBuf,

    /// Whether `*`, `?` and `**` match names that start with `.`, like
    /// `.git`. A name written out in a pattern, like `.github/*`, matches
    /// either way. In patterns that leave files out, `!` patterns and
    /// `ignore`, wildcards match such names under either value.
    ///
    /// Default: `false`
    pub dot: bool,

    /// Whether matching ignores case, so `src` also matches `SRC` and
    /// `café` matches `CAFÉ`. It applies to `ignore` too. When `true`,
    /// the walk lists every folder on the way, so it finds each spelling on
    /// any filesystem and yields names as the folder lists them. When
    /// `false`, the fixed start of a pattern is opened as written, so on
    /// macOS or Windows it reaches a name spelled otherwise, past an ignore
    /// entry that only `true` folds (`.ENV` past `.env`).
    ///
    /// Default: `false`
    pub case_insensitive: bool,

    /// Whether to follow symlinks into the folders they point to. A followed
    /// link that points to nothing is skipped. When `false`, a link is
    /// returned as it is, and entered only when a pattern goes on below it:
    /// `dist` returns a link named `dist`, and `dist/**` enters it.
    ///
    /// Default: `true`
    pub follow_symlinks: bool,

    /// Patterns for files to leave out, written like the main patterns: a
    /// file one matches is not returned. A folder is skipped unread when
    /// everything inside it is left out, as with `dist/**` or `dist/`.
    ///
    /// Default: empty
    pub ignore: Vec<String>,
}

impl Default for WalkOptions {
    fn default() -> Self {
        Self {
            cwd: PathBuf::from("."),
            dot: false,
            case_insensitive: false,
            follow_symlinks: true,
            ignore: Vec::new(),
        }
    }
}

impl WalkOptions {
    pub fn new(cwd: impl Into<PathBuf>) -> Self {
        Self {
            cwd: cwd.into(),
            ..Self::default()
        }
    }
}

impl<P: Into<PathBuf>> From<P> for WalkOptions {
    fn from(cwd: P) -> Self {
        Self::new(cwd)
    }
}
