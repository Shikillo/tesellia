// Build the Rust addon and copy it to core/tesellia_core.node.
//   --debug       debug build
//   --universal   macOS only: build for Apple Silicon and Intel and join them (lipo) into one addon
import { execFileSync } from 'node:child_process';
import { copyFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const coreDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'core');
const out = join(coreDir, 'tesellia_core.node');
const release = !process.argv.includes('--debug');
const profile = release ? 'release' : 'debug';
const cargo = (...args) => execFileSync('cargo', ['build', ...(release ? ['--release'] : []), ...args], { cwd: coreDir, stdio: 'inherit' });

if (process.argv.includes('--universal')) {
  if (process.platform !== 'darwin') throw new Error('--universal is for macOS');
  const targets = ['aarch64-apple-darwin', 'x86_64-apple-darwin'];
  for (const t of targets) cargo('--target', t);
  execFileSync('lipo', ['-create', ...targets.map((t) => join(coreDir, 'target', t, profile, 'libtesellia_core.dylib')), '-output', out], { stdio: 'inherit' });
} else {
  cargo();
  const libName = { linux: 'libtesellia_core.so', darwin: 'libtesellia_core.dylib', win32: 'tesellia_core.dll' }[process.platform];
  copyFileSync(join(coreDir, 'target', profile, libName), out);
}
console.log('core → core/tesellia_core.node');
