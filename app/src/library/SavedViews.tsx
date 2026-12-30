// Saved views bar in the Card Library: apply a saved set of filters, save the
// current one, update, rename or delete views.
import { useState } from 'react';
import type { CardSort, SavedView } from '../tesellia';
import type { PropFilter } from '../props/TagViews';

/** What a saved view remembers about the Card Library. */
export interface LibraryViewConfig {
  query: string;
  kind: '' | 'note' | 'pdf' | 'media' | 'web' | 'program';
  sort: CardSort;
  /** Property id to sort by (with a tag filter), or ''. */
  propSort: string;
  tagId: string | null;
  filters: PropFilter[];
}

export function parseViewConfig(json: string): LibraryViewConfig {
  let c: Partial<LibraryViewConfig> = {};
  try {
    c = JSON.parse(json);
  } catch {
    /* empty view */
  }
  return {
    query: typeof c.query === 'string' ? c.query : '',
    kind: (['', 'note', 'pdf', 'media', 'web', 'program'] as const).includes(c.kind as never) ? (c.kind as LibraryViewConfig['kind']) : '',
    sort: (['updated', 'created', 'title'] as const).includes(c.sort as never) ? (c.sort as CardSort) : 'updated',
    propSort: typeof c.propSort === 'string' ? c.propSort : '',
    tagId: typeof c.tagId === 'string' ? c.tagId : null,
    filters: Array.isArray(c.filters) ? c.filters : [],
  };
}

export const sameConfig = (a: LibraryViewConfig, b: LibraryViewConfig) => JSON.stringify(a) === JSON.stringify(b);

interface Props {
  views: SavedView[];
  activeId: string | null;
  current: LibraryViewConfig;
  onApply(view: SavedView): void;
  onChanged(activeId?: string | null): void;
  onError(message: string): void;
}

export function SavedViewsBar({ views, activeId, current, onApply, onChanged, onError }: Props) {
  const [naming, setNaming] = useState<{ id: string | null; name: string } | null>(null);
  const active = views.find((v) => v.id === activeId) ?? null;
  const modified = !!active && !sameConfig(parseViewConfig(active.config), current);

  async function commitName() {
    if (!naming) return;
    const name = naming.name.trim();
    setNaming(null);
    if (!name) return;
    try {
      if (naming.id) {
        await window.tesellia.views.save(naming.id, name, null);
        onChanged();
      } else {
        const v = await window.tesellia.views.save(null, name, JSON.stringify(current));
        onChanged(v.id);
      }
    } catch (e) {
      onError((e as Error).message);
    }
  }

  async function update() {
    if (!active) return;
    try {
      await window.tesellia.views.save(active.id, null, JSON.stringify(current));
      onChanged();
    } catch (e) {
      onError((e as Error).message);
    }
  }

  async function remove(v: SavedView) {
    if (!confirm(`Delete the view "${v.name}"? (Its cards are not affected.)`)) return;
    try {
      await window.tesellia.views.delete(v.id);
      onChanged(v.id === activeId ? null : undefined);
    } catch (e) {
      onError((e as Error).message);
    }
  }

  const input = (
    <input
      autoFocus
      className="view-name-input"
      placeholder="View name"
      value={naming?.name ?? ''}
      onChange={(e) => setNaming((n) => n && { ...n, name: e.target.value })}
      onBlur={commitName}
      onKeyDown={(e) => {
        if (e.key === 'Enter') void commitName();
        if (e.key === 'Escape') setNaming(null);
      }}
    />
  );

  return (
    <div className="saved-views small">
      {views.map((v) =>
        naming?.id === v.id ? (
          <span key={v.id}>{input}</span>
        ) : (
          <span key={v.id} className={`view-chip ${v.id === activeId ? 'active' : ''}`} data-view-id={v.id}>
            <button className="view-chip-name" title="Apply this view · double-click to rename" onClick={() => onApply(v)} onDoubleClick={() => setNaming({ id: v.id, name: v.name })}>
              {v.name}
              {v.id === activeId && modified ? ' •' : ''}
            </button>
            {v.id === activeId && (
              <button className="view-chip-x" title="Delete this view" onClick={() => remove(v)}>
                ×
              </button>
            )}
          </span>
        ),
      )}
      {modified && (
        <button className="btn btn-ghost btn-small view-update" title="Save the current filters into this view" onClick={update}>
          Update view
        </button>
      )}
      {naming?.id === null ? (
        input
      ) : (
        <button className="btn btn-ghost btn-small view-save" title="Save the current search, filters and sort as a view" onClick={() => setNaming({ id: null, name: '' })}>
          + Save view
        </button>
      )}
    </div>
  );
}
