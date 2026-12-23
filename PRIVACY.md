# dnaie_md: privacy (self-hosted)

*Last updated 22 December 2026.* This note covers dnaie_md that you download and run yourself. The hosted
service at md.dnaie.com is covered by the [dnaie.com privacy policy](https://dnaie.com/privacy-policy/#dnaie-md)
and its [terms](https://md.dnaie.com/terms).

**Your notes stay with you.** A self-hosted dnaie_md runs on your own computer or server. Your notes, search
index, history, accounts and settings are stored there, in the folders you chose. Nobody else, including
JustSimplyDnaie and Retesseo, receives or can read them.

**ChatGPT and Claude imports** are converted on your own computer or server. Nothing is sent to OpenAI, Anthropic, us or any AI. The uploaded zip is
deleted when the import finishes.

**No outside sign-in.** By default there is no sign-in at all; with local accounts, user names and password
hashes stay in your install. dnaie_md does not contact any sign-in service.

**Update checks (optional, off unless you turn them on).** If you turn them on, the install downloads a small
signed file (`https://md.dnaie.com/get/latest.json`) about once a day to see whether a new version exists.
Like any web request it reaches the server with your IP address; nothing about you or your notes is sent, and
the download server keeps no logs of its own beyond the hosting provider's (Cloudflare) standard security logs.
Turn them off again in `data/config.json` with `"updates": { "check": false }`. The download page,
<https://dnaie.com/md/>, is part of dnaie.com and covered by its privacy policy.

**Cookies.** The app uses only its own cookies: one to keep you signed in (local accounts only), a short-lived
one during sign-in and setup, and an optional one for light/dark mode. No analytics or tracking.

**The person who runs an install** is responsible for what it holds and who they invite. If you were invited
to someone's install, ask them how they look after it.

Questions: support@dnaie.com.
