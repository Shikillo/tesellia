// Shared journal helpers (dates, drag & drop type, opening a day from anywhere).

export const JOURNAL_DRAG_TYPE = 'application/x-tesellia-journal';

/** Local calendar date as YYYY-MM-DD. */
export function isoDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function parseIso(date: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function longDate(date: string): string {
  return parseIso(date).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}

export function shortDate(date: string): string {
  return parseIso(date).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
}

/** Ask the workspace to show a journal day. */
export function openJournalDay(date: string) {
  window.dispatchEvent(new CustomEvent('tesellia:open', { detail: { kind: 'journal', id: date } }));
}

/** Copy unfinished top-level tasks from earlier journal days into today and tick them off where they were. */
export async function moveTasksToToday(overdue: import('./tesellia').TaskItem[], today: string) {
  const entry = await window.tesellia.journal.get(today);
  const doc = entry?.content ? JSON.parse(entry.content) : { type: 'doc', content: [] };
  const blocks = (doc.content ?? []).filter((n: { type: string; content?: unknown[] }) => !(n.type === 'paragraph' && !n.content?.length));
  blocks.push({
    type: 'taskList',
    content: overdue.map((t) => ({ type: 'taskItem', attrs: { checked: false }, content: [{ type: 'paragraph', content: [{ type: 'text', text: t.text }] }] })),
  });
  const plain = [entry?.plainText ?? '', ...overdue.map((t) => t.text)].filter(Boolean).join('\n');
  await window.tesellia.journal.save(today, JSON.stringify({ type: 'doc', content: blocks }), plain);
  // Tick the originals from the last task backwards so indexes stay valid.
  for (const t of [...overdue].sort((a, b) => (a.refId === b.refId ? b.index - a.index : 0))) await window.tesellia.tasks.setChecked('journal', t.refId, t.index, true);
  window.dispatchEvent(new Event('tesellia:journal-saved'));
}
