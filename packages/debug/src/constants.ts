/** Numbers and fixed texts of `dw debug`. One place, so a limit is changed once. */

/** The MCP protocol version this client asks for at `initialize`. */
export const MCP_PROTOCOL_VERSION = '2025-06-18'
/** How long one call to an IDE's API may take before it is given up. */
export const IDE_CALL_TIMEOUT_MS = 30_000
/** How many breakpoints one `xdebug_set_breakpoints` or `xdebug_remove_breakpoints` call takes (the tools' own limit). */
export const BREAKPOINTS_PER_CALL = 50
/** How many pages of tools a server may list before dw gives up on it (PhpStorm lists its 90 tools on one). */
export const TOOL_LIST_MAX_PAGES = 50
/** The largest source file `dw debug show` reads for the code around a paused line. */
export const SOURCE_MAX_BYTES = 4 * 1024 * 1024
/** How long the request that ends an MCP session may take: the command is over, and nothing waits on it. */
export const MCP_CLOSE_TIMEOUT_MS = 1000
/** How much longer than its own `timeout` a waiting tool call may take before the HTTP request is given up. */
export const IDE_WAIT_GRACE_MS = 15_000
/**
 * How much longer than the time left of a wait one request of it may take, so that the IDE's own
 * answer to a wait that ran out still arrives: a 10 s slice of `dw debug wait` returns within about
 * 12 s even when the IDE stops answering.
 */
export const WAIT_ANSWER_MARGIN_MS = 2_000
/** How long `xdebug_start_debugger_session` may wait for the session. */
export const SESSION_START_TIMEOUT_MS = 60_000
/**
 * The built-in MCP server's port when the IDE's settings file names none: 64342 plus an offset of the
 * IDE's own (`getPortOffset` in intellij.mcpserver.jar of the 2026.3.1 builds; PhpStorm's answered
 * there on the owner's Mac on 2026-12-09).
 */
export const JETBRAINS_DEFAULT_MCP_PORTS = { phpstorm: 64442, webstorm: 64542 } as const
/** The Debug MCP Bridge's port when `VSCODE_DEBUG_PORT` is not set. */
export const BRIDGE_DEFAULT_PORT = 7779
/** How often the bridge backend asks `/state` while it waits for a pause. */
export const BRIDGE_POLL_INTERVAL_MS = 250
/** The bridge tracks one debug session per editor window: this is its id. */
export const BRIDGE_SESSION_ID = 'active'

/** How often `get_run_configurations` is asked for a configuration dw has just written. */
export const RUN_CONFIG_POLL_INTERVAL_MS = 500
/** How long the IDE gets to list a configuration dw has just written. */
export const RUN_CONFIG_WAIT_MS = 10_000

/** The debugging ports `dw debug browser` tries, in order, when none is given. */
export const BROWSER_FIRST_PORT = 9222
export const BROWSER_LAST_PORT = 9229
/** How long Chrome gets to open its debugging port. */
export const BROWSER_START_WAIT_MS = 15_000
export const BROWSER_POLL_INTERVAL_MS = 250
export const DEFAULT_CHROME_APP = '/Applications/Google Chrome.app'
/** How long a Chrome gets to answer `Browser.close` on its debugging port. */
export const BROWSER_CLOSE_TIMEOUT_MS = 5_000

/**
 * The Chrome a JetBrains IDE opens for a page session, when it is still there afterwards
 * (`ideBrowser.ts`). Its profile folder starts with this for every configuration dw makes
 * (`dw debug: <origin>`): no other profile is dw's to touch.
 */
export const DW_IDE_PROFILE_PREFIX = 'JavascriptDebugType_dw_debug_'
/** After `STOP`, how long the IDE gets to close its Chrome itself before dw closes it. */
export const IDE_BROWSER_OWN_CLOSE_WAIT_MS = 3_000
/** How long that Chrome gets to go after it was asked through its debugging port, then after SIGTERM. */
export const IDE_BROWSER_CLOSE_WAIT_MS = 5_000
export const IDE_BROWSER_TERMINATE_WAIT_MS = 2_000
export const IDE_BROWSER_POLL_INTERVAL_MS = 250

/** How long one `dw debug end` takes at most, for all its sessions together: within a tool call's two minutes. */
export const END_BUDGET_MS = 90_000

/** `dw debug wait --timeout`: its default and its ceiling (a foreground tool call returns within about 100 s). */
export const WAIT_DEFAULT_SECONDS = 60
export const WAIT_MAX_SECONDS = 90

/** How many values a Note and a page show at most. */
export const MAX_SHOWN_VALUES = 6
/** The longest value line; a longer one is cut to one character less and an ellipsis. */
export const VALUE_LINE_MAX_CHARS = 80
/** What a value whose name says it is a secret is replaced with (the mark `maskSecrets` uses). */
export const SECRET_MASK = '•••'
/** How many names of the paused line are asked of the evaluator at most, where a debugger lists no values. */
export const MAX_EVALUATED_NAMES = 12
/** What a value the debugger could not read is shown as. */
export const UNREADABLE_VALUE = '(not readable here)'
/** Lines of code shown before and after the paused line. */
export const EXCERPT_CONTEXT_LINES = 6
/** A `--meaning` file longer than this gets a warning: a Note is a few sentences. */
export const NOTE_MEANING_MAX_BYTES = 1200
/** The width of a Pause page's picture. */
export const PICTURE_WIDTH_PX = 860
/** How many lines of the IDE's output a failed start prints. */
export const FAILED_START_OUTPUT_LINES = 20

/** `dw debug layout`: the default shares, in percent, and what it accepts. */
export const LAYOUT_BROWSER_DEFAULT_PERCENT = 42
export const LAYOUT_NOTE_DEFAULT_PERCENT = 36
export const LAYOUT_MIN_PERCENT = 10
export const LAYOUT_MAX_PERCENT = 90
/** The Note's anchor sits this far under the browser's lower edge. */
export const NOTE_ANCHOR_GAP_PX = 8
/** The Note is this much narrower than the browser (11 pt of margin on each side). */
export const NOTE_SIDE_MARGINS_PX = 22

/** Folder and file modes of the state under `$DW_HOME/debug`: the owner alone. */
export const STATE_DIR_MODE = 0o700
export const STATE_FILE_MODE = 0o600
/** How long a command waits for `state.lock` while another holds it (held around file reads and writes only). */
export const STATE_LOCK_WAIT_MS = 5_000
/** How often a command that waits for `state.lock` looks again. */
export const STATE_LOCK_POLL_MS = 10
