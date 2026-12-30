// Scripts run inside web pages (in the <webview>): read the selection, mark saved
// highlights, scroll to one, and extract the main article for the reader view.
// Pages talk back through console messages prefixed with "__tesellia:".
import type { Highlight } from '../tesellia';

/** Report selection changes and clicks on highlights (installed once per page). */
export const PAGE_HOOKS_JS = `(() => {
  if (window.__teselliaHooks) return true;
  window.__teselliaHooks = true;
  let last = '';
  const report = () => {
    const s = getSelection();
    const text = s && !s.isCollapsed ? s.toString().replace(/\\s+/g, ' ').trim() : '';
    if (text !== last) { last = text; console.log('__tesellia:sel:' + JSON.stringify({ text: text.slice(0, 300) })); }
  };
  document.addEventListener('mouseup', () => setTimeout(report, 0), true);
  document.addEventListener('keyup', report, true);
  document.addEventListener('selectionchange', () => { const s = getSelection(); if (!s || s.isCollapsed) report(); });
  document.addEventListener('click', (e) => {
    const m = e.target && e.target.closest && e.target.closest('mark[data-tesellia-hl]');
    if (m) console.log('__tesellia:hl:' + m.dataset.teselliaHl);
  }, true);
  return true;
})()`;

/** The selected text and the words around it (to find it again later). */
export const SELECTION_JS = `(() => {
  const s = getSelection();
  if (!s || s.isCollapsed || !s.rangeCount) return null;
  const r = s.getRangeAt(0);
  const text = s.toString().replace(/\\s+/g, ' ').trim();
  if (!text) return null;
  const before = document.createRange();
  before.setStart(document.body, 0);
  before.setEnd(r.startContainer, r.startOffset);
  const after = document.createRange();
  after.setStart(r.endContainer, r.endOffset);
  after.setEnd(document.body, document.body.childNodes.length);
  const norm = (t) => t.replace(/\\s+/g, ' ');
  const prefix = norm(before.toString()).slice(-48);
  const suffix = norm(after.toString()).slice(0, 48);
  s.removeAllRanges();
  return { text, prefix, suffix };
})()`;

/** Mark highlights on the page (replacing earlier marks). Returns the ids found. */
export function applyHighlightsJs(hls: Pick<Highlight, 'id' | 'text' | 'color' | 'data'>[]): string {
  const items = hls.map((h) => {
    let anchor: { prefix?: string; suffix?: string } = {};
    try {
      anchor = h.data ? JSON.parse(h.data) : {};
    } catch {
      /* no anchor */
    }
    return { id: h.id, text: h.text, color: h.color, prefix: anchor.prefix ?? '', suffix: anchor.suffix ?? '' };
  });
  return `(() => {
  const items = ${JSON.stringify(items)};
  for (const m of [...document.querySelectorAll('mark[data-tesellia-hl]')]) {
    const p = m.parentNode; while (m.firstChild) p.insertBefore(m.firstChild, m); p.removeChild(m); p.normalize();
  }
  if (!document.getElementById('tesellia-hl-style')) {
    const st = document.createElement('style'); st.id = 'tesellia-hl-style';
    st.textContent = 'mark[data-tesellia-hl]{color:inherit;border-radius:2px;cursor:pointer}mark[data-tesellia-hl].tesellia-flash{outline:3px solid #0090ff}';
    document.head.appendChild(st);
  }
  // Text of the page with whitespace collapsed, mapped back to text nodes.
  const nodes = []; let text = ''; const map = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, { acceptNode: (n) => {
    const p = n.parentElement; if (!p) return NodeFilter.FILTER_REJECT;
    const tag = p.tagName; if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'TEXTAREA') return NodeFilter.FILTER_REJECT;
    return NodeFilter.FILTER_ACCEPT; } });
  let prevSpace = true;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const v = n.nodeValue; nodes.push(n);
    for (let i = 0; i < v.length; i++) {
      const sp = /\\s/.test(v[i]);
      if (sp && prevSpace) continue;
      text += sp ? ' ' : v[i]; map.push([nodes.length - 1, i]); prevSpace = sp;
    }
  }
  const found = [];
  for (const it of items) {
    const q = it.text.replace(/\\s+/g, ' ');
    let best = -1, bestScore = -1;
    for (let at = text.indexOf(q); at >= 0; at = text.indexOf(q, at + 1)) {
      let score = 0;
      const pre = text.slice(Math.max(0, at - it.prefix.length), at), suf = text.slice(at + q.length, at + q.length + it.suffix.length);
      for (let k = 1; k <= Math.min(pre.length, it.prefix.length) && pre[pre.length - k] === it.prefix[it.prefix.length - k]; k++) score++;
      for (let k = 0; k < Math.min(suf.length, it.suffix.length) && suf[k] === it.suffix[k]; k++) score++;
      if (score > bestScore) { best = at; bestScore = score; }
    }
    if (best < 0) continue;
    const start = map[best], end = map[best + q.length - 1];
    if (!start || !end) continue;
    // Wrap each text node piece between start and end.
    for (let ni = end[0]; ni >= start[0]; ni--) {
      const node = nodes[ni];
      const a = ni === start[0] ? start[1] : 0, b = ni === end[0] ? end[1] + 1 : node.nodeValue.length;
      if (b <= a || !node.nodeValue.slice(a, b).trim()) continue;
      const r = document.createRange(); r.setStart(node, a); r.setEnd(node, b);
      const mark = document.createElement('mark'); mark.dataset.teselliaHl = it.id; mark.style.background = it.color + '66';
      try { r.surroundContents(mark); } catch {}
    }
    found.push(it.id);
  }
  return found;
})()`;
}

export const scrollToHighlightJs = (id: string) => `(() => {
  const m = document.querySelector('mark[data-tesellia-hl="${id.replace(/[^\w-]/g, '')}"]');
  if (!m) return false;
  m.scrollIntoView({ block: 'center', behavior: 'smooth' });
  m.classList.add('tesellia-flash'); setTimeout(() => m.classList.remove('tesellia-flash'), 1200);
  return true;
})()`;

/** The page's main article as simple HTML (for the reader view). */
export const READER_JS = `(() => {
  const textLen = (el) => [...el.querySelectorAll('p, li, pre, blockquote')].reduce((n, p) => n + p.textContent.trim().length, 0);
  let root = document.querySelector('article') || document.querySelector('main, [role="main"]');
  if (!root || textLen(root) < 200) {
    let best = document.body, bestLen = 0;
    for (const el of document.querySelectorAll('article, main, section, div')) {
      const len = textLen(el);
      // Prefer the smallest element holding most of the text.
      if (len > bestLen * 1.2 || (len >= bestLen * 0.9 && best.contains(el) && len > 0)) { best = el; bestLen = len; }
    }
    root = best;
  }
  const keep = new Set(['P','H1','H2','H3','H4','H5','H6','UL','OL','LI','BLOCKQUOTE','PRE','CODE','EM','STRONG','B','I','A','BR','HR','TABLE','THEAD','TBODY','TR','TD','TH','FIGURE','FIGCAPTION','IMG','SUP','SUB','DL','DT','DD']);
  const drop = new Set(['SCRIPT','STYLE','NOSCRIPT','NAV','ASIDE','FORM','BUTTON','INPUT','IFRAME','SVG','FOOTER','HEADER','SELECT','TEXTAREA','CANVAS','VIDEO','AUDIO']);
  const out = document.createElement('div');
  const copy = (src, dst) => {
    for (const n of src.childNodes) {
      if (n.nodeType === 3) { dst.appendChild(document.createTextNode(n.nodeValue)); continue; }
      if (n.nodeType !== 1 || drop.has(n.tagName)) continue;
      const cs = getComputedStyle(n);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      if (keep.has(n.tagName)) {
        const el = document.createElement(n.tagName);
        if (n.tagName === 'A' && n.href) el.setAttribute('href', n.href);
        if (n.tagName === 'IMG') { if (n.currentSrc || n.src) el.setAttribute('src', n.currentSrc || n.src); el.setAttribute('alt', n.alt || ''); }
        dst.appendChild(el); copy(n, el);
      } else copy(n, dst);
    }
  };
  copy(root, out);
  const meta = (k) => document.querySelector('meta[property="' + k + '"], meta[name="' + k + '"]')?.content;
  return {
    title: meta('og:title') || document.title || '',
    byline: meta('author') || '',
    site: meta('og:site_name') || location.hostname,
    url: location.href,
    html: out.innerHTML.slice(0, 2000000),
    words: (out.textContent.trim().match(/\\S+/g) || []).length,
  };
})()`;
