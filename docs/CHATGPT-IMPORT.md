# Import your ChatGPT history

Every chat becomes a note, with pictures and with edited or regenerated versions. Every message is checked against the
export before anything is saved. No AI is used for this.

## In the app

1. In ChatGPT: Settings, Data controls, Export data. Download the zip from the email.
2. In dnaie_md: Settings, **Import from ChatGPT**, choose the zip.

- The chats go in a `ChatGPT` folder that only you can see (inside your Personal area if you have one).
- Large exports are sent in small pieces. If the connection drops, choose the same file again to continue.
- `Chats` lists every chat by date, and the files ChatGPT left out of the export.
- Import a newer export at any time: new chats are added, longer ones are updated, and chats you changed here are left alone.
- Nothing is masked. Passwords and keys you typed into a chat will be in its note; replace any that still work.
- Keep the original zip until you have looked through the result.

**Space.** Imported files don't count towards the storage limit; edits you make to them do. The hosted service allows 1 GB of
imports per workspace. On your own install there is no limit unless you set one in `data/config.json`:
`"imports": { "maxBytes": 0, "reserveBytes": 1073741824 }` (`reserveBytes` is the free disk space an import must leave).

## Browse them like a chat app

Every imported chat opens as a conversation, wherever you open it from; **Show as text** shows the note itself, to edit it or see its
history. The **Chats** tab in the sidebar lists them by date, with search and a topic filter. The small arrows switch between edited or regenerated versions. Topics are the folders the chats are in; chats in a
folder called `Private` only show when you choose Private chats. It is read-only: the notes stay as they are.

**Continue** takes a chat elsewhere, in the version you are looking at. **Select** in the list does the same for several chats.

- **dnAI-e** (hosted service): opens dnAI-e in a new tab, which asks before it saves the chat to your account there.
- **Another AI:** copies the chat with a short introduction, ready to paste into Claude, ChatGPT, Gemini or any other. For a long
  chat you can copy only the most recent part.
- **An AI connected over MCP:** copies a request that names the notes and gives permission to read just those.
- **Download:** Markdown (a zip for several chats) or JSON: `{"chats": [{"title", "updated", "messages": [{"role", "content"}]}]}`.

Pictures and ChatGPT's thinking are left out. What you send is then handled by the AI service you chose.

**The map** leaves imported chats out. Tick "Imported chats" in its filters to see one dot per topic.

## Sort them with AI (optional)

Every import includes a note, **Sort with AI**: a guide your own AI agent can follow to group the chats, read the ones you
choose and write notes about them. Connect an agent ([MCP.md](MCP.md)) and ask it to follow that note. The chats you
choose are then sent to the AI service your agent uses. The guide is also in `src/importers/guide.md`.

## From the command line

    node import-chats.mjs convert --from chatgpt-export.zip --out ./chatgpt --tz Europe/London
    node import-chats.mjs verify  --from chatgpt-export.zip --out ./chatgpt --notes "<notes folder>/ChatGPT/Transcripts"

`convert` writes `Transcripts/`, `Attachments/` and `report.json` to a new folder and ends with the check, which must say
0 extra and 0 with a problem. `verify` checks notes that are already in place.
