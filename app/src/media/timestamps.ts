// Timestamp links in notes ("[1:23]" → "#t=83"): insert them, and seek when clicked.
import type { Editor } from '@tiptap/react';
import { formatTime } from './MediaPlayer';

const TS_HREF = /^#t=(\d+(?:\.\d+)?)$/;

export function insertTimestampLink(editor: Editor, seconds: number) {
  const t = Math.floor(seconds * 10) / 10;
  editor
    .chain()
    .focus('end')
    .insertContent([
      { type: 'text', text: `[${formatTime(t)}]`, marks: [{ type: 'link', attrs: { href: `#t=${t}` } }] },
      { type: 'text', text: ' ' },
    ])
    .run();
}

/** If a click hit a timestamp link: stop the navigation and return its time. */
export function timestampClick(e: React.MouseEvent): number | null {
  const a = (e.target as HTMLElement).closest('a');
  const m = a && TS_HREF.exec(a.getAttribute('href') ?? '');
  if (!m) return null;
  e.preventDefault();
  e.stopPropagation();
  return Number(m[1]);
}

/** YouTube video id of a watch / short / youtu.be URL. */
export function youtubeId(url: string): string | null {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^(www\.|m\.)/, '');
    if (host === 'youtu.be') return /^[\w-]{6,}$/.test(u.pathname.slice(1)) ? u.pathname.slice(1) : null;
    if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
      if (u.pathname === '/watch') return u.searchParams.get('v');
      const m = /^\/(?:shorts|embed|live)\/([\w-]{6,})/.exec(u.pathname);
      return m ? m[1] : null;
    }
  } catch {
    /* not a URL */
  }
  return null;
}

/** The plain player for a YouTube video (no page around it), starting at `start` seconds. */
export const youtubeEmbedUrl = (id: string, start = 0) => `https://www.youtube-nocookie.com/embed/${encodeURIComponent(id)}?rel=0&start=${Math.floor(start)}`;
