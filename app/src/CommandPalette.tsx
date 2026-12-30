// Command palette (Ctrl+P): run actions and jump to cards, whiteboards and tags.
import { useEffect, useMemo, useRef, useState } from 'react';
import { NierDialog } from './NierDialog';
import type { CardSummary, TagWithCount, WhiteboardSummary } from './tesellia';

export interface PaletteAction {
  id: string;
  label: string;
  hint?: string;
  run(): void;
}

interface Props {
  actions: PaletteAction[];
  onOpenCard(id: string): void;
  onOpenBoard(id: string): void;
  onOpenTag(tag: TagWithCount): void;
  onClose(): void;
}

interface Item {
  key: string;
  group: 'Action' | 'Card' | 'Whiteboard' | 'Tag';
  label: string;
  sub?: string;
  score: number;
  run(): void;
}

/** Substring match beats subsequence match; earlier and tighter is better. -1 = no match. */
export function fuzzyScore(query: string, text: string): number {
  const q = query.toLowerCase().trim();
  const t = text.toLowerCase();
  if (!q) return 1;
  const i = t.indexOf(q);
  if (i >= 0) return 1000 - i * 2 - (t.length - q.length) * 0.1 + (i === 0 || /\W/.test(t[i - 1]) ? 50 : 0);
  let ti = 0, gaps = 0;
  for (const ch of q) {
    const found = t.indexOf(ch, ti);
    if (found < 0) return -1;
    gaps += found - ti;
    ti = found + 1;
  }
  return 500 - gaps;
}

export function CommandPalette(props: Props) {
  return <NierDialog className="command-palette" onClose={props.onClose}>{(close) => <PaletteBody {...props} onClose={close} />}</NierDialog>;
}

function PaletteBody({ actions, onOpenCard, onOpenBoard, onOpenTag, onClose }: Props) {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const [boards, setBoards] = useState<WhiteboardSummary[]>([]);
  const [tags, setTags] = useState<TagWithCount[]>([]);
  const [cards, setCards] = useState<CardSummary[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    window.tesellia.boards.list().then(setBoards, () => {});
    window.tesellia.tags.list().then(setTags, () => {});
  }, []);

  useEffect(() => {
    const t = setTimeout(async () => {
      const q = query.trim();
      setCards(q ? await window.tesellia.cards.search(q, { limit: 10 }) : await window.tesellia.cards.list({ limit: 6 }));
    }, 80);
    return () => clearTimeout(t);
  }, [query]);

  const items = useMemo(() => {
    const out: Item[] = [];
    const done = (fn: () => void) => () => {
      onClose();
      fn();
    };
    for (const a of actions) {
      const score = fuzzyScore(query, a.label);
      if (score >= 0) out.push({ key: `a:${a.id}`, group: 'Action', label: a.label, sub: a.hint, score: score + (query ? 0 : 100), run: done(a.run) });
    }
    for (const b of boards) {
      const score = fuzzyScore(query, b.name || 'Untitled board');
      if (score >= 0 && query.trim()) out.push({ key: `b:${b.id}`, group: 'Whiteboard', label: b.name || 'Untitled board', score, run: done(() => onOpenBoard(b.id)) });
    }
    for (const t of tags) {
      const score = fuzzyScore(query.replace(/^#/, ''), t.name);
      if (score >= 0 && query.trim()) {
        out.push({ key: `t:${t.id}`, group: 'Tag', label: `#${t.name}`, sub: `${t.cardCount} cards · table`, score, run: done(() => onOpenTag(t)) });
      }
    }
    // Cards come ranked by full-text search; keep that order just below strong name matches.
    cards.forEach((c, i) =>
      out.push({
        key: `c:${c.id}`,
        group: 'Card',
        label: c.title || 'Untitled',
        sub: c.excerpt.replace(/\[\[|\]\]/g, ''),
        score: (query.trim() ? 900 : 50) - i * 5,
        run: done(() => onOpenCard(c.id)),
      }),
    );
    return out.sort((a, b) => b.score - a.score).slice(0, 40);
  }, [actions, boards, tags, cards, query, onClose, onOpenBoard, onOpenCard, onOpenTag]);

  useEffect(() => setIndex(0), [query]);
  useEffect(() => {
    listRef.current?.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
  }, [index]);

  return (
    <>
        <input
          ref={inputRef}
          type="search"
          placeholder="Type a command, or search cards, whiteboards, #tags…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') onClose();
            else if (e.key === 'ArrowDown') {
              e.preventDefault();
              setIndex((i) => Math.min(i + 1, items.length - 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setIndex((i) => Math.max(i - 1, 0));
            } else if (e.key === 'Enter') items[index]?.run();
          }}
        />
        <ul className="picker-list palette-list" ref={listRef}>
          {items.map((it, i) => (
            <li key={it.key}>
              <button className={i === index ? 'active' : ''} onMouseEnter={() => setIndex(i)} onClick={it.run}>
                <span className="palette-row">
                  <span className="palette-group muted small">{it.group}</span>
                  <span className="t-card-title">{it.label}</span>
                </span>
                {it.sub && <span className="muted small">{it.sub}</span>}
              </button>
            </li>
          ))}
          {items.length === 0 && <li className="muted empty">Nothing matches.</li>}
        </ul>
    </>
  );
}
