//! Unlinked mentions: cards and journal days whose text names a card (its title, as
//! a whole word or phrase) without linking to it.

use crate::{CoreResult, Vault};
use napi::Result;
use napi_derive::napi;
use rusqlite::{Connection, OptionalExtension, params};

#[napi(object)]
pub struct Mention {
    /// "card" | "journal"
    pub source: String,
    /// Card id or journal date.
    pub ref_id: String,
    /// Card title or journal date.
    pub title: String,
    /// Text around the mention.
    pub excerpt: String,
}

const MAX: usize = 100;

/// Byte range of the first whole-word, case-insensitive occurrence of `needle` in `text`.
pub(crate) fn find_word(text: &str, needle: &str) -> Option<(usize, usize)> {
    let lower = text.to_lowercase();
    let n = needle.to_lowercase();
    if n.is_empty() || lower.len() != text.len() {
        // Lowercasing changed byte lengths (rare scripts): fall back to an exact-case search.
        return find_exact_word(text, needle);
    }
    let mut from = 0;
    while let Some(i) = lower[from..].find(&n) {
        let start = from + i;
        let end = start + n.len();
        let before = text[..start].chars().next_back();
        let after = text[end..].chars().next();
        if !before.is_some_and(char::is_alphanumeric) && !after.is_some_and(char::is_alphanumeric) {
            return Some((start, end));
        }
        from = start + n.chars().next().map_or(1, char::len_utf8);
    }
    None
}

fn find_exact_word(text: &str, needle: &str) -> Option<(usize, usize)> {
    let mut from = 0;
    while let Some(i) = text[from..].find(needle) {
        let start = from + i;
        let end = start + needle.len();
        if !text[..start].chars().next_back().is_some_and(char::is_alphanumeric) && !text[end..].chars().next().is_some_and(char::is_alphanumeric) {
            return Some((start, end));
        }
        from = end;
    }
    None
}

fn excerpt(text: &str, (start, end): (usize, usize)) -> String {
    let flat: String = text.chars().map(|c| if c == '\n' { ' ' } else { c }).collect();
    let pre: String = flat[..start].chars().rev().take(48).collect::<Vec<_>>().into_iter().rev().collect();
    let post: String = flat[end..].chars().take(64).collect();
    format!("{}{}[[{}]]{}{}", if pre.len() < start { "…" } else { "" }, pre, &flat[start..end], post, if end + post.len() < flat.len() { "…" } else { "" })
}

fn mentions(c: &Connection, card_id: &str) -> CoreResult<Vec<Mention>> {
    let title: Option<String> = c.query_row("SELECT title FROM card WHERE id = ?1", [card_id], |r| r.get(0)).optional()?;
    let title = title.unwrap_or_default();
    let title = title.trim();
    // Very short titles would match everywhere.
    if title.chars().count() < 3 {
        return Ok(Vec::new());
    }
    let mut out = Vec::new();
    let mut stmt = c.prepare(
        "SELECT id, title, plain_text FROM card
         WHERE trashed_at IS NULL AND id != ?1 AND instr(lower(plain_text), lower(?2)) > 0
           AND id NOT IN (SELECT from_id FROM card_link WHERE to_id = ?1)
         ORDER BY updated_at DESC LIMIT 500",
    )?;
    let rows: Vec<(String, String, String)> = stmt.query_map(params![card_id, title], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<rusqlite::Result<_>>()?;
    for (id, t, text) in rows {
        if let Some(at) = find_word(&text, title) {
            out.push(Mention { source: "card".into(), ref_id: id, title: t, excerpt: excerpt(&text, at) });
        }
        if out.len() >= MAX {
            return Ok(out);
        }
    }
    let mut stmt = c.prepare(
        "SELECT date, plain_text FROM journal
         WHERE instr(lower(plain_text), lower(?2)) > 0
           AND date NOT IN (SELECT date FROM journal_link WHERE to_id = ?1)
         ORDER BY date DESC LIMIT 500",
    )?;
    let rows: Vec<(String, String)> = stmt.query_map(params![card_id, title], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
    for (date, text) in rows {
        if let Some(at) = find_word(&text, title) {
            out.push(Mention { source: "journal".into(), ref_id: date.clone(), title: date, excerpt: excerpt(&text, at) });
        }
        if out.len() >= MAX {
            break;
        }
    }
    Ok(out)
}

#[napi]
impl Vault {
    /// Cards and journal days that name this card (its title) without linking to it.
    #[napi]
    pub fn list_unlinked_mentions(&self, card_id: String) -> Result<Vec<Mention>> {
        self.with_conn(|c| mentions(c, &card_id))
    }
}
