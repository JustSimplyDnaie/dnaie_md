# Who can open a self-hosted dnaie_md

A self-hosted dnaie_md needs no outside account and talks to no outside service. Setup offers two ways in;
you can change later in `data/config.json` (`"auth": { "mode": "none" | "local" }`, then restart).

## No sign-in (the default)

One person, on one computer. Every request is treated as the owner, so:

* setup offers it only for "Only this computer" or a private network address, never for a public address;
* it listens on `127.0.0.1` unless you choose otherwise;
* it answers only requests addressed to `localhost`, an IP address, the address in `baseUrl` or a name in
  `allowedHosts` (`421` otherwise). That stops other websites from reaching it through a look-alike host name
  (DNS rebinding);
* changes still need a CSRF token and a same-site request, so a web page you visit can't change your notes;
* if it is opened from another computer anyway, every page shows a red warning and the server log says so at start.

Agents use API tokens as usual (Settings → Agent tokens), so an MCP client works the same in either mode.

## Accounts with passwords (`local`)

For a network or a public address.

| Piece | How |
|---|---|
| Owner | Created in setup (user name + password). Setup is protected by a one-time code the installer prints. |
| Others | Invited by the owner in **Settings → People**: a one-time link (7 days) where they choose a user name and password, as an **editor** (read and write) or a **reader** (notes marked `team` or `public`). |
| Passwords | At least 10 characters, not containing the user name. Stored only as **scrypt** hashes (N=32768, r=8, p=1, 16-byte salt) in `data/notes.db`. Change yours in Settings; that signs out your other devices. |
| Sign-in | A plain form with a double-submit token; 10 tries a minute per address and 5 per user name. The same answer for a wrong name or a wrong password. |
| Sessions | An HttpOnly, SameSite=Lax cookie (`__Host-` and Secure on https), 30 days, ending after 7 idle days. Every change needs the session's CSRF token and a same-origin request. |
| Removing someone | Settings → People → Remove ends their sessions straight away and deletes their account. |

Forgotten password: the owner removes the person and sends a new invite. If the owner forgets theirs, on the
server run `node admin.mjs user password NAME` (with `NOTES_DATA` set to the data folder) and type the new
password, then press Ctrl D. It ends that account's sessions.

## Advanced: an OpenID Connect provider

Installs can instead sign people in with an OpenID Connect provider (`"auth": { "mode": "oidc" }` and `oidc`
settings; the install registers itself with dynamic client registration, uses the code flow with PKCE S256 and
asks each person to approve it). It needs a provider that accepts self-registered apps; see
`src/lib/auth.mjs`. Most people don't need this.
