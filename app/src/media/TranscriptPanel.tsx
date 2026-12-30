// Transcript of an audio/video card: follows playback, click a line to jump,
// search it, quote a line into the notes. Loaded from a .srt/.vtt in the vault.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Card } from '../tesellia';
import { importBrowserFile } from '../files';
import { formatTime } from './MediaPlayer';
import { cueAt, isSubtitleFile, parseSubtitles, type Cue } from './transcript';
import { parseWebMeta } from '../web/webCards';

interface Props {
  card: Card;
  time: number;
  onSeek(seconds: number): void;
  onQuote(cue: Cue): void;
  /** The card's metadata changed (transcript added/removed). */
  onCard(card: Card): void;
}

export function TranscriptPanel({ card, time, onSeek, onQuote, onCard }: Props) {
  const meta = parseWebMeta(card.webMeta) as ReturnType<typeof parseWebMeta> & { transcriptFileId?: string; transcriptName?: string };
  const [cues, setCues] = useState<Cue[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [follow, setFollow] = useState(true);
  const [dropping, setDropping] = useState(false);
  const listRef = useRef<HTMLOListElement>(null);

  useEffect(() => {
    if (!meta.transcriptFileId) return setCues(null);
    window.tesellia.files.readText(meta.transcriptFileId).then(
      (t) => setCues(parseSubtitles(t)),
      (e) => setError((e as Error).message),
    );
  }, [meta.transcriptFileId]);

  const current = cues ? cueAt(cues, time) : -1;
  useEffect(() => {
    if (!follow || current < 0 || filter) return;
    const el = listRef.current?.querySelector<HTMLElement>(`[data-cue="${current}"]`);
    const list = listRef.current;
    if (el && list) list.scrollTo({ top: el.offsetTop - list.clientHeight / 3, behavior: 'smooth' });
  }, [current, follow, filter]);

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return (cues ?? []).map((c, i) => ({ c, i })).filter(({ c }) => !q || c.text.toLowerCase().includes(q));
  }, [cues, filter]);

  async function attach(file: File) {
    setError(null);
    try {
      if (!isSubtitleFile(file.name)) throw new Error('Use a subtitle file (.srt or .vtt).');
      const parsed = parseSubtitles(await file.text());
      if (!parsed.length) throw new Error('No subtitles found in that file.');
      const info = await importBrowserFile(file);
      const updated = await window.tesellia.cards.update(card.id, {
        webMeta: JSON.stringify({ ...meta, transcriptFileId: info.id, transcriptName: info.name }),
        // The transcript becomes searchable with the card.
        docText: parsed.map((c) => c.text).join('\n'),
      });
      onCard(updated);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function remove() {
    if (!confirm('Remove the transcript from this card?')) return;
    const { transcriptFileId: _f, transcriptName: _n, ...rest } = meta;
    void _f;
    void _n;
    onCard(await window.tesellia.cards.update(card.id, { webMeta: JSON.stringify(rest), docText: '' }));
  }

  async function choose() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.srt,.vtt';
    input.onchange = () => input.files?.[0] && void attach(input.files[0]);
    input.click();
  }

  return (
    <section
      className={`transcript-panel ${dropping ? 'dropping' : ''}`}
      onDragOver={(e) => {
        if (![...e.dataTransfer.types].includes('Files')) return;
        e.preventDefault();
        setDropping(true);
      }}
      onDragLeave={() => setDropping(false)}
      onDrop={(e) => {
        const f = e.dataTransfer.files[0];
        setDropping(false);
        if (!f) return;
        e.preventDefault();
        void attach(f);
      }}
    >
      <header className="transcript-head small">
        <strong>Transcript</strong>
        {cues && (
          <>
            <input className="transcript-filter" type="search" placeholder="Search transcript…" value={filter} onChange={(e) => setFilter(e.target.value)} />
            <label className="muted">
              <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} /> follow
            </label>
            <button className="btn btn-ghost btn-small" title={meta.transcriptName ?? ''} onClick={remove}>
              Remove
            </button>
          </>
        )}
        {!cues && (
          <button className="btn btn-default btn-small" onClick={choose}>
            Add transcript…
          </button>
        )}
      </header>
      {error && <div className="terminal-alert terminal-alert-error small">{error}</div>}
      {!cues && !error && <p className="muted small transcript-empty">Add or drop a subtitle file (.srt or .vtt) to follow along, search the recording and quote it in your notes.</p>}
      {cues && (
        <ol className="transcript-list" ref={listRef}>
          {shown.map(({ c, i }) => (
            <li key={i} data-cue={i} className={i === current ? 'current' : ''}>
              <button className="cue-time small" title="Play from here" onClick={() => onSeek(c.start)}>
                {formatTime(c.start)}
              </button>
              <span className="cue-text" onClick={() => onSeek(c.start)}>
                {c.text}
              </span>
              <button className="cue-quote small" title="Quote in the notes" onClick={() => onQuote(c)}>
                ❝
              </button>
            </li>
          ))}
          {!shown.length && <li className="muted small">No lines match.</li>}
        </ol>
      )}
    </section>
  );
}
