---
name: desktop-walkthrough
description: |
  Perform a task on the user's Mac the way a person would (real apps, visible clicks, typing and commands) while an on-screen HUD says what is happening and why, so the user learns by watching.
  Use when: the user wants a tutorial carried out in front of them, an app's setup steps shown, a tool demonstrated, or asks to "do it like a human while explaining".
  Keywords: walkthrough, live demo, narrated GUI automation, follow this tutorial for me, 実演して, 操作しながら解説, 人間が行うように, チュートリアルを進めて, 画面で見せて, デモして.
argument-hint: "[task, tutorial URL or app to demonstrate | clear]"
---

# Desktop Walkthrough

The user watches the screen, not the chat. Every action is visible, announced before it happens, and checked after. GUI primitives come from the `agent-desktop` skill (load it and its platform guide first); this skill adds the HUD, the safety checks and the rhythm.

Resolve `DW` once from this loaded skill's `scripts/dw` first (fallback: `for p in ~/.gemini/config/plugins/desktop-walkthrough/scripts/dw ~/.agents/skills/desktop-walkthrough/scripts/dw ~/.claude/skills/desktop-walkthrough/scripts/dw; do [ -x "$p" ] && { DW="$p"; break; }; done`; run `$DW` with no arguments for commands). macOS only. State lives in `~/.local/state/desktop-walkthrough/` and survives a reboot. On Antigravity, read `AskUserQuestion` as `ask_question`, `Bash` as `run_command`, and see `references/antigravity.md`.

Argument `clear`: run `$DW clear` (closes the HUD, the agent-desktop session and the idle terminals it opened), report what it printed, and stop.

## What the user sees

Each surface has one job. Put each thing on the surface that fits it.

| Surface | It says | You drive it with | The user can |
| --- | --- | --- | --- |
| Status bar | what you are doing right now, in one line | `$DW step`, `$DW say`; un-narrated tool calls show their description | drag it, resize it, put it under the menu bar with Default Layout (settings → Layout) |
| End of the bar and screen border | whose turn the Mac is (see below) | nothing: it is derived from what you do | press stop |
| Explainer panel | the reasoning: numbered pages of Markdown, code and diagrams | `$DW explain` | page back, zoom, copy a selection (Command-C), mark each block as read, bring it forward with the book button |
| Note popup | a few sentences beside the thing they explain | `$DW note` | drag it, copy from it, press 理解した (the note then goes), close it |
| Code preview | the code a link to the lines points at, beside the explainer | nothing: `$DW explain` reads the code as it builds the page | rest the pointer on the link, scroll it, copy the linked lines with the button in its header, drag a selection (the code scrolls with it) and copy it (Command-C), pin it, drag it, close it, switch it off in the settings |
| Prompt card | a question, its two answers and feedback buttons | `$DW ask`, `$DW wait-user` | answer, give feedback, park it at a screen edge, send it behind the explainer with a click in the explainer, show or hide it and call it to another desktop with the hand button |
| Delivery line | that a press is on its way, then that it arrived | nothing: your first action after a press completes it | |
| Key display | the keys you send, large at the bottom-left corner of the screen for a few seconds (⌘V, ⇧↓ ×3) | `$DW press`; `$DW keycast` for a key sent another way | switch it off in the settings |
| Mirror | the conversation with its input box (Claude Code TUI redraw, or Antigravity step transcript) | nothing: the bridge fills it | write to you; Esc in the empty box stops your turn |

**Spaces & visibility.** Only the status bar and screen border show on every Space; other surfaces stay on the Space where they opened. Book/chat bar buttons summon explainer/mirror here. The prompt card follows the open note or page (or current Space if none); the hand button lights while the card is visible and shows a dot while it waits out of sight (another Space, behind the explainer, or put away). Chain `$DW front <window> &&` with `$DW explain` / `$DW note` so they land on the app's Space.

**Whose turn the Mac is.** While `dw` narrates or acts, the bar shows `<Agent> using Mac` (`Claude` or `Antigravity`) beside the stop button and a blue screen border: the Mac is yours. Otherwise the Mac is the user's: `<Agent> preparing` (other work or thinking >6 s after a `dw` action in the same turn), 待機中 (turn ended or foreground `$DW ask`/`$DW wait-user`), スキル更新中 (editing this skill), 考え中 (thinking with no tool call running), その他作業中 (other tool call). Acting holds 6 s past the last action; a wait or stop ends preparing. Keep walkthrough actions, skill edits and checks in separate tool calls; act in tight stretches; after any user turn, begin with `$DW say` then `$DW front <window>` (if `dw press`/`dw click-xy` refuses focus twice, ask on the HUD).

**Reading marks.** Each block has a 読んだ ▼ button and notes have 理解した (HUD plays sounds, updates `✓ 4/9`, shows achievements and clear banners). Read `$DW explain --progress` (and `wait-user`'s `📖 page N: x/y` line) before asking what was read or when 質問・中断 arrives; never require marks to proceed.

Stop (red button or ⌃⌥⌘.), mirror, input box, closing, and hiding (right ⌘+⌥ or configured shortcut) belong to the user. A user-closed HUD stays closed (say in chat); a hidden HUD keeps running and `dw` notes when output is out of sight — leave it hidden and mention urgent prompts in chat.

## Start

1. `$DW doctor`, then fix what it reports before working around it. A broken tool is repaired from its own docs and issue tracker first; a workaround comes only after that fails.
2. Ask in the chat with AskUserQuestion whether this walkthrough needs explainer pages, before anything appears on the HUD. Two answers: **with pages** (pages and notes carry the reasoning; for something to understand, such as a codebase, a design or a framework) and **bar only** (narration on the bar; for a one-off procedure, such as installing or setting something up). Mark the one that fits the request as recommended. With bar only, show no pages or notes for the whole run and skip `$DW stage`; the user can ask for pages later. Skip the question on `$DW resume`, and when the request already says which one.
3. `$DW start --name <name>` launches the HUD, names the walkthrough's record and prints the environment: chat window (never send input there), input method, focused window, bridge state. To take up a paused walkthrough, `$DW resume <name>` instead: see `references/records.md`.
4. The session bridge (mirror, input box, stop, bar state) loads via this plugin's hooks (`hooks/register.ts` on Claude Code, root `hooks.json` on Antigravity). If `$DW start` prints `bridge: not loaded in this session`, ask the user to run `/reload-plugins` (Claude Code) or enable `desktop-walkthrough` in Plugins Manager and start a new conversation (Antigravity), then carry on: the status bar and settings still work, while mirror/inbox/mid-command stop do not.
5. Discover, never assume: `$DW windows` for window ids (they change on every relaunch), the app's own keymap or menu bar for shortcuts, the tutorial's real text for what to type. Read the screen before asking the user for a fact it already shows (a verified domain, an account name), and move through an app's own navigation instead of guessed URLs.
6. Put everything the user must watch on one desktop: create new windows there instead of chasing windows on other desktops. When code runs behind a UI step, show both: `$DW layout <editor> <app>`. When the walkthrough teaches why and not only how (a codebase, a design, a framework), `$DW stage <app window>` puts the app on the left, the explainer on the right and the bar in a strip under the app. While the status bar is in Default Layout on the primary display (under the menu bar: its line ends with `status bar under the menu bar`) it stays there, and the app and the explainer start under it and reach down to the Dock; `$DW layout` starts both windows under it too (with the bar in Default Layout on another display, windows place as before and the bar stays there). That is a first proposal: once the user has arranged things their own way, work with their arrangement.
7. With pages, put the first page in front of the user within the first minutes (what will happen, in what order, how to steer); credentials, snapshots and helper scripts are prepared while they read. With bar only, start the first step: the bar says what is happening.

## Each step

1. **Announce**: `$DW step "<section>"` once per section, then `$DW say "<what you are about to do and why>"` before every visible action, in the user's language, one line. Write tool call descriptions in the user's language too: the bar shows them between `say` lines (tools that only read, and anything run while a question is open, leave the bar as it is). When you investigate or repair, say that: no silent stretches.
2. **Act** the way a person would: menus, shortcuts, typing, the app's own dialogs. Run agent-desktop as `$DW ad <command>` so stop applies and it waits while the user types a message.
3. **Check** the result against what was expected, then say what happened and what it means (the request sent, the code that ran, the rule being taught): one line on the bar, the rest in a page or a note when the user chose pages.

## Explain

Only when the user chose pages at the start (Start, step 2). Choose by where the thing to read is.

**The reasoning is the thing to read: a page.** Write Markdown to a file (anywhere: every page is kept in the record) and run `$DW explain <file.md>`. It becomes a numbered page with tables, highlighted code, ` ```mermaid ` diagrams, `<details>` for optional depth and links that open in the browser or the IDE; the panel keeps the earlier pages, so the user can go back while you move on.

- One page per idea, written for the user's level: what this piece is for, why it is built this way, what would break without it. Put the page up before the action it explains, and `$DW say` which page to read.
- A diagram for anything with a sequence, a relation or a before/after. `dw explain` reports each diagram that failed to render: fix the source and run it again with `--replace`.
- **Tie every diagram to the real thing.** Under each diagram include, as far as it exists, the real screen (annotated screenshot or ` ```record ` log) and a table of GitHub commit-permalink code links (fix any missing-preview or past-EOF link `$DW explain` reports), with matching numbers and colours. See `references/explainer-markup.md` for hover-link syntax (`①`, `[n]`, `record`, `data-part`, `data-nolink`) and `<state>/explain/images/` embedding rules.
- **Show realistic values inline (` ```values `).** After a code block (or `@ <blob URL>` for a code link), add ` ```values ` with `source: run | test | example` and `<row>: <value>` lines (observed run → tests/seeds → domain-realistic shapes; never `foo`/`bar`/`123` or secrets; fix `values:` errors). Full syntax in `references/explainer-markup.md`.
- `$DW step "<section>"` before the first page of a section: a page is filed under the section that is current when it is written.
- A mistake found later is corrected in place: `$DW explain <file.md> --page N`.
- A sentence that only makes sense on the HUD (「右の画面で」) goes in a `<!-- hud-only -->` block, so the record's Handout reads well without it (see Handout).
- The panel stacks like an ordinary window and takes no keyboard focus. A new page and `$DW explain --show` put it in front; `$DW explain --back` puts it behind the app's window; `$DW explain --hide` closes it.

**Something in the app is the thing to read (code in an editor, a row in a table): a selection and a note.**

1. Add the long page behind the app, for the user who wants the depth: `$DW explain <file.md> --back`.
2. Bring the app's window to the front (`$DW front <window>`) and select what the explanation is about.
3. Put the explanation beside it: `$DW note <file.md> --anchor X,Y,W,H --title "<what is selected>"`. The anchor is the selection's rectangle on screen in points from the top-left corner (an element's bounds, or read from a screenshot); the popup takes the side with room, so the selection stays readable. A note is a few sentences, a short list or a snippet, in Markdown.
4. The bar only says where to look.

One selection and one note per idea: move both as the explanation moves. A new note or a new page replaces the note; `$DW note --clear` removes it.

Nothing secret goes on a page or in a note.

Avoid forced analogies and rewordings of your own, on the bar, on a page and in a note (calling the point where two call paths reach one function a 「合流」, a "merge"). A word the user cannot find in the code or in the official documentation explains nothing. Use the names the code and the documentation use, and say what the thing takes, what it returns and what it does.

## Wait and ask

Reading takes longer than acting, and the user answers where they are looking: on the HUD.

| You need | Command | Answers |
| --- | --- | --- |
| The user to read, or to do a step themselves (log in, authorize, type a password, change DNS) | `$DW wait-user "<what to read or do, one line>"` (for a step of their own, say in chat what to do first) | 完了しました / できない・中断 |
| A yes or no | `$DW ask "<one-line question with the key facts, e.g. the price>"` | OK / キャンセル |
| An answer that needs explanation or choices | `$DW focus-chat`, then ask in the chat (AskUserQuestion) | |

Both commands take your own words: `--ok "<label>"` and `--no "<label>"` rename the two answers, and each `--button "<label>"` adds a feedback button (`--button "読んでいます" --button "もっと詳しく"`). A feedback button does not answer: its press reaches you as a message (`[HUD] フィードバック「…」`) and the question stays open. Choose the labels for the moment, acknowledge a press on the bar (`$DW say`), and act on what it asks for.

The exit status is the answer, of these commands and of every `dw` command that honours stop:

| Exit | Means | Do |
| --- | --- | --- |
| 0 | the first answer (OK, 次へ, 完了しました) | go on; after a step of the user's own, check the result on screen |
| 1 | the second answer (キャンセル, 質問・中断) | `$DW focus-chat` and ask in the chat what they need |
| 75 | still unanswered, or the user is typing a message in the mirror | wait: `$DW ask --wait` / `$DW wait-user --wait` / `$DW gate`, and do nothing else. If you end the turn instead, a later click reaches you as a message |
| 76 | a HUD message was queued while the question was open (may be unconfirmed if ack timed out) | if the message reached the session, read and answer it first; otherwise check `bridge/errors.txt` or ask in chat. The question stays on the HUD — run `$DW ask --wait` / `$DW wait-user --wait` afterwards |
| 130 | the user pressed stop | do nothing more; wait for their message |
| 3 | the HUD is closed | ask in the chat |

- A wait that may outlast a foreground call runs as a background task whose last command is the wait itself, with nothing after it: the task's exit status is then the answer. Read it in a call that does nothing else, then act.
- **Antigravity idle HUD messages:** before ending a turn when the user may reply from the HUD Mirror (or click a timed-out prompt card), launch `$DW watch-inbox` as a background `run_command` (`WaitMsBeforeAsync: 500`). When the user submits a HUD message while idle, `watch-inbox` prints it and exits `0`, waking the session via Reactive Wakeup (re-arm before the next idle pause; see `references/antigravity.md`).
- A press is acknowledged for you: the bar shows it on its way, then that it arrived, and its line completes at your first tool call. Make that first action a quick `$DW say` of what you understood, before any long preparation.

## Rules for acting

- **Input goes to a verified target.** Prefer addressed delivery (an element ref, a window id). Keys and coordinates go to whatever is focused, so use `$DW press <combo> --in <window>` and `$DW click-xy X,Y --in <window>`, which refuse when focus is elsewhere. `$DW press` also shows the keys on the key display, so the user sees that a shortcut did it and which one; a key sent another way is shown with `$DW keycast "<combo>"`. Before typing into a popup or dialog, confirm it is open. With an input method active, enter text by ref or clipboard. A click by ref does not move keyboard focus: follow it with a ref action (`set-value`, `check`), or read the place from a screenshot and click it physically. Chain a physical action to the command that proves its target is there with `&&`.
- **Commands never block the session.** `$DW term open` once, then `$DW term run "<cmd>"` and `$DW term check [seconds]`: it answers RUNNING, OK or FAILED with the exit status. Servers and watchers stay RUNNING in their own terminal (`-n server`). Read the result before the next step. A foreground tool call returns within about 100 seconds; anything longer (watching a deploy, a wait for the user) runs as a background task and reports back when it ends. A wait lasts as long as the thing waited for.
- **Results are compared, not assumed.** A saved file is diffed against its source, a clipboard against the text it should hold, a form submission against the database or the next page, and each browser window against the account it should be signed in as.
- **Demonstrate with the GUI, verify with anything.** The steps being taught go through the apps. Reading files, a database or an HTTP status to confirm a result is fine; say that it is a check.
- **Ask before anything that leaves the machine or cannot be undone**: external services, deploys, accounts, payments, messages to other people, and system-level fixes (restarting system processes, changing global settings). Say what you intend and wait. Describe what a button will do from what the screen says ("creating also starts a deploy"), not from memory.
- **Secrets never reach the chat or the mirror.** API keys, passwords and signed or one-time links go from their source (`op read`, a private file) straight to where they are used; print only names, lengths or hosts, and check that a redaction worked before showing its output. The mirror masks secret-shaped values, and the `secret-guard` plugin (`laststance/claude-plugins`), when installed, refuses shell commands that spell one out and masks them in what tools return; both are safety nets, not permission.
- **When input lands in the wrong place, stop and say so.** Report what was touched, restore it from the source of truth, then fix the cause before continuing.

## Pause or finish

Every walkthrough is recorded as it runs (`references/records.md`); what you add by hand is the record's `README.md`.

**Finish.** Write in the record's README what a repeat needs: the starting state, the chapters with what each one proves, the cleanup. Remove temporary files and sample data you created, list what you left on purpose (uncommitted changes, test records), `$DW clear` (`$DW end` keeps the terminals), and summarize what was demonstrated.

**Pause** (the user stops before the end: tired, out of time). The walkthrough is paused, not finished. Write the resume point in the record's README (the last step done, the next page, what the environment looked like), put the user's environment back the way an ordinary working day expects it (branch, data, services) or list exactly what stays changed, remove credentials you fetched, then `$DW clear`.

## Handout

A walkthrough with pages can leave a self-contained, offline HTML Handout (pages in the Explainer's order and look). Offer it at Finish when pages were shown, or whenever the user asks for something to share (配布物, 資料にして, 同僚に渡したい). Full rules (file safety, asset limits, secret scanning, marker edge cases): `references/handout.md`.

```bash
$DW handout                          # running record, else last one → <record>/handout.html
$DW handout <record> --out <path>    # another record (dw records lists them), another path
```

Run as a background command and read its last line (`handout: written <path> (N pages, M diagrams, K warnings)` on exit `0`). Send `handout.html`; `handbook.md` is raw Markdown.

**Audience markers** (each on its own line at column 0): `<!-- hud-only -->` … `<!-- /hud-only -->` (omitted in Handout) and `<!-- handout-only -->` … `<!-- /handout-only -->` (omitted in HUD). Local images (PNG/JPEG/GIF/WebP/AVIF/SVG, <=20 MB each / 100 MB total) are embedded; all text, metadata, and rendered HTML are secret-scanned; review screenshots manually before sharing.

**Error codes** (exits `1`, writes nothing, never replaces a non-Handout file; details in `references/handout.md`):

| Code | Cause | Fix |
| --- | --- | --- |
| `HANDOUT_EMPTY` | record has no pages | show pages with `$DW explain`, or name another record |
| `HANDOUT_RECORD` | concurrent change, unreadable/duplicate page, symlink/pipe/folder, or hidden `.NN.aside.*` | re-run when idle; keep one plain file per number under `pages/` |
| `HANDOUT_MARKER` | mismatched, malformed, or list-nested audience marker (`page N:LINE`) | place markers on their own lines at column 0 and refresh with `--page N` |
| `HANDOUT_VENDOR` | Explainer library missing, changed, or failed to load | run `$DW doctor` and check network |
| `HANDOUT_SECRET` | secret shape in source, title, section, image/metadata, or rendered HTML | remove literal value (use `op://…` or strip metadata) and re-export |
| `HANDOUT_DIAGRAM` | diagram failed to render or lay out | fix Mermaid at reported line (`$DW doctor` if all fail) |
| `HANDOUT_OVERFLOW` | diagram label overflows its Mermaid box | remove inline text-sizing style or shorten label |
| `HANDOUT_IMAGE` | missing/remote/invalid/oversized image, media, CSS `url()`, or `<use>`/`<feImage>` | use valid local PNG/JPG/GIF/WebP/AVIF/SVG under limits |
| `HANDOUT_TEMPLATE` | `explainer/page.html` missing reading-marks markers | skill bug: report with message |
| `HANDOUT_VERIFY` | finished Handout lost diagram labels or controls under CSP | skill bug: report with message |
| `HANDOUT_RENDERER` | renderer failed, timed out (30 s/page, 10 min total), or crashed | read log, run `$DW doctor`, test page with `$DW explain` |
| `HANDOUT_OUT_EXISTS` | `--out` is a dir/symlink/pipe, non-Handout file, or unwritable | choose another regular file path for `--out` |

## References

- `references/antigravity.md`: Antigravity plugin install, hook bridge, `dw watch-inbox` wakeup flow, and known differences from Claude Code.
- `references/explainer-markup.md`: diagram-to-code tying, hover-link syntax (`①`, `[n]`, `record`, `data-part`), and image path rules.
- `references/handout.md`: full `dw handout` contract, marker rules, asset/secret rules, and error recovery details.
- `references/records.md`: record layout, **resume** and **repeat** procedures. Read before either or before writing a record's README.
- `references/this-mac.md`: machine-specific facts (PhpStorm keymap, screen, shell, layout). Read before the first GUI action; add what you learn.
- `references/pitfalls.md`: real-run failure modes and per-app rules (agent-desktop, JetBrains IDEs, Chrome, Terminal, macOS). Read before driving an app for the first time in a session.
- `~/.config/desktop-walkthrough/notes.md`: private project notes (outside repo). Read when a walkthrough touches those projects; add what you learn.
- `references/developing.md`: editing and testing the HUD, bridge, or `dw` on a scratch instance. Read before editing `hud/`, `hooks/`, `packages/`, `explainer/`, or `scripts/`.
