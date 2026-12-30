# Tesellia — developer notes

Electron app with a Rust core (napi-rs) and a React interface.

## Setup
```sh
npm install
npm start        # builds the Rust core + UI + CLI, launches the app
```
On NixOS run `nix-shell` in the repository root first (gcc, pkg-config, Node 24, rustup and the Electron from nixpkgs).

## Scripts
| Command | What it does |
|---|---|
| `npm start` | Release build of core + UI + CLI, then launch |
| `npm run dev` | Vite dev server with hot reload + Electron (run `npm run build:core && npm run build:cli` first) |
| `npm run build:core` | `cargo build --release` → `core/tesellia_core.node` (`-- --debug` for a debug build, `-- --universal` on macOS) |
| `npm run test:core` | Core tests (plain Node) |
| `npm run test:cli` | Command-line tool tests |
| `npm run test:e2e` | End-to-end tests (real app, driven over the DevTools protocol) |
| `npm run typecheck` | TypeScript check |
| `npm run icons` | Regenerate the app icons in `build/` |
| `npx electron-builder` | Installers for the current system (AppImage/deb, NSIS, dmg) in `release/` |
| `npm run package` | Linux `.tar.gz` that uses the system Electron (for NixOS) |

## Layout
```
core/        Rust addon (napi-rs): vault, SQLite + migrations, FTS5 search, cards, whiteboards, backups
electron/    main.cjs (windows, menus, IPC), preload.cjs (window.tesellia bridge), local API, programs
src/         React interface: system menu, editor, whiteboards, journal, PDF/media/web readers
cli/         the `tesellia` command-line tool
scripts/     build, packaging and test scripts
```

## Vault format
```
MyVault/
  .tesellia/vault.json    { formatVersion, id, name, createdAt }
  .tesellia/tesellia.db   SQLite (WAL), schema versioned via PRAGMA user_version
  files/                  attachments, named by ID
```
For tests or a throwaway profile, set `TESELLIA_USER_DATA=/some/dir`.
Card content is stored as ProseMirror/TipTap JSON.
