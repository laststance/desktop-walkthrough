# CLAUDE.md

Project guide and agent instructions for `desktop-walkthrough` (`AGENTS.md` is a symlink to this file).

## Requirements

- **Runtime (macOS)**: [agent-desktop](https://github.com/vercel-labs/agent-desktop) native binary with Accessibility permission (`System Settings -> Privacy & Security -> Accessibility`), `jq`, Xcode Command Line Tools (`swiftc`), and `Terminal.app` (for `dw term`). Optional: `python3` (renders WAV sound effects; without it the HUD runs silently). Check with `scripts/dw doctor`.
- **Antigravity (Gemini) runtime**: Node `>=22` on `PATH` for `scripts/agy-hook` -> committed `packages/agy-bridge/dist/bridge.mjs` (zero `node_modules` required at runtime).
- **`dw debug` runtime (optional)**: Node `>=22` on `PATH` for the committed `packages/debug/dist/debug.mjs` (zero `node_modules`), and an IDE whose debugger an agent can call: PhpStorm with its built-in MCP server on (`Settings | Tools | MCP Server`; it has the Debugger MCP Toolset), or Cursor / VS Code with the `laststance.vscode-debug-mcp-bridge` extension. `scripts/dw doctor` says which answers.
- **Code previews on GitHub links (optional)**: `git` (reads matching local clones without fetching) and `gh` (fallback when no local clone matches). `DW_CODE_WAIT` (default `10` s, max `300` s) bounds each `gh` call; `DW_CODE_BUDGET` (default `20` s) bounds total code-read time per command (`dw explain`, `dw explain --rebuild`, `dw resume`). Cached files live in `~/.local/state/desktop-walkthrough/explain/code/` (`0700`/`0600`), skip reading when `explain.codePreview` is off, and are cleared by `dw explain --clear`, `dw explain --clear-code`, `dw start`, and `dw end`.
- **Screen-capture & real-pointer checks**: `scripts/hud-acting-check` (for `R` window captures; `--no-screen` skips `R`), `scripts/hud-preview-check --captures`, `scripts/hud-preview-pointer-check --captures`, and `scripts/check --screen` require Screen Recording permission for the terminal (`System Settings -> Privacy & Security -> Screen & System Audio Recording`). `scripts/hud-preview-pointer-check` (opt-in `CGEvent` check, excluded from `scripts/check --screen`) also requires Accessibility permission and hands-off or VM execution.
- **Development (packages & hooks)**: Node `>=22.12` and `pnpm` (`pnpm@12.21.0`; run `pnpm install`, then `pnpm verify` or `pnpm check`). Claude Code end users need neither; Antigravity and `dw debug` end users need only Node `>=22` (no `pnpm` or `node_modules`) because built artifacts (`packages/mirror/dist/index.html`, `packages/handout/dist/*`, `packages/agy-bridge/dist/bridge.mjs`, `packages/debug/dist/debug.mjs`) are committed.
- **Runtime state & records**: built HUD binaries (`StatusHUD`, `HandoutRenderer`), `settings.json`, logs, and `dw debug`'s state (`debug/`: sessions, layout, the Debug browser's Chrome profile) live in `~/.local/state/desktop-walkthrough/` (never in this repo). Recorded walkthroughs live in `~/.config/desktop-walkthrough/walkthroughs/`.

## Local Dev Linking

For live editing without reinstalling on every edit:

```sh
# Claude Code (loads as desktop-walkthrough@skills-dir; run /reload-plugins after hooks/ changes)
ln -s ~/repository/desktop-walkthrough ~/.claude/skills/desktop-walkthrough

# Antigravity (Gemini) (re-install from git archive or link directly)
ln -s ~/repository/desktop-walkthrough ~/.gemini/config/plugins/desktop-walkthrough
agy plugin enable desktop-walkthrough
```

## Repo Map

| Path | Role |
| --- | --- |
| `SKILL.md`, `skills/desktop-walkthrough/SKILL.md` | Dual-harness operating manual (symlinked under `skills/`, hard cap `<= 24,000` bytes for Antigravity) |
| `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `hooks/` | Claude Code plugin + marketplace manifest and in-process bridge (`hooks/register.ts`, `hooks/mirror.ts`, `hooks/secrets.ts`) |
| `.antigravity-plugin/plugin.json`, `hooks.json`, `scripts/agy-hook`, `packages/agy-bridge` | Antigravity plugin manifest, root lifecycle hooks, fast-path wrapper, and committed Node ESM bridge (`dist/bridge.mjs`) |
| `packages/protocol`, `packages/mirror`, `packages/handout`, `packages/codepreview` | Zod bridge/UI schemas, single-file Mirror page (`dist/index.html`), Handout builder/controller (`dist/`), inline HTML script specs |
| `packages/debug`, `fixtures/debug/` | `dw debug`'s IDE side as one committed Node ESM bundle (`dist/debug.mjs`): the `DebuggerBackend` seam with its `jetbrains` (PhpStorm's Debugger MCP Toolset over MCP) and `vscode-bridge` backends, state files, values, Pause page and Note Markdown; and the stand-in IDE, bridge and Chrome its tests and `scripts/dw-check` run against |
| `hud/` | macOS AppKit `StatusHUD` sources (`HUD`, `Bar`, `Border*`, `Acting*`, `LayoutRules`, `HIGRules`, `Mirror*`, `MirrorFocusRules`, `Explainer`, `CodePreview*`, `AskPrompt`, `AskNotification`, `MenuBarItem`, `Note`, `KeyCast`, `Reading`, `Sound`, `Effects`, `Settings*`, `Controls`, `Appearance`, `PopupFrame`, `Pending`) |
| `handout/main.swift`, `explainer/*.html`, `sounds/synth.py` | Offscreen WebKit `HandoutRenderer`, Explainer/Code preview/Note/Effects HTML templates, procedural WAV sound generator |
| `scripts/dw`, `scripts/check`, `scripts/dw-check`, `scripts/hud-*`, `scripts/handout-check` | Helper CLI (`cmd_debug`: the gate, the screen and the HUD side of `dw debug`) and verification runners |
| `hud-tests/`, `fixtures/` | Swift unit (`unit/`), acting (`acting/`), preview (`preview/`), real-pointer (`preview-pointer/`), golden (`fixtures/hud-golden/`), and link (`fixtures/code-links/links.tsv`) test suites |

## Commands

```sh
scripts/check                                      # Static + unit + hooks + workspace checks (add --strict for dw-check --strict)
scripts/hud-unit                                   # Swift rule + offscreen render unit tests (no screen required)
scripts/dw-check --strict                          # Plumbing tests with stand-ins (0 unchecked required)
pnpm --filter @dw/debug test                       # dw debug's backends, values and Markdown against the stand-in IDE, bridge and Chrome
scripts/handout-check                              # Headless WebKit Handout + HUD golden checks
pnpm verify                                        # oxlint + prettier check + turbo typecheck/test/build
claude plugin validate . && claude plugin test .   # Claude Code plugin validation and hook suite
agy plugin validate . --json                       # Antigravity plugin validation (enforces SKILL.md <= 24,000 B)
.claude/skills/verify-dw-explain-protocol/check.sh # TLA+ protocol verification for dw explain acks
```

Run screen-dependent GUI suites (`scripts/hud-acting-check --no-screen`, `scripts/hud-preview-check`, `scripts/check --screen`) in a macOS VM or CI — never disturb the user's live desktop.

## Non-Negotiable Invariants

- **`SKILL.md` size**: keep `wc -c < SKILL.md <= 24000` and verify `agy plugin validate . --json` reports `0` errors.
- **Committed `dist/` parity**: after editing `packages/mirror`, `packages/handout`, `packages/agy-bridge`, `packages/debug`, `packages/protocol`, `hooks/secrets.ts`, or inline scripts copied from `explainer/page.html`, run `pnpm build` and commit updated `packages/*/dist/**`.
- **`HUD.usableFrame(of:)`**: sole reader of `screen.visibleFrame` across `hud/*.swift` (enforced by `scripts/check` and CI).
- **`*Rules.swift` sync**: any new `hud/*Rules.swift` added to `scripts/hud-unit` must also be added to both `*Rules.swift` lists in `scripts/dw-check`.
- **macOS 15 compatibility**: Liquid Glass (`NSGlassEffectView`) uses runtime class lookup only — `nm -u StatusHUD | grep -i NSGlassEffectView` must return 0 matches.
- **TLA+ explain protocol**: changes to `scripts/dw` (`cmd_explain`, `explain_build`, `record_page`, `record_clear`, `hold_lock`, `release_lock`), `explainer/page.html` (`type: 'rendered'`), or `hud/Explainer.swift` (`case "rendered":`) must pass `.claude/skills/verify-dw-explain-protocol/check.sh` with `0 STALE`.
- **Unique test IDs**: keep `U`/`V` IDs unique in `hud-tests/unit/` and `W` IDs unique per suite in `hud-tests/acting/` and `hud-tests/preview/`.

## Default Layout

The first launch of a HUD with layouts applies Default Layout once and saves earlier frame files (`hud-position`, `hud-width`, `hud-height`, `explain-frame`, `mirror-frame`, `ask-position`) into `~/.local/state/desktop-walkthrough/layout-before/` (marked by `.kept`). To restore pre-layout frames while no HUD is running (`scripts/dw end`), run:

```sh
cd ~/.local/state/desktop-walkthrough && test -e layout-before/.kept && sh -c 'for f in hud-position hud-width hud-height explain-frame mirror-frame ask-position; do [ -e "layout-before/$f" ] && { cp -p "layout-before/$f" "$f" || exit 1; }; done; for f in hud-position hud-width hud-height explain-frame mirror-frame ask-position; do [ -e "layout-before/$f" ] || rm -f "$f"; done; rm -f hud-layout'
```

(`scripts/dw-check` and `hud-tests/acting/FirstLaunch.swift` `W47` extract and execute this block directly.)

## Reference Pointers

- **Terminology (canonical names)**: read [GLOSSARY.md](GLOSSARY.md) before naming HUD surfaces, states, or commands.
- **HUD/bridge/test development loop & test ID index**: read [references/developing.md](references/developing.md) before changing `hud/`, `hooks/`, `scripts/dw`, or `hud-tests/`.
- **Antigravity hooks, Reactive Wakeup (`dw watch-inbox`), and harness differences**: read [references/antigravity.md](references/antigravity.md).
- **Handout export contract & error codes**: read [references/handout.md](references/handout.md) and [fixtures/hud-golden/README.md](fixtures/hud-golden/README.md).
- **`dw debug` (per-IDE setup, the rhythm of a Pause, values, Hold limit, error codes)**: read [references/debug.md](references/debug.md) before changing `packages/debug`, `fixtures/debug/` or `cmd_debug`.
- **Explainer Markdown, code links, and `values` syntax**: read [references/explainer-markup.md](references/explainer-markup.md).
- **Walkthrough Records, resume, and repeat**: read [references/records.md](references/records.md).
- **Past incidents & machine-specific notes**: read [references/pitfalls.md](references/pitfalls.md) and [references/this-mac.md](references/this-mac.md).
- **Mirror architecture & Claude Code TUI reference**: read [docs/adr/0001-the-mirror-redraws-the-conversation.md](docs/adr/0001-the-mirror-redraws-the-conversation.md) and `docs/claude-code-tui/` (`messages.md`, `spinner-and-prompt.md`, `tools.md`).
- **TLA+ explain protocol checker**: read [.claude/skills/verify-dw-explain-protocol/SKILL.md](.claude/skills/verify-dw-explain-protocol/SKILL.md).
- **Operating manual**: [SKILL.md](SKILL.md).
