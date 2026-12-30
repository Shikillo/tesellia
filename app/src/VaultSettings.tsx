// Vault settings: backups (automatic + manual, restore), Markdown export, storage cleanup.
import { useCallback, useEffect, useState } from 'react';
import type { BackupEntry, BackupSettings, CliStatus, FileInfo, StorageStats, VaultInfo } from './tesellia';

import { formatBytes } from './files';
import { relativeTime } from './doc';
import { exportVault } from './export/exportVault';

interface Props {
  vault: VaultInfo;
  /** Switch this window to another vault (e.g. a restored copy). */
  onVault(info: VaultInfo): void;
}

export function VaultSettings({ vault, onVault }: Props) {
  const [settings, setSettings] = useState<BackupSettings | null>(null);
  const [backups, setBackups] = useState<BackupEntry[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; error?: boolean; reveal?: string } | null>(null);
  const [restoring, setRestoring] = useState<{ zip: string; name: string } | null>(null);
  const [stats, setStats] = useState<StorageStats | null>(null);
  const [orphans, setOrphans] = useState<FileInfo[] | null>(null);
  const [cli, setCli] = useState<CliStatus | null>(null);

  const t = window.tesellia;
  const load = useCallback(async () => {
    setSettings(await t.backup.settings());
    setBackups(await t.backup.list());
    setStats(await t.storage.stats());
    setOrphans(await t.storage.orphans());
    setCli(await t.cli.status());
  }, [t]);

  useEffect(() => {
    void load();
    return t.backup.onDone(() => void load());
  }, [load, t]);

  async function run(label: string, action: () => Promise<void>) {
    setBusy(label);
    setMessage(null);
    try {
      await action();
    } catch (e) {
      setMessage({ text: (e as Error).message, error: true });
    } finally {
      setBusy(null);
    }
  }

  const update = (patch: Partial<Pick<BackupSettings, 'auto' | 'keep'>>) => run('settings', async () => setSettings(await t.backup.update(patch)));

  const backupNow = () =>
    run('backup', async () => {
      const info = await t.backup.now();
      setMessage({ text: `Backed up ${info.manifest.fileCount} files (${formatBytes(info.size)}).` });
      await load();
    });

  function startRestore(zip: string, vaultName: string, createdAt: number) {
    setRestoring({ zip, name: `${vaultName} (restored ${new Date(createdAt).toISOString().slice(0, 10)})` });
  }

  const restoreFromFile = () =>
    run('restore', async () => {
      const zip = await t.backup.chooseZip();
      if (!zip) return;
      const m = await t.backup.inspect(zip);
      startRestore(zip, m.vaultName, m.createdAt);
    });

  const confirmRestore = () =>
    run('restore', async () => {
      if (!restoring) return;
      const parent = await t.vaults.chooseFolder('create');
      if (!parent) return;
      const path = await t.backup.restore(restoring.zip, parent, restoring.name);
      setRestoring(null);
      const opened = await t.vaults.open(path);
      if ('focusedOther' in opened) setMessage({ text: 'Restored. It is already open in another window.' });
      else onVault(opened);
    });

  const exportMarkdown = () =>
    run('export', async () => {
      const dir = await t.exporter.chooseDir();
      if (!dir) return;
      const r = await exportVault(vault, dir, (msg) => setBusy(`export: ${msg}`));
      setMessage({ text: `Exported ${r.cards} cards, ${r.journal} journal entries, ${r.boards} whiteboards and ${r.assets} attachments.`, reveal: r.folder });
    });

  const cleanUp = () =>
    run('cleanup', async () => {
      if (!orphans?.length) return;
      const total = orphans.reduce((n, f) => n + f.size, 0);
      if (!confirm(`Delete ${orphans.length} unused file(s) (${formatBytes(total)})? Nothing in your notes, boards or trash uses them.`)) return;
      const n = await t.storage.deleteOrphans(orphans.map((f) => f.id));
      setMessage({ text: `Deleted ${n} unused file(s).` });
      await load();
    });

  const orphanBytes = orphans?.reduce((n, f) => n + f.size, 0) ?? 0;

  return (
    <main className="wide-pane vault-settings">
      <h2>Vault</h2>
      {message && (
        <div className={`terminal-alert ${message.error ? 'terminal-alert-error' : 'terminal-alert-primary'}`}>
          {message.text}{' '}
          {message.reveal && (
            <button className="link" onClick={() => void t.exporter.reveal(message.reveal!)}>
              Open folder
            </button>
          )}
        </div>
      )}
      {busy && <div className="muted small">working: {busy}…</div>}

      <section className="settings-section">
        <h3>Backups</h3>
        {settings && (
          <>
            <p className="small">
              Last backup:{' '}
              <strong>{settings.lastAt ? `${relativeTime(settings.lastAt)} (${new Date(settings.lastAt).toLocaleString()})` : 'never'}</strong>
            </p>
            <div className="settings-row">
              <span className="muted small">Folder</span>
              <code className="settings-path" title={settings.dir}>
                {settings.dir}
              </code>
              <button className="btn btn-ghost btn-small" onClick={() => run('settings', async () => setSettings((await t.backup.chooseDir()) ?? settings))}>
                Change…
              </button>
              <button className="btn btn-ghost btn-small" onClick={() => void t.backup.reveal()}>
                Open
              </button>
            </div>
            <div className="settings-row">
              <label className="settings-check">
                <input type="checkbox" checked={settings.auto} onChange={(e) => update({ auto: e.target.checked })} /> Back up automatically every day
              </label>
              <span className="muted small">keep the last</span>
              <input
                className="settings-num"
                type="number"
                min={1}
                max={100}
                value={settings.keep}
                onChange={(e) => Number(e.target.value) >= 1 && update({ keep: Number(e.target.value) })}
              />
            </div>
            <div className="t-row">
              <button className="btn btn-primary btn-small" disabled={!!busy} onClick={backupNow}>
                {busy === 'backup' ? 'Backing up…' : 'Back up now'}
              </button>
              <button className="btn btn-default btn-small" disabled={!!busy} onClick={restoreFromFile}>
                Restore from file…
              </button>
            </div>
            {backups.length > 0 && (
              <ul className="backup-list">
                {backups.map((b) => (
                  <li key={b.path}>
                    <span>{new Date(b.createdAt).toLocaleString()}</span>
                    <span className="muted small">{formatBytes(b.size)}</span>
                    <span className="muted small backup-name" title={b.path}>
                      {b.name}
                    </span>
                    <button className="btn btn-ghost btn-small" disabled={!!busy} onClick={() => startRestore(b.path, b.vaultName, b.createdAt)}>
                      Restore…
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        {restoring && (
          <form
            className="restore-form"
            onSubmit={(e) => {
              e.preventDefault();
              void confirmRestore();
            }}
          >
            <p className="small">
              The backup is restored as a <strong>new vault</strong> — your current vault is not touched. Name it, then choose where to put it.
            </p>
            <input value={restoring.name} onChange={(e) => setRestoring({ ...restoring, name: e.target.value })} />
            <div className="t-row">
              <button type="submit" className="btn btn-primary btn-small" disabled={!restoring.name.trim() || !!busy}>
                Choose folder and restore
              </button>
              <button type="button" className="btn btn-ghost btn-small" onClick={() => setRestoring(null)}>
                Cancel
              </button>
            </div>
          </form>
        )}
      </section>

      <section className="settings-section">
        <h3>Export</h3>
        <p className="small muted">Every card as a Markdown file (with tags and properties), the journal, whiteboard indexes and all attachments.</p>
        <button className="btn btn-default btn-small" disabled={!!busy} onClick={exportMarkdown}>
          Export as Markdown…
        </button>
      </section>

      <section className="settings-section">
        <h3>Storage</h3>
        {stats && (
          <p className="small">
            Database {formatBytes(stats.dbBytes)} · {stats.fileCount} files, {formatBytes(stats.filesBytes)}
          </p>
        )}
        {orphans && (
          <div className="t-row">
            <span className="small">
              {orphans.length ? `${orphans.length} unused file(s), ${formatBytes(orphanBytes)}` : 'No unused files.'}
            </span>
            {orphans.length > 0 && (
              <button className="btn btn-ghost btn-error btn-small" disabled={!!busy} onClick={cleanUp}>
                Clean up
              </button>
            )}
          </div>
        )}
      </section>

      <section className="settings-section cli-section">
        <h3>Command-line tool</h3>
        <p className="small muted">
          Search, read and write this vault from a terminal: <code>tesellia search …</code>, <code>tesellia cards create …</code>,{' '}
          <code>tesellia journal append …</code>, <code>tesellia props set …</code>. Changes appear here right away.
        </p>
        {cli && !cli.available && <p className="small error">The tool isn't built yet (npm run build:cli).</p>}
        {cli && cli.available && (
          <div className="t-row">
            {cli.installed ? (
              <>
                <span className="small">
                  Installed at <code>{cli.path}</code>
                  {!cli.onPath && ' — that folder is not on your PATH yet'}
                </span>
                <button className="btn btn-ghost btn-small" disabled={!!busy} onClick={() => run('cli', async () => setCli(await t.cli.uninstall()))}>
                  Uninstall
                </button>
              </>
            ) : (
              <button
                className="btn btn-default btn-small"
                disabled={!!busy || !cli.supported}
                onClick={() =>
                  run('cli', async () => {
                    const st = await t.cli.install();
                    setCli(st);
                    setMessage({ text: `Installed the tesellia command at ${st.path}.${st.onPath ? '' : ' Add its folder to your PATH to use it from any terminal.'}` });
                  })
                }
              >
                Install the tesellia command
              </button>
            )}
          </div>
        )}
      </section>

      <section className="settings-section">
        <h3>About this vault</h3>
        <p className="small muted">
          {vault.name} · <code>{vault.path}</code> · schema v{vault.schemaVersion}
        </p>
      </section>
    </main>
  );
}
