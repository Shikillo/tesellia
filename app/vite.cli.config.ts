// Builds the command-line tool (cli/tesellia.ts) into a single Node script: cli/dist/tesellia.mjs.
import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    ssr: 'cli/tesellia.ts',
    outDir: 'cli/dist',
    emptyOutDir: true,
    target: 'node20',
    minify: false,
    rollupOptions: {
      // pdf.js stays an optional runtime import (used to index imported PDFs).
      external: [/^node:/, 'pdfjs-dist/legacy/build/pdf.mjs'],
      output: { entryFileNames: 'tesellia.mjs', banner: '#!/usr/bin/env node' },
    },
  },
  ssr: { noExternal: true, target: 'node' },
});
