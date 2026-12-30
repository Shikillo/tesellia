//! PDF annotations on a page of a PDF card, in page-relative coordinates (0..1)
//! so they survive any zoom level:
//!  - "text": a text selection (rects = the selected line boxes)
//!  - "area": a rectangular region (rects = [the box])
//!  - "ink":  freehand strokes (rects = [bounding box], data = the strokes)

use crate::{CoreError, CoreResult, Vault, new_id, now_ms};
use napi::Result;
use napi_derive::napi;
use rusqlite::{Connection, OptionalExtension, Row, params};

#[napi(object)]
pub struct Highlight {
    pub id: String,
    pub card_id: String,
    /// "text" | "area" | "ink"
    pub kind: String,
    /// Ink: {"width": stroke width in PDF points, "strokes": [[[x, y], ...], ...]}.
    pub data: String,
    pub page: u32,
    /// [[x, y, w, h], ...] as fractions of the page width/height.
    pub rects: Vec<Vec<f64>>,
    pub text: String,
    pub color: String,
    pub note: String,
    pub derived_card_id: Option<String>,
    pub created_at: i64,
}

#[napi(object)]
pub struct HighlightInput {
    /// "text" (default) | "area" | "ink"
    pub kind: Option<String>,
    pub data: Option<String>,
    pub page: u32,
    pub rects: Vec<Vec<f64>>,
    pub text: String,
    pub color: Option<String>,
    pub note: Option<String>,
}

#[napi(object)]
pub struct HighlightPatch {
    pub color: Option<String>,
    pub note: Option<String>,
    /// Link the card created from this highlight ("" clears it).
    pub derived_card_id: Option<String>,
}

const COLS: &str = "id, card_id, page, rects, text, color, note, derived_card_id, created_at, kind, data";

/// Max size of ink stroke data per annotation.
const MAX_INK_BYTES: usize = 512 * 1024;

fn row_to_highlight(r: &Row) -> rusqlite::Result<Highlight> {
    let rects: String = r.get(3)?;
    Ok(Highlight {
        id: r.get(0)?,
        card_id: r.get(1)?,
        page: r.get(2)?,
        rects: serde_json::from_str(&rects).unwrap_or_default(),
        text: r.get(4)?,
        color: r.get(5)?,
        note: r.get(6)?,
        derived_card_id: r.get(7)?,
        created_at: r.get(8)?,
        kind: r.get(9)?,
        data: r.get(10)?,
    })
}

fn check_rects(rects: &[Vec<f64>]) -> CoreResult<String> {
    if rects.is_empty() || rects.len() > 500 {
        return Err(CoreError::Invalid("a highlight needs 1–500 rectangles".into()));
    }
    for r in rects {
        let ok = r.len() == 4 && r.iter().all(|v| v.is_finite() && (-0.01..=1.01).contains(v)) && r[2] >= 0.0 && r[3] >= 0.0;
        if !ok {
            return Err(CoreError::Invalid("highlight rectangles must be [x, y, w, h] within the page".into()));
        }
    }
    Ok(serde_json::to_string(rects).expect("rects serialize"))
}

fn check_color(color: &str) -> CoreResult<String> {
    if color.len() == 7 && color.starts_with('#') && color[1..].chars().all(|h| h.is_ascii_hexdigit()) {
        Ok(color.to_ascii_lowercase())
    } else {
        Err(CoreError::Invalid(format!("invalid color {color:?}, expected #rrggbb")))
    }
}

/// Validate ink data: {"width": number, "strokes": [[[x, y], ...], ...]} with page-relative points.
fn check_ink(data: &str) -> CoreResult<()> {
    if data.len() > MAX_INK_BYTES {
        return Err(CoreError::Invalid("drawing is too large".into()));
    }
    let v: serde_json::Value = serde_json::from_str(data).map_err(|_| CoreError::Invalid("invalid ink data".into()))?;
    let width_ok = v.get("width").and_then(|w| w.as_f64()).is_some_and(|w| w > 0.0 && w <= 50.0);
    let strokes = v.get("strokes").and_then(|s| s.as_array());
    let strokes_ok = strokes.is_some_and(|strokes| {
        !strokes.is_empty()
            && strokes.iter().all(|stroke| {
                stroke.as_array().is_some_and(|pts| {
                    !pts.is_empty()
                        && pts.iter().all(|p| {
                            p.as_array().is_some_and(|xy| {
                                xy.len() == 2 && xy.iter().all(|n| n.as_f64().is_some_and(|f| (-0.01..=1.01).contains(&f)))
                            })
                        })
                })
            })
    });
    if width_ok && strokes_ok { Ok(()) } else { Err(CoreError::Invalid("invalid ink data".into())) }
}

/// "pdf" or "web": the kind of card a highlight belongs to.
fn highlight_target(c: &Connection, card_id: &str) -> CoreResult<&'static str> {
    let row: Option<(Option<String>, Option<String>)> = c
        .query_row(
            "SELECT f.mime, card.url FROM card LEFT JOIN file f ON f.id = card.file_id WHERE card.id = ?1",
            [card_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    match row {
        None => Err(CoreError::NotFound("card")),
        Some((Some(m), _)) if m == "application/pdf" => Ok("pdf"),
        Some((_, Some(_))) => Ok("web"),
        Some(_) => Err(CoreError::Invalid("highlights are only for PDF and web cards".into())),
    }
}

/// Web highlight anchor: {"prefix": "...", "suffix": "..."} (the text around the quote).
fn check_web_anchor(data: &str) -> CoreResult<()> {
    if data.is_empty() {
        return Ok(());
    }
    let ok = data.len() <= 4096
        && serde_json::from_str::<serde_json::Value>(data).is_ok_and(|v| {
            v.is_object() && ["prefix", "suffix"].iter().all(|k| v.get(*k).is_none_or(|x| x.is_string()))
        });
    if ok { Ok(()) } else { Err(CoreError::Invalid("invalid web highlight anchor".into())) }
}

fn load(c: &Connection, id: &str) -> CoreResult<Highlight> {
    c.query_row(&format!("SELECT {COLS} FROM highlight WHERE id = ?1"), [id], row_to_highlight)
        .optional()?
        .ok_or(CoreError::NotFound("highlight"))
}

#[napi]
impl Vault {
    /// Highlights of a PDF card in reading order.
    #[napi]
    pub fn list_highlights(&self, card_id: String) -> Result<Vec<Highlight>> {
        self.with_conn(|c| {
            let mut stmt = c.prepare_cached(&format!(
                "SELECT {COLS} FROM highlight WHERE card_id = ?1
                 ORDER BY page, json_extract(rects, '$[0][1]'), json_extract(rects, '$[0][0]'), created_at"
            ))?;
            let rows = stmt.query_map([card_id], row_to_highlight)?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
    }

    #[napi]
    pub fn add_highlight(&self, card_id: String, input: HighlightInput) -> Result<Highlight> {
        let id = new_id();
        self.with_conn(|c| {
            let target = highlight_target(c, &card_id)?;
            let kind = input.kind.as_deref().unwrap_or(if target == "web" { "web" } else { "text" });
            let data = input.data.unwrap_or_default();
            if target == "web" || kind == "web" {
                if target != "web" || kind != "web" {
                    return Err(CoreError::Invalid("web highlights are only for web cards".into()));
                }
                let text = input.text.trim();
                if text.is_empty() || text.len() > 20_000 {
                    return Err(CoreError::Invalid("a web highlight needs its text (up to 20,000 characters)".into()));
                }
                check_web_anchor(&data)?;
                let color = check_color(input.color.as_deref().unwrap_or("#ffc53d"))?;
                c.execute(
                    "INSERT INTO highlight (id, card_id, page, rects, text, color, note, created_at, kind, data)
                     VALUES (?1, ?2, 0, '[]', ?3, ?4, ?5, ?6, 'web', ?7)",
                    params![id, card_id, text, color, input.note.unwrap_or_default(), now_ms(), data],
                )?;
                return load(c, &id);
            }
            if input.page == 0 {
                return Err(CoreError::Invalid("page numbers start at 1".into()));
            }
            match kind {
                "text" => {}
                "area" if input.rects.len() == 1 => {}
                "area" => return Err(CoreError::Invalid("an area annotation has exactly one rectangle".into())),
                "ink" => check_ink(&data)?,
                other => return Err(CoreError::Invalid(format!("unknown annotation kind {other:?}"))),
            }
            let rects = check_rects(&input.rects)?;
            let color = check_color(input.color.as_deref().unwrap_or("#ffc53d"))?;
            c.execute(
                "INSERT INTO highlight (id, card_id, page, rects, text, color, note, created_at, kind, data)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                params![id, card_id, input.page, rects, input.text.trim(), color, input.note.unwrap_or_default(), now_ms(), kind, data],
            )?;
            load(c, &id)
        })
    }

    #[napi]
    pub fn update_highlight(&self, id: String, patch: HighlightPatch) -> Result<Highlight> {
        self.with_conn(|c| {
            let color = patch.color.as_deref().map(check_color).transpose()?;
            let changed = c.execute(
                "UPDATE highlight SET color = coalesce(?2, color), note = coalesce(?3, note),
                    derived_card_id = CASE WHEN ?4 IS NULL THEN derived_card_id WHEN ?4 = '' THEN NULL ELSE ?4 END
                 WHERE id = ?1",
                params![id, color, patch.note, patch.derived_card_id],
            )?;
            if changed == 0 {
                return Err(CoreError::NotFound("highlight"));
            }
            load(c, &id)
        })
    }

    #[napi]
    pub fn delete_highlight(&self, id: String) -> Result<()> {
        self.with_conn(|c| {
            c.execute("DELETE FROM highlight WHERE id = ?1", [id])?;
            Ok(())
        })
    }
}
