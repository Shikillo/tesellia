// One element on the board. Memoized: panning/zooming never re-renders elements.
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type PointerEvent } from 'react';
import { PdfPreview } from './PdfPreview';
import { MindMap } from '../mindmap/MindMap';
import { docToTree } from '../mindmap/tree';
import { parseWebMeta } from '../web/webCards';
import { WebView } from '../web/WebView';
import { enhanceStaticHtml } from '../editor/staticRender';
import type { BoardElement, BoardInkData } from '../tesellia';
import { docToHtml } from '../editor/extensions';
import { fileUrl, formatBytes } from '../files';
import { shortDate } from '../journalShared';
import { ProgramFrame } from '../programs/ProgramFrame';
import type { Program } from '../tesellia';

export interface ElementHandlers {
  pointerDown(e: PointerEvent, el: BoardElement): void;
  doubleClick(el: BoardElement): void;
  resizeStart(e: PointerEvent, el: BoardElement): void;
  autoHeight(el: BoardElement): void;
  connectStart(e: PointerEvent, el: BoardElement): void;
  commitText(el: BoardElement, text: string): void;
  measured(id: string, w: number, h: number): void;
}

interface Props {
  el: BoardElement;
  selected: boolean;
  editing: boolean;
  handlers: MutableRefObject<ElementHandlers>;
}

export const ElementView = memo(function ElementView({ el, selected, editing, handlers }: Props) {
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const report = () => handlers.current.measured(el.id, node.offsetWidth, node.offsetHeight);
    report();
    const ro = new ResizeObserver(report);
    ro.observe(node);
    return () => ro.disconnect();
  }, [el.id, handlers]);

  const style: React.CSSProperties = {
    left: el.x,
    top: el.y,
    width: el.w,
    height: el.h ?? undefined,
    ['--el-color' as string]: el.color ?? undefined,
  };

  const className = ['el', `el-${el.kind}`, selected && 'selected', el.h != null && 'fixed-h', el.color && 'colored', el.kind === 'card' && el.text === 'mindmap' && 'as-mindmap', el.kind === 'card' && el.text === 'live' && 'as-live', el.kind === 'card' && !!el.cardUrl && 'is-web']
    .filter(Boolean)
    .join(' ');

  return (
    <div
      ref={ref}
      className={className}
      style={style}
      data-element-id={el.id}
      onPointerDown={(e) => handlers.current.pointerDown(e, el)}
      onDoubleClick={(e) => {
        e.stopPropagation();
        handlers.current.doubleClick(el);
      }}
    >
      {el.kind === 'card' && <CardBody el={el} />}
      {el.kind === 'text' && <TextBody el={el} editing={editing} handlers={handlers} />}
      {el.kind === 'section' && <SectionTitle el={el} editing={editing} handlers={handlers} />}
      {el.kind === 'image' && el.fileId && (
        <img className="el-image-img" src={fileUrl(el.fileId)} alt={el.fileName ?? ''} draggable={false} />
      )}
      {el.kind === 'file' && <FileBody el={el} />}
      {el.kind === 'ink' && <InkBody el={el} />}
      {el.kind === 'journal' && <JournalBody date={el.text} />}
      {el.kind === 'whiteboard' && (
        <div className="el-board-body">
          <span className="el-board-icon">▦</span>
          <span className="el-board-name">{el.refWhiteboardName || 'Untitled board'}</span>
          <span className="muted small">double-click to open</span>
        </div>
      )}

      {(['right', 'left', 'top', 'bottom'] as const).map((side) => (
        <div
          key={side}
          className={`el-handle el-connect el-connect-${side}`}
          data-handle="connect"
          data-side={side}
          title="Drag to connect"
          onPointerDown={(e) => handlers.current.connectStart(e, el)}
        />
      ))}
      {selected && (
        <div
          className="el-handle el-resize"
          data-handle="resize"
          title={el.kind === 'card' ? 'Drag to resize · double-click for auto height' : 'Drag to resize'}
          onPointerDown={(e) => handlers.current.resizeStart(e, el)}
          onDoubleClick={(e) => {
            e.stopPropagation();
            handlers.current.autoHeight(el);
          }}
        />
      )}
    </div>
  );
});

/** A journal day on the board: its date and live content. */
function JournalBody({ date }: { date: string }) {
  const [html, setHtml] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const load = () =>
      window.tesellia.journal.get(date).then(
        (e) => live && setHtml(e ? docToHtml(e.content, e.plainText) : ''),
        () => live && setHtml(''),
      );
    void load();
    window.addEventListener('tesellia:data-changed', load);
    window.addEventListener('tesellia:journal-saved', load);
    return () => {
      live = false;
      window.removeEventListener('tesellia:data-changed', load);
      window.removeEventListener('tesellia:journal-saved', load);
    };
  }, [date]);
  return (
    <>
      <div className="el-card-title el-journal-title">
        <span className="kind-badge">JOURNAL</span> {shortDate(date)}
      </div>
      {html === null ? null : html ? <StaticHtml html={html} className="el-card-body el-journal-body" /> : <div className="el-card-body muted small">Nothing written this day yet.</div>}
    </>
  );
}

/** Static card content with formulas and code rendered. */
function StaticHtml({ html, className }: { html: string; className: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (ref.current) enhanceStaticHtml(ref.current);
  }, [html]);
  return <div ref={ref} className={className} dangerouslySetInnerHTML={{ __html: html }} />;
}

/** Web card on the board: site, preview image and description. */
function WebPreview({ url, meta: raw }: { url: string; meta?: string | null }) {
  const meta = useMemo(() => parseWebMeta(raw), [raw]);
  return (
    <div className="el-web-preview">
      <div className="el-web-site small">
        {meta.faviconFileId && <img className="el-web-icon" src={fileUrl(meta.faviconFileId)} alt="" draggable={false} />}
        <span>{meta.site ?? url}</span>
        {meta.archiveFileId && <span className="muted" title="An archived copy is saved in the vault"> · archived</span>}
      </div>
      {meta.screenshotFileId ? (
        <div className="el-web-shot">
          <img src={fileUrl(meta.screenshotFileId)} alt="" draggable={false} />
        </div>
      ) : (
        <>
          {meta.imageFileId && <img className="el-web-image" src={fileUrl(meta.imageFileId)} alt="" draggable={false} />}
          {meta.description && <div className="el-web-desc small">{meta.description}</div>}
        </>
      )}
    </div>
  );
}

/** The live, interactive page inside the card (drag the card by its title). */
function LiveWeb({ url }: { url: string }) {
  return (
    <div className="el-web-live" onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
      <WebView url={url} />
    </div>
  );
}

/** A card element shown as a mind map (element text = "mindmap"). */
function MindMapBody({ el }: { el: BoardElement }) {
  const root = useMemo(() => docToTree(el.cardTitle ?? '', el.cardContent ?? '').root, [el.cardTitle, el.cardContent]);
  return <MindMap root={root} fit />;
}

/** A program card on the board: the program runs inside the card. */
function ProgramBody({ el }: { el: BoardElement }) {
  const [program, setProgram] = useState<Program | null>(null);
  useEffect(() => {
    let live = true;
    const load = () => window.tesellia.programs.get(el.cardId!).then((p) => live && setProgram(p), () => {});
    void load();
    window.addEventListener('tesellia:data-changed', load);
    return () => {
      live = false;
      window.removeEventListener('tesellia:data-changed', load);
    };
  }, [el.cardId]);
  return (
    <>
      <div className="el-card-title">
        <span className="kind-badge">APP</span>
        {el.cardTitle || <span className="muted">Untitled</span>}
      </div>
      {program && (
        // Pointer input goes to the program, not to dragging the card (drag by the title).
        <div className="el-program" onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
          <ProgramFrame
            cardId={el.cardId!}
            title={el.cardTitle ?? ''}
            language={program.language}
            source={program.source}
            css={program.css}
            data={program.data}
            files={program.files}
            inputs={program.inputs}
            runKey={program.updatedAt}
            minHeight={60}
            maxHeight={900}
          />
        </div>
      )}
    </>
  );
}

function CardBody({ el }: { el: BoardElement }) {
  const html = useMemo(() => docToHtml(el.cardContent, el.cardPlainText), [el.cardContent, el.cardPlainText]);
  if (el.cardIsProgram) return <ProgramBody el={el} />;
  if (el.text === 'mindmap' && !el.cardFileId) return <MindMapBody el={el} />;
  const mime = el.cardFileMime ?? '';
  const badge = el.cardUrl ? 'WWW' : mime === 'application/pdf' ? 'PDF' : mime.startsWith('audio/') ? '♪' : mime.startsWith('video/') ? '▶' : null;
  return (
    <>
      <div className="el-card-title">
        {badge && <span className="kind-badge">{badge}</span>}
        {el.cardTitle || <span className="muted">Untitled</span>}
      </div>
      {el.cardUrl && el.text === 'live' && <LiveWeb url={el.cardUrl} />}
      {el.cardUrl && el.text !== 'live' && <WebPreview url={el.cardUrl} meta={el.cardWebMeta} />}
      {el.cardFileId && mime === 'application/pdf' && <PdfPreview fileId={el.cardFileId} cardId={el.cardId!} page={el.cardMediaPosition} />}
      {el.cardFileId && mime !== 'application/pdf' && <MediaPreview fileId={el.cardFileId} mime={mime} />}
      <StaticHtml className="el-card-body rich-static" html={html} />
    </>
  );
}

function MediaPreview({ fileId, mime }: { fileId: string; mime: string }) {
  if (mime.startsWith('video/')) {
    return (
      <div className="el-media-preview">
        <video src={`${fileUrl(fileId)}#t=0.5`} preload="metadata" muted />
      </div>
    );
  }
  return <div className="el-media-preview el-audio-preview">♪ ▁▃▅▂▆▃▁▄▂ double-click to play</div>;
}

/** SVG polyline points for a stroke; a single point becomes a dot. */
export function strokePoints(stroke: number[][]): string {
  const pts = stroke.length === 1 ? [stroke[0], [stroke[0][0] + 0.01, stroke[0][1]]] : stroke;
  return pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
}

/** A freehand drawing. Only the strokes take clicks, so the empty space inside doesn't block what's below. */
function InkBody({ el }: { el: BoardElement }) {
  const ink = useMemo(() => {
    try {
      return JSON.parse(el.text) as BoardInkData;
    } catch {
      return null;
    }
  }, [el.text]);
  if (!ink) return null;
  return (
    <svg className="el-ink-svg" viewBox={`0 0 ${ink.vw} ${ink.vh}`} preserveAspectRatio="none" style={{ color: el.color ?? undefined }}>
      {ink.strokes.map((s, i) => (
        <g key={i}>
          <polyline className="ink-hit" points={strokePoints(s)} strokeWidth={Math.max(ink.width * 4, 12)} />
          <polyline className="ink-stroke" points={strokePoints(s)} strokeWidth={ink.width} />
        </g>
      ))}
    </svg>
  );
}

function FileBody({ el }: { el: BoardElement }) {
  const ext = (/\.([a-z0-9]{1,6})$/i.exec(el.fileName ?? '')?.[1] ?? 'file').toUpperCase();
  return (
    <div className="el-file-body">
      <span className="el-file-icon">{ext}</span>
      <span className="el-file-meta">
        <span className="el-file-name">{el.fileName ?? 'file'}</span>
        <span className="muted small">
          {el.fileSize != null ? formatBytes(el.fileSize) : ''} · double-click to open
        </span>
      </span>
    </div>
  );
}

function TextBody({ el, editing, handlers }: { el: BoardElement; editing: boolean; handlers: Props['handlers'] }) {
  if (!editing) return <div className="el-text-body">{el.text || <span className="muted">Text</span>}</div>;
  return <InlineEditor multiline initial={el.text} onDone={(t) => handlers.current.commitText(el, t)} />;
}

function SectionTitle({ el, editing, handlers }: { el: BoardElement; editing: boolean; handlers: Props['handlers'] }) {
  return (
    <div className="el-section-title">
      {editing ? (
        <InlineEditor initial={el.text} onDone={(t) => handlers.current.commitText(el, t)} />
      ) : (
        el.text || <span className="muted">Section</span>
      )}
    </div>
  );
}

/** Plain-text inline editor. Enter (or Ctrl+Enter when multiline) / blur commits; Escape cancels. */
function InlineEditor({ initial, multiline, onDone }: { initial: string; multiline?: boolean; onDone(text: string): void }) {
  const [value, setValue] = useState(initial);
  const ref = useRef<HTMLTextAreaElement & HTMLInputElement>(null);
  const done = useRef(false);
  const finish = (text: string) => {
    if (done.current) return;
    done.current = true;
    onDone(text);
  };

  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);

  const common = {
    ref,
    value,
    className: 'el-inline-input',
    onChange: (e: React.ChangeEvent<HTMLTextAreaElement & HTMLInputElement>) => setValue(e.target.value),
    onBlur: () => finish(value),
    onPointerDown: (e: PointerEvent) => e.stopPropagation(),
    onKeyDown: (e: React.KeyboardEvent) => {
      e.stopPropagation();
      if (e.key === 'Escape') finish(initial);
      else if (e.key === 'Enter' && (!multiline || e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        finish(value);
      }
    },
  };
  return multiline ? <textarea {...common} rows={Math.max(2, value.split('\n').length)} /> : <input {...common} />;
}
