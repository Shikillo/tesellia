import { useEffect, useState } from 'react';
import type { TagWithCount } from './tesellia';

interface Props {
  onOpenTag(tag: TagWithCount): void;
  /** Open the tag's table view (properties). */
  onOpenTable(tag: TagWithCount): void;
}

/** All tags with counts; rename, recolor, delete, or open the tag's cards. */
export function TagsView({ onOpenTag, onOpenTable }: Props) {
  const [tags, setTags] = useState<TagWithCount[]>([]);
  const [editing, setEditing] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);

  const refresh = () => window.tesellia.tags.list().then(setTags, (e) => setError(e.message));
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
  }

  return (
    <main className="wide-pane">
      <h2>Tags</h2>
      {error && <div className="terminal-alert terminal-alert-error">{error}</div>}
      {tags.length === 0 ? (
        <p className="muted">No tags yet. Add one from a card's tag bar.</p>
      ) : (
        <table className="tag-table">
          <thead>
            <tr>
              <th>Tag</th>
              <th>Cards</th>
              <th>Color</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {tags.map((t) => (
              <tr key={t.id}>
                <td>
                  {editing === t.id ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        setEditing(null);
                        run(() => window.tesellia.tags.rename(t.id, name));
                      }}
                    >
                      <input
                        autoFocus
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        onBlur={() => setEditing(null)}
                        onKeyDown={(e) => e.key === 'Escape' && setEditing(null)}
                      />
                    </form>
                  ) : (
                    <button className="link" onClick={() => onOpenTag(t)} title="Show cards">
                      <span className="tag-chip" style={t.color ? { borderColor: t.color } : undefined}>
                        #{t.name}
                      </span>
                    </button>
                  )}
                </td>
                <td>{t.cardCount}</td>
                <td>
                  <input
                    type="color"
                    className="color-input"
                    value={t.color ?? '#888888'}
                    onChange={(e) => run(() => window.tesellia.tags.setColor(t.id, e.target.value))}
                  />
                  {t.color && (
                    <button className="btn btn-ghost btn-small" onClick={() => run(() => window.tesellia.tags.setColor(t.id, null))}>
                      clear
                    </button>
                  )}
                </td>
                <td>
                  <div className="row-actions">
                  <button className="btn btn-default btn-small" title="Table view with properties" onClick={() => onOpenTable(t)}>
                    table
                  </button>
                  <button
                    className="btn btn-ghost btn-small"
                    onClick={() => {
                      setName(t.name);
                      setEditing(t.id);
                    }}
                  >
                    rename
                  </button>
                  <button
                    className="btn btn-ghost btn-error btn-small"
                    onClick={() => run(() => window.tesellia.tags.delete(t.id))}
                  >
                    delete
                  </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </main>
  );
}
