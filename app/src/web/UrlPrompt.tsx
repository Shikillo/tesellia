// Small modal asking for a URL (Electron has no window.prompt).
import { NierDialog } from '../NierDialog';
import { useState } from 'react';
import { normalizeUrl } from './webCards';

interface Props {
  title?: string;
  onSubmit(url: string): void;
  onClose(): void;
}

export function UrlPrompt({ title = 'Save a web page as a card', onSubmit, onClose }: Props) {
  const [value, setValue] = useState('');
  const url = normalizeUrl(value);
  return (
    <NierDialog className="url-prompt" onClose={onClose}>
      {(close) => (
      <form
        className="nier-dialog-inner url-prompt"
        onSubmit={(e) => {
          e.preventDefault();
          if (url) onSubmit(url);
        }}
      >
        <header className="muted small">{title}</header>
        <input autoFocus placeholder="https://…" value={value} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && close()} />
        <div className="t-row space-between">
          <span className="muted small">{value && !url ? 'not a web address' : ''}</span>
          <div className="t-row">
            <button type="button" className="btn btn-ghost btn-small" onClick={close}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary btn-small" disabled={!url}>
              Save
            </button>
          </div>
        </div>
      </form>
      )}
    </NierDialog>
  );
}
