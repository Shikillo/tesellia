//! Tag properties: a tag can define typed fields ("properties"); every card with
//! that tag can hold a value for each. Together they form the tag's table view.
//!
//! Values are stored as JSON whose shape depends on the kind:
//!   text / url → "string" · number → 1.5 · checkbox → true · date → "YYYY-MM-DD"
//!   select → "<option id>" · multi_select → ["<option id>", …]
//!   relation → ["<card id>", …] (links to other cards; dangling ids are pruned)

use crate::tags::TagRef;
use crate::{CoreError, CoreResult, Vault, new_id, now_ms};
use napi::Result;
use napi_derive::napi;
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;

const KINDS: &[&str] = &["text", "number", "select", "multi_select", "date", "checkbox", "url", "relation"];

const MAX_RELATIONS: usize = 200;

#[napi(object)]
#[derive(Clone, Serialize, Deserialize)]
pub struct SelectOption {
    pub id: String,
    pub name: String,
    pub color: Option<String>,
}

#[napi(object)]
pub struct TagProperty {
    pub id: String,
    pub tag_id: String,
    pub name: String,
    /// "text" | "number" | "select" | "multi_select" | "date" | "checkbox" | "url" | "relation"
    pub kind: String,
    pub options: Vec<SelectOption>,
    pub position: i64,
    /// JSON settings; relations: {"targetTagId": "<tag id>"} limits them to cards with that tag.
    pub config: String,
}

#[napi(object)]
pub struct PropertyInput {
    pub name: String,
    pub kind: String,
    pub options: Option<Vec<SelectOption>>,
    pub config: Option<String>,
}

#[napi(object)]
pub struct PropertyPatch {
    pub name: Option<String>,
    pub options: Option<Vec<SelectOption>>,
    pub position: Option<i64>,
    pub config: Option<String>,
}

#[napi(object)]
pub struct PropertyValue {
    pub property_id: String,
    /// JSON value (see module docs).
    pub value: String,
}

#[napi(object)]
pub struct TagTableRow {
    pub card_id: String,
    pub title: String,
    pub kind: String,
    pub updated_at: i64,
    pub values: Vec<PropertyValue>,
}

#[napi(object)]
pub struct TagTable {
    pub tag: TagRef,
    pub properties: Vec<TagProperty>,
    pub rows: Vec<TagTableRow>,
    /// Cards referenced by relation values in `rows` (for showing their titles).
    pub related: Vec<RelatedCard>,
}

#[napi(object)]
pub struct RelatedCard {
    pub id: String,
    pub title: String,
}

/// A relation pointing at a card: which card holds it, through which property.
#[napi(object)]
pub struct RelationRef {
    pub card_id: String,
    pub title: String,
    pub tag: TagRef,
    pub property_id: String,
    pub property_name: String,
}

#[napi(object)]
pub struct CardTagProperties {
    pub tag: TagRef,
    pub properties: Vec<TagProperty>,
    pub values: Vec<PropertyValue>,
    pub related: Vec<RelatedCard>,
}

const COLS: &str = "id, tag_id, name, kind, options, position, config";

fn row_to_property(r: &Row) -> rusqlite::Result<TagProperty> {
    let options: String = r.get(4)?;
    Ok(TagProperty {
        id: r.get(0)?,
        tag_id: r.get(1)?,
        name: r.get(2)?,
        kind: r.get(3)?,
        options: serde_json::from_str(&options).unwrap_or_default(),
        position: r.get(5)?,
        config: r.get(6)?,
    })
}

fn properties_of(c: &Connection, tag_id: &str) -> CoreResult<Vec<TagProperty>> {
    let mut stmt = c.prepare_cached(&format!("SELECT {COLS} FROM tag_property WHERE tag_id = ?1 ORDER BY position, created_at"))?;
    let rows = stmt.query_map([tag_id], row_to_property)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

fn load_property(c: &Connection, id: &str) -> CoreResult<TagProperty> {
    c.query_row(&format!("SELECT {COLS} FROM tag_property WHERE id = ?1"), [id], row_to_property)
        .optional()?
        .ok_or(CoreError::NotFound("property"))
}

fn tag_ref(c: &Connection, tag_id: &str) -> CoreResult<TagRef> {
    c.query_row("SELECT id, name, color FROM tag WHERE id = ?1", [tag_id], |r| {
        Ok(TagRef { id: r.get(0)?, name: r.get(1)?, color: r.get(2)? })
    })
    .optional()?
    .ok_or(CoreError::NotFound("tag"))
}

fn clean_name(name: &str) -> CoreResult<String> {
    let n = name.trim();
    if n.is_empty() || n.chars().count() > 100 {
        return Err(CoreError::Invalid("property name must be 1–100 characters".into()));
    }
    Ok(n.to_string())
}

fn ensure_unique_name(c: &Connection, tag_id: &str, name: &str, except: Option<&str>) -> CoreResult<()> {
    let clash: Option<String> = c
        .query_row(
            "SELECT id FROM tag_property WHERE tag_id = ?1 AND lower(name) = lower(?2) AND id != coalesce(?3, '')",
            params![tag_id, name, except],
            |r| r.get(0),
        )
        .optional()?;
    if clash.is_some() {
        return Err(CoreError::Invalid(format!("this tag already has a property named {name:?}")));
    }
    Ok(())
}

/// Property settings (JSON object). Relations may name a target tag.
fn clean_config(c: &Connection, kind: &str, config: Option<&str>) -> CoreResult<String> {
    let Some(raw) = config.filter(|s| !s.trim().is_empty()) else { return Ok("{}".into()) };
    let v: Value = serde_json::from_str(raw).map_err(|_| CoreError::Invalid("property settings must be JSON".into()))?;
    let mut out = serde_json::Map::new();
    if kind == "relation" {
        if let Some(t) = v.get("targetTagId").and_then(Value::as_str).filter(|t| !t.is_empty()) {
            tag_ref(c, t)?;
            out.insert("targetTagId".into(), t.into());
        }
    }
    Ok(Value::Object(out).to_string())
}

fn target_tag(p: &TagProperty) -> Option<String> {
    serde_json::from_str::<Value>(&p.config).ok()?.get("targetTagId")?.as_str().map(str::to_string)
}

fn clean_options(kind: &str, options: Option<Vec<SelectOption>>) -> CoreResult<String> {
    let opts = options.unwrap_or_default();
    if !matches!(kind, "select" | "multi_select") {
        return Ok("[]".into());
    }
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for o in opts {
        let name = o.name.trim().to_string();
        if name.is_empty() {
            continue;
        }
        let id = if o.id.trim().is_empty() { new_id() } else { o.id.trim().to_string() };
        if !seen.insert(id.clone()) {
            return Err(CoreError::Invalid("duplicate option id".into()));
        }
        out.push(SelectOption { id, name, color: o.color.filter(|c| !c.is_empty()) });
    }
    if out.len() > 200 {
        return Err(CoreError::Invalid("too many options".into()));
    }
    Ok(serde_json::to_string(&out).expect("options serialize"))
}

/// Validate and normalize a value for a property; returns the JSON to store.
fn clean_value(c: &Connection, card_id: &str, p: &TagProperty, raw: &str) -> CoreResult<String> {
    let v: Value = serde_json::from_str(raw).map_err(|_| CoreError::Invalid("value must be JSON".into()))?;
    let bad = || CoreError::Invalid(format!("invalid value for {} property {:?}", p.kind, p.name));
    let has_option = |id: &str| p.options.iter().any(|o| o.id == id);
    let out = match p.kind.as_str() {
        "text" | "url" => {
            let s = v.as_str().ok_or_else(bad)?;
            if s.len() > 10_000 {
                return Err(bad());
            }
            Value::String(s.to_string())
        }
        "number" => {
            let n = v.as_f64().filter(|n| n.is_finite()).ok_or_else(bad)?;
            serde_json::json!(n)
        }
        "checkbox" => Value::Bool(v.as_bool().ok_or_else(bad)?),
        "date" => {
            let s = v.as_str().ok_or_else(bad)?;
            let b = s.as_bytes();
            let ok = b.len() == 10 && b[4] == b'-' && b[7] == b'-' && s.chars().enumerate().all(|(i, ch)| i == 4 || i == 7 || ch.is_ascii_digit());
            if !ok {
                return Err(bad());
            }
            Value::String(s.to_string())
        }
        "select" => {
            let s = v.as_str().ok_or_else(bad)?;
            if !has_option(s) {
                return Err(bad());
            }
            Value::String(s.to_string())
        }
        "multi_select" => {
            let items = v.as_array().ok_or_else(bad)?;
            let mut ids: Vec<String> = Vec::new();
            for i in items {
                let s = i.as_str().ok_or_else(bad)?;
                if !has_option(s) {
                    return Err(bad());
                }
                if !ids.iter().any(|x| x == s) {
                    ids.push(s.to_string());
                }
            }
            serde_json::json!(ids)
        }
        "relation" => {
            let items = v.as_array().ok_or_else(bad)?;
            let mut ids: Vec<String> = Vec::new();
            for i in items {
                let s = i.as_str().ok_or_else(bad)?;
                if s == card_id {
                    return Err(CoreError::Invalid("a card can't be related to itself".into()));
                }
                let exists = c.query_row("SELECT 1 FROM card WHERE id = ?1", [s], |_| Ok(())).optional()?.is_some();
                if !exists {
                    return Err(CoreError::NotFound("related card"));
                }
                if let Some(tag) = target_tag(p) {
                    let tagged = c.query_row("SELECT 1 FROM card_tag WHERE card_id = ?1 AND tag_id = ?2", params![s, tag], |_| Ok(())).optional()?.is_some();
                    if !tagged {
                        return Err(CoreError::Invalid(format!("{} only links to cards with its tag", p.name)));
                    }
                }
                if !ids.iter().any(|x| x == s) {
                    ids.push(s.to_string());
                }
            }
            if ids.len() > MAX_RELATIONS {
                return Err(CoreError::Invalid(format!("at most {MAX_RELATIONS} related cards")));
            }
            if ids.is_empty() {
                return Err(bad());
            }
            serde_json::json!(ids)
        }
        _ => return Err(bad()),
    };
    Ok(out.to_string())
}

/// After options change, drop select values that point at removed options.
fn prune_option_values(c: &Connection, p: &TagProperty) -> CoreResult<()> {
    if p.kind == "select" {
        let ids: Vec<String> = p.options.iter().map(|o| o.id.clone()).collect();
        c.execute(
            "DELETE FROM card_property WHERE property_id = ?1 AND json_extract(value, '$') NOT IN (SELECT value FROM json_each(?2))",
            params![p.id, serde_json::to_string(&ids).unwrap()],
        )?;
    } else if p.kind == "multi_select" {
        let mut stmt = c.prepare("SELECT card_id, value FROM card_property WHERE property_id = ?1")?;
        let rows: Vec<(String, String)> = stmt.query_map([&p.id], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
        for (card_id, value) in rows {
            let kept: Vec<String> = serde_json::from_str::<Vec<String>>(&value)
                .unwrap_or_default()
                .into_iter()
                .filter(|id| p.options.iter().any(|o| &o.id == id))
                .collect();
            c.execute(
                "UPDATE card_property SET value = ?3 WHERE card_id = ?1 AND property_id = ?2",
                params![card_id, p.id, serde_json::to_string(&kept).unwrap()],
            )?;
        }
    }
    Ok(())
}

/// Titles of the (non-trashed) cards referenced by relation values.
fn related_of(c: &Connection, properties: &[TagProperty], values: &[PropertyValue]) -> CoreResult<Vec<RelatedCard>> {
    let relation_ids: std::collections::HashSet<&str> = properties.iter().filter(|p| p.kind == "relation").map(|p| p.id.as_str()).collect();
    if relation_ids.is_empty() {
        return Ok(Vec::new());
    }
    let mut ids: Vec<String> = Vec::new();
    for v in values.iter().filter(|v| relation_ids.contains(v.property_id.as_str())) {
        for id in serde_json::from_str::<Vec<String>>(&v.value).unwrap_or_default() {
            if !ids.contains(&id) {
                ids.push(id);
            }
        }
    }
    let mut stmt = c.prepare_cached("SELECT id, title FROM card WHERE id = ?1 AND trashed_at IS NULL")?;
    let mut out = Vec::new();
    for id in ids {
        if let Some(r) = stmt.query_row([&id], |r| Ok(RelatedCard { id: r.get(0)?, title: r.get(1)? })).optional()? {
            out.push(r);
        }
    }
    Ok(out)
}

/// Drop relation values that point at cards which no longer exist.
pub(crate) fn prune_relations(c: &Connection) -> CoreResult<()> {
    c.execute(
        "UPDATE card_property SET value = (
             SELECT json_group_array(j.value) FROM json_each(card_property.value) j WHERE j.value IN (SELECT id FROM card)
         )
         WHERE property_id IN (SELECT id FROM tag_property WHERE kind = 'relation')
           AND EXISTS (SELECT 1 FROM json_each(card_property.value) j WHERE j.value NOT IN (SELECT id FROM card))",
        [],
    )?;
    c.execute(
        "DELETE FROM card_property WHERE value = '[]' AND property_id IN (SELECT id FROM tag_property WHERE kind = 'relation')",
        [],
    )?;
    Ok(())
}

fn values_of(c: &Connection, card_id: &str, tag_id: &str) -> CoreResult<Vec<PropertyValue>> {
    let mut stmt = c.prepare_cached(
        "SELECT v.property_id, v.value FROM card_property v JOIN tag_property p ON p.id = v.property_id
         WHERE v.card_id = ?1 AND p.tag_id = ?2",
    )?;
    let rows = stmt.query_map(params![card_id, tag_id], |r| Ok(PropertyValue { property_id: r.get(0)?, value: r.get(1)? }))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

#[napi]
impl Vault {
    #[napi]
    pub fn list_tag_properties(&self, tag_id: String) -> Result<Vec<TagProperty>> {
        self.with_conn(|c| properties_of(c, &tag_id))
    }

    #[napi]
    pub fn add_tag_property(&self, tag_id: String, input: PropertyInput) -> Result<TagProperty> {
        let id = new_id();
        self.with_tx(|tx| {
            tag_ref(tx, &tag_id)?;
            let name = clean_name(&input.name)?;
            if !KINDS.contains(&input.kind.as_str()) {
                return Err(CoreError::Invalid(format!("unknown property kind {:?}", input.kind)));
            }
            ensure_unique_name(tx, &tag_id, &name, None)?;
            let options = clean_options(&input.kind, input.options)?;
            let config = clean_config(tx, &input.kind, input.config.as_deref())?;
            let position: i64 =
                tx.query_row("SELECT coalesce(max(position), -1) + 1 FROM tag_property WHERE tag_id = ?1", [&tag_id], |r| r.get(0))?;
            tx.execute(
                "INSERT INTO tag_property (id, tag_id, name, kind, options, position, created_at, config) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![id, tag_id, name, input.kind, options, position, now_ms(), config],
            )?;
            load_property(tx, &id)
        })
    }

    #[napi]
    pub fn update_tag_property(&self, id: String, patch: PropertyPatch) -> Result<TagProperty> {
        self.with_tx(|tx| {
            let current = load_property(tx, &id)?;
            if let Some(name) = &patch.name {
                let name = clean_name(name)?;
                ensure_unique_name(tx, &current.tag_id, &name, Some(&id))?;
                tx.execute("UPDATE tag_property SET name = ?2 WHERE id = ?1", params![id, name])?;
            }
            if let Some(options) = patch.options {
                let json = clean_options(&current.kind, Some(options))?;
                tx.execute("UPDATE tag_property SET options = ?2 WHERE id = ?1", params![id, json])?;
                prune_option_values(tx, &load_property(tx, &id)?)?;
            }
            if let Some(position) = patch.position {
                tx.execute("UPDATE tag_property SET position = ?2 WHERE id = ?1", params![id, position])?;
            }
            if let Some(config) = &patch.config {
                let json = clean_config(tx, &current.kind, Some(config))?;
                tx.execute("UPDATE tag_property SET config = ?2 WHERE id = ?1", params![id, json])?;
            }
            load_property(tx, &id)
        })
    }

    /// Delete a property and all its values.
    #[napi]
    pub fn delete_tag_property(&self, id: String) -> Result<()> {
        self.with_conn(|c| {
            c.execute("DELETE FROM tag_property WHERE id = ?1", [id])?;
            Ok(())
        })
    }

    /// Set (JSON value) or clear (None) a card's value for a property of one of its tags.
    #[napi]
    pub fn set_card_property(&self, card_id: String, property_id: String, value: Option<String>) -> Result<()> {
        self.with_tx(|tx| {
            let p = load_property(tx, &property_id)?;
            let has_tag = tx
                .query_row("SELECT 1 FROM card_tag WHERE card_id = ?1 AND tag_id = ?2", params![card_id, p.tag_id], |_| Ok(true))
                .optional()?
                .is_some();
            if !has_tag {
                return Err(CoreError::Invalid("the card doesn't have this property's tag".into()));
            }
            match value {
                None => {
                    tx.execute("DELETE FROM card_property WHERE card_id = ?1 AND property_id = ?2", params![card_id, property_id])?;
                }
                Some(raw) => {
                    let json = clean_value(tx, &card_id, &p, &raw)?;
                    tx.execute(
                        "INSERT INTO card_property (card_id, property_id, value) VALUES (?1, ?2, ?3)
                         ON CONFLICT(card_id, property_id) DO UPDATE SET value = excluded.value",
                        params![card_id, property_id, json],
                    )?;
                }
            }
            tx.execute("UPDATE card SET updated_at = ?2 WHERE id = ?1", params![card_id, now_ms()])?;
            Ok(())
        })
    }

    /// The tag's table: its properties and every (non-trashed) card with the tag.
    #[napi]
    pub fn get_tag_table(&self, tag_id: String) -> Result<TagTable> {
        self.with_conn(|c| {
            let tag = tag_ref(c, &tag_id)?;
            let properties = properties_of(c, &tag_id)?;
            let mut stmt = c.prepare_cached(&format!(
                "SELECT card.id, card.title, {}, card.updated_at
                 FROM card_tag ct JOIN card ON card.id = ct.card_id LEFT JOIN file f ON f.id = card.file_id
                 WHERE ct.tag_id = ?1 AND card.trashed_at IS NULL
                 ORDER BY card.title = '', card.title COLLATE FOLD",
                crate::cards::KIND_SQL
            ))?;
            let cards: Vec<(String, String, String, i64)> =
                stmt.query_map([&tag_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?.collect::<rusqlite::Result<_>>()?;
            let mut rows = Vec::with_capacity(cards.len());
            let mut all_values = Vec::new();
            for (card_id, title, kind, updated_at) in cards {
                let values = values_of(c, &card_id, &tag_id)?;
                all_values.extend(values.iter().map(|v| PropertyValue { property_id: v.property_id.clone(), value: v.value.clone() }));
                rows.push(TagTableRow { card_id, title, kind, updated_at, values });
            }
            let related = related_of(c, &properties, &all_values)?;
            Ok(TagTable { tag, properties, rows, related })
        })
    }

    /// For each tag on the card that defines properties: the properties and the card's values.
    #[napi]
    pub fn get_card_properties(&self, card_id: String) -> Result<Vec<CardTagProperties>> {
        self.with_conn(|c| {
            let tags = crate::tags::card_tags(c, &card_id)?;
            let mut out = Vec::new();
            for tag in tags {
                let properties = properties_of(c, &tag.id)?;
                if properties.is_empty() {
                    continue;
                }
                let values = values_of(c, &card_id, &tag.id)?;
                let related = related_of(c, &properties, &values)?;
                out.push(CardTagProperties { tag, properties, values, related });
            }
            Ok(out)
        })
    }

    /// Relation values on other (non-trashed) cards that point at this card.
    #[napi]
    pub fn list_relation_refs(&self, card_id: String) -> Result<Vec<RelationRef>> {
        self.with_conn(|c| {
            let mut stmt = c.prepare_cached(
                "SELECT card.id, card.title, t.id, t.name, t.color, p.id, p.name
                 FROM card_property v
                 JOIN tag_property p ON p.id = v.property_id AND p.kind = 'relation'
                 JOIN tag t ON t.id = p.tag_id
                 JOIN card ON card.id = v.card_id AND card.trashed_at IS NULL
                 WHERE EXISTS (SELECT 1 FROM json_each(v.value) j WHERE j.value = ?1)
                 ORDER BY card.title COLLATE FOLD",
            )?;
            let rows = stmt.query_map([&card_id], |r| {
                Ok(RelationRef {
                    card_id: r.get(0)?,
                    title: r.get(1)?,
                    tag: TagRef { id: r.get(2)?, name: r.get(3)?, color: r.get(4)? },
                    property_id: r.get(5)?,
                    property_name: r.get(6)?,
                })
            })?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        })
    }
}
