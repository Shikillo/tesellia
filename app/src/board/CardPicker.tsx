// Modal search for adding an existing card to the board.
import { NierDialog } from '../NierDialog';
import { useEffect, useRef, useState } from 'react';
import type { CardSummary } from '../tesellia';

interface Props {
  exclude: Set<string>;
  onPick(card: CardSummary): void;
  onClose(): void;
}

export function CardPicker({ exclude, onPick, onClose }: Props) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<CardSummary[]>([]);
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => inputRef.current?.focus(), []);

  useEffect(() => {
    const t = setTimeout(async () => {
      const q = query.trim();
      const list = q ? await window.tesellia.cards.search(q, { limit: 50 }) : await window.tesellia.cards.list({ limit: 50 });
      setResults(list.filter((c) => !exclude.has(c.id)));
      setIndex(0);
    }, 100);
    return () => clearTimeout(t);
  }, [query, exclude]);

  return (
    <NierDialog className="card-picker" onClose={onClose}>
      {(close) => (
      <div className="nier-dialog-inner card-picker">
        <input
          ref={inputRef}
          type="search"
          placeholder="Add a card to this board…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') close();
            else if (e.key === 'ArrowDown') setIndex((i) => Math.min(i + 1, results.length - 1));
            else if (e.key === 'ArrowUp') setIndex((i) => Math.max(i - 1, 0));
            else if (e.key === 'Enter' && results[index]) onPick(results[index]);
          }}
        />
        <ul className="picker-list">
          {results.map((c, i) => (
            <li key={c.id}>
              <button className={i === index ? 'active' : ''} onMouseEnter={() => setIndex(i)} onClick={() => onPick(c)}>
                <span className="t-card-title">{c.title || 'Untitled'}</span>
                <span className="muted small">{c.excerpt.replace(/\[\[|\]\]/g, '')}</span>
              </button>
            </li>
          ))}
          {results.length === 0 && <li className="muted empty">No cards to add.</li>}
        </ul>
      </div>
      )}
    </NierDialog>
  );
}
