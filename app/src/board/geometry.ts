// Board geometry helpers. All coordinates are board units (px at zoom 1).

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Point {
  x: number;
  y: number;
}

/** View state: the board point at the top-left of the viewport, and zoom. */
export interface View {
  x: number;
  y: number;
  zoom: number;
}

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 4;

export const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));

export function screenToBoard(view: View, sx: number, sy: number): Point {
  return { x: sx / view.zoom + view.x, y: sy / view.zoom + view.y };
}

/** Zoom to `zoom`, keeping the board point under screen point (sx, sy) fixed. */
export function zoomAt(view: View, zoom: number, sx: number, sy: number): View {
  const z = clampZoom(zoom);
  const p = screenToBoard(view, sx, sy);
  return { x: p.x - sx / z, y: p.y - sy / z, zoom: z };
}

export function center(r: Rect): Point {
  return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
}

export function contains(outer: Rect, inner: Rect): boolean {
  return inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h;
}

export function intersects(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

export function normalizeRect(a: Point, b: Point): Rect {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
}

/** Where the segment from the rect's center toward `toward` leaves the rect. */
export function exitPoint(r: Rect, toward: Point, pad = 0): Point {
  const c = center(r);
  const dx = toward.x - c.x;
  const dy = toward.y - c.y;
  if (dx === 0 && dy === 0) return c;
  const hw = r.w / 2 + pad;
  const hh = r.h / 2 + pad;
  const t = Math.min(dx === 0 ? Infinity : hw / Math.abs(dx), dy === 0 ? Infinity : hh / Math.abs(dy));
  return { x: c.x + dx * t, y: c.y + dy * t };
}

/** Line between two rects, clipped to their borders. */
export function connectorLine(a: Rect, b: Rect): { from: Point; to: Point } {
  return { from: exitPoint(a, center(b), 2), to: exitPoint(b, center(a), 6) };
}

export function boundsOf(rects: Rect[]): Rect | null {
  if (!rects.length) return null;
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const r of rects) {
    x1 = Math.min(x1, r.x);
    y1 = Math.min(y1, r.y);
    x2 = Math.max(x2, r.x + r.w);
    y2 = Math.max(y2, r.y + r.h);
  }
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

/** View that fits `bounds` into a viewport of size (vw, vh). */
export function fitView(bounds: Rect, vw: number, vh: number, padding = 60, maxZoom = 1): View {
  const zoom = clampZoom(Math.min(maxZoom, (vw - padding * 2) / bounds.w, (vh - padding * 2) / bounds.h));
  return { zoom, x: bounds.x + bounds.w / 2 - vw / 2 / zoom, y: bounds.y + bounds.h / 2 - vh / 2 / zoom };
}

// ---- smart guides ----

/** A guide line drawn while dragging: x = const (axis "x") or y = const (axis "y"). */
export interface Guide {
  axis: 'x' | 'y';
  at: number;
  from: number;
  to: number;
}

const xLines = (r: Rect) => [r.x, r.x + r.w / 2, r.x + r.w];
const yLines = (r: Rect) => [r.y, r.y + r.h / 2, r.y + r.h];

/**
 * Snap a moving rect to the edges/centers of other rects. Returns the extra
 * offset per axis (null when nothing is within `tol`) and the guides to draw.
 */
export function smartGuides(r: Rect, others: Rect[], tol: number): { dx: number | null; dy: number | null; guides: Guide[] } {
  let dx: number | null = null;
  let dy: number | null = null;
  for (const o of others) {
    for (const a of xLines(r)) for (const b of xLines(o)) if (Math.abs(b - a) <= tol && (dx === null || Math.abs(b - a) < Math.abs(dx))) dx = b - a;
    for (const a of yLines(r)) for (const b of yLines(o)) if (Math.abs(b - a) <= tol && (dy === null || Math.abs(b - a) < Math.abs(dy))) dy = b - a;
  }
  const s = { x: r.x + (dx ?? 0), y: r.y + (dy ?? 0), w: r.w, h: r.h };
  const guides: Guide[] = [];
  for (const o of others) {
    if (dx !== null)
      for (const a of xLines(s))
        if (xLines(o).some((b) => Math.abs(b - a) < 0.5)) guides.push({ axis: 'x', at: a, from: Math.min(s.y, o.y), to: Math.max(s.y + s.h, o.y + o.h) });
    if (dy !== null)
      for (const a of yLines(s))
        if (yLines(o).some((b) => Math.abs(b - a) < 0.5)) guides.push({ axis: 'y', at: a, from: Math.min(s.x, o.x), to: Math.max(s.x + s.w, o.x + o.w) });
  }
  return { dx, dy, guides };
}

// ---- align & distribute ----

export type AlignMode = 'left' | 'hcenter' | 'right' | 'top' | 'vcenter' | 'bottom';

/** New top-left positions that align the rects (by id) to the selection's bounds. */
export function alignRects(rects: Map<string, Rect>, mode: AlignMode): Map<string, Point> {
  const b = boundsOf([...rects.values()])!;
  const out = new Map<string, Point>();
  rects.forEach((r, id) => {
    const x = mode === 'left' ? b.x : mode === 'right' ? b.x + b.w - r.w : mode === 'hcenter' ? b.x + (b.w - r.w) / 2 : r.x;
    const y = mode === 'top' ? b.y : mode === 'bottom' ? b.y + b.h - r.h : mode === 'vcenter' ? b.y + (b.h - r.h) / 2 : r.y;
    out.set(id, { x: Math.round(x), y: Math.round(y) });
  });
  return out;
}

/** Equal gaps between the rects along an axis (the outermost ones stay put). */
export function distributeRects(rects: Map<string, Rect>, axis: 'x' | 'y'): Map<string, Point> {
  const list = [...rects.entries()].sort((a, b) => (axis === 'x' ? a[1].x - b[1].x : a[1].y - b[1].y));
  const out = new Map<string, Point>();
  if (list.length < 3) {
    list.forEach(([id, r]) => out.set(id, { x: r.x, y: r.y }));
    return out;
  }
  const size = (r: Rect) => (axis === 'x' ? r.w : r.h);
  const pos = (r: Rect) => (axis === 'x' ? r.x : r.y);
  const first = list[0][1];
  const last = list[list.length - 1][1];
  const span = pos(last) + size(last) - pos(first);
  const gap = (span - list.reduce((s, [, r]) => s + size(r), 0)) / (list.length - 1);
  let at = pos(first);
  for (const [id, r] of list) {
    out.set(id, axis === 'x' ? { x: Math.round(at), y: r.y } : { x: r.x, y: Math.round(at) });
    at += size(r) + gap;
  }
  return out;
}

/** Reading order for presenting: rows top to bottom (by overlap), left to right inside a row. */
export function readingOrder<T>(items: { item: T; rect: Rect }[]): T[] {
  const sorted = [...items].sort((a, b) => a.rect.y - b.rect.y);
  const rows: { top: number; bottom: number; items: typeof items }[] = [];
  for (const it of sorted) {
    const row = rows.find((r) => it.rect.y < r.bottom - Math.min(it.rect.h, r.bottom - r.top) / 2);
    if (row) {
      row.items.push(it);
      row.bottom = Math.max(row.bottom, it.rect.y + it.rect.h);
    } else rows.push({ top: it.rect.y, bottom: it.rect.y + it.rect.h, items: [it] });
  }
  return rows.flatMap((r) => r.items.sort((a, b) => a.rect.x - b.rect.x).map((i) => i.item));
}
