# desktop-walkthrough

Narrated macOS desktop walkthrough plugin for Claude Code and Antigravity (Gemini): the agent operates real apps while an on-screen HUD explains each step.

## Install

### Claude Code

```sh
claude plugin install desktop-walkthrough --marketplace ryota-murakami/desktop-walkthrough
```

Or inside Claude Code: `/plugin install desktop-walkthrough --marketplace ryota-murakami/desktop-walkthrough`

### Antigravity (Gemini)

```sh
agy plugin install https://github.com/ryota-murakami/desktop-walkthrough
agy plugin enable desktop-walkthrough
```

## Usage

- **Start**: run `/desktop-walkthrough` or ask the agent to demonstrate a workflow.
- **Shortcuts**: `⌃⌥⌘S` stops the agent (opens Mirror and focuses Input box), `⌃⌥⌘M` summons Mirror, right `⌘+⌥` hides/restores HUD, `scripts/dw end` quits.
- **Default Layout**: applied on first launch (pins Status bar under the menu bar and clears other surfaces); re-apply in **Settings → Layout** (`Layout を適用`) or reset in **Settings → ステータスバー**.
- **Acting cues & HUD settings**: while acting, a glowing blue Screen border, `<Agent> using Mac` plate (compact blue mark on narrow/notched bars), and VoiceOver handoffs signal control (`<Agent> preparing` shows between stretches without border or Stop); all options live in **Settings** (`~/.local/state/desktop-walkthrough/settings.json`).

## Features

### Status bar, Prompt card & Key display

Default Layout bar (Light/Dark, Liquid Glass, Menu bar item), Prompt cards (parked hover/click + notifications), and Key display.

![HUD overview](docs/images/hud-overview.jpg)

### Acting cues & Screen border

Glowing blue Screen border and `<Agent> using Mac` plate beside the Stop button (`<Agent> preparing` shows between stretches without border or Stop).

![Acting bar](docs/images/acting-bar.png)

### Conversation Mirror

Real-time terminal redraw with tool calls, spinner, auto-scroll, and IME Input box.

![Conversation Mirror](docs/images/mirror.png)

### Explainer & debugger-style Values

Numbered Markdown + Mermaid pages with reading checkmarks and inline variable values excluded from copy/selection.

![Explainer](docs/images/explainer.png)

### Code preview

Hover or pin up to 4 code panels beside the Explainer with linked-line markers, copy button, and inline values.

![Code preview](docs/images/code-preview.png)

### Handout export

`dw handout` exports a recorded walkthrough into one offline HTML file with TOC, diagrams, secret scan, and inline values.

![Handout](docs/images/handout.png)

### Debugger Pauses

`dw debug` pauses the IDE's own debugger (PhpStorm, or Cursor / VS Code through the Debug MCP Bridge) at breakpoints and shows each Pause three ways at once: the IDE at the paused line, the browser at that moment, and a Note with the line's real values. See [references/debug.md](references/debug.md).

---

Requirements, Default Layout rollback, and development guide: [CLAUDE.md](CLAUDE.md) (symlinked as [AGENTS.md](AGENTS.md)).
