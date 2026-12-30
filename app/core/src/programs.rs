//! Programs: cards whose body is code (a React component in JSX/TypeScript, or an
//! HTML page) that the app runs in a sandbox. The program keeps its own small
//! JSON state in `data`. Compilation happens in the UI; the core only stores.

use crate::{CoreError, CoreResult, Vault, new_id, now_ms};
use napi::Result;
use napi_derive::napi;
use rusqlite::{Connection, OptionalExtension, params};

const MAX_SOURCE: usize = 1024 * 1024;
const MAX_DATA: usize = 1024 * 1024;

#[napi(object)]
pub struct Program {
    pub card_id: String,
    /// "jsx" | "html"
    pub language: String,
    pub source: String,
    pub css: String,
    /// JSON object.
    pub data: String,
    pub updated_at: i64,
    /// More source files: JSON {"utils.ts": "…"} (imported from the main file as "./utils").
    pub files: String,
    /// Vault data the user granted: JSON [{"name": "books", "tagId": "…"}].
    pub inputs: String,
}

fn load(c: &Connection, card_id: &str) -> CoreResult<Option<Program>> {
    Ok(c
        .query_row(
            "SELECT card_id, language, source, css, data, updated_at, files, inputs FROM program WHERE card_id = ?1",
            [card_id],
            |r| {
                Ok(Program {
                    card_id: r.get(0)?,
                    language: r.get(1)?,
                    source: r.get(2)?,
                    css: r.get(3)?,
                    data: r.get(4)?,
                    updated_at: r.get(5)?,
                    files: r.get(6)?,
                    inputs: r.get(7)?,
                })
            },
        )
        .optional()?)
}

fn check(language: &str, source: &str, css: &str) -> CoreResult<()> {
    if !matches!(language, "jsx" | "html") {
        return Err(CoreError::Invalid(format!("unknown program language {language:?}")));
    }
    if source.len() > MAX_SOURCE || css.len() > MAX_SOURCE {
        return Err(CoreError::Invalid("program is too large (1 MB max)".into()));
    }
    Ok(())
}

/// Extra source files: names like "utils.ts" or "lib/math.tsx", 2.5 MB in all.
fn clean_files(files: Option<&str>) -> CoreResult<String> {
    let Some(raw) = files.filter(|s| !s.trim().is_empty()) else { return Ok("{}".into()) };
    let v: serde_json::Value = serde_json::from_str(raw).map_err(|_| CoreError::Invalid("program files must be JSON".into()))?;
    let obj = v.as_object().ok_or_else(|| CoreError::Invalid("program files must be a JSON object".into()))?;
    if obj.len() > 50 {
        return Err(CoreError::Invalid("a program has at most 50 extra files".into()));
    }
    let mut total = 0;
    for (name, body) in obj {
        let ok = !name.is_empty()
            && name.len() <= 120
            && !name.starts_with('/')
            && !name.split('/').any(|seg| seg.is_empty() || seg == "." || seg == "..")
            && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | '/'));
        if !ok {
            return Err(CoreError::Invalid(format!("invalid file name {name:?}")));
        }
        let s = body.as_str().ok_or_else(|| CoreError::Invalid(format!("{name}: file content must be text")))?;
        total += s.len();
    }
    if total > 2_500_000 {
        return Err(CoreError::Invalid("program files are too large (2.5 MB max)".into()));
    }
    Ok(v.to_string())
}

/// Data granted to a program: [{"name": "books", "tagId": "…"}].
fn clean_inputs(c: &Connection, inputs: &str) -> CoreResult<String> {
    let v: serde_json::Value = serde_json::from_str(inputs).map_err(|_| CoreError::Invalid("program inputs must be JSON".into()))?;
    let items = v.as_array().ok_or_else(|| CoreError::Invalid("program inputs must be a list".into()))?;
    let mut out = Vec::new();
    for it in items.iter().take(20) {
        let name = it.get("name").and_then(|x| x.as_str()).map(str::trim).unwrap_or("");
        let tag = it.get("tagId").and_then(|x| x.as_str()).unwrap_or("");
        if name.is_empty() || name.len() > 60 || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
            return Err(CoreError::Invalid(format!("invalid input name {name:?} (letters, digits, _)")));
        }
        let exists = c.query_row("SELECT 1 FROM tag WHERE id = ?1", [tag], |_| Ok(())).optional()?.is_some();
        if !exists {
            return Err(CoreError::NotFound("tag"));
        }
        out.push(serde_json::json!({ "name": name, "tagId": tag }));
    }
    Ok(serde_json::Value::Array(out).to_string())
}

#[napi]
impl Vault {
    /// Create a program card (a card plus its code).
    #[napi]
    pub fn create_program(&self, title: String, language: String, source: String, css: Option<String>, files: Option<String>) -> Result<Program> {
        let css = css.unwrap_or_default();
        self.with_tx(|tx| {
            check(&language, &source, &css)?;
            let files = clean_files(files.as_deref())?;
            let id = new_id();
            let now = now_ms();
            tx.execute(
                "INSERT INTO card (id, title, content, plain_text, doc_text, created_at, updated_at) VALUES (?1, ?2, '', '', ?3, ?4, ?4)",
                params![id, title.trim(), source, now],
            )?;
            tx.execute(
                "INSERT INTO program (card_id, language, source, css, data, updated_at, files) VALUES (?1, ?2, ?3, ?4, '{}', ?5, ?6)",
                params![id, language, source, css, now, files],
            )?;
            load(tx, &id)?.ok_or(CoreError::NotFound("program"))
        })
    }

    #[napi]
    pub fn get_program(&self, card_id: String) -> Result<Option<Program>> {
        self.with_conn(|c| load(c, &card_id))
    }

    /// Save a program's code. Its source is also the card's searchable text.
    #[napi]
    pub fn save_program(&self, card_id: String, language: String, source: String, css: String, files: Option<String>) -> Result<Program> {
        self.with_tx(|tx| {
            check(&language, &source, &css)?;
            let now = now_ms();
            let n = match &files {
                Some(f) => tx.execute(
                    "UPDATE program SET language = ?2, source = ?3, css = ?4, updated_at = ?5, files = ?6 WHERE card_id = ?1",
                    params![card_id, language, source, css, now, clean_files(Some(f))?],
                )?,
                None => tx.execute(
                    "UPDATE program SET language = ?2, source = ?3, css = ?4, updated_at = ?5 WHERE card_id = ?1",
                    params![card_id, language, source, css, now],
                )?,
            };
            if n == 0 {
                return Err(CoreError::NotFound("program"));
            }
            tx.execute("UPDATE card SET doc_text = ?2, updated_at = ?3 WHERE id = ?1", params![card_id, source, now])?;
            load(tx, &card_id)?.ok_or(CoreError::NotFound("program"))
        })
    }

    /// Grant (or take back) vault data to a program: the cards of chosen tags.
    #[napi]
    pub fn set_program_inputs(&self, card_id: String, inputs: String) -> Result<Program> {
        self.with_conn(|c| {
            let json = clean_inputs(c, &inputs)?;
            match c.execute("UPDATE program SET inputs = ?2 WHERE card_id = ?1", params![card_id, json])? {
                0 => Err(CoreError::NotFound("program")),
                _ => load(c, &card_id)?.ok_or(CoreError::NotFound("program")),
            }
        })
    }

    /// Replace a program's saved state (JSON object, 1 MB max).
    #[napi]
    pub fn set_program_data(&self, card_id: String, data: String) -> Result<()> {
        self.with_conn(|c| {
            if data.len() > MAX_DATA {
                return Err(CoreError::Invalid("program data is too large (1 MB max)".into()));
            }
            match serde_json::from_str::<serde_json::Value>(&data) {
                Ok(v) if v.is_object() => {}
                _ => return Err(CoreError::Invalid("program data must be a JSON object".into())),
            }
            match c.execute("UPDATE program SET data = ?2 WHERE card_id = ?1", params![card_id, data])? {
                0 => Err(CoreError::NotFound("program")),
                _ => Ok(()),
            }
        })
    }
}
