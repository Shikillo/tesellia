// Importing files into the vault and turning them into cards / board elements.
import { marked } from 'marked';
import { generateJSON } from '@tiptap/html';
import type { FileInfo } from './tesellia';
import { schemaExtensions } from './editor/extensions';

export const fileUrl = (id: string) => `tesellia-file://f/${id}`;

export type ImportKind = 'image' | 'note' | 'pdf' | 'audio' | 'video' | 'document';

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|avif|bmp)$/i;
const NOTE_EXT = /\.(md|markdown|txt)$/i;
const AUDIO_EXT = /\.(mp3|m4a|wav|ogg|oga|flac|aac)$/i;
const VIDEO_EXT = /\.(mp4|m4v|webm|mov)$/i;

export function classify(name: string, mime = ''): ImportKind {
  if (mime.startsWith('image/') || IMAGE_EXT.test(name)) return 'image';
  if (NOTE_EXT.test(name) || mime === 'text/markdown' || mime === 'text/plain') return 'note';
  if (mime === 'application/pdf' || /\.pdf$/i.test(name)) return 'pdf';
  if (mime.startsWith('audio/') || AUDIO_EXT.test(name)) return 'audio';
  if (mime.startsWith('video/') || VIDEO_EXT.test(name)) return 'video';
  return 'document';
}

const isMediaKind = (k: ImportKind) => k === 'pdf' || k === 'audio' || k === 'video';

/** A card backed by a PDF/audio/video file. PDF text is extracted for search. */
export async function createMediaCard(file: FileInfo) {
  let docText = '';
  if (classify(file.name, file.mime) === 'pdf') {
    try {
      const { extractPdfText } = await import('./pdf/pdfjs');
      docText = (await extractPdfText(file.id)).text;
    } catch {
      /* unreadable PDF: still create the card, just without searchable text */
    }
  }
  return window.tesellia.cards.create({ title: file.name.replace(/\.[a-z0-9]{1,6}$/i, ''), fileId: file.id, docText });
}

/** An "image card": a note whose body is the image. */
export function createImageCard(file: FileInfo) {
  const title = file.name.replace(/\.[a-z0-9]{1,6}$/i, '');
  const doc = { type: 'doc', content: [{ type: 'image', attrs: { src: fileUrl(file.id), alt: file.name } }] };
  return window.tesellia.cards.create({ title, content: JSON.stringify(doc), plainText: '' });
}

/** Import any vault file into the card library as the right kind of card. */
export async function fileToCard(file: FileInfo) {
  const kind = classify(file.name, file.mime);
  if (kind === 'note') return noteFileToCard(file);
  if (kind === 'image') return createImageCard(file);
  if (isMediaKind(kind)) return createMediaCard(file);
  return null; // other documents have no card form; they live on boards as file elements
}

/** Import a dropped/pasted File: by path when it exists on disk, else by bytes. */
export async function importBrowserFile(file: File): Promise<FileInfo> {
  const path = window.tesellia.files.pathFor(file);
  if (path) return window.tesellia.files.import(path);
  const name = file.name || `pasted.${(file.type.split('/')[1] || 'bin').replace(/[^a-z0-9]/gi, '')}`;
  return window.tesellia.files.importData(name, new Uint8Array(await file.arrayBuffer()));
}

/** Natural size of an image file, for sizing board elements. */
export function imageSize(id: string): Promise<{ w: number; h: number }> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ w: img.naturalWidth || 320, h: img.naturalHeight || 240 });
    img.onerror = () => resolve({ w: 320, h: 240 });
    img.src = fileUrl(id);
  });
}

/** Fit (w, h) into a box of maxW, keeping the aspect ratio. */
export function fitSize(size: { w: number; h: number }, maxW = 480): { w: number; h: number } {
  const w = Math.min(size.w, maxW);
  return { w: Math.max(40, Math.round(w)), h: Math.max(40, Math.round((size.h * w) / size.w)) };
}

/** Convert Markdown (or plain text) into a card: title, TipTap JSON, plain text. */
export function markdownToCard(source: string, fileName: string, isMarkdown: boolean) {
  let text = source.replace(/\r\n?/g, '\n');
  let title = fileName.replace(/\.(md|markdown|txt)$/i, '');
  if (isMarkdown) {
    // Use a leading "# Heading" as the title instead of repeating it in the body.
    const m = /^\s*#\s+(.+)\n?/.exec(text);
    if (m) {
      title = m[1].trim();
      text = text.slice(m[0].length);
    }
  }
  const html = isMarkdown
    ? (marked.parse(text, { async: false, gfm: true }) as string)
    : text
        .split('\n')
        .map((l) => `<p>${l.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`)
        .join('');
  const json = generateJSON(html, schemaExtensions());
  // Plain text for search: render the HTML and read its text, one line per block.
  const dom = new DOMParser().parseFromString(html, 'text/html');
  dom.querySelectorAll('p, li, h1, h2, h3, h4, h5, h6, pre, blockquote, tr').forEach((n) => n.append('\n'));
  // One line per block, like the editor's own plain text.
  const plainText = (dom.body.textContent ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join('\n');
  return { title, content: JSON.stringify(json), plainText };
}

/** Import a Markdown/text vault file as a new card. */
export async function noteFileToCard(file: FileInfo) {
  const source = await window.tesellia.files.readText(file.id);
  const card = markdownToCard(source, file.name, !/\.txt$/i.test(file.name));
  return window.tesellia.cards.create(card);
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}
