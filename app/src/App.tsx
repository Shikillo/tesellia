import { useEffect, useState } from 'react';
import type { Preferences, VaultInfo } from './tesellia';

/** Reflect the preferences the page controls (font size, note font, editor width) on <html>. */
function applyPrefs(p: Preferences) {
  const root = document.documentElement;
  root.style.setProperty('--global-font-size', `${p.fontSize}px`);
  root.dataset.noteFont = p.noteFont;
  root.dataset.editorWidth = p.editorWidth;
  root.dataset.theme = p.theme;
  // Halfmoon: the 'modern' core, light or dark like the theme (System follows the OS).
  root.dataset.bsCore = 'modern';
  root.dataset.bsTheme = 'light'; // no dark mode in this look
  root.dataset.menuIcons = String(p.menuIcons);
}
import { VaultPicker } from './VaultPicker';
import { Workspace } from './Workspace';
import { QuickCapture } from './QuickCapture';
import { Intro } from './Intro';

export function App() {
  if (location.hash === '#quick-capture') return <QuickCaptureApp />;
  return <MainApp />;
}

function QuickCaptureApp() {
  useEffect(() => {
    window.tesellia.prefs.get().then(applyPrefs, () => {});
    return window.tesellia.prefs.onChange(applyPrefs);
  }, []);
  return <QuickCapture />;
}

function MainApp() {
  const [vault, setVault] = useState<VaultInfo | null | undefined>(undefined);
  // the opening plays once per window
  const [intro, setIntro] = useState(() => {
    try {
      return !sessionStorage.getItem('tesellia.intro');
    } catch {
      return true;
    }
  });
  const endIntro = () => {
    try {
      sessionStorage.setItem('tesellia.intro', '1');
    } catch {
      /* fine: it just plays again next time */
    }
    setIntro(false);
  };

  useEffect(() => {
    window.tesellia.vault.current().then(setVault, () => setVault(null));
    window.tesellia.prefs.get().then(applyPrefs, () => {});
    return window.tesellia.prefs.onChange(applyPrefs);
  }, []);

  if (vault === undefined) return intro ? <Intro onDone={endIntro} /> : null; // first paint, before main answers

  const app = vault ? (
    <Workspace key={vault.id + vault.path} vault={vault} onVault={setVault} onClose={() => window.tesellia.vault.close().then(() => setVault(null))} />
  ) : (
    <VaultPicker onOpened={setVault} />
  );
  return (
    <>
      {app}
      {intro && <Intro onDone={endIntro} />}
    </>
  );
}
