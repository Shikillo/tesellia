// Tesellia command-line tool: read and write a vault from the terminal.
//
// It opens the vault's database directly (SQLite in WAL mode, safe alongside the
// running app); the app notices the change and refreshes what it shows.
//
//   tesellia [--vault <path>] [--json] <command> [args]
//
/* eslint-disable @typescript-eslint/no-explicit-any */
import { createRequire } from 'node:module';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { docToMarkdown, type MdContext } from '../src/export/markdown';
import { docPlainText } from '../src/mindmap/tree';
import { markdownToDoc, splitTitle } from './mdToDoc';
import { parseSubtitles } from '../src/media/transcript';

const VERSION = '0.1.0';
const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

class UsageError extends Error {}

// ---- arguments ----

interface Args {
  positional: string[];
  flags: Map<string, string | true>;
}

const BOOLEAN_FLAGS = new Set(['json', 'stdin', 'trashed', 'help', 'version', 'force', 'all', 'undo']);

function parseArgs(argv: string[]): Args {
  const positional: string[] = [];
  const flags = new Map<string, string | true>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const name = eq > 0 ? a.slice(2, eq) : a.slice(2);
      if (eq > 0) flags.set(name, a.slice(eq + 1));
      else if (BOOLEAN_FLAGS.has(name)) flags.set(name, true);
      else {
        const v = argv[i + 1];
        if (v === undefined) throw new UsageError(`--${name} needs a value`);
        flags.set(name, v);
        i++;
      }
    } else if (a === '-h') flags.set('help', true);
    else if (a === '-v' || a === '-V') flags.set('version', true);
    else positional.push(a);
  }
  return { positional, flags };
}

const flag = (args: Args, name: string) => {
  const v = args.flags.get(name);
  return typeof v === 'string' ? v : undefined;
};

// ---- vault ----

function loadCore(): any {
  const candidates = [process.env.TESELLIA_CORE, join(here, '..', '..', 'core', 'tesellia_core.node'), join(here, '..', 'core', 'tesellia_core.node')].filter(Boolean) as string[];
  for (const c of candidates) if (existsSync(c)) return require(c);
  throw new Error('could not find the Tesellia core library (tesellia_core.node); build it with `npm run build:core`');
}

/** Where the app keeps its settings (same rules as Electron's userData). */
function userDataDir(): string {
  if (process.env.TESELLIA_USER_DATA) return process.env.TESELLIA_USER_DATA;
  const home = homedir();
  if (process.platform === 'darwin') return join(home, 'Library', 'Application Support', 'Tesellia');
  if (process.platform === 'win32') return join(process.env.APPDATA ?? join(home, 'AppData', 'Roaming'), 'Tesellia');
  return join(process.env.XDG_CONFIG_HOME ?? join(home, '.config'), 'Tesellia');
}

function readRegistry(): { recent: { id: string; name: string; path: string }[]; lastOpened: string | null } {
  try {
    const data = JSON.parse(readFileSync(join(userDataDir(), 'vaults.json'), 'utf8'));
    return { recent: Array.isArray(data.recent) ? data.recent : [], lastOpened: data.lastOpened ?? null };
  } catch {
    return { recent: [], lastOpened: null };
  }
}

function vaultPath(args: Args, core: any): string {
  const explicit = flag(args, 'vault') ?? process.env.TESELLIA_VAULT;
  if (explicit) {
    const p = resolve(explicit);
    // Also accept the name of a recent vault.
    if (!core.Vault.isVault(p)) {
      const byName = readRegistry().recent.find((r) => r.name.toLowerCase() === explicit.toLowerCase());
      if (byName) return byName.path;
      throw new Error(`not a Tesellia vault: ${p}`);
    }
    return p;
  }
  const reg = readRegistry();
  const last = reg.recent.find((r) => r.path === reg.lastOpened || r.id === reg.lastOpened) ?? reg.recent[0];
  if (!last) throw new UsageError('no vault given and none opened yet: pass --vault <folder> or set TESELLIA_VAULT');
  if (!core.Vault.isVault(last.path)) throw new Error(`the last opened vault is missing: ${last.path}`);
  return last.path;
}

// ---- output ----

let asJson = false;

function print(value: unknown, human: () => string) {
  process.stdout.write(asJson ? JSON.stringify(value, null, 2) + '\n' : human() + (human().endsWith('\n') ? '' : '\n'));
}

function table(rows: string[][]): string {
  if (!rows.length) return '';
  const widths = rows[0].map((_, i) => Math.min(60, Math.max(...rows.map((r) => [...(r[i] ?? '')].length))));
  const cut = (s: string, w: number) => ([...s].length > w ? [...s].slice(0, w - 1).join('') + '…' : s);
  return rows.map((r) => r.map((c, i) => (i === r.length - 1 ? cut(c ?? '', widths[i]) : cut(c ?? '', widths[i]).padEnd(widths[i]))).join('  ')).join('\n');
}

// Ids are UUIDv7 (time first), so the random tail is what tells them apart.
const shortId = (id: string) => id.slice(-8);
const matchesId = (id: string, ref: string) => ref.length >= 6 && (id.startsWith(ref) || id.endsWith(ref));
const date = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

function readStdin(): string {
  try {
    return readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

/** Markdown body from --body, --file, --stdin or trailing words. */
function bodyFrom(args: Args, words: string[] = []): string | undefined {
  const file = flag(args, 'file');
  if (args.flags.has('stdin')) return readStdin();
  if (file) return readFileSync(file, 'utf8');
  const body = flag(args, 'body');
  if (body !== undefined) return body;
  return words.length ? words.join(' ') : undefined;
}

// ---- lookups ----

function findCard(v: any, ref: string, opts: { trashed?: boolean } = {}): any {
  const exact = v.getCard(ref);
  if (exact) return exact;
  const pool: any[] = v.listCards({ trashed: !!opts.trashed });
  const lower = ref.toLowerCase();
  const byId = pool.filter((c) => matchesId(c.id, ref));
  if (byId.length === 1) return v.getCard(byId[0].id);
  const byTitle = pool.filter((c) => c.title.toLowerCase() === lower);
  if (byTitle.length === 1) return v.getCard(byTitle[0].id);
  if (byTitle.length > 1) throw new Error(`several cards are titled "${ref}": ${byTitle.map((c) => shortId(c.id)).join(', ')} — use an id`);
  const partial = pool.filter((c) => c.title.toLowerCase().includes(lower));
  if (partial.length === 1) return v.getCard(partial[0].id);
  if (partial.length > 1) throw new Error(`"${ref}" matches several cards: ${partial.slice(0, 8).map((c) => `"${c.title}" (${shortId(c.id)})`).join(', ')}`);
  throw new Error(`no card matches "${ref}"`);
}

function findTag(v: any, name: string): any {
  const clean = name.replace(/^#/, '').toLowerCase();
  const tag = v.listTags().find((t: any) => t.name.toLowerCase() === clean || t.id === name);
  if (!tag) throw new Error(`no tag named "${name}"`);
  return tag;
}

function findBoard(v: any, ref: string): any {
  const boards: any[] = v.listWhiteboards(false);
  const hit = boards.find((b) => b.id === ref || matchesId(b.id, ref)) ?? boards.filter((b) => b.name.toLowerCase() === ref.toLowerCase())[0] ?? (boards.filter((b) => b.name.toLowerCase().includes(ref.toLowerCase())).length === 1 ? boards.find((b) => b.name.toLowerCase().includes(ref.toLowerCase())) : undefined);
  if (!hit) throw new Error(`no whiteboard matches "${ref}"`);
  return hit;
}

/** Card titles → ids for [[links]] in Markdown. */
function linkResolver(v: any) {
  let byTitle: Map<string, any> | null = null;
  return (title: string) => {
    byTitle ??= new Map((v.listCards({}) as any[]).map((c) => [c.title.toLowerCase(), c]));
    const c = byTitle.get(title.toLowerCase());
    return c ? { id: c.id, title: c.title } : null;
  };
}

/** ![[Title]] → an embedded card, else a whiteboard with that name. */
function embedResolver(v: any) {
  const card = linkResolver(v);
  return (title: string) => {
    const c = card(title);
    if (c) return { kind: 'card' as const, ...c };
    const b = (v.listWhiteboards(false) as any[]).find((x) => x.name.toLowerCase() === title.toLowerCase());
    return b ? { kind: 'whiteboard' as const, id: b.id, title: b.name } : null;
  };
}

function mdToContent(v: any, md: string) {
  const doc = markdownToDoc(md, { cardId: linkResolver(v), embed: embedResolver(v) });
  return { content: JSON.stringify(doc), plainText: docPlainText(doc), doc };
}

function mdContext(v: any): MdContext {
  return {
    asset: (id, name) => {
      try {
        return v.filePath(id);
      } catch {
        return name ?? id;
      }
    },
    cardTitle: (id) => v.getCard(id)?.title,
  };
}

/** Plain-text value of a property (select names, relation titles, …). */
function valueText(v: any, p: any, raw: string | undefined): string {
  if (raw === undefined) return '';
  const val = JSON.parse(raw);
  switch (p.kind) {
    case 'select':
      return p.options.find((o: any) => o.id === val)?.name ?? '';
    case 'multi_select':
      return (val as string[]).map((id) => p.options.find((o: any) => o.id === id)?.name).filter(Boolean).join(', ');
    case 'checkbox':
      return val ? 'yes' : 'no';
    case 'relation':
      return (val as string[])
        .map((id) => v.getCard(id))
        .filter((c: any) => c && !c.trashedAt)
        .map((c: any) => c.title || 'Untitled')
        .join(', ');
    default:
      return String(val);
  }
}

/** Parse a value typed on the command line for a property kind. */
function parseValueFor(v: any, p: any, text: string, cardId: string): unknown {
  const t = text.trim();
  const option = (name: string) => {
    const o = p.options.find((x: any) => x.name.toLowerCase() === name.trim().toLowerCase() || x.id === name.trim());
    if (!o) throw new Error(`"${name.trim()}" is not an option of ${p.name} (${p.options.map((x: any) => x.name).join(', ') || 'none'})`);
    return o.id;
  };
  switch (p.kind) {
    case 'number': {
      const n = Number(t);
      if (!t || !Number.isFinite(n)) throw new Error(`${p.name} needs a number`);
      return n;
    }
    case 'checkbox':
      if (/^(true|yes|y|1|on|x)$/i.test(t)) return true;
      if (/^(false|no|n|0|off)$/i.test(t)) return false;
      throw new Error(`${p.name} needs yes or no`);
    case 'date': {
      if (/^today$/i.test(t)) return new Date().toISOString().slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(t)) throw new Error(`${p.name} needs a date like 2026-12-31`);
      return t;
    }
    case 'select':
      return option(t);
    case 'multi_select':
      return t.split(',').filter((x) => x.trim()).map(option);
    case 'relation':
      return t
        .split(',')
        .filter((x) => x.trim())
        .map((ref) => {
          const c = findCard(v, ref.trim());
          if (c.id === cardId) throw new Error("a card can't be related to itself");
          return c.id;
        });
    default:
      return text;
  }
}

/** "tag.Property" (or just "Property" when it is unambiguous on the card). */
function findProperty(v: any, card: any, spec: string): any {
  const dot = spec.indexOf('.');
  const groups: any[] = v.getCardProperties(card.id);
  const candidates = groups.flatMap((g) => g.properties.map((p: any) => ({ p, tag: g.tag })));
  const [tagName, propName] = dot > 0 ? [spec.slice(0, dot).replace(/^#/, ''), spec.slice(dot + 1)] : [null, spec];
  const hits = candidates.filter((x) => x.p.name.toLowerCase() === propName.toLowerCase() && (!tagName || x.tag.name.toLowerCase() === tagName.toLowerCase()));
  if (hits.length === 1) return hits[0].p;
  if (hits.length > 1) throw new Error(`several tags on this card have "${propName}": use ${hits.map((h) => `${h.tag.name}.${h.p.name}`).join(' or ')}`);
  if (tagName && !card.tags.some((t: any) => t.name.toLowerCase() === tagName.toLowerCase()))
    throw new Error(`the card doesn't have the tag #${tagName} (add it with: tesellia cards tag "${card.title}" --add ${tagName})`);
  throw new Error(`no property "${spec}" on this card's tags`);
}

// ---- commands ----

type Handler = (v: any, args: Args, rest: string[]) => unknown | Promise<unknown>;

function cardSummaryRows(cards: any[]) {
  return table([
    ['ID', 'KIND', 'UPDATED', 'TITLE'],
    ...cards.map((c) => [shortId(c.id), c.kind, date(c.updatedAt), (c.title || '(untitled)') + (c.tags.length ? '  ' + c.tags.map((t: any) => '#' + t.name).join(' ') : '')]),
  ]);
}

const commands: Record<string, Record<string, Handler> | Handler> = {
  info: (v) => {
    const cards = v.listCards({}).length;
    const boards = v.listWhiteboards(false).length;
    const tags = v.listTags().length;
    const stats = v.storageStats();
    const out = { ...v.info, cards, whiteboards: boards, tags, storage: stats };
    print(out, () =>
      [
        `${v.info.name}`,
        `  path         ${v.info.path}`,
        `  cards        ${cards}`,
        `  whiteboards  ${boards}`,
        `  tags         ${tags}`,
        `  files        ${stats.fileCount} (${(stats.filesBytes / 1024 / 1024).toFixed(1)} MB)`,
      ].join('\n'),
    );
  },

  search: (v, args, rest) => {
    const q = rest.join(' ').trim();
    if (!q) throw new UsageError('usage: tesellia search <words>');
    const tag = flag(args, 'tag');
    const results = v.searchCards(q, { tagId: tag ? findTag(v, tag).id : undefined, limit: Number(flag(args, 'limit') ?? 50) });
    print(results, () =>
      results.length
        ? results.map((c: any) => `${shortId(c.id)}  ${c.title || '(untitled)'}\n          ${oneLine(c.excerpt).replace(/\[\[|\]\]/g, '*')}`).join('\n')
        : 'No matches.',
    );
  },

  cards: {
    list: (v, args) => {
      const tag = flag(args, 'tag');
      const cards = v.listCards({
        tagId: tag ? findTag(v, tag).id : undefined,
        kind: flag(args, 'kind'),
        sort: flag(args, 'sort') ?? 'updated',
        limit: flag(args, 'limit') ? Number(flag(args, 'limit')) : undefined,
        trashed: args.flags.has('trashed'),
      });
      print(cards, () => (cards.length ? cardSummaryRows(cards) : 'No cards.'));
    },
    show: (v, _args, rest) => {
      const card = findCard(v, rest.join(' '));
      const props = (v.getCardProperties(card.id) as any[]).flatMap((g) =>
        g.properties
          .map((p: any) => ({ tag: g.tag.name, name: p.name, value: valueText(v, p, g.values.find((x: any) => x.propertyId === p.id)?.value) }))
          .filter((x: any) => x.value),
      );
      const body = docToMarkdown(card.content, card.plainText, mdContext(v));
      print({ ...card, properties: props, markdown: body }, () => {
        const head = [`# ${card.title || 'Untitled'}`];
        const meta = [`id: ${card.id}`, `kind: ${card.kind}`, `updated: ${date(card.updatedAt)}`];
        if (card.url) meta.push(`url: ${card.url}`);
        if (card.tags.length) meta.push(`tags: ${card.tags.map((t: any) => '#' + t.name).join(' ')}`);
        for (const p of props) meta.push(`${p.tag}.${p.name}: ${p.value}`);
        return [...head, '', ...meta.map((m) => `> ${m}`), '', body].join('\n');
      });
    },
    create: (v, args, rest) => {
      let md = bodyFrom(args, rest) ?? '';
      let title = flag(args, 'title');
      if (!title) {
        const split = splitTitle(md);
        if (split.title) {
          title = split.title;
          md = split.body;
        }
      }
      const { content, plainText } = mdToContent(v, md);
      const card = v.createCard({ title: title ?? '', content, plainText });
      const tags = flag(args, 'tag');
      if (tags) v.setCardTags(card.id, tags.split(',').map((t) => t.trim().replace(/^#/, '')).filter(Boolean));
      const out = v.getCard(card.id);
      print(out, () => `Created "${out.title || 'Untitled'}" (${out.id})`);
    },
    append: (v, args, rest) => {
      const [ref, ...words] = rest;
      if (!ref) throw new UsageError('usage: tesellia cards append <card> <markdown…>   (or --stdin / --file)');
      const card = findCard(v, ref);
      const md = bodyFrom(args, words);
      if (!md?.trim()) throw new UsageError('nothing to append');
      const current = JSON.parse(card.content || '{"type":"doc","content":[]}');
      const extra = markdownToDoc(md, { cardId: linkResolver(v), embed: embedResolver(v) });
      const keep = (current.content ?? []).filter((n: any, _i: number, all: any[]) => !(all.length === 1 && n.type === 'paragraph' && !n.content));
      const doc = { ...current, type: 'doc', content: [...keep, ...extra.content] };
      v.updateCard(card.id, { content: JSON.stringify(doc), plainText: docPlainText(doc) });
      print({ id: card.id }, () => `Appended to "${card.title || 'Untitled'}"`);
    },
    edit: (v, args, rest) => {
      const card = findCard(v, rest.join(' '));
      const patch: any = {};
      const title = flag(args, 'title');
      if (title !== undefined) patch.title = title;
      const md = bodyFrom(args);
      if (md !== undefined) Object.assign(patch, mdToContent(v, md), { doc: undefined });
      delete patch.doc;
      if (!Object.keys(patch).length) throw new UsageError('nothing to change: pass --title and/or --body/--file/--stdin');
      const out = v.updateCard(card.id, patch);
      print(out, () => `Updated "${out.title || 'Untitled'}"`);
    },
    tag: (v, args, rest) => {
      const card = findCard(v, rest.join(' '));
      const clean = (s?: string) => (s ?? '').split(',').map((t) => t.trim().replace(/^#/, '')).filter(Boolean);
      const set = flag(args, 'set');
      let names: string[] = set !== undefined ? clean(set) : card.tags.map((t: any) => t.name);
      names = [...names, ...clean(flag(args, 'add'))];
      const remove = new Set(clean(flag(args, 'remove')).map((t) => t.toLowerCase()));
      names = names.filter((n) => !remove.has(n.toLowerCase()));
      if (set === undefined && !args.flags.has('add') && !args.flags.has('remove')) throw new UsageError('usage: tesellia cards tag <card> --add a,b | --remove a | --set a,b');
      const tags = v.setCardTags(card.id, names);
      print(tags, () => `"${card.title || 'Untitled'}": ${tags.map((t: any) => '#' + t.name).join(' ') || 'no tags'}`);
    },
    trash: (v, _args, rest) => {
      const card = findCard(v, rest.join(' '));
      v.trashCard(card.id);
      print({ id: card.id }, () => `Moved "${card.title || 'Untitled'}" to the trash`);
    },
    restore: (v, _args, rest) => {
      const card = findCard(v, rest.join(' '), { trashed: true });
      v.restoreCard(card.id);
      print({ id: card.id }, () => `Restored "${card.title || 'Untitled'}"`);
    },
    links: (v, _args, rest) => {
      const card = findCard(v, rest.join(' '));
      const backlinks = v.listBacklinks(card.id);
      const refs = v.listRelationRefs(card.id);
      const boards = v.whiteboardsForCard(card.id);
      print({ backlinks, relations: refs, whiteboards: boards }, () =>
        [
          `Linked from (${backlinks.length}):`,
          ...backlinks.map((c: any) => `  ${shortId(c.id)}  ${c.title || 'Untitled'}`),
          `Related from (${refs.length}):`,
          ...refs.map((r: any) => `  ${shortId(r.cardId)}  ${r.title || 'Untitled'}  (#${r.tag.name}.${r.propertyName})`),
          `On whiteboards (${boards.length}):`,
          ...boards.map((b: any) => `  ${shortId(b.id)}  ${b.name}`),
        ].join('\n'),
      );
    },
  },

  tags: {
    list: (v) => {
      const tags = v.listTags();
      print(tags, () => (tags.length ? table([['TAG', 'CARDS'], ...tags.map((t: any) => ['#' + t.name, String(t.cardCount)])]) : 'No tags.'));
    },
    table: (v, args, rest) => {
      const tag = findTag(v, rest.join(' '));
      const t = v.getTagTable(tag.id);
      const rows = t.rows.map((r: any) => ({
        id: r.cardId,
        title: r.title,
        ...Object.fromEntries(t.properties.map((p: any) => [p.name, valueText(v, p, r.values.find((x: any) => x.propertyId === p.id)?.value)])),
      }));
      if (args.flags.has('json')) return print({ properties: t.properties, rows }, () => '');
      if (flag(args, 'format') === 'csv') {
        const esc = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
        process.stdout.write([['title', ...t.properties.map((p: any) => p.name)], ...rows.map((r: any) => [r.title, ...t.properties.map((p: any) => r[p.name])])].map((r) => r.map(esc).join(',')).join('\n') + '\n');
        return;
      }
      print(rows, () => (rows.length ? table([['TITLE', ...t.properties.map((p: any) => p.name.toUpperCase())], ...rows.map((r: any) => [r.title || 'Untitled', ...t.properties.map((p: any) => r[p.name])])]) : `No cards with #${tag.name}.`));
    },
    'add-prop': (v, args, rest) => {
      const [tagName, name, kind = 'text'] = rest;
      if (!tagName || !name) throw new UsageError('usage: tesellia tags add-prop <tag> <name> [text|number|select|multi_select|date|checkbox|url|relation] [--options a,b]');
      const tag = findTag(v, tagName);
      const options = (flag(args, 'options') ?? '').split(',').map((o) => o.trim()).filter(Boolean).map((o) => ({ id: '', name: o }));
      const p = v.addTagProperty(tag.id, { name, kind, options });
      print(p, () => `Added ${p.kind} property "${p.name}" to #${tag.name}`);
    },
    props: (v, _args, rest) => {
      const tag = findTag(v, rest.join(' '));
      const props = v.listTagProperties(tag.id);
      print(props, () => (props.length ? table([['PROPERTY', 'KIND', 'OPTIONS'], ...props.map((p: any) => [p.name, p.kind, p.options.map((o: any) => o.name).join(', ')])]) : `#${tag.name} has no properties.`));
    },
  },

  props: {
    set: (v, _args, rest) => {
      const [ref, spec, ...valueWords] = rest;
      if (!ref || !spec || !valueWords.length) throw new UsageError('usage: tesellia props set <card> <tag.Property> <value>');
      const card = findCard(v, ref);
      const p = findProperty(v, card, spec);
      const value = parseValueFor(v, p, valueWords.join(' '), card.id);
      v.setCardProperty(card.id, p.id, JSON.stringify(value));
      const raw = (v.getCardProperties(card.id) as any[]).flatMap((g) => g.values).find((x: any) => x.propertyId === p.id)?.value;
      print({ cardId: card.id, propertyId: p.id, value }, () => `${card.title || 'Untitled'} · ${p.name} = ${valueText(v, p, raw)}`);
    },
    clear: (v, _args, rest) => {
      const [ref, spec] = rest;
      if (!ref || !spec) throw new UsageError('usage: tesellia props clear <card> <tag.Property>');
      const card = findCard(v, ref);
      const p = findProperty(v, card, spec);
      v.setCardProperty(card.id, p.id, null);
      print({ cardId: card.id, propertyId: p.id }, () => `Cleared ${p.name} on "${card.title || 'Untitled'}"`);
    },
  },

  journal: {
    show: (v, _args, rest) => {
      const day = journalDate(rest[0]);
      const entry = v.getJournal(day);
      const md = entry ? docToMarkdown(entry.content, entry.plainText, mdContext(v)) : '';
      print({ date: day, markdown: md, entry }, () => (entry ? `# ${day}\n\n${md}` : `Nothing written on ${day}.`));
    },
    append: (v, args, rest) => {
      const day = journalDate(flag(args, 'date'));
      const md = bodyFrom(args, rest);
      if (!md?.trim()) throw new UsageError('usage: tesellia journal append [--date YYYY-MM-DD] <markdown…>   (or --stdin)');
      const entry = v.getJournal(day);
      const current = entry ? JSON.parse(entry.content) : { type: 'doc', content: [] };
      const extra = markdownToDoc(md, { cardId: linkResolver(v), embed: embedResolver(v) });
      const keep = (current.content ?? []).filter((n: any, _i: number, all: any[]) => !(all.length === 1 && n.type === 'paragraph' && !n.content));
      const doc = { type: 'doc', content: [...keep, ...extra.content] };
      v.saveJournal(day, JSON.stringify(doc), docPlainText(doc));
      print({ date: day }, () => `Added to the journal for ${day}`);
    },
    list: (v, args) => {
      const to = journalDate(flag(args, 'to'));
      const from = flag(args, 'from') ?? new Date(Date.parse(to) - 30 * 86400000).toISOString().slice(0, 10);
      const dates = v.listJournalDates(from, to);
      print(dates, () => (dates.length ? dates.join('\n') : `No journal entries between ${from} and ${to}.`));
    },
  },

  programs: {
    list: (v) => {
      const cards = v.listCards({ kind: 'program' });
      print(cards, () => (cards.length ? cardSummaryRows(cards) : 'No programs.'));
    },
    show: (v, _args, rest) => {
      const card = findCard(v, rest.join(' '));
      const prog = v.getProgram(card.id);
      if (!prog) throw new Error(`"${card.title}" is not a program`);
      print(prog, () => prog.source);
    },
    create: (v, args, rest) => {
      const title = flag(args, 'title') ?? rest.join(' ');
      const language = flag(args, 'language') ?? 'jsx';
      const source = bodyFrom(args) ?? '';
      const css = flag(args, 'css') ? readFileSync(flag(args, 'css')!, 'utf8') : '';
      const prog = v.createProgram(title, language, source, css);
      print(prog, () => `Created program "${title || 'Untitled'}" (${prog.cardId})`);
    },
    edit: (v, args, rest) => {
      const card = findCard(v, rest.join(' '));
      const prog = v.getProgram(card.id);
      if (!prog) throw new Error(`"${card.title}" is not a program`);
      const source = bodyFrom(args) ?? prog.source;
      const css = flag(args, 'css') ? readFileSync(flag(args, 'css')!, 'utf8') : prog.css;
      const out = v.saveProgram(card.id, flag(args, 'language') ?? prog.language, source, css);
      print(out, () => `Updated program "${card.title}"`);
    },
    data: (v, args, rest) => {
      const card = findCard(v, rest.join(' '));
      const prog = v.getProgram(card.id);
      if (!prog) throw new Error(`"${card.title}" is not a program`);
      if (args.flags.has('stdin') || flag(args, 'set') !== undefined) {
        const json = flag(args, 'set') ?? readStdin();
        v.setProgramData(card.id, json);
        return print({ ok: true }, () => 'Data saved.');
      }
      print(JSON.parse(prog.data), () => JSON.stringify(JSON.parse(prog.data), null, 2));
    },
  },

  tasks: {
    list: (v, args) => {
      const src = flag(args, 'source');
      if (src && src !== 'journal' && src !== 'card') throw new UsageError('--source is journal or card');
      const tasks = v.findTasks({ done: args.flags.has('all'), source: src });
      const idOf = (t: any) => `${t.source === 'journal' ? 'j' : 'c'}:${t.source === 'journal' ? t.refId : shortId(t.refId)}#${t.index}`;
      print(
        tasks.map((t: any) => ({ ...t, id: idOf(t) })),
        () =>
          tasks.length
            ? tasks.map((t: any) => `${t.checked ? '[x]' : '[ ]'} ${'  '.repeat(t.depth)}${t.text}   ${idOf(t)}  (${t.source === 'journal' ? t.refId : t.title || 'Untitled'})`).join('\n')
            : 'No open tasks.',
      );
    },
    done: (v, args, rest) => {
      const ref = rest[0];
      const m = ref && /^(j|c):(.+)#(\d+)$/.exec(ref);
      if (!m) throw new UsageError('usage: tesellia tasks done <id>   (ids come from "tesellia tasks list", e.g. j:2026-12-01#0)');
      const source = m[1] === 'j' ? 'journal' : 'card';
      const refId = source === 'card' ? findCard(v, m[2]).id : m[2];
      v.setTaskChecked(source, refId, Number(m[3]), !args.flags.has('undo'));
      print({ source, refId, index: Number(m[3]) }, () => `${args.flags.has('undo') ? 'Reopened' : 'Done'}: ${ref}`);
    },
  },

  boards: {
    list: (v) => {
      const boards = v.listWhiteboards(false);
      print(boards, () => (boards.length ? table([['ID', 'CARDS', 'UPDATED', 'NAME'], ...boards.map((b: any) => [shortId(b.id), String(b.cardCount), date(b.updatedAt), b.name])]) : 'No whiteboards.'));
    },
    show: (v, _args, rest) => {
      const b = findBoard(v, rest.join(' '));
      const data = v.getWhiteboard(b.id);
      const label = (e: any) => (e.kind === 'card' ? e.cardTitle || 'Untitled' : e.kind === 'whiteboard' ? `▦ ${e.refWhiteboardName}` : e.kind === 'section' || e.kind === 'text' ? oneLine(e.text) || `(${e.kind})` : e.fileName || e.kind);
      const byId = new Map(data.elements.map((e: any) => [e.id, e]));
      print(data, () =>
        [
          `${data.board.name}  (${data.elements.length} elements, ${data.connections.length} connections)`,
          table([['KIND', 'X', 'Y', 'CONTENT'], ...data.elements.map((e: any) => [e.kind, String(Math.round(e.x)), String(Math.round(e.y)), label(e)])]),
          ...(data.connections.length ? ['', 'Connections:', ...data.connections.map((c: any) => `  ${label(byId.get(c.fromId))} → ${label(byId.get(c.toId))}${c.label ? `  "${c.label}"` : ''}`)] : []),
        ].join('\n'),
      );
    },
    create: (v, _args, rest) => {
      const name = rest.join(' ').trim();
      if (!name) throw new UsageError('usage: tesellia boards create <name>');
      const b = v.createWhiteboard(name);
      print(b, () => `Created whiteboard "${b.name}" (${b.id})`);
    },
    add: (v, args, rest) => {
      const [boardRef, ...cardWords] = rest;
      if (!boardRef || !cardWords.length) throw new UsageError('usage: tesellia boards add <board> <card> [--x N --y N]');
      const b = findBoard(v, boardRef);
      const card = findCard(v, cardWords.join(' '));
      const data = v.getWhiteboard(b.id);
      // Default placement: to the right of everything on the board.
      const right = data.elements.reduce((m: number, e: any) => Math.max(m, e.x + e.w), 0);
      const x = flag(args, 'x') !== undefined ? Number(flag(args, 'x')) : data.elements.length ? right + 40 : 0;
      const y = flag(args, 'y') !== undefined ? Number(flag(args, 'y')) : 0;
      const el = v.addElement(b.id, { kind: 'card', cardId: card.id, x, y });
      print(el, () => `Added "${card.title || 'Untitled'}" to ${b.name}`);
    },
  },

  import: async (v, args, rest) => {
    if (!rest.length) throw new UsageError('usage: tesellia import <file…> [--tag a,b]');
    const tags = (flag(args, 'tag') ?? '').split(',').map((t) => t.trim()).filter(Boolean);
    const out: any[] = [];
    for (const path of rest) {
      if (!existsSync(path) || !statSync(path).isFile()) throw new Error(`not a file: ${path}`);
      const name = basename(path);
      let card: any;
      if (/\.(md|markdown|txt)$/i.test(name)) {
        const text = readFileSync(path, 'utf8');
        const isMd = !/\.txt$/i.test(name);
        const split = isMd ? splitTitle(text) : { title: null, body: text };
        const md = isMd ? split.body : text.split(/\r?\n/).map((l) => l.replace(/([\\`*_[\]#>|-])/g, '\\$1')).join('\n\n');
        const { content, plainText } = mdToContent(v, md);
        card = v.createCard({ title: split.title ?? name.replace(/\.(md|markdown|txt)$/i, ''), content, plainText });
      } else {
        const file = v.importFile(resolve(path));
        const title = name.replace(/\.[a-z0-9]{1,6}$/i, '');
        if (file.mime.startsWith('image/')) {
          const doc = { type: 'doc', content: [{ type: 'image', attrs: { src: `tesellia-file://f/${file.id}`, alt: name } }] };
          card = v.createCard({ title, content: JSON.stringify(doc), plainText: '' });
        } else if (file.mime === 'application/pdf') {
          card = v.createCard({ title, fileId: file.id, docText: await pdfText(v.filePath(file.id)) });
        } else if (/^(audio|video)\//.test(file.mime)) {
          // A subtitle file next to the recording (same name, .vtt or .srt) becomes its transcript.
          const base = resolve(path).replace(/\.[^./\\]+$/, '');
          const subs = ['.vtt', '.srt', '.VTT', '.SRT'].map((ext) => base + ext).find((f) => existsSync(f));
          const cues = subs ? parseSubtitles(readFileSync(subs, 'utf8')) : [];
          if (subs && cues.length) {
            const t = v.importFile(subs);
            card = v.createCard({
              title,
              fileId: file.id,
              webMeta: JSON.stringify({ transcriptFileId: t.id, transcriptName: t.name }),
              docText: cues.map((c) => c.text).join('\n'),
            });
          } else card = v.createCard({ title, fileId: file.id });
        } else {
          out.push({ file, card: null });
          continue;
        }
      }
      if (tags.length) v.setCardTags(card.id, tags);
      out.push({ file: name, card: v.getCard(card.id) });
    }
    print(out, () => out.map((o) => (o.card ? `Imported ${typeof o.file === 'string' ? o.file : o.file.name} → "${o.card.title}" (${shortId(o.card.id)})` : `Stored ${o.file.name} (no card form; add it to a whiteboard in the app)`)).join('\n'));
  },


  backup: async (v, _args, rest) => {
    const dest = resolve(rest[0] ?? `${v.info.name.replace(/[^\w.-]+/g, '_')}-${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15).replace('T', '-')}.zip`);
    const info = await v.backupTo(dest);
    print(info, () => `Backed up ${info.manifest.fileCount} files (${(info.size / 1024).toFixed(1)} KB) to ${info.path}`);
  },
};

async function pdfText(path: string): Promise<string | undefined> {
  try {
    const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const doc = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(path)), isEvalSupported: false, useSystemFonts: false }).promise;
    const pages: string[] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const tc = await page.getTextContent();
      pages.push(tc.items.map((it: any) => it.str ?? '').join(' '));
    }
    await doc.destroy();
    return pages.join('\n').slice(0, 2_000_000);
  } catch {
    return undefined; // no text layer / pdf.js unavailable: the card is still created
  }
}

function journalDate(s?: string): string {
  if (!s || /^today$/i.test(s)) return localDate(new Date());
  if (/^yesterday$/i.test(s)) return localDate(new Date(Date.now() - 86400000));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new UsageError(`expected a date like 2026-12-31, got "${s}"`);
  return s;
}

function localDate(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const HELP = `Tesellia ${VERSION} — command-line access to a vault

Usage: tesellia [--vault <folder|name>] [--json] <command> [args]

The vault defaults to the one last opened in the app (or $TESELLIA_VAULT).
<card> is an id, an id prefix, or a title (exact or a unique part of it).

  vaults                                  Known vaults
  info                                    Vault summary
  search <words> [--tag t] [--limit n]    Full-text search

  cards list [--tag t] [--kind note|pdf|media|web] [--sort updated|created|title] [--limit n] [--trashed]
  cards show <card>                       Print a card as Markdown
  cards create [--title T] [--tag a,b] [<markdown…> | --body md | --file f.md | --stdin]
  cards append <card> [<markdown…> | --body md | --file f.md | --stdin]
  cards edit <card> [--title T] [--body md | --file f.md | --stdin]
  cards tag <card> --add a,b | --remove a | --set a,b
  cards links <card>                      Backlinks, relations and whiteboards
  cards trash <card> · cards restore <card>

  tags list
  tags props <tag>                        A tag's properties
  tags add-prop <tag> <name> [kind] [--options a,b]
  tags table <tag> [--format csv]         A tag's cards with their property values

  props set <card> <tag.Property> <value> Select options by name; multi-select and
                                          relations as a,b (relations take card titles)
  props clear <card> <tag.Property>

  journal show [date|today|yesterday]
  journal append [--date d] [<markdown…> | --stdin]
  journal list [--from d] [--to d]

  programs list · programs show <card>    Programs (cards that run code)
  programs create --title T [--language jsx|html] [--file code.jsx | --stdin] [--css style.css]
  programs edit <card> [--file code.jsx | --stdin] [--css style.css]
  programs data <card> [--set '{"k":1}' | --stdin]   Read or replace a program's saved data

  tasks list [--all] [--source journal|card]   Open tasks from the journal and cards
  tasks done <id> [--undo]                Tick a task (ids from "tasks list")

  boards list · boards show <board> · boards create <name>
  boards add <board> <card> [--x N --y N]

  import <file…> [--tag a,b]              Markdown/text → notes, PDFs/audio/video/images → cards
  backup [file.zip]                       Zip backup of the whole vault

Options: --json for machine-readable output, --help, --version`;

async function main() {
  const args = parseArgs(process.argv.slice(2));
  asJson = args.flags.has('json');
  if (args.flags.has('version')) return void console.log(VERSION);
  const [cmd, sub, ...rest] = args.positional;
  if (!cmd || args.flags.has('help') || cmd === 'help') return void console.log(HELP);

  if (cmd === 'vaults') {
    const core = loadCore();
    const reg = readRegistry();
    const list = reg.recent.map((r) => ({ ...r, last: r.path === reg.lastOpened || r.id === reg.lastOpened, missing: !core.Vault.isVault(r.path) }));
    return print(list, () => (list.length ? table([['', 'NAME', 'PATH'], ...list.map((r) => [r.last ? '*' : r.missing ? '!' : '', r.name, r.path])]) : 'No vaults opened yet.'));
  }

  const entry = commands[cmd];
  if (!entry) throw new UsageError(`unknown command "${cmd}" (see tesellia --help)`);
  let handler: Handler;
  let handlerArgs: string[];
  if (typeof entry === 'function') {
    handler = entry;
    handlerArgs = [sub, ...rest].filter((x) => x !== undefined);
  } else {
    const h = sub ? entry[sub] : undefined;
    if (!h) throw new UsageError(`usage: tesellia ${cmd} ${Object.keys(entry).join('|')}`);
    handler = h;
    handlerArgs = rest;
  }

  const core = loadCore();
  const vault = core.Vault.open(vaultPath(args, core));
  try {
    await handler(vault, args, handlerArgs);
  } finally {
    vault.close();
  }
}

main().catch((e) => {
  process.stderr.write(`tesellia: ${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(e instanceof UsageError ? 2 : 1);
});
