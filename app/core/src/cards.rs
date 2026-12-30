//! Cards: the core note unit. Content is an editor document (JSON) that the core
//! treats as opaque; `plain_text` is derived by the renderer for search.
//!
//! A card may be backed by a file (a "media card": PDF, audio or video). Its
//! `content` then holds the user's notes about the file, `doc_text` holds text
//! extracted from the document for search, and `media_position` remembers the
//! page or playback time.

use crate::tags::{CARD_TAGS_JSON, TagRef, card_tags, parse_tags};
use crate::{CoreError, CoreResult, Vault, new_id, now_ms};
use napi::Result;
use napi_derive::napi;
use rusqlite::{Connection, OptionalExtension, Row, params};

/// Max extracted document text stored per card (keeps the FTS index sane).
const MAX_DOC_TEXT: usize = 4_000_000;

#[napi(object)]
pub struct CardSummary {
    pub id: String,
    pub title: String,
    /// Search hit context (with [[ ]] around matches) or the start of the card text.
    pub excerpt: String,
    pub tags: Vec<TagRef>,
    /// "note" | "pdf" | "audio" | "video" | "web" | "file"
    pub kind: String,
    pub file_id: Option<String>,
    /// Web cards: the page URL.
    pub url: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
    pub trashed_at: Option<i64>,
}

#[napi(object)]
pub struct Card {
    pub id: String,
    pub title: String,
    pub content: String,
    pub plain_text: String,
    pub tags: Vec<TagRef>,
    pub kind: String,
    pub file_id: Option<String>,
    pub file_name: Option<String>,
    pub file_mime: Option<String>,
    pub file_size: Option<f64>,
    pub media_position: Option<f64>,
    /// Web cards: the page URL and JSON metadata (site, description, image/favicon/archive file ids).
    pub url: Option<String>,
    pub web_meta: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub trashed_at: Option<i64>,
}

#[napi(object)]
pub struct CardInput {
    pub title: Option<String>,
    pub content: Option<String>,
    pub plain_text: Option<String>,
    /// Only on create: back the card by this vault file.
    pub file_id: Option<String>,
    /// Text extracted from the backing document, for search.
    pub doc_text: Option<String>,
    /// Only on create: make this a web card for the URL (http/https).
    pub url: Option<String>,
    /// Web card metadata (JSON object).
    pub web_meta: Option<String>,
    /// Only on create (imports): keep the original times (ms since epoch).
    pub created_at: Option<f64>,
    pub updated_at: Option<f64>,
}

#[napi(string_enum = "lowercase")]
pub enum CardSort {
    Updated,
    Created,
    Title,
}

#[napi(object)]
pub struct ListCardsOptions {
    pub limit: Option<u32>,
    /// Only cards with this tag.
    pub tag_id: Option<String>,
    pub sort: Option<CardSort>,
    /// List the trash instead of live cards.
    pub trashed: Option<bool>,
    /// "note" | "pdf" | "media" (audio + video) | "web"; omitted = all.
    pub kind: Option<String>,
}

/// SQL expression for a card's kind; needs `LEFT JOIN file f ON f.id = card.file_id`.
pub(crate) const KIND_SQL: &str = "CASE
    WHEN card.url IS NOT NULL THEN 'web'
    WHEN EXISTS (SELECT 1 FROM program p WHERE p.card_id = card.id) THEN 'program'
    WHEN card.file_id IS NULL THEN 'note'
    WHEN f.mime = 'application/pdf' THEN 'pdf'
    WHEN f.mime LIKE 'audio/%' THEN 'audio'
    WHEN f.mime LIKE 'video/%' THEN 'video'
    ELSE 'file' END";

fn kind_filter(kind: &Option<String>) -> CoreResult<&'static str> {
    Ok(match kind.as_deref() {
        None | Some("") | Some("all") => "1",
        Some("note") => "card.file_id IS NULL AND card.url IS NULL AND NOT EXISTS (SELECT 1 FROM program p WHERE p.card_id = card.id)",
        Some("program") => "EXISTS (SELECT 1 FROM program p WHERE p.card_id = card.id)",
        Some("web") => "card.url IS NOT NULL",
        Some("pdf") => "f.mime = 'application/pdf'",
        Some("media") => "(f.mime LIKE 'audio/%' OR f.mime LIKE 'video/%')",
        Some(other) => return Err(CoreError::Invalid(format!("unknown card kind filter {other:?}"))),
    })
}

fn order_by(sort: &Option<CardSort>, trashed: bool) -> &'static str {
    match (sort, trashed) {
        (_, true) => "card.trashed_at DESC",
        (Some(CardSort::Created), _) => "card.created_at DESC",
        (Some(CardSort::Title), _) => "card.title = '' , card.title COLLATE FOLD ASC",
        _ => "card.updated_at DESC",
    }
}

fn summary(r: &Row) -> rusqlite::Result<CardSummary> {
    Ok(CardSummary {
        id: r.get(0)?,
        title: r.get(1)?,
        excerpt: r.get(2)?,
        tags: parse_tags(&r.get::<_, String>(3)?),
        created_at: r.get(4)?,
        updated_at: r.get(5)?,
        trashed_at: r.get(6)?,
        kind: r.get(7)?,
        file_id: r.get(8)?,
        url: r.get(9)?,
    })
}

/// Turn free text into a safe FTS5 query: every word is quoted and prefix-matched.
fn fts_query(input: &str) -> Option<String> {
    let terms: Vec<String> = input
        .split_whitespace()
        .map(|w| format!("\"{}\"*", w.replace('"', "\"\"")))
        .collect();
    if terms.is_empty() { None } else { Some(terms.join(" ")) }
}

/// Web card URLs: absolute http(s), no whitespace, reasonable length.
fn clean_url(url: &str) -> CoreResult<String> {
    let u = url.trim();
    let lower = u.to_ascii_lowercase();
    let ok = (lower.starts_with("http://") || lower.starts_with("https://"))
        && u.len() > 8
        && u.len() <= 4096
        && !u.chars().any(|c| c.is_whitespace() || c.is_control());
    if ok { Ok(u.to_string()) } else { Err(CoreError::Invalid("a web card needs an http(s) URL".into())) }
}

/// Web metadata must be a JSON object (or empty), at most 64 KB.
fn clean_web_meta(meta: &str) -> CoreResult<String> {
    if meta.is_empty() {
        return Ok(String::new());
    }
    if meta.len() > 64 * 1024 {
        return Err(CoreError::Invalid("web metadata is too large".into()));
    }
    match serde_json::from_str::<serde_json::Value>(meta) {
        Ok(v) if v.is_object() => Ok(v.to_string()),
        _ => Err(CoreError::Invalid("web metadata must be a JSON object".into())),
    }
}

fn cap_doc_text(text: String) -> String {
    if text.len() <= MAX_DOC_TEXT {
        return text;
    }
    let mut end = MAX_DOC_TEXT;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    text[..end].to_string()
}

fn load_card(c: &Connection, id: &str) -> CoreResult<Option<Card>> {
    let card = c
        .query_row(
            &format!(
                "SELECT card.id, card.title, card.content, card.plain_text, card.created_at, card.updated_at,
                        card.trashed_at, {KIND_SQL}, card.file_id, f.name, f.mime, f.size, card.media_position, card.url, card.web_meta
                 FROM card LEFT JOIN file f ON f.id = card.file_id WHERE card.id = ?1"
            ),
            [id],
            |r| {
                Ok(Card {
                    id: r.get(0)?,
                    title: r.get(1)?,
                    content: r.get(2)?,
                    plain_text: r.get(3)?,
                    tags: Vec::new(),
                    created_at: r.get(4)?,
                    updated_at: r.get(5)?,
                    trashed_at: r.get(6)?,
                    kind: r.get(7)?,
                    file_id: r.get(8)?,
                    file_name: r.get(9)?,
                    file_mime: r.get(10)?,
                    file_size: r.get::<_, Option<i64>>(11)?.map(|n| n as f64),
                    media_position: r.get(12)?,
                    url: r.get(13)?,
                    web_meta: r.get(14)?,
                })
            },
        )
        .optional()?;
    match card {
        Some(mut card) => {
            card.tags = card_tags(c, id)?;
            Ok(Some(card))
        }
        None => Ok(None),
    }
}

/// Ids of cards mentioned in an editor document: `cardLink` nodes and embedded
/// cards (`{"type": "embed", "attrs": {"kind": "card", "id": …}}`).
pub(crate) fn linked_ids(content: &str) -> Vec<String> {
    fn walk(v: &serde_json::Value, out: &mut Vec<String>) {
        match v {
            serde_json::Value::Object(map) => {
                let kind = map.get("type").and_then(|t| t.as_str());
                let embedded_card = kind == Some("embed")
                    && map.get("attrs").and_then(|a| a.get("kind")).and_then(|k| k.as_str()) == Some("card");
                if kind == Some("cardLink") || embedded_card {
                    if let Some(id) = map.get("attrs").and_then(|a| a.get("id")).and_then(|i| i.as_str()) {
                        if !out.iter().any(|x| x == id) {
                            out.push(id.to_string());
                        }
                    }
                }
                if let Some(children) = map.get("content") {
                    walk(children, out);
                }
            }
            serde_json::Value::Array(items) => items.iter().for_each(|i| walk(i, out)),
            _ => {}
        }
    }
    let mut out = Vec::new();
    if let Ok(v) = serde_json::from_str::<serde_json::Value>(content) {
        walk(&v, &mut out);
    }
    out
}

/// Replace a card's outgoing links with those found in its content (only to cards that exist).
pub(crate) fn sync_links(c: &Connection, from_id: &str, content: &str) -> CoreResult<()> {
    c.execute("DELETE FROM card_link WHERE from_id = ?1", [from_id])?;
    for to in linked_ids(content) {
        if to != from_id {
            c.execute(
                "INSERT OR IGNORE INTO card_link (from_id, to_id) SELECT ?1, id FROM card WHERE id = ?2",
                params![from_id, to],
            )?;
        }
    }
    Ok(())
}

fn require_card(c: &Connection, id: &str) -> CoreResult<Card> {
    load_card(c, id)?.ok_or(CoreError::NotFound("card"))
}

fn empty_options() -> ListCardsOptions {
    ListCardsOptions { limit: None, tag_id: None, sort: None, trashed: None, kind: None }
}

#[napi]
impl Vault {
    #[napi]
    pub fn list_cards(&self, options: Option<ListCardsOptions>) -> Result<Vec<CardSummary>> {
        let opts = options.unwrap_or_else(empty_options);
        let trashed = opts.trashed.unwrap_or(false);
        let limit = opts.limit.unwrap_or(1000).min(10_000);
        self.with_conn(|c| {
            let sql = format!(
                "SELECT card.id, card.title,
                        substr(CASE WHEN card.plain_text != '' THEN card.plain_text ELSE card.doc_text END, 1, 160),
                        {CARD_TAGS_JSON}, card.created_at, card.updated_at, card.trashed_at, {KIND_SQL}, card.file_id, card.url
                 FROM card LEFT JOIN file f ON f.id = card.file_id
                 WHERE (card.trashed_at IS NOT NULL) = ?1
                   AND (?2 IS NULL OR EXISTS (SELECT 1 FROM card_tag WHERE card_id = card.id AND tag_id = ?2))
                   AND {}
                 ORDER BY {} LIMIT ?3",
                kind_filter(&opts.kind)?,
                order_by(&opts.sort, trashed)
            );
            let mut stmt = c.prepare_cached(&sql)?;
            let rows = stmt.query_map(params![trashed, opts.tag_id, limit], summary)?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
    }

    /// Full-text search over titles, notes and document text, best matches first.
    #[napi]
    pub fn search_cards(&self, query: String, options: Option<ListCardsOptions>) -> Result<Vec<CardSummary>> {
        let Some(q) = fts_query(&query) else { return self.list_cards(options) };
        let opts = options.unwrap_or_else(empty_options);
        let limit = opts.limit.unwrap_or(200).min(1_000);
        self.with_conn(|c| {
            let sql = format!(
                "SELECT card.id, card.title, snippet(card_fts, -1, '[[', ']]', '…', 16), {CARD_TAGS_JSON},
                        card.created_at, card.updated_at, card.trashed_at, {KIND_SQL}, card.file_id, card.url
                 FROM card_fts JOIN card ON card.rowid = card_fts.rowid
                 LEFT JOIN file f ON f.id = card.file_id
                 WHERE card_fts MATCH ?1
                   AND (card.trashed_at IS NOT NULL) = ?2
                   AND (?3 IS NULL OR EXISTS (SELECT 1 FROM card_tag WHERE card_id = card.id AND tag_id = ?3))
                   AND {}
                 ORDER BY bm25(card_fts, 4.0, 1.0, 0.5) LIMIT ?4",
                kind_filter(&opts.kind)?
            );
            let mut stmt = c.prepare_cached(&sql)?;
            let rows = stmt.query_map(params![q, opts.trashed.unwrap_or(false), opts.tag_id, limit], summary)?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
    }

    #[napi]
    pub fn get_card(&self, id: String) -> Result<Option<Card>> {
        self.with_conn(|c| load_card(c, &id))
    }

    #[napi]
    pub fn create_card(&self, input: CardInput) -> Result<Card> {
        let id = new_id();
        self.with_tx(|c| {
            if let Some(file_id) = &input.file_id {
                let exists = c.query_row("SELECT 1 FROM file WHERE id = ?1", [file_id], |_| Ok(true)).optional()?.is_some();
                if !exists {
                    return Err(CoreError::NotFound("file"));
                }
            }
            c.execute(
                "INSERT INTO card (id, title, content, plain_text, file_id, doc_text, created_at, updated_at, url, web_meta)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, coalesce(?10, ?7), ?8, ?9)",
                params![
                    id,
                    input.title.unwrap_or_default(),
                    input.content.clone().unwrap_or_default(),
                    input.plain_text.unwrap_or_default(),
                    input.file_id,
                    cap_doc_text(input.doc_text.unwrap_or_default()),
                    input.created_at.filter(|t| t.is_finite() && *t > 0.0).map(|t| t as i64).unwrap_or_else(now_ms),
                    input.url.as_deref().map(clean_url).transpose()?,
                    clean_web_meta(input.web_meta.as_deref().unwrap_or(""))?,
                    input.updated_at.filter(|t| t.is_finite() && *t > 0.0).map(|t| t as i64)
                ],
            )?;
            if let Some(content) = &input.content {
                sync_links(c, &id, content)?;
            }
            require_card(c, &id)
        })
    }

    /// Update the given fields; omitted fields are left unchanged. The backing file can't change.
    #[napi]
    pub fn update_card(&self, id: String, patch: CardInput) -> Result<Card> {
        self.with_tx(|c| {
            let changed = c.execute(
                "UPDATE card SET
                    title      = coalesce(?2, title),
                    content    = coalesce(?3, content),
                    plain_text = coalesce(?4, plain_text),
                    doc_text   = coalesce(?6, doc_text),
                    web_meta   = coalesce(?7, web_meta),
                    updated_at = ?5
                 WHERE id = ?1",
                params![id, patch.title, patch.content, patch.plain_text, now_ms(), patch.doc_text.map(cap_doc_text), patch.web_meta.as_deref().map(clean_web_meta).transpose()?],
            )?;
            if changed == 0 {
                return Err(CoreError::NotFound("card"));
            }
            if let Some(content) = &patch.content {
                sync_links(c, &id, content)?;
            }
            require_card(c, &id)
        })
    }

    /// The (non-trashed) web card for a URL, if one exists — to avoid saving a page twice.
    #[napi]
    pub fn find_card_by_url(&self, url: String) -> Result<Option<String>> {
        self.with_conn(|c| {
            Ok(c.query_row(
                "SELECT id FROM card WHERE url = ?1 AND trashed_at IS NULL ORDER BY updated_at DESC LIMIT 1",
                [url.trim()],
                |r| r.get(0),
            )
            .optional()?)
        })
    }

    /// Remember the PDF page / playback time. Does not bump `updated_at`.
    #[napi]
    pub fn set_media_position(&self, id: String, position: f64) -> Result<()> {
        self.with_conn(|c| {
            if !position.is_finite() || position < 0.0 {
                return Err(CoreError::Invalid("invalid position".into()));
            }
            match c.execute("UPDATE card SET media_position = ?2 WHERE id = ?1", params![id, position])? {
                0 => Err(CoreError::NotFound("card")),
                _ => Ok(()),
            }
        })
    }

    /// Cards (not trashed) whose content links to this card, most recently edited first.
    #[napi]
    pub fn list_backlinks(&self, card_id: String) -> Result<Vec<CardSummary>> {
        self.with_conn(|c| {
            let sql = format!(
                "SELECT card.id, card.title,
                        substr(CASE WHEN card.plain_text != '' THEN card.plain_text ELSE card.doc_text END, 1, 160),
                        {CARD_TAGS_JSON}, card.created_at, card.updated_at, card.trashed_at, {KIND_SQL}, card.file_id, card.url
                 FROM card_link l JOIN card ON card.id = l.from_id LEFT JOIN file f ON f.id = card.file_id
                 WHERE l.to_id = ?1 AND card.trashed_at IS NULL
                 ORDER BY card.updated_at DESC"
            );
            let mut stmt = c.prepare_cached(&sql)?;
            let rows = stmt.query_map([card_id], summary)?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
    }

    /// Set a card's "last edited" time (imports keep the original).
    #[napi]
    pub fn set_card_updated_at(&self, id: String, updated_at: f64) -> Result<()> {
        self.with_conn(|c| {
            if !updated_at.is_finite() || updated_at <= 0.0 {
                return Err(CoreError::Invalid("invalid time".into()));
            }
            c.execute("UPDATE card SET updated_at = ?2 WHERE id = ?1", params![id, updated_at as i64])?;
            Ok(())
        })
    }

    /// Move a card to the trash (soft delete).
    #[napi]
    pub fn trash_card(&self, id: String) -> Result<()> {
        self.with_conn(|c| {
            match c.execute("UPDATE card SET trashed_at = ?2 WHERE id = ?1 AND trashed_at IS NULL", params![id, now_ms()])? {
                0 => Err(CoreError::NotFound("card")),
                _ => Ok(()),
            }
        })
    }

    #[napi]
    pub fn restore_card(&self, id: String) -> Result<()> {
        self.with_conn(|c| {
            match c.execute("UPDATE card SET trashed_at = NULL WHERE id = ?1 AND trashed_at IS NOT NULL", [id])? {
                0 => Err(CoreError::NotFound("trashed card")),
                _ => Ok(()),
            }
        })
    }

    /// Permanently delete a card that is already in the trash.
    #[napi]
    pub fn delete_card_forever(&self, id: String) -> Result<()> {
        self.with_conn(|c| {
            match c.execute("DELETE FROM card WHERE id = ?1 AND trashed_at IS NOT NULL", [id])? {
                0 => Err(CoreError::NotFound("trashed card")),
                _ => crate::properties::prune_relations(c),
            }
        })
    }

    /// Permanently delete everything in the trash. Returns how many cards were removed.
    #[napi]
    pub fn empty_trash(&self) -> Result<u32> {
        self.with_conn(|c| {
            let n = c.execute("DELETE FROM card WHERE trashed_at IS NOT NULL", [])? as u32;
            crate::properties::prune_relations(c)?;
            Ok(n)
        })
    }
}
