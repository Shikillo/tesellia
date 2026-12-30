// Quick capture: a global shortcut opens a small window to jot something down
// without switching to Tesellia; it goes to today's journal or into a new card.
'use strict';

const { BrowserWindow, globalShortcut, ipcMain, Notification } = require('electron');
const path = require('node:path');

function create({ prefs, pickVault, onWrite, indexHtml, devUrl, icon }) {
  let win = null;
  let registered = null;
  let mdkit = null;
  const md = () => (mdkit ??= require('./gen/mdkit.cjs'));

  function open() {
    if (win && !win.isDestroyed()) {
      win.show();
      win.focus();
      win.webContents.send('capture:shown');
      return;
    }
    win = new BrowserWindow({
      width: 560,
      height: 260,
      resizable: true,
      minimizable: false,
      maximizable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      show: false,
      title: 'Quick capture — Tesellia',
      ...(icon ? { icon } : {}),
      webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        spellcheck: true,
      },
    });
    win.setMenuBarVisibility(false);
    win.once('ready-to-show', () => win.show());
    win.on('blur', () => {
      // Clicking elsewhere puts it away (unless tests are driving it).
      if (!process.env.TESELLIA_TEST_DIALOG_DIR && win && !win.isDestroyed()) win.hide();
    });
    win.on('closed', () => (win = null));
    if (devUrl) win.loadURL(`${devUrl}#quick-capture`);
    else win.loadFile(indexHtml, { hash: 'quick-capture' });
  }

  function applyShortcut() {
    const p = prefs.get();
    if (registered) {
      globalShortcut.unregister(registered);
      registered = null;
    }
    if (!p.quickCapture) return { ok: true };
    try {
      if (globalShortcut.register(p.quickCaptureKey, open)) {
        registered = p.quickCaptureKey;
        return { ok: true };
      }
      return { ok: false, error: `${p.quickCaptureKey} is used by another app` };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }

  const localDate = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

  ipcMain.handle('capture:info', () => {
    const ctx = pickVault();
    return { ok: true, value: { vault: ctx ? ctx.vault.info.name : null } };
  });

  ipcMain.handle('capture:save', (_e, text, target) => {
    try {
      const ctx = pickVault();
      if (!ctx) throw new Error('Open a vault in Tesellia first.');
      const body = String(text ?? '').trim();
      if (!body) throw new Error('Nothing to save.');
      if (body.length > 200_000) throw new Error('That is too long for a quick note.');
      const v = ctx.vault;
      const titles = () => new Map(v.listCards({}).map((c) => [c.title.toLowerCase(), c]));
      let map = null;
      const cardId = (title) => {
        map ??= titles();
        const c = map.get(title.toLowerCase());
        return c ? { id: c.id, title: c.title } : null;
      };
      let saved;
      if (target === 'card') {
        const lines = body.split('\n');
        const title = lines[0].replace(/^#+\s*/, '').trim().slice(0, 200);
        const doc = md().markdownToDoc(lines.slice(1).join('\n').trim(), { cardId });
        const card = v.createCard({ title, content: JSON.stringify(doc), plainText: md().docPlainText(doc) });
        saved = { kind: 'card', id: card.id, title: card.title };
      } else {
        const date = localDate();
        const e = v.getJournal(date);
        const cur = e?.content ? JSON.parse(e.content) : { type: 'doc', content: [] };
        const keep = (cur.content ?? []).filter((n, _i, all) => !(all.length === 1 && n.type === 'paragraph' && !n.content));
        const extra = md().markdownToDoc(body, { cardId });
        const doc = { type: 'doc', content: [...keep, ...extra.content] };
        v.saveJournal(date, JSON.stringify(doc), md().docPlainText(doc));
        saved = { kind: 'journal', date };
      }
      onWrite(ctx);
      return { ok: true, value: saved };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('capture:close', () => {
    if (win && !win.isDestroyed()) win.hide();
    return { ok: true, value: null };
  });

  return {
    open,
    applyShortcut,
    isCaptureWindow: (wc) => !!win && !win.isDestroyed() && win.webContents.id === wc.id,
    dispose: () => globalShortcut.unregisterAll(),
  };
}

/** A system notification, if the user allows them. */
function notify(prefs, title, body) {
  if (!prefs.get().notifications || !Notification.isSupported()) return;
  new Notification({ title, body, silent: true }).show();
}

module.exports = { create, notify };
