// The quick capture window: type, Ctrl+Enter saves to today's journal (or a new card), Esc closes.
import { useEffect, useRef, useState } from 'react';

export function QuickCapture() {
  const [text, setText] = useState('');
  const [target, setTarget] = useState<'journal' | 'card'>(() => {
    try {
      return localStorage.getItem('tesellia.capture.target') === 'card' ? 'card' : 'journal';
    } catch {
      return 'journal';
    }
  });
  const [vault, setVault] = useState<string | null | undefined>(undefined);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    document.title = 'Quick capture — Tesellia';
    const load = () => {
      window.tesellia.capture.info().then((i) => setVault(i.vault), () => setVault(null));
      area.current?.focus();
    };
    load();
    return window.tesellia.capture.onShown(load);
  }, []);
  useEffect(() => {
    try {
      localStorage.setItem('tesellia.capture.target', target);
    } catch {
      /* no storage */
    }
  }, [target]);

  async function save() {
    try {
      const r = await window.tesellia.capture.save(text, target);
      setText('');
      setMessage({ text: r.kind === 'journal' ? 'Added to today’s journal.' : `Saved as “${r.title || 'Untitled'}”.` });
      setTimeout(() => {
        setMessage(null);
        void window.tesellia.capture.close();
      }, 900);
    } catch (e) {
      setMessage({ text: (e as Error).message, error: true });
    }
  }

  return (
    <main className="quick-capture">
      <header className="t-row space-between small">
        <strong>Quick capture</strong>
        <span className="muted">{vault === undefined ? '' : vault ? `into ${vault}` : 'no vault open'}</span>
      </header>
      <textarea
        ref={area}
        autoFocus
        value={text}
        placeholder={target === 'card' ? 'First line is the title… (Markdown)' : 'A thought for today’s journal… (Markdown)'}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') void window.tesellia.capture.close();
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            void save();
          }
        }}
      />
      <footer className="t-row space-between small">
        <span className="view-toggle">
          <button className={target === 'journal' ? 'active' : ''} onClick={() => setTarget('journal')}>
            Today’s journal
          </button>
          <button className={target === 'card' ? 'active' : ''} onClick={() => setTarget('card')}>
            New card
          </button>
        </span>
        {message ? (
          <span className={message.error ? 'error' : 'muted'}>{message.text}</span>
        ) : (
          <button className="btn btn-primary btn-small" disabled={!text.trim() || !vault} onClick={save}>
            Save (Ctrl+Enter)
          </button>
        )}
      </footer>
    </main>
  );
}
