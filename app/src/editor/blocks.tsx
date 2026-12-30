// Custom editor blocks: callouts and code blocks with a language picker.
import { Node, mergeAttributes } from '@tiptap/core';
import { NodeViewContent, NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react';
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight';
import { createLowlight, common } from 'lowlight';

// ---- callouts ----

export const CALLOUT_KINDS = [
  { kind: 'info', icon: 'ℹ', label: 'Info' },
  { kind: 'tip', icon: '✦', label: 'Tip' },
  { kind: 'warning', icon: '⚠', label: 'Warning' },
  { kind: 'danger', icon: '✖', label: 'Danger' },
] as const;

function CalloutView({ node, updateAttributes, editor }: NodeViewProps) {
  const i = Math.max(0, CALLOUT_KINDS.findIndex((k) => k.kind === node.attrs.kind));
  const kind = CALLOUT_KINDS[i];
  return (
    <NodeViewWrapper className="callout" data-callout={kind.kind}>
      <button
        className="callout-icon"
        contentEditable={false}
        title={`${kind.label} — click to change`}
        disabled={!editor.isEditable}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => updateAttributes({ kind: CALLOUT_KINDS[(i + 1) % CALLOUT_KINDS.length].kind })}
      >
        {kind.icon}
      </button>
      <NodeViewContent className="callout-content" />
    </NodeViewWrapper>
  );
}

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    callout: {
      /** Wrap the selected blocks in a callout. */
      setCallout: (kind?: string) => ReturnType;
    };
  }
}

/** A highlighted box (info / tip / warning / danger) that can hold any blocks. */
export const Callout = Node.create({
  name: 'callout',
  group: 'block',
  content: 'block+',
  defining: true,
  addAttributes() {
    return {
      kind: {
        default: 'info',
        parseHTML: (el) => el.getAttribute('data-callout') ?? 'info',
        renderHTML: (attrs) => ({ 'data-callout': attrs.kind }),
      },
    };
  },
  parseHTML() {
    return [{ tag: 'div[data-callout]' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { class: 'callout' }), ['div', { class: 'callout-content' }, 0]];
  },
  addCommands() {
    return {
      setCallout:
        (kind = 'info') =>
        ({ commands }) =>
          commands.wrapIn(this.name, { kind }),
    };
  },
  addNodeView() {
    return ReactNodeViewRenderer(CalloutView);
  },
});

// ---- code blocks ----

export const lowlight = createLowlight(common);

/** Languages offered in the picker (all are in lowlight's "common" set). */
export const CODE_LANGUAGES = [
  'plaintext', 'bash', 'c', 'cpp', 'csharp', 'css', 'diff', 'go', 'java', 'javascript', 'json', 'kotlin',
  'markdown', 'php', 'python', 'ruby', 'rust', 'shell', 'sql', 'swift', 'typescript', 'xml', 'yaml',
];

function CodeBlockView({ node, updateAttributes, editor }: NodeViewProps) {
  return (
    <NodeViewWrapper className="code-block">
      <select
        className="code-lang"
        contentEditable={false}
        disabled={!editor.isEditable}
        value={node.attrs.language ?? 'plaintext'}
        onChange={(e) => updateAttributes({ language: e.target.value === 'plaintext' ? null : e.target.value })}
      >
        {CODE_LANGUAGES.map((l) => (
          <option key={l} value={l}>
            {l}
          </option>
        ))}
      </select>
      <pre>
        <NodeViewContent<'code'> as="code" className={node.attrs.language ? `language-${node.attrs.language}` : undefined} />
      </pre>
    </NodeViewWrapper>
  );
}

/** Code block with syntax highlighting (``` + language, or the picker). */
export const CodeBlock = CodeBlockLowlight.extend({
  addNodeView() {
    return ReactNodeViewRenderer(CodeBlockView);
  },
}).configure({ lowlight, defaultLanguage: null });
