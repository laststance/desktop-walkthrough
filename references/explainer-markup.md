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
