---
name: tesellia
description: Read and write the user's Tesellia notes (a local, visual note-taking app) — search cards, create or edit notes, append to the daily journal, list or tick tasks, manage tags and their properties, add cards to whiteboards, import files, back up the vault. Use whenever the user mentions Tesellia, their vault, notes, cards, journal, tasks, tags or whiteboards in Tesellia, or asks to save something "in my notes".
---

# Tesellia

Tesellia is a fully local note app (no account, no cloud). Everything lives in a **vault**: a folder with
`.tesellia/tesellia.db` (SQLite: cards, journal, tags, properties, whiteboards) and `files/` (attachments).

Concepts:
- **Card** — a note (rich text) or a file card (PDF, audio, video, web page, program). Has a title, tags, properties.
- **Journal** — one entry per day (`YYYY-MM-DD`), with tasks (`- [ ]`).
- **Tag** — groups cards; a tag can define **properties** (text, number, select, multi-select, date, checkbox, url, relation) shown as a table/board/calendar.
- **Whiteboard** — a canvas with cards, connections and sections.
- **Task** — any `- [ ]` item in a card or a journal day.

## How to work with it

Use the **`tesellia` command-line tool** (installed with the app, in `~/.local/bin`). It opens the vault
directly, so it works whether the app is open or not, and the open app refreshes by itself.

```sh
tesellia --json search "spaced repetition"          # always prefer --json when you parse output
tesellia cards show "Reading list"                   # a card as Markdown (<card> = id, id prefix or title)
tesellia cards create --title "Meeting 30-12" --tag work,meetings --body "## Notes\n- [ ] send the plan"
tesellia cards append "Reading list" "- [ ] Gödel, Escher, Bach"
tesellia journal append "Talked to Ana about the launch"   # today's journal
tesellia --json tasks list                           # open tasks, each with an id
tesellia tasks done <id>
```

The full command list, the Markdown that is understood (task lists, `[[Card links]]`, `![[embeds]]`, callouts,
tables, math) and the local HTTP API are in [reference.md](reference.md). Read it before anything beyond the
basics above.

Pick the vault with `--vault <folder|name>` or `$TESELLIA_VAULT`; by default it is the one last opened in the app
(`tesellia vaults` lists them).

## Rules

- **Never edit `.tesellia/tesellia.db` or `files/` by hand.** Always go through `tesellia` (or the HTTP API).
- Removing a card means **trashing** it (`cards trash`), which can be undone (`cards restore`). There is no
  permanent delete from the CLI — the user empties the trash in the app.
- Before a bulk change (many cards, retagging, imports), run `tesellia backup` first and tell the user where the zip is.
- When a `<card>` reference could match several cards, the CLI refuses: show the candidates (from `--json search`)
  and ask, or use the id.
- Write notes in Markdown; keep the user's language. Link existing cards with `[[Exact title]]`.
- Journal dates are local `YYYY-MM-DD`; `today` / `yesterday` work for `journal show`.
- If `tesellia` is not found: the app is not installed for this user (or `~/.local/bin` is not on PATH) — say so;
  on NixOS the app needs `electron` installed (see the user's Tesellia manual).
