# Connecting AI agents (MCP)

**Hosted dnaie_md (md.dnaie.com):** no token to copy. Run

```sh
claude mcp add --transport http dnaie-notes https://md.dnaie.com/mcp
```

then `/mcp` in Claude Code (or `claude mcp login dnaie-notes`). Your browser opens; sign in with your dnaie.com or
Retesseo Loop account and choose read-only or read and write. It is a standard remote MCP server (Streamable
HTTP, OAuth 2.1 with PKCE and dynamic client registration), so other MCP apps connect the same way. Remove an
app any time in Settings → Connected apps.

**Self-hosted:** use the stdio server and an agent token, as below.

dnaie_md ships an [MCP](https://modelcontextprotocol.io) server, `src/mcp/server.mjs` (in a download:
`app/<version>/mcp/server.mjs`, or fetch it alone from <https://md.dnaie.com/get/mcp/server.mjs>). It is one
file with no dependencies (Node.js 18+) and talks to your install over its API with an agent token.

## 1. Make a token

In **Settings → Agent tokens** (owner/editors), or on the server:

```sh
node admin.mjs token create --name "My assistant" --read Team --write Team --days 365 --out ~/.config/dnaie-notes/token
```

| Option | Meaning |
|---|---|
| `--read A,B` | folders it may read (leave out = everything outside Personal folders; `--read ""` = nothing) |
| `--personal Personal` or `Personal/Sub` | a Personal folder (or one part of it) it may also read; only the owner's own |
| `--write A,B` | folders where it may create, edit and append notes (never outside what it can read) |
| `--days N` | expiry |
| `--pickup H` | instead of the token, write a one-time pickup code (valid H hours, at most 48) to the file |

A pickup code is redeemed once with `POST /api/v1/pickup {"code":"pk_…"}`, which returns the token. Use it to
hand a token to an agent on another machine without pasting the token into a chat.

Tokens are stored only as hashes. Locked items and read-only folders are never writable. Notes with
secret-looking text are refused unless the agent asks for them to be redacted.

## 2. Add it to your agent

Claude Code:

```sh
claude mcp add --scope user dnaie-notes \
  -e NOTES_URL=https://notes.example.com -e NOTES_TOKEN_FILE=$HOME/.config/dnaie-notes/token \
  -- node /path/to/mcp/server.mjs
```

Claude Desktop and other clients: run `node /path/to/mcp/server.mjs` as a stdio server with the same two
environment variables. Keep the token file readable only by you (`chmod 600`, or on Windows
`icacls <file> /inheritance:r /grant:r %USERNAME%:R`).

## Tools

Every tool takes an optional `workspace` (hosted: a token can reach more than one workspace; `NOTES_WORKSPACE` sets the
default for the stdio server). Answers only ever contain what the token may see.

| Tool | What it does |
|---|---|
| `find` | resolve a name to notes by alias, title or file name ("Shield" → the Shield overview) |
| `project` | a project in one call: its `_index` note plus every note in its folder with a one-line description; empty name lists projects |
| `search` | full-text search and/or front-matter filters (`project`, `area`, `status`, `tag`), plus title/alias matches |
| `get` | one note: markdown, tags, backlinks, hash |
| `list`, `recent`, `backlinks`, `outgoing`, `tags` | browse; `outgoing` also lists `[[links]]` to notes that don't exist |
| `properties` | every front-matter property with its type and how many notes use it |
| `base` | run a view of an Obsidian Bases file (`.base`) as a table |
| `random` | a random note |
| `daily` | the daily note for a date (`create: true` makes it from the template, with write access) |
| `tasks`, `bookmarks` | open tasks across the notes; the person's bookmarks |
| `preferences` | the person's AI preferences (Settings → AI preferences): how they like agents to work and respond, as a guide |
| `set_preferences` | add a line to them (or replace them) when the person asks you to remember something (only with a write scope) |
| `workspaces` | the workspaces this connection reaches |
| `about` | what this token can read and write |
| `write` | create or replace a note (only with a write scope; pass `base_hash` from `get` when editing) |
| `write_many` | create or replace up to 25 notes in one call; each one succeeds or fails by itself (only with a write scope) |
| `append` | add text to the end of a note, creating it if needed (only with a write scope) |

When an agent connects, the person's AI preferences (up to 4,000 characters) are included in the server's instructions,
so it sees them without asking. They are a guide, not rules the server enforces; Settings shows who changed them last.

Every write is a normal save: it shows in the note's history with the token's name as the author.
