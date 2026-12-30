import { useEffect, useState } from 'react';
import type { CardSummary, WhiteboardSummary } from './tesellia';
import { relativeTime } from './doc';

interface Props {
  onChanged(): void;
}

export function TrashView({ onChanged }: Props) {
  const [cards, setCards] = useState<CardSummary[]>([]);
  const [boards, setBoards] = useState<WhiteboardSummary[]>([]);
  const [error, setError] = useState<string | null>(null);

  const refresh = () =>
    Promise.all([window.tesellia.cards.list({ trashed: true }), window.tesellia.boards.list(true)]).then(([c, b]) => {
      setCards(c);
      setBoards(b);
    }, (e) => setError(e.message));
  useEffect(() => {
    refresh();
  }, []);

  async function run(action: () => Promise<unknown>) {
    try {
      await action();
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
    refresh();
    onChanged();
  }

  return (
    <main className="wide-pane">
      <div className="t-row space-between">
        <h2>Trash</h2>
        {cards.length > 0 && (
          <button
            className="btn btn-error btn-small"
            onClick={() => {
              if (confirm(`Permanently delete ${cards.length} card(s)? This cannot be undone.`)) {
                run(() => window.tesellia.cards.emptyTrash());
              }
            }}
          >
            Empty trash
          </button>
        )}
      </div>
      {error && <div className="terminal-alert terminal-alert-error">{error}</div>}
      {boards.length > 0 && (
        <>
          <h3>Whiteboards</h3>
          <ul className="card-list trash-list">
            {boards.map((b) => (
              <li key={b.id} className="trash-row">
                <div>
                  <div className="t-card-title">{b.name || 'Untitled board'}</div>
                  <div className="muted small">trashed {b.trashedAt ? relativeTime(b.trashedAt) : ''} · cards stay in the library</div>
                </div>
                <div className="row-actions">
                  <button className="btn btn-default btn-small" onClick={() => run(() => window.tesellia.boards.restore(b.id))}>
                    Restore
                  </button>
                  <button
                    className="btn btn-ghost btn-error btn-small"
                    onClick={() => {
                      if (confirm('Delete this whiteboard forever? Its cards stay in the library.')) run(() => window.tesellia.boards.deleteForever(b.id));
                    }}
                  >
                    Delete forever
                  </button>
                </div>
              </li>
            ))}
          </ul>
          <h3>Cards</h3>
        </>
      )}
      {cards.length === 0 ? (
        <p className="muted">{boards.length ? 'No cards in the trash.' : 'Trash is empty.'}</p>
      ) : (
        <ul className="card-list trash-list">
          {cards.map((c) => (
            <li key={c.id} className="trash-row">
              <div>
                <div className="t-card-title">{c.title || <span className="muted">Untitled</span>}</div>
                <div className="muted small">trashed {c.trashedAt ? relativeTime(c.trashedAt) : ''}</div>
              </div>
              <div className="row-actions">
                <button className="btn btn-default btn-small" onClick={() => run(() => window.tesellia.cards.restore(c.id))}>
                  Restore
                </button>
                <button
                  className="btn btn-ghost btn-error btn-small"
                  onClick={() => {
                    if (confirm('Delete this card forever?')) run(() => window.tesellia.cards.deleteForever(c.id));
                  }}
                >
                  Delete forever
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
