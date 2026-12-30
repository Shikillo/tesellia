// Actions on several selected cards in the Card Library: tag, untag, add to a
// whiteboard, move to the trash (with undo).
import { useEffect, useState } from 'react';
import type { CardSummary, TagWithCount, WhiteboardSummary } from '../tesellia';

interface Props {
  /** Selected cards, in list order. */
  cards: CardSummary[];
  tags: TagWithCount[];
  onDone(message: string, undo?: () => Promise<void>): void;
  onError(message: string): void;
  onClear(): void;
}

type Mode = null | 'tag' | 'untag' | 'board';

const CARD_W = 320;
const GAP_X = 40;
const ROW_H = 200;
const COLUMNS = 4;

/** Put cards on a whiteboard in a grid to the right of what is already there. Returns how many were added. */
export async function addCardsToBoard(boardId: string, cardIds: string[]): Promise<number> {
  const data = await window.tesellia.boards.get(boardId);
  const onBoard = new Set(data.elements.flatMap((e) => (e.cardId ? [e.cardId] : [])));
  const todo = cardIds.filter((id) => !onBoard.has(id));
  const right = data.elements.reduce((m, e) => Math.max(m, e.x + e.w), -Infinity);
  const top = data.elements.length ? Math.min(...data.elements.map((e) => e.y)) : 0;
  const x0 = Number.isFinite(right) ? Math.ceil((right + 80) / 24) * 24 : 0;
  let i = 0;
  for (const id of todo) {
    const col = i % COLUMNS;
    const row = Math.floor(i / COLUMNS);
    await window.tesellia.boards.addElement(boardId, { kind: 'card', cardId: id, x: x0 + col * (CARD_W + GAP_X), y: top + row * ROW_H });
    i++;
  }
  return todo.length;
}

export function BulkBar({ cards, tags, onDone, onError, onClear }: Props) {
  const [mode, setMode] = useState<Mode>(null);
  const [tagName, setTagName] = useState('');
  const [boards, setBoards] = useState<WhiteboardSummary[]>([]);
  const [busy, setBusy] = useState(false);
  const n = cards.length;
  const plural = `${n} card${n === 1 ? '' : 's'}`;

  useEffect(() => {
    if (mode === 'board') window.tesellia.boards.list().then(setBoards, () => {});
    setTagName('');
  }, [mode]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    try {
      await action();
      setMode(null);
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const addTag = (name: string) =>
    run(async () => {
      const clean = name.trim().replace(/^#/, '');
      if (!clean) return;
      for (const c of cards) {
        if (c.tags.some((t) => t.name.toLowerCase() === clean.toLowerCase())) continue;
        await window.tesellia.cards.setTags(c.id, [...c.tags.map((t) => t.name), clean]);
      }
      onDone(`Tagged ${plural} #${clean}`);
    });

  const removeTag = (id: string) =>
    run(async () => {
      const tag = tags.find((t) => t.id === id);
      let count = 0;
      for (const c of cards) {
        if (!c.tags.some((t) => t.id === id)) continue;
        await window.tesellia.cards.setTags(c.id, c.tags.filter((t) => t.id !== id).map((t) => t.name));
        count++;
      }
      onDone(`Removed #${tag?.name ?? 'tag'} from ${count} card${count === 1 ? '' : 's'}`);
    });

  const toBoard = (boardId: string) =>
    run(async () => {
      let id = boardId;
      let name = boards.find((b) => b.id === boardId)?.name;
      if (boardId === '__new') {
        const b = await window.tesellia.boards.create('Untitled board');
        id = b.id;
        name = b.name;
      }
      const added = await addCardsToBoard(id, cards.map((c) => c.id));
      onDone(added === n ? `Added ${plural} to ${name}` : `Added ${added} of ${plural} to ${name} (the rest were already there)`);
    });

  const trash = () =>
    run(async () => {
      const ids = cards.map((c) => c.id);
      for (const id of ids) await window.tesellia.cards.trash(id);
      onClear();
      onDone(`Moved ${plural} to the trash`, async () => {
        for (const id of ids) await window.tesellia.cards.restore(id).catch(() => {});
      });
    });

  const present = tags.filter((t) => cards.some((c) => c.tags.some((x) => x.id === t.id)));

  return (
    <div className="bulk-bar small" role="toolbar" aria-label="Selected cards">
      <div className="t-row bulk-row">
        <strong className="bulk-count">{n} selected</strong>
        <button className={`btn btn-ghost btn-small ${mode === 'tag' ? 'active' : ''}`} disabled={busy} onClick={() => setMode(mode === 'tag' ? null : 'tag')}>
          + Tag
        </button>
        <button className={`btn btn-ghost btn-small ${mode === 'untag' ? 'active' : ''}`} disabled={busy || !present.length} onClick={() => setMode(mode === 'untag' ? null : 'untag')}>
          − Tag
        </button>
        <button className={`btn btn-ghost btn-small ${mode === 'board' ? 'active' : ''}`} disabled={busy} onClick={() => setMode(mode === 'board' ? null : 'board')}>
          → Board
        </button>
        <button className="btn btn-ghost btn-error btn-small" disabled={busy} onClick={trash}>
          Trash
        </button>
        <button className="btn btn-ghost btn-small bulk-clear" title="Clear the selection (Esc)" onClick={onClear}>
          ×
        </button>
      </div>
      {mode === 'tag' && (
        <form
          className="t-row bulk-row"
          onSubmit={(e) => {
            e.preventDefault();
            void addTag(tagName);
          }}
        >
          <input autoFocus list="bulk-tags" placeholder="Tag name" value={tagName} onChange={(e) => setTagName(e.target.value)} className="bulk-input" />
          <datalist id="bulk-tags">
            {tags.map((t) => (
              <option key={t.id} value={t.name} />
            ))}
          </datalist>
          <button type="submit" className="btn btn-default btn-small" disabled={busy || !tagName.trim()}>
            Add
          </button>
        </form>
      )}
      {mode === 'untag' && (
        <div className="t-row bulk-row bulk-options">
          {present.map((t) => (
            <button key={t.id} className="tag-chip" disabled={busy} onClick={() => removeTag(t.id)} style={t.color ? { borderColor: t.color } : undefined}>
              #{t.name} ×
            </button>
          ))}
        </div>
      )}
      {mode === 'board' && (
        <div className="bulk-boards">
          {boards.map((b) => (
            <button key={b.id} className="bulk-board" disabled={busy} onClick={() => toBoard(b.id)}>
              ▦ {b.name}
            </button>
          ))}
          <button className="bulk-board" disabled={busy} onClick={() => toBoard('__new')}>
            + New whiteboard
          </button>
        </div>
      )}
    </div>
  );
}
