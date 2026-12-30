// A spectrum of the playing sound drawn as block bars, like the terminal audio visualizer CAVA.
// Click a point to jump there in the file.
import { useEffect, useRef, type RefObject } from 'react';

interface Props {
  media: RefObject<HTMLMediaElement | null>;
  playing: boolean;
  /** 0…1, drawn as a thin line under the bars */
  progress: number;
  onSeek(ratio: number): void;
}

// One analyser per media element (an element can only be connected once).
const graphs = new WeakMap<HTMLMediaElement, { ctx: AudioContext; analyser: AnalyserNode }>();
function graphFor(m: HTMLMediaElement) {
  let g = graphs.get(m);
  if (!g) {
    const ctx = new AudioContext();
    const src = ctx.createMediaElementSource(m);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.72;
    src.connect(analyser);
    analyser.connect(ctx.destination);
    g = { ctx, analyser };
    graphs.set(m, g);
  }
  return g;
}

const BAR = 9; // px per bar (bar + gap)
const CELL = 4; // px per block row (block + gap), for the terminal look

export function Cava({ media, playing, progress, onSeek }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const levels = useRef<number[]>([]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const m = media.current;
    if (!canvas || !m) return;
    let raf = 0;
    let g: ReturnType<typeof graphFor> | null = null;
    if (playing) {
      try {
        g = graphFor(m);
        void g.ctx.resume();
      } catch {
        g = null; // no Web Audio: bars just rest
      }
    }
    const data = new Uint8Array(g ? g.analyser.frequencyBinCount : 0);
    const draw = () => {
      const dpr = window.devicePixelRatio || 1;
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      const c = canvas.getContext('2d')!;
      c.setTransform(dpr, 0, 0, dpr, 0, 0);
      c.clearRect(0, 0, w, h);
      const color = getComputedStyle(canvas).color;
      c.fillStyle = color;
      const n = Math.max(8, Math.floor(w / BAR));
      if (levels.current.length !== n) levels.current = new Array(n).fill(0);
      if (g && playing) g.analyser.getByteFrequencyData(data);
      // log-spaced bands from ~40 Hz to ~12 kHz, like CAVA
      const nyquist = (g?.ctx.sampleRate ?? 44100) / 2;
      let moving = false;
      for (let i = 0; i < n; i++) {
        let v = 0;
        if (g && playing && data.length) {
          const f0 = 40 * Math.pow(12000 / 40, i / n);
          const f1 = 40 * Math.pow(12000 / 40, (i + 1) / n);
          const b0 = Math.floor((f0 / nyquist) * data.length);
          const b1 = Math.max(b0 + 1, Math.floor((f1 / nyquist) * data.length));
          let sum = 0;
          for (let b = b0; b < b1 && b < data.length; b++) sum += data[b];
          v = sum / (b1 - b0) / 255;
          v = Math.pow(v, 1.4);
        }
        // rise at once, fall with gravity
        const prev = levels.current[i];
        const next = v >= prev ? v : Math.max(v, prev - 0.025);
        levels.current[i] = next;
        if (next > 0.001) moving = true;
        const rows = Math.round((next * (h - 6)) / CELL);
        for (let r = 0; r < rows; r++) c.fillRect(i * BAR, h - 4 - (r + 1) * CELL, BAR - 2, CELL - 1);
      }
      // position: a thin line along the bottom
      c.globalAlpha = 0.25;
      c.fillRect(0, h - 2, w, 1);
      c.globalAlpha = 1;
      c.fillRect(0, h - 2, w * Math.min(1, Math.max(0, progress)), 2);
      if (playing || moving) raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [media, playing, progress]);

  return (
    <canvas
      ref={canvasRef}
      className="cava"
      title="Click to jump to that point"
      onClick={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        onSeek((e.clientX - r.left) / r.width);
      }}
    />
  );
}
