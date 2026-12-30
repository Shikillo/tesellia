# Tesellia reference

## Command-line tool

```
tesellia [--vault <folder|name>] [--json] <command> [args]
```
The vault defaults to the one last opened in the app (or `$TESELLIA_VAULT`).
`<card>` is an id, an id prefix, or a title (exact or a unique part of it). `--json` gives machine-readable output.

| Command | What it does |
|---|---|
| `vaults` | Known vaults |
| `info` | Vault summary (counts, path) |
| `search <words> [--tag t] [--limit n]` | Full-text search (titles, text, PDF text) |
| `cards list [--tag t] [--kind note\|pdf\|media\|web] [--sort updated\|created\|title] [--limit n] [--trashed]` | List cards |
| `cards show <card>` | Print a card as Markdown |
| `cards create [--title T] [--tag a,b] [<markdown…> \| --body md \| --file f.md \| --stdin]` | New note |
| `cards append <card> [<markdown…> \| --body md \| --file f.md \| --stdin]` | Add to the end of a card |
| `cards edit <card> [--title T] [--body md \| --file f.md \| --stdin]` | Rename and/or replace the text |
| `cards tag <card> --add a,b \| --remove a \| --set a,b` | Change tags |
| `cards links <card>` | Backlinks, relations and whiteboards it is on |
| `cards trash <card>` · `cards restore <card>` | To / from the trash |
| `tags list` | Tags with card counts |
| `tags props <tag>` | A tag's properties |
| `tags add-prop <tag> <name> [kind] [--options a,b]` | New property (kinds: text, number, select, multi_select, date, checkbox, url, relation) |
| `tags table <tag> [--format csv]` | A tag's cards with their property values |
| `props set <card> <tag.Property> <value>` | Set a property (select options by name; multi-select and relations as `a,b`; relations take card titles) |
| `props clear <card> <tag.Property>` | Clear it |
| `journal show [date\|today\|yesterday]` | A day as Markdown |
| `journal append [--date d] [<markdown…> \| --stdin]` | Add to a day (default today) |
| `journal list [--from d] [--to d]` | Days with an entry |
| `tasks list [--all] [--source journal\|card]` | Open tasks (`--all` includes done), each with an id |
| `tasks done <id> [--undo]` | Tick / untick |
| `boards list` · `boards show <board>` · `boards create <name>` | Whiteboards |
| `boards add <board> <card> [--x N --y N]` | Put a card on a whiteboard |
| `programs list` · `programs show <card>` | Program cards (code that runs in the app) |
| `programs create --title T [--language jsx\|html] [--file code.jsx \| --stdin] [--css style.css]` | New program |
| `programs edit <card> [--file code.jsx \| --stdin] [--css style.css]` | Replace its code |
| `programs data <card> [--set '{"k":1}' \| --stdin]` | Read or replace a program's saved data |
| `import <file…> [--tag a,b]` | Markdown/text → notes; PDFs, audio, video, images → cards |
| `backup [file.zip]` | Zip backup of the whole vault |

## Markdown that is understood

Headings, bold/italic/strike/code, lists, **task lists** (`- [ ]`, `- [x]`), quotes, **callouts**
(`> [!TIP]`, `> [!NOTE]`, `> [!WARNING]`…), fenced code, tables, rules, images, links,
math (`$x^2$`, `$$…$$`), **card links** `[[Card title]]` (left as text if no card has that title) and
**embeds** on their own line `![[Card or whiteboard title]]`.

## Local HTTP API (when the app is open)

Off by default: the user turns it on in **System → Preferences → Local API**. Only `127.0.0.1`, JSON, and every
request needs `Authorization: Bearer <token>`. Port and token are in Preferences (also in
`~/.config/Tesellia/local-api.json`). Requests carrying an `Origin` header (web pages) are refused.
Optional header `X-Tesellia-Vault: <name or path>` picks a vault when several windows are open.

| Method & path | Body / query | Result |
|---|---|---|
| `GET /v1/health` | | app, version, open vault |
| `GET /v1/cards` | `?query=` `?tag=` `?kind=` `?limit=` | cards |
| `POST /v1/cards` | `{ "title", "markdown", "tags": [] }` | the new card |
| `GET /v1/cards/:id` | | card + `markdown` |
| `PATCH /v1/cards/:id` | `{ "title"?, "markdown"? }` | updated card |
| `POST /v1/cards/:id/append` | `{ "markdown" }` | updated card |
| `DELETE /v1/cards/:id` | | moves it to the trash |
| `GET /v1/tags` · `GET /v1/boards` | | lists |
| `GET /v1/journal/:date` | `:date` = `YYYY-MM-DD` or `today` | `{ date, markdown, entry }` |
| `POST /v1/journal/:date/append` | `{ "markdown" }` | the day |
| `GET /v1/tasks` | `?done=1` for done ones | tasks (`source`, `refId`, `index`, `text`, `checked`) |
| `POST /v1/tasks/check` | `{ "source", "refId", "index", "checked" }` | ok |

```sh
curl -s -H "Authorization: Bearer $TOKEN" "http://127.0.0.1:27181/v1/cards?query=ideas"
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"markdown":"- [ ] call the bank"}' http://127.0.0.1:27181/v1/journal/today/append
```

Prefer the CLI; use the API when the CLI is not available (other machine user, sandbox) and the app is open.
