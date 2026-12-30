// PDF.js setup: worker, offline support data, and helpers.
import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { fileUrl } from '../files';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

const asset = (path: string) => new URL(`./pdfjs/${path}`, document.baseURI).href;

export { pdfjs };
export type { PDFDocumentProxy };

export function openPdf(fileId: string): Promise<PDFDocumentProxy> {
  return pdfjs.getDocument({
    url: fileUrl(fileId),
    cMapUrl: asset('cmaps/'),
    cMapPacked: true,
    standardFontDataUrl: asset('standard_fonts/'),
    wasmUrl: asset('wasm/'),
    enableXfa: false,
  }).promise;
}

const MAX_TEXT = 4_000_000;

/** Extract the text of every page (for search). Pages are separated by blank lines. */
export async function extractPdfText(fileId: string): Promise<{ text: string; pages: number }> {
  const doc = await openPdf(fileId);
  try {
    const parts: string[] = [];
    let size = 0;
    for (let i = 1; i <= doc.numPages && size < MAX_TEXT; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      let line = '';
      const lines: string[] = [];
      for (const item of content.items) {
        if (!('str' in item)) continue;
        line += item.str;
        if (item.hasEOL) {
          lines.push(line);
          line = '';
        }
      }
      if (line) lines.push(line);
      const text = lines.map((l) => l.trim()).filter(Boolean).join('\n');
      parts.push(text);
      size += text.length;
      page.cleanup();
    }
    return { text: parts.join('\n\n').slice(0, MAX_TEXT), pages: doc.numPages };
  } finally {
    await doc.loadingTask.destroy();
  }
}

// ---- cached documents and page images (board previews, annotation snapshots) ----

const DOC_CACHE_SIZE = 6;
const docCache = new Map<string, Promise<PDFDocumentProxy>>();

/** A shared, cached document (closed when it falls out of a small LRU). Don't destroy it yourself. */
export function cachedPdf(fileId: string): Promise<PDFDocumentProxy> {
  let p = docCache.get(fileId);
  if (p) {
    docCache.delete(fileId); // refresh LRU position
    docCache.set(fileId, p);
    return p;
  }
  p = openPdf(fileId);
  p.catch(() => docCache.delete(fileId));
  docCache.set(fileId, p);
  while (docCache.size > DOC_CACHE_SIZE) {
    const [oldest, old] = docCache.entries().next().value!;
    docCache.delete(oldest);
    old.then((d) => d.loadingTask.destroy(), () => {});
  }
  return p;
}

const imageCache = new Map<string, Promise<string>>();
const IMAGE_CACHE_SIZE = 40;

/**
 * Render a page to an image `pixelWidth` wide (object URL, cached).
 * Callers should bucket `pixelWidth` so resizing doesn't render every frame.
 */
export function renderPdfPage(fileId: string, pageNumber: number, pixelWidth: number): Promise<string> {
  const key = `${fileId}:${pageNumber}:${pixelWidth}`;
  let p = imageCache.get(key);
  if (p) return p;
  p = (async () => {
    const doc = await cachedPdf(fileId);
    const page = await doc.getPage(Math.min(Math.max(1, pageNumber), doc.numPages));
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: pixelWidth / base.width });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await page.render({ canvas, canvasContext: canvas.getContext('2d')!, viewport }).promise;
    const blob = await new Promise<Blob>((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('render failed'))), 'image/png'));
    return URL.createObjectURL(blob);
  })();
  p.catch(() => imageCache.delete(key));
  imageCache.set(key, p);
  while (imageCache.size > IMAGE_CACHE_SIZE) {
    const [oldest, old] = imageCache.entries().next().value!;
    imageCache.delete(oldest);
    old.then((url) => URL.revokeObjectURL(url), () => {});
  }
  return p;
}

/**
 * Render a page region (page-relative [x, y, w, h]) as a PNG, optionally with ink strokes drawn on it.
 * Used to turn area and ink annotations into image cards.
 */
export async function renderPdfRegion(
  fileId: string,
  pageNumber: number,
  rect: number[],
  ink?: { color: string; width: number; strokes: number[][][] },
): Promise<Blob> {
  const doc = await cachedPdf(fileId);
  const page = await doc.getPage(pageNumber);
  const base = page.getViewport({ scale: 1 });
  const [rx, ry, rw, rh] = rect;
  // Aim for ~1000px across the region, without rendering absurdly large pages.
  const scale = Math.max(1, Math.min(6, 1000 / Math.max(1, rw * base.width), 8000 / base.width));
  const viewport = page.getViewport({ scale });
  const full = document.createElement('canvas');
  full.width = Math.ceil(viewport.width);
  full.height = Math.ceil(viewport.height);
  const ctx = full.getContext('2d')!;
  await page.render({ canvas: full, canvasContext: ctx, viewport }).promise;
  if (ink) {
    ctx.strokeStyle = ink.color;
    ctx.lineWidth = ink.width * scale;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const stroke of ink.strokes) {
      ctx.beginPath();
      stroke.forEach(([x, y], i) => (i ? ctx.lineTo(x * full.width, y * full.height) : ctx.moveTo(x * full.width, y * full.height)));
      if (stroke.length === 1) ctx.lineTo(stroke[0][0] * full.width + 0.1, stroke[0][1] * full.height);
      ctx.stroke();
    }
  }
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(rw * full.width));
  out.height = Math.max(1, Math.round(rh * full.height));
  out.getContext('2d')!.drawImage(full, rx * full.width, ry * full.height, out.width, out.height, 0, 0, out.width, out.height);
  return new Promise<Blob>((res, rej) => out.toBlob((b) => (b ? res(b) : rej(new Error('render failed'))), 'image/png'));
}

/** Page count of a (cached) PDF. */
export async function pdfPageCount(fileId: string): Promise<number> {
  return (await cachedPdf(fileId)).numPages;
}
