import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { cpSync, existsSync, createReadStream, statSync } from 'node:fs';
import { join, normalize } from 'node:path';

// Strict CSP for production builds only; the dev server needs inline scripts for HMR.
// 'wasm-unsafe-eval' lets PDF.js run its image decoders (JPX/JBIG2) as WebAssembly;
// it does not allow eval() of JavaScript.
const csp: Plugin = {
  name: 'tesellia-csp',
  apply: 'build',
  transformIndexHtml: (html) =>
    html.replace(
      '<head>',
      `<head>\n    <meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: tesellia-file:; media-src 'self' blob: tesellia-file:; frame-src tesellia-file: tesellia-program:; font-src 'self' data:; connect-src 'self' data: tesellia-file:; object-src 'none'; base-uri 'none'">`,
    ),
};

// PDF.js support data (character maps, standard fonts, wasm decoders), served at ./pdfjs/.
// Copied into the build so PDFs render fully offline.
const PDFJS_DIRS = ['cmaps', 'standard_fonts', 'wasm'];
const pdfjsRoot = join(__dirname, 'node_modules', 'pdfjs-dist');
const pdfjsAssets: Plugin = {
  name: 'tesellia-pdfjs-assets',
  configureServer(server) {
    server.middlewares.use('/pdfjs', (req, res, next) => {
      const rel = normalize(decodeURIComponent((req.url ?? '').split('?')[0])).replace(/^([/\\])+/, '');
      const [dir] = rel.split(/[/\\]/);
      const file = join(pdfjsRoot, rel);
      if (!PDFJS_DIRS.includes(dir) || !file.startsWith(pdfjsRoot) || !existsSync(file) || !statSync(file).isFile()) return next();
      createReadStream(file).pipe(res);
    });
  },
  writeBundle(options) {
    for (const dir of PDFJS_DIRS) cpSync(join(pdfjsRoot, dir), join(options.dir ?? 'dist', 'pdfjs', dir), { recursive: true });
  },
};

export default defineConfig({
  base: './',
  plugins: [react(), csp, pdfjsAssets],
  build: { outDir: 'dist', emptyOutDir: true, target: 'chrome130', chunkSizeWarningLimit: 4000 },
  server: { port: 5199, strictPort: true },
});
