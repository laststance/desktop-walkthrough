# desktop-walkthrough

A personal Claude Code and Antigravity (Gemini) dual-harness skill and plugin (macOS): the agent operates real apps the way a person would while an on-screen HUD says what it is doing, so you can learn by watching.

## Where things are

| Path | What it is |
| --- | --- |
| `SKILL.md`, `skills/desktop-walkthrough/SKILL.md` | The operating manual both Claude Code and Antigravity follow (symlinked under `skills/` for plugin discovery and kept <= 24,000 bytes for Antigravity): what each HUD surface is for, the steps, how to explain, wait and ask, the rules for acting |
| `.claude-plugin/plugin.json`, `hooks/` | Claude Code plugin manifest and in-process session bridge (`hooks/register.ts`, `hooks/mirror.ts`, `hooks/secrets.ts`, `*.test.ts`) |
| `.antigravity-plugin/plugin.json`, `hooks.json`, `scripts/agy-hook`, `packages/agy-bridge` | Antigravity plugin manifest, lifecycle hooks (`SessionStart`, `PreInvocation`, `PreToolUse`, `PostToolUse`, `PostInvocation`, `Stop`), fast-path bash wrapper, and committed Node ESM bridge (`packages/agy-bridge/dist/bridge.mjs`) sharing `hooks/secrets.ts` and `@dw/protocol` |
| `packages/protocol` | The shape of what the bridge, the HUD and the mirror's page say to each other (zod schemas, types, sample data) |
| `packages/mirror` | The mirror's page: the conversation redrawn the way Claude Code's terminal draws it (React, built into the one file `dist/index.html`, which is committed and which the HUD loads). `gallery.html` shows every row and state from sample data |
| `packages/handout` | `dw handout`'s contract (input, messages, codes), its builder (secret scan, render checks, images, sanitizing, assembly, verification) and the Handout's controller, built into the committed `dist/` (`builder.html`, `controller.js`, `purify.js`) |
| `packages/codepreview` | The tests of the scripts two HUD pages carry inline, read from between their markers (vitest, no build, nothing shipped): how the code preview's page (`explainer/code.html`) splits highlighted code into rows, opens on the linked rows, draws inline debugger values, copies without row numbers or values and scrolls while a selection is dragged toward an edge, and how an explainer page tells the HUD which code link is under the pointer and attaches `values` blocks |
| `handout/main.swift` | The Handout renderer: web views in a window nobody sees, the builder's requests, time limits, publishing without replacing a file that is not a Handout. `dw handout` builds it on first use |
| `fixtures/hud-golden/`, `scripts/hud-golden`, `scripts/handout-check` | A synthetic Record and the HUD's pages as built before the Handout work; the renderer-level checks of `dw handout` and the HUD regression check that `scripts/check` runs in a logged-in macOS session |
| `fixtures/code-links/links.tsv` | One list of links with what each is (a code link with its repository, ref, path and lines, or not one), which `dw`, the HUD and the explainer's page each read in their own language: the checks of all three run over it, so the three agree |
| `scripts/dw-check` | dw's plumbing case by case (narration, `dw front`, records, resume, audience markers, what `dw handout` checks before rendering, the code `dw explain` reads for a page's links), with agent-desktop, the HUD, the renderer, `git` and `gh` replaced by stand-ins, and the four check scripts from outside (a mistyped option, `-h`, a build or a test that fails, the acting check's and the preview check's program on a folder that is not its own); `scripts/check` runs it on macOS |
| `docs/claude-code-tui/` | How Claude Code 2.1.330 draws its terminal UI, in this project's own words: the reference the mirror's page follows |
| `GLOSSARY.md`, `docs/adr/` | The project's words, and the decisions that would surprise a reader without their reasons |
| `package.json`, `pnpm-workspace.yaml`, `turbo.json` | The pnpm workspace and its tasks (`pnpm check`): `packages/*`, `hooks` and `hud` are its packages |
| `scripts/dw` | Helper CLI: HUD lifecycle, narration, focus checks, non-blocking Terminal commands |
| `scripts/check` | Static checks: bash 3.2 syntax and pitfalls, shellcheck, Swift typecheck, the HUD's unit tests (`scripts/hud-unit`), plugin validate, hooks tests and types, and the workspace's lint, types, tests and build when its dependencies are installed. With `--screen` it also runs `scripts/hud-acting-check` and `scripts/hud-preview-check` |
| `hud/HUD.swift` | The HUD class (stored views, launch, settings, stop, lifecycle) and the state-file paths shared with `dw` and the hooks; Default Layout applied, and the area every other surface keeps to (`usableFrame`) |
| `hud/LayoutRules.swift` | The rules of the settings card's `Layout` menu as plain functions: where the Status bar goes in Default Layout, how another surface keeps clear of it, how high the bar's controls are |
| `hud/Bar.swift`, `hud/Mirror.swift`, `hud/AskPrompt.swift`, `hud/Explainer.swift`, `hud/Note.swift` | One surface each: status bar (with the session state at its end), conversation mirror, prompt card with answers and feedback buttons, explainer panel (long-form pages in a web view), note popup beside what it explains |
| `hud/MirrorPage.swift` | The web view that hosts the mirror's page: it hands the page what the bridge wrote and takes what the user did in it (a prompt, Esc, focus) |
| `hud/Border.swift`, `hud/BorderGlow.swift`, `hud/Pending.swift` | The glowing blue border around the screen while the walkthrough acts (a click-through window per screen; its shape, line width, colour and fade as plain functions); the delivery progress of a press (on its way, taken, reacted) |
| `hud/ActingLabel.swift`, `hud/ActingRules.swift` | The acting label: `Claude using Mac` with dots and a band of light on a dark plate beside the stop button while the walkthrough acts; the rules of what shows and what is said while it acts, and the widths at the end of the bar, as plain functions |
| `hud-tests/`, `scripts/hud-unit`, `scripts/hud-acting-check` | The checks of the acting UI: unit tests of the plain functions and the label drawn off screen (`scripts/hud-unit`, no screen needed; it runs the code preview's rules too), and the real HUD made to act on a scratch state folder, read from inside its own process (`scripts/hud-acting-check`) |
| `hud/CodePreview.swift`, `hud/CodePreviewRules.swift`, `hud/PopupFrame.swift`, `explainer/code.html` | The code preview: the panel that shows the code a link of an explainer page points at while the pointer rests on the link, and the previews of one HUD (one that follows the pointer, four pinned at most); its rules as plain functions (which link is a code link, when a preview shows and goes, which rows it opens on, how large it is and where it sits, with the tooltip-style placement the note popup shares, what a selection drag held in it changes, and what the button in its header copies and says); the page that draws one file with highlight.js, row numbers and the linked rows marked, and scrolls while a selection is dragged toward an edge. The code itself is read by `dw explain` into `<state>/explain/code/` |
| `hud-tests/preview/`, `scripts/hud-preview-check`, `fixtures/code-preview/` | The check of the code preview on the real HUD: two fixture pages and the code their links point at on a scratch state folder, the pointer and the clock held by the check, read from inside the HUD's own process. `scripts/check --screen` runs it |
| `hud-tests/preview-pointer/`, `scripts/hud-preview-pointer-check` | Opt-in real-pointer (`CGEvent`) check of the code preview over an inert fullscreen backdrop (refuses while a live walkthrough HUD runs, restores clipboard and pointer, not run by `scripts/check --screen`) |
| `hud/KeyCast.swift` | The key display: the keys the walkthrough sends (`dw press`, `dw keycast`), drawn large at the bottom-left corner of the screen the way a screencast shows keystrokes |
| `explainer/page.html`, `explainer/note.html` | Templates of an explainer page and of a note: `dw explain` / `dw note` fill in the Markdown, the page renders it with marked, highlight.js and mermaid (fetched once into the state folder, pinned by digest). The page draws the reading marks (a check per block, the frame on the block being read) and tells the HUD which code link is under the pointer, the note its 理解した button |
| `hud/Reading.swift`, `hud/Sound.swift`, `hud/Effects.swift`, `explainer/effects.html` | Reading feedback: what was read (kept in `progress.json`, with a copy in the record), the achievements, the sounds that answer a mark, and the see-through layer that draws the banner of a cleared page and an achievement under the bar |
| `sounds/synth.py` | The sound effects as source: `dw` renders them to WAV files in the state folder before it starts the HUD (no audio files in the repository) |
| `hud/Settings.swift`, `hud/SettingsCard.swift`, `hud/Controls.swift`, `hud/Appearance.swift` | The options registry, the settings card, shared controls and the hot keys (stop, Command-C over a page, hiding the HUD with keys the user records), and the look every surface shares (appearance, colours, materials, accessibility display settings). Compiled on first `dw start` |
| `references/records.md` | What a recorded walkthrough holds, and how to resume or repeat one |
| `references/developing.md` | How to change the HUD, the bridge or `dw` and try the change on a scratch HUD |
| `references/pitfalls.md` | Failures seen in real runs and the rules they produced |
| `references/this-mac.md` | Facts about the one machine this skill runs on: PhpStorm keymap, screen, shell, projects |
| `references/antigravity.md`, `references/handout.md`, `references/explainer-markup.md` | Antigravity dual-harness setup, hook/Reactive Wakeup architecture, and limitations; full `dw handout` contract details and explainer markup reference |

Runtime state (built HUD, preferences, logs) lives in `~/.local/state/desktop-walkthrough/`, not in this folder, so the folder is plain source and safe to commit. Recorded walkthroughs (pages, journal, handbook) live in `~/.config/desktop-walkthrough/walkthroughs/`, which the dotfiles repository ignores.

## Install or refresh

While the skill is being developed, the install is a link to `~/repository/desktop-walkthrough/`: the folder Claude Code runs and its backup are one folder, so edits are live. Run `scripts/check` after every change.

```sh
rm -rf ~/.agents/skills/desktop-walkthrough   # the copied install, once nothing in it is newer than the repository
ln -s ~/repository/desktop-walkthrough ~/.agents/skills/desktop-walkthrough
```

`npx skills add ~/repository/desktop-walkthrough --skill desktop-walkthrough -g -y` (or `npx skills update`) replaces the link with a copy again. After a change to `hooks/` or `.claude-plugin/`, run `/reload-plugins` in Claude Code (or start a new session). `claude plugin list` shows it as `desktop-walkthrough@skills-dir`.

For Antigravity (Gemini), install or link this folder as a plugin (validates with `agy plugin validate .`) and enable it in **Plugins Manager**. `hooks.json` invokes `scripts/agy-hook` -> committed `packages/agy-bridge/dist/bridge.mjs` (requires Node 22+ on PATH; zero `node_modules` needed at runtime). See [`references/antigravity.md`](references/antigravity.md) for Reactive Wakeup (`dw watch-inbox`), Mirror sync via `transcript_full.jsonl`, and differences from Claude Code.

## The mirror

The mirror shows the session's conversation the way Claude Code's own terminal shows it: the same rows, glyphs, colours and wording, the spinner line with its time and token count, the input box and the hint line under it. It is a redrawing, not a copy of the screen: the bridge watches what the terminal draws and writes it down as rows, and the page draws those rows (`docs/adr/0001-the-mirror-redraws-the-conversation.md`). So it works in any terminal, and it has a real input box (input methods and dictation work in it).

What it cannot show, because Claude Code does not tell a plugin: your own status line, the list of agents under the footer, the row a compaction leaves, and thinking-token estimates while the model thinks (the token count catches up when the response ends). Rows drawn before the bridge loaded appear only if the terminal draws them again.

Until the bridge of a session has written its first transcript (a session that loaded the plugin before this version, until `/reload-plugins`), the mirror shows its earlier plain feed.

## Default Layout

The settings card (the slider icon on the bar) opens on `Layout`: its row `Layout を適用` lists `Default Layout`, which puts the Status bar directly under the macOS menu bar, across the whole screen and about as high as the menu bar, where it reads like a second menu bar. The Explainer, the Mirror and a prompt card you placed move out from under it, and every other surface (a code preview, a note, the settings card) keeps to the area under it. The button reads `Default Layout` while the bar is there and `選択…` once you drag or resize it away; choose it again to bring the bar back. `位置と幅 → リセット` puts the bar there too and moves the other surfaces out from under it as choosing it does, and a HUD with no saved place starts there, as does one whose saved bar lies on no connected screen (the layout chosen on a taller display that is gone): its saved frame is kept for when that display is back. `dw stage` and `dw layout` then start the app windows under the bar while it is in Default Layout on the primary display (the one with the menu bar); with the bar on another display they place windows as before.

The first launch of a HUD with layouts applies Default Layout once by itself and says so on the bar. Before it does, it copies the frames you had (`hud-position`, `hud-width`, `hud-height`, `explain-frame`, `mirror-frame`, `ask-position`, those that existed) into `~/.local/state/desktop-walkthrough/layout-before/`: the frames from before the first try, which no later launch writes again. To put them back, quit the HUD (its settings → HUD → 終了, or `scripts/dw end`); then, while no HUD runs, run this line and start the next walkthrough. It does nothing unless `layout-before/` holds a whole set (its mark `.kept`); then it copies the kept files back first (stopping if any copy fails, before removing anything), removes any of the six frame files that did not exist before, and removes `hud-layout`. It runs as it is in sh, bash, zsh and fish:

```sh
cd ~/.local/state/desktop-walkthrough && test -e layout-before/.kept && sh -c 'for f in hud-position hud-width hud-height explain-frame mirror-frame ask-position; do [ -e "layout-before/$f" ] && { cp -p "layout-before/$f" "$f" || exit 1; }; done; for f in hud-position hud-width hud-height explain-frame mirror-frame ask-position; do [ -e "layout-before/$f" ] || rm -f "$f"; done; rm -f hud-layout'
```

A surface whose frame you did not have before then starts at its own first place. The bar starts where you had dragged it; a bar you never moved starts at the top, under the menu bar: in Default Layout, or at the size you had given it. The layout is not applied again by itself: choose it in the settings when you want it. (`scripts/hud-acting-check` runs this line as it is written here.)

## Acting cues & HUD settings

While the agent operates the Mac, a glowing blue screen border and the `<Agent> using Mac` plate (`Claude` or `Antigravity`) show beside the stop button. The full plate is left out when the bar is narrower than ~734 pt (keeping at least 200 pt for the status line), when the plate would sit under a display notch, or while you are typing in the Mirror; while acting without the full plate (and not typing), a compact blue mark sits beside the stop button so ownership stays visible even when the border is off. VoiceOver announces two handoff lines as control changes hands: `<Agent> が Mac を操作します` when the agent takes the Mac, and `<Agent> の操作が終わりました` when it gives the Mac back.

All HUD options are stored in `~/.local/state/desktop-walkthrough/settings.json` (slider values edited by hand outside their range are clamped on load):

| Setting | Default / Range | What it controls |
| --- | --- | --- |
| `layout.name` | `Default Layout` | Apply a saved layout preset (`Layout を適用`) |
| `explain.visible` | on | Show or hide the Explainer panel |
| `explain.floating` | off | Keep the Explainer panel above other windows |
| `explain.zoom` | `100%` (`60%`–`250%`, step `10%`) | Explainer text size |
| `explain.codePreview` | on | Show code previews on code-link hover |
| `explain.reset` | action | Reset Explainer position and size |
| `reading.marks` | on | Show reading checkmarks and current-block outline |
| `reading.dim` | on | Dim unread blocks ahead |
| `feedback.effects` | on | Show page-clear banners and achievements |
| `feedback.sound` | on | Play reading feedback sounds |
| `feedback.volume` | `70%` (`0%`–`100%`, step `5%`) | Reading feedback sound volume |
| `mirror.visible` | on | Show or hide the Mirror panel |
| `mirror.fold` | on | Fold long command rows in the Mirror |
| `mirror.zoom` | `100%` (`60%`–`250%`, step `10%`) | Mirror text size |
| `mirror.opacity` | `95%` (`30%`–`100%`, step `5%`) | Mirror background opacity |
| `mirror.reset` | action | Reset Mirror position and size |
| `bar.flash` | on | Flash the bar when status changes |
| `bar.opacity` | `42%` (`20%`–`100%`, step `5%`) | Status bar background opacity |
| `bar.shimmer` | on | Animate the acting/preparing label's light band and dots (disabled and stopped while macOS Reduce Motion is on) |
| `border.performing` | on | Show the glowing blue border around every display while acting |
| `border.width` | `2 pt` (`0.5`–`8 pt`, step `0.5 pt`) | Border line thickness (clamped on load and capped at `8 pt` when drawn so the stretched screen middle stays clear) |
| `bar.reset` | action | Reset Status bar position and width to Default Layout |
| `ask.sound` | on | Play a sound when a prompt card appears |
| `ask.reset` | action | Reset Prompt card position |
| `stop.hotkey` | on | Global stop shortcut (`⌃⌥⌘.`) |
| `keycast.show` | on | Show sent keystrokes at the bottom-left corner |
| `hud.toggleKey` | Right `⌘+⌥` | Shortcut to hide and restore all HUD surfaces |
| `hud.quit` | action | Quit the HUD |

## Requirements

- [agent-desktop](https://github.com/vercel-labs/agent-desktop) with Accessibility permission, `jq`, and Xcode Command Line Tools (`swiftc`, and `python3` for the sound effects: without it the HUD is silent). `scripts/dw doctor` checks them.
- Optional for Code previews on GitHub links: `git` (reads matching local clones without fetching) and `gh` (GitHub CLI, fallback for repositories/commits without a local clone). `DW_CODE_WAIT` (default 10 s, max 300 s) bounds each `gh` call and `DW_CODE_BUDGET` (default 20 s) bounds total code-read time per command (`dw explain`, `dw explain --rebuild`, `dw resume`). Cached files live in `<state>/explain/code/` (mode `0700`/`0600`), skip reading when `explain.codePreview` is off, and are removed by `dw explain --clear`, `dw explain --clear-code`, `dw start`, and `dw end`.
- Terminal.app for the `dw term` commands.
- To run `scripts/hud-acting-check`, `scripts/hud-preview-check --captures`, `scripts/hud-preview-pointer-check --captures` or `scripts/check --screen` with their captures: Screen Recording allowed for the terminal they run in (System Settings, Privacy & Security, Screen & System Audio Recording). Without it the acting check's captures are reported as not checked (the preview checks' pictures are for the eye: no assertion reads them); everything else in those checks runs. `scripts/hud-preview-pointer-check` also needs Accessibility allowed for the terminal (System Settings, Privacy & Security, Accessibility) and is run opt-in with hands off or in a VM.
- To change the mirror's page or the protocol: Node 24 and pnpm (`pnpm install`, then `pnpm check`). Using the skill needs neither: the built page is in the repository.

## Use

Ask Claude Code or Antigravity to demonstrate something ("このチュートリアルを実演して"), or invoke `/desktop-walkthrough`. Stop the agent with the red button on the bar or Control-Option-Command-S, and summon the conversation mirror with its message box focused via Control-Option-Command-M (configurable in settings). Hide the whole HUD and bring it back by pressing right Command and right Option together and letting go (click the shortcut in the settings to record other keys: a key with modifiers, or modifier keys by themselves, one or several). Close the HUD from its settings (the slider icon on the bar), with `scripts/dw end`, or by ending the session.
