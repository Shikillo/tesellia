//! SQLite connection setup and schema migrations.
//!
//! Each migration runs in its own transaction and bumps `PRAGMA user_version`.
//! Migrations are append-only: never edit one that has shipped.

use rusqlite::{Connection, OpenFlags};
use std::path::Path;

const MIGRATIONS: &[&str] = &[
    // v1: cards, tags, journal, files, full-text search.
    r#"
    CREATE TABLE card (
        id          TEXT PRIMARY KEY,
        title       TEXT NOT NULL DEFAULT '',
        content     TEXT NOT NULL DEFAULT '',   -- editor document (JSON), opaque to the core
        plain_text  TEXT NOT NULL DEFAULT '',   -- derived by the renderer, used for search
        created_at  INTEGER NOT NULL,
        updated_at  INTEGER NOT NULL,
        trashed_at  INTEGER
    );
    CREATE INDEX card_updated_at ON card(updated_at DESC);

    CREATE TABLE tag (
        id          TEXT PRIMARY KEY,
        name        TEXT NOT NULL UNIQUE COLLATE NOCASE,
        color       TEXT,
        created_at  INTEGER NOT NULL
    );
    CREATE TABLE card_tag (
        card_id     TEXT NOT NULL REFERENCES card(id) ON DELETE CASCADE,
        tag_id      TEXT NOT NULL REFERENCES tag(id) ON DELETE CASCADE,
        PRIMARY KEY (card_id, tag_id)
    );
    CREATE INDEX card_tag_tag ON card_tag(tag_id);

    CREATE TABLE journal (
        date        TEXT PRIMARY KEY,           -- YYYY-MM-DD
        content     TEXT NOT NULL DEFAULT '',
        plain_text  TEXT NOT NULL DEFAULT '',
        updated_at  INTEGER NOT NULL
    );

    CREATE TABLE file (
        id          TEXT PRIMARY KEY,           -- also the filename under files/
        name        TEXT NOT NULL,              -- original filename, for display/export
        mime        TEXT NOT NULL,
        size        INTEGER NOT NULL,
        created_at  INTEGER NOT NULL
    );

    CREATE VIRTUAL TABLE card_fts USING fts5(
        title, plain_text,
        content='card', content_rowid='rowid',
        tokenize='unicode61 remove_diacritics 2'
    );
    CREATE TRIGGER card_fts_ai AFTER INSERT ON card BEGIN
        INSERT INTO card_fts(rowid, title, plain_text) VALUES (new.rowid, new.title, new.plain_text);
    END;
    CREATE TRIGGER card_fts_ad AFTER DELETE ON card BEGIN
        INSERT INTO card_fts(card_fts, rowid, title, plain_text) VALUES ('delete', old.rowid, old.title, old.plain_text);
    END;
    CREATE TRIGGER card_fts_au AFTER UPDATE OF title, plain_text ON card BEGIN
        INSERT INTO card_fts(card_fts, rowid, title, plain_text) VALUES ('delete', old.rowid, old.title, old.plain_text);
        INSERT INTO card_fts(rowid, title, plain_text) VALUES (new.rowid, new.title, new.plain_text);
    END;
    "#,
    // v2: whiteboards. Elements are positioned in board coordinates (px at zoom 1).
    r#"
    CREATE TABLE whiteboard (
        id          TEXT PRIMARY KEY,
        name        TEXT NOT NULL DEFAULT '',
        viewport_x  REAL NOT NULL DEFAULT 0,    -- board point shown at the top-left of the view
        viewport_y  REAL NOT NULL DEFAULT 0,
        zoom        REAL NOT NULL DEFAULT 1,
        created_at  INTEGER NOT NULL,
        updated_at  INTEGER NOT NULL,
        trashed_at  INTEGER
    );

    CREATE TABLE wb_element (
        id                TEXT PRIMARY KEY,
        whiteboard_id     TEXT NOT NULL REFERENCES whiteboard(id) ON DELETE CASCADE,
        kind              TEXT NOT NULL CHECK (kind IN ('card', 'text', 'section', 'whiteboard')),
        card_id           TEXT REFERENCES card(id) ON DELETE CASCADE,
        ref_whiteboard_id TEXT REFERENCES whiteboard(id) ON DELETE CASCADE,
        x                 REAL NOT NULL,
        y                 REAL NOT NULL,
        w                 REAL NOT NULL,
        h                 REAL,                  -- NULL = height follows content
        z                 INTEGER NOT NULL DEFAULT 0,
        text              TEXT NOT NULL DEFAULT '',  -- text element body / section title
        color             TEXT,
        created_at        INTEGER NOT NULL,
        updated_at        INTEGER NOT NULL,
        CHECK ((kind = 'card') = (card_id IS NOT NULL)),
        CHECK ((kind = 'whiteboard') = (ref_whiteboard_id IS NOT NULL))
    );
    CREATE INDEX wb_element_board ON wb_element(whiteboard_id);
    CREATE INDEX wb_element_card ON wb_element(card_id) WHERE card_id IS NOT NULL;
    CREATE UNIQUE INDEX wb_element_card_once ON wb_element(whiteboard_id, card_id) WHERE card_id IS NOT NULL;

    CREATE TABLE wb_connection (
        id            TEXT PRIMARY KEY,
        whiteboard_id TEXT NOT NULL REFERENCES whiteboard(id) ON DELETE CASCADE,
        from_id       TEXT NOT NULL REFERENCES wb_element(id) ON DELETE CASCADE,
        to_id         TEXT NOT NULL REFERENCES wb_element(id) ON DELETE CASCADE,
        label         TEXT NOT NULL DEFAULT '',
        color         TEXT,
        created_at    INTEGER NOT NULL,
        CHECK (from_id != to_id)
    );
    CREATE INDEX wb_connection_board ON wb_connection(whiteboard_id);
    "#,
    // v3: image and file elements on whiteboards (rebuilds wb_element to widen its CHECKs).
    r#"
    CREATE TABLE wb_element_v3 (
        id                TEXT PRIMARY KEY,
        whiteboard_id     TEXT NOT NULL REFERENCES whiteboard(id) ON DELETE CASCADE,
        kind              TEXT NOT NULL CHECK (kind IN ('card', 'text', 'section', 'whiteboard', 'image', 'file')),
        card_id           TEXT REFERENCES card(id) ON DELETE CASCADE,
        ref_whiteboard_id TEXT REFERENCES whiteboard(id) ON DELETE CASCADE,
        file_id           TEXT REFERENCES file(id) ON DELETE CASCADE,
        x                 REAL NOT NULL,
        y                 REAL NOT NULL,
        w                 REAL NOT NULL,
        h                 REAL,
        z                 INTEGER NOT NULL DEFAULT 0,
        text              TEXT NOT NULL DEFAULT '',
        color             TEXT,
        created_at        INTEGER NOT NULL,
        updated_at        INTEGER NOT NULL,
        CHECK ((kind = 'card') = (card_id IS NOT NULL)),
        CHECK ((kind = 'whiteboard') = (ref_whiteboard_id IS NOT NULL)),
        CHECK ((kind IN ('image', 'file')) = (file_id IS NOT NULL))
    );
    INSERT INTO wb_element_v3 (id, whiteboard_id, kind, card_id, ref_whiteboard_id, x, y, w, h, z, text, color, created_at, updated_at)
        SELECT id, whiteboard_id, kind, card_id, ref_whiteboard_id, x, y, w, h, z, text, color, created_at, updated_at FROM wb_element;
    DROP TABLE wb_element;
    ALTER TABLE wb_element_v3 RENAME TO wb_element;
    CREATE INDEX wb_element_board ON wb_element(whiteboard_id);
    CREATE INDEX wb_element_card ON wb_element(card_id) WHERE card_id IS NOT NULL;
    CREATE INDEX wb_element_file ON wb_element(file_id) WHERE file_id IS NOT NULL;
    CREATE UNIQUE INDEX wb_element_card_once ON wb_element(whiteboard_id, card_id) WHERE card_id IS NOT NULL;
    "#,
    // v4: media cards (a card backed by a PDF/audio/video file), PDF text in search,
    // reading/playback position, and PDF highlights.
    r#"
    ALTER TABLE card ADD COLUMN file_id TEXT REFERENCES file(id) ON DELETE SET NULL;
    ALTER TABLE card ADD COLUMN doc_text TEXT NOT NULL DEFAULT '';   -- extracted document text (PDF)
    ALTER TABLE card ADD COLUMN media_position REAL;                  -- PDF page or media seconds
    CREATE INDEX card_file ON card(file_id) WHERE file_id IS NOT NULL;

    DROP TRIGGER card_fts_ai;
    DROP TRIGGER card_fts_ad;
    DROP TRIGGER card_fts_au;
    DROP TABLE card_fts;
    CREATE VIRTUAL TABLE card_fts USING fts5(
        title, plain_text, doc_text,
        content='card', content_rowid='rowid',
        tokenize='unicode61 remove_diacritics 2'
    );
    CREATE TRIGGER card_fts_ai AFTER INSERT ON card BEGIN
        INSERT INTO card_fts(rowid, title, plain_text, doc_text) VALUES (new.rowid, new.title, new.plain_text, new.doc_text);
    END;
    CREATE TRIGGER card_fts_ad AFTER DELETE ON card BEGIN
        INSERT INTO card_fts(card_fts, rowid, title, plain_text, doc_text) VALUES ('delete', old.rowid, old.title, old.plain_text, old.doc_text);
    END;
    CREATE TRIGGER card_fts_au AFTER UPDATE OF title, plain_text, doc_text ON card BEGIN
        INSERT INTO card_fts(card_fts, rowid, title, plain_text, doc_text) VALUES ('delete', old.rowid, old.title, old.plain_text, old.doc_text);
        INSERT INTO card_fts(rowid, title, plain_text, doc_text) VALUES (new.rowid, new.title, new.plain_text, new.doc_text);
    END;
    INSERT INTO card_fts(card_fts) VALUES ('rebuild');

    CREATE TABLE highlight (
        id              TEXT PRIMARY KEY,
        card_id         TEXT NOT NULL REFERENCES card(id) ON DELETE CASCADE,  -- the PDF card
        page            INTEGER NOT NULL,                                     -- 1-based
        rects           TEXT NOT NULL,          -- JSON [[x, y, w, h], ...] as fractions of the page size
        text            TEXT NOT NULL DEFAULT '',
        color           TEXT NOT NULL DEFAULT '#ffc53d',
        note            TEXT NOT NULL DEFAULT '',
        derived_card_id TEXT REFERENCES card(id) ON DELETE SET NULL,          -- card made from it
        created_at      INTEGER NOT NULL
    );
    CREATE INDEX highlight_card ON highlight(card_id, page);
    "#,
    // v5: area and ink annotations on PDFs (stored alongside text highlights).
    r#"
    ALTER TABLE highlight ADD COLUMN kind TEXT NOT NULL DEFAULT 'text' CHECK (kind IN ('text', 'area', 'ink'));
    ALTER TABLE highlight ADD COLUMN data TEXT NOT NULL DEFAULT '';  -- ink: {"width": pt, "strokes": [[[x, y], ...], ...]}
    "#,
    // v6: links between cards (derived from content), and tag properties ("databases").
    r#"
    CREATE TABLE card_link (
        from_id TEXT NOT NULL REFERENCES card(id) ON DELETE CASCADE,
        to_id   TEXT NOT NULL REFERENCES card(id) ON DELETE CASCADE,
        PRIMARY KEY (from_id, to_id)
    );
    CREATE INDEX card_link_to ON card_link(to_id);

    CREATE TABLE tag_property (
        id         TEXT PRIMARY KEY,
        tag_id     TEXT NOT NULL REFERENCES tag(id) ON DELETE CASCADE,
        name       TEXT NOT NULL,
        kind       TEXT NOT NULL CHECK (kind IN ('text', 'number', 'select', 'multi_select', 'date', 'checkbox', 'url')),
        options    TEXT NOT NULL DEFAULT '[]',   -- select kinds: [{"id", "name", "color"}]
        position   INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
    );
    CREATE INDEX tag_property_tag ON tag_property(tag_id, position);

    CREATE TABLE card_property (
        card_id     TEXT NOT NULL REFERENCES card(id) ON DELETE CASCADE,
        property_id TEXT NOT NULL REFERENCES tag_property(id) ON DELETE CASCADE,
        value       TEXT NOT NULL,               -- JSON, shape depends on the property kind
        PRIMARY KEY (card_id, property_id)
    );
    CREATE INDEX card_property_property ON card_property(property_id);
    "#,
    // v7: freehand drawings on whiteboards (kind 'ink'; strokes stored as JSON in `text`).
    r#"
    CREATE TABLE wb_element_v7 (
        id                TEXT PRIMARY KEY,
        whiteboard_id     TEXT NOT NULL REFERENCES whiteboard(id) ON DELETE CASCADE,
        kind              TEXT NOT NULL CHECK (kind IN ('card', 'text', 'section', 'whiteboard', 'image', 'file', 'ink')),
        card_id           TEXT REFERENCES card(id) ON DELETE CASCADE,
        ref_whiteboard_id TEXT REFERENCES whiteboard(id) ON DELETE CASCADE,
        file_id           TEXT REFERENCES file(id) ON DELETE CASCADE,
        x                 REAL NOT NULL,
        y                 REAL NOT NULL,
        w                 REAL NOT NULL,
        h                 REAL,
        z                 INTEGER NOT NULL DEFAULT 0,
        text              TEXT NOT NULL DEFAULT '',
        color             TEXT,
        created_at        INTEGER NOT NULL,
        updated_at        INTEGER NOT NULL,
        CHECK ((kind = 'card') = (card_id IS NOT NULL)),
        CHECK ((kind = 'whiteboard') = (ref_whiteboard_id IS NOT NULL)),
        CHECK ((kind IN ('image', 'file')) = (file_id IS NOT NULL))
    );
    INSERT INTO wb_element_v7 SELECT id, whiteboard_id, kind, card_id, ref_whiteboard_id, file_id, x, y, w, h, z, text, color, created_at, updated_at FROM wb_element;
    DROP TABLE wb_element;
    ALTER TABLE wb_element_v7 RENAME TO wb_element;
    CREATE INDEX wb_element_board ON wb_element(whiteboard_id);
    CREATE INDEX wb_element_card ON wb_element(card_id) WHERE card_id IS NOT NULL;
    CREATE INDEX wb_element_file ON wb_element(file_id) WHERE file_id IS NOT NULL;
    CREATE UNIQUE INDEX wb_element_card_once ON wb_element(whiteboard_id, card_id) WHERE card_id IS NOT NULL;
    "#,
    // v8: web cards (a card for a web page: its URL plus metadata such as site, description,
    // preview image / favicon / archived copy stored as vault files).
    r#"
    ALTER TABLE card ADD COLUMN url TEXT;
    ALTER TABLE card ADD COLUMN web_meta TEXT NOT NULL DEFAULT '';
    CREATE INDEX card_url ON card(url) WHERE url IS NOT NULL;
    "#,
    // v9: relation properties (value = JSON array of card ids).
    r#"
    CREATE TABLE tag_property_v9 (
        id         TEXT PRIMARY KEY,
        tag_id     TEXT NOT NULL REFERENCES tag(id) ON DELETE CASCADE,
        name       TEXT NOT NULL,
        kind       TEXT NOT NULL CHECK (kind IN ('text', 'number', 'select', 'multi_select', 'date', 'checkbox', 'url', 'relation')),
        options    TEXT NOT NULL DEFAULT '[]',
        position   INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
    );
    INSERT INTO tag_property_v9 SELECT id, tag_id, name, kind, options, position, created_at FROM tag_property;
    DROP TABLE tag_property;
    ALTER TABLE tag_property_v9 RENAME TO tag_property;
    CREATE INDEX tag_property_tag ON tag_property(tag_id, position);
    "#,
    // v10: saved views (named Card Library filter sets; `config` is JSON owned by the UI).
    r#"
    CREATE TABLE saved_view (
        id         TEXT PRIMARY KEY,
        name       TEXT NOT NULL,
        config     TEXT NOT NULL DEFAULT '{}',
        position   INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
    );
    "#,
    // v11: journal days on whiteboards (kind 'journal', the date in `text`), links from
    // journal days to cards (backlinks), and vault settings (key → JSON value).
    r#"
    CREATE TABLE wb_element_v11 (
        id                TEXT PRIMARY KEY,
        whiteboard_id     TEXT NOT NULL REFERENCES whiteboard(id) ON DELETE CASCADE,
        kind              TEXT NOT NULL CHECK (kind IN ('card', 'text', 'section', 'whiteboard', 'image', 'file', 'ink', 'journal')),
        card_id           TEXT REFERENCES card(id) ON DELETE CASCADE,
        ref_whiteboard_id TEXT REFERENCES whiteboard(id) ON DELETE CASCADE,
        file_id           TEXT REFERENCES file(id) ON DELETE CASCADE,
        x                 REAL NOT NULL,
        y                 REAL NOT NULL,
        w                 REAL NOT NULL,
        h                 REAL,
        z                 INTEGER NOT NULL DEFAULT 0,
        text              TEXT NOT NULL DEFAULT '',
        color             TEXT,
        created_at        INTEGER NOT NULL,
        updated_at        INTEGER NOT NULL,
        CHECK ((kind = 'card') = (card_id IS NOT NULL)),
        CHECK ((kind = 'whiteboard') = (ref_whiteboard_id IS NOT NULL)),
        CHECK ((kind IN ('image', 'file')) = (file_id IS NOT NULL))
    );
    INSERT INTO wb_element_v11 SELECT id, whiteboard_id, kind, card_id, ref_whiteboard_id, file_id, x, y, w, h, z, text, color, created_at, updated_at FROM wb_element;
    DROP TABLE wb_element;
    ALTER TABLE wb_element_v11 RENAME TO wb_element;
    CREATE INDEX wb_element_board ON wb_element(whiteboard_id);
    CREATE INDEX wb_element_card ON wb_element(card_id) WHERE card_id IS NOT NULL;
    CREATE INDEX wb_element_file ON wb_element(file_id) WHERE file_id IS NOT NULL;
    CREATE UNIQUE INDEX wb_element_card_once ON wb_element(whiteboard_id, card_id) WHERE card_id IS NOT NULL;

    CREATE TABLE journal_link (
        date  TEXT NOT NULL REFERENCES journal(date) ON DELETE CASCADE,
        to_id TEXT NOT NULL REFERENCES card(id) ON DELETE CASCADE,
        PRIMARY KEY (date, to_id)
    );
    CREATE INDEX journal_link_to ON journal_link(to_id);

    CREATE TABLE setting (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
    );
    "#,
    // v12: programs — cards that run user code (React/JSX or HTML) in a sandbox.
    // `data` is the program's own saved state (JSON object).
    r#"
    CREATE TABLE program (
        card_id    TEXT PRIMARY KEY REFERENCES card(id) ON DELETE CASCADE,
        language   TEXT NOT NULL CHECK (language IN ('jsx', 'html')),
        source     TEXT NOT NULL DEFAULT '',
        css        TEXT NOT NULL DEFAULT '',
        data       TEXT NOT NULL DEFAULT '{}',
        updated_at INTEGER NOT NULL
    );
    "#,
    // v13: highlights on web pages (kind 'web': the quoted text, with the words around it
    // in `data` to find it again on the page; page 0, no rectangles).
    r#"
    CREATE TABLE highlight_v13 (
        id              TEXT PRIMARY KEY,
        card_id         TEXT NOT NULL REFERENCES card(id) ON DELETE CASCADE,
        page            INTEGER NOT NULL,
        rects           TEXT NOT NULL,
        text            TEXT NOT NULL DEFAULT '',
        color           TEXT NOT NULL DEFAULT '#ffc53d',
        note            TEXT NOT NULL DEFAULT '',
        derived_card_id TEXT REFERENCES card(id) ON DELETE SET NULL,
        created_at      INTEGER NOT NULL,
        kind            TEXT NOT NULL DEFAULT 'text' CHECK (kind IN ('text', 'area', 'ink', 'web')),
        data            TEXT NOT NULL DEFAULT ''
    );
    INSERT INTO highlight_v13 SELECT id, card_id, page, rects, text, color, note, derived_card_id, created_at, kind, data FROM highlight;
    DROP TABLE highlight;
    ALTER TABLE highlight_v13 RENAME TO highlight;
    CREATE INDEX highlight_card ON highlight(card_id, page);
    "#,
    // v14: connection styles (line, arrows, width), property settings (a relation limited
    // to one tag), and programs with several source files and data granted to them.
    r#"
    ALTER TABLE wb_connection ADD COLUMN style TEXT NOT NULL DEFAULT '';
    ALTER TABLE tag_property ADD COLUMN config TEXT NOT NULL DEFAULT '{}';
    ALTER TABLE program ADD COLUMN files TEXT NOT NULL DEFAULT '{}';
    ALTER TABLE program ADD COLUMN inputs TEXT NOT NULL DEFAULT '[]';
    "#,
];

pub const SCHEMA_VERSION: i64 = MIGRATIONS.len() as i64;

pub fn open(path: &Path, create: bool) -> rusqlite::Result<Connection> {
    let mut flags = OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    if create {
        flags |= OpenFlags::SQLITE_OPEN_CREATE;
    }
    let conn = Connection::open_with_flags(path, flags)?;
    conn.busy_timeout(std::time::Duration::from_secs(5))?;
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA foreign_keys = ON;",
    )?;
    conn.create_collation("FOLD", fold_cmp)?;
    Ok(conn)
}

/// Case- and accent-insensitive ordering ("Électron" sorts with "electron").
/// Registered per connection; never used in schema objects, so the DB stays
/// readable by plain sqlite3.
fn fold_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    fn fold(s: &str) -> impl Iterator<Item = char> + '_ {
        use unicode_normalization::{UnicodeNormalization, char::is_combining_mark};
        s.nfd().filter(|c| !is_combining_mark(*c)).flat_map(char::to_lowercase)
    }
    fold(a).cmp(fold(b)).then_with(|| a.cmp(b))
}

#[derive(Debug)]
pub enum MigrateError {
    Sql(rusqlite::Error),
    TooNew { found: i64, supported: i64 },
    ForeignKeys(i64),
}

impl From<rusqlite::Error> for MigrateError {
    fn from(e: rusqlite::Error) -> Self {
        MigrateError::Sql(e)
    }
}

impl std::fmt::Display for MigrateError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            MigrateError::Sql(e) => write!(f, "database error: {e}"),
            MigrateError::TooNew { found, supported } => write!(
                f,
                "this vault uses schema v{found}, but this app only supports up to v{supported}; update the app"
            ),
            MigrateError::ForeignKeys(n) => write!(f, "{n} foreign key violations after migration"),
        }
    }
}

/// Bring the database up to `SCHEMA_VERSION`. Returns the version it started at.
pub fn migrate(conn: &mut Connection) -> Result<i64, MigrateError> {
    let start: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
    if start > SCHEMA_VERSION {
        return Err(MigrateError::TooNew { found: start, supported: SCHEMA_VERSION });
    }
    if start == SCHEMA_VERSION {
        return Ok(start);
    }
    // Table rebuilds (create new → copy → drop old → rename) need FK enforcement off,
    // or dropping the old table cascades into referencing tables. It can only be
    // toggled outside a transaction; integrity is checked before each commit instead.
    conn.execute_batch("PRAGMA foreign_keys = OFF;")?;
    let result = (|| {
        for (i, sql) in MIGRATIONS.iter().enumerate().skip(start as usize) {
            let tx = conn.transaction()?;
            tx.execute_batch(sql)?;
            let violations: i64 = tx.query_row("SELECT count(*) FROM pragma_foreign_key_check", [], |r| r.get(0))?;
            if violations > 0 {
                return Err(MigrateError::ForeignKeys(violations)); // tx rolls back on drop
            }
            tx.pragma_update(None, "user_version", (i + 1) as i64)?;
            tx.commit()?;
        }
        Ok(start)
    })();
    conn.execute_batch("PRAGMA foreign_keys = ON;")?;
    result
}
