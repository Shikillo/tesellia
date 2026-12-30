//! Tags: case-insensitive unique names, optional color, many-to-many with cards.

use crate::{CoreError, CoreResult, Vault, new_id, now_ms};
use napi::Result;
use napi_derive::napi;
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;

#[napi(object)]
#[derive(Clone, Deserialize)]
pub struct TagRef {
    pub id: String,
    pub name: String,
    pub color: Option<String>,
}

#[napi(object)]
pub struct TagWithCount {
    pub id: String,
    pub name: String,
    pub color: Option<String>,
    /// Cards with this tag, excluding trashed ones.
    pub card_count: u32,
}

pub(crate) fn clean_name(name: &str) -> CoreResult<String> {
    let name = name.trim().trim_start_matches('#').trim();
    if name.is_empty() {
        return Err(CoreError::Invalid("tag name is empty".into()));
    }
    if name.chars().count() > 100 {
        return Err(CoreError::Invalid("tag name is too long".into()));
    }
    Ok(name.to_string())
}

fn clean_color(color: Option<String>) -> CoreResult<Option<String>> {
    match color {
        None => Ok(None),
        Some(c) if c.is_empty() => Ok(None),
        Some(c) if c.len() == 7 && c.starts_with('#') && c[1..].chars().all(|h| h.is_ascii_hexdigit()) => {
            Ok(Some(c.to_ascii_lowercase()))
        }
        Some(c) => Err(CoreError::Invalid(format!("invalid color {c:?}, expected #rrggbb"))),
    }
}

/// Find a tag by name (case-insensitive) or create it.
fn ensure_tag(c: &Connection, name: &str) -> CoreResult<String> {
    let name = clean_name(name)?;
    if let Some(id) = c
        .query_row("SELECT id FROM tag WHERE name = ?1", [&name], |r| r.get::<_, String>(0))
        .optional()?
    {
        return Ok(id);
    }
    let id = new_id();
    c.execute("INSERT INTO tag (id, name, created_at) VALUES (?1, ?2, ?3)", params![id, name, now_ms()])?;
    Ok(id)
}

/// JSON array of a card's tags, for embedding in card queries.
pub(crate) const CARD_TAGS_JSON: &str = "(SELECT coalesce(json_group_array(json_object('id', t.id, 'name', t.name, 'color', t.color)), '[]')
       FROM (SELECT t.* FROM card_tag ct JOIN tag t ON t.id = ct.tag_id WHERE ct.card_id = card.id ORDER BY t.name COLLATE FOLD) t)";

pub(crate) fn parse_tags(json: &str) -> Vec<TagRef> {
    serde_json::from_str(json).unwrap_or_default()
}

pub(crate) fn card_tags(c: &Connection, card_id: &str) -> CoreResult<Vec<TagRef>> {
    let mut stmt = c.prepare_cached(
        "SELECT t.id, t.name, t.color FROM card_tag ct JOIN tag t ON t.id = ct.tag_id
         WHERE ct.card_id = ?1 ORDER BY t.name COLLATE FOLD",
    )?;
    let rows = stmt.query_map([card_id], |r| Ok(TagRef { id: r.get(0)?, name: r.get(1)?, color: r.get(2)? }))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

#[napi]
impl Vault {
    #[napi]
    pub fn list_tags(&self) -> Result<Vec<TagWithCount>> {
        self.with_conn(|c| {
            let mut stmt = c.prepare_cached(
                "SELECT t.id, t.name, t.color,
                        (SELECT count(*) FROM card_tag ct JOIN card ON card.id = ct.card_id
                          WHERE ct.tag_id = t.id AND card.trashed_at IS NULL)
                 FROM tag t ORDER BY t.name COLLATE FOLD",
            )?;
            let rows = stmt.query_map([], |r| {
                Ok(TagWithCount { id: r.get(0)?, name: r.get(1)?, color: r.get(2)?, card_count: r.get(3)? })
            })?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
    }

    /// Replace a card's tags with `names`, creating tags that don't exist yet.
    #[napi]
    pub fn set_card_tags(&self, card_id: String, names: Vec<String>) -> Result<Vec<TagRef>> {
        self.with_tx(|tx| {
            let exists: bool = tx.query_row("SELECT 1 FROM card WHERE id = ?1", [&card_id], |_| Ok(true)).optional()?.is_some();
            if !exists {
                return Err(CoreError::NotFound("card"));
            }
            tx.execute("DELETE FROM card_tag WHERE card_id = ?1", [&card_id])?;
            for name in &names {
                let tag_id = ensure_tag(tx, name)?;
                tx.execute("INSERT OR IGNORE INTO card_tag (card_id, tag_id) VALUES (?1, ?2)", params![card_id, tag_id])?;
            }
            // Property values belong to a tag: drop values for tags the card no longer has.
            tx.execute(
                "DELETE FROM card_property WHERE card_id = ?1 AND property_id IN (
                    SELECT p.id FROM tag_property p
                    WHERE p.tag_id NOT IN (SELECT tag_id FROM card_tag WHERE card_id = ?1))",
                [&card_id],
            )?;
            tx.execute("UPDATE card SET updated_at = ?2 WHERE id = ?1", params![card_id, now_ms()])?;
            card_tags(tx, &card_id)
        })
    }

    /// Create a tag on its own (no card yet); an existing tag with that name is returned as is.
    #[napi]
    pub fn create_tag(&self, name: String) -> Result<TagRef> {
        self.with_conn(|c| {
            let id = ensure_tag(c, &name)?;
            Ok(c.query_row("SELECT id, name, color FROM tag WHERE id = ?1", [&id], |r| {
                Ok(TagRef { id: r.get(0)?, name: r.get(1)?, color: r.get(2)? })
            })?)
        })
    }

    #[napi]
    pub fn rename_tag(&self, id: String, name: String) -> Result<()> {
        self.with_conn(|c| {
            let name = clean_name(&name)?;
            let clash: Option<String> = c
                .query_row("SELECT id FROM tag WHERE name = ?1 AND id != ?2", params![name, id], |r| r.get(0))
                .optional()?;
            if clash.is_some() {
                return Err(CoreError::Invalid(format!("a tag named {name:?} already exists")));
            }
            match c.execute("UPDATE tag SET name = ?2 WHERE id = ?1", params![id, name])? {
                0 => Err(CoreError::NotFound("tag")),
                _ => Ok(()),
            }
        })
    }

    #[napi]
    pub fn set_tag_color(&self, id: String, color: Option<String>) -> Result<()> {
        self.with_conn(|c| {
            let color = clean_color(color)?;
            match c.execute("UPDATE tag SET color = ?2 WHERE id = ?1", params![id, color])? {
                0 => Err(CoreError::NotFound("tag")),
                _ => Ok(()),
            }
        })
    }

    /// Delete a tag; cards keep existing, they just lose the tag.
    #[napi]
    pub fn delete_tag(&self, id: String) -> Result<()> {
        self.with_conn(|c| {
            c.execute("DELETE FROM tag WHERE id = ?1", [id])?;
            Ok(())
        })
    }
}
