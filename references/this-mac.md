# This Mac

The skill is used on one machine by one person, so what was learned about that machine is written here instead of being rediscovered. An app update can change any of it: when a fact below fails, check it and correct this file.

## Screen and shell

- One display, 1728 × 1117 points (Retina 2x). The Dock hides itself.
- The display has a notch (built-in Liquid Retina XDR, 3456 × 2234): x 771.5–956.5 points, 32 points high (`NSScreen.safeAreaInsets.top`, `auxiliaryTopLeftArea`, `auxiliaryTopRightArea`). The user keeps the status bar directly under the menu bar, across the whole screen (Default Layout, asked for on 2026-12-07; before that it lay up there, beside the menu bar and the notch); a screenshot does not show the notch, so judge by coordinates.
- Terminal.app opens `fish`. `dw term` installs its exit-status hook for it.
- The chat can run inside herdr (a terminal multiplexer) in a Terminal.app tab (seen on 2026-11-26). The agent's tty is then herdr's, so `dw focus-chat` finds no tab with it and answers `the chat is not in Terminal.app`: say in the chat that a reply is wanted there, and keep everything a button can answer on the HUD.
- The Bash tool runs `zsh`: `local path=…` empties `PATH` inside a function (`path` is tied to it). Write helper scripts for `/bin/bash` and run them as files.
- `agent-desktop list-windows` does not list the HUD's own panels (bar, mirror, explainer, prompt). Look at them with `screencapture -x -R x,y,w,h file.png`; their frames are in the state folder (`hud-position`, `explain-frame`, `ask-position`, bottom-left origin).

## PhpStorm (2026.3)

**Keymap `MySetting`** (parent: Mac OS X 10.5+), the user's own. Many defaults are removed. Source: `~/Library/Application Support/JetBrains/PhpStorm2026.3/keymaps/MySetting.xml`.

| Action | Shortcut here | The default it replaces |
| --- | --- | --- |
| Find Action | `cmd+p` | `shift+cmd+a` |
| Go to File | `cmd+o` | `shift+cmd+o` |
| Search Everywhere | `shift+cmd+p` | double Shift |
| Terminal tool window | `cmd+2` | `alt+f12` |
| Commit (`CheckinProject`) | `ctrl+g` then `ctrl+c` | `cmd+k` |
| Reformat Code | `ctrl+space` | `alt+cmd+l` |
| Highlight Usages in File | `shift+cmd+u` | `shift+cmd+f7` |
| Hide the active tool window | `ctrl+x` then `ctrl+c` | `shift+esc` |
| Line start / line end | `cmd+left` or `ctrl+a` / `cmd+right` or `ctrl+e` | |
| Extend selection one line down | `shift+down` or `ctrl+cmd+n` | |

- **Editor colours** (the user's dark theme): a selection is painted about `#214283`-like blue (blue channel well above red), the editor background near black. `magick` (ImageMagick) is installed for reading pixels from a `screencapture`.
- **No shortcut at all**: Hide All Tool Windows, Paste as Plain Text, Go to Line, Reload All from Disk, Run context configuration (`RunClass`), the Commit and Services tool windows. Reach them through the menu bar (`--surface menubar`, pressed by accessibility) or Find Action.
- **Unchanged defaults**: `cmd+v` paste, `cmd+s` save all, `cmd+w` close tab, `cmd+a` select all, `cmd+backspace` delete line.

**Driving it**

- `phpstorm --line N --column 0 <absolute path>` opens the file in the running IDE with the caret at the start of line N: addressed, no dialog. The window title ends with the absolute path of the active editor, so wait for the title instead of sleeping.
- A paste with `cmd+v` at column 1 kept PHP and plain text byte for byte in tests (no reformatting, no import dialog). Still save and diff every file against its source.
- Replacing lines: caret at the start of the first line, `shift+down` once per line, then paste.
- A file changed from outside did not refresh in the open editor within 3 seconds while the IDE had focus. After `git` or a script changed files, use File → Reload All from Disk, or switch away and back.
- The editor font is large (about 13 points per character): roughly 69 columns fit beside an explainer of 42%. The user prefers the window maximized with the explainer over its right side.
- The accessibility tree lists the tool window buttons (Project, Git, Services, Terminal, Database…) and the status bar widgets, including the branch name.
- Full-window snapshots and `find` fail while the Project tree is open (`RefMap exceeds 1MB`); `--skeleton` works. Clicking the Project stripe button by ref timed out once: cause unknown, look before relying on it.
- In the keymap file an action written as an empty element (`<action id="HideAllWindows" />`) has **no** shortcut; the `<keyboard-shortcut>` on the following lines belongs to the next action. Read the shortcut inside the action's own element. (`shift+cmd+u` was once taken for Hide All Tool Windows that way: with lines selected it opens the find bar instead. `escape` closes it.)
- To point at code: `phpstorm --line FROM --column 0 <path>`, then `shift+down` once per line through TO, then `dw explain --back`. The selection stays highlighted (greyed) while another app has focus.
- The IDE does not reopen the last project at startup (`reopenLastProject` is false in `options/ide.general.xml`): after a restart it shows `PhpStorm Home`, the project's window is gone and every window id is new. `phpstorm <project folder>` opens the project again in a window of its own, with its tabs, on the desktop that is active at that moment; the home window closes.
- With lines selected the IDE shows a floating toolbar (Ask AI, Extract, Surround) under the last selected line for a while: a note placed right under the selection has its title covered. Make the anchor about 46 points taller than the selection.

**HTTP Client** (`.http` files; worked on 2026-11-21)

1. Open the file with `phpstorm --line N --column 0 <path>`. The environment is chosen in the editor's own toolbar: click `Run with: No Environment`, then the environment's name in the list that opens.
2. Run a request with the green triangle in the gutter beside its method line. A menu opens (`Run with '<env>' environment` / `PHP Debug with …`): click the first item. The response appears in the Services tool window at the bottom (status line, folded headers, body); its `Request` tab shows the request headers, the token among them, so leave it closed.
3. The list and the menu are windows of their own (layer 101), not part of the project window: `agent-desktop screenshot --window-id` does not show them, and while one is open `dw click-xy --in` refuses (`focused: none`). Find them with `CGWindowListCopyWindowInfo` (owner `PhpStorm`: id, layer, bounds), capture one with `screencapture -x -o -l <id>`, and click in it with `dw ad mouse-click --xy X,Y --headed` chained with `&&` to two checks: PhpStorm is the front app (`lsappinfo front`) and the popup's window is still there.
4. Read click positions from `screencapture -x -o -l <CGWindowID>` of the project window (no shadow: half the pixel position is the point inside the window; add the window's origin). `agent-desktop screenshot --window-id` includes the window's shadow, whose margins are not the same from one capture to the next.
5. On 2026-11-27 a click on `local` in the environment list, and on `Run with 'local' environment` in the gutter menu, did not select the item (the list stayed or closed with nothing chosen). The keyboard did: with the popup open, `dw ad press down` then `dw ad press return` (show them with `dw keycast`). Try the keys first.
6. After a restart the project window opened maximized with the Services tool window over the bottom half, leaving a few editor lines. Put it away with its `—` button before selecting code.

**Committing in the IDE** (worked on 2026-11-19)

1. Open the commit view with the toolbar button `Commit…` (click by ref). Here it is the `Local Changes` tab of the Git tool window at the bottom left.
2. New files sit under `Unversioned Files`, unticked. Tick the checkbox with a physical click at a place read from a screenshot (the rows have no bounds). Do not press Space: focus is in the message field.
3. Set the message with `set-value` on the text field `Commit Message` and read it back.
4. Click the button `Commit` by ref, then check `git log -1`.

## Debuggers an agent can call (`dw debug`)

Checked on 2026-12-09. `dw doctor` says what answers right now.

| IDE | Version | What `dw debug` talks to | Seen |
| --- | --- | --- | --- |
| PhpStorm | 2026.3.1 | Its built-in MCP server (Streamable HTTP at `http://127.0.0.1:64442/stream`, no token) with the bundled Debugger MCP Toolset: 16 `xdebug_*` tools among 90 | Called live: `initialize`, `tools/list`, sessions for JavaScript and PHP |
| WebStorm | 2026.3.1 | Built-in MCP server, but no Debugger MCP Toolset | The app's `plugins/` folder |
| Cursor | 3.34.3 | Extension `laststance.vscode-debug-mcp-bridge` 0.1.3: HTTP on `127.0.0.1:7779` once "Debug MCP Bridge: Start Server" ran | Called live on 2026-12-10: `/health`, `/breakpoint` and `/breakpoints` answered; `POST /debug/launch` for the attach gave no answer in 40 s (issue 51) |
| VS Code | 1.149.1 | The same bridge, not installed | Extension folder absent |
| Zed | 1.31.0 | None | |

PhpStorm 2026.3.1, as it behaved:

- Its MCP port is 64342 plus an offset per IDE (PhpStorm 100, WebStorm 200) unless `mcpServerPort` is set in `~/Library/Application Support/JetBrains/PhpStorm2026.3/options/mcpServer.xml`. A second listener (64542) is a restricted server that answers 401.
- Starting a run configuration for an MCP client opens a dialog, "Confirm Command Execution", on every start, unless brave mode is on (Settings | Tools | MCP Server).
- A page's JavaScript pauses only with a "JavaScript Debug" run configuration: the IDE opens a Chrome of its own (profile under `~/Library/Caches/JetBrains/PhpStorm2026.3/JavaScriptDebugger/chrome-profiles/`). "Attach to Node.js/Chrome" attaches and never pauses.
- A run configuration file written to disk is listed only after "Reload All from Disk"; one written with the IDE's `create_new_file` at once.
- `xdebug_get_frame_values` is empty for a JavaScript frame (values come from `xdebug_evaluate_expression`) and a text tree for a PHP frame.
- Requests to other ports of the IDE can break it: a POST to its embedded browser's port ended that browser until the IDE was restarted.
- A breakpoint the IDE knows when a page session starts pauses for certain. One added later paused in code that loaded afterwards, and did not pause in code the page had loaded already (the first lines of a click handler; a line after an `await` sometimes did). Hence `dw debug attach --break`.
- `STOP` does not always close the Chrome the IDE opened (three of six runs left it). The next start of that configuration then stops at a dialog, "Another Browser Process Is Already Running", and the MCP server answers nothing until it is closed; so does a start over the `SingletonLock` a killed Chrome left in the profile. `Browser.close` on that Chrome's debugging port ends it and takes the lock files with it.
- The "Confirm Command Execution" dialog shows on PhpStorm's own desktop, and is in the accessibility tree only while PhpStorm is on the current desktop and not hidden: `dw front <its window>` before `attach`, so the user sees it. It is the user's to answer.
- `screencapture -x -o -l <n>` pictures the window whose agent-desktop id is `w-<n>`, whatever lies over it (the id is the window's CGWindowID); for an id that is no window it writes no file.
- The IDE's MCP server answers `DELETE` with the session's id by 200 and forgets the session (a later request with that id gets 404).
- A project is opened in a running PhpStorm with its launcher (`phpstorm <dir>`); `open -a PhpStorm --args <dir>` reaches only one that is not running.
- Right after a move, PhpStorm drops a resize (its window kept the old size once in two layouts); a second resize takes.
- agent-desktop lists, for Chrome and for PhpStorm, a 500 x 500 pt window that is not on screen before the real one (`visible: false`).

## Obsidian (1.15) and Grok Bot (1.2.3)

- Obsidian CLI is registered as `/usr/local/bin/obsidian -> /Applications/Obsidian.app/Contents/MacOS/obsidian-cli` (2026-11-22). The toggle is Settings → General → Advanced → `Command line interface`; turning it on shows `Set up CLI to work in the terminal` → `Register`, then a macOS administrator password dialog that the user answers. `obsidian vault` is a read-only check that the running app answers.
- Obsidian's settings toggles are `checkbox` elements whose value reads `0` in either state: judge from a screenshot or from `"cli"` in `~/Library/Application Support/obsidian/obsidian.json`.
- Grok Bot (`com.anysphere.sand`, URL schemes `grokbot://`, `sand://`) is Electron. Its composer is `textfield 'Prompt'`: `type` by ref fails, `set-value` works (read it back), then the button `Send message`. A plugin link (`cursor.com/grok-bot/link/v1/plugin/add?id=…`) opens Chrome, asks `Open Grok Bot.app?`, then shows the plugin page in the app with `Connect` (it turns into `Uninstall` once added).
- While the HUD is the front app, `agent-desktop screenshot --window-id` can time out (`global_window_inventory_unstable`): `screencapture -x` works.

## How the user arranges a walkthrough

- PhpStorm maximized, the explainer panel over its right side and widened to about two thirds of the screen while reading. The panel must not sit on top of the code: it stacks like a window (asked for on 2026-11-20).
- When code is the thing to read: PhpStorm in front, the lines being explained selected, and the explanation in a note popup beside the selection (the bar is too short for it: asked for on 2026-11-20). The long page stays behind and comes forward with the book button.
- The bar must say what is going on: the stop button only while the walkthrough acts, a state label otherwise. With the blue border around the screen the user keeps their hands off; without it they check mail or chat, also in the middle of a walkthrough.
- Other apps are used in between (Slack, the chat). Keys are never sent while PhpStorm is not the focused window: wait for it to be in front again, or bring it forward as part of an announced step.
- The status bar directly under the menu bar, across the whole screen and about as high as the menu bar (Default Layout). The prompt card parked at the left edge.
- Presses 読んでいます while reading and 質問・中断 to give feedback about the HUD itself, then types in the chat.
- Asks a short question from the mirror's message box while reading a page (seen on 2026-11-20): answer it in a note beside the page, with the question on the prompt card left open.
- While an answer or a fix to the skill is being prepared, moves between desktops (the chat, Slack) and quits the HUD from its settings; asks for the walkthrough to go on in the chat, which takes `dw resume <record>` (seen twice on 2026-11-20).
