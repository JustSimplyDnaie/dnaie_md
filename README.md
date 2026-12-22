<h1><picture><source media="(prefers-color-scheme: dark)" srcset="docs/logo/dnaie_md-lockup-dark.svg"><img src="docs/logo/dnaie_md-lockup-light.svg" alt="dnaie_md" width="320" height="51"></picture></h1>

A markdown knowledge base for people and AI. Point it at any folder of markdown files (an existing Obsidian
vault works as it is) and open it in your browser. Code by [JustSimplyDnaie](https://dnaie.com).

**Just want to use it?** The free hosted version is at **<https://md.dnaie.com>**: sign in and start writing,
nothing to install. This repository is for running dnaie_md yourself.

* **Your folder, your files.** Notes are plain `.md` files. Edit them here or in any other editor; changes
  made outside are picked up straight away.
* **Find anything.** Full-text search, a quick switcher (Ctrl K), tags, `[[wiki links]]`, backlinks,
  unlinked mentions, a link graph, callouts, task lists, code highlighting, `![[image]]` embeds, image uploads.
* **Every save kept** (optional): git history in the folder, with diffs and one-click restore.
* **No account needed.** By default there is no sign-in at all: one person, on this computer. Want other
  people in? Switch on local accounts (passwords stored only in your install, as scrypt hashes) and invite
  them with a link, as editors or readers. Per-note and per-folder visibility, and a `Personal` folder only you can see.
* **For AI too.** An MCP server for Claude and other agents, scoped API tokens (read, and write only where you allow), a JSON API and `/llms.txt`. See [docs/MCP.md](docs/MCP.md).
* **Bring your ChatGPT history.** Settings imports a ChatGPT export as private notes: every chat, picture and edited version, checked message by message, and browsed like a chat app. See [docs/CHATGPT-IMPORT.md](docs/CHATGPT-IMPORT.md).
* **Private by design.** Nothing leaves your machine (the update check is optional and off by default; see [PRIVACY.md](PRIVACY.md)).
* **Take it with you.** Download everything as a zip of plain files from Settings.

## Install

* **Linux / macOS:** `curl -fsSL https://md.dnaie.com/get/install.sh | sh`
* **Windows:** install Node.js 24 LTS, download the zip, run `start.cmd`.
* **Docker:** `docker compose up -d`, then `docker compose logs` for the setup link.

Full steps: [docs/INSTALL.md](docs/INSTALL.md). Needs Node.js 22.13+ (24 LTS recommended); git for history.
Downloads and guide: <https://dnaie.com/md/>.

### From this repository

```sh
cd src && npm ci --omit=dev && cd ..
NOTES_DATA=./data node --disable-warning=ExperimentalWarning src/server.mjs
# open the setup link it prints
```

## Who can open it

Setup asks once:

* **Just me, no sign-in** (default). dnaie_md listens on `127.0.0.1` only and answers only to `localhost`,
  IP addresses and the address you set (so other websites can't reach it through a look-alike name). If you
  open it to your network anyway, it shows a clear warning on every page.
* **Accounts with passwords.** You create the owner account in setup; others join by one-time invite links
  (7 days) and pick their own user name and password. Sessions are HttpOnly cookies; changes need a CSRF token.

Details: [docs/SIGN-IN.md](docs/SIGN-IN.md).

## Layout

| Path | What |
|---|---|
| `src/server.mjs` | HTTP server (no framework) |
| `src/lib/` | settings, sign-in, access rules, index (SQLite FTS5 via `node:sqlite`), markdown, git history, setup, uploads, export, updates |
| `src/importers/`, `src/import-chats.mjs` | ChatGPT import (used by Settings, and as a command) |
| `src/public/` | the web app (no build step, no third-party front-end code) |
| `src/admin.mjs` | command-line admin: API tokens, sessions, reindex |
| `src/mcp/server.mjs` | MCP server for AI agents (stdio, no dependencies) |
| `dist/` | launcher, installer, start scripts, Docker files used to build releases |
| `docs/` | install guide, sign-in, MCP |

Settings live in `data/config.json`; every option and its default is in `src/lib/config.mjs`.

## Licence

Apache License 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).

## No warranty

This software is provided "as is", with **absolutely no warranty** of any kind, express or implied, including any warranty of merchantability or fitness for a particular purpose. You use it entirely at your own risk. The authors and copyright holders are not liable for any claim, damages, data loss or other liability arising from it or its use. See [LICENSE](LICENSE) for the full terms.
