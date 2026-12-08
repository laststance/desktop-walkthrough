# Handout rules and troubleshooting

Detailed contract for `dw handout`. `SKILL.md` carries the summary commands and code table; read this file before troubleshooting a failed export or embedding complex assets.

## Export flow and file safety

```bash
$DW handout                          # the running walkthrough's record, else the last one → <record>/handout.html
$DW handout <record> --out <path>    # another record (dw records lists them), another file
```

`dw handout` reads the record's pages, checks them, renders them in a concealed WebKit view, re-opens the finished file under its own CSP to confirm it works, and only then publishes it (seconds for a dozen pages; up to 10 minutes for many pictures). Run it as a background command and read its last line so a long export is never cut off by a tool call's time limit.

- A replaced Handout keeps its permissions, group, and ACL (a new one gets what any new file in its folder gets) and its Finder tags when they can be copied (a warning reports when they could not). Nobody else can read the file while it is written; if `dw` is stopped mid-export, the renderer stops too and writes nothing.
- On volumes without atomic renames (exFAT, some network shares), it writes only to a new path.
- On success it prints `handout: written <path> (N pages, M diagrams, K warnings)` (exit `0`) and appends a line to the record's `journal.md`.
- The output works offline in any browser: paging, `#N` links, table of contents, zoom, copying code, printing every page. Send `handout.html`; `handbook.md` is the raw Markdown of every page.
- A file that is not a Handout is never replaced at either path.

## Audience markers

A page can hold text for one audience only, between two lines that hold nothing but the marker at column 0:

```markdown
<!-- hud-only -->
右の画面で、いま開いたファイルを見てください。
<!-- /hud-only -->
<!-- handout-only -->
この手順は PhpStorm で行いました。
<!-- /handout-only -->
```

- The HUD omits `handout-only` blocks and the Handout omits `hud-only` ones; markers inside fenced code or inline code spans (`` `<!-- hud-only -->` ``) render as code.
- A mismatched marker or alternate spelling (`<!--hud-only-->`, uppercase, trailing text) stops `$DW explain` with its line number and changes nothing.
- A marker hidden from the line filter (indented inside a list item, or after a code fence ended inside a list) stops export with `HANDOUT_MARKER`.
- HUD-specific phrasing (「解説パネル」「読んだ ▼」) outside `hud-only` or inside `handout-only` emits a warning with its line number (does not stop export): move it into `hud-only` or reword, then re-export.
- A page whose only heading is `hud-only` is titled 「解説 N」 in the Handout.

## What a Handout carries

- **Images**: `![…](…)`, `<img>`, and inline SVG `<image>` are embedded from local files relative to the record's `pages/`, absolute paths, or local `file://` URLs. Limits: up to 20 MB each and 100 MB total; bytes must sniff as PNG, JPEG, GIF, WebP, AVIF, or SVG regardless of extension and decode cleanly in the finished file. `srcset` attributes are dropped.
- **Disallowed assets**: videos, audio, CSS `url(…)` / `image-set(…)` / `@import`, inline SVG `<use>` or external/data `<feImage>` stop export with `HANDOUT_IMAGE`.
- **Links & styles**: links to local files on this Mac emit a warning (colleagues cannot open them). Page `<style>` blocks are stripped so no page restyles another; inline `style` attributes stay.
- **Secret scan**: checks raw pages, titles, section names, images (SVG text raw & decoded, embedded SVG images, PNG/JPEG/GIF/WebP/font metadata including decoded XMP and inflated compressed text), and rendered HTML (entities like `&amp;`; `<template>` is stripped). Findings report `page N:LINE` and shape name, never file name or secret value. Image pixels (e.g. a token visible in a screenshot) are not OCR'd; review every screenshot before sharing.

## Error code recovery details

- `HANDOUT_EMPTY`: show pages with `$DW explain` while recording, or pass another record name from `$DW records`.
- `HANDOUT_RECORD`: re-run once no page is being written; check permissions; ensure one plain file per page number under `pages/`; remove symlinks/pipes/folders/line-break filenames or leftover hidden `.NN.aside.*` / `.N.clearing.*` files.
- `HANDOUT_MARKER`: fix markers in `pages/NN-*.md` at column 0 on their own lines; if that exported record is currently running, refresh its HUD copy with `$DW explain <file> --page N --record <record-name>`.
- `HANDOUT_VENDOR`: run `$DW doctor` and verify network access so `dw` can fetch pinned vendor libraries.
- `HANDOUT_SECRET`: remove the literal value from the page/metadata (reference `op://…` instead, or re-save image without metadata) and re-export.
- `HANDOUT_DIAGRAM` / `HANDOUT_OVERFLOW`: fix the Mermaid diagram at the reported line or remove inline styles changing diagram text size; run `$DW doctor` if every diagram fails.
- `HANDOUT_IMAGE`: point at a valid local PNG/JPG/GIF/WebP/AVIF/SVG under 20 MB (100 MB total); replace video/audio/CSS `url()` with static images; inline SVG `<use>`/`<feImage>`.
- `HANDOUT_TEMPLATE` / `HANDOUT_VERIFY`: skill bug — report with the full message; nothing was published.
- `HANDOUT_RENDERER`: inspect the log path printed, run `$DW doctor`, and test hanging pages with `$DW explain`.
- `HANDOUT_OUT_EXISTS`: choose a different `--out` regular file path (never a directory, symlink, pipe, or non-Handout file).
