# dnaie Notes: privacy

*Last updated 8 December 2026.* This note covers the downloadable, self-hosted dnaie Notes.

**Your notes stay with you.** dnaie Notes runs on your own computer or server. Your notes, search index,
history and settings are stored there, in the folders you chose. Nobody else, including JustSimplyDnaie
and Retesseo, receives or can read them.

**Signing in with Retesseo.** People sign in with a Retesseo account at retesseo.com. That is the only
thing Retesseo is involved in:

* During setup, the install registers itself with retesseo.com, sending its name, its sign-in address and
  the software version. retesseo.com keeps that registration so it can show people what they're approving.
* When someone signs in, retesseo.com shows them the install's name and address and asks them to approve it.
  It then tells the install their name, username, email address and an ID made just for that install. It
  keeps a list of the installs each person approved (with the dates) so they can remove them in
  Your account → Apps.
* retesseo.com never receives anything from inside the install.

How Retesseo handles account data is described in Retesseo's privacy policy:
<https://retesseo.com/privacy-policy/>.

**Update checks.** If you leave them on, the install downloads a small file
(`https://md.dnaie.com/get/latest.json`) about once a day to see whether a new version exists. Like any web
request it reaches the server with your IP address; nothing about you or your notes is sent, and that server
keeps no logs of its own beyond the hosting provider's (Cloudflare) standard security logs. The download page,
<https://dnaie.com/notes/>, is part of dnaie.com and covered by its privacy policy.
You can turn the checks off in setup or with `"updates": { "check": false }` in `data/config.json`.

**Cookies.** The app uses only its own cookies: one to keep you signed in, a short-lived one during
sign-in and setup, and an optional one for light/dark mode. No analytics or tracking.

**The person who runs an install** is responsible for what it holds and who they invite. If you were invited
to someone's install, ask them how they look after it.

Questions: support@dnaie.com.
