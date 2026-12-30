// PDF reader with text selection and highlights.
//
// Pages are rendered lazily (only near the viewport) and freed when far away.
// Highlights are stored as page-relative rectangles, so they line up at any zoom.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { Card, Highlight, InkData } from '../tesellia';
import { openPdf, pdfjs, type PDFDocumentProxy } from './pdfjs';
import { useHighlighter } from './highlighter';
import { HIGHLIGHT_COLORS, HIGHLIGHT_DRAG_TYPE, annotationLabel, makeCardFromHighlight } from './highlightCard';
import { PdfTextIndex, loadOutline, type FindHit, type OutlineNode } from './pdfFind';

const PAGE_GAP = 12;
/** Ink stroke width in PDF points (scales with the page). */
const INK_WIDTH = 2;
/** Strokes drawn within this pause are grouped into one drawing. */
const INK_GROUP_MS = 2000;

export type Tool = 'text' | 'area' | 'ink';

interface InkDraft {
  page: number;
  strokes: number[][][];
}
const MIN_SCALE = 0.4;
const MAX_SCALE = 4;

interface Props {
  card: Card;
  /** A card was made from a highlight (e.g. the board places it next to the PDF). */
  onCardCreated?(cardId: string): void;
}

interface Size {
  w: number;
  h: number;
}

interface SelectionPart {
  page: number;
  rects: number[][];
  text: string;
}

interface SelectionUi {
  parts: SelectionPart[];
  x: number;
  y: number;
}

export function PdfReader({ card, onCardCreated }: Props) {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [sizes, setSizes] = useState<Size[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState<number | 'fit'>('fit');
  const [containerW, setContainerW] = useState(0);
  const [highlights, setHighlights] = useState<Highlight[]>([]);
  const [selection, setSelection] = useState<SelectionUi | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const [sidebar, setSidebar] = useState<null | 'highlights' | 'contents'>(null);
  const [outline, setOutline] = useState<OutlineNode[] | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [findHits, setFindHits] = useState<FindHit[]>([]);
  const [findIndex, setFindIndex] = useState(0);
  const [finding, setFinding] = useState(false);
  const textIndex = useRef<PdfTextIndex | null>(null);
  const findInput = useRef<HTMLInputElement>(null);
  const [page, setPage] = useState(1);
  const [tool, setTool] = useState<Tool>('text');
  const [drawColor, setDrawColor] = useState(HIGHLIGHT_COLORS[3]);
  // Highlighter: with a colour chosen, selecting text highlights it at once (no colour bar each time).
  const [penColor, setPenColor] = useHighlighter();
  const [inkDraft, setInkDraft] = useState<InkDraft | null>(null);
  const inkTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inkDraftRef = useRef<InkDraft | null>(null);
  inkDraftRef.current = inkDraft;
  const scrollRef = useRef<HTMLDivElement>(null);
  const restored = useRef(false);
  const pageRef = useRef(1);

  // ---- loading ----
  useEffect(() => {
    if (!card.fileId) return;
    let cancelled = false;
    let loaded: PDFDocumentProxy | null = null;
    restored.current = false;
    (async () => {
      try {
        const d = await openPdf(card.fileId!);
        loaded = d;
        if (cancelled) return void d.loadingTask.destroy();
        const s: Size[] = [];
        for (let i = 1; i <= d.numPages; i++) {
          const vp = (await d.getPage(i)).getViewport({ scale: 1 });
          s.push({ w: vp.width, h: vp.height });
        }
        if (cancelled) return;
        setDoc(d);
        setSizes(s);
        textIndex.current = new PdfTextIndex(d);
        loadOutline(d).then((o) => !cancelled && setOutline(o), () => setOutline([]));
      } catch (e) {
        if (!cancelled) setError((e as Error).message);
      }
    })();
    window.tesellia.highlights.list(card.id).then(setHighlights, () => {});
    return () => {
      cancelled = true;
      loaded?.loadingTask.destroy();
    };
  }, [card.id, card.fileId]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setContainerW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const maxW = useMemo(() => Math.max(1, ...sizes.map((s) => s.w)), [sizes]);
  const scale = zoom === 'fit' ? Math.max(MIN_SCALE, Math.min(MAX_SCALE, (containerW - 40) / maxW)) : zoom;

  // Explicit navigation sets the current page even when the scroll can't move far
  // enough to change it (short documents that fit on screen).
  const suppressScroll = useRef(0);
  const scrollToPage = useCallback((n: number, smooth = false) => {
    const el = scrollRef.current?.querySelector<HTMLElement>(`[data-page="${n}"]`);
    if (!el || !scrollRef.current) return;
    suppressScroll.current = Date.now() + (smooth ? 800 : 150);
    scrollRef.current.scrollTo({ top: el.offsetTop - PAGE_GAP, behavior: smooth ? 'smooth' : 'auto' });
    pageRef.current = n;
    setPage(n);
  }, []);

  // Restore the last page once the layout exists.
  useEffect(() => {
    if (restored.current || !sizes.length || !containerW) return;
    restored.current = true;
    const target = Math.min(Math.max(1, Math.round(card.mediaPosition ?? 1)), sizes.length);
    requestAnimationFrame(() => scrollToPage(target));
  }, [sizes, containerW, card.mediaPosition, scrollToPage]);

  // Keep the current page in view when zooming.
  useLayoutEffect(() => {
    if (restored.current) scrollToPage(pageRef.current);
  }, [scale, scrollToPage]);

  // Track the current page and remember it (debounced).
  useEffect(() => {
    const t = setTimeout(() => window.tesellia.cards.setMediaPosition(card.id, page).catch(() => {}), 800);
    return () => clearTimeout(t);
  }, [card.id, page]);

  function onScroll() {
    const el = scrollRef.current;
    if (!el || Date.now() < suppressScroll.current) return;
    const probe = el.scrollTop + el.clientHeight / 3;
    let n = 1;
    for (const p of el.querySelectorAll<HTMLElement>('.pdf-page')) {
      if (p.offsetTop <= probe) n = Number(p.dataset.page);
      else break;
    }
    if (n !== pageRef.current) {
      pageRef.current = n;
      setPage(n);
    }
  }

  // ---- area & ink ----
  const refreshHighlights = useCallback(async () => setHighlights(await window.tesellia.highlights.list(card.id)), [card.id]);

  async function addAnnotation(input: Parameters<typeof window.tesellia.highlights.add>[1]) {
    try {
      const h = await window.tesellia.highlights.add(card.id, input);
      await refreshHighlights();
      return h;
    } catch (e) {
      setError((e as Error).message);
      return null;
    }
  }

  const commitInk = useCallback(async () => {
    if (inkTimer.current) clearTimeout(inkTimer.current);
    inkTimer.current = null;
    const draft = inkDraftRef.current;
    if (!draft || !draft.strokes.length) return;
    inkDraftRef.current = null;
    setInkDraft(null);
    const xs = draft.strokes.flat().map((p) => p[0]);
    const ys = draft.strokes.flat().map((p) => p[1]);
    const x = Math.min(...xs), y = Math.min(...ys);
    const data: InkData = { width: INK_WIDTH, strokes: draft.strokes };
    try {
      await window.tesellia.highlights.add(card.id, {
        kind: 'ink',
        page: draft.page,
        rects: [[x, y, Math.max(...xs) - x, Math.max(...ys) - y]],
        text: '',
        color: drawColor,
        data: JSON.stringify(data),
      });
      await refreshHighlights();
    } catch (e) {
      setError((e as Error).message);
    }
  }, [card.id, drawColor, refreshHighlights]);

  // Save a pending drawing when switching tools or leaving.
  useEffect(() => {
    if (tool !== 'ink') void commitInk();
  }, [tool, commitInk]);
  // Switching tools closes popovers so they don't cover the page being drawn on.
  useEffect(() => {
    setActive(null);
    setSelection(null);
  }, [tool]);
  useEffect(() => () => void commitInk(), [commitInk]);

  function onStroke(pageNumber: number, stroke: number[][]) {
    const draft = inkDraftRef.current;
    if (draft && draft.page !== pageNumber) void commitInk();
    const base = inkDraftRef.current?.page === pageNumber ? inkDraftRef.current.strokes : [];
    const next = { page: pageNumber, strokes: [...base, stroke] };
    inkDraftRef.current = next;
    setInkDraft(next);
    if (inkTimer.current) clearTimeout(inkTimer.current);
    inkTimer.current = setTimeout(() => void commitInk(), INK_GROUP_MS);
  }

  async function onArea(pageNumber: number, rect: number[], text: string) {
    const h = await addAnnotation({ kind: 'area', page: pageNumber, rects: [rect], text, color: drawColor });
    if (h) setActive(h.id);
  }

  // ---- selection → highlight ----
  function onMouseUp(e: React.MouseEvent) {
    if ((e.target as HTMLElement).closest('.pdf-popover, .pdf-selection-bar')) return;
    if (tool !== 'text') return;
    const root = scrollRef.current!;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) {
      setSelection(null);
      setActive(hitHighlight(e.clientX, e.clientY));
      return;
    }
    const range = sel.getRangeAt(0);
    if (!root.contains(range.commonAncestorContainer)) return;
    const parts: SelectionPart[] = [];
    for (const pageEl of root.querySelectorAll<HTMLElement>('.pdf-page')) {
      if (!range.intersectsNode(pageEl)) continue;
      const pr = pageEl.getBoundingClientRect();
      const rects = mergeRects(
        [...range.getClientRects()]
          .filter((r) => r.width > 1 && r.height > 1 && r.bottom > pr.top && r.top < pr.bottom && r.right > pr.left && r.left < pr.right)
          .map((r) => {
            const x1 = Math.max(r.left, pr.left), y1 = Math.max(r.top, pr.top);
            const x2 = Math.min(r.right, pr.right), y2 = Math.min(r.bottom, pr.bottom);
            return [(x1 - pr.left) / pr.width, (y1 - pr.top) / pr.height, (x2 - x1) / pr.width, (y2 - y1) / pr.height];
          }),
      );
      if (!rects.length) continue;
      const pageRange = range.cloneRange();
      if (!pageEl.contains(range.startContainer)) pageRange.setStart(pageEl, 0);
      if (!pageEl.contains(range.endContainer)) pageRange.setEnd(pageEl, pageEl.childNodes.length);
      parts.push({ page: Number(pageEl.dataset.page), rects, text: pageRange.toString().replace(/\s+/g, ' ').trim() });
    }
    if (!parts.length) return;
    const rects = range.getClientRects();
    const first = rects[0] ?? range.getBoundingClientRect();
    const last = rects[rects.length - 1] ?? first;
    const rr = root.getBoundingClientRect();
    setActive(null);
    if (penColor) {
      void createHighlights(penColor, false, parts);
      return;
    }
    setSelection({ parts, x: clampX(root, first.left - rr.left + root.scrollLeft, 230), y: last.bottom - rr.top + root.scrollTop + 6 });
  }

  function hitHighlight(cx: number, cy: number): string | null {
    const root = scrollRef.current!;
    for (const h of highlights) {
      const pageEl = root.querySelector<HTMLElement>(`[data-page="${h.page}"]`);
      if (!pageEl) continue;
      const pr = pageEl.getBoundingClientRect();
      const x = (cx - pr.left) / pr.width, y = (cy - pr.top) / pr.height;
      const pad = h.kind === 'ink' ? 0.01 : 0;
      if (h.rects.some(([rx, ry, rw, rh]) => x >= rx - pad && x <= rx + rw + pad && y >= ry - pad && y <= ry + rh + pad)) return h.id;
    }
    return null;
  }

  async function createHighlights(color: string, alsoCard = false, parts = selection?.parts) {
    if (!parts) return;
    const fromPen = parts !== selection?.parts;
    const created: Highlight[] = [];
    try {
      for (const part of parts) {
        created.push(await window.tesellia.highlights.add(card.id, { page: part.page, rects: part.rects, text: part.text, color }));
      }
      if (alsoCard && created[0]) {
        const merged = { ...created[0], text: parts.map((p) => p.text).join(' ') };
        const c = await makeCardFromHighlight(merged, card);
        created[0] = { ...created[0], derivedCardId: c.id };
        onCardCreated?.(c.id);
      }
    } catch (e) {
      setError((e as Error).message);
    }
    window.getSelection()?.removeAllRanges();
    setSelection(null);
    setHighlights(await window.tesellia.highlights.list(card.id));
    // with the highlighter the options stay out of the way: click a highlight to see them
    if (created[0] && !alsoCard && !fromPen) setActive(created[0].id);
  }

  async function updateHighlight(id: string, patch: { color?: string; note?: string }) {
    const h = await window.tesellia.highlights.update(id, patch);
    setHighlights((list) => list.map((x) => (x.id === id ? h : x)));
  }

  async function deleteHighlight(id: string) {
    await window.tesellia.highlights.delete(id);
    setHighlights((list) => list.filter((x) => x.id !== id));
    setActive(null);
  }

  async function cardFrom(h: Highlight) {
    try {
      const c = await makeCardFromHighlight(h, card);
      setHighlights((list) => list.map((x) => (x.id === h.id ? { ...x, derivedCardId: c.id } : x)));
      onCardCreated?.(c.id);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const activeHl = highlights.find((h) => h.id === active);
  const byPage = useMemo(() => {
    const m = new Map<number, Highlight[]>();
    for (const h of highlights) m.set(h.page, [...(m.get(h.page) ?? []), h]);
    return m;
  }, [highlights]);

  const zoomTo = (z: number) => setZoom(Math.max(MIN_SCALE, Math.min(MAX_SCALE, Math.round(z * 100) / 100)));

  // ---- find in document ----
  useEffect(() => {
    if (!findOpen) return;
    const q = findQuery;
    if (!q.trim() || !textIndex.current) {
      setFindHits([]);
      return;
    }
    let live = true;
    setFinding(true);
    const t = setTimeout(async () => {
      const hits = await textIndex.current!.find(q).catch(() => []);
      if (!live) return;
      setFinding(false);
      setFindHits(hits);
      // Start at the first match from the current page on.
      const from = hits.findIndex((h) => h.page >= pageRef.current);
      setFindIndex(from < 0 ? 0 : from);
    }, 200);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [findQuery, findOpen, doc]);

  const currentHit = findOpen ? findHits[findIndex] : undefined;
  useEffect(() => {
    if (!currentHit) return;
    const root = scrollRef.current;
    const pageEl = root?.querySelector<HTMLElement>(`[data-page="${currentHit.page}"]`);
    if (!root || !pageEl) return;
    const r = currentHit.rects[0];
    suppressScroll.current = Date.now() + 150;
    root.scrollTo({ top: pageEl.offsetTop + r[1] * pageEl.offsetHeight - root.clientHeight / 3 });
    pageRef.current = currentHit.page;
    setPage(currentHit.page);
  }, [currentHit, scale]);

  const hitsByPage = useMemo(() => {
    const m = new Map<number, { rects: number[][]; current: boolean }[]>();
    if (!findOpen) return m;
    findHits.forEach((h, i) => m.set(h.page, [...(m.get(h.page) ?? []), { rects: h.rects, current: i === findIndex }]));
    return m;
  }, [findHits, findIndex, findOpen]);

  function openFind() {
    setFindOpen(true);
    requestAnimationFrame(() => {
      findInput.current?.focus();
      findInput.current?.select();
    });
  }
  const step = (d: number) => findHits.length && setFindIndex((i) => (i + d + findHits.length) % findHits.length);

  return (
    <div
      className={`pdf-reader tool-${tool}`}
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
          e.preventDefault();
          e.stopPropagation();
          openFind();
        } else if (e.key === 'Escape' && findOpen) setFindOpen(false);
        else if (e.key === 'Escape' && tool !== 'text') setTool('text');
      }}
      tabIndex={-1}
    >
      <div className="pdf-toolbar">
        <button className="btn btn-ghost btn-small" title="Previous page" disabled={page <= 1} onClick={() => scrollToPage(page - 1)}>
          ‹
        </button>
        <span className="small">
          <input
            className="pdf-page-input"
            value={page}
            onChange={(e) => {
              const n = Number(e.target.value);
              if (n >= 1 && n <= sizes.length) scrollToPage(n);
            }}
          />{' '}
          / {sizes.length || '…'}
        </span>
        <button className="btn btn-ghost btn-small" title="Next page" disabled={page >= sizes.length} onClick={() => scrollToPage(page + 1)}>
          ›
        </button>
        <span className="toolbar-sep" />
        <button className="btn btn-ghost btn-small" title="Zoom out" onClick={() => zoomTo(scale / 1.2)}>
          −
        </button>
        <span className="small zoom-value">{Math.round(scale * 100)}%</span>
        <button className="btn btn-ghost btn-small" title="Zoom in" onClick={() => zoomTo(scale * 1.2)}>
          +
        </button>
        <button className={`btn btn-ghost btn-small ${zoom === 'fit' ? 'active' : ''}`} title="Fit width" onClick={() => setZoom('fit')}>
          Fit
        </button>
        <span className="toolbar-sep" />
        {(
          [
            ['text', 'T', 'Select text to highlight'],
            ['area', '▭', 'Area: drag a box on the page'],
            ['ink', '✎', 'Draw on the page'],
          ] as const
        ).map(([t, label, title]) => (
          <button key={t} className={`btn btn-ghost btn-small tool-btn ${tool === t ? 'active' : ''}`} title={title} onClick={() => setTool(t)}>
            {label}
          </button>
        ))}
        {tool === 'text' && (
          <span className="pdf-highlighter" title="Highlighter: pick a colour and every text you select is highlighted with it; pick it again to turn it off">
            {HIGHLIGHT_COLORS.map((c) => (
              <button
                key={c}
                className={`swatch ${c === penColor ? 'current' : ''}`}
                style={{ background: c }}
                aria-pressed={c === penColor}
                data-highlighter={c}
                onClick={() => setPenColor(c === penColor ? null : c)}
              />
            ))}
          </span>
        )}
        {tool !== 'text' &&
          HIGHLIGHT_COLORS.map((c) => (
            <button
              key={c}
              className={`swatch ${c === drawColor ? 'current' : ''}`}
              style={{ background: c }}
              title="Color"
              onClick={() => setDrawColor(c)}
            />
          ))}
        <span className="toolbar-sep" />
        <button className={`btn btn-ghost btn-small ${findOpen ? 'active' : ''}`} title="Find in document (Ctrl+F)" onClick={() => (findOpen ? setFindOpen(false) : openFind())}>
          Find
        </button>
        <button
          className={`btn btn-ghost btn-small ${sidebar === 'contents' ? 'active' : ''}`}
          title="Table of contents"
          onClick={() => setSidebar((s) => (s === 'contents' ? null : 'contents'))}
        >
          Contents
        </button>
        <button className={`btn btn-ghost btn-small ${sidebar === 'highlights' ? 'active' : ''}`} onClick={() => setSidebar((s) => (s === 'highlights' ? null : 'highlights'))}>
          Highlights ({highlights.length})
        </button>
      </div>

      {findOpen && (
        <form
          className="pdf-find-bar small"
          onSubmit={(e) => {
            e.preventDefault();
            step(1);
          }}
        >
          <input
            ref={findInput}
            className="pdf-find-input"
            placeholder="Find in document…"
            value={findQuery}
            onChange={(e) => setFindQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && e.shiftKey) {
                e.preventDefault();
                step(-1);
              }
              if (e.key === 'Escape') {
                e.stopPropagation();
                setFindOpen(false);
              }
            }}
          />
          <span className="muted pdf-find-count">
            {finding ? 'searching…' : findQuery.trim() ? (findHits.length ? `${findIndex + 1} / ${findHits.length}` : 'no matches') : ''}
          </span>
          <button type="button" className="btn btn-ghost btn-small" title="Previous (Shift+Enter)" disabled={!findHits.length} onClick={() => step(-1)}>
            ↑
          </button>
          <button type="submit" className="btn btn-ghost btn-small" title="Next (Enter)" disabled={!findHits.length}>
            ↓
          </button>
          <button type="button" className="btn btn-ghost btn-small" title="Close (Esc)" onClick={() => setFindOpen(false)}>
            ×
          </button>
        </form>
      )}

      {error && <div className="terminal-alert terminal-alert-error">{error}</div>}

      <div className="pdf-body">
        <div className="pdf-scroll" ref={scrollRef} onScroll={onScroll} onMouseUp={onMouseUp}>
          {doc &&
            sizes.map((s, i) => (
              <PdfPage
                key={i + 1}
                doc={doc}
                pageNumber={i + 1}
                size={s}
                scale={scale}
                root={scrollRef}
                highlights={byPage.get(i + 1)}
                activeId={active}
                tool={tool}
                drawColor={drawColor}
                draftStrokes={inkDraft?.page === i + 1 ? inkDraft.strokes : undefined}
                finds={hitsByPage.get(i + 1)}
                onStroke={onStroke}
                onArea={onArea}
              />
            ))}
          {!doc && !error && <div className="muted pdf-loading">loading PDF…</div>}

          {selection && (
            <div className="pdf-selection-bar" style={{ left: selection.x, top: selection.y }} onMouseDown={(e) => e.preventDefault()}>
              {HIGHLIGHT_COLORS.map((c) => (
                <button key={c} className="swatch" style={{ background: c }} title="Highlight" onClick={() => createHighlights(c)} />
              ))}
              <button className="btn btn-ghost btn-small" title="Highlight and make a card" onClick={() => createHighlights(HIGHLIGHT_COLORS[0], true)}>
                + Card
              </button>
            </div>
          )}

          {activeHl && (
            <HighlightPopover
              key={activeHl.id}
              h={activeHl}
              root={scrollRef}
              onColor={(color) => updateHighlight(activeHl.id, { color })}
              onNote={(note) => updateHighlight(activeHl.id, { note })}
              onCard={() => cardFrom(activeHl)}
              onDelete={() => deleteHighlight(activeHl.id)}
              onClose={() => setActive(null)}
            />
          )}
        </div>

        {sidebar === 'contents' && (
          <aside className="pdf-sidebar pdf-outline">
            {outline === null && <p className="muted small">loading…</p>}
            {outline?.length === 0 && <p className="muted small">This PDF has no table of contents.</p>}
            {outline && outline.length > 0 && <OutlineList nodes={outline} current={page} onGo={(n) => scrollToPage(n, true)} />}
          </aside>
        )}
        {sidebar === 'highlights' && (
          <aside className="pdf-sidebar">
            {highlights.length === 0 && <p className="muted small">Select text in the PDF to highlight it.</p>}
            <ul>
              {highlights.map((h) => (
                <li
                  key={h.id}
                  className={h.id === active ? 'active' : ''}
                  style={{ borderLeftColor: h.color }}
                  draggable
                  title="Click to jump · drag onto a whiteboard"
                  onDragStart={(e) => {
                    e.dataTransfer.setData(HIGHLIGHT_DRAG_TYPE, JSON.stringify({ id: h.id, cardId: card.id }));
                    e.dataTransfer.effectAllowed = 'copy';
                  }}
                  onClick={() => {
                    scrollToPage(h.page, true);
                    setActive(h.id);
                  }}
                >
                  <span className="muted small">
                    {h.kind !== 'text' && <span className="kind-badge">{h.kind === 'area' ? '▭' : '✎'}</span>}
                    p. {h.page}
                  </span>
                  <span className="pdf-hl-text">{h.text || (h.kind === 'text' ? '(no text)' : annotationLabel(h))}</span>
                  {h.note && <span className="small pdf-hl-note">{h.note}</span>}
                  {h.derivedCardId ? <span className="muted small">card ✓</span> : null}
                </li>
              ))}
            </ul>
          </aside>
        )}
      </div>
    </div>
  );
}

/** SVG polyline points for a stroke (page-relative → page units). A dot gets a tiny segment. */
function inkPoints(stroke: number[][], size: Size): string {
  const pts = stroke.length === 1 ? [stroke[0], [stroke[0][0] + 0.0005, stroke[0][1]]] : stroke;
  return pts.map(([x, y]) => `${(x * size.w).toFixed(1)},${(y * size.h).toFixed(1)}`).join(' ');
}

/** Keep a floating bar of width `w` inside the scroll area horizontally. */
function clampX(root: HTMLElement, x: number, w: number): number {
  return Math.max(4, Math.min(x, root.scrollWidth - w - 4));
}

/** Merge rects on the same line that touch or overlap; drop duplicates. */
function mergeRects(rects: number[][]): number[][] {
  const sorted = [...rects].sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  const out: number[][] = [];
  for (const r of sorted) {
    const prev = out[out.length - 1];
    if (prev && Math.abs(prev[1] - r[1]) < 0.004 && Math.abs(prev[3] - r[3]) < 0.006 && r[0] <= prev[0] + prev[2] + 0.004) {
      const right = Math.max(prev[0] + prev[2], r[0] + r[2]);
      prev[2] = right - prev[0];
    } else {
      out.push([...r]);
    }
  }
  return out.map((r) => r.map((v) => Math.round(v * 10000) / 10000));
}

function OutlineList({ nodes, current, onGo, depth = 0 }: { nodes: OutlineNode[]; current: number; onGo(page: number): void; depth?: number }) {
  return (
    <ul className="outline-list">
      {nodes.map((n, i) => (
        <OutlineItem key={i} node={n} current={current} onGo={onGo} depth={depth} />
      ))}
    </ul>
  );
}

function OutlineItem({ node, current, onGo, depth }: { node: OutlineNode; current: number; onGo(page: number): void; depth: number }) {
  const [open, setOpen] = useState(depth < 1);
  return (
    <li>
      <div className="outline-row" style={{ paddingLeft: depth * 12 }}>
        {node.items.length > 0 ? (
          <button className="outline-toggle" onClick={() => setOpen((o) => !o)} title={open ? 'Collapse' : 'Expand'}>
            {open ? '▾' : '▸'}
          </button>
        ) : (
          <span className="outline-toggle" />
        )}
        <button className={`outline-link ${node.page === current ? 'current' : ''}`} disabled={!node.page} onClick={() => node.page && onGo(node.page)}>
          <span className="outline-title">{node.title}</span>
          {node.page && <span className="muted small">{node.page}</span>}
        </button>
      </div>
      {open && node.items.length > 0 && <OutlineList nodes={node.items} current={current} onGo={onGo} depth={depth + 1} />}
    </li>
  );
}

interface PageProps {
  doc: PDFDocumentProxy;
  pageNumber: number;
  size: Size;
  scale: number;
  root: RefObject<HTMLDivElement | null>;
  highlights?: Highlight[];
  activeId: string | null;
  tool: Tool;
  drawColor: string;
  draftStrokes?: number[][][];
  /** Find-in-document matches on this page. */
  finds?: { rects: number[][]; current: boolean }[];
  onStroke(page: number, stroke: number[][]): void;
  onArea(page: number, rect: number[], text: string): void;
}

/** Text of the page's text-layer spans whose centers fall inside a page-relative rect. */
function textInRect(pageEl: HTMLElement, [rx, ry, rw, rh]: number[]): string {
  const pr = pageEl.getBoundingClientRect();
  return [...pageEl.querySelectorAll<HTMLElement>('.textLayer span')]
    .filter((sp) => {
      const r = sp.getBoundingClientRect();
      const cx = (r.left + r.width / 2 - pr.left) / pr.width, cy = (r.top + r.height / 2 - pr.top) / pr.height;
      return cx >= rx && cx <= rx + rw && cy >= ry && cy <= ry + rh;
    })
    .map((sp) => sp.textContent ?? '')
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const PdfPage = memo(function PdfPage({ doc, pageNumber, size, scale, root, highlights, activeId, tool, drawColor, draftStrokes, finds, onStroke, onArea }: PageProps) {
  const [drag, setDrag] = useState<{ kind: 'area'; a: number[]; b: number[] } | { kind: 'ink'; pts: number[][] } | null>(null);
  const rel = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))];
  };
  function onPointerDown(e: React.PointerEvent) {
    if (e.button !== 0) return;
    e.preventDefault();
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    const p = rel(e);
    setDrag(tool === 'area' ? { kind: 'area', a: p, b: p } : { kind: 'ink', pts: [p] });
  }
  function onPointerMove(e: React.PointerEvent) {
    if (!drag) return;
    const p = rel(e);
    if (drag.kind === 'area') setDrag({ ...drag, b: p });
    else {
      const last = drag.pts[drag.pts.length - 1];
      if (Math.hypot(p[0] - last[0], p[1] - last[1]) > 0.002) setDrag({ kind: 'ink', pts: [...drag.pts, p] });
    }
  }
  function onPointerUp() {
    if (!drag) return;
    setDrag(null);
    const round = (v: number) => Math.round(v * 10000) / 10000;
    if (drag.kind === 'area') {
      const x = Math.min(drag.a[0], drag.b[0]), y = Math.min(drag.a[1], drag.b[1]);
      const rect = [x, y, Math.abs(drag.a[0] - drag.b[0]), Math.abs(drag.a[1] - drag.b[1])].map(round);
      if (rect[2] < 0.01 || rect[3] < 0.01) return; // a click, not a box
      onArea(pageNumber, rect, textInRect(ref.current!, rect));
    } else {
      onStroke(pageNumber, drag.pts.map((p) => p.map(round)));
    }
  }
  const ref = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { root: root.current, rootMargin: '1200px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [root]);

  useEffect(() => {
    const canvas = canvasRef.current!;
    const textDiv = textRef.current!;
    if (!visible) {
      // Free memory for pages far from the viewport.
      canvas.width = 0;
      canvas.height = 0;
      textDiv.replaceChildren();
      return;
    }
    let cancelled = false;
    let task: { cancel(): void } | null = null;
    let textLayer: { cancel(): void } | null = null;
    (async () => {
      const page = await doc.getPage(pageNumber);
      if (cancelled) return;
      const viewport = page.getViewport({ scale });
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.floor(viewport.width * dpr);
      canvas.height = Math.floor(viewport.height * dpr);
      const render = page.render({
        canvas,
        canvasContext: canvas.getContext('2d')!,
        viewport,
        transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
      });
      task = render;
      try {
        await render.promise;
      } catch {
        return; // cancelled
      }
      if (cancelled) return;
      textDiv.replaceChildren();
      textDiv.style.setProperty('--total-scale-factor', String(scale));
      const tl = new pdfjs.TextLayer({ textContentSource: page.streamTextContent(), container: textDiv, viewport });
      textLayer = tl;
      await tl.render().catch(() => {});
    })();
    return () => {
      cancelled = true;
      task?.cancel();
      textLayer?.cancel();
    };
  }, [doc, pageNumber, scale, visible]);

  const w = size.w * scale;
  const h = size.h * scale;
  return (
    <div className="pdf-page" data-page={pageNumber} ref={ref} style={{ width: w, height: h, marginBottom: PAGE_GAP }}>
      <canvas ref={canvasRef} style={{ width: w, height: h }} />
      <div className="pdf-hl-layer">
        {highlights?.filter((hl) => hl.kind === 'area').map((hl) => {
          const r = hl.rects[0];
          return (
            <div
              key={hl.id}
              className={`pdf-area ${hl.id === activeId ? 'active' : ''}`}
              data-highlight-id={hl.id}
              style={{ left: `${r[0] * 100}%`, top: `${r[1] * 100}%`, width: `${r[2] * 100}%`, height: `${r[3] * 100}%`, borderColor: hl.color, background: `${hl.color}22` }}
            />
          );
        })}
        <svg className="pdf-ink-layer" viewBox={`0 0 ${size.w} ${size.h}`} preserveAspectRatio="none">
          {highlights?.filter((hl) => hl.kind === 'ink').map((hl) => {
            const ink = JSON.parse(hl.data) as InkData;
            return (
              <g key={hl.id} className={hl.id === activeId ? 'active' : ''} data-highlight-id={hl.id} stroke={hl.color} strokeWidth={ink.width}>
                {ink.strokes.map((st, i) => (
                  <polyline key={i} points={inkPoints(st, size)} />
                ))}
              </g>
            );
          })}
          {draftStrokes && (
            <g stroke={drawColor} strokeWidth={INK_WIDTH}>
              {draftStrokes.map((st, i) => (
                <polyline key={i} points={inkPoints(st, size)} />
              ))}
            </g>
          )}
          {drag?.kind === 'ink' && (
            <g stroke={drawColor} strokeWidth={INK_WIDTH}>
              <polyline points={inkPoints(drag.pts, size)} />
            </g>
          )}
        </svg>
        {drag?.kind === 'area' && (
          <div
            className="pdf-area drafting"
            style={{
              left: `${Math.min(drag.a[0], drag.b[0]) * 100}%`,
              top: `${Math.min(drag.a[1], drag.b[1]) * 100}%`,
              width: `${Math.abs(drag.a[0] - drag.b[0]) * 100}%`,
              height: `${Math.abs(drag.a[1] - drag.b[1]) * 100}%`,
              borderColor: drawColor,
            }}
          />
        )}
        {highlights?.filter((hl) => hl.kind === 'text').flatMap((hl) =>
          hl.rects.map((r, i) => (
            <div
              key={`${hl.id}-${i}`}
              className={`pdf-hl ${hl.id === activeId ? 'active' : ''}`}
              data-highlight-id={hl.id}
              style={{ left: `${r[0] * 100}%`, top: `${r[1] * 100}%`, width: `${r[2] * 100}%`, height: `${r[3] * 100}%`, background: hl.color }}
            />
          )),
        )}
      </div>
      {finds && (
        <div className="pdf-find-layer">
          {finds.flatMap((f, i) =>
            f.rects.map((r, j) => (
              <div
                key={`${i}-${j}`}
                className={`pdf-find ${f.current ? 'current' : ''}`}
                style={{ left: `${r[0] * 100}%`, top: `${r[1] * 100}%`, width: `${r[2] * 100}%`, height: `${r[3] * 100}%` }}
              />
            )),
          )}
        </div>
      )}
      <div className="textLayer" ref={textRef} />
      {tool !== 'text' && (
        <div className="pdf-draw-layer" onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={() => setDrag(null)} />
      )}
    </div>
  );
});

interface PopoverProps {
  h: Highlight;
  root: RefObject<HTMLDivElement | null>;
  onColor(color: string): void;
  onNote(note: string): void;
  onCard(): void;
  onDelete(): void;
  onClose(): void;
}

function HighlightPopover({ h, root, onColor, onNote, onCard, onDelete, onClose }: PopoverProps) {
  const [note, setNote] = useState(h.note);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);

  useLayoutEffect(() => {
    const scroll = root.current;
    const pageEl = scroll?.querySelector<HTMLElement>(`[data-page="${h.page}"]`);
    if (!scroll || !pageEl) return;
    const first = h.rects[0];
    const last = h.rects[h.rects.length - 1];
    setPos({
      x: clampX(scroll, pageEl.offsetLeft + first[0] * pageEl.offsetWidth, 300),
      y: pageEl.offsetTop + (last[1] + last[3]) * pageEl.offsetHeight + 6,
    });
  }, [h, root]);

  if (!pos) return null;
  return (
    <div className="pdf-popover" style={{ left: pos.x, top: pos.y }} onMouseDown={(e) => e.stopPropagation()} onMouseUp={(e) => e.stopPropagation()}>
      <div className="t-row">
        {HIGHLIGHT_COLORS.map((c) => (
          <button key={c} className={`swatch ${c === h.color ? 'current' : ''}`} style={{ background: c }} onClick={() => onColor(c)} />
        ))}
        <span className="toolbar-sep" />
        {h.derivedCardId ? (
          <span className="muted small">card ✓</span>
        ) : (
          <button className="btn btn-ghost btn-small" onClick={onCard}>
            Make card
          </button>
        )}
        <button className="btn btn-ghost btn-error btn-small" onClick={onDelete}>
          Delete
        </button>
        <button className="btn btn-ghost btn-small" title="Close" onClick={onClose}>
          ×
        </button>
      </div>
      <input
        className="pdf-note-input"
        placeholder="Add a note…"
        value={note}
        onChange={(e) => setNote(e.target.value)}
        onBlur={() => note !== h.note && onNote(note)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        }}
      />
    </div>
  );
}
