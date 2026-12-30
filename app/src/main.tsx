import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import 'halfmoon/css/halfmoon.min.css';
import 'halfmoon/css/cores/halfmoon.modern.css';
import 'katex/dist/katex.min.css';
import './app.css';
import './compat.css';
import './nier.css';
import './nier-theme.css';
import { App } from './App';

// On Linux the middle mouse button pastes the primary selection. The middle button is for
// panning (whiteboards) only: any paste that comes from it is dropped, everywhere in the app.
let middleAt = -Infinity;
const markMiddle = (e: MouseEvent) => {
  if (e.button !== 1) return;
  middleAt = performance.now();
  if (e.type === 'mouseup' || e.type === 'auxclick') e.preventDefault();
};
window.addEventListener('mousedown', markMiddle, true);
window.addEventListener('mouseup', markMiddle, true);
window.addEventListener('auxclick', markMiddle, true);
window.addEventListener(
  'paste',
  (e) => {
    if (performance.now() - middleAt < 600) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  },
  true,
);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
