#!/bin/sh
# dnaie Notes installer for Linux and macOS. Code by JustSimplyDnaie (https://dnaie.com).
# SPDX-License-Identifier: Apache-2.0
# Download page and guide: https://dnaie.com/notes/
#
#   curl -fsSL https://md.dnaie.com/get/install.sh | sh
#   sh install.sh [--port 8137] [--dir ~/.dnaie-notes] [--no-service]
#
# What it does: uses your Node.js (22.13+) or downloads Node 24 LTS from nodejs.org into the install folder
# (checked against nodejs.org's SHA-256 list), downloads the latest dnaie Notes release, checks its SHA-256
# and Ed25519 signature, unpacks it to ~/.dnaie-notes, starts it as a user service (systemd on Linux,
# launchd on macOS) and prints the setup link. Nothing needs root. Run it again to update.
set -eu
FEED="${DNAIE_NOTES_FEED:-https://md.dnaie.com/get/latest.json}"
ROOT="${DNAIE_NOTES_HOME:-$HOME/.dnaie-notes}"
PORT=""
SERVICE=1
while [ $# -gt 0 ]; do
	case "$1" in
		--port) PORT="$2"; shift 2 ;;
		--dir) ROOT="$2"; shift 2 ;;
		--no-service) SERVICE=0; shift ;;
		-h|--help) sed -n '2,12p' "$0" 2>/dev/null || true; exit 0 ;;
		*) echo "Unknown option: $1"; exit 2 ;;
	esac
done
say() { printf '%s\n' "$*"; }
fail() { printf 'dnaie Notes install: %s\n' "$*" >&2; exit 1; }
fetch() { if command -v curl >/dev/null 2>&1; then curl -fsSL --retry 2 -o "$2" "$1"; else wget -q -O "$2" "$1"; fi; }
command -v curl >/dev/null 2>&1 || command -v wget >/dev/null 2>&1 || fail "needs curl or wget"
command -v tar >/dev/null 2>&1 || fail "needs tar"
if command -v sha256sum >/dev/null 2>&1; then SHA="sha256sum"; else SHA="shasum -a 256"; fi
case "$PORT" in ''|*[!0-9]*) [ -z "$PORT" ] || fail "--port must be a number" ;; esac

mkdir -p "$ROOT/app" "$ROOT/data"
chmod 700 "$ROOT/data"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/dnaie-notes.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT INT TERM

# ---- Node.js ----
NODE=""
ok_node() { "$1" -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)' 2>/dev/null; }
if [ -x "$ROOT/node/bin/node" ] && ok_node "$ROOT/node/bin/node"; then NODE="$ROOT/node/bin/node"
elif command -v node >/dev/null 2>&1 && ok_node "$(command -v node)"; then NODE="$(command -v node)"
else
	case "$(uname -s)" in Linux) os=linux ;; Darwin) os=darwin ;; *) fail "unsupported system $(uname -s); see https://dnaie.com/notes/" ;; esac
	case "$(uname -m)" in x86_64|amd64) arch=x64 ;; aarch64|arm64) arch=arm64 ;; *) fail "unsupported CPU $(uname -m)" ;; esac
	say "Downloading Node.js 24 LTS for $os-$arch from nodejs.org…"
	base="https://nodejs.org/dist/latest-v24.x"
	fetch "$base/SHASUMS256.txt" "$TMP/SHASUMS256.txt"
	line="$(grep -E " node-v[0-9.]+-$os-$arch\.tar\.gz$" "$TMP/SHASUMS256.txt" | head -1)"
	[ -n "$line" ] || fail "no Node.js download for $os-$arch"
	file="$(printf '%s' "$line" | awk '{print $2}')"; want="$(printf '%s' "$line" | awk '{print $1}')"
	fetch "$base/$file" "$TMP/$file"
	got="$($SHA "$TMP/$file" | awk '{print $1}')"
	[ "$got" = "$want" ] || fail "Node.js download did not match its checksum"
	rm -rf "$ROOT/node.new"; mkdir -p "$ROOT/node.new"
	tar -xzf "$TMP/$file" -C "$ROOT/node.new" --strip-components=1
	rm -rf "$ROOT/node"; mv "$ROOT/node.new" "$ROOT/node"
	NODE="$ROOT/node/bin/node"
fi
say "Using Node.js $("$NODE" -v) ($NODE)"

# ---- The release: checksum and signature ----
fetch "$FEED" "$TMP/latest.json"
"$NODE" - "$TMP/latest.json" > "$TMP/release.env" <<'JS'
const fs = require('fs'), crypto = require('crypto');
const f = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAeRlEFKWLNVKK1jM/iiYQu6ny9IRdiU622b9Eu7S1njE=
-----END PUBLIC KEY-----`;
if (!/^20\d{2}\.\d{1,2}\.\d{1,4}$/.test(f.version) || !/^[0-9a-f]{64}$/.test(f.tarball.sha256)) { console.error('bad release information'); process.exit(1); }
const ok = crypto.verify(null, Buffer.from(`dnaie-notes\n${f.version}\n${f.tarball.sha256}\n`), crypto.createPublicKey(KEY), Buffer.from(f.signature, 'base64'));
if (!ok) { console.error('release signature is not valid'); process.exit(1); }
const url = new URL(f.tarball.url, 'https://md.dnaie.com/get/');
if (url.protocol !== 'https:') { console.error('download must use https'); process.exit(1); }
console.log(`V=${f.version}\nURL=${url.href}\nSUM=${f.tarball.sha256}`);
JS
. "$TMP/release.env"
say "Downloading dnaie Notes $V…"
fetch "$URL" "$TMP/release.tar.gz"
got="$($SHA "$TMP/release.tar.gz" | awk '{print $1}')"
[ "$got" = "$SUM" ] || fail "download did not match the signed checksum"
mkdir -p "$TMP/x"; tar -xzf "$TMP/release.tar.gz" -C "$TMP/x"
[ -f "$TMP/x/dnaie-notes/app/$V/server.mjs" ] || fail "the download is incomplete"
rm -rf "$ROOT/app/$V"; mv "$TMP/x/dnaie-notes/app/$V" "$ROOT/app/$V"
cp "$TMP/x/dnaie-notes/app/launcher.mjs" "$ROOT/app/launcher.mjs"
for f in start.sh start.cmd README.txt LICENSE NOTICE PRIVACY.md Dockerfile compose.yaml; do [ -f "$TMP/x/dnaie-notes/$f" ] && cp "$TMP/x/dnaie-notes/$f" "$ROOT/$f"; done
chmod +x "$ROOT/start.sh" "$ROOT/app/launcher.mjs"
printf '%s\n' "$V" > "$ROOT/app/current.txt"
if [ -n "$PORT" ] && [ ! -f "$ROOT/data/config.json" ]; then
	printf '{\n "listen": { "host": "127.0.0.1", "port": %s },\n "baseUrl": "http://localhost:%s"\n}\n' "$PORT" "$PORT" > "$ROOT/data/config.json"
	chmod 600 "$ROOT/data/config.json"
fi
[ -n "$PORT" ] || PORT="$("$NODE" -e 'try{const c=require(process.argv[1]);console.log(c.listen&&c.listen.port||8137)}catch{console.log(8137)}' "$ROOT/data/config.json")"

# ---- Start it ----
started=0
if [ "$SERVICE" = 1 ] && [ "$(uname -s)" = Linux ] && command -v systemctl >/dev/null 2>&1 && systemctl --user show-environment >/dev/null 2>&1; then
	mkdir -p "$HOME/.config/systemd/user"
	cat > "$HOME/.config/systemd/user/dnaie-notes.service" <<UNIT
[Unit]
Description=dnaie Notes (self-hosted markdown notes)
After=network-online.target

[Service]
ExecStart=$NODE $ROOT/app/launcher.mjs
WorkingDirectory=$ROOT
Restart=on-failure
RestartSec=5
UMask=0077
NoNewPrivileges=yes

[Install]
WantedBy=default.target
UNIT
	systemctl --user daemon-reload
	systemctl --user enable dnaie-notes.service >/dev/null 2>&1
	systemctl --user restart dnaie-notes.service
	started=1
	say "Started as a user service (systemctl --user status dnaie-notes). To keep it running while you're logged out: loginctl enable-linger $(id -un)"
elif [ "$SERVICE" = 1 ] && [ "$(uname -s)" = Darwin ]; then
	plist="$HOME/Library/LaunchAgents/com.dnaie.notes.plist"
	mkdir -p "$HOME/Library/LaunchAgents"
	cat > "$plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>com.dnaie.notes</string>
<key>ProgramArguments</key><array><string>$NODE</string><string>$ROOT/app/launcher.mjs</string></array>
<key>WorkingDirectory</key><string>$ROOT</string>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
<key>StandardOutPath</key><string>$ROOT/data/log.txt</string><key>StandardErrorPath</key><string>$ROOT/data/log.txt</string>
</dict></plist>
PLIST
	launchctl bootout "gui/$(id -u)/com.dnaie.notes" >/dev/null 2>&1 || true
	launchctl bootstrap "gui/$(id -u)" "$plist"
	started=1
	say "Started as a login item (launchd: com.dnaie.notes). Log: $ROOT/data/log.txt"
fi
if [ "$started" = 0 ]; then
	say ""
	say "dnaie Notes $V is installed in $ROOT."
	say "Start it with:  $ROOT/start.sh"
	say "Then open the setup link it prints."
	exit 0
fi
i=0
until curl -fsS "http://127.0.0.1:$PORT/healthz" >/dev/null 2>&1; do i=$((i+1)); [ $i -lt 40 ] || fail "it did not start; see the service log"; sleep 0.5; done
say ""
say "dnaie Notes $V is running."
link="$("$NODE" "$ROOT/app/launcher.mjs" setup-link 2>/dev/null || true)"
case "$link" in http*) say "Open this link to set it up:  $link" ;; *) say "Open http://localhost:$PORT" ;; esac
