import { useEffect, useId, useState, type KeyboardEvent } from 'react';
import type { TagRef, TagWithCount } from './tesellia';

interface Props {
  tags: TagRef[];
  /** Persist the full list of tag names; resolves to the saved tags. */
  onChange(names: string[]): Promise<TagRef[]>;
}

/** Tag chips plus an input with autocomplete. Enter/comma adds, Backspace on empty removes. */
export function TagBar({ tags: initial, onChange }: Props) {
  const [tags, setTags] = useState(initial);
  const [input, setInput] = useState('');
  const [known, setKnown] = useState<TagWithCount[]>([]);
  const [error, setError] = useState<string | null>(null);
  const listId = useId();

  useEffect(() => setTags(initial), [initial]);

  const loadKnown = () => window.tesellia.tags.list().then(setKnown, () => {});

  async function commit(names: string[]) {
    try {
      setTags(await onChange(names));
      setError(null);
      loadKnown();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  function add() {
    const name = input.replace(/^#/, '').trim();
    setInput('');
    if (!name || tags.some((t) => t.name.toLowerCase() === name.toLowerCase())) return;
    // Reuse the existing spelling if the tag already exists.
    const existing = known.find((t) => t.name.toLowerCase() === name.toLowerCase());
    void commit([...tags.map((t) => t.name), existing?.name ?? name]);
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      add();
    } else if (e.key === 'Backspace' && !input && tags.length) {
      void commit(tags.slice(0, -1).map((t) => t.name));
    }
  }

  const suggestions = known.filter((k) => !tags.some((t) => t.id === k.id));

  return (
    <div className="tag-bar">
      {tags.map((t) => (
        <span key={t.id} className="tag-chip" style={t.color ? { borderColor: t.color } : undefined}>
          #{t.name}
          <button
            title={`Remove #${t.name}`}
            onClick={() => commit(tags.filter((x) => x.id !== t.id).map((x) => x.name))}
          >
            ×
          </button>
        </span>
      ))}
      <input
        className="tag-input"
        list={listId}
        placeholder={tags.length ? '+ tag' : '+ add tag'}
        value={input}
        onFocus={loadKnown}
        onChange={(e) => setInput(e.target.value)}
        onKeyDown={onKeyDown}
        onBlur={() => input.trim() && add()}
      />
      <datalist id={listId}>
        {suggestions.map((t) => (
          <option key={t.id} value={t.name} />
        ))}
      </datalist>
      {error && <span className="error small">{error}</span>}
    </div>
  );
}
