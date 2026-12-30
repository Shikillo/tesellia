// Rich-text editor (TipTap/ProseMirror). Content is stored as TipTap JSON.
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import { BubbleMenu } from '@tiptap/react/menus';
import { Placeholder } from '@tiptap/extensions';
import { useEffect, useRef, useState } from 'react';
import { DragHandle } from '@tiptap/extension-drag-handle-react';
import { SlashCommand } from './slash';
import { CardMention } from './cardLink';
import { LINKABLE_BLOCKS, schemaExtensions } from './extensions';

const BLOCK_LINK = /^tesellia:\/\/card\/([0-9a-f-]{8,})#([\w-]{4,64})$/i;

/** Blocks only keep a blockId once something links to them: drop the empty ones from saved JSON. */
function dropEmptyBlockIds<T>(node: T): T {
  const n = node as { attrs?: Record<string, unknown>; content?: unknown[] };
  if (n.attrs && 'blockId' in n.attrs && n.attrs.blockId == null) {
    delete n.attrs.blockId;
    if (!Object.keys(n.attrs).length) delete n.attrs;
  }
  n.content?.forEach(dropEmptyBlockIds);
  return node;
}

/** A block link waiting for its card to open. */
let pendingFocus: { cardId: string; blockId: string } | null = null;
export function requestBlockFocus(cardId: string, blockId: string) {
  pendingFocus = { cardId, blockId };
  window.dispatchEvent(new Event('tesellia:focus-block'));
}

/** Text of the block with this id in a stored document. */
function blockText(content: string, blockId: string): string {
  let found = '';
  const textOf = (n: { type?: string; text?: string; content?: unknown[]; attrs?: Record<string, unknown> }): string =>
    n.type === 'text' ? (n.text ?? '') : n.type === 'cardLink' ? `@${n.attrs?.title ?? ''}` : (n.content ?? []).map((c) => textOf(c as never)).join('');
  const walk = (n: { attrs?: Record<string, unknown>; content?: unknown[] }) => {
    if (found) return;
    if (n.attrs?.blockId === blockId) found = textOf(n as never);
    (n.content ?? []).forEach((c) => walk(c as never));
  };
  try {
    walk(JSON.parse(content));
  } catch {
    /* unreadable */
  }
  return found.replace(/\s+/g, ' ').trim();
}
import { Search } from './search';
import { ColorPalette, EmbedPicker, ImageToolbar, MathEditor, SearchBar, TableToolbar, refreshLinkTitles, type MathEdit } from './EditorTools';
import { classify, fileUrl, importBrowserFile } from '../files';

/** Import image files into the vault and insert them at `pos` (default: the selection). */
export async function insertImageFiles(editor: Editor, files: File[], pos?: number) {
  const images = files.filter((f) => classify(f.name, f.type) === 'image');
  for (const file of images) {
    const info = await importBrowserFile(file);
    const node = { type: 'image', attrs: { src: fileUrl(info.id), alt: info.name } };
    if (pos === undefined) editor.chain().focus().insertContent(node).run();
    else editor.chain().focus().insertContentAt(pos, node).run();
  }
  return images.length > 0;
}
import { textToDoc } from '../doc';

interface Props {
  /** Stored TipTap JSON; empty for a new document. */
  content: string;
  /** Used when `content` is empty or unreadable (e.g. cards created with only plain text). */
  fallbackText?: string;
  placeholder?: string;
  autofocus?: boolean;
  onChange(content: string, plainText: string): void;
  onBlur?(): void;
  /** Receives the editor instance (e.g. to insert timestamps from a media player). */
  onReady?(editor: Editor): void;
  /** Clicking an "@card" link. */
  onOpenCard?(id: string): void;
  /** The card being edited (excluded from "@" suggestions). */
  cardId?: string;
}

function initialContent(content: string, fallbackText?: string) {
  if (content) {
    try {
      return JSON.parse(content);
    } catch {
      /* fall through */
    }
  }
  return fallbackText ? JSON.parse(textToDoc(fallbackText)) : '';
}

export function RichEditor({ content, fallbackText, placeholder, autofocus, onChange, onBlur, onReady, onOpenCard, cardId }: Props) {
  const openCardRef = useRef(onOpenCard);
  openCardRef.current = onOpenCard;
  const [mathEdit, setMathEdit] = useState<MathEdit | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [embedPick, setEmbedPick] = useState<'card' | 'whiteboard' | 'template' | null>(null);
  const editor = useEditor({
    extensions: [
      ...schemaExtensions({
        onMathClick: (node, pos, kind) => setMathEdit({ pos, latex: node.attrs.latex ?? '', kind }),
      }),
      Placeholder.configure({ placeholder: placeholder ?? "Write, type '/' for blocks or '@' to link a card…" }),
      SlashCommand,
      CardMention.configure({ currentCardId: cardId }),
      Search,
    ],
    content: initialContent(content, fallbackText),
    autofocus: autofocus ? 'end' : false,
    immediatelyRender: true,
    shouldRerenderOnTransaction: false,
    onUpdate: ({ editor }) =>
      onChange(
        JSON.stringify(dropEmptyBlockIds(editor.getJSON())),
        // Formulas go into the search text as LaTeX so notes can be found by them.
        editor.getText({
          blockSeparator: '\n',
          textSerializers: {
            inlineMath: ({ node }) => node.attrs.latex ?? '',
            blockMath: ({ node }) => node.attrs.latex ?? '',
          },
        }),
      ),
    onBlur: () => onBlur?.(),
    editorProps: {
      handleKeyDown: (_view, event) => {
        if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === 'f') {
          event.preventDefault();
          setSearchOpen(true);
          return true;
        }
        return false;
      },
      handleClickOn: (_view, _pos, node) => {
        if (node.type.name !== 'cardLink' || !node.attrs.id) return false;
        if (node.attrs.blockId) requestBlockFocus(node.attrs.id, node.attrs.blockId);
        if (openCardRef.current) openCardRef.current(node.attrs.id);
        else window.dispatchEvent(new CustomEvent('tesellia:open', { detail: { kind: 'card', id: node.attrs.id } }));
        return true;
      },
      handlePaste: (_view, event) => {
        // A copied block link becomes an @link to that block.
        const m = BLOCK_LINK.exec((event.clipboardData?.getData('text/plain') ?? '').trim());
        if (m) {
          event.preventDefault();
          void (async () => {
            const card = await window.tesellia.cards.get(m[1]);
            if (!card) return;
            const excerpt = blockText(card.content, m[2]);
            const title = `${card.title || 'Untitled'} › ${excerpt.length > 40 ? excerpt.slice(0, 39) + '…' : excerpt || 'block'}`;
            editorRef.current?.chain().focus().insertContent([{ type: 'cardLink', attrs: { id: card.id, title, blockId: m[2] } }, { type: 'text', text: ' ' }]).run();
          })();
          return true;
        }
        const files = [...(event.clipboardData?.files ?? [])];
        if (!files.some((f) => classify(f.name, f.type) === 'image')) return false;
        event.preventDefault();
        void insertImageFiles(editorRef.current!, files);
        return true;
      },
      handleDrop: (view, event, _slice, moved) => {
        const files = [...(event.dataTransfer?.files ?? [])];
        if (moved || !files.some((f) => classify(f.name, f.type) === 'image')) return false;
        event.preventDefault();
        const pos = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
        void insertImageFiles(editorRef.current!, files, pos);
        return true;
      },
    },
  });
  const editorRef = useRef<Editor | null>(null);
  editorRef.current = editor;
  const hovered = useRef<{ node: { type: { name: string }; attrs: Record<string, unknown> } | null; pos: number } | null>(null);
  const [gripNotice, setGripNotice] = useState<string | null>(null);

  /** Click on the drag grip: copy a link to that block (giving it an id if needed). */
  async function copyBlockLink() {
    const h = hovered.current;
    if (!h?.node || !cardId) return;
    if (!LINKABLE_BLOCKS.includes(h.node.type.name)) return setGripNotice("This block can't be linked to.");
    let blockId = h.node.attrs.blockId as string | null;
    if (!blockId) {
      blockId = crypto.randomUUID().replace(/-/g, '').slice(0, 12);
      const at = editor.state.doc.nodeAt(h.pos);
      if (!at || at.type.name !== h.node.type.name) return;
      editor.view.dispatch(editor.state.tr.setNodeMarkup(h.pos, undefined, { ...at.attrs, blockId }));
    }
    try {
      await navigator.clipboard.writeText(`tesellia://card/${cardId}#${blockId}`);
      setGripNotice('Block link copied — paste it in another note.');
    } catch {
      setGripNotice('Could not copy the link.');
    }
  }
  useEffect(() => {
    if (!gripNotice) return;
    const t = setTimeout(() => setGripNotice(null), 2500);
    return () => clearTimeout(t);
  }, [gripNotice]);

  // Opened from a block link: scroll to the block and flash it.
  useEffect(() => {
    if (!cardId) return;
    const focus = () => {
      const p = pendingFocus;
      if (!p || p.cardId !== cardId) return;
      const el = editor.view.dom.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(p.blockId)}"]`);
      if (!el) return;
      pendingFocus = null;
      el.scrollIntoView({ block: 'center' });
      // Highlight it with an overlay (the editor redraws its own DOM, dropping added classes).
      const host = el.closest('.rich-editor') as HTMLElement | null;
      if (!host) return;
      const hr = host.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      const flash = document.createElement('div');
      flash.className = 'block-flash';
      Object.assign(flash.style, { left: `${r.left - hr.left - 4}px`, top: `${r.top - hr.top + host.scrollTop - 2}px`, width: `${r.width + 8}px`, height: `${r.height + 4}px` });
      host.appendChild(flash);
      setTimeout(() => flash.remove(), 2200);
    };
    const t = setTimeout(focus, 60);
    window.addEventListener('tesellia:focus-block', focus);
    return () => {
      clearTimeout(t);
      window.removeEventListener('tesellia:focus-block', focus);
    };
  }, [editor, cardId]);
  useEffect(() => {
    onReady?.(editor);
    void refreshLinkTitles(editor);
    // The slash menu asks for the formula editor right after inserting a formula.
    const onMath = (e: Event) => {
      const d = (e as CustomEvent<MathEdit & { editor: Editor }>).detail;
      if (d.editor === editor) setMathEdit({ pos: d.pos, latex: d.latex, kind: d.kind });
    };
    window.addEventListener('tesellia:edit-math', onMath);
    const onEmbed = (e: Event) => {
      const d = (e as CustomEvent<{ editor: Editor; kind: 'card' | 'whiteboard' | 'template' }>).detail;
      if (d.editor === editor) setEmbedPick(d.kind);
    };
    window.addEventListener('tesellia:embed-pick', onEmbed);
    return () => {
      window.removeEventListener('tesellia:edit-math', onMath);
      window.removeEventListener('tesellia:embed-pick', onEmbed);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor]);

  return (
    <div
      className="rich-editor"
      ref={(el) => {
        // Embedded cards open like "@" links when this editor can open cards.
        if (!el || (el as HTMLElement & { _embedHook?: boolean })._embedHook) return;
        (el as HTMLElement & { _embedHook?: boolean })._embedHook = true;
        el.addEventListener('tesellia:open', (e) => {
          const d = (e as CustomEvent<{ kind: string; id: string }>).detail;
          if (d.kind === 'card' && openCardRef.current) {
            e.stopPropagation();
            openCardRef.current(d.id);
          }
        });
      }}
    >
      {searchOpen && <SearchBar editor={editor} onClose={() => (setSearchOpen(false), editor.commands.focus())} />}
      <TableToolbar editor={editor} />
      <ImageToolbar editor={editor} />
      <FormatBubble editor={editor} />
      <DragHandle editor={editor} className="drag-handle" onNodeChange={({ node, pos }) => {
          // Moving onto the grip itself reports no node: keep the last block.
          if (node) hovered.current = { node, pos };
        }}>
        <div className="drag-grip" title={cardId ? 'Drag to move this block · click to copy a link to it' : 'Drag to move this block'} onClick={() => void copyBlockLink()}>
          ⋮⋮
        </div>
      </DragHandle>
      {gripNotice && <div className="grip-notice small">{gripNotice}</div>}
      <EditorContent editor={editor} />
      {mathEdit && <MathEditor editor={editor} edit={mathEdit} onClose={() => setMathEdit(null)} />}
      {embedPick && (
        <EmbedPicker
          kind={embedPick}
          exclude={cardId}
          onClose={() => {
            setEmbedPick(null);
            editor.commands.focus();
          }}
          onPick={async (it) => {
            if (embedPick === 'template') {
              // Insert a copy of the template card's content ({{date}} → today).
              const { templateDoc } = await import('../Journal');
              const { isoDate } = await import('../journalShared');
              const doc = await templateDoc(it.id, isoDate(new Date()));
              if (doc) editor.chain().focus().insertContent(doc.content as never).run();
            } else editor.chain().focus().insertEmbed({ kind: embedPick, id: it.id, title: it.title }).run();
            setEmbedPick(null);
            // The picker's input had focus; give it back once the picker is gone.
            requestAnimationFrame(() => editor.commands.focus());
          }}
        />
      )}
    </div>
  );
}

/** Turn the selected text into a new card and link to it from here. */
async function extractToCard(editor: Editor) {
  const { from, to } = editor.state.selection;
  if (from === to) return;
  const text = editor.state.doc.textBetween(from, to, '\n', ' ').trim();
  if (!text) return;
  const nodes = editor.state.doc.slice(from, to).content.toJSON() as { type: string }[];
  const inline = nodes.every((n) => n.type === 'text' || n.type === 'cardLink' || n.type === 'inlineMath' || n.type === 'hardBreak');
  const blocks = inline ? [{ type: 'paragraph', content: nodes }] : nodes;
  const lines = text.split('\n').filter((l) => l.trim());
  const title = (lines[0] ?? '').slice(0, 80);
  // A one-line selection becomes just the title; longer ones keep their text as the body.
  const body = lines.length > 1 ? blocks : [];
  const card = await window.tesellia.cards.create({
    title,
    content: JSON.stringify({ type: 'doc', content: body.length ? body : [{ type: 'paragraph' }] }),
    plainText: lines.length > 1 ? text : '',
  });
  editor.chain().focus().deleteSelection().insertContent({ type: 'cardLink', attrs: { id: card.id, title: card.title } }).run();
  window.dispatchEvent(new Event('tesellia:card-created'));
}

/**
 * Formatting tabs hanging from the top of a card: always there, so a format can be
 * switched on before typing (it applies to what is typed next) as well as to a selection.
 */
export function FormatTabs({ editor }: { editor: Editor }) {
  const [, rerender] = useState(0);
  useEffect(() => {
    const update = () => rerender((n) => n + 1);
    editor.on('selectionUpdate', update);
    editor.on('transaction', update);
    editor.on('focus', update);
    return () => {
      editor.off('selectionUpdate', update);
      editor.off('transaction', update);
      editor.off('focus', update);
    };
  }, [editor]);
  const tab = (name: string, label: string, title: string, toggle: () => void) => (
    <button
      type="button"
      title={title}
      className={`format-tab ${!editor.isDestroyed && editor.isActive(name) ? 'active' : ''}`}
      data-format={name}
      onMouseDown={(e) => e.preventDefault()}
      onClick={toggle}
    >
      {label}
    </button>
  );
  return (
    <div className="format-tabs" role="toolbar" aria-label="Text format">
      {tab('bold', 'B', 'Bold (Ctrl+B)', () => editor.chain().focus().toggleBold().run())}
      {tab('italic', 'I', 'Italic (Ctrl+I)', () => editor.chain().focus().toggleItalic().run())}
      {tab('underline', 'U', 'Underline (Ctrl+U)', () => editor.chain().focus().toggleUnderline().run())}
      {tab('strike', 'S', 'Strikethrough', () => editor.chain().focus().toggleStrike().run())}
      {tab('code', '`', 'Inline code (Ctrl+E)', () => editor.chain().focus().toggleCode().run())}
      {tab('highlight', 'H', 'Highlight', () => editor.chain().focus().toggleHighlight().run())}
    </div>
  );
}

function FormatBubble({ editor }: { editor: Editor }) {
  const [linking, setLinking] = useState(false);
  const [coloring, setColoring] = useState(false);
  const [url, setUrl] = useState('');
  const [, rerender] = useState(0);

  // Keep active-state highlighting in sync with the selection.
  useEffect(() => {
    const update = () => rerender((n) => n + 1);
    editor.on('selectionUpdate', update);
    editor.on('transaction', update);
    return () => {
      editor.off('selectionUpdate', update);
      editor.off('transaction', update);
    };
  }, [editor]);

  const mark = (name: string, label: string, title: string, toggle: () => void) => (
    <button
      type="button"
      title={title}
      className={editor.isActive(name) ? 'active' : ''}
      onMouseDown={(e) => e.preventDefault()}
      onClick={toggle}
    >
      {label}
    </button>
  );

  function applyLink() {
    const href = url.trim();
    const chain = editor.chain().focus().extendMarkRange('link');
    if (href) chain.setLink({ href }).run();
    else chain.unsetLink().run();
    setLinking(false);
  }

  return (
    <BubbleMenu
      editor={editor}
      className="format-bubble"
      shouldShow={({ editor, from, to, state }) => {
        const show = from !== to && !editor.isActive('codeBlock') && !editor.isActive('table') && !(state.selection as { node?: unknown }).node;
        if (!show && coloring) setTimeout(() => setColoring(false));
        return show;
      }}
    >
      {coloring ? (
        <ColorPalette editor={editor} onDone={() => setColoring(false)} />
      ) : linking ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            applyLink();
          }}
        >
          <input
            autoFocus
            value={url}
            placeholder="https://…  (empty removes)"
            onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && setLinking(false)}
          />
        </form>
      ) : (
        <>
          {mark('bold', 'B', 'Bold (Ctrl+B)', () => editor.chain().focus().toggleBold().run())}
          {mark('italic', 'I', 'Italic (Ctrl+I)', () => editor.chain().focus().toggleItalic().run())}
          {mark('underline', 'U', 'Underline (Ctrl+U)', () => editor.chain().focus().toggleUnderline().run())}
          {mark('strike', 'S', 'Strikethrough', () => editor.chain().focus().toggleStrike().run())}
          {mark('code', '`', 'Inline code (Ctrl+E)', () => editor.chain().focus().toggleCode().run())}
          {mark('highlight', 'H', 'Highlight', () => editor.chain().focus().toggleHighlight().run())}
          <button
            type="button"
            title="Text and highlight color"
            className="color-button"
            style={editor.getAttributes('textStyle').color ? { color: editor.getAttributes('textStyle').color } : undefined}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setColoring(true)}
          >
            A
          </button>
          <button type="button" title="Move the selection into a new card (leaves an @link here)" onMouseDown={(e) => e.preventDefault()} onClick={() => void extractToCard(editor)}>
            → Card
          </button>
          {mark('link', '↗', 'Link', () => {
            setUrl(editor.getAttributes('link').href ?? '');
            setLinking(true);
          })}
        </>
      )}
    </BubbleMenu>
  );
}
