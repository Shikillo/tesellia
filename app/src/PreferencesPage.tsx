// App preferences (every vault and window): appearance, editor, spelling, startup.
import { useEffect, useState } from 'react';
import type { LocalApiStatus, Preferences } from './tesellia';

/** The local HTTP API: on/off, port, token, an example. */
function LocalApiSection() {
  const [s, setS] = useState<LocalApiStatus | null>(null);
  const [showToken, setShowToken] = useState(false);
  const [port, setPort] = useState('');
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    window.tesellia.api.status().then((st) => {
      setS(st);
      setPort(String(st.port));
    }, (e) => setError(e.message));
  }, []);
  const configure = (patch: Parameters<typeof window.tesellia.api.configure>[0]) =>
    window.tesellia.api.configure(patch).then(
      (st) => {
        setS(st);
        setPort(String(st.port));
        setError(null);
      },
      (e) => setError((e as Error).message),
    );
  if (!s) return null;
  const example = `curl -H "Authorization: Bearer ${showToken ? s.token : '<token>'}" ${s.url}/cards?query=ideas`;
  return (
    <section className="settings-section local-api">
      <h3>Local API</h3>
      <p className="muted small">
        Lets scripts and other apps on this computer read and add cards, journal entries and tasks in the open vault over HTTP (127.0.0.1 only, with a token).
      </p>
      <label className="pref-row">
        <span>Enabled</span>
        <input type="checkbox" checked={s.enabled} onChange={(e) => configure({ enabled: e.target.checked })} data-pref="api" />
        <span className="small muted api-state">{s.running ? `running at ${s.url}` : s.enabled ? (s.error ?? 'not running') : 'off'}</span>
      </label>
      <label className="pref-row">
        <span>Port</span>
        <input
          type="number"
          min={1024}
          max={65535}
          value={port}
          onChange={(e) => setPort(e.target.value)}
          onBlur={() => Number(port) !== s.port && configure({ port: Number(port) })}
        />
      </label>
      <div className="pref-row">
        <span>Token</span>
        <code className="api-token">{showToken ? s.token : '•'.repeat(16)}</code>
        <button className="btn btn-ghost btn-small" onClick={() => setShowToken((v) => !v)}>
          {showToken ? 'Hide' : 'Show'}
        </button>
        <button className="btn btn-ghost btn-small" onClick={() => void navigator.clipboard.writeText(s.token)}>
          Copy
        </button>
        <button className="btn btn-ghost btn-small" title="Old token stops working" onClick={() => confirm('Make a new token? Scripts using the old one will stop working.') && configure({ newToken: true })}>
          New token
        </button>
      </div>
      {error && <div className="terminal-alert terminal-alert-error small">{error}</div>}
      <pre className="small api-example">{example}</pre>
      <p className="muted small">
        Endpoints: GET /cards, POST /cards {'{title, markdown, tags}'}, GET|PATCH|DELETE /cards/:id, POST /cards/:id/append, GET /tags, GET /boards, GET /journal/:date, POST /journal/:date/append, GET /tasks, POST /tasks/check.
      </p>
    </section>
  );
}

function Choices<T extends string>({ value, options, onChange, name }: { value: T; options: [T, string][]; onChange(v: T): void; name: string }) {
  return (
    <span className="pref-choices" role="radiogroup" aria-label={name} data-pref={name}>
      {options.map(([v, label]) => (
        <button key={v} role="radio" aria-checked={v === value} className={v === value ? 'active' : ''} data-value={v} onClick={() => onChange(v)}>
          {label}
        </button>
      ))}
    </span>
  );
}

const SPELL_NAMES: Record<string, string> = { en: 'English', es: 'Español', fr: 'Français' };

export function PreferencesPage() {
  const [p, setP] = useState<Preferences | null>(null);
  const [langs, setLangs] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    window.tesellia.prefs.get().then(setP, (e) => setError(e.message));
    window.tesellia.prefs.languages().then(setLangs, () => {});
    return window.tesellia.prefs.onChange(setP);
  }, []);

  const set = (patch: Partial<Preferences>) =>
    window.tesellia.prefs.set(patch).then(setP, (e) => setError((e as Error).message));

  if (!p) return <main className="wide-pane prefs-page">{error && <div className="terminal-alert terminal-alert-error">{error}</div>}</main>;

  return (
    <main className="wide-pane vault-settings prefs-page">
      <h2>Preferences</h2>
      <p className="muted small">These apply to every vault and window.</p>
      {error && <div className="terminal-alert terminal-alert-error">{error}</div>}

      <section className="settings-section">
        <h3>Appearance</h3>
        <label className="pref-row">
          <span>Zoom</span>
          <select value={p.zoom} onChange={(e) => set({ zoom: Number(e.target.value) })} data-pref="zoom">
            {[0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.5].map((z) => (
              <option key={z} value={z}>
                {Math.round(z * 100)}%
              </option>
            ))}
          </select>
          <span className="muted small">Ctrl + / Ctrl − / Ctrl 0</span>
        </label>
        <label className="pref-row">
          <span>Text size</span>
          <select value={p.fontSize} onChange={(e) => set({ fontSize: Number(e.target.value) })} data-pref="fontSize">
            {[12, 13, 14, 15, 16, 18].map((n) => (
              <option key={n} value={n}>
                {n}px
              </option>
            ))}
          </select>
        </label>
      </section>

      <section className="settings-section">
        <h3>Editor</h3>
        <label className="pref-row">
          <span>Note font</span>
          <Choices name="noteFont" value={p.noteFont} options={[['mono', 'Monospace'], ['sans', 'Sans-serif'], ['serif', 'Serif']]} onChange={(noteFont) => set({ noteFont })} />
        </label>
        <label className="pref-row">
          <span>Editor width</span>
          <Choices name="editorWidth" value={p.editorWidth} options={[['narrow', 'Narrow'], ['normal', 'Normal'], ['wide', 'Full width']]} onChange={(editorWidth) => set({ editorWidth })} />
        </label>
        <label className="pref-row">
          <span>Spell checking</span>
          <input type="checkbox" checked={p.spellcheck} onChange={(e) => set({ spellcheck: e.target.checked })} data-pref="spellcheck" />
          <span className="muted small">right-click a marked word for suggestions</span>
        </label>
        {p.spellcheck && langs.length > 0 && (
          <div className="pref-row">
            <span>Languages</span>
            <div className="pref-langs small">
              {langs.map((l) => (
                <label key={l}>
                  <input
                    type="checkbox"
                    checked={p.spellLanguages.includes(l)}
                    onChange={(e) => set({ spellLanguages: e.target.checked ? [...p.spellLanguages, l].slice(0, 3) : p.spellLanguages.filter((x) => x !== l) })}
                  />{' '}
                  {SPELL_NAMES[l.slice(0, 2)] ?? l}
                </label>
              ))}
            </div>
          </div>
        )}
      </section>

      <section className="settings-section">
        <h3>Desktop</h3>
        <label className="pref-row">
          <span>Quick capture</span>
          <input type="checkbox" checked={p.quickCapture} onChange={(e) => set({ quickCapture: e.target.checked })} data-pref="quickCapture" />
          <input
            className="capture-key"
            defaultValue={p.quickCaptureKey}
            title="Shortcut, e.g. CommandOrControl+Shift+Space"
            onBlur={(e) => e.target.value !== p.quickCaptureKey && set({ quickCaptureKey: e.target.value.trim() })}
          />
          <button className="btn btn-ghost btn-small" onClick={() => void window.tesellia.capture.open()}>
            Try it
          </button>
        </label>
        <p className="muted small">A global shortcut opens a small window from anywhere; Ctrl+Enter adds the note to today’s journal (or a new card).</p>
        <label className="pref-row">
          <span>Notifications</span>
          <input type="checkbox" checked={p.notifications} onChange={(e) => set({ notifications: e.target.checked })} data-pref="notifications" />
          <span className="muted small">when an automatic backup fails, or a long import finishes in the background</span>
        </label>
      </section>

      <LocalApiSection />

      <section className="settings-section">
        <h3>Startup</h3>
        <label className="pref-row">
          <span>When Tesellia starts</span>
          <Choices
            name="startup"
            value={p.startup}
            options={[
              ['restore', 'Reopen my windows'],
              ['last', 'Open the last vault'],
              ['picker', 'Show the vault list'],
            ]}
            onChange={(startup) => set({ startup })}
          />
        </label>
        <p className="muted small">Windows: Ctrl+Shift+N opens another window (each can show a different vault, or the same one).</p>
      </section>
      <footer className="prefs-signature">By Zero Systems</footer>
    </main>
  );
}
