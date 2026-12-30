//! Tasks (to-do items) across the journal and cards, and vault settings.
//!
//! A task is a `taskItem` node in a document. Tasks are addressed by their
//! position among the document's task items (depth-first, document order).

use crate::{CoreError, CoreResult, Vault, now_ms};
use napi::Result;
use napi_derive::napi;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::Value;

#[napi(object)]
pub struct TaskItem {
    /// "journal" | "card"
    pub source: String,
    /// The journal date or the card id.
    pub ref_id: String,
    /// The card's title, or the journal date.
    pub title: String,
    /// Position among the document's tasks.
    pub index: u32,
    pub text: String,
    pub checked: bool,
    /// Nesting level (0 = top-level task).
    pub depth: u32,
    pub updated_at: i64,
}

#[napi(object)]
pub struct TaskQuery {
    /// Include checked tasks (default false).
    pub done: Option<bool>,
    /// "journal" | "card" | omitted for both.
    pub source: Option<String>,
    pub limit: Option<u32>,
}

/// Inline text of a node (text, @links, formulas).
fn inline_text(v: &Value, out: &mut String) {
    match v.get("type").and_then(Value::as_str) {
        Some("text") => out.push_str(v.get("text").and_then(Value::as_str).unwrap_or("")),
        Some("cardLink") => {
            out.push('@');
            out.push_str(v.pointer("/attrs/title").and_then(Value::as_str).unwrap_or("Untitled"));
        }
        Some("inlineMath") => out.push_str(v.pointer("/attrs/latex").and_then(Value::as_str).unwrap_or("")),
        Some("hardBreak") => out.push(' '),
        _ => {
            if let Some(children) = v.get("content").and_then(Value::as_array) {
                for c in children {
                    inline_text(c, out);
                }
            }
        }
    }
}

/// (text, checked, depth) of every task in document order.
fn collect(v: &Value, depth: u32, out: &mut Vec<(String, bool, u32)>) {
    let is_task = v.get("type").and_then(Value::as_str) == Some("taskItem");
    let children = v.get("content").and_then(Value::as_array);
    if is_task {
        let mut text = String::new();
        if let Some(first) = children.and_then(|c| c.iter().find(|n| n.get("type").and_then(Value::as_str) == Some("paragraph"))) {
            inline_text(first, &mut text);
        }
        let checked = v.pointer("/attrs/checked").and_then(Value::as_bool).unwrap_or(false);
        out.push((text.split_whitespace().collect::<Vec<_>>().join(" "), checked, depth));
    }
    if let Some(children) = children {
        for c in children {
            collect(c, if is_task { depth + 1 } else { depth }, out);
        }
    }
}

/// Set the checked state of the `index`-th task. Returns false if there is no such task.
fn set_checked(v: &mut Value, index: u32, checked: bool, seen: &mut u32) -> bool {
    if v.get("type").and_then(Value::as_str) == Some("taskItem") {
        if *seen == index {
            if let Some(obj) = v.as_object_mut() {
                let attrs = obj.entry("attrs").or_insert_with(|| Value::Object(Default::default()));
                if let Some(a) = attrs.as_object_mut() {
                    a.insert("checked".into(), Value::Bool(checked));
                }
            }
            return true;
        }
        *seen += 1;
    }
    if let Some(children) = v.get_mut("content").and_then(Value::as_array_mut) {
        for c in children {
            if set_checked(c, index, checked, seen) {
                return true;
            }
        }
    }
    false
}

fn tasks_of(content: &str) -> Vec<(String, bool, u32)> {
    let mut out = Vec::new();
    if let Ok(v) = serde_json::from_str::<Value>(content) {
        collect(&v, 0, &mut out);
    }
    out
}

fn check_key(key: &str) -> CoreResult<()> {
    let ok = !key.is_empty() && key.len() <= 100 && !key.starts_with("internal.") && key.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'));
    if ok { Ok(()) } else { Err(CoreError::Invalid(format!("invalid setting key {key:?}"))) }
}

pub(crate) fn read_setting(c: &Connection, key: &str) -> CoreResult<Option<String>> {
    Ok(c.query_row("SELECT value FROM setting WHERE key = ?1", [key], |r| r.get(0)).optional()?)
}

#[napi]
impl Vault {
    /// Tasks in journal days (newest day first) and cards (recently edited first).
    #[napi]
    pub fn find_tasks(&self, query: Option<TaskQuery>) -> Result<Vec<TaskItem>> {
        let done = query.as_ref().and_then(|q| q.done).unwrap_or(false);
        let source = query.as_ref().and_then(|q| q.source.clone());
        let limit = query.as_ref().and_then(|q| q.limit).unwrap_or(2000) as usize;
        self.with_conn(|c| {
            let mut out = Vec::new();
            let push = |src: &str, ref_id: &str, title: &str, content: &str, updated_at: i64, out: &mut Vec<TaskItem>| {
                for (i, (text, checked, depth)) in tasks_of(content).into_iter().enumerate() {
                    if (checked && !done) || text.is_empty() {
                        continue;
                    }
                    out.push(TaskItem { source: src.into(), ref_id: ref_id.into(), title: title.into(), index: i as u32, text, checked, depth, updated_at });
                }
            };
            if source.as_deref() != Some("card") {
                let mut stmt = c.prepare("SELECT date, content, updated_at FROM journal WHERE instr(content, '\"taskItem\"') > 0 ORDER BY date DESC")?;
                let rows: Vec<(String, String, i64)> = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<rusqlite::Result<_>>()?;
                for (date, content, at) in rows {
                    push("journal", &date, &date, &content, at, &mut out);
                }
            }
            if source.as_deref() != Some("journal") {
                let mut stmt = c.prepare(
                    "SELECT id, title, content, updated_at FROM card WHERE trashed_at IS NULL AND instr(content, '\"taskItem\"') > 0 ORDER BY updated_at DESC",
                )?;
                let rows: Vec<(String, String, String, i64)> =
                    stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?.collect::<rusqlite::Result<_>>()?;
                for (id, title, content, at) in rows {
                    push("card", &id, &title, &content, at, &mut out);
                }
            }
            out.truncate(limit);
            Ok(out)
        })
    }

    /// Check or uncheck a task in its journal day or card.
    #[napi]
    pub fn set_task_checked(&self, source: String, ref_id: String, index: u32, checked: bool) -> Result<()> {
        self.with_tx(|tx| {
            let (sql_get, sql_set) = match source.as_str() {
                "journal" => ("SELECT content FROM journal WHERE date = ?1", "UPDATE journal SET content = ?2, updated_at = ?3 WHERE date = ?1"),
                "card" => ("SELECT content FROM card WHERE id = ?1", "UPDATE card SET content = ?2, updated_at = ?3 WHERE id = ?1"),
                _ => return Err(CoreError::Invalid(format!("unknown task source {source:?}"))),
            };
            let content: String = tx.query_row(sql_get, [&ref_id], |r| r.get(0)).optional()?.ok_or(CoreError::NotFound("task"))?;
            let mut doc: Value = serde_json::from_str(&content).map_err(|_| CoreError::Invalid("document is not valid".into()))?;
            if !set_checked(&mut doc, index, checked, &mut 0) {
                return Err(CoreError::NotFound("task"));
            }
            tx.execute(sql_set, params![ref_id, doc.to_string(), now_ms()])?;
            Ok(())
        })
    }

    /// A vault setting (JSON), or null.
    #[napi]
    pub fn get_setting(&self, key: String) -> Result<Option<String>> {
        self.with_conn(|c| {
            check_key(&key)?;
            read_setting(c, &key)
        })
    }

    /// Store (JSON) or clear (null) a vault setting.
    #[napi]
    pub fn set_setting(&self, key: String, value: Option<String>) -> Result<()> {
        self.with_conn(|c| {
            check_key(&key)?;
            match value {
                None => {
                    c.execute("DELETE FROM setting WHERE key = ?1", [&key])?;
                }
                Some(v) => {
                    if v.len() > 64 * 1024 || serde_json::from_str::<Value>(&v).is_err() {
                        return Err(CoreError::Invalid("setting value must be JSON (up to 64 KB)".into()));
                    }
                    c.execute("INSERT INTO setting (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value", params![key, v])?;
                }
            }
            Ok(())
        })
    }
}
