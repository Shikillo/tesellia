// Window session test: a second launch opens another window in the running app;
// quitting and starting again reopens both windows (one with its vault).
// Usage: node scripts/e2e-windows.mjs   (after `npm run build`)
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const electron = require('electron');
const { Vault } = require('../core/tesellia_core.node');
const work = mkdtempSync(join(tmpdir(), 'tesellia-win-'));
const profile = join(work, 'profile');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A vault the app reopens on start (as if opened before).
const v = Vault.create(work, 'Window Vault');
const vaultPath = v.info.path;
v.close();
mkdirSync(profile, { recursive: true });
writeFileSync(join(profile, 'vaults.json'), JSON.stringify({ recent: [{ path: vaultPath, name: 'Window Vault', openedAt: Date.now() }], lastOpened: vaultPath }));

const env = { ...process.env, TESELLIA_USER_DATA: profile, TESELLIA_NO_AUTO_BACKUP: '1' };
const launch = (port) => spawn(electron, ['.', ...(port ? [`--remote-debugging-port=${port}`] : [])], { env, stdio: ['ignore', 'ignore', 'inherit'] });
const pages = async (port) => (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).filter((t) => t.type === 'page' && t.url.startsWith('file:'));

/** Evaluate in a page over CDP (gives up after 3 s). */
async function evalOn(wsUrl, expr) {
  const sock = new WebSocket(wsUrl);
  try {
    await new Promise((res, rej) => {
      sock.addEventListener('open', res, { once: true });
      sock.addEventListener('error', rej, { once: true });
    });
    return await Promise.race([
      new Promise((res) => {
        sock.addEventListener('message', (ev) => {
          const m = JSON.parse(ev.data);
          if (m.id === 1) res(m.result?.result?.value);
        });
        sock.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true } }));
      }),
      sleep(3000).then(() => undefined),
    ]);
  } finally {
    sock.close();
  }
}
async function until(fn, what, tries = 100) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      last = await fn();
      if (last) return last;
    } catch (e) {
      last = e.message;
    }
    await sleep(200);
  }
  throw new Error(`timed out: ${what} (last: ${JSON.stringify(last)})`);
}
const shown = async (port) => {
  const out = [];
  for (const p of await pages(port)) out.push(await evalOn(p.webSocketDebuggerUrl, `(document.querySelector('.workspace')?.dataset.vault ?? (document.querySelector('.vault-picker, #root > *') ? 'picker' : '')).trim()`));
  return out.sort();
};

const first = launch(9351);
let again = null;
try {
  await until(async () => (await shown(9351)).join() === 'Window Vault', 'first window with the vault');
  // A second launch hands over to the running app → another window (vault list).
  const second = launch();
  await new Promise((r) => second.on('exit', r));
  await until(async () => (await shown(9351)).join() === 'Window Vault,picker', 'a second window');
  await sleep(800);
  const session = JSON.parse(readFileSync(join(profile, 'session.json'), 'utf8'));
  assert.equal(session.windows.length, 2);
  assert.ok(session.windows.some((w) => w.vaultPath === vaultPath && w.bounds.width > 0));

  // Quit; start again: both windows come back.
  await new Promise((r) => {
    first.on('exit', r);
    first.kill('SIGTERM');
  });
  again = launch(9352);
  await until(async () => (await shown(9352)).join() === 'Window Vault,picker', 'both windows restored');
  console.log('e2e windows ok');
} finally {
  first.kill('SIGKILL');
  again?.kill('SIGTERM');
  await sleep(500);
  again?.kill('SIGKILL');
  rmSync(work, { recursive: true, force: true });
}
