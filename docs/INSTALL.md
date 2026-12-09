# Installing dnaie_md

This guide is for running dnaie_md yourself. The free hosted version needs no install: <https://md.dnaie.com>.

You need **Node.js 22.13 or newer** (24 LTS recommended) and, for history, **git**. The installer can fetch
Node.js for you on Linux and macOS. Everything runs as your own user; nothing needs administrator rights.

## Linux and macOS (one command)

```sh
curl -fsSL https://md.dnaie.com/get/install.sh | sh
```

Prefer to read it first: `curl -fsSLO https://md.dnaie.com/get/install.sh && less install.sh && sh install.sh`.
Options: `--port 8137`, `--dir ~/.dnaie-notes`, `--no-service`.

It installs to `~/.dnaie-notes`, starts dnaie_md as a user service (systemd on Linux, launchd on macOS)
and prints a **setup link**. Open it, then:

1. choose your notes folder (any folder of markdown files; an Obsidian vault works as it is),
2. choose the port, who can open it and the address people use,
3. keep git history or not, a Personal folder only you can see, the optional daily update check,
4. choose who can open it: **just you, no sign-in** (the default; keep "Only this computer" in step 2) or
   **accounts with passwords** (you create the owner account here and invite others later),
5. press **Save and open my notes**.

Lost the link? `~/.dnaie-notes/start.sh setup-link`.

## Windows

1. Install **Node.js 24 LTS** from <https://nodejs.org> (the default options are fine). For history, also
   install **Git for Windows** from <https://git-scm.com>.
2. Download `dnaie-notes-<version>.zip` from <https://dnaie.com/md/> and extract it, for example to
   `C:\Users\<you>\dnaie-notes`.
3. Double-click **start.cmd**. A window opens and prints the setup link; open it in your browser and follow
   the four steps. Keep the window open while you use dnaie_md (or minimise it).
4. To start it when you sign in to Windows: press `Win + R`, type `shell:startup`, and put a shortcut to
   `start.cmd` in that folder.

Updates: **Settings → This install → Update now**, or run `node app\launcher.mjs update` in that folder.

## Docker

```sh
tar -xzf dnaie-notes-<version>.tar.gz && cd dnaie-notes
docker compose up -d && docker compose logs     # the log shows the setup link
```

Your notes go in `./vault` (edit `compose.yaml` to use an existing folder). It listens on `127.0.0.1:8137`;
change the port line to reach it from your network. The container runs as user 1000; make sure that user can
write to the notes folder. Update: download the new release and run `docker compose up -d --build`.

## A public address

dnaie_md speaks plain HTTP. For access from the internet, put your own HTTPS in front of it (Caddy,
nginx, a Cloudflare Tunnel, Tailscale Funnel…) and use that `https://` address in setup. Set
`"trustProxy": true` in `data/config.json` only if the proxy is the only way in. A public address needs
accounts with passwords (setup won't allow it without sign-in). If you reach it under more than one name, list
the extra names in `"allowedHosts"`.

## Files

| Where | What |
|---|---|
| `~/.dnaie-notes/app/<version>` | the app (replaced on update) |
| `~/.dnaie-notes/data/config.json` | your settings |
| `~/.dnaie-notes/data/notes.db` | search index, sessions, accounts, people and tokens (the index is rebuilt from your notes if lost) |
| `~/.dnaie-notes/data/secrets/` | small keys this install makes for itself |
| your notes folder | your notes, untouched apart from the edits you make (and `.git` if history is on) |

Uninstall: `systemctl --user disable --now dnaie-notes` (Linux) or
`launchctl bootout gui/$(id -u)/com.dnaie.notes` (macOS), and delete `~/.dnaie-notes`. Your notes folder is left alone.

## Security headers

Every page is sent with a strict Content-Security-Policy: `default-src 'none'; script-src 'self'; style-src 'self';
img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self'; connect-src 'self'; frame-src 'self'; manifest-src 'self';
form-action 'self'; frame-ancestors 'none'; base-uri 'none'`. Notes never run scripts or carry inline styles: raw HTML in a
note is shown as text, and maths is rendered on the server to MathML with no style attributes. `media-src 'self'` (2026.12.10)
lets audio and video attachments play. 2026.12.16 added `img-src blob:` and `frame-src 'self'` for Mermaid diagrams: Mermaid
runs in a sandboxed frame (`/static/frames/mermaid.html`, opaque origin, no cookies, its own policy allowing the inline
styles Mermaid writes) and the finished SVG is shown as an image, so nothing from it runs in the app. 2026.12.17: PDF attachments
may be framed by our own pages only (`frame-ancestors 'self'` on `/file/*.pdf`) for the desktop viewer; the
Permissions-Policy allows the microphone for this site only (`microphone=(self)`) for the editor's audio recorder; the
Live Preview editor (vendored CodeMirror 6) runs in a shadow root so its styles go through CSSOM, not inline styles.
The clipper fetches pages only over https from public addresses (checked after DNS), with size, time and redirect limits. Attachments are served only to people who may read the folder they are in.
