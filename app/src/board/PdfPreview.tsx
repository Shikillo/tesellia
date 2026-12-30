// Live PDF page on a whiteboard card: fills the card, re-renders sharply as the
// card is resized or the board is zoomed, and can flip pages in place.
import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { pdfPageCount, renderPdfPage } from '../pdf/pdfjs';
import { BoardZoomContext } from './zoomContext';

interface Props {
  fileId: string;
  cardId: string;
  /** Last viewed page (from the reader). */
  page?: number | null;
}

const MAX_PX = 3200;
const STEP = 256;

export function PdfPreview({ fileId, cardId, page: savedPage }: Props) {
  const zoom = useContext(BoardZoomContext);
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [page, setPage] = useState(() => Math.max(1, Math.round(savedPage ?? 1)));
  const [pages, setPages] = useState<number | null>(null);
  const [src, setSrc] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);

  useEffect(() => setPage(Math.max(1, Math.round(savedPage ?? 1))), [savedPage]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.offsetWidth)); // layout px, unaffected by board zoom
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    pdfPageCount(fileId).then(setPages, () => {});
  }, [fileId]);

  // Render at the on-screen resolution, rounded up to a step so resizing doesn't render every frame.
  const px = width ? Math.min(MAX_PX, Math.ceil((width * zoom * (window.devicePixelRatio || 1)) / STEP) * STEP) : 0;
  useEffect(() => {
    if (!px) return;
    let alive = true;
    renderPdfPage(fileId, page, px).then((url) => alive && setSrc(url), () => {});
    return () => {
      alive = false;
    };
  }, [fileId, page, px, retry]);

  function flip(delta: number) {
    const n = Math.min(Math.max(1, page + delta), pages ?? page);
    if (n === page) return;
    setPage(n);
    window.tesellia.cards.setMediaPosition(cardId, n).catch(() => {});
  }

  const stop = (e: React.PointerEvent | React.MouseEvent) => e.stopPropagation();
  return (
    <div className="el-pdf-preview" ref={ref}>
      {src ? (
        <img src={src} alt="" draggable={false} data-render-px={px} onError={() => setRetry((r) => r + 1)} />
      ) : (
        <span className="muted small">rendering…</span>
      )}
      {pages != null && pages > 1 && (
        <div className="pdf-preview-nav" onPointerDown={stop} onDoubleClick={stop}>
          <button title="Previous page" disabled={page <= 1} onClick={() => flip(-1)}>
            ‹
          </button>
          <span>
            {page}/{pages}
          </span>
          <button title="Next page" disabled={page >= pages} onClick={() => flip(1)}>
            ›
          </button>
        </div>
      )}
    </div>
  );
}
