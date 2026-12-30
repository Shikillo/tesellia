// The highlighter colour shared by PDFs and web pages: with a colour chosen, selecting text
// highlights it at once; choosing the same colour again turns the highlighter off.
import { useEffect, useState } from 'react';
import { HIGHLIGHT_COLORS } from './highlightCard';

const KEY = 'tesellia.highlighter';
const EVENT = 'tesellia:highlighter';

function read(): string | null {
  try {
    const c = localStorage.getItem(KEY);
    return c && HIGHLIGHT_COLORS.includes(c) ? c : null;
  } catch {
    return null;
  }
}

export function useHighlighter(): [string | null, (c: string | null) => void] {
  const [color, setColor] = useState<string | null>(read);
  useEffect(() => {
    const on = () => setColor(read());
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, []);
  const set = (c: string | null) => {
    try {
      if (c) localStorage.setItem(KEY, c);
      else localStorage.removeItem(KEY);
    } catch {
      /* private storage: just not remembered */
    }
    setColor(c);
    window.dispatchEvent(new Event(EVENT));
  };
  return [color, set];
}
