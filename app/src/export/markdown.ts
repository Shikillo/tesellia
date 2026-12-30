// Markdown export: cards (with front matter), journal entries and whiteboard indexes.
/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any;

export interface MdContext {
  /** Relative path (from the note) of an exported attachment, by vault file id. */
  asset(fileId: string, name?: string): string;
  /** Current title of a linked card (for [[wiki links]]). */
  cardTitle(id: string): string | undefined;
}

const FILE_ID = /tesellia-file:\/\/f\/([0-9a-f-]+)/i;

function escapeText(s: string) {
  return s.replace(/([\\`*_[\]])/g, '\\$1');
}

/** Obsidian-style block anchor (" ^id") for blocks that links point to. */
const blockAnchor = (n: Json) => (n.attrs?.blockId ? ` ^${n.attrs.blockId}` : '');

function inline(nodes: Json[] | undefined, ctx: MdContext): string {
  return (nodes ?? [])
    .map((n) => {
      if (n.type === 'hardBreak') return '  \n';
      if (n.type === 'inlineMath') return '$' + (n.attrs?.latex ?? '') + '$';
      if (n.type === 'cardLink') return `[[${ctx.cardTitle(n.attrs?.id) ?? n.attrs?.title ?? 'Untitled'}${n.attrs?.blockId ? `#^${n.attrs.blockId}` : ''}]]`;
      if (n.type === 'image') return image(n, ctx);
      if (n.type !== 'text') return inline(n.content, ctx);
      const isCode = (n.marks ?? []).some((m: Json) => m.type === 'code');
      let t: string = isCode ? n.text : escapeText(n.text ?? '');
      for (const m of n.marks ?? []) {
        if (m.type === 'bold') t = `**${t}**`;
        else if (m.type === 'italic') t = `*${t}*`;
        else if (m.type === 'strike') t = `~~${t}~~`;
        else if (m.type === 'code') t = '`' + t + '`';
        else if (m.type === 'highlight') t = `==${t}==`;
        else if (m.type === 'underline') t = `<u>${t}</u>`;
        else if (m.type === 'textStyle' && m.attrs?.color) t = `<span style="color: ${m.attrs.color}">${t}</span>`;
        else if (m.type === 'link') t = `[${t}](${m.attrs?.href ?? ''})`;
      }
      return t;
    })
    .join('');
}

function image(n: Json, ctx: MdContext): string {
  const src: string = n.attrs?.src ?? '';
  const m = FILE_ID.exec(src);
  const target = m ? ctx.asset(m[1], n.attrs?.alt) : src;
  const alt = String(n.attrs?.alt ?? '').replace(/[[\]]/g, '');
  const caption = n.attrs?.caption ? ` "${String(n.attrs.caption).replace(/"/g, '\\"')}"` : '';
  return `![${alt}](${encodeURI(target)}${caption})`;
}

const prefix = (text: string, p: string, first = p) =>
  text
    .split('\n')
    .map((l, i) => (i === 0 ? first : p) + l)
    .join('\n');

function list(n: Json, ctx: MdContext, ordered: boolean): string {
  return (n.content ?? [])
    .map((li: Json, i: number) => {
      const marker = n.type === 'taskList' ? `- [${li.attrs?.checked ? 'x' : ' '}] ` : ordered ? `${(n.attrs?.start ?? 1) + i}. ` : '- ';
      const body = blocks(li.content, ctx).trim();
      return prefix(body, ' '.repeat(marker.length), marker);
    })
    .join('\n');
}

function table(n: Json, ctx: MdContext): string {
  const rows: string[][] = (n.content ?? []).map((row: Json) =>
    (row.content ?? []).map((cell: Json) => blocks(cell.content, ctx).trim().replace(/\n+/g, '<br>').replace(/\|/g, '\\|')),
  );
  if (!rows.length) return '';
  const cols = Math.max(...rows.map((r) => r.length));
  const pad = (r: string[]) => `| ${[...r, ...Array(cols - r.length).fill('')].join(' | ')} |`;
  return [pad(rows[0]), `| ${Array(cols).fill('---').join(' | ')} |`, ...rows.slice(1).map(pad)].join('\n');
}

const CALLOUT_TAG: Record<string, string> = { info: 'NOTE', tip: 'TIP', warning: 'WARNING', danger: 'CAUTION' };
const FENCE = '```';

function block(n: Json, ctx: MdContext): string {
  switch (n.type) {
    case 'paragraph':
      return inline(n.content, ctx) + blockAnchor(n);
    case 'heading':
      return `${'#'.repeat(n.attrs?.level ?? 1)} ${inline(n.content, ctx)}${blockAnchor(n)}`;
    case 'bulletList':
    case 'taskList':
      return list(n, ctx, false);
    case 'orderedList':
      return list(n, ctx, true);
    case 'blockquote':
      return prefix(blocks(n.content, ctx).trim(), '> ');
    case 'codeBlock':
      return FENCE + (n.attrs?.language ?? '') + '\n' + (n.content ?? []).map((t: Json) => t.text ?? '').join('') + '\n' + FENCE;
    case 'horizontalRule':
      return '---';
    case 'image':
      return image(n, ctx);
    case 'table':
      return table(n, ctx);
    case 'blockMath':
      return '$$\n' + (n.attrs?.latex ?? '') + '\n$$';
    case 'embed': {
      const title = n.attrs?.kind === 'card' ? (ctx.cardTitle(n.attrs?.id) ?? n.attrs?.title) : n.attrs?.title;
      return `![[${title || 'Untitled'}]]`;
    }
    case 'callout':
      return prefix(`[!${CALLOUT_TAG[n.attrs?.kind] ?? 'NOTE'}]\n${blocks(n.content, ctx).trim()}`, '> ');
    case 'details': {
      const summary = (n.content ?? []).find((c: Json) => c.type === 'detailsSummary');
      const content = (n.content ?? []).find((c: Json) => c.type === 'detailsContent');
      return `<details>\n<summary>${inline(summary?.content, ctx)}</summary>\n\n${blocks(content?.content, ctx).trim()}\n\n</details>`;
    }
    default:
      return n.content ? blocks(n.content, ctx) : '';
  }
}

function blocks(nodes: Json[] | undefined, ctx: MdContext): string {
  return (nodes ?? [])
    .map((n) => block(n, ctx))
    .filter((s) => s !== '')
    .join('\n\n');
}

/** A stored TipTap document (JSON string) as Markdown. Falls back to the plain text. */
export function docToMarkdown(content: string, plainText: string, ctx: MdContext): string {
  if (content) {
    try {
      return blocks(JSON.parse(content).content, ctx).trim();
    } catch {
      /* fall through */
    }
  }
  return plainText.trim();
}

/** YAML front matter for simple scalar/list values. */
export function frontMatter(fields: Record<string, string | number | boolean | string[] | undefined | null>): string {
  const q = (v: string) => (/^[\w .,()/@#+-]*$/.test(v) && v.trim() === v && v !== '' ? v : JSON.stringify(v));
  const lines = Object.entries(fields)
    .filter(([, v]) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && !v.length))
    .map(([k, v]) => (Array.isArray(v) ? `${k}:\n${v.map((x) => `  - ${q(x)}`).join('\n')}` : `${k}: ${typeof v === 'string' ? q(v) : v}`));
  return lines.length ? `---\n${lines.join('\n')}\n---\n\n` : '';
}

/** A file name from a title: no path characters, not empty, not too long. */
export function fileSafe(title: string, fallback = 'Untitled'): string {
  const cleaned = title
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .split('')
    .filter((ch) => ch.charCodeAt(0) >= 32)
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
  return (cleaned || fallback).slice(0, 100).replace(/^\.+/, '');
}
