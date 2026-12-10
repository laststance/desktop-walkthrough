# dw debug: pause the IDE's debugger and explain each Pause

`dw debug` drives the debugger an IDE already has. At each breakpoint it shows one Pause on three surfaces at once: the IDE at the paused line (execution line, Frames, Variables), the browser as it looks at that moment, and a Note under the browser with what the line does and the values it really holds. Each Pause also becomes an Explainer page, so the Handout carries it; `show` closes the panel, because the browser and the IDE are the things to watch (the book button on the bar opens the page).

Use it when the user wants to see code run, not only read it: one user action, stopped in the UI code, the logic it calls and the server code behind it, one after another.

It needs Node 22 or newer (`dw doctor` says whether it is there, and whether an IDE's debugger answers).

## The rhythm of one Pause

1. `dw say` what you are about to do in the browser, then do it (a click, a key).
2. `dw debug wait` (60 s unless `--timeout`, 90 s at most). On exit 75 with a `running <names>` line, say so and wait again. It waits in slices of 10 s and gives way between them: a stop of the user ends it with 130, and a message of theirs with 75 and no `running` line (read the message first, as after any command the gate ends). A slice keeps its time when the IDE stops answering, give or take 2 s: an IDE that does not answer its wait counts as `running`, one that does not answer the look before it fails the wait with `DEBUG_IDE`.
3. `dw front <the IDE window of the paused session>`.
4. `dw debug show <name> --title "<n/total: what runs here>" --meaning <file.md>`. The meaning says what this line is for, why it runs now, and what will change on the screen next. A few sentences: it is a Note.
5. `dw say` where to look, then `dw wait-user "<what to read>" --ok "次へ"`.
6. `dw debug resume <name>`, then step 2. The Note of the Pause that is over goes with it (`--keep-note` leaves it). A Note that shows the Pause of another session stays: that session is still paused there.

`dw debug end` (or `dw end`) ends every session, so no program stays paused. It ends them at the same time and takes 90 s at most for them all (within a two-minute tool call): a session whose IDE has not answered by then counts as not ended, and the message says the time ran out. `dw end` ends the walkthrough even when a session could not be ended, and then exits 1. When another dw command holds the walkthrough's lock longer than dw waits for it, `dw end` fails before it ends a session (`… is being changed by another dw`): run it again. `dw start` names the sessions an earlier walkthrough left attached (its `debug:` line) and does not end them, since ending a debugger nobody asked to end can lose a program that sits paused there: `dw debug end` ends them. A session whose IDE did not answer is not forgotten: its record stays and the command fails, so run `dw debug end <name>` again once the IDE answers (the program may still sit paused there). `dw debug end <name> --forget` drops the record as it is and names the breakpoints that may be left in the IDE. When the session did stop but the IDE's Chrome did not quit or the run configuration file could not be deleted, the record keeps only what is left and the command fails: a second `dw debug end <name>` tries that alone, also when the IDE is gone by then (`--forget` drops the record and names what is left).

`attach` writes its record before it asks the IDE anything, without a debugger session, and adds the session once it started. An `attach` that is killed while it waits (at the IDE's dialog) leaves that record: `dw debug status` lists it `without a debugger session`, `break`, `wait <name>`, `show` and `resume` refuse it (`DEBUG_STATE`), and `dw debug end <name>` removes the breakpoints it set, the page run configuration file it wrote (while it is as dw wrote it) and the Chrome the IDE left; it stops nothing, as there is no session to stop. When the IDE runs the configuration by then, `end` fails and keeps the record and the file (`DEBUG_STATE`): stop it in the IDE, then run `dw debug end <name>` again (`--forget` drops the record, exits 1 all the same, and leaves the file and the Chrome, which are in use). While the `attach` still runs (it waits at the IDE's dialog), its record is its own: `dw debug end` leaves the record, the breakpoints and the file, with `--forget` too, and names the process to wait for (`DEBUG_STATE`). An `attach` that fails drops its record.

## Preparing a session

Every IDE needs its project open. A session has a name you choose (`fe`, `be`).

### PhpStorm: JavaScript in the browser

```bash
$DW front <ide w-ID>                            # the IDE asks the user in a dialog: it should be in front
$DW debug attach fe --ide phpstorm --project <dir> --config @chrome --url http://localhost:3000/ \
  --break src/CartForm.tsx:31 --break src/CartForm.tsx:40
$DW debug layout <browser w-ID> <ide w-ID>      # the browser's w-ID is in attach's last line
```

- **Name a page's breakpoints at `attach`**, one `--break <file>:<line>` each: they are set before the session starts, and PhpStorm binds those for certain. A breakpoint added later with `dw debug break` pauses in code the page loads afterwards (another page, a part loaded on demand), but in code that is loaded already it was seen not to pause (the first lines of a click handler, PhpStorm 2026.3.1). When a Pause does not come, `dw debug end <name>` and attach again with the point as `--break`. `dw debug break` on a PhpStorm page session says so on standard error each time it sets one. What was seen on 2026-12-10 (PhpStorm 2026.3.1, a Next.js 16.5.1 dev server with Turbopack, Chrome 159; one click handler, line 10 its first statement, line 14 after an `await`):

  | Breakpoints when the session started | Added afterwards with `dw debug break` | Click | Result |
  | --- | --- | --- | --- |
  | line 10 and line 14 | none | one | paused at 10, then at 14 (6 runs of 6) |
  | none | line 10 and line 14 | one | paused at 14 only, never at 10 (2 runs); a page reload did not change it |
  | none | line 10, then 11, then 14 | one each | no pause at all (1 run, in an IDE that had been through a stuck dialog before) |
  | line 10 | line 14 while paused at 10, then line 12 while running | two | paused at 14, then on the next click at 10, 12 and 14 (1 run) |
  | line 10 | line 14 while running | one | paused at 10 only (1 run) |

  In every run the IDE set the breakpoint with an id, listed it as enabled and reported no breakpoint error. A breakpoint added in a file the page loaded later (after a navigation) did pause.

- PhpStorm debugs a Chrome **it opens itself**. `attach` has the IDE write a "JavaScript Debug" run configuration (`.idea/runConfigurations/dw_debug_page.xml`, named `dw debug: <origin>`) and starts it; `dw debug end` deletes the file, unless the user changed the configuration in the IDE since (then it is theirs: it stays, and the next `attach` changes its address alone). Do not run `dw debug browser` for PhpStorm: while that browser runs, `attach` is refused (`DEBUG_BROWSER`). (PhpStorm's "Attach to Node.js/Chrome" type attaches to a port but never pauses a page.)
- Give `--url` an address without a credential in it: it is written into that file for as long as the session runs.
- That Chrome keeps its profile per origin, so a login survives from one session to the next. One session per origin: a second `attach` on an origin a session already debugs is refused (`DEBUG_STATE`), and so is a second session of one run configuration.
- With page sessions in two projects, each session keeps the Chrome its IDE opened (`show` pictures it, `dw debug cookie` sends to it), and `dw debug status` names the one attached last as the Debug browser; after `dw debug end <name>` of that session it names the other session's Chrome while that runs.
- **The IDE asks before it starts, and the user answers**: a dialog "Confirm Command Execution" with Deny / Allow, on every start. It is the IDE asking a person whether an agent may run this configuration, so the agent does not press it: `dw say` that PhpStorm asks, and let the user press Allow (`attach` waits up to 75 s and says so first). A user who does not want the question switches on "Run shell commands or run configurations without confirmation (brave mode)" in Settings | Tools | MCP Server; that is theirs to decide. Bring the IDE to the front before `attach` (`$DW front`), so the dialog is where the user looks.
- A Chrome the IDE left open from an earlier session of the same address is closed by `attach` before it starts, and by `dw debug end` after it stopped the session (PhpStorm does not always close it, and then stops the next start at a dialog "Another Browser Process Is Already Running" and answers nothing until it is closed). `attach` looks for it among the profiles of the IDE it attaches to alone (PhpStorm and WebStorm give one origin the same profile name, and the other IDE's Chrome may be one the user debugs in), and `end` closes the Chrome on the profile folder recorded with the session. The Chrome recorded for a session is looked for the same way: one on another IDE's profile of that name is never taken for the session's. Lock files a killed Chrome left in that profile are removed the same way.
- Open a project in an IDE that runs already with the IDE's launcher (`phpstorm <dir>`); `open -a PhpStorm --args <dir>` reaches only an IDE that is not running yet.
- The IDE's MCP server must be on: Settings | Tools | MCP Server. dw looks for it at `DW_DEBUG_MCP_URL`, else at the port `mcpServerPort` of the IDE's settings, else at the IDE's default (PhpStorm 64442). It never probes other ports.
- `DEBUG_AUTH` (401 or 403): the endpoint wants a header. Copy the HTTP Stream config from Settings | Tools | MCP Server: its url goes into `DW_DEBUG_MCP_URL`, its headers as one JSON object into a file of mode 0600 named by `DW_DEBUG_MCP_HEADERS_FILE`. (PhpStorm also has a restricted listener on another port that always answers 401.)
- WebStorm has no Debugger MCP Toolset: use PhpStorm, or Cursor with the bridge.

### PhpStorm: PHP on the server

```bash
$DW debug attach be --ide phpstorm --project <dir> --config "<the PHP Remote Debug configuration's name>" --hold-limit 50 \
  --break app/Http/Controllers/CartController.php:42
$DW debug cookie XDEBUG_SESSION=<IDE key> --url http://localhost:8080
```

- The user makes the "PHP Remote Debug" run configuration once (its server, its path mappings, its IDE key). dw does not install or configure Xdebug.
- The trigger cookie's value is the configuration's IDE key (`session_id`; `PHPSTORM` by default). Set it in the browser the requests come from, so attach the page session first: `dw debug cookie` sets it in the Chrome of the session whose page has the origin of `--url`, else in the one Debug browser there is (the Chrome an IDE opened for a page session, or the one `dw debug browser` opened). With page sessions on two origins and an address of neither (the server's, as above), it is refused and lists the sessions with their origins: name the one with `--session <name>`. A session whose Chrome dw knows nothing of (`attach` did not find it and said so, or did not finish) takes no cookie, and the cookie for its page goes to no other browser: the command fails with `DEBUG_BROWSER`, so end that session and attach it again. The cookie goes only to the process dw recorded for that browser, while it still listens on its debugging port: the browser on that port is asked for its own process first, and one that names another, or none, gets nothing (`DEBUG_BROWSER`). The journal names a cookie, never its value.
- A cookie whose value is a credential (a login's session cookie): give its name alone and the value on standard input, `printf '%s' "$value" | $DW debug cookie SID --url http://localhost:8080` (or `< file`). The value is then no argument of `dw` or of Node, which the process list shows; dw never prints it.
- After a `resume` the session stays `running` when the request ends: it listens for the next request.

### Cursor or VS Code: the Debug MCP Bridge

```bash
$DW debug browser http://localhost:3000/          # a Chrome of its own, with a debugging port
$DW debug attach fe --ide cursor --project <dir> --config @chrome --break src/CartForm.tsx:31
```

- **Not seen to work end to end yet**: on Cursor 3.34.3 the bridge answered, but its launch of the attach did not get past the editor (issue 51). PhpStorm is the path that was checked live.
- `dw debug browser <url>` again, for another page of the origin the Debug browser is on, takes the open Debug browser there (its tab of that origin; with several, the one dw sent there last) and names it as before; nothing is started. Nothing is loaded again: a tab that is on the page already stays as it is, and so does the browser when the page is the one dw sent it to last and a tab of the origin is open. With no tab of that origin left, it opens a new tab and takes that one to the page: a tab of another origin stays where it is. A page Chrome could not load, in the origin's tab or in a new one, fails with `DEBUG_BROWSER` and Chrome's reason, and is not recorded: ask again once the app answers. An address of another origin is refused: `dw debug end` first.
- The editor needs the extension `laststance.vscode-debug-mcp-bridge` and its server running: "Debug MCP Bridge: Start Server" in the Command Palette (`DEBUG_IDE` says so when it does not answer).
- The bridge tracks one debug session per editor window: a second `attach` with a bridge IDE is refused (`DEBUG_STATE`).
- `--config <name>` starts a configuration of `launch.json` by its name.
- A launch the bridge took is a session: `attach` records it and keeps its breakpoints even when a look at the bridge's state right after fails, and the next `dw debug wait` says what it does. A launch it did not answer within 30 s is looked at in the bridge's state (`/state` alone, not the call stack): a session that runs or sits paused there is the one it started; with none, `attach` fails with `DEBUG_IDE` naming the request that hung. A session the editor debugged before the launch is never taken for dw's own: `attach` looks at the bridge's state before the launch too, and when something ran there and the launch got no answer it fails with `DEBUG_IDE` (look in the editor).

## Values

The code on the page comes from the session's project only: a Pause in a file elsewhere lists its values under its position. It is the file as `show` read it at the Pause, once: a change to the file while the picture is taken does not move the values to another statement.

`show` puts at most six values on the Note and the page: first each `--values` entry (a name, a dotted path like `cart.items`, or an expression; entries are separated by commas, and a comma inside brackets or quotes belongs to its expression), then the names on the paused line.

- PhpStorm lists no values for a JavaScript frame, so dw evaluates the names on the line; a name that is no value there is passed over. Name what matters with `--values`.
- A value whose name sounds like a secret (`token`, `secret`, `passw`, `pass`, `pwd`, `credential`, `auth`, `authorization`, `cookie`, `api_key`, `access_key`, `private_key`, `session`) is shown as `•••`, and so are a field of that kind inside a value's preview (`body = Object {password: •••}`) and every secret-shaped text, in the values and in the code around the paused line (a private key in the source is masked from its first line to its last). PHP's superglobals are never picked unasked; `$_ENV`, `$_SERVER`, `$_COOKIE` and `$_SESSION` are masked even when asked for.
- **The picture is not masked.** It is the browser window `dw debug layout` was given (without a layout: the largest window of the session's own browser), nothing that lies over it, and it shows what the page shows: look at each one before a Handout is shared. A browser window that is not on screen gets no picture, and neither does a `show --no-page` (only the page holds it).

## The Hold limit

A paused server holds its request, and something in front of it gives up after a while: a reverse proxy's read timeout is the usual one (nginx: 60 s by default). Tell `attach` with `--hold-limit SECONDS`. `show` then prints how long is left when it is done, and a `resume` that comes too late warns with `DEBUG_HOLD` (the request may have timed out; the session runs on all the same). Two ways around it:

- raise the timeout for the Walkthrough, or
- `dw debug resume <name> --keep-note` within the limit, and let the user read the Note and the page afterwards.

## The browser beside the IDE

`dw debug layout` gives the browser 42% of the screen's width (`--browser PERCENT`) and leaves a strip under it for the Note (`--note PERCENT`). An app that switches to its phone layout at that width keeps its desktop layout when the page is zoomed out (`⌘-` in the browser).

A click sent through accessibility (`dw ad click` by ref) on a page's button returned at once although its handler paused at a breakpoint (Chrome 159). Should one not return, send that click with `dw click-xy`.

`dw debug layout` reads each window's size back and places it again when the app dropped the resize (PhpStorm does, right after a move); a window that still has another size is named on standard error, and the command exits 1 (the Note's strip may be covered: try another `--browser` percent). The Note's place changes only once every window took its frame: after a window that kept its own size, or a layout the gate ended, the Note goes where the layout before put it (nowhere in particular when there was none).

## Exit statuses and error codes

`0` done, `75` not yet (`wait` ran out: `running <names>`; or the user is typing or sent a message), `130` the user pressed stop, `3` the HUD is closed, `1` failed: `dw: DEBUG_<CODE> <what and how to fix it>`, a usage error (`dw: debug …`), or `stopped <name>` from a `wait` on a session that has ended:

| Code | Cause |
| --- | --- |
| `DEBUG_NODE` | no Node 22 or newer, or `packages/debug/dist/debug.mjs` is missing |
| `DEBUG_IDE` | the IDE's API does not answer (not running, no answer within the time, or it closed the connection), refused the request, or lacks a tool or a property the command sends (the message names it) |
| `DEBUG_AUTH` | the IDE's API answered 401 or 403, or the headers file is not mode 0600 or holds a header HTTP cannot carry |
| `DEBUG_CONFIG` | the run configuration does not exist, the IDE started no session (its dialog was not answered), the session failed to start, or `.idea/runConfigurations/dw_debug_page.xml` holds a configuration that is not as dw wrote it |
| `DEBUG_BREAKPOINT` | a file is missing, a line is past the end of its file, or the IDE refused to set or remove a breakpoint; at `dw debug end <name> --forget`: the breakpoints that may be left in the IDE (remove them there) |
| `DEBUG_STATE` | the command needs a paused session and it is not paused; the session name is unknown or taken; the session's record has no debugger session (run `dw debug end <name>`); a session already debugs that page origin or runs that configuration (one of dw's, or one started in the IDE); `dw debug end` could not end a session and kept its record, the `attach` of that name still runs, or the IDE runs the configuration of a record without a debugger session; `sessions.json` cannot be read; or another `dw debug` command held `state.lock` in the state folder for more than 5 s (the message names its pid; a lock left by a command that was killed is taken over) |
| `DEBUG_BROWSER` | Chrome did not open its debugging port within 15 s, the command needs a Debug browser (or `--url`) and has none, a PhpStorm page session was asked for while the Debug browser dw opened still runs (`dw debug end` first: PhpStorm opens its own); `dw debug browser` while the Debug browser runs on another origin or is the Chrome an IDE opened, with no free port from 9222 to 9229 (or a taken `--port`), or with no Chrome at `--chrome`; the Debug browser no longer owns its debugging port (or the browser there names another process than the one dw checked), Chrome could not load the page `dw debug browser` was sent to, or a Chrome did not quit; `dw debug cookie` without `--session` when the address is the page of none or several of the Debug browsers, with a `--session` that has none, or for a session whose Chrome dw knows nothing of |
| `DEBUG_HOLD` | a warning, not a failure: the session stayed paused longer than its Hold limit |

## What it leaves behind

- `~/.local/state/desktop-walkthrough/debug/`: the state of the sessions (removed by `dw debug end`) and `chrome-profile/`, the profile of the Debug browser dw opens (kept for its login; `dw debug end --forget-browser` removes it). Every install of dw on the Mac (the Claude Code plugin, the Antigravity plugin) shares this folder: update them together. An older dw cannot read what a newer one writes there (a record without a debugger session) and fails with `DEBUG_STATE` until the newer one's `dw debug end` removed it.
- A breakpoint that was there before `dw debug break` stays the user's: dw removes only the ones it set, by the id the IDE gave each (after an IDE restart, when the IDE lists them as the user's, only one that still sits where dw set it). One of dw's that the user removed in the IDE is set again when it is asked for again. A `dw debug break` (or `attach --break`) whose request to the IDE fails midway removes what it had set; one the IDE does not let it remove is named in the failure (`may remain in the IDE, remove them there: a.ts:3`).
- Nothing in the project: the run configuration file dw has PhpStorm write for a page session (`.idea/runConfigurations/dw_debug_page.xml`) goes at `dw debug end`, and at once when the session did not start (then only while it is exactly as that `attach` wrote it: an address changed while the start waited keeps it). A file the user changed in the IDE is theirs and stays; its address alone is dw's own (each `attach` rewrites it for the page it is given), so a file with only another address still goes.
- Nothing in the IDE's MCP server: each command ends the MCP sessions it opened (one that was still being opened when the command ended is left to expire).
- The Pauses' pictures: in the record's `images/`; the Explainer's own copies go at `dw end` and come back at `dw resume`.
- In a project where `dw debug end` did not run: `.idea/runConfigurations/dw_debug_page.xml`. Run `dw debug end`: it removes the file as dw wrote it and keeps one changed in the IDE. Delete the file by hand only when the session's record is gone and the file holds nothing of yours.
