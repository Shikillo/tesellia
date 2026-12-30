// Mind map model: a card's title is the root and its first bullet list is the tree.
// Converting tree → list keeps each untouched item's original paragraph (so bold,
// links, etc. survive) and only rewrites items whose text changed.

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any;

export interface MNode {
  id: string;
  text: string;
  children: MNode[];
  /** Original paragraph JSON, reused when the text didn't change. */
  para?: Json;
  /** Original text, to detect edits. */
  orig?: string;
}

let seq = 0;
export const newNodeId = () => `n${Date.now().toString(36)}${(seq++).toString(36)}`;

function inlineText(node: Json): string {
  if (!node) return '';
  if (node.type === 'text') return node.text ?? '';
  if (node.type === 'cardLink') return `@${node.attrs?.title ?? ''}`;
  if (node.type === 'hardBreak') return ' ';
  return (node.content ?? []).map(inlineText).join('');
}

function listToNodes(list: Json): MNode[] {
  return (list?.content ?? [])
    .filter((li: Json) => li.type === 'listItem' || li.type === 'taskItem')
    .map((li: Json): MNode => {
      const para = (li.content ?? []).find((c: Json) => c.type === 'paragraph');
      const sub = (li.content ?? []).find((c: Json) => c.type === 'bulletList' || c.type === 'orderedList' || c.type === 'taskList');
      const text = inlineText(para);
      return { id: newNodeId(), text, para, orig: text, children: sub ? listToNodes(sub) : [] };
    });
}

export function parseDoc(content: string): Json {
  try {
    const d = JSON.parse(content);
    if (d?.type === 'doc') return d;
  } catch {
    /* empty or legacy content */
  }
  return { type: 'doc', content: [] };
}

const isList = (n: Json) => n?.type === 'bulletList' || n?.type === 'orderedList' || n?.type === 'taskList';

/** Root = card title; children = items of the first top-level list. */
export function docToTree(title: string, content: string): { root: MNode; hasOtherBlocks: boolean } {
  const doc = parseDoc(content);
  const blocks: Json[] = doc.content ?? [];
  const list = blocks.find(isList);
  const hasOtherBlocks = blocks.some((b) => b !== list && !(b.type === 'paragraph' && !inlineText(b).trim()));
  return { root: { id: 'root', text: title, children: list ? listToNodes(list) : [] }, hasOtherBlocks };
}

function nodesToList(nodes: MNode[]): Json {
  return {
    type: 'bulletList',
    content: nodes.map((n) => {
      const para =
        n.para && n.text === n.orig ? n.para : n.text ? { type: 'paragraph', content: [{ type: 'text', text: n.text }] } : { type: 'paragraph' };
      return { type: 'listItem', content: n.children.length ? [para, nodesToList(n.children)] : [para] };
    }),
  };
}

/** Write the tree back into the document, replacing its first list (other blocks are kept). */
export function treeToDoc(root: MNode, content: string): Json {
  const doc = parseDoc(content);
  const blocks: Json[] = [...(doc.content ?? [])];
  const i = blocks.findIndex(isList);
  const list = root.children.length ? nodesToList(root.children) : null;
  if (i >= 0) {
    if (list) blocks[i] = list;
    else blocks.splice(i, 1);
  } else if (list) {
    // Drop a lone empty paragraph so a fresh card becomes just the list.
    if (blocks.length === 1 && blocks[0].type === 'paragraph' && !inlineText(blocks[0]).trim()) blocks.length = 0;
    blocks.push(list);
  }
  return { ...doc, content: blocks };
}

/** One line per text block (for search), like the editor's own plain text. */
export function docPlainText(doc: Json): string {
  const lines: string[] = [];
  const walk = (n: Json) => {
    if (!n) return;
    if (n.type === 'paragraph' || n.type === 'heading' || n.type === 'codeBlock') {
      const t = inlineText(n).trim();
      if (t) lines.push(t);
      return;
    }
    (n.content ?? []).forEach(walk);
  };
  walk(doc);
  return lines.join('\n');
}

// ---- tree editing helpers (immutable) ----

export function findPath(root: MNode, id: string, path: MNode[] = []): MNode[] | null {
  if (root.id === id) return [...path, root];
  for (const c of root.children) {
    const p = findPath(c, id, [...path, root]);
    if (p) return p;
  }
  return null;
}

export function mapTree(root: MNode, fn: (n: MNode) => MNode): MNode {
  const n = fn(root);
  return { ...n, children: n.children.map((c) => mapTree(c, fn)) };
}

// ---- layout ----

export interface Placed {
  node: MNode;
  depth: number;
  x: number;
  y: number;
  w: number;
  h: number;
  parent?: Placed;
}

export const NODE_H = 30;
const V_GAP = 10;
const H_GAP = 56;

/** Left-to-right tree layout. `measure` returns a node's width. */
export function layoutTree(root: MNode, measure: (n: MNode, depth: number) => number): { placed: Placed[]; width: number; height: number } {
  const placed: Placed[] = [];
  const colWidth: number[] = [];
  const walkWidths = (n: MNode, d: number) => {
    colWidth[d] = Math.max(colWidth[d] ?? 0, measure(n, d));
    n.children.forEach((c) => walkWidths(c, d + 1));
  };
  walkWidths(root, 0);
  const colX: number[] = [];
  colWidth.reduce((x, w, d) => ((colX[d] = x), x + w + H_GAP), 0);

  let cursor = 0;
  const place = (n: MNode, d: number, parent?: Placed): Placed => {
    const p: Placed = { node: n, depth: d, x: colX[d], y: 0, w: measure(n, d), h: NODE_H, parent };
    placed.push(p);
    if (!n.children.length) {
      p.y = cursor;
      cursor += NODE_H + V_GAP;
    } else {
      const kids = n.children.map((c) => place(c, d + 1, p));
      p.y = (kids[0].y + kids[kids.length - 1].y) / 2;
    }
    return p;
  };
  place(root, 0);
  const width = colX[colX.length - 1] + colWidth[colWidth.length - 1];
  return { placed, width, height: Math.max(NODE_H, cursor - V_GAP) };
}
