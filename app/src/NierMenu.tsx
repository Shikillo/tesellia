// The "system menu": a full-screen overlay (Esc or Ctrl+P) with numbered sections on the
// left, the chosen section's items in the middle (with a search for notes, boards and tags)
// and the app's name on the right. Picking an item retracts the menu and shows it alone.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import gsap from 'gsap';
import type { CardSummary, TagWithCount, TaskItem, WhiteboardSummary } from './tesellia';
import { moveTasksToToday } from './journalShared';

/** Where the submenu hides: tucked behind the left column (which is drawn above it). */
// a full width (and a bit) to the left: its right edge ends under the left column
const BEHIND = { xPercent: -105, x: 0 };

export type NierPick =
  | { kind: 'view'; view: 'cards' | 'journal' | 'tags' | 'trash' | 'whiteboards' | 'web' | 'vault' | 'prefs' }
  | { kind: 'card'; id: string }
  | { kind: 'new-card' }
  | { kind: 'board'; id: string }
  | { kind: 'journal'; date: string }
  | { kind: 'tag'; id: string }
  | { kind: 'new-tag'; name: string }
  | { kind: 'import' }
  | { kind: 'new-program' }
  | { kind: 'save-url' }
  | { kind: 'reveal' }
  | { kind: 'switch-vault' };

interface Item {
  key: string;
  label: string;
  hint?: string;
  pick: NierPick;
  /** × : delete it right away (cards and boards go to the trash). */
  remove?: () => Promise<void>;
}

export type NierRemoved = { kind: 'card' | 'board' | 'tag'; id: string };

const SECTIONS = [
  { id: 'cards', label: 'Card Library', search: 'Search notes' },
  { id: 'journal', label: 'Journal' },
  { id: 'whiteboards', label: 'Whiteboards', search: 'Search whiteboards' },
  { id: 'documents', label: 'Documents', search: 'Search documents' },
  { id: 'tags', label: 'Tags', search: 'Search tags' },
  { id: 'web', label: 'Web', search: 'Search saved pages' },
  { id: 'trash', label: 'Trash' },
  { id: 'system', label: 'System' },
] as const;
type SectionId = (typeof SECTIONS)[number]['id'];


async function loadItems(section: SectionId, query: string): Promise<Item[]> {
  const q = query.trim().toLowerCase();
  switch (section) {
    case 'cards': {
      const cards: CardSummary[] = q ? await window.tesellia.cards.search(query.trim(), { limit: 60 }) : await window.tesellia.cards.list({ limit: 60, sort: 'updated' });
      return [
        ...(q ? [] : [{ key: 'new', label: '+ New card', pick: { kind: 'new-card' } as NierPick }]),
        ...(q ? [] : [{ key: 'new-program', label: '+ New program…', pick: { kind: 'new-program' } as NierPick }]),
        ...cards.map((c) => ({ key: c.id, label: c.title || 'Untitled', hint: c.kind === 'note' ? '' : c.kind.toUpperCase(), pick: { kind: 'card', id: c.id } as NierPick, remove: () => window.tesellia.cards.trash(c.id) })),
      ];
    }
    case 'journal':
      return []; // the journal has its own panel: calendar + open tasks
    case 'documents': {
      // PDFs, audio and video cards (each imported file is a card)
      const lists = await Promise.all(
        (['pdf', 'media'] as const).map((kind) => (q ? window.tesellia.cards.search(query.trim(), { kind, limit: 60 }) : window.tesellia.cards.list({ kind, limit: 60, sort: 'updated' }))),
      );
      const docs = lists.flat().sort((a, b) => b.updatedAt - a.updatedAt);
      return [
        ...(q ? [] : [{ key: 'import', label: '+ Import files (PDF, images, audio, video, Markdown)…', pick: { kind: 'import' } as NierPick }]),
        ...docs.map((c) => ({ key: c.id, label: c.title || 'Untitled', hint: c.kind.toUpperCase(), pick: { kind: 'card', id: c.id } as NierPick, remove: () => window.tesellia.cards.trash(c.id) })),
      ];
    }
    case 'whiteboards': {
      const boards: WhiteboardSummary[] = await window.tesellia.boards.list();
      return [
        ...(q ? [] : [{ key: 'all', label: 'All whiteboards', pick: { kind: 'view', view: 'whiteboards' } as NierPick }]),
        ...boards
          .filter((b) => !q || b.name.toLowerCase().includes(q))
          .sort((a, b) => b.updatedAt - a.updatedAt)
          .map((b) => ({ key: b.id, label: b.name || 'Untitled board', hint: `${b.cardCount} cards`, pick: { kind: 'board', id: b.id } as NierPick, remove: () => window.tesellia.boards.trash(b.id) })),
      ];
    }
    case 'tags': {
      const tags: TagWithCount[] = await window.tesellia.tags.list();
      const name = query.trim().replace(/^#/, '');
      const exists = tags.some((t) => t.name.toLowerCase() === name.toLowerCase());
      return [
        // a new tag: type its name in the search box, then pick "+ Create #name"
        ...(name && !exists
          ? [{ key: 'new', label: `+ Create #${name}`, pick: { kind: 'new-tag', name } as NierPick }]
          : !name
            ? [{ key: 'new', label: '+ New tag (type its name above)', pick: { kind: 'new-tag', name: '' } as NierPick }]
            : []),
        ...(q ? [] : [{ key: 'all', label: 'All tags', pick: { kind: 'view', view: 'tags' } as NierPick }]),
        ...tags
          .filter((t) => !q || t.name.toLowerCase().includes(q))
          .map((t) => ({ key: t.id, label: `#${t.name}`, hint: String(t.cardCount), pick: { kind: 'tag', id: t.id } as NierPick, remove: () => window.tesellia.tags.delete(t.id) })),
      ];
    }
    case 'web': {
      const pages: CardSummary[] = q ? await window.tesellia.cards.search(query.trim(), { kind: 'web', limit: 60 }) : await window.tesellia.cards.list({ kind: 'web', limit: 60, sort: 'updated' });
      return [
        ...(q ? [] : [{ key: 'web', label: 'Open the browser', pick: { kind: 'view', view: 'web' } as NierPick }]),
        ...(q ? [] : [{ key: 'save-url', label: '+ Save a web page as a card…', pick: { kind: 'save-url' } as NierPick }]),
        ...pages.map((c) => ({ key: c.id, label: c.title || c.url || 'Untitled page', hint: hostOf(c.url), pick: { kind: 'card', id: c.id } as NierPick, remove: () => window.tesellia.cards.trash(c.id) })),
      ];
    }
    case 'trash':
      return [{ key: 'trash', label: 'Open the trash', pick: { kind: 'view', view: 'trash' } }];
    case 'system':
      return [
        { key: 'prefs', label: 'Preferences', hint: 'Ctrl+,', pick: { kind: 'view', view: 'prefs' } },
        { key: 'vault', label: 'Vault settings', hint: 'backups, export', pick: { kind: 'view', view: 'vault' } },
        { key: 'reveal', label: 'Show the vault folder', pick: { kind: 'reveal' } },
        { key: 'switch', label: 'Switch vault', pick: { kind: 'switch-vault' } },
      ];
  }
}


const hostOf = (url?: string | null) => {
  try {
    return url ? new URL(url).hostname.replace(/^www\./, '') : '';
  } catch {
    return '';
  }
};

const ymd = (d: Date) => d.toLocaleDateString('sv');
const addDays = (date: string, n: number) => {
  const d = new Date(`${date}T00:00`);
  d.setDate(d.getDate() + n);
  return ymd(d);
};

/** The journal in the menu: this month's calendar (days with an entry are marked) and the open tasks. */
function JournalPanel({ day, onDay, onPick, reload }: { day: string; onDay(d: string): void; onPick(p: NierPick): void; reload: number }) {
  const month = day.slice(0, 7);
  const [dates, setDates] = useState<Set<string>>(new Set());
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [tick, setTick] = useState(0);
  const [showDone, setShowDone] = useState(false);
  useEffect(() => {
    const first = `${month}-01`;
    const last = addDays(ymd(new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 1)), -1);
    window.tesellia.journal.dates(first, last).then((d) => setDates(new Set(d)), () => setDates(new Set()));
  }, [month, reload]);
  useEffect(() => {
    window.tesellia.tasks.find({ done: showDone, limit: 100 }).then(setTasks, () => setTasks([]));
  }, [reload, tick, showDone]);
  const today = ymd(new Date());
  const overdue = showDone ? [] : tasks.filter((k) => k.source === 'journal' && k.refId < today && !k.checked && k.depth === 0);
  const first = new Date(`${month}-01T00:00`);
  const lead = (first.getDay() + 6) % 7; // weeks start on Monday
  const daysIn = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  const t = ymd(new Date());
  const cells: (string | null)[] = [...Array(lead).fill(null), ...Array.from({ length: daysIn }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`)];
  const shiftMonth = (n: number) => {
    const d = new Date(first.getFullYear(), first.getMonth() + n, 1);
    onDay(ymd(d));
  };
  return (
    <div className="nier-journal">
      <div className="nier-cal-head">
        <button className="nier-cal-nav" onClick={() => shiftMonth(-1)} title="Previous month (PgUp)">
          ‹
        </button>
        <span>{first.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</span>
        <button className="nier-cal-nav" onClick={() => shiftMonth(1)} title="Next month (PgDn)">
          ›
        </button>
      </div>
      <div className="nier-cal">
        {['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map((w) => (
          <span key={w} className="nier-cal-dow">
            {w}
          </span>
        ))}
        {cells.map((c, i) =>
          c ? (
            <button
              key={c}
              className={`nier-cal-day ${c === day ? 'cursor' : ''} ${c === t ? 'today' : ''} ${dates.has(c) ? 'has' : ''}`}
              onMouseEnter={() => onDay(c)}
              onClick={() => onPick({ kind: 'journal', date: c })}
              data-day={c}
            >
              {Number(c.slice(8))}
            </button>
          ) : (
            <span key={`e${i}`} />
          ),
        )}
      </div>
      <div className="nier-tasks-head">
        <span className="nier-caption">Tasks</span>
        <span className="nier-tasks-toggle">
          <button className={!showDone ? 'active' : ''} onClick={() => setShowDone(false)} data-tasks="open">
            Pending
          </button>
          <button className={showDone ? 'active' : ''} onClick={() => setShowDone(true)} data-tasks="done">
            Done
          </button>
        </span>
      </div>
      {overdue.length > 0 && (
        <button className="btn btn-ghost btn-small nier-move-today" onClick={() => void moveTasksToToday(overdue, today).then(() => setTick((n) => n + 1))} title="Copy them into today and tick them off where they were">
          Move {overdue.length} overdue to today
        </button>
      )}
      <ul className="nier-tasks">
        {tasks.map((k) => (
          <li key={`${k.source}:${k.refId}:${k.index}`} style={{ paddingLeft: k.depth * 12 }}>
            <input
              type="checkbox"
              checked={k.checked}
              onChange={() => void window.tesellia.tasks.setChecked(k.source, k.refId, k.index, !k.checked).then(() => setTick((n) => n + 1))}
              title={k.checked ? 'Not done' : 'Done'}
            />
            <button className="nier-task" onClick={() => onPick(k.source === 'journal' ? { kind: 'journal', date: k.refId } : { kind: 'card', id: k.refId })}>
              <span className="nier-task-text">{k.text || '(empty task)'}</span>
              <span className="nier-item-hint">{k.title}</span>
            </button>
          </li>
        ))}
        {!tasks.length && <li className="nier-empty">{showDone ? 'No done tasks' : 'No open tasks'}</li>}
      </ul>
    </div>
  );
}

interface Props {
  open: boolean;
  view?: string;
  /** Open straight into a section's search (Ctrl+K). */
  focusSearch?: number;
  onPick(pick: NierPick): void;
  onClose(): void;
  /** Something was deleted from the menu. */
  onRemoved?(what: NierRemoved): void;
  /** Something was created from the menu. */
  onChanged?(): void;
}

export function NierMenu({ open, focusSearch, onPick, onClose, onRemoved, onChanged }: Props) {
  const [shown, setShown] = useState(open);
  // -1: nothing chosen yet (the menu always opens like that).
  const [section, setSection] = useState(-1);
  // The section the keyboard points at; its items only show once it is opened (Enter or click).
  const [hl, setHl] = useState(-1);
  const [col, setCol] = useState<'left' | 'mid'>('left');
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<Item[]>([]);
  const [cursor, setCursor] = useState(0);
  const [reload, setReload] = useState(0);
  const [day, setDay] = useState(() => ymd(new Date()));
  const rootRef = useRef<HTMLDivElement>(null);
  const midRef = useRef<HTMLDivElement>(null);
  const midWrapRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const tl = useRef<gsap.core.Timeline | null>(null);
  const closing = useRef<gsap.core.Timeline | null>(null);
  // Where focus was before the menu opened, given back if it closes without a pick.
  const prevFocus = useRef<HTMLElement | null>(null);
  const picked = useRef(false);
  // A pick is applied while the menu still covers the app, between the frame retracting and the
  // background fading, so opening a heavy page never stalls the animation.
  const pending = useRef<NierPick | null>(null);
  const applyPending = () => {
    const p = pending.current;
    pending.current = null;
    if (p) onPick(p);
  };
  const sec = section >= 0 ? SECTIONS[section] : null;

  // Opening: start at the current view's section; closing: play the intro backwards, then unmount.
  useEffect(() => {
    if (open) {
      if (!shown) {
        prevFocus.current = document.activeElement as HTMLElement | null;
        picked.current = false;
      }
      setSection(focusSearch ?? -1);
      setHl(focusSearch ?? -1);
      setItems([]);
      setCol(focusSearch !== undefined ? 'mid' : 'left');
      setQuery('');
      setShown(true);
      if (shown && tl.current && closing.current) {
        // reopened while closing: start the intro again
        closing.current.kill();
        closing.current = null;
        tl.current.restart();
        if (midWrapRef.current) gsap.set(midWrapRef.current, { autoAlpha: 0, ...BEHIND });
      }
    } else if (shown) {
      const back = !picked.current ? prevFocus.current : null;
      const done = () => {
        applyPending();
        setShown(false);
        if (back?.isConnected) back.focus({ preventScroll: true });
      };
      const root = rootRef.current;
      if (!tl.current || !root) return done();
      tl.current.pause();
      const q = (sel: string) => root.querySelectorAll(sel);
      closing.current?.kill();
      // 1. an open submenu goes all the way back under the left column, and only then disappears;
      // 2. the panels leave; 3. the frame lines retract into their corners; 4. the background fades.
      const wrap = midWrapRef.current;
      const subShown = !!wrap && Number(gsap.getProperty(wrap, 'autoAlpha')) > 0;
      gsap.killTweensOf(wrap);
      const d = subShown ? 0.26 : 0;
      const c = gsap.timeline({ onComplete: done, defaults: { ease: 'power2.in' } });
      if (subShown) c.to(wrap, { ...BEHIND, duration: 0.26 }, 0).set(wrap, { autoAlpha: 0 }, 0.26);
      c.to(q('.nier-section'), { opacity: 0, x: -14, duration: 0.14, stagger: { each: 0.015, from: 'end' } }, d)
        .to(q('.nier-left'), { xPercent: -105, duration: 0.26 }, d + 0.08)
        .to(q('.nier-right'), { xPercent: 105, duration: 0.26 }, d + 0.08)
        .to(q('.nier-line.top, .nier-line.bottom'), { scaleX: 0, duration: 0.32, ease: 'power2.inOut' }, d + 0.3)
        .to(q('.nier-line.left, .nier-line.right'), { scaleY: 0, duration: 0.32, ease: 'power2.inOut' }, d + 0.3)
        .call(applyPending, undefined, d + 0.62)
        .to(q('.nier-backdrop'), { opacity: 0, duration: 0.2 }, d + 0.64);
      closing.current = c;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, focusSearch]);

  // The intro lives as long as the menu is mounted; closing plays it backwards.
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!shown || !root) return;
    const q = (s: string) => root.querySelector(s);
    // 1. the frame is drawn: each side grows out of a corner, clockwise
    // 2. the panels slide in inside the frame  3. the sections appear one by one
    const t = gsap.timeline({ defaults: { ease: 'power3.out' } });
    t.fromTo(q('.nier-backdrop'), { opacity: 0 }, { opacity: 1, duration: 0.25 })
      .fromTo(root.querySelectorAll('.nier-line.top, .nier-line.bottom'), { scaleX: 0 }, { scaleX: 1, duration: 0.45, ease: 'power2.inOut' }, 0.05)
      .fromTo(root.querySelectorAll('.nier-line.left, .nier-line.right'), { scaleY: 0 }, { scaleY: 1, duration: 0.45, ease: 'power2.inOut' }, 0.05)
      .fromTo(q('.nier-left'), { xPercent: -105 }, { xPercent: 0, duration: 0.4 }, 0.42)
      .fromTo(q('.nier-right'), { xPercent: 105 }, { xPercent: 0, duration: 0.4 }, 0.42)
      .fromTo(root.querySelectorAll('.nier-section'), { opacity: 0, x: -14 }, { opacity: 1, x: 0, duration: 0.25, stagger: 0.035 }, 0.6);
    tl.current = t;
    closing.current = null;
    if (midWrapRef.current) gsap.set(midWrapRef.current, { autoAlpha: 0, ...BEHIND });
    root.focus({ preventScroll: true });
    return () => {
      t.kill();
      closing.current?.kill();
      tl.current = null;
      closing.current = null;
    };
  }, [shown]);

  // The submenu card comes in when a section is opened (Enter or click) and leaves when you leave it.
  const subOpen = shown && open && section >= 0;
  useLayoutEffect(() => {
    const wrap = midWrapRef.current;
    if (!wrap || !shown || !open) return;
    if (subOpen) {
      // visible from the start, sliding out from under the left column
      gsap.set(wrap, { autoAlpha: 1 });
      gsap.to(wrap, { xPercent: 0, x: 0, duration: 0.4, ease: 'power3.out', overwrite: true });
    } else if (Number(gsap.getProperty(wrap, 'autoAlpha')) > 0) {
      gsap.to(wrap, { ...BEHIND, duration: 0.26, ease: 'power2.in', overwrite: true, onComplete: () => gsap.set(wrap, { autoAlpha: 0 }) });
    }
  }, [subOpen, shown, open]);

  // The middle panel keeps its shape; its contents appear when a section is opened (Enter or click).
  useLayoutEffect(() => {
    const head = midRef.current?.querySelector('.nier-mid-head');
    if (!head || section < 0) return;
    const a = gsap.fromTo(head, { opacity: 0, y: -6 }, { opacity: 1, y: 0, duration: 0.25, ease: 'power2.out' });
    return () => {
      a.kill();
    };
  }, [section]);

  // Ctrl+K: open on a section with its search focused.
  useEffect(() => {
    if (open && focusSearch !== undefined) {
      setSection(focusSearch);
      setHl(focusSearch);
      setCol('mid');
    }
  }, [open, focusSearch]);

  // Load the middle column for the section and query.
  useEffect(() => {
    if (!shown || !sec) {
      setItems([]);
      return;
    }
    let live = true;
    const h = setTimeout(
      () =>
        void loadItems(sec.id, query).then(
          (list) => {
            if (!live) return;
            setItems(list);
            setCursor((c) => (reload ? Math.min(c, Math.max(0, list.length - 1)) : 0));
          },
          () => live && setItems([]),
        ),
      query ? 120 : 0,
    );
    return () => {
      live = false;
      clearTimeout(h);
    };
  }, [shown, sec, query, reload]);

  // Each new list slides in item by item.
  useLayoutEffect(() => {
    const mid = midRef.current;
    if (!mid || !items.length) return;
    const els = mid.querySelectorAll('.nier-item');
    const a = gsap.fromTo(els, { opacity: 0, x: -10 }, { opacity: 1, x: 0, duration: 0.2, stagger: { each: 0.018, from: 'start' }, ease: 'power2.out' });
    return () => {
      a.kill();
    };
  }, [items]);

  // Focus follows the active column.
  useEffect(() => {
    if (!shown) return;
    if (col === 'mid' && sec && 'search' in sec) searchRef.current?.focus();
    else rootRef.current?.focus({ preventScroll: true });
  }, [col, section, shown, sec]);

  // Keep the highlighted item in view.
  useEffect(() => {
    midRef.current?.querySelector('.nier-item.cursor')?.scrollIntoView({ block: 'nearest' });
  }, [cursor, col]);

  async function removeItem(it: Item) {
    if (!it.remove) return;
    await it.remove();
    const p = it.pick;
    if (p.kind === 'card' || p.kind === 'board' || p.kind === 'tag') onRemoved?.({ kind: p.kind, id: p.id });
    setReload((n) => n + 1);
  }

  useEffect(() => {
    if (sec?.id === 'journal') setDay(ymd(new Date()));
  }, [sec?.id]);

  const choose = useCallback(
    (pick: NierPick) => {
      if (pick.kind === 'new-tag') {
        // stays in the menu: the new tag shows up in the list
        if (!pick.name) return searchRef.current?.focus();
        void window.tesellia.tags.create(pick.name).then(
          () => {
            setQuery('');
            setReload((n) => n + 1);
            onChanged?.();
          },
          () => {},
        );
        return;
      }
      picked.current = true;
      pending.current = pick;
      onClose();
    },
    [onClose, onChanged],
  );

  function onKeyDown(e: React.KeyboardEvent) {
    if (!open) return; // closing: keys go back to the app (Esc reopens)
    const inSearch = e.target === searchRef.current;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (col === 'mid') {
        setCol('left');
        setSection(-1);
      } else onClose();
      return;
    }
    if (col === 'left') {
      const n = Number(e.key);
      if (Number.isInteger(n) && n >= 1 && n <= SECTIONS.length) {
        e.preventDefault();
        if (n - 1 !== section) setSection(-1);
        setHl(n - 1);
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const next = hl < 0 ? (e.key === 'ArrowDown' ? 0 : SECTIONS.length - 1) : (hl + (e.key === 'ArrowDown' ? 1 : SECTIONS.length - 1)) % SECTIONS.length;
        if (next !== section) setSection(-1);
        setHl(next);
      } else if (e.key === 'ArrowRight' || e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        if (hl >= 0) {
          if (hl !== section) setQuery('');
          setSection(hl);
          setCol('mid');
        }
      }
      return;
    }
    // middle column: the journal's calendar
    if (sec?.id === 'journal') {
      const step: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
      if (e.key in step) {
        e.preventDefault();
        setDay((d) => addDays(d, step[e.key]));
      } else if (e.key === 'PageUp' || e.key === 'PageDown') {
        e.preventDefault();
        setDay((d) => {
          const x = new Date(`${d}T00:00`);
          return ymd(new Date(x.getFullYear(), x.getMonth() + (e.key === 'PageUp' ? -1 : 1), 1));
        });
      } else if (e.key === 'Enter') {
        e.preventDefault();
        choose({ kind: 'journal', date: day });
      } else if (e.key === 'Tab') {
        e.preventDefault();
        if (e.shiftKey) {
          setCol('left');
          setSection(-1);
        }
      }
      return;
    }
    // middle column
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setCursor((c) => Math.max(0, Math.min(items.length - 1, c + (e.key === 'ArrowDown' ? 1 : -1))));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const it = items[cursor];
      if (it) choose(it.pick);
    } else if (e.key === 'Delete' && (!inSearch || !query) && items[cursor]?.remove) {
      e.preventDefault();
      void removeItem(items[cursor]);
    } else if ((e.key === 'ArrowLeft' && (!inSearch || !query)) || (e.key === 'Tab' && e.shiftKey)) {
      e.preventDefault();
      setCol('left');
      setSection(-1);
    } else if (e.key === 'Tab') {
      // focus stays inside the menu
      e.preventDefault();
    } else if (!inSearch && sec && 'search' in sec && e.key.length === 1 && !e.ctrlKey && !e.metaKey) {
      searchRef.current?.focus();
    }
  }

  if (!shown) return null;
  return (
    <div className="nier-menu" ref={rootRef} tabIndex={-1} onKeyDown={onKeyDown} role="dialog" aria-label="Menu">
      <div className="nier-backdrop" onMouseDown={onClose}>
        <div className="nier-watermark" aria-hidden>
          Tesellia
        </div>
      </div>
      <div className="nier-frame">
        <span className="nier-line top" />
        <span className="nier-line right" />
        <span className="nier-line bottom" />
        <span className="nier-line left" />
        <nav className={`nier-left ${col === 'left' ? 'focused' : ''}`}>
          <div className="nier-caption">System</div>
          {SECTIONS.map((s, i) => (
            <button
              key={s.id}
              className={`nier-section ${i === hl ? 'cursor' : ''} ${i === section ? 'active' : ''}`}
              data-nier-section={s.id}
              onClick={() => {
                if (i !== section) setQuery('');
                setHl(i);
                setSection(i);
                setCol('mid');
              }}
            >
              <span className="nier-num">{i + 1}.</span>
              <span>{s.label}</span>
            </button>
          ))}
          <div className="nier-keys">
            <kbd>1</kbd>–<kbd>{SECTIONS.length}</kbd> / <kbd>↑</kbd>
            <kbd>↓</kbd> choose · <kbd>Enter</kbd> open · <kbd>Esc</kbd> back
          </div>
        </nav>
        <div className={`nier-mid-wrap ${col === 'mid' ? 'focused' : ''}`} ref={midWrapRef}>
          <div className="nier-mid" ref={midRef}>
            <div className="nier-mid-head">
              {!sec ? null : 'search' in sec ? (
                <input
                  ref={searchRef}
                  className="nier-search"
                  value={query}
                  placeholder={sec.search}
                  onChange={(e) => setQuery(e.target.value)}
                  onFocus={() => setCol('mid')}
                  data-nier-search
                />
              ) : (
                <div className="nier-mid-title">{sec.label}</div>
              )}
            </div>
            {sec?.id === 'journal' && <JournalPanel day={day} onDay={setDay} onPick={choose} reload={reload} />}
            <ul className="nier-list" hidden={sec?.id === 'journal'}>
              {items.map((it, i) => (
                <li key={it.key}>
                  <button
                    className={`nier-item ${col === 'mid' && i === cursor ? 'cursor' : ''}`}
                    onMouseEnter={() => setCursor(i)}
                    onClick={() => choose(it.pick)}
                  >
                    <span className="nier-item-label">{it.label}</span>
                    {it.hint && <span className="nier-item-hint">{it.hint}</span>}
                  </button>
                  {it.remove && (
                    <button className="nier-item-x" title="Delete (Del)" tabIndex={-1} onClick={() => void removeItem(it)} data-nier-remove>
                      ×
                    </button>
                  )}
                </li>
              ))}
              {sec && !items.length && <li className="nier-empty">Nothing here</li>}
            </ul>
          </div>
        </div>
        <div className="nier-gap" />
        <div className="nier-right" aria-hidden>
          <span>Tesellia</span>
        </div>
      </div>
    </div>
  );
}
