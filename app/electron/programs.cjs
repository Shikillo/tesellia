// Program runtime: serves programs and their libraries on tesellia-program://.
//
//   tesellia-program://lib/<file>            libraries (dist/program-libs: React, d3, three, …)
//   tesellia-program://run/<token>/<file>    one run of a program: index.html, user.js, main.js, style.css
//
// Program pages are loaded in sandboxed iframes (opaque origin) and get a strict CSP:
// no network, no vault files, no navigation; they only talk to the app by postMessage.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const SCHEME = 'tesellia-program';
const LIB_DIR = path.join(__dirname, '..', 'dist', 'program-libs');
const MAX_RUNS = 64;

const IMPORTS = {
  react: 'react.js',
  'react/jsx-runtime': 'jsx-runtime.js',
  'react-dom': 'react-dom.js',
  'react-dom/client': 'react-dom-client.js',
  d3: 'd3.js',
  three: 'three.js',
  'three/addons/controls/OrbitControls.js': 'three-orbit.js',
  'chart.js': 'chartjs.js',
  'chart.js/auto': 'chartjs.js',
  mathjs: 'mathjs.js',
  'matter-js': 'matter.js',
  katex: 'katex.js',
  tesellia: 'tesellia.js',
};

const CSP = [
  "default-src 'none'",
  `script-src 'unsafe-inline' 'unsafe-eval' ${SCHEME}:`,
  `style-src 'unsafe-inline' ${SCHEME}:`,
  `img-src data: blob: ${SCHEME}:`,
  `font-src data: ${SCHEME}:`,
  'media-src data: blob:',
  "connect-src 'none'",
  'worker-src blob:',
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

/** token → { files: { name: { body, type } }, createdAt } */
const runs = new Map();

// First script of every program page: relays the app's messages, reports errors and size.
const BOOT = `(() => {
  const post = (m) => parent.postMessage(m, '*');
  window.__tesellia = { init: null };
  addEventListener('message', (e) => {
    if (e.source !== parent || !e.data || typeof e.data !== 'object') return;
    const m = e.data;
    if (m.t === 'ping') post({ t: 'pong', n: m.n });
    if (m.t === 'init') { window.__tesellia.init = m; dispatchEvent(new CustomEvent('tesellia:init', { detail: m })); document.documentElement.dataset.theme = m.theme || 'light'; }
    if (m.t === 'inputs') { if (window.__tesellia.init) window.__tesellia.init.inputs = m.inputs; dispatchEvent(new CustomEvent('tesellia:inputs', { detail: m.inputs })); }
  });
  addEventListener('error', (e) => post({ t: 'error', message: String((e.error && e.error.message) || e.message), line: e.lineno || 0 }));
  addEventListener('unhandledrejection', (e) => post({ t: 'error', message: String((e.reason && e.reason.message) || e.reason) }));
  let last = 0;
  const size = () => { const h = Math.ceil(document.documentElement.scrollHeight); if (h !== last) { last = h; post({ t: 'size', height: h }); } };
  new ResizeObserver(size).observe(document.documentElement);
  addEventListener('load', size);
  post({ t: 'hello' });
})();`;

const BASE_CSS = `:root { color-scheme: light dark; --fg: #222; --bg: #fff; --muted: #777; --accent: #1a95e0; }
:root[data-theme='dark'] { --fg: #e2e4e6; --bg: #16181a; --muted: #8b9196; --accent: #62c4ff; }
html, body { margin: 0; background: var(--bg); color: var(--fg); font: 14px/1.5 system-ui, sans-serif; }
body { padding: 10px; }
button { font: inherit; }`;

const esc = (s) => s.replace(/<\/script/gi, '<\\/script');

function indexHtml(language, body) {
  const map = JSON.stringify({ imports: Object.fromEntries(Object.entries(IMPORTS).map(([k, f]) => [k, `${SCHEME}://lib/${f}`])) });
  return `<!doctype html>
<html><head><meta charset="utf-8">
<script>${BOOT}</script>
<script type="importmap">${map}</script>
<style>${BASE_CSS}</style>
<link rel="stylesheet" href="style.css">
</head><body>${language === 'html' ? body : '<div id="root"></div>\n<script type="module" src="main.js"></script>'}</body></html>`;
}

// For React programs: render the default export (if any) once the saved data is in.
const MAIN_JS = `import * as program from './user.js';
import { createRoot } from 'react-dom/client';
import { jsx } from 'react/jsx-runtime';
import { ready } from 'tesellia';
await ready;
if (typeof program.default === 'function') createRoot(document.getElementById('root')).render(jsx(program.default, {}));
`;

/** Register one run of a program; returns its URL. */
function stage({ language, code, html, css, modules }) {
  if (language !== 'jsx' && language !== 'html') throw new Error('unknown program language');
  const token = crypto.randomBytes(12).toString('hex');
  const files = {
    'index.html': { body: indexHtml(language, language === 'html' ? String(html ?? '') : ''), type: 'text/html; charset=utf-8' },
    'style.css': { body: String(css ?? ''), type: 'text/css; charset=utf-8' },
  };
  if (language === 'jsx') {
    files['user.js'] = { body: String(code ?? ''), type: 'text/javascript; charset=utf-8' };
    files['main.js'] = { body: MAIN_JS, type: 'text/javascript; charset=utf-8' };
  }
  // More source files (compiled): "./lib/math" may be imported with or without its extension.
  for (const [name, body] of Object.entries(modules && typeof modules === 'object' ? modules : {})) {
    if (!/^[\w.\-/]{1,120}$/.test(name) || name.split('/').some((seg) => !seg || seg === '.' || seg === '..')) continue;
    const f = { body: String(body ?? ''), type: 'text/javascript; charset=utf-8' };
    const stem = name.replace(/\.(tsx?|jsx?|mjs)$/, '');
    for (const key of [name, stem, `${stem}.js`]) if (!files[key]) files[key] = f;
  }
  runs.set(token, { files, createdAt: Date.now() });
  while (runs.size > MAX_RUNS) runs.delete(runs.keys().next().value);
  return { token, url: `${SCHEME}://run/${token}/index.html` };
}

function respond(body, type, status = 200) {
  return new Response(body, {
    status,
    headers: {
      'content-type': type,
      'access-control-allow-origin': '*',
      'content-security-policy': CSP,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}

/** protocol.handle(SCHEME, …) */
function serve(request) {
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return respond('bad request', 'text/plain', 400);
  }
  const parts = decodeURIComponent(url.pathname).split('/').filter(Boolean);
  if (url.host === 'lib') {
    const rel = path.normalize(parts.join('/'));
    const file = path.join(LIB_DIR, rel);
    if (rel.startsWith('..') || !file.startsWith(LIB_DIR + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return respond('not found', 'text/plain', 404);
    const ext = path.extname(file).toLowerCase();
    const type = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf' }[ext] ?? 'application/octet-stream';
    return respond(fs.readFileSync(file), type);
  }
  if (url.host === 'run') {
    const [token, ...rest] = parts;
    const f = runs.get(token)?.files[rest.join('/')];
    return f ? respond(f.body, f.type) : respond('not found', 'text/plain', 404);
  }
  return respond('not found', 'text/plain', 404);
}

/**
 * Stop a runaway program: kill the renderer process of its frame. Only when the frame
 * runs in its own process (never the app's own renderer).
 */
function kill(webContents, token) {
  const prefix = `${SCHEME}://run/${token}/`;
  const frame = webContents.mainFrame.framesInSubtree.find((f) => f.url.startsWith(prefix));
  if (!frame) return { killed: false, reason: 'not running' };
  const pid = frame.osProcessId;
  if (!pid || pid === webContents.mainFrame.osProcessId) return { killed: false, reason: 'shares the app process' };
  try {
    process.kill(pid, 'SIGKILL');
    return { killed: true };
  } catch (e) {
    return { killed: false, reason: e.message };
  }
}

module.exports = { SCHEME, stage, serve, kill, IMPORTS };
