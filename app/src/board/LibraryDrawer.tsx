// Card library drawer on the board: search and drag cards onto the canvas.
import { useEffect, useState } from 'react';
import type { CardSummary } from '../tesellia';

export const CARD_DRAG_TYPE = 'application/x-tesellia-card';

interface Props {
  onBoard: Set<string>;
  onAdd(card: CardSummary): void;
  onClose(): void;
}

export function LibraryDrawer({ onBoard, onAdd, onClose }: Props) {
  const [query, setQuery] = useState('');
  const [cards, setCards] = useState<CardSummary[]>([]);

  useEffect(() => {
    const t = setTimeout(async () => {
      const q = query.trim();
      setCards(q ? await window.tesellia.cards.search(q, { limit: 100 }) : await window.tesellia.cards.list({ limit: 200 }));
    }, 100);
    return () => clearTimeout(t);
  }, [query]);

  return (
    <aside className="library-drawer board-ui" onPointerDown={(e) => e.stopPropagation()}>
      <div className="drawer-head">
        <input type="search" placeholder="Search cards…" value={query} onChange={(e) => setQuery(e.target.value)} />
        <button className="btn btn-ghost btn-small" title="Close" onClick={onClose}>
          ×
        </button>
      </div>
      <div className="muted small drawer-hint">Drag a card onto the board</div>
      <ul className="drawer-list">
        {cards.map((c) => {
          const placed = onBoard.has(c.id);
          return (
            <li
              key={c.id}
              className={placed ? 'placed' : ''}
              draggable={!placed}
              title={placed ? 'Already on this board' : 'Drag onto the board, or double-click to add'}
              onDragStart={(e) => {
                e.dataTransfer.setData(CARD_DRAG_TYPE, c.id);
                e.dataTransfer.effectAllowed = 'copy';
              }}
              onDoubleClick={() => !placed && onAdd(c)}
            >
              <span className="t-card-title">{c.title || 'Untitled'}</span>
              <span className="muted small">{placed ? 'on this board' : c.excerpt.replace(/\[\[|\]\]/g, '')}</span>
            </li>
          );
        })}
        {cards.length === 0 && <li className="muted empty">No cards.</li>}
      </ul>
    </aside>
  );
}
