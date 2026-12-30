// Document schema shared by the editor and static rendering (whiteboard cards).
// Changing this list changes what stored documents can contain.
import StarterKit from '@tiptap/starter-kit';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import Highlight from '@tiptap/extension-highlight';
import Image from '@tiptap/extension-image';
import { Color, TextStyle } from '@tiptap/extension-text-style';
import { Embed } from './embeds';
import { CardLink } from './cardLink';
import { Callout, CodeBlock } from './blocks';
import { TableKit } from '@tiptap/extension-table';
import { Mathematics } from '@tiptap/extension-mathematics';
import { Details, DetailsContent, DetailsSummary } from '@tiptap/extension-details';
import { generateHTML } from '@tiptap/html';
import { Extension, mergeAttributes, type Extensions, type NodeViewRenderer } from '@tiptap/core';

/** Blocks that can be linked to: they carry a stable "blockId" once someone links to them. */
export const LINKABLE_BLOCKS = ['paragraph', 'heading', 'listItem', 'taskItem', 'blockquote', 'codeBlock', 'callout', 'details', 'table', 'blockMath', 'image'];

const BlockIds = Extension.create({
  name: 'blockIds',
  addGlobalAttributes() {
    return [
      {
        types: LINKABLE_BLOCKS,
        attributes: {
          blockId: {
            default: null,
            keepOnSplit: false, // a new paragraph after Enter is a new block
            parseHTML: (el) => el.getAttribute('data-block-id'),
            renderHTML: (attrs) => (attrs.blockId ? { 'data-block-id': attrs.blockId } : {}),
          },
        },
      },
    ];
  },
});
import type { Node as PMNode } from '@tiptap/pm/model';

export interface SchemaOptions {
  /** Editor only: a formula was clicked (open the formula editor). */
  onMathClick?(node: PMNode, pos: number, kind: 'inline' | 'block'): void;
}

export function schemaExtensions(opts: SchemaOptions = {}): Extensions {
  return [
    StarterKit.configure({
      heading: { levels: [1, 2, 3] },
      link: { openOnClick: true, autolink: true, defaultProtocol: 'https' },
      codeBlock: false, // replaced by the highlighting code block below
    }),
    TaskList,
    TaskItem.configure({ nested: true }),
    Highlight.configure({ multicolor: true }),
    TextStyle,
    Color,
    // Images point at vault files (tesellia-file://f/<id>); remote/base64 images are not stored.
    CaptionedImage.configure({ inline: false, allowBase64: false, resize: { enabled: true, alwaysPreserveAspectRatio: true, minWidth: 60, minHeight: 40 } }),
    Embed,
    CardLink,
    CodeBlock,
    TableKit.configure({ table: { resizable: true } }),
    Mathematics.configure({
      katexOptions: { throwOnError: false },
      inlineOptions: { onClick: (node, pos) => opts.onMathClick?.(node, pos, 'inline') },
      blockOptions: { onClick: (node, pos) => opts.onMathClick?.(node, pos, 'block') },
    }),
    Details.configure({ persist: true, HTMLAttributes: { class: 'details' } }),
    DetailsSummary,
    DetailsContent,
    Callout,
    BlockIds,
  ];
}

/** Images with an optional caption shown underneath (attribute `caption`). */
const CaptionedImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      caption: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-caption') || el.closest('figure')?.querySelector('figcaption')?.textContent || null,
        renderHTML: (attrs) => (attrs.caption ? { 'data-caption': attrs.caption } : {}),
      },
    };
  },
  renderHTML({ node, HTMLAttributes }) {
    const img = ['img', mergeAttributes(this.options.HTMLAttributes, HTMLAttributes)] as const;
    if (!node.attrs.caption) return img as never;
    return ['figure', { class: 'image-figure' }, img, ['figcaption', {}, node.attrs.caption]] as never;
  },
  addNodeView() {
    const base = this.parent?.() as NodeViewRenderer | null | undefined;
    if (!base) return null;
    return (props) => {
      const inner = base(props) as unknown as {
        dom: HTMLElement;
        update?(...a: unknown[]): boolean;
        destroy?(): void;
        selectNode?(): void;
        deselectNode?(): void;
        stopEvent?(e: Event): boolean;
        ignoreMutation?(m: unknown): boolean;
      };
      // Wrap the resizable image so the caption sits under it, outside the resize handles.
      const dom = document.createElement('div');
      dom.className = 'image-with-caption';
      const caption = document.createElement('div');
      caption.className = 'image-caption';
      caption.contentEditable = 'false';
      const show = (n: { attrs: Record<string, unknown> }) => {
        caption.textContent = (n.attrs.caption as string) ?? '';
        caption.hidden = !n.attrs.caption;
      };
      show(props.node);
      dom.append(inner.dom, caption);
      return {
        dom,
        update: (node: never, ...rest: unknown[]) => {
          const ok = inner.update ? inner.update(node, ...rest) : false;
          if (ok) show(node);
          return ok;
        },
        destroy: () => inner.destroy?.(),
        selectNode: () => {
          dom.classList.add('ProseMirror-selectednode');
          inner.selectNode?.();
        },
        deselectNode: () => {
          dom.classList.remove('ProseMirror-selectednode');
          inner.deselectNode?.();
        },
        stopEvent: (e: Event) => (inner.stopEvent ? inner.stopEvent(e) : false),
        ignoreMutation: (m: unknown) => (inner.ignoreMutation ? inner.ignoreMutation(m) : true),
      } as never;
    };
  },
});

let staticExtensions: Extensions | null = null;

/** Render a stored document to HTML (no editor instance). Falls back to escaped plain text. */
export function docToHtml(content: string | null | undefined, plainText?: string | null): string {
  if (content) {
    try {
      staticExtensions ??= schemaExtensions();
      return generateHTML(JSON.parse(content), staticExtensions);
    } catch {
      /* fall through */
    }
  }
  return (plainText ?? '')
    .split('\n')
    .map((line) => `<p>${escapeHtml(line)}</p>`)
    .join('');
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
