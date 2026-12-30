// Editor for one property value, used in the card editor and in table cells.
import { useEffect, useRef, useState } from 'react';
import type { CardSummary, PropertyKind, RelatedCard, TagProperty } from '../tesellia';

export const PROPERTY_KINDS: { kind: PropertyKind; label: string }[] = [
  { kind: 'text', label: 'Text' },
  { kind: 'number', label: 'Number' },
  { kind: 'select', label: 'Select' },
  { kind: 'multi_select', label: 'Multi-select' },
  { kind: 'date', label: 'Date' },
  { kind: 'checkbox', label: 'Checkbox' },
  { kind: 'url', label: 'URL' },
  { kind: 'relation', label: 'Relation (cards)' },
];

// Titles of cards referenced by relation values, filled from every table / card load.
const relationTitles = new Map<string, string>();
export function rememberTitles(cards: RelatedCard[] | undefined) {
  for (const c of cards ?? []) relationTitles.set(c.id, c.title);
}
export const relationTitle = (id: string) => relationTitles.get(id);
/** Related ids whose card still exists (titles known). */
const liveIds = (v: unknown) => (Array.isArray(v) ? (v as string[]).filter((id) => relationTitles.has(id)) : []);

export const OPTION_COLORS = ['#8b9196', '#e5484d', '#f76b15', '#ffc53d', '#30a46c', '#0090ff', '#8e4ec6'];

interface Props {
  property: TagProperty;
  /** Parsed JSON value, or undefined when unset. */
  value: unknown;
  /** Save a value (null clears it). */
  onChange(value: unknown): void;
  compact?: boolean;
  /** The card holding this value (relations can't point at it). */
  cardId?: string;
  onOpenCard?(id: string): void;
}

/** Parse a stored JSON value safely. */
export function parseValue(raw: string | undefined): unknown {
  if (raw === undefined) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/** Plain-text rendering of a value (sorting, read-only display). */
export function valueText(p: TagProperty, v: unknown): string {
  if (v === undefined || v === null) return '';
  if (p.kind === 'select') return p.options.find((o) => o.id === v)?.name ?? '';
  if (p.kind === 'multi_select') return (v as string[]).map((id) => p.options.find((o) => o.id === id)?.name).filter(Boolean).join(', ');
  if (p.kind === 'checkbox') return v ? '✓' : '';
  if (p.kind === 'relation') return liveIds(v).map((id) => relationTitles.get(id) || 'Untitled').join(', ');
  return String(v);
}

export function PropertyField({ property: p, value, onChange, compact, cardId, onOpenCard }: Props) {
  if (p.kind === 'relation') {
    let targetTagId: string | undefined;
    try {
      targetTagId = (JSON.parse(p.config || '{}') as { targetTagId?: string }).targetTagId;
    } catch {
      /* none */
    }
    return <RelationField value={value} onChange={onChange} cardId={cardId} onOpenCard={onOpenCard} compact={compact} targetTagId={targetTagId} />;
  }
  return <ScalarField property={p} value={value} onChange={onChange} compact={compact} />;
}

function ScalarField({ property: p, value, onChange, compact }: Props) {
  // Text-like inputs keep a local draft and save on blur/Enter.
  const [draft, setDraft] = useState(value === undefined || value === null ? '' : String(value));
  useEffect(() => setDraft(value === undefined || value === null ? '' : String(value)), [value]);

  const commitText = () => {
    const t = draft.trim();
    if (p.kind === 'number') {
      if (t === '') return value !== undefined && onChange(null);
      const n = Number(t);
      if (Number.isFinite(n) && n !== value) onChange(n);
      else setDraft(value === undefined ? '' : String(value));
      return;
    }
    if (t === (value ?? '')) return;
    onChange(t === '' ? null : t);
  };
  const keys = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') e.currentTarget.blur();
    if (e.key === 'Escape') {
      setDraft(value === undefined || value === null ? '' : String(value));
      e.currentTarget.blur();
    }
  };
  const cls = `prop-input ${compact ? 'compact' : ''}`;

  switch (p.kind) {
    case 'text':
    case 'number':
      return (
        <input
          className={cls}
          type={p.kind === 'number' ? 'number' : 'text'}
          value={draft}
          placeholder="—"
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commitText}
          onKeyDown={keys}
        />
      );
    case 'url':
      return (
        <span className="prop-url">
          <input className={cls} type="url" value={draft} placeholder="https://…" onChange={(e) => setDraft(e.target.value)} onBlur={commitText} onKeyDown={keys} />
          {typeof value === 'string' && /^https?:\/\//i.test(value) && (
            <a href={value} target="_blank" rel="noreferrer" title="Open link">
              ↗
            </a>
          )}
        </span>
      );
    case 'date':
      return <input className={cls} type="date" value={(value as string) ?? ''} onChange={(e) => onChange(e.target.value || null)} />;
    case 'checkbox':
      return <input type="checkbox" className="prop-checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} />;
    case 'select': {
      const current = p.options.find((o) => o.id === value);
      return (
        <select
          className={`${cls} prop-select`}
          value={(value as string) ?? ''}
          style={current?.color ? { borderLeftColor: current.color } : undefined}
          onChange={(e) => onChange(e.target.value || null)}
        >
          <option value="">—</option>
          {p.options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </select>
      );
    }
    case 'multi_select': {
      const set = new Set((value as string[]) ?? []);
      return (
        <span className="prop-multi">
          {p.options.map((o) => (
            <button
              key={o.id}
              type="button"
              className={`prop-chip ${set.has(o.id) ? 'on' : ''}`}
              style={o.color && set.has(o.id) ? { borderColor: o.color, background: `${o.color}33` } : undefined}
              onClick={() => {
                const next = new Set(set);
                if (next.has(o.id)) next.delete(o.id);
                else next.add(o.id);
                onChange(next.size ? p.options.map((x) => x.id).filter((id) => next.has(id)) : null);
              }}
            >
              {o.name}
            </button>
          ))}
          {!p.options.length && <span className="muted small">no options</span>}
        </span>
      );
    }
    default:
      return null;
  }
}

/** Linked cards as chips, plus a search box to add more. */
function RelationField({ value, onChange, cardId, onOpenCard, compact, targetTagId }: Pick<Props, 'value' | 'onChange' | 'cardId' | 'onOpenCard' | 'compact'> & { targetTagId?: string }) {
  const ids = liveIds(value);
  const [picking, setPicking] = useState(false);
  const [q, setQ] = useState('');
  const [results, setResults] = useState<CardSummary[]>([]);
  const box = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!picking) return;
    let live = true;
    const t = setTimeout(() => {
      const query = q.trim();
      (query ? window.tesellia.cards.search(query, { tagId: targetTagId }) : window.tesellia.cards.list({ sort: 'updated', limit: 30, tagId: targetTagId })).then((r) => {
        if (live) setResults(r.filter((c) => c.id !== cardId && !ids.includes(c.id)).slice(0, 8));
      }, () => {});
    }, 120);
    return () => {
      live = false;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picking, q, cardId, targetTagId, ids.join(',')]);

  useEffect(() => {
    if (!picking) return;
    const close = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setPicking(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [picking]);

  const add = (c: CardSummary) => {
    rememberTitles([{ id: c.id, title: c.title }]);
    onChange([...ids, c.id]);
    setQ('');
    setPicking(false);
  };
  return (
    <span className={compact ? 'prop-relation compact' : 'prop-relation'} ref={box}>
      {ids.map((id) => (
        <span key={id} className="relation-chip" data-card-id={id}>
          <button type="button" className="link" onClick={() => onOpenCard?.(id)} title="Open card">
            {relationTitles.get(id) || 'Untitled'}
          </button>
          <button type="button" className="relation-remove" title="Remove" onClick={() => onChange(ids.length > 1 ? ids.filter((x) => x !== id) : null)}>
            ×
          </button>
        </span>
      ))}
      <button type="button" className="relation-add" title="Link a card" onClick={() => setPicking((x) => !x)}>
        +
      </button>
      {picking && (
        <span className="relation-picker">
          <input
            autoFocus
            placeholder="Search cards…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setPicking(false);
              if (e.key === 'Enter' && results[0]) {
                e.preventDefault();
                add(results[0]);
              }
            }}
          />
          {results.map((c) => (
            <button type="button" key={c.id} className="relation-result" onClick={() => add(c)}>
              {c.title || <span className="muted">Untitled</span>}
            </button>
          ))}
          {!results.length && <span className="muted small">No cards</span>}
        </span>
      )}
    </span>
  );
}
