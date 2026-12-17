---
title: House reader sample
purpose: manual check of everything the reader renders
---

# Sample

Open this file in house to check by hand that the reader renders every Markdown
feature it supports. Each section says what to look for. The two lines above this
heading are frontmatter: they should show as `title:` and `purpose:` fields above the
document, not as Markdown.

Tests read this file too. `test/io.test.ts` checks it contains the `# Sample`
heading and the marker FIXTURE_MARKER_OK, and `test/pty/markdown-links.test.ts`
checks the links in the Links section. Change those and you change the tests. Keep
Links as the first section: the PTY test reads only the rows on its screen.

## Links

On a terminal that house detects as supporting hyperlinks, such as Ghostty, each link
shows only its text, underlined. Cmd-click it (Ctrl-click on Linux) and your browser
should open the example.com address named on the line before it. On other terminals,
each link shows its text followed by the address in brackets.

Inline link: should open example.com/inline.

Inline [inline text](https://example.com/inline) here.

Reference-style link, with its address defined at the bottom of this file: should open
example.com/reference.

Reference [ref text][ref1] here.

Collapsed reference link, `[text][]`: should open example.com/collapsed.

Collapsed [collapsed ref][] here.

Shortcut reference link, `[text]`: should open example.com/shortcut.

Shortcut [shortcut ref] here.

Autolink in angle brackets: should open example.com/auto.

Autolink <https://example.com/auto> here.

Bare address, with no brackets: should open example.com/bare.

Bare https://example.com/bare here.

Link in a heading: should open example.com/heading.

### Title [heading link][heading]

Link in a list item: should open example.com/list.

- item with [list link][list]

Link in a table cell: should open example.com/table.

| Kind  | Link                 |
| ----- | -------------------- |
| table | [table link][table]  |

Link in a blockquote: should open example.com/quote.

> quoted [quote link][quote]

The heading, list, table and quote links above are reference links too. Their definitions
follow; the reader hides definition lines, so nothing shows below this paragraph.

[ref1]: https://example.com/reference
[collapsed ref]: https://example.com/collapsed
[shortcut ref]: https://example.com/shortcut
[heading]: https://example.com/heading
[list]: https://example.com/list
[table]: https://example.com/table
[quote]: https://example.com/quote

## Headings

Look for: six headings below, from level 1 to level 6, in the heading colour and
with no `#` characters showing. Level 1 is also underlined, like `Sample` above.

# Heading level 1

## Heading level 2

### Heading level 3

#### Heading level 4

##### Heading level 5

###### Heading level 6

## Emphasis and inline code

Look for: each word styled as it says, with no `*`, `_` or `~` characters showing.
Strikethrough shows as dim text, because the terminal style has no strike attribute.

Plain, **bold**, _italic_, **_bold italic_**, ~~strikethrough~~, and `inline code`.

## Lists

Look for: bullets, numbers, and indented sub-items. Task items show their box as
text, `[ ]` or `[x]`, not as a drawn checkbox.

- First bullet
- Second bullet
  - Nested bullet
    - Nested again
- Third bullet

1. First step
2. Second step
   1. Nested step
3. Third step

- [ ] An open task
- [x] A done task

## Blockquotes

Look for: quoted text in the quote colour and italic, with a bar on the left. The
nested quote shows its inner `>` as text.

> A blockquote with **bold** text.
>
> > A nested blockquote.

## Code blocks

Look for: the TypeScript block with syntax colours; the block with no language as
plain text. Both have a code background, visible once the reader has focus.

```ts
const greeting: string = "hello, house"
console.log(greeting)
```

```
plain text, no language given
```

## Tables

Look for: a table with borders and a header row. Every column is left-aligned,
even though the Markdown asks for centre and right alignment.

| Left | Centre | Right |
| :--- | :----: | ----: |
| one  |  two   | three |
| four |  five  |   six |

## Horizontal rule

Look for: a horizontal line between the two sentences below.

Above the rule.

---

Below the rule.

## Images

Look for: the image's alt text, `house logo`, instead of a picture. The alt text
is a link to the image: Cmd-click should open example.com/logo.png.

![house logo](https://example.com/logo.png)
