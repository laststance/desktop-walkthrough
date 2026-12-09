# dw debug: pause the IDE's debugger and explain each Pause

`dw debug` drives the debugger an IDE already has. At each breakpoint it shows one Pause on three surfaces at once: the IDE at the paused line (execution line, Frames, Variables), the browser as it looks at that moment, and a Note under the browser with what the line does and the values it really holds. Each Pause also becomes an Explainer page behind the windows, so the Handout carries it.

Use it when the user wants to see code run, not only read it: one user action, stopped in the UI code, the logic it calls and the server code behind it, one after another.

It needs Node 22 or newer (`dw doctor` says whether it is there, and whether an IDE's debugger answers).

## The rhythm of one Pause

1. `dw say` what you are about to do in the browser, then do it (a click, a key).
2. `dw debug wait`. On exit 75 (`running`), say so and wait again.
3. `dw front <the IDE window of the paused session>`.
4. `dw debug show <name> --title "<n/total: what runs here>" --meaning <file.md>`. The meaning says what this line is for, why it runs now, and what will change on the screen next. A few sentences: it is a Note.
5. `dw say` where to look, then `dw wait-user "<what to read>" --ok "次へ"`.
6. `dw debug resume <name>`, then step 2.

`dw debug end` (or `dw end`) ends every session, so no program stays paused.

## Preparing a session

Every IDE needs its project open. A session has a name you choose (`fe`, `be`).

### PhpStorm: JavaScript in the browser

```bash
$DW debug attach fe --ide phpstorm --project <dir> --config @chrome --url http://localhost:3000/
$DW debug layout <browser w-ID> <ide w-ID>      # the browser's w-ID is in attach's last line
$DW debug break fe src/CartForm.tsx:31
```

- PhpStorm debugs a Chrome **it opens itself**. `attach` has the IDE write a "JavaScript Debug" run configuration (`.idea/runConfigurations/dw_debug_page.xml`, named `dw debug: <origin>`) and starts it; `dw debug end` deletes the file. Do not run `dw debug browser` for PhpStorm: its Chrome is not used. (PhpStorm's "Attach to Node.js/Chrome" type attaches to a port but never pauses a page.)
- That Chrome keeps its profile per origin, so a login survives from one session to the next.
- **The IDE asks before it starts**: a dialog "Confirm Command Execution" with Deny / Allow, on every start. `attach` waits for the answer (up to 75 s) and says so first. Tell the user to press Allow, or to switch on "Run shell commands or run configurations without confirmation (brave mode)" in Settings | Tools | MCP Server.
- The IDE's MCP server must be on: Settings | Tools | MCP Server. dw looks for it at `DW_DEBUG_MCP_URL`, else at the port `mcpServerPort` of the IDE's settings, else at the IDE's default (PhpStorm 64442). It never probes other ports.
- `DEBUG_AUTH` (401 or 403): the endpoint wants a header. Copy the HTTP Stream config from Settings | Tools | MCP Server: its url goes into `DW_DEBUG_MCP_URL`, its headers as one JSON object into a file of mode 0600 named by `DW_DEBUG_MCP_HEADERS_FILE`. (PhpStorm also has a restricted listener on another port that always answers 401.)
- WebStorm has no Debugger MCP Toolset: use PhpStorm, or Cursor with the bridge.

### PhpStorm: PHP on the server

```bash
$DW debug attach be --ide phpstorm --project <dir> --config "<the PHP Remote Debug configuration's name>" --hold-limit 50
$DW debug cookie XDEBUG_SESSION=<IDE key> --url http://localhost:8080
$DW debug break be app/Http/Controllers/CartController.php:42
```

- The user makes the "PHP Remote Debug" run configuration once (its server, its path mappings, its IDE key). dw does not install or configure Xdebug.
- The trigger cookie's value is the configuration's IDE key (`session_id`; `PHPSTORM` by default). Set it in the browser the requests come from. The journal names a cookie, never its value.
- After a `resume` the session stays `running` when the request ends: it listens for the next request.

### Cursor or VS Code: the Debug MCP Bridge

```bash
$DW debug browser http://localhost:3000/          # a Chrome of its own, with a debugging port
$DW debug attach fe --ide cursor --project <dir> --config @chrome
```

- The editor needs the extension `laststance.vscode-debug-mcp-bridge` and its server running: "Debug MCP Bridge: Start Server" in the Command Palette (`DEBUG_IDE` says so when it does not answer).
- The bridge tracks one debug session per editor window: a second `attach` with a bridge IDE is refused (`DEBUG_STATE`).
- `--config <name>` starts a configuration of `launch.json` by its name.

## Values

`show` puts at most six values on the Note and the page: first each `--values` entry (a name, a dotted path like `cart.items`, or an expression), then the names on the paused line.

- PhpStorm lists no values for a JavaScript frame, so dw evaluates the names on the line; a name that is no value there is passed over. Name what matters with `--values`.
- A value whose name sounds like a secret (`token`, `secret`, `passw`, `authorization`, `cookie`, `api_key`, `session`) is shown as `•••`, and so is every secret-shaped text. PHP's superglobals are never picked unasked; `$_ENV`, `$_SERVER`, `$_COOKIE` and `$_SESSION` are masked even when asked for.
- **The picture is not masked.** It shows what the browser shows: look at each one before a Handout is shared.

## The Hold limit

A paused server holds its request, and something in front of it gives up after a while: a reverse proxy's read timeout is the usual one (nginx: 60 s by default). Tell `attach` with `--hold-limit SECONDS`. `show` then prints how long is left, and a `resume` that comes too late warns with `DEBUG_HOLD` (the request may have timed out; the session runs on all the same). Two ways around it:

- raise the timeout for the Walkthrough, or
- `dw debug resume <name> --keep-note` within the limit, and let the user read the Note and the page afterwards.

## The browser beside the IDE

`dw debug layout` gives the browser 42% of the screen's width (`--browser PERCENT`) and leaves a strip under it for the Note (`--note PERCENT`). An app that switches to its phone layout at that width keeps its desktop layout when the page is zoomed out (`⌘-` in the browser).

A click whose handler pauses can hold the call that sent it. If `dw ad click` does not return, send that click with `dw click-xy`.

## Exit statuses and error codes

`0` done, `75` not yet (`wait` ran out: `running <names>`), `130` the user pressed stop, `3` the HUD is closed, `1` failed with `dw: DEBUG_<CODE> <what and how to fix it>`:

| Code | Cause |
| --- | --- |
| `DEBUG_NODE` | no Node 22 or newer, or `packages/debug/dist/debug.mjs` is missing |
| `DEBUG_IDE` | the IDE's API does not answer, or lacks a tool or a property the command sends (the message names it) |
| `DEBUG_AUTH` | the IDE's API answered 401 or 403, or the headers file is not mode 0600 |
| `DEBUG_CONFIG` | the run configuration does not exist, the IDE started no session (its dialog was not answered), or the session failed to start |
| `DEBUG_BREAKPOINT` | a file is missing, a line is past the end of its file, or the IDE refused the breakpoint |
| `DEBUG_STATE` | the command needs a paused session and it is not paused, or the session name is unknown or taken |
| `DEBUG_BROWSER` | Chrome did not open its debugging port within 15 s, or the command needs a Debug browser (or `--url`) and has none |
| `DEBUG_HOLD` | a warning, not a failure: the session stayed paused longer than its Hold limit |

## What it leaves behind

- `~/.local/state/desktop-walkthrough/debug/`: the state of the sessions (removed by `dw debug end`) and `chrome-profile/`, the profile of the Debug browser dw opens (kept for its login; `dw debug end --forget-browser` removes it).
- A breakpoint that was there before `dw debug break` stays the user's: dw removes only the ones it set, and only while each still sits where dw set it.
- In a project where `dw debug end` did not run: `.idea/runConfigurations/dw_debug_page.xml` (delete the file).
