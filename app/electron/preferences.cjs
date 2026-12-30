// App-wide preferences (userData/preferences.json) and the window session
// (userData/session.json: which vaults were open, where, at what size).
'use strict';

/** Spelling languages offered, best dictionary first: English, Spanish, French. */
const SPELL_CHOICES = { en: ['en-US', 'en-GB', 'en'], es: ['es-ES', 'es', 'es-419', 'es-MX'], fr: ['fr-FR', 'fr'] };
const SPELL_CODES = Object.values(SPELL_CHOICES).flat();

/**
 * The English, Spanish and French dictionaries ship with the app: put them where
 * Chromium looks first, so spell checking works offline (no download from Google).
 */
let dictionariesInstalled = false;
function installDictionaries() {
  if (dictionariesInstalled) return;
  dictionariesInstalled = true;
  try {
    const from = path.join(__dirname, 'dictionaries');
    const to = path.join(app.getPath('userData'), 'Dictionaries');
    fs.mkdirSync(to, { recursive: true });
    for (const name of fs.readdirSync(from)) {
      if (name.endsWith('.bdic') && !fs.existsSync(path.join(to, name))) fs.copyFileSync(path.join(from, name), path.join(to, name));
    }
  } catch {
    /* Chromium downloads them instead */
  }
}
const { app, BrowserWindow, nativeTheme, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const DEFAULTS = {
  theme: 'light', // always light in this look
  menuIcons: false, // side menu shows icons instead of names
  zoom: 1, // 0.7 … 1.6
  fontSize: 14, // px, 11 … 20
  noteFont: 'mono', // mono | sans | serif
  editorWidth: 'normal', // narrow | normal | wide
  spellcheck: true,
  spellLanguages: [], // empty = the system language
  startup: 'restore', // restore (all windows) | last (last vault) | picker
  quickCapture: false, // global shortcut for the quick capture window
  quickCaptureKey: 'CommandOrControl+Shift+Space',
  notifications: true, // system notifications (backup problems, finished imports)
};

const THEMES = ['system', 'light', 'dark'];
const FONTS = ['mono', 'sans', 'serif'];
const WIDTHS = ['narrow', 'normal', 'wide'];
const STARTUPS = ['restore', 'last', 'picker'];

function create(userDataDir) {
  const prefsFile = () => path.join(userDataDir(), 'preferences.json');
  const sessionFile = () => path.join(userDataDir(), 'session.json');
  let prefs = null;

  function writeJson(file, data) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file + '.tmp', JSON.stringify(data, null, 2));
    fs.renameSync(file + '.tmp', file);
  }

  function clean(p) {
    const out = { ...DEFAULTS };
    // this look has no dark mode: always light
    out.theme = 'light';
    if (typeof p.menuIcons === 'boolean') out.menuIcons = p.menuIcons;
    if (typeof p.zoom === 'number' && p.zoom >= 0.7 && p.zoom <= 1.6) out.zoom = Math.round(p.zoom * 100) / 100;
    if (Number.isInteger(p.fontSize) && p.fontSize >= 11 && p.fontSize <= 20) out.fontSize = p.fontSize;
    if (FONTS.includes(p.noteFont)) out.noteFont = p.noteFont;
    if (WIDTHS.includes(p.editorWidth)) out.editorWidth = p.editorWidth;
    if (typeof p.spellcheck === 'boolean') out.spellcheck = p.spellcheck;
    if (Array.isArray(p.spellLanguages)) out.spellLanguages = p.spellLanguages.filter((l) => typeof l === 'string' && SPELL_CODES.some((c) => c.toLowerCase() === l.toLowerCase())).slice(0, 3);
    if (STARTUPS.includes(p.startup)) out.startup = p.startup;
    if (typeof p.quickCapture === 'boolean') out.quickCapture = p.quickCapture;
    if (typeof p.quickCaptureKey === 'string' && /^[A-Za-z0-9+]{3,60}$/.test(p.quickCaptureKey)) out.quickCaptureKey = p.quickCaptureKey;
    if (typeof p.notifications === 'boolean') out.notifications = p.notifications;
    return out;
  }

  function get() {
    if (!prefs) {
      try {
        prefs = clean(JSON.parse(fs.readFileSync(prefsFile(), 'utf8')));
      } catch {
        prefs = { ...DEFAULTS };
      }
    }
    return prefs;
  }

  /** Apply what the main process controls: theme, spellchecker, zoom of every window. */
  function apply() {
    const p = get();
    nativeTheme.themeSource = p.theme;
    const ses = session.defaultSession;
    ses.setSpellCheckerEnabled(p.spellcheck);
    if (p.spellcheck) installDictionaries();
    const available = ses.availableSpellCheckerLanguages ?? [];
    const langs = p.spellLanguages.filter((l) => !available.length || available.includes(l));
    if (langs.length && process.platform !== 'darwin') ses.setSpellCheckerLanguages(langs);
    for (const w of BrowserWindow.getAllWindows()) {
      w.webContents.setZoomFactor(p.zoom);
      w.webContents.send('prefs:changed', p);
    }
  }

  function set(patch) {
    if (!patch || typeof patch !== 'object') throw new Error('preferences must be an object');
    prefs = clean({ ...get(), ...patch });
    writeJson(prefsFile(), prefs);
    apply();
    return prefs;
  }

  /** The spelling languages offered: English, Spanish and French (one dictionary each). */
  function spellLanguages() {
    const available = session.defaultSession.availableSpellCheckerLanguages ?? [];
    const out = [];
    for (const codes of Object.values(SPELL_CHOICES)) {
      const code = available.length ? codes.find((c) => available.includes(c)) : codes[0];
      if (code) out.push(code);
    }
    return out;
  }

  // ---- window session ----
  /** windowId → { vaultPath, bounds, maximized } */
  const open = new Map();
  let quitting = false;
  let timer = null;

  function readSession() {
    try {
      const data = JSON.parse(fs.readFileSync(sessionFile(), 'utf8'));
      return Array.isArray(data.windows) ? data.windows : [];
    } catch {
      return [];
    }
  }

  function saveSession() {
    clearTimeout(timer);
    timer = null;
    try {
      writeJson(sessionFile(), { windows: [...open.values()] });
    } catch {
      /* best-effort */
    }
  }
  const saveSoon = () => {
    clearTimeout(timer);
    timer = setTimeout(saveSession, 500);
  };

  /** Follow a window's vault and geometry so it can be reopened next time. */
  function track(win, getVaultPath) {
    const id = win.id;
    const update = () => {
      // While quitting, vaults close before windows: keep what was open.
      if (win.isDestroyed() || quitting) return;
      const prev = open.get(id);
      const maximized = win.isMaximized();
      open.set(id, {
        vaultPath: getVaultPath() ?? null,
        // Keep the normal size while maximized/fullscreen.
        bounds: maximized || win.isFullScreen() ? (prev?.bounds ?? win.getNormalBounds()) : win.getBounds(),
        maximized,
      });
      saveSoon();
    };
    for (const ev of ['resize', 'move', 'maximize', 'unmaximize']) win.on(ev, update);
    win.on('close', () => {
      update();
      // Closing one of several windows forgets it; the last window (or quitting) is kept.
      if (!quitting && BrowserWindow.getAllWindows().length > 1) open.delete(id);
      saveSession();
    });
    update();
    return update;
  }

  return {
    get,
    set,
    apply,
    spellLanguages,
    track,
    readSession,
    beforeQuit: () => {
      quitting = true;
    },
  };
}

module.exports = { create, DEFAULTS };
