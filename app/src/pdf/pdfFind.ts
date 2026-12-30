// Search inside a PDF, and its table of contents.
import type { PDFDocumentProxy } from './pdfjs';

export interface FindHit {
  page: number;
  /** Page-relative rects [x, y, w, h] (0..1). */
  rects: number[][];
}

interface Segment {
  start: number;
  end: number;
  transform: number[];
  width: number;
}

interface PageIndex {
  text: string;
  segments: Segment[];
  convert(rect: number[]): number[]; // PDF rect → viewport rect at scale 1
  w: number;
  h: number;
}

/** Text of every page with positions, built once per document and reused for searches. */
export class PdfTextIndex {
  private pages: Promise<PageIndex[]> | null = null;
  constructor(private doc: PDFDocumentProxy) {}

  private build(): Promise<PageIndex[]> {
    this.pages ??= (async () => {
      const out: PageIndex[] = [];
      for (let i = 1; i <= this.doc.numPages; i++) {
        const page = await this.doc.getPage(i);
        const vp = page.getViewport({ scale: 1 });
        const content = await page.getTextContent();
        let text = '';
        const segments: Segment[] = [];
        for (const item of content.items) {
          if (!('str' in item)) continue;
          const start = text.length;
          text += item.str;
          segments.push({ start, end: text.length, transform: item.transform as number[], width: item.width });
          if (item.hasEOL) text += ' ';
        }
        out.push({ text: text.toLowerCase(), segments, convert: (r) => {
            const [x1, y1] = vp.convertToViewportPoint(r[0], r[1]) as number[];
            const [x2, y2] = vp.convertToViewportPoint(r[2], r[3]) as number[];
            return [x1, y1, x2, y2];
          }, w: vp.width, h: vp.height });
      }
      return out;
    })();
    return this.pages;
  }

  /** All matches of `query` (case-insensitive; runs of spaces match any spacing), in reading order. */
  async find(query: string, limit = 2000): Promise<FindHit[]> {
    const q = query.trim().toLowerCase().replace(/\s+/g, ' ');
    if (!q) return [];
    const pages = await this.build();
    const hits: FindHit[] = [];
    const re = new RegExp(q.split(' ').map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s*'), 'g');
    pages.forEach((p, i) => {
      for (const m of p.text.matchAll(re)) {
        if (hits.length >= limit) return;
        const from = m.index!;
        const to = from + m[0].length;
        const rects: number[][] = [];
        for (const s of p.segments) {
          if (s.end <= from || s.start >= to || s.end === s.start) continue;
          const len = s.end - s.start;
          const a = (Math.max(from, s.start) - s.start) / len;
          const b = (Math.min(to, s.end) - s.start) / len;
          const [, , c, d, e, f] = s.transform;
          const fh = Math.hypot(c, d) || Math.hypot(s.transform[0], s.transform[1]) || 10;
          const [x1, y1, x2, y2] = p.convert([e + s.width * a, f - fh * 0.22, e + s.width * b, f + fh * 0.85]);
          const x = Math.min(x1, x2) / p.w;
          const y = Math.min(y1, y2) / p.h;
          rects.push([x, y, Math.abs(x2 - x1) / p.w, Math.abs(y2 - y1) / p.h]);
        }
        if (rects.length) hits.push({ page: i + 1, rects });
      }
    });
    return hits;
  }
}

export interface OutlineNode {
  title: string;
  page: number | null;
  items: OutlineNode[];
}

/** The document's bookmarks with page numbers resolved (empty when it has none). */
export async function loadOutline(doc: PDFDocumentProxy): Promise<OutlineNode[]> {
  const raw = await doc.getOutline().catch(() => null);
  if (!raw) return [];
  const resolve = async (dest: unknown): Promise<number | null> => {
    try {
      const explicit = typeof dest === 'string' ? await doc.getDestination(dest) : (dest as unknown[] | null);
      if (!explicit || !explicit.length) return null;
      const ref = explicit[0];
      const index = typeof ref === 'number' ? ref : await doc.getPageIndex(ref as Parameters<PDFDocumentProxy['getPageIndex']>[0]);
      return index + 1;
    } catch {
      return null;
    }
  };
  type Raw = { title: string; dest: unknown; items: Raw[] };
  const walk = async (items: Raw[]): Promise<OutlineNode[]> =>
    Promise.all(items.map(async (it) => ({ title: it.title, page: await resolve(it.dest), items: await walk(it.items ?? []) })));
  return walk(raw as unknown as Raw[]);
}
