# Installing dnaie Notes

You need **Node.js 22.13 or newer** (24 LTS recommended) and, for history, **git**. The installer can fetch
Node.js for you on Linux and macOS. Everything runs as your own user; nothing needs administrator rights.

## Linux and macOS (one command)

```sh
curl -fsSL https://md.dnaie.com/get/install.sh | sh
```

Prefer to read it first: `curl -fsSLO https://md.dnaie.com/get/install.sh && less install.sh && sh install.sh`.
Options: `--port 8137`, `--dir ~/.dnaie-notes`, `--no-service`.

It installs to `~/.dnaie-notes`, starts dnaie Notes as a user service (systemd on Linux, launchd on macOS)
and prints a **setup link**. Open it, then:

1. choose your notes folder (any folder of markdown files; an Obsidian vault works as it is),
2. choose the port, who can open it and the address people use,
3. keep git history or not, a Personal folder only you can see, daily update checks,
4. press **Save and connect**, sign in with your Retesseo account and approve the install. You're the owner.

Lost the link? `~/.dnaie-notes/start.sh setup-link`.

## Windows

1. Install **Node.js 24 LTS** from <https://nodejs.org> (the default options are fine). For history, also
   install **Git for Windows** from <https://git-scm.com>.
2. Download `dnaie-notes-<version>.zip` from <https://md.dnaie.com/get/> and extract it, for example to
   `C:\Users\<you>\dnaie-notes`.
3. Double-click **start.cmd**. A window opens and prints the setup link; open it in your browser and follow
   the four steps. Keep the window open while you use dnaie Notes (or minimise it).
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

dnaie Notes speaks plain HTTP. For access from the internet, put your own HTTPS in front of it (Caddy,
nginx, a Cloudflare Tunnel, Tailscale Funnel…) and use that `https://` address in setup. Set
`"trustProxy": true` in `data/config.json` only if the proxy is the only way in.

## Files

| Where | What |
|---|---|
| `~/.dnaie-notes/app/<version>` | the app (replaced on update) |
| `~/.dnaie-notes/data/config.json` | your settings |
| `~/.dnaie-notes/data/notes.db` | search index, sessions, people (rebuilt from your notes if lost, apart from people and tokens) |
| `~/.dnaie-notes/data/secrets/` | the hub registration token |
| your notes folder | your notes, untouched apart from the edits you make (and `.git` if history is on) |

Uninstall: `systemctl --user disable --now dnaie-notes` (Linux) or
`launchctl bootout gui/$(id -u)/com.dnaie.notes` (macOS), delete `~/.dnaie-notes`, and remove the app under
Your account → Apps on retesseo.com. Your notes folder is left alone.
