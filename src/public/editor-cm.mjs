// SPDX-License-Identifier: Apache-2.0
// Live Preview editor for dnaie_md: CodeMirror 6 (vendored, MIT; see vendor/codemirror@6.44.2) with our own decorations
// (markdown marks hidden away from the cursor line, headings sized, tasks as checkboxes). The original <textarea> stays
// the source of truth for the rest of the editor (save, drafts, toolbar, properties, preview): every change here is
// copied into it, and changes made to it (toolbar, templates, properties) are copied back as minimal edits.
// If this module or the bundle fails to load, the plain textarea editor is used. Code by JustSimplyDnaie (https://dnaie.com).
import * as CM from './vendor/codemirror@6.44.2/cm.mjs';

const { EditorState, EditorView, Decoration, ViewPlugin, WidgetType, keymap } = CM;

// CodeMirror sets a few style attributes (tab-size, layers); the CSP blocks style attributes (setAttribute), but not
// CSSOM. For CodeMirror's own elements only, a style attribute is applied through element.style instead.
const setAttr = Element.prototype.setAttribute;
Element.prototype.setAttribute = function (name, value) {
	if (name === 'style' && this instanceof HTMLElement && (String(this.className).includes('cm-') || this.closest?.('.cm-editor'))) { this.style.cssText = String(value); return; }
	return setAttr.call(this, name, value);
};

class TaskBox extends WidgetType {
	constructor(checked, from) { super(); this.checked = checked; this.from = from; }
	eq(o) { return o.checked === this.checked && o.from === this.from; }
	toDOM(view) {
		const b = document.createElement('input'); b.type = 'checkbox'; b.className = 'cm-task'; b.checked = this.checked; b.setAttribute('aria-label', this.checked ? 'Done' : 'To do');
		// Toggle on press (before the editor moves the cursor onto this line, which would show the [ ] text instead).
		b.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); view.dispatch({ changes: { from: this.from + 1, to: this.from + 2, insert: this.checked ? ' ' : 'x' } }); });
		b.addEventListener('click', (e) => e.preventDefault());
		b.addEventListener('keydown', (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); view.dispatch({ changes: { from: this.from + 1, to: this.from + 2, insert: this.checked ? ' ' : 'x' } }); } });
		return b;
	}
	ignoreEvent() { return true; }
}

const HIDE = new Set(['HeaderMark', 'EmphasisMark', 'StrikethroughMark', 'LinkMark', 'URL', 'CodeMark']);
function livePreview(view) {
	const sel = view.state.selection;
	const activeLines = new Set();
	for (const r of sel.ranges) { const a = view.state.doc.lineAt(r.from).number, b = view.state.doc.lineAt(r.to).number; for (let i = a; i <= b; i++) activeLines.add(i); }
	const deco = [];
	const onActive = (from, to) => { const a = view.state.doc.lineAt(from).number, b = view.state.doc.lineAt(to).number; for (let i = a; i <= b; i++) if (activeLines.has(i)) return true; return false; };
	for (const { from, to } of view.visibleRanges) {
		CM.syntaxTree(view.state).iterate({ from, to, enter: (n) => {
			const name = n.name;
			const h = /^ATXHeading(\d)$/.exec(name);
			if (h) { deco.push(Decoration.line({ class: 'cm-h cm-h' + h[1] }).range(view.state.doc.lineAt(n.from).from)); }
			if (name === 'FencedCode' || name === 'CodeBlock') {
				for (let l = view.state.doc.lineAt(n.from).number; l <= view.state.doc.lineAt(n.to).number; l++) deco.push(Decoration.line({ class: 'cm-codeline' }).range(view.state.doc.line(l).from));
				return false; // never hide anything inside code blocks
			}
			if (name === 'Blockquote') deco.push(Decoration.line({ class: 'cm-quote' }).range(view.state.doc.lineAt(n.from).from));
			if (name === 'TaskMarker' && !onActive(n.from, n.to)) {
				const t = view.state.doc.sliceString(n.from, n.to);
				deco.push(Decoration.replace({ widget: new TaskBox(/\[[^ ]\]/.test(t), n.from) }).range(n.from, n.to));
				return;
			}
			if (HIDE.has(name) && !onActive(n.from, n.to)) {
				if (name === 'URL' && n.node.parent?.name !== 'Link' && n.node.parent?.name !== 'Image') return;
				if (name === 'CodeMark' && n.node.parent?.name !== 'InlineCode') return;
				let end = n.to;
				if (name === 'HeaderMark' && view.state.doc.sliceString(end, end + 1) === ' ') end++;
				if (end > n.from) deco.push(Decoration.replace({}).range(n.from, end));
			}
		} });
	}
	return Decoration.set(deco, true);
}
const livePlugin = ViewPlugin.fromClass(class {
	constructor(v) { this.decorations = livePreview(v); }
	update(u) { if (u.docChanged || u.selectionSet || u.viewportChanged || CM.syntaxTree(u.startState) !== CM.syntaxTree(u.state)) this.decorations = livePreview(u.view); }
}, { decorations: (v) => v.decorations });

const style = CM.HighlightStyle.define([
	{ tag: CM.tags.strong, fontWeight: '700' }, { tag: CM.tags.emphasis, fontStyle: 'italic' }, { tag: CM.tags.strikethrough, textDecoration: 'line-through' },
	{ tag: CM.tags.link, color: 'var(--link)', textDecoration: 'underline' }, { tag: CM.tags.url, color: 'var(--dim)' },
	{ tag: CM.tags.monospace, fontFamily: 'var(--mono)', fontSize: '0.92em' }, { tag: CM.tags.heading, fontWeight: '700' },
	{ tag: CM.tags.quote, color: 'var(--text-2)' }, { tag: CM.tags.processingInstruction, color: 'var(--dim)' }, { tag: CM.tags.meta, color: 'var(--dim)' },
]);

/** [[ completion from the switcher API: inserts the file name (as the textarea editor does). */
function wikiCompletion(fetchJson) {
	return async (ctx) => {
		const m = ctx.matchBefore(/\[\[[^\]\n|#]*$/);
		if (!m) return null;
		const q = m.text.slice(2);
		let items = [];
		try { items = (await fetchJson('/api/v1/switch?q=' + encodeURIComponent(q))).items || []; } catch { return null; }
		return { from: m.from + 2, filter: false, options: items.filter((x) => x.kind === 'note' || x.kind === 'text' || !x.kind).slice(0, 20).map((x) => {
			const name = x.path.split('/').pop().replace(/\.md$/i, '');
			return { label: x.alias ? `${x.alias} (${name})` : x.title || name, detail: x.path, apply: (x.alias ? `${name}|${x.alias}` : name) + ']]' };
		}) };
	};
}

/** Mount over a textarea. opts: { onSave(), fetchJson(url), toolbar(name) } */
export function mount(ta, opts = {}) {
	let syncing = false;
	// In a shadow root, CodeMirror's style module uses constructable stylesheets (CSSOM), which the CSP allows; in the
	// document it would write <style> elements, which the CSP blocks. Our editor styles come in by <link>.
	const host = document.createElement('div'); host.className = 'cm-host';
	ta.after(host);
	const shadow = host.attachShadow({ mode: 'open' });
	const link = document.createElement('link'); link.rel = 'stylesheet'; link.href = new URL('./editor-cm.css', import.meta.url).href;
	shadow.appendChild(link);
	const mountPoint = document.createElement('div'); mountPoint.className = 'cm-mount'; shadow.appendChild(mountPoint);
	const pushToTextarea = (state, changed) => {
		syncing = true;
		try {
			if (changed) ta.value = state.doc.toString();
			const r = state.selection.main; ta.setSelectionRange(r.from, r.to);
			if (changed) ta.dispatchEvent(new Event('input'));
		} finally { syncing = false; }
	};
	const view = new EditorView({
		parent: mountPoint, root: shadow,
		state: EditorState.create({
			doc: ta.value,
			extensions: [
				CM.history(), CM.drawSelection(), CM.dropCursor(), CM.indentOnInput(), CM.bracketMatching(), CM.closeBrackets(), CM.highlightSelectionMatches(),
				CM.markdown({ base: CM.markdownLanguage, extensions: [CM.Strikethrough, CM.TaskList, CM.Table] }),
				CM.syntaxHighlighting(style), livePlugin, EditorView.lineWrapping,
				CM.autocompletion({ override: [wikiCompletion(opts.fetchJson)], activateOnTyping: true }),
				EditorView.contentAttributes.of({ 'aria-label': 'Markdown', spellcheck: 'true', autocapitalize: 'sentences' }),
				keymap.of([
					{ key: 'Mod-s', preventDefault: true, run: () => { opts.onSave?.(); return true; } },
					{ key: 'Mod-b', run: () => { opts.toolbar?.('b'); return true; } },
					{ key: 'Mod-i', run: () => { opts.toolbar?.('i'); return true; } },
					...CM.closeBracketsKeymap, ...CM.defaultKeymap, ...CM.searchKeymap, ...CM.historyKeymap, ...CM.completionKeymap, CM.indentWithTab,
				]),
				EditorView.updateListener.of((u) => { if (!syncing && (u.docChanged || u.selectionSet)) pushToTextarea(u.state, u.docChanged); }),
			],
		}),
	});
	// Changes made to the textarea by other code (toolbar, templates, properties, attachments): copy back as a minimal edit.
	const fromTextarea = () => {
		if (syncing) return;
		const cur = view.state.doc.toString(), next = ta.value;
		if (cur === next) { view.dispatch({ selection: { anchor: Math.min(ta.selectionStart, next.length), head: Math.min(ta.selectionEnd, next.length) } }); return; }
		let a = 0; while (a < cur.length && a < next.length && cur[a] === next[a]) a++;
		let b = 0; while (b < cur.length - a && b < next.length - a && cur[cur.length - 1 - b] === next[next.length - 1 - b]) b++;
		syncing = true;
		try { view.dispatch({ changes: { from: a, to: cur.length - b, insert: next.slice(a, next.length - b) }, selection: { anchor: Math.min(ta.selectionStart, next.length), head: Math.min(ta.selectionEnd, next.length) }, scrollIntoView: true }); } finally { syncing = false; }
	};
	ta.addEventListener('input', fromTextarea);
	ta.classList.add('cm-source-hidden');
	ta.focus = () => view.focus();
	return { view, destroy: () => { ta.removeEventListener('input', fromTextarea); view.destroy(); host.remove(); ta.classList.remove('cm-source-hidden'); } };
}
