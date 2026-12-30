// A small schematic of a whiteboard: element boxes (cards titled), sections and
// connections. Used by the board minimap and by whiteboards embedded in notes.
import type { BoardConnection, BoardElement } from '../tesellia';
import { boundsOf, center, type Rect } from './geometry';

const KIND_FILL: Record<string, string> = {
  card: 'var(--mini-card)',
  section: 'var(--mini-section)',
  text: 'transparent',
  whiteboard: 'var(--mini-board)',
  image: 'var(--mini-media)',
  file: 'var(--mini-media)',
  ink: 'transparent',
  journal: 'var(--mini-board)',
};

interface Props {
  elements: BoardElement[];
  connections?: BoardConnection[];
  /** Size of each element (defaults: its own w/h, else a typical card height). */
  rectOf?(el: BoardElement): Rect;
  width: number;
  height: number;
  /** Board area currently on screen (drawn as a frame). */
  viewport?: Rect;
  /** Show card titles (embeds); the minimap is too small for them. */
  labels?: boolean;
  /** Pointer down/move on the map, in board coordinates. */
  onPoint?(p: { x: number; y: number }, phase: 'down' | 'move' | 'up'): void;
}

const defaultRect = (el: BoardElement): Rect => ({ x: el.x, y: el.y, w: el.w, h: el.h ?? (el.kind === 'text' ? 40 : 120) });

export function BoardMini({ elements, connections = [], rectOf = defaultRect, width, height, viewport, labels, onPoint }: Props) {
  const rects = new Map(elements.map((e) => [e.id, rectOf(e)]));
  const content = boundsOf([...rects.values()]);
  const all = boundsOf([...(content ? [content] : []), ...(viewport ? [viewport] : [])]) ?? { x: 0, y: 0, w: 100, h: 100 };
  const pad = Math.max(all.w, all.h) * 0.04 + 10;
  const box = { x: all.x - pad, y: all.y - pad, w: all.w + pad * 2, h: all.h + pad * 2 };
  const scale = Math.min(width / box.w, height / box.h);
  const vw = width / scale;
  const vh = height / scale;
  const vx = box.x - (vw - box.w) / 2;
  const vy = box.y - (vh - box.h) / 2;

  const toBoard = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: vx + ((e.clientX - r.left) / r.width) * vw, y: vy + ((e.clientY - r.top) / r.height) * vh };
  };
  const order = [...elements].sort((a, b) => (a.kind === 'section' ? -1 : 0) - (b.kind === 'section' ? -1 : 0));
  const fontSize = 12 / scale;

  return (
    <svg
      className="board-mini"
      width={width}
      height={height}
      viewBox={`${vx} ${vy} ${vw} ${vh}`}
      onPointerDown={
        onPoint &&
        ((e) => {
          e.stopPropagation();
          e.currentTarget.setPointerCapture(e.pointerId);
          onPoint(toBoard(e), 'down');
        })
      }
      onPointerMove={onPoint && ((e) => e.buttons & 1 && onPoint(toBoard(e), 'move'))}
      onPointerUp={onPoint && ((e) => onPoint(toBoard(e), 'up'))}
    >
      {connections.map((c) => {
        const a = rects.get(c.fromId);
        const b = rects.get(c.toId);
        if (!a || !b) return null;
        const p = center(a);
        const q = center(b);
        return <line key={c.id} x1={p.x} y1={p.y} x2={q.x} y2={q.y} className="mini-conn" vectorEffect="non-scaling-stroke" />;
      })}
      {order.map((el) => {
        const r = rects.get(el.id)!;
        return (
          <g key={el.id}>
            <rect
              x={r.x}
              y={r.y}
              width={r.w}
              height={r.h}
              className={`mini-el mini-${el.kind}`}
              style={{ fill: el.color && el.kind !== 'text' && el.kind !== 'ink' ? el.color : KIND_FILL[el.kind], fillOpacity: el.kind === 'section' ? 0.35 : undefined }}
              vectorEffect="non-scaling-stroke"
            />
            {labels && (el.kind === 'card' || el.kind === 'section' || el.kind === 'whiteboard' || el.kind === 'text' || el.kind === 'journal') && (
              <text x={r.x + 6 / scale} y={r.y + fontSize * 1.3} fontSize={fontSize} className="mini-label">
                {(el.kind === 'card' ? el.cardTitle || 'Untitled' : el.kind === 'whiteboard' ? el.refWhiteboardName ?? '' : el.text.split('\n')[0]).slice(0, Math.max(4, Math.floor(r.w / (fontSize * 0.62))))}
              </text>
            )}
          </g>
        );
      })}
      {viewport && <rect className="mini-viewport" x={viewport.x} y={viewport.y} width={viewport.w} height={viewport.h} vectorEffect="non-scaling-stroke" />}
    </svg>
  );
}
