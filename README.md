<p align="center">
  <img src="app/build/icons/128x128.png" width="96" alt="Tesellia icon">
</p>

<h1 align="center">Tesellia</h1>

<p align="center">
  A fully local, visual note-taking app: cards, whiteboards, a journal with tasks, PDFs, audio and video — all in a folder on your disk.<br>
  No account, no cloud, no sync.
</p>

<p align="center">
  <a href="https://github.com/Shikillo/tesellia/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/Shikillo/tesellia?label=release"></a>
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-PolyForm%20Noncommercial-informational"></a>
</p>

![The system menu](docs/img/menu.png)

## Download

| System | Download |
|---|---|
| **Windows** 10/11 (64-bit) | [Tesellia-windows-x64-setup.exe](https://github.com/Shikillo/tesellia/releases/latest/download/Tesellia-windows-x64-setup.exe) |
| **macOS** Apple Silicon (M1 and later) | [Tesellia-macos-arm64.dmg](https://github.com/Shikillo/tesellia/releases/latest/download/Tesellia-macos-arm64.dmg) |
| **macOS** Intel | [Tesellia-macos-x64.dmg](https://github.com/Shikillo/tesellia/releases/latest/download/Tesellia-macos-x64.dmg) |
| **Linux** AppImage (any distribution) | [Tesellia-linux-x64.AppImage](https://github.com/Shikillo/tesellia/releases/latest/download/Tesellia-linux-x64.AppImage) |
| **Linux** Debian / Ubuntu | [Tesellia-linux-x64.deb](https://github.com/Shikillo/tesellia/releases/latest/download/Tesellia-linux-x64.deb) |
| **Linux** with your own Electron (NixOS…) | [Tesellia-linux-x64.tar.gz](https://github.com/Shikillo/tesellia/releases/latest/download/Tesellia-linux-x64.tar.gz) |
| **User manual** (PDF, Spanish) | [Tesellia-manual.pdf](https://github.com/Shikillo/tesellia/releases/latest/download/Tesellia-manual.pdf) |

All versions: [Releases](https://github.com/Shikillo/tesellia/releases). Tesellia is in **alpha**: keep backups of anything important (Vault settings → Back up now).

<details>
<summary>First launch on Windows and macOS (unsigned app)</summary>

The builds are not code-signed yet, so the system warns the first time:

- **Windows**: "Windows protected your PC" → *More info* → *Run anyway*.
- **macOS**: right-click Tesellia in Applications → *Open* → *Open*. If macOS says the app "is damaged", run
  `xattr -cr /Applications/Tesellia.app` in Terminal once.
</details>

<details>
<summary>Linux notes</summary>

- **AppImage**: `chmod +x Tesellia-linux-x64.AppImage && ./Tesellia-linux-x64.AppImage`.
- **.deb**: `sudo apt install ./Tesellia-linux-x64.deb`.
- **.tar.gz** (no Electron inside): unpack it and run `./install.sh`. It installs to `~/.local` with a menu entry and the
  `tesellia-app` / `tesellia` commands. On NixOS add `electron` to `environment.systemPackages` and set
  `environment.localBinInPath = true;` first.
</details>

## What it does

- **Cards** — rich notes with headings, task lists, tables, code, math, callouts, embeds and `[[links]]` between cards;
  backlinks and a mind-map view.
- **Whiteboards** — an infinite canvas for cards, connections, sections, text, images and freehand drawing; presentation mode and PNG export.
- **Journal and tasks** — one page per day, a calendar, and every `- [ ]` across the vault in one list.
- **Documents** — a PDF reader with a highlighter pen, area clips and notes; audio (spectrum view) and video with
  timestamps and transcripts; saved web pages with a reader mode.
- **Tags and properties** — table, kanban and calendar views with text, number, select, date, checkbox, URL and relation fields.
- **Programs** — cards that run your own React or HTML code in a sandbox.
- **Everything from the keyboard** — press <kbd>Esc</kbd> for the system menu, <kbd>Ctrl</kbd>+<kbd>K</kbd> to search,
  <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>P</kbd> for the command palette.
- **Your data stays yours** — a vault is a plain folder (SQLite + your files). Automatic backups, Markdown export,
  a command-line tool and an optional local HTTP API.

| | |
|---|---|
| ![A note](docs/img/note.png) | ![A whiteboard](docs/img/board.png) |
| ![Journal and tasks](docs/img/journal.png) | ![PDF highlighter](docs/img/pdf.png) |

## Use it with AI assistants

`skills/tesellia` is a skill for **Claude Code** and **OpenCode** that lets them search and write your notes, journal and
tasks through the `tesellia` command-line tool:

```sh
cp -r skills/tesellia ~/.claude/skills/            # Claude Code
cp -r skills/tesellia ~/.config/opencode/skills/   # OpenCode
```

Install the command-line tool first from Tesellia: *System → Vault settings → Command-line tool*.

## Build from source

You need Node.js 24 and Rust (stable).

```sh
cd app
npm install
npm start            # builds the Rust core, the interface and the CLI, then launches the app
npm run test:core    # core tests
npx electron-builder # installers for the current system, in app/release/
```

On NixOS, `nix-shell` in the repository root gives you the toolchain (it uses the Electron from nixpkgs).
More in [app/README.md](app/README.md).

Releases are built by GitHub Actions: pushing a tag such as `v0.2.0` builds every package and publishes the release.

## License

Tesellia is © 2026 Zero Systems and is **source-available** under the
[PolyForm Noncommercial License 1.0.0](LICENSE): you may use, study, modify and share it for any **noncommercial**
purpose. Selling it or using it commercially is not allowed. Third-party components keep their own licenses — see
[app/CREDITS.md](app/CREDITS.md).

<p align="right"><i>By Zero Systems</i></p>
