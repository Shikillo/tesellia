// Whiteboard canvas: DOM elements in a transformed "world" layer, connections in SVG.
//
// Controls: wheel pans, Ctrl/⌘+wheel zooms, drag background to box-select,
// Space+drag or middle-drag pans, double-click background creates a card.
// Ctrl+Z / Ctrl+Shift+Z (Ctrl+Y) undo/redo; Ctrl+C/X/V copy, cut, paste;
// files dropped or pasted onto the board are imported into the vault.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import type {
  BoardInkData,
  BoardConnection,
  ConnectionStyle,
  BoardElement,
  CardSummary,
  ElementInput,
  ElementPatch,
  FileInfo,
  WhiteboardData,
} from '../tesellia';
import { CardView } from '../CardView';
import { writeViewMode } from '../CardEditor';
import { HIGHLIGHT_DRAG_TYPE, makeCardFromHighlight } from '../pdf/highlightCard';
import { normalizeUrl, webCardFor } from '../web/webCards';
import { CardPicker } from './CardPicker';
import { ElementView, strokePoints, type ElementHandlers } from './ElementView';
import { History } from './history';
import { BoardMini } from './BoardMini';
import { JOURNAL_DRAG_TYPE, isoDate, openJournalDay } from '../journalShared';
import { BoardZoomContext, zoomBucket } from './zoomContext';
import { CARD_DRAG_TYPE, LibraryDrawer } from './LibraryDrawer';
import { classify, createMediaCard, fileUrl, fitSize, imageSize, importBrowserFile, markdownToCard, noteFileToCard } from '../files';
import {
  boundsOf,
  center,
  connectorLine,
  contains,
  fitView,
  intersects,
  normalizeRect,
  alignRects,
  distributeRects,
  readingOrder,
  screenToBoard,
  smartGuides,
  zoomAt,
  type AlignMode,
  type Guide,
  type Point,
  type Rect,
  type View,
} from './geometry';

const COLORS = ['', '#e5484d', '#f76b15', '#ffc53d', '#30a46c', '#0090ff', '#8e4ec6'];
const PEN_WIDTHS = [2, 4, 8];
/** Strokes drawn within this pause become one drawing. */
const INK_GROUP_MS = 2000;
const DEFAULT_H = 120;
const GRID = 24;
const CLIPBOARD_TYPE = 'application/x-tesellia-board';

type Drag =
  | { type: 'pan'; sx: number; sy: number; view: View }
  | { type: 'move'; sx: number; sy: number; anchor: string; origins: Map<string, Point>; moved: boolean }
  | { type: 'marquee'; start: Point; additive: boolean; base: Set<string> }
  | { type: 'resize'; id: string; sx: number; sy: number; w: number; h: number; kind: string; before: ElementPatch }
  | { type: 'connect'; fromId: string };

interface ClipboardPayload {
  v: 1;
  elements: BoardElement[];
  connections: BoardConnection[];
}

interface PanelFile {
  id: string;
  name: string;
  mime: string;
}

interface Props {
  boardId: string;
  onOpenBoard(id: string): void;
  /** Board name changed (so lists/breadcrumbs can refresh). */
  onRenamed(): void;
}

const snapValue = (v: number) => Math.round(v / GRID) * GRID;

function parseConnStyle(style: string | undefined | null): ConnectionStyle {
  if (!style) return {};
  try {
    return JSON.parse(style) as ConnectionStyle;
  } catch {
    return {};
  }
}

function readBoolPref(key: string, fallback: boolean): boolean {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : v === '1';
  } catch {
    return fallback;
  }
}

function readSnapPref(): boolean {
  try {
    return localStorage.getItem('tesellia.board.snap') !== '0';
  } catch {
    return true;
  }
}

/** Everything needed to re-create an element exactly (undo of a removal). */
function toInput(el: BoardElement): ElementInput {
  return {
    id: el.id,
    kind: el.kind,
    x: el.x,
    y: el.y,
    w: el.w,
    h: el.h ?? undefined,
    text: el.text,
    color: el.color ?? undefined,
    cardId: el.cardId ?? undefined,
    refWhiteboardId: el.refWhiteboardId ?? undefined,
    fileId: el.fileId ?? undefined,
  };
}

export function BoardCanvas({ boardId, onOpenBoard, onRenamed }: Props) {
  const [data, setData] = useState<WhiteboardData | null>(null);
  const [view, setView] = useState<View>({ x: 0, y: 0, zoom: 1 });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [selectedConn, setSelectedConn] = useState<string | null>(null);
  const [sizes, setSizes] = useState<Record<string, { w: number; h: number }>>({});
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingConn, setEditingConn] = useState<string | null>(null);
  const [panelCard, setPanelCard] = useState<string | null>(null);
  const [panelFile, setPanelFile] = useState<PanelFile | null>(null);
  /** The open card/file fills the whole board instead of a side panel. */
  const [panelWide, setPanelWide] = useState(false);
  const [picker, setPicker] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [marquee, setMarquee] = useState<Rect | null>(null);
  const [connectTo, setConnectTo] = useState<Point | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [spaceDown, setSpaceDown] = useState(false);
  const [name, setName] = useState('');
  const [snap, setSnap] = useState(readSnapPref);
  const [guides, setGuides] = useState<Guide[]>([]);
  const [minimap, setMinimap] = useState(() => readBoolPref('tesellia.board.minimap', false));
  const [present, setPresent] = useState<number | null>(null);
  const animRef = useRef<number | null>(null);
  const [dropping, setDropping] = useState(false);
  const [drawMode, setDrawMode] = useState(false);
  const [penColor, setPenColor] = useState('');
  const [penWidth, setPenWidth] = useState(PEN_WIDTHS[0]);
  const [inkDraft, setInkDraft] = useState<number[][][]>([]);
  const [liveStroke, setLiveStroke] = useState<number[][] | null>(null);
  const inkDraftRef = useRef<number[][][]>([]);
  const liveStrokeRef = useRef<number[][] | null>(null);
  const inkTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [, setHistoryTick] = useState(0);

  const containerRef = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const viewRef = useRef(view);
  viewRef.current = view;
  const dataRef = useRef(data);
  dataRef.current = data;
  const sizesRef = useRef(sizes);
  sizesRef.current = sizes;
  const lastPointer = useRef<Point | null>(null);
  const loaded = useRef(false);
  const history = useMemo(() => new History(() => setHistoryTick((t) => t + 1)), [boardId]);

  // ---- loading & persistence ------------------------------------------------

  const fail = useCallback((e: unknown) => {
    setError((e as Error)?.message ?? String(e));
  }, []);

  const reload = useCallback(async () => {
    try {
      const d = await window.tesellia.boards.get(boardId);
      setData(d);
      setName(d.board.name);
      return d;
    } catch (e) {
      fail(e);
      return null;
    }
  }, [boardId, fail]);

  useEffect(() => {
    loaded.current = false;
    setSelected(new Set());
    setSelectedConn(null);
    setPanelCard(null);
    setPanelFile(null);
    reload().then((d) => {
      if (!d) return;
      const { viewportX, viewportY, zoom } = d.board;
      const el = containerRef.current;
      const fresh = viewportX === 0 && viewportY === 0 && zoom === 1 && d.elements.length === 0;
      setView(fresh && el ? { x: -el.clientWidth / 2, y: -el.clientHeight / 3, zoom: 1 } : { x: viewportX, y: viewportY, zoom });
      loaded.current = true;
    });
  }, [boardId, reload]);

  // Persist the viewport (debounced), and flush on unmount so navigating away right after panning keeps it.
  const pendingView = useRef<View | null>(null);
  const flushView = useRef(() => {});
  flushView.current = () => {
    const v = pendingView.current;
    if (!v) return;
    pendingView.current = null;
    window.tesellia.boards.setViewport(boardId, v.x, v.y, v.zoom).catch(() => {});
  };
  useEffect(() => {
    if (!loaded.current) return;
    pendingView.current = view;
    const t = setTimeout(() => flushView.current(), 500);
    return () => clearTimeout(t);
  }, [boardId, view]);
  useEffect(() => () => flushView.current(), []);

  useEffect(() => {
    if (!error && !notice) return;
    const t = setTimeout(() => {
      setError(null);
      setNotice(null);
    }, 4000);
    return () => clearTimeout(t);
  }, [error, notice]);

  useEffect(() => {
    try {
      localStorage.setItem('tesellia.board.minimap', minimap ? '1' : '0');
    } catch {
      /* storage unavailable */
    }
  }, [minimap]);

  useEffect(() => {
    try {
      localStorage.setItem('tesellia.board.snap', snap ? '1' : '0');
    } catch {
      /* storage unavailable */
    }
  }, [snap]);

  // ---- geometry -----------------------------------------------------------------

  const rectOf = useCallback((el: BoardElement): Rect => {
    const m = sizesRef.current[el.id];
    return { x: el.x, y: el.y, w: el.w, h: el.h ?? m?.h ?? DEFAULT_H };
  }, []);

  const localPoint = (clientX: number, clientY: number): Point => {
    const r = containerRef.current!.getBoundingClientRect();
    return { x: clientX - r.left, y: clientY - r.top };
  };

  const boardPoint = (clientX: number, clientY: number): Point => {
    const p = localPoint(clientX, clientY);
    return screenToBoard(viewRef.current, p.x, p.y);
  };

  const viewportCenter = (): Point => {
    const el = containerRef.current!;
    return screenToBoard(viewRef.current, el.clientWidth / 2, el.clientHeight / 2);
  };

  /** Where pasted/imported things go: the pointer if it's over the board, else the view center. */
  const dropPoint = (): Point => lastPointer.current ?? viewportCenter();

  const snapPoint = (p: Point, on = snap): Point => (on ? { x: snapValue(p.x), y: snapValue(p.y) } : p);

  const patchLocal = (patches: Map<string, Partial<BoardElement>>) =>
    setData((d) => d && { ...d, elements: d.elements.map((e) => (patches.has(e.id) ? { ...e, ...patches.get(e.id) } : e)) });

  const save = useCallback(
    (patches: ElementPatch[]) => window.tesellia.boards.updateElements(boardId, patches).catch((e) => (fail(e), reload())),
    [boardId, fail, reload],
  );

  // ---- history ------------------------------------------------------------------------

  async function undo() {
    try {
      await history.undo();
    } catch (e) {
      fail(e);
    }
    setSelected(new Set());
    setSelectedConn(null);
    await reload();
  }

  async function redo() {
    try {
      await history.redo();
    } catch (e) {
      fail(e);
    }
    setSelected(new Set());
    setSelectedConn(null);
    await reload();
  }

  /** Re-create removed elements and connections with their original ids and stacking. */
  async function restore(els: BoardElement[], conns: BoardConnection[]) {
    for (const el of els) await window.tesellia.boards.addElement(boardId, toInput(el));
    if (els.length) await window.tesellia.boards.updateElements(boardId, els.map((el) => ({ id: el.id, z: el.z })));
    for (const c of conns) {
      await window.tesellia.boards.addConnection(boardId, c.fromId, c.toId, { id: c.id, label: c.label, color: c.color ?? undefined, style: c.style || undefined });
    }
  }

  function recordPatches(label: string, before: ElementPatch[], after: ElementPatch[]) {
    history.push({
      label,
      undo: () => window.tesellia.boards.updateElements(boardId, before),
      redo: () => window.tesellia.boards.updateElements(boardId, after),
    });
  }

  function recordAdded(label: string, els: BoardElement[], conns: BoardConnection[] = []) {
    if (!els.length) return;
    history.push({
      label,
      undo: () => window.tesellia.boards.deleteElements(boardId, els.map((e) => e.id)),
      redo: () => restore(els, conns),
    });
  }

  const patchOf = (el: BoardElement, keys: (keyof ElementPatch)[]): ElementPatch => {
    const p: ElementPatch = { id: el.id };
    for (const k of keys) {
      if (k === 'h') {
        if (el.h == null) p.autoHeight = true;
        else p.h = el.h;
      } else if (k === 'color') p.color = el.color ?? '';
      else (p as unknown as Record<string, unknown>)[k] = (el as unknown as Record<string, unknown>)[k];
    }
    return p;
  };

  // ---- creating ---------------------------------------------------------------------

  /** Add elements (one undo step for the batch) and select them. */
  async function addElements(inputs: ElementInput[], opts: { edit?: boolean; label?: string; select?: boolean } = {}) {
    const created: BoardElement[] = [];
    try {
      for (const input of inputs) created.push(await window.tesellia.boards.addElement(boardId, input));
    } catch (e) {
      fail(e);
    }
    if (created.length) {
      setData((d) => d && { ...d, elements: [...d.elements, ...created] });
      if (opts.select !== false) {
        setSelected(new Set(created.map((e) => e.id)));
        setSelectedConn(null);
      }
      if (opts.edit && created.length === 1) setEditingId(created[0].id);
      recordAdded(opts.label ?? 'add', created);
    }
    return created;
  }

  const addElement = async (input: ElementInput, opts: { edit?: boolean } = {}) => (await addElements([input], opts))[0] ?? null;

  async function newCardAt(p: Point) {
    try {
      const card = await window.tesellia.cards.create({ title: '' });
      const at = snapPoint({ x: p.x - 160, y: p.y - 30 });
      const el = await addElement({ kind: 'card', cardId: card.id, ...at });
      if (el) openCard(card.id);
    } catch (e) {
      fail(e);
    }
  }

  async function addExisting(card: CardSummary, at?: Point) {
    setPicker(false);
    const c = at ?? viewportCenter();
    await addElement({ kind: 'card', cardId: card.id, ...snapPoint({ x: c.x - 160, y: c.y - 60 }) });
  }

  async function addMindMap() {
    try {
      const doc = {
        type: 'doc',
        content: [{ type: 'bulletList', content: ['First idea', 'Second idea'].map((t) => ({ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: t }] }] })) }],
      };
      const card = await window.tesellia.cards.create({ title: 'Central idea', content: JSON.stringify(doc), plainText: 'First idea\nSecond idea' });
      writeViewMode(card.id, 'mindmap');
      const c = viewportCenter();
      const el = await addElement({ kind: 'card', cardId: card.id, text: 'mindmap', w: 480, ...snapPoint({ x: c.x - 240, y: c.y - 80 }) });
      if (el) openCard(card.id);
    } catch (e) {
      fail(e);
    }
  }

  /** Show a web card's live page inside the card (or go back to the screenshot preview). */
  function toggleLiveDisplay(el: BoardElement) {
    const live = el.text !== 'live';
    const before: ElementPatch = { id: el.id, text: el.text, w: el.w, ...(el.h == null ? { autoHeight: true } : { h: el.h }) };
    const after: ElementPatch = live ? { id: el.id, text: 'live', w: Math.max(el.w, 560), h: Math.max(el.h ?? 0, 600) } : { id: el.id, text: '' };
    patchLocal(new Map([[el.id, live ? { text: 'live', w: after.w!, h: after.h! } : { text: '' }]]));
    save([after]);
    recordPatches('display', [before], [after]);
  }

  function toggleMindMapDisplay(el: BoardElement) {
    const next = el.text === 'mindmap' ? '' : 'mindmap';
    patchLocal(new Map([[el.id, { text: next }]]));
    save([{ id: el.id, text: next }]);
    recordPatches('display', [{ id: el.id, text: el.text }], [{ id: el.id, text: next }]);
    if (next === 'mindmap' && el.cardId) writeViewMode(el.cardId, 'mindmap');
  }

  /** Save the whole board (fitted to the view, without the toolbars) as a PNG. */
  async function exportPng() {
    const el = containerRef.current;
    if (!el) return;
    const before = viewRef.current;
    setSelected(new Set());
    setSelectedConn(null);
    fit();
    el.classList.add('capturing');
    try {
      await new Promise((r) => setTimeout(r, 400)); // let the fitted view (and previews) render
      const r = el.getBoundingClientRect();
      const saved = await window.tesellia.exporter.capturePng({ x: r.x, y: r.y, width: r.width, height: r.height }, name || 'whiteboard');
      if (saved) setNotice('Saved the whiteboard as an image');
    } catch (e) {
      fail(e);
    } finally {
      el.classList.remove('capturing');
      setView(before);
    }
  }

  async function addSubBoard() {
    try {
      const sub = await window.tesellia.boards.create('Untitled board');
      const c = viewportCenter();
      await addElement({ kind: 'whiteboard', refWhiteboardId: sub.id, ...snapPoint({ x: c.x - 120, y: c.y - 40 }) });
    } catch (e) {
      fail(e);
    }
  }

  /** Turn imported vault files into board elements laid out in a row from `at`. */
  async function placeFiles(files: FileInfo[], at: Point) {
    const inputs: ElementInput[] = [];
    let x = at.x;
    for (const f of files) {
      const kind = classify(f.name, f.mime);
      const p = snapPoint({ x, y: at.y });
      if (kind === 'image') {
        const size = fitSize(await imageSize(f.id));
        inputs.push({ kind: 'image', fileId: f.id, ...p, ...size });
        x += size.w + GRID;
      } else if (kind === 'note') {
        const card = await noteFileToCard(f);
        inputs.push({ kind: 'card', cardId: card.id, ...p });
        x += 320 + GRID;
      } else if (kind === 'pdf' || kind === 'audio' || kind === 'video') {
        const card = await createMediaCard(f);
        inputs.push({ kind: 'card', cardId: card.id, ...p });
        x += 320 + GRID;
      } else {
        inputs.push({ kind: 'file', fileId: f.id, ...p });
        x += 260 + GRID;
      }
    }
    await addElements(inputs, { label: 'import' });
  }

  async function importBrowserFiles(files: File[], at: Point) {
    try {
      const infos: FileInfo[] = [];
      for (const f of files) infos.push(await importBrowserFile(f));
      await placeFiles(infos, at);
    } catch (e) {
      fail(e);
    }
  }

  async function importFromDialog() {
    try {
      const paths = await window.tesellia.files.choose('documents');
      if (!paths.length) return;
      const infos: FileInfo[] = [];
      for (const p of paths) infos.push(await window.tesellia.files.import(p));
      const c = viewportCenter();
      await placeFiles(infos, { x: c.x - 160, y: c.y - 100 });
    } catch (e) {
      fail(e);
    }
  }

  // ---- freehand drawing ---------------------------------------------------------------

  /** Turn the pending strokes (board coordinates) into one ink element boxed around them. */
  const commitInk = useRef(async () => {});
  commitInk.current = async () => {
    if (inkTimer.current) clearTimeout(inkTimer.current);
    inkTimer.current = null;
    const strokes = inkDraftRef.current;
    if (!strokes.length) return;
    inkDraftRef.current = [];
    setInkDraft([]);
    const pts = strokes.flat();
    const pad = penWidth * 2 + 2;
    const minX = Math.min(...pts.map((p) => p[0])), minY = Math.min(...pts.map((p) => p[1]));
    const maxX = Math.max(...pts.map((p) => p[0])), maxY = Math.max(...pts.map((p) => p[1]));
    const x = Math.round(minX - pad), y = Math.round(minY - pad);
    const w = Math.max(20, Math.ceil(maxX - minX + pad * 2)), h = Math.max(20, Math.ceil(maxY - minY + pad * 2));
    const data: BoardInkData = {
      width: penWidth,
      vw: w,
      vh: h,
      strokes: strokes.map((st) => st.map(([px, py]) => [Math.round((px - x) * 10) / 10, Math.round((py - y) * 10) / 10])),
    };
    await addElements([{ kind: 'ink', x, y, w, h, text: JSON.stringify(data), color: penColor || undefined }], { label: 'draw', select: false });
  };

  function toggleDrawMode(on = !drawMode) {
    if (!on) void commitInk.current();
    setDrawMode(on);
    setSelected(new Set());
    setSelectedConn(null);
    setEditingId(null);
    containerRef.current?.focus({ preventScroll: true });
  }

  useEffect(() => () => void commitInk.current(), []);

  function onDrawDown(e: RPointerEvent) {
    if (e.button !== 0) return; // middle-drag still pans
    e.preventDefault();
    e.stopPropagation();
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    if (inkTimer.current) clearTimeout(inkTimer.current);
    const p = boardPoint(e.clientX, e.clientY);
    liveStrokeRef.current = [[p.x, p.y]];
    setLiveStroke(liveStrokeRef.current);
  }

  function onDrawMove(e: RPointerEvent) {
    const stroke = liveStrokeRef.current;
    if (!stroke) return;
    const p = boardPoint(e.clientX, e.clientY);
    const last = stroke[stroke.length - 1];
    if (Math.hypot(p.x - last[0], p.y - last[1]) < 1.5 / viewRef.current.zoom) return;
    liveStrokeRef.current = [...stroke, [p.x, p.y]];
    setLiveStroke(liveStrokeRef.current);
  }

  function onDrawUp() {
    const stroke = liveStrokeRef.current;
    if (!stroke) return;
    liveStrokeRef.current = null;
    setLiveStroke(null);
    inkDraftRef.current = [...inkDraftRef.current, stroke];
    setInkDraft(inkDraftRef.current);
    if (inkTimer.current) clearTimeout(inkTimer.current);
    inkTimer.current = setTimeout(() => void commitInk.current(), INK_GROUP_MS);
  }

  // ---- deleting -----------------------------------------------------------------------

  async function deleteSelection() {
    const d = dataRef.current;
    if (!d) return;
    try {
      if (selected.size) {
        const els = d.elements.filter((e) => selected.has(e.id));
        const conns = d.connections.filter((c) => selected.has(c.fromId) || selected.has(c.toId));
        await window.tesellia.boards.deleteElements(boardId, [...selected]);
        setData({
          ...d,
          elements: d.elements.filter((e) => !selected.has(e.id)),
          connections: d.connections.filter((c) => !selected.has(c.fromId) && !selected.has(c.toId)),
        });
        setSelected(new Set());
        history.push({
          label: 'remove',
          undo: () => restore(els, conns),
          redo: () => window.tesellia.boards.deleteElements(boardId, els.map((e) => e.id)),
        });
      } else if (selectedConn) {
        const conn = d.connections.find((c) => c.id === selectedConn);
        await window.tesellia.boards.deleteConnections([selectedConn]);
        setData({ ...d, connections: d.connections.filter((c) => c.id !== selectedConn) });
        setSelectedConn(null);
        if (conn) {
          history.push({
            label: 'remove connection',
            undo: () => restore([], [conn]),
            redo: () => window.tesellia.boards.deleteConnections([conn.id]),
          });
        }
      }
    } catch (e) {
      fail(e);
    }
  }

  // ---- clipboard ------------------------------------------------------------------------

  function copySelection(e: React.ClipboardEvent) {
    const d = dataRef.current;
    if (!d || !selected.size) return false;
    const elements = d.elements.filter((x) => selected.has(x.id));
    const connections = d.connections.filter((c) => selected.has(c.fromId) && selected.has(c.toId));
    const payload: ClipboardPayload = { v: 1, elements, connections };
    e.clipboardData.setData(CLIPBOARD_TYPE, JSON.stringify(payload));
    e.clipboardData.setData(
      'text/plain',
      elements.map((x) => x.cardTitle ?? x.text ?? x.fileName ?? x.refWhiteboardName ?? '').filter(Boolean).join('\n'),
    );
    e.preventDefault();
    return true;
  }

  async function pasteElements(payload: ClipboardPayload) {
    const d = dataRef.current;
    if (!d || !payload.elements?.length) return;
    const onBoard = new Set(d.elements.flatMap((e) => (e.cardId ? [e.cardId] : [])));
    const ids = new Map<string, string>();
    const b = boundsOf(payload.elements.map((e) => ({ x: e.x, y: e.y, w: e.w, h: e.h ?? DEFAULT_H })))!;
    const target = snapPoint(lastPointer.current ? { x: lastPointer.current.x - b.w / 2, y: lastPointer.current.y - b.h / 2 } : { x: b.x + GRID * 2, y: b.y + GRID * 2 });
    let skipped = 0;
    const inputs: ElementInput[] = [];
    for (const el of payload.elements) {
      if (el.cardId && onBoard.has(el.cardId)) {
        skipped++;
        continue;
      }
      const id = crypto.randomUUID();
      ids.set(el.id, id);
      inputs.push({ ...toInput(el), id, x: el.x - b.x + target.x, y: el.y - b.y + target.y });
    }
    const created: BoardElement[] = [];
    const conns: BoardConnection[] = [];
    try {
      for (const input of inputs) created.push(await window.tesellia.boards.addElement(boardId, input));
      for (const c of payload.connections ?? []) {
        const from = ids.get(c.fromId);
        const to = ids.get(c.toId);
        if (from && to) {
          conns.push(await window.tesellia.boards.addConnection(boardId, from, to, { label: c.label, color: c.color ?? undefined, style: c.style || undefined }));
        }
      }
    } catch (e) {
      fail(e);
    }
    recordAdded('paste', created, conns);
    if (skipped) setNotice(`${skipped} card${skipped === 1 ? ' is' : 's are'} already on this board`);
    await reload();
    setSelected(new Set(created.map((e) => e.id)));
  }

  async function onPaste(e: React.ClipboardEvent) {
    if (e.target !== containerRef.current) return; // pasting into an input/editor
    const cd = e.clipboardData;
    const raw = cd.getData(CLIPBOARD_TYPE);
    const files = [...cd.files];
    const text = cd.getData('text/plain');
    e.preventDefault();
    if (raw) {
      try {
        await pasteElements(JSON.parse(raw));
      } catch (err) {
        fail(err);
      }
    } else if (files.length) {
      await importBrowserFiles(files, dropPoint());
    } else if (normalizeUrl(text)) {
      await addWebCard(normalizeUrl(text)!, dropPoint());
    } else if (text.trim()) {
      // Pasted text becomes a card (first heading or line is the title).
      try {
        const firstLine = text.trim().split('\n')[0].replace(/^#+\s*/, '').slice(0, 100);
        const card = await window.tesellia.cards.create(markdownToCard(text, firstLine, true));
        const p = dropPoint();
        await addElement({ kind: 'card', cardId: card.id, ...snapPoint({ x: p.x - 160, y: p.y - 30 }) });
      } catch (err) {
        fail(err);
      }
    }
  }

  /** Put a card on the board next to the element of `nearCardId` (or at the view center). */
  async function placeCardNear(cardId: string, nearCardId: string | null) {
    const d = dataRef.current;
    if (!d || d.elements.some((e) => e.cardId === cardId)) return;
    const near = nearCardId ? d.elements.find((e) => e.cardId === nearCardId) : undefined;
    const stacked = d.elements.filter((e) => near && e.x >= near.x + near.w && e.x < near.x + near.w + 400 && e.y >= near.y).length;
    const p = near ? { x: near.x + near.w + 48, y: near.y + stacked * 140 } : viewportCenter();
    await addElement({ kind: 'card', cardId, ...snapPoint(p) });
  }

  /** A URL becomes a web card on the board (reusing the card if the page is already saved). */
  async function addWebCard(url: string, at: Point) {
    try {
      const { card } = await webCardFor(url, undefined, { onPreview: () => void reload() });
      if (dataRef.current?.elements.some((e) => e.cardId === card.id)) {
        setNotice('That page is already on this board');
        return;
      }
      await addElement({ kind: 'card', cardId: card.id, ...snapPoint({ x: at.x - 160, y: at.y - 30 }) });
    } catch (e) {
      fail(e);
    }
  }

  // ---- panels ---------------------------------------------------------------------------

  function openCard(cardId: string) {
    setPanelFile(null);
    setPanelCard(cardId);
  }

  function openFile(el: BoardElement) {
    if (!el.fileId) return;
    const mime = el.fileMime ?? '';
    if (mime === 'application/pdf' || mime.startsWith('image/') || mime.startsWith('video/') || mime.startsWith('audio/')) {
      setPanelCard(null);
      setPanelFile({ id: el.fileId, name: el.fileName ?? 'file', mime });
    } else {
      window.tesellia.files.open(el.fileId).catch(fail);
    }
  }

  // ---- pointer interactions --------------------------------------------------------------

  const endDrag = useRef<(() => void) | null>(null);

  function startDrag(d: Drag) {
    drag.current = d;
    const onMove = (ev: PointerEvent) => dragMove(ev);
    const onUp = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      endDrag.current = null;
      dragEnd(ev);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    endDrag.current = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }

  useEffect(() => () => endDrag.current?.(), []);

  function dragMove(ev: PointerEvent) {
    const d = drag.current;
    const data = dataRef.current;
    if (!d || !data) return;
    const zoom = viewRef.current.zoom;
    const snapOn = snap !== ev.altKey; // Alt temporarily inverts snapping
    if (d.type === 'pan') {
      setView({ ...d.view, x: d.view.x - (ev.clientX - d.sx) / zoom, y: d.view.y - (ev.clientY - d.sy) / zoom });
    } else if (d.type === 'move') {
      if (!d.moved && Math.hypot(ev.clientX - d.sx, ev.clientY - d.sy) < 3) return;
      d.moved = true;
      let dx = (ev.clientX - d.sx) / zoom;
      let dy = (ev.clientY - d.sy) / zoom;
      // Smart guides: line the moved group up with nearby elements' edges and centers
      // (hold Alt to turn them off). They win over the grid on the axis they snap.
      let gx: number | null = null;
      let gy: number | null = null;
      let found: Guide[] = [];
      if (!ev.altKey) {
        const els = new Map(data.elements.map((e) => [e.id, e]));
        const group = boundsOf(
          [...d.origins].flatMap(([id, o]) => {
            const el = els.get(id);
            if (!el) return [];
            const r = rectOf(el);
            return [{ x: o.x + dx, y: o.y + dy, w: r.w, h: r.h }];
          }),
        );
        const box = containerRef.current;
        if (group && box) {
          const v = viewRef.current;
          const seen = { x: v.x - 200 / zoom, y: v.y - 200 / zoom, w: (box.clientWidth + 400) / zoom, h: (box.clientHeight + 400) / zoom };
          const others = data.elements.filter((e) => !d.origins.has(e.id) && e.kind !== 'ink').map(rectOf).filter((r) => intersects(r, seen));
          const sg = smartGuides(group, others, 6 / zoom);
          gx = sg.dx;
          gy = sg.dy;
          found = sg.guides;
        }
      }
      const o = d.origins.get(d.anchor)!;
      if (gx !== null) dx += gx;
      else if (snapOn) dx = snapValue(o.x + dx) - o.x; // snap the grabbed element; the rest follow
      if (gy !== null) dy += gy;
      else if (snapOn) dy = snapValue(o.y + dy) - o.y;
      setGuides(found);
      const patches = new Map<string, Partial<BoardElement>>();
      d.origins.forEach((o, id) => patches.set(id, { x: Math.round(o.x + dx), y: Math.round(o.y + dy) }));
      patchLocal(patches);
    } else if (d.type === 'marquee') {
      const rect = normalizeRect(d.start, boardPoint(ev.clientX, ev.clientY));
      setMarquee(rect);
      const hit = new Set(d.additive ? d.base : []);
      for (const el of data.elements) if (intersects(rect, rectOf(el))) hit.add(el.id);
      setSelected(hit);
    } else if (d.type === 'resize') {
      let w = Math.max(80, d.w + (ev.clientX - d.sx) / zoom);
      let h = Math.max(40, d.h + (ev.clientY - d.sy) / zoom);
      if (snapOn) {
        w = Math.max(GRID * 3, snapValue(w));
        h = Math.max(GRID * 2, snapValue(h));
      }
      if (d.kind === 'image' || d.kind === 'ink') h = (w * d.h) / d.w; // keep pictures and drawings in proportion
      const fixedH = d.kind === 'card' || d.kind === 'section' || d.kind === 'image' || d.kind === 'ink';
      patchLocal(new Map([[d.id, fixedH ? { w: Math.round(w), h: Math.round(h) } : { w: Math.round(w) }]]));
    } else if (d.type === 'connect') {
      setConnectTo(boardPoint(ev.clientX, ev.clientY));
    }
  }

  async function dragEnd(ev: PointerEvent) {
    const d = drag.current;
    drag.current = null;
    const data = dataRef.current;
    if (!d || !data) return;
    if (d.type === 'move') setGuides([]);
    if (d.type === 'move' && d.moved) {
      const byId = new Map(data.elements.map((e) => [e.id, e]));
      const ids = [...d.origins.keys()];
      const before = ids.map((id) => ({ id, x: d.origins.get(id)!.x, y: d.origins.get(id)!.y }));
      const after = ids.map((id) => ({ id, x: byId.get(id)!.x, y: byId.get(id)!.y }));
      await save(after);
      recordPatches('move', before, after);
    } else if (d.type === 'marquee') {
      setMarquee(null);
    } else if (d.type === 'resize') {
      const el = data.elements.find((e) => e.id === d.id);
      if (!el) return;
      const after = patchOf(el, ['w', 'h']);
      if (el.h == null) delete after.autoHeight; // text keeps following its content
      await save([after]);
      recordPatches('resize', [d.before], [after]);
    } else if (d.type === 'connect') {
      setConnectTo(null);
      const target = document
        .elementsFromPoint(ev.clientX, ev.clientY)
        .map((n) => (n as HTMLElement).closest?.('[data-element-id]') as HTMLElement | null)
        .find((n) => n && n.dataset.elementId !== d.fromId);
      const toId = target?.dataset.elementId;
      if (!toId) return;
      const exists = data.connections.some(
        (c) => (c.fromId === d.fromId && c.toId === toId) || (c.fromId === toId && c.toId === d.fromId),
      );
      if (exists) return;
      try {
        const conn = await window.tesellia.boards.addConnection(boardId, d.fromId, toId);
        setData((x) => x && { ...x, connections: [...x.connections, conn] });
        setSelected(new Set());
        setSelectedConn(conn.id);
        history.push({
          label: 'connect',
          undo: () => window.tesellia.boards.deleteConnections([conn.id]),
          redo: () => restore([], [conn]),
        });
      } catch (e) {
        fail(e);
      }
    }
  }

  function onBackgroundPointerDown(e: RPointerEvent) {
    containerRef.current?.focus({ preventScroll: true });
    if (e.button === 1 || (e.button === 0 && spaceDown)) {
      e.preventDefault();
      startDrag({ type: 'pan', sx: e.clientX, sy: e.clientY, view: viewRef.current });
      return;
    }
    if (e.button !== 0) return;
    setEditingId(null);
    setEditingConn(null);
    setSelectedConn(null);
    const additive = e.shiftKey;
    if (!additive) setSelected(new Set());
    startDrag({ type: 'marquee', start: boardPoint(e.clientX, e.clientY), additive, base: new Set(additive ? selected : []) });
  }

  // Element handlers live in a ref so memoized ElementViews never need new props for them.
  const handlers = useRef<ElementHandlers>(null!);
  handlers.current = {
    pointerDown(e, el) {
      if (e.button !== 0 || spaceDown) return; // let background pan handle it
      e.stopPropagation();
      containerRef.current?.focus({ preventScroll: true });
      if (editingId === el.id) return;
      setEditingId(null);
      setEditingConn(null);
      setSelectedConn(null);
      let next: Set<string>;
      if (e.shiftKey) {
        next = new Set(selected);
        if (next.has(el.id)) next.delete(el.id);
        else next.add(el.id);
      } else {
        next = selected.has(el.id) ? selected : new Set([el.id]);
      }
      setSelected(next);
      if (!next.has(el.id)) return;
      // Moving a section carries everything fully inside it.
      const data = dataRef.current!;
      const moving = new Set(next);
      for (const id of next) {
        const s = data.elements.find((x) => x.id === id);
        if (s?.kind !== 'section') continue;
        const sr = rectOf(s);
        for (const other of data.elements) if (other.id !== s.id && contains(sr, rectOf(other))) moving.add(other.id);
      }
      const origins = new Map<string, Point>();
      for (const x of data.elements) if (moving.has(x.id)) origins.set(x.id, { x: x.x, y: x.y });
      startDrag({ type: 'move', sx: e.clientX, sy: e.clientY, anchor: el.id, origins, moved: false });
    },
    doubleClick(el) {
      if (el.kind === 'card' && el.cardId) {
        if (el.text === 'mindmap') writeViewMode(el.cardId, 'mindmap');
        openCard(el.cardId);
      }
      else if (el.kind === 'text' || el.kind === 'section') setEditingId(el.id);
      else if (el.kind === 'whiteboard' && el.refWhiteboardId) onOpenBoard(el.refWhiteboardId);
      else if (el.kind === 'image' || el.kind === 'file') openFile(el);
      else if (el.kind === 'journal') openJournalDay(el.text);
    },
    resizeStart(e, el) {
      if (e.button !== 0) return;
      e.stopPropagation();
      const r = rectOf(el);
      startDrag({ type: 'resize', id: el.id, sx: e.clientX, sy: e.clientY, w: r.w, h: r.h, kind: el.kind, before: patchOf(el, ['w', 'h']) });
    },
    autoHeight(el) {
      if (el.kind !== 'card' || el.h == null) return;
      patchLocal(new Map([[el.id, { h: null }]]));
      save([{ id: el.id, autoHeight: true }]);
      recordPatches('auto height', [{ id: el.id, h: el.h }], [{ id: el.id, autoHeight: true }]);
    },
    connectStart(e, el) {
      if (e.button !== 0) return;
      e.stopPropagation();
      setSelected(new Set([el.id]));
      setConnectTo(boardPoint(e.clientX, e.clientY));
      startDrag({ type: 'connect', fromId: el.id });
    },
    commitText(el, text) {
      setEditingId(null);
      containerRef.current?.focus({ preventScroll: true });
      if (text === el.text) return;
      patchLocal(new Map([[el.id, { text }]]));
      save([{ id: el.id, text }]);
      recordPatches('edit text', [{ id: el.id, text: el.text }], [{ id: el.id, text }]);
    },
    measured(id, w, h) {
      setSizes((s) => (s[id]?.w === w && s[id]?.h === h ? s : { ...s, [id]: { w, h } }));
    },
  };

  // Wheel: pan, or zoom with Ctrl/⌘ (also what trackpad pinch sends). Needs a non-passive listener.
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if ((e.target as HTMLElement).closest('.board-panel, .t-modal-backdrop, .library-drawer')) return;
      e.preventDefault();
      const v = viewRef.current;
      if (e.ctrlKey || e.metaKey) {
        const p = localPoint(e.clientX, e.clientY);
        setView(zoomAt(v, v.zoom * Math.exp(-e.deltaY * 0.0025), p.x, p.y));
      } else {
        const dx = e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX;
        const dy = e.shiftKey && !e.deltaX ? 0 : e.deltaY;
        setView({ ...v, x: v.x + dx / v.zoom, y: v.y + dy / v.zoom });
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  // ---- keyboard ------------------------------------------------------------------------------

  function zoomBy(factor: number) {
    const el = containerRef.current!;
    setView((v) => zoomAt(v, v.zoom * factor, el.clientWidth / 2, el.clientHeight / 2));
  }

  /** Smoothly move the view (presentation). */
  function animateTo(target: View, ms = 380) {
    if (animRef.current) cancelAnimationFrame(animRef.current);
    const from = viewRef.current;
    const t0 = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - t0) / ms);
      const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
      setView({ x: from.x + (target.x - from.x) * e, y: from.y + (target.y - from.y) * e, zoom: from.zoom + (target.zoom - from.zoom) * e });
      animRef.current = t < 1 ? requestAnimationFrame(step) : null;
    };
    animRef.current = requestAnimationFrame(step);
  }
  useEffect(() => () => {
    if (animRef.current) cancelAnimationFrame(animRef.current);
  }, []);

  /** Slides: sections in reading order, or (without sections) the board's cards and items. */
  function presentationFrames(): BoardElement[] {
    const d = dataRef.current;
    if (!d) return [];
    const sections = d.elements.filter((e) => e.kind === 'section');
    const pool = sections.length ? sections : d.elements.filter((e) => e.kind !== 'ink' && e.kind !== 'text');
    return readingOrder(pool.map((e) => ({ item: e, rect: rectOf(e) })));
  }

  function showFrame(i: number) {
    const frames = presentationFrames();
    const el = containerRef.current;
    if (!frames.length || !el) return;
    const n = Math.max(0, Math.min(frames.length - 1, i));
    setPresent(n);
    animateTo(fitView(rectOf(frames[n]), el.clientWidth, el.clientHeight, 48, 2.5));
  }

  function startPresenting() {
    if (!presentationFrames().length) return;
    setPanelCard(null);
    setPanelFile(null);
    setSelected(new Set());
    setSelectedConn(null);
    if (drawMode) toggleDrawMode(false);
    document.documentElement.requestFullscreen?.().catch(() => {});
    // Wait for the full-window layout before fitting the first slide.
    setPresent(0);
    requestAnimationFrame(() => requestAnimationFrame(() => showFrame(0)));
    containerRef.current?.focus({ preventScroll: true });
  }

  function stopPresenting() {
    setPresent(null);
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    requestAnimationFrame(() => fit());
  }

  // In full screen the browser keeps Esc for itself (to leave full screen): when full
  // screen ends while presenting, stop presenting too.
  const presentingRef = useRef(false);
  presentingRef.current = present !== null;
  useEffect(() => {
    const onChange = () => {
      if (!document.fullscreenElement && presentingRef.current) {
        setPresent(null);
        requestAnimationFrame(() => fit());
      }
    };
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Line up or space out the selected elements. */
  function arrange(label: string, positions: Map<string, Point>) {
    const d = dataRef.current;
    if (!d) return;
    const byIdNow = new Map(d.elements.map((e) => [e.id, e]));
    const before: ElementPatch[] = [];
    const after: ElementPatch[] = [];
    positions.forEach((p, id) => {
      const el = byIdNow.get(id);
      if (!el || (el.x === p.x && el.y === p.y)) return;
      before.push({ id, x: el.x, y: el.y });
      after.push({ id, x: p.x, y: p.y });
    });
    if (!after.length) return;
    patchLocal(new Map(after.map((a) => [a.id, { x: a.x!, y: a.y! }])));
    void save(after);
    recordPatches(label, before, after);
  }

  const selectedRects = () => {
    const d = dataRef.current;
    const out = new Map<string, Rect>();
    for (const el of d?.elements ?? []) if (selected.has(el.id)) out.set(el.id, rectOf(el));
    return out;
  };
  const align = (mode: AlignMode) => arrange('align', alignRects(selectedRects(), mode));
  const distribute = (axis: 'x' | 'y') => arrange('distribute', distributeRects(selectedRects(), axis));

  /** Zoom in on what is selected (e.g. one section) so it fills the view. */
  function zoomToSelection() {
    const el = containerRef.current;
    const b = boundsOf([...selectedRects().values()]);
    if (el && b) setView(fitView(b, el.clientWidth, el.clientHeight));
  }

  function fit() {
    const el = containerRef.current;
    const d = dataRef.current;
    if (!el || !d) return;
    const b = boundsOf(d.elements.map(rectOf));
    if (b) setView(fitView(b, el.clientWidth, el.clientHeight));
  }

  function onKeyDown(e: React.KeyboardEvent) {
    const t = e.target as HTMLElement;
    if (present !== null) {
      const next = ['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'Enter'].includes(e.key);
      const prev = ['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace'].includes(e.key);
      if (next || prev || e.key === 'Escape' || e.key === 'Home' || e.key === 'End') e.preventDefault();
      if (next) showFrame(present + 1);
      else if (prev) showFrame(present - 1);
      else if (e.key === 'Home') showFrame(0);
      else if (e.key === 'End') showFrame(presentationFrames().length - 1);
      else if (e.key === 'Escape') stopPresenting();
      return;
    }
    if (t !== containerRef.current) return; // typing in an input/editor inside the canvas
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    if (mod && k === 'z') {
      e.preventDefault();
      if (e.shiftKey) redo();
      else undo();
    } else if (mod && k === 'y') {
      e.preventDefault();
      redo();
    } else if (e.key === ' ') {
      e.preventDefault();
      setSpaceDown(true);
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      deleteSelection();
    } else if (e.key === 'Escape') {
      if (drawMode) toggleDrawMode(false);
      setSelected(new Set());
      setSelectedConn(null);
    } else if (!mod && k === 'p') {
      toggleDrawMode();
    } else if (mod && k === 'a') {
      e.preventDefault();
      setSelected(new Set(data?.elements.map((x) => x.id)));
    } else if (!mod && (e.key === '+' || e.key === '=')) zoomBy(1.2);
    else if (!mod && e.key === '-') zoomBy(1 / 1.2);
    else if (!mod && e.key === '0') {
      const el = containerRef.current!;
      setView((v) => zoomAt(v, 1, el.clientWidth / 2, el.clientHeight / 2));
    } else if (!mod && e.key === '1') fit();
    else if (!mod && e.key.toLowerCase() === 'f' && selected.size) zoomToSelection();
    else if (!mod && k === 'g') setSnap((s) => !s);
    else if (!mod && k === 'm') setMinimap((m) => !m);
    else if (e.key === 'Enter' && selected.size === 1) {
      const el = data?.elements.find((x) => selected.has(x.id));
      if (el) handlers.current.doubleClick(el);
    }
  }

  // ---- derived render data -----------------------------------------------------------------------

  const elements = data?.elements ?? [];
  const sections = useMemo(() => elements.filter((e) => e.kind === 'section'), [elements]);
  const others = useMemo(() => elements.filter((e) => e.kind !== 'section'), [elements]);
  const byId = useMemo(() => new Map(elements.map((e) => [e.id, e])), [elements]);
  const cardsOnBoard = useMemo(() => new Set(elements.flatMap((e) => (e.cardId ? [e.cardId] : []))), [elements]);
  const singleSelected = selected.size === 1 ? byId.get([...selected][0]) : undefined;

  const lines = (data?.connections ?? []).flatMap((c) => {
    const a = byId.get(c.fromId);
    const b = byId.get(c.toId);
    if (!a || !b) return [];
    return [{ conn: c, ...connectorLine(rectOf(a), rectOf(b)) }];
  });

  const grid = GRID * view.zoom;
  const worldTransform = `translate(${-view.x * view.zoom}px, ${-view.y * view.zoom}px) scale(${view.zoom})`;

  async function setColor(color: string) {
    const d = dataRef.current;
    if (!d) return;
    if (selectedConn) {
      const conn = d.connections.find((c) => c.id === selectedConn);
      if (!conn) return;
      setData({ ...d, connections: d.connections.map((c) => (c.id === selectedConn ? { ...c, color: color || null } : c)) });
      window.tesellia.boards.updateConnection(conn.id, undefined, color).catch(fail);
      history.push({
        label: 'color',
        undo: () => window.tesellia.boards.updateConnection(conn.id, undefined, conn.color ?? ''),
        redo: () => window.tesellia.boards.updateConnection(conn.id, undefined, color),
      });
      return;
    }
    const els = d.elements.filter((e) => selected.has(e.id));
    patchLocal(new Map(els.map((e) => [e.id, { color: color || null }])));
    const after = els.map((e) => ({ id: e.id, color }));
    save(after);
    recordPatches('color', els.map((e) => patchOf(e, ['color'])), after);
  }

  /** Change the selected connection's line, arrows or width. */
  function setConnStyle(patch: ConnectionStyle) {
    const d = dataRef.current;
    const conn = d?.connections.find((c) => c.id === selectedConn);
    if (!d || !conn) return;
    const next = JSON.stringify({ ...parseConnStyle(conn.style), ...patch });
    setData({ ...d, connections: d.connections.map((c) => (c.id === conn.id ? { ...c, style: next } : c)) });
    window.tesellia.boards.updateConnection(conn.id, undefined, undefined, next).catch(fail);
    history.push({
      label: 'line style',
      undo: () => window.tesellia.boards.updateConnection(conn.id, undefined, undefined, conn.style || ''),
      redo: () => window.tesellia.boards.updateConnection(conn.id, undefined, undefined, next),
    });
  }

  async function commitConnLabel(conn: BoardConnection, label: string) {
    setEditingConn(null);
    containerRef.current?.focus({ preventScroll: true });
    if (label === conn.label) return;
    setData((d) => d && { ...d, connections: d.connections.map((c) => (c.id === conn.id ? { ...c, label } : c)) });
    window.tesellia.boards.updateConnection(conn.id, label).catch(fail);
    history.push({
      label: 'label',
      undo: () => window.tesellia.boards.updateConnection(conn.id, conn.label),
      redo: () => window.tesellia.boards.updateConnection(conn.id, label),
    });
  }

  async function commitName() {
    if (!data || name.trim() === data.board.name) return;
    try {
      await window.tesellia.boards.rename(boardId, name);
      setData({ ...data, board: { ...data.board, name: name.trim() } });
      onRenamed();
    } catch (e) {
      fail(e);
    }
  }

  function onDragOver(e: React.DragEvent) {
    const types = [...e.dataTransfer.types];
    if (!types.includes('Files') && !types.includes(CARD_DRAG_TYPE) && !types.includes(HIGHLIGHT_DRAG_TYPE) && !types.includes(JOURNAL_DRAG_TYPE) && !types.includes('text/uri-list')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    setDropping(true);
  }

  async function addJournalDay(date: string, at: Point) {
    if (dataRef.current?.elements.some((x) => x.kind === 'journal' && x.text === date)) {
      setNotice('That journal day is already on this board');
      return;
    }
    await addElement({ kind: 'journal', text: date, ...snapPoint({ x: at.x - 180, y: at.y - 30 }) });
  }

  async function onDrop(e: React.DragEvent) {
    setDropping(false);
    const journalDate = e.dataTransfer.getData(JOURNAL_DRAG_TYPE);
    if (journalDate) {
      e.preventDefault();
      await addJournalDay(journalDate, boardPoint(e.clientX, e.clientY)).catch(fail);
      return;
    }
    const cardId = e.dataTransfer.getData(CARD_DRAG_TYPE);
    const hlRaw = e.dataTransfer.getData(HIGHLIGHT_DRAG_TYPE);
    const files = [...e.dataTransfer.files];
    const droppedUrl = !files.length ? normalizeUrl(e.dataTransfer.getData('text/uri-list').split('\n').find((l) => l && !l.startsWith('#')) ?? '') : null;
    if (!cardId && !hlRaw && !files.length && !droppedUrl) return;
    e.preventDefault();
    const p = boardPoint(e.clientX, e.clientY);
    if (droppedUrl && !cardId && !hlRaw) {
      await addWebCard(droppedUrl, p);
      return;
    }
    if (hlRaw) {
      // A PDF highlight dragged from the reader: reuse its card or make one.
      try {
        const { id, cardId: pdfCardId } = JSON.parse(hlRaw) as { id: string; cardId: string };
        const h = (await window.tesellia.highlights.list(pdfCardId)).find((x) => x.id === id);
        const pdfCard = await window.tesellia.cards.get(pdfCardId);
        if (!h || !pdfCard) return;
        let target = h.derivedCardId ? await window.tesellia.cards.get(h.derivedCardId) : null;
        if (!target || target.trashedAt) target = await makeCardFromHighlight(h, pdfCard);
        if (dataRef.current?.elements.some((x) => x.cardId === target!.id)) {
          setNotice('That highlight\'s card is already on this board');
          return;
        }
        await addElement({ kind: 'card', cardId: target.id, ...snapPoint({ x: p.x - 160, y: p.y - 30 }) });
      } catch (err) {
        fail(err);
      }
    } else if (cardId) {
      await addElement({ kind: 'card', cardId, ...snapPoint({ x: p.x - 160, y: p.y - 30 }) });
    } else {
      await importBrowserFiles(files, { x: p.x - 100, y: p.y - 60 });
    }
  }

  return (
    <div className={`board-wrap ${present !== null ? 'presenting' : ''}`}>
      {drawer && <LibraryDrawer onBoard={cardsOnBoard} onAdd={(c) => addExisting(c)} onClose={() => setDrawer(false)} />}
      <div
        ref={containerRef}
        className={`board ${spaceDown ? 'panning' : ''} ${dropping ? 'dropping' : ''}`}
        tabIndex={0}
        style={{ backgroundSize: `${grid}px ${grid}px`, backgroundPosition: `${-view.x * view.zoom}px ${-view.y * view.zoom}px` }}
        onPointerDown={onBackgroundPointerDown}
        onPointerMove={(e) => (lastPointer.current = boardPoint(e.clientX, e.clientY))}
        onPointerLeave={() => (lastPointer.current = null)}
        onDoubleClick={(e) => {
          if ((e.target as HTMLElement).closest('[data-element-id], .board-ui, .conn-label')) return;
          newCardAt(boardPoint(e.clientX, e.clientY));
        }}
        onKeyDown={onKeyDown}
        onKeyUp={(e) => e.key === ' ' && setSpaceDown(false)}
        onBlur={() => setSpaceDown(false)}
        onCopy={(e) => e.target === containerRef.current && copySelection(e)}
        onCut={(e) => {
          if (e.target === containerRef.current && copySelection(e)) deleteSelection();
        }}
        onPaste={onPaste}
        onDragOver={onDragOver}
        onDragLeave={() => setDropping(false)}
        onDrop={onDrop}
      >
        <BoardZoomContext.Provider value={zoomBucket(view.zoom)}>
        <div className="board-world" style={{ transform: worldTransform }}>
          {sections.map((el) => (
            <ElementView key={el.id} el={el} selected={selected.has(el.id)} editing={editingId === el.id} handlers={handlers} />
          ))}

          <svg className="board-links" width="1" height="1">
            <defs>
              <marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                <path d="M0,0 L10,5 L0,10 z" fill="context-stroke" />
              </marker>
            </defs>
            {lines.map(({ conn, from, to }) => {
              const st = parseConnStyle(conn.style);
              const arrows = st.arrows ?? 'end';
              return (
              <g key={conn.id} className={`conn ${selectedConn === conn.id ? 'selected' : ''}`} style={conn.color ? { color: conn.color } : undefined}>
                <line
                  className={`conn-line line-${st.line ?? 'solid'}`}
                  x1={from.x}
                  y1={from.y}
                  x2={to.x}
                  y2={to.y}
                  data-arrows={arrows}
                  style={st.width ? { strokeWidth: st.width } : undefined}
                  markerEnd={arrows === 'end' || arrows === 'both' ? 'url(#arrow)' : undefined}
                  markerStart={arrows === 'start' || arrows === 'both' ? 'url(#arrow)' : undefined}
                />
                <line
                  className="conn-hit"
                  x1={from.x}
                  y1={from.y}
                  x2={to.x}
                  y2={to.y}
                  data-conn-id={conn.id}
                  onPointerDown={(e) => {
                    if (e.button !== 0) return;
                    e.stopPropagation();
                    containerRef.current?.focus({ preventScroll: true });
                    setSelected(new Set());
                    setSelectedConn(conn.id);
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    setEditingConn(conn.id);
                  }}
                />
              </g>
              );
            })}
            {connectTo && singleSelected && (() => {
              const a = rectOf(singleSelected);
              return <line className="conn-line conn-preview" x1={center(a).x} y1={center(a).y} x2={connectTo.x} y2={connectTo.y} />;
            })()}
          </svg>

          {others.map((el) => (
            <ElementView key={el.id} el={el} selected={selected.has(el.id)} editing={editingId === el.id} handlers={handlers} />
          ))}

          {lines.map(({ conn, from, to }) =>
            conn.label || editingConn === conn.id ? (
              <div
                key={`label-${conn.id}`}
                className={`conn-label ${selectedConn === conn.id ? 'selected' : ''}`}
                style={{ left: (from.x + to.x) / 2, top: (from.y + to.y) / 2 }}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  setSelected(new Set());
                  setSelectedConn(conn.id);
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  setEditingConn(conn.id);
                }}
              >
                {editingConn === conn.id ? (
                  <input
                    autoFocus
                    defaultValue={conn.label}
                    placeholder="label"
                    onPointerDown={(e) => e.stopPropagation()}
                    onBlur={(e) => commitConnLabel(conn, e.target.value)}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      if (e.key === 'Enter') commitConnLabel(conn, e.currentTarget.value);
                      if (e.key === 'Escape') commitConnLabel(conn, conn.label);
                    }}
                  />
                ) : (
                  conn.label
                )}
              </div>
            ) : null,
          )}

          {marquee && (
            <div className="marquee" style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h }} />
          )}

          {guides.length > 0 && (
            <svg className="board-guides" width="1" height="1">
              {guides.map((g, i) =>
                g.axis === 'x' ? (
                  <line key={i} x1={g.at} x2={g.at} y1={g.from - 16} y2={g.to + 16} vectorEffect="non-scaling-stroke" />
                ) : (
                  <line key={i} y1={g.at} y2={g.at} x1={g.from - 16} x2={g.to + 16} vectorEffect="non-scaling-stroke" />
                ),
              )}
            </svg>
          )}

          {(inkDraft.length > 0 || liveStroke) && (
            <svg className="board-ink-draft" width="1" height="1" style={{ color: penColor || undefined }}>
              {[...inkDraft, ...(liveStroke ? [liveStroke] : [])].map((st, i) => (
                <polyline key={i} points={strokePoints(st)} strokeWidth={penWidth} />
              ))}
            </svg>
          )}
        </div>
        </BoardZoomContext.Provider>

        {drawMode && (
          <div className="board-draw-layer" onPointerDown={onDrawDown} onPointerMove={onDrawMove} onPointerUp={onDrawUp} onPointerCancel={onDrawUp} />
        )}

        {/* ---- overlays ---- */}
        <div className="board-ui board-toolbar" onPointerDown={(e) => e.stopPropagation()}>
          <input
            className="board-name"
            value={name}
            placeholder="Untitled board"
            onChange={(e) => setName(e.target.value)}
            onBlur={commitName}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            }}
          />
          <button className="btn btn-default btn-small" title="Undo (Ctrl+Z)" disabled={!history.canUndo} onClick={undo}>
            ↶
          </button>
          <button className="btn btn-default btn-small" title="Redo (Ctrl+Shift+Z)" disabled={!history.canRedo} onClick={redo}>
            ↷
          </button>
          <span className="toolbar-sep" />
          <button className={`btn btn-default btn-small ${drawMode ? 'active' : ''}`} title="Draw freehand (P) · Esc to stop" onClick={() => toggleDrawMode()}>
            ✎ Draw
          </button>
          {drawMode && (
            <span className="pen-palette">
              {COLORS.map((c) => (
                <button
                  key={c || 'default'}
                  className={`swatch ${c ? '' : 'swatch-ink'} ${penColor === c ? 'current' : ''}`}
                  style={c ? { background: c } : undefined}
                  title={c || 'Ink'}
                  onClick={() => setPenColor(c)}
                />
              ))}
              {PEN_WIDTHS.map((w) => (
                <button key={w} className={`pen-width ${penWidth === w ? 'current' : ''}`} title={`${w}px`} onClick={() => setPenWidth(w)}>
                  <span style={{ height: w, width: 14 }} />
                </button>
              ))}
            </span>
          )}
          <span className="toolbar-sep" />
          <button className="btn btn-default btn-small" title="New card (or double-click the board)" onClick={() => newCardAt(viewportCenter())}>
            + Card
          </button>
          <button className={`btn btn-default btn-small ${drawer ? 'active' : ''}`} title="Card library: drag cards onto the board" onClick={() => setDrawer((d) => !d)}>
            Cards
          </button>
          <button className="btn btn-default btn-small" title="Add an existing card by searching" onClick={() => setPicker(true)}>
            Add card…
          </button>
          <button className="btn btn-default btn-small" title="Import images, PDFs, Markdown… (or drop/paste files on the board)" onClick={importFromDialog}>
            Import…
          </button>
          <button
            className="btn btn-default btn-small"
            onClick={() => {
              const c = viewportCenter();
              addElement({ kind: 'text', ...snapPoint({ x: c.x - 100, y: c.y - 20 }), w: 200, text: '' }, { edit: true });
            }}
          >
            + Text
          </button>
          <button
            className="btn btn-default btn-small"
            onClick={() => {
              const c = viewportCenter();
              addElement({ kind: 'section', ...snapPoint({ x: c.x - 320, y: c.y - 200 }), w: 648, h: 408, text: 'Section' }, { edit: true });
            }}
          >
            + Section
          </button>
          <button className="btn btn-default btn-small" title="Export the whole board as a PNG image" onClick={exportPng}>
            PNG
          </button>
          <button className="btn btn-default btn-small" title="Present the board: one section (or card) per slide · arrows to move · Esc to stop" onClick={startPresenting}>
            ▶ Present
          </button>
          <button className="btn btn-default btn-small" title="New mind map card" onClick={addMindMap}>
            + Mind map
          </button>
          <button className="btn btn-default btn-small" title="Today's journal on this board (or drag a day from the journal)" onClick={() => addJournalDay(isoDate(new Date()), viewportCenter()).catch(fail)}>
            + Journal
          </button>
          <button className="btn btn-default btn-small" title="Nested whiteboard" onClick={addSubBoard}>
            + Board
          </button>
        </div>

        <div className="board-bottom">
        {(selected.size > 0 || selectedConn) && (
          <div className="board-ui selection-bar" onPointerDown={(e) => e.stopPropagation()}>
            <span className="muted small">{selectedConn ? 'connection' : `${selected.size} selected`}</span>
            {COLORS.map((c) => (
              <button
                key={c || 'none'}
                className={`swatch ${c ? '' : 'swatch-none'}`}
                style={c ? { background: c } : undefined}
                title={c || 'No color'}
                onClick={() => setColor(c)}
              />
            ))}
            {singleSelected?.kind === 'card' && (
              <button className="btn btn-ghost btn-small" onClick={() => openCard(singleSelected.cardId!)}>
                Open
              </button>
            )}
            {selected.size > 0 && (
              <button className="btn btn-ghost btn-small" title="Zoom in on the selection (F)" onClick={zoomToSelection} data-zoom-selection>
                ⤢ Zoom
              </button>
            )}
            {singleSelected?.kind === 'card' && singleSelected.cardUrl && (
              <button className="btn btn-ghost btn-small" title="Show the interactive page inside the card" onClick={() => toggleLiveDisplay(singleSelected)}>
                {singleSelected.text === 'live' ? 'Preview' : 'Live page'}
              </button>
            )}
            {singleSelected?.kind === 'card' && !singleSelected.cardFileId && !singleSelected.cardUrl && (
              <button className="btn btn-ghost btn-small" title="Show this card as a mind map on the board" onClick={() => toggleMindMapDisplay(singleSelected)}>
                {singleSelected.text === 'mindmap' ? 'Show as text' : 'Mind map'}
              </button>
            )}
            {(singleSelected?.kind === 'file' || singleSelected?.kind === 'image') && (
              <button className="btn btn-ghost btn-small" title="Open with the system app" onClick={() => window.tesellia.files.open(singleSelected.fileId!).catch(fail)}>
                Open externally
              </button>
            )}
            {selected.size >= 2 && (
              <span className="align-tools">
                {(
                  [
                    ['left', '⇤', 'Align left edges'],
                    ['hcenter', '↔', 'Align centers horizontally'],
                    ['right', '⇥', 'Align right edges'],
                    ['top', '⤒', 'Align top edges'],
                    ['vcenter', '↕', 'Align centers vertically'],
                    ['bottom', '⤓', 'Align bottom edges'],
                  ] as const
                ).map(([mode, label, title]) => (
                  <button key={mode} className="btn btn-ghost btn-small align-btn" data-align={mode} title={title} onClick={() => align(mode)}>
                    {label}
                  </button>
                ))}
                {selected.size >= 3 && (
                  <>
                    <button className="btn btn-ghost btn-small align-btn" data-distribute="x" title="Distribute horizontally (equal gaps)" onClick={() => distribute('x')}>
                      ⋯
                    </button>
                    <button className="btn btn-ghost btn-small align-btn" data-distribute="y" title="Distribute vertically (equal gaps)" onClick={() => distribute('y')}>
                      ⋮
                    </button>
                  </>
                )}
              </span>
            )}
            {selectedConn && (() => {
              const st = parseConnStyle(data?.connections.find((c) => c.id === selectedConn)?.style);
              const opt = <K extends keyof ConnectionStyle>(key: K, value: ConnectionStyle[K], label: string, title: string, current: ConnectionStyle[K]) => (
                <button key={String(value)} className={`btn btn-ghost btn-small conn-opt ${current === value ? 'active' : ''}`} title={title} data-conn={`${key}-${value}`} onClick={() => setConnStyle({ [key]: value } as ConnectionStyle)}>
                  {label}
                </button>
              );
              return (
                <span className="conn-style">
                  {opt('line', 'solid', '—', 'Solid line', st.line ?? 'solid')}
                  {opt('line', 'dashed', '╌', 'Dashed line', st.line ?? 'solid')}
                  {opt('line', 'dotted', '┈', 'Dotted line', st.line ?? 'solid')}
                  {opt('arrows', 'end', '→', 'Arrow at the end', st.arrows ?? 'end')}
                  {opt('arrows', 'both', '↔', 'Arrows at both ends', st.arrows ?? 'end')}
                  {opt('arrows', 'start', '←', 'Arrow at the start', st.arrows ?? 'end')}
                  {opt('arrows', 'none', '–', 'No arrows', st.arrows ?? 'end')}
                  {opt('width', 1.5, '1', 'Thin', st.width ?? 1.5)}
                  {opt('width', 3, '2', 'Medium', st.width ?? 1.5)}
                  {opt('width', 5, '3', 'Thick', st.width ?? 1.5)}
                </span>
              );
            })()}
            {selectedConn && (
              <button className="btn btn-ghost btn-small" onClick={() => setEditingConn(selectedConn)}>
                Label
              </button>
            )}
            <button className="btn btn-ghost btn-error btn-small" title="Remove from board (Delete)" onClick={deleteSelection}>
              Remove
            </button>
          </div>
        )}

        <div className="board-ui zoom-bar" onPointerDown={(e) => e.stopPropagation()}>
          <button className={`btn btn-ghost btn-small ${snap ? 'active' : ''}`} title="Snap to grid (G) · hold Alt to invert" onClick={() => setSnap((s) => !s)}>
            # Snap
          </button>
          <button className="btn btn-ghost btn-small" title="Zoom out (-)" onClick={() => zoomBy(1 / 1.2)}>
            −
          </button>
          <button
            className="btn btn-ghost btn-small zoom-value"
            title="Reset to 100% (0)"
            onClick={() => {
              const el = containerRef.current!;
              setView((v) => zoomAt(v, 1, el.clientWidth / 2, el.clientHeight / 2));
            }}
          >
            {Math.round(view.zoom * 100)}%
          </button>
          <button className="btn btn-ghost btn-small" title="Zoom in (+)" onClick={() => zoomBy(1.2)}>
            +
          </button>
          <button className="btn btn-ghost btn-small" title="Fit everything (1)" onClick={fit}>
            Fit
          </button>
          <button className={`btn btn-ghost btn-small ${minimap ? 'active' : ''}`} title="Minimap (M)" onClick={() => setMinimap((m) => !m)}>
            Map
          </button>
        </div>
        </div>

        {minimap && present === null && data && data.elements.length > 0 && containerRef.current && (() => {
          const box = containerRef.current;
          const seen = { x: view.x, y: view.y, w: box.clientWidth / view.zoom, h: box.clientHeight / view.zoom };
          return (
            <div className="board-ui board-minimap" onPointerDown={(e) => e.stopPropagation()} title="Click or drag to move the view">
              <BoardMini
                elements={data.elements}
                connections={data.connections}
                rectOf={rectOf}
                width={200}
                height={140}
                viewport={seen}
                onPoint={(p) => setView((v) => ({ ...v, x: p.x - box.clientWidth / 2 / v.zoom, y: p.y - box.clientHeight / 2 / v.zoom }))}
              />
            </div>
          );
        })()}

        {present !== null && (() => {
          const frames = presentationFrames();
          const f = frames[present];
          const title = f ? (f.kind === 'card' ? f.cardTitle || 'Untitled' : f.kind === 'whiteboard' ? f.refWhiteboardName ?? '' : f.text.split('\n')[0]) : '';
          return (
            <>
              <div className="present-shield" onPointerDown={(e) => (e.stopPropagation(), e.button === 0 && showFrame(present + 1))} />
              <div className="board-ui present-bar" onPointerDown={(e) => e.stopPropagation()}>
                <button className="btn btn-ghost btn-small" title="Previous (←)" disabled={present === 0} onClick={() => showFrame(present - 1)}>
                  ‹
                </button>
                <span className="present-count">
                  {present + 1} / {frames.length}
                </span>
                <span className="present-title">{title}</span>
                <button className="btn btn-ghost btn-small" title="Next (→)" disabled={present >= frames.length - 1} onClick={() => showFrame(present + 1)}>
                  ›
                </button>
                <button className="btn btn-ghost btn-small" title="Stop presenting (Esc)" onClick={stopPresenting}>
                  × Exit
                </button>
              </div>
            </>
          );
        })()}

        {data && data.elements.length === 0 && (
          <div className="board-empty muted">
            <pre>{`double-click anywhere to create a card\ndrop or paste images and documents here\nor use the toolbar above`}</pre>
          </div>
        )}

        {error && <div className="board-ui board-error terminal-alert terminal-alert-error">{error}</div>}
        {!error && notice && <div className="board-ui board-error terminal-alert terminal-alert-primary">{notice}</div>}
      </div>

      {panelCard && (
        <aside className={`board-panel ${panelWide ? 'expanded' : ''}`} onPointerDown={(e) => e.stopPropagation()}>
          <span className="panel-buttons">
            <button className="btn btn-ghost btn-small" title={panelWide ? 'Back to the side panel' : 'Expand over the whole board'} onClick={() => setPanelWide((w) => !w)} data-panel-expand>
              {panelWide ? '⤡' : '⤢'}
            </button>
            <button
              className="btn btn-ghost btn-small panel-close"
              title="Close"
              onClick={() => {
                setPanelCard(null);
                reload();
              }}
            >
              ×
            </button>
          </span>
          <CardView
            key={panelCard}
            id={panelCard}
            onSaved={reload}
            onTrashed={() => {
              setPanelCard(null);
              reload();
            }}
            onCardCreated={(id) => placeCardNear(id, panelCard)}
            onOpenCard={openCard}
          />
        </aside>
      )}

      {panelFile && (
        <aside className={`board-panel file-panel ${panelWide ? 'expanded' : ''}`} onPointerDown={(e) => e.stopPropagation()}>
          <header className="file-panel-head">
            <span className="t-card-title" title={panelFile.name}>
              {panelFile.name}
            </span>
            <button className="btn btn-ghost btn-small" onClick={() => window.tesellia.files.open(panelFile.id).catch(fail)}>
              Open externally
            </button>
            <button className="btn btn-ghost btn-small" onClick={() => window.tesellia.files.reveal(panelFile.id).catch(fail)}>
              Show in folder
            </button>
            <button className="btn btn-ghost btn-small" title={panelWide ? 'Back to the side panel' : 'Expand over the whole board'} onClick={() => setPanelWide((w) => !w)}>
              {panelWide ? '⤡' : '⤢'}
            </button>
            <button className="btn btn-ghost btn-small" title="Close" onClick={() => setPanelFile(null)}>
              ×
            </button>
          </header>
          <div className="file-panel-body">
            {panelFile.mime === 'application/pdf' && <iframe title={panelFile.name} src={fileUrl(panelFile.id)} />}
            {panelFile.mime.startsWith('image/') && <img src={fileUrl(panelFile.id)} alt={panelFile.name} />}
            {panelFile.mime.startsWith('video/') && <video src={fileUrl(panelFile.id)} controls />}
            {panelFile.mime.startsWith('audio/') && <audio src={fileUrl(panelFile.id)} controls />}
          </div>
        </aside>
      )}

      {picker && <CardPicker exclude={cardsOnBoard} onPick={addExisting} onClose={() => setPicker(false)} />}
    </div>
  );
}
