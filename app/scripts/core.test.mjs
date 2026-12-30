// Smoke tests for the Rust addon, run with plain Node (no Electron needed).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { Vault, SCHEMA_VERSION } = require('../core/tesellia_core.node');

const tmp = mkdtempSync(join(tmpdir(), 'tesellia-test-'));

/** SQL that undoes migrations v6…v4 (v5 goes with the highlight table), restoring the exact v3 card/FTS shape (for migration tests). */
const UNDO_V4 = `PRAGMA foreign_keys = OFF;
  ALTER TABLE wb_connection DROP COLUMN style;
  DROP TABLE IF EXISTS saved_view;
  DROP TABLE IF EXISTS journal_link; DROP TABLE IF EXISTS setting;
  DROP TABLE IF EXISTS program;
  DROP INDEX card_url; ALTER TABLE card DROP COLUMN url; ALTER TABLE card DROP COLUMN web_meta;
  DROP TABLE card_property; DROP TABLE tag_property; DROP TABLE card_link;
  DROP TABLE highlight;
  DROP TRIGGER card_fts_ai; DROP TRIGGER card_fts_ad; DROP TRIGGER card_fts_au; DROP TABLE card_fts;
  DROP INDEX card_file;
  ALTER TABLE card DROP COLUMN file_id; ALTER TABLE card DROP COLUMN doc_text; ALTER TABLE card DROP COLUMN media_position;
  CREATE VIRTUAL TABLE card_fts USING fts5(title, plain_text, content='card', content_rowid='rowid', tokenize='unicode61 remove_diacritics 2');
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
  INSERT INTO card_fts(card_fts) VALUES ('rebuild');`;
test.after(() => rmSync(tmp, { recursive: true, force: true }));

test('create vault lays out folders and migrates the DB', () => {
  const v = Vault.create(tmp, 'Alpha');
  assert.equal(v.info.name, 'Alpha');
  assert.equal(v.info.schemaVersion, SCHEMA_VERSION);
  assert.ok(existsSync(join(tmp, 'Alpha', '.tesellia', 'vault.json')));
  assert.ok(existsSync(join(tmp, 'Alpha', '.tesellia', 'tesellia.db')));
  assert.ok(existsSync(join(tmp, 'Alpha', 'files')));
  v.close();
  assert.ok(Vault.isVault(join(tmp, 'Alpha')));
});

test('rejects unsafe names and non-empty folders', () => {
  assert.throws(() => Vault.create(tmp, 'a/../evil'), /not allowed/);
  assert.throws(() => Vault.create(tmp, '.hidden'), /cannot start/);
  assert.throws(() => Vault.create(tmp, '..'), /cannot start/);
  assert.throws(() => Vault.create(tmp, 'Alpha'), /not empty/);
  assert.throws(() => Vault.open(tmp), /not a vault/);
});

test('cards: create, update, list, search, trash survive reopen', () => {
  let v = Vault.open(join(tmp, 'Alpha'));
  const a = v.createCard({ title: 'Rust ownership', plainText: 'Borrowing and lifetimes explained' });
  const b = v.createCard({ title: 'Électron notes', plainText: 'main process and renderer' });
  assert.equal(v.listCards().length, 2);

  v.updateCard(b.id, { plainText: 'preload bridges the renderer' });
  assert.equal(v.getCard(b.id).title, 'Électron notes');

  assert.deepEqual(v.searchCards('lifetime').map(c => c.id), [a.id]);
  assert.deepEqual(v.searchCards('electron').map(c => c.id), [b.id], 'diacritics folded');
  assert.match(v.searchCards('preload')[0].excerpt, /\[\[preload\]\]/);
  assert.equal(v.searchCards('"; DROP TABLE card; --').length, 0, 'query is escaped');

  v.trashCard(a.id);
  v.close();
  assert.throws(() => v.listCards(), /closed/);

  v = Vault.open(join(tmp, 'Alpha'));
  assert.deepEqual(v.listCards().map(c => c.id), [b.id]);
  assert.equal(v.searchCards('lifetime').length, 0);
  v.close();
});

test('tags: set, dedupe case-insensitively, filter, rename, color, delete', () => {
  const v = Vault.open(join(tmp, 'Alpha'));
  const a = v.createCard({ title: 'Tagged A', plainText: 'alpha text' });
  const b = v.createCard({ title: 'Tagged B', plainText: 'beta text' });

  const tags = v.setCardTags(a.id, ['#Research', 'reading', 'research ']);
  assert.deepEqual(tags.map((t) => t.name), ['reading', 'Research'], 'deduped, # stripped, sorted');
  v.setCardTags(b.id, ['RESEARCH']);

  const all = v.listTags();
  const research = all.find((t) => t.name === 'Research');
  assert.equal(research.cardCount, 2);
  assert.equal(all.length, 2);

  assert.deepEqual(v.listCards({ tagId: all.find((t) => t.name === 'reading').id }).map((c) => c.id), [a.id]);
  assert.deepEqual(v.searchCards('text', { tagId: research.id }).map((c) => c.id).sort(), [a.id, b.id].sort());
  assert.deepEqual(v.getCard(b.id).tags.map((t) => t.name), ['Research']);
  assert.deepEqual(v.listCards().find((c) => c.id === a.id).tags.map((t) => t.name), ['reading', 'Research']);

  assert.throws(() => v.renameTag(research.id, 'Reading'), /already exists/);
  v.renameTag(research.id, 'Papers');
  v.setTagColor(research.id, '#FF8800');
  assert.throws(() => v.setTagColor(research.id, 'red'), /invalid color/);
  assert.equal(v.listTags().find((t) => t.id === research.id).color, '#ff8800');

  v.trashCard(b.id);
  assert.equal(v.listTags().find((t) => t.id === research.id).cardCount, 1, 'trashed cards not counted');

  v.deleteTag(research.id);
  assert.deepEqual(v.getCard(a.id).tags.map((t) => t.name), ['reading']);
  assert.throws(() => v.setCardTags('nope', ['x']), /card not found/);
  assert.throws(() => v.setCardTags(a.id, ['  ']), /empty/);
  v.close();
});

test('trash: list, restore, delete forever, empty', () => {
  const v = Vault.open(join(tmp, 'Alpha'));
  const c = v.createCard({ title: 'Disposable' });
  v.trashCard(c.id);
  assert.throws(() => v.trashCard(c.id), /not found/, 'already trashed');
  assert.ok(v.listCards({ trashed: true }).some((x) => x.id === c.id));
  assert.ok(!v.listCards().some((x) => x.id === c.id));

  v.restoreCard(c.id);
  assert.ok(v.listCards().some((x) => x.id === c.id));
  assert.throws(() => v.deleteCardForever(c.id), /not found/, 'only trashed cards can be purged');

  v.trashCard(c.id);
  v.deleteCardForever(c.id);
  assert.equal(v.getCard(c.id), null);

  const before = v.listCards({ trashed: true }).length;
  assert.equal(v.emptyTrash(), before);
  assert.equal(v.listCards({ trashed: true }).length, 0);
  assert.equal(v.searchCards('alpha').length, 1, 'FTS stays consistent after deletes');
  v.close();
});

test('sorting', () => {
  const v = Vault.open(join(tmp, 'Alpha'));
  const titles = v.listCards({ sort: 'title' }).map((c) => c.title);
  assert.deepEqual(titles, [...titles].sort((x, y) => x.localeCompare(y, undefined, { sensitivity: 'base' })));
  assert.throws(() => v.listCards({ sort: 'bogus' }));
  v.close();
});

test('journal: save, read, list range, blank deletes, validates dates', () => {
  const v = Vault.open(join(tmp, 'Alpha'));
  assert.equal(v.getJournal('2026-12-24'), null);
  v.saveJournal('2026-12-24', '{"type":"doc"}', 'Christmas eve notes');
  v.saveJournal('2026-12-26', '{"type":"doc"}', 'Boxing day');
  v.saveJournal('2026-12-26', '{"type":"doc","v":2}', 'Boxing day, edited');
  assert.equal(v.getJournal('2026-12-26').plainText, 'Boxing day, edited');
  assert.deepEqual(v.listJournalDates('2026-12-01', '2026-12-31'), ['2026-12-24', '2026-12-26']);

  assert.equal(v.saveJournal('2026-12-24', '{"type":"doc"}', '   '), null);
  assert.deepEqual(v.listJournalDates('2026-12-01', '2026-12-31'), ['2026-12-26']);

  assert.throws(() => v.getJournal('2026-13-01'), /invalid date/);
  assert.throws(() => v.getJournal('../../etc'), /invalid date/);
  v.close();
});

test('whiteboards: elements, connections, viewport, visibility rules', () => {
  const v = Vault.open(join(tmp, 'Alpha'));
  assert.equal(v.info.schemaVersion, SCHEMA_VERSION);
  const board = v.createWhiteboard('  Thesis  ');
  assert.equal(board.name, 'Thesis');
  assert.equal(board.zoom, 1);

  const c1 = v.createCard({ title: 'Claim', plainText: 'main claim' });
  const c2 = v.createCard({ title: 'Evidence', plainText: 'supporting data' });
  const e1 = v.addElement(board.id, { kind: 'card', cardId: c1.id, x: 0, y: 0 });
  const e2 = v.addElement(board.id, { kind: 'card', cardId: c2.id, x: 400, y: 0 });
  assert.equal(e1.cardTitle, 'Claim');
  assert.equal(e1.w, 320);
  assert.equal(e1.h, undefined, 'auto height');
  assert.ok(e2.z > e1.z, 'new elements stack on top');
  assert.throws(() => v.addElement(board.id, { kind: 'card', cardId: c1.id, x: 9, y: 9 }), /already on this whiteboard/);
  assert.throws(() => v.addElement(board.id, { kind: 'card', x: 0, y: 0 }), /needs cardId/);
  assert.throws(() => v.addElement(board.id, { kind: 'blob', x: 0, y: 0 }), /unknown element kind/);
  assert.throws(() => v.addElement(board.id, { kind: 'text', x: NaN, y: 0 }), /invalid x/);

  const text = v.addElement(board.id, { kind: 'text', x: 0, y: 300, text: 'note to self' });
  const section = v.addElement(board.id, { kind: 'section', x: -50, y: -50, w: 900, h: 500, text: 'Argument' });
  assert.equal(section.h, 500);

  const conn = v.addConnection(board.id, e1.id, e2.id);
  assert.throws(() => v.addConnection(board.id, e1.id, e1.id), /itself/);
  v.updateConnection(conn.id, '  supports  ', '#00AA00');

  v.updateElements(board.id, [
    { id: e1.id, x: 10, y: 20, z: 99 },
    { id: text.id, text: 'edited', color: '#123456' },
    { id: section.id, autoHeight: true },
  ]);
  assert.throws(() => v.updateElements(board.id, [{ id: e1.id, w: 5 }]), /too small/);
  assert.throws(() => v.updateElements(board.id, [{ id: 'nope', x: 1 }]), /element not found/);

  let data = v.getWhiteboard(board.id);
  const byId = Object.fromEntries(data.elements.map((e) => [e.id, e]));
  assert.deepEqual([byId[e1.id].x, byId[e1.id].y, byId[e1.id].z], [10, 20, 99]);
  assert.equal(byId[text.id].text, 'edited');
  assert.equal(byId[text.id].color, '#123456');
  assert.equal(byId[section.id].h, undefined);
  assert.equal(data.connections[0].label, 'supports');
  assert.equal(data.connections[0].color, '#00aa00');
  assert.equal(data.elements.at(-1).id, e1.id, 'ordered by z');

  // Card edits show through every instance.
  v.updateCard(c1.id, { title: 'Main claim' });
  assert.equal(v.getWhiteboard(board.id).elements.find((e) => e.id === e1.id).cardTitle, 'Main claim');

  // Trashed cards (and their connections) are hidden; restoring brings them back.
  v.trashCard(c2.id);
  data = v.getWhiteboard(board.id);
  assert.ok(!data.elements.some((e) => e.id === e2.id));
  assert.equal(data.connections.length, 0);
  v.restoreCard(c2.id);
  assert.equal(v.getWhiteboard(board.id).connections.length, 1);

  // Removing an element drops its connections; the card stays in the library.
  v.deleteElements(board.id, [e2.id]);
  assert.equal(v.getWhiteboard(board.id).connections.length, 0);
  assert.ok(v.getCard(c2.id));

  // Same card on two boards; nested board element.
  const other = v.createWhiteboard('Reading list');
  v.addElement(other.id, { kind: 'card', cardId: c1.id, x: 0, y: 0 });
  assert.deepEqual(v.whiteboardsForCard(c1.id).map((b) => b.name), ['Reading list', 'Thesis']);
  const nested = v.addElement(board.id, { kind: 'whiteboard', refWhiteboardId: other.id, x: 0, y: 600 });
  assert.equal(nested.refWhiteboardName, 'Reading list');
  assert.throws(() => v.addElement(board.id, { kind: 'whiteboard', refWhiteboardId: board.id, x: 0, y: 0 }), /contain itself/);

  v.setWhiteboardViewport(board.id, -120.5, 40, 9);
  const b = v.getWhiteboard(board.id).board;
  assert.deepEqual([b.viewportX, b.viewportY, b.zoom], [-120.5, 40, 4], 'zoom clamped');

  const list = v.listWhiteboards();
  assert.equal(list.find((x) => x.id === board.id).cardCount, 1);

  // Trash / restore / delete forever for boards.
  v.trashWhiteboard(other.id);
  assert.ok(!v.listWhiteboards().some((x) => x.id === other.id));
  assert.ok(!v.getWhiteboard(board.id).elements.some((e) => e.id === nested.id), 'link to trashed board hidden');
  assert.deepEqual(v.whiteboardsForCard(c1.id).map((x) => x.name), ['Thesis']);
  v.restoreWhiteboard(other.id);
  v.trashWhiteboard(other.id);
  v.deleteWhiteboardForever(other.id);
  assert.throws(() => v.getWhiteboard(other.id), /whiteboard not found/);
  assert.ok(v.getCard(c1.id), 'cards survive board deletion');

  // Deleting a card forever removes its instances.
  v.trashCard(c1.id);
  v.deleteCardForever(c1.id);
  assert.ok(!v.getWhiteboard(board.id).elements.some((e) => e.cardId === c1.id));
  v.close();
});

test('a v1 vault (M1) migrates to the current schema and keeps its data', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const v = Vault.create(tmp, 'Legacy');
  const card = v.createCard({ title: 'Old card', plainText: 'from M1' });
  v.close();

  // Roll the DB back to schema v1 by hand.
  const dbPath = join(tmp, 'Legacy', '.tesellia', 'tesellia.db');
  const raw = new DatabaseSync(dbPath);
  raw.exec(UNDO_V4 + 'DROP TABLE wb_connection; DROP TABLE wb_element; DROP TABLE whiteboard; PRAGMA user_version = 1;');
  raw.close();

  const v2 = Vault.open(join(tmp, 'Legacy'));
  assert.equal(v2.info.schemaVersion, SCHEMA_VERSION);
  assert.equal(v2.getCard(card.id).title, 'Old card');
  const board = v2.createWhiteboard('New');
  v2.addElement(board.id, { kind: 'card', cardId: card.id, x: 0, y: 0 });
  v2.close();

  // A vault from a newer app version is refused, not damaged.
  const raw2 = new DatabaseSync(dbPath);
  raw2.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1};`);
  raw2.close();
  assert.throws(() => Vault.open(join(tmp, 'Legacy')), /update the app/);
});

test('files: import from disk and from bytes, metadata, paths, limits', async () => {
  const { writeFileSync, readFileSync } = await import('node:fs');
  const v = Vault.open(join(tmp, 'Alpha'));
  const src = join(tmp, 'diagram.PNG');
  writeFileSync(src, Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
  const f = v.importFile(src);
  assert.equal(f.name, 'diagram.PNG');
  assert.equal(f.mime, 'image/png');
  assert.equal(f.size, 7);
  const stored = v.filePath(f.id);
  assert.ok(stored.endsWith(`${f.id}.png`), 'stored under id with lowercase extension');
  assert.ok(stored.startsWith(join(tmp, 'Alpha', 'files')));
  assert.deepEqual(readFileSync(stored), readFileSync(src));

  const d = v.importFileData('../../etc/notes.md', Buffer.from('# Hi'));
  assert.equal(d.name, 'notes.md', 'path components stripped');
  assert.equal(d.mime, 'text/markdown');
  assert.ok(v.filePath(d.id).startsWith(join(tmp, 'Alpha', 'files')));

  const odd = v.importFileData('weird.ex$e', Buffer.from('x'));
  assert.ok(v.filePath(odd.id).endsWith(odd.id), 'unsafe extension dropped on disk');
  assert.equal(odd.mime, 'application/octet-stream');

  assert.throws(() => v.importFile(join(tmp, 'missing.png')), /missing\.png/);
  assert.throws(() => v.importFile(tmp), /not a file/);
  assert.throws(() => v.importFileData('', Buffer.from('x')), /empty/);
  assert.equal(v.filePath('nope'), null);
  assert.equal(v.getFile(f.id).name, 'diagram.PNG');
  v.close();
});

test('whiteboards: image/file elements and restoring by id', () => {
  const v = Vault.open(join(tmp, 'Alpha'));
  const board = v.createWhiteboard('Media');
  const img = v.importFileData('photo.jpg', Buffer.from([1, 2, 3]));
  const doc = v.importFileData('paper.pdf', Buffer.from('%PDF-1.4'));
  const ei = v.addElement(board.id, { kind: 'image', fileId: img.id, x: 0, y: 0, w: 300, h: 200 });
  assert.equal(ei.fileMime, 'image/jpeg');
  assert.equal(ei.fileName, 'photo.jpg');
  const ef = v.addElement(board.id, { kind: 'file', fileId: doc.id, x: 400, y: 0 });
  assert.equal(ef.w, 260);
  assert.equal(ef.fileSize, 8);
  assert.throws(() => v.addElement(board.id, { kind: 'image', x: 0, y: 0 }), /needs fileId/);
  assert.throws(() => v.addElement(board.id, { kind: 'image', fileId: 'nope', x: 0, y: 0 }), /file not found/);

  // Undo path: delete, then restore with the same ids (element + connection).
  const conn = v.addConnection(board.id, ei.id, ef.id, { label: 'cites', color: '#ff0000' });
  assert.equal(conn.label, 'cites');
  v.deleteElements(board.id, [ef.id]);
  const back = v.addElement(board.id, { id: ef.id, kind: 'file', fileId: doc.id, x: 400, y: 0 });
  assert.equal(back.id, ef.id);
  v.addConnection(board.id, ei.id, ef.id, { id: conn.id, label: 'cites' });
  assert.deepEqual(v.getWhiteboard(board.id).connections.map((c) => c.id), [conn.id]);
  assert.throws(() => v.addElement(board.id, { id: ef.id, kind: 'text', x: 0, y: 0 }), /already in use/);
  assert.throws(() => v.addElement(board.id, { id: 'x; DROP', kind: 'text', x: 0, y: 0 }), /invalid id/);
  v.close();
});

test('v2 → v3 migration rebuilds wb_element without losing elements or connections', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const v = Vault.create(tmp, 'BoardsV2');
  const board = v.createWhiteboard('Old board');
  const a = v.addElement(board.id, { kind: 'text', x: 0, y: 0, text: 'A' });
  const b = v.addElement(board.id, { kind: 'text', x: 300, y: 0, text: 'B' });
  const conn = v.addConnection(board.id, a.id, b.id, { label: 'keep me' });
  v.close();

  // Recreate the exact v2 table shape (no file_id, narrower CHECK) and mark the DB as v2.
  const raw = new DatabaseSync(join(tmp, 'BoardsV2', '.tesellia', 'tesellia.db'));
  raw.exec(UNDO_V4 + `
    CREATE TABLE old_el AS SELECT id, whiteboard_id, kind, card_id, ref_whiteboard_id, x, y, w, h, z, text, color, created_at, updated_at FROM wb_element;
    DROP TABLE wb_element;
    CREATE TABLE wb_element (
      id TEXT PRIMARY KEY, whiteboard_id TEXT NOT NULL REFERENCES whiteboard(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('card', 'text', 'section', 'whiteboard')),
      card_id TEXT REFERENCES card(id) ON DELETE CASCADE, ref_whiteboard_id TEXT REFERENCES whiteboard(id) ON DELETE CASCADE,
      x REAL NOT NULL, y REAL NOT NULL, w REAL NOT NULL, h REAL, z INTEGER NOT NULL DEFAULT 0,
      text TEXT NOT NULL DEFAULT '', color TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
    INSERT INTO wb_element SELECT * FROM old_el; DROP TABLE old_el;
    PRAGMA user_version = 2;`);
  raw.close();

  const v3 = Vault.open(join(tmp, 'BoardsV2'));
  assert.equal(v3.info.schemaVersion, SCHEMA_VERSION);
  const data = v3.getWhiteboard(board.id);
  assert.deepEqual(data.elements.map((e) => e.text).sort(), ['A', 'B']);
  assert.deepEqual(data.connections.map((c) => [c.id, c.label]), [[conn.id, 'keep me']], 'connection survived the rebuild');
  // FK enforcement is back on: deleting an element still cascades to its connections.
  v3.deleteElements(board.id, [a.id]);
  assert.equal(v3.getWhiteboard(board.id).connections.length, 0);
  v3.close();
});

test('media cards: file-backed cards, kinds, doc text search, position', () => {
  const v = Vault.open(join(tmp, 'Alpha'));
  const pdfFile = v.importFileData('Attention Is All You Need.pdf', Buffer.from('%PDF-1.4'));
  const mp3 = v.importFileData('lecture.mp3', Buffer.from([1, 2]));
  const mp4 = v.importFileData('demo.mp4', Buffer.from([1, 2]));
  const pdf = v.createCard({ title: 'Attention paper', fileId: pdfFile.id, docText: 'The Transformer relies entirely on self-attention mechanisms.' });
  assert.equal(pdf.kind, 'pdf');
  assert.equal(pdf.fileName, 'Attention Is All You Need.pdf');
  assert.equal(pdf.fileMime, 'application/pdf');
  const audio = v.createCard({ title: 'Lecture', fileId: mp3.id });
  const video = v.createCard({ title: 'Demo', fileId: mp4.id });
  assert.equal(audio.kind, 'audio');
  assert.equal(video.kind, 'video');
  assert.throws(() => v.createCard({ title: 'x', fileId: 'nope' }), /file not found/);

  // Document text is searchable; the snippet comes from wherever the match is.
  const hit = v.searchCards('transformer');
  assert.deepEqual(hit.map((c) => c.id), [pdf.id]);
  assert.match(hit[0].excerpt, /\[\[Transformer\]\]/);
  assert.equal(hit[0].kind, 'pdf');
  // Notes still win the excerpt in listings when present; else the doc text shows.
  assert.match(v.listCards({ kind: 'pdf' })[0].excerpt, /^The Transformer/);

  assert.deepEqual(v.listCards({ kind: 'pdf' }).map((c) => c.id), [pdf.id]);
  assert.deepEqual(v.listCards({ kind: 'media' }).map((c) => c.id).sort(), [audio.id, video.id].sort());
  assert.ok(v.listCards({ kind: 'note' }).every((c) => c.kind === 'note' && !c.fileId));
  assert.throws(() => v.listCards({ kind: 'bogus' }), /unknown card kind/);
  assert.deepEqual(v.searchCards('lecture', { kind: 'media' }).map((c) => c.id), [audio.id]);

  // Notes on a media card don't touch its file; position is remembered.
  const updated = v.updateCard(pdf.id, { plainText: 'my notes about attention' });
  assert.equal(updated.fileId, pdfFile.id);
  v.setMediaPosition(pdf.id, 7);
  v.setMediaPosition(audio.id, 93.5);
  assert.equal(v.getCard(pdf.id).mediaPosition, 7);
  assert.equal(v.getCard(audio.id).mediaPosition, 93.5);
  assert.throws(() => v.setMediaPosition(pdf.id, -1), /invalid position/);

  // Card elements on boards expose the backing file for previews.
  const b = v.createWhiteboard('Media cards');
  const el = v.addElement(b.id, { kind: 'card', cardId: video.id, x: 0, y: 0 });
  assert.equal(el.cardFileMime, 'video/mp4');
  assert.equal(el.cardFileId, mp4.id);
  v.close();
});

test('highlights: add, list in reading order, update, link derived card, cascade', () => {
  const v = Vault.open(join(tmp, 'Alpha'));
  const pdf = v.listCards({ kind: 'pdf' })[0];
  const h2 = v.addHighlight(pdf.id, { page: 2, rects: [[0.1, 0.5, 0.3, 0.02]], text: '  later  ' });
  const h1b = v.addHighlight(pdf.id, { page: 1, rects: [[0.1, 0.6, 0.3, 0.02]], text: 'lower', color: '#30A46C' });
  const h1a = v.addHighlight(pdf.id, { page: 1, rects: [[0.1, 0.2, 0.5, 0.02], [0.1, 0.22, 0.2, 0.02]], text: 'upper' });
  assert.equal(h2.text, 'later');
  assert.equal(h1a.color, '#ffc53d', 'default yellow');
  assert.equal(h1b.color, '#30a46c');
  assert.deepEqual(v.listHighlights(pdf.id).map((h) => h.id), [h1a.id, h1b.id, h2.id], 'page, then top to bottom');
  assert.deepEqual(v.listHighlights(pdf.id)[0].rects, [[0.1, 0.2, 0.5, 0.02], [0.1, 0.22, 0.2, 0.02]]);

  assert.throws(() => v.addHighlight(pdf.id, { page: 0, rects: [[0, 0, 1, 1]], text: '' }), /start at 1/);
  assert.throws(() => v.addHighlight(pdf.id, { page: 1, rects: [], text: '' }), /1–500/);
  assert.throws(() => v.addHighlight(pdf.id, { page: 1, rects: [[0, 0, 5, 1]], text: '' }), /within the page/);
  assert.throws(() => v.addHighlight(pdf.id, { page: 1, rects: [[0, 0, 1, 1]], text: '', color: 'red' }), /invalid color/);
  const note = v.listCards({ kind: 'note' })[0];
  assert.throws(() => v.addHighlight(note.id, { page: 1, rects: [[0, 0, 1, 1]], text: '' }), /only for PDF/);

  const derived = v.createCard({ title: 'From highlight', plainText: 'upper' });
  let h = v.updateHighlight(h1a.id, { note: 'important', color: '#e5484d', derivedCardId: derived.id });
  assert.deepEqual([h.note, h.color, h.derivedCardId], ['important', '#e5484d', derived.id]);
  // Deleting the derived card forever unlinks it; deleting the PDF card removes its highlights.
  v.trashCard(derived.id);
  v.deleteCardForever(derived.id);
  assert.equal(v.listHighlights(pdf.id)[0].derivedCardId, undefined);
  v.deleteHighlight(h2.id);
  assert.equal(v.listHighlights(pdf.id).length, 2);
  v.trashCard(pdf.id);
  v.deleteCardForever(pdf.id);
  assert.equal(v.listHighlights(pdf.id).length, 0);
  v.close();
});

test('v3 → v4 migration keeps cards searchable', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const v = Vault.create(tmp, 'CardsV3');
  const c = v.createCard({ title: 'Old searchable', plainText: 'quokka facts' });
  v.close();
  // Rebuild the v3 shape: 2-column FTS, no media columns, no highlight table.
  const raw = new DatabaseSync(join(tmp, 'CardsV3', '.tesellia', 'tesellia.db'));
  raw.exec(UNDO_V4 + `
    PRAGMA user_version = 3;`);
  raw.close();
  const v4 = Vault.open(join(tmp, 'CardsV3'));
  assert.equal(v4.info.schemaVersion, SCHEMA_VERSION);
  assert.deepEqual(v4.searchCards('quokka').map((x) => x.id), [c.id], 'FTS rebuilt with existing rows');
  assert.equal(v4.getCard(c.id).kind, 'note');
  v4.close();
});

test('area and ink annotations', () => {
  const v = Vault.open(join(tmp, 'Alpha'));
  const f = v.importFileData('figures.pdf', Buffer.from('%PDF-1.4'));
  const pdf = v.createCard({ title: 'Figures', fileId: f.id });
  const area = v.addHighlight(pdf.id, { kind: 'area', page: 1, rects: [[0.1, 0.1, 0.5, 0.3]], text: 'Figure 1', color: '#0090ff' });
  assert.equal(area.kind, 'area');
  assert.throws(() => v.addHighlight(pdf.id, { kind: 'area', page: 1, rects: [[0, 0, 0.1, 0.1], [0.2, 0.2, 0.1, 0.1]], text: '' }), /exactly one/);

  const strokes = { width: 2, strokes: [[[0.1, 0.5], [0.2, 0.55], [0.3, 0.5]], [[0.4, 0.4]]] };
  const ink = v.addHighlight(pdf.id, { kind: 'ink', page: 2, rects: [[0.1, 0.4, 0.2, 0.15]], text: '', data: JSON.stringify(strokes), color: '#e5484d' });
  assert.equal(ink.kind, 'ink');
  assert.deepEqual(JSON.parse(ink.data), strokes);
  for (const bad of ['nope', '{}', JSON.stringify({ width: 2, strokes: [] }), JSON.stringify({ width: 2, strokes: [[[2, 0]]] }), JSON.stringify({ width: 0, strokes: [[[0, 0]]] })]) {
    assert.throws(() => v.addHighlight(pdf.id, { kind: 'ink', page: 1, rects: [[0, 0, 1, 1]], text: '', data: bad }), /invalid ink data/);
  }
  assert.throws(() => v.addHighlight(pdf.id, { kind: 'stamp', page: 1, rects: [[0, 0, 1, 1]], text: '' }), /unknown annotation kind/);

  const list = v.listHighlights(pdf.id);
  assert.deepEqual(list.map((h) => h.kind), ['area', 'ink']);
  assert.equal(v.addHighlight(pdf.id, { page: 1, rects: [[0, 0.9, 0.1, 0.02]], text: 'plain' }).kind, 'text', 'text is the default');
  v.close();
});

test('card links: extracted from content, backlinks, cleanup', () => {
  const v = Vault.open(join(tmp, 'Alpha'));
  const target = v.createCard({ title: 'Link target' });
  const other = v.createCard({ title: 'Other target' });
  const mention = (id, title) => ({ type: 'cardLink', attrs: { id, title } });
  const doc = (...inline) => JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', content: inline }] });

  const a = v.createCard({ title: 'Source A', content: doc({ type: 'text', text: 'see ' }, mention(target.id, 'Link target')) });
  const b = v.createCard({ title: 'Source B' });
  v.updateCard(b.id, { content: JSON.stringify({ type: 'doc', content: [{ type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [mention(target.id, 'x'), mention(other.id, 'y'), mention(target.id, 'dup')] }] }] }] }) });
  assert.deepEqual(v.listBacklinks(target.id).map((c) => c.title).sort(), ['Source A', 'Source B']);
  assert.deepEqual(v.listBacklinks(other.id).map((c) => c.title), ['Source B']);

  // Editing content replaces links; self-links and unknown ids are ignored; title-only edits keep links.
  v.updateCard(b.id, { content: doc(mention(other.id, 'y'), mention(b.id, 'self'), mention('missing-id', '?')) });
  assert.deepEqual(v.listBacklinks(target.id).map((c) => c.title), ['Source A']);
  assert.deepEqual(v.listBacklinks(b.id), []);
  v.updateCard(a.id, { title: 'Source A renamed' });
  assert.deepEqual(v.listBacklinks(target.id).map((c) => c.title), ['Source A renamed']);

  // Trashed sources are hidden; deleting forever removes the link rows.
  v.trashCard(a.id);
  assert.deepEqual(v.listBacklinks(target.id), []);
  v.restoreCard(a.id);
  assert.equal(v.listBacklinks(target.id).length, 1);
  v.trashCard(a.id);
  v.deleteCardForever(a.id);
  v.restoreCard; // noop reference
  assert.deepEqual(v.listBacklinks(target.id), []);
  v.close();
});

test('tag properties: kinds, validation, table, card view, cleanup', () => {
  const v = Vault.open(join(tmp, 'Alpha'));
  const c1 = v.createCard({ title: 'Book: Dune' });
  const c2 = v.createCard({ title: 'Book: Emma' });
  v.setCardTags(c1.id, ['book']);
  v.setCardTags(c2.id, ['book']);
  const tag = v.listTags().find((t) => t.name === 'book');

  const status = v.addTagProperty(tag.id, { name: 'Status', kind: 'select', options: [{ id: '', name: 'To read' }, { id: '', name: 'Done', color: '#30a46c' }, { id: '', name: '  ' }] });
  assert.equal(status.options.length, 2, 'blank option dropped, ids assigned');
  const [toRead, done] = status.options;
  const rating = v.addTagProperty(tag.id, { name: 'Rating', kind: 'number' });
  const genres = v.addTagProperty(tag.id, { name: 'Genres', kind: 'multi_select', options: [{ id: 'g1', name: 'SF' }, { id: 'g2', name: 'Classic' }] });
  const finished = v.addTagProperty(tag.id, { name: 'Finished', kind: 'date' });
  const owned = v.addTagProperty(tag.id, { name: 'Owned', kind: 'checkbox' });
  assert.deepEqual(v.listTagProperties(tag.id).map((p) => p.position), [0, 1, 2, 3, 4]);
  assert.throws(() => v.addTagProperty(tag.id, { name: 'status', kind: 'text' }), /already has a property/);
  assert.throws(() => v.addTagProperty(tag.id, { name: 'X', kind: 'formula' }), /unknown property kind/);

  v.setCardProperty(c1.id, status.id, JSON.stringify(done.id));
  v.setCardProperty(c1.id, rating.id, '4.5');
  v.setCardProperty(c1.id, genres.id, JSON.stringify(['g1', 'g2', 'g1']));
  v.setCardProperty(c1.id, finished.id, '"2026-12-01"');
  v.setCardProperty(c1.id, owned.id, 'true');
  v.setCardProperty(c2.id, status.id, JSON.stringify(toRead.id));
  for (const [prop, bad] of [[status, '"nope"'], [rating, '"5"'], [genres, '["zz"]'], [finished, '"01/12/2026"'], [owned, '1'], [rating, 'not json']]) {
    assert.throws(() => v.setCardProperty(c1.id, prop.id, bad), /invalid value|must be JSON/);
  }
  const outsider = v.createCard({ title: 'No tag' });
  assert.throws(() => v.setCardProperty(outsider.id, rating.id, '1'), /doesn't have this property's tag/);

  const table = v.getTagTable(tag.id);
  assert.deepEqual(table.properties.map((p) => p.name), ['Status', 'Rating', 'Genres', 'Finished', 'Owned']);
  assert.deepEqual(table.rows.map((r) => r.title), ['Book: Dune', 'Book: Emma']);
  const dune = Object.fromEntries(table.rows[0].values.map((x) => [x.propertyId, JSON.parse(x.value)]));
  assert.deepEqual(dune, { [status.id]: done.id, [rating.id]: 4.5, [genres.id]: ['g1', 'g2'], [finished.id]: '2026-12-01', [owned.id]: true });

  // Removing an option prunes values that used it.
  v.updateTagProperty(genres.id, { options: [{ id: 'g2', name: 'Classic' }] });
  v.updateTagProperty(status.id, { options: [{ id: toRead.id, name: 'To read' }], name: 'State' });
  const after = Object.fromEntries(v.getTagTable(tag.id).rows[0].values.map((x) => [x.propertyId, JSON.parse(x.value)]));
  assert.deepEqual(after[genres.id], ['g2']);
  assert.equal(after[status.id], undefined, 'select value for a removed option is cleared');
  assert.equal(v.listTagProperties(tag.id)[0].name, 'State');

  // Card view; clearing; removing the tag drops its values; deleting a property drops values.
  const cp = v.getCardProperties(c1.id);
  assert.equal(cp.length, 1);
  assert.equal(cp[0].tag.name, 'book');
  v.setCardProperty(c1.id, rating.id, null);
  assert.ok(!v.getCardProperties(c1.id)[0].values.some((x) => x.propertyId === rating.id));
  v.setCardTags(c2.id, []);
  v.setCardTags(c2.id, ['book']);
  assert.equal(v.getCardProperties(c2.id)[0].values.length, 0, 'values dropped when the tag was removed');
  v.deleteTagProperty(owned.id);
  assert.ok(!v.getCardProperties(c1.id)[0].properties.some((p) => p.id === owned.id));
  v.close();
});

test('whiteboard drawings (ink elements): validation, patching, copy/undo shape', () => {
  const v = Vault.open(join(tmp, 'Alpha'));
  const b = v.createWhiteboard('Sketches');
  const data = { width: 3, vw: 200, vh: 100, strokes: [[[0, 0], [100, 50], [200, 100]], [[10, 90]]] };
  const ink = v.addElement(b.id, { kind: 'ink', x: 10, y: 20, w: 200, h: 100, text: JSON.stringify(data), color: '#e5484d' });
  assert.equal(ink.kind, 'ink');
  assert.deepEqual(JSON.parse(ink.text), data);
  for (const bad of ['', 'nope', JSON.stringify({ ...data, strokes: [] }), JSON.stringify({ ...data, width: 0 }), JSON.stringify({ ...data, strokes: [[[500, 0]]] })]) {
    assert.throws(() => v.addElement(b.id, { kind: 'ink', x: 0, y: 0, w: 50, h: 50, text: bad }), /invalid drawing data/);
  }
  // Moving/resizing/recoloring works; replacing the strokes is validated too.
  v.updateElements(b.id, [{ id: ink.id, x: 40, w: 400, h: 200, color: '#0090ff' }]);
  assert.throws(() => v.updateElements(b.id, [{ id: ink.id, text: '{"width":1}' }]), /invalid drawing data/);
  const text = v.addElement(b.id, { kind: 'text', x: 0, y: 300, text: 'not json, fine for text' });
  v.updateElements(b.id, [{ id: text.id, text: 'still not json' }]);
  const el = v.getWhiteboard(b.id).elements.find((e) => e.id === ink.id);
  assert.deepEqual([el.x, el.w, el.h, el.color], [40, 400, 200, '#0090ff']);
  // Re-creating with the same id (undo of a removal) round-trips the drawing.
  v.deleteElements(b.id, [ink.id]);
  v.addElement(b.id, { id: ink.id, kind: 'ink', x: 40, y: 20, w: 400, h: 200, text: el.text, color: el.color });
  assert.deepEqual(JSON.parse(v.getWhiteboard(b.id).elements.find((e) => e.id === ink.id).text).strokes, data.strokes);
  v.close();
});

test('web cards: url + metadata, kind, search, dedupe, board preview fields', () => {
  const v = Vault.open(join(tmp, 'Alpha'));
  const meta = { site: 'Example', description: 'An example page about llamas', imageFileId: null };
  const c = v.createCard({ title: 'Example Domain', url: ' https://example.com/llamas ', webMeta: JSON.stringify(meta), docText: 'Llamas are domesticated camelids.' });
  assert.equal(c.kind, 'web');
  assert.equal(c.url, 'https://example.com/llamas', 'trimmed');
  assert.deepEqual(JSON.parse(c.webMeta), meta);
  for (const bad of ['ftp://x.y/z', 'javascript:alert(1)', 'https://has space.com', 'notaurl']) {
    assert.throws(() => v.createCard({ title: 'x', url: bad }), /http\(s\) URL/);
  }
  assert.throws(() => v.createCard({ title: 'x', url: 'https://ok.com', webMeta: '[1,2]' }), /JSON object/);

  assert.deepEqual(v.searchCards('camelids').map((x) => x.id), [c.id], 'page text is searchable');
  const listed = v.listCards({ kind: 'web' });
  assert.deepEqual(listed.map((x) => x.id), [c.id]);
  assert.equal(listed[0].url, 'https://example.com/llamas');
  assert.ok(!v.listCards({ kind: 'note' }).some((x) => x.id === c.id));
  assert.equal(v.findCardByUrl('https://example.com/llamas'), c.id);
  assert.equal(v.findCardByUrl('https://example.com/other'), null);

  // Metadata can be updated later (e.g. after archiving the page).
  const updated = v.updateCard(c.id, { webMeta: JSON.stringify({ ...meta, archiveFileId: 'abc' }) });
  assert.equal(JSON.parse(updated.webMeta).archiveFileId, 'abc');
  assert.equal(updated.url, 'https://example.com/llamas', 'url unchanged by updates');

  const b = v.createWhiteboard('Web');
  const el = v.addElement(b.id, { kind: 'card', cardId: c.id, x: 0, y: 0 });
  assert.equal(el.cardUrl, 'https://example.com/llamas');
  assert.equal(JSON.parse(el.cardWebMeta).site, 'Example');

  v.trashCard(c.id);
  assert.equal(v.findCardByUrl('https://example.com/llamas'), null, 'trashed cards are not duplicates');
  v.close();
});

/** Minimal stored (uncompressed) zip writer, to craft hostile archives for tests. */
async function makeZip(entries) {
  const zlib = await import('node:zlib');
  const locals = [], centrals = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const nameBuf = Buffer.from(name), body = Buffer.from(data), crc = zlib.crc32(body);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18); local.writeUInt32LE(body.length, 22); local.writeUInt16LE(nameBuf.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20); central.writeUInt32LE(body.length, 24); central.writeUInt16LE(nameBuf.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, body);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

test('backup → restore round trip; manifest; restore never overwrites', async () => {
  const { writeFileSync, mkdirSync } = await import('node:fs');
  const v = Vault.create(tmp, 'Backed');
  const card = v.createCard({ title: 'Precious note', plainText: 'irreplaceable thoughts' });
  const f = v.importFileData('photo.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 9, 9, 9]));
  v.createCard({ title: 'Has image', content: JSON.stringify({ type: 'doc', content: [{ type: 'image', attrs: { src: `tesellia-file://f/${f.id}` } }] }) });
  const b = v.createWhiteboard('Board');
  v.addElement(b.id, { kind: 'card', cardId: card.id, x: 0, y: 0 });
  const dest = join(tmp, 'backups', 'Backed-1.zip');
  const info = await v.backupTo(dest);
  assert.ok(existsSync(dest) && info.size > 0);
  assert.equal(info.manifest.vaultName, 'Backed');
  assert.equal(info.manifest.fileCount, 1);
  assert.equal(info.manifest.schemaVersion, SCHEMA_VERSION);
  assert.throws(() => v.backupTo(join(tmp, 'x.tar')), /\.zip/);
  // Changes after the backup are not in it.
  v.createCard({ title: 'After backup' });
  v.close();

  assert.equal(Vault.inspectBackup(dest).vaultId, info.manifest.vaultId);
  const restoredPath = await Vault.restoreBackup(dest, tmp, 'Backed (restored)');
  const r = Vault.open(restoredPath);
  assert.equal(r.info.name, 'Backed (restored)', 'restored copy is named after its folder');
  assert.equal(r.getCard(card.id).title, 'Precious note');
  assert.ok(!r.listCards().some((c) => c.title === 'After backup'));
  assert.deepEqual(r.searchCards('irreplaceable').map((c) => c.id), [card.id], 'search index restored');
  assert.ok(r.filePath(f.id), 'attachment restored');
  assert.equal(r.listWhiteboards()[0].cardCount, 1);
  r.close();

  await assert.rejects(Vault.restoreBackup(dest, tmp, 'Backed (restored)'), /not empty/);
  await assert.rejects(Vault.restoreBackup(dest, tmp, '../escape'), /not allowed|cannot start/);
  writeFileSync(join(tmp, 'notazip.zip'), 'hello');
  assert.throws(() => Vault.inspectBackup(join(tmp, 'notazip.zip')), /not a zip/);
  // Zip-slip: an entry trying to escape the target folder is refused, nothing is written outside.
  const hostile = await makeZip([
    ['tesellia-backup.json', JSON.stringify({ formatVersion: 1, vaultId: 'x', vaultName: 'x', schemaVersion: 1, createdAt: 0, fileCount: 0 })],
    ['../../evil.txt', 'pwned'],
  ]);
  writeFileSync(join(tmp, 'hostile.zip'), hostile);
  mkdirSync(join(tmp, 'restore-here'));
  await assert.rejects(Vault.restoreBackup(join(tmp, 'hostile.zip'), join(tmp, 'restore-here'), 'Hostile'), /unsafe path/);
  assert.ok(!existsSync(join(tmp, 'evil.txt')) && !existsSync(join(tmp, '..', 'evil.txt')));
  assert.ok(!existsSync(join(tmp, 'restore-here', 'Hostile')), 'no half-restored vault left behind');
  // A zip without our manifest is refused.
  writeFileSync(join(tmp, 'other.zip'), await makeZip([['readme.txt', 'hi']]));
  await assert.rejects(Vault.restoreBackup(join(tmp, 'other.zip'), tmp, 'Other'), /not a Tesellia backup/);
});

test('orphan files and storage stats', () => {
  const v = Vault.create(tmp, 'Storage');
  const used = v.importFileData('used.png', Buffer.from('used'));
  const orphan = v.importFileData('orphan.pdf', Buffer.from('orphan bytes'));
  const onBoard = v.importFileData('board.jpg', Buffer.from('b'));
  const inTrash = v.importFileData('trash.png', Buffer.from('t'));
  v.createCard({ title: 'uses image', content: JSON.stringify({ type: 'doc', content: [{ type: 'image', attrs: { src: `tesellia-file://f/${used.id}` } }] }) });
  const board = v.createWhiteboard('b');
  v.addElement(board.id, { kind: 'image', fileId: onBoard.id, x: 0, y: 0, w: 100, h: 100 });
  const trashed = v.createCard({ title: 'trashed', content: `{"type":"doc","content":[{"type":"image","attrs":{"src":"tesellia-file://f/${inTrash.id}"}}]}` });
  v.trashCard(trashed.id);
  assert.deepEqual(v.findOrphanFiles().map((f) => f.id), [orphan.id], 'only the unreferenced file (trashed cards still count)');
  const stats = v.storageStats();
  assert.equal(stats.fileCount, 4);
  assert.ok(stats.dbBytes > 0 && stats.filesBytes > 0);
  const orphanPath = v.filePath(orphan.id);
  assert.equal(v.deleteOrphanFiles([orphan.id, used.id]), 1, 'referenced files are never deleted');
  assert.ok(!existsSync(orphanPath));
  assert.ok(v.filePath(used.id));
  v.close();
});

test('relation properties: validation, titles, reverse refs, pruning', () => {
  const v = Vault.create(tmp, 'Relations');
  const book = v.createCard({ title: 'Dune' });
  const author = v.createCard({ title: 'Frank Herbert' });
  const other = v.createCard({ title: 'Arrakis' });
  const [tag] = v.setCardTags(book.id, ['book']);
  const rel = v.addTagProperty(tag.id, { name: 'Author', kind: 'relation' });
  assert.equal(rel.kind, 'relation');
  v.setCardProperty(book.id, rel.id, JSON.stringify([author.id, other.id, author.id]));
  const table = v.getTagTable(tag.id);
  assert.deepEqual(JSON.parse(table.rows[0].values[0].value), [author.id, other.id], 'deduped, order kept');
  assert.deepEqual(table.related.map((r) => r.title).sort(), ['Arrakis', 'Frank Herbert']);
  assert.deepEqual(v.getCardProperties(book.id)[0].related.length, 2);
  // Validation.
  assert.throws(() => v.setCardProperty(book.id, rel.id, JSON.stringify([book.id])), /itself/);
  assert.throws(() => v.setCardProperty(book.id, rel.id, JSON.stringify(['nope'])), /related card not found/);
  assert.throws(() => v.setCardProperty(book.id, rel.id, JSON.stringify('x')), /invalid value/);
  // Reverse refs.
  const refs = v.listRelationRefs(author.id);
  assert.equal(refs.length, 1);
  assert.equal(refs[0].title, 'Dune');
  assert.equal(refs[0].propertyName, 'Author');
  assert.equal(refs[0].tag.name, 'book');
  // A trashed related card disappears from titles; deleting it forever prunes the value.
  v.trashCard(other.id);
  assert.deepEqual(v.getTagTable(tag.id).related.map((r) => r.title), ['Frank Herbert']);
  v.deleteCardForever(other.id);
  assert.deepEqual(JSON.parse(v.getTagTable(tag.id).rows[0].values[0].value), [author.id]);
  v.trashCard(author.id);
  assert.equal(v.emptyTrash(), 1);
  assert.equal(v.getTagTable(tag.id).rows[0].values.length, 0, 'empty relations are removed');
  assert.equal(typeof v.dataVersion(), 'number');
  v.close();
});

test('saved views: create, update, reorder, delete, validation', () => {
  const v = Vault.create(tmp, 'Views');
  const a = v.saveView(null, 'Reading list', JSON.stringify({ query: '', kind: 'pdf' }));
  const b = v.saveView(null, '  To review ', JSON.stringify({ tag: 'x' }));
  assert.equal(b.name, 'To review');
  assert.deepEqual(v.listSavedViews().map((x) => x.name), ['Reading list', 'To review']);
  const a2 = v.saveView(a.id, 'Papers', null);
  assert.equal(a2.name, 'Papers');
  assert.deepEqual(JSON.parse(a2.config), { query: '', kind: 'pdf' }, 'config kept when only renaming');
  v.saveView(a.id, null, JSON.stringify({ kind: 'web' }));
  assert.equal(JSON.parse(v.listSavedViews()[0].config).kind, 'web');
  v.reorderViews([b.id, a.id]);
  assert.deepEqual(v.listSavedViews().map((x) => x.name), ['To review', 'Papers']);
  assert.throws(() => v.saveView(null, '   ', '{}'), /1–100/);
  assert.throws(() => v.saveView(null, 'Bad', '[1]'), /JSON object/);
  assert.throws(() => v.saveView('nope', 'x', null), /not found/);
  v.deleteView(b.id);
  assert.equal(v.listSavedViews().length, 1);
  assert.throws(() => v.deleteView(b.id), /not found/);
  v.close();
});

test('journal: links to cards (backlinks), boards, tasks, settings', () => {
  const v = Vault.create(tmp, 'JournalPlus');
  const card = v.createCard({ title: 'Project X' });
  const doc = (nodes) => JSON.stringify({ type: 'doc', content: nodes });
  const p = (...c) => ({ type: 'paragraph', content: c });
  const t = (text) => ({ type: 'text', text });
  const task = (text, checked = false, nested) => ({
    type: 'taskItem',
    attrs: { checked },
    content: [p(t(text)), ...(nested ? [{ type: 'taskList', content: nested }] : [])],
  });
  v.saveJournal('2026-12-01', doc([p(t('Worked on '), { type: 'cardLink', attrs: { id: card.id, title: 'Project X' } }), { type: 'taskList', content: [task('Call Ann'), task('Done thing', true, [task('Sub step')])] }]), 'Worked on @Project X\nCall Ann\nDone thing\nSub step');
  assert.deepEqual(v.listJournalBacklinks(card.id), ['2026-12-01']);
  // A day with only an embed is kept.
  v.saveJournal('2026-12-02', doc([{ type: 'embed', attrs: { kind: 'card', id: card.id, title: 'Project X' } }]), '');
  assert.deepEqual(v.listJournalBacklinks(card.id), ['2026-12-02', '2026-12-01']);
  v.saveJournal('2026-12-02', doc([p()]), '');
  assert.equal(v.getJournal('2026-12-02'), null, 'blank days are still removed');
  assert.deepEqual(v.listJournalBacklinks(card.id), ['2026-12-01']);

  // Tasks from cards and journal days.
  const c2 = v.createCard({ title: 'Todo card', content: doc([{ type: 'taskList', content: [task('Write report')] }]), plainText: 'Write report' });
  let tasks = v.findTasks();
  assert.deepEqual(tasks.map((x) => [x.source, x.text, x.index, x.depth]), [
    ['journal', 'Call Ann', 0, 0],
    ['journal', 'Sub step', 2, 1],
    ['card', 'Write report', 0, 0],
  ]);
  assert.equal(v.findTasks({ done: true }).length, 4);
  assert.equal(v.findTasks({ source: 'card' }).length, 1);
  v.setTaskChecked('journal', '2026-12-01', 0, true);
  v.setTaskChecked('card', c2.id, 0, true);
  tasks = v.findTasks();
  assert.deepEqual(tasks.map((x) => x.text), ['Sub step']);
  assert.equal(JSON.parse(v.getCard(c2.id).content).content[0].content[0].attrs.checked, true);
  assert.throws(() => v.setTaskChecked('journal', '2026-12-01', 9, true), /task not found/);
  assert.throws(() => v.setTaskChecked('elsewhere', 'x', 0, true), /unknown task source/);

  // Journal days on whiteboards.
  const b = v.createWhiteboard('Week');
  const el = v.addElement(b.id, { kind: 'journal', text: '2026-12-01', x: 0, y: 0 });
  assert.equal(el.kind, 'journal');
  assert.equal(el.w, 360);
  assert.throws(() => v.addElement(b.id, { kind: 'journal', text: 'monday', x: 0, y: 0 }), /invalid date/);
  assert.throws(() => v.updateElements(b.id, [{ id: el.id, text: 'nope' }]), /invalid date/);

  // Settings.
  assert.equal(v.getSetting('journal.template'), null);
  v.setSetting('journal.template', JSON.stringify({ cardId: card.id }));
  assert.equal(JSON.parse(v.getSetting('journal.template')).cardId, card.id);
  v.setSetting('journal.template', null);
  assert.equal(v.getSetting('journal.template'), null);
  assert.throws(() => v.setSetting('internal.x', '1'), /invalid setting key/);
  assert.throws(() => v.setSetting('a', 'not json'), /must be JSON/);
  v.close();
});

test('programs: create, kind, filter, save, data, search, cascade', () => {
  const v = Vault.create(tmp, 'Programs');
  const p = v.createProgram('Counter', 'jsx', 'export default function App() { return <b>zebra42</b>; }', '.x { color: red }');
  assert.equal(p.language, 'jsx');
  assert.equal(p.data, '{}');
  const card = v.getCard(p.cardId);
  assert.equal(card.kind, 'program');
  v.createCard({ title: 'Plain note' });
  assert.deepEqual(v.listCards({ kind: 'program' }).map((c) => c.title), ['Counter']);
  assert.ok(!v.listCards({ kind: 'note' }).some((c) => c.title === 'Counter'), 'programs are not notes');
  assert.ok(v.searchCards('zebra42').some((c) => c.id === p.cardId), 'source is searchable');
  const saved = v.saveProgram(p.cardId, 'html', '<h1>okapi77</h1>', '');
  assert.equal(saved.language, 'html');
  assert.ok(v.searchCards('okapi77').some((c) => c.id === p.cardId));
  v.setProgramData(p.cardId, JSON.stringify({ count: 3 }));
  assert.equal(JSON.parse(v.getProgram(p.cardId).data).count, 3);
  assert.throws(() => v.setProgramData(p.cardId, '[1]'), /JSON object/);
  assert.throws(() => v.saveProgram(p.cardId, 'python', 'x', ''), /unknown program language/);
  assert.throws(() => v.createProgram('Big', 'jsx', 'x'.repeat(1024 * 1024 + 1), null), /too large/);
  assert.equal(v.getProgram('nope'), null);
  v.trashCard(p.cardId);
  v.deleteCardForever(p.cardId);
  assert.equal(v.getProgram(p.cardId), null, 'deleted with its card');
  v.close();
});

test('web highlights: quotes with anchors on web cards only', () => {
  const v = Vault.create(tmp, 'WebHl');
  const web = v.createCard({ title: 'Llamas', url: 'https://example.com/llamas' });
  const note = v.createCard({ title: 'Note' });
  const h = v.addHighlight(web.id, { page: 0, rects: [], text: '  llamas hum  ', data: JSON.stringify({ prefix: 'Did you know ', suffix: ' to talk' }) });
  assert.equal(h.kind, 'web');
  assert.equal(h.text, 'llamas hum');
  assert.equal(JSON.parse(h.data).prefix, 'Did you know ');
  v.addHighlight(web.id, { page: 0, rects: [], text: 'second' });
  assert.deepEqual(v.listHighlights(web.id).map((x) => x.text), ['llamas hum', 'second']);
  assert.throws(() => v.addHighlight(web.id, { page: 0, rects: [], text: '   ' }), /needs its text/);
  assert.throws(() => v.addHighlight(web.id, { page: 0, rects: [], text: 'x', data: '{"prefix": 3}' }), /invalid web highlight anchor/);
  assert.throws(() => v.addHighlight(web.id, { kind: 'area', page: 1, rects: [[0, 0, 0.1, 0.1]], text: '' }), /only for web cards/);
  assert.throws(() => v.addHighlight(note.id, { page: 1, rects: [[0, 0, 0.1, 0.1]], text: 'x' }), /only for PDF and web cards/);
  v.updateHighlight(h.id, { note: 'cute', color: '#30a46c' });
  assert.equal(v.listHighlights(web.id)[0].note, 'cute');
  v.close();
});

test('unlinked mentions: whole-word title matches in cards and journal days, minus linked ones', () => {
  const v = Vault.create(tmp, 'Mentions');
  const target = v.createCard({ title: 'Spaced Repetition' });
  const a = v.createCard({ title: 'A', plainText: 'I use spaced repetition every day.' });
  v.createCard({ title: 'B', plainText: 'Nothing about it here; spacedrepetition is one word.' });
  const linked = v.createCard({
    title: 'C',
    content: JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'cardLink', attrs: { id: target.id, title: 'Spaced Repetition' } }] }] }),
    plainText: '@Spaced Repetition again',
  });
  v.saveJournal('2026-02-02', JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Read about Spaced Repetition.' }] }] }), 'Read about Spaced Repetition.');
  const m = v.listUnlinkedMentions(target.id);
  assert.deepEqual(m.map((x) => [x.source, x.title]), [['card', 'A'], ['journal', '2026-02-02']]);
  assert.match(m[0].excerpt, /I use \[\[spaced repetition\]\] every day\./);
  assert.ok(!m.some((x) => x.refId === linked.id), 'already linked cards are left out');
  assert.equal(v.listUnlinkedMentions(a.id).length, 0, 'very short titles are skipped');
  v.close();
});

test('v14: connection styles, relations limited to a tag, program files and inputs', () => {
  const v = Vault.create(tmp, 'V14');
  // Connection styles.
  const b = v.createWhiteboard('B');
  const c1 = v.createCard({ title: 'One' });
  const c2 = v.createCard({ title: 'Two' });
  const e1 = v.addElement(b.id, { kind: 'card', cardId: c1.id, x: 0, y: 0 });
  const e2 = v.addElement(b.id, { kind: 'card', cardId: c2.id, x: 400, y: 0 });
  const conn = v.addConnection(b.id, e1.id, e2.id, { style: JSON.stringify({ line: 'dashed', arrows: 'both', width: 3, junk: 1 }) });
  assert.deepEqual(JSON.parse(conn.style), { line: 'dashed', arrows: 'both', width: 3 });
  v.updateConnection(conn.id, null, null, JSON.stringify({ line: 'dotted', arrows: 'none' }));
  assert.deepEqual(JSON.parse(v.getWhiteboard(b.id).connections[0].style), { line: 'dotted', arrows: 'none' });
  assert.throws(() => v.updateConnection(conn.id, null, null, JSON.stringify({ line: 'wavy' })), /unknown line style/);
  assert.throws(() => v.addConnection(b.id, e2.id, e1.id, { style: JSON.stringify({ width: 9 }) }), /width/);
  // Relation limited to cards with a tag.
  const [books] = v.setCardTags(c1.id, ['book']);
  const [people] = v.setCardTags(c2.id, ['person']);
  const third = v.createCard({ title: 'Untagged' });
  const rel = v.addTagProperty(books.id, { name: 'Author', kind: 'relation', config: JSON.stringify({ targetTagId: people.id }) });
  assert.equal(JSON.parse(rel.config).targetTagId, people.id);
  v.setCardProperty(c1.id, rel.id, JSON.stringify([c2.id]));
  assert.throws(() => v.setCardProperty(c1.id, rel.id, JSON.stringify([third.id])), /only links to cards with its tag/);
  v.updateTagProperty(rel.id, { config: '{}' });
  v.setCardProperty(c1.id, rel.id, JSON.stringify([third.id]));
  assert.throws(() => v.addTagProperty(books.id, { name: 'X', kind: 'relation', config: JSON.stringify({ targetTagId: 'nope' }) }), /tag not found/);
  // Programs: extra files and granted inputs.
  const p = v.createProgram('Multi', 'jsx', "import { two } from './lib/math';", '', JSON.stringify({ 'lib/math.ts': 'export const two = 2;' }));
  assert.deepEqual(JSON.parse(p.files), { 'lib/math.ts': 'export const two = 2;' });
  assert.throws(() => v.saveProgram(p.cardId, 'jsx', 'x', '', JSON.stringify({ '../evil.js': 'x' })), /invalid file name/);
  const kept = v.saveProgram(p.cardId, 'jsx', 'y', '', null);
  assert.equal(JSON.parse(kept.files)['lib/math.ts'], 'export const two = 2;', 'files kept when not given');
  const withInputs = v.setProgramInputs(p.cardId, JSON.stringify([{ name: 'books', tagId: books.id }]));
  assert.deepEqual(JSON.parse(withInputs.inputs), [{ name: 'books', tagId: books.id }]);
  assert.throws(() => v.setProgramInputs(p.cardId, JSON.stringify([{ name: 'bad name', tagId: books.id }])), /invalid input name/);
  assert.throws(() => v.setProgramInputs(p.cardId, JSON.stringify([{ name: 'x', tagId: 'nope' }])), /tag not found/);
  v.close();
});
