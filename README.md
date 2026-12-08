# dnaie Notes

A self-hosted markdown knowledge base for people and AI. Point it at any folder of markdown files (an
existing Obsidian vault works as it is), open it in your browser, and sign in with a **Retesseo account**.
Code by [JustSimplyDnaie](https://dnaie.com). Download page: <https://md.dnaie.com/get/>.

* **Your folder, your files.** Notes are plain `.md` files. Edit them here or in any other editor; changes
  made outside are picked up straight away.
* **Find anything.** Full-text search, a quick switcher (Ctrl K), tags, `[[wiki links]]`, backlinks,
  unlinked mentions, a link graph, callouts, task lists, code highlighting, `![[image]]` embeds.
* **Every save kept** (optional): git history in the folder, with diffs and one-click restore.
* **Share on your terms.** Invite other Retesseo accounts as editors or readers. Per-note and per-folder
  visibility, and a `Personal` folder only you can see.
* **For AI too.** An MCP server for Claude and other agents, scoped API tokens (read, and write only where you allow), a JSON API and `/llms.txt`. See [docs/MCP.md](docs/MCP.md).
* **Private by design.** Nothing leaves your machine except sign-in (see [PRIVACY.md](PRIVACY.md)).

## Install

* **Linux / macOS:** `curl -fsSL https://md.dnaie.com/get/install.sh | sh`
* **Windows:** install Node.js 24 LTS, download the zip, run `start.cmd`.
* **Docker:** `docker compose up -d`, then `docker compose logs` for the setup link.

Full steps: [docs/INSTALL.md](docs/INSTALL.md). Needs Node.js 22.13+ (24 LTS recommended); git for history.

### From this repository

```sh
cd src && npm ci --omit=dev && cd ..
NOTES_DATA=./data node --disable-warning=ExperimentalWarning src/server.mjs
# open the setup link it prints
```

## Sign-in

Installs register themselves with retesseo.com (OAuth 2.0 dynamic client registration), sign people in with
the authorization code flow + PKCE, and each person approves an install once; they can remove it any time
in their Retesseo account. Details: [docs/SIGN-IN.md](docs/SIGN-IN.md).

## Layout

| Path | What |
|---|---|
| `src/server.mjs` | HTTP server (no framework) |
| `src/lib/` | settings, sign-in, access rules, index (SQLite FTS5 via `node:sqlite`), markdown, git history, setup, updates |
| `src/public/` | the web app (no build step, no third-party front-end code) |
| `src/admin.mjs` | command-line admin: API tokens, sessions, reindex |
| `src/mcp/server.mjs` | MCP server for AI agents (stdio, no dependencies) |
| `dist/` | launcher, installer, start scripts, Docker files used to build releases |
| `docs/` | install guide and sign-in design |

Settings live in `data/config.json`; every option and its default is in `src/lib/config.mjs`.

## Licence

Apache License 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
