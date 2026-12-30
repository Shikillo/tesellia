import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { RecentVault, VaultInfo } from './tesellia';
import { relativeTime } from './doc';

interface Props {
  onOpened(vault: VaultInfo): void;
}

export function VaultPicker({ onOpened }: Props) {
  const [recent, setRecent] = useState<RecentVault[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [parent, setParent] = useState<string | null>(null);

  const refresh = () => window.tesellia.vaults.recent().then(setRecent, (e) => setError(e.message));
  useEffect(() => {
    refresh();
  }, []);

  async function run(action: () => Promise<void>) {
    setError(null);
    setNotice(null);
    try {
      await action();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const open = (path: string) =>
    run(async () => {
      const res = await window.tesellia.vaults.open(path);
      if ('focusedOther' in res) setNotice('That vault is already open in another window.');
      else onOpened(res);
    });

  const openFolder = () =>
    run(async () => {
      const path = await window.tesellia.vaults.chooseFolder('open');
      if (path) await open(path);
    });

  const chooseParent = () =>
    run(async () => {
      const path = await window.tesellia.vaults.chooseFolder('create');
      if (path) setParent(path);
    });

  const create = (e: FormEvent) => {
    e.preventDefault();
    if (!parent) return;
    run(async () => onOpened(await window.tesellia.vaults.create(parent, name)));
  };

  const forget = (path: string) => run(async () => {
    await window.tesellia.vaults.forget(path);
    await refresh();
  });

  // Keys: 1 new vault · 2 open a folder · ↑↓ recent vaults · Enter open
  const [cursor, setCursor] = useState(0);
  const screenRef = useRef<HTMLDivElement>(null);
  useEffect(() => screenRef.current?.focus({ preventScroll: true }), []);
  const onKeyDown = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('input, form')) return;
    if (e.key === '1') {
      e.preventDefault();
      setCreating(true);
    } else if (e.key === '2') {
      e.preventDefault();
      void openFolder();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setCursor((c) => Math.max(0, Math.min(recent.length - 1, c + (e.key === 'ArrowDown' ? 1 : -1))));
    } else if (e.key === 'Enter' && recent[cursor] && !recent[cursor].missing) {
      e.preventDefault();
      void open(recent[cursor].path);
    }
  };

  return (
    <div className="vault-screen" tabIndex={-1} onKeyDown={onKeyDown} ref={screenRef}>
      <div className="nier-watermark" aria-hidden>
        Tesellia
      </div>
      <div className="vault-frame">
        <div className="vault-main">
          <div className="nier-caption">System · Vaults</div>
          <p className="vault-intro">Your notes live in a vault: a folder on this computer. Nothing leaves it.</p>

          {error && <div className="terminal-alert terminal-alert-error">{error}</div>}
          {notice && <div className="terminal-alert terminal-alert-primary">{notice}</div>}

          {creating ? (
            <form className="vault-create" onSubmit={create}>
              <div className="nier-caption">New vault</div>
              <label htmlFor="vault-name">Name</label>
              <input id="vault-name" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="My Knowledge Base" />
              <label>Location</label>
              <div className="vault-location">
                <button type="button" className="btn btn-default btn-small" onClick={chooseParent}>
                  Choose folder…
                </button>
                <span className="muted path">{parent ? `${parent}/${name.trim() || '…'}` : 'no folder chosen'}</span>
              </div>
              <div className="vault-actions">
                <button type="submit" className="btn btn-primary" disabled={!parent || !name.trim()}>
                  Create vault
                </button>
                <button type="button" className="btn btn-ghost" onClick={() => setCreating(false)}>
                  Cancel
                </button>
              </div>
            </form>
          ) : (
            <nav className="vault-options">
              <button className="nier-section" onClick={() => setCreating(true)} data-vault-action="create">
                <span className="nier-num">1.</span>
                <span>Create new vault</span>
              </button>
              <button className="nier-section" onClick={openFolder} data-vault-action="open">
                <span className="nier-num">2.</span>
                <span>Open existing vault…</span>
              </button>
            </nav>
          )}

          <div className="nier-caption vault-recent-caption">Recent vaults</div>
          {recent.length === 0 ? (
            <p className="muted">No vaults yet. Create one above.</p>
          ) : (
            <ul className="nier-list vault-list">
              {recent.map((v, i) => (
                <li key={v.path}>
                  <div className={`nier-item vault-row ${i === cursor ? 'cursor' : ''}`} onMouseEnter={() => setCursor(i)}>
                    <button className="vault-open" disabled={v.missing} onClick={() => open(v.path)} title={v.path}>
                      <span className="nier-item-label">{v.name}</span>
                      <span className="vault-path">{v.path}</span>
                    </button>
                    <span className="nier-item-hint">{v.missing ? 'missing' : v.openedAt ? relativeTime(v.openedAt) : ''}</span>
                    <button className="vault-forget" onClick={() => forget(v.path)} title="Remove from list">
                      ×
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          <div className="nier-keys">
            <kbd>1</kbd> new · <kbd>2</kbd> open folder · <kbd>↑</kbd>
            <kbd>↓</kbd> recent · <kbd>Enter</kbd> open
          </div>
        </div>
        <div className="nier-right" aria-hidden>
          <span>Tesellia</span>
        </div>
      </div>
    </div>
  );
}
