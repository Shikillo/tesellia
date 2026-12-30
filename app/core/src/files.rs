//! Vault file store: attachments copied into `files/<id>.<ext>`.
//!
//! The extension is kept so the OS can open files with the right app; the id
//! (UUIDv7) makes names unique and unguessable from content. Files are written
//! to a temp name and renamed, so a crash never leaves a half-written file under
//! a real id.

use crate::vault::FILES_DIR;
use crate::{CoreError, CoreResult, Vault, err, new_id, now_ms};
use napi::Result;
use napi::bindgen_prelude::Buffer;
use napi_derive::napi;
use rusqlite::{OptionalExtension, params};
use std::fs;
use std::path::{Path, PathBuf};

/// Hard cap per file for imports.
const MAX_FILE_BYTES: u64 = 2_000_000_000;

#[napi(object)]
pub struct FileInfo {
    pub id: String,
    pub name: String,
    pub mime: String,
    pub size: f64,
    pub created_at: i64,
}

/// Lowercase alphanumeric extension of a filename, at most 10 chars.
fn safe_ext(name: &str) -> Option<String> {
    let ext = Path::new(name).extension()?.to_str()?.to_ascii_lowercase();
    (!ext.is_empty() && ext.len() <= 10 && ext.chars().all(|c| c.is_ascii_alphanumeric())).then_some(ext)
}

fn mime_for(name: &str) -> &'static str {
    match safe_ext(name).as_deref() {
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("svg") => "image/svg+xml",
        Some("avif") => "image/avif",
        Some("bmp") => "image/bmp",
        Some("pdf") => "application/pdf",
        Some("md" | "markdown") => "text/markdown",
        Some("txt") => "text/plain",
        Some("csv") => "text/csv",
        Some("json") => "application/json",
        Some("html" | "htm") => "text/html",
        Some("mhtml" | "mht") => "multipart/related",
        Some("mp3") => "audio/mpeg",
        Some("m4a") => "audio/mp4",
        Some("wav") => "audio/wav",
        Some("ogg" | "oga") => "audio/ogg",
        Some("mp4" | "m4v") => "video/mp4",
        Some("webm") => "video/webm",
        Some("mov") => "video/quicktime",
        Some("doc") => "application/msword",
        Some("docx") => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        Some("xls") => "application/vnd.ms-excel",
        Some("xlsx") => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        Some("ppt") => "application/vnd.ms-powerpoint",
        Some("pptx") => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        Some("zip") => "application/zip",
        _ => "application/octet-stream",
    }
}

/// Display name: the last path component, without control characters, capped.
fn clean_name(name: &str) -> CoreResult<String> {
    let base = name.rsplit(['/', '\\']).next().unwrap_or("").trim();
    let cleaned: String = base.chars().filter(|c| !c.is_control()).take(255).collect();
    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        return Err(CoreError::Invalid("file name is empty".into()));
    }
    Ok(cleaned)
}

pub(crate) fn stored_name(id: &str, name: &str) -> String {
    match safe_ext(name) {
        Some(ext) => format!("{id}.{ext}"),
        None => id.to_string(),
    }
}

impl Vault {
    fn files_root(&self) -> PathBuf {
        self.root.join(FILES_DIR)
    }

    /// Write via temp file + rename, then record metadata.
    pub(crate) fn store_file(&self, name: &str, write: impl FnOnce(&Path) -> std::io::Result<u64>) -> Result<FileInfo> {
        let name = clean_name(name).map_err(err)?;
        let id = new_id();
        let dir = self.files_root();
        fs::create_dir_all(&dir).map_err(err)?;
        let final_path = dir.join(stored_name(&id, &name));
        let tmp = dir.join(format!(".{id}.tmp"));
        let size = match write(&tmp) {
            Ok(n) => n,
            Err(e) => {
                let _ = fs::remove_file(&tmp);
                return Err(err(e));
            }
        };
        if size > MAX_FILE_BYTES {
            let _ = fs::remove_file(&tmp);
            return Err(err("file is larger than 2 GB"));
        }
        fs::rename(&tmp, &final_path).map_err(err)?;
        let mime = mime_for(&name).to_string();
        let now = now_ms();
        let saved = self.with_conn(|c| {
            c.execute(
                "INSERT INTO file (id, name, mime, size, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![id, name, mime, size as i64, now],
            )?;
            Ok(())
        });
        if let Err(e) = saved {
            let _ = fs::remove_file(&final_path);
            return Err(e);
        }
        Ok(FileInfo { id, name, mime, size: size as f64, created_at: now })
    }
}

#[napi]
impl Vault {
    /// Copy a file from disk into the vault.
    #[napi]
    pub fn import_file(&self, source_path: String) -> Result<FileInfo> {
        let src = PathBuf::from(&source_path);
        let meta = fs::metadata(&src).map_err(|e| err(format!("{source_path}: {e}")))?;
        if !meta.is_file() {
            return Err(err(format!("not a file: {source_path}")));
        }
        if meta.len() > MAX_FILE_BYTES {
            return Err(err("file is larger than 2 GB"));
        }
        let name = src.file_name().and_then(|n| n.to_str()).unwrap_or("file").to_string();
        self.store_file(&name, |tmp| fs::copy(&src, tmp))
    }

    /// Store bytes (e.g. a pasted image) as a vault file.
    #[napi]
    pub fn import_file_data(&self, name: String, data: Buffer) -> Result<FileInfo> {
        self.store_file(&name, |tmp| {
            fs::write(tmp, data.as_ref())?;
            Ok(data.len() as u64)
        })
    }

    #[napi]
    pub fn get_file(&self, id: String) -> Result<Option<FileInfo>> {
        self.with_conn(|c| {
            Ok(c.query_row("SELECT id, name, mime, size, created_at FROM file WHERE id = ?1", [&id], |r| {
                Ok(FileInfo {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    mime: r.get(2)?,
                    size: r.get::<_, i64>(3)? as f64,
                    created_at: r.get(4)?,
                })
            })
            .optional()?)
        })
    }

    /// Absolute path of a stored file, or None if this vault doesn't have it.
    #[napi]
    pub fn file_path(&self, id: String) -> Result<Option<String>> {
        let Some(info) = self.get_file(id)? else { return Ok(None) };
        let path = self.files_root().join(stored_name(&info.id, &info.name));
        Ok(path.is_file().then(|| path.to_string_lossy().into_owned()))
    }
}
