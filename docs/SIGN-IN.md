# How sign-in works

dnaie Notes has no passwords of its own. People sign in with a **Retesseo account** (retesseo.com),
using OpenID Connect. Every install is run by someone different, at an address nobody can register
by hand in advance, so the hub lets installs register themselves, safely.

## The design

| Piece | What it is |
|---|---|
| Registration | The install registers itself once, during setup: **OAuth 2.0 Dynamic Client Registration** ([RFC 7591](https://www.rfc-editor.org/rfc/rfc7591)) at `https://retesseo.com/oauth/register`. It sends only its name, its sign-in return address (`<address>/auth/callback`) and the software name and version. |
| Client type | **Public client** (`token_endpoint_auth_method: none`). There is no shared secret to leak; every sign-in uses the **authorization code flow with PKCE S256** (required, as in OAuth 2.1). |
| Return addresses | `https://…` for public addresses. Plain `http://` only for this computer (`localhost`, `127.0.0.1`, `[::1]`), RFC 1918 private network addresses (10/8, 172.16/12, 192.168/16) and `*.local` / `*.home.arpa` names. One address per install, matched exactly. |
| Managing it | The install keeps a **registration access token** ([RFC 7592](https://www.rfc-editor.org/rfc/rfc7592)) in `data/secrets/registration-token`. When you change the install's address it updates its registration (the hub keeps only a hash of the token). |
| Approval | The first time each person signs in to an install, the hub shows a **consent screen**: the app's name, its exact address, "a self-hosted app; Retesseo doesn't run it", and what it will get. Silent sign-in (`prompt=none`) can never skip this. If the install moves to a new address, people are asked again. |
| What an install gets | A **pairwise ID** (different in every install, so installs can't match people up), name, username, and email. Never passwords, roles or anything else in the account. The ID token is fetched server to server; the browser only carries a one-time code that is useless without the install's PKCE verifier. |
| Removing access | Each person sees the installs they allowed in **Your account → Apps** on retesseo.com and can remove any of them; it can't sign them in again without asking. |
| Limits | Registration is rate-limited (per address and per day) and unused registrations are deleted after 7 days; registrations unused for 400 days are deleted too. |

Things a self-hosted install **cannot** do on the hub: sign people out of their Retesseo account, receive
back-channel sign-out notices, change account settings, or use any hub API other than the sign-in endpoints.
Signing out of an install ends that install's own session only.

### Why not the device flow?

The device authorization grant (RFC 8628) needs no return address, but every sign-in would mean typing a
code on another page, and it is a known phishing pattern (someone sends you a code to approve). The
code flow with PKCE, explicit consent and exact return addresses is the standard, safer fit for a web app.

## Who can use an install

* **The owner** is the Retesseo account that finishes setup. The setup page is protected by a one-time code
  printed by the installer (and stored in `data/setup-code`), so nobody else who can reach the port can claim it.
* The owner adds people in **Settings → People** with an **invite link** (one use, 7 days): the invitee signs
  in with their Retesseo account through that link and becomes an *editor* or a *reader*.
* Everyone else who signs in is refused (they still had to approve the install on retesseo.com first).

## Sessions

An install keeps its own session cookie (30 days, 7 days idle by default; `session` in `config.json`).
Removing an install in Your account → Apps stops new sign-ins; the owner can end someone's access straight
away in Settings → People.
