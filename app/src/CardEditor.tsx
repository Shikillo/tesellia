import { useEffect, useRef, useState } from 'react';
import type { Editor } from '@tiptap/react';
import type { BoardRef, Card, CardSummary, Mention, TagRef } from './tesellia';
import { relativeTime } from './doc';
import { RichEditor, FormatTabs } from './editor/RichEditor';
import { TagBar } from './TagBar';
import { useAutosave } from './useAutosave';
import { CardProperties } from './props/CardProperties';
import { MindMap } from './mindmap/MindMap';
import { openJournalDay, shortDate } from './journalShared';
import { linkMention } from './mentions';
import { docPlainText, docToTree, treeToDoc, type MNode } from './mindmap/tree';

interface Props {
  id: string;
  /** Called after any change is persisted (content, title or tags). */
  onSaved(): void;
  onTrashed(): void;
  /** When given, the whiteboards containing this card are listed as links. */
  onOpenBoard?(id: string): void;
  /** Open another card (from an "@" link or a backlink). */
  onOpenCard?(id: string): void;
  /** Receives the notes editor (media cards insert timestamps through it). */
  onEditor?(editor: Editor): void;
  notesPlaceholder?: string;
}

interface Draft {
  title: string;
  content?: string;
  plainText?: string;
}

export type CardViewMode = 'text' | 'mindmap';

const viewKey = (id: string) => `tesellia.view.${id}`;
export function readViewMode(id: string): CardViewMode {
  try {
    return localStorage.getItem(viewKey(id)) === 'mindmap' ? 'mindmap' : 'text';
  } catch {
    return 'text';
  }
}
export function writeViewMode(id: string, mode: CardViewMode) {
  try {
    if (mode === 'mindmap') localStorage.setItem(viewKey(id), mode);
    else localStorage.removeItem(viewKey(id));
  } catch {
    /* storage unavailable */
  }
}

/** Card editor: title, tags, properties, rich body or mind map, backlinks. Autosaves. Mount with key={id}. */
export function CardEditor({ id, onSaved, onTrashed, onOpenBoard, onOpenCard, onEditor, notesPlaceholder }: Props) {
  const [boards, setBoards] = useState<BoardRef[]>([]);
  const [backlinks, setBacklinks] = useState<CardSummary[]>([]);
  const [journalDays, setJournalDays] = useState<string[]>([]);
  const [liveEditor, setLiveEditor] = useState<Editor | null>(null);
  const [unlinked, setUnlinked] = useState<Mention[] | null>(null);
  const [unlinkedOpen, setUnlinkedOpen] = useState(false);
  const loadUnlinked = () => window.tesellia.mentions.unlinked(id).then(setUnlinked, () => setUnlinked([]));
  async function linkOne(m: Mention) {
    const ok = await linkMention(m, { id, title: card?.title ?? '' });
    if (!ok) {
      if (m.source === 'journal') openJournalDay(m.refId);
      else onOpenCard?.(m.refId);
      return;
    }
    await loadUnlinked();
    window.tesellia.cards.backlinks(id).then(setBacklinks, () => {});
    window.tesellia.journal.backlinks(id).then(setJournalDays, () => {});
    window.tesellia.mentions.unlinked(id).then(setUnlinked, () => setUnlinked([]));
  }
  const [card, setCard] = useState<Card | null>(null);
  const [title, setTitle] = useState('');
  const [mode, setMode] = useState<CardViewMode>(() => readViewMode(id));
  const [tree, setTree] = useState<MNode | null>(null);
  const [mmNotice, setMmNotice] = useState(false);
  const [textVersion, setTextVersion] = useState(0);
  const draft = useRef<Draft>({ title: '' });
  const content = useRef('');
  const titleRef = useRef<HTMLInputElement>(null);

  const saver = useAutosave<Draft>(async (d) => {
    const updated = await window.tesellia.cards.update(id, d);
    setCard((prev) => (prev ? { ...updated } : updated));
    onSaved();
  });

  useEffect(() => {
    window.tesellia.cards.get(id).then((c) => {
      if (!c) return;
      setCard(c);
      setTitle(c.title);
      draft.current = { title: c.title };
      content.current = c.content;
      if (readViewMode(id) === 'mindmap') enterMindmap(c.title, c.content);
    });
    if (onOpenBoard) window.tesellia.boards.forCard(id).then(setBoards, () => {});
    window.tesellia.cards.backlinks(id).then(setBacklinks, () => {});
    window.tesellia.journal.backlinks(id).then(setJournalDays, () => {});
    window.tesellia.mentions.unlinked(id).then(setUnlinked, () => setUnlinked([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // Edited elsewhere (the command-line tool): reload, unless there are unsaved changes here.
  const statusRef = useRef(saver.status);
  statusRef.current = saver.status;
  const cardRef = useRef(card);
  cardRef.current = card;
  useEffect(() => {
    const reload = async () => {
      const c = await window.tesellia.cards.get(id).catch(() => null);
      const cur = cardRef.current;
      if (!c || !cur || statusRef.current !== 'saved') return;
      if (c.updatedAt === cur.updatedAt && c.tags.map((t) => t.id).join() === cur.tags.map((t) => t.id).join()) return;
      setCard(c);
      setTitle(c.title);
      draft.current = { title: c.title };
      content.current = c.content;
      setTextVersion((v) => v + 1);
    };
    const onChange = () => void reload();
    window.addEventListener('tesellia:data-changed', onChange);
    return () => window.removeEventListener('tesellia:data-changed', onChange);
  }, [id]);

  // A brand-new card starts with the cursor in the title.
  const loadedId = card?.id;
  useEffect(() => {
    if (card && !card.title && !card.plainText && mode === 'text') titleRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadedId]);

  function edit(patch: Partial<Draft>) {
    if (patch.content !== undefined) content.current = patch.content;
    draft.current = { ...draft.current, ...patch };
    saver.schedule({ ...draft.current });
  }

  function enterMindmap(t: string, c: string) {
    const { root, hasOtherBlocks } = docToTree(t, c);
    setTree(root);
    setMmNotice(hasOtherBlocks);
    setMode('mindmap');
  }

  function switchMode(next: CardViewMode) {
    if (next === mode) return;
    writeViewMode(id, next);
    if (next === 'mindmap') enterMindmap(title, content.current);
    else {
      setTree(null);
      setMode('text');
      setTextVersion((v) => v + 1); // re-create the editor from the latest content
    }
  }

  function onTreeChange(root: MNode) {
    setTree(root);
    const doc = treeToDoc(root, content.current);
    const json = JSON.stringify(doc);
    const patch: Partial<Draft> = { content: json, plainText: docPlainText(doc) };
    if (root.text !== title) {
      setTitle(root.text);
      patch.title = root.text;
    }
    edit(patch);
  }

  async function setTags(names: string[]): Promise<TagRef[]> {
    const tags = await window.tesellia.cards.setTags(id, names);
    setCard((c) => (c ? { ...c, tags } : c));
    onSaved();
    return tags;
  }

  async function trash() {
    saver.cancel();
    await window.tesellia.cards.trash(id);
    onTrashed();
  }

  if (!card) return null;
  const canMindmap = card.kind === 'note';

  return (
    <article className="card-editor">
      {mode === 'text' && liveEditor && !liveEditor.isDestroyed && <FormatTabs editor={liveEditor} />}
      <div className="title-row">
        <input
          ref={titleRef}
          className="title-input"
          placeholder="Untitled"
          value={title}
          onChange={(e) => {
            setTitle(e.target.value);
            if (tree) setTree({ ...tree, text: e.target.value });
            edit({ title: e.target.value });
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              (e.currentTarget.closest('.card-editor')?.querySelector('.ProseMirror, .mindmap') as HTMLElement | null)?.focus();
            }
          }}
        />
        {canMindmap && (
          <div className="view-toggle" role="tablist">
            <button className={mode === 'text' ? 'active' : ''} onClick={() => switchMode('text')} title="Edit as text">
              Text
            </button>
            <button className={mode === 'mindmap' ? 'active' : ''} onClick={() => switchMode('mindmap')} title="Edit the card's bullet list as a mind map">
              Mind map
            </button>
          </div>
        )}
      </div>
      <TagBar tags={card.tags} onChange={setTags} />
      <CardProperties cardId={id} tagsKey={card.tags.map((t) => t.id).join(',')} onChanged={onSaved} onOpenCard={onOpenCard} />
      <div className="editor-body">
        {mode === 'mindmap' && tree ? (
          <div className="mindmap-pane">
            {mmNotice && <div className="muted small mm-notice">Showing the card's first bullet list; other text is kept as is.</div>}
            <MindMap root={tree} editable onChange={onTreeChange} />
            <div className="muted small mm-help">Enter: sibling · Tab: child · F2 or type: edit · Delete: remove · arrows: move</div>
          </div>
        ) : (
          <RichEditor
            key={textVersion}
            cardId={id}
            content={content.current}
            fallbackText={card.plainText}
            placeholder={notesPlaceholder}
            onChange={(c, plainText) => edit({ content: c, plainText })}
            onBlur={saver.flush}
            onReady={(e) => {
              setLiveEditor(e);
              onEditor?.(e);
            }}
            onOpenCard={onOpenCard}
          />
        )}
      </div>
      {(backlinks.length > 0 || journalDays.length > 0) && (
        <details className="backlinks" open>
          <summary className="small">
            {backlinks.length + journalDays.length} backlink{backlinks.length + journalDays.length === 1 ? '' : 's'}
          </summary>
          {journalDays.length > 0 && (
            <ul className="journal-backlinks">
              {journalDays.map((d) => (
                <li key={d}>
                  <button className="link" onClick={() => openJournalDay(d)}>
                    {shortDate(d)}
                  </button>
                  <span className="muted small"> journal</span>
                </li>
              ))}
            </ul>
          )}
          <ul>
            {backlinks.map((b) => (
              <li key={b.id}>
                <button className="link" disabled={!onOpenCard} onClick={() => onOpenCard?.(b.id)}>
                  {b.title || 'Untitled'}
                </button>
                <span className="muted small backlink-excerpt">{b.excerpt}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
      {unlinked && unlinked.length > 0 && (
        <details className="backlinks unlinked-mentions" open={unlinkedOpen} onToggle={(e) => setUnlinkedOpen((e.target as HTMLDetailsElement).open)}>
          <summary className="small">
            {unlinked.length} unlinked mention{unlinked.length === 1 ? '' : 's'}
          </summary>
          <ul>
            {unlinked.map((m) => (
              <li key={`${m.source}:${m.refId}`}>
                <button className="link" onClick={() => (m.source === 'journal' ? openJournalDay(m.refId) : onOpenCard?.(m.refId))}>
                  {m.source === 'journal' ? shortDate(m.refId) : m.title || 'Untitled'}
                </button>
                {m.source === 'journal' && <span className="muted small"> journal</span>}
                <span className="muted small backlink-excerpt">{m.excerpt.replace(/\[\[|\]\]/g, '')}</span>
                <button className="btn btn-ghost btn-small mention-link" title="Turn this mention into an @link" onClick={() => void linkOne(m)}>
                  Link
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
      {boards.length > 0 && onOpenBoard && (
        <div className="on-boards small muted">
          on{' '}
          {boards.map((b, i) => (
            <span key={b.id}>
              {i > 0 && ', '}
              <button className="link" onClick={() => onOpenBoard(b.id)}>
                {b.name || 'Untitled board'}
              </button>
            </span>
          ))}
        </div>
      )}
      <footer className="editor-footer muted small">
        <span>
          {saver.status === 'saved' && `saved · edited ${relativeTime(card.updatedAt)}`}
          {saver.status === 'dirty' && 'editing…'}
          {saver.status === 'saving' && 'saving…'}
          {saver.status === 'error' && <span className="error">save failed: {saver.error}</span>}
        </span>
        <button className="btn btn-error btn-ghost btn-small" onClick={trash}>
          Move to trash
        </button>
      </footer>
    </article>
  );
}
