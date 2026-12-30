// Links between cards: an inline "@Title" chip (node `cardLink`) and the "@" suggestion menu.
// The core reads cardLink nodes from saved content to maintain backlinks.
import { Extension, Node, mergeAttributes } from '@tiptap/core';
import { ReactRenderer } from '@tiptap/react';
import Suggestion, { type SuggestionKeyDownProps, type SuggestionProps } from '@tiptap/suggestion';
import { PluginKey } from '@tiptap/pm/state';
import { forwardRef, useEffect, useImperativeHandle, useState } from 'react';
import type { CardSummary } from '../tesellia';

export const CardLink = Node.create({
  name: 'cardLink',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      id: { default: null, parseHTML: (el) => el.getAttribute('data-card-link') },
      title: { default: '', parseHTML: (el) => el.getAttribute('data-title') ?? el.textContent?.replace(/^@/, '') ?? '' },
      /** Link to one block of the card (its blockId). */
      blockId: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-link-block'),
        renderHTML: (attrs) => (attrs.blockId ? { 'data-link-block': attrs.blockId } : {}),
      },
    };
  },
  parseHTML() {
    return [{ tag: 'span[data-card-link]' }];
  },
  renderHTML({ node, HTMLAttributes }) {
    return [
      'span',
      mergeAttributes(HTMLAttributes, { 'data-card-link': node.attrs.id, 'data-title': node.attrs.title, class: 'card-link' }),
      `@${node.attrs.title || 'Untitled'}`,
    ];
  },
  renderText({ node }) {
    return `@${node.attrs.title || 'Untitled'}`;
  },
});

type Item = { type: 'card'; card: CardSummary } | { type: 'create'; title: string };

interface MenuHandle {
  onKeyDown(event: KeyboardEvent): boolean;
}

const MentionMenu = forwardRef<MenuHandle, SuggestionProps<Item, Item>>(function MentionMenu(props, ref) {
  const [index, setIndex] = useState(0);
  useEffect(() => setIndex(0), [props.items]);
  useImperativeHandle(ref, () => ({
    onKeyDown(event) {
      const n = props.items.length;
      if (!n) return false;
      if (event.key === 'ArrowDown') return setIndex((i) => (i + 1) % n), true;
      if (event.key === 'ArrowUp') return setIndex((i) => (i - 1 + n) % n), true;
      if (event.key === 'Enter' || event.key === 'Tab') {
        props.command(props.items[index]);
        return true;
      }
      return false;
    },
  }));
  if (!props.items.length) return <div className="slash-menu muted">type to search cards</div>;
  return (
    <div className="slash-menu mention-menu" role="listbox">
      {props.items.map((item, i) => (
        <button
          key={item.type === 'card' ? item.card.id : 'create'}
          role="option"
          aria-selected={i === index}
          className={i === index ? 'active' : ''}
          onMouseEnter={() => setIndex(i)}
          onMouseDown={(e) => {
            e.preventDefault();
            props.command(item);
          }}
        >
          {item.type === 'card' ? (
            <span>@{item.card.title || 'Untitled'}</span>
          ) : (
            <span>
              + Create card “{item.title}”
            </span>
          )}
          {item.type === 'card' && item.card.kind !== 'note' && <span className="muted">{item.card.kind}</span>}
        </button>
      ))}
    </div>
  );
});

interface MentionOptions {
  /** Card being edited (excluded from results). */
  currentCardId?: string;
}

export const CardMention = Extension.create<MentionOptions>({
  name: 'cardMention',
  addOptions() {
    return { currentCardId: undefined };
  },
  addProseMirrorPlugins() {
    const current = this.options.currentCardId;
    return [
      Suggestion<Item, Item>({
        pluginKey: new PluginKey('cardMention'),
        editor: this.editor,
        char: '@',
        allowSpaces: true,
        allow: ({ state, range }) => !state.doc.resolve(range.from).parent.type.spec.code,
        items: async ({ query }) => {
          const q = query.trim();
          const cards = (q ? await window.tesellia.cards.search(q, { limit: 8 }) : await window.tesellia.cards.list({ limit: 8 })).filter(
            (c) => c.id !== current,
          );
          const items: Item[] = cards.map((card) => ({ type: 'card', card }));
          if (q && !cards.some((c) => c.title.toLowerCase() === q.toLowerCase())) items.push({ type: 'create', title: q });
          return items;
        },
        command: ({ editor, range, props: item }) => {
          void (async () => {
            const card = item.type === 'card' ? item.card : await window.tesellia.cards.create({ title: item.title });
            editor
              .chain()
              .focus()
              .insertContentAt(range, [
                { type: 'cardLink', attrs: { id: card.id, title: card.title } },
                { type: 'text', text: ' ' },
              ])
              .run();
          })();
        },
        render: () => {
          let renderer: ReactRenderer<MenuHandle, SuggestionProps<Item, Item>> | null = null;
          let unmount: (() => void) | null = null;
          return {
            onStart: (props) => {
              renderer = new ReactRenderer(MentionMenu, { props, editor: props.editor });
              const el = renderer.element as HTMLElement;
              el.classList.add('slash-popup');
              document.body.appendChild(el);
              unmount = props.mount(el);
            },
            onUpdate: (props) => renderer?.updateProps(props),
            onKeyDown: (props: SuggestionKeyDownProps) => {
              if (props.event.key === 'Escape') return false;
              return renderer?.ref?.onKeyDown(props.event) ?? false;
            },
            onExit: () => {
              unmount?.();
              renderer?.element.remove();
              renderer?.destroy();
              renderer = null;
            },
          };
        },
      }),
    ];
  },
});
