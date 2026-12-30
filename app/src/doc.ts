// Card content is stored as a ProseMirror/TipTap-compatible JSON document so the
// M1 rich editor can load M0 cards unchanged. M0 edits it as plain text.

interface TextNode { type: 'text'; text: string }
interface Paragraph { type: 'paragraph'; content?: TextNode[] }
interface Doc { type: 'doc'; content: Paragraph[] }

export function textToDoc(text: string): string {
  const doc: Doc = {
    type: 'doc',
    content: text.split('\n').map((line) =>
      line ? { type: 'paragraph', content: [{ type: 'text', text: line }] } : { type: 'paragraph' },
    ),
  };
  return JSON.stringify(doc);
}

/** Flatten any stored document to plain text (falls back to the raw string). */
export function docToText(content: string): string {
  if (!content) return '';
  try {
    const doc = JSON.parse(content);
    const lines: string[] = [];
    const walk = (node: any): string =>
      node?.type === 'text' ? node.text ?? '' : (node?.content ?? []).map(walk).join('');
    for (const block of doc?.content ?? []) lines.push(walk(block));
    return lines.join('\n');
  } catch {
    return content;
  }
}

export function relativeTime(ms: number): string {
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d ago`;
  return new Date(ms).toLocaleDateString();
}
