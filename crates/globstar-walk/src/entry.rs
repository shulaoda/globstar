use std::borrow::Cow;
use std::ffi::OsStr;
use std::io;
use std::path::{Path, PathBuf};

/// An entry a [`Walk`](crate::Walk) yielded.
#[derive(Debug, Clone)]
pub struct DirEntry {
    pub(crate) path: PathBuf,
    pub(crate) rel_start: usize,
    pub(crate) file_type: std::fs::FileType,
    pub(crate) is_dir: bool,
    pub(crate) depth: usize,
    #[cfg(windows)]
    pub(crate) metadata: std::fs::Metadata,
}

impl DirEntry {
    /// The absolute path.
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// The absolute path, owned.
    pub fn into_path(self) -> PathBuf {
        self.path
    }

    /// The path below `base`, `/`-separated on every platform: the text
    /// the patterns matched (`src/a.ts`). Borrowed, except on Windows for
    /// a path of more than one name.
    pub fn relative(&self) -> Cow<'_, str> {
        let below = &self.path.as_os_str().as_encoded_bytes()[self.rel_start..];
        // Only names that are UTF-8 are walked (WALKER_SPEC §6.1).
        let below = std::str::from_utf8(below).expect("a walked path is UTF-8 below base");
        if cfg!(windows) && below.contains('\\') {
            Cow::Owned(below.replace('\\', "/"))
        } else {
            Cow::Borrowed(below)
        }
    }

    /// The last component; the whole path for the root `/`, as `walkdir`
    /// does.
    pub fn file_name(&self) -> &OsStr {
        self.path
            .file_name()
            .unwrap_or_else(|| self.path.as_os_str())
    }

    /// The type the listing gave, symlinks not followed.
    pub fn file_type(&self) -> std::fs::FileType {
        self.file_type
    }

    /// A folder, or a link the walk read through to one.
    pub fn is_dir(&self) -> bool {
        self.is_dir
    }

    /// Depth below `base`, whose children are depth 1.
    pub fn depth(&self) -> usize {
        self.depth
    }

    /// The metadata, symlinks not followed: the listing's on Windows, one
    /// `symlink_metadata` call elsewhere.
    pub fn metadata(&self) -> io::Result<std::fs::Metadata> {
        #[cfg(windows)]
        {
            Ok(self.metadata.clone())
        }
        #[cfg(not(windows))]
        {
            std::fs::symlink_metadata(&self.path)
        }
    }
}
