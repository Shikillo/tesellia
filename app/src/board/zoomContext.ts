import { createContext } from 'react';

/**
 * Board zoom rounded up to a power of two (0.25 … 4). Previews use it to pick a
 * render resolution; bucketing means zooming only re-renders at thresholds.
 */
export const BoardZoomContext = createContext(1);

export const zoomBucket = (zoom: number) => Math.pow(2, Math.ceil(Math.log2(Math.min(4, Math.max(0.25, zoom)))));
