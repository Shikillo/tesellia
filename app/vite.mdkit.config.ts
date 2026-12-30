// Builds electron/gen/mdkit.cjs: Markdown ⇄ document helpers for the main process.
import { defineConfig } from 'vite';

export default defineConfig({
  publicDir: false,
  build: {
    outDir: 'electron/gen',
    emptyOutDir: true,
    target: 'node20',
    minify: false,
    lib: { entry: 'cli/mdkit.ts', formats: ['cjs'], fileName: () => 'mdkit.cjs' },
    rollupOptions: { external: [/^node:/] },
  },
});
