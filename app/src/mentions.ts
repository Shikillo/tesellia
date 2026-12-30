// Turn an unlinked mention (a card's title written as plain text) into an @link.
import type { Mention } from './tesellia';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any;

const isWordChar = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);

/** Index of the first whole-word, case-insensitive occurrence of `needle` in `text`. */
function findWord(text: string, needle: string): number {
  const lower = text.toLowerCase();
  const n = needle.toLowerCase();
  for (let i = lower.indexOf(n); i >= 0; i = lower.indexOf(n, i + 1)) {
    if (!isWordChar(text[i - 1]) && !isWordChar(text[i + n.length])) return i;
  }
  return -1;
}

/** Replace the first plain-text occurrence of the title with a card link. Returns false if none. */
function linkInDoc(doc: Json, title: string, link: Json): boolean {
  const walk = (node: Json): boolean => {
    const children: Json[] | undefined = node?.content;
    if (!Array.isArray(children)) return false;
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (child.type === 'text' && !(child.marks ?? []).some((m: Json) => m.type === 'code' || m.type === 'link')) {
        const at = findWord(child.text, title);
        if (at >= 0) {
          const before = child.text.slice(0, at);
          const after = child.text.slice(at + title.length);
          const parts = [...(before ? [{ ...child, text: before }] : []), link, ...(after ? [{ ...child, text: after }] : [])];
          children.splice(i, 1, ...parts);
          return true;
        }
      } else if (child.type !== 'codeBlock' && walk(child)) return true;
    }
    return false;
  };
  return walk(doc);
}

function linkPlain(text: string, title: string): string {
  const at = findWord(text, title);
  return at < 0 ? text : `${text.slice(0, at)}@${title}${text.slice(at + title.length)}`;
}

/** Link `target` from the mentioning card or journal day. */
export async function linkMention(m: Mention, target: { id: string; title: string }): Promise<boolean> {
  const link = { type: 'cardLink', attrs: { id: target.id, title: target.title } };
  if (m.source === 'card') {
    const card = await window.tesellia.cards.get(m.refId);
    if (!card?.content) return false;
    const doc = JSON.parse(card.content);
    if (!linkInDoc(doc, target.title, link)) return false;
    await window.tesellia.cards.update(card.id, { content: JSON.stringify(doc), plainText: linkPlain(card.plainText, target.title) });
    return true;
  }
  const entry = await window.tesellia.journal.get(m.refId);
  if (!entry?.content) return false;
  const doc = JSON.parse(entry.content);
  if (!linkInDoc(doc, target.title, link)) return false;
  await window.tesellia.journal.save(m.refId, JSON.stringify(doc), linkPlain(entry.plainText, target.title));
  window.dispatchEvent(new Event('tesellia:journal-saved'));
  return true;
}
