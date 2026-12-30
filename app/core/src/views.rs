//! Saved views: named sets of Card Library filters (search, type, tag, property
//! filters, sort). The filter details are a JSON object owned by the UI.

use crate::{CoreError, CoreResult, Vault, new_id, now_ms};
use napi::Result;
use napi_derive::napi;
use rusqlite::{Connection, OptionalExtension, params};

#[napi(object)]
pub struct SavedView {
    pub id: String,
    pub name: String,
    /// JSON object.
    pub config: String,
    pub position: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

const MAX_CONFIG: usize = 64 * 1024;

fn load(c: &Connection, id: &str) -> CoreResult<SavedView> {
    c.query_row(
        "SELECT id, name, config, position, created_at, updated_at FROM saved_view WHERE id = ?1",
        [id],
        |r| Ok(SavedView { id: r.get(0)?, name: r.get(1)?, config: r.get(2)?, position: r.get(3)?, created_at: r.get(4)?, updated_at: r.get(5)? }),
    )
    .optional()?
    .ok_or(CoreError::NotFound("saved view"))
}

fn clean_name(name: &str) -> CoreResult<String> {
    let n = name.trim();
    if n.is_empty() || n.chars().count() > 100 {
        return Err(CoreError::Invalid("view name must be 1–100 characters".into()));
    }
    Ok(n.to_string())
}

fn clean_config(config: &str) -> CoreResult<String> {
    if config.len() > MAX_CONFIG {
        return Err(CoreError::Invalid("view settings are too large".into()));
    }
    match serde_json::from_str::<serde_json::Value>(config) {
        Ok(v) if v.is_object() => Ok(v.to_string()),
        _ => Err(CoreError::Invalid("view settings must be a JSON object".into())),
    }
}

#[napi]
impl Vault {
    #[napi]
    pub fn list_saved_views(&self) -> Result<Vec<SavedView>> {
        self.with_conn(|c| {
            let mut stmt = c.prepare("SELECT id FROM saved_view ORDER BY position, created_at")?;
            let ids: Vec<String> = stmt.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
            ids.iter().map(|id| load(c, id)).collect()
        })
    }

    /// Create a view (no `id`) or update one (name and/or config).
    #[napi]
    pub fn save_view(&self, id: Option<String>, name: Option<String>, config: Option<String>) -> Result<SavedView> {
        self.with_tx(|tx| {
            let now = now_ms();
            match id {
                None => {
                    let name = clean_name(name.as_deref().unwrap_or(""))?;
                    let config = clean_config(config.as_deref().unwrap_or("{}"))?;
                    let id = new_id();
                    let position: i64 = tx.query_row("SELECT coalesce(max(position), -1) + 1 FROM saved_view", [], |r| r.get(0))?;
                    tx.execute(
                        "INSERT INTO saved_view (id, name, config, position, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
                        params![id, name, config, position, now],
                    )?;
                    load(tx, &id)
                }
                Some(id) => {
                    load(tx, &id)?;
                    if let Some(name) = name {
                        tx.execute("UPDATE saved_view SET name = ?2, updated_at = ?3 WHERE id = ?1", params![id, clean_name(&name)?, now])?;
                    }
                    if let Some(config) = config {
                        tx.execute("UPDATE saved_view SET config = ?2, updated_at = ?3 WHERE id = ?1", params![id, clean_config(&config)?, now])?;
                    }
                    load(tx, &id)
                }
            }
        })
    }

    #[napi]
    pub fn delete_view(&self, id: String) -> Result<()> {
        self.with_conn(|c| match c.execute("DELETE FROM saved_view WHERE id = ?1", [id])? {
            0 => Err(CoreError::NotFound("saved view")),
            _ => Ok(()),
        })
    }

    /// Reorder views: `ids` in their new order.
    #[napi]
    pub fn reorder_views(&self, ids: Vec<String>) -> Result<()> {
        self.with_tx(|tx| {
            for (i, id) in ids.iter().enumerate() {
                tx.execute("UPDATE saved_view SET position = ?2 WHERE id = ?1", params![id, i as i64])?;
            }
            Ok(())
        })
    }
}
