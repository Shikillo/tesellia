// Finishing touches for statically rendered documents (whiteboard cards): formulas and code.
import katex from 'katex';
import hljs from 'highlight.js/lib/common';

export function enhanceStaticHtml(root: HTMLElement) {
  root.querySelectorAll<HTMLElement>('[data-type="inline-math"], [data-type="block-math"]').forEach((el) => {
    const latex = el.getAttribute('data-latex') ?? '';
    try {
      katex.render(latex, el, { throwOnError: false, displayMode: el.dataset.type === 'block-math' });
    } catch {
      el.textContent = latex;
    }
  });
  root.querySelectorAll<HTMLElement>('pre code').forEach((el) => {
    const lang = /language-([\w-]+)/.exec(el.className)?.[1];
    if (!lang || !hljs.getLanguage(lang)) return;
    try {
      el.innerHTML = hljs.highlight(el.textContent ?? '', { language: lang }).value;
      el.classList.add('hljs');
    } catch {
      /* leave plain */
    }
  });
}
