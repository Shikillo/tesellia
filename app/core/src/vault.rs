//! Vault folder layout and metadata.
//!
//! ```text
//! MyVault/
//!   .tesellia/vault.json
//!   .tesellia/tesellia.db
//!   files/<id>
//! ```

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

pub const META_DIR: &str = ".tesellia";
pub const META_FILE: &str = "vault.json";
pub const DB_FILE: &str = "tesellia.db";
pub const FILES_DIR: &str = "files";
pub const FORMAT_VERSION: u32 = 1;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultMeta {
    pub format_version: u32,
    pub id: String,
    pub name: String,
    pub created_at: i64,
}

pub fn meta_path(root: &Path) -> PathBuf {
    root.join(META_DIR).join(META_FILE)
}

pub fn db_path(root: &Path) -> PathBuf {
    root.join(META_DIR).join(DB_FILE)
}

/// A vault name becomes a folder name, so it must be a single safe path segment.
pub fn validate_name(name: &str) -> Result<&str, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("vault name is empty".into());
    }
    if name == "." || name == ".." || name.starts_with('.') {
        return Err("vault name cannot start with '.'".into());
    }
    if name.chars().any(|c| matches!(c, '/' | '\\' | '\0' | ':' | '*' | '?' | '"' | '<' | '>' | '|')) {
        return Err("vault name contains characters not allowed in folder names".into());
    }
    if name.len() > 200 {
        return Err("vault name is too long".into());
    }
    Ok(name)
}

/// Create the folder skeleton and metadata. The DB is created by the caller.
pub fn create_layout(parent: &Path, name: &str, id: String, now: i64) -> Result<(PathBuf, VaultMeta), String> {
    let name = validate_name(name)?;
    if !parent.is_dir() {
        return Err(format!("folder does not exist: {}", parent.display()));
    }
    let root = parent.join(name);
    if root.exists() {
        let empty = fs::read_dir(&root).map_err(io_err)?.next().is_none();
        if !empty {
            return Err(format!("folder already exists and is not empty: {}", root.display()));
        }
    }
    fs::create_dir_all(root.join(META_DIR)).map_err(io_err)?;
    fs::create_dir_all(root.join(FILES_DIR)).map_err(io_err)?;
    let meta = VaultMeta { format_version: FORMAT_VERSION, id, name: name.to_string(), created_at: now };
    write_meta(&root, &meta)?;
    Ok((root, meta))
}

pub fn read_meta(root: &Path) -> Result<VaultMeta, String> {
    let path = meta_path(root);
    let raw = fs::read_to_string(&path)
        .map_err(|_| format!("not a vault (missing {}/{}): {}", META_DIR, META_FILE, root.display()))?;
    let meta: VaultMeta = serde_json::from_str(&raw).map_err(|e| format!("corrupt vault.json: {e}"))?;
    if meta.format_version > FORMAT_VERSION {
        return Err(format!(
            "vault format v{} is newer than this app supports (v{FORMAT_VERSION})",
            meta.format_version
        ));
    }
    Ok(meta)
}

/// Write vault.json atomically (temp file + rename).
pub fn write_meta(root: &Path, meta: &VaultMeta) -> Result<(), String> {
    let path = meta_path(root);
    let tmp = path.with_extension("json.tmp");
    let json = serde_json::to_string_pretty(meta).map_err(|e| e.to_string())?;
    fs::write(&tmp, json).map_err(io_err)?;
    fs::rename(&tmp, &path).map_err(io_err)?;
    Ok(())
}

fn io_err(e: std::io::Error) -> String {
    e.to_string()
}
