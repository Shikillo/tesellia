// Pick a starter for a new program.
import { NierDialog } from '../NierDialog';
import { PROGRAM_TEMPLATES, type ProgramTemplate } from './templates';

export function NewProgramDialog({ onPick, onClose }: { onPick(t: ProgramTemplate): void; onClose(): void }) {
  return (
    <NierDialog className="new-program" onClose={onClose}>
      {(close) => (
      <div className="nier-dialog-inner new-program" onKeyDown={(e) => e.key === 'Escape' && close()}>
        <h3>New program</h3>
        <p className="muted small">A program is a card that runs code: a React component or an HTML page. It runs sandboxed (no internet, no access to your vault) and can save its own data.</p>
        <ul className="program-templates">
          {PROGRAM_TEMPLATES.map((t, i) => (
            <li key={t.id}>
              <button autoFocus={i === 0} data-template={t.id} onClick={() => onPick(t)}>
                <strong>{t.title}</strong>
                <span className="muted small">{t.hint}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
      )}
    </NierDialog>
  );
}
