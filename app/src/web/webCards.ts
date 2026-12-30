// Web cards: a card for a web page (URL + metadata), created from a URL or from an open tab.
import type { Card, FileInfo, WebMeta } from '../tesellia';

/** Text grabbed from a live page (see WebView.snapshot). */
export interface PageSnapshot {
  url: string;
  title?: string;
  description?: string;
  site?: string;
  image?: string;
  icon?: string;
  text?: string;
}

export const SEARCH_URL = 'https://duckduckgo.com/?q=';

/** "example.com/x" → "https://example.com/x"; returns null for things that aren't URLs. */
export function normalizeUrl(input: string): string | null {
  const s = input.trim();
  if (!s || /\s/.test(s)) return null;
  if (/^https?:\/\//i.test(s)) {
    try {
      return new URL(s).href;
    } catch {
      return null;
    }
  }
  // Bare domains (with a dot and a plausible TLD), optionally with a path.
  if (/^(localhost(:\d+)?|[\w-]+(\.[\w-]+)+)(:\d+)?(\/\S*)?$/i.test(s) && /\.[a-z]{2,}(:\d+)?(\/|$)|^localhost/i.test(s)) {
    try {
      return new URL(`https://${s}`).href;
    } catch {
      return null;
    }
  }
  return null;
}

/** Address bar input → URL to load (a URL, or a web search). */
export function addressToUrl(input: string): string {
  return normalizeUrl(input) ?? `${SEARCH_URL}${encodeURIComponent(input.trim())}`;
}

export function parseWebMeta(json: string | null | undefined): WebMeta {
  if (!json) return {};
  try {
    return JSON.parse(json) as WebMeta;
  } catch {
    return {};
  }
}

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
};

async function tryDownload(url: string | undefined, name: string): Promise<string | undefined> {
  if (!url || !/^https?:\/\//i.test(url)) return undefined;
  try {
    return (await window.tesellia.web.downloadImage(url, name)).id;
  } catch {
    return undefined; // previews are best-effort
  }
}

/** Record a new page screenshot on a web card. */
export async function attachScreenshot(cardId: string, file: FileInfo): Promise<Card | null> {
  const card = await window.tesellia.cards.get(cardId);
  if (!card) return null;
  const meta = { ...parseWebMeta(card.webMeta), screenshotFileId: file.id, screenshotAt: Date.now() };
  return window.tesellia.cards.update(cardId, { webMeta: JSON.stringify(meta) });
}

export interface WebCardOptions {
  /** The page is open in this webview: screenshot it directly. */
  guestId?: number | null;
  /** Called when a background screenshot has been stored (e.g. to refresh a board). */
  onPreview?(card: Card): void;
}

/**
 * Get or create the web card for a URL. With a page snapshot (from an open tab) no network
 * fetch is needed for metadata and the page text becomes searchable.
 */
export async function webCardFor(url: string, snapshot?: PageSnapshot, opts: WebCardOptions = {}): Promise<{ card: Card; existed: boolean }> {
  const existingId = await window.tesellia.cards.findByUrl(url);
  if (existingId) {
    const card = await window.tesellia.cards.get(existingId);
    if (card) return { card, existed: true };
  }
  let info = snapshot;
  if (!info) {
    try {
      const m = await window.tesellia.web.fetchMeta(url);
      info = { url, title: m.title, description: m.description, site: m.site, image: m.imageUrl, icon: m.iconUrl };
    } catch {
      info = { url }; // offline or blocked: still save the link
    }
  }
  const site = info.site || hostOf(url);
  const [imageFileId, faviconFileId] = await Promise.all([tryDownload(info.image, `${site}-preview`), tryDownload(info.icon, `${site}-icon`)]);
  const meta: WebMeta = {
    site,
    ...(info.description ? { description: info.description.slice(0, 1000) } : {}),
    ...(imageFileId ? { imageFileId } : {}),
    ...(faviconFileId ? { faviconFileId } : {}),
  };
  let card = await window.tesellia.cards.create({
    title: (info.title || hostOf(url)).slice(0, 300),
    url,
    webMeta: JSON.stringify(meta),
    docText: [info.description, info.text].filter(Boolean).join('\n\n'),
  });
  // A screenshot for whiteboards: instant from an open page, otherwise taken in the background.
  if (opts.guestId) {
    try {
      card = (await attachScreenshot(card.id, await window.tesellia.web.capture(opts.guestId))) ?? card;
    } catch {
      /* best-effort */
    }
  } else {
    const id = card.id;
    void window.tesellia.web
      .captureUrl(url)
      .then((file) => attachScreenshot(id, file))
      .then((updated) => updated && opts.onPreview?.(updated))
      .catch(() => {});
  }
  return { card, existed: false };
}
