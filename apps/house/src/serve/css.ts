/** Neutral GitHub-like CSS for the local browser preview shell. */
export const css = `
:root {
	color-scheme: light dark;
	--bg: #ffffff;
	--fg: #1f2328;
	--muted: #59636e;
	--border: #d1d9e0;
	--code-bg: #f6f8fa;
	--accent: #0969da;
	--blockquote: #59636e;
	--blockquote-border: #d1d9e0;
}
@media (prefers-color-scheme: dark) {
	:root {
		--bg: #0d1117;
		--fg: #e6edf3;
		--muted: #9198a1;
		--border: #30363d;
		--code-bg: #151b23;
		--accent: #4493f8;
		--blockquote: #9198a1;
		--blockquote-border: #30363d;
	}
}
* { box-sizing: border-box; }
html, body {
	margin: 0;
	padding: 0;
	background: var(--bg);
	color: var(--fg);
}
body {
	font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans",
		Helvetica, Arial, sans-serif, "Apple Color Emoji", "Segoe UI Emoji";
	font-size: 16px;
	line-height: 1.6;
}
main {
	max-width: 860px;
	margin: 0 auto;
	padding: 2.5rem 1.5rem 6rem;
}
.preview-contents {
	margin: 0 0 2rem;
	padding: .75rem 1rem;
	border: 1px solid var(--border);
	border-radius: 6px;
}
.preview-contents > summary { cursor: pointer; font-weight: 600; }
.preview-contents nav { margin-top: .75rem; }
.preview-contents ol { margin: .25rem 0; }
.preview-contents li { overflow-wrap: anywhere; }
.markdown-html { overflow-wrap: break-word; }
.preview-sidebar { display: none; }
.preview-sidebar-title {
	margin: 0 0 .5rem;
	font-size: .75rem;
	font-weight: 600;
	letter-spacing: .04em;
	text-transform: uppercase;
	color: var(--muted);
}
.preview-sidebar ol { list-style: none; margin: 0; padding: 0; }
.preview-sidebar ol ol { padding-left: .9rem; }
.preview-sidebar li { margin: 0; overflow-wrap: anywhere; }
.preview-sidebar a {
	display: block;
	padding: .2rem 0 .2rem .75rem;
	border-left: 2px solid var(--border);
	color: var(--muted);
	line-height: 1.4;
}
.preview-sidebar a:hover { color: var(--accent); border-left-color: var(--accent); text-decoration: none; }
@media (min-width: 1100px) {
	main.has-contents {
		display: grid;
		grid-template-columns: minmax(0, 1fr) clamp(15rem, 100vw - 860px - 3rem, 24rem);
		grid-template-areas: "article sidebar";
		column-gap: 3rem;
		max-width: calc(860px + 3rem + 24rem);
	}
	main.has-contents > .markdown-html { grid-area: article; }
	main.has-contents > .preview-contents { display: none; }
	.preview-sidebar {
		display: block;
		grid-area: sidebar;
		align-self: start;
		position: sticky;
		top: 1.5rem;
		max-height: calc(100vh - 3rem);
		overflow-y: auto;
		overscroll-behavior: contain;
		font-size: .875rem;
	}
}

:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
h1, h2, h3, h4, h5, h6 {
	margin-top: 1.75em;
	margin-bottom: 0.6em;
	font-weight: 600;
	line-height: 1.25;
}
h1 { font-size: 2em; padding-bottom: .3em; border-bottom: 1px solid var(--border); }
h2 { font-size: 1.5em; padding-bottom: .3em; border-bottom: 1px solid var(--border); }
h3 { font-size: 1.25em; }
h4 { font-size: 1em; }
h5 { font-size: .9em; }
h6 { font-size: .85em; color: var(--muted); }
p, ul, ol, blockquote, pre, table { margin: 0 0 1em; }
a { color: var(--accent); text-decoration: none; }
a:hover { text-decoration: underline; }
ul, ol { padding-left: 2em; }
li + li { margin-top: .25em; }
blockquote {
	margin: 0 0 1em;
	padding: 0 1em;
	color: var(--blockquote);
	border-left: .25em solid var(--blockquote-border);
}
code {
	font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas,
		"Liberation Mono", monospace;
	font-size: 85%;
	padding: .2em .4em;
	background: var(--code-bg);
	border-radius: 6px;
}
pre {
	background: var(--code-bg);
	border: 1px solid var(--border);
	padding: 1em;
	border-radius: 6px;
	overflow: auto;
	font-size: 85%;
	line-height: 1.45;
}
pre code {
	padding: 0;
	background: transparent;
	border-radius: 0;
	font-size: 100%;
}
table {
	border-collapse: collapse;
	display: block;
	overflow: auto;
	width: max-content;
	max-width: 100%;
}
th, td { padding: .4em .8em; border: 1px solid var(--border); }
th { background: var(--code-bg); font-weight: 600; }
hr { height: 1px; border: 0; background: var(--border); margin: 1.5em 0; }
img, video { max-width: 100%; }
kbd {
	display: inline-block;
	padding: 3px 5px;
	font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace;
	font-size: 11px;
	line-height: 10px;
	color: var(--fg);
	vertical-align: middle;
	background: var(--code-bg);
	border: 1px solid var(--border);
	border-radius: 6px;
	box-shadow: inset 0 -1px 0 var(--border);
}
@media (max-width: 600px) {
	body { font-size: 15px; }
	main { padding: 1.25rem 1rem 4rem; }
	h1 { font-size: 1.75em; }
	h2 { font-size: 1.375em; }
	ul, ol { padding-left: 1.5em; }
	pre { padding: .75em; }
}
`.trim()
