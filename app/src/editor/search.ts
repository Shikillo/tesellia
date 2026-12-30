// Find & replace inside one editor: highlights matches with decorations.
import { Extension } from '@tiptap/core';
import { Plugin, PluginKey, type EditorState, type Transaction } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { Node as PMNode } from '@tiptap/pm/model';

export interface SearchState {
  query: string;
  caseSensitive: boolean;
  matches: { from: number; to: number }[];
  current: number;
}

export const searchKey = new PluginKey<SearchState>('tesellia-search');

function findMatches(doc: PMNode, query: string, caseSensitive: boolean) {
  const out: { from: number; to: number }[] = [];
  if (!query) return out;
  const q = caseSensitive ? query : query.toLowerCase();
  doc.descendants((node, pos) => {
    if (!node.isText) return;
    const text = caseSensitive ? node.text! : node.text!.toLowerCase();
    for (let i = text.indexOf(q); i >= 0; i = text.indexOf(q, i + Math.max(1, q.length))) {
      out.push({ from: pos + i, to: pos + i + q.length });
    }
  });
  return out;
}

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    search: {
      setSearch: (query: string, caseSensitive?: boolean) => ReturnType;
      /** Move to the next (dir 1) or previous (dir -1) match and scroll to it. */
      gotoMatch: (dir: 1 | -1) => ReturnType;
      replaceCurrent: (replacement: string) => ReturnType;
      replaceAll: (replacement: string) => ReturnType;
    };
  }
}

const meta = (tr: Transaction, s: Partial<SearchState>) => tr.setMeta(searchKey, s);
export const getSearch = (state: EditorState) => searchKey.getState(state);

export const Search = Extension.create({
  name: 'search',
  addCommands() {
    return {
      setSearch:
        (query, caseSensitive = false) =>
        ({ tr, dispatch }) => {
          if (dispatch) dispatch(meta(tr, { query, caseSensitive, current: 0 }));
          return true;
        },
      gotoMatch:
        (dir) =>
        ({ state, tr, dispatch, view }) => {
          const s = getSearch(state);
          if (!s?.matches.length) return false;
          const current = (s.current + dir + s.matches.length) % s.matches.length;
          if (dispatch) {
            dispatch(meta(tr, { current }));
            const dom = view.domAtPos(s.matches[current].from).node as HTMLElement;
            (dom.nodeType === 3 ? dom.parentElement : dom)?.scrollIntoView({ block: 'center' });
          }
          return true;
        },
      replaceCurrent:
        (replacement) =>
        ({ state, tr, dispatch }) => {
          const s = getSearch(state);
          const m = s?.matches[s.current];
          if (!m) return false;
          if (dispatch) dispatch(replacement ? tr.insertText(replacement, m.from, m.to) : tr.delete(m.from, m.to));
          return true;
        },
      replaceAll:
        (replacement) =>
        ({ state, tr, dispatch }) => {
          const s = getSearch(state);
          if (!s?.matches.length) return false;
          if (dispatch) {
            // Back to front, so earlier positions stay valid.
            for (const m of [...s.matches].reverse()) {
              if (replacement) tr.insertText(replacement, m.from, m.to);
              else tr.delete(m.from, m.to);
            }
            dispatch(tr);
          }
          return true;
        },
    };
  },
  addProseMirrorPlugins() {
    return [
      new Plugin<SearchState>({
        key: searchKey,
        state: {
          init: () => ({ query: '', caseSensitive: false, matches: [], current: 0 }),
          apply(tr, prev) {
            const m = tr.getMeta(searchKey) as Partial<SearchState> | undefined;
            if (!m && !tr.docChanged) return prev;
            const next = { ...prev, ...m };
            next.matches = findMatches(tr.doc, next.query, next.caseSensitive);
            next.current = next.matches.length ? Math.min(next.current, next.matches.length - 1) : 0;
            return next;
          },
        },
        props: {
          decorations(state) {
            const s = searchKey.getState(state);
            if (!s?.matches.length) return null;
            return DecorationSet.create(
              state.doc,
              s.matches.map((m, i) => Decoration.inline(m.from, m.to, { class: i === s.current ? 'search-hit current' : 'search-hit' })),
            );
          },
        },
      }),
    ];
  },
});
