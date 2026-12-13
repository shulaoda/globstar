use std::io;
use std::path::PathBuf;

/// `InvalidPattern`, and `Io` for a base that cannot be made absolute,
/// fail construction. Every other `Io` is yielded in place, from the
/// first `next()` on, and the walk goes on.
#[derive(Debug)]
#[non_exhaustive]
pub enum WalkError {
    /// A pattern or ignore entry does not compile.
    InvalidPattern {
        /// As written; one over
        /// [`MAX_PATTERN_LEN`](globstar::error::MAX_PATTERN_LEN) bytes is
        /// cut to its first 64 characters and `…`.
        pattern: String,
        /// The parser's reason, ending in `(in '…', as the walker reads
        /// it)` when the walker read the pattern otherwise.
        reason: String,
        /// `None` for an ignore entry that starts with `!`.
        source: Option<globstar::GlobError>,
    },

    /// The base is missing or not a folder, or a path could not be read
    /// or typed. A folder removed after its parent listed it is left
    /// out, not an error.
    Io {
        /// The folder being read, or the path that failed.
        path: PathBuf,
        /// The underlying error.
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
