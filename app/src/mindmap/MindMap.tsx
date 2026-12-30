// Mind map view of a card. Keyboard: Enter = sibling (root: child), Tab = child,
// F2/double-click/typing = edit, Delete = remove, arrows = move between nodes.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { NODE_H, findPath, layoutTree, newNodeId, type MNode, type Placed } from './tree';

interface Props {
  root: MNode;
  editable?: boolean;
  onChange?(root: MNode): void;
  /** Scale down to fit the container's width (read-only board preview). */
  fit?: boolean;
}

const PAD = 16;
let measureCtx: CanvasRenderingContext2D | null = null;

function measure(n: MNode, depth: number): number {
  measureCtx ??= document.createElement('canvas').getContext('2d');
  const ctx = measureCtx!;
  ctx.font = `${depth === 0 ? 'bold 15px' : '13px'} 'JetBrains Mono', 'DejaVu Sans Mono', monospace`;
  return Math.min(depth === 0 ? 320 : 260, Math.max(56, ctx.measureText(n.text || ' ').width + 26));
}

export function MindMap({ root, editable, onChange, fit }: Props) {
  const [selected, setSelected] = useState<string>('root');
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const [availW, setAvailW] = useState(0);

  const layout = useMemo(() => layoutTree(root, measure), [root]);
  const byId = useMemo(() => new Map(layout.placed.map((p) => [p.node.id, p])), [layout]);

  useLayoutEffect(() => {
    if (!fit || !boxRef.current) return;
    const el = boxRef.current;
    const ro = new ResizeObserver(() => setAvailW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, [fit]);

  // Keep the selection valid after edits.
  useEffect(() => {
    if (!byId.has(selected)) setSelected('root');
  }, [byId, selected]);

  // ---- edits ----
  // Always build on the newest tree: several edits can happen before the parent re-renders
  // (e.g. Enter commits a node's text and immediately adds a sibling).
  const latest = useRef(root);
  useEffect(() => {
    latest.current = root;
  }, [root]);
  const change = (next: MNode) => {
    latest.current = next;
    onChange?.(next);
  };

  function withNode(id: string, fn: (n: MNode) => MNode, from: MNode = latest.current): MNode {
    if (from.id === id) return fn(from);
    return { ...from, children: from.children.map((c) => withNode(id, fn, c)) };
  }

  function addChild(parentId: string) {
    const n: MNode = { id: newNodeId(), text: '', children: [] };
    change(withNode(parentId, (p) => ({ ...p, children: [...p.children, n] })));
    setSelected(n.id);
    setEditing({ id: n.id, text: '' });
  }

  function addSibling(id: string) {
    const path = findPath(latest.current, id);
    if (!path || path.length < 2) return addChild('root');
    const parent = path[path.length - 2];
    const n: MNode = { id: newNodeId(), text: '', children: [] };
    change(
      withNode(parent.id, (p) => {
        const i = p.children.findIndex((c) => c.id === id);
        const kids = [...p.children];
        kids.splice(i + 1, 0, n);
        return { ...p, children: kids };
      }),
    );
    setSelected(n.id);
    setEditing({ id: n.id, text: '' });
  }

  function remove(id: string) {
    if (id === 'root') return;
    const path = findPath(latest.current, id);
    if (!path) return;
    const parent = path[path.length - 2];
    change(withNode(parent.id, (p) => ({ ...p, children: p.children.filter((c) => c.id !== id) })));
    setSelected(parent.id);
  }

  function commitEdit(then?: 'sibling' | 'child') {
    if (!editing) return;
    const { id, text } = editing;
    setEditing(null);
    let next = withNode(id, (n) => ({ ...n, text: text.trim() }));
    // An abandoned new node (still empty) disappears.
    if (!text.trim() && id !== 'root') {
      const path = findPath(next, id);
      const parent = path?.[path.length - 2];
      if (parent && !path![path!.length - 1].children.length) {
        next = withNode(parent.id, (p) => ({ ...p, children: p.children.filter((c) => c.id !== id) }), next);
        change(next);
        setSelected(parent.id);
        boxRef.current?.focus();
        return;
      }
    }
    change(next);
    boxRef.current?.focus();
    if (then === 'child') addChild(id);
    else if (then === 'sibling') addSibling(id);
  }

  function move(dir: 'left' | 'right' | 'up' | 'down') {
    const p = byId.get(selected);
    if (!p) return;
    if (dir === 'left' && p.parent) setSelected(p.parent.node.id);
    else if (dir === 'right' && p.node.children[0]) setSelected(p.node.children[0].id);
    else if ((dir === 'up' || dir === 'down') && p.parent) {
      const sibs = p.parent.node.children;
      const i = sibs.findIndex((c) => c.id === p.node.id) + (dir === 'up' ? -1 : 1);
      if (sibs[i]) setSelected(sibs[i].id);
    }
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (!editable || editing) return;
    const p = byId.get(selected);
    if (!p) return;
    const map: Record<string, () => void> = {
      Enter: () => (selected === 'root' ? addChild('root') : addSibling(selected)),
      Tab: () => addChild(selected),
      Delete: () => remove(selected),
      Backspace: () => remove(selected),
      F2: () => setEditing({ id: selected, text: p.node.text }),
      ArrowLeft: () => move('left'),
      ArrowRight: () => move('right'),
      ArrowUp: () => move('up'),
      ArrowDown: () => move('down'),
    };
    if (map[e.key]) {
      e.preventDefault();
      e.stopPropagation();
      map[e.key]();
    } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      // Typing on a selected node starts editing it with that character.
      e.preventDefault();
      setEditing({ id: selected, text: e.key });
    }
  }

  const w = layout.width + PAD * 2;
  const h = layout.height + PAD * 2;
  const scale = fit && availW ? Math.min(1, availW / w) : 1;

  const edge = (c: Placed) => {
    const p = c.parent!;
    const x1 = PAD + p.x + p.w, y1 = PAD + p.y + NODE_H / 2;
    const x2 = PAD + c.x, y2 = PAD + c.y + NODE_H / 2;
    const mx = (x1 + x2) / 2;
    return `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`;
  };

  return (
    <div
      ref={boxRef}
      className={`mindmap ${fit ? 'fit' : ''} ${editable ? 'editable' : ''}`}
      tabIndex={editable ? 0 : undefined}
      onKeyDown={onKeyDown}
      style={fit ? { height: h * scale } : undefined}
    >
      <div className="mindmap-canvas" style={{ width: w, height: h, transform: scale !== 1 ? `scale(${scale})` : undefined }}>
        <svg width={w} height={h} className="mindmap-edges">
          {layout.placed.filter((p) => p.parent).map((p) => (
            <path key={p.node.id} d={edge(p)} />
          ))}
        </svg>
        {layout.placed.map((p) => {
          const isEditing = editing?.id === p.node.id;
          return (
            <div
              key={p.node.id}
              className={`mm-node depth-${Math.min(p.depth, 3)} ${editable && selected === p.node.id ? 'selected' : ''}`}
              style={{ left: PAD + p.x, top: PAD + p.y, width: p.w, height: NODE_H }}
              title={p.node.text}
              onClick={() => editable && setSelected(p.node.id)}
              onDoubleClick={(e) => {
                if (!editable) return;
                e.stopPropagation();
                setSelected(p.node.id);
                setEditing({ id: p.node.id, text: p.node.text });
              }}
            >
              {isEditing ? (
                <input
                  autoFocus
                  className="mm-input"
                  value={editing.text}
                  placeholder={p.depth === 0 ? 'Central idea' : 'Idea'}
                  onChange={(e) => setEditing({ id: p.node.id, text: e.target.value })}
                  onBlur={() => commitEdit()}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      commitEdit(p.depth === 0 ? undefined : 'sibling');
                    } else if (e.key === 'Tab') {
                      e.preventDefault();
                      commitEdit('child');
                    } else if (e.key === 'Escape') {
                      // Escape cancels the edit; a node that was just created (still empty) goes away.
                      setEditing(null);
                      if (!p.node.text && !p.node.children.length && p.node.id !== 'root') remove(p.node.id);
                      boxRef.current?.focus();
                    }
                  }}
                />
              ) : (
                <span className="mm-text">{p.node.text || <span className="muted">{p.depth === 0 ? 'Untitled' : '…'}</span>}</span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
