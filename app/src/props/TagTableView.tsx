// A tag as a table ("database"): its cards as rows, its properties as columns.
import { NierDialog } from '../NierDialog';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { PropertyKind, SelectOption, TagProperty, TagTable } from '../tesellia';
import { OPTION_COLORS, PROPERTY_KINDS, PropertyField, parseValue, rememberTitles, valueText } from './PropertyField';
import { CalendarView, FilterBar, KanbanView, matchesFilter, type PropFilter } from './TagViews';

type ViewKind = 'table' | 'board' | 'calendar';

interface ViewPrefs {
  view: ViewKind;
  filters: PropFilter[];
  groupBy?: string;
  dateProp?: string;
}

const prefsKey = (tagId: string) => `tesellia.tagview.${tagId}`;

function readPrefs(tagId: string): ViewPrefs {
  try {
    const p = JSON.parse(localStorage.getItem(prefsKey(tagId)) ?? '{}');
    return { view: p.view ?? 'table', filters: Array.isArray(p.filters) ? p.filters : [], groupBy: p.groupBy, dateProp: p.dateProp };
  } catch {
    return { view: 'table', filters: [] };
  }
}

interface Props {
  tagId: string;
  onBack(): void;
  onOpenCard(id: string): void;
}

type Sort = { col: 'title' | string; dir: 1 | -1 };

export function TagTableView({ tagId, onBack, onOpenCard }: Props) {
  const [table, setTable] = useState<TagTable | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [sort, setSort] = useState<Sort>({ col: 'title', dir: 1 });
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState('');
  const [newKind, setNewKind] = useState<PropertyKind>('text');
  const [editing, setEditing] = useState<TagProperty | null>(null);
  const [prefs, setPrefs] = useState<ViewPrefs>(() => readPrefs(tagId));

  useEffect(() => {
    try {
      localStorage.setItem(prefsKey(tagId), JSON.stringify(prefs));
    } catch {
      /* storage unavailable */
    }
  }, [tagId, prefs]);
  const setPref = (patch: Partial<ViewPrefs>) => setPrefs((p) => ({ ...p, ...patch }));

  const load = useCallback(() => window.tesellia.props.table(tagId).then((t) => {
        rememberTitles(t.related);
        setTable(t);
      }, (e) => setError(e.message)), [tagId]);
  useEffect(() => {
    load();
    const reload = () => load();
    window.addEventListener('tesellia:data-changed', reload);
    return () => window.removeEventListener('tesellia:data-changed', reload);
  }, [load]);

  async function run(action: () => Promise<unknown>) {
    try {
      await action();
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
    await load();
  }

  const rows = useMemo(() => {
    if (!table) return [];
    const props = new Map(table.properties.map((p) => [p.id, p]));
    const withValues = table.rows.map((r) => ({ ...r, map: new Map(r.values.map((v) => [v.propertyId, parseValue(v.value)])) }));
    const q = filter.trim().toLowerCase();
    const filtered = (
      q
        ? withValues.filter((r) => r.title.toLowerCase().includes(q) || [...r.map].some(([id, v]) => valueText(props.get(id)!, v).toLowerCase().includes(q)))
        : withValues
    ).filter((r) => prefs.filters.every((f) => matchesFilter(r, f, props.get(f.propId))));
    const key = (r: (typeof withValues)[number]): string | number => {
      if (sort.col === 'title') return r.title.toLowerCase();
      const p = props.get(sort.col);
      const v = r.map.get(sort.col);
      if (!p || v === undefined) return '';
      if (p.kind === 'number') return v as number;
      if (p.kind === 'checkbox') return v ? 1 : 0;
      return valueText(p, v).toLowerCase();
    };
    return [...filtered].sort((a, b) => {
      const ka = key(a), kb = key(b);
      if (ka === '' && kb !== '') return 1; // empty values last
      if (kb === '' && ka !== '') return -1;
      return (ka < kb ? -1 : ka > kb ? 1 : 0) * sort.dir;
    });
  }, [table, filter, sort, prefs.filters]);

  if (!table) return <main className="wide-pane">{error && <div className="terminal-alert terminal-alert-error">{error}</div>}</main>;

  /** A new card with this tag (and optional property values), opened for editing. */
  const createCard = (values: Record<string, unknown> = {}) =>
    run(async () => {
      const card = await window.tesellia.cards.create({ title: '' });
      await window.tesellia.cards.setTags(card.id, [table.tag.name]);
      for (const [propId, value] of Object.entries(values)) if (value !== null) await window.tesellia.props.set(card.id, propId, value);
      onOpenCard(card.id);
    });

  const selectProps = table.properties.filter((p) => p.kind === 'select');
  const dateProps = table.properties.filter((p) => p.kind === 'date');
  const groupBy = selectProps.find((p) => p.id === prefs.groupBy) ?? selectProps[0];
  const dateProp = dateProps.find((p) => p.id === prefs.dateProp) ?? dateProps[0];
  const setValue = (cardId: string, propId: string, value: unknown) => run(() => window.tesellia.props.set(cardId, propId, value));

  const header = (col: string, label: string) => (
    <button className="th-sort" onClick={() => setSort((s) => ({ col, dir: s.col === col ? (-s.dir as 1 | -1) : 1 }))}>
      {label}
      {sort.col === col ? (sort.dir === 1 ? ' ▲' : ' ▼') : ''}
    </button>
  );

  return (
    <main className="wide-pane tag-table-view">
      <div className="t-row space-between">
        <div className="t-row">
          <button className="btn btn-ghost btn-small" onClick={onBack}>
            ‹ Tags
          </button>
          <h2 className="tag-table-title" style={table.tag.color ? { color: table.tag.color } : undefined}>
            #{table.tag.name}
          </h2>
          <span className="muted small">
            {rows.length} card{rows.length === 1 ? '' : 's'}
          </span>
        </div>
        <div className="t-row">
          <input type="search" placeholder="Filter…" value={filter} onChange={(e) => setFilter(e.target.value)} className="table-filter" />
          <span className="view-toggle" role="tablist">
            {(['table', 'board', 'calendar'] as const).map((v) => (
              <button key={v} className={prefs.view === v ? 'active' : ''} onClick={() => setPref({ view: v })}>
                {v === 'table' ? 'Table' : v === 'board' ? 'Board' : 'Calendar'}
              </button>
            ))}
          </span>
          <button className="btn btn-default btn-small" onClick={() => createCard()}>
            + New card
          </button>
          <button className="btn btn-primary btn-small" onClick={() => setAdding(true)}>
            + Property
          </button>
        </div>
      </div>
      {error && <div className="terminal-alert terminal-alert-error">{error}</div>}

      {adding && (
        <form
          className="add-prop t-row"
          onSubmit={(e) => {
            e.preventDefault();
            if (!newName.trim()) return;
            run(() => window.tesellia.props.add(tagId, { name: newName, kind: newKind }));
            setNewName('');
            setAdding(false);
          }}
        >
          <input autoFocus placeholder="Property name" value={newName} onChange={(e) => setNewName(e.target.value)} />
          <select value={newKind} onChange={(e) => setNewKind(e.target.value as PropertyKind)}>
            {PROPERTY_KINDS.map((k) => (
              <option key={k.kind} value={k.kind}>
                {k.label}
              </option>
            ))}
          </select>
          <button type="submit" className="btn btn-primary btn-small">
            Add
          </button>
          <button type="button" className="btn btn-ghost btn-small" onClick={() => setAdding(false)}>
            Cancel
          </button>
        </form>
      )}

      <FilterBar properties={table.properties} filters={prefs.filters} onChange={(filters) => setPref({ filters })} />

      {prefs.view === 'board' &&
        (groupBy ? (
          <>
            {selectProps.length > 1 && (
              <div className="t-row small view-option">
                <span className="muted">Columns by</span>
                <select value={groupBy.id} onChange={(e) => setPref({ groupBy: e.target.value })}>
                  {selectProps.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <KanbanView
              rows={rows}
              properties={table.properties}
              groupBy={groupBy}
              onSet={setValue}
              onOpen={onOpenCard}
              onNew={(value) => createCard(value ? { [groupBy.id]: value } : {})}
            />
          </>
        ) : (
          <p className="muted">The board groups cards into columns by a <strong>Select</strong> property. Add one with “+ Property”.</p>
        ))}

      {prefs.view === 'calendar' &&
        (dateProp ? (
          <>
            {dateProps.length > 1 && (
              <div className="t-row small view-option">
                <span className="muted">Dates from</span>
                <select value={dateProp.id} onChange={(e) => setPref({ dateProp: e.target.value })}>
                  {dateProps.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <CalendarView
              rows={rows}
              properties={table.properties}
              dateProp={dateProp}
              onSet={setValue}
              onOpen={onOpenCard}
              onNew={(date) => createCard({ [dateProp.id]: date })}
            />
          </>
        ) : (
          <p className="muted">The calendar places cards by a <strong>Date</strong> property. Add one with “+ Property”.</p>
        ))}

      <div className="table-scroll" style={prefs.view === 'table' ? undefined : { display: 'none' }}>
        <table className="prop-table">
          <thead>
            <tr>
              <th>{header('title', 'Title')}</th>
              {table.properties.map((p) => (
                <th key={p.id}>
                  {header(p.id, p.name)}
                  <button className="th-menu" title="Edit property" onClick={() => setEditing(p)}>
                    ⋯
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.cardId}>
                <td className="title-cell">
                  <button className="link" onClick={() => onOpenCard(r.cardId)}>
                    {r.title || <span className="muted">Untitled</span>}
                  </button>
                </td>
                {table.properties.map((p) => (
                  <td key={p.id}>
                    <PropertyField compact property={p} value={r.map.get(p.id)} cardId={r.cardId} onOpenCard={onOpenCard} onChange={(v) => run(() => window.tesellia.props.set(r.cardId, p.id, v))} />
                  </td>
                ))}
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={table.properties.length + 1} className="muted">
                  {filter ? 'No matching cards.' : 'No cards with this tag yet.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {table.properties.length === 0 && <p className="muted small">Add properties to track things like status, rating or dates for every card with this tag.</p>}

      {editing && (
        <PropertyEditor
          property={editing}
          onClose={() => setEditing(null)}
          onSave={(patch) => run(() => window.tesellia.props.update(editing.id, patch)).then(() => setEditing(null))}
          onDelete={() => {
            if (confirm(`Delete the property "${editing.name}" and its values on every card?`)) {
              run(() => window.tesellia.props.delete(editing.id)).then(() => setEditing(null));
            }
          }}
        />
      )}
    </main>
  );
}

function PropertyEditor({
  property,
  onClose,
  onSave,
  onDelete,
}: {
  property: TagProperty;
  onClose(): void;
  onSave(patch: { name?: string; options?: SelectOption[]; config?: string }): void;
  onDelete(): void;
}) {
  const [name, setName] = useState(property.name);
  const [options, setOptions] = useState<SelectOption[]>(property.options);
  const isSelect = property.kind === 'select' || property.kind === 'multi_select';
  const isRelation = property.kind === 'relation';
  const initialTarget = (() => {
    try {
      return (JSON.parse(property.config || '{}') as { targetTagId?: string }).targetTagId ?? '';
    } catch {
      return '';
    }
  })();
  const [target, setTarget] = useState(initialTarget);
  const [allTags, setAllTags] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    if (isRelation) window.tesellia.tags.list().then(setAllTags, () => {});
  }, [isRelation]);
  return (
    <NierDialog className="prop-editor" onClose={onClose}>
      {(close) => (
      <form
        className="nier-dialog-inner prop-editor"
        onSubmit={(e) => {
          e.preventDefault();
          onSave({
            name: name !== property.name ? name : undefined,
            options: isSelect ? options : undefined,
            config: isRelation && target !== initialTarget ? JSON.stringify(target ? { targetTagId: target } : {}) : undefined,
          });
        }}
      >
        <header className="muted small">{PROPERTY_KINDS.find((k) => k.kind === property.kind)?.label} property</header>
        <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Name" />
        {isRelation && (
          <label className="t-row small relation-target">
            <span className="muted">Only cards tagged</span>
            <select value={target} onChange={(e) => setTarget(e.target.value)} data-relation-target>
              <option value="">(any card)</option>
              {allTags.map((t) => (
                <option key={t.id} value={t.id}>
                  #{t.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {isSelect && (
          <div className="option-list">
            {options.map((o, i) => (
              <div key={o.id || i} className="t-row option-row">
                <select
                  value={o.color ?? ''}
                  title="Color"
                  className="option-color"
                  style={{ background: o.color ?? 'transparent' }}
                  onChange={(e) => setOptions(options.map((x, j) => (j === i ? { ...x, color: e.target.value || null } : x)))}
                >
                  <option value="">·</option>
                  {OPTION_COLORS.map((c) => (
                    <option key={c} value={c} style={{ background: c }}>
                      ■
                    </option>
                  ))}
                </select>
                <input value={o.name} onChange={(e) => setOptions(options.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
                <button type="button" className="btn btn-ghost btn-small" title="Remove option" onClick={() => setOptions(options.filter((_, j) => j !== i))}>
                  ×
                </button>
              </div>
            ))}
            <button type="button" className="btn btn-ghost btn-small" onClick={() => setOptions([...options, { id: '', name: `Option ${options.length + 1}`, color: null }])}>
              + Option
            </button>
          </div>
        )}
        <div className="t-row space-between">
          <button type="button" className="btn btn-ghost btn-error btn-small" onClick={onDelete}>
            Delete property
          </button>
          <div className="t-row">
            <button type="button" className="btn btn-ghost btn-small" onClick={close}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary btn-small">
              Save
            </button>
          </div>
        </div>
      </form>
      )}
    </NierDialog>
  );
}
