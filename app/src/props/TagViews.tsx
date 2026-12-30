// Other views of a tag's cards: property filters, a kanban board and a calendar.
import { useEffect, useMemo, useState } from 'react';
import type { TagProperty, TagTable } from '../tesellia';
import { parseValue, rememberTitles, valueText } from './PropertyField';

export const ROW_DRAG_TYPE = 'application/x-tesellia-row';

export interface ViewRow {
  cardId: string;
  title: string;
  map: Map<string, unknown>;
}

// ---- filters ----

export type FilterOp = 'contains' | 'is' | 'checked' | 'unchecked' | 'gte' | 'lte' | 'before' | 'after' | 'empty' | 'notEmpty';

export interface PropFilter {
  propId: string;
  op: FilterOp;
  value?: string;
}

/** Operators that make sense for each property kind (the first is the default). */
export function opsFor(p: TagProperty): FilterOp[] {
  switch (p.kind) {
    case 'select':
    case 'multi_select':
      return ['is', 'empty', 'notEmpty'];
    case 'checkbox':
      return ['checked', 'unchecked'];
    case 'number':
      return ['gte', 'lte', 'empty', 'notEmpty'];
    case 'date':
      return ['after', 'before', 'empty', 'notEmpty'];
    case 'relation':
      return ['contains', 'empty', 'notEmpty'];
    default:
      return ['contains', 'empty', 'notEmpty'];
  }
}

export const OP_LABEL: Record<FilterOp, string> = {
  contains: 'contains',
  is: 'is',
  checked: 'is checked',
  unchecked: 'is not checked',
  gte: '≥',
  lte: '≤',
  before: 'before',
  after: 'on or after',
  empty: 'is empty',
  notEmpty: 'is not empty',
};

export function matchesFilter(row: ViewRow, f: PropFilter, p: TagProperty | undefined): boolean {
  if (!p) return true;
  const v = row.map.get(f.propId);
  const empty = v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);
  switch (f.op) {
    case 'empty':
      return empty;
    case 'notEmpty':
      return !empty;
    case 'checked':
      return v === true;
    case 'unchecked':
      return v !== true;
    case 'is':
      if (!f.value) return true;
      return Array.isArray(v) ? v.includes(f.value) : v === f.value;
    case 'contains':
      return !f.value || valueText(p, v).toLowerCase().includes(f.value.toLowerCase());
    case 'gte':
      return f.value === undefined || f.value === '' || (typeof v === 'number' && v >= Number(f.value));
    case 'lte':
      return f.value === undefined || f.value === '' || (typeof v === 'number' && v <= Number(f.value));
    case 'after':
      return !f.value || (typeof v === 'string' && v >= f.value);
    case 'before':
      return !f.value || (typeof v === 'string' && v < f.value);
  }
}

export function FilterBar({ properties, filters, onChange }: { properties: TagProperty[]; filters: PropFilter[]; onChange(f: PropFilter[]): void }) {
  const byId = new Map(properties.map((p) => [p.id, p]));
  const set = (i: number, patch: Partial<PropFilter>) => onChange(filters.map((f, j) => (j === i ? { ...f, ...patch } : f)));
  return (
    <div className="filter-bar small">
      {filters.map((f, i) => {
        const p = byId.get(f.propId);
        if (!p) return null;
        return (
          <span key={i} className="filter-chip">
            <select
              value={f.propId}
              onChange={(e) => {
                const np = byId.get(e.target.value)!;
                set(i, { propId: np.id, op: opsFor(np)[0], value: undefined });
              }}
            >
              {properties.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
            <select value={f.op} onChange={(e) => set(i, { op: e.target.value as FilterOp })}>
              {opsFor(p).map((op) => (
                <option key={op} value={op}>
                  {OP_LABEL[op]}
                </option>
              ))}
            </select>
            {f.op === 'is' && (
              <select value={f.value ?? ''} onChange={(e) => set(i, { value: e.target.value })}>
                <option value="">(any)</option>
                {p.options.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
            )}
            {['contains', 'gte', 'lte', 'before', 'after'].includes(f.op) && (
              <input
                className="filter-value"
                type={p.kind === 'number' ? 'number' : p.kind === 'date' ? 'date' : 'text'}
                value={f.value ?? ''}
                onChange={(e) => set(i, { value: e.target.value })}
              />
            )}
            <button title="Remove filter" onClick={() => onChange(filters.filter((_, j) => j !== i))}>
              ×
            </button>
          </span>
        );
      })}
      {properties.length > 0 && (
        <button className="btn btn-ghost btn-small" onClick={() => onChange([...filters, { propId: properties[0].id, op: opsFor(properties[0])[0] }])}>
          + Filter
        </button>
      )}
    </div>
  );
}

// ---- shared card tile ----

function Tile({ row, properties, hide, onOpen }: { row: ViewRow; properties: TagProperty[]; hide?: string; onOpen(): void }) {
  const extras = properties
    .filter((p) => p.id !== hide)
    .map((p) => ({ p, text: valueText(p, row.map.get(p.id)) }))
    .filter((x) => x.text)
    .slice(0, 3);
  return (
    <div
      className="view-tile"
      draggable
      data-card-id={row.cardId}
      onDragStart={(e) => {
        e.dataTransfer.setData(ROW_DRAG_TYPE, row.cardId);
        e.dataTransfer.effectAllowed = 'move';
      }}
      onClick={onOpen}
      title="Click to open · drag to move"
    >
      <span className="view-tile-title">{row.title || <span className="muted">Untitled</span>}</span>
      {extras.map(({ p, text }) => (
        <span key={p.id} className="muted small view-tile-prop">
          {p.name}: {text}
        </span>
      ))}
    </div>
  );
}

/** Drop target helper: accepts dragged rows. */
function dropProps(onDropCard: (cardId: string) => void, setOver: (b: boolean) => void) {
  return {
    onDragOver: (e: React.DragEvent) => {
      if (![...e.dataTransfer.types].includes(ROW_DRAG_TYPE)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      setOver(true);
    },
    onDragLeave: () => setOver(false),
    onDrop: (e: React.DragEvent) => {
      setOver(false);
      const id = e.dataTransfer.getData(ROW_DRAG_TYPE);
      if (!id) return;
      e.preventDefault();
      onDropCard(id);
    },
  };
}

// ---- kanban ----

interface KanbanProps {
  rows: ViewRow[];
  properties: TagProperty[];
  groupBy: TagProperty;
  onSet(cardId: string, propId: string, value: unknown): void;
  onOpen(cardId: string): void;
  /** Create a card in a column (option id, or null for "no value"). */
  onNew(value: string | null): void;
}

export function KanbanView({ rows, properties, groupBy, onSet, onOpen, onNew }: KanbanProps) {
  const columns: { id: string | null; name: string; color?: string | null }[] = [
    { id: null, name: `No ${groupBy.name}` },
    ...groupBy.options.map((o) => ({ id: o.id, name: o.name, color: o.color })),
  ];
  const valueOf = (r: ViewRow) => {
    const v = r.map.get(groupBy.id);
    return typeof v === 'string' && groupBy.options.some((o) => o.id === v) ? v : null;
  };
  return (
    <div className="kanban">
      {columns.map((col) => (
        <KanbanColumn
          key={col.id ?? 'none'}
          column={col}
          rows={rows.filter((r) => valueOf(r) === col.id)}
          properties={properties}
          hide={groupBy.id}
          onDropCard={(cardId) => onSet(cardId, groupBy.id, col.id)}
          onOpen={onOpen}
          onNew={() => onNew(col.id)}
        />
      ))}
    </div>
  );
}

function KanbanColumn({
  column,
  rows,
  properties,
  hide,
  onDropCard,
  onOpen,
  onNew,
}: {
  column: { id: string | null; name: string; color?: string | null };
  rows: ViewRow[];
  properties: TagProperty[];
  hide: string;
  onDropCard(cardId: string): void;
  onOpen(id: string): void;
  onNew(): void;
}) {
  const [over, setOver] = useState(false);
  return (
    <section
      className={`kanban-col ${over ? 'drop-over' : ''}`}
      data-column={column.id ?? ''}
      style={column.color ? { borderTopColor: column.color } : undefined}
      {...dropProps(onDropCard, setOver)}
    >
      <header className="kanban-head">
        <span>{column.name}</span>
        <span className="muted small">{rows.length}</span>
      </header>
      <div className="kanban-cards">
        {rows.map((r) => (
          <Tile key={r.cardId} row={r} properties={properties} hide={hide} onOpen={() => onOpen(r.cardId)} />
        ))}
      </div>
      <button className="btn btn-ghost btn-small kanban-new" onClick={onNew}>
        + New
      </button>
    </section>
  );
}

// ---- calendar ----

const pad2 = (n: number) => String(n).padStart(2, '0');
const iso = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

interface CalendarProps {
  rows: ViewRow[];
  properties: TagProperty[];
  dateProp: TagProperty;
  onSet(cardId: string, propId: string, value: unknown): void;
  onOpen(cardId: string): void;
  onNew(date: string): void;
}

export function CalendarView({ rows, properties, dateProp, onSet, onOpen, onNew }: CalendarProps) {
  const today = iso(new Date());
  const [month, setMonth] = useState(today.slice(0, 7));
  const [y, m] = month.split('-').map(Number);
  const first = new Date(y, m - 1, 1);
  const days = new Date(y, m, 0).getDate();
  const lead = (first.getDay() + 6) % 7; // Monday first
  const cells: (string | null)[] = [...Array(lead).fill(null), ...Array.from({ length: days }, (_, i) => iso(new Date(y, m - 1, i + 1)))];
  while (cells.length % 7) cells.push(null);
  const byDate = new Map<string, ViewRow[]>();
  const undated: ViewRow[] = [];
  for (const r of rows) {
    const v = r.map.get(dateProp.id);
    if (typeof v === 'string' && v) byDate.set(v, [...(byDate.get(v) ?? []), r]);
    else undated.push(r);
  }
  const shift = (n: number) => setMonth(iso(new Date(y, m - 1 + n, 1)).slice(0, 7));
  const [overUndated, setOverUndated] = useState(false);

  return (
    <div className="calendar-view">
      <div className="calendar-main">
        <div className="t-row calendar-nav">
          <button className="btn btn-ghost btn-small" onClick={() => shift(-1)} title="Previous month">
            ‹
          </button>
          <strong className="calendar-month">{first.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</strong>
          <button className="btn btn-ghost btn-small" onClick={() => shift(1)} title="Next month">
            ›
          </button>
          <button className="btn btn-ghost btn-small" onClick={() => setMonth(today.slice(0, 7))}>
            Today
          </button>
          <span className="muted small">by {dateProp.name}</span>
        </div>
        <div className="month-grid">
          {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => (
            <div key={d} className="month-dow muted small">
              {d}
            </div>
          ))}
          {cells.map((d, i) =>
            d ? (
              <CalendarDay
                key={d}
                date={d}
                today={d === today}
                rows={byDate.get(d) ?? []}
                properties={properties}
                hide={dateProp.id}
                onDropCard={(cardId) => onSet(cardId, dateProp.id, d)}
                onOpen={onOpen}
                onNew={() => onNew(d)}
              />
            ) : (
              <div key={`pad-${i}`} className="month-cell pad" />
            ),
          )}
        </div>
      </div>
      <aside
        className={`calendar-undated ${overUndated ? 'drop-over' : ''}`}
        data-undated
        {...dropProps((cardId) => onSet(cardId, dateProp.id, null), setOverUndated)}
      >
        <header className="muted small">No {dateProp.name} ({undated.length})</header>
        {undated.map((r) => (
          <Tile key={r.cardId} row={r} properties={properties} hide={dateProp.id} onOpen={() => onOpen(r.cardId)} />
        ))}
      </aside>
    </div>
  );
}

function CalendarDay({
  date,
  today,
  rows,
  properties,
  hide,
  onDropCard,
  onOpen,
  onNew,
}: {
  date: string;
  today: boolean;
  rows: ViewRow[];
  properties: TagProperty[];
  hide: string;
  onDropCard(cardId: string): void;
  onOpen(id: string): void;
  onNew(): void;
}) {
  const [over, setOver] = useState(false);
  return (
    <div className={`month-cell ${today ? 'today' : ''} ${over ? 'drop-over' : ''}`} data-date={date} {...dropProps(onDropCard, setOver)}>
      <div className="month-cell-head">
        <span className="small">{Number(date.slice(8))}</span>
        <button className="month-new" title="New card on this day" onClick={onNew}>
          +
        </button>
      </div>
      {rows.map((r) => (
        <Tile key={r.cardId} row={r} properties={properties} hide={hide} onOpen={() => onOpen(r.cardId)} />
      ))}
    </div>
  );
}

// ---- property filters outside the tag view (Card Library) ----

/**
 * Loads a tag's properties and values so other lists can filter their cards by them.
 * `passes` is null when no filter is active.
 */
export function useTagPropertyFilter(tagId: string | null, reloadKey: unknown, pending?: { current: { tagId: string; filters: PropFilter[] } | null }) {
  const [table, setTable] = useState<TagTable | null>(null);
  const [filters, setFilters] = useState<PropFilter[]>([]);
  useEffect(() => {
    // A saved view being applied brings its own filters for the new tag.
    const p = pending?.current;
    setFilters(p && p.tagId === tagId ? p.filters : []);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tagId]);
  useEffect(() => {
    if (!tagId) {
      setTable(null);
      return;
    }
    let live = true;
    window.tesellia.props.table(tagId).then(
      (t) => {
        rememberTitles(t.related);
        if (live) setTable(t);
      },
      () => live && setTable(null),
    );
    return () => {
      live = false;
    };
  }, [tagId, reloadKey]);
  const passes = useMemo(() => {
    if (!table || !filters.length) return null;
    const props = new Map(table.properties.map((p) => [p.id, p]));
    const ok = new Set<string>();
    for (const r of table.rows) {
      const row: ViewRow = { cardId: r.cardId, title: r.title, map: new Map(r.values.map((v) => [v.propertyId, parseValue(v.value)])) };
      if (filters.every((f) => matchesFilter(row, f, props.get(f.propId)))) ok.add(r.cardId);
    }
    return ok;
  }, [table, filters]);
  /** Sort key of a card for a property (undefined when it has no value). */
  const sortKey = useMemo(() => {
    const values = new Map<string, Map<string, unknown>>();
    for (const r of table?.rows ?? []) values.set(r.cardId, new Map(r.values.map((v) => [v.propertyId, parseValue(v.value)])));
    const props = new Map((table?.properties ?? []).map((p) => [p.id, p]));
    return (cardId: string, propId: string): string | number | undefined => {
      const p = props.get(propId);
      const v = values.get(cardId)?.get(propId);
      if (!p || v === undefined || v === null) return undefined;
      if (p.kind === 'number') return v as number;
      if (p.kind === 'checkbox') return v ? 0 : 1;
      if (p.kind === 'select') {
        const i = p.options.findIndex((o) => o.id === v); // option order, like the board columns
        return i < 0 ? undefined : i;
      }
      const t = valueText(p, v).toLowerCase();
      return t || undefined;
    };
  }, [table]);
  return { properties: table?.properties ?? [], filters, setFilters, passes, sortKey };
}
