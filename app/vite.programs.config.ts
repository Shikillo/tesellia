// Builds the libraries programs can import (React, d3, three, chart.js, mathjs,
// matter-js, KaTeX and the "tesellia" runtime) as ES modules in dist/program-libs/.
// Shared code (one React) goes into chunks; the app serves them to program frames.
import { defineConfig } from 'vite';
import { cpSync } from 'node:fs';
import { join } from 'node:path';

const entries = ['react', 'jsx-runtime', 'react-dom-client', 'react-dom', 'd3', 'three', 'three-orbit', 'chartjs', 'mathjs', 'matter', 'katex', 'tesellia'];

export default defineConfig({
  publicDir: false,
  define: { 'process.env.NODE_ENV': '"production"' },
  build: {
    outDir: 'dist/program-libs',
    emptyOutDir: true,
    target: 'chrome130',
    minify: true,
    lib: {
      entry: Object.fromEntries(entries.map((e) => [e, join(import.meta.dirname, 'programs/libs', `${e}.ts`)])),
      formats: ['es'],
    },
    rollupOptions: {
      output: { entryFileNames: '[name].js', chunkFileNames: 'chunks/[name]-[hash].js' },
    },
  },
  plugins: [
    {
      name: 'katex-assets',
      writeBundle() {
        cpSync(join(import.meta.dirname, 'node_modules/katex/dist/katex.min.css'), join(import.meta.dirname, 'dist/program-libs/katex.css'));
        cpSync(join(import.meta.dirname, 'node_modules/katex/dist/fonts'), join(import.meta.dirname, 'dist/program-libs/fonts'), { recursive: true });
      },
    },
  ],
});
