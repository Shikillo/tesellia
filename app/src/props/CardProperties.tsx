// Properties section in the card editor: one group per tag that defines properties,
// plus the relations on other cards that point at this one.
import { useCallback, useEffect, useState } from 'react';
import type { CardTagProperties, RelationRef } from '../tesellia';
import { PropertyField, parseValue, rememberTitles } from './PropertyField';

interface Props {
  cardId: string;
  /** Changes when the card's tags change, to reload. */
  tagsKey: string;
  onChanged?(): void;
  onOpenCard?(id: string): void;
}

export function CardProperties({ cardId, tagsKey, onChanged, onOpenCard }: Props) {
  const [groups, setGroups] = useState<CardTagProperties[]>([]);
  const [refs, setRefs] = useState<RelationRef[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    () =>
      Promise.all([
        window.tesellia.props.forCard(cardId).then((g) => {
          for (const x of g) rememberTitles(x.related);
          setGroups(g);
        }),
        window.tesellia.props.refs(cardId).then(setRefs),
      ]).catch(() => {}),
    [cardId],
  );
  useEffect(() => {
    load();
  }, [load, tagsKey]);
  // Relations elsewhere may change while this card is open (e.g. from a table or the CLI).
  useEffect(() => {
    const reload = () => load();
    window.addEventListener('tesellia:data-changed', reload);
    return () => window.removeEventListener('tesellia:data-changed', reload);
  }, [load]);

  if (!groups.length && !refs.length) return null;
  return (
    <div className="card-props">
      {groups.map((g) => {
        const values = new Map(g.values.map((v) => [v.propertyId, parseValue(v.value)]));
        return (
          <div key={g.tag.id} className="card-props-group">
            <div className="muted small card-props-tag" style={g.tag.color ? { color: g.tag.color } : undefined}>
              #{g.tag.name}
            </div>
            {g.properties.map((p) => (
              <div key={p.id} className="card-prop-row">
                <span className="card-prop-name">{p.name}</span>
                <PropertyField
                  property={p}
                  value={values.get(p.id)}
                  cardId={cardId}
                  onOpenCard={onOpenCard}
                  onChange={async (v) => {
                    try {
                      await window.tesellia.props.set(cardId, p.id, v);
                      setError(null);
                      await load();
                      onChanged?.();
                    } catch (e) {
                      setError((e as Error).message);
                    }
                  }}
                />
              </div>
            ))}
          </div>
        );
      })}
      {refs.length > 0 && (
        <div className="card-props-group relation-refs">
          <div className="muted small card-props-tag">Linked from</div>
          {refs.map((r) => (
            <div key={`${r.cardId}-${r.propertyId}`} className="card-prop-row">
              <span className="card-prop-name" style={r.tag.color ? { color: r.tag.color } : undefined} title={`#${r.tag.name}`}>
                {r.propertyName}
              </span>
              <button className="link" disabled={!onOpenCard} onClick={() => onOpenCard?.(r.cardId)}>
                {r.title || 'Untitled'}
              </button>
            </div>
          ))}
        </div>
      )}
      {error && <div className="error small">{error}</div>}
    </div>
  );
}
