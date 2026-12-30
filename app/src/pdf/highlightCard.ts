// Turning a PDF highlight into a card (a quote with its source).
import type { Card, Highlight, InkData } from '../tesellia';
import { fileUrl } from '../files';

export const HIGHLIGHT_DRAG_TYPE = 'application/x-tesellia-highlight';

export const HIGHLIGHT_COLORS = ['#ffc53d', '#30a46c', '#0090ff', '#e5484d'];

/** Padding around ink drawings when snapshotting them (page fraction). */
const INK_PAD = 0.015;

export function annotationLabel(h: Highlight): string {
  return h.kind === 'area' ? 'Area' : h.kind === 'ink' ? 'Drawing' : 'Highlight';
}

/** Card made from a web highlight: the quote, linked to its page. */
async function makeWebQuoteCard(h: Highlight, source: { title: string; url?: string | null }): Promise<Card> {
  const quote = h.text.trim();
  const title = quote.length > 80 ? `${quote.slice(0, 77)}…` : quote;
  const label = source.title || source.url || 'Web page';
  const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
  const doc = {
    type: 'doc',
    content: [
      { type: 'blockquote', content: [para(quote)] },
      {
        type: 'paragraph',
        content: [{ type: 'text', text: '— ' }, { type: 'text', text: label, marks: source.url ? [{ type: 'link', attrs: { href: source.url } }] : [] }],
      },
      ...(h.note.trim() ? [para(h.note.trim())] : []),
    ],
  };
  const card = await window.tesellia.cards.create({ title, content: JSON.stringify(doc), plainText: [quote, `— ${label}`, h.note.trim()].filter(Boolean).join('\n') });
  await window.tesellia.highlights.update(h.id, { derivedCardId: card.id });
  return card;
}

/** Card made from an area or ink annotation: a snapshot image of that part of the page. */
async function makeImageCard(h: Highlight, source: Pick<Card, 'title' | 'fileName' | 'fileId'>): Promise<Card> {
  const { renderPdfRegion } = await import('./pdfjs');
  let rect = h.rects[0];
  let ink: (InkData & { color: string }) | undefined;
  if (h.kind === 'ink') {
    ink = { ...(JSON.parse(h.data) as InkData), color: h.color };
    const [x, y, w, hh] = rect;
    const x1 = Math.max(0, x - INK_PAD), y1 = Math.max(0, y - INK_PAD);
    rect = [x1, y1, Math.min(1, x + w + INK_PAD) - x1, Math.min(1, y + hh + INK_PAD) - y1];
  }
  const blob = await renderPdfRegion(source.fileId!, h.page, rect, ink);
  const file = await window.tesellia.files.importData(`${h.kind}-p${h.page}.png`, new Uint8Array(await blob.arrayBuffer()));
  const sourceLine = `— ${source.title || source.fileName || 'PDF'}, p. ${h.page}`;
  const text = h.text.trim();
  const title = text ? (text.length > 80 ? `${text.slice(0, 77)}…` : text) : `${annotationLabel(h)} · p. ${h.page}`;
  const para = (t: string) => ({ type: 'paragraph', content: [{ type: 'text', text: t }] });
  const doc = {
    type: 'doc',
    content: [
      { type: 'image', attrs: { src: fileUrl(file.id), alt: title } },
      para(sourceLine),
      ...(h.note.trim() ? [para(h.note.trim())] : []),
    ],
  };
  const card = await window.tesellia.cards.create({
    title,
    content: JSON.stringify(doc),
    plainText: [text, sourceLine, h.note.trim()].filter(Boolean).join('\n'),
  });
  await window.tesellia.highlights.update(h.id, { derivedCardId: card.id });
  return card;
}

export async function makeCardFromHighlight(h: Highlight, source: Pick<Card, 'title' | 'fileName' | 'fileId'> & { url?: string | null }): Promise<Card> {
  if (h.kind === 'area' || h.kind === 'ink') return makeImageCard(h, source);
  if (h.kind === 'web') return makeWebQuoteCard(h, source);
  const quote = h.text.trim() || '(highlight)';
  const title = quote.length > 80 ? `${quote.slice(0, 77)}…` : quote;
  const sourceLine = `— ${source.title || source.fileName || 'PDF'}, p. ${h.page}`;
  const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
  const doc = {
    type: 'doc',
    content: [{ type: 'blockquote', content: [para(quote)] }, para(sourceLine), ...(h.note.trim() ? [para(h.note.trim())] : [])],
  };
  const card = await window.tesellia.cards.create({
    title,
    content: JSON.stringify(doc),
    plainText: [quote, sourceLine, h.note.trim()].filter(Boolean).join('\n'),
  });
  await window.tesellia.highlights.update(h.id, { derivedCardId: card.id });
  return card;
}
