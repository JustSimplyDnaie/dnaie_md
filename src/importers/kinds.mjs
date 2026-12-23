// SPDX-License-Identifier: Apache-2.0
// The chat exports dnaie_md can import, what each one's folder and lists are called, and how to tell them apart.
// Code by JustSimplyDnaie (https://dnaie.com).
import * as chatgpt from './chatgpt.mjs';
import * as claude from './claude.mjs';
import { jsonItems } from './jsonstream.mjs';

// Names of lists differ, so [[links]] to them are never ambiguous. tag: on every note and list of that import.
export const KINDS = {
	chatgpt: { key: 'chatgpt', label: 'ChatGPT', folder: 'ChatGPT', tag: 'chatgpt', source: chatgpt.source, read: chatgpt, list: 'Chats', sort: 'Sort with AI', about: 'About this folder' },
	claude: { key: 'claude', label: 'Claude', folder: 'Claude', tag: 'claude-chats', source: claude.source, read: claude, list: 'Claude chats', sort: 'Sort Claude chats with AI', about: 'About the Claude chats' },
};
const NEITHER = 'This is not a ChatGPT or Claude export';
/** Which export is this? Looks inside the conversations files, not at names. Throws with a plain message if it is neither. */
export async function detect(src) {
	const files = claude.chatFiles(src); const found = new Set();
	if (!files.length) throw new Error(src.names.some((n) => /(^|\/)(projects|memories|design_chats|users|login_history|artifacts|frames|manifest)(\.json$|\/)/.test(n)) ? 'There are no chats in this zip. Claude sometimes sends an export as several zips: choose the one with conversations.json in it' : `${NEITHER}: there is no conversations file in it`);
	for (const f of files) {
		let n = 0;
		for await (const { value: v, head } of jsonItems(src.stream(f), 1048576)) {
			const has = (k) => (head ? new RegExp(`"${k}"\\s*:`).test(head) : !!v && typeof v === 'object' && k in v);
			if (has('mapping')) found.add('chatgpt'); else if (has('chat_messages')) found.add('claude'); else if (++n < 20) continue;
			break;
		}
	}
	if (found.size > 1) throw new Error('This zip has both ChatGPT and Claude chats in it. Import each export on its own');
	if (!found.size) throw new Error(`${NEITHER}: no chats were found in its conversations file`);
	return KINDS[[...found][0]];
}
