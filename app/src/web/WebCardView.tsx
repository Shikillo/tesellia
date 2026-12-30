// A web card: the page (live, or its archived copy) next to your notes.
import { useEffect, useRef, useState, type ComponentProps } from 'react';
import type { Card, Highlight } from '../tesellia';
import { HIGHLIGHT_COLORS, HIGHLIGHT_DRAG_TYPE, makeCardFromHighlight } from '../pdf/highlightCard';
import { useHighlighter } from '../pdf/highlighter';
import { PAGE_HOOKS_JS, READER_JS, SELECTION_JS, applyHighlightsJs, scrollToHighlightJs } from './pageScripts';

interface Article {
  title: string;
  byline: string;
  site: string;
  url: string;
  html: string;
  words: number;
}

/** Keep only simple, safe markup from an extracted article (no scripts, styles or remote images). */
function sanitizeArticle(html: string): string {
  const doc = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html');
  const keep = new Set(['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'LI', 'BLOCKQUOTE', 'PRE', 'CODE', 'EM', 'STRONG', 'B', 'I', 'A', 'BR', 'HR', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TD', 'TH', 'FIGURE', 'FIGCAPTION', 'SUP', 'SUB', 'DL', 'DT', 'DD']);
  const walk = (el: Element) => {
    for (const child of [...el.children]) {
      if (child.tagName === 'IMG') {
        // Remote images can't load in the app; keep their description.
        const alt = child.getAttribute('alt');
        if (alt) child.replaceWith(doc.createTextNode(`[image: ${alt}]`));
        else child.remove();
        continue;
      }
      if (!keep.has(child.tagName)) {
        walk(child);
        child.replaceWith(...child.childNodes);
        continue;
      }
      for (const a of [...child.attributes]) if (!(child.tagName === 'A' && a.name === 'href' && /^https?:/i.test(a.value))) child.removeAttribute(a.name);
      walk(child);
    }
  };
  const root = doc.body.firstElementChild!;
  walk(root);
  return root.innerHTML;
}
import { CardEditor } from '../CardEditor';
import { WebView, type WebState, type WebViewHandle } from './WebView';
import { attachScreenshot, parseWebMeta } from './webCards';
import type { Editor } from '@tiptap/react';
import { insertTimestampLink, timestampClick, youtubeEmbedUrl, youtubeId } from '../media/timestamps';

const VIDEO_TIME_JS = `(() => { const v = document.querySelector('video'); return v ? v.currentTime : null; })()`;
const seekJs = (t: number) => `(() => { const v = document.querySelector('video'); if (!v) return false; v.currentTime = ${t}; const p = v.play && v.play(); if (p && p.catch) p.catch(() => {}); return true; })()`;

type Props = ComponentProps<typeof CardEditor>;

export function WebCardView(editorProps: Props) {
  const [card, setCard] = useState<Card | null>(null);
  const [mode, setMode] = useState<'live' | 'archived' | 'video'>('live');
  const [archiveUrl, setArchiveUrl] = useState<string | null>(null);
  const [state, setState] = useState<WebState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notesOpen, setNotesOpen] = useState(true);
  const view = useRef<WebViewHandle>(null);
  const [hasVideo, setHasVideo] = useState(false);
  const [highlights, setHighlights] = useState<Highlight[]>([]);
  const [hlOpen, setHlOpen] = useState(false);
  const [activeHl, setActiveHl] = useState<string | null>(null);
  const [selection, setSelection] = useState<string | null>(null);
  const [penColor, setPenColor] = useHighlighter();
  const [found, setFound] = useState<Set<string>>(new Set());
  const [reader, setReader] = useState<Article | null>(null);
  const [readerOn, setReaderOn] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const editor = useRef<Editor | null>(null);
  const ytId = card?.url ? youtubeId(card.url) : null;
  // YouTube cards open on the bare player.
  const ytSet = useRef(false);
  useEffect(() => {
    if (ytId && !ytSet.current) {
      ytSet.current = true;
      setMode('video');
    }
  }, [ytId]);

  // Pages with a <video> (YouTube, course sites…) get timestamps like media cards.
  useEffect(() => {
    if (mode === 'archived' || state?.loading !== false) return;
    let live = true;
    const check = async () => {
      const t = await view.current?.run(VIDEO_TIME_JS);
      if (live) setHasVideo(typeof t === 'number');
    };
    void check();
    const timer = setInterval(check, 3000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [mode, state?.loading, state?.url]);

  // Remember where the video was (YouTube cards reopen there).
  const lastPos = useRef(0);
  useEffect(() => {
    if (!hasVideo || !card) return;
    const save = async () => {
      const t = await view.current?.run(VIDEO_TIME_JS);
      if (typeof t === 'number' && Math.abs(t - lastPos.current) >= 1) {
        lastPos.current = t;
        window.tesellia.cards.setMediaPosition(card.id, t).catch(() => {});
      }
    };
    const timer = setInterval(save, 5000);
    return () => {
      clearInterval(timer);
      void save();
    };
  }, [hasVideo, card]);

  // ---- highlights ----
  const loadHighlights = async () => {
    const list = await window.tesellia.highlights.list(editorProps.id).catch(() => [] as Highlight[]);
    setHighlights(list);
    return list;
  };
  useEffect(() => {
    void loadHighlights();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editorProps.id]);
  const markPage = async (list = highlights) => {
    await view.current?.run(PAGE_HOOKS_JS);
    const ids = await view.current?.run(applyHighlightsJs(list));
    if (Array.isArray(ids)) setFound(new Set(ids as string[]));
  };
  // Mark highlights whenever a page (live or archived) finishes loading.
  useEffect(() => {
    if (state?.loading !== false || mode === 'video') return;
    setSelection(null);
    void markPage();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state?.loading, state?.url, mode, highlights.length]);

  async function highlightSelection(color: string, alsoCard = false, fromPen = false) {
    const sel = (await view.current?.run(SELECTION_JS)) as { text: string; prefix: string; suffix: string } | null;
    setSelection(null);
    if (!sel || !card) return setNotice('Select some text on the page first.');
    try {
      const h = await window.tesellia.highlights.add(card.id, { kind: 'web', page: 0, rects: [], text: sel.text, color, data: JSON.stringify({ prefix: sel.prefix, suffix: sel.suffix }) });
      const list = await loadHighlights();
      await markPage(list);
      if (!fromPen) setActiveHl(h.id);
      else await view.current?.run('getSelection().removeAllRanges()');
      if (alsoCard) {
        await makeCardFromHighlight(h, card);
        await loadHighlights();
        setNotice('Made a card from the highlight.');
        window.dispatchEvent(new Event('tesellia:card-created'));
      }
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function removeHighlight(id: string) {
    await window.tesellia.highlights.delete(id);
    const list = await loadHighlights();
    await markPage(list);
  }

  async function cardFromHighlight(h: Highlight) {
    if (!card) return;
    await makeCardFromHighlight(h, card);
    await loadHighlights();
    setNotice('Made a card from the highlight.');
    window.dispatchEvent(new Event('tesellia:card-created'));
  }

  function onPageMessage(kind: string, payload: string) {
    if (kind === 'sel') {
      try {
        const text = (JSON.parse(payload) as { text: string }).text || null;
        // highlighter on: the selection is highlighted right away, no colour bar
        if (text && penColor && !readerOn) void highlightSelection(penColor, false, true);
        else setSelection(text);
      } catch {
        setSelection(null);
      }
    } else if (kind === 'hl') {
      setActiveHl(payload);
      setHlOpen(true);
    }
  }

  // ---- reader view ----
  async function openReader() {
    const a = (await view.current?.run(READER_JS)) as Article | null;
    if (!a || !a.html) return setNotice('No article found on this page.');
    // The article's own first heading usually repeats the title shown above it.
    const doc = new DOMParser().parseFromString(`<div>${sanitizeArticle(a.html)}</div>`, 'text/html');
    const first = doc.body.firstElementChild?.firstElementChild;
    if (first && /^H[12]$/.test(first.tagName) && first.textContent?.trim() === a.title.trim()) first.remove();
    setReader({ ...a, html: doc.body.firstElementChild?.innerHTML ?? '' });
    setReaderOn(true);
  }

  async function saveArticle() {
    if (!reader) return;
    const [{ generateJSON }, { schemaExtensions }] = await Promise.all([import('@tiptap/html'), import('../editor/extensions')]);
    const body = generateJSON(reader.html, schemaExtensions());
    const doc = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: `Source: ${reader.site || reader.url}`, marks: [{ type: 'link', attrs: { href: reader.url } }] }] },
        ...(body.content ?? []),
      ],
    };
    const text = new DOMParser().parseFromString(reader.html, 'text/html').body.textContent ?? '';
    const created = await window.tesellia.cards.create({ title: reader.title || card?.title || 'Article', content: JSON.stringify(doc), plainText: text.replace(/\s+\n/g, '\n').trim() });
    setNotice(`Saved “${created.title}” as a card.`);
    window.dispatchEvent(new Event('tesellia:card-created'));
  }

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(t);
  }, [notice]);

  async function addTimestamp() {
    const t = await view.current?.run(VIDEO_TIME_JS);
    if (typeof t === 'number' && editor.current) insertTimestampLink(editor.current, t);
  }

  useEffect(() => {
    window.tesellia.cards.get(editorProps.id).then(setCard, () => {});
  }, [editorProps.id]);

  const meta = parseWebMeta(card?.webMeta);
  useEffect(() => {
    if (!meta.archiveFileId) return setArchiveUrl(null);
    window.tesellia.web.archiveUrl(meta.archiveFileId).then(setArchiveUrl, () => setArchiveUrl(null));
  }, [meta.archiveFileId]);

  // Give the card a board preview the first time its live page finishes loading.
  const shotTried = useRef(false);
  useEffect(() => {
    if (shotTried.current || mode !== 'live' || state?.loading !== false || state.error || !card || meta.screenshotFileId) return;
    shotTried.current = true;
    void updatePreview();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state?.loading, state?.error, mode, card?.id]);

  async function updatePreview() {
    const id = view.current?.guestId();
    if (!id || !card) return;
    try {
      const updated = await attachScreenshot(card.id, await window.tesellia.web.capture(id));
      if (updated) setCard(updated);
      editorProps.onSaved();
    } catch {
      /* best-effort */
    }
  }

  if (!card?.url) return null;
  const shownUrl = mode === 'archived' && archiveUrl ? archiveUrl : mode === 'video' && ytId ? youtubeEmbedUrl(ytId, card.mediaPosition ?? 0) : card.url;

  async function archive() {
    const id = view.current?.guestId();
    if (!id || !card) return;
    setBusy(true);
    setError(null);
    try {
      const file = await window.tesellia.web.archive(id, card.title);
      const updated = await window.tesellia.cards.update(card.id, {
        webMeta: JSON.stringify({ ...parseWebMeta(card.webMeta), archiveFileId: file.id, archivedAt: Date.now() }),
      });
      setCard(updated);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={`media-card media-pdf web-card-view ${notesOpen ? '' : 'notes-closed'}`}>
      <div className="media-main web-card-main">
        <div className="web-toolbar">
          <button className="btn btn-ghost btn-small" title="Back" disabled={!state?.canGoBack} onClick={() => view.current?.back()}>
            ‹
          </button>
          <button className="btn btn-ghost btn-small" title="Reload" onClick={() => view.current?.reload()}>
            ⟳
          </button>
          <span className="web-url small" title={state?.url ?? card.url}>
            {mode === 'archived' ? `archived ${meta.archivedAt ? new Date(meta.archivedAt).toLocaleDateString() : ''}` : (state?.url ?? card.url)}
          </span>
          {(archiveUrl || ytId) && (
            <span className="view-toggle">
              {ytId && (
                <button className={mode === 'video' ? 'active' : ''} onClick={() => setMode('video')} title="Just the video player">
                  Video
                </button>
              )}
              <button className={mode === 'live' ? 'active' : ''} onClick={() => setMode('live')}>
                {ytId ? 'Page' : 'Live'}
              </button>
              {archiveUrl && (
                <button className={mode === 'archived' ? 'active' : ''} onClick={() => setMode('archived')}>
                  Archived
                </button>
              )}
            </span>
          )}
          {hasVideo && mode !== 'archived' && (
            <button className="btn btn-default btn-small web-timestamp" title="Insert the video's current time into the notes" onClick={addTimestamp}>
              + Timestamp
            </button>
          )}
          {mode === 'live' && (
            <button className="btn btn-default btn-small" disabled={busy || state?.loading !== false} title="Save a complete copy of this page in the vault" onClick={archive}>
              {busy ? 'Archiving…' : meta.archiveFileId ? 'Re-archive' : 'Archive page'}
            </button>
          )}
          {mode === 'live' && (
            <button className="btn btn-ghost btn-small" title="Use the current view as the card's preview on whiteboards" disabled={state?.loading !== false} onClick={updatePreview}>
              ⧉ Preview
            </button>
          )}
          {mode !== 'video' && (
            <button
              className={`btn btn-ghost btn-small web-reader ${readerOn ? 'active' : ''}`}
              title="Reader view: just the article"
              disabled={state?.loading !== false && !readerOn}
              onClick={() => (readerOn ? setReaderOn(false) : void openReader())}
            >
              Reader
            </button>
          )}
          {mode !== 'video' && (
            <span className="pdf-highlighter" title="Highlighter: pick a colour and every text you select is highlighted with it; pick it again to turn it off">
              {HIGHLIGHT_COLORS.map((c) => (
                <button key={c} className={`swatch ${c === penColor ? 'current' : ''}`} style={{ background: c }} aria-pressed={c === penColor} data-highlighter={c} onClick={() => setPenColor(c === penColor ? null : c)} />
              ))}
            </span>
          )}
          <button className={`btn btn-ghost btn-small web-hl-toggle ${hlOpen ? 'active' : ''}`} title="Highlights on this page" onClick={() => setHlOpen((o) => !o)}>
            Highlights ({highlights.length})
          </button>
          <button className="btn btn-ghost btn-small" title="Open in your system browser" onClick={() => void window.tesellia.web.openExternal(card.url!)}>
            ↗
          </button>
        </div>
        {selection && !readerOn && (
          <div className="web-selection-bar small">
            <span className="muted web-selection-text">“{selection.length > 60 ? selection.slice(0, 57) + '…' : selection}”</span>
            {HIGHLIGHT_COLORS.map((c) => (
              <button key={c} className="swatch" style={{ background: c }} title="Highlight" onClick={() => highlightSelection(c)} />
            ))}
            <button className="btn btn-ghost btn-small" title="Highlight and make a card" onClick={() => highlightSelection(HIGHLIGHT_COLORS[0], true)}>
              + Card
            </button>
          </div>
        )}
        {notice && <div className="terminal-alert terminal-alert-primary small">{notice}</div>}
        {error && <div className="terminal-alert terminal-alert-error small">{error}</div>}
        {state?.error && mode === 'live' && (
          <div className="terminal-alert terminal-alert-error small">
            {state.error}
            {archiveUrl && ' — the archived copy is still available.'}
          </div>
        )}
        <div className="web-body">
          <div className="web-page" style={readerOn ? { display: 'none' } : undefined}>
            <WebView key={shownUrl} ref={view} url={shownUrl} onState={setState} onPageMessage={onPageMessage} />
          </div>
          {readerOn && reader && (
            <article className="reader-view">
              <div className="reader-actions small">
                <span className="muted">
                  {reader.site} · {reader.words} words
                </span>
                <button className="btn btn-default btn-small" onClick={saveArticle} title="Save the article's text as a card">
                  Save as card
                </button>
              </div>
              <h1>{reader.title}</h1>
              {reader.byline && <p className="muted">{reader.byline}</p>}
              <div className="reader-content" dangerouslySetInnerHTML={{ __html: reader.html }} />
            </article>
          )}
          {hlOpen && (
            <aside className="pdf-sidebar web-hl-sidebar">
              {highlights.length === 0 && <p className="muted small">Select text on the page, then pick a colour to highlight it.</p>}
              <ul>
                {highlights.map((h) => (
                  <li
                    key={h.id}
                    className={h.id === activeHl ? 'active' : ''}
                    style={{ borderLeftColor: h.color }}
                    draggable
                    title="Click to show on the page · drag onto a whiteboard"
                    onDragStart={(e) => {
                      e.dataTransfer.setData(HIGHLIGHT_DRAG_TYPE, JSON.stringify({ id: h.id, cardId: card.id }));
                      e.dataTransfer.effectAllowed = 'copy';
                    }}
                    onClick={() => {
                      setActiveHl(h.id);
                      setReaderOn(false);
                      void view.current?.run(scrollToHighlightJs(h.id));
                    }}
                  >
                    <span className="pdf-hl-text">{h.text}</span>
                    <span className="small t-row web-hl-actions">
                      {!found.has(h.id) && state?.loading === false && <span className="muted" title="Not found on the current page">not on page</span>}
                      {h.derivedCardId ? (
                        <span className="muted">card ✓</span>
                      ) : (
                        <button className="link" onClick={(e) => (e.stopPropagation(), void cardFromHighlight(h))}>
                          Make card
                        </button>
                      )}
                      <button className="link" onClick={(e) => (e.stopPropagation(), void removeHighlight(h.id))}>
                        Delete
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
            </aside>
          )}
        </div>
      </div>
      <button className="btn btn-ghost btn-small notes-toggle" onClick={() => setNotesOpen((o) => !o)} title="Show/hide notes">
        {notesOpen ? 'Notes ›' : '‹ Notes'}
      </button>
      {notesOpen && (
        <div
          className="media-notes"
          onClickCapture={(e) => {
            const t = timestampClick(e);
            if (t !== null) void view.current?.run(seekJs(t));
          }}
        >
          <CardEditor {...editorProps} notesPlaceholder={hasVideo ? 'Notes… use “+ Timestamp” to link moments' : 'Notes about this page…'} onEditor={(ed) => (editor.current = ed)} />
        </div>
      )}
    </div>
  );
}
