// Runs a program in a sandboxed frame and bridges it to the app: sends its saved
// data, stores what it saves, reports errors and its height, and notices when it
// stops responding (so it can be stopped without freezing the app).
import { useEffect, useRef, useState } from 'react';
import type { Program } from '../tesellia';
import { compileProgram } from './compile';
import { parseValue, rememberTitles, valueText } from '../props/PropertyField';

/** Cards of the tags granted to a program, as rows of text values (by input name). */
export async function loadProgramInputs(inputsJson: string | undefined): Promise<Record<string, Record<string, string>[]>> {
  let inputs: { name: string; tagId: string }[] = [];
  try {
    inputs = JSON.parse(inputsJson || '[]');
  } catch {
    /* none */
  }
  const out: Record<string, Record<string, string>[]> = {};
  for (const inp of inputs) {
    try {
      const t = await window.tesellia.props.table(inp.tagId);
      rememberTitles(t.related);
      out[inp.name] = t.rows.map((r) => {
        const row: Record<string, string> = { id: r.cardId, title: r.title };
        for (const p of t.properties) {
          const raw = r.values.find((v) => v.propertyId === p.id)?.value;
          if (p.name !== 'id' && p.name !== 'title') row[p.name] = valueText(p, parseValue(raw));
        }
        return row;
      });
    } catch {
      out[inp.name] = [];
    }
  }
  return out;
}

export interface ProgramError {
  kind: 'compile' | 'runtime';
  message: string;
  line?: number;
}

interface Props {
  cardId: string;
  title: string;
  language: Program['language'];
  source: string;
  css: string;
  /** JSON object; read when the program starts. */
  data: string;
  /** JSON {"utils.ts": "…"}: more source files. */
  files?: string;
  /** JSON [{"name", "tagId"}]: vault data granted to the program. */
  inputs?: string;
  /** Bump to run again (e.g. after saving or resetting data). */
  runKey?: number;
  /** Follow the program's content height. */
  autoHeight?: boolean;
  minHeight?: number;
  maxHeight?: number;
  onErrors?(errors: ProgramError[]): void;
}

const darkNow = () => matchMedia('(prefers-color-scheme: dark)').matches;

export function ProgramFrame({ cardId, title, language, source, css, data, files, inputs, runKey = 0, autoHeight = true, minHeight = 80, maxHeight = 1600, onErrors }: Props) {
  const inputsRef = useRef(inputs);
  inputsRef.current = inputs;
  /** The shared cards last sent to the program (JSON): only changes are sent again. */
  const lastSent = useRef('{}');
  const frame = useRef<HTMLIFrameElement>(null);
  const [run, setRun] = useState<{ token: string; url: string } | null>(null);
  const [errors, setErrors] = useState<ProgramError[]>([]);
  const [height, setHeight] = useState(minHeight);
  const [hung, setHung] = useState(false);
  const [stopped, setStopped] = useState<string | null>(null);
  const [restart, setRestart] = useState(0);
  const dataRef = useRef(data);
  dataRef.current = data;
  const titleRef = useRef(title);
  titleRef.current = title;
  const lastPong = useRef(0);
  const onErrorsRef = useRef(onErrors);
  onErrorsRef.current = onErrors;

  const report = (next: ProgramError[]) => {
    setErrors(next);
    onErrorsRef.current?.(next);
  };

  // Compile and stage a new run whenever the code changes (or on request).
  useEffect(() => {
    let live = true;
    setRun(null);
    setHung(false);
    setStopped(null);
    report([]);
    (async () => {
      let code: string | undefined;
      if (language === 'jsx') {
        const out = await compileProgram(source);
        if (!live) return;
        if (out.error) return report([{ kind: 'compile', message: out.error.message, line: out.error.line }]);
        code = out.code;
      }
      // More source files, compiled the same way (imported as "./name").
      const modules: Record<string, string> = {};
      let extra: Record<string, string> = {};
      try {
        extra = JSON.parse(files || '{}');
      } catch {
        /* none */
      }
      for (const [name, body] of Object.entries(extra)) {
        if (!/\.(m?jsx?|tsx?)$/.test(name)) continue;
        const out = await compileProgram(body);
        if (!live) return;
        if (out.error) return report([{ kind: 'compile', message: `${name}: ${out.error.message}`, line: out.error.line }]);
        modules[name] = out.code!;
      }
      try {
        const staged = await window.tesellia.programs.stage(language === 'jsx' ? { language, code, css, modules } : { language, html: source, css, modules });
        if (live) setRun(staged);
      } catch (e) {
        if (live) report([{ kind: 'runtime', message: (e as Error).message }]);
      }
    })();
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [language, source, css, files, runKey, restart]);

  // Messages from the program.
  useEffect(() => {
    if (!run) return;
    let saveTimer: ReturnType<typeof setTimeout> | null = null;
    let pending: string | null = null;
    const flush = () => {
      if (pending === null) return;
      const json = pending;
      pending = null;
      window.tesellia.programs.setData(cardId, json).catch((e) => setErrors((x) => [...x, { kind: 'runtime', message: `Could not save data: ${(e as Error).message}` }]));
    };
    const onMessage = (e: MessageEvent) => {
      const win = frame.current?.contentWindow;
      if (!win || e.source !== win || !e.data || typeof e.data !== 'object') return;
      const m = e.data as { t: string; data?: unknown; message?: string; line?: number; height?: number };
      if (m.t === 'hello') {
        lastPong.current = Date.now();
        // Read the saved data now: it may have changed since this view opened.
        void window.tesellia.programs.get(cardId).then(async (p) => {
          let saved: unknown = {};
          try {
            saved = JSON.parse(p?.data ?? dataRef.current ?? '{}');
          } catch {
            /* corrupt data: start empty */
          }
          const granted = await loadProgramInputs(p?.inputs ?? inputsRef.current);
          lastSent.current = JSON.stringify(granted);
          win.postMessage({ t: 'init', data: saved, inputs: granted, card: { id: cardId, title: titleRef.current }, theme: darkNow() ? 'dark' : 'light' }, '*');
        });
      } else if (m.t === 'set' && m.data && typeof m.data === 'object') {
        pending = JSON.stringify(m.data);
        dataRef.current = pending;
        if (saveTimer) clearTimeout(saveTimer);
        saveTimer = setTimeout(flush, 300);
      } else if (m.t === 'error') {
        setErrors((x) => {
          const next = [...x, { kind: 'runtime' as const, message: String(m.message ?? 'error'), line: m.line }].slice(-5);
          onErrorsRef.current?.(next);
          return next;
        });
      } else if (m.t === 'size' && typeof m.height === 'number') {
        setHeight(Math.max(minHeight, Math.min(maxHeight, m.height)));
      } else if (m.t === 'pong') {
        lastPong.current = Date.now();
        setHung(false);
      }
    };
    window.addEventListener('message', onMessage);
    // Shared cards changed (edited here, by the CLI, …): send what changed.
    let refreshTimer: ReturnType<typeof setTimeout> | null = null;
    const send = async () => {
      const win = frame.current?.contentWindow;
      if (!win || !lastPong.current) return;
      const now = JSON.stringify(await loadProgramInputs(inputsRef.current));
      if (now === lastSent.current) return;
      lastSent.current = now;
      win.postMessage({ t: 'inputs', inputs: JSON.parse(now) }, '*');
    };
    const refreshInputs = () => {
      // Wait a moment so new grants have reached this component before reading them.
      if (refreshTimer) clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => void send(), 250);
    };
    window.addEventListener('tesellia:data-changed', refreshInputs);
    window.addEventListener('tesellia:inputs-changed', refreshInputs);
    // Edits made elsewhere in the app don't announce themselves: look again now and then.
    const poll = setInterval(() => void send(), 2500);
    // Heartbeat: a program stuck in a loop stops answering.
    const beat = setInterval(() => {
      const win = frame.current?.contentWindow;
      if (!win || !lastPong.current) return;
      win.postMessage({ t: 'ping' }, '*');
      if (Date.now() - lastPong.current > 4500) setHung(true);
    }, 1500);
    return () => {
      window.removeEventListener('message', onMessage);
      window.removeEventListener('tesellia:data-changed', refreshInputs);
      window.removeEventListener('tesellia:inputs-changed', refreshInputs);
      if (refreshTimer) clearTimeout(refreshTimer);
      clearInterval(poll);
      clearInterval(beat);
      if (saveTimer) clearTimeout(saveTimer);
      flush();
    };
  }, [run, cardId, minHeight, maxHeight]);

  async function stop() {
    if (!run) return;
    const r = await window.tesellia.programs.kill(run.token);
    setHung(false);
    setStopped(r.killed ? 'Program stopped.' : `Could not stop it (${r.reason ?? 'unknown'}).`);
    if (r.killed) setRun(null);
  }

  return (
    <div className="program-frame" data-program-card={cardId}>
      {run && !stopped && (
        <iframe
          key={run.token}
          ref={frame}
          title={title || 'Program'}
          src={run.url}
          sandbox="allow-scripts allow-modals allow-pointer-lock"
          style={{ height: autoHeight ? height : '100%' }}
          data-token={run.token}
        />
      )}
      {hung && (
        <div className="program-hung small">
          This program is not responding.
          <button className="btn btn-error btn-small" onClick={stop}>
            Stop it
          </button>
        </div>
      )}
      {stopped && (
        <div className="program-stopped small muted">
          {stopped}{' '}
          <button className="btn btn-ghost btn-small" onClick={() => setRestart((n) => n + 1)}>
            ▶ Run again
          </button>
        </div>
      )}
      {errors.length > 0 && (
        <div className="program-errors small">
          {errors.map((e, i) => (
            <div key={i}>
              <strong>{e.kind === 'compile' ? 'Syntax error' : 'Error'}</strong>
              {e.line ? ` (line ${e.line})` : ''}: {e.message}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
