// End-to-end smoke test: launch the built app with a throwaway profile, drive it
// over the Chrome DevTools Protocol, and save screenshots.
// Usage: node scripts/e2e.mjs [outDir]   (run `npm run build` first)
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';

const outDir = resolve(process.argv[2] ?? 'e2e-out');
mkdirSync(outDir, { recursive: true });
const work = mkdtempSync(join(tmpdir(), 'tesellia-e2e-'));
const port = 9333;
const TEST_DIALOGS = join(work, 'dialogs');

// A local web server for the web-page tests (no internet needed).
import http from 'node:http';
const PIXEL_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const pages = {
  '/page.html': `<!doctype html><html><head><meta charset="utf-8"><title>Llama page</title>
    <meta property="og:title" content="All about llamas"><meta property="og:site_name" content="Llama Weekly">
    <meta property="og:description" content="Llamas are domesticated South American camelids.">
    <meta property="og:image" content="/preview.png"><link rel="icon" href="/favicon.png"></head>
    <body><h1>Llamas</h1><p>The llama is a domesticated camelid.</p><a id="next" href="/other.html">other</a></body></html>`,
  '/article.html': `<!doctype html><html><head><meta charset="utf-8"><title>Okapi field notes</title><meta name="author" content="A. Ranger"></head><body><nav>Home | About | Shop</nav><article><h1>Okapi field notes</h1><p>Okapis are the quiet giants of the Ituri forest, related to giraffes rather than zebras.</p><p>They use their long tongues to strip leaves and to clean their own ears.</p><p>Calves can stand within half an hour of birth and hide for weeks.</p></article><footer>Copyright footer text</footer></body></html>`,
  '/video.html': `<!doctype html><html><head><meta charset="utf-8"><title>Lecture video</title></head><body><h1>Lecture</h1><video id="v" width="320" height="180"></video></body></html>`,
  '/other.html': `<!doctype html><html><head><meta charset="utf-8"><title>Alpaca notes</title></head>
    <body><h1>Alpacas</h1><p>Alpacas produce fleece; the word zygocactus appears only here.</p>
    <a id="pop" href="/page.html" target="_blank">open llamas in a new window</a></body></html>`,
};
const web = http.createServer((req, res) => {
  const path = req.url.split('?')[0];
  if (pages[path]) return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(pages[path]);
  if (path === '/preview.png' || path === '/favicon.png') return res.writeHead(200, { 'content-type': 'image/png' }).end(PIXEL_PNG);
  res.writeHead(404).end('not found');
});
await new Promise((r) => web.listen(0, '127.0.0.1', r));
const WEB = `http://127.0.0.1:${web.address().port}`;

const electron = createRequire(import.meta.url)('electron');
const app = spawn(electron, ['.', `--remote-debugging-port=${port}`], {
  env: { ...process.env, TESELLIA_USER_DATA: join(work, 'profile'), TESELLIA_TEST_DIALOG_DIR: join(work, 'dialogs'), TESELLIA_NO_AUTO_BACKUP: '1', TESELLIA_CLI_DIR: join(work, 'clibin') },
  stdio: ['ignore', 'inherit', 'inherit'],
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function connect() {
  for (let i = 0; i < 50; i++) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      const page = targets.find((t) => t.type === 'page');
      if (page) return page.webSocketDebuggerUrl;
    } catch {}
    await sleep(200);
  }
  throw new Error('app did not expose a page');
}

const ws = new WebSocket(await connect());
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let seq = 0;
const waiting = new Map();
ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.method === 'Page.javascriptDialogOpening') ws.send(JSON.stringify({ id: 999999, method: 'Page.handleJavaScriptDialog', params: { accept: true } }));
  if (msg.id && waiting.has(msg.id)) {
    waiting.get(msg.id)(msg);
    waiting.delete(msg.id);
  }
});
const cdp = (method, params = {}) =>
  new Promise((res, rej) => {
    const id = ++seq;
    waiting.set(id, (m) => (m.error ? rej(new Error(m.error.message)) : res(m.result)));
    ws.send(JSON.stringify({ id, method, params }));
  });
async function evaluate(expr) {
  const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
}
async function screenshot(name) {
  const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(outDir, `${name}.png`), Buffer.from(data, 'base64'));
}
// Generous ceiling (15 s): only slow steps (PDF rendering, media decoding) get near it.
const waitFor = async (expr) => {
  for (let i = 0; i < 150; i++) {
    if (await evaluate(expr)) return;
    await sleep(100);
  }
  throw new Error(`timed out waiting for: ${expr}`);
};

const key = async (k) => {
  const codes = { Enter: 13, Backspace: 8, Escape: 27, Tab: 9 };
  const base = { key: k, code: k, windowsVirtualKeyCode: codes[k], nativeVirtualKeyCode: codes[k] };
  await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base });
  if (k === 'Enter') await cdp('Input.dispatchKeyEvent', { type: 'char', ...base, text: '\r' });
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  await sleep(30);
};
// One character at a time, like a keyboard (input rules see each keystroke).
const type = async (text) => {
  for (const ch of text) await cdp('Input.insertText', { text: ch });
  await sleep(30);
};
// Clicks wait for their target to exist (lists and panels render asynchronously).
const click = async (sel) => {
  await waitFor(`!!document.querySelector(${JSON.stringify(sel)})`);
  await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.focus(); el.click(); })()`);
};
const clickText = async (sel, text) => {
  const find = `[...document.querySelectorAll(${JSON.stringify(sel)})].find(e => e.textContent.trim().startsWith(${JSON.stringify(text)}))`;
  await waitFor(`!!${find}`);
  await evaluate(`${find}.click()`);
};
const setInput = (sel, value) =>
  evaluate(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
// Click just past the last character of the editor, like a user would.
const focusEditorEnd = async () => {
  const { x, y } = await evaluate(`(() => {
    const pm = document.querySelector('.ProseMirror');
    const walker = document.createTreeWalker(pm, NodeFilter.SHOW_TEXT);
    let last = null; while (walker.nextNode()) last = walker.currentNode;
    const r = document.createRange(); r.setStart(last, last.length); r.collapse(true);
    const rect = r.getClientRects()[0];
    return { x: rect.right + 2, y: rect.top + rect.height / 2 };
  })()`);
  for (const type of ['mousePressed', 'mouseReleased']) {
    await cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
  }
  await sleep(100);
};
const waitSaved = async () => {
  await sleep(50);
  await waitFor(`[...document.querySelectorAll('.editor-footer')].every(f => !/editing|saving/.test(f.textContent))`);
};

// ---- mouse helpers (real input events, page coordinates) ----
const mouse = (type, x, y, extra = {}) =>
  cdp('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1, ...extra });
const centerOf = (sel) =>
  evaluate(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
// A point where the element is really under the mouse (not hidden by a toolbar), scanning from its top-left.
const grabPoint = (sel) =>
  evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(sel)}); const r = el.getBoundingClientRect();
    for (let dy = 12; dy < r.height - 4; dy += 16) for (let dx = 12; dx < r.width - 4; dx += 16) {
      const x = r.x + dx, y = r.y + dy, hit = document.elementFromPoint(x, y);
      if (hit && hit.closest('[data-element-id]') === el.closest('[data-element-id]') && !hit.closest('.el-card, .el-handle')) return { x, y };
    }
    return null;
  })()`);
async function dragMouse(from, to, steps = 8) {
  await mouse('mouseMoved', from.x, from.y);
  await mouse('mousePressed', from.x, from.y);
  for (let i = 1; i <= steps; i++) {
    await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps, button: 'left', buttons: 1 });
    await sleep(10);
  }
  await mouse('mouseReleased', to.x, to.y);
  await sleep(60);
}
async function dblclick(x, y) {
  await mouse('mousePressed', x, y, { clickCount: 1 });
  await mouse('mouseReleased', x, y, { clickCount: 1 });
  await mouse('mousePressed', x, y, { clickCount: 2 });
  await mouse('mouseReleased', x, y, { clickCount: 2 });
  await sleep(60);
}
const keyMod = async (k, code, vk, modifiers) => {
  await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers });
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers });
  await sleep(150);
};
const undoKey = () => keyMod('z', 'KeyZ', 90, 2);
const redoKey = () => keyMod('z', 'KeyZ', 90, 2 | 8);

/** A small valid PDF: one page per string (each a few lines of text). A final
 *  { outline: [[title, page], …] } argument adds bookmarks. */
function makePdf(...pages) {
  const opts = typeof pages[pages.length - 1] === 'object' ? pages.pop() : {};
  if (!pages.length) pages = ['Hello'];
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', null, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  const kids = [];
  for (const text of pages) {
    const lines = String(text).split('\n');
    const stream = 'BT /F1 16 Tf 40 340 Td 22 TL ' + lines.map((l) => '(' + l.replace(/[()\\]/g, '') + ") Tj T*").join(' ') + ' ET';
    objs.push('<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream');
    const contentNum = objs.length;
    objs.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 420 400] /Contents ' + contentNum + ' 0 R /Resources << /Font << /F1 3 0 R >> >> >>');
    kids.push(objs.length + ' 0 R');
  }
  objs[1] = '<< /Type /Pages /Kids [' + kids.join(' ') + '] /Count ' + kids.length + ' >>';
  if (opts.outline?.length) {
    const root = objs.length + 1;
    const first = root + 1;
    const n = opts.outline.length;
    objs.push('<< /Type /Outlines /First ' + first + ' 0 R /Last ' + (first + n - 1) + ' 0 R /Count ' + n + ' >>');
    opts.outline.forEach(([title, page], i) => {
      const num = first + i;
      objs.push('<< /Title (' + title + ') /Parent ' + root + ' 0 R' + (i ? ' /Prev ' + (num - 1) + ' 0 R' : '') + (i < n - 1 ? ' /Next ' + (num + 1) + ' 0 R' : '') + ' /Dest [' + kids[page - 1] + ' /Fit] >>');
    });
    objs[0] = '<< /Type /Catalog /Pages 2 0 R /Outlines ' + root + ' 0 R /PageMode /UseOutlines >>';
  }
  let out = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += (i + 1) + ' 0 obj\n' + o + '\nendobj\n';
  });
  const xref = out.length;
  out += 'xref\n0 ' + (objs.length + 1) + '\n0000000000 65535 f \n' + offsets.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('');
  out += 'trailer\n<< /Size ' + (objs.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
  return out;
}

/** A short mono 16-bit WAV (sine tone), base64. */
function makeWavBase64(seconds = 3, rate = 8000) {
  const n = seconds * rate;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(Math.sin((i / rate) * 2 * Math.PI * 440) * 8000), 44 + i * 2);
  return buf.toString('base64');
}

/** Dispatch a synthetic paste/drop carrying files built in the page. \`filesJs\` evaluates to File[]. */
const dispatchFiles = (type, targetSel, filesJs, at) =>
  evaluate(`(async () => {
    const dt = new DataTransfer();
    for (const f of await (${filesJs})) dt.items.add(f);
    const target = document.querySelector(${JSON.stringify(targetSel)});
    const ev = ${JSON.stringify(type)} === 'paste'
      ? new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })
      : new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true, clientX: ${at?.x ?? 0}, clientY: ${at?.y ?? 0} });
    target.dispatchEvent(ev);
  })()`);

/** JS expression producing a PNG File drawn on a canvas. */
const pngFileJs = (name, w, h, label) => `new Promise((res) => { const c = document.createElement('canvas'); c.width = ${w}; c.height = ${h}; const g = c.getContext('2d'); g.fillStyle = '#0090ff'; g.fillRect(0, 0, ${w}, ${h}); g.fillStyle = '#fff'; g.font = '28px monospace'; g.fillText(${JSON.stringify(label)}, 16, ${h} / 2); c.toBlob((b) => res([new File([b], ${JSON.stringify(name)}, { type: 'image/png' })])); })`;

const boardData = () => evaluate(`window.tesellia.boards.list().then(l => window.tesellia.boards.get(l.find(b => b.name === 'Thesis').id))`);

try {
  await cdp('Page.enable');
  await waitFor(`!!document.querySelector('.picker')`);
  assert.equal(await evaluate(`typeof window.require`), 'undefined', 'no Node in renderer');
  await screenshot('1-picker');

  // Create a vault through the real IPC path (the folder dialog can't be scripted).
  const vaultDir = join(work, 'vaults');
  mkdirSync(vaultDir);
  const info = await evaluate(`window.tesellia.vaults.create(${JSON.stringify(vaultDir)}, 'Research')`);
  assert.equal(info.name, 'Research');

  await evaluate(`(async () => {
    const h = window.tesellia.cards;
    const a = await h.create({ title: 'Zettelkasten', plainText: 'Atomic notes linked by ideas' });
    await h.create({ title: 'Spaced repetition', plainText: 'Review intervals grow over time' });
    await h.create({ title: 'Whiteboards', plainText: 'Spatial thinking with cards and ideas' });
    return a.id;
  })()`);
  // A desktop-sized viewport for the rest (this machine's screen is small).
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1200, height: 780, deviceScaleFactor: 1, mobile: false });
  await evaluate(`location.reload()`);
  await waitFor(`document.querySelectorAll('.card-row').length === 3`);

  // M0 cards (plain text only) open in the rich editor.
  await click('.card-row');
  await waitFor(`document.querySelector('.ProseMirror')?.textContent.startsWith('Spatial')`);

  // Markdown shortcuts: Enter, "- " makes a bullet list, "## " a heading.
  await focusEditorEnd();
  await key('Enter');
  await type('- ');
  await type('first point');
  await key('Enter');
  await type('second point');
  await key('Enter');
  await key('Enter'); // leave the list
  await type('## ');
  await type('Recall');
  await waitSaved();
  let doc = JSON.parse(await evaluate(`window.tesellia.cards.search('second').then(r => window.tesellia.cards.get(r[0].id)).then(c => c.content)`));
  // (TipTap keeps an empty trailing paragraph after a final heading.)
  assert.deepEqual(doc.content.slice(0, 3).map((n) => n.type), ['paragraph', 'bulletList', 'heading']);
  assert.equal(doc.content[1].content.length, 2);

  // Bubble menu appears on selection and toggles bold.
  await evaluate(`(() => { const p = document.querySelector('.ProseMirror p'); const r = document.createRange(); r.setStart(p.firstChild, 0); r.setEnd(p.firstChild, 7); const s = getSelection(); s.removeAllRanges(); s.addRange(r); })()`);
  await waitFor(`!!document.querySelector('.format-bubble') && getComputedStyle(document.querySelector('.format-bubble')).visibility !== 'hidden'`);
  await screenshot('2-bubble');
  await evaluate(`document.querySelector('.format-bubble button[title^=Bold]').click()`);
  await waitFor(`!!document.querySelector('.ProseMirror p strong')`);
  await waitSaved();

  // Tags from the tag bar.
  await click('.tag-input');
  await type('learning');
  await key('Enter');
  await waitFor(`[...document.querySelectorAll('.tag-bar .tag-chip')].some(c => c.textContent.includes('#learning'))`);
  await waitFor(`[...document.querySelectorAll('.card-row.active .tag-mini')].some(t => t.textContent === '#learning')`);

  // New card: title, Enter to body, "/todo" from the slash menu.
  await click('button[title^="New card"]');
  await waitFor(`document.activeElement?.classList.contains('title-input')`);
  await type('Groceries');
  await key('Enter');
  await waitFor(`document.activeElement?.classList.contains('ProseMirror')`);
  await type('/todo');
  await waitFor(`[...document.querySelectorAll('.slash-menu button')].map(b => b.textContent).join() === 'To-do list[ ]'`);
  await screenshot('3-slash');
  await key('Enter');
  await type('buy milk');
  await waitSaved();
  await waitFor(`!!document.querySelector('.ProseMirror ul[data-type=taskList] li')`);
  await screenshot('4-card-editor');
  doc = JSON.parse(await evaluate(`window.tesellia.cards.search('milk').then(r => window.tesellia.cards.get(r[0].id)).then(c => c.content)`));
  assert.equal(doc.content[0].type, 'taskList');
  assert.equal(await evaluate(`window.tesellia.cards.search('groceries').then(r => r[0]?.title)`), 'Groceries');

  // Tag filter: open the tag from the Tags view.
  await clickText('.rail-item', 'Tags');
  await waitFor(`!!document.querySelector('.tag-table')`);
  assert.match(await evaluate(`document.querySelector('.tag-table tbody tr').textContent`), /#learning\s*1/);
  await screenshot('5-tags');
  await click('.tag-table button.link');
  await waitFor(`document.querySelectorAll('.card-row').length === 1 && !!document.querySelector('.library-filters .tag-chip')`);

  // Search through the UI (clear the tag filter first).
  await click('.library-filters .tag-chip button');
  await setInput('input[type=search]', 'spatial');
  await waitFor(`document.querySelectorAll('.card-row').length === 1 && !!document.querySelector('.card-row mark')`);
  await setInput('input[type=search]', '');

  // Journal: today's entry autofocuses; typing saves and marks the calendar.
  await clickText('.rail-item', 'Journal');
  await waitFor(`document.activeElement?.classList.contains('ProseMirror')`);
  await type('Shipped the rich editor.');
  await waitSaved();
  await waitFor(`!!document.querySelector('.calendar .day.today.has-entry')`);
  const today = await evaluate(`(() => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0'); })()`);
  await screenshot('6-journal');
  assert.match((await evaluate(`window.tesellia.journal.get('` + today + `').then(e => e.plainText)`)), /rich editor/);

  // Previous day is empty; navigating keeps today's entry.
  await click('button[title="Previous day"]');
  await waitFor(`document.querySelector('.ProseMirror')?.textContent === ''`);

  // Trash and restore.
  await clickText('.rail-item', 'Card Library');
  await waitFor(`document.querySelectorAll('.card-row').length === 4`);
  await clickText('.card-row .card-title', 'Groceries');
  await waitFor(`document.querySelector('.title-input')?.value === 'Groceries'`);
  await clickText('.editor-footer button', 'Move to trash');
  await waitFor(`document.querySelectorAll('.card-row').length === 3`);
  await clickText('.rail-item', 'Trash');
  await waitFor(`document.querySelectorAll('.trash-row').length === 1`);
  await clickText('.trash-row button', 'Restore');
  await waitFor(`document.querySelectorAll('.trash-row').length === 0`);
  assert.equal((await evaluate(`window.tesellia.cards.list()`)).length, 4);

  // ---- M2: whiteboards ----
  await clickText('.rail-item', 'Whiteboards');
  await waitFor(`!!document.querySelector('.wide-pane h2')`);
  await clickText('button', '+ New whiteboard');
  await waitFor(`!!document.querySelector('.board .board-empty')`);
  await clickText('.zoom-bar button', '# Snap'); // snapping is on by default; M2 checks exact drag offsets
  await click('.board-name');
  await setInput('.board-name', 'Thesis');
  await evaluate(`document.querySelector('.board-name').blur()`);
  await waitFor(`document.querySelector('.breadcrumb').textContent.includes('Thesis')`);

  // Double-click empty board → new card, editor panel opens with the title focused.
  const boardBox = await evaluate(`(() => { const r = document.querySelector('.board').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);
  await dblclick(boardBox.x + 300, boardBox.y + 250);
  await waitFor(`document.activeElement?.classList.contains('title-input') && !!document.querySelector('.board-panel')`);
  await type('Hypothesis');
  await key('Enter');
  await type('Spatial layout improves recall.');
  await waitSaved();
  await waitFor(`[...document.querySelectorAll('.el-card-title')].some(t => t.textContent === 'Hypothesis')`);
  await waitFor(`[...document.querySelectorAll('.el-card-body')].some(t => t.textContent.includes('improves recall'))`);
  await click('.panel-close');

  // Add an existing card through the picker.
  await clickText('.board-toolbar button', 'Add card');
  await waitFor(`!!document.activeElement?.closest('.card-picker')`);
  await type('zettel');
  await waitFor(`document.querySelectorAll('.picker-list button').length === 1`);
  await key('Enter');
  await waitFor(`document.querySelectorAll('.el-card').length === 2`);

  // Drag the new card to the right; position persists.
  let data = await boardData();
  const zet = data.elements.find((e) => e.cardTitle === 'Zettelkasten');
  const zetSel = `[data-element-id="${zet.id}"]`;
  let c = await centerOf(zetSel);
  await dragMouse(c, { x: c.x + 260, y: c.y + 120 });
  data = await boardData();
  const moved = data.elements.find((e) => e.id === zet.id);
  assert.ok(Math.abs(moved.x - zet.x - 260) <= 2 && Math.abs(moved.y - zet.y - 120) <= 2, `moved by drag: ${moved.x - zet.x},${moved.y - zet.y}`);

  // Connect Hypothesis → Zettelkasten by dragging from the connect handle.
  const hyp = data.elements.find((e) => e.cardTitle === 'Hypothesis');
  const hypSel = `[data-element-id="${hyp.id}"]`;
  await mouse('mouseMoved', (await centerOf(hypSel)).x, (await centerOf(hypSel)).y); // hover shows the handle
  await dragMouse(await centerOf(`${hypSel} > .el-connect-right`), await centerOf(zetSel));
  await waitFor(`document.querySelectorAll('.conn-line:not(.conn-preview)').length === 1`);
  data = await boardData();
  assert.deepEqual(data.connections.map((x) => [x.fromId, x.toId]), [[hyp.id, zet.id]]);

  // Label it from the selection bar.
  await clickText('.selection-bar button', 'Label');
  await waitFor(`!!document.activeElement?.closest('.conn-label')`);
  await type('inspired by');
  await key('Enter');
  await waitFor(`document.querySelector('.conn-label')?.textContent === 'inspired by'`);

  // Box-select: drag across empty board from the top-left corner selects both cards.
  await evaluate(`document.querySelector('.board').focus()`);
  await key('Escape');
  await dragMouse({ x: boardBox.x + 8, y: boardBox.y + 50 }, { x: boardBox.x + boardBox.w - 8, y: boardBox.y + boardBox.h - 50 });
  await waitFor(`document.querySelector('.selection-bar')?.textContent.startsWith('2 selected')`);
  await key('Escape');

  // Section: create, title it, place both cards inside via the API, then drag the section.
  await clickText('.board-toolbar button', '+ Section');
  await waitFor(`document.activeElement?.classList.contains('el-inline-input')`);
  await evaluate(`document.activeElement.select()`);
  await type('Argument');
  await key('Enter');
  await waitFor(`[...document.querySelectorAll('.el-section-title')].some(t => t.textContent === 'Argument')`);
  data = await boardData();
  const sec = data.elements.find((e) => e.kind === 'section');
  // Around both cards (where they land depends on the board's width).
  const secX = Math.min(...data.elements.filter((e) => e.kind === 'card').map((e) => e.x)) - 100;
  const secY = Math.min(...data.elements.filter((e) => e.kind === 'card').map((e) => e.y)) - 200;
  await evaluate(`window.tesellia.boards.updateElements(${JSON.stringify(data.board.id)}, [{ id: ${JSON.stringify(sec.id)}, x: ${secX}, y: ${secY}, w: 1400, h: 900 }])`);
  await clickText('.breadcrumb button', 'Whiteboards');
  await clickText('.board-tile', 'Thesis');
  await waitFor(`document.querySelectorAll('.el').length === 3`);
  await clickText('.zoom-bar button', 'Fit');
  await sleep(100);
  // Grab the section near its top-left corner (inside, but away from the cards).
  const secBox = await grabPoint('.el-section');
  assert.ok(secBox, 'a visible spot of the section');
  await dragMouse(secBox, { x: secBox.x + 50, y: secBox.y + 40 });
  const after = await boardData();
  const dSec = after.elements.find((e) => e.id === sec.id).x - secX;
  const dCard = after.elements.find((e) => e.id === hyp.id).x - hyp.x;
  assert.ok(dSec > 0 && Math.abs(dSec - dCard) < 1, `section carried its cards (section +${dSec}, card +${dCard})`);
  await screenshot('7-whiteboard');

  // Ctrl+A selects everything on the board.
  await evaluate(`document.querySelector('.board').focus()`);
  await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 });
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 });
  await waitFor(`document.querySelector('.selection-bar')?.textContent.startsWith('3 selected')`);

  // Zoom with Ctrl+wheel around the cursor.
  const zoomBefore = await evaluate(`document.querySelector('.zoom-value').textContent`);
  await cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: boardBox.x + 400, y: boardBox.y + 300, deltaX: 0, deltaY: -300, modifiers: 2 });
  await waitFor(`document.querySelector('.zoom-value').textContent !== ${JSON.stringify(zoomBefore)}`);
  const zoomAfter = await evaluate(`document.querySelector('.zoom-value').textContent`);
  assert.ok(parseInt(zoomAfter) > parseInt(zoomBefore), `zoomed in ${zoomBefore} → ${zoomAfter}`);

  // Nested board: create, open by double-click, breadcrumb back. Viewport (zoom) persists.
  await key('Escape');
  await clickText('.board-toolbar button', '+ Board');
  await waitFor(`!!document.querySelector('.el-whiteboard')`);
  const nb = await centerOf('.el-whiteboard');
  await dblclick(nb.x, nb.y);
  await waitFor(`document.querySelectorAll('.breadcrumb > span').length === 2 && !!document.querySelector('.board-empty')`);
  await clickText('.breadcrumb button', 'Thesis');
  await waitFor(`document.querySelectorAll('.el').length === 4`);
  assert.equal(await evaluate(`document.querySelector('.zoom-value').textContent`), zoomAfter, 'viewport restored');

  // Remove a card from the board with Delete; it stays in the library and shows "on Thesis" there.
  await clickText('.zoom-bar button', 'Fit');
  await sleep(100);
  await centerOf(hypSel).then((p) => mouse('mousePressed', p.x, p.y).then(() => mouse('mouseReleased', p.x, p.y)));
  await waitFor(`document.querySelector('.selection-bar')?.textContent.startsWith('1 selected')`);
  await key('Delete');
  await waitFor(`!document.querySelector(${JSON.stringify(hypSel)})`);
  assert.ok(await evaluate(`window.tesellia.cards.get(${JSON.stringify(hyp.cardId)})`));
  assert.equal((await boardData()).connections.length, 0, 'connection went with the element');
  await clickText('.rail-item', 'Card Library');
  await clickText('.card-row .card-title', 'Zettelkasten');
  await waitFor(`document.querySelector('.on-boards')?.textContent.includes('Thesis')`);
  await clickText('.on-boards button', 'Thesis');
  await waitFor(`!!document.querySelector('.board') && document.querySelector('.breadcrumb').textContent.includes('Thesis')`);

  // ---- imports, images, undo/redo, clipboard, snapping ----
  await evaluate(`document.querySelector('.board').focus()`);
  const boardRect = await evaluate(`(() => { const r = document.querySelector('.board').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);
  const mid = { x: boardRect.x + boardRect.w / 2, y: boardRect.y + boardRect.h / 2 };
  let count = (await boardData()).elements.length;

  // Paste an image from the clipboard → image element served by tesellia-file://
  await dispatchFiles('paste', '.board', pngFileJs('diagram.png', 300, 200, 'pasted image'));
  await waitFor(`!!document.querySelector('.el-image-img') && document.querySelector('.el-image-img').naturalWidth === 300`);
  let d = await boardData();
  const imgEl = d.elements.find((e) => e.kind === 'image');
  assert.deepEqual([imgEl.w, imgEl.h, imgEl.fileMime], [300, 200, 'image/png'], 'image keeps its natural size');
  assert.equal(d.elements.length, ++count);

  // Drop a Markdown file → becomes a card with formatting.
  await dispatchFiles('drop', '.board', `[new File(['# Imported note\\n\\nSome **bold** text.\\n\\n- one\\n- two\\n'], 'notes.md', { type: 'text/markdown' })]`, { x: mid.x + 200, y: mid.y });
  await waitFor(`[...document.querySelectorAll('.el-card-title')].some(t => t.textContent === 'Imported note')`);
  const imported = await evaluate(`window.tesellia.cards.search('imported').then(r => window.tesellia.cards.get(r[0].id))`);
  const importedDoc = JSON.parse(imported.content);
  assert.deepEqual(importedDoc.content.map((n) => n.type), ['paragraph', 'bulletList']);
  assert.ok(JSON.stringify(importedDoc).includes('"bold"'), 'bold mark kept');
  assert.match(imported.plainText, /one\ntwo/);

  // Drop a generic document (no card form) → file element; the protocol serves it with Range support.
  await dispatchFiles('drop', '.board', `[new File(['PK-archive-bytes-0123456789'], 'bundle.zip', { type: 'application/zip' })]`, { x: mid.x - 250, y: mid.y + 150 });
  await waitFor(`[...document.querySelectorAll('.el-file-name')].some(n => n.textContent === 'bundle.zip')`);
  const zipId = (await boardData()).elements.find((e) => e.fileName === 'bundle.zip').fileId;
  const served = await evaluate(`fetch('tesellia-file://f/${zipId}', { headers: { Range: 'bytes=0-1' } }).then(async r => [r.status, r.headers.get('content-range'), await r.text()])`);
  assert.equal(served[0], 206);
  assert.match(served[1], /^bytes 0-1\/27$/);
  assert.equal(served[2], 'PK');
  const missing = await evaluate(`fetch('tesellia-file://f/00000000-0000-0000-0000-000000000000').then(r => r.status)`);
  assert.equal(missing, 404);
  count = (await boardData()).elements.length;

  // Drag a card from the library drawer.
  await clickText('.board-toolbar button', 'Cards');
  await waitFor(`[...document.querySelectorAll('.drawer-list li')].some(l => l.textContent.startsWith('Spaced repetition'))`);
  const spacedId = await evaluate(`window.tesellia.cards.search('spaced').then(r => r[0].id)`);
  await evaluate(`(() => { const dt = new DataTransfer(); dt.setData('application/x-tesellia-card', ${JSON.stringify(spacedId)}); document.querySelector('.board').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true, clientX: ${mid.x}, clientY: ${mid.y - 150} })); })()`);
  await waitFor(`[...document.querySelectorAll('.el-card-title')].some(t => t.textContent === 'Spaced repetition')`);
  await waitFor(`[...document.querySelectorAll('.drawer-list li.placed')].some(l => l.textContent.startsWith('Spaced repetition'))`);
  await clickText('.board-toolbar button', 'Cards');
  assert.equal((await boardData()).elements.length, ++count);

  // Undo / redo with the keyboard: the drop above, then a move.
  await evaluate(`document.querySelector('.board').focus()`);
  await undoKey();
  await waitFor(`![...document.querySelectorAll('.el-card-title')].some(t => t.textContent === 'Spaced repetition')`);
  await redoKey();
  await waitFor(`[...document.querySelectorAll('.el-card-title')].some(t => t.textContent === 'Spaced repetition')`);

  // Snap on: dragging lands on the 24px grid.
  await clickText('.zoom-bar button', '# Snap');
  const imgSel = `[data-element-id="${imgEl.id}"]`;
  let ic = await centerOf(imgSel);
  await dragMouse(ic, { x: ic.x + 37, y: ic.y + 53 });
  d = await boardData();
  const snapped = d.elements.find((e) => e.id === imgEl.id);
  // Each axis lands on the grid, or on a smart guide (another element's edge or center).
  const others = d.elements.filter((e) => e.id !== imgEl.id && e.kind !== 'ink');
  const lines = (o, axis) => (axis === 'x' ? [o.x, o.x + o.w / 2, o.x + o.w] : o.h == null ? [o.y] : [o.y, o.y + o.h / 2, o.y + o.h]);
  const onGuide = (axis) => {
    const r = axis === 'x' ? [snapped.x, snapped.x + snapped.w / 2, snapped.x + snapped.w] : [snapped.y, snapped.y + snapped.h / 2, snapped.y + snapped.h];
    return others.some((o) => lines(o, axis).some((b) => r.some((a) => Math.abs(a - b) <= 1)));
  };
  assert.ok((snapped.x % 24 === 0 || onGuide('x')) && (snapped.y % 24 === 0 || onGuide('y')), `snapped to grid or a guide: ${snapped.x},${snapped.y}`);
  await evaluate(`document.querySelector('.board').focus()`);
  await undoKey();
  d = await boardData();
  assert.deepEqual([d.elements.find((e) => e.id === imgEl.id).x, d.elements.find((e) => e.id === imgEl.id).y], [imgEl.x, imgEl.y], 'move undone');
  await redoKey();
  d = await boardData();
  assert.deepEqual([d.elements.find((e) => e.id === imgEl.id).x, d.elements.find((e) => e.id === imgEl.id).y], [snapped.x, snapped.y], 'move redone');

  // Delete + undo restores the same element.
  ic = await centerOf(imgSel);
  await mouse('mousePressed', ic.x, ic.y);
  await mouse('mouseReleased', ic.x, ic.y);
  await key('Delete');
  await waitFor(`!document.querySelector(${JSON.stringify(imgSel)})`);
  await undoKey();
  await waitFor(`!!document.querySelector(${JSON.stringify(imgSel)})`);

  // Copy + paste duplicates the selection (one undo step); cards already on the board are skipped.
  ic = await centerOf(imgSel);
  await mouse('mousePressed', ic.x, ic.y);
  await mouse('mouseReleased', ic.x, ic.y);
  count = (await boardData()).elements.length;
  await evaluate(`(() => { const dt = new DataTransfer(); const b = document.querySelector('.board'); b.dispatchEvent(new ClipboardEvent('copy', { clipboardData: dt, bubbles: true, cancelable: true })); window.__clip = dt.getData('application/x-tesellia-board'); })()`);
  assert.ok((await evaluate(`window.__clip`)).includes(imgEl.id));
  await evaluate(`(() => { const dt = new DataTransfer(); dt.setData('application/x-tesellia-board', window.__clip); document.querySelector('.board').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); })()`);
  await waitFor(`document.querySelectorAll('.el-image-img').length === 2`);
  assert.equal((await boardData()).elements.length, count + 1);
  await evaluate(`document.querySelector('.board').focus()`);
  await undoKey();
  await waitFor(`document.querySelectorAll('.el-image-img').length === 1`);
  await screenshot('9-board-media');

  // Images inside a note: paste into the card editor.
  const impCenter = await evaluate(`(() => { const n = [...document.querySelectorAll('.el-card')].find(e => e.textContent.includes('Imported note')); const r = n.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + 12 }; })()`);
  await dblclick(impCenter.x, impCenter.y);
  await waitFor(`!!document.querySelector('.board-panel .ProseMirror')`);
  await evaluate(`document.querySelector('.board-panel .ProseMirror').focus()`);
  await dispatchFiles('paste', '.board-panel .ProseMirror', pngFileJs('inline.png', 240, 120, 'in note'));
  await waitFor(`document.querySelector('.board-panel .ProseMirror img')?.naturalWidth === 240`);
  await waitSaved();
  // The pasted image is imported asynchronously; wait until the saved card contains it.
  await waitFor(`window.tesellia.cards.search('imported').then(r => window.tesellia.cards.get(r[0].id)).then(c => JSON.parse(c.content).content.some(n => n.type === 'image' && n.attrs.src.startsWith('tesellia-file://f/')))`);
  await waitFor(`[...document.querySelectorAll('.el-card-body img')].some(i => i.naturalWidth === 240)`);
  await screenshot('10-note-image');
  await click('.panel-close');

  // ---- M3: PDF cards, highlights, audio/video cards ----
  await evaluate(`document.querySelector('.board').focus()`);
  const pdf3 = makePdf('Attention is all you need\nTransformers use self attention\nto model long sequences', 'Page two talks about\nquantum entanglement and\npositional encodings');
  await dispatchFiles('drop', '.board', `[new File([${JSON.stringify(pdf3)}], 'Attention paper.pdf', { type: 'application/pdf' })]`, { x: mid.x + 250, y: mid.y - 200 });
  await waitFor(`[...document.querySelectorAll('.el-card-title')].some(t => t.textContent.includes('Attention paper'))`);
  // PDF text is searchable (page 2), and the card is a PDF card.
  const pdfHit = await evaluate(`window.tesellia.cards.search('entanglement')`);
  assert.equal(pdfHit.length, 1);
  assert.equal(pdfHit[0].kind, 'pdf');
  assert.match(pdfHit[0].excerpt, /\[\[entanglement\]\]/);
  const pdfCardId = pdfHit[0].id;
  // The board shows a rendered first-page thumbnail.
  await waitFor(`[...document.querySelectorAll('.el-pdf-preview img')].some(i => i.naturalWidth > 0)`);

  // Open it: the reader renders pages with a text layer.
  const pdfEl = (await boardData()).elements.find((e) => e.cardId === pdfCardId);
  let pc = await centerOf(`[data-element-id="${pdfEl.id}"] .el-card-title`);
  await dblclick(pc.x, pc.y);
  await waitFor(`document.querySelectorAll('.pdf-page').length === 2 && document.querySelector('.pdf-page canvas').width > 0`);
  await waitFor(`[...document.querySelectorAll('.pdf-page[data-page="1"] .textLayer span')].some(s => s.textContent.includes('self attention'))`);

  // Select a phrase in the text layer and highlight it in green.
  await evaluate(`(() => {
    const span = [...document.querySelectorAll('.pdf-page[data-page="1"] .textLayer span')].find(s => s.textContent.includes('self attention'));
    const text = span.firstChild; const i = text.textContent.indexOf('self attention');
    const r = document.createRange(); r.setStart(text, i); r.setEnd(text, i + 'self attention'.length);
    const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
    const rect = r.getBoundingClientRect();
    document.querySelector('.pdf-scroll').dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: rect.right, clientY: rect.bottom }));
  })()`);
  await waitFor(`!!document.querySelector('.pdf-selection-bar')`);
  await evaluate(`document.querySelectorAll('.pdf-selection-bar .swatch')[1].click()`);
  await waitFor(`document.querySelectorAll('.pdf-hl').length >= 1 && !!document.querySelector('.pdf-popover')`);
  let hls = await evaluate(`window.tesellia.highlights.list(${JSON.stringify(pdfCardId)})`);
  assert.equal(hls.length, 1);
  assert.equal(hls[0].text, 'self attention');
  assert.equal(hls[0].color, '#30a46c');
  assert.equal(hls[0].page, 1);
  assert.ok(hls[0].rects[0][2] > 0.05 && hls[0].rects[0][2] < 0.9, 'rect width is a page fraction');

  // Add a note in the popover.
  await click('.pdf-note-input');
  await type('key idea');
  await key('Enter');
  await sleep(200);
  hls = await evaluate(`window.tesellia.highlights.list(${JSON.stringify(pdfCardId)})`);
  assert.equal(hls[0].note, 'key idea');
  await screenshot('11-pdf-highlight');

  // Make a card from it: it lands on the board next to the PDF card.
  count = (await boardData()).elements.length;
  await clickText('.pdf-popover button', 'Make card');
  await waitFor(`[...document.querySelectorAll('.el-card-title')].some(t => t.textContent === 'self attention')`);
  hls = await evaluate(`window.tesellia.highlights.list(${JSON.stringify(pdfCardId)})`);
  assert.ok(hls[0].derivedCardId, 'highlight linked to its card');
  const derived = await evaluate(`window.tesellia.cards.get(${JSON.stringify(hls[0].derivedCardId)})`);
  assert.equal(JSON.parse(derived.content).content[0].type, 'blockquote');
  assert.match(derived.plainText, /Attention paper, p\. 1/);
  d = await boardData();
  assert.equal(d.elements.length, count + 1);
  const derivedEl = d.elements.find((e) => e.cardId === derived.id);
  assert.ok(derivedEl.x > pdfEl.x + pdfEl.w, 'placed to the right of the PDF card');

  // Sidebar lists it; dragging it onto the board again is refused (already there).
  await clickText('.pdf-toolbar button', 'Highlights');
  await waitFor(`[...document.querySelectorAll('.pdf-sidebar li')].some(l => l.textContent.includes('self attention') && l.textContent.includes('key idea'))`);
  await evaluate(`(() => { const dt = new DataTransfer(); dt.setData('application/x-tesellia-highlight', JSON.stringify({ id: ${JSON.stringify(hls[0].id)}, cardId: ${JSON.stringify(pdfCardId)} })); document.querySelector('.board').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true, clientX: ${mid.x}, clientY: ${mid.y} })); })()`);
  await waitFor(`document.querySelector('.board-error')?.textContent.includes('already on this board')`);

  // Go to page 2; reopening the card restores the page.
  await clickText('.pdf-toolbar button', '›');
  await waitFor(`document.querySelector('.pdf-page-input').value === '2'`);
  await sleep(1100); // position save is debounced
  assert.equal((await evaluate(`window.tesellia.cards.get(${JSON.stringify(pdfCardId)})`)).mediaPosition, 2);
  await click('.panel-close');
  pc = await centerOf(`[data-element-id="${pdfEl.id}"] .el-card-title`);
  await dblclick(pc.x, pc.y);
  await waitFor(`document.querySelector('.pdf-page-input')?.value === '2'`);
  await click('.panel-close');

  // ---- PDF card on the board: live preview re-renders when resized / zoomed; page flip ----
  const pdfSel = `[data-element-id="${pdfEl.id}"]`;
  const renderPx = () => evaluate(`Number(document.querySelector(${JSON.stringify(pdfSel + ' .el-pdf-preview img')})?.dataset.renderPx || 0)`);
  await waitFor(`document.querySelector(${JSON.stringify(pdfSel + ' .pdf-preview-nav span')})?.textContent === '2/2'`);
  const px0 = await renderPx();
  pc = await centerOf(`${pdfSel} .el-card-title`);
  await mouse('mousePressed', pc.x, pc.y);
  await mouse('mouseReleased', pc.x, pc.y);
  const handle = await centerOf(`${pdfSel} > .el-resize`);
  await dragMouse(handle, { x: handle.x + 260, y: handle.y + 300 }, 10);
  d = await boardData();
  const grown = d.elements.find((e) => e.id === pdfEl.id);
  assert.ok(grown.w > pdfEl.w + 150 && grown.h > 300, `card resized to ${grown.w}x${grown.h}`);
  await waitFor(`Number(document.querySelector(${JSON.stringify(pdfSel + ' .el-pdf-preview img')}).dataset.renderPx) > ${px0}`);
  const px1 = await renderPx();
  const imgBox = await evaluate(`(() => { const i = document.querySelector(${JSON.stringify(pdfSel + ' .el-pdf-preview img')}); return [i.offsetWidth, i.offsetHeight]; })()`);
  assert.ok(imgBox[0] > 400, `preview fills the wider card (${imgBox[0]}px)`);
  // Zooming the board in re-renders the page at a higher resolution.
  await cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: boardRect.x + 300, y: boardRect.y + 300, deltaX: 0, deltaY: -500, modifiers: 2 });
  await waitFor(`Number(document.querySelector(${JSON.stringify(pdfSel + ' .el-pdf-preview img')}).dataset.renderPx) > ${px1}`);
  await clickText('.zoom-bar button', 'Fit');
  await sleep(150);
  // Flip the page from the board.
  await mouse('mouseMoved', (await centerOf(`${pdfSel} .el-pdf-preview`)).x, (await centerOf(`${pdfSel} .el-pdf-preview`)).y);
  await waitFor(`!!document.querySelector(${JSON.stringify(pdfSel + ' .pdf-preview-nav button')})`);
  await evaluate(`document.querySelector(${JSON.stringify(pdfSel + ' .pdf-preview-nav button')}).click()`);
  await waitFor(`document.querySelector(${JSON.stringify(pdfSel + ' .pdf-preview-nav span')})?.textContent === '1/2'`);
  await sleep(200);
  assert.equal((await evaluate(`window.tesellia.cards.get(${JSON.stringify(pdfCardId)})`)).mediaPosition, 1);
  await screenshot('14-pdf-card-resized');

  // ---- Area and ink annotations ----
  // (double-click the start of the title: the enlarged card now sits partly under its neighbour)
  pc = await evaluate(`(() => { const r = document.querySelector(${JSON.stringify(pdfSel + ' .el-card-title')}).getBoundingClientRect(); return { x: r.x + 12, y: r.y + r.height / 2 }; })()`);
  await dblclick(pc.x, pc.y);
  await waitFor(`document.querySelector('.pdf-page canvas')?.width > 0`);
  const pageBox = () => evaluate(`(() => { const r = document.querySelector('.pdf-page[data-page="1"]').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);
  // Area: drag a box over the first lines.
  await clickText('.pdf-toolbar .tool-btn', '▭');
  let pb = await pageBox();
  await dragMouse({ x: pb.x + pb.w * 0.05, y: pb.y + pb.h * 0.08 }, { x: pb.x + pb.w * 0.8, y: pb.y + pb.h * 0.25 }, 6);
  await waitFor(`!!document.querySelector('.pdf-area') && !!document.querySelector('.pdf-popover')`);
  let anns = await evaluate(`window.tesellia.highlights.list(${JSON.stringify(pdfCardId)})`);
  const areaAnn = anns.find((a) => a.kind === 'area');
  assert.ok(areaAnn, 'area saved');
  assert.match(areaAnn.text, /Attention is all you need/, 'area captures the text inside it');
  assert.equal(areaAnn.color, '#e5484d');
  // Make card → image card on the board.
  count = (await boardData()).elements.length;
  await clickText('.pdf-popover button', 'Make card');
  await waitFor(`[...document.querySelectorAll('.el-card-title')].some(t => t.textContent.startsWith('Attention is all you need'))`);
  anns = await evaluate(`window.tesellia.highlights.list(${JSON.stringify(pdfCardId)})`);
  const areaCard = await evaluate(`window.tesellia.cards.get(${JSON.stringify(anns.find((a) => a.kind === 'area').derivedCardId)})`);
  const areaDoc = JSON.parse(areaCard.content);
  assert.equal(areaDoc.content[0].type, 'image', 'area card starts with the snapshot');
  assert.equal((await boardData()).elements.length, count + 1);
  await waitFor(`[...document.querySelectorAll('.el-card-body img')].some(i => i.alt.startsWith('Attention is all you need') && i.naturalWidth > 500)`);

  // Ink: two strokes within the grouping pause become one drawing.
  await clickText('.pdf-toolbar .tool-btn', '✎');
  await evaluate(`document.querySelectorAll('.pdf-toolbar .swatch')[2].click()`);
  pb = await pageBox();
  await dragMouse({ x: pb.x + pb.w * 0.2, y: pb.y + pb.h * 0.6 }, { x: pb.x + pb.w * 0.6, y: pb.y + pb.h * 0.7 }, 8);
  // A short pause between strokes (well inside the 2 s grouping window). Without it the test
  // harness's synthetic input sometimes stalls for seconds right after a stroke.
  await sleep(300);
  const strokeGapStart = Date.now();
  await dragMouse({ x: pb.x + pb.w * 0.2, y: pb.y + pb.h * 0.75 }, { x: pb.x + pb.w * 0.6, y: pb.y + pb.h * 0.65 }, 8);
  const strokeGap = Date.now() - strokeGapStart; // time from stroke 1 ending to stroke 2 ending
  await waitFor(`document.querySelectorAll('.pdf-ink-layer polyline').length >= 2`);
  await sleep(2600); // grouping pause (2 s) + save
  anns = await evaluate(`window.tesellia.highlights.list(${JSON.stringify(pdfCardId)})`);
  const inkAnns = anns.filter((a) => a.kind === 'ink');
  // Strokes drawn within the 2 s pause are grouped. If the test machine stalls longer than that
  // between strokes, they are (correctly) saved separately; no stroke may ever be lost.
  assert.equal(inkAnns.reduce((n, a) => n + JSON.parse(a.data).strokes.length, 0), 2, 'both strokes saved');
  if (strokeGap < 1500) assert.equal(inkAnns.length, 1, 'strokes grouped into one drawing');
  const inkData = JSON.parse(inkAnns[0].data);
  assert.ok(inkData.strokes[0].length > 4, 'stroke keeps its points');
  assert.equal(inkAnns[0].color, '#0090ff');
  await screenshot('15-pdf-area-ink');
  // Back to the text tool, click the drawing → popover → image card.
  await clickText('.pdf-toolbar .tool-btn', 'T');
  pb = await pageBox();
  const [ix, iy, iw, ih] = inkAnns[0].rects[0];
  await mouse('mousePressed', pb.x + (ix + iw / 2) * pb.w, pb.y + (iy + ih / 2) * pb.h);
  await mouse('mouseReleased', pb.x + (ix + iw / 2) * pb.w, pb.y + (iy + ih / 2) * pb.h);
  await waitFor(`!!document.querySelector('.pdf-popover') && !!document.querySelector('.pdf-ink-layer g.active')`);
  await clickText('.pdf-popover button', 'Make card');
  await waitFor(`[...document.querySelectorAll('.el-card-title')].some(t => t.textContent === 'Drawing · p. 1')`);
  await clickText('.pdf-toolbar button', 'Highlights');
  await waitFor(`[...document.querySelectorAll('.pdf-sidebar li')].filter(l => l.querySelector('.kind-badge')).length === ${1 + inkAnns.length}`);
  await click('.panel-close');

  // Audio card: player, timestamp link in the notes seeks the player.
  await dispatchFiles('drop', '.board', `[new File([Uint8Array.from(atob(${JSON.stringify(makeWavBase64(3))}), c => c.charCodeAt(0))], 'lecture.wav', { type: 'audio/wav' })]`, { x: mid.x - 300, y: mid.y - 220 });
  await waitFor(`[...document.querySelectorAll('.el-card-title')].some(t => t.textContent.includes('lecture'))`);
  const audioEl = (await boardData()).elements.find((e) => e.cardTitle === 'lecture');
  assert.equal(audioEl.cardFileMime, 'audio/wav');
  pc = await centerOf(`[data-element-id="${audioEl.id}"] .el-card-title`);
  await dblclick(pc.x, pc.y);
  await waitFor(`document.querySelector('.media-player audio')?.readyState >= 1`);
  assert.equal(await evaluate(`document.querySelector('.media-player audio').duration`), 3);
  await evaluate(`document.querySelector('.media-player audio').currentTime = 2.4`);
  await sleep(100);
  await clickText('.media-controls button', '+ Timestamp');
  await waitFor(`[...document.querySelectorAll('.media-notes .ProseMirror a')].some(a => a.getAttribute('href') === '#t=2.4' && a.textContent === '[0:02]')`);
  await waitSaved();
  await evaluate(`document.querySelector('.media-player audio').currentTime = 0`);
  await evaluate(`document.querySelector('.media-notes .ProseMirror a[href="#t=2.4"]').click()`);
  await waitFor(`Math.abs(document.querySelector('.media-player audio').currentTime - 2.4) < 0.3`);
  await evaluate(`document.querySelector('.media-player audio').pause()`);
  await click('.panel-close');

  // Video card recorded in the page (WebM via MediaRecorder).
  const webmJs = `new Promise((res) => {
    const c = document.createElement('canvas'); c.width = 320; c.height = 180; const g = c.getContext('2d');
    const rec = new MediaRecorder(c.captureStream(15), { mimeType: 'video/webm' }); const chunks = [];
    rec.ondataavailable = (e) => chunks.push(e.data);
    rec.onstop = () => res([new File(chunks, 'clip.webm', { type: 'video/webm' })]);
    let f = 0; const timer = setInterval(() => { g.fillStyle = f % 2 ? '#e5484d' : '#30a46c'; g.fillRect(0, 0, 320, 180); g.fillStyle = '#fff'; g.font = '32px monospace'; g.fillText('frame ' + f++, 40, 100); }, 66);
    rec.start(); setTimeout(() => { rec.stop(); clearInterval(timer); }, 1500);
  })`;
  await dispatchFiles('drop', '.board', webmJs, { x: mid.x - 300, y: mid.y + 60 });
  await waitFor(`[...document.querySelectorAll('.el-card-title')].some(t => t.textContent.includes('clip'))`);
  await waitFor(`[...document.querySelectorAll('.el-media-preview video')].some(v => v.readyState >= 1)`);
  await screenshot('12-board-media-cards');
  const videoEl = (await boardData()).elements.find((e) => e.cardTitle === 'clip');
  pc = await centerOf(`[data-element-id="${videoEl.id}"] .el-card-title`);
  await dblclick(pc.x, pc.y);
  await waitFor(`document.querySelector('.media-player video')?.readyState >= 1`);
  await click('.panel-close');

  // Card library: type filter and badges.
  await clickText('.rail-item', 'Card Library');
  await evaluate(`(() => { const s = document.querySelector('.library-filters select'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, 'pdf'); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await waitFor(`document.querySelectorAll('.card-row').length === 1 && document.querySelector('.card-row .kind-badge')?.textContent === 'PDF'`);
  await click('.card-row');
  await waitFor(`!!document.querySelector('.editor-pane .pdf-reader') && document.querySelector('.editor-pane .pdf-page canvas')?.width > 0`);
  await screenshot('13-library-pdf');
  await evaluate(`(() => { const s = document.querySelector('.library-filters select'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, 'media'); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await waitFor(`document.querySelectorAll('.card-row').length === 2`);
  await evaluate(`(() => { const s = document.querySelector('.library-filters select'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, ''); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);

  // ---- M4: card links + backlinks ----
  const setSelect = (sel, value) =>
    evaluate(`(() => { const s = document.querySelector(${JSON.stringify(sel)}); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, ${JSON.stringify(value)}); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await clickText('.rail-item', 'Card Library');
  await clickText('.card-row .card-title', 'Zettelkasten');
  await waitFor(`document.querySelector('.title-input')?.value === 'Zettelkasten'`);
  await focusEditorEnd();
  await type(' see @Spaced');
  await waitFor(`[...document.querySelectorAll('.mention-menu button')].some(b => b.textContent.includes('@Spaced repetition'))`);
  await key('Enter');
  await waitFor(`[...document.querySelectorAll('.ProseMirror .card-link')].some(c => c.textContent === '@Spaced repetition')`);
  await waitSaved();
  const spacedCardId = await evaluate(`window.tesellia.cards.search('spaced').then(r => r[0].id)`);
  assert.deepEqual((await evaluate(`window.tesellia.cards.backlinks(${JSON.stringify(spacedCardId)})`)).map((c) => c.title), ['Zettelkasten']);
  // "@" can create a new card on the fly.
  await type('and @Brand new idea');
  await waitFor(`[...document.querySelectorAll('.mention-menu button')].some(b => b.textContent.includes('Create card “Brand new idea”'))`);
  await evaluate(`[...document.querySelectorAll('.mention-menu button')].find(b => b.textContent.includes('Create card')).dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))`);
  await waitFor(`[...document.querySelectorAll('.ProseMirror .card-link')].some(c => c.textContent === '@Brand new idea')`);
  await waitSaved();
  assert.equal((await evaluate(`window.tesellia.cards.search('brand new idea')`))[0].title, 'Brand new idea');
  await screenshot('16-card-links');
  // Clicking a link opens that card; its backlinks lead back.
  const chip = await evaluate(`(() => { const c = [...document.querySelectorAll('.ProseMirror .card-link')].find(c => c.textContent === '@Spaced repetition'); const r = c.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  await mouse('mousePressed', chip.x, chip.y);
  await mouse('mouseReleased', chip.x, chip.y);
  await waitFor(`document.querySelector('.title-input')?.value === 'Spaced repetition' && document.querySelector('.backlinks')?.textContent.includes('Zettelkasten')`);
  await clickText('.backlinks button', 'Zettelkasten');
  await waitFor(`document.querySelector('.title-input')?.value === 'Zettelkasten'`);

  // ---- M4: tag properties + table view ----
  await clickText('.rail-item', 'Tags');
  await waitFor(`!!document.querySelector('.tag-table')`);
  await evaluate(`[...document.querySelectorAll('.tag-table tbody tr')].find(r => r.textContent.includes('#learning')).querySelector('button.btn-default').click()`);
  await waitFor(`document.querySelector('.tag-table-title')?.textContent === '#learning'`);
  await clickText('.tag-table-view button', '+ Property');
  await type('Status');
  await setSelect('.add-prop select', 'select');
  await clickText('.add-prop button', 'Add');
  await waitFor(`[...document.querySelectorAll('.prop-table th')].some(th => th.textContent.startsWith('Status'))`);
  // Define options in the property editor.
  await click('.prop-table th .th-menu');
  await waitFor(`!!document.querySelector('.prop-editor')`);
  await clickText('.prop-editor button', '+ Option');
  await clickText('.prop-editor button', '+ Option');
  await evaluate(`(() => { const ins = document.querySelectorAll('.prop-editor .option-row input'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(ins[0], 'Learning'); ins[0].dispatchEvent(new Event('input', { bubbles: true })); set.call(ins[1], 'Mastered'); ins[1].dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await clickText('.prop-editor button', 'Save');
  await waitFor(`!document.querySelector('.prop-editor') && [...document.querySelectorAll('.prop-table td select option')].some(o => o.textContent === 'Mastered')`);
  await setSelect('.prop-table tbody td select', await evaluate(`[...document.querySelector('.prop-table tbody td select').options].find(o => o.textContent === 'Mastered').value`));
  // A number column, typed into a cell.
  await clickText('.tag-table-view button', '+ Property');
  await type('Hours');
  await setSelect('.add-prop select', 'number');
  await clickText('.add-prop button', 'Add');
  await waitFor(`[...document.querySelectorAll('.prop-table th')].some(th => th.textContent.startsWith('Hours'))`);
  await click('.prop-table tbody td input[type=number]');
  await type('12.5');
  await key('Enter');
  await sleep(300);
  const learningTag = await evaluate(`window.tesellia.tags.list().then(t => t.find(x => x.name === 'learning'))`);
  let tbl = await evaluate(`window.tesellia.props.table(${JSON.stringify(learningTag.id)})`);
  const vals = Object.fromEntries(tbl.rows[0].values.map((v) => [tbl.properties.find((p) => p.id === v.propertyId).name, JSON.parse(v.value)]));
  assert.equal(tbl.properties.find((p) => p.name === 'Status').options.find((o) => o.id === vals.Status).name, 'Mastered');
  assert.equal(vals.Hours, 12.5);
  await screenshot('17-tag-table');
  // The card editor shows the same properties.
  await click('.prop-table .title-cell button');
  await waitFor(`[...document.querySelectorAll('.card-prop-row')].some(r => r.textContent.includes('Hours')) && document.querySelector('.card-prop-row input[type=number]')?.value === '12.5'`);

  // ---- M4: mind map ----
  await click('button[title^="New card"]');
  await waitFor(`document.activeElement?.classList.contains('title-input')`);
  await type('Plan');
  await clickText('.view-toggle button', 'Mind map');
  await waitFor(`document.querySelector('.mindmap .mm-node.depth-0')?.textContent === 'Plan'`);
  pc = await centerOf('.mindmap .mm-node.depth-0');
  await mouse('mousePressed', pc.x, pc.y);
  await mouse('mouseReleased', pc.x, pc.y);
  await key('Tab');
  await waitFor(`document.activeElement?.classList.contains('mm-input')`);
  await type('Research');
  await key('Enter'); // commit + new sibling
  await waitFor(`document.activeElement?.classList.contains('mm-input') && document.querySelectorAll('.mm-node').length === 3`);
  await type('Write');
  await key('Tab'); // commit + child of "Write"
  await waitFor(`document.activeElement?.classList.contains('mm-input') && document.querySelectorAll('.mm-node').length === 4`);
  await type('Outline');
  await key('Escape');
  await waitFor(`document.querySelectorAll('.mm-node').length === 3`); // Escape cancels the new node
  await sleep(100);
  await waitSaved();
  let plan = await evaluate(`window.tesellia.cards.search('plan').then(r => window.tesellia.cards.get(r.find(c => c.title === 'Plan').id))`);
  let planDoc = JSON.parse(plan.content);
  const items = planDoc.content[0].content.map((li) => li.content[0].content?.[0]?.text);
  assert.deepEqual(items, ['Research', 'Write']);
  await screenshot('18-mindmap-editor');
  // Add a grandchild with F2-free flow: select "Write", Tab, type, Enter commits.
  const writeNode = await evaluate(`(() => { const n = [...document.querySelectorAll('.mm-node')].find(x => x.textContent === 'Write'); const r = n.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  await mouse('mousePressed', writeNode.x, writeNode.y);
  await mouse('mouseReleased', writeNode.x, writeNode.y);
  await key('Tab');
  await type('Outline');
  await evaluate(`document.querySelector('.mm-input').blur()`);
  await waitFor(`document.querySelectorAll('.mm-node').length === 4`);
  await waitSaved();
  plan = await evaluate(`window.tesellia.cards.get(${JSON.stringify(plan.id)})`);
  planDoc = JSON.parse(plan.content);
  assert.equal(planDoc.content[0].content[1].content[1].content[0].content[0].content[0].text, 'Outline', 'nested list item');
  assert.match(plan.plainText, /Research\nWrite\nOutline/);
  // Back to text: the editor shows the list.
  await clickText('.view-toggle button', 'Text');
  await waitFor(`document.querySelector('.ProseMirror')?.textContent.includes('Outline')`);

  // ---- M4: command palette ----
  await evaluate(`document.activeElement?.blur()`);
  await keyMod('p', 'KeyP', 80, 2);
  await waitFor(`!!document.querySelector('.command-palette')`);
  await type('thesis');
  await waitFor(`document.querySelector('.palette-list button.active')?.textContent.includes('Thesis')`);
  await key('Enter');
  await waitFor(`!!document.querySelector('.board') && document.querySelector('.breadcrumb')?.textContent.includes('Thesis')`);
  // The mind map card on the board: drop it and show it as a mind map.
  await evaluate(`(() => { const dt = new DataTransfer(); dt.setData('application/x-tesellia-card', ${JSON.stringify(plan.id)}); const r = document.querySelector('.board').getBoundingClientRect(); document.querySelector('.board').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true, clientX: r.x + 120, clientY: r.y + r.height - 150 })); })()`);
  await waitFor(`[...document.querySelectorAll('.el-card-title')].some(t => t.textContent === 'Plan')`);
  await clickText('.selection-bar button', 'Mind map');
  await waitFor(`[...document.querySelectorAll('.el-card.as-mindmap .mm-node')].length === 4`);
  await clickText('.zoom-bar button', 'Fit');
  await screenshot('19-board-mindmap');
  await evaluate(`document.querySelector('.board').focus()`);
  await keyMod('p', 'KeyP', 80, 2);
  await waitFor(`!!document.querySelector('.command-palette')`);
  await type('#learn');
  await waitFor(`document.querySelector('.palette-list button.active')?.textContent.includes('#learning')`);
  await key('Enter');
  await waitFor(`document.querySelector('.tag-table-title')?.textContent === '#learning'`);
  await keyMod('p', 'KeyP', 80, 2);
  await type('new card');
  await waitFor(`document.querySelector('.palette-list button.active')?.textContent.includes('New card')`);
  await key('Enter');
  await waitFor(`document.activeElement?.classList.contains('title-input') && document.querySelector('.title-input').value === ''`);

  // ---- Freehand drawing on a whiteboard ----
  await clickText('.rail-item', 'Whiteboards');
  if (await evaluate(`!!document.querySelector('.board')`)) await clickText('.rail-item', 'Whiteboards');
  await clickText('button', '+ New whiteboard');
  await waitFor(`!!document.querySelector('.board .board-empty')`);
  const sketchBox = await evaluate(`(() => { const r = document.querySelector('.board').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);
  const sketchData = () => evaluate(`window.tesellia.boards.list().then(l => window.tesellia.boards.get(l[0].id))`);
  await evaluate(`document.querySelector('.board').focus()`);
  await keyMod('p', 'KeyP', 80, 0);
  await waitFor(`!!document.querySelector('.board-draw-layer') && document.querySelector('.board-toolbar button.active')?.textContent.includes('Draw')`);
  // An "L": a horizontal stroke then a vertical one (the inside of the L stays empty).
  const L = { x: sketchBox.x + 300, y: sketchBox.y + 200 };
  await dragMouse({ x: L.x, y: L.y }, { x: L.x + 240, y: L.y }, 10);
  await sleep(300); // see the PDF ink test
  const gapStart = Date.now();
  await dragMouse({ x: L.x, y: L.y }, { x: L.x, y: L.y + 180 }, 10);
  const gap = Date.now() - gapStart;
  await waitFor(`document.querySelectorAll('.board-ink-draft polyline').length === 2`);
  await sleep(2600); // grouping pause + save
  let sk = await sketchData();
  const inks = sk.elements.filter((e) => e.kind === 'ink');
  assert.equal(inks.reduce((n, e) => n + JSON.parse(e.text).strokes.length, 0), 2, 'both strokes saved');
  if (gap < 1500) assert.equal(inks.length, 1, 'strokes grouped into one drawing');
  const drawing = inks[0];
  const boardInk = JSON.parse(drawing.text);
  assert.equal(boardInk.width, 2);
  assert.ok(Math.abs(drawing.w - drawing.h * (240 / 180)) < 25, `box fits the strokes (${drawing.w}x${drawing.h})`);
  assert.equal(drawing.color, undefined, 'default ink color');
  await waitFor(`document.querySelectorAll('.el-ink .ink-stroke').length >= 2`);
  await key('Escape');
  await waitFor(`!document.querySelector('.board-draw-layer')`);

  // Clicking empty space inside the drawing's box selects nothing; clicking a stroke selects it.
  await mouse('mousePressed', L.x + 150, L.y + 120);
  await mouse('mouseReleased', L.x + 150, L.y + 120);
  await sleep(150);
  assert.equal(await evaluate(`!!document.querySelector('.selection-bar')`), false, 'empty inside of the L is click-through');
  await mouse('mousePressed', L.x + 120, L.y);
  await mouse('mouseReleased', L.x + 120, L.y);
  await waitFor(`document.querySelector('.selection-bar')?.textContent.startsWith('1 selected')`);
  // Recolor, resize in proportion, undo.
  await evaluate(`[...document.querySelectorAll('.selection-bar .swatch')].find(b => b.title === '#0090ff').click()`);
  await sleep(200);
  sk = await sketchData();
  assert.equal(sk.elements.find((e) => e.id === drawing.id).color, '#0090ff');
  const inkSel = `[data-element-id="${drawing.id}"]`;
  await clickText('.zoom-bar button', '# Snap'); // free resize for an exact ratio check
  const rh = await centerOf(`${inkSel} > .el-resize`);
  await dragMouse(rh, { x: rh.x + 120, y: rh.y + 10 }, 6);
  sk = await sketchData();
  const resized = sk.elements.find((e) => e.id === drawing.id);
  assert.ok(resized.w > drawing.w + 60, 'wider');
  assert.ok(Math.abs(resized.w / resized.h - drawing.w / drawing.h) < 0.02, 'aspect ratio kept');
  await evaluate(`document.querySelector('.board').focus()`);
  await undoKey();
  sk = await sketchData();
  assert.equal(sk.elements.find((e) => e.id === drawing.id).w, drawing.w, 'resize undone');
  // Delete, then undo brings the drawing back with its strokes.
  await mouse('mousePressed', L.x, L.y + 90);
  await mouse('mouseReleased', L.x, L.y + 90);
  await waitFor(`document.querySelector('.selection-bar')?.textContent.startsWith('1 selected')`);
  await key('Delete');
  await waitFor(`!document.querySelector(${JSON.stringify(inkSel)})`);
  await undoKey();
  await waitFor(`document.querySelectorAll(${JSON.stringify(inkSel + ' .ink-stroke')}).length === 2`);
  await screenshot('20-board-drawing');
  await clickText('.zoom-bar button', '# Snap');

  // ---- Web: web cards, archive, isolation, browser tabs ----
  const guestEval = (sel, code, gesture = false) =>
    evaluate(`document.querySelector(${JSON.stringify(sel)}).executeJavaScript(${JSON.stringify(code)}, ${gesture})`);
  await clickText('.rail-item', 'Whiteboards');
  await clickText('.board-tile', 'Thesis').catch(async () => {
    await clickText('.rail-item', 'Whiteboards');
    await clickText('.board-tile', 'Thesis');
  });
  await waitFor(`!!document.querySelector('.board') && document.querySelector('.breadcrumb').textContent.includes('Thesis')`);
  // Paste a URL → web card with metadata fetched by the main process (image + favicon stored in the vault).
  await evaluate(`(() => { const dt = new DataTransfer(); dt.setData('text/plain', ${JSON.stringify(WEB + '/page.html')}); document.querySelector('.board').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); })()`);
  await waitFor(`[...document.querySelectorAll('.el-card-title')].some(t => t.textContent.includes('All about llamas'))`);
  const webCardId = await evaluate(`window.tesellia.cards.findByUrl(${JSON.stringify(WEB + '/page.html')})`);
  let wcard = await evaluate(`window.tesellia.cards.get(${JSON.stringify(webCardId)})`);
  assert.equal(wcard.kind, 'web');
  let wmeta = JSON.parse(wcard.webMeta);
  assert.equal(wmeta.site, 'Llama Weekly');
  assert.match(wmeta.description, /camelids/);
  assert.ok(wmeta.imageFileId && wmeta.faviconFileId, 'preview image and favicon downloaded');
  await waitFor(`[...document.querySelectorAll('.el-web-site')].some(s => s.textContent.includes('Llama Weekly'))`);
  // A screenshot of the page is taken in the background and replaces the link preview on the board.
  await waitFor(`[...document.querySelectorAll('.el-web-shot img')].some(i => i.naturalWidth >= 600)`);

  assert.ok(JSON.parse((await evaluate(`window.tesellia.cards.findByUrl(${JSON.stringify(WEB + '/page.html')}).then(id => window.tesellia.cards.get(id))`)).webMeta).screenshotFileId, 'screenshot stored');
  // Live mode: the interactive page inside the card, on the zoomed board.
  {
    const id = await evaluate(`window.tesellia.cards.findByUrl(${JSON.stringify(WEB + '/page.html')})`);
    const el = (await boardData()).elements.find((e) => e.cardId === id);
    const t = await evaluate(`(() => { const r = document.querySelector('[data-element-id="${el.id}"] .el-card-title').getBoundingClientRect(); return { x: r.x + 12, y: r.y + r.height / 2 }; })()`);
    await mouse('mousePressed', t.x, t.y);
    await mouse('mouseReleased', t.x, t.y);
    await clickText('.selection-bar button', 'Live page');
    const liveWv = `[data-element-id="${el.id}"] webview`;
    await waitFor(`(() => { try { return document.querySelector(${JSON.stringify(liveWv)}).getTitle() === 'Llama page'; } catch { return false; } })()`);
    const sized = (await boardData()).elements.find((e) => e.id === el.id);
    assert.ok(sized.w >= 560 && sized.h >= 600, 'live card gets room for the page');
    await screenshot('23-board-live-web');
    await clickText('.selection-bar button', 'Preview');
    await waitFor(`!document.querySelector(${JSON.stringify(liveWv)}) && !!document.querySelector('[data-element-id="${el.id}"] .el-web-shot img')`);
  }
  // Pasting the same URL again doesn't create a duplicate card.
  await evaluate(`(() => { const dt = new DataTransfer(); dt.setData('text/plain', ${JSON.stringify(WEB + '/page.html')}); document.querySelector('.board').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); })()`);
  await waitFor(`document.querySelector('.board-error')?.textContent.includes('already on this board')`);
  assert.equal((await evaluate(`window.tesellia.cards.list({ kind: 'web' })`)).length, 1);

  // Open it: the live page loads in an isolated webview next to the notes.
  const webEl = (await boardData()).elements.find((e) => e.cardId === webCardId);
  pc = await evaluate(`(() => { const r = document.querySelector('[data-element-id="${webEl.id}"] .el-card-title').getBoundingClientRect(); return { x: r.x + 12, y: r.y + r.height / 2 }; })()`);
  await dblclick(pc.x, pc.y);
  await waitFor(`!!document.querySelector('.web-card-view webview')`);
  const wv = '.web-card-view webview';
  await waitFor(`(() => { try { return document.querySelector('.web-card-view webview').getTitle() === 'Llama page'; } catch { return false; } })()`);
  // Isolation: the page can't read vault files, and has no Node.
  const probe = await guestEval(wv, `(async () => {
    const tryFetch = async (u) => { try { await fetch(u); return 'read'; } catch { return 'blocked'; } };
    return [await tryFetch('tesellia-file://f/${wmeta.imageFileId}'), typeof require, typeof process];
  })()`);
  assert.deepEqual(probe, ['blocked', 'undefined', 'undefined'], 'web pages are sandboxed away from the vault');
  // Archive the page, then view the archived copy.
  await clickText('.web-card-view button', 'Archive page');
  await waitFor(`[...document.querySelectorAll('.web-card-view .view-toggle button')].some(b => b.textContent === 'Archived')`);
  wcard = await evaluate(`window.tesellia.cards.get(${JSON.stringify(webCardId)})`);
  wmeta = JSON.parse(wcard.webMeta);
  assert.ok(wmeta.archiveFileId, 'archive stored');
  assert.equal((await evaluate(`window.tesellia.files.info(${JSON.stringify(wmeta.archiveFileId)})`)).mime, 'multipart/related');
  await clickText('.web-card-view .view-toggle button', 'Archived');
  await waitFor(`(() => { try { const v = document.querySelector('.web-card-view webview'); return v.getURL().startsWith('file://') && v.getURL().endsWith('.mhtml'); } catch { return false; } })()`);
  await waitFor(`(() => { try { return document.querySelector('.web-card-view webview').getTitle() === 'Llama page'; } catch { return false; } })()`);
  // Archived (MHTML) pages render with scripts disabled — nothing can run in them, not even this test.
  assert.equal(await guestEval(wv, '1').then(() => 'ran', () => 'blocked'), 'blocked', 'scripts are disabled in archived pages');
  await screenshot('21-web-card');
  await click('.panel-close');

  // Browser view: address bar, save page (with its text), popups open as tabs.
  await clickText('.rail-item', 'Web');
  await waitFor(`[...document.querySelectorAll('.start-list li')].some(l => l.textContent.includes('All about llamas'))`);
  await click('.tab-view:not([style]) .address-bar');
  await type(`${WEB}/other.html`);
  await key('Enter');
  const tabWv = '.tab-view:not([style]) webview';
  await waitFor(`(() => { try { return document.querySelector(${JSON.stringify(tabWv)}).getTitle() === 'Alpaca notes'; } catch { return false; } })()`);
  await waitFor(`document.querySelector('.web-tab.active')?.textContent.includes('Alpaca notes')`);
  await clickText('.tab-view:not([style]) .web-toolbar button', 'Save as card');
  await waitFor(`[...document.querySelectorAll('.tab-view:not([style]) .web-toolbar button')].some(b => b.textContent === 'Saved ✓')`);
  const hit = await evaluate(`window.tesellia.cards.search('zygocactus')`);
  assert.equal(hit.length, 1, 'page text is searchable');
  assert.equal(hit[0].title, 'Alpaca notes');
  assert.equal(hit[0].kind, 'web');
  // A target=_blank link opens a new in-app tab.
  await guestEval(tabWv, "document.getElementById('pop').click()", true);
  await waitFor(`document.querySelectorAll('.web-tab').length === 2`);
  await waitFor(`document.querySelector('.web-tab.active')?.textContent.includes('Llama')`);
  await screenshot('22-browser');
  // Library: web filter + badge.
  await clickText('.rail-item', 'Card Library');
  await evaluate(`(() => { const s = document.querySelector('.library-filters select'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, 'web'); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await waitFor(`document.querySelectorAll('.card-row').length === 2 && [...document.querySelectorAll('.card-row .kind-badge')].every(b => b.textContent === 'WWW')`);
  await evaluate(`(() => { const s = document.querySelector('.library-filters select'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, ''); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);

  // ---- Editor: tables, code, formulas, toggles, callouts, find & replace, link titles ----
  await clickText('.rail-item', 'Card Library');
  const newNote = async (title) => {
    await click('button[title^="New card"]');
    await waitFor(`document.activeElement?.classList.contains('title-input')`);
    await type(title);
    await key('Enter');
    await waitFor(`document.activeElement?.classList.contains('ProseMirror')`);
  };
  const noteDoc = (title) =>
    evaluate(
      `window.tesellia.cards.list().then(l => window.tesellia.cards.get(l.find(c => c.title === ${JSON.stringify(title)}).id)).then(c => JSON.parse(c.content || '{"content":[]}'))`,
    );
  const slash = async (q) => {
    await type('/' + q);
    await waitFor(`document.querySelectorAll('.slash-menu button').length >= 1`);
    await key('Enter');
  };

  // Table: insert, add a column, type in a cell.
  await newNote('T table');
  await slash('table');
  await waitFor(`document.querySelectorAll('.ProseMirror table tr').length === 3 && !!document.querySelector('.table-toolbar')`);
  await type('Name');
  await clickText('.table-toolbar button', '+ col →');
  await waitFor(`document.querySelector('.ProseMirror table tr').children.length === 4`);
  await waitSaved();
  let nd = await noteDoc('T table');
  const table = nd.content.find((n) => n.type === 'table');
  assert.ok(table, 'table saved');
  assert.equal(table.content.length, 3);
  assert.equal(table.content[0].content.length, 4);
  assert.equal(table.content[0].content[0].type, 'tableHeader');
  assert.match(JSON.stringify(table), /"Name"/);
  await screenshot('24-editor-table');

  // Code block with a language → highlighted; then find & replace in it.
  await newNote('T code');
  await slash('code');
  await waitFor(`!!document.querySelector('.ProseMirror .code-block select')`);
  await evaluate(`(() => { const s = document.querySelector('.ProseMirror .code-block select'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, 'javascript'); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await evaluate(`document.querySelector('.ProseMirror').focus()`);
  await type('const answer = 42; const other = answer;');
  await waitFor(`!!document.querySelector('.ProseMirror .code-block .hljs-keyword')`);
  await waitSaved();
  nd = await noteDoc('T code');
  assert.equal(nd.content[0].type, 'codeBlock');
  assert.equal(nd.content[0].attrs.language, 'javascript');
  assert.equal(nd.content[0].content[0].text, 'const answer = 42; const other = answer;');
  await keyMod('f', 'KeyF', 70, 2);
  await waitFor(`!!document.activeElement?.closest('.search-bar')`);
  await type('const');
  await waitFor(`document.querySelector('.search-count')?.textContent === '1/2' && document.querySelectorAll('.ProseMirror .search-hit').length === 2`);
  await evaluate(`(() => { const r = document.querySelectorAll('.search-bar input:not([type=checkbox])')[1]; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(r, 'let'); r.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await clickText('.search-bar button', 'All');
  await waitFor(`document.querySelector('.ProseMirror .code-block code').textContent === 'let answer = 42; let other = answer;'`);
  await waitSaved();
  assert.equal((await noteDoc('T code')).content[0].content[0].text, 'let answer = 42; let other = answer;');
  await clickText('.search-bar button', '×');

  // Formulas: a block (typed in the formula editor) and an inline one.
  await newNote('T math');
  await slash('formula');
  await waitFor(`!!document.querySelector('.math-editor textarea')`);
  await type('E = mc^2');
  await waitFor(`!!document.querySelector('.math-preview .katex')`);
  await clickText('.math-editor button', 'Save');
  await waitFor(`!document.querySelector('.math-editor') && !!document.querySelector('.ProseMirror [data-type=block-math] .katex')`);
  await waitSaved();
  // (clicking a formula opens its editor, so the inline formula goes in its own note)
  await newNote('T inline math');
  await type('Pythagoras: ');
  await slash('inline');
  await waitFor(`!!document.querySelector('.math-editor textarea')`);
  await evaluate(`document.querySelector('.math-editor textarea').select()`);
  await type('a^2+b^2=c^2');
  await key('Enter');
  await waitFor(`!document.querySelector('.math-editor') && !!document.querySelector('.ProseMirror [data-type=inline-math] .katex')`);
  await waitSaved();
  assert.equal((await evaluate(`window.tesellia.cards.search('mc')`)).filter((c) => c.title === 'T math').length, 1, 'formulas are searchable');
  assert.match(JSON.stringify(await noteDoc('T math')), /"type":"blockMath","attrs":\{"latex":"E = mc\^2"\}/);
  assert.match(JSON.stringify(await noteDoc('T inline math')), /"type":"inlineMath","attrs":\{"latex":"a\^2\+b\^2=c\^2"\}/);
  await screenshot('25-editor-math');

  // Toggle and callout (one card each keeps the cursor handling simple).
  await newNote('T toggle');
  await slash('toggle');
  await waitFor(`!!document.querySelector('.ProseMirror .details summary')`);
  await type('More details');
  await waitSaved();
  nd = await noteDoc('T toggle');
  assert.ok(nd.content.some((n) => n.type === 'details' && JSON.stringify(n).includes('More details')), 'toggle saved');
  await newNote('T callout');
  await slash('callout');
  await waitFor(`!!document.querySelector('.ProseMirror .callout')`);
  await type('Heads up');
  await evaluate(`document.querySelector('.ProseMirror .callout-icon').click()`);
  await waitFor(`document.querySelector('.ProseMirror .callout')?.dataset.callout === 'tip'`);
  await waitSaved();
  nd = await noteDoc('T callout');
  assert.ok(nd.content.some((n) => n.type === 'callout' && n.attrs.kind === 'tip' && JSON.stringify(n).includes('Heads up')), 'callout saved');
  await screenshot('26-editor-callout');

  // Formulas and code render on whiteboard cards too.
  await clickText('.rail-item', 'Whiteboards');
  if (!(await evaluate(`!!document.querySelector('.board-tile')`))) await clickText('.rail-item', 'Whiteboards');
  await clickText('.board-tile', 'Thesis');
  await waitFor(`!!document.querySelector('.board')`);
  for (const t of ['T math', 'T code']) {
    const id = (await evaluate(`window.tesellia.cards.list()`)).find((c) => c.title === t).id;
    await evaluate(
      `(() => { const dt = new DataTransfer(); dt.setData('application/x-tesellia-card', ${JSON.stringify(id)}); const r = document.querySelector('.board').getBoundingClientRect(); document.querySelector('.board').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true, clientX: r.x + 200, clientY: r.y + 200 })); })()`,
    );
    await sleep(300);
  }
  await waitFor(`!!document.querySelector('.el-card-body .katex') && !!document.querySelector('.el-card-body .hljs-keyword')`);

  // @-link chips pick up renamed cards' titles when the note opens.
  const srsId = await evaluate(`window.tesellia.cards.list().then(l => l.find(c => c.title === 'Spaced repetition').id)`);
  await evaluate(`window.tesellia.cards.update(${JSON.stringify(srsId)}, { title: 'Spaced repetition (SRS)' })`);
  await clickText('.rail-item', 'Card Library');
  await clickText('.card-row .card-title', 'Zettelkasten');
  await waitFor(`[...document.querySelectorAll('.ProseMirror .card-link')].some(c => c.textContent === '@Spaced repetition (SRS)')`);
  await waitSaved();
  assert.match(JSON.stringify(await noteDoc('Zettelkasten')), /"title":"Spaced repetition \(SRS\)"/);

  // ---- Tag views: filters, kanban board, calendar ----
  {
    const openLearningTable = async () => {
      await clickText('.rail-item', 'Tags');
      await waitFor(`!!document.querySelector('.tag-table')`);
      await evaluate(`[...document.querySelectorAll('.tag-table tbody tr')].find(r => r.textContent.includes('#learning')).querySelector('button.btn-default').click()`);
      await waitFor(`document.querySelector('.tag-table-title')?.textContent === '#learning'`);
    };
    const dropRow = (cardId, targetSel) =>
      evaluate(`(() => { const dt = new DataTransfer(); dt.setData('application/x-tesellia-row', ${JSON.stringify(cardId)}); const t = document.querySelector(${JSON.stringify(targetSel)}); t.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true })); t.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })); })()`);
    const learning = await evaluate(`window.tesellia.tags.list().then(t => t.find(x => x.name === 'learning'))`);
    const valueOf = async (cardId, propName) => {
      const tbl = await evaluate(`window.tesellia.props.table(${JSON.stringify(learning.id)})`);
      const prop = tbl.properties.find((p) => p.name === propName);
      const row = tbl.rows.find((r) => r.cardId === cardId);
      const v = row?.values.find((x) => x.propertyId === prop.id)?.value;
      return { prop, value: v === undefined ? undefined : JSON.parse(v) };
    };

    await openLearningTable();
    // A date property for the calendar.
    await clickText('.tag-table-view button', '+ Property');
    await type('Due');
    await evaluate(`(() => { const s = document.querySelector('.add-prop select'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, 'date'); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await clickText('.add-prop button', 'Add');
    await waitFor(`[...document.querySelectorAll('.prop-table th')].some(th => th.textContent.startsWith('Due'))`);

    // Board: one column per Status option plus "No Status".
    await clickText('.tag-table-view .view-toggle button', 'Board');
    await waitFor(`[...document.querySelectorAll('.kanban-head')].map(h => h.firstChild.textContent).join('|') === 'No Status|Learning|Mastered'`);
    await waitFor(`!!document.querySelector('.kanban-col[data-column]:last-child .view-tile')`); // "Whiteboards" is Mastered
    // "+ New" in the Learning column makes a card already in that column.
    await evaluate(`[...document.querySelectorAll('.kanban-col')].find(c => c.querySelector('.kanban-head').textContent.startsWith('Learning')).querySelector('.kanban-new').click()`);
    await waitFor(`document.activeElement?.classList.contains('title-input')`);
    await type('Kanban task');
    await waitSaved();
    const taskId = await evaluate(`window.tesellia.cards.list().then(l => l.find(c => c.title === 'Kanban task').id)`);
    const status = await valueOf(taskId, 'Status');
    assert.equal(status.prop.options.find((o) => o.id === status.value)?.name, 'Learning');
    await openLearningTable();
    await waitFor(`!!document.querySelector('.kanban')`); // the chosen view is remembered
    const learningCol = `.kanban-col[data-column="${status.prop.options.find((o) => o.name === 'Learning').id}"]`;
    await waitFor(`[...document.querySelectorAll(${JSON.stringify(learningCol + ' .view-tile')})].some(t => t.textContent.startsWith('Kanban task'))`);
    // Dragging to "No Status" clears the value.
    await dropRow(taskId, '.kanban-col[data-column=""]');
    await waitFor(`[...document.querySelectorAll('.kanban-col[data-column=""] .view-tile')].some(t => t.textContent.startsWith('Kanban task'))`);
    assert.equal((await valueOf(taskId, 'Status')).value, undefined);
    await screenshot('28-tag-board');

    // Filter: Status is Mastered → only that card.
    await clickText('.filter-bar button', '+ Filter');
    await waitFor(`document.querySelectorAll('.filter-chip').length === 1`);
    await evaluate(`(() => { const s = document.querySelectorAll('.filter-chip select')[2]; const opt = [...s.options].find(o => o.textContent === 'Mastered'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, opt.value); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await waitFor(`document.querySelectorAll('.kanban .view-tile').length === 1 && document.querySelector('.kanban .view-tile').textContent.startsWith('Whiteboards')`);
    await clickText('.filter-chip button', '×');
    await waitFor(`document.querySelectorAll('.kanban .view-tile').length >= 2`);

    // Calendar: undated cards on the side; dropping on a day sets the date.
    await clickText('.tag-table-view .view-toggle button', 'Calendar');
    await waitFor(`!!document.querySelector('.month-grid') && [...document.querySelectorAll('.calendar-undated .view-tile')].some(t => t.textContent.startsWith('Kanban task'))`);
    const todayIso = await evaluate(`(() => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); })()`);
    await dropRow(taskId, `.month-cell[data-date="${todayIso}"]`);
    await waitFor(`[...document.querySelectorAll('.month-cell[data-date="${todayIso}"] .view-tile')].some(t => t.textContent.startsWith('Kanban task'))`);
    assert.equal((await valueOf(taskId, 'Due')).value, todayIso);
    await screenshot('29-tag-calendar');
    // Back to "no date".
    await dropRow(taskId, '.calendar-undated');
    await waitFor(`[...document.querySelectorAll('.calendar-undated .view-tile')].some(t => t.textContent.startsWith('Kanban task'))`);
    assert.equal((await valueOf(taskId, 'Due')).value, undefined);
    await clickText('.tag-table-view .view-toggle button', 'Table');
  }

  // ---- Relations, library property filters, the command-line tool ----
  {
    const { execFileSync } = await import('node:child_process');
    const { existsSync: exists, readFileSync } = await import('node:fs');
    const learning = await evaluate(`window.tesellia.tags.list().then(t => t.find(x => x.name === 'learning'))`);
    const vaultInfo = await evaluate(`window.tesellia.vault.current()`);
    const cliEnv = { ...process.env, TESELLIA_USER_DATA: join(work, 'profile') };
    const cli = (...args) => execFileSync(process.execPath, [join(process.cwd(), 'cli', 'dist', 'tesellia.mjs'), ...args], { env: cliEnv, encoding: 'utf8' });

    // A relation property on #learning, filled from the table with the card picker.
    await clickText('.rail-item', 'Tags');
    await waitFor(`!!document.querySelector('.tag-table')`);
    await evaluate(`[...document.querySelectorAll('.tag-table tbody tr')].find(r => r.textContent.includes('#learning')).querySelector('button.btn-default').click()`);
    await waitFor(`document.querySelector('.tag-table-title')?.textContent === '#learning'`);
    await clickText('.tag-table-view .view-toggle button', 'Table');
    await clickText('.tag-table-view button', '+ Property');
    await type('Related');
    await setSelect('.add-prop select', 'relation');
    await clickText('.add-prop button', 'Add');
    await waitFor(`[...document.querySelectorAll('.prop-table th')].some(th => th.textContent.startsWith('Related'))`);
    const col = await evaluate(`[...document.querySelectorAll('.prop-table thead th')].findIndex(th => th.textContent.startsWith('Related'))`);
    const cellSel = `.prop-table tbody tr:nth-child(${(await evaluate(`[...document.querySelectorAll('.prop-table tbody tr')].findIndex(r => r.textContent.includes('Whiteboards'))`)) + 1}) td:nth-child(${col + 1})`;
    await click(`${cellSel} .relation-add`);
    await waitFor(`!!document.querySelector('.relation-picker input')`);
    await type('Zettel');
    await waitFor(`[...document.querySelectorAll('.relation-result')].some(b => b.textContent === 'Zettelkasten')`);
    await clickText('.relation-result', 'Zettelkasten');
    await waitFor(`document.querySelector(${JSON.stringify(cellSel + ' .relation-chip')})?.textContent.startsWith('Zettelkasten')`);
    const zetId = await evaluate(`window.tesellia.cards.list().then(l => l.find(c => c.title === 'Zettelkasten').id)`);
    const refs = await evaluate(`window.tesellia.props.refs(${JSON.stringify(zetId)})`);
    assert.equal(refs.length, 1);
    assert.equal(refs[0].title, 'Whiteboards');
    await screenshot('30-relation-table');

    // The related card lists it under "Linked from"; clicking the chip opens the card.
    await click(`${cellSel} .relation-chip .link`);
    await waitFor(`document.querySelector('.title-input')?.value === 'Zettelkasten'`);
    await waitFor(`document.querySelector('.relation-refs')?.textContent.includes('Whiteboards')`);
    await screenshot('31-linked-from');

    // Card Library: pick a tag, then filter by one of its properties.
    await clickText('.rail-item', 'Card Library');
    await waitFor(`!!document.querySelector('.library-tag-select')`);
    await setSelect('.library-tag-select', learning.id);
    await waitFor(`!!document.querySelector('.library-filters .tag-chip') && !!document.querySelector('.filter-bar')`);
    const all = await evaluate(`document.querySelectorAll('.card-row').length`);
    assert.ok(all >= 2);
    await clickText('.filter-bar button', '+ Filter');
    await evaluate(`(() => { const s = document.querySelectorAll('.filter-chip select')[2]; const opt = [...s.options].find(o => o.textContent === 'Mastered'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, opt.value); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await waitFor(`document.querySelectorAll('.card-row').length === 1 && document.querySelector('.card-row .card-title').textContent.includes('Whiteboards')`);
    await waitFor(`document.querySelector('.library-count').textContent.includes('of ${all}')`);
    await screenshot('32-library-prop-filter');
    await clickText('.filter-chip button', '×');
    await waitFor(`document.querySelectorAll('.card-row').length === ${all}`);
    await click('.library-filters .tag-chip button');

    // The command-line tool writes to the open vault; the app refreshes by itself.
    assert.match(cli('vaults'), new RegExp(vaultInfo.name));
    cli('--vault', vaultInfo.path, 'cards', 'create', '--title', 'From the terminal', '--tag', 'learning', 'Made with **tesellia**.');
    await waitFor(`[...document.querySelectorAll('.card-row .card-title')].some(t => t.textContent.includes('From the terminal'))`);
    await clickText('.card-row .card-title', 'From the terminal');
    await waitFor(`document.querySelector('.title-input')?.value === 'From the terminal'`);
    await waitFor(`document.querySelector('.ProseMirror strong')?.textContent === 'tesellia'`);
    cli('cards', 'append', 'From the terminal', 'Appended *later*.');
    await waitFor(`[...document.querySelectorAll('.ProseMirror p')].some(p => p.textContent === 'Appended later.')`, 'open card reloads after a CLI write');
    cli('props', 'set', 'From the terminal', 'learning.Related', 'Zettelkasten');
    await waitFor(`[...document.querySelectorAll('.card-props .relation-chip')].some(c => c.textContent.startsWith('Zettelkasten'))`);
    assert.match(cli('tags', 'table', 'learning', '--format', 'csv'), /From the terminal,.*Zettelkasten/);

    // Installing the command from the Vault page.
    await clickText('.rail-item', 'Vault');
    await clickText('.cli-section button', 'Install the tesellia command');
    await waitFor(`document.querySelector('.cli-section')?.textContent.includes('Installed at')`);
    const launcher = join(work, 'clibin', 'tesellia');
    assert.ok(exists(launcher));
    assert.match(readFileSync(launcher, 'utf8'), /^#!\/bin\/sh\n[\s\S]*exec '.*bin\/tesellia' "\$@"/);
    assert.match(execFileSync(launcher, ['--version'], { env: cliEnv, encoding: 'utf8' }), /^\d+\.\d+\.\d+/);
    await screenshot('33-cli-install');
    await clickText('.cli-section button', 'Uninstall');
    await waitFor(`!!document.querySelector('.cli-section button') && document.querySelector('.cli-section button').textContent.startsWith('Install')`);
    assert.ok(!exists(launcher));
  }

  // ---- Editor: embeds, captions, colors · Whiteboards: guides, align, minimap, presentation ----
  {
    const { execFileSync } = await import('node:child_process');
    const cliEnv = { ...process.env, TESELLIA_USER_DATA: join(work, 'profile') };
    const cli = (...args) => execFileSync(process.execPath, [join(process.cwd(), 'cli', 'dist', 'tesellia.mjs'), ...args], { env: cliEnv, encoding: 'utf8' });
    const docOf = (title) =>
      evaluate(`window.tesellia.cards.list().then(l => window.tesellia.cards.get(l.find(c => c.title === ${JSON.stringify(title)}).id)).then(c => JSON.parse(c.content || '{"content":[]}'))`);
    const slashPick = async (q, down = 0) => {
      await waitFor(`document.activeElement?.classList.contains('ProseMirror')`);
      await type('/' + q);
      await waitFor(`document.querySelectorAll('.slash-menu button').length >= 1`);
      for (let i = 0; i < down; i++) await key('ArrowDown');
      await key('Enter');
    };

    await clickText('.rail-item', 'Card Library');
    await click('button[title^="New card"]');
    await waitFor(`document.activeElement?.classList.contains('title-input')`);
    await type('E embeds');
    await key('Enter');
    await waitFor(`document.activeElement?.classList.contains('ProseMirror')`);
    await type('Intro line');
    await key('Enter');

    // Embed a card: live preview of its content; it counts as a link.
    await slashPick('embed');
    await waitFor(`!!document.querySelector('.embed-picker input')`);
    await type('Zettel');
    await waitFor(`[...document.querySelectorAll('.embed-picker .card-title')].some(t => t.textContent === 'Zettelkasten')`);
    await key('Enter');
    await waitFor(`document.querySelector('.ProseMirror .embed-card .embed-body')?.textContent.includes('Atomic notes')`);
    // Embed a whiteboard: a schematic of its elements.
    await slashPick('embed', 1);
    await waitFor(`!!document.querySelector('.embed-picker input')`);
    await type('Thesis');
    await waitFor(`[...document.querySelectorAll('.embed-picker .card-title')].some(t => t.textContent === 'Thesis')`);
    await key('Enter');
    await waitFor(`document.querySelectorAll('.ProseMirror .embed-whiteboard .board-mini rect.mini-el').length >= 4`);
    await waitSaved();
    let doc = await docOf('E embeds');
    assert.deepEqual(doc.content.filter((n) => n.type === 'embed').map((n) => [n.attrs.kind, n.attrs.title]), [['card', 'Zettelkasten'], ['whiteboard', 'Thesis']]);
    const zetId = await evaluate(`window.tesellia.cards.list().then(l => l.find(c => c.title === 'Zettelkasten').id)`);
    assert.ok((await evaluate(`window.tesellia.cards.backlinks(${JSON.stringify(zetId)})`)).some((c) => c.title === 'E embeds'), 'an embed is a backlink');
    // The embedded card's preview follows its edits.
    await evaluate(`window.tesellia.cards.get(${JSON.stringify(zetId)}).then(c => window.tesellia.cards.update(c.id, { content: c.content.replace('Atomic notes', 'Atomic notes (edited)'), plainText: c.plainText.replace('Atomic notes', 'Atomic notes (edited)') }))`);
    await evaluate(`window.dispatchEvent(new Event('focus'))`);
    await waitFor(`document.querySelector('.ProseMirror .embed-card .embed-body')?.textContent.includes('Atomic notes (edited)')`);
    await screenshot('34-embeds');

    // Text and highlight colors from the format bubble.
    await evaluate(`(() => { const pm = document.querySelector('.card-editor .ProseMirror'); const p = pm.querySelector('p'); pm.focus(); const r = document.createRange(); r.selectNodeContents(p); const s = getSelection(); s.removeAllRanges(); s.addRange(r); })()`);
    await waitFor(`!!document.querySelector('.format-bubble .color-button') && getComputedStyle(document.querySelector('.format-bubble')).visibility !== 'hidden'`);
    await click('.format-bubble .color-button');
    await waitFor(`!!document.querySelector('.color-palette')`);
    await click('.color-swatch.text[title="#e5484d"]');
    await click('.format-bubble .color-button');
    await click('.color-swatch.mark[title="#cfe8ff"]');
    await waitFor(`!!document.querySelector('.ProseMirror p span[style*="color"] mark, .ProseMirror p mark span[style*="color"]')`);
    await waitSaved();
    doc = await docOf('E embeds');
    const marks = doc.content[0].content[0].marks.map((m) => [m.type, m.attrs?.color]);
    assert.deepEqual(marks.sort(), [['highlight', '#cfe8ff'], ['textStyle', '#e5484d']].sort());

    // Image caption: paste an image, select it, write a caption in the image bar.
    await evaluate(`(() => { const pm = document.querySelector('.card-editor .ProseMirror'); pm.focus(); const s = getSelection(); s.selectAllChildren(pm); s.collapseToEnd(); })()`);
    await dispatchFiles('paste', '.card-editor .ProseMirror', pngFileJs('fig.png', 320, 160, 'figure'));
    await waitFor(`[...document.querySelectorAll('.card-editor .ProseMirror img')].some(i => i.naturalWidth === 320)`);
    const imgAt = await evaluate(`(() => { const i = [...document.querySelectorAll('.card-editor .ProseMirror img')].find(i => i.naturalWidth === 320); i.scrollIntoView({ block: 'center' }); const r = i.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    await mouse('mousePressed', imgAt.x, imgAt.y);
    await mouse('mouseReleased', imgAt.x, imgAt.y);
    await waitFor(`!!document.querySelector('.image-toolbar .image-caption-input')`);
    await click('.image-toolbar .image-caption-input');
    await type('Figure 1: a test');
    await key('Enter');
    await waitFor(`document.querySelector('.card-editor .image-caption')?.textContent === 'Figure 1: a test'`);
    await waitSaved();
    doc = await docOf('E embeds');
    assert.equal(doc.content.find((n) => n.type === 'image').attrs.caption, 'Figure 1: a test');
    await screenshot('35-caption-colors');

    // Markdown out (CLI uses the same exporter): embeds, caption, colors.
    const md = cli('cards', 'show', 'E embeds');
    assert.match(md, /!\[\[Zettelkasten\]\]/);
    assert.match(md, /!\[\[Thesis\]\]/);
    assert.match(md, /!\[fig\.png\]\([^)]+ "Figure 1: a test"\)/);
    assert.match(md, /<span style="color: #e5484d">/);

    // Clicking a whiteboard embed's title opens the board.
    await clickText('.ProseMirror .embed-whiteboard .embed-title', 'Thesis');
    await waitFor(`!!document.querySelector('.board') && document.querySelector('.board-name')?.value === 'Thesis'`);
    await waitFor(`document.querySelectorAll('[data-element-id]').length > 3`);

    // ---- whiteboard: smart guides while dragging ----
    await evaluate(`document.querySelector('.board').focus()`);
    await keyMod('1', 'Digit1', 49, 0); // fit
    await sleep(200);
    let bd = await boardData();
    const cardEl = (t) => bd.elements.find((e) => e.kind === 'card' && e.cardTitle === t);
    const A = cardEl('Spaced repetition (SRS)');
    const B = cardEl('Zettelkasten');
    const zoom = await evaluate(`(() => { const m = /scale\\(([0-9.]+)\\)/.exec(document.querySelector('.board-world').style.transform); return m ? Number(m[1]) : 1; })()`);
    const aBox = await evaluate(`(() => { const r = document.querySelector('[data-element-id="${A.id}"]').getBoundingClientRect(); return { x: r.x + 20, y: r.y + 8 }; })()`);
    // Aim A's left edge 3 board px right of B's left edge, 200 px further down.
    const target = { x: aBox.x + (B.x + 3 - A.x) * zoom, y: aBox.y + (B.y + 200 - A.y) * zoom };
    await mouse('mouseMoved', aBox.x, aBox.y);
    await mouse('mousePressed', aBox.x, aBox.y);
    for (let i = 1; i <= 10; i++) {
      await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: aBox.x + ((target.x - aBox.x) * i) / 10, y: aBox.y + ((target.y - aBox.y) * i) / 10, button: 'left', buttons: 1 });
      await sleep(15);
    }
    await waitFor(`document.querySelectorAll('.board-guides line').length >= 1`);
    await screenshot('36-smart-guides');
    await mouse('mouseReleased', target.x, target.y);
    await waitFor(`document.querySelectorAll('.board-guides line').length === 0`);
    await sleep(200);
    bd = await boardData();
    assert.equal(cardEl('Spaced repetition (SRS)').x, B.x, 'snapped to the other card\'s left edge');

    // ---- align & distribute the selection ----
    const centerOfEl = (id) => evaluate(`(() => { const r = document.querySelector('[data-element-id="${id}"]').getBoundingClientRect(); return { x: r.x + 20, y: r.y + 8 }; })()`);
    const pa = await centerOfEl(A.id);
    await mouse('mousePressed', pa.x, pa.y);
    await mouse('mouseReleased', pa.x, pa.y);
    const pb = await centerOfEl(B.id);
    await mouse('mousePressed', pb.x, pb.y, { modifiers: 8 });
    await mouse('mouseReleased', pb.x, pb.y, { modifiers: 8 });
    await waitFor(`document.querySelector('.selection-bar')?.textContent.includes('2 selected') && !!document.querySelector('[data-align="top"]')`);
    await click('[data-align="top"]');
    await sleep(250);
    bd = await boardData();
    assert.equal(cardEl('Spaced repetition (SRS)').y, cardEl('Zettelkasten').y, 'tops aligned');
    await evaluate(`document.querySelector('.board').focus()`);
    await undoKey();
    await sleep(250);
    bd = await boardData();
    assert.notEqual(cardEl('Spaced repetition (SRS)').y, cardEl('Zettelkasten').y, 'undo restores');

    // ---- minimap ----
    await clickText('.zoom-bar button', 'Map');
    await waitFor(`!!document.querySelector('.board-minimap svg') && document.querySelectorAll('.board-minimap rect.mini-el').length >= 4`);
    const before = await evaluate(`document.querySelector('.board-world').style.transform`);
    const mm = await evaluate(`(() => { const r = document.querySelector('.board-minimap svg').getBoundingClientRect(); return { x: r.x + 8, y: r.y + 8 }; })()`);
    await mouse('mousePressed', mm.x, mm.y);
    await mouse('mouseReleased', mm.x, mm.y);
    await waitFor(`document.querySelector('.board-world').style.transform !== ${JSON.stringify(before)}`);
    await screenshot('37-minimap');
    await clickText('.zoom-bar button', 'Map');
    await waitFor(`!document.querySelector('.board-minimap')`);

    // ---- presentation: one slide per section/card, arrows to move, Esc to stop ----
    await clickText('.board-toolbar button', '▶ Present');
    await waitFor(`!!document.querySelector('.board-wrap.presenting') && /^1 \\/ \\d+$/.test(document.querySelector('.present-count').textContent.trim())`);
    const total = Number((await evaluate(`document.querySelector('.present-count').textContent`)).split('/')[1]);
    assert.ok(total >= 1);
    await sleep(500);
    await screenshot('38-present');
    if (total > 1) {
      await key('ArrowRight');
      await waitFor(`document.querySelector('.present-count').textContent.trim().startsWith('2 /')`);
      await key('ArrowLeft');
      await waitFor(`document.querySelector('.present-count').textContent.trim().startsWith('1 /')`);
    }
    await key('Escape');
    await waitFor(`!document.querySelector('.board-wrap.presenting') && !document.querySelector('.present-bar')`);
  }

  // ---- Card Library: multi-select, bulk actions, sort by property ----
  {
    await clickText('.rail-item', 'Card Library');
    await waitFor(`document.querySelectorAll('.card-row').length > 5`);
    const rowAt = (title) => `[...document.querySelectorAll('.card-row')].find(r => r.querySelector('.card-title')?.textContent.trim() === ${JSON.stringify(title)})`;
    const clickRow = async (title, modifiers = 0) => {
      const at = await evaluate(`(() => { const r = ${rowAt(title)}; r.scrollIntoView({ block: 'center' }); const b = r.getBoundingClientRect(); return { x: b.x + 40, y: b.y + 12 }; })()`);
      await mouse('mousePressed', at.x, at.y, { modifiers });
      await mouse('mouseReleased', at.x, at.y, { modifiers });
      await sleep(80);
    };
    await clickRow('T callout', 2); // Ctrl+click
    await clickRow('T toggle', 2);
    await waitFor(`document.querySelector('.bulk-count')?.textContent === '2 selected' && document.querySelectorAll('.card-row.checked').length === 2`);
    // + Tag
    await clickText('.bulk-bar button', '+ Tag');
    await waitFor(`!!document.querySelector('.bulk-input')`);
    await click('.bulk-input');
    await type('bulk');
    await key('Enter');
    await waitFor(`document.querySelector('.lib-notice')?.textContent.startsWith('Tagged 2 cards #bulk')`);
    const tagged = await evaluate(`window.tesellia.cards.list().then(l => l.filter(c => c.tags.some(t => t.name === 'bulk')).map(c => c.title).sort())`);
    assert.deepEqual(tagged, ['T callout', 'T toggle']);
    await screenshot('39-bulk-bar');
    // → Board
    await clickText('.bulk-bar button', '→ Board');
    await waitFor(`[...document.querySelectorAll('.bulk-board')].some(b => b.textContent.includes('Thesis'))`);
    await clickText('.bulk-board', '▦ Thesis');
    await waitFor(`document.querySelector('.lib-notice')?.textContent.includes('to Thesis')`);
    const onBoard = (await boardData()).elements.filter((e) => e.cardTitle === 'T callout' || e.cardTitle === 'T toggle');
    assert.equal(onBoard.length, 2);
    assert.equal(onBoard[0].y, onBoard[1].y, 'placed side by side');
    // − Tag
    await clickText('.bulk-bar button', '− Tag');
    await clickText('.bulk-options .tag-chip', '#bulk');
    await waitFor(`document.querySelector('.lib-notice')?.textContent.startsWith('Removed #bulk from 2 cards')`);
    // Trash with undo
    await clickText('.bulk-bar button', 'Trash');
    await waitFor(`document.querySelector('.lib-notice')?.textContent.startsWith('Moved 2 cards to the trash') && !document.querySelector('.bulk-bar')`);
    assert.ok(!(await evaluate(`window.tesellia.cards.list()`)).some((c) => c.title === 'T callout'));
    await clickText('.lib-notice button', 'Undo');
    await waitFor(`!!(${rowAt('T callout')}) && !!(${rowAt('T toggle')})`);
    // Shift+click selects a range.
    await clickRow('T callout');
    const ids = await evaluate(`[...document.querySelectorAll('.card-row')].map(r => r.querySelector('.card-title').textContent.trim())`);
    const from = ids.indexOf('T callout');
    await clickRow(ids[from + 2], 8);
    await waitFor(`document.querySelector('.bulk-count')?.textContent === '3 selected'`);
    await click('.bulk-clear');
    await waitFor(`!document.querySelector('.bulk-bar')`);

    // Sort by a property of the filtered tag (select options in their order, empty last).
    const learning = await evaluate(`window.tesellia.tags.list().then(t => t.find(x => x.name === 'learning'))`);
    const tbl = await evaluate(`window.tesellia.props.table(${JSON.stringify(learning.id)})`);
    const status = tbl.properties.find((p) => p.name === 'Status');
    const term = tbl.rows.find((r) => r.title === 'From the terminal');
    await evaluate(`window.tesellia.props.set(${JSON.stringify(term.cardId)}, ${JSON.stringify(status.id)}, ${JSON.stringify(status.options.find((o) => o.name === 'Learning').id)})`);
    await setSelect('.library-tag-select', learning.id);
    await waitFor(`!!document.querySelector('.library-filters .tag-chip')`);
    await waitFor(`[...document.querySelectorAll('.library-filters select')].some(s => [...s.options].some(o => o.value === 'prop:${status.id}'))`);
    await evaluate(`(() => { const s = [...document.querySelectorAll('.library-filters select')].find(s => [...s.options].some(o => o.value === 'prop:${status.id}')); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, 'prop:${status.id}'); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await waitFor(`[...document.querySelectorAll('.card-row .card-title')].map(t => t.textContent.trim()).slice(0, 2).join('|') === 'From the terminal|Whiteboards'`);
    await click('.library-filters .tag-chip button');
  }

  // ---- PDF: find in document, table of contents ----
  {
    const pdf = makePdf('Chapter one\nThe quick brown fox\njumps over the dog', 'Chapter two\nAnother fox appears\nfox fox', 'Appendix\nNo animals here', { outline: [['Chapter one', 1], ['Chapter two', 2], ['Appendix', 3]] });
    const bookId = await evaluate(`window.tesellia.files.importData('book.pdf', new TextEncoder().encode(${JSON.stringify(pdf)})).then(f => window.tesellia.cards.create({ title: 'Fox book', fileId: f.id })).then(c => c.id)`);
    await evaluate(`document.querySelector('.library-toolbar input').focus()`);
    await setInput('.library-toolbar input', 'Fox book');
    await waitFor(`!!(${'[...document.querySelectorAll(".card-row .card-title")].find(t => t.textContent.includes("Fox book"))'})`);
    await waitFor(`[...document.querySelectorAll('.card-row .card-title')].some(t => t.textContent.includes('Fox book'))`);
    await evaluate(`[...document.querySelectorAll('.card-row .card-title')].find(t => t.textContent.includes('Fox book')).click()`);
    await waitFor(`document.querySelectorAll('.pdf-page').length === 3 && !!document.querySelector('.pdf-page canvas')`);
    // Contents
    await clickText('.pdf-toolbar button', 'Contents');
    await waitFor(`[...document.querySelectorAll('.outline-link .outline-title')].map(t => t.textContent).join('|') === 'Chapter one|Chapter two|Appendix'`);
    await clickText('.outline-link', 'Appendix');
    await waitFor(`document.querySelector('.pdf-page-input')?.value === '3'`);
    await screenshot('40-pdf-contents');
    // Find (Ctrl+F inside the reader)
    await evaluate(`document.querySelector('.pdf-reader').focus()`);
    await keyMod('f', 'KeyF', 70, 2);
    await waitFor(`document.activeElement?.classList.contains('pdf-find-input')`);
    await type('fox');
    await waitFor(`document.querySelector('.pdf-find-count')?.textContent.trim() === '1 / 4' || document.querySelector('.pdf-find-count')?.textContent.trim().endsWith('/ 4')`);
    await waitFor(`document.querySelectorAll('.pdf-find').length >= 1 && document.querySelectorAll('.pdf-find.current').length >= 1`);
    // Next match moves on; it wraps around after the last one.
    const counts = [];
    for (let i = 0; i < 4; i++) {
      counts.push(await evaluate(`document.querySelector('.pdf-find-count').textContent.trim()`));
      await key('Enter');
      await sleep(80);
    }
    assert.equal(new Set(counts).size, 4, `cycles through all matches: ${counts}`);
    const hitPages = await evaluate(`[...document.querySelectorAll('.pdf-find')].map(e => e.closest('.pdf-page').dataset.page)`);
    assert.ok(hitPages.includes('1') && hitPages.includes('2') && !hitPages.includes('3'));
    // The current match's box sits over the word on the page.
    const box = await evaluate(`(() => { const f = document.querySelector('.pdf-find.current').getBoundingClientRect(); const p = document.querySelector('.pdf-find.current').closest('.pdf-page').getBoundingClientRect(); return { w: f.width / p.width, h: f.height / p.height }; })()`);
    assert.ok(box.w > 0.02 && box.w < 0.3 && box.h > 0.02 && box.h < 0.1, `match box size ${JSON.stringify(box)}`);
    await screenshot('41-pdf-find');
    await setInput('.pdf-find-input', 'zebra');
    await waitFor(`document.querySelector('.pdf-find-count')?.textContent.trim() === 'no matches' && document.querySelectorAll('.pdf-find').length === 0`);
    await key('Escape');
    await waitFor(`!document.querySelector('.pdf-find-bar')`);
    void bookId;
  }

  // ---- Audio/video transcripts ----
  {
    await setInput('.library-toolbar input', 'clip');
    await waitFor(`[...document.querySelectorAll('.card-row .card-title')].some(t => t.textContent.includes('clip'))`);
    await evaluate(`[...document.querySelectorAll('.card-row .card-title')].find(t => t.textContent.includes('clip')).click()`);
    await waitFor(`!!document.querySelector('.media-player video') && !!document.querySelector('.transcript-panel')`);
    const vtt = 'WEBVTT\\n\\n00:00:00.000 --> 00:00:01.000\\nHello and welcome\\n\\n00:00:01.000 --> 00:00:02.500\\n<v Ann>We talk about <i>okapis</i> today\\n\\n00:00:02.500 --> 00:00:04.000\\nThanks for watching\\n';
    await dispatchFiles('drop', '.transcript-panel', `Promise.resolve([new File(['${vtt}'], 'clip.vtt', { type: 'text/vtt' })])`);
    await waitFor(`document.querySelectorAll('.transcript-list li').length === 3`);
    assert.equal(await evaluate(`document.querySelectorAll('.transcript-list li')[1].querySelector('.cue-text').textContent`), 'We talk about okapis today');
    // Click a line → the player jumps there; the line is highlighted as current.
    await evaluate(`document.querySelectorAll('.transcript-list li')[1].querySelector('.cue-text').click()`);
    await waitFor(`Math.abs(document.querySelector('.media-player video').currentTime - 1) < 0.3 || document.querySelector('.media-player video').currentTime > 1`);
    await evaluate(`document.querySelector('.media-player video').pause()`);
    await waitFor(`document.querySelector('.transcript-list li.current')?.dataset.cue === '1'`);
    // Quote a line into the notes (with its timestamp).
    await evaluate(`document.querySelectorAll('.transcript-list li')[2].querySelector('.cue-quote').click()`);
    await waitFor(`[...document.querySelectorAll('.media-notes .ProseMirror blockquote')].some(q => q.textContent.includes('[0:02] Thanks for watching'))`);
    // Filter, and the transcript is searchable from the library.
    await setInput('.transcript-filter', 'okapi');
    await waitFor(`document.querySelectorAll('.transcript-list li').length === 1`);
    await screenshot('42-transcript');
    const found = await evaluate(`window.tesellia.cards.search('okapis').then(r => r.map(c => c.title))`);
    assert.ok(found.includes('clip'), 'transcript text is searchable');
  }

  // ---- Web videos: timestamps on any page with a <video> ----
  {
    const vid = await evaluate(`window.tesellia.cards.create({ title: 'Lecture video', url: ${JSON.stringify(WEB + '/video.html')} }).then(c => c.id)`);
    await setInput('.library-toolbar input', 'Lecture video');
    await waitFor(`[...document.querySelectorAll('.card-row .card-title')].some(t => t.textContent.includes('Lecture video'))`);
    await evaluate(`[...document.querySelectorAll('.card-row .card-title')].find(t => t.textContent.includes('Lecture video')).click()`);
    await waitFor(`!!document.querySelector('.web-card-view webview')`);
    await waitFor(`!!document.querySelector('.web-timestamp')`);
    const inPage = (js) => evaluate(`document.querySelector('.web-card-view webview').executeJavaScript(${JSON.stringify(js)})`);
    await inPage(`document.querySelector('video').currentTime = 42; true`);
    await click('.web-timestamp');
    await waitFor(`[...document.querySelectorAll('.media-notes .ProseMirror a')].some(a => a.textContent === '[0:42]')`);
    await inPage(`document.querySelector('video').currentTime = 0; true`);
    await evaluate(`[...document.querySelectorAll('.media-notes .ProseMirror a')].find(a => a.textContent === '[0:42]').click()`);
    await waitFor(`document.querySelector('.web-card-view webview').executeJavaScript("document.querySelector('video').currentTime").then(t => Math.abs(t - 42) < 0.5)`);
    await screenshot('43-web-video');
    void vid;
    await setInput('.library-toolbar input', '');
  }

  // ---- Saved views (Card Library) ----
  {
    await clickText('.rail-item', 'Card Library');
    await setInput('.library-toolbar input', 'T ');
    await setSelect('.library-filters select', 'note');
    await waitFor(`[...document.querySelectorAll('.card-row .card-title')].every(t => !t.querySelector('.kind-badge'))`);
    await clickText('.saved-views button', '+ Save view');
    await waitFor(`document.activeElement?.classList.contains('view-name-input')`);
    await type('Test notes');
    await key('Enter');
    await waitFor(`!!document.querySelector('.view-chip.active') && document.querySelector('.view-chip.active').textContent.startsWith('Test notes')`);
    await waitFor(`[...document.querySelectorAll('.view-chip-name')].some(b => b.childNodes[0].textContent === 'Test notes')`);
    const saved = await evaluate(`window.tesellia.views.list()`);
    assert.equal(saved.length, 1);
    assert.deepEqual(JSON.parse(saved[0].config), { query: 'T ', kind: 'note', sort: 'updated', propSort: '', tagId: null, filters: [] });
    // Changing the filters marks the view as modified.
    await setSelect('.library-filters select', '');
    await waitFor(`document.querySelector('.view-chip.active')?.textContent.includes('•') && !!document.querySelector('.view-update')`);
    await setInput('.library-toolbar input', '');

    // A view with a tag, property filters and a property sort.
    const learning = await evaluate(`window.tesellia.tags.list().then(t => t.find(x => x.name === 'learning'))`);
    await setSelect('.library-filters select', '');
    await setSelect('.library-tag-select', learning.id);
    await waitFor(`!!document.querySelector('.filter-bar')`);
    await clickText('.filter-bar button', '+ Filter');
    await evaluate(`(() => { const s = document.querySelectorAll('.filter-chip select')[2]; const opt = [...s.options].find(o => o.textContent === 'Mastered'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, opt.value); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await waitFor(`document.querySelectorAll('.card-row').length === 1`);
    await clickText('.saved-views button', '+ Save view');
    await type('Mastered');
    await key('Enter');
    await waitFor(`[...document.querySelectorAll('.view-chip-name')].map(b => b.childNodes[0].textContent).join('|') === 'Test notes|Mastered'`);
    // Clear everything, then apply the views from their chips.
    await click('.library-filters .tag-chip button');
    await waitFor(`document.querySelectorAll('.card-row').length > 5`);
    await clickText('.view-chip-name', 'Mastered');
    await waitFor(`!!document.querySelector('.library-filters .tag-chip') && document.querySelectorAll('.filter-chip').length === 1 && document.querySelectorAll('.card-row').length === 1`);
    assert.match(await evaluate(`document.querySelector('.card-row .card-title').textContent`), /Whiteboards/);
    await waitFor(`!document.querySelector('.view-chip.active')?.textContent.includes('•')`);
    await screenshot('44-saved-views');
    await clickText('.view-chip-name', 'Test notes');
    await waitFor(`document.querySelector('.library-toolbar input').value === 'T ' && !document.querySelector('.library-filters .tag-chip')`);
    // Rename (double-click) and delete.
    await evaluate(`document.querySelector('.view-chip.active .view-chip-name').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
    await waitFor(`!!document.querySelector('.view-name-input')`);
    await setInput('.view-name-input', 'Tests');
    await key('Enter');
    await waitFor(`[...document.querySelectorAll('.view-chip-name')].some(b => b.childNodes[0].textContent === 'Tests')`);
    await click('.view-chip.active .view-chip-x'); // confirm() is auto-accepted
    await waitFor(`[...document.querySelectorAll('.view-chip-name')].map(b => b.childNodes[0].textContent).join('|') === 'Mastered'`);
    // Views are in the command palette too.
    await evaluate(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', ctrlKey: true, bubbles: true }))`);
    await waitFor(`!!document.querySelector('.command-palette input')`);
    await type('View: Mast');
    await waitFor(`[...document.querySelectorAll('.command-palette .palette-list li')].some(e => e.textContent.includes('View: Mastered'))`);
    await key('Escape');
    await setInput('.library-toolbar input', '');
  }

  // ---- Preferences ----
  {
    await click('[data-rail-view="prefs"]');
    await waitFor(`!!document.querySelector('.prefs-page h2')`);
    const choose = async (pref, value) => {
      await click(`[data-pref="${pref}"] [data-value="${value}"]`);
      await waitFor(`document.querySelector('[data-pref="${pref}"] [data-value="${value}"]').classList.contains('active')`);
    };
    await choose('theme', 'light');
    await waitFor(`!matchMedia('(prefers-color-scheme: dark)').matches`);
    await choose('noteFont', 'serif');
    await waitFor(`document.documentElement.dataset.noteFont === 'serif'`);
    await choose('editorWidth', 'wide');
    await waitFor(`document.documentElement.dataset.editorWidth === 'wide'`);
    await setSelect('[data-pref="fontSize"]', '16');
    await waitFor(`getComputedStyle(document.documentElement).getPropertyValue('--global-font-size').trim() === '16px'`);
    const dpr = await evaluate(`window.devicePixelRatio`);
    await setSelect('[data-pref="zoom"]', '1.2');
    await waitFor(`Math.abs(window.devicePixelRatio - ${dpr} * 1.2) < 0.01`);
    const { readFileSync: readF } = await import('node:fs');
    const stored = JSON.parse(readF(join(work, 'profile', 'preferences.json'), 'utf8'));
    assert.deepEqual([stored.theme, stored.noteFont, stored.editorWidth, stored.fontSize, stored.zoom], ['light', 'serif', 'wide', 16, 1.2]);
    // Back to the defaults (later screenshots stay comparable).
    await evaluate(`window.tesellia.prefs.set({ theme: 'system', noteFont: 'mono', editorWidth: 'normal', fontSize: 14, zoom: 1 })`);
    await waitFor(`Math.abs(window.devicePixelRatio - ${dpr}) < 0.01 && document.documentElement.dataset.noteFont === 'mono'`);
  }

  // ---- Journal: backlinks, tasks, templates, days on whiteboards, selection → card ----
  {
    const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const now = new Date();
    const today = iso(now);
    const past = iso(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 3));
    const zet = await evaluate(`window.tesellia.cards.list().then(l => l.find(c => c.title === 'Zettelkasten'))`);
    const P = (...c) => ({ type: 'paragraph', content: c });
    const T = (text) => ({ type: 'text', text });
    const task = (text) => ({ type: 'taskItem', attrs: { checked: false }, content: [P(T(text))] });
    const pastDoc = { type: 'doc', content: [P(T('Read about '), { type: 'cardLink', attrs: { id: zet.id, title: 'Zettelkasten' } }), { type: 'taskList', content: [task('Past task A'), task('Past task B')] }] };
    await evaluate(`window.tesellia.journal.save(${JSON.stringify(past)}, ${JSON.stringify(JSON.stringify(pastDoc))}, 'Read about @Zettelkasten\\nPast task A\\nPast task B')`);

    // A journal mention shows on the card; clicking it opens that day.
    await clickText('.rail-item', 'Card Library');
    await setInput('.library-toolbar input', 'Zettelkasten');
    await waitFor(`[...document.querySelectorAll('.card-row .card-title')].some(t => t.textContent.includes('Zettelkasten'))`);
    await evaluate(`[...document.querySelectorAll('.card-row .card-title')].find(t => t.textContent.includes('Zettelkasten')).click()`);
    await waitFor(`document.querySelectorAll('.journal-backlinks li').length === 1`);
    await click('.journal-backlinks .link');
    await waitFor(`!!document.querySelector('.journal-day') && document.querySelector('.journal-day .ProseMirror')?.textContent.includes('Past task A')`);
    await setInput('.library-toolbar input', '').catch(() => {});

    // This day onto a whiteboard with "→ Board".
    await clickText('.journal-actions button', '→ Board');
    await waitFor(`[...document.querySelectorAll('.journal-board-menu .bulk-board')].some(b => b.textContent.includes('Thesis'))`);
    await clickText('.journal-board-menu .bulk-board', '▦ Thesis');
    await waitFor(`document.querySelector('.journal-notice')?.textContent.startsWith('Added to Thesis')`);
    assert.ok((await boardData()).elements.some((e) => e.kind === 'journal' && e.text === past));

    // Tasks: tick one, then move the other unfinished one to today.
    await clickText('.journal-mode button', 'Tasks');
    await waitFor(`[...document.querySelectorAll('.tasks-list li')].some(li => li.textContent.includes('Past task A'))`);
    await evaluate(`[...document.querySelectorAll('.tasks-list li')].find(li => li.textContent.includes('Past task A')).querySelector('input').click()`);
    await waitFor(`![...document.querySelectorAll('.tasks-list li')].some(li => li.textContent.includes('Past task A'))`);
    let tasks = await evaluate(`window.tesellia.tasks.find({ done: true })`);
    assert.ok(tasks.find((t) => t.text === 'Past task A').checked);
    await screenshot('46-journal-tasks');
    await waitFor(`!!document.querySelector('.tasks-overdue button')`);
    await click('.tasks-overdue button');
    await waitFor(`/Moved \\d+ tasks? to today/.test(document.querySelector('.tasks-view .terminal-alert-primary')?.textContent ?? '')`);
    tasks = await evaluate(`window.tesellia.tasks.find({ done: true })`);
    assert.ok(tasks.some((t) => t.text === 'Past task B' && t.refId === today && !t.checked), 'copied into today');
    assert.ok(tasks.some((t) => t.text === 'Past task B' && t.refId === past && t.checked), 'ticked where it was');

    // Daily template: pick a card; empty days start from it with {{date}} filled in.
    const tpl = await evaluate(`window.tesellia.cards.create({ title: 'Daily template', content: JSON.stringify({ type: 'doc', content: [{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Plan for {{date}}' }] }, { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: false }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Top priority' }] }] }] }] }), plainText: 'Plan for {{date}}\\nTop priority' })`);
    await evaluate(`window.tesellia.cards.setTags(${JSON.stringify(tpl.id)}, ['template'])`);
    const future = iso(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 2));
    await evaluate(`window.dispatchEvent(new CustomEvent('tesellia:open', { detail: { kind: 'journal', id: '${future}' } }))`);
    await waitFor(`!!document.querySelector('.journal-day .ProseMirror') && document.querySelector('.journal-day .ProseMirror').textContent.trim() === ''`);
    await clickText('.journal-actions button', 'Template…');
    await waitFor(`!!document.querySelector('.embed-picker input')`);
    await type('Daily template');
    await waitFor(`[...document.querySelectorAll('.embed-picker .card-title')].some(t => t.textContent === 'Daily template')`);
    await key('Enter');
    await waitFor(`/^Plan for /.test(document.querySelector('.journal-day .ProseMirror h2')?.textContent ?? '') && !document.querySelector('.journal-day .ProseMirror h2').textContent.includes('{{')`);
    assert.equal(JSON.parse(await evaluate(`window.tesellia.settings.get('journal.template')`)).cardId, tpl.id);
    // The next empty day starts from it automatically.
    await click('.journal-day button[title="Next day"]');
    await waitFor(`/^Plan for /.test(document.querySelector('.journal-day .ProseMirror h2')?.textContent ?? '') && !document.querySelector('.journal-day .ProseMirror h2').textContent.includes('{{')`);
    await screenshot('47-journal-template');

    // Today: write an idea and turn it into a card ("→ Card" in the selection bubble).
    await clickText('.journal-day button', 'Today');
    await waitFor(`document.querySelector('.journal-day .ProseMirror')?.textContent.includes('Past task B')`);
    await evaluate(`(() => { const pm = document.querySelector('.journal-day .ProseMirror'); pm.focus(); const s = getSelection(); s.selectAllChildren(pm); s.collapseToEnd(); })()`);
    await key('Enter');
    await key('Enter');
    await type('Okapi idea');
    await waitSaved();
    await evaluate(`(() => { const pm = document.querySelector('.journal-day .ProseMirror'); const p = [...pm.querySelectorAll('p')].find(p => p.textContent === 'Okapi idea'); const r = document.createRange(); r.selectNodeContents(p); const s = getSelection(); s.removeAllRanges(); s.addRange(r); })()`);
    await waitFor(`[...document.querySelectorAll('.format-bubble button')].some(b => b.textContent.trim() === '→ Card')`);
    await evaluate(`[...document.querySelectorAll('.format-bubble button')].find(b => b.textContent.trim() === '→ Card').click()`);
    await waitFor(`[...document.querySelectorAll('.journal-day .ProseMirror .card-link')].some(l => l.textContent === '@Okapi idea')`);
    await waitSaved();
    const okapi = await evaluate(`window.tesellia.cards.list().then(l => l.find(c => c.title === 'Okapi idea'))`);
    assert.ok(okapi, 'card created from the selection');
    assert.deepEqual(await evaluate(`window.tesellia.journal.backlinks(${JSON.stringify(okapi.id)})`), [today]);

    // Days on a whiteboard: drag today from the journal list; double-click opens it.
    await clickText('.rail-item', 'Whiteboards');
    if (!(await evaluate(`!!document.querySelector('.board-tile')`))) await clickText('.rail-item', 'Whiteboards');
    await clickText('.board-tile', 'Thesis');
    await waitFor(`!!document.querySelector('.board')`);
    await evaluate(`(() => { const dt = new DataTransfer(); dt.setData('application/x-tesellia-journal', ${JSON.stringify(today)}); const b = document.querySelector('.board'); const r = b.getBoundingClientRect(); const o = { dataTransfer: dt, bubbles: true, cancelable: true, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 }; b.dispatchEvent(new DragEvent('dragover', o)); b.dispatchEvent(new DragEvent('drop', o)); })()`);
    await waitFor(`document.querySelectorAll('.el-journal').length === 2`);
    await waitFor(`[...document.querySelectorAll('.el-journal')].some(e => e.textContent.includes('Okapi idea'))`);
    await keyMod('1', 'Digit1', 49, 0);
    await sleep(200);
    await screenshot('48-journal-on-board');
    const jel = (await boardData()).elements.find((e) => e.kind === 'journal' && e.text === past);
    await evaluate(`document.querySelector('[data-element-id="${jel.id}"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
    await waitFor(`!!document.querySelector('.journal-day') && document.querySelector('.journal-day .ProseMirror')?.textContent.includes('Past task A')`);

    // "/template" inserts a template card into any note.
    await clickText('.rail-item', 'Card Library');
    await click('button[title^="New card"]');
    await waitFor(`document.activeElement?.classList.contains('title-input')`);
    await type('From template');
    await key('Enter');
    await waitFor(`document.activeElement?.classList.contains('ProseMirror')`);
    await type('/template');
    await waitFor(`document.querySelectorAll('.slash-menu button').length >= 1`);
    await key('Enter');
    await waitFor(`[...document.querySelectorAll('.embed-picker .card-title')].some(t => t.textContent === 'Daily template')`);
    await key('Enter');
    await waitFor(`/^Plan for /.test(document.querySelector('.card-editor .ProseMirror h2')?.textContent ?? '')`);
    await waitSaved();
  }

  // ---- Programs: sandboxed code cards ----
  {
    // Program frames are separate processes: reach them as CDP targets.
    const frameSessions = new Set();
    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data);
      if (m.method === 'Target.attachedToTarget' && m.params.targetInfo.type === 'iframe') frameSessions.add(m.params.sessionId);
      if (m.method === 'Target.detachedFromTarget') frameSessions.delete(m.params.sessionId);
    });
    await cdp('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
    let sid = 1e6;
    const cdpS = (sessionId, method, params = {}) =>
      new Promise((res) => {
        const id = ++sid;
        waiting.set(id, (m) => res(m.error ? undefined : m.result));
        ws.send(JSON.stringify({ id, method, params, sessionId }));
        setTimeout(() => waiting.has(id) && (waiting.delete(id), res(undefined)), 3000);
      });
    const evalS = async (s, expr) => (await cdpS(s, 'Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }))?.result?.value;
    /** Evaluate inside the program frame with this run token. */
    const inFrame = async (token, expr) => {
      for (const s of frameSessions) if ((await evalS(s, 'location.href'))?.includes(token)) return evalS(s, expr);
      return undefined;
    };
    const token = () => evaluate(`document.querySelector('.program-card .program-frame iframe')?.dataset.token ?? ''`);
    const waitFrame = async (expr, what) => {
      for (let i = 0; i < 100; i++) {
        const t = await token();
        if (t && (await inFrame(t, expr))) return t;
        await sleep(150);
      }
      throw new Error(`timed out waiting in program frame: ${what ?? expr}`);
    };
    const programId = () => evaluate(`document.querySelector('.program-card .program-frame')?.dataset.programCard`);

    // New program from the Counter starter.
    await clickText('.rail-item', 'Card Library');
    await clickText('.library-filters button', '+ Program');
    await waitFor(`!!document.querySelector('.new-program [data-template="counter"]')`);
    await click('.new-program [data-template="counter"]');
    await waitFor(`!!document.querySelector('.program-card .program-frame iframe')`);
    let t = await waitFrame(`document.querySelector('output')?.textContent === '0'`, 'counter shows 0');
    await inFrame(t, `document.querySelectorAll('.counter button')[1].click(), document.querySelectorAll('.counter button')[1].click(), true`);
    await waitFrame(`document.querySelector('output')?.textContent === '2'`);
    const counterId = await programId();
    await waitFor(`window.tesellia.programs.get(${JSON.stringify(counterId)}).then(p => JSON.parse(p.data).count === 2)`);
    assert.equal((await evaluate(`window.tesellia.cards.get(${JSON.stringify(counterId)})`)).kind, 'program');
    await screenshot('49-program-counter');
    // Saved data survives a restart.
    await clickText('.program-toolbar button', '⟳ Restart');
    await waitFor(`document.querySelector('.program-card iframe')?.dataset.token !== ${JSON.stringify(t)}`);
    t = await waitFrame(`document.querySelector('output')?.textContent === '2'`, 'state restored');

    // Sandbox: no network, no vault files, no access to the app.
    const probe = await inFrame(
      t,
      `Promise.all([fetch(${JSON.stringify(WEB + '/page.html')}).then(() => 'net', () => 'no net'), fetch('tesellia-file://f/x').then(() => 'vault', () => 'no vault'), (() => { try { return parent.document.title; } catch { return 'no parent'; } })(), Promise.resolve(origin)]).then(a => a.join('|'))`,
    );
    assert.equal(probe, 'no net|no vault|no parent|null');

    // Edit the code: a syntax error is reported; a fix runs; runtime errors show too.
    await clickText('.program-toolbar button', '</> Code');
    await waitFor(`!!document.querySelector('.program-card .code-input')`);
    const setCode = (code) => evaluate(`(() => { const el = document.querySelector('.program-card .code-input'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, ${JSON.stringify(code)}); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await setCode('export default function App() { return <h1>oops</h1 }');
    await click('.program-save');
    await waitFor(`document.querySelector('.program-errors')?.textContent.includes('Syntax error')`);
    await setCode(`import { card } from 'tesellia';\nexport default function App() { return <h1 id="t">Hello from {card.title}</h1>; }`);
    await click('.program-save');
    await waitFor(`!document.querySelector('.program-errors')`);
    t = await waitFrame(`document.getElementById('t')?.textContent === 'Hello from Counter'`, 'edited program runs');
    await setCode(`export default function App() { throw new Error('boom42'); }`);
    await click('.program-save');
    await waitFor(`document.querySelector('.program-errors')?.textContent.includes('boom42')`);
    assert.match(await evaluate(`window.tesellia.cards.search('boom42').then(r => r.map(c => c.title).join())`), /Counter/, 'the source is searchable');

    // Libraries: mathjs and d3 from the starters (offline).
    const fromTemplate = async (id) => {
      await clickText('.library-filters button', '+ Program');
      await click(`.new-program [data-template="${id}"]`);
      await waitFor(`!!document.querySelector('.program-card .program-frame iframe') && document.querySelector('.program-card .program-frame').dataset.programCard !== ${JSON.stringify(counterId)}`);
    };
    await fromTemplate('calculator');
    await waitFrame(`/^= 5\\.08 cm/.test(document.querySelector('.result')?.textContent ?? '')`, 'mathjs evaluates');
    await fromTemplate('bars');
    await waitFrame(`document.querySelectorAll('svg rect').length === 12`, 'd3 draws');
    await fromTemplate('chart');
    await waitFrame(`!!document.querySelector('canvas') && document.querySelector('canvas').width > 0`, 'chart.js draws');
    await screenshot('50-program-chart');

    // A runaway program can be stopped without freezing the app.
    await clickText('.program-toolbar button', '</> Code');
    await setCode(`export default function App() { while (true) {} }`);
    await click('.program-save');
    await waitFor(`!!document.querySelector('.program-hung')`);
    await screenshot('51-program-hung');
    await clickText('.program-hung button', 'Stop it');
    await waitFor(`document.querySelector('.program-stopped')?.textContent.startsWith('Program stopped')`);
    assert.equal(await evaluate(`1 + 1`), 2, 'the app is still responsive');

    // Library filter, and a program running on a whiteboard.
    await setSelect('.library-filters select', 'program');
    await waitFor(`document.querySelectorAll('.card-row').length === 4 && [...document.querySelectorAll('.card-row .kind-badge')].every(b => b.textContent === 'APP')`);
    await setSelect('.library-filters select', '');
    const thesis = await evaluate(`window.tesellia.boards.list().then(l => l.find(b => b.name === 'Thesis').id)`);
    const calcId = await evaluate(`window.tesellia.cards.list({ kind: 'program' }).then(l => l.find(c => c.title === 'Calculator').id)`);
    await evaluate(`window.tesellia.boards.addElement(${JSON.stringify(thesis)}, { kind: 'card', cardId: ${JSON.stringify(calcId)}, x: -900, y: -600, w: 360 })`);
    await clickText('.rail-item', 'Whiteboards');
    if (!(await evaluate(`!!document.querySelector('.board-tile')`))) await clickText('.rail-item', 'Whiteboards');
    await clickText('.board-tile', 'Thesis');
    await waitFor(`!!document.querySelector('.el-program iframe')`);
    const boardToken = await evaluate(`document.querySelector('.el-program iframe').dataset.token`);
    for (let i = 0; i < 100 && !(await inFrame(boardToken, `/^= 5\\.08 cm/.test(document.querySelector('.result')?.textContent ?? '')`)); i++) await sleep(150);
    assert.ok(await inFrame(boardToken, `/^= 5\\.08 cm/.test(document.querySelector('.result')?.textContent ?? '')`), 'program runs on the board');
    // Several source files, and cards shared with the program (read live).
    const learningTag = await evaluate(`window.tesellia.tags.list().then(t => t.find(x => x.name === 'learning'))`);
    const multi = await evaluate(`window.tesellia.programs.create('Learning list', 'jsx', ${JSON.stringify(`import { useInput } from 'tesellia';
import { greet } from './lib/greet';
export default function App() {
  const rows = useInput('learning');
  return <div><h2 id="g">{greet('Tesellia')}</h2><ul id="rows">{rows.map((r) => <li key={r.id}>{r.title}</li>)}</ul></div>;
}`)}, '', ${JSON.stringify(JSON.stringify({ 'lib/greet.ts': 'export const greet = (n: string): string => `Hi ${n}`;' }))})`);
    await evaluate(`window.dispatchEvent(new CustomEvent('tesellia:open', { detail: { kind: 'card', id: ${JSON.stringify(multi.cardId)} } }))`);
    await waitFor(`document.querySelector('.program-card .program-frame')?.dataset.programCard === ${JSON.stringify(multi.cardId)}`);
    let mt = await waitFrame(`document.getElementById('g')?.textContent === 'Hi Tesellia'`, 'imports another file');
    assert.equal(await inFrame(mt, `document.querySelectorAll('#rows li').length`), 0, 'nothing shared yet');
    // Share #learning from the Data panel.
    await clickText('.program-toolbar button', 'Data');
    await waitFor(`[...document.querySelectorAll('.program-grant')].some(l => l.textContent.includes('#learning'))`);
    await evaluate(`[...document.querySelectorAll('.program-grant')].find(l => l.textContent.includes('#learning')).querySelector('input').click()`);
    await waitFor(`document.querySelector('.program-data')?.textContent.includes('(1)')`);
    mt = await waitFrame(`[...document.querySelectorAll('#rows li')].some(li => li.textContent === 'Whiteboards')`, 'shared cards arrive');
    // Edits to those cards reach the running program.
    const wb = await evaluate(`window.tesellia.cards.list().then(l => l.find(c => c.title === 'Whiteboards'))`);
    await evaluate(`window.tesellia.cards.update(${JSON.stringify(wb.id)}, { title: 'Whiteboards!' })`);
    await waitFrame(`[...document.querySelectorAll('#rows li')].some(li => li.textContent === 'Whiteboards!')`, 'live update');
    await evaluate(`window.tesellia.cards.update(${JSON.stringify(wb.id)}, { title: 'Whiteboards' })`);
    await screenshot('58-program-inputs');
    void learningTag;
    await cdp('Target.setAutoAttach', { autoAttach: false, waitForDebuggerOnStart: false, flatten: true });
  }

  // ---- Web highlights, reader view, unlinked mentions, local HTTP API ----
  {
    const articleUrl = WEB + '/article.html';
    const webCard = await evaluate(`window.tesellia.cards.create({ title: 'Okapi article', url: ${JSON.stringify(articleUrl)} })`);
    await clickText('.rail-item', 'Card Library');
    await setInput('.library-toolbar input', 'Okapi article');
    await waitFor(`[...document.querySelectorAll('.card-row .card-title')].some(t => t.textContent.includes('Okapi article'))`);
    await evaluate(`[...document.querySelectorAll('.card-row .card-title')].find(t => t.textContent.includes('Okapi article')).click()`);
    const inPage = (js) => evaluate(`document.querySelector('.web-card-view webview').executeJavaScript(${JSON.stringify(js)})`);
    await waitFor(`!!document.querySelector('.web-card-view webview')`);
    await waitFor(`document.querySelector('.web-card-view webview').executeJavaScript("!!window.__teselliaHooks && document.readyState === 'complete'").catch(() => false)`);
    // Select words on the page → the highlight bar appears in the app.
    const selectWords = (words) =>
      inPage(`(() => { const p = [...document.querySelectorAll('p')].find(p => p.textContent.includes(${JSON.stringify(words)})); const t = p.firstChild; const i = t.nodeValue.indexOf(${JSON.stringify(words)}); const r = document.createRange(); r.setStart(t, i); r.setEnd(t, i + ${words.length}); const s = getSelection(); s.removeAllRanges(); s.addRange(r); document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); return true; })()`);
    await selectWords('quiet giants');
    await waitFor(`document.querySelector('.web-selection-bar')?.textContent.includes('quiet giants')`);
    await click('.web-selection-bar .swatch');
    await waitFor(`document.querySelector('.web-hl-toggle')?.textContent.includes('(1)')`);
    await waitFor(`document.querySelector('.web-card-view webview').executeJavaScript("[...document.querySelectorAll('mark[data-tesellia-hl]')].map(m => m.textContent).join('')").then(t => t === 'quiet giants')`);
    // A second one straight to a card.
    await selectWords('long tongues');
    await waitFor(`document.querySelector('.web-selection-bar')?.textContent.includes('long tongues')`);
    await clickText('.web-selection-bar button', '+ Card');
    await waitFor(`document.querySelector('.web-hl-toggle')?.textContent.includes('(2)')`);
    const quoteCard = await evaluate(`window.tesellia.cards.list().then(l => l.find(c => c.title === 'long tongues'))`);
    assert.ok(quoteCard, 'card made from the web highlight');
    assert.match((await evaluate(`window.tesellia.cards.get(${JSON.stringify(quoteCard.id)})`)).content, new RegExp(articleUrl.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')));
    // Marks come back after a reload; clicking one selects it in the list.
    await click('.web-toolbar button[title="Reload"]');
    await sleep(300);
    await waitFor(`document.querySelector('.web-card-view webview').executeJavaScript("document.querySelectorAll('mark[data-tesellia-hl]').length").then(n => n === 2).catch(() => false)`);
    await inPage(`document.querySelector('mark[data-tesellia-hl]').click(), true`);
    await waitFor(`!!document.querySelector('.web-hl-sidebar li.active') && document.querySelector('.web-hl-sidebar li.active').textContent.includes('quiet giants')`);
    await screenshot('52-web-highlights');

    // Reader view: just the article; save it as a card.
    await click('.web-reader');
    await waitFor(`document.querySelector('.reader-view h1')?.textContent === 'Okapi field notes'`);
    const readerText = await evaluate(`document.querySelector('.reader-content').textContent`);
    assert.match(readerText, /Calves can stand/);
    assert.doesNotMatch(readerText, /Home \| About|Copyright footer/);
    await screenshot('53-reader');
    await clickText('.reader-actions button', 'Save as card');
    await waitFor(`window.tesellia.cards.list().then(l => l.some(c => c.title === 'Okapi field notes'))`);
    const saved = await evaluate(`window.tesellia.cards.list().then(l => window.tesellia.cards.get(l.find(c => c.title === 'Okapi field notes').id))`);
    assert.match(saved.plainText, /long tongues/);
    await click('.web-reader');
    await setInput('.library-toolbar input', '');
    void webCard;

    // Unlinked mentions: a card names "Quokka facts" without linking it; one click links it.
    const target = await evaluate(`window.tesellia.cards.create({ title: 'Quokka facts' })`);
    const P = (text) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
    await evaluate(`window.tesellia.cards.create({ title: 'Mentioner', content: ${JSON.stringify(JSON.stringify(P('I collected some quokka facts today.')))}, plainText: 'I collected some quokka facts today.' })`);
    await evaluate(`window.dispatchEvent(new CustomEvent('tesellia:open', { detail: { kind: 'card', id: ${JSON.stringify(target.id)} } }))`);
    await waitFor(`document.querySelector('.title-input')?.value === 'Quokka facts' && document.querySelector('.unlinked-mentions summary')?.textContent.includes('1 unlinked mention')`);
    await click('.unlinked-mentions summary');
    await clickText('.unlinked-mentions .mention-link', 'Link');
    await waitFor(`!document.querySelector('.unlinked-mentions') && [...document.querySelectorAll('.backlinks li .link')].some(b => b.textContent === 'Mentioner')`);
    const mentioner = await evaluate(`window.tesellia.cards.list().then(l => window.tesellia.cards.get(l.find(c => c.title === 'Mentioner').id))`);
    assert.ok(JSON.parse(mentioner.content).content[0].content.some((n) => n.type === 'cardLink' && n.attrs.id === target.id));

    // Local HTTP API: off by default; on from Preferences; token required; writes show in the app.
    assert.equal((await evaluate(`window.tesellia.api.status()`)).running, false);
    await click('[data-rail-view="prefs"]');
    await waitFor(`!!document.querySelector('[data-pref="api"]')`);
    await click('[data-pref="api"]');
    await waitFor(`document.querySelector('.api-state')?.textContent.startsWith('running at')`);
    await screenshot('54-local-api');
    const api = await evaluate(`window.tesellia.api.status()`);
    const call = (pathname, opts = {}) => fetch(api.url + pathname, { ...opts, headers: { authorization: `Bearer ${api.token}`, 'content-type': 'application/json', ...(opts.headers ?? {}) } });
    assert.equal((await fetch(api.url + '/health')).status, 401, 'token required');
    assert.equal((await call('/health', { headers: { origin: 'https://evil.example' } })).status, 403, 'web pages refused');
    const health = await (await call('/health')).json();
    assert.equal(health.vault.name, await evaluate(`window.tesellia.vault.current().then(v => v.name)`));
    const created = await call('/cards', { method: 'POST', body: JSON.stringify({ title: 'From the API', markdown: 'Hello **api**, see [[Zettelkasten]].\n\n- [ ] api task', tags: ['api'] }) });
    assert.equal(created.status, 201);
    const apiCard = await created.json();
    assert.deepEqual(apiCard.tags.map((t) => t.name), ['api']);
    assert.ok(JSON.parse(apiCard.content).content[0].content.some((n) => n.type === 'cardLink'), '[[links]] resolved');
    const got = await (await call(`/cards/${apiCard.id}`)).json();
    assert.match(got.markdown, /Hello \*\*api\*\*, see \[\[Zettelkasten\]\]/);
    assert.equal((await call(`/cards/${apiCard.id}/append`, { method: 'POST', body: JSON.stringify({ markdown: 'More from the API.' }) })).status, 200);
    assert.ok((await (await call('/cards?query=Hello')).json()).some((c) => c.id === apiCard.id));
    assert.ok((await (await call('/tasks')).json()).some((t) => t.text === 'api task'));
    assert.equal((await call('/journal/today/append', { method: 'POST', body: JSON.stringify({ markdown: 'Logged via the API' }) })).status, 200);
    assert.match((await (await call('/journal/today')).json()).markdown, /Logged via the API/);
    assert.equal((await call('/cards/nope')).status, 404);
    assert.equal((await call('/cards', { method: 'POST', body: '{bad json' })).status, 400);
    // The app shows API writes right away.
    await clickText('.rail-item', 'Card Library');
    await waitFor(`[...document.querySelectorAll('.card-row .card-title')].some(t => t.textContent.includes('From the API'))`);
    await evaluate(`window.tesellia.api.configure({ enabled: false })`);
    assert.equal((await evaluate(`window.tesellia.api.status()`)).running, false);
  }

  // ---- Connection styles, relations limited to a tag, block links, quick capture ----
  {
    // Connection styles on Thesis.
    {
      const bd0 = await boardData();
      const pair = bd0.elements.filter((e) => e.kind === 'card').slice(0, 2);
      if (!bd0.connections.length) await evaluate(`window.tesellia.boards.addConnection(${JSON.stringify(bd0.board.id)}, ${JSON.stringify(pair[0].id)}, ${JSON.stringify(pair[1].id)})`);
    }
    await clickText('.rail-item', 'Whiteboards');
    if (!(await evaluate(`!!document.querySelector('.board-tile')`))) await clickText('.rail-item', 'Whiteboards');
    await clickText('.board-tile', 'Thesis');
    await waitFor(`!!document.querySelector('.conn-hit')`);
    await evaluate(`document.querySelector('.conn-hit').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))`);
    await waitFor(`!!document.querySelector('[data-conn="line-dashed"]')`);
    await click('[data-conn="line-dashed"]');
    await click('[data-conn="arrows-both"]');
    await click('[data-conn="width-3"]');
    await waitFor(`!!document.querySelector('.conn-line.line-dashed[data-arrows="both"]')`);
    const connStyle = (await boardData()).connections.find((c) => c.style);
    assert.deepEqual(JSON.parse(connStyle.style), { line: 'dashed', arrows: 'both', width: 3 });
    assert.ok(await evaluate(`!!document.querySelector('.conn-line.line-dashed').getAttribute('marker-start')`), 'arrow at both ends');
    await screenshot('59-connection-style');
    await evaluate(`document.querySelector('.board').focus()`);
    // Three changes, three undos (and back).
    for (let i = 0; i < 3; i++) await undoKey();
    await waitFor(`!document.querySelector('.conn-line.line-dashed') && !!document.querySelector('.conn-line[data-arrows="end"]')`);
    for (let i = 0; i < 3; i++) await redoKey();
    await waitFor(`!!document.querySelector('.conn-line.line-dashed[data-arrows="both"]')`);

    // A relation limited to one tag: its picker only offers those cards.
    const learning = await evaluate(`window.tesellia.tags.list().then(t => t.find(x => x.name === 'learning'))`);
    await clickText('.rail-item', 'Tags');
    await waitFor(`!!document.querySelector('.tag-table')`);
    await evaluate(`[...document.querySelectorAll('.tag-table tbody tr')].find(r => r.textContent.includes('#learning')).querySelector('button.btn-default').click()`);
    await waitFor(`document.querySelector('.tag-table-title')?.textContent === '#learning'`);
    await clickText('.tag-table-view .view-toggle button', 'Table');
    await evaluate(`[...document.querySelectorAll('.prop-table th')].find(th => th.textContent.startsWith('Related')).querySelector('.th-menu').click()`);
    await waitFor(`!!document.querySelector('[data-relation-target]')`);
    await setSelect('[data-relation-target]', learning.id);
    await clickText('.prop-editor button', 'Save');
    await waitFor(`!document.querySelector('.prop-editor')`);
    const relProp = (await evaluate(`window.tesellia.props.list(${JSON.stringify(learning.id)})`)).find((p) => p.name === 'Related');
    assert.equal(JSON.parse(relProp.config).targetTagId, learning.id);
    const rowSel = `.prop-table tbody tr:nth-child(${(await evaluate(`[...document.querySelectorAll('.prop-table tbody tr')].findIndex(r => r.textContent.includes('Kanban task'))`)) + 1})`;
    await evaluate(`document.querySelector(${JSON.stringify(rowSel)}).querySelector('.relation-add').click()`);
    await waitFor(`document.querySelectorAll('.relation-picker .relation-result').length > 0`);
    const offered = await evaluate(`[...document.querySelectorAll('.relation-picker .relation-result')].map(b => b.textContent)`);
    const learningTitles = (await evaluate(`window.tesellia.cards.list({ tagId: ${JSON.stringify(learning.id)} })`)).map((c) => c.title);
    assert.ok(offered.every((t) => learningTitles.includes(t)), `only #learning cards offered: ${offered}`);
    await key('Escape');

    // Block links: click a block's grip to copy a link, paste it elsewhere, follow it.
    await clickText('.rail-item', 'Card Library');
    await setInput('.library-toolbar input', 'E embeds');
    await waitFor(`[...document.querySelectorAll('.card-row .card-title')].some(t => t.textContent.includes('E embeds'))`);
    await evaluate(`[...document.querySelectorAll('.card-row .card-title')].find(t => t.textContent.includes('E embeds')).click()`);
    await waitFor(`!!document.querySelector('.card-editor .ProseMirror p')`);
    const para = await evaluate(`(() => { const p = document.querySelector('.card-editor .ProseMirror > p'); p.scrollIntoView({ block: 'center' }); const r = p.getBoundingClientRect(); return { x: r.x + 30, y: r.y + r.height / 2 }; })()`);
    await mouse('mouseMoved', para.x, para.y);
    await waitFor(`(() => { const g = document.querySelector('.drag-handle'); return g && getComputedStyle(g).visibility !== 'hidden' && g.getBoundingClientRect().width > 0; })()`);
    const grip = await evaluate(`(() => { const r = document.querySelector('.drag-grip').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    await mouse('mouseMoved', grip.x, grip.y);
    await mouse('mousePressed', grip.x, grip.y);
    await mouse('mouseReleased', grip.x, grip.y);
    await waitFor(`document.querySelector('.grip-notice')?.textContent.startsWith('Block link copied')`);
    await waitFor(`!!document.querySelector('.card-editor .ProseMirror > p[data-block-id]')`);
    const blockId = await evaluate(`document.querySelector('.card-editor .ProseMirror > p[data-block-id]').dataset.blockId`);
    const embedsId = await evaluate(`window.tesellia.cards.list().then(l => l.find(c => c.title === 'E embeds').id)`);
    const link = await evaluate(`navigator.clipboard.readText()`);
    assert.equal(link, `tesellia://card/${embedsId}#${blockId}`);
    await waitSaved();
    // Paste it into another card.
    await setInput('.library-toolbar input', 'Okapi idea');
    await waitFor(`[...document.querySelectorAll('.card-row .card-title')].some(t => t.textContent.includes('Okapi idea'))`);
    await evaluate(`[...document.querySelectorAll('.card-row .card-title')].find(t => t.textContent.includes('Okapi idea')).click()`);
    await waitFor(`document.querySelector('.title-input')?.value === 'Okapi idea'`);
    await evaluate(`(() => { const pm = document.querySelector('.card-editor .ProseMirror'); pm.focus(); const dt = new DataTransfer(); dt.setData('text/plain', ${JSON.stringify(link)}); pm.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); })()`);
    await waitFor(`!!document.querySelector('.card-editor .ProseMirror .card-link[data-link-block]')`);
    assert.match(await evaluate(`document.querySelector('.card-editor .ProseMirror .card-link[data-link-block]').textContent`), /^@E embeds › Intro line/);
    await waitSaved();
    // Following it opens the card at that block.
    // A real click (the editor handles clicks on links from mouse events).
    const linkAt = await evaluate(`(() => { const r = document.querySelector('.card-editor .ProseMirror .card-link[data-link-block]').getBoundingClientRect(); return { x: r.x + 12, y: r.y + r.height / 2 }; })()`);
    await mouse('mousePressed', linkAt.x, linkAt.y);
    await mouse('mouseReleased', linkAt.x, linkAt.y);
    await waitFor(`document.querySelector('.title-input')?.value === 'E embeds' && !!document.querySelector('.card-editor .block-flash')`);
    await screenshot('60-block-link');
    assert.match(
      await evaluate(`window.tesellia.cards.list().then(l => window.tesellia.cards.get(l.find(c => c.title === 'Okapi idea').id)).then(c => c.content)`),
      new RegExp(`"blockId":"${blockId}"`),
    );
    await setInput('.library-toolbar input', '');

    // Quick capture: the window opens; notes go to today's journal or a new card.
    await evaluate(`window.tesellia.capture.open()`);
    for (let i = 0; i < 50 && !(await (await fetch(`http://127.0.0.1:${port}/json`)).json()).some((t) => t.url.includes('#quick-capture')); i++) await sleep(150);
    assert.ok((await (await fetch(`http://127.0.0.1:${port}/json`)).json()).some((t) => t.url.includes('#quick-capture')), 'capture window opened');
    await evaluate(`window.tesellia.capture.save('Captured **idea** about [[Zettelkasten]]', 'journal')`);
    const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const todayEntry = await evaluate(`window.tesellia.journal.get(${JSON.stringify(iso(new Date()))})`);
    assert.match(todayEntry.plainText, /Captured idea about @Zettelkasten/);
    const asCard = await evaluate(`window.tesellia.capture.save('Shopping list\\n- [ ] milk', 'card')`);
    assert.equal(asCard.title, 'Shopping list');
    await evaluate(`window.tesellia.capture.close()`);
  }

  // ---- Focus: fold the list away, the side menu as folders, expand a card over the board, zoom to a selection ----
  {
    const focusKey = () => keyMod('.', 'Period', 190, 2);
    const ws = () => evaluate(`document.querySelector('.workspace').className`);
    // The only menu is the sideways one: a folder per view, plus Preferences, Folder and Vaults.
    assert.equal(await evaluate(`!!document.querySelector('.sidebar')`), false);
    assert.equal(await evaluate(`document.querySelectorAll('.side-rail [data-rail-view]').length`), 8);
    assert.equal(await evaluate(`[...document.querySelectorAll('.side-rail [data-rail-action]')].map(b => b.dataset.railAction).join(',')`), 'reveal,switch');
    await clickText('.rail-item', 'Card Library');
    await waitFor(`!!document.querySelector('.card-row')`);
    await click('.card-row');
    // The open folder holds a sheet for its list ("Cards"), peeking out past the folder.
    assert.ok(await evaluate(`(() => { const s = document.querySelector('.rail-slot.active .list-tab'); if (!s || !s.classList.contains('open')) return false; const f = document.querySelector('.rail-item.active').getBoundingClientRect(); return s.getBoundingClientRect().right > f.right + 10; })()`), 'Cards sheet peeks out of the Card Library folder');
    await focusKey();
    await waitFor(`document.querySelector('.workspace').classList.contains('list-hidden')`);
    assert.equal(await evaluate(`getComputedStyle(document.querySelector('.library')).display`), 'none');
    assert.ok((await evaluate(`document.querySelector('.editor-pane').getBoundingClientRect().x`)) < 80, 'the card takes the whole width');
    assert.equal(await evaluate(`document.querySelector('.list-tab').classList.contains('open')`), false);
    await screenshot('61-focus-mode');
    // The sheet brings the list back, in its place left of the card.
    await click('[data-rail="list-tab"]');
    await waitFor(`!document.querySelector('.workspace').classList.contains('list-hidden')`);
    assert.ok(await evaluate(`document.querySelector('.library').getBoundingClientRect().right <= document.querySelector('.editor-pane').getBoundingClientRect().x + 1`), 'list left of the card');
    // The list's own "‹" hides it too; the choice is remembered.
    await click('[data-hide="list"]');
    await waitFor(`document.querySelector('.workspace').classList.contains('list-hidden')`);
    assert.equal(JSON.parse(await evaluate(`localStorage.getItem('tesellia.layout')`)).list, true);
    await click('[data-rail="list-tab"]');
    await waitFor(`!document.querySelector('.workspace').classList.contains('list-hidden')`);
    assert.equal((await ws()).trim(), 'workspace');

    // On a whiteboard: zoom in on one card, open it, expand it over the board.
    await clickText('.rail-item', 'Whiteboards');
    if (!(await evaluate(`!!document.querySelector('.board-tile')`))) await clickText('.rail-item', 'Whiteboards');
    // Views without a list have no sheet.
    assert.equal(await evaluate(`!!document.querySelector('.list-tab')`), false);
    await clickText('.board-tile', 'Thesis');
    await waitFor(`!!document.querySelector('.el-card-title')`);
    const target = await evaluate(`(() => {
      for (const t of document.querySelectorAll('.el-card-title')) {
        const r = t.getBoundingClientRect();
        const x = r.x + Math.min(20, r.width / 2), y = r.y + r.height / 2;
        if (t.contains(document.elementFromPoint(x, y))) return { x, y };
      }
      return null;
    })()`);
    assert.ok(target, 'a card title to click');
    await mouse('mousePressed', target.x, target.y);
    await mouse('mouseReleased', target.x, target.y);
    await waitFor(`!!document.querySelector('[data-zoom-selection]')`);
    const zoomText = () => evaluate(`[...document.querySelectorAll('.board-bottom button')].find(b => /^\\d+%$/.test(b.textContent.trim()))?.textContent.trim()`);
    const before = await zoomText();
    await click('[data-zoom-selection]');
    await waitFor(`[...document.querySelectorAll('.board-bottom button')].find(b => /^\\d+%$/.test(b.textContent.trim()))?.textContent.trim() !== ${JSON.stringify(before)}`);
    await clickText('.selection-bar button', 'Open');
    await waitFor(`!!document.querySelector('.board-panel [data-panel-expand]')`);
    await click('[data-panel-expand]');
    await waitFor(`!!document.querySelector('.board-panel.expanded')`);
    assert.ok(
      await evaluate(`Math.abs(document.querySelector('.board-panel').getBoundingClientRect().width - document.querySelector('.board-wrap').getBoundingClientRect().width) < 2`),
      'the card fills the board',
    );
    await screenshot('62-board-card-expanded');
    await click('[data-panel-expand]');
    await waitFor(`!!document.querySelector('.board-panel') && !document.querySelector('.board-panel.expanded')`);
    await click('.panel-close');
    await waitFor(`!document.querySelector('.board-panel')`);
    // The board starts right after the side menu.
    assert.ok((await evaluate(`document.querySelector('.board-pane').getBoundingClientRect().x`)) < 60, 'board fills the window');
    // Cards can be connected from any of their four sides.
    assert.equal(await evaluate(`[...document.querySelector('.el-card-title').closest('[data-element-id]').children].filter(c => c.classList.contains('el-connect')).map(c => c.dataset.side).join(',')`), 'right,left,top,bottom');
    await screenshot('63-board-folders');
    await click('[data-rail-view="cards"]');
    await waitFor(`!!document.querySelector('.card-row')`);
    await click('[data-rail-view="whiteboards"]');
    await waitFor(`!!document.querySelector('.board-pane .board')`);
  }

  // ---- Backups, Markdown export, storage cleanup, board PNG, restore ----
  {
    const { readFileSync, readdirSync, existsSync: exists } = await import('node:fs');
    const backupsDir = join(work, 'backups');
    await evaluate(`window.tesellia.backup.update({ dir: ${JSON.stringify(backupsDir)} })`);
    await clickText('.rail-item', 'Vault');
    await waitFor(`!!document.querySelector('.vault-settings') && document.querySelector('.vault-settings').textContent.includes('Last backup')`);
    await clickText('.vault-settings button', 'Back up now');
    await waitFor(`document.querySelector('.vault-settings .terminal-alert')?.textContent.startsWith('Backed up')`);
    await waitFor(`document.querySelectorAll('.backup-list li').length === 1`);
    const zips = readdirSync(backupsDir).filter((n) => n.endsWith('.zip'));
    assert.equal(zips.length, 1);
    assert.match(zips[0], /^Research-\d{8}-\d{6}\.zip$/);
    await screenshot('27-vault-settings');

    // Markdown export (the folder dialog answers with the test folder).
    await clickText('.vault-settings button', 'Export as Markdown');
    await waitFor(`document.querySelector('.vault-settings .terminal-alert')?.textContent.startsWith('Exported')`);
    const exportDir = join(TEST_DIALOGS, readdirSync(TEST_DIALOGS).find((n) => n.startsWith('Research export')));
    const read = (p) => readFileSync(join(exportDir, p), 'utf8');
    const zettel = read('cards/Zettelkasten.md');
    assert.match(zettel, /^---\ntitle: Zettelkasten\n/);
    assert.match(zettel, /\[\[Spaced repetition \(SRS\)\]\]/, 'card links become wiki links with current titles');
    assert.match(read('cards/T table.md'), /\| Name \|/);
    assert.match(read('cards/T math.md'), /\$\$\nE = mc\^2\n\$\$/);
    assert.match(read('cards/T code.md'), /```javascript\nlet answer = 42;/);
    assert.match(read('cards/T callout.md'), /> \[!TIP\]\n> Heads up/);
    const learning = read('cards/Whiteboards.md');
    assert.match(learning, /tags:\n {2}- learning/);
    assert.match(learning, /Status: Mastered/, 'tag properties exported');
    assert.match(read('cards/Attention paper.md'), /## Highlights\n\n[\s\S]*> self attention\n> — p\. 1/);
    assert.match(read('cards/Imported note.md'), /!\[[^\]]*\]\(\.\.\/assets\/[^)]+\.png\)/, 'images point at exported assets');
    assert.ok(readdirSync(join(exportDir, 'journal')).length >= 1);
    assert.match(read('whiteboards/Thesis.md'), /- \[\[Zettelkasten\]\]/);
    assert.ok(readdirSync(join(exportDir, 'assets')).length >= 3, 'attachments copied');
    assert.match(read('README.md'), /cards in `cards\/`/);

    // Storage: an unreferenced file is offered for cleanup and removed.
    await evaluate(`window.tesellia.files.importData('stray.txt', new TextEncoder().encode('nobody uses me'))`);
    await clickText('.rail-item', 'Trash');
    await clickText('.rail-item', 'Vault');
    await waitFor(`/unused file/.test(document.querySelector('.vault-settings').textContent)`);
    const before = (await evaluate(`window.tesellia.storage.orphans()`)).length;
    assert.ok(before >= 1);
    await clickText('.vault-settings button', 'Clean up'); // confirm() is auto-accepted by the test
    await waitFor(`document.querySelector('.vault-settings .terminal-alert')?.textContent.startsWith('Deleted')`);
    assert.equal((await evaluate(`window.tesellia.storage.orphans()`)).length, 0);

    // Whiteboard as PNG.
    await clickText('.rail-item', 'Whiteboards');
    if (!(await evaluate(`!!document.querySelector('.board-tile')`))) await clickText('.rail-item', 'Whiteboards');
    await clickText('.board-tile', 'Thesis');
    await waitFor(`!!document.querySelector('.board')`);
    await clickText('.board-toolbar button', 'PNG');
    await waitFor(`document.querySelector('.board-error')?.textContent.includes('Saved the whiteboard')`);
    const png = readFileSync(join(TEST_DIALOGS, 'Thesis.png'));
    assert.deepEqual([...png.subarray(1, 4)], [0x50, 0x4e, 0x47], 'a PNG file');
    assert.ok(png.length > 10000);

    // Restore the backup as a new vault and switch to it.
    await clickText('.rail-item', 'Vault');
    await waitFor(`document.querySelectorAll('.backup-list li').length === 1`);
    await clickText('.backup-list button', 'Restore');
    await waitFor(`!!document.querySelector('.restore-form input')`);
    await clickText('.restore-form button', 'Choose folder and restore');
    await waitFor(`document.querySelector('.workspace')?.dataset.vault.startsWith('Research (restored')`);
    const restored = await evaluate(`window.tesellia.vault.current()`);
    assert.ok(exists(join(restored.path, '.tesellia', 'tesellia.db')));
    assert.ok((await evaluate(`window.tesellia.cards.list()`)).some((c) => c.title === 'Zettelkasten'), 'restored vault has the cards');
    assert.ok((await evaluate(`window.tesellia.boards.list()`)).some((b) => b.name === 'Thesis'));
  }

  // Errors come back as clean messages.
  const msg = await evaluate(`window.tesellia.vaults.create('/nonexistent-dir', 'X').catch(e => e.message)`);
  assert.match(msg, /does not exist/);

  console.log(`e2e ok — screenshots in ${outDir}`);
} catch (e) {
  await screenshot('FAILED').catch(() => {});
  throw e;
} finally {
  web.close();
  ws.close();
  app.kill();
  await sleep(300);
  rmSync(work, { recursive: true, force: true });
}
