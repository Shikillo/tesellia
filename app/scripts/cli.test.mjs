// Command-line tool tests: run the built CLI (cli/dist/tesellia.mjs) against a temp vault.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const { Vault } = require(join(root, 'core', 'tesellia_core.node'));
const CLI = join(root, 'cli', 'dist', 'tesellia.mjs');

const tmp = mkdtempSync(join(tmpdir(), 'tesellia-cli-'));
test.after(() => rmSync(tmp, { recursive: true, force: true }));
Vault.create(tmp, 'Books').close();
const vaultDir = join(tmp, 'Books');
const env = { ...process.env, TESELLIA_USER_DATA: join(tmp, 'userdata'), TESELLIA_VAULT: vaultDir };

/** Run the CLI; returns stdout (throws on a non-zero exit). */
const run = (...args) => execFileSync(process.execPath, [CLI, ...args], { env, encoding: 'utf8' });
const json = (...args) => JSON.parse(run('--json', ...args));
const fail = (...args) => {
  const r = spawnSync(process.execPath, [CLI, ...args], { env, encoding: 'utf8' });
  assert.notEqual(r.status, 0, `expected failure: ${args.join(' ')}`);
  return { code: r.status, err: r.stderr };
};

test('help, version, unknown commands, missing vault', () => {
  assert.match(run('--help'), /cards create/);
  assert.match(run('--version'), /^\d+\.\d+\.\d+/);
  assert.equal(fail('frobnicate').code, 2);
  const r = spawnSync(process.execPath, [CLI, 'info'], { env: { ...process.env, TESELLIA_USER_DATA: join(tmp, 'none'), TESELLIA_VAULT: '' }, encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /no vault given/);
  assert.match(fail('--vault', join(tmp, 'nope'), 'info').err, /not a Tesellia vault/);
});

test('cards: create from Markdown, show, search, append, edit, tag, trash/restore', () => {
  const dune = json('cards', 'create', '--title', 'Dune', '--tag', 'book', 'A **desert** planet.');
  assert.equal(dune.title, 'Dune');
  assert.deepEqual(dune.tags.map((t) => t.name), ['book']);
  const author = json('cards', 'create', '--title', 'Frank Herbert', 'Wrote [[Dune]] and [[Missing card]].');
  const doc = JSON.parse(author.content);
  const nodes = doc.content[0].content;
  assert.ok(nodes.some((n) => n.type === 'cardLink' && n.attrs.id === dune.id), '[[Dune]] becomes a card link');
  assert.ok(nodes.some((n) => n.type === 'text' && n.text.includes('[[Missing card]]')), 'unknown titles stay text');
  assert.deepEqual(json('cards', 'links', 'Dune').backlinks.map((c) => c.title), ['Frank Herbert']);

  // A title from a leading heading; rich Markdown round-trips through the editor's format.
  const md = '# Arrakis\n\n- [x] spice\n- [ ] worms\n\n> [!WARNING]\n> No water\n\n$$\nE=mc^2\n$$\n\nInline $x^2$ and `code` and [a link](https://example.com).\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```js\nlet a = 1;\n```\n\n1. one\n2. two\n\n---\n\n### Small\n';
  writeFileSync(join(tmp, 'arrakis.md'), md);
  const arrakis = json('cards', 'create', '--file', join(tmp, 'arrakis.md'));
  assert.equal(arrakis.title, 'Arrakis');
  const types = JSON.parse(arrakis.content).content.map((n) => n.type);
  assert.deepEqual(types, ['taskList', 'callout', 'blockMath', 'paragraph', 'table', 'codeBlock', 'orderedList', 'horizontalRule', 'heading']);
  const shown = run('cards', 'show', 'arrakis');
  for (const piece of ['- [x] spice', '> [!WARNING]', '$$\nE=mc^2\n$$', 'Inline $x^2$ and `code` and [a link](https://example.com)', '| 1 | 2 |', '```js\nlet a = 1;\n```', '1. one', '### Small'])
    assert.ok(shown.includes(piece), `show keeps ${JSON.stringify(piece)}`);
  assert.match(json('cards', 'show', 'Arrakis').plainText, /spice\nworms/);

  assert.match(run('search', 'desert'), /Dune/);
  assert.equal(json('search', 'nothingmatches').length, 0);

  run('cards', 'append', 'Dune', 'Second paragraph.');
  assert.match(json('cards', 'show', 'Dune').markdown, /A \*\*desert\*\* planet\.\n\nSecond paragraph\./);
  run('cards', 'edit', 'Dune', '--title', 'Dune (1965)');
  assert.equal(json('cards', 'show', dune.id).title, 'Dune (1965)');
  assert.deepEqual(json('cards', 'tag', 'Dune', '--add', 'classic,#scifi', '--remove', 'book').map((t) => t.name).sort(), ['classic', 'scifi']);
  run('cards', 'tag', 'Dune', '--add', 'book');

  // Card references: id, id tail, unique title part; ambiguity is an error.
  assert.equal(json('cards', 'show', dune.id.slice(-8)).id, dune.id);
  json('cards', 'create', '--title', 'Dune Messiah');
  assert.match(fail('cards', 'show', 'Dune').err, /matches several cards/);

  run('cards', 'trash', 'Arrakis');
  assert.ok(!json('cards', 'list').some((c) => c.title === 'Arrakis'));
  assert.ok(json('cards', 'list', '--trashed').some((c) => c.title === 'Arrakis'));
  run('cards', 'restore', 'Arrakis');
  assert.ok(json('cards', 'list', '--tag', 'book').every((c) => c.tags.some((t) => t.name === 'book')));
});

test('tag properties incl. relations: define, set by name, table, csv, clear', () => {
  run('tags', 'add-prop', 'book', 'Status', 'select', '--options', 'To read,Reading,Done');
  run('tags', 'add-prop', 'book', 'Author', 'relation');
  run('tags', 'add-prop', 'book', 'Pages', 'number');
  run('tags', 'add-prop', 'book', 'Finished', 'date');
  run('tags', 'add-prop', 'book', 'Owned', 'checkbox');
  assert.equal(json('tags', 'props', 'book').length, 5);

  assert.match(run('props', 'set', '1965', 'book.Status', 'reading'), /Status = Reading/);
  assert.match(run('props', 'set', '1965', 'Author', 'Frank Herbert'), /Author = Frank Herbert/);
  run('props', 'set', '1965', 'Pages', '412');
  run('props', 'set', '1965', 'Finished', '2026-01-31');
  run('props', 'set', '1965', 'Owned', 'yes');
  const t = json('tags', 'table', 'book');
  const row = t.rows.find((r) => r.title === 'Dune (1965)');
  assert.deepEqual({ ...row, id: undefined }, { id: undefined, title: 'Dune (1965)', Status: 'Reading', Author: 'Frank Herbert', Pages: '412', Finished: '2026-01-31', Owned: 'yes' });
  assert.match(run('tags', 'table', 'book', '--format', 'csv'), /^title,Status,Author,Pages,Finished,Owned\nDune \(1965\),Reading,Frank Herbert,412,2026-01-31,yes$/m);
  assert.equal(json('cards', 'links', 'Frank Herbert').relations[0].propertyName, 'Author');

  // Bad values are refused with a helpful message.
  assert.match(fail('props', 'set', '1965', 'Status', 'nope').err, /not an option of Status \(To read, Reading, Done\)/);
  assert.match(fail('props', 'set', '1965', 'Pages', 'many').err, /needs a number/);
  assert.match(fail('props', 'set', '1965', 'Finished', 'soon').err, /needs a date/);
  assert.match(fail('props', 'set', '1965', 'Author', '1965').err, /itself/);
  assert.match(fail('props', 'set', 'Arrakis', 'book.Status', 'Done').err, /doesn't have the tag #book/);

  run('props', 'clear', '1965', 'Pages');
  assert.equal(json('tags', 'table', 'book').rows.find((r) => r.title === 'Dune (1965)').Pages, '');
});

test('journal, whiteboards, import, backup', () => {
  run('journal', 'append', '--date', '2026-03-04', 'Read **Dune**, see [[Arrakis]].');
  run('journal', 'append', '--date', '2026-03-04', '- a list item');
  const j = json('journal', 'show', '2026-03-04');
  assert.equal(j.markdown, 'Read **Dune**, see [[Arrakis]].\n\n- a list item');
  assert.deepEqual(json('journal', 'list', '--from', '2026-03-01', '--to', '2026-03-31'), ['2026-03-04']);
  assert.match(fail('journal', 'show', 'March').err, /expected a date/);

  const board = json('boards', 'create', 'Sci-fi');
  run('boards', 'add', 'sci', '1965');
  run('boards', 'add', 'Sci-fi', 'Frank Herbert', '--x', '500', '--y', '80');
  const data = json('boards', 'show', board.id);
  assert.deepEqual(data.elements.map((e) => [e.cardTitle, e.x, e.y]), [['Dune (1965)', 0, 0], ['Frank Herbert', 500, 80]]);
  assert.match(run('boards', 'list'), /Sci-fi/);

  writeFileSync(join(tmp, 'notes.md'), '# Imported note\n\nHello **there**.');
  writeFileSync(join(tmp, 'plain.txt'), 'line one\n# not a heading');
  writeFileSync(join(tmp, 'pic.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]));
  const imported = json('import', join(tmp, 'notes.md'), join(tmp, 'plain.txt'), join(tmp, 'pic.png'), '--tag', 'inbox');
  assert.deepEqual(imported.map((i) => i.card.title), ['Imported note', 'plain', 'pic']);
  assert.ok(imported.every((i) => i.card.tags[0].name === 'inbox'));
  assert.equal(json('cards', 'show', 'plain').plainText, 'line one\n# not a heading', 'text files are kept literally');
  assert.match(JSON.parse(imported[2].card.content).content[0].attrs.src, /^tesellia-file:\/\/f\//);

  const zip = join(tmp, 'backup.zip');
  const info = json('backup', zip);
  assert.ok(existsSync(zip) && info.manifest.fileCount >= 1);
  assert.equal(readFileSync(zip).subarray(0, 2).toString(), 'PK');
});

test('a running app sees CLI writes through data_version', () => {
  const app = Vault.open(vaultDir);
  const before = app.dataVersion();
  run('cards', 'create', '--title', 'From the terminal');
  assert.notEqual(app.dataVersion(), before, 'another connection committed');
  const same = app.dataVersion();
  app.createCard({ title: 'From the app' });
  assert.equal(app.dataVersion(), same, 'own writes do not count');
  app.close();
});

test('embeds and image captions round-trip through Markdown', () => {
  json('boards', 'create', 'Embed board');
  const md = 'Before.\n\n![[Frank Herbert]]\n\n![[Embed board]]\n\n![[No such thing]]\n\n![pic](tesellia-file://f/0000 "A caption")\n';
  const card = json('cards', 'create', '--title', 'Embedder', '--body', md);
  const nodes = JSON.parse(card.content).content;
  assert.deepEqual(nodes.map((n) => n.type), ['paragraph', 'embed', 'embed', 'paragraph', 'image']);
  assert.equal(nodes[1].attrs.kind, 'card');
  assert.equal(nodes[2].attrs.kind, 'whiteboard');
  assert.equal(nodes[4].attrs.caption, 'A caption');
  assert.ok(json('cards', 'links', 'Frank Herbert').backlinks.some((c) => c.title === 'Embedder'), 'embedding a card links to it');
  const out = run('cards', 'show', 'Embedder');
  assert.match(out, /!\[\[Frank Herbert\]\]\n\n!\[\[Embed board\]\]/);
  assert.match(out, /"A caption"\)/);
});

test('importing a recording picks up a subtitle file next to it as its transcript', () => {
  writeFileSync(join(tmp, 'talk.mp4'), Buffer.from('not really a video'));
  writeFileSync(join(tmp, 'talk.srt'), '1\n00:00:01,000 --> 00:00:03,000\nWelcome to the armadillo talk\n\n2\n00:00:03,500 --> 00:00:05,000\nLet us begin\n');
  const [imported] = json('import', join(tmp, 'talk.mp4'));
  assert.equal(imported.card.kind, 'video');
  const meta = JSON.parse(imported.card.webMeta);
  assert.ok(meta.transcriptFileId);
  assert.equal(meta.transcriptName, 'talk.srt');
  assert.ok(json('search', 'armadillo').some((c) => c.title === 'talk'), 'the transcript is searchable');
});

test('tasks: list across journal and cards, tick by id', () => {
  run('journal', 'append', '--date', '2026-04-01', '- [ ] Buy milk\n- [x] Old thing\n- [ ] Call mom');
  json('cards', 'create', '--title', 'Chores', '- [ ] Fix sink');
  const open = json('tasks', 'list');
  const texts = open.map((t) => t.text);
  assert.ok(['Buy milk', 'Call mom', 'Fix sink'].every((t) => texts.includes(t)));
  assert.ok(!texts.includes('Old thing'));
  const milk = open.find((t) => t.text === 'Buy milk');
  assert.equal(milk.id, 'j:2026-04-01#0');
  run('tasks', 'done', milk.id);
  assert.ok(!json('tasks', 'list').some((t) => t.text === 'Buy milk'));
  assert.ok(json('tasks', 'list', '--all').find((t) => t.text === 'Buy milk').checked);
  assert.match(run('journal', 'show', '2026-04-01'), /- \[x\] Buy milk/);
  const sink = json('tasks', 'list', '--source', 'card').find((t) => t.text === 'Fix sink');
  run('tasks', 'done', sink.id);
  run('tasks', 'done', sink.id, '--undo');
  assert.ok(json('tasks', 'list').some((t) => t.text === 'Fix sink'));
  assert.equal(fail('tasks', 'done', 'nonsense').code, 2);
});

test('programs: create, list, show, edit, data', () => {
  writeFileSync(join(tmp, 'app.jsx'), 'export default () => <p>hi</p>;');
  const p = json('programs', 'create', '--title', 'Tiny app', '--file', join(tmp, 'app.jsx'));
  assert.equal(p.language, 'jsx');
  assert.ok(json('programs', 'list').some((c) => c.title === 'Tiny app' && c.kind === 'program'));
  assert.equal(run('programs', 'show', 'Tiny app').trim(), 'export default () => <p>hi</p>;');
  run('programs', 'edit', 'Tiny app', '--body', 'export default () => <p>bye</p>;');
  assert.match(run('programs', 'show', 'Tiny app'), /bye/);
  run('programs', 'data', 'Tiny app', '--set', '{"count":5}');
  assert.deepEqual(json('programs', 'data', 'Tiny app'), { count: 5 });
  assert.match(fail('programs', 'data', 'Tiny app', '--set', '[1]').err, /JSON object/);
  assert.match(fail('programs', 'show', 'Chores').err, /not a program/);
});
