// A program card: the running program, its code (edit, save, run), and notes.
import { useEffect, useRef, useState, type ComponentProps } from 'react';
import type { Program, TagWithCount } from '../tesellia';
import { CardEditor } from '../CardEditor';
import { ProgramFrame, type ProgramError } from './ProgramFrame';
import { PROGRAM_LIBRARIES } from './compile';

type Props = ComponentProps<typeof CardEditor>;

function parseFiles(json: string | undefined): Record<string, string> {
  try {
    const v = JSON.parse(json || '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

/** A plain-text code area: Tab indents, Ctrl+S saves, Ctrl+Enter saves and runs. */
function CodeArea({ value, onChange, onSave, label }: { value: string; onChange(v: string): void; onSave(): void; label: string }) {
  return (
    <textarea
      className="code-input"
      aria-label={label}
      spellCheck={false}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => {
        const t = e.currentTarget;
        if (e.key === 'Tab' && !e.shiftKey) {
          e.preventDefault();
          const { selectionStart: a, selectionEnd: b } = t;
          const next = value.slice(0, a) + '  ' + value.slice(b);
          onChange(next);
          requestAnimationFrame(() => t.setSelectionRange(a + 2, a + 2));
        } else if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'Enter')) {
          e.preventDefault();
          onSave();
        }
      }}
    />
  );
}

export function ProgramCardView(props: Props) {
  const [program, setProgram] = useState<Program | null>(null);
  const [title, setTitle] = useState('');
  const [mode, setMode] = useState<'run' | 'code'>('run');
  const [tab, setTab] = useState<string>('code'); // 'code' | 'css' | an extra file's name
  const [draft, setDraft] = useState<{ language: Program['language']; source: string; css: string; files: Record<string, string> } | null>(null);
  const [dataOpen, setDataOpen] = useState(false);
  const [tags, setTags] = useState<TagWithCount[]>([]);
  const [newFile, setNewFile] = useState<string | null>(null);
  const [runKey, setRunKey] = useState(0);
  const [errors, setErrors] = useState<ProgramError[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const initialMode = useRef(false);

  useEffect(() => {
    window.tesellia.programs.get(props.id).then((p) => {
      setProgram(p);
      if (p) setDraft({ language: p.language, source: p.source, css: p.css, files: parseFiles(p.files) });
      if (p && !initialMode.current) {
        initialMode.current = true;
        if (!p.source.trim()) setMode('code');
      }
    });
    window.tesellia.cards.get(props.id).then((c) => setTitle(c?.title ?? ''));
  }, [props.id]);

  if (!program || !draft) return null;
  const dirty =
    draft.language !== program.language || draft.source !== program.source || draft.css !== program.css || JSON.stringify(draft.files) !== JSON.stringify(parseFiles(program.files));
  const granted: { name: string; tagId: string }[] = (() => {
    try {
      return JSON.parse(program.inputs || '[]');
    } catch {
      return [];
    }
  })();
  const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '') || 'cards';

  async function toggleGrant(tagId: string, tagName: string, on: boolean) {
    const next = on ? [...granted.filter((g) => g.tagId !== tagId), { name: slug(tagName), tagId }] : granted.filter((g) => g.tagId !== tagId);
    try {
      const p = await window.tesellia.programs.setInputs(props.id, JSON.stringify(next));
      setProgram(p);
      window.dispatchEvent(new Event('tesellia:inputs-changed'));
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function save() {
    if (!draft) return;
    setSaving(true);
    try {
      const p = await window.tesellia.programs.save(props.id, draft.language, draft.source, draft.css, JSON.stringify(draft.files));
      setProgram(p);
      setRunKey((k) => k + 1);
      setError(null);
      props.onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function resetData() {
    if (!confirm('Clear the data this program has saved?')) return;
    await window.tesellia.programs.setData(props.id, '{}');
    setProgram((p) => p && { ...p, data: '{}' });
    setRunKey((k) => k + 1);
  }

  return (
    <div className="program-card">
      <div className="program-toolbar small">
        <span className="view-toggle">
          <button className={mode === 'run' ? 'active' : ''} onClick={() => setMode('run')}>
            ▶ Run
          </button>
          <button className={mode === 'code' ? 'active' : ''} onClick={() => setMode('code')}>
            {'</>'} Code
          </button>
        </span>
        <button className="btn btn-ghost btn-small" title="Run again from the start" onClick={() => setRunKey((k) => k + 1)}>
          ⟳ Restart
        </button>
        {mode === 'code' && (
          <>
            <select
              className="program-language"
              value={draft.language}
              onChange={(e) => setDraft({ ...draft, language: e.target.value as Program['language'] })}
              title="Language"
            >
              <option value="jsx">React (JSX / TypeScript)</option>
              <option value="html">HTML page</option>
            </select>
            <button className="btn btn-primary btn-small program-save" disabled={saving || !dirty} onClick={save} title="Save and run (Ctrl+S / Ctrl+Enter)">
              {dirty ? 'Save & run' : 'Saved'}
            </button>
          </>
        )}
        <button className="btn btn-ghost btn-small program-reset" title="Clear the data the program saved" onClick={resetData}>
          Reset data
        </button>
        <button
          className={`btn btn-ghost btn-small program-data ${dataOpen ? 'active' : ''}`}
          title="Let this program read the cards of some tags"
          onClick={async () => {
            if (!dataOpen) setTags(await window.tesellia.tags.list());
            setDataOpen((o) => !o);
          }}
        >
          Data ({granted.length})
        </button>
      </div>
      {dataOpen && (
        <div className="program-grants small">
          <p className="muted">
            Programs can't see your vault. Share the cards of a tag (titles and properties, read-only) and read them with{' '}
            <code>useInput('name')</code> from <code>tesellia</code>.
          </p>
          {tags.length === 0 && <p className="muted">No tags yet.</p>}
          {tags.map((t) => {
            const g = granted.find((x) => x.tagId === t.id);
            return (
              <label key={t.id} className="program-grant">
                <input type="checkbox" checked={!!g} onChange={(e) => toggleGrant(t.id, t.name, e.target.checked)} /> #{t.name}
                {g && <code className="muted"> useInput('{g.name}')</code>}
              </label>
            );
          })}
        </div>
      )}
      {error && <div className="terminal-alert terminal-alert-error small">{error}</div>}
      {mode === 'code' && (
        <div className="program-code">
          <div className="program-tabs small">
            <button className={tab === 'code' ? 'active' : ''} onClick={() => setTab('code')}>
              {draft.language === 'jsx' ? 'program.jsx' : 'index.html'}
            </button>
            {Object.keys(draft.files).map((name) => (
              <button key={name} className={tab === name ? 'active' : ''} onClick={() => setTab(name)} onDoubleClick={() => {
                if (!confirm(`Remove ${name} from this program?`)) return;
                const { [name]: _gone, ...rest } = draft.files;
                void _gone;
                setDraft({ ...draft, files: rest });
                setTab('code');
              }} title="Double-click to remove">
                {name}
              </button>
            ))}
            <button className={tab === 'css' ? 'active' : ''} onClick={() => setTab('css')}>
              style.css
            </button>
            {newFile === null ? (
              <button title="Add a source file (import it as ./name)" onClick={() => setNewFile('')}>
                +
              </button>
            ) : (
              <input
                autoFocus
                className="program-new-file"
                placeholder="utils.ts"
                value={newFile}
                onChange={(e) => setNewFile(e.target.value)}
                onBlur={() => setNewFile(null)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setNewFile(null);
                  if (e.key !== 'Enter') return;
                  const name = newFile.trim();
                  if (/^[\w.\-/]+\.(tsx?|jsx?)$/.test(name) && !draft.files[name]) {
                    setDraft({ ...draft, files: { ...draft.files, [name]: '' } });
                    setTab(name);
                  }
                  setNewFile(null);
                }}
              />
            )}
            <span className="muted program-libs" title="Modules a program can import">
              import: {PROGRAM_LIBRARIES.join(' · ')}
            </span>
          </div>
          {tab === 'code' ? (
            <CodeArea label="Program code" value={draft.source} onChange={(source) => setDraft({ ...draft, source })} onSave={save} />
          ) : tab === 'css' ? (
            <CodeArea label="Program CSS" value={draft.css} onChange={(css) => setDraft({ ...draft, css })} onSave={save} />
          ) : (
            <CodeArea label={`File ${tab}`} value={draft.files[tab] ?? ''} onChange={(body) => setDraft({ ...draft, files: { ...draft.files, [tab]: body } })} onSave={save} />
          )}
          {errors.some((e) => e.line) && <div className="muted small">Line numbers refer to {draft.language === 'jsx' ? 'program.jsx' : 'the page'}.</div>}
        </div>
      )}
      <ProgramFrame
        cardId={props.id}
        title={title}
        language={program.language}
        source={program.source}
        css={program.css}
        data={program.data}
        files={program.files}
        inputs={program.inputs}
        runKey={runKey}
        onErrors={setErrors}
      />
      <div className="program-notes">
        <CardEditor {...props} notesPlaceholder="Notes about this program…" />
      </div>
    </div>
  );
}
