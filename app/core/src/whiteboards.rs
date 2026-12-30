//! Whiteboards: infinite canvases holding card instances, text, sections,
//! links to other boards, and connections between elements.
//!
//! A card can appear on many boards (once per board). Trashing a card hides its
//! instances; deleting it forever removes them (FK cascade).

use crate::{CoreError, CoreResult, Vault, new_id, now_ms};
use napi::Result;
use napi_derive::napi;
use rusqlite::{Connection, OptionalExtension, Row, params};

#[napi(object)]
pub struct Whiteboard {
    pub id: String,
    pub name: String,
    pub viewport_x: f64,
    pub viewport_y: f64,
    pub zoom: f64,
    pub created_at: i64,
    pub updated_at: i64,
    pub trashed_at: Option<i64>,
}

#[napi(object)]
pub struct WhiteboardSummary {
    pub id: String,
    pub name: String,
    pub card_count: u32,
    pub element_count: u32,
    pub updated_at: i64,
    pub trashed_at: Option<i64>,
}

#[napi(object)]
pub struct BoardElement {
    pub id: String,
    /// "card" | "text" | "section" | "whiteboard"
    pub kind: String,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    /// None: height follows content.
    pub h: Option<f64>,
    pub z: i64,
    pub text: String,
    pub color: Option<String>,
    pub card_id: Option<String>,
    pub card_title: Option<String>,
    pub card_content: Option<String>,
    pub card_plain_text: Option<String>,
    pub ref_whiteboard_id: Option<String>,
    pub ref_whiteboard_name: Option<String>,
    pub file_id: Option<String>,
    pub file_name: Option<String>,
    pub file_mime: Option<String>,
    pub file_size: Option<f64>,
    /// For card elements backed by a file (PDF/audio/video cards).
    pub card_file_id: Option<String>,
    pub card_file_mime: Option<String>,
    /// PDF page / playback time last viewed (for previews).
    pub card_media_position: Option<f64>,
    /// Web cards: URL and metadata JSON (for previews).
    pub card_url: Option<String>,
    pub card_web_meta: Option<String>,
    /// The card is a program (runs on the board).
    pub card_is_program: bool,
}

#[napi(object)]
pub struct BoardConnection {
    pub id: String,
    pub from_id: String,
    pub to_id: String,
    pub label: String,
    pub color: Option<String>,
    /// JSON: {"line": "solid"|"dashed"|"dotted", "arrows": "end"|"start"|"both"|"none", "width": 1-6}; "" = defaults.
    pub style: String,
}

#[napi(object)]
pub struct WhiteboardData {
    pub board: Whiteboard,
    pub elements: Vec<BoardElement>,
    pub connections: Vec<BoardConnection>,
}

#[napi(object)]
pub struct ElementInput {
    pub kind: String,
    pub x: f64,
    pub y: f64,
    pub w: Option<f64>,
    pub h: Option<f64>,
    pub text: Option<String>,
    pub color: Option<String>,
    pub card_id: Option<String>,
    pub ref_whiteboard_id: Option<String>,
    pub file_id: Option<String>,
    /// Reuse a specific id (undo/redo restoring a removed element).
    pub id: Option<String>,
}

#[napi(object)]
pub struct ConnectionOptions {
    /// Reuse a specific id (undo/redo).
    pub id: Option<String>,
    pub label: Option<String>,
    pub color: Option<String>,
    pub style: Option<String>,
}

#[napi(object)]
pub struct ElementPatch {
    pub id: String,
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub w: Option<f64>,
    pub h: Option<f64>,
    /// Set true to make the height follow content again.
    pub auto_height: Option<bool>,
    pub z: Option<i64>,
    pub text: Option<String>,
    pub color: Option<String>,
}

#[napi(object)]
pub struct BoardRef {
    pub id: String,
    pub name: String,
}

const BOARD_COLS: &str = "id, name, viewport_x, viewport_y, zoom, created_at, updated_at, trashed_at";

fn row_to_board(r: &Row) -> rusqlite::Result<Whiteboard> {
    Ok(Whiteboard {
        id: r.get(0)?,
        name: r.get(1)?,
        viewport_x: r.get(2)?,
        viewport_y: r.get(3)?,
        zoom: r.get(4)?,
        created_at: r.get(5)?,
        updated_at: r.get(6)?,
        trashed_at: r.get(7)?,
    })
}

const ELEMENT_SELECT: &str = "
    SELECT e.id, e.kind, e.x, e.y, e.w, e.h, e.z, e.text, e.color,
           e.card_id, c.title, c.content, c.plain_text,
           e.ref_whiteboard_id, rb.name,
           e.file_id, f.name, f.mime, f.size,
           c.file_id, cf.mime, c.media_position, c.url, c.web_meta,
           EXISTS (SELECT 1 FROM program p WHERE p.card_id = e.card_id)
    FROM wb_element e
    LEFT JOIN card c ON c.id = e.card_id
    LEFT JOIN file cf ON cf.id = c.file_id
    LEFT JOIN whiteboard rb ON rb.id = e.ref_whiteboard_id
    LEFT JOIN file f ON f.id = e.file_id
    WHERE (e.card_id IS NULL OR c.trashed_at IS NULL)
      AND (e.ref_whiteboard_id IS NULL OR rb.trashed_at IS NULL)";

fn row_to_element(r: &Row) -> rusqlite::Result<BoardElement> {
    Ok(BoardElement {
        id: r.get(0)?,
        kind: r.get(1)?,
        x: r.get(2)?,
        y: r.get(3)?,
        w: r.get(4)?,
        h: r.get(5)?,
        z: r.get(6)?,
        text: r.get(7)?,
        color: r.get(8)?,
        card_id: r.get(9)?,
        card_title: r.get(10)?,
        card_content: r.get(11)?,
        card_plain_text: r.get(12)?,
        ref_whiteboard_id: r.get(13)?,
        ref_whiteboard_name: r.get(14)?,
        file_id: r.get(15)?,
        file_name: r.get(16)?,
        file_mime: r.get(17)?,
        file_size: r.get::<_, Option<i64>>(18)?.map(|n| n as f64),
        card_file_id: r.get(19)?,
        card_file_mime: r.get(20)?,
        card_media_position: r.get(21)?,
        card_url: r.get(22)?,
        card_web_meta: r.get(23)?,
        card_is_program: r.get(24)?,
    })
}

fn load_element(c: &Connection, id: &str) -> CoreResult<BoardElement> {
    c.query_row(&format!("{ELEMENT_SELECT} AND e.id = ?1"), [id], row_to_element)
        .optional()?
        .ok_or(CoreError::NotFound("element"))
}

fn require_board(c: &Connection, id: &str) -> CoreResult<Whiteboard> {
    c.query_row(&format!("SELECT {BOARD_COLS} FROM whiteboard WHERE id = ?1"), [id], row_to_board)
        .optional()?
        .ok_or(CoreError::NotFound("whiteboard"))
}

fn touch_board(c: &Connection, id: &str) -> CoreResult<()> {
    c.execute("UPDATE whiteboard SET updated_at = ?2 WHERE id = ?1", params![id, now_ms()])?;
    Ok(())
}

fn finite(v: f64, what: &str) -> CoreResult<f64> {
    if v.is_finite() && v.abs() < 1e7 { Ok(v) } else { Err(CoreError::Invalid(format!("invalid {what}"))) }
}

fn size(v: f64, what: &str) -> CoreResult<f64> {
    let v = finite(v, what)?;
    if v >= 20.0 { Ok(v) } else { Err(CoreError::Invalid(format!("{what} too small"))) }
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

/// Max size of one drawing's stroke data.
const MAX_INK_BYTES: usize = 1024 * 1024;

/// Validate a drawing: {"width": px, "vw": px, "vh": px, "strokes": [[[x, y], ...], ...]}
/// with points in the drawing's own coordinate box (0..vw × 0..vh).
fn check_board_ink(data: &str) -> CoreResult<()> {
    let bad = || CoreError::Invalid("invalid drawing data".into());
    if data.len() > MAX_INK_BYTES {
        return Err(CoreError::Invalid("drawing is too large".into()));
    }
    let v: serde_json::Value = serde_json::from_str(data).map_err(|_| bad())?;
    let num = |k: &str| v.get(k).and_then(|x| x.as_f64()).filter(|x| x.is_finite());
    let (Some(width), Some(vw), Some(vh)) = (num("width"), num("vw"), num("vh")) else { return Err(bad()) };
    if !(width > 0.0 && width <= 100.0 && vw > 0.0 && vh > 0.0 && vw < 1e6 && vh < 1e6) {
        return Err(bad());
    }
    let strokes = v.get("strokes").and_then(|s| s.as_array()).filter(|s| !s.is_empty()).ok_or_else(bad)?;
    for stroke in strokes {
        let pts = stroke.as_array().filter(|p| !p.is_empty()).ok_or_else(bad)?;
        for p in pts {
            let xy = p.as_array().filter(|xy| xy.len() == 2).ok_or_else(bad)?;
            let x = xy[0].as_f64().ok_or_else(bad)?;
            let y = xy[1].as_f64().ok_or_else(bad)?;
            if !(x >= -1.0 && x <= vw + 1.0 && y >= -1.0 && y <= vh + 1.0) {
                return Err(bad());
            }
        }
    }
    Ok(())
}

/// Ids supplied by the renderer (undo/redo) must look like ours and be unused.
fn client_id(c: &Connection, table: &str, id: Option<String>) -> CoreResult<String> {
    let Some(id) = id else { return Ok(new_id()) };
    let ok = !id.is_empty() && id.len() <= 64 && id.chars().all(|ch| ch.is_ascii_hexdigit() || ch == '-');
    if !ok {
        return Err(CoreError::Invalid("invalid id".into()));
    }
    let taken = c
        .query_row(&format!("SELECT 1 FROM {table} WHERE id = ?1"), [&id], |_| Ok(true))
        .optional()?
        .is_some();
    if taken {
        return Err(CoreError::Invalid("id already in use".into()));
    }
    Ok(id)
}

/** Validate a connection style (JSON object with known keys) or "" for the defaults. */
fn clean_style(style: Option<&str>) -> CoreResult<String> {
    let Some(s) = style.filter(|s| !s.trim().is_empty()) else { return Ok(String::new()) };
    let v: serde_json::Value = serde_json::from_str(s).map_err(|_| CoreError::Invalid("invalid connection style".into()))?;
    let obj = v.as_object().ok_or_else(|| CoreError::Invalid("invalid connection style".into()))?;
    let mut out = serde_json::Map::new();
    if let Some(line) = obj.get("line").and_then(|x| x.as_str()) {
        if !matches!(line, "solid" | "dashed" | "dotted") {
            return Err(CoreError::Invalid(format!("unknown line style {line:?}")));
        }
        out.insert("line".into(), line.into());
    }
    if let Some(arrows) = obj.get("arrows").and_then(|x| x.as_str()) {
        if !matches!(arrows, "end" | "start" | "both" | "none") {
            return Err(CoreError::Invalid(format!("unknown arrow style {arrows:?}")));
        }
        out.insert("arrows".into(), arrows.into());
    }
    if let Some(w) = obj.get("width").and_then(|x| x.as_f64()) {
        if !(1.0..=6.0).contains(&w) {
            return Err(CoreError::Invalid("line width must be 1–6".into()));
        }
        out.insert("width".into(), serde_json::json!(w));
    }
    Ok(if out.is_empty() { String::new() } else { serde_json::Value::Object(out).to_string() })
}

fn default_width(kind: &str) -> f64 {
    match kind {
        "card" => 320.0,
        "section" => 640.0,
        "whiteboard" => 240.0,
        "image" => 360.0,
        "file" => 260.0,
        "ink" => 200.0,
        "journal" => 360.0,
        _ => 240.0,
    }
}

#[napi]
impl Vault {
    // ---- boards ------------------------------------------------------------

    #[napi]
    pub fn list_whiteboards(&self, trashed: Option<bool>) -> Result<Vec<WhiteboardSummary>> {
        self.with_conn(|c| {
            let mut stmt = c.prepare_cached(
                "SELECT w.id, w.name,
                        (SELECT count(*) FROM wb_element e JOIN card ON card.id = e.card_id
                          WHERE e.whiteboard_id = w.id AND card.trashed_at IS NULL),
                        (SELECT count(*) FROM wb_element e WHERE e.whiteboard_id = w.id),
                        w.updated_at, w.trashed_at
                 FROM whiteboard w
                 WHERE (w.trashed_at IS NOT NULL) = ?1
                 ORDER BY w.updated_at DESC",
            )?;
            let rows = stmt.query_map([trashed.unwrap_or(false)], |r| {
                Ok(WhiteboardSummary {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    card_count: r.get(2)?,
                    element_count: r.get(3)?,
                    updated_at: r.get(4)?,
                    trashed_at: r.get(5)?,
                })
            })?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
    }

    #[napi]
    pub fn create_whiteboard(&self, name: String) -> Result<Whiteboard> {
        let id = new_id();
        self.with_conn(|c| {
            let now = now_ms();
            c.execute(
                "INSERT INTO whiteboard (id, name, created_at, updated_at) VALUES (?1, ?2, ?3, ?3)",
                params![id, name.trim(), now],
            )?;
            require_board(c, &id)
        })
    }

    #[napi]
    pub fn get_whiteboard(&self, id: String) -> Result<WhiteboardData> {
        self.with_conn(|c| {
            let board = require_board(c, &id)?;
            let mut stmt = c.prepare_cached(&format!("{ELEMENT_SELECT} AND e.whiteboard_id = ?1 ORDER BY e.z, e.created_at"))?;
            let elements: Vec<BoardElement> =
                stmt.query_map([&id], row_to_element)?.collect::<rusqlite::Result<_>>()?;
            // Only connections whose ends are both visible.
            let mut stmt = c.prepare_cached(&format!(
                "SELECT id, from_id, to_id, label, color, style FROM wb_connection
                 WHERE whiteboard_id = ?1
                   AND from_id IN (SELECT e.id FROM ({ELEMENT_SELECT}) e)
                   AND to_id IN (SELECT e.id FROM ({ELEMENT_SELECT}) e)
                 ORDER BY created_at"
            ))?;
            let connections = stmt
                .query_map([&id], |r| {
                    Ok(BoardConnection {
                        id: r.get(0)?,
                        from_id: r.get(1)?,
                        to_id: r.get(2)?,
                        label: r.get(3)?,
                        color: r.get(4)?,
                        style: r.get(5)?,
                    })
                })?
                .collect::<rusqlite::Result<_>>()?;
            Ok(WhiteboardData { board, elements, connections })
        })
    }

    #[napi]
    pub fn rename_whiteboard(&self, id: String, name: String) -> Result<()> {
        self.with_conn(|c| {
            match c.execute("UPDATE whiteboard SET name = ?2, updated_at = ?3 WHERE id = ?1", params![id, name.trim(), now_ms()])? {
                0 => Err(CoreError::NotFound("whiteboard")),
                _ => Ok(()),
            }
        })
    }

    /// Remember where the user was looking. Does not bump `updated_at`.
    #[napi]
    pub fn set_whiteboard_viewport(&self, id: String, x: f64, y: f64, zoom: f64) -> Result<()> {
        self.with_conn(|c| {
            let zoom = finite(zoom, "zoom")?.clamp(0.1, 4.0);
            c.execute(
                "UPDATE whiteboard SET viewport_x = ?2, viewport_y = ?3, zoom = ?4 WHERE id = ?1",
                params![id, finite(x, "x")?, finite(y, "y")?, zoom],
            )?;
            Ok(())
        })
    }

    #[napi]
    pub fn trash_whiteboard(&self, id: String) -> Result<()> {
        self.with_conn(|c| {
            match c.execute("UPDATE whiteboard SET trashed_at = ?2 WHERE id = ?1 AND trashed_at IS NULL", params![id, now_ms()])? {
                0 => Err(CoreError::NotFound("whiteboard")),
                _ => Ok(()),
            }
        })
    }

    #[napi]
    pub fn restore_whiteboard(&self, id: String) -> Result<()> {
        self.with_conn(|c| {
            match c.execute("UPDATE whiteboard SET trashed_at = NULL WHERE id = ?1 AND trashed_at IS NOT NULL", [id])? {
                0 => Err(CoreError::NotFound("trashed whiteboard")),
                _ => Ok(()),
            }
        })
    }

    /// Permanently delete a trashed board. Its cards stay in the library.
    #[napi]
    pub fn delete_whiteboard_forever(&self, id: String) -> Result<()> {
        self.with_conn(|c| {
            match c.execute("DELETE FROM whiteboard WHERE id = ?1 AND trashed_at IS NOT NULL", [id])? {
                0 => Err(CoreError::NotFound("trashed whiteboard")),
                _ => Ok(()),
            }
        })
    }

    /// Boards (not trashed) that contain this card.
    #[napi]
    pub fn whiteboards_for_card(&self, card_id: String) -> Result<Vec<BoardRef>> {
        self.with_conn(|c| {
            let mut stmt = c.prepare_cached(
                "SELECT w.id, w.name FROM wb_element e JOIN whiteboard w ON w.id = e.whiteboard_id
                 WHERE e.card_id = ?1 AND w.trashed_at IS NULL ORDER BY w.name COLLATE FOLD",
            )?;
            let rows = stmt.query_map([card_id], |r| Ok(BoardRef { id: r.get(0)?, name: r.get(1)? }))?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
    }

    // ---- elements ------------------------------------------------------------

    #[napi]
    pub fn add_element(&self, whiteboard_id: String, input: ElementInput) -> Result<BoardElement> {
        self.with_tx(|tx| {
            require_board(tx, &whiteboard_id)?;
            let id = client_id(tx, "wb_element", input.id)?;
            let kind = input.kind.as_str();
            if !matches!(kind, "card" | "text" | "section" | "whiteboard" | "image" | "file" | "ink" | "journal") {
                return Err(CoreError::Invalid(format!("unknown element kind {kind:?}")));
            }
            if kind == "journal" {
                // A journal day on the board: its date lives in `text`.
                crate::journal::check_date(input.text.as_deref().unwrap_or(""))?;
            }
            let file_id = match kind {
                "image" | "file" => {
                    let file_id = input.file_id.ok_or_else(|| CoreError::Invalid(format!("{kind} element needs fileId")))?;
                    let exists = tx.query_row("SELECT 1 FROM file WHERE id = ?1", [&file_id], |_| Ok(true)).optional()?.is_some();
                    if !exists {
                        return Err(CoreError::NotFound("file"));
                    }
                    Some(file_id)
                }
                _ => None,
            };
            if kind == "ink" {
                check_board_ink(input.text.as_deref().unwrap_or(""))?;
            }
            let (card_id, ref_id) = match kind {
                "card" => {
                    let card_id = input.card_id.ok_or_else(|| CoreError::Invalid("card element needs cardId".into()))?;
                    let live: Option<bool> = tx
                        .query_row("SELECT trashed_at IS NULL FROM card WHERE id = ?1", [&card_id], |r| r.get(0))
                        .optional()?;
                    match live {
                        None => return Err(CoreError::NotFound("card")),
                        Some(false) => return Err(CoreError::Invalid("card is in the trash".into())),
                        Some(true) => {}
                    }
                    let dup: bool = tx
                        .query_row(
                            "SELECT 1 FROM wb_element WHERE whiteboard_id = ?1 AND card_id = ?2",
                            params![whiteboard_id, card_id],
                            |_| Ok(true),
                        )
                        .optional()?
                        .is_some();
                    if dup {
                        return Err(CoreError::Invalid("card is already on this whiteboard".into()));
                    }
                    (Some(card_id), None)
                }
                "whiteboard" => {
                    let ref_id = input
                        .ref_whiteboard_id
                        .ok_or_else(|| CoreError::Invalid("whiteboard element needs refWhiteboardId".into()))?;
                    if ref_id == whiteboard_id {
                        return Err(CoreError::Invalid("a whiteboard cannot contain itself".into()));
                    }
                    require_board(tx, &ref_id)?;
                    (None, Some(ref_id))
                }
                _ => (None, None),
            };
            let w = size(input.w.unwrap_or_else(|| default_width(kind)), "width")?;
            let h = input.h.map(|h| size(h, "height")).transpose()?;
            let z: i64 = tx.query_row(
                "SELECT coalesce(max(z), 0) + 1 FROM wb_element WHERE whiteboard_id = ?1",
                [&whiteboard_id],
                |r| r.get(0),
            )?;
            let now = now_ms();
            tx.execute(
                "INSERT INTO wb_element (id, whiteboard_id, kind, card_id, ref_whiteboard_id, file_id, x, y, w, h, z, text, color, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?14, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?13)",
                params![
                    id,
                    whiteboard_id,
                    kind,
                    card_id,
                    ref_id,
                    finite(input.x, "x")?,
                    finite(input.y, "y")?,
                    w,
                    h,
                    z,
                    input.text.unwrap_or_default(),
                    clean_color(input.color)?,
                    now,
                    file_id
                ],
            )?;
            touch_board(tx, &whiteboard_id)?;
            load_element(tx, &id)
        })
    }

    /// Apply several element changes atomically (e.g. after dragging a selection).
    #[napi]
    pub fn update_elements(&self, whiteboard_id: String, patches: Vec<ElementPatch>) -> Result<()> {
        self.with_tx(|tx| {
            for p in patches {
                if let Some(text) = &p.text {
                    let kind: Option<String> = tx
                        .query_row("SELECT kind FROM wb_element WHERE id = ?1 AND whiteboard_id = ?2", params![p.id, whiteboard_id], |r| r.get(0))
                        .optional()?;
                    if kind.as_deref() == Some("ink") {
                        check_board_ink(text)?;
                    }
                    if kind.as_deref() == Some("journal") {
                        crate::journal::check_date(text)?;
                    }
                }
                let changed = tx.execute(
                    "UPDATE wb_element SET
                        x = coalesce(?3, x), y = coalesce(?4, y), w = coalesce(?5, w),
                        h = CASE WHEN ?7 THEN NULL ELSE coalesce(?6, h) END,
                        z = coalesce(?8, z), text = coalesce(?9, text),
                        color = CASE WHEN ?10 IS NULL THEN color WHEN ?10 = '' THEN NULL ELSE ?10 END,
                        updated_at = ?11
                     WHERE id = ?1 AND whiteboard_id = ?2",
                    params![
                        p.id,
                        whiteboard_id,
                        p.x.map(|v| finite(v, "x")).transpose()?,
                        p.y.map(|v| finite(v, "y")).transpose()?,
                        p.w.map(|v| size(v, "width")).transpose()?,
                        p.h.map(|v| size(v, "height")).transpose()?,
                        p.auto_height.unwrap_or(false),
                        p.z,
                        p.text,
                        match p.color {
                            Some(c) if c.is_empty() => Some(String::new()),
                            other => clean_color(other)?,
                        },
                        now_ms()
                    ],
                )?;
                if changed == 0 {
                    return Err(CoreError::NotFound("element"));
                }
            }
            touch_board(tx, &whiteboard_id)
        })
    }

    /// Remove elements from the board. Cards themselves stay in the library.
    #[napi]
    pub fn delete_elements(&self, whiteboard_id: String, ids: Vec<String>) -> Result<()> {
        self.with_tx(|tx| {
            for id in ids {
                tx.execute("DELETE FROM wb_element WHERE id = ?1 AND whiteboard_id = ?2", params![id, whiteboard_id])?;
            }
            touch_board(tx, &whiteboard_id)
        })
    }

    // ---- connections ------------------------------------------------------------

    #[napi]
    pub fn add_connection(
        &self,
        whiteboard_id: String,
        from_id: String,
        to_id: String,
        options: Option<ConnectionOptions>,
    ) -> Result<BoardConnection> {
        let opts = options.unwrap_or(ConnectionOptions { id: None, label: None, color: None, style: None });
        let style = clean_style(opts.style.as_deref()).map_err(crate::err)?;
        self.with_tx(|tx| {
            let id = client_id(tx, "wb_connection", opts.id)?;
            let label = opts.label.map(|l| l.trim().to_string()).unwrap_or_default();
            let color = clean_color(opts.color)?;
            if from_id == to_id {
                return Err(CoreError::Invalid("cannot connect an element to itself".into()));
            }
            let on_board: i64 = tx.query_row(
                "SELECT count(*) FROM wb_element WHERE whiteboard_id = ?1 AND id IN (?2, ?3)",
                params![whiteboard_id, from_id, to_id],
                |r| r.get(0),
            )?;
            if on_board != 2 {
                return Err(CoreError::Invalid("both elements must be on this whiteboard".into()));
            }
            tx.execute(
                "INSERT INTO wb_connection (id, whiteboard_id, from_id, to_id, label, color, created_at, style) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![id, whiteboard_id, from_id, to_id, label, color, now_ms(), style],
            )?;
            touch_board(tx, &whiteboard_id)?;
            Ok(BoardConnection { id, from_id, to_id, label, color, style })
        })
    }

    #[napi]
    pub fn update_connection(&self, id: String, label: Option<String>, color: Option<String>, style: Option<String>) -> Result<()> {
        self.with_conn(|c| {
            if let Some(st) = &style {
                c.execute("UPDATE wb_connection SET style = ?2 WHERE id = ?1", params![id, clean_style(Some(st))?])?;
            }
            let color_sql = match &color {
                Some(s) if s.is_empty() => Some(String::new()),
                _ => clean_color(color)?,
            };
            match c.execute(
                "UPDATE wb_connection SET label = coalesce(?2, label),
                    color = CASE WHEN ?3 IS NULL THEN color WHEN ?3 = '' THEN NULL ELSE ?3 END
                 WHERE id = ?1",
                params![id, label.map(|l| l.trim().to_string()), color_sql],
            )? {
                0 => Err(CoreError::NotFound("connection")),
                _ => Ok(()),
            }
        })
    }

    #[napi]
    pub fn delete_connections(&self, ids: Vec<String>) -> Result<()> {
        self.with_tx(|tx| {
            for id in ids {
                tx.execute("DELETE FROM wb_connection WHERE id = ?1", [id])?;
            }
            Ok(())
        })
    }
}
