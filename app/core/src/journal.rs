//! Journal: one entry per calendar day (YYYY-MM-DD, in the user's local time,
//! decided by the renderer). Empty entries are deleted so "has entry" stays meaningful.

use crate::{CoreError, CoreResult, Vault, now_ms};
use napi::Result;
use napi_derive::napi;
use rusqlite::{Connection, OptionalExtension, params};

/// A day with only an image or an embed has no plain text but is not empty.
fn has_blocks(content: &str) -> bool {
    content.contains("\"type\":\"image\"") || content.contains("\"type\":\"embed\"")
}

/// Replace a journal day's links to cards with those in its content.
pub(crate) fn sync_journal_links(c: &Connection, date: &str, content: &str) -> CoreResult<()> {
    c.execute("DELETE FROM journal_link WHERE date = ?1", [date])?;
    for to in crate::cards::linked_ids(content) {
        c.execute("INSERT OR IGNORE INTO journal_link (date, to_id) SELECT ?1, id FROM card WHERE id = ?2", params![date, to])?;
    }
    Ok(())
}

/// Build journal_link for entries written before it existed (once per vault).
pub(crate) fn backfill_journal_links(c: &Connection) -> CoreResult<()> {
    let done: Option<String> = c.query_row("SELECT value FROM setting WHERE key = 'internal.journalLinks'", [], |r| r.get(0)).optional()?;
    if done.is_some() {
        return Ok(());
    }
    let mut stmt = c.prepare("SELECT date, content FROM journal")?;
    let rows: Vec<(String, String)> = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
    for (date, content) in rows {
        sync_journal_links(c, &date, &content)?;
    }
    c.execute("INSERT OR REPLACE INTO setting (key, value) VALUES ('internal.journalLinks', 'true')", [])?;
    Ok(())
}

#[napi(object)]
pub struct JournalEntry {
    pub date: String,
    pub content: String,
    pub plain_text: String,
    pub updated_at: i64,
}

pub(crate) fn check_date(date: &str) -> CoreResult<()> {
    let b = date.as_bytes();
    let digits = |r: std::ops::Range<usize>| b[r].iter().all(u8::is_ascii_digit);
    let ok = b.len() == 10 && b[4] == b'-' && b[7] == b'-' && digits(0..4) && digits(5..7) && digits(8..10) && {
        let m: u32 = date[5..7].parse().unwrap_or(0);
        let d: u32 = date[8..10].parse().unwrap_or(0);
        (1..=12).contains(&m) && (1..=31).contains(&d)
    };
    if ok { Ok(()) } else { Err(CoreError::Invalid(format!("invalid date {date:?}, expected YYYY-MM-DD"))) }
}

#[napi]
impl Vault {
    #[napi]
    pub fn get_journal(&self, date: String) -> Result<Option<JournalEntry>> {
        self.with_conn(|c| {
            check_date(&date)?;
            Ok(c.query_row(
                "SELECT date, content, plain_text, updated_at FROM journal WHERE date = ?1",
                [&date],
                |r| Ok(JournalEntry { date: r.get(0)?, content: r.get(1)?, plain_text: r.get(2)?, updated_at: r.get(3)? }),
            )
            .optional()?)
        })
    }

    /// Save a day's entry. If `plain_text` is blank the entry is removed and `None` returned.
    #[napi]
    pub fn save_journal(&self, date: String, content: String, plain_text: String) -> Result<Option<JournalEntry>> {
        self.with_conn(|c| {
            check_date(&date)?;
            if plain_text.trim().is_empty() && crate::cards::linked_ids(&content).is_empty() && !has_blocks(&content) {
                c.execute("DELETE FROM journal WHERE date = ?1", [&date])?;
                return Ok(None);
            }
            let now = now_ms();
            c.execute(
                "INSERT INTO journal (date, content, plain_text, updated_at) VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(date) DO UPDATE SET content = excluded.content,
                    plain_text = excluded.plain_text, updated_at = excluded.updated_at",
                params![date, content, plain_text, now],
            )?;
            sync_journal_links(c, &date, &content)?;
            Ok(Some(JournalEntry { date, content, plain_text, updated_at: now }))
        })
    }

    /// Journal days whose entry links to (mentions or embeds) this card, newest first.
    #[napi]
    pub fn list_journal_backlinks(&self, card_id: String) -> Result<Vec<String>> {
        self.with_conn(|c| {
            let mut stmt = c.prepare_cached("SELECT date FROM journal_link WHERE to_id = ?1 ORDER BY date DESC")?;
            let rows = stmt.query_map([card_id], |r| r.get(0))?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
    }

    /// Dates in [from, to] (inclusive) that have an entry, ascending.
    #[napi]
    pub fn list_journal_dates(&self, from: String, to: String) -> Result<Vec<String>> {
        self.with_conn(|c| {
            check_date(&from)?;
            check_date(&to)?;
            let mut stmt = c.prepare_cached("SELECT date FROM journal WHERE date BETWEEN ?1 AND ?2 ORDER BY date")?;
            let rows = stmt.query_map([from, to], |r| r.get(0))?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
    }
}
