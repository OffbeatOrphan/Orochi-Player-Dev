//! Folders and files that only this user can read.

use std::fs::{self, DirBuilder, Permissions};
use std::io::{self, ErrorKind};
use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
use std::path::Path;

/// Checks an existing folder without creating it: must be a real directory, tightened to `0o700`.
pub(crate) fn harden_existing_folder(folder: &Path) -> io::Result<bool> {
    if folder.as_os_str().is_empty() {
        return Err(io::Error::new(
            ErrorKind::InvalidInput,
            "settings folder is empty",
        ));
    }
    match fs::symlink_metadata(folder) {
        Ok(meta) => {
            if !meta.file_type().is_dir() {
                return Err(io::Error::new(
                    ErrorKind::PermissionDenied,
                    "settings folder is not a directory",
                ));
            }
            // Tightens loose permissions and fails if the folder belongs to another user.
            fs::set_permissions(folder, Permissions::from_mode(0o700))?;
            Ok(true)
        }
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e),
    }
}

/// Ensures `folder` exists as a real directory (never a symlink) owned by this user with mode `0o700`.
pub(crate) fn ensure_private_folder(folder: &Path) -> io::Result<()> {
    if !harden_existing_folder(folder)? {
        DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(folder)?;
        if !harden_existing_folder(folder)? {
            return Err(io::Error::new(
                ErrorKind::NotFound,
                "settings folder disappeared",
            ));
        }
    }
    Ok(())
}

/// Checks an existing file path: must be a regular file (never a symlink), tightened to `0o600`.
pub(crate) fn harden_existing_file(path: &Path) -> io::Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            if !meta.file_type().is_file() {
                return Err(io::Error::new(
                    ErrorKind::PermissionDenied,
                    "path is not a regular file",
                ));
            }
            fs::set_permissions(path, Permissions::from_mode(0o600))?;
            Ok(true)
        }
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e),
    }
}
