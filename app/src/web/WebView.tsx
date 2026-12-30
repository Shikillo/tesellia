// A web page in an Electron <webview> on the isolated "persist:web" session.
// Created imperatively so React re-renders never reload the page.
import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import type { PageSnapshot } from './webCards';

export interface WebState {
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  favicon?: string;
  error?: string;
}

export interface WebViewHandle {
  load(url: string): void;
  back(): void;
  forward(): void;
  reload(): void;
  /** webContents id of the guest (for archiving). */
  guestId(): number | null;
  /** Title, description, preview image and text of the current page. */
  snapshot(): Promise<PageSnapshot>;
  /** Run a script in the page (its result must be JSON-serializable); null before the page is ready. */
  run(code: string): Promise<unknown>;
}

interface Props {
  url: string;
  onState?(s: WebState): void;
  /** Messages a page script sent with console.log("__tesellia:<kind>:<payload>"). */
  onPageMessage?(kind: string, payload: string): void;
}

// Electron's <webview> element (only the parts we use).
interface WebviewEl extends HTMLElement {
  src: string;
  loadURL(url: string): Promise<void>;
  getURL(): string;
  getTitle(): string;
  canGoBack(): boolean;
  canGoForward(): boolean;
  goBack(): void;
  goForward(): void;
  reload(): void;
  isLoading(): boolean;
  getWebContentsId(): number;
  executeJavaScript(code: string): Promise<unknown>;
}

const SNAPSHOT_JS = `(() => {
  const meta = (n) => document.querySelector('meta[property="' + n + '"], meta[name="' + n + '"]')?.content || undefined;
  const abs = (h) => { try { return h ? new URL(h, location.href).href : undefined; } catch { return undefined; } };
  const icon = document.querySelector('link[rel~="icon"], link[rel="shortcut icon"], link[rel="apple-touch-icon"]');
  return {
    url: location.href,
    title: meta('og:title') || document.title || undefined,
    description: meta('og:description') || meta('description'),
    site: meta('og:site_name'),
    image: abs(meta('og:image') || meta('twitter:image')),
    icon: abs(icon ? icon.getAttribute('href') : '/favicon.ico'),
    text: (document.body ? document.body.innerText : '').slice(0, 1000000),
  };
})()`;

export const WebView = forwardRef<WebViewHandle, Props>(function WebView({ url, onState, onPageMessage }, ref) {
  const onPageMessageRef = useRef(onPageMessage);
  onPageMessageRef.current = onPageMessage;
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<WebviewEl | null>(null);
  const ready = useRef(false);
  const onStateRef = useRef(onState);
  onStateRef.current = onState;
  const favicon = useRef<string | undefined>(undefined);

  useEffect(() => {
    const view = document.createElement('webview') as WebviewEl;
    view.setAttribute('partition', 'persist:web');
    view.setAttribute('allowpopups', ''); // window.open is intercepted by the main process → new tab
    view.setAttribute('src', url || 'about:blank');
    view.className = 'webview';
    const emit = (extra: Partial<WebState> = {}) => {
      if (!ready.current) return;
      onStateRef.current?.({
        url: view.getURL(),
        title: view.getTitle(),
        loading: view.isLoading(),
        canGoBack: view.canGoBack(),
        canGoForward: view.canGoForward(),
        favicon: favicon.current,
        ...extra,
      });
    };
    const on = (name: string, fn: (e: Event & Record<string, unknown>) => void) => view.addEventListener(name, fn as EventListener);
    on('dom-ready', () => {
      ready.current = true;
      emit();
    });
    on('did-start-loading', () => emit({ loading: true, error: undefined }));
    on('did-stop-loading', () => emit({ loading: false }));
    on('did-navigate', () => {
      favicon.current = undefined;
      emit();
    });
    on('did-navigate-in-page', () => emit());
    on('page-title-updated', () => emit());
    on('page-favicon-updated', (e) => {
      favicon.current = (e.favicons as string[] | undefined)?.[0];
      emit();
    });
    on('console-message', (e) => {
      const msg = String(e.message ?? '');
      const m = /^__tesellia:([a-z]+):([\s\S]*)$/.exec(msg);
      if (m) onPageMessageRef.current?.(m[1], m[2]);
    });
    on('did-fail-load', (e) => {
      // -3 = aborted (e.g. a new navigation started); not an error worth showing.
      if (e.errorCode !== -3 && e.isMainFrame) emit({ loading: false, error: `${e.errorDescription || 'Failed to load'} (${e.errorCode})` });
    });
    hostRef.current!.appendChild(view);
    viewRef.current = view;
    return () => {
      ready.current = false;
      view.remove();
      viewRef.current = null;
    };
    // The page is created once; later URL changes go through load().
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useImperativeHandle(ref, () => ({
    load(next) {
      const v = viewRef.current;
      if (!v) return;
      if (ready.current) void v.loadURL(next).catch(() => {});
      else v.setAttribute('src', next);
    },
    back: () => viewRef.current?.canGoBack() && viewRef.current.goBack(),
    forward: () => viewRef.current?.canGoForward() && viewRef.current.goForward(),
    reload: () => viewRef.current?.reload(),
    guestId: () => (ready.current && viewRef.current ? viewRef.current.getWebContentsId() : null),
    async run(code) {
      const v = viewRef.current;
      if (!v || !ready.current) return null;
      try {
        return await v.executeJavaScript(code);
      } catch {
        return null;
      }
    },
    async snapshot() {
      const v = viewRef.current;
      if (!v || !ready.current) return { url };
      try {
        return (await v.executeJavaScript(SNAPSHOT_JS)) as PageSnapshot;
      } catch {
        return { url: v.getURL(), title: v.getTitle() };
      }
    },
  }));

  return <div className="webview-host" ref={hostRef} />;
});
