use std::borrow::Cow;
use std::ffi::OsStr;
use std::fs::{FileType, Metadata};
use std::io;
use std::path::{Path, PathBuf};

/// A file, folder or symlink found by a [`Walk`](crate::Walk).
#[derive(Debug, Clone)]
pub struct DirEntry {
    pub(crate) path: PathBuf,
    pub(crate) rel_start: usize,
    pub(crate) file_type: FileType,
    pub(crate) is_dir: bool,
    pub(crate) depth: usize,
    #[cfg(windows)]
    pub(crate) metadata: Metadata,
}

impl DirEntry {
    /// The absolute path.
    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn into_path(self) -> PathBuf {
        self.path
    }

    /// The path relative to `base`, like `src/a.ts`. It always uses `/`,
    /// also on Windows.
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

    pub fn file_name(&self) -> &OsStr {
        self.path
            .file_name()
            .unwrap_or_else(|| self.path.as_os_str())
    }

    /// The file type. A symlink is reported as a symlink, not as its target.
    pub fn file_type(&self) -> FileType {
        self.file_type
    }

    /// Whether it is a folder, or a symlink the walk followed into a folder.
    pub fn is_dir(&self) -> bool {
        self.is_dir
    }

    /// The depth below `base`. Entries directly in `base` are at depth 1.
    pub fn depth(&self) -> usize {
        self.depth
    }

    /// The metadata, without following symlinks.
    pub fn metadata(&self) -> io::Result<Metadata> {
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
