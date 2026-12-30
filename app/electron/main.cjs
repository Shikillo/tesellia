// Electron main process: windows, menus, dialogs, and a narrow IPC surface
// over the Rust core. One vault per window; no network, no accounts.
'use strict';

const { app, BrowserWindow, Menu, dialog, ipcMain, protocol, session, shell, webContents } = require('electron');
const os = require('node:os');
const { pathToFileURL, fileURLToPath } = require('node:url');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');

const { Vault, SCHEMA_VERSION } = require(path.join(__dirname, '..', 'core', 'tesellia_core.node'));
const Preferences = require('./preferences.cjs');
const Programs = require('./programs.cjs');
const LocalApi = require('./localApi.cjs');
const QuickCapture = require('./quickCapture.cjs');
let lastFocusedId = null;
/** The vault of the window used last (or the one named). */
function pickVault(wanted) {
  const open = [...contexts.values()].filter((c) => c.vault && !c.win.isDestroyed());
  if (wanted) return open.find((c) => c.vault.info.name.toLowerCase() === String(wanted).toLowerCase() || c.vault.info.path === wanted) ?? null;
  return open.find((c) => c.win.webContents.id === lastFocusedId) ?? open[0] ?? null;
}
/** Writes made outside a window's own renderer (API, quick capture): tell it to refresh. */
function notifyWrite(ctx) {
  if (!ctx.win.isDestroyed()) ctx.win.webContents.send('vault:externalChange');
}
const localApi = LocalApi.create({ userDataDir: () => app.getPath('userData'), version: app.getVersion(), pickVault, onWrite: notifyWrite });
let quickCapture = null;
const prefs = Preferences.create(() => app.getPath('userData'));
const ICON = path.join(__dirname, '..', 'build', 'icon.png');

const DEV_URL = process.env.VITE_DEV_SERVER_URL;
const INDEX_HTML = path.join(__dirname, '..', 'dist', 'index.html');

const APP_NAME = 'Tesellia';
app.setName(APP_NAME);

// tesellia-file://f/<fileId> serves vault attachments (images, PDFs, media) to the renderer.
const FILE_SCHEMES = ['tesellia-file'];
protocol.registerSchemesAsPrivileged([
  ...FILE_SCHEMES.map((scheme) => ({
    scheme,
    // corsEnabled: the app page (file://) may fetch() attachments, e.g. PDF.js loading a PDF.
    // Note for M5: embedded web views must use a separate session so web pages can't read this scheme.
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
  })),
  // Programs (user code) and their libraries, loaded in sandboxed iframes.
  { scheme: Programs.SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);
// Isolated profile for tests/dev: TESELLIA_USER_DATA=/some/dir.
const userDataOverride = process.env.TESELLIA_USER_DATA;
// Tests only: folder/save dialogs answer with this folder instead of asking.
const TEST_DIALOG_DIR = process.env.TESELLIA_TEST_DIALOG_DIR;
if (userDataOverride) app.setPath('userData', userDataOverride);

// ---- recent vaults (userData/vaults.json) --------------------------------

const registryPath = () => path.join(app.getPath('userData'), 'vaults.json');

function readRegistry() {
  try {
    const data = JSON.parse(fs.readFileSync(registryPath(), 'utf8'));
    return { recent: Array.isArray(data.recent) ? data.recent : [], lastOpened: data.lastOpened ?? null };
  } catch {
    return { recent: [], lastOpened: null };
  }
}

function writeRegistry(reg) {
  const file = registryPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file + '.tmp', JSON.stringify(reg, null, 2));
  fs.renameSync(file + '.tmp', file);
}

function rememberVault(info) {
  const reg = readRegistry();
  reg.recent = [
    { path: info.path, name: info.name, openedAt: Date.now() },
    ...reg.recent.filter((r) => r.path !== info.path),
  ].slice(0, 20);
  reg.lastOpened = info.path;
  writeRegistry(reg);
}

// ---- windows ---------------------------------------------------------------

/** webContents.id -> { win, vault } */
const contexts = new Map();

function findWindowForVault(vaultPath) {
  for (const ctx of contexts.values()) {
    if (ctx.vault && ctx.vault.info.path === vaultPath) return ctx;
  }
  return null;
}

function createWindow(vaultPath, state) {
  const b = state?.bounds;
  const win = new BrowserWindow({
    width: b?.width ?? 1320,
    height: b?.height ?? 860,
    ...(b && Number.isFinite(b.x) && Number.isFinite(b.y) ? { x: b.x, y: b.y } : {}),
    ...(fs.existsSync(ICON) ? { icon: ICON } : {}),
    minWidth: 640,
    minHeight: 480,
    show: false,
    title: APP_NAME,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: true,
      plugins: true, // Chromium's built-in PDF viewer for PDF attachments
      webviewTag: true, // in-app browser tabs (locked down in will-attach-webview)
    },
  });
  const id = win.webContents.id;
  const ctx = { win, vault: null };
  contexts.set(id, ctx);
  ctx.track = prefs.track(win, () => ctx.vault?.info.path);
  win.on('focus', () => (lastFocusedId = id));
  lastFocusedId = id;
  if (state?.maximized) win.maximize();
  win.webContents.on('did-finish-load', () => win.webContents.setZoomFactor(prefs.get().zoom));
  win.webContents.on('context-menu', (_e, params) => showContextMenu(win, params));

  if (vaultPath) {
    try {
      openVaultIn(ctx, vaultPath);
    } catch (e) {
      console.error(`could not reopen ${vaultPath}: ${e.message}`);
    }
  }

  win.once('ready-to-show', () => win.show());
  // Automatic backups: shortly after a vault opens, then hourly checks.
  const backupTimer = setInterval(() => void autoBackup(ctx), 60 * 60 * 1000);
  // Changes made by other programs (the command-line tool) show up in SQLite's
  // data_version; tell the window so it can reload what it shows.
  const watchTimer = setInterval(() => checkExternalChange(ctx), 1500);
  win.on('closed', () => {
    clearInterval(backupTimer);
    clearInterval(watchTimer);
    closeVaultIn(ctx);
    contexts.delete(id);
  });

  // The app is a single local page: block navigation, send links to the OS browser.
  win.webContents.on('will-navigate', (event, url) => {
    if (!isAppUrl(url)) {
      event.preventDefault();
      openExternal(url);
    }
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: 'deny' };
  });

  if (DEV_URL) win.loadURL(DEV_URL);
  else win.loadFile(INDEX_HTML);
  return win;
}

function isAppUrl(url) {
  return DEV_URL ? url.startsWith(DEV_URL) : url.startsWith('file://');
}

function openExternal(url) {
  if (/^(https?|mailto):/i.test(url)) shell.openExternal(url);
}

function checkExternalChange(ctx) {
  if (!ctx.vault || ctx.win.isDestroyed()) return;
  try {
    const v = ctx.vault.dataVersion();
    if (ctx.dataVersion !== undefined && v !== ctx.dataVersion) ctx.win.webContents.send('vault:externalChange');
    ctx.dataVersion = v;
  } catch {
    /* vault closing */
  }
}

function openVaultIn(ctx, vaultPath) {
  const vault = Vault.open(vaultPath);
  closeVaultIn(ctx);
  ctx.vault = vault;
  ctx.dataVersion = undefined;
  rememberVault(vault.info);
  ctx.win.setTitle(`${vault.info.name} — ${APP_NAME}`);
  ctx.track?.();
  if (!process.env.TESELLIA_NO_AUTO_BACKUP) setTimeout(() => void autoBackup(ctx), 15000);
  return vault.info;
}

function closeVaultIn(ctx) {
  if (!ctx.vault) return;
  try {
    ctx.vault.close();
  } catch (e) {
    console.error('error closing vault:', e.message);
  }
  ctx.vault = null;
  if (!ctx.win.isDestroyed()) {
    ctx.win.setTitle(APP_NAME);
    ctx.track?.();
  }
}

/** Right-click menu: spelling suggestions, clipboard, links, "search cards for…". */
function showContextMenu(win, params) {
  const items = [];
  const wc = win.webContents;
  if (params.misspelledWord) {
    for (const s of params.dictionarySuggestions.slice(0, 6)) items.push({ label: s, click: () => wc.replaceMisspelling(s) });
    if (!params.dictionarySuggestions.length) items.push({ label: 'No suggestions', enabled: false });
    items.push({ label: 'Add to Dictionary', click: () => wc.session.addWordToSpellCheckerDictionary(params.misspelledWord) });
    items.push({ type: 'separator' });
  }
  if (params.linkURL && /^(https?|mailto):/i.test(params.linkURL)) {
    items.push({ label: 'Open Link in Browser', click: () => openExternal(params.linkURL) });
    items.push({ label: 'Copy Link', click: () => require('electron').clipboard.writeText(params.linkURL) });
    items.push({ type: 'separator' });
  }
  if (params.isEditable) {
    items.push({ role: 'undo', enabled: params.editFlags.canUndo }, { role: 'redo', enabled: params.editFlags.canRedo }, { type: 'separator' });
    items.push({ role: 'cut', enabled: params.editFlags.canCut }, { role: 'copy', enabled: params.editFlags.canCopy }, { role: 'paste', enabled: params.editFlags.canPaste });
    items.push({ role: 'selectAll' });
  } else if (params.selectionText) {
    items.push({ role: 'copy' });
  }
  const text = params.selectionText?.trim();
  if (text && text.length <= 200) {
    items.push({ type: 'separator' }, { label: `Search Cards for “${text.length > 30 ? text.slice(0, 30) + '…' : text}”`, click: () => wc.send('menu:search-text', text) });
  }
  while (items.length && items[items.length - 1].type === 'separator') items.pop();
  if (items.length) Menu.buildFromTemplate(items).popup({ window: win });
}

// ---- IPC -------------------------------------------------------------------
// Every handler returns { ok, value } or { ok: false, error } so the renderer
// gets clean error messages; the preload turns failures back into throws.

function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    const ctx = contexts.get(event.sender.id);
    if (!ctx) return { ok: false, error: 'unknown window' };
    try {
      return { ok: true, value: await fn(ctx, ...args) };
    } catch (e) {
      return { ok: false, error: e?.message ?? String(e) };
    }
  });
}

function str(value, name) {
  if (typeof value !== 'string') throw new Error(`${name} must be a string`);
  return value;
}

function requireVault(ctx) {
  if (!ctx.vault) throw new Error('no vault is open in this window');
  return ctx.vault;
}

function cardInput(input) {
  const out = {};
  for (const key of ['title', 'content', 'plainText', 'fileId', 'docText', 'url', 'webMeta']) {
    if (input?.[key] !== undefined) out[key] = str(input[key], key);
  }
  return out;
}

handle('app:info', () => ({ version: app.getVersion(), schemaVersion: SCHEMA_VERSION, platform: process.platform }));

handle('vaults:recent', () =>
  readRegistry().recent.map((r) => ({ ...r, missing: !Vault.isVault(r.path) })),
);

handle('vaults:forget', (_ctx, vaultPath) => {
  const reg = readRegistry();
  reg.recent = reg.recent.filter((r) => r.path !== str(vaultPath, 'path'));
  if (reg.lastOpened === vaultPath) reg.lastOpened = null;
  writeRegistry(reg);
});

handle('vaults:chooseFolder', async (ctx, purpose) => {
  if (TEST_DIALOG_DIR) return (fs.mkdirSync(TEST_DIALOG_DIR, { recursive: true }), TEST_DIALOG_DIR);
  const result = await dialog.showOpenDialog(ctx.win, {
    title: purpose === 'open' ? 'Open vault folder' : 'Choose where to create the vault',
    properties: ['openDirectory', 'createDirectory'],
  });
  return result.canceled ? null : result.filePaths[0];
});

handle('vaults:create', (ctx, parent, name) => {
  const vault = Vault.create(str(parent, 'parent'), str(name, 'name'));
  vault.close();
  return openVaultIn(ctx, vault.info.path);
});

// Returns the vault info, or { focusedOther: true } if another window already has it.
handle('vaults:open', (ctx, vaultPath) => {
  const resolved = fs.realpathSync(str(vaultPath, 'path'));
  const other = findWindowForVault(resolved);
  if (other && other !== ctx) {
    other.win.focus();
    return { focusedOther: true };
  }
  return openVaultIn(ctx, resolved);
});

handle('vault:current', (ctx) => (ctx.vault ? ctx.vault.info : null));
handle('vault:close', (ctx) => {
  closeVaultIn(ctx);
  const reg = readRegistry();
  reg.lastOpened = null;
  writeRegistry(reg);
});
handle('vault:reveal', (ctx) => shell.openPath(requireVault(ctx).info.path));

function listOptions(opts) {
  const out = {};
  if (opts?.limit !== undefined) out.limit = Number(opts.limit);
  if (opts?.tagId) out.tagId = str(opts.tagId, 'tagId');
  if (opts?.sort) out.sort = str(opts.sort, 'sort');
  if (opts?.trashed !== undefined) out.trashed = Boolean(opts.trashed);
  if (opts?.kind) out.kind = str(opts.kind, 'kind');
  return out;
}

handle('cards:list', (ctx, opts) => requireVault(ctx).listCards(listOptions(opts)));
handle('cards:search', (ctx, query, opts) => requireVault(ctx).searchCards(str(query, 'query'), listOptions(opts)));
handle('cards:get', (ctx, id) => requireVault(ctx).getCard(str(id, 'id')));
handle('cards:create', (ctx, input) => requireVault(ctx).createCard(cardInput(input)));
handle('cards:update', (ctx, id, patch) => requireVault(ctx).updateCard(str(id, 'id'), cardInput(patch)));
handle('cards:trash', (ctx, id) => requireVault(ctx).trashCard(str(id, 'id')));
handle('cards:setMediaPosition', (ctx, id, position) =>
  requireVault(ctx).setMediaPosition(str(id, 'id'), num(position, 'position')),
);
handle('cards:restore', (ctx, id) => requireVault(ctx).restoreCard(str(id, 'id')));
handle('cards:deleteForever', (ctx, id) => requireVault(ctx).deleteCardForever(str(id, 'id')));
handle('cards:emptyTrash', (ctx) => requireVault(ctx).emptyTrash());
handle('cards:setTags', (ctx, id, names) => {
  if (!Array.isArray(names)) throw new Error('names must be an array');
  return requireVault(ctx).setCardTags(str(id, 'id'), names.map((n) => str(n, 'tag name')));
});

function rects(value) {
  if (!Array.isArray(value)) throw new Error('rects must be an array');
  return value.map((r) => {
    if (!Array.isArray(r) || r.length !== 4) throw new Error('each rect must be [x, y, w, h]');
    return r.map((n) => num(n, 'rect value'));
  });
}

handle('highlights:list', (ctx, cardId) => requireVault(ctx).listHighlights(str(cardId, 'cardId')));
handle('highlights:add', (ctx, cardId, input) =>
  requireVault(ctx).addHighlight(str(cardId, 'cardId'), {
    kind: optStr(input?.kind, 'kind'),
    data: optStr(input?.data, 'data'),
    page: num(input?.page, 'page'),
    rects: rects(input.rects),
    text: str(input.text ?? '', 'text'),
    color: optStr(input.color, 'color'),
    note: optStr(input.note, 'note'),
  }),
);
handle('highlights:update', (ctx, id, patch) =>
  requireVault(ctx).updateHighlight(str(id, 'id'), {
    color: optStr(patch?.color, 'color'),
    note: optStr(patch?.note, 'note'),
    derivedCardId: optStr(patch?.derivedCardId, 'derivedCardId'),
  }),
);
handle('highlights:delete', (ctx, id) => requireVault(ctx).deleteHighlight(str(id, 'id')));

handle('cards:backlinks', (ctx, id) => requireVault(ctx).listBacklinks(str(id, 'id')));

function selectOptions(value) {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) throw new Error('options must be an array');
  return value.map((o) => ({ id: str(o?.id ?? '', 'option id'), name: str(o?.name ?? '', 'option name'), color: optStr(o?.color, 'option color') }));
}

handle('props:list', (ctx, tagId) => requireVault(ctx).listTagProperties(str(tagId, 'tagId')));
handle('props:add', (ctx, tagId, input) =>
  requireVault(ctx).addTagProperty(str(tagId, 'tagId'), {
    name: str(input?.name, 'name'),
    kind: str(input?.kind, 'kind'),
    options: selectOptions(input.options),
    config: optStr(input?.config, 'config'),
  }),
);
handle('props:update', (ctx, id, patch) =>
  requireVault(ctx).updateTagProperty(str(id, 'id'), {
    name: optStr(patch?.name, 'name'),
    options: selectOptions(patch?.options),
    position: optNum(patch?.position, 'position'),
    config: optStr(patch?.config, 'config'),
  }),
);
handle('props:delete', (ctx, id) => requireVault(ctx).deleteTagProperty(str(id, 'id')));
handle('props:set', (ctx, cardId, propertyId, value) =>
  requireVault(ctx).setCardProperty(str(cardId, 'cardId'), str(propertyId, 'propertyId'), value === null || value === undefined ? undefined : JSON.stringify(value)),
);
handle('props:table', (ctx, tagId) => requireVault(ctx).getTagTable(str(tagId, 'tagId')));
handle('props:forCard', (ctx, cardId) => requireVault(ctx).getCardProperties(str(cardId, 'cardId')));
handle('props:refs', (ctx, cardId) => requireVault(ctx).listRelationRefs(str(cardId, 'cardId')));

handle('api:status', () => localApi.status());
handle('api:configure', (_ctx, patch) => {
  if (!patch || typeof patch !== 'object') throw new Error('invalid settings');
  return localApi.configure(patch);
});
handle('prefs:get', () => prefs.get());
handle('prefs:set', (_ctx, patch) => {
  const next = prefs.set(patch);
  const r = quickCapture?.applyShortcut();
  if (r && !r.ok) throw new Error(`Saved, but the shortcut could not be set: ${r.error}`);
  return next;
});
handle('capture:open', () => quickCapture?.open());
handle('window:toggleFullScreen', (ctx) => ctx.win.setFullScreen(!ctx.win.isFullScreen()));
handle('prefs:languages', () => prefs.spellLanguages());

handle('programs:get', (ctx, cardId) => requireVault(ctx).getProgram(str(cardId, 'cardId')));
handle('programs:create', (ctx, title, language, source, css, files) =>
  requireVault(ctx).createProgram(optStr(title, 'title') ?? '', str(language, 'language'), str(source, 'source'), css == null ? null : str(css, 'css'), files == null ? null : str(files, 'files')),
);
handle('programs:save', (ctx, cardId, language, source, css, files) =>
  requireVault(ctx).saveProgram(str(cardId, 'cardId'), str(language, 'language'), str(source, 'source'), str(css ?? '', 'css'), files == null ? null : str(files, 'files')),
);
handle('programs:setInputs', (ctx, cardId, inputs) => requireVault(ctx).setProgramInputs(str(cardId, 'cardId'), str(inputs, 'inputs')));
handle('programs:setData', (ctx, cardId, data) => requireVault(ctx).setProgramData(str(cardId, 'cardId'), str(data, 'data')));
handle('programs:stage', (_ctx, run) => {
  if (!run || typeof run !== 'object') throw new Error('invalid program run');
  return Programs.stage(run);
});
handle('programs:kill', (ctx, token) => Programs.kill(ctx.win.webContents, str(token, 'token')));

handle('views:list', (ctx) => requireVault(ctx).listSavedViews());
handle('views:save', (ctx, id, name, config) =>
  requireVault(ctx).saveView(id == null ? null : str(id, 'id'), name == null ? null : str(name, 'name'), config == null ? null : str(config, 'config')),
);
handle('views:delete', (ctx, id) => requireVault(ctx).deleteView(str(id, 'id')));
handle('views:reorder', (ctx, ids) => {
  if (!Array.isArray(ids)) throw new Error('ids must be a list');
  return requireVault(ctx).reorderViews(ids.map((x) => str(x, 'id')));
});

handle('tags:list', (ctx) => requireVault(ctx).listTags());
handle('tags:create', (ctx, name) => requireVault(ctx).createTag(str(name, 'name')));
handle('tags:rename', (ctx, id, name) => requireVault(ctx).renameTag(str(id, 'id'), str(name, 'name')));
handle('tags:setColor', (ctx, id, color) =>
  requireVault(ctx).setTagColor(str(id, 'id'), color == null ? undefined : str(color, 'color')),
);
handle('tags:delete', (ctx, id) => requireVault(ctx).deleteTag(str(id, 'id')));

function num(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${name} must be a finite number`);
  return value;
}

function optNum(value, name) {
  return value === undefined || value === null ? undefined : num(value, name);
}

function optStr(value, name) {
  return value === undefined || value === null ? undefined : str(value, name);
}

function strArray(value, name) {
  if (!Array.isArray(value)) throw new Error(`${name} must be an array`);
  return value.map((v) => str(v, name));
}

function elementInput(input) {
  return {
    kind: str(input?.kind, 'kind'),
    x: num(input.x, 'x'),
    y: num(input.y, 'y'),
    w: optNum(input.w, 'w'),
    h: optNum(input.h, 'h'),
    text: optStr(input.text, 'text'),
    color: optStr(input.color, 'color'),
    cardId: optStr(input.cardId, 'cardId'),
    refWhiteboardId: optStr(input.refWhiteboardId, 'refWhiteboardId'),
    fileId: optStr(input.fileId, 'fileId'),
    id: optStr(input.id, 'id'),
  };
}

function elementPatch(p) {
  return {
    id: str(p?.id, 'id'),
    x: optNum(p.x, 'x'),
    y: optNum(p.y, 'y'),
    w: optNum(p.w, 'w'),
    h: optNum(p.h, 'h'),
    autoHeight: p.autoHeight === undefined ? undefined : Boolean(p.autoHeight),
    z: optNum(p.z, 'z'),
    text: optStr(p.text, 'text'),
    color: optStr(p.color, 'color'),
  };
}

handle('boards:list', (ctx, trashed) => requireVault(ctx).listWhiteboards(Boolean(trashed)));
handle('boards:create', (ctx, name) => requireVault(ctx).createWhiteboard(str(name ?? '', 'name')));
handle('boards:get', (ctx, id) => requireVault(ctx).getWhiteboard(str(id, 'id')));
handle('boards:rename', (ctx, id, name) => requireVault(ctx).renameWhiteboard(str(id, 'id'), str(name, 'name')));
handle('boards:setViewport', (ctx, id, x, y, zoom) =>
  requireVault(ctx).setWhiteboardViewport(str(id, 'id'), num(x, 'x'), num(y, 'y'), num(zoom, 'zoom')),
);
handle('boards:trash', (ctx, id) => requireVault(ctx).trashWhiteboard(str(id, 'id')));
handle('boards:restore', (ctx, id) => requireVault(ctx).restoreWhiteboard(str(id, 'id')));
handle('boards:deleteForever', (ctx, id) => requireVault(ctx).deleteWhiteboardForever(str(id, 'id')));
handle('boards:forCard', (ctx, cardId) => requireVault(ctx).whiteboardsForCard(str(cardId, 'cardId')));
handle('boards:addElement', (ctx, boardId, input) =>
  requireVault(ctx).addElement(str(boardId, 'boardId'), elementInput(input)),
);
handle('boards:updateElements', (ctx, boardId, patches) => {
  if (!Array.isArray(patches)) throw new Error('patches must be an array');
  return requireVault(ctx).updateElements(str(boardId, 'boardId'), patches.map(elementPatch));
});
handle('boards:deleteElements', (ctx, boardId, ids) =>
  requireVault(ctx).deleteElements(str(boardId, 'boardId'), strArray(ids, 'ids')),
);
handle('boards:addConnection', (ctx, boardId, fromId, toId, opts) =>
  requireVault(ctx).addConnection(str(boardId, 'boardId'), str(fromId, 'fromId'), str(toId, 'toId'), {
    id: optStr(opts?.id, 'id'),
    label: optStr(opts?.label, 'label'),
    color: optStr(opts?.color, 'color'),
    style: optStr(opts?.style, 'style'),
  }),
);
handle('boards:updateConnection', (ctx, id, label, color, style) =>
  requireVault(ctx).updateConnection(str(id, 'id'), optStr(label, 'label'), optStr(color, 'color'), optStr(style, 'style')),
);
handle('boards:deleteConnections', (ctx, ids) => requireVault(ctx).deleteConnections(strArray(ids, 'ids')));

handle('journal:get', (ctx, date) => requireVault(ctx).getJournal(str(date, 'date')));
handle('journal:save', (ctx, date, content, plainText) =>
  requireVault(ctx).saveJournal(str(date, 'date'), str(content, 'content'), str(plainText, 'plainText')),
);
handle('journal:dates', (ctx, from, to) => requireVault(ctx).listJournalDates(str(from, 'from'), str(to, 'to')));
handle('journal:backlinks', (ctx, cardId) => requireVault(ctx).listJournalBacklinks(str(cardId, 'cardId')));
handle('cards:unlinkedMentions', (ctx, cardId) => requireVault(ctx).listUnlinkedMentions(str(cardId, 'cardId')));
handle('tasks:find', (ctx, query) => requireVault(ctx).findTasks(query && typeof query === 'object' ? query : undefined));
handle('tasks:setChecked', (ctx, source, refId, index, checked) => {
  if (!Number.isInteger(index) || index < 0) throw new Error('index must be a whole number');
  return requireVault(ctx).setTaskChecked(str(source, 'source'), str(refId, 'refId'), index, checked === true);
});
handle('settings:get', (ctx, key) => requireVault(ctx).getSetting(str(key, 'key')));
handle('settings:set', (ctx, key, value) => requireVault(ctx).setSetting(str(key, 'key'), value == null ? null : str(value, 'value')));

// ---- files ----------------------------------------------------------------

const FILE_ID = /^[0-9a-f-]{1,64}$/;

/** Find which open vault holds a file. File ids are UUIDv7, unique across vaults. */
function locateFile(id) {
  if (!FILE_ID.test(id)) return null;
  for (const ctx of contexts.values()) {
    if (!ctx.vault) continue;
    try {
      const filePath = ctx.vault.filePath(id);
      if (filePath) return { path: filePath, info: ctx.vault.getFile(id) };
    } catch {
      /* vault closing */
    }
  }
  return null;
}

/** Serve a vault file, honouring HTTP Range so media and PDFs can seek. */
async function serveFile(request) {
  const url = new URL(request.url);
  const found = url.hostname === 'f' ? locateFile(url.pathname.replace(/^\//, '')) : null;
  if (!found) return new Response('not found', { status: 404 });
  const { size } = await fs.promises.stat(found.path);
  const headers = {
    'Content-Type': found.info.mime,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=31536000, immutable', // ids are never reused
    'X-Content-Type-Options': 'nosniff',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Range',
    'Access-Control-Expose-Headers': 'Content-Range, Content-Length, Accept-Ranges',
  };
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (request.method === 'HEAD') return new Response(null, { status: 200, headers: { ...headers, 'Content-Length': String(size) } });

  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') ?? '');
  if (range && (range[1] || range[2])) {
    let start = range[1] ? Number(range[1]) : size - Number(range[2]);
    let end = range[1] && range[2] ? Number(range[2]) : size - 1;
    start = Math.max(0, start);
    end = Math.min(end, size - 1);
    if (start > end || start >= size) {
      return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${size}` } });
    }
    const stream = Readable.toWeb(fs.createReadStream(found.path, { start, end }));
    return new Response(stream, {
      status: 206,
      headers: { ...headers, 'Content-Length': String(end - start + 1), 'Content-Range': `bytes ${start}-${end}/${size}` },
    });
  }
  return new Response(Readable.toWeb(fs.createReadStream(found.path)), {
    status: 200,
    headers: { ...headers, 'Content-Length': String(size) },
  });
}

const IMPORT_FILTERS = {
  any: [{ name: 'All files', extensions: ['*'] }],
  images: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif', 'bmp'] }],
  documents: [
    {
      name: 'Documents, images and media',
      extensions: ['md', 'markdown', 'txt', 'pdf', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'mp3', 'm4a', 'wav', 'ogg', 'flac', 'mp4', 'm4v', 'webm', 'mov'],
    },
    { name: 'All files', extensions: ['*'] },
  ],
  notes: [
    { name: 'Notes, PDFs, images and media', extensions: ['md', 'markdown', 'txt', 'pdf', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'mp3', 'm4a', 'wav', 'ogg', 'flac', 'mp4', 'm4v', 'webm', 'mov'] },
  ],
};

handle('files:choose', async (ctx, kind) => {
  const result = await dialog.showOpenDialog(ctx.win, {
    title: 'Import',
    properties: ['openFile', 'multiSelections'],
    filters: IMPORT_FILTERS[kind] ?? IMPORT_FILTERS.any,
  });
  return result.canceled ? [] : result.filePaths;
});
handle('files:import', (ctx, filePath) => requireVault(ctx).importFile(str(filePath, 'path')));
handle('files:importData', (ctx, name, data) => {
  if (!(data instanceof Uint8Array)) throw new Error('data must be bytes');
  return requireVault(ctx).importFileData(str(name, 'name'), Buffer.from(data.buffer, data.byteOffset, data.byteLength));
});
handle('files:info', (ctx, id) => requireVault(ctx).getFile(str(id, 'id')));
handle('files:readText', async (ctx, id) => {
  const filePath = requireVault(ctx).filePath(str(id, 'id'));
  if (!filePath) throw new Error('file not found');
  const { size } = await fs.promises.stat(filePath);
  if (size > 10 * 1024 * 1024) throw new Error('text file is larger than 10 MB');
  return fs.promises.readFile(filePath, 'utf8');
});
handle('files:open', async (ctx, id) => {
  const filePath = requireVault(ctx).filePath(str(id, 'id'));
  if (!filePath) throw new Error('file not found');
  const error = await shell.openPath(filePath);
  if (error) throw new Error(error);
});
handle('files:reveal', (ctx, id) => {
  const filePath = requireVault(ctx).filePath(str(id, 'id'));
  if (!filePath) throw new Error('file not found');
  shell.showItemInFolder(filePath);
});

// ---- web pages (in-app browser) ------------------------------------------------
//
// Web pages run in <webview> guests on their own session ("persist:web"). That session
// has no handler for tesellia-file://, no preload, no Node, a sandbox,
// and permissions denied by default — pages can't reach the vault or the app.

const WEB_PARTITION = 'persist:web';
const WEB_UA = app.userAgentFallback.replace(/\s(Tesellia|tesellia|Electron)\/\S+/g, '');
const ALLOWED_WEB_PERMISSIONS = new Set(['fullscreen', 'clipboard-sanitized-write']);

/** file:// URLs are only allowed for archived pages (.mhtml) inside an open vault's files folder. */
function isArchivedPageUrl(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'file:') return false;
    const p = fs.realpathSync(fileURLToPath(u));
    if (!/\.(mhtml|mht)$/i.test(p)) return false;
    for (const ctx of contexts.values()) {
      if (ctx.vault && p.startsWith(fs.realpathSync(ctx.vault.filesDir) + path.sep)) return true;
    }
  } catch {
    /* not a file url, or missing */
  }
  return false;
}

function isAllowedWebUrl(url) {
  return /^https?:\/\//i.test(url) || url === 'about:blank' || isArchivedPageUrl(url);
}

/** webContents used only to take page screenshots: never download anything. */
const captureContents = new Set();

function setupWebSession() {
  const ses = session.fromPartition(WEB_PARTITION);
  ses.setUserAgent(WEB_UA);
  ses.on('will-download', (event, _item, wc) => {
    if (wc && captureContents.has(wc.id)) event.preventDefault();
  });
  ses.setPermissionRequestHandler((_wc, permission, cb) => cb(ALLOWED_WEB_PERMISSIONS.has(permission)));
  ses.setPermissionCheckHandler((_wc, permission) => ALLOWED_WEB_PERMISSIONS.has(permission));
}

app.on('web-contents-created', (_event, contents) => {
  // Lock down every <webview> before it is created.
  contents.on('will-attach-webview', (event, webPreferences, params) => {
    delete webPreferences.preload;
    webPreferences.nodeIntegration = false;
    webPreferences.nodeIntegrationInSubFrames = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
    webPreferences.webSecurity = true;
    webPreferences.allowRunningInsecureContent = false;
    if (params.partition !== WEB_PARTITION || !isAllowedWebUrl(params.src || 'about:blank')) event.preventDefault();
  });
  contents.on('did-attach-webview', (_e, guest) => {
    // Pop-ups and target=_blank open as new in-app tabs.
    guest.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) contents.send('web:open-tab', url);
      return { action: 'deny' };
    });
    guest.on('will-navigate', (event, url) => {
      if (!isAllowedWebUrl(url)) event.preventDefault();
    });
    guest.on('will-redirect', (event, url) => {
      if (!isAllowedWebUrl(url)) event.preventDefault();
    });
  });
});

/** Fetch an http(s) URL with redirect, time and size limits. Returns the (possibly truncated) body. */
async function fetchLimited(url, { maxBytes, accept }) {
  let current = url;
  for (let hop = 0; hop <= 5; hop++) {
    const u = new URL(current);
    if (!/^https?:$/.test(u.protocol)) throw new Error('only http(s) URLs can be fetched');
    const res = await fetch(current, {
      redirect: 'manual',
      signal: AbortSignal.timeout(15000),
      headers: { 'user-agent': WEB_UA, accept },
    });
    const location = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && location) {
      current = new URL(location, current).href;
      continue;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.length;
    }
    reader.cancel().catch(() => {});
    return { buffer: Buffer.concat(chunks).subarray(0, maxBytes), contentType: res.headers.get('content-type') ?? '', finalUrl: current };
  }
  throw new Error('too many redirects');
}

function decodeEntities(s) {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

/** Title, description, site name, preview image and icon from a page's HTML head. */
function parseMeta(html, baseUrl) {
  const attrs = (tag) => {
    const out = {};
    for (const m of tag.matchAll(/([a-zA-Z:_-]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/g)) out[m[1].toLowerCase()] = decodeEntities(m[3] ?? m[4] ?? m[5] ?? '');
    return out;
  };
  const meta = {};
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const a = attrs(m[0]);
    const key = (a.property || a.name || '').toLowerCase();
    if (key && a.content && !(key in meta)) meta[key] = a.content.trim();
  }
  const links = [...html.matchAll(/<link\b[^>]*>/gi)].map((m) => attrs(m[0]));
  const abs = (href) => {
    try {
      const u = new URL(href, baseUrl);
      return /^https?:$/.test(u.protocol) ? u.href : null;
    } catch {
      return null;
    }
  };
  const titleTag = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1];
  const icon = links.find((l) => /(^|\s)(icon|shortcut icon|apple-touch-icon)(\s|$)/i.test(l.rel ?? '') && l.href);
  const clip = (s, n) => (s ? s.replace(/\s+/g, ' ').trim().slice(0, n) : undefined);
  return {
    title: clip(meta['og:title'] || meta['twitter:title'] || (titleTag && decodeEntities(titleTag)), 300),
    description: clip(meta['og:description'] || meta['twitter:description'] || meta.description, 1000),
    site: clip(meta['og:site_name'], 120) || new URL(baseUrl).hostname.replace(/^www\./, ''),
    imageUrl: abs(meta['og:image'] || meta['og:image:url'] || meta['twitter:image'] || '') ?? undefined,
    iconUrl: abs(icon?.href ?? '/favicon.ico') ?? undefined,
    url: abs(links.find((l) => (l.rel ?? '').toLowerCase() === 'canonical')?.href ?? '') ?? baseUrl,
  };
}

handle('web:fetchMeta', async (_ctx, url) => {
  const { buffer, contentType, finalUrl } = await fetchLimited(str(url, 'url'), { maxBytes: 2 * 1024 * 1024, accept: 'text/html,application/xhtml+xml' });
  if (!/html|xml/i.test(contentType)) return { site: new URL(finalUrl).hostname, url: finalUrl, contentType };
  const charset = /charset=([^;\s]+)/i.exec(contentType)?.[1] ?? /<meta[^>]+charset=["']?([\w-]+)/i.exec(buffer.subarray(0, 4096).toString('latin1'))?.[1] ?? 'utf-8';
  let html;
  try {
    html = new TextDecoder(charset).decode(buffer);
  } catch {
    html = buffer.toString('utf8');
  }
  return { ...parseMeta(html, finalUrl), finalUrl };
});

/** Download a remote image (preview/favicon) into the vault. */
handle('web:downloadImage', async (ctx, url, name) => {
  const { buffer, contentType } = await fetchLimited(str(url, 'url'), { maxBytes: 5 * 1024 * 1024 + 1, accept: 'image/*' });
  if (!/^image\//i.test(contentType)) throw new Error('not an image');
  if (buffer.length > 5 * 1024 * 1024) throw new Error('image is larger than 5 MB');
  const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg', 'image/x-icon': 'ico', 'image/vnd.microsoft.icon': 'ico', 'image/avif': 'avif' }[contentType.split(';')[0].trim().toLowerCase()] ?? 'img';
  return requireVault(ctx).importFileData(`${(optStr(name, 'name') || 'image').replace(/[^\w.-]+/g, '-').slice(0, 60)}.${ext}`, buffer);
});

/** Archive the page shown in one of this window's webviews as a single MHTML file in the vault. */
handle('web:archive', async (ctx, guestId, title) => {
  const guest = webContents.fromId(num(guestId, 'guestId'));
  if (!guest || guest.getType() !== 'webview' || guest.hostWebContents !== ctx.win.webContents) throw new Error('unknown web page');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tesellia-archive-'));
  const safe = (optStr(title, 'title') || 'page').replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ').trim().slice(0, 80) || 'page';
  const file = path.join(dir, `${safe}.mhtml`);
  try {
    await guest.savePage(file, 'MHTML');
    return requireVault(ctx).importFile(file);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const SHOT_W = 1280;
const SHOT_H = 800;

/** Store a page screenshot (top of the page, downscaled) in the vault. */
function storeShot(vault, image, name) {
  if (image.isEmpty()) throw new Error('the page rendered nothing');
  const size = image.getSize();
  const scaled = size.width > SHOT_W ? image.resize({ width: SHOT_W, quality: 'good' }) : image;
  return vault.importFileData(`${name}.jpg`, scaled.toJPEG(82));
}

/** Screenshot of the page shown in one of this window's webviews. */
handle('web:capture', async (ctx, guestId) => {
  const guest = webContents.fromId(num(guestId, 'guestId'));
  if (!guest || guest.getType() !== 'webview' || guest.hostWebContents !== ctx.win.webContents) throw new Error('unknown web page');
  return storeShot(requireVault(ctx), await guest.capturePage(), 'page-preview');
});

/**
 * Screenshot of a URL without showing it: loads it in a hidden, offscreen window on the
 * isolated web session (no pop-ups, no downloads), waits for it to settle, captures.
 */
handle('web:captureUrl', async (ctx, url) => {
  if (!/^https?:\/\//i.test(str(url, 'url'))) throw new Error('only http(s) pages');
  const vault = requireVault(ctx);
  const win = new BrowserWindow({
    show: false,
    width: SHOT_W,
    height: SHOT_H,
    webPreferences: { partition: WEB_PARTITION, offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: true },
  });
  const wc = win.webContents;
  captureContents.add(wc.id);
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', (e, next) => !/^https?:\/\//i.test(next) && e.preventDefault());
  wc.setAudioMuted(true);
  try {
    let latest = null;
    wc.on('paint', (_e, _dirty, image) => (latest = image));
    wc.setFrameRate(5);
    await Promise.race([
      wc.loadURL(url).catch(() => {}), // a failed sub-load still leaves something to capture
      new Promise((r) => setTimeout(r, 20000)),
    ]);
    await new Promise((r) => setTimeout(r, 1500)); // let late layout/images settle
    const image = latest && !latest.isEmpty() ? latest : await wc.capturePage();
    return storeShot(vault, image, 'page-preview');
  } finally {
    captureContents.delete(wc.id);
    win.destroy();
  }
});

/** file:// URL of an archived page, to show it in a webview. */
handle('web:archiveUrl', (ctx, id) => {
  const vault = requireVault(ctx);
  const info = vault.getFile(str(id, 'id'));
  const filePath = vault.filePath(id);
  if (!info || !filePath || info.mime !== 'multipart/related') throw new Error('not an archived page');
  return pathToFileURL(filePath).href;
});

handle('web:openExternal', (_ctx, url) => {
  if (!/^https?:\/\//i.test(str(url, 'url'))) throw new Error('only http(s) links');
  return shell.openExternal(url);
});

handle('cards:findByUrl', (ctx, url) => requireVault(ctx).findCardByUrl(str(url, 'url')));

// ---- backups, export, storage ------------------------------------------------------

const backupRegistryPath = () => path.join(app.getPath('userData'), 'backups.json');

function readBackupRegistry() {
  try {
    return JSON.parse(fs.readFileSync(backupRegistryPath(), 'utf8')) ?? {};
  } catch {
    return {};
  }
}

const safeFileName = (name) => String(name).replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'untitled';

/** Per-vault backup settings (stored in the app profile, keyed by vault id). */
function backupSettings(vault) {
  const s = readBackupRegistry()[vault.info.id] ?? {};
  return {
    dir: s.dir ?? path.join(app.getPath('documents'), 'Tesellia Backups', safeFileName(vault.info.name)),
    auto: s.auto ?? true,
    keep: s.keep ?? 7,
    lastAt: s.lastAt ?? null,
  };
}

function saveBackupSettings(vault, patch) {
  const reg = readBackupRegistry();
  reg[vault.info.id] = { ...backupSettings(vault), ...patch };
  const file = backupRegistryPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file + '.tmp', JSON.stringify(reg, null, 2));
  fs.renameSync(file + '.tmp', file);
  return backupSettings(vault);
}

const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15); // YYYYMMDD-HHMMSS
const autoName = (vault) => new RegExp('^' + safeFileName(vault.info.name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '-\\d{8}-\\d{6}\\.zip$');

async function runBackup(vault) {
  const settings = backupSettings(vault);
  fs.mkdirSync(settings.dir, { recursive: true });
  const info = await vault.backupTo(path.join(settings.dir, `${safeFileName(vault.info.name)}-${stamp()}.zip`));
  saveBackupSettings(vault, { lastAt: Date.now() });
  // Keep only the newest N timestamped backups of this vault (never touches other files).
  const pattern = autoName(vault);
  const old = fs
    .readdirSync(settings.dir)
    .filter((n) => pattern.test(n))
    .sort()
    .reverse()
    .slice(Math.max(1, settings.keep));
  for (const n of old) fs.rmSync(path.join(settings.dir, n), { force: true });
  return info;
}

function listBackups(dir) {
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((n) => n.toLowerCase().endsWith('.zip'));
  } catch {
    return [];
  }
  return names
    .map((n) => {
      const p = path.join(dir, n);
      try {
        const m = Vault.inspectBackup(p);
        return { path: p, name: n, size: fs.statSync(p).size, createdAt: m.createdAt, vaultName: m.vaultName, vaultId: m.vaultId };
      } catch {
        return null; // not one of ours
      }
    })
    .filter(Boolean)
    .sort((a, b) => b.createdAt - a.createdAt);
}

const AUTO_BACKUP_EVERY = 24 * 60 * 60 * 1000;
/** Back up open vaults whose last backup is older than a day (quietly, in the background). */
async function autoBackup(ctx) {
  const vault = ctx.vault;
  if (!vault || ctx.backingUp) return;
  const s = backupSettings(vault);
  if (!s.auto || (s.lastAt && Date.now() - s.lastAt < AUTO_BACKUP_EVERY)) return;
  ctx.backingUp = true;
  try {
    await runBackup(vault);
    if (!ctx.win.isDestroyed()) ctx.win.webContents.send('backup:done');
  } catch (e) {
    console.error('automatic backup failed:', e.message);
    QuickCapture.notify(prefs, 'Tesellia: backup failed', `${vault.info.name}: ${e.message}`);
  } finally {
    ctx.backingUp = false;
  }
}

handle('backup:settings', (ctx) => backupSettings(requireVault(ctx)));
handle('backup:update', (ctx, patch) => {
  const p = {};
  if (patch?.auto !== undefined) p.auto = Boolean(patch.auto);
  if (patch?.keep !== undefined) p.keep = Math.max(1, Math.min(100, Math.round(num(patch.keep, 'keep'))));
  if (patch?.dir !== undefined) p.dir = str(patch.dir, 'dir');
  return saveBackupSettings(requireVault(ctx), p);
});
handle('backup:chooseDir', async (ctx) => {
  const r = await dialog.showOpenDialog(ctx.win, { title: 'Backup folder', properties: ['openDirectory', 'createDirectory'] });
  return r.canceled ? null : saveBackupSettings(requireVault(ctx), { dir: r.filePaths[0] });
});
handle('backup:now', (ctx) => runBackup(requireVault(ctx)));
handle('backup:list', (ctx) => listBackups(backupSettings(requireVault(ctx)).dir));
handle('backup:chooseZip', async (ctx) => {
  const r = await dialog.showOpenDialog(ctx.win, { title: 'Choose a backup', properties: ['openFile'], filters: [{ name: 'Tesellia backup', extensions: ['zip'] }] });
  return r.canceled ? null : r.filePaths[0];
});
handle('backup:inspect', (_ctx, zipPath) => Vault.inspectBackup(str(zipPath, 'path')));
handle('backup:restore', (_ctx, zipPath, parent, name) => Vault.restoreBackup(str(zipPath, 'path'), str(parent, 'parent'), str(name, 'name')));
handle('backup:reveal', (ctx) => {
  const dir = backupSettings(requireVault(ctx)).dir;
  fs.mkdirSync(dir, { recursive: true });
  return shell.openPath(dir);
});

handle('storage:stats', (ctx) => requireVault(ctx).storageStats());

// ---- command-line tool -----------------------------------------------------
// The CLI (bin/tesellia → cli/dist/tesellia.mjs) opens vaults directly. "Install"
// writes a small launcher into ~/.local/bin (or $TESELLIA_CLI_DIR) that runs it
// with Node, falling back to this app's Electron binary in Node mode.
const CLI_SCRIPT = path.join(__dirname, '..', 'bin', 'tesellia');
const cliDir = () => process.env.TESELLIA_CLI_DIR || path.join(os.homedir(), '.local', 'bin');
const cliTarget = () => path.join(cliDir(), process.platform === 'win32' ? 'tesellia.cmd' : 'tesellia');

function cliStatus() {
  const target = cliTarget();
  const onPath = (process.env.PATH || '').split(path.delimiter).some((d) => d && path.resolve(d) === path.resolve(cliDir()));
  let installed = false;
  try {
    installed = fs.readFileSync(target, 'utf8').includes(CLI_SCRIPT);
  } catch {
    /* not installed */
  }
  return {
    available: fs.existsSync(path.join(__dirname, '..', 'cli', 'dist', 'tesellia.mjs')),
    supported: process.platform !== 'win32',
    installed,
    path: target,
    onPath,
  };
}

handle('cli:status', () => cliStatus());
handle('cli:install', () => {
  const st = cliStatus();
  if (!st.supported) throw new Error('installing the command-line tool is not supported on this system yet');
  if (!st.available) throw new Error('the command-line tool is not built (npm run build:cli)');
  fs.mkdirSync(cliDir(), { recursive: true });
  const q = (s) => "'" + s.replace(/'/g, "'\\''") + "'";
  const launcher = [
    '#!/bin/sh',
    '# Tesellia command-line tool (installed by the app).',
    // Keep a TESELLIA_ELECTRON set by the user; otherwise use this app's binary.
    'TESELLIA_ELECTRON=${TESELLIA_ELECTRON:-' + q(process.execPath) + '}',
    'export TESELLIA_ELECTRON',
    'exec ' + q(CLI_SCRIPT) + ' "$@"',
    '',
  ].join('\n');
  fs.writeFileSync(st.path, launcher, { mode: 0o755 });
  return cliStatus();
});
handle('cli:uninstall', () => {
  const st = cliStatus();
  if (st.installed) fs.rmSync(st.path, { force: true });
  return cliStatus();
});
handle('storage:orphans', (ctx) => requireVault(ctx).findOrphanFiles());
handle('storage:deleteOrphans', (ctx, ids) => requireVault(ctx).deleteOrphanFiles(strArray(ids, 'ids')));

/** A relative export path: plain segments only, no "..", no absolute paths. */
function safeRelative(p) {
  const parts = str(p, 'path').split('/');
  if (!parts.length || parts.some((s) => !s || s === '.' || s === '..' || /[\\:*?"<>|\x00-\x1f]/.test(s))) throw new Error(`invalid export path: ${p}`);
  return path.join(...parts);
}

handle('export:chooseDir', async (ctx) => {
  if (TEST_DIALOG_DIR) return (fs.mkdirSync(TEST_DIALOG_DIR, { recursive: true }), TEST_DIALOG_DIR);
  const r = await dialog.showOpenDialog(ctx.win, { title: 'Export to folder', properties: ['openDirectory', 'createDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});
/** Write an export: text files and copies of vault attachments, under <dir>/<folder>. */
handle('export:write', async (ctx, dir, folder, entries) => {
  const vault = requireVault(ctx);
  if (!Array.isArray(entries)) throw new Error('entries must be an array');
  const base = path.join(str(dir, 'dir'), safeFileName(folder));
  if (fs.existsSync(base) && fs.readdirSync(base).length) throw new Error(`folder already exists and is not empty: ${base}`);
  for (const e of entries) {
    const target = path.join(base, safeRelative(e.path));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (typeof e.text === 'string') await fs.promises.writeFile(target, e.text, 'utf8');
    else if (typeof e.fileId === 'string') {
      const src = vault.filePath(e.fileId);
      if (src) await fs.promises.copyFile(src, target);
    }
  }
  return base;
});
handle('export:reveal', (_ctx, p) => shell.openPath(str(p, 'path')));

/** Save a screenshot of part of the window (the board) as PNG. */
handle('export:capturePng', async (ctx, rect, suggestedName) => {
  const r = { x: Math.round(num(rect?.x, 'x')), y: Math.round(num(rect?.y, 'y')), width: Math.round(num(rect?.width, 'w')), height: Math.round(num(rect?.height, 'h')) };
  const image = await ctx.win.webContents.capturePage(r);
  if (TEST_DIALOG_DIR) {
    const file = path.join(TEST_DIALOG_DIR, `${safeFileName(optStr(suggestedName, 'name') || 'whiteboard')}.png`);
    await fs.promises.writeFile(file, image.toPNG());
    return file;
  }
  const res = await dialog.showSaveDialog(ctx.win, {
    title: 'Export whiteboard as image',
    defaultPath: path.join(app.getPath('pictures'), `${safeFileName(optStr(suggestedName, 'name') || 'whiteboard')}.png`),
    filters: [{ name: 'PNG image', extensions: ['png'] }],
  });
  if (res.canceled || !res.filePath) return null;
  await fs.promises.writeFile(res.filePath, image.toPNG());
  return res.filePath;
});

// ---- menu --------------------------------------------------------------------

function sendToFocused(channel) {
  BrowserWindow.getFocusedWindow()?.webContents.send(channel);
}

function buildMenu() {
  const isMac = process.platform === 'darwin';
  return Menu.buildFromTemplate([
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'New Card', accelerator: 'CmdOrCtrl+N', click: () => sendToFocused('menu:new-card') },
        { label: 'New Window', accelerator: 'CmdOrCtrl+Shift+N', click: () => createWindow() },
        { label: 'Quick Capture…', click: () => quickCapture?.open() },
        { type: 'separator' },
        { label: 'Switch Vault…', accelerator: 'CmdOrCtrl+Shift+O', click: () => sendToFocused('menu:close-vault') },
        { label: 'Reveal Vault Folder', click: () => sendToFocused('menu:reveal-vault') },
        { type: 'separator' },
        { label: 'Preferences…', accelerator: 'CmdOrCtrl+,', click: () => sendToFocused('menu:preferences') },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { label: 'Command Palette…', accelerator: 'CmdOrCtrl+Shift+P', click: () => sendToFocused('menu:palette') },
        { label: 'Search Cards', accelerator: 'CmdOrCtrl+K', click: () => sendToFocused('menu:search') },
        { type: 'separator' },
        { role: 'reload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        // Zoom is a preference (all windows, remembered).
        { label: 'Actual Size', accelerator: 'CmdOrCtrl+0', click: () => prefs.set({ zoom: 1 }) },
        { label: 'Zoom In', accelerator: 'CmdOrCtrl+=', click: () => prefs.set({ zoom: Math.min(1.6, prefs.get().zoom + 0.1) }) },
        { label: 'Zoom Out', accelerator: 'CmdOrCtrl+-', click: () => prefs.set({ zoom: Math.max(0.7, prefs.get().zoom - 0.1) }) },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
  ]);
}

// ---- lifecycle -----------------------------------------------------------------

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => createWindow());

  app.whenReady().then(() => {
    setupWebSession();
    for (const scheme of FILE_SCHEMES) protocol.handle(scheme, serveFile);
    protocol.handle(Programs.SCHEME, Programs.serve);
    Menu.setApplicationMenu(buildMenu());
    prefs.apply();
    void localApi.start();
    quickCapture = QuickCapture.create({ prefs, pickVault, onWrite: notifyWrite, indexHtml: INDEX_HTML, devUrl: DEV_URL, icon: fs.existsSync(ICON) ? ICON : undefined });
    const shortcut = quickCapture.applyShortcut();
    if (!shortcut.ok) console.warn('quick capture shortcut:', shortcut.error);
    const { startup } = prefs.get();
    const saved = startup === 'restore' ? prefs.readSession() : [];
    if (saved.length && !process.env.TESELLIA_FRESH_START) {
      // Reopen every window from last time, each with its vault, size and position.
      const seen = new Set();
      for (const w of saved) {
        const vp = w.vaultPath && Vault.isVault(w.vaultPath) && !seen.has(w.vaultPath) ? w.vaultPath : undefined;
        if (vp) seen.add(vp);
        createWindow(vp, w);
      }
    } else {
      const { lastOpened } = readRegistry();
      createWindow(startup !== 'picker' && lastOpened && Vault.isVault(lastOpened) ? lastOpened : undefined, saved[0]);
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('will-quit', () => quickCapture?.dispose());
  app.on('before-quit', () => {
    prefs.beforeQuit();
    void localApi.stop();
    for (const ctx of contexts.values()) closeVaultIn(ctx);
  });
}
