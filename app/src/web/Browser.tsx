// In-app browser: tabs, address bar, save the page as a web card.
import { useEffect, useRef, useState } from 'react';
import type { CardSummary } from '../tesellia';
import { WebView, type WebState, type WebViewHandle } from './WebView';
import { addressToUrl, webCardFor } from './webCards';

export interface WebTab {
  id: string;
  /** '' = new tab (start page). */
  url: string;
  title?: string;
}

interface Props {
  tabs: WebTab[];
  activeId: string | null;
  onTabs(tabs: WebTab[], activeId: string | null): void;
  onOpenCard(id: string): void;
}

export const newTab = (url = ''): WebTab => ({ id: crypto.randomUUID(), url });

export function Browser({ tabs, activeId, onTabs, onOpenCard }: Props) {
  const active = tabs.find((t) => t.id === activeId) ?? tabs[0];

  function update(id: string, patch: Partial<WebTab>) {
    onTabs(tabs.map((t) => (t.id === id ? { ...t, ...patch } : t)), activeId);
  }

  function close(id: string) {
    const i = tabs.findIndex((t) => t.id === id);
    const rest = tabs.filter((t) => t.id !== id);
    const nextActive = id === active?.id ? (rest[Math.min(i, rest.length - 1)]?.id ?? null) : activeId;
    onTabs(rest.length ? rest : [newTab()], rest.length ? nextActive : null);
  }

  return (
    <main className="browser-pane">
      <div className="tab-strip" role="tablist">
        {tabs.map((t) => (
          <div key={t.id} className={`web-tab ${t.id === active?.id ? 'active' : ''}`} role="tab" aria-selected={t.id === active?.id}>
            <button className="web-tab-title" title={t.url || 'New tab'} onClick={() => onTabs(tabs, t.id)}>
              {t.title || (t.url ? hostLabel(t.url) : 'New tab')}
            </button>
            <button className="web-tab-close" title="Close tab" onClick={() => close(t.id)}>
              ×
            </button>
          </div>
        ))}
        <button
          className="web-tab-new"
          title="New tab"
          onClick={() => {
            const t = newTab();
            onTabs([...tabs, t], t.id);
          }}
        >
          +
        </button>
      </div>
      {tabs.map((t) => (
        <TabView
          key={t.id}
          tab={t}
          visible={t.id === active?.id}
          onUrl={(url, title) => update(t.id, { url, title })}
          onOpenCard={onOpenCard}
        />
      ))}
    </main>
  );
}

function hostLabel(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

interface TabProps {
  tab: WebTab;
  visible: boolean;
  onUrl(url: string, title?: string): void;
  onOpenCard(id: string): void;
}

function TabView({ tab, visible, onUrl, onOpenCard }: TabProps) {
  const view = useRef<WebViewHandle>(null);
  const [state, setState] = useState<WebState | null>(null);
  const [address, setAddress] = useState(tab.url);
  const [editing, setEditing] = useState(false);
  const [savedId, setSavedId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [started, setStarted] = useState(!!tab.url); // a webview exists once a page was requested
  const pageUrl = state?.url && state.url !== 'about:blank' ? state.url : tab.url;

  // Keep the address bar in sync with navigation (unless the user is typing).
  useEffect(() => {
    if (!editing && pageUrl) setAddress(pageUrl);
  }, [pageUrl, editing]);

  // Is this page already saved as a card?
  useEffect(() => {
    if (!pageUrl) return setSavedId(null);
    window.tesellia.cards.findByUrl(pageUrl).then(setSavedId, () => setSavedId(null));
  }, [pageUrl]);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 3500);
    return () => clearTimeout(t);
  }, [notice]);

  function go(input: string) {
    const url = addressToUrl(input);
    setEditing(false);
    setAddress(url);
    if (!started) {
      setStarted(true);
      onUrl(url);
    } else view.current?.load(url);
  }

  async function save() {
    if (!pageUrl) return;
    setBusy(true);
    try {
      const snap = await view.current?.snapshot();
      const { card, existed } = await webCardFor(pageUrl, snap && snap.url ? { ...snap, url: pageUrl } : undefined, { guestId: view.current?.guestId() });
      setSavedId(card.id);
      setNotice(existed ? 'Already in your library' : 'Saved as a card');
    } catch (e) {
      setNotice(`Could not save: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="tab-view" style={visible ? undefined : { display: 'none' }}>
      <form
        className="web-toolbar"
        onSubmit={(e) => {
          e.preventDefault();
          if (address.trim()) go(address);
        }}
      >
        <button type="button" className="btn btn-ghost btn-small" title="Back" disabled={!state?.canGoBack} onClick={() => view.current?.back()}>
          ‹
        </button>
        <button type="button" className="btn btn-ghost btn-small" title="Forward" disabled={!state?.canGoForward} onClick={() => view.current?.forward()}>
          ›
        </button>
        <button type="button" className="btn btn-ghost btn-small" title="Reload" disabled={!started} onClick={() => view.current?.reload()}>
          {state?.loading ? '×' : '⟳'}
        </button>
        <input
          className="address-bar"
          value={address}
          placeholder="Search or enter a web address"
          onFocus={(e) => {
            setEditing(true);
            e.target.select();
          }}
          onBlur={() => setEditing(false)}
          onChange={(e) => setAddress(e.target.value)}
        />
        {savedId ? (
          <button type="button" className="btn btn-default btn-small" title="Open the saved card" onClick={() => onOpenCard(savedId)}>
            Saved ✓
          </button>
        ) : (
          <button type="button" className="btn btn-primary btn-small" disabled={!pageUrl || busy} onClick={save}>
            {busy ? 'Saving…' : 'Save as card'}
          </button>
        )}
        <button
          type="button"
          className="btn btn-ghost btn-small"
          title="Open in your system browser"
          disabled={!pageUrl}
          onClick={() => void window.tesellia.web.openExternal(pageUrl)}
        >
          ↗
        </button>
      </form>
      {notice && <div className="web-notice small">{notice}</div>}
      {state?.error && <div className="terminal-alert terminal-alert-error small web-error">{state.error}</div>}
      {started ? (
        <WebView
          ref={view}
          url={tab.url}
          onState={(s) => {
            setState(s);
            if (s.url && s.url !== 'about:blank' && (s.url !== tab.url || s.title !== tab.title)) onUrl(s.url, s.title);
          }}
        />
      ) : (
        <StartPage onGo={go} onOpenCard={onOpenCard} />
      )}
    </div>
  );
}

function StartPage({ onGo, onOpenCard }: { onGo(url: string): void; onOpenCard(id: string): void }) {
  const [recent, setRecent] = useState<CardSummary[]>([]);
  useEffect(() => {
    window.tesellia.cards.list({ kind: 'web', limit: 24 }).then(setRecent, () => {});
  }, []);
  return (
    <div className="start-page">
      <pre className="muted">{`  ┌─────────────────────────────┐\n  │  type an address or search  │\n  └─────────────────────────────┘`}</pre>
      <p className="muted small">Pages open in an isolated session: they can't read your vault. Save a page as a card to keep it.</p>
      {recent.length > 0 && (
        <>
          <h3>Saved pages</h3>
          <ul className="start-list">
            {recent.map((c) => (
              <li key={c.id}>
                <button className="link" onClick={() => c.url && onGo(c.url)}>
                  {c.title || c.url}
                </button>
                <span className="muted small">{c.url ? hostLabel(c.url) : ''}</span>
                <button className="btn btn-ghost btn-small" onClick={() => onOpenCard(c.id)}>
                  card
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
