//! tesellia-core: the Rust side of Tesellia, loaded by Electron's main process as a
//! Node-API addon. The renderer never talks to this directly; main exposes a
//! narrow IPC surface over it.

mod backup;
mod cards;
mod db;
mod files;
mod highlights;
mod journal;
mod mentions;
mod programs;
mod properties;
mod tags;
mod tasks;
mod vault;
mod views;
mod whiteboards;

use napi::{Error, Result};
use napi_derive::napi;
use rusqlite::Connection;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

pub(crate) fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

pub(crate) fn new_id() -> String {
    uuid::Uuid::now_v7().to_string()
}

pub(crate) fn err<E: std::fmt::Display>(e: E) -> Error {
    Error::from_reason(e.to_string())
}

/// Error type for work done while holding the connection.
#[derive(Debug)]
pub(crate) enum CoreError {
    Sql(rusqlite::Error),
    Invalid(String),
    NotFound(&'static str),
}

impl From<rusqlite::Error> for CoreError {
    fn from(e: rusqlite::Error) -> Self {
        CoreError::Sql(e)
    }
}

impl std::fmt::Display for CoreError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            CoreError::Sql(e) => write!(f, "database error: {e}"),
            CoreError::Invalid(m) => f.write_str(m),
            CoreError::NotFound(what) => write!(f, "{what} not found"),
        }
    }
}

pub(crate) type CoreResult<T> = std::result::Result<T, CoreError>;

#[napi]
pub const SCHEMA_VERSION: i64 = db::SCHEMA_VERSION;

#[napi(object)]
#[derive(Clone)]
pub struct VaultInfo {
    pub id: String,
    pub name: String,
    pub path: String,
    pub created_at: i64,
    pub schema_version: i64,
}

#[napi]
pub struct Vault {
    root: PathBuf,
    info: VaultInfo,
    conn: Mutex<Option<Connection>>,
}

impl Vault {
    pub(crate) fn with_conn<T>(&self, f: impl FnOnce(&mut Connection) -> CoreResult<T>) -> Result<T> {
        let mut guard = self.conn.lock().map_err(|_| err("vault lock poisoned"))?;
        let conn = guard.as_mut().ok_or_else(|| err("vault is closed"))?;
        f(conn).map_err(err)
    }

    /// Like `with_conn`, but runs `f` inside a transaction.
    pub(crate) fn with_tx<T>(&self, f: impl FnOnce(&rusqlite::Transaction) -> CoreResult<T>) -> Result<T> {
        self.with_conn(|c| {
            let tx = c.transaction()?;
            let out = f(&tx)?;
            tx.commit()?;
            Ok(out)
        })
    }

    fn load(root: PathBuf, create_db: bool) -> Result<Vault> {
        let meta = vault::read_meta(&root).map_err(err)?;
        let mut conn = db::open(&vault::db_path(&root), create_db).map_err(err)?;
        db::migrate(&mut conn).map_err(err)?;
        journal::backfill_journal_links(&conn).map_err(err)?;
        let info = VaultInfo {
            id: meta.id,
            name: meta.name,
            path: root.to_string_lossy().into_owned(),
            created_at: meta.created_at,
            schema_version: db::SCHEMA_VERSION,
        };
        Ok(Vault { root, info, conn: Mutex::new(Some(conn)) })
    }
}

#[napi]
impl Vault {
    /// Create a new vault folder `<parent>/<name>` and open it.
    #[napi(factory)]
    pub fn create(parent: String, name: String) -> Result<Vault> {
        let (root, _) = vault::create_layout(&PathBuf::from(parent), &name, new_id(), now_ms()).map_err(err)?;
        Vault::load(root, true)
    }

    /// Open an existing vault folder.
    #[napi(factory)]
    pub fn open(path: String) -> Result<Vault> {
        let root = std::fs::canonicalize(&path).map_err(|e| err(format!("{path}: {e}")))?;
        Vault::load(root, false)
    }

    /// Cheap check used by the vault picker before opening.
    #[napi]
    pub fn is_vault(path: String) -> bool {
        vault::read_meta(&PathBuf::from(path)).is_ok()
    }

    #[napi(getter)]
    pub fn info(&self) -> VaultInfo {
        self.info.clone()
    }

    #[napi(getter)]
    pub fn files_dir(&self) -> String {
        self.root.join(vault::FILES_DIR).to_string_lossy().into_owned()
    }

    /// SQLite's `data_version`: changes whenever *another* connection (e.g. the
    /// command-line tool) commits to this vault, so the app can refresh.
    #[napi]
    pub fn data_version(&self) -> Result<i64> {
        self.with_conn(|c| Ok(c.pragma_query_value(None, "data_version", |r| r.get(0))?))
    }

    /// Checkpoint the WAL and release the database. Further calls fail.
    #[napi]
    pub fn close(&self) -> Result<()> {
        let mut guard = self.conn.lock().map_err(|_| err("vault lock poisoned"))?;
        if let Some(conn) = guard.take() {
            let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
            conn.close().map_err(|(_, e)| err(e))?;
        }
        Ok(())
    }
}
