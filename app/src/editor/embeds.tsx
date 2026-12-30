// Embeds: a card or a whiteboard shown inside a note (a live, read-only preview).
// Stored as {"type": "embed", "attrs": {"kind": "card" | "whiteboard", "id", "title"}}.
import { Node, mergeAttributes } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Card, WhiteboardData } from '../tesellia';
import { BoardMini } from '../board/BoardMini';
import { docToHtml } from './extensions';
import { enhanceStaticHtml } from './staticRender';

export type EmbedKind = 'card' | 'whiteboard';

/** Ask the app to open an embedded card or whiteboard (handled by the editor / workspace). */
export function openEmbed(kind: EmbedKind, id: string, from?: HTMLElement | null) {
  const ev = new CustomEvent('tesellia:open', { detail: { kind, id }, bubbles: true, cancelable: true });
  (from ?? window).dispatchEvent(ev);
}

function CardEmbed({ id, title, onTitle }: { id: string; title: string; onTitle(t: string): void }) {
  const [card, setCard] = useState<Card | null | undefined>(undefined);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    const load = () =>
      window.tesellia.cards.get(id).then(
        (c) => {
          if (!live) return;
          setCard(c && !c.trashedAt ? c : null);
          if (c && c.title !== title) onTitle(c.title);
        },
        () => live && setCard(null),
      );
    void load();
    window.addEventListener('tesellia:data-changed', load);
    window.addEventListener('focus', load);
    return () => {
      live = false;
      window.removeEventListener('tesellia:data-changed', load);
      window.removeEventListener('focus', load);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  const html = card ? docToHtml(card.content, card.plainText) : '';
  useLayoutEffect(() => {
    if (ref.current) enhanceStaticHtml(ref.current);
  }, [html]);
  if (card === undefined) return <div className="embed-body muted small">loading…</div>;
  if (card === null) return <div className="embed-body muted small">This card was deleted or moved to the trash.</div>;
  return <div ref={ref} className="embed-body embed-card-body static-doc" dangerouslySetInnerHTML={{ __html: html }} />;
}

function BoardEmbed({ id, title, onTitle }: { id: string; title: string; onTitle(t: string): void }) {
  const [data, setData] = useState<WhiteboardData | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    const load = () =>
      window.tesellia.boards.get(id).then(
        (d) => {
          if (!live) return;
          setData(d.board.trashedAt ? null : d);
          if (d.board.name !== title) onTitle(d.board.name);
        },
        () => live && setData(null),
      );
    void load();
    window.addEventListener('tesellia:data-changed', load);
    window.addEventListener('focus', load);
    return () => {
      live = false;
      window.removeEventListener('tesellia:data-changed', load);
      window.removeEventListener('focus', load);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  if (data === undefined) return <div className="embed-body muted small">loading…</div>;
  if (data === null) return <div className="embed-body muted small">This whiteboard was deleted or moved to the trash.</div>;
  if (!data.elements.length) return <div className="embed-body muted small">Empty whiteboard.</div>;
  return (
    <div className="embed-body embed-board-body">
      <BoardMini elements={data.elements} connections={data.connections} width={560} height={240} labels />
    </div>
  );
}

function EmbedView({ node, updateAttributes, selected, deleteNode, editor }: NodeViewProps) {
  const kind = node.attrs.kind as EmbedKind;
  const id = node.attrs.id as string;
  const title = (node.attrs.title as string) || (kind === 'card' ? 'Untitled' : 'Untitled board');
  const wrap = useRef<HTMLDivElement>(null);
  // Keep the stored title current (used by exports and static previews).
  const onTitle = (t: string) => {
    if (editor.isEditable) queueMicrotask(() => updateAttributes({ title: t }));
  };
  return (
    <NodeViewWrapper ref={wrap} className={`embed embed-${kind} ${selected ? 'selected' : ''}`} data-embed={kind} data-id={id} contentEditable={false}>
      <div className="embed-head small" data-drag-handle>
        <span className="embed-kind">{kind === 'card' ? '▤' : '▦'}</span>
        <button className="link embed-title" onMouseDown={(e) => e.preventDefault()} onClick={() => openEmbed(kind, id, wrap.current)} title="Open">
          {title}
        </button>
        {editor.isEditable && (
          <button className="embed-remove" title="Remove the embed (the card stays)" onMouseDown={(e) => e.preventDefault()} onClick={() => deleteNode()}>
            ×
          </button>
        )}
      </div>
      {kind === 'card' ? <CardEmbed id={id} title={title} onTitle={onTitle} /> : <BoardEmbed id={id} title={title} onTitle={onTitle} />}
    </NodeViewWrapper>
  );
}

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    embed: {
      insertEmbed: (attrs: { kind: EmbedKind; id: string; title: string }) => ReturnType;
    };
  }
}

export const Embed = Node.create({
  name: 'embed',
  group: 'block',
  atom: true,
  draggable: true,
  selectable: true,
  addAttributes() {
    return {
      kind: { default: 'card', parseHTML: (el) => el.getAttribute('data-embed') ?? 'card' },
      id: { default: null, parseHTML: (el) => el.getAttribute('data-id') },
      title: { default: '', parseHTML: (el) => el.getAttribute('data-title') ?? '' },
    };
  },
  parseHTML() {
    return [{ tag: 'div[data-embed]' }];
  },
  renderHTML({ node, HTMLAttributes }) {
    // Static rendering (whiteboard cards, previews): a labelled reference.
    const kind = node.attrs.kind === 'whiteboard' ? 'whiteboard' : 'card';
    return [
      'div',
      mergeAttributes(HTMLAttributes, { 'data-embed': kind, 'data-id': node.attrs.id, 'data-title': node.attrs.title, class: 'embed embed-static' }),
      `${kind === 'card' ? '▤' : '▦'} ${node.attrs.title || 'Untitled'}`,
    ];
  },
  renderText({ node }) {
    return node.attrs.title || '';
  },
  addCommands() {
    return {
      insertEmbed:
        (attrs) =>
        ({ tr, state, dispatch }) => {
          // The embed replaces an empty paragraph (or goes after the current block),
          // followed by an empty paragraph with the cursor in it to keep writing.
          const embed = state.schema.nodes[this.name].create(attrs);
          const para = state.schema.nodes.paragraph.create();
          const { $from } = tr.selection;
          let at: number;
          if ($from.depth >= 1 && $from.parent.type.name === 'paragraph' && $from.parent.content.size === 0) {
            at = $from.before();
            tr.replaceWith(at, $from.after(), [embed, para]);
          } else {
            at = $from.depth >= 1 ? $from.after(1) : tr.doc.content.size;
            tr.insert(at, [embed, para]);
          }
          tr.setSelection(TextSelection.create(tr.doc, at + embed.nodeSize + 1));
          if (dispatch) dispatch(tr.scrollIntoView());
          return true;
        },
    };
  },
  addNodeView() {
    return ReactNodeViewRenderer(EmbedView);
  },
});
