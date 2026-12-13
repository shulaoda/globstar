use std::io;
use std::path::PathBuf;

/// An error from building or running a walk.
///
/// Building a walk fails with `InvalidPattern`, or with `Io` when `base`
/// cannot be made absolute. Any other `Io` comes out of the iterator as
/// one item, and the walk goes on after it.
#[derive(Debug)]
#[non_exhaustive]
pub enum WalkError {
    /// A pattern or an `ignore` entry is not valid.
    InvalidPattern {
        /// The pattern as you wrote it. One longer than
        /// [`MAX_PATTERN_LEN`](globstar::error::MAX_PATTERN_LEN) bytes is
        /// cut to its first 64 characters and `…`.
        pattern: String,
        /// Ends with `(in '…', as the walker reads it)` when the walker
        /// changed the pattern before reading it, for example by removing a
        /// leading `!` or `./`.
        reason: String,
        /// The matcher's error. `None` when the walker refuses the pattern
        /// itself: one that starts with `/`, a `!` that does not come
        /// first, or an `ignore` entry that starts with `!`.
        source: Option<globstar::GlobError>,
    },

    /// A path could not be read: `base` is missing or not a folder, or
    /// reading a folder or checking a path failed. A folder deleted after
    /// its parent was listed is skipped, not reported.
    Io {
        /// The folder being read, or the path that failed.
        path: PathBuf,
        /// The error from the system.
        source: io::Error,
    },
}

impl std::fmt::Display for WalkError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::InvalidPattern {
                pattern, reason, ..
            } => {
                write!(f, "invalid pattern '{pattern}': {reason}")
            }
            Self::Io { path, source } => {
                write!(f, "walker error at {}: {}", path.display(), source)
            }
        }
    }
}

impl std::error::Error for WalkError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::InvalidPattern { source, .. } => source
                .as_ref()
                .map(|e| e as &(dyn std::error::Error + 'static)),
            Self::Io { source, .. } => Some(source),
        }
    }
}
