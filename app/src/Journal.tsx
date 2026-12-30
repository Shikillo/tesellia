import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { JournalEntry, TaskItem, WhiteboardSummary } from './tesellia';
import { RichEditor } from './editor/RichEditor';
import { EmbedPicker } from './editor/EditorTools';
import { useAutosave } from './useAutosave';
import { JOURNAL_DRAG_TYPE, isoDate, longDate, moveTasksToToday, parseIso, shortDate } from './journalShared';

export { isoDate };

function addDays(date: string, n: number): string {
  const d = parseIso(date);
  d.setDate(d.getDate() + n);
  return isoDate(d);
}

const WEEKDAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];

/** Vault setting "journal.template": a card whose content starts new days. */
export interface JournalTemplate {
  cardId: string;
  /** Fill empty days automatically when they are opened (today and later). */
  auto: boolean;
}

export async function readJournalTemplate(): Promise<JournalTemplate | null> {
  try {
    const raw = await window.tesellia.settings.get('journal.template');
    const t = raw ? (JSON.parse(raw) as JournalTemplate) : null;
    return t && typeof t.cardId === 'string' ? { cardId: t.cardId, auto: !!t.auto } : null;
  } catch {
    return null;
  }
}

/** A template card's document with {{date}} / {{weekday}} filled in for `date`. */
export async function templateDoc(cardId: string, date: string): Promise<{ type: string; content: unknown[] } | null> {
  const card = await window.tesellia.cards.get(cardId);
  if (!card || card.trashedAt || !card.content) return null;
  const weekday = parseIso(date).toLocaleDateString(undefined, { weekday: 'long' });
  const json = card.content
    .split('{{date}}')
    .join(longDate(date).replace(/"/g, '\\"'))
    .split('{{weekday}}')
    .join(weekday);
  try {
    const doc = JSON.parse(json);
    return doc?.content?.length ? doc : null;
  } catch {
    return null;
  }
}

/** Journal: calendar in the middle column, the selected day (or the task list) on the right. */
export function Journal({ openRequest, onHideList }: { openRequest?: { date: string; n: number } | null; onHideList?(): void }) {
  const today = isoDate(new Date());
  const [date, setDate] = useState(openRequest?.date ?? today);
  const [month, setMonth] = useState(() => (openRequest?.date ?? today).slice(0, 7)); // YYYY-MM shown in the calendar
  const [dates, setDates] = useState<Set<string>>(new Set());
  const [mode, setMode] = useState<'day' | 'tasks'>('day');

  useEffect(() => {
    if (!openRequest) return;
    setDate(openRequest.date);
    setMonth(openRequest.date.slice(0, 7));
    setMode('day');
  }, [openRequest]);

  const refreshDates = useCallback(async () => {
    const [y, m] = month.split('-').map(Number);
    const from = `${month}-01`;
    const to = isoDate(new Date(y, m, 0)); // last day of month
    setDates(new Set(await window.tesellia.journal.dates(from, to)));
  }, [month]);

  useEffect(() => {
    refreshDates();
    const reload = () => void refreshDates();
    window.addEventListener('tesellia:data-changed', reload);
    window.addEventListener('tesellia:journal-saved', reload);
    return () => {
      window.removeEventListener('tesellia:data-changed', reload);
      window.removeEventListener('tesellia:journal-saved', reload);
    };
  }, [refreshDates]);

  function select(next: string) {
    setDate(next);
    setMonth(next.slice(0, 7));
    setMode('day');
  }

  return (
    <>
      <section className="library journal-side">
        <div className="journal-mode view-toggle small">
          {onHideList && (
            <button className="pane-hide" title="Hide the list" onClick={onHideList} data-hide="list">
              ‹
            </button>
          )}
          <button className={mode === 'day' ? 'active' : ''} onClick={() => setMode('day')}>
            Days
          </button>
          <button className={mode === 'tasks' ? 'active' : ''} onClick={() => setMode('tasks')}>
            Tasks
          </button>
        </div>
        <Calendar month={month} selected={date} today={today} hasEntry={(d) => dates.has(d)} onSelect={select} onMonth={setMonth} />
        <div className="journal-entries">
          <div className="muted small">Entries this month</div>
          <ul className="card-list">
            {[...dates].sort().reverse().map((d) => (
              <li key={d}>
                <button
                  className={`card-row ${d === date && mode === 'day' ? 'active' : ''}`}
                  onClick={() => select(d)}
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.setData(JOURNAL_DRAG_TYPE, d);
                    e.dataTransfer.setData('text/plain', longDate(d));
                    e.dataTransfer.effectAllowed = 'copy';
                  }}
                  title="Click to open · drag onto a whiteboard"
                >
                  {longDate(d)}
                </button>
              </li>
            ))}
            {dates.size === 0 && <li className="muted empty">none yet</li>}
          </ul>
        </div>
      </section>
      <main className="editor-pane">
        {mode === 'day' ? (
          <JournalDay key={date} date={date} today={today} onNavigate={select} onSaved={refreshDates} />
        ) : (
          <TasksView today={today} onOpenDay={select} />
        )}
      </main>
    </>
  );
}

interface DayProps {
  date: string;
  today: string;
  onNavigate(date: string): void;
  onSaved(): void;
}

function JournalDay({ date, today, onNavigate, onSaved }: DayProps) {
  const [entry, setEntry] = useState<JournalEntry | null | undefined>(undefined);
  const [template, setTemplate] = useState<JournalTemplate | null>(null);
  const [pickingTemplate, setPickingTemplate] = useState(false);
  const [boardMenu, setBoardMenu] = useState<WhiteboardSummary[] | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const saver = useAutosave<{ content: string; plainText: string }>(async ({ content, plainText }) => {
    await window.tesellia.journal.save(date, content, plainText);
    window.dispatchEvent(new Event('tesellia:journal-saved'));
    onSaved();
  });

  const [version, setVersion] = useState(0);
  const statusRef = useRef(saver.status);
  statusRef.current = saver.status;
  useEffect(() => {
    let live = true;
    (async () => {
      const [e, t] = await Promise.all([window.tesellia.journal.get(date).catch(() => null), readJournalTemplate()]);
      if (!live) return;
      setTemplate(t);
      // New days (today and later) start from the template when it is set to apply automatically.
      if (!e && t?.auto && date >= today) {
        const doc = await templateDoc(t.cardId, date);
        if (live && doc) {
          setEntry({ date, content: JSON.stringify(doc), plainText: '', updatedAt: 0 });
          return;
        }
      }
      setEntry(e);
    })();
    // Written elsewhere (the command-line tool, the task list): reload unless there are unsaved changes.
    const reload = async () => {
      const next = await window.tesellia.journal.get(date).catch(() => null);
      if (statusRef.current !== 'saved') return;
      setEntry((cur) => {
        if (!next || (cur?.updatedAt ?? 0) === (next?.updatedAt ?? 0)) return cur;
        setVersion((v) => v + 1);
        return next;
      });
    };
    const onChange = () => void reload();
    window.addEventListener('tesellia:data-changed', onChange);
    window.addEventListener('tesellia:tasks-changed', onChange);
    return () => {
      live = false;
      window.removeEventListener('tesellia:data-changed', onChange);
      window.removeEventListener('tesellia:tasks-changed', onChange);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date]);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(t);
  }, [notice]);

  async function applyTemplate(cardId: string) {
    const doc = await templateDoc(cardId, date);
    if (!doc) return setNotice('That template card is empty.');
    setEntry({ date, content: JSON.stringify(doc), plainText: '', updatedAt: 0 });
    setVersion((v) => v + 1);
  }

  async function chooseTemplate(cardId: string, title: string) {
    const t = { cardId, auto: template?.auto ?? true };
    await window.tesellia.settings.set('journal.template', JSON.stringify(t));
    setTemplate(t);
    setPickingTemplate(false);
    setNotice(`“${title || 'Untitled'}” is the daily template.`);
    if (isEmpty) await applyTemplate(cardId);
  }

  async function toBoard(boardId: string) {
    setBoardMenu(null);
    try {
      let id = boardId;
      if (boardId === '__new') id = (await window.tesellia.boards.create(`Journal ${shortDate(date)}`)).id;
      const data = await window.tesellia.boards.get(id);
      if (data.elements.some((e) => e.kind === 'journal' && e.text === date)) return setNotice('This day is already on that whiteboard.');
      const right = data.elements.reduce((m, e) => Math.max(m, e.x + e.w), -Infinity);
      const top = data.elements.length ? Math.min(...data.elements.map((e) => e.y)) : 0;
      await window.tesellia.boards.addElement(id, { kind: 'journal', text: date, x: Number.isFinite(right) ? Math.ceil((right + 80) / 24) * 24 : 0, y: top });
      setNotice(`Added to ${data.board.name}.`);
    } catch (e) {
      setNotice((e as Error).message);
    }
  }

  const isEmpty = entry === null || (entry !== undefined && !entry.content);

  return (
    <article className="card-editor journal-day">
      <header className="journal-header">
        <button className="btn btn-ghost btn-small" title="Previous day" onClick={() => onNavigate(addDays(date, -1))}>
          ‹
        </button>
        <h2
          className="journal-title"
          draggable
          title="Drag onto a whiteboard"
          onDragStart={(e) => {
            e.dataTransfer.setData(JOURNAL_DRAG_TYPE, date);
            e.dataTransfer.setData('text/plain', longDate(date));
            e.dataTransfer.effectAllowed = 'copy';
          }}
        >
          {longDate(date)}
        </h2>
        <button className="btn btn-ghost btn-small" title="Next day" onClick={() => onNavigate(addDays(date, 1))}>
          ›
        </button>
        {date !== today && (
          <button className="btn btn-default btn-small" onClick={() => onNavigate(today)}>
            Today
          </button>
        )}
        <span className="journal-actions">
          <button
            className="btn btn-ghost btn-small"
            title="Put this day on a whiteboard"
            onClick={async () => setBoardMenu(boardMenu ? null : await window.tesellia.boards.list())}
          >
            → Board
          </button>
          <button className="btn btn-ghost btn-small" title="Daily template" onClick={() => setPickingTemplate(true)}>
            Template…
          </button>
        </span>
      </header>
      {boardMenu && (
        <div className="journal-board-menu bulk-boards small">
          {boardMenu.map((b) => (
            <button key={b.id} className="bulk-board" onClick={() => toBoard(b.id)}>
              ▦ {b.name}
            </button>
          ))}
          <button className="bulk-board" onClick={() => toBoard('__new')}>
            + New whiteboard
          </button>
        </div>
      )}
      {notice && <div className="terminal-alert terminal-alert-primary small journal-notice">{notice}</div>}
      {isEmpty && template && (
        <div className="journal-template-hint small">
          <button className="btn btn-default btn-small" onClick={() => applyTemplate(template.cardId)}>
            Use template
          </button>
          <label className="muted">
            <input
              type="checkbox"
              checked={template.auto}
              onChange={async (e) => {
                const t = { ...template, auto: e.target.checked };
                await window.tesellia.settings.set('journal.template', JSON.stringify(t));
                setTemplate(t);
              }}
            />{' '}
            start new days with it
          </label>
          <button
            className="btn btn-ghost btn-small"
            onClick={async () => {
              await window.tesellia.settings.set('journal.template', null);
              setTemplate(null);
            }}
          >
            Remove template
          </button>
        </div>
      )}
      <div className="editor-body">
        {entry !== undefined && (
          <RichEditor
            key={version}
            content={entry?.content ?? ''}
            placeholder={date === today ? 'What is on your mind today?' : 'Nothing written this day.'}
            autofocus={date === today}
            onChange={(content, plainText) => saver.schedule({ content, plainText })}
            onBlur={saver.flush}
          />
        )}
      </div>
      <footer className="editor-footer muted small">
        <span>
          {saver.status === 'saved' && (entry?.updatedAt ? 'saved' : '')}
          {saver.status === 'dirty' && 'editing…'}
          {saver.status === 'saving' && 'saving…'}
          {saver.status === 'error' && <span className="error">save failed: {saver.error}</span>}
        </span>
      </footer>
      {pickingTemplate && (
        <EmbedPicker kind="card" placeholder="Pick a card to start each day with… ({{date}} is filled in)" onClose={() => setPickingTemplate(false)} onPick={(c) => void chooseTemplate(c.id, c.title)} />
      )}
    </article>
  );
}

// ---- tasks ----

function TasksView({ today, onOpenDay }: { today: string; onOpenDay(date: string): void }) {
  const [tasks, setTasks] = useState<TaskItem[] | null>(null);
  const [done, setDone] = useState(false);
  const [source, setSource] = useState<'' | 'journal' | 'card'>('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(
    () => window.tesellia.tasks.find({ done, source: source || undefined }).then(setTasks, (e) => setError(e.message)),
    [done, source],
  );
  useEffect(() => {
    void load();
    const reload = () => void load();
    window.addEventListener('tesellia:data-changed', reload);
    window.addEventListener('tesellia:journal-saved', reload);
    return () => {
      window.removeEventListener('tesellia:data-changed', reload);
      window.removeEventListener('tesellia:journal-saved', reload);
    };
  }, [load]);

  const groups = useMemo(() => {
    const out: { key: string; source: TaskItem['source']; refId: string; title: string; items: TaskItem[] }[] = [];
    for (const t of tasks ?? []) {
      const key = `${t.source}:${t.refId}`;
      let g = out.find((x) => x.key === key);
      if (!g) out.push((g = { key, source: t.source, refId: t.refId, title: t.title, items: [] }));
      g.items.push(t);
    }
    return out;
  }, [tasks]);

  async function toggle(t: TaskItem, checked: boolean) {
    setTasks((list) => list?.map((x) => (x === t ? { ...x, checked } : x)) ?? null);
    try {
      await window.tesellia.tasks.setChecked(t.source, t.refId, t.index, checked);
      window.dispatchEvent(new Event('tesellia:tasks-changed'));
      if (!done) setTimeout(() => void load(), 600); // let the tick show before the task leaves the list
    } catch (e) {
      setError((e as Error).message);
      void load();
    }
  }

  const overdue = (tasks ?? []).filter((t) => t.source === 'journal' && t.refId < today && !t.checked && t.depth === 0);

  /** Copy unfinished tasks from earlier days into today and tick them off where they were. */
  async function moveToToday() {
    try {
      await moveTasksToToday(overdue, today);
      setNotice(`Moved ${overdue.length} task${overdue.length === 1 ? '' : 's'} to today.`);
      void load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <article className="card-editor tasks-view">
      <header className="journal-header">
        <h2>Tasks</h2>
        <span className="journal-actions small">
          <select value={source} onChange={(e) => setSource(e.target.value as typeof source)} className="tasks-source">
            <option value="">Journal and cards</option>
            <option value="journal">Journal</option>
            <option value="card">Cards</option>
          </select>
          <label className="muted">
            <input type="checkbox" checked={done} onChange={(e) => setDone(e.target.checked)} /> show done
          </label>
        </span>
      </header>
      {error && <div className="terminal-alert terminal-alert-error small">{error}</div>}
      {notice && <div className="terminal-alert terminal-alert-primary small">{notice}</div>}
      {overdue.length > 0 && (
        <div className="tasks-overdue small">
          {overdue.length} unfinished task{overdue.length === 1 ? '' : 's'} from earlier days.
          <button className="btn btn-default btn-small" onClick={moveToToday} title="Copy them into today and tick them off where they were">
            Move to today
          </button>
        </div>
      )}
      <div className="tasks-groups">
        {tasks && groups.length === 0 && <p className="muted">No open tasks. Make one with “[ ] ” or /todo in any note or journal day.</p>}
        {groups.map((g) => (
          <section key={g.key} className="tasks-group">
            <button
              className="link tasks-group-title"
              onClick={() => (g.source === 'journal' ? onOpenDay(g.refId) : window.dispatchEvent(new CustomEvent('tesellia:open', { detail: { kind: 'card', id: g.refId } })))}
            >
              {g.source === 'journal' ? `${shortDate(g.refId)}${g.refId === today ? ' · today' : g.refId < today ? '' : ' · upcoming'}` : g.title || 'Untitled'}
            </button>
            <span className="muted small"> {g.source === 'journal' ? 'journal' : 'card'}</span>
            <ul className="tasks-list">
              {g.items.map((t) => (
                <li key={t.index} style={{ paddingLeft: t.depth * 18 }} className={t.checked ? 'done' : ''}>
                  <label>
                    <input type="checkbox" checked={t.checked} onChange={(e) => toggle(t, e.target.checked)} /> <span>{t.text}</span>
                  </label>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </article>
  );
}

interface CalendarProps {
  month: string;
  selected: string;
  today: string;
  hasEntry(date: string): boolean;
  onSelect(date: string): void;
  onMonth(month: string): void;
}

function Calendar({ month, selected, today, hasEntry, onSelect, onMonth }: CalendarProps) {
  const [y, m] = month.split('-').map(Number);
  const first = new Date(y, m - 1, 1);
  const daysInMonth = new Date(y, m, 0).getDate();
  const lead = (first.getDay() + 6) % 7; // Monday-first
  const cells: (string | null)[] = [
    ...Array(lead).fill(null),
    ...Array.from({ length: daysInMonth }, (_, i) => isoDate(new Date(y, m - 1, i + 1))),
  ];
  const shift = (n: number) => onMonth(isoDate(new Date(y, m - 1 + n, 1)).slice(0, 7));

  return (
    <div className="calendar">
      <div className="calendar-head">
        <button className="btn btn-ghost btn-small" onClick={() => shift(-1)} title="Previous month">
          ‹
        </button>
        <span>{first.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</span>
        <button className="btn btn-ghost btn-small" onClick={() => shift(1)} title="Next month">
          ›
        </button>
      </div>
      <div className="calendar-grid">
        {WEEKDAYS.map((d) => (
          <span key={d} className="muted small">
            {d}
          </span>
        ))}
        {cells.map((d, i) =>
          d ? (
            <button
              key={d}
              className={['day', d === selected && 'selected', d === today && 'today', hasEntry(d) && 'has-entry'].filter(Boolean).join(' ')}
              onClick={() => onSelect(d)}
              draggable={hasEntry(d)}
              onDragStart={(e) => {
                e.dataTransfer.setData(JOURNAL_DRAG_TYPE, d);
                e.dataTransfer.effectAllowed = 'copy';
              }}
            >
              {Number(d.slice(8))}
            </button>
          ) : (
            <span key={`pad-${i}`} />
          ),
        )}
      </div>
    </div>
  );
}
