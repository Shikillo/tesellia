// Editor helpers: table toolbar, formula editor, find & replace bar, @-link title refresh.
import { NierDialog } from '../NierDialog';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Editor } from '@tiptap/react';
import katex from 'katex';
import { getSearch } from './search';

/** Re-render when the editor's selection or content changes. */
function useEditorTick(editor: Editor) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const update = () => setTick((n) => n + 1);
    editor.on('selectionUpdate', update);
    editor.on('transaction', update);
    return () => {
      editor.off('selectionUpdate', update);
      editor.off('transaction', update);
    };
  }, [editor]);
}

// ---- tables ----

export function TableToolbar({ editor }: { editor: Editor }) {
  useEditorTick(editor);
  if (!editor.isEditable || !editor.isActive('table')) return null;
  const btn = (label: string, title: string, run: () => boolean) => (
    <button type="button" title={title} onMouseDown={(e) => e.preventDefault()} onClick={run}>
      {label}
    </button>
  );
  const c = () => editor.chain().focus();
  return (
    <div className="table-toolbar small" role="toolbar" aria-label="Table">
      <span className="muted">table</span>
      {btn('+ row ↑', 'Add row above', () => c().addRowBefore().run())}
      {btn('+ row ↓', 'Add row below', () => c().addRowAfter().run())}
      {btn('+ col ←', 'Add column left', () => c().addColumnBefore().run())}
      {btn('+ col →', 'Add column right', () => c().addColumnAfter().run())}
      {btn('− row', 'Delete row', () => c().deleteRow().run())}
      {btn('− col', 'Delete column', () => c().deleteColumn().run())}
      {btn('header', 'Toggle header row', () => c().toggleHeaderRow().run())}
      {btn('merge', 'Merge / split cells', () => c().mergeCells().run() || c().splitCell().run())}
      {btn('delete table', 'Delete table', () => c().deleteTable().run())}
    </div>
  );
}

// ---- formulas ----

export interface MathEdit {
  pos: number;
  latex: string;
  kind: 'inline' | 'block';
}

export function MathEditor({ editor, edit, onClose }: { editor: Editor; edit: MathEdit; onClose(): void }) {
  const [latex, setLatex] = useState(edit.latex);
  const preview = useMemo(() => {
    try {
      return { html: katex.renderToString(latex || '\\square', { throwOnError: true, displayMode: edit.kind === 'block' }), error: null };
    } catch (e) {
      return { html: '', error: (e as Error).message.replace(/^KaTeX parse error: /, '') };
    }
  }, [latex, edit.kind]);

  function save() {
    const chain = editor.chain().setNodeSelection(edit.pos);
    if (!latex.trim()) {
      (edit.kind === 'inline' ? chain.deleteInlineMath({ pos: edit.pos }) : chain.deleteBlockMath({ pos: edit.pos })).run();
    } else if (edit.kind === 'inline') chain.updateInlineMath({ latex, pos: edit.pos }).run();
    else chain.updateBlockMath({ latex, pos: edit.pos }).run();
    onClose();
    editor.commands.focus();
  }

  return (
    <div className="math-editor" onMouseDown={(e) => e.stopPropagation()}>
      <div className="muted small">{edit.kind === 'inline' ? 'Inline formula' : 'Formula block'} (LaTeX) · Enter to save · empty removes</div>
      <textarea
        autoFocus
        onFocus={(e) => e.currentTarget.select()} // typing replaces the formula (e.g. the "x" placeholder)
        rows={edit.kind === 'block' ? 3 : 1}
        value={latex}
        spellCheck={false}
        onChange={(e) => setLatex(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onClose();
          else if (e.key === 'Enter' && (edit.kind === 'inline' || e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            save();
          }
        }}
      />
      <div className="math-preview" dangerouslySetInnerHTML={{ __html: preview.html }} />
      {preview.error && <div className="error small">{preview.error}</div>}
      <div className="t-row space-between">
        <span className="muted small">{edit.kind === 'block' ? 'Ctrl+Enter to save' : ''}</span>
        <div className="t-row">
          <button type="button" className="btn btn-ghost btn-small" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary btn-small" onClick={save}>
            Save
          </button>
        </div>
      </div>
    </div>
  );
}

// ---- find & replace ----

export function SearchBar({ editor, onClose }: { editor: Editor; onClose(): void }) {
  useEditorTick(editor);
  const [query, setQuery] = useState('');
  const [replacement, setReplacement] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const s = getSearch(editor.state);

  useEffect(() => {
    inputRef.current?.focus();
    // Start from the selected text, like most editors.
    const { from, to } = editor.state.selection;
    const selected = editor.state.doc.textBetween(from, to, ' ');
    if (selected && selected.length < 100) setQuery(selected);
    return () => {
      editor.commands.setSearch('');
    };
  }, [editor]);

  useEffect(() => {
    editor.commands.setSearch(query, caseSensitive);
  }, [editor, query, caseSensitive]);

  const count = s?.matches.length ?? 0;
  return (
    <div className="search-bar small" onMouseDown={(e) => e.stopPropagation()}>
      <input
        ref={inputRef}
        placeholder="Find"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onClose();
          if (e.key === 'Enter') {
            e.preventDefault();
            editor.commands.gotoMatch(e.shiftKey ? -1 : 1);
          }
        }}
      />
      <span className="muted search-count">{query ? (count ? `${(s?.current ?? 0) + 1}/${count}` : '0/0') : ''}</span>
      <button type="button" title="Previous (Shift+Enter)" disabled={!count} onClick={() => editor.commands.gotoMatch(-1)}>
        ↑
      </button>
      <button type="button" title="Next (Enter)" disabled={!count} onClick={() => editor.commands.gotoMatch(1)}>
        ↓
      </button>
      <label className="search-case" title="Match case">
        <input type="checkbox" checked={caseSensitive} onChange={(e) => setCaseSensitive(e.target.checked)} /> Aa
      </label>
      <input
        placeholder="Replace"
        value={replacement}
        onChange={(e) => setReplacement(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onClose();
          if (e.key === 'Enter') {
            e.preventDefault();
            editor.commands.replaceCurrent(replacement);
          }
        }}
      />
      <button type="button" disabled={!count} onClick={() => editor.commands.replaceCurrent(replacement)}>
        Replace
      </button>
      <button type="button" disabled={!count} onClick={() => editor.commands.replaceAll(replacement)}>
        All
      </button>
      <button type="button" title="Close (Esc)" onClick={onClose}>
        ×
      </button>
    </div>
  );
}

// ---- @-link titles ----

/**
 * Bring "@Title" chips up to date with their cards' current titles (cards renamed since the
 * link was made). Runs once when a note opens; only touches chips whose title changed.
 */
export async function refreshLinkTitles(editor: Editor) {
  const chips: { pos: number; id: string; title: string; blockId?: string | null }[] = [];
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === 'cardLink' && node.attrs.id) chips.push({ pos, id: node.attrs.id, title: node.attrs.title, blockId: node.attrs.blockId });
  });
  if (!chips.length) return;
  const titles = new Map<string, string>();
  for (const id of new Set(chips.map((c) => c.id))) {
    const card = await window.tesellia.cards.get(id).catch(() => null);
    if (card && !card.trashedAt) titles.set(id, card.title);
  }
  if (editor.isDestroyed) return;
  const tr = editor.state.tr;
  let changed = false;
  for (const c of chips) {
    const base = titles.get(c.id);
    // Block links keep the "› block text" part after the card's (current) title.
    const at = c.blockId ? (c.title ?? '').indexOf(' › ') : -1;
    const title = base === undefined ? undefined : at >= 0 ? base + c.title.slice(at) : base;
    if (title !== undefined && title !== c.title) {
      const node = tr.doc.nodeAt(c.pos);
      if (node?.type.name === 'cardLink') {
        tr.setNodeMarkup(c.pos, undefined, { ...node.attrs, title });
        changed = true;
      }
    }
  }
  if (changed) editor.view.dispatch(tr);
}

// ---- images: caption & description ----

export function ImageToolbar({ editor }: { editor: Editor }) {
  useEditorTick(editor);
  const sel = editor.state.selection as { node?: { type: { name: string }; attrs: Record<string, unknown> } };
  const node = sel.node?.type.name === 'image' ? sel.node : null;
  const [caption, setCaption] = useState('');
  const [alt, setAlt] = useState('');
  const key = node ? `${node.attrs.src}` : '';
  useEffect(() => {
    setCaption((node?.attrs.caption as string) ?? '');
    setAlt((node?.attrs.alt as string) ?? '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  if (!editor.isEditable || !node) return null;
  const save = () => {
    editor
      .chain()
      .updateAttributes('image', { caption: caption.trim() || null, alt: alt.trim() || null })
      .run();
  };
  return (
    <form
      className="image-toolbar table-toolbar small"
      role="toolbar"
      aria-label="Image"
      onSubmit={(e) => {
        e.preventDefault();
        save();
        editor.commands.focus();
      }}
    >
      <span className="muted">image</span>
      <input className="image-caption-input" placeholder="Caption" value={caption} onChange={(e) => setCaption(e.target.value)} onBlur={save} />
      <input className="image-alt-input" placeholder="Description (alt text)" value={alt} onChange={(e) => setAlt(e.target.value)} onBlur={save} />
      <button type="submit">save</button>
    </form>
  );
}

// ---- text & highlight colors ----

export const TEXT_COLORS = ['#e5484d', '#f76b15', '#b58900', '#30a46c', '#0090ff', '#8e4ec6', '#8b9196'];
export const HIGHLIGHT_COLORS = ['#fff3a3', '#ffd6a5', '#c7f0d2', '#cfe8ff', '#f0d7ff', '#ffd1d1'];

export function ColorPalette({ editor, onDone }: { editor: Editor; onDone(): void }) {
  const swatch = (color: string | null, title: string, apply: () => void, cls: string) => (
    <button
      key={title}
      type="button"
      className={`color-swatch ${cls}`}
      title={title}
      style={color ? (cls === 'text' ? { color } : { background: color }) : undefined}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        apply();
        onDone();
      }}
    >
      {cls === 'text' ? 'A' : ''}
    </button>
  );
  const c = () => editor.chain().focus();
  return (
    <div className="color-palette">
      <div className="color-row">
        <span className="muted small">text</span>
        {swatch(null, 'Default color', () => c().unsetColor().run(), 'text none')}
        {TEXT_COLORS.map((col) => swatch(col, col, () => c().setColor(col).run(), 'text'))}
      </div>
      <div className="color-row">
        <span className="muted small">mark</span>
        {swatch(null, 'No highlight', () => c().unsetHighlight().run(), 'mark none')}
        {HIGHLIGHT_COLORS.map((col) => swatch(col, col, () => c().setHighlight({ color: col }).run(), 'mark'))}
      </div>
    </div>
  );
}

// ---- embeds: pick a card or whiteboard ----

export function EmbedPicker({
  kind,
  exclude,
  placeholder,
  onPick,
  onClose,
}: {
  /** "template": cards tagged #template. */
  kind: 'card' | 'whiteboard' | 'template';
  exclude?: string;
  placeholder?: string;
  onPick(item: { id: string; title: string }): void;
  onClose(): void;
}) {
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<{ id: string; title: string; detail: string }[]>([]);
  const [index, setIndex] = useState(0);
  useEffect(() => {
    let live = true;
    const t = setTimeout(async () => {
      const q = query.trim().toLowerCase();
      let list: { id: string; title: string; detail: string }[];
      if (kind === 'template') {
        const tag = (await window.tesellia.tags.list()).find((t) => t.name.toLowerCase() === 'template');
        const cards = tag ? await window.tesellia.cards.list({ tagId: tag.id, sort: 'title' }) : [];
        list = cards.filter((c) => !q || c.title.toLowerCase().includes(q)).map((c) => ({ id: c.id, title: c.title, detail: c.excerpt.replace(/\[\[|\]\]/g, '') }));
      } else if (kind === 'card') {
        const cards = q ? await window.tesellia.cards.search(query.trim(), { limit: 40 }) : await window.tesellia.cards.list({ limit: 40 });
        list = cards.map((c) => ({ id: c.id, title: c.title, detail: c.excerpt.replace(/\[\[|\]\]/g, '') }));
      } else {
        const boards = await window.tesellia.boards.list();
        list = boards
          .filter((b) => !q || b.name.toLowerCase().includes(q))
          .map((b) => ({ id: b.id, title: b.name, detail: `${b.cardCount} card${b.cardCount === 1 ? '' : 's'}` }));
      }
      if (live) {
        setItems(list.filter((i) => i.id !== exclude));
        setIndex(0);
      }
    }, 100);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [query, kind, exclude]);
  return (
    <NierDialog className="card-picker" onClose={onClose}>
      {(close) => (
      <div className="nier-dialog-inner card-picker embed-picker">
        <input
          autoFocus
          type="search"
          placeholder={placeholder ?? (kind === 'card' ? 'Embed a card…' : kind === 'template' ? 'Insert a template…' : 'Embed a whiteboard…')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') close();
            else if (e.key === 'ArrowDown') setIndex((i) => Math.min(i + 1, items.length - 1));
            else if (e.key === 'ArrowUp') setIndex((i) => Math.max(i - 1, 0));
            else if (e.key === 'Enter' && items[index]) onPick(items[index]);
          }}
        />
        <ul className="picker-list">
          {items.map((it, i) => (
            <li key={it.id}>
              <button className={i === index ? 'active' : ''} onMouseEnter={() => setIndex(i)} onClick={() => onPick(it)}>
                <span className="t-card-title">{it.title || 'Untitled'}</span>
                <span className="muted small">{it.detail}</span>
              </button>
            </li>
          ))}
          {items.length === 0 && <li className="muted empty">{kind === 'template' ? 'No templates yet: tag a card #template to use it here.' : 'Nothing to embed.'}</li>}
        </ul>
      </div>
      )}
    </NierDialog>
  );
}
