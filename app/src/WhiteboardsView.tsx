import { useCallback, useEffect, useState } from 'react';
import type { WhiteboardSummary } from './tesellia';
import { BoardCanvas } from './board/BoardCanvas';
import { relativeTime } from './doc';

interface Props {
  /** Path of open boards (root first); empty shows the list. */
  stack: string[];
  onStack(stack: string[]): void;
}

export function WhiteboardsView({ stack, onStack }: Props) {
  const [boards, setBoards] = useState<WhiteboardSummary[]>([]);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => window.tesellia.boards.list().then(setBoards, (e) => setError(e.message)), []);
  useEffect(() => {
    refresh();
    const reload = () => void refresh();
    window.addEventListener('tesellia:data-changed', reload);
    return () => window.removeEventListener('tesellia:data-changed', reload);
  }, [refresh, stack]);

  const names = new Map(boards.map((b) => [b.id, b.name]));
  const current = stack.at(-1);

  async function create() {
    try {
      const b = await window.tesellia.boards.create('Untitled board');
      onStack([b.id]);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function trash(b: WhiteboardSummary) {
    try {
      await window.tesellia.boards.trash(b.id);
      refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  if (current) {
    return (
      <main className="board-pane">
        <nav className="t-breadcrumb small">
          <button className="link" onClick={() => onStack([])}>
            Whiteboards
          </button>
          {stack.map((id, i) => (
            <span key={`${id}-${i}`}>
              {' / '}
              {i === stack.length - 1 ? (
                <span>{names.get(id) || 'Untitled board'}</span>
              ) : (
                <button className="link" onClick={() => onStack(stack.slice(0, i + 1))}>
                  {names.get(id) || 'Untitled board'}
                </button>
              )}
            </span>
          ))}
        </nav>
        <BoardCanvas
          key={current}
          boardId={current}
          onOpenBoard={(id) => onStack([...stack, id])}
          onRenamed={refresh}
        />
      </main>
    );
  }

  return (
    <main className="wide-pane">
      <div className="t-row space-between">
        <h2>Whiteboards</h2>
        <button className="btn btn-primary btn-small" onClick={create}>
          + New whiteboard
        </button>
      </div>
      {error && <div className="terminal-alert terminal-alert-error">{error}</div>}
      {boards.length === 0 ? (
        <p className="muted">No whiteboards yet. A whiteboard is a canvas where you lay out cards and connect ideas.</p>
      ) : (
        <ul className="board-grid-list">
          {boards.map((b) => (
            <li key={b.id}>
              <button className="board-tile" onClick={() => onStack([b.id])}>
                <span className="t-card-title">{b.name || 'Untitled board'}</span>
                <span className="muted small">
                  {b.cardCount} card{b.cardCount === 1 ? '' : 's'} · {relativeTime(b.updatedAt)}
                </span>
              </button>
              <button className="btn btn-ghost btn-error btn-small tile-trash" title="Move to trash" onClick={() => trash(b)}>
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
