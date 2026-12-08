# Explainer markup, hover links, and images

Detailed formatting rules for `dw explain` pages (referenced from `SKILL.md`).

## Tying diagrams to the real screen and code

Under each diagram show, as far as it exists:
- **Real screen**: a screenshot with the same parts outlined and labelled (for a sequence, the recorded run: its log or requests, with lines numbered like the arrows).
- **Real code**: a table with a GitHub permalink at a full commit SHA for every box and every arrow. Hovering the link shows a code preview. `$DW explain` lists links without a preview (`explainer: page 12: 2 of 9 code links show no preview`, each with its reason) and links pointing past the end of their file — fix them before the page is read.
- **Matching numbers and colours**: use the same numbers and colours in the diagram, on the screenshot, and in the table. A part on the screenshot that is not in the diagram stays plain grey without a number.

## Hover-link syntax

Pointing at text highlights what it names in the diagram and dims the rest:
- Automatic ties: a mark (`①`, `Ⓐ`) starting a node's or participant's label, `[n]` as inline code for an `autonumber` arrow, numbers in a table column headed `図の矢印` or `図の番号`, and a recorded log as a ` ```record ` block (`# title {red}`, `## small line`, then `[2] onSubmit：⑤ … {green}`).
- Manual ties: `<span data-part="⑤" data-step="2">…</span>` or `{blue step=4}` at the end of a log line.
- Opt-out: `data-nolink` on an element keeps out text that only looks like a mark.

## Images

Prepare screenshots and verify links before showing a page (delegate to subagents while the user reads when slow).
- Store each picture in the record's `images/`, copy it to `<state>/explain/images/`, and embed with `<img src="../images/<file>" alt="…" width="860">` (the HUD reads pictures only under `<state>/explain/`, and the same relative path works in Handout).
- Give any replaced picture a new file name and verify rendering on the HUD.

## Debugger-style inline values (` ```values `)

Show concrete variable values inline at the end of code rows (like a debugger) without pasting a copy of the code block.

### 1. For the code block immediately above

```values
source: run
3: cart = { items: 3, subtotal: 4200 }
5: coupon = "WELCOME10" → -420
7: total = 3780
```

- Every line is `<1-based row>: <value text>` (blank lines are ignored; all other non-header lines are reported as errors).
- `source:` is required: `run` (`値：実行時の値`), `test` (`値：テストの値`), or `example` (`値：例の値`). Omitting `source:` reports an error and falls back to `値：例の値`.
- Row numbers are 1-based within the preceding fenced code block. Multiple entries for the same row combine with two spaces (`  `).
- Copy buttons and text selection strip the inline `.val` chips and hidden `値：` prefixes so copied code stays clean.

### 2. For a code link (`@` header)

```values
@ https://github.com/owner/repo/blob/<commit-or-ref>/src/cart/checkout.ts
source: run
14: cart = { items: 3, subtotal: 4200 }
18: total = 3780
```

- The `@` header names the full GitHub blob URL without its `#L…` fragment. It attaches to every code link on the page whose base URL (before `#`) matches that address.
- Row numbers are 1-based file line numbers. When the reader hovers or pins that link, the Code preview renders those values inline at the end of the matching rows and prints the source label (`値：実行時の値` / `値：テストの値` / `値：例の値`) in its header note.
- In a Handout (where hover previews do not exist), an `@` `values` block stays on the page as a compact inline value list linked to the file.

### Choosing values and avoiding secrets

- Prefer real values observed during the walkthrough (`source: run`) first, then values from the repo's tests/seeds/fixtures (`source: test`), and fall back to realistic domain-shaped values matching the type/schema (`source: example`) — never `foo`, `bar`, `123`, or `"test"`.
- Never put real credentials, tokens, passwords, or PII in a `values` block (`dw handout` secret scan checks `values` blocks and rendered attributes too). Keep each row short (80 characters inline, truncated to `79 + …`; up to 200 characters in `title`, truncated to `199 + …`) and focused on the key variables (at most 500 values per page).
- Missing `source:` lines, invalid `@` blob URLs, malformed rows, row 0, out-of-range code-block rows, orphan blocks (no code block above), and over-cap blocks are reported in `rendered.json` (`errors[]`) when `dw explain` shows the page — fix them before showing the page. A `dw explain <file> --page N` rewrite of a page that is not on screen reports nothing, so show that page to collect its problems.
