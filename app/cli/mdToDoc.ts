// Markdown → the editor's document JSON (TipTap/ProseMirror), without a DOM.
// Used by the command-line tool. Covers what the Markdown export writes:
// headings, lists (incl. task lists), quotes and callouts (> [!TIP]), code,
// tables, rules, images, $$math$$ / $math$, links and [[card links]].
import { marked, type Token, type Tokens } from 'marked';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any;

export interface MdOptions {
  /** Resolve a [[Title]] to a card id (null → left as plain text). */
  cardId?(title: string): { id: string; title: string } | null;
  /** Resolve a ![[Title]] line to an embedded card or whiteboard (null → plain text). */
  embed?(title: string): { kind: 'card' | 'whiteboard'; id: string; title: string } | null;
}

const CALLOUT_KIND: Record<string, string> = { NOTE: 'info', INFO: 'info', TIP: 'tip', WARNING: 'warning', CAUTION: 'danger', DANGER: 'danger', IMPORTANT: 'warning' };

type Mark = { type: string; attrs?: Json };

function textNode(text: string, marks: Mark[]): Json | null {
  if (!text) return null;
  return marks.length ? { type: 'text', text, marks: marks.map((m) => ({ ...m })) } : { type: 'text', text };
}

/** Plain text with $math$ and [[links]] split out. */
function splitText(text: string, marks: Mark[], opts: MdOptions): Json[] {
  const out: Json[] = [];
  const re = /\$([^$\n]+?)\$|\[\[([^\]\n]+)\]\]/g;
  let last = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const before = textNode(text.slice(last, m.index), marks);
    if (before) out.push(before);
    if (m[1] !== undefined) out.push({ type: 'inlineMath', attrs: { latex: m[1] } });
    else {
      const card = opts.cardId?.(m[2].trim());
      out.push(card ? { type: 'cardLink', attrs: { id: card.id, title: card.title } } : textNode(m[0], marks));
    }
    last = m.index + m[0].length;
  }
  const rest = textNode(text.slice(last), marks);
  if (rest) out.push(rest);
  return out;
}

function inline(tokens: Token[] | undefined, opts: MdOptions, marks: Mark[] = []): Json[] {
  const out: Json[] = [];
  for (const t of tokens ?? []) {
    switch (t.type) {
      case 'text':
      case 'escape': {
        const tt = t as Tokens.Text;
        if (tt.tokens?.length) out.push(...inline(tt.tokens, opts, marks));
        else out.push(...splitText(decode(tt.text), marks, opts));
        break;
      }
      case 'strong':
        out.push(...inline((t as Tokens.Strong).tokens, opts, [...marks, { type: 'bold' }]));
        break;
      case 'em':
        out.push(...inline((t as Tokens.Em).tokens, opts, [...marks, { type: 'italic' }]));
        break;
      case 'del':
        out.push(...inline((t as Tokens.Del).tokens, opts, [...marks, { type: 'strike' }]));
        break;
      case 'codespan': {
        const n = textNode(decode((t as Tokens.Codespan).text), [...marks, { type: 'code' }]);
        if (n) out.push(n);
        break;
      }
      case 'link': {
        const l = t as Tokens.Link;
        out.push(...inline(l.tokens, opts, [...marks, { type: 'link', attrs: { href: l.href } }]));
        break;
      }
      case 'br':
        out.push({ type: 'hardBreak' });
        break;
      case 'image': {
        // Inline images become their alt text; block images are handled by `blocks`.
        const n = textNode((t as Tokens.Image).text, marks);
        if (n) out.push(n);
        break;
      }
      default: {
        const raw = (t as { text?: string; raw?: string }).text ?? t.raw;
        const n = textNode(raw, marks);
        if (n) out.push(n);
      }
    }
  }
  return out;
}

const paragraph = (content: Json[]): Json => (content.length ? { type: 'paragraph', content } : { type: 'paragraph' });

function decode(s: string) {
  return s.replace(/&(amp|lt|gt|quot|#39);/g, (_, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" })[e as string] as string);
}

function listItems(list: Tokens.List, opts: MdOptions): Json {
  const task = list.items.length > 0 && list.items.every((i) => i.task);
  const items = list.items.map((item) => {
    // Task markers are already stripped from the item's tokens by marked.
    const content = blocks(item.tokens.filter((t) => t.type !== 'checkbox'), opts, true);
    const node: Json = { type: task ? 'taskItem' : 'listItem', content: content.length ? content : [paragraph([])] };
    if (task) node.attrs = { checked: !!item.checked };
    return node;
  });
  if (task) return { type: 'taskList', content: items };
  if (list.ordered) return { type: 'orderedList', attrs: { start: typeof list.start === 'number' ? list.start : 1 }, content: items };
  return { type: 'bulletList', content: items };
}

function blocks(tokens: Token[], opts: MdOptions, tight = false): Json[] {
  const out: Json[] = [];
  for (const t of tokens) {
    switch (t.type) {
      case 'space':
      case 'def':
        break;
      case 'heading': {
        const h = t as Tokens.Heading;
        out.push({ type: 'heading', attrs: { level: Math.min(h.depth, 3) }, content: inline(h.tokens, opts) });
        break;
      }
      case 'paragraph':
      case 'text': {
        const p = t as Tokens.Paragraph;
        const embed = /^\s*!\[\[([^\]\n]+)\]\]\s*$/.exec(p.raw);
        const target = embed ? opts.embed?.(embed[1].trim()) : null;
        if (target) {
          out.push({ type: 'embed', attrs: target });
          break;
        }
        const math = /^\s*\$\$([\s\S]+?)\$\$\s*$/.exec(p.raw);
        if (math) {
          out.push({ type: 'blockMath', attrs: { latex: math[1].trim() } });
          break;
        }
        const only = p.tokens?.length === 1 && p.tokens[0].type === 'image' ? (p.tokens[0] as Tokens.Image) : null;
        if (only && /^(https?:|tesellia-file:)/i.test(only.href)) {
          out.push({ type: 'image', attrs: { src: only.href, alt: only.text || null, caption: only.title || null } });
          break;
        }
        out.push(paragraph(p.tokens ? inline(p.tokens, opts) : splitText(p.text, [], opts)));
        break;
      }
      case 'code': {
        const c = t as Tokens.Code;
        if (c.lang === 'math' || c.lang === 'latex') out.push({ type: 'blockMath', attrs: { latex: c.text } });
        else out.push({ type: 'codeBlock', attrs: { language: c.lang || null }, content: c.text ? [{ type: 'text', text: c.text }] : undefined });
        break;
      }
      case 'blockquote': {
        const q = t as Tokens.Blockquote;
        const alert = /^\s*\[!(\w+)\]\s*\n?/.exec(q.text);
        if (alert) {
          const inner = blocks(marked.lexer(q.text.slice(alert[0].length), { gfm: true }), opts);
          out.push({ type: 'callout', attrs: { kind: CALLOUT_KIND[alert[1].toUpperCase()] ?? 'info' }, content: inner.length ? inner : [paragraph([])] });
        } else {
          const inner = blocks(q.tokens, opts);
          out.push({ type: 'blockquote', content: inner.length ? inner : [paragraph([])] });
        }
        break;
      }
      case 'list':
        out.push(listItems(t as Tokens.List, opts));
        break;
      case 'hr':
        out.push({ type: 'horizontalRule' });
        break;
      case 'table': {
        const tb = t as Tokens.Table;
        const cell = (type: string, c: Tokens.TableCell) => ({ type, content: [paragraph(inline(c.tokens, opts))] });
        out.push({
          type: 'table',
          content: [
            { type: 'tableRow', content: tb.header.map((h) => cell('tableHeader', h)) },
            ...tb.rows.map((r) => ({ type: 'tableRow', content: r.map((c) => cell('tableCell', c)) })),
          ],
        });
        break;
      }
      case 'html': {
        const text = (t as Tokens.HTML).text.replace(/<[^>]+>/g, '').trim();
        if (text) out.push(paragraph(splitText(text, [], opts)));
        break;
      }
      default: {
        const raw = t.raw.trim();
        if (raw) out.push(paragraph(splitText(raw, [], opts)));
      }
    }
  }
  void tight;
  return out;
}

/** Convert Markdown into a document. An empty source gives an empty paragraph. */
export function markdownToDoc(source: string, opts: MdOptions = {}): Json {
  const content = blocks(marked.lexer(source.replace(/\r\n?/g, '\n'), { gfm: true }), opts);
  return { type: 'doc', content: content.length ? content : [paragraph([])] };
}

/** Split a leading "# Title" off a Markdown text. */
export function splitTitle(source: string): { title: string | null; body: string } {
  const m = /^\s*#\s+(.+)\n?/.exec(source);
  return m ? { title: m[1].trim(), body: source.slice(m[0].length) } : { title: null, body: source };
}
