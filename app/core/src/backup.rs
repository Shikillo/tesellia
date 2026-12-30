//! Backups (zip of the database + attachments), restore, and storage housekeeping.
//!
//! A backup zip contains:
//!   tesellia-backup.json      manifest (vault id/name, schema version, date, counts)
//!   .tesellia/vault.json
//!   .tesellia/tesellia.db     consistent snapshot taken with SQLite's online backup API
//!   files/…                   attachments
//!
//! Restoring always creates a new vault folder; it never overwrites an existing one.

use crate::files::{FileInfo, stored_name};
use crate::vault::{self, FILES_DIR};
use crate::{CoreError, CoreResult, Vault, err, now_ms};
use napi::bindgen_prelude::AsyncTask;
use napi::{Env, Result, Task};
use napi_derive::napi;
use rusqlite::{MAIN_DB, params};
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

const MANIFEST: &str = "tesellia-backup.json";
const BACKUP_FORMAT: u32 = 1;

#[napi(object)]
#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct BackupManifest {
    pub format_version: u32,
    pub vault_id: String,
    pub vault_name: String,
    pub schema_version: i64,
    pub created_at: i64,
    pub file_count: u32,
}

#[napi(object)]
pub struct BackupInfo {
    pub path: String,
    pub size: f64,
    pub manifest: BackupManifest,
}

#[napi(object)]
pub struct StorageStats {
    pub db_bytes: f64,
    pub files_bytes: f64,
    pub file_count: u32,
}

/// Formats that are already compressed: store them as-is instead of deflating again.
fn already_compressed(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    [".jpg", ".jpeg", ".png", ".gif", ".webp", ".avif", ".mp3", ".m4a", ".mp4", ".m4v", ".webm", ".mov", ".ogg", ".zip", ".pdf"]
        .iter()
        .any(|ext| lower.ends_with(ext))
}

fn io<E: std::fmt::Display>(e: E) -> CoreError {
    CoreError::Invalid(e.to_string())
}

/// SQL condition: the file `f` is not referenced by anything (live or trashed).
const UNREFERENCED: &str = "NOT EXISTS (SELECT 1 FROM card c WHERE c.file_id = f.id OR instr(c.content, f.id) > 0 OR instr(c.web_meta, f.id) > 0)
    AND NOT EXISTS (SELECT 1 FROM wb_element e WHERE e.file_id = f.id)
    AND NOT EXISTS (SELECT 1 FROM journal j WHERE instr(j.content, f.id) > 0)";

/// Write a backup of the vault at `root` to `dest`. Uses its own read connection
/// (WAL allows it alongside the app's), so it can run off the main thread.
fn write_backup(root: &Path, vault_id: &str, vault_name: &str, dest: &Path) -> CoreResult<BackupInfo> {
    {
        let parent = dest.parent().ok_or_else(|| CoreError::Invalid("invalid backup path".into()))?;
        fs::create_dir_all(parent).map_err(io)?;
        let work = tempfile_dir(parent)?;
        let result = (|| {
            // 1. Consistent snapshot of the live database.
            let snap = work.join("snapshot.db");
            let schema_version = {
                let conn = crate::db::open(&vault::db_path(root), false)?;
                conn.backup(MAIN_DB, &snap, None::<fn(rusqlite::backup::Progress)>)?;
                conn.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))?
            };
            // 2. Zip it with the metadata and every attachment.
            let files_dir = root.join(FILES_DIR);
            let mut file_names: Vec<String> = match fs::read_dir(&files_dir) {
                Ok(rd) => rd
                    .filter_map(|e| e.ok())
                    .filter(|e| e.file_type().map(|t| t.is_file()).unwrap_or(false))
                    .filter_map(|e| e.file_name().into_string().ok())
                    .filter(|n| !n.starts_with('.')) // skip in-progress temp files
                    .collect(),
                Err(_) => Vec::new(),
            };
            file_names.sort();
            let manifest = BackupManifest {
                format_version: BACKUP_FORMAT,
                vault_id: vault_id.to_string(),
                vault_name: vault_name.to_string(),
                schema_version,
                created_at: now_ms(),
                file_count: file_names.len() as u32,
            };
            let tmp_zip = work.join("backup.zip");
            {
                let mut zip = ZipWriter::new(fs::File::create(&tmp_zip).map_err(io)?);
                let deflate = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated).large_file(true);
                let store = SimpleFileOptions::default().compression_method(CompressionMethod::Stored).large_file(true);
                zip.start_file(MANIFEST, deflate).map_err(io)?;
                zip.write_all(serde_json::to_string_pretty(&manifest).unwrap().as_bytes()).map_err(io)?;
                zip.start_file(".tesellia/vault.json", deflate).map_err(io)?;
                zip.write_all(&fs::read(vault::meta_path(root)).map_err(io)?).map_err(io)?;
                zip.start_file(".tesellia/tesellia.db", deflate).map_err(io)?;
                std::io::copy(&mut fs::File::open(&snap).map_err(io)?, &mut zip).map_err(io)?;
                for name in &file_names {
                    let opts = if already_compressed(name) { store } else { deflate };
                    zip.start_file(format!("files/{name}"), opts).map_err(io)?;
                    std::io::copy(&mut fs::File::open(files_dir.join(name)).map_err(io)?, &mut zip).map_err(io)?;
                }
                zip.finish().map_err(io)?;
            }
            fs::rename(&tmp_zip, dest).or_else(|_| fs::copy(&tmp_zip, dest).map(|_| ())).map_err(io)?;
            let size = fs::metadata(dest).map_err(io)?.len() as f64;
            Ok(BackupInfo { path: dest.to_string_lossy().into_owned(), size, manifest })
        })();
        let _ = fs::remove_dir_all(&work);
        result
    }
}

pub struct BackupTask {
    root: PathBuf,
    vault_id: String,
    vault_name: String,
    dest: PathBuf,
}

impl Task for BackupTask {
    type Output = BackupInfo;
    type JsValue = BackupInfo;
    fn compute(&mut self) -> Result<BackupInfo> {
        write_backup(&self.root, &self.vault_id, &self.vault_name, &self.dest).map_err(err)
    }
    fn resolve(&mut self, _env: Env, output: BackupInfo) -> Result<BackupInfo> {
        Ok(output)
    }
}

pub struct RestoreTask {
    zip_path: String,
    parent: String,
    name: String,
}

impl Task for RestoreTask {
    type Output = String;
    type JsValue = String;
    fn compute(&mut self) -> Result<String> {
        restore(&self.zip_path, &self.parent, &self.name).map_err(err)
    }
    fn resolve(&mut self, _env: Env, output: String) -> Result<String> {
        Ok(output)
    }
}

/// Restore a backup into a new vault folder `<parent>/<name>`.
fn restore(zip_path: &str, parent: &str, name: &str) -> CoreResult<String> {
        let name = vault::validate_name(name).map_err(CoreError::Invalid)?.to_string();
        let parent = PathBuf::from(parent);
        if !parent.is_dir() {
            return Err(CoreError::Invalid(format!("folder does not exist: {}", parent.display())));
        }
        let target = parent.join(&name);
        if target.exists() && fs::read_dir(&target).map_err(io)?.next().is_some() {
            return Err(CoreError::Invalid(format!("folder already exists and is not empty: {}", target.display())));
        }
        let mut zip = ZipArchive::new(fs::File::open(zip_path).map_err(io)?).map_err(|e| io(format!("not a zip file: {e}")))?;
        read_manifest(&mut zip)?;
        let work = tempfile_dir(&parent)?;
        let result = (|| {
            for i in 0..zip.len() {
                let mut entry = zip.by_index(i).map_err(io)?;
                // enclosed_name() rejects absolute paths and "..": no writing outside the folder.
                let Some(rel) = entry.enclosed_name() else { return Err(CoreError::Invalid("backup contains an unsafe path".into())) };
                let first = rel.components().next().map(|c| c.as_os_str().to_string_lossy().into_owned()).unwrap_or_default();
                if entry.is_dir() || first == MANIFEST || !(first == ".tesellia" || first == FILES_DIR) {
                    continue;
                }
                let out = work.join(&rel);
                fs::create_dir_all(out.parent().unwrap()).map_err(io)?;
                std::io::copy(&mut entry, &mut fs::File::create(&out).map_err(io)?).map_err(io)?;
            }
            if !work.join(".tesellia").join("vault.json").is_file() || !work.join(".tesellia").join("tesellia.db").is_file() {
                return Err(CoreError::Invalid("the backup is incomplete (missing vault metadata or database)".into()));
            }
            fs::create_dir_all(work.join(FILES_DIR)).map_err(io)?;
            if target.exists() {
                fs::remove_dir(&target).map_err(io)?; // empty, checked above
            }
            fs::rename(&work, &target).map_err(io)?;
            // Restored copies get the folder's name, so they're easy to tell apart.
            let mut meta = vault::read_meta(&target).map_err(CoreError::Invalid)?;
            meta.name = name.clone();
            vault::write_meta(&target, &meta).map_err(CoreError::Invalid)?;
            Ok(target.to_string_lossy().into_owned())
        })();
        if result.is_err() {
            let _ = fs::remove_dir_all(&work);
        }
        result
}

/// A fresh hidden working directory next to `parent` (same filesystem → cheap rename).
fn tempfile_dir(parent: &Path) -> CoreResult<PathBuf> {
    for i in 0..100 {
        let dir = parent.join(format!(".tesellia-work-{}-{i}", now_ms()));
        if fs::create_dir(&dir).is_ok() {
            return Ok(dir);
        }
    }
    Err(CoreError::Invalid("could not create a working folder".into()))
}

fn read_manifest(zip: &mut ZipArchive<fs::File>) -> CoreResult<BackupManifest> {
    let mut entry = zip.by_name(MANIFEST).map_err(|_| CoreError::Invalid("not a Tesellia backup (no manifest)".into()))?;
    let mut s = String::new();
    entry.read_to_string(&mut s).map_err(io)?;
    let m: BackupManifest = serde_json::from_str(&s).map_err(|_| CoreError::Invalid("corrupt backup manifest".into()))?;
    if m.format_version > BACKUP_FORMAT {
        return Err(CoreError::Invalid("this backup was made by a newer version of Tesellia".into()));
    }
    Ok(m)
}

#[napi]
impl Vault {
    /// Write a backup zip to `dest_path` (overwriting a file with that name). Runs off the main thread.
    #[napi]
    pub fn backup_to(&self, dest_path: String) -> Result<AsyncTask<BackupTask>> {
        if !dest_path.to_ascii_lowercase().ends_with(".zip") {
            return Err(err("backup path must end in .zip"));
        }
        if self.conn.lock().map(|g| g.is_none()).unwrap_or(true) {
            return Err(err("vault is closed"));
        }
        Ok(AsyncTask::new(BackupTask {
            root: self.root.clone(),
            vault_id: self.info.id.clone(),
            vault_name: self.info.name.clone(),
            dest: PathBuf::from(dest_path),
        }))
    }

    /// Read a backup's manifest without extracting it.
    #[napi]
    pub fn inspect_backup(zip_path: String) -> Result<BackupManifest> {
        let file = fs::File::open(&zip_path).map_err(|e| err(format!("{zip_path}: {e}")))?;
        let mut zip = ZipArchive::new(file).map_err(|e| err(format!("not a zip file: {e}")))?;
        read_manifest(&mut zip).map_err(err)
    }

    /// Restore a backup into a NEW vault folder `<parent>/<name>`; resolves to its path. Runs off the main thread.
    #[napi]
    pub fn restore_backup(zip_path: String, parent: String, name: String) -> AsyncTask<RestoreTask> {
        AsyncTask::new(RestoreTask { zip_path, parent, name })
    }


    /// Attachments that nothing refers to any more (not cards, notes, journal, boards or web cards).
    #[napi]
    pub fn find_orphan_files(&self) -> Result<Vec<FileInfo>> {
        self.with_conn(|c| {
            let mut stmt = c.prepare(&format!("SELECT id, name, mime, size, created_at FROM file f WHERE {UNREFERENCED} ORDER BY size DESC"))?;
            let rows = stmt.query_map([], |r| {
                Ok(FileInfo {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    mime: r.get(2)?,
                    size: r.get::<_, i64>(3)? as f64,
                    created_at: r.get(4)?,
                })
            })?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
    }

    /// Delete the given files if they are (still) unreferenced. Returns how many were removed.
    #[napi]
    pub fn delete_orphan_files(&self, ids: Vec<String>) -> Result<u32> {
        let files_dir = self.root.join(FILES_DIR);
        self.with_tx(|tx| {
            let mut removed = 0;
            for id in ids {
                let row: Option<(String, String)> = tx
                    .query_row(&format!("SELECT f.id, f.name FROM file f WHERE f.id = ?1 AND {UNREFERENCED}"), [&id], |r| {
                        Ok((r.get(0)?, r.get(1)?))
                    })
                    .ok();
                let Some((fid, name)) = row else { continue };
                tx.execute("DELETE FROM file WHERE id = ?1", params![fid])?;
                let _ = fs::remove_file(files_dir.join(stored_name(&fid, &name)));
                removed += 1;
            }
            Ok(removed)
        })
    }

    #[napi]
    pub fn storage_stats(&self) -> Result<StorageStats> {
        let db = vault::db_path(&self.root);
        let wal = db.with_extension("db-wal");
        let db_bytes = fs::metadata(&db).map(|m| m.len()).unwrap_or(0) + fs::metadata(&wal).map(|m| m.len()).unwrap_or(0);
        let (mut files_bytes, mut file_count) = (0u64, 0u32);
        if let Ok(rd) = fs::read_dir(self.root.join(FILES_DIR)) {
            for e in rd.flatten() {
                if let Ok(m) = e.metadata() {
                    if m.is_file() {
                        files_bytes += m.len();
                        file_count += 1;
                    }
                }
            }
        }
        Ok(StorageStats { db_bytes: db_bytes as f64, files_bytes: files_bytes as f64, file_count })
    }
}
