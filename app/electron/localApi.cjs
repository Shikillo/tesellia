// Local HTTP API: lets scripts and other tools work with the vault open in the app.
//
//   Off by default. Listens on 127.0.0.1 only, every request needs
//   "Authorization: Bearer <token>", and requests from web pages (with an Origin
//   header) are refused. Settings live in userData/local-api.json.
//
//   GET    /v1/health
//   GET    /v1/cards?query=&tag=&kind=&limit=      list or search cards
//   POST   /v1/cards              {title?, markdown?, tags?}
//   GET    /v1/cards/:id          card + its Markdown
//   PATCH  /v1/cards/:id          {title?, markdown?}
//   POST   /v1/cards/:id/append   {markdown}
//   DELETE /v1/cards/:id          move to the trash
//   GET    /v1/tags
//   GET    /v1/journal/:date      (YYYY-MM-DD or "today")
//   POST   /v1/journal/:date/append {markdown}
//   GET    /v1/tasks?done=1
//   POST   /v1/tasks/check        {source, refId, index, checked?}
//   GET    /v1/boards
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DEFAULT_PORT = 27181;
const MAX_BODY = 1024 * 1024;

function create({ userDataDir, pickVault, onWrite, version }) {
  const file = () => path.join(userDataDir(), 'local-api.json');
  let server = null;
  let lastError = null;
  let mdkit = null;
  const md = () => (mdkit ??= require('./gen/mdkit.cjs'));

  function readConfig() {
    let c = {};
    try {
      c = JSON.parse(fs.readFileSync(file(), 'utf8'));
    } catch {
      /* defaults */
    }
    const out = {
      enabled: c.enabled === true,
      port: Number.isInteger(c.port) && c.port >= 1024 && c.port <= 65535 ? c.port : DEFAULT_PORT,
      token: typeof c.token === 'string' && /^[0-9a-f]{32,}$/.test(c.token) ? c.token : null,
    };
    if (!out.token) {
      // First use: make a token and keep it.
      out.token = crypto.randomBytes(24).toString('hex');
      try {
        writeConfig(out);
      } catch {
        /* read-only profile: the token lasts for this run */
      }
    }
    return out;
  }
  function writeConfig(c) {
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    fs.writeFileSync(file(), JSON.stringify(c, null, 2), { mode: 0o600 });
  }

  const localDate = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

  /** Markdown → {content, plainText}, resolving [[Title]] to card links. */
  function fromMarkdown(vault, markdown) {
    let titles = null;
    const cardId = (title) => {
      titles ??= new Map(vault.listCards({}).map((c) => [c.title.toLowerCase(), c]));
      const c = titles.get(title.toLowerCase());
      return c ? { id: c.id, title: c.title } : null;
    };
    const doc = md().markdownToDoc(String(markdown ?? ''), { cardId });
    return { doc, content: JSON.stringify(doc), plainText: md().docPlainText(doc) };
  }
  const toMarkdown = (vault, content, plain) => md().docToMarkdown(content, plain, { asset: (id, name) => name ?? id, cardTitle: (id) => vault.getCard(id)?.title });

  function appendDoc(current, extra) {
    const doc = current ? JSON.parse(current) : { type: 'doc', content: [] };
    const keep = (doc.content ?? []).filter((n, _i, all) => !(all.length === 1 && n.type === 'paragraph' && !n.content));
    return { type: 'doc', content: [...keep, ...extra.content] };
  }

  async function route(req, url, body) {
    const ctx = pickVault(req.headers['x-tesellia-vault']);
    const parts = url.pathname.split('/').filter(Boolean);
    if (parts[0] !== 'v1') return [404, { error: 'not found' }];
    const [, res, id, action] = parts;
    if (res === 'health') return [200, { ok: true, app: 'Tesellia', version, vault: ctx ? { name: ctx.vault.info.name, path: ctx.vault.info.path } : null }];
    if (!ctx) return [409, { error: 'no vault is open in Tesellia' }];
    const v = ctx.vault;
    const q = url.searchParams;
    const wrote = (status, value) => {
      onWrite(ctx);
      return [status, value];
    };
    const needCard = () => {
      const c = v.getCard(id);
      if (!c) throw Object.assign(new Error('card not found'), { status: 404 });
      return c;
    };

    if (res === 'cards') {
      if (!id && req.method === 'GET') {
        const tag = q.get('tag') ? v.listTags().find((t) => t.name.toLowerCase() === q.get('tag').toLowerCase().replace(/^#/, '')) : null;
        if (q.get('tag') && !tag) return [404, { error: 'no such tag' }];
        const opts = { tagId: tag?.id, kind: q.get('kind') || undefined, limit: Math.min(1000, Number(q.get('limit')) || 100) };
        return [200, q.get('query') ? v.searchCards(q.get('query'), opts) : v.listCards(opts)];
      }
      if (!id && req.method === 'POST') {
        const { content, plainText } = fromMarkdown(v, body.markdown);
        const card = v.createCard({ title: String(body.title ?? ''), content, plainText });
        if (Array.isArray(body.tags) && body.tags.length) v.setCardTags(card.id, body.tags.map(String));
        return wrote(201, v.getCard(card.id));
      }
      if (id && !action && req.method === 'GET') {
        const c = needCard();
        return [200, { ...c, markdown: toMarkdown(v, c.content, c.plainText) }];
      }
      if (id && !action && req.method === 'PATCH') {
        needCard();
        const patch = {};
        if (body.title !== undefined) patch.title = String(body.title);
        if (body.markdown !== undefined) Object.assign(patch, (({ content, plainText }) => ({ content, plainText }))(fromMarkdown(v, body.markdown)));
        return wrote(200, v.updateCard(id, patch));
      }
      if (id && action === 'append' && req.method === 'POST') {
        const c = needCard();
        const doc = appendDoc(c.content, fromMarkdown(v, body.markdown).doc);
        return wrote(200, v.updateCard(id, { content: JSON.stringify(doc), plainText: md().docPlainText(doc) }));
      }
      if (id && !action && req.method === 'DELETE') {
        needCard();
        v.trashCard(id);
        return wrote(200, { ok: true });
      }
    }
    if (res === 'tags' && req.method === 'GET') return [200, v.listTags()];
    if (res === 'boards' && req.method === 'GET') return [200, v.listWhiteboards(false)];
    if (res === 'journal' && id) {
      const date = id === 'today' ? localDate() : id;
      if (!action && req.method === 'GET') {
        const e = v.getJournal(date);
        return [200, { date, markdown: e ? toMarkdown(v, e.content, e.plainText) : '', entry: e }];
      }
      if (action === 'append' && req.method === 'POST') {
        const e = v.getJournal(date);
        const doc = appendDoc(e?.content, fromMarkdown(v, body.markdown).doc);
        return wrote(200, v.saveJournal(date, JSON.stringify(doc), md().docPlainText(doc)));
      }
    }
    if (res === 'tasks') {
      if (!id && req.method === 'GET') return [200, v.findTasks({ done: q.get('done') === '1' || q.get('done') === 'true' })];
      if (id === 'check' && req.method === 'POST') {
        if (!Number.isInteger(body.index)) return [400, { error: 'index must be a whole number' }];
        v.setTaskChecked(String(body.source), String(body.refId), body.index, body.checked !== false);
        return wrote(200, { ok: true });
      }
    }
    return [404, { error: 'not found' }];
  }

  function handler(req, res) {
    const send = (status, value) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(JSON.stringify(value));
    };
    // Web pages could reach 127.0.0.1 too: browsers send an Origin header, tools don't.
    if (req.headers.origin) return send(403, { error: 'requests from web pages are not allowed' });
    const cfg = readConfig();
    const auth = String(req.headers.authorization ?? '');
    const given = Buffer.from(auth.startsWith('Bearer ') ? auth.slice(7) : '');
    const want = Buffer.from(cfg.token);
    if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) return send(401, { error: 'missing or wrong token' });
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        send(413, { error: 'request body too large (1 MB max)' });
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', async () => {
      if (res.writableEnded) return;
      let body = {};
      if (chunks.length) {
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          return send(400, { error: 'body must be JSON' });
        }
      }
      try {
        const [status, value] = await route(req, new URL(req.url, 'http://127.0.0.1'), body ?? {});
        send(status, value);
      } catch (e) {
        send(e.status ?? 400, { error: e.message });
      }
    });
  }

  function stop() {
    if (!server) return Promise.resolve();
    const s = server;
    server = null;
    return new Promise((r) => s.close(() => r()));
  }

  async function start() {
    await stop();
    const cfg = readConfig();
    if (!cfg.enabled) return;
    lastError = null;
    await new Promise((resolve) => {
      const s = http.createServer(handler);
      s.on('error', (e) => {
        lastError = e.code === 'EADDRINUSE' ? `port ${cfg.port} is in use` : e.message;
        resolve();
      });
      s.listen(cfg.port, '127.0.0.1', () => {
        server = s;
        resolve();
      });
    });
  }

  function status() {
    const cfg = readConfig();
    return { enabled: cfg.enabled, running: !!server, port: cfg.port, token: cfg.token, error: lastError, url: `http://127.0.0.1:${cfg.port}/v1` };
  }

  async function configure(patch) {
    const cfg = readConfig();
    if (patch.enabled !== undefined) cfg.enabled = patch.enabled === true;
    if (patch.port !== undefined) {
      if (!Number.isInteger(patch.port) || patch.port < 1024 || patch.port > 65535) throw new Error('port must be 1024–65535');
      cfg.port = patch.port;
    }
    if (patch.newToken) cfg.token = crypto.randomBytes(24).toString('hex');
    writeConfig(cfg);
    await start();
    return status();
  }

  return { start, stop, status, configure };
}

module.exports = { create, DEFAULT_PORT };
