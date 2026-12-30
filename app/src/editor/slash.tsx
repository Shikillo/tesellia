// "/" command menu: type "/" at the start of a word to insert blocks.
import { Extension, type Editor, type Range } from '@tiptap/core';
import { ReactRenderer } from '@tiptap/react';
import Suggestion, { type SuggestionKeyDownProps, type SuggestionProps } from '@tiptap/suggestion';
import { forwardRef, useEffect, useImperativeHandle, useState } from 'react';
import { fileUrl } from '../files';

interface SlashItem {
  title: string;
  hint: string;
  keywords: string;
  run(editor: Editor, range: Range): void;
}

const ITEMS: SlashItem[] = [
  { title: 'Text', hint: '', keywords: 'paragraph plain', run: (e, r) => e.chain().focus().deleteRange(r).setParagraph().run() },
  { title: 'Heading 1', hint: '#', keywords: 'h1 title', run: (e, r) => e.chain().focus().deleteRange(r).setHeading({ level: 1 }).run() },
  { title: 'Heading 2', hint: '##', keywords: 'h2 subtitle', run: (e, r) => e.chain().focus().deleteRange(r).setHeading({ level: 2 }).run() },
  { title: 'Heading 3', hint: '###', keywords: 'h3', run: (e, r) => e.chain().focus().deleteRange(r).setHeading({ level: 3 }).run() },
  { title: 'Bullet list', hint: '-', keywords: 'ul unordered', run: (e, r) => e.chain().focus().deleteRange(r).toggleBulletList().run() },
  { title: 'Numbered list', hint: '1.', keywords: 'ol ordered', run: (e, r) => e.chain().focus().deleteRange(r).toggleOrderedList().run() },
  { title: 'To-do list', hint: '[ ]', keywords: 'task checkbox todo', run: (e, r) => e.chain().focus().deleteRange(r).toggleTaskList().run() },
  { title: 'Quote', hint: '>', keywords: 'blockquote', run: (e, r) => e.chain().focus().deleteRange(r).toggleBlockquote().run() },
  { title: 'Code block', hint: '```', keywords: 'pre snippet', run: (e, r) => e.chain().focus().deleteRange(r).toggleCodeBlock().run() },
  { title: 'Divider', hint: '---', keywords: 'hr rule separator', run: (e, r) => e.chain().focus().deleteRange(r).setHorizontalRule().run() },
  {
    title: 'Table',
    hint: '3×3',
    keywords: 'grid columns rows',
    run: (e, r) => e.chain().focus().deleteRange(r).insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
  },
  { title: 'Toggle', hint: '▸', keywords: 'collapsible details fold', run: (e, r) => e.chain().focus().deleteRange(r).setDetails().run() },
  { title: 'Callout', hint: 'ℹ', keywords: 'note info tip warning box', run: (e, r) => e.chain().focus().deleteRange(r).setCallout('info').run() },
  {
    title: 'Formula',
    hint: '$$$',
    keywords: 'math latex equation katex block',
    run: (e, r) => {
      e.chain().focus().deleteRange(r).insertBlockMath({ latex: 'x' }).run();
      askMath(e, 'block');
    },
  },
  {
    title: 'Inline formula',
    hint: '$$',
    keywords: 'math latex equation katex',
    run: (e, r) => {
      e.chain().focus().deleteRange(r).insertInlineMath({ latex: 'x' }).run();
      askMath(e, 'inline');
    },
  },
  {
    title: 'Template',
    hint: '#template',
    keywords: 'template snippet boilerplate',
    run: (e, r) => {
      e.chain().focus().deleteRange(r).run();
      window.dispatchEvent(new CustomEvent('tesellia:embed-pick', { detail: { editor: e, kind: 'template' } }));
    },
  },
  {
    title: 'Embed card',
    hint: '▤',
    keywords: 'card transclude include note embed',
    run: (e, r) => {
      e.chain().focus().deleteRange(r).run();
      window.dispatchEvent(new CustomEvent('tesellia:embed-pick', { detail: { editor: e, kind: 'card' } }));
    },
  },
  {
    title: 'Embed whiteboard',
    hint: '▦',
    keywords: 'board canvas map embed',
    run: (e, r) => {
      e.chain().focus().deleteRange(r).run();
      window.dispatchEvent(new CustomEvent('tesellia:embed-pick', { detail: { editor: e, kind: 'whiteboard' } }));
    },
  },
  {
    title: 'Image',
    hint: 'file',
    keywords: 'picture photo upload',
    run: (e, r) => {
      e.chain().focus().deleteRange(r).run();
      void (async () => {
        for (const path of await window.tesellia.files.choose('images')) {
          const info = await window.tesellia.files.import(path);
          e.chain().focus().insertContent({ type: 'image', attrs: { src: fileUrl(info.id), alt: info.name } }).run();
        }
      })();
    },
  },
];

/** Open the formula editor on the formula just inserted before the cursor. */
function askMath(editor: Editor, kind: 'inline' | 'block') {
  const type = kind === 'inline' ? 'inlineMath' : 'blockMath';
  let found: { pos: number; latex: string } | null = null;
  const { from } = editor.state.selection;
  editor.state.doc.nodesBetween(Math.max(0, from - 3), Math.min(editor.state.doc.content.size, from + 1), (node, pos) => {
    if (node.type.name === type) found = { pos, latex: node.attrs.latex ?? '' };
  });
  if (!found) {
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === type && !found && pos <= from) found = { pos, latex: node.attrs.latex ?? '' };
    });
  }
  const f = found as { pos: number; latex: string } | null;
  if (f) window.dispatchEvent(new CustomEvent('tesellia:edit-math', { detail: { editor, pos: f.pos, latex: f.latex, kind } }));
}

function filterItems(query: string): SlashItem[] {
  const q = query.toLowerCase().trim();
  if (!q) return ITEMS;
  // Match the start of any word in the title or keywords ("to" → "To-do", not "separator").
  return ITEMS.filter((i) =>
    `${i.title} ${i.keywords}`.toLowerCase().split(/[\s-]+/).some((w) => w.startsWith(q)) ||
    i.title.toLowerCase().startsWith(q),
  );
}

interface MenuHandle {
  onKeyDown(event: KeyboardEvent): boolean;
}

const SlashMenu = forwardRef<MenuHandle, SuggestionProps<SlashItem, SlashItem>>(function SlashMenu(props, ref) {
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

  if (!props.items.length) return <div className="slash-menu muted">no matching blocks</div>;
  return (
    <div className="slash-menu" role="listbox">
      {props.items.map((item, i) => (
        <button
          key={item.title}
          role="option"
          aria-selected={i === index}
          className={i === index ? 'active' : ''}
          onMouseEnter={() => setIndex(i)}
          onMouseDown={(e) => {
            e.preventDefault();
            props.command(item);
          }}
        >
          <span>{item.title}</span>
          <span className="muted">{item.hint}</span>
        </button>
      ))}
    </div>
  );
});

export const SlashCommand = Extension.create({
  name: 'slashCommand',
  addProseMirrorPlugins() {
    return [
      Suggestion<SlashItem, SlashItem>({
        editor: this.editor,
        char: '/',
        allow: ({ state, range }) => !state.doc.resolve(range.from).parent.type.spec.code,
        items: ({ query }) => filterItems(query),
        command: ({ editor, range, props }) => props.run(editor, range),
        render: () => {
          let renderer: ReactRenderer<MenuHandle, SuggestionProps<SlashItem, SlashItem>> | null = null;
          let unmount: (() => void) | null = null;
          return {
            onStart: (props) => {
              renderer = new ReactRenderer(SlashMenu, { props, editor: props.editor });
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
