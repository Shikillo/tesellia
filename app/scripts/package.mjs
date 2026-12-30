// Package Tesellia for Linux as a self-contained folder + .tar.gz with an installer:
//   release/tesellia-<version>-linux-<arch>/
//     app/            the app (main process, UI build, Rust core, CLI, icons)
//     tesellia        launcher (runs the app with Electron)
//     install.sh      installs to ~/.local (menu entry, icon, `tesellia-app` and `tesellia` commands)
//     uninstall.sh
// Electron itself is not bundled (on NixOS the npm build of Electron can't run):
// the launcher uses $TESELLIA_ELECTRON, the Electron found at install time, or `electron` on PATH.
// Run after `npm run build` (core, UI and CLI).
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const arch = process.arch === 'x64' ? 'x64' : process.arch;
const name = `tesellia-${pkg.version}-linux-${arch}`;
const outDir = join(root, 'release', name);
const appDir = join(outDir, 'app');

const need = ['dist/index.html', 'core/tesellia_core.node', 'cli/dist/tesellia.mjs', 'electron/main.cjs'];
for (const f of need) if (!existsSync(join(root, f))) throw new Error(`missing ${f} — run \`npm run build\` first`);
if (!existsSync(join(root, 'build', 'icon.png'))) throw new Error('missing build/icon.png — run `npm run icons` first');

rmSync(outDir, { recursive: true, force: true });
mkdirSync(appDir, { recursive: true });
const copy = (from, to = from) => cpSync(join(root, from), join(appDir, to), { recursive: true });
copy('electron');
copy('dist');
copy('core/tesellia_core.node');
copy('cli/dist');
copy('bin');
copy('build/icon.png');
copy('build/icons');
// pdf.js (legacy build) lets the CLI index the text of imported PDFs.
copy('node_modules/pdfjs-dist/package.json');
copy('node_modules/pdfjs-dist/legacy/build');
writeFileSync(
  join(appDir, 'package.json'),
  JSON.stringify({ name: pkg.name, productName: pkg.productName, version: pkg.version, description: pkg.description, main: 'electron/main.cjs', type: 'module' }, null, 2) + '\n',
);

const launcher = `#!/bin/sh
# Start Tesellia. Uses $TESELLIA_ELECTRON, else the Electron recorded at install, else \`electron\` on PATH.
here=$(CDPATH= cd -- "$(dirname -- "$(readlink -f -- "$0" 2>/dev/null || echo "$0")")" && pwd)
app="$here/app"
[ -d "$app" ] || app="$here/../share/tesellia/app"
electron="\${TESELLIA_ELECTRON:-}"
[ -z "$electron" ] && [ -f "$app/.electron-path" ] && electron=$(cat "$app/.electron-path")
[ -z "$electron" ] || [ -x "$electron" ] || electron=""
[ -z "$electron" ] && electron=$(command -v electron 2>/dev/null)
if [ -z "$electron" ]; then
  echo "tesellia: Electron not found. Install it (e.g. 'nix-env -iA nixpkgs.electron' or your distro's package)" >&2
  echo "          or set TESELLIA_ELECTRON to an Electron binary." >&2
  exit 1
fi
exec "$electron" "$app" "$@"
`;

const desktop = `[Desktop Entry]
Type=Application
Name=Tesellia
GenericName=Visual notes
Comment=${pkg.description}
Exec=@BIN@/tesellia-app %U
Icon=tesellia
Terminal=false
Categories=Office;Education;
StartupWMClass=Tesellia
`;

const install = `#!/bin/sh
# Install Tesellia for the current user (no root): ~/.local/share/tesellia + menu entry + commands.
set -e
src=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
prefix="\${PREFIX:-$HOME/.local}"
dest="$prefix/share/tesellia"
bin="$prefix/bin"
echo "Installing Tesellia ${pkg.version} into $dest"
rm -rf "$dest"
mkdir -p "$dest" "$bin" "$prefix/share/applications"
cp -R "$src/app" "$dest/app"
cp "$src/tesellia" "$dest/tesellia"
chmod +x "$dest/tesellia" "$dest/app/bin/tesellia"

# Remember which Electron to use (TESELLIA_ELECTRON, \`electron\` on PATH, or nixpkgs via the dev shell).
electron="\${TESELLIA_ELECTRON:-$(command -v electron 2>/dev/null || true)}"
[ -z "$electron" ] && [ -n "$ELECTRON_OVERRIDE_DIST_PATH" ] && electron="$ELECTRON_OVERRIDE_DIST_PATH/electron"
if [ -n "$electron" ]; then
  electron=$(readlink -f "$electron")
  echo "$electron" > "$dest/app/.electron-path"
  echo "Using Electron: $electron"
else
  echo "Note: Electron was not found; install it or set TESELLIA_ELECTRON before starting Tesellia."
fi

ln -sf "$dest/tesellia" "$bin/tesellia-app"
cat > "$bin/tesellia" <<EOF2
#!/bin/sh
TESELLIA_ELECTRON=\\\${TESELLIA_ELECTRON:-\$( [ -f "$dest/app/.electron-path" ] && cat "$dest/app/.electron-path" )}
export TESELLIA_ELECTRON
exec "$dest/app/bin/tesellia" "\\$@"
EOF2
chmod +x "$bin/tesellia"

for s in 16 32 48 64 128 256 512; do
  mkdir -p "$prefix/share/icons/hicolor/\${s}x\${s}/apps"
  cp "$src/app/build/icons/\${s}x\${s}.png" "$prefix/share/icons/hicolor/\${s}x\${s}/apps/tesellia.png"
done
sed "s|@BIN@|$bin|" "$src/tesellia.desktop" > "$prefix/share/applications/tesellia.desktop"
command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$prefix/share/applications" >/dev/null 2>&1 || true
command -v gtk-update-icon-cache >/dev/null 2>&1 && gtk-update-icon-cache -q "$prefix/share/icons/hicolor" >/dev/null 2>&1 || true

echo "Done. Start it from your app menu, or run: tesellia-app"
echo "Command-line tool: tesellia --help"
case ":$PATH:" in *":$bin:"*) ;; *) echo "(Add $bin to your PATH to use the commands from a terminal.)" ;; esac
`;

const uninstall = `#!/bin/sh
# Remove Tesellia (your vaults and settings are kept).
prefix="\${PREFIX:-$HOME/.local}"
rm -rf "$prefix/share/tesellia"
rm -f "$prefix/bin/tesellia-app" "$prefix/bin/tesellia" "$prefix/share/applications/tesellia.desktop"
for s in 16 32 48 64 128 256 512; do rm -f "$prefix/share/icons/hicolor/\${s}x\${s}/apps/tesellia.png"; done
echo "Tesellia removed. Vaults are untouched; settings live in ~/.config/Tesellia."
`;

const readme = `Tesellia ${pkg.version} (Linux, ${arch})

  ./install.sh      install for this user (menu entry + "tesellia-app" and "tesellia" commands)
  ./tesellia        or run it from this folder without installing
  ./uninstall.sh    remove it again (vaults and settings are kept)

Tesellia runs on Electron, which is not included: it uses the Electron on your PATH
(or the one recorded at install, or $TESELLIA_ELECTRON). On NixOS: nix-env -iA nixpkgs.electron
`;

const files = { tesellia: launcher, 'install.sh': install, 'uninstall.sh': uninstall, 'tesellia.desktop': desktop, 'README.txt': readme };
for (const [f, text] of Object.entries(files)) writeFileSync(join(outDir, f), text);
for (const f of ['tesellia', 'install.sh', 'uninstall.sh']) chmodSync(join(outDir, f), 0o755);
chmodSync(join(appDir, 'bin', 'tesellia'), 0o755);

execFileSync('tar', ['-czf', `${name}.tar.gz`, name], { cwd: join(root, 'release') });
console.log(`release/${name}/ and release/${name}.tar.gz`);
