import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import os from "node:os";
import { fileURLToPath } from "node:url";
import net from "node:net";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
// ../../hooks/secrets.ts
/**
* Secrets never reach the HUD: every text the Bridge writes for it passes {@link maskSecrets}. They
* never reach a Handout either: `dw handout` stops on any {@link findSecrets} finds in a page.
*
* Why it is a file of its own: the feed, the status line and the Mirror's documents are written by
* different parts of the Bridge, and all of them must hide the same values the same way; the Handout
* builder (packages/handout) bundles this file at build time, so an export refuses what the Mirror hides.
*
* The shapes are those of the `secret-guard` plugin (github.com/laststance/claude-plugins, the file
* plugins/secret-guard/hooks/constants.ts). That plugin keeps the same values out of the conversation
* itself: it refuses a shell command that spells one out and masks them in what tools return, so with
* it installed most of what reaches the Bridge is masked already. What the person types is not, and
* not everyone has the plugin, so the Bridge masks on its own. A hooks module may import only its
* own files: the list here is a copy, and a change to one is made in the other too.
*/
/** What a masked value is replaced with. A prefix or a name that says what it was stays in front of it. */
var MASK = "•••";
/** A value that stands for a secret without being one: a variable, a command substitution, a placeholder. */
var REFERENCE = "(?![$`{<%])";
/**
* A name that ends in `token` and is no secret: the place to continue a listing from
* (`nextPageToken`, `continuation_token`, `sync-token`).
*/
var NOT_A_PAGE_TOKEN = "(?![A-Za-z0-9_.-]*(?:page|next|continuation|cursor|sync)[_-]?token\\b)";
/** The characters a value takes in a link's query. Anything else (a bracket, a pipe) is code, not a link. */
var URL_VALUE = "[A-Za-z0-9._~%+/=-]";
/**
* The characters of a value that only its variable's name gives away. A bracket, a dot or a backslash
* means the text is code, which is shown as it is.
*/
var NAMED_VALUE = "[A-Za-z0-9_+/=~@%!^#*-]";
/** A value that looks made by a machine: it has a letter and a digit. Words such as `postgres` or `changeme` do not. */
var mixed = (chars) => `(?=${chars}*\\d)(?=${chars}*[A-Za-z])`;
/**
* A value in a link's query that stands for a secret without being one. A `%` followed by two
* hexadecimal digits is an escaped character of the value itself (`%2B` is `+`, which a signature
* may begin with); any other `%` starts a placeholder (`%s`, `%TOKEN%`).
*/
var URL_REFERENCE = "(?![$`{<]|%(?![0-9A-Fa-f]{2}))";
/** The characters of an Authorization header's credential. */
var CREDENTIAL = "[A-Za-z0-9._~+/=-]";
/**
* A credential of sixteen characters or more, taken up to its last character that is no full stop:
* a full stop after it ends the sentence, and stays readable. The sixteen are counted with that full
* stop, as they were when it was masked too, so a token of fifteen characters that ends a sentence
* is still a credential.
*/
var LONG_CREDENTIAL = `(?=${CREDENTIAL}{16})${CREDENTIAL}*[A-Za-z0-9_~+/=-]`;
/**
* A credential that looks made by a machine: it has a digit, or, letters alone, two capitals at most
* one small letter apart beside small letters (random letters, `AbCd`, `dXNl`). A word of prose after
* `Bearer` has neither, and neither has a camelCase placeholder (`YourGitHubTokenHere`), whose capitals
* each start a word. Each look reads the credential once from where it starts, so a long run of
* letters costs as much as reading it, never its square.
*/
var machineMade = `(?:(?=${CREDENTIAL}*\\d)|(?=${CREDENTIAL}*?[A-Z][a-z]?[A-Z])(?=[A-Z0-9._~+/=-]*[a-z]))`;
/**
* The credential of an explicit `Authorization: Basic` header, at any length: base64 of
* `user:password`, whole groups of four with their padding, and not followed by more of a word (a
* full stop that ends the sentence may follow).
* `a:b` encodes to four characters, so no length floor applies. It must look encoded (a digit, `+`,
* `/` or `=`, or, letters alone, two capitals at most one small letter apart beside small letters):
* a word of prose (`Basic auth`, `Basic Auth`, `Basic AuthData`) does not.
*/
var BASIC_CREDENTIAL = "(?:(?=[A-Za-z]*[0-9+/=])|(?=[A-Za-z0-9+/]*?[A-Z][a-z]?[A-Z])(?=[A-Z0-9+/=]*[a-z]))(?:[A-Za-z0-9+/]{4}){1,256}(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?(?![A-Za-z0-9_~+/=-]|\\.[A-Za-z0-9._~+/=-])";
/**
* Whether the credential of an `Authorization: Basic` header is base64 of `user:password`: printable
* characters with a colon among them. Either side of the colon may be empty: a token is sent as
* `:token` or as `token:` where there is no user name or no password. A credential of letters alone
* that does not look encoded (`YjphYmdh`) is one all the same, and a word of prose (`auth`,
* `AuthData`) decodes to no such pair. Called for the shape `authorization-header` that goes by what
* the credential decodes to.
*
* @param credential - The header's credential: whole groups of four base64 characters, padded or not.
* @returns Whether it decodes to a user name, a colon and a password.
*
* @example
* decodesToUserAndPassword('YjphYmdh') // true: `b:abga`
* decodesToUserAndPassword('OmlhYmdh') // true: `:iabga`, no user name
* decodesToUserAndPassword('AuthData') // false
*/
function decodesToUserAndPassword(credential) {
	try {
		return /^[\x20-\x7e]*:[\x20-\x7e]*$/.test(atob(credential));
	} catch {
		return false;
	}
}
/** A word as a pattern that matches it in any case (HTTP header names and schemes are case-insensitive). */
var anyCase = (word) => word.replace(/[A-Za-z]/g, (letter) => `[${letter.toUpperCase()}${letter.toLowerCase()}]`);
/**
* The shapes a secret takes in text, each with what is shown in its place (`$1`, `$2` are the
* pattern's groups), in the order they are applied: a later one never matches what an earlier one left.
*
* Why it exists: the Mirror shows every command and result of the Session, and a signed
* email-verification link once reached it inside a command. A reference such as `$TOKEN`,
* `"$(op read …)"` or `op://…` does not match, so a command that fetches a secret stays readable.
* Shapes that go only by a name (`PASSWORD=`, `"token":`) ask for a value that looks made by a
* machine, so a local `POSTGRES_PASSWORD=postgres` stays readable. Applied by {@link maskSecrets};
* searched by {@link findSecrets}, which reports a shape by its name (the first element), a stable
* word a message can print where the value must not be.
*/
var SECRET_PATTERNS = [
	[
		"private-key",
		/-----BEGIN ([A-Z ]*)PRIVATE KEY-----[\s\S]*?-----END \1PRIVATE KEY-----/g,
		`-----BEGIN $1PRIVATE KEY-----${MASK}-----END $1PRIVATE KEY-----`
	],
	[
		"private-key-head",
		/-----BEGIN ([A-Z ]*)PRIVATE KEY-----[A-Za-z0-9+/=\s]{40,}/g,
		`-----BEGIN $1PRIVATE KEY-----${MASK}`
	],
	[
		"authorization-header",
		new RegExp(`\\b(?:(${anyCase("Bearer")})[ \\t]+${REFERENCE}${machineMade}${LONG_CREDENTIAL}|(${anyCase("Authorization")}:[ \\t]*${anyCase("Basic")})[ \\t]+${REFERENCE}(?:${BASIC_CREDENTIAL}|${machineMade}${LONG_CREDENTIAL}))`, "g"),
		`$1$2 ${MASK}`
	],
	[
		"authorization-header",
		new RegExp(`\\b(${anyCase("Authorization")}:[ \\t]*${anyCase("Basic")})[ \\t]+${REFERENCE}((?:[A-Za-z0-9+/]{4}){1,256}(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?)(?![A-Za-z0-9_~+/=-]|\\.[A-Za-z0-9._~+/=-])`, "g"),
		`$1 ${MASK}`,
		(groups) => decodesToUserAndPassword(groups[2] ?? "")
	],
	[
		"json-web-token",
		/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
		`eyJ${MASK}`
	],
	[
		"prefixed-api-key",
		/\b(gh[pousr]_|npm_|hf_|gsk_|r8_|lin_api_|ntn_|sbp_|phx_|shp(?:at|ss|ca|pa)_|whsec_|(?:sk|rk)_(?:live|test)_|tvly-(?:dev-)?|xai-|pplx-|dop_v1_)[A-Za-z0-9]{20,}/g,
		`$1${MASK}`
	],
	[
		"prefixed-api-key-with-dashes",
		/\b(sk-(?:ant-|proj-|svcacct-)?|github_pat_|glpat-|xox[abeprs]-|ops_eyJ|sntry[su]_|figd_)([A-Za-z0-9_-]{20,})/g,
		`$1${MASK}`,
		(groups) => /\d/.test(groups[2] ?? "")
	],
	[
		"short-prefix-api-key",
		/\b(AIza(?=[0-9A-Za-z_-]{35})|ya29\.(?=[A-Za-z0-9._-]{30})|SG\.(?=[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16})|re_(?=[A-Za-z0-9]{6,}_[A-Za-z0-9]{16}))[A-Za-z0-9._-]{16,}/g,
		`$1${MASK}`
	],
	[
		"aws-access-key-id",
		/\b(AKIA|ASIA)[0-9A-Z]{16}\b/g,
		`$1${MASK}`
	],
	[
		"webhook-url",
		/(https:\/\/hooks\.slack\.com\/services\/T[A-Z0-9]+\/B[A-Z0-9]+\/|https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/)[A-Za-z0-9_-]{20,}/g,
		`$1${MASK}`
	],
	[
		"signed-url-parameter",
		new RegExp(`([?&]${NOT_A_PAGE_TOKEN}[A-Za-z0-9_.-]*(?:signature|sig|token|api[_-]?key|secret|password|passwd|credentials?)=)${URL_REFERENCE}${mixed(URL_VALUE)}${URL_VALUE}{16,}`, "gi"),
		`$1${MASK}`
	],
	[
		"connection-string-password",
		new RegExp(`(\\b[a-z][a-z0-9+.-]{0,31}:\\/\\/[^\\s:@/]+:)${REFERENCE}${mixed("[^\\s@/]")}[^\\s@/]{8,}(@)`, "gi"),
		`$1${MASK}$2`
	],
	[
		"secret-variable",
		new RegExp(`\\b(?![A-Za-z0-9_]*(?:PAGE|NEXT|CONTINUATION|CURSOR|SYNC)_?TOKEN=)([A-Za-z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|ACCESS_KEY|PRIVATE_KEY|CREDENTIALS?))=(["']?)${REFERENCE}${mixed(NAMED_VALUE)}${NAMED_VALUE}{12,}\\2(?=$|[\\s;&|)\\]},])`, "gm"),
		`$1=$2${MASK}$2`
	],
	[
		"json-secret-field",
		new RegExp(`("${NOT_A_PAGE_TOKEN}[A-Za-z0-9_.-]*(?:api[_-]?key|private[_-]?key|token|secret|password|passwd|credentials?)"\\s*:\\s*")${REFERENCE}${mixed("[^\"\\s]")}[^"\\s]{12,}(")`, "gi"),
		`$1${MASK}$2`
	]
];
/**
* Hide every literal secret in a text shown on the HUD (see {@link SECRET_PATTERNS}).
*
* Called by {@link pushFeed} for every mirror entry, by the `tool.call` hook for the status line and
* by the Mirror's row builder, so no path to the screen skips it.
*
* @param text - A prompt, an agent message, a tool call or its result.
* @returns The same text with each secret value replaced by `•••`.
*
* @example
* maskSecrets('open https://app.test/verify?expires=1&signature=0f3a9c…') // '…&signature=•••'
*/
function maskSecrets(text) {
	return SECRET_PATTERNS.reduce((shown, [, pattern, replacement, accepts]) => {
		if (accepts === void 0) return shown.replace(pattern, replacement);
		return shown.replace(pattern, (...found) => {
			const groups = found.slice(0, found.findIndex((part) => typeof part === "number")).map((part) => typeof part === "string" ? part : "");
			if (!accepts(groups)) return groups[0] ?? "";
			return replacement.replace(/\$(\d)/g, (_reference, group) => groups[Number(group)] ?? "");
		});
	}, text);
}
// src/backend.ts
/**
* A failure of `dw debug` with its stable code.
*
* Thrown by the backends, the state files and the commands; `cli.ts` prints it as
* `dw: <code> <message>` on standard error and exits 1.
*
* @example
* ```ts
* throw new DebugError('DEBUG_STATE', 'no session named fe: dw debug status lists them')
* ```
*/
var DebugError = class extends Error {
	code;
	constructor(code, message) {
		super(message);
		this.code = code;
		this.name = "DebugError";
	}
};
/**
* A `setBreakpoints` that failed midway and could not take back what it had set before the failure:
* `left` are those breakpoints, still in the IDE, and no record of dw's names them.
*
* Thrown by the backends' `setBreakpoints`; `cli.ts` names `left` the way the command names places.
*
* @example
* ```ts
* throw new LeftBreakpointsError(failure, [{ id: 'bp-1', position: { filePath: '/web/a.ts', line: 3 } }], 'the IDE')
* // message: "<failure's message>; the breakpoints set before it could not be taken back, remove them in the IDE: /web/a.ts:3"
* ```
*/
var LeftBreakpointsError = class extends DebugError {
	failure;
	left;
	/**
	* @param failure - What made the placement fail.
	* @param left - The breakpoints it set before and could not remove again.
	* @param where - Where the user removes them: `the IDE`, `the editor`.
	*/
	constructor(failure, left, where) {
		super(failure.code, `${failure.message}; the breakpoints set before it could not be taken back, remove them in ${where}: ${left.map(({ position }) => `${position.filePath}:${position.line}`).join(", ")}`);
		this.failure = failure;
		this.left = left;
		this.name = "LeftBreakpointsError";
	}
};
// src/constants.ts
/** Numbers and fixed texts of `dw debug`. One place, so a limit is changed once. */
/** The MCP protocol version this client asks for at `initialize`. */
var MCP_PROTOCOL_VERSION = "2025-06-18";
/** How long one call to an IDE's API may take before it is given up. */
var IDE_CALL_TIMEOUT_MS = 3e4;
/** The largest source file `dw debug show` reads for the code around a paused line. */
var SOURCE_MAX_BYTES = 4194304;
/** How long the request that ends an MCP session may take: the command is over, and nothing waits on it. */
var MCP_CLOSE_TIMEOUT_MS = 1e3;
/** How much longer than its own `timeout` a waiting tool call may take before the HTTP request is given up. */
var IDE_WAIT_GRACE_MS = 15e3;
/**
* How much longer than the time left of a wait one request of it may take, so that the IDE's own
* answer to a wait that ran out still arrives: a 10 s slice of `dw debug wait` returns within about
* 12 s even when the IDE stops answering.
*/
var WAIT_ANSWER_MARGIN_MS = 2e3;
/** How long `xdebug_start_debugger_session` may wait for the session. */
var SESSION_START_TIMEOUT_MS = 6e4;
/**
* The built-in MCP server's port when the IDE's settings file names none: 64342 plus an offset of the
* IDE's own (`getPortOffset` in intellij.mcpserver.jar of the 2026.3.1 builds; PhpStorm's answered
* there on the owner's Mac on 2026-12-09).
*/
var JETBRAINS_DEFAULT_MCP_PORTS = {
	phpstorm: 64442,
	webstorm: 64542
};
/** The Debug MCP Bridge's port when `VSCODE_DEBUG_PORT` is not set. */
var BRIDGE_DEFAULT_PORT = 7779;
/** The bridge tracks one debug session per editor window: this is its id. */
var BRIDGE_SESSION_ID = "active";
/** How long the IDE gets to list a configuration dw has just written. */
var RUN_CONFIG_WAIT_MS = 1e4;
/** The debugging ports `dw debug browser` tries, in order, when none is given. */
var BROWSER_FIRST_PORT = 9222;
var BROWSER_LAST_PORT = 9229;
/** How long Chrome gets to open its debugging port. */
var BROWSER_START_WAIT_MS = 15e3;
/** How long a Chrome gets to answer `Browser.close` on its debugging port. */
var BROWSER_CLOSE_TIMEOUT_MS = 5e3;
/** After `STOP`, how long the IDE gets to close its Chrome itself before dw closes it. */
var IDE_BROWSER_OWN_CLOSE_WAIT_MS = 3e3;
/** How long one `dw debug end` takes at most, for all its sessions together: within a tool call's two minutes. */
var END_BUDGET_MS = 9e4;
/** What a value whose name says it is a secret is replaced with (the mark `maskSecrets` uses). */
var SECRET_MASK = "•••";
/** What a value the debugger could not read is shown as. */
var UNREADABLE_VALUE = "(not readable here)";
/** A `--meaning` file longer than this gets a warning: a Note is a few sentences. */
var NOTE_MEANING_MAX_BYTES = 1200;
/** How long a command waits for `state.lock` while another holds it (held around file reads and writes only). */
var STATE_LOCK_WAIT_MS = 5e3;
// src/utils/escapeHtml.ts
/**
* Escapes a text for HTML or XML, in an attribute or between tags; the Pause page uses it for a title
* in an `alt` and for a frame's label (`<anonymous>` would otherwise be read as a tag), the run
* configuration for a page's address.
*
* @param text - Any text.
* @returns The text with `&`, `<`, `>` and `"` as entities.
* @example
* escapeHtml('<anonymous> & "x"') // => '&lt;anonymous&gt; &amp; &quot;x&quot;'
*/
function escapeHtml(text) {
	return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
// src/utils/isRecord.ts
/**
* Tells a JSON object from every other JSON value; the backends and the state files call it before
* they read a key of something an IDE or a file returned.
*
* @param value - Any parsed JSON value.
* @returns
* - `true` for an object that is not an array and not `null`
* - `false` otherwise
* @example
* isRecord({ state: 'paused' }) // => true
* isRecord(['paused'])          // => false
*/
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
// src/configs.ts
/**
* Where an IDE's debugger API is and what an attach to the Debug browser looks like in each IDE:
* the endpoint of the built-in MCP server (PhpStorm, WebStorm), its extra headers, the run
* configuration dw writes for PhpStorm, and the launch configuration it posts to the bridge.
*/
var IDE_BACKENDS = {
	phpstorm: "jetbrains",
	webstorm: "jetbrains",
	cursor: "vscode-bridge",
	code: "vscode-bridge"
};
/** The product name of each JetBrains IDE's settings and caches folders (`PhpStorm2026.3`). */
var JETBRAINS_PRODUCT_FOLDERS = {
	phpstorm: "PhpStorm",
	webstorm: "WebStorm"
};
/**
* Tells whether `--ide` named an IDE dw debug knows; `cli.ts` calls it on the option's value.
*
* @param name - The option's value.
* @returns
* - `true` for `phpstorm`, `webstorm`, `cursor` and `code`
* - `false` otherwise
* @example
* isIdeName('phpstorm') // => true
* isIdeName('zed')      // => false
*/
function isIdeName(name) {
	return Object.hasOwn(IDE_BACKENDS, name);
}
/**
* Names the Streamable HTTP endpoint of a JetBrains IDE's built-in MCP server; `dw debug attach` and
* `dw doctor` call it before they connect. Nothing is probed: a request to another port of the IDE
* can break it (a POST to PhpStorm's embedded browser's port ended that browser on 2026-12-09).
*
* @param ide - `phpstorm` or `webstorm`.
* @param env - The environment (`DW_DEBUG_MCP_URL` overrides everything).
* @param settingsRoot - Where JetBrains IDEs keep their settings folders.
* @returns
* - `DW_DEBUG_MCP_URL` when it is set
* - Else `http://127.0.0.1:<port>/stream`, the port being `mcpServerPort` of the newest version's
*   `options/mcpServer.xml`, or that IDE's own default when the file names none
* @example
* jetbrainsEndpoint('phpstorm', {}) // => 'http://127.0.0.1:64442/stream'
*/
function jetbrainsEndpoint(ide, env, settingsRoot = path.join(os.homedir(), "Library", "Application Support", "JetBrains")) {
	const override = env["DW_DEBUG_MCP_URL"];
	if (override !== void 0 && override !== "") return override;
	return `http://127.0.0.1:${configuredMcpPort(ide, settingsRoot) ?? JETBRAINS_DEFAULT_MCP_PORTS[ide]}/stream`;
}
/** The `mcpServerPort` of the newest settings folder of `ide`, or `null` when none names one. */
function configuredMcpPort(ide, settingsRoot) {
	const versionFolder = new RegExp(`^${JETBRAINS_PRODUCT_FOLDERS[ide]}(\\d+)\\.(\\d+)$`);
	let folderNames;
	try {
		folderNames = fs.readdirSync(settingsRoot);
	} catch {
		return null;
	}
	const newest = folderNames.flatMap((folderName) => {
		const version = versionFolder.exec(folderName);
		return version === null ? [] : [{
			folderName,
			year: Number(version[1]),
			release: Number(version[2])
		}];
	}).toSorted((left, right) => right.year - left.year || right.release - left.release)[0];
	if (newest === void 0) return null;
	try {
		const settings = fs.readFileSync(path.join(settingsRoot, newest.folderName, "options", "mcpServer.xml"), "utf8");
		const port = /<option\s+name="mcpServerPort"\s+value="(\d+)"/.exec(settings);
		return port === null ? null : Number(port[1]);
	} catch {
		return null;
	}
}
/** A header name HTTP allows (RFC 9110 token). */
var HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
/** A header value HTTP allows: visible ASCII, spaces and tabs (no line break, no NUL, nothing a request cannot carry). */
var HEADER_VALUE = /^[\t\x20-\x7e]*$/;
/**
* Reads the extra request headers for an IDE's MCP server from the file `DW_DEBUG_MCP_HEADERS_FILE`
* names; called once per command that talks to a JetBrains IDE. The file's content is never printed.
*
* @param env - The environment.
* @returns
* - The headers when the variable names a 0600 file holding one JSON object of texts
* - `{}` when the variable is not set
* @throws {@link DebugError} `DEBUG_AUTH` when the file is readable by others, missing, or no such object.
* @example
* mcpHeaders({ DW_DEBUG_MCP_HEADERS_FILE: '/Users/me/.dw-mcp-headers.json' }) // => { Authorization: '…' }
*/
function mcpHeaders(env) {
	const file = env["DW_DEBUG_MCP_HEADERS_FILE"];
	if (file === void 0 || file === "") return {};
	let mode;
	let text;
	try {
		mode = fs.statSync(file).mode & 511;
		text = fs.readFileSync(file, "utf8");
	} catch {
		throw new DebugError("DEBUG_AUTH", `DW_DEBUG_MCP_HEADERS_FILE names a file that cannot be read: ${file}`);
	}
	if (mode !== 384) throw new DebugError("DEBUG_AUTH", `DW_DEBUG_MCP_HEADERS_FILE must be readable by you alone: chmod 600 ${file} (its mode is ${mode.toString(8)})`);
	let parsed;
	try {
		parsed = JSON.parse(text);
	} catch {
		parsed = null;
	}
	const headers = {};
	if (isRecord(parsed)) {
		for (const [headerName, headerValue] of Object.entries(parsed)) if (typeof headerValue === "string") headers[headerName] = headerValue;
	}
	const isSendable = Object.entries(headers).every(([headerName, headerValue]) => HEADER_NAME.test(headerName) && HEADER_VALUE.test(headerValue));
	if (!isRecord(parsed) || Object.keys(headers).length !== Object.keys(parsed).length || !isSendable) throw new DebugError("DEBUG_AUTH", `DW_DEBUG_MCP_HEADERS_FILE must hold one JSON object of header names and text values: ${file}`);
	return headers;
}
/**
* The Debug MCP Bridge's address in Cursor or VS Code.
*
* @param env - The environment (`VSCODE_DEBUG_PORT` is the bridge's own setting).
* @returns `http://127.0.0.1:<VSCODE_DEBUG_PORT or 7779>`.
* @example
* bridgeEndpoint({}) // => 'http://127.0.0.1:7779'
*/
function bridgeEndpoint(env) {
	const port = env["VSCODE_DEBUG_PORT"];
	return `http://127.0.0.1:${port !== void 0 && /^\d+$/.test(port) ? port : BRIDGE_DEFAULT_PORT}`;
}
/**
* The name of the run configuration PhpStorm debugs the pages of `origin` with. One name per origin:
* the IDE keeps the profile of the Chrome it opens under that name, and with it the app's login.
*
* @example
* pageConfigName('http://localhost:3000') // => 'dw debug: http://localhost:3000'
*/
function pageConfigName(origin) {
	return `${PAGE_CONFIG_PREFIX}${origin}`;
}
/** What the name of every run configuration dw writes begins with. */
var PAGE_CONFIG_PREFIX = "dw debug: ";
/**
* Where dw has PhpStorm write its run configuration for a page: one file per project, whatever the page.
*
* @example
* pageRunConfigFile('/abs/web') // => '/abs/web/.idea/runConfigurations/dw_debug_page.xml'
*/
function pageRunConfigFile(project) {
	return path.join(project, ".idea", "runConfigurations", "dw_debug_page.xml");
}
/**
* PhpStorm's "JavaScript Debug" run configuration for a page, as a project file. Started, the IDE
* opens a Chrome of its own on that address and debugs it (its "Attach to Node.js/Chrome" type
* attaches to a port but never pauses a page: seen on PhpStorm 2026.3.1).
*
* @param configName - The run configuration's name ({@link pageConfigName}).
* @param url - The page's address.
* @returns The XML of `.idea/runConfigurations/dw_debug_page.xml`.
* @example
* pageRunConfigXml('dw debug: http://localhost:3000', 'http://localhost:3000/cart')
* // contains 'type="JavascriptDebugType"' and 'uri="http://localhost:3000/cart"'
*/
function pageRunConfigXml(configName, url) {
	return pageRunConfigText(escapeHtml(configName), escapeHtml(url));
}
/** The one shape dw writes, for a name and an address that are escaped already. */
function pageRunConfigText(escapedName, escapedUrl) {
	return [
		"<component name=\"ProjectRunConfigurationManager\">",
		`  <configuration default="false" name="${escapedName}" type="JavascriptDebugType" uri="${escapedUrl}">`,
		"    <method v=\"2\" />",
		"  </configuration>",
		"</component>",
		""
	].join("\n");
}
/**
* Whose a run configuration file is, read from its content; `jetbrains.ts` asks before it overwrites
* or deletes `.idea/runConfigurations/dw_debug_page.xml`.
*
* @param xml - The file's content.
* @param configName - The run configuration the caller is about to start (`''` when it only deletes).
* @returns
* - `dw`: exactly what dw writes, for whatever page: dw may overwrite and delete it
* - `changed`: the configuration named `configName` with something added or changed in the IDE:
*   its address may follow the page, the rest is the user's
* - `foreign`: anything else: dw leaves it alone
* @example
* pageRunConfigKind(pageRunConfigXml('dw debug: http://localhost:3000', 'http://localhost:3000/'), '') // => 'dw'
*/
function pageRunConfigKind(xml, configName) {
	const opening = /<configuration\b[^>]*>/.exec(xml)?.[0] ?? "";
	const escapedName = /\bname="([^"]*)"/.exec(opening)?.[1];
	const escapedUrl = /\buri="([^"]*)"/.exec(opening)?.[1];
	if (escapedName === void 0 || escapedUrl === void 0) return "foreign";
	if (escapedName.startsWith(escapeHtml(PAGE_CONFIG_PREFIX)) && xml === pageRunConfigText(escapedName, escapedUrl)) return "dw";
	return escapedName === escapeHtml(configName) ? "changed" : "foreign";
}
/**
* Whether a run configuration file is exactly what dw writes for the configuration `configName` (for
* whatever address of its page): the one file dw may delete when that configuration's session ends.
*
* @example
* isPageRunConfigOf(pageRunConfigXml('dw debug: http://localhost:3000', 'http://localhost:3000/a'), 'dw debug: http://localhost:3000') // => true
*/
function isPageRunConfigOf(xml, configName) {
	return pageRunConfigKind(xml, configName) === "dw" && /<configuration\b[^>]*\bname="([^"]*)"/.exec(xml)?.[1] === escapeHtml(configName);
}
/**
* A run configuration with its page address replaced and everything else as it is: what the user
* added to dw's configuration in the IDE stays when the page's address changes.
*
* @example
* withPageAddress(xml, 'http://localhost:3000/cart') // the same XML, uri="http://localhost:3000/cart"
*/
function withPageAddress(xml, url) {
	return xml.replace(/(<configuration\b[^>]*\buri=")[^"]*(")/, (_whole, before, after) => `${before}${escapeHtml(url)}${after}`);
}
/**
* The last folder of the profile PhpStorm gives the Chrome it opens for a JavaScript Debug run
* configuration; `scripts/dw` finds that Chrome's process by it.
*
* @param configName - The run configuration's name.
* @returns `JavascriptDebugType_` and the name with every character that is no letter or digit as `_`.
* @example
* ideBrowserProfileName('dw debug: http://localhost:3457') // => 'JavascriptDebugType_dw_debug__http___localhost_3457'
*/
function ideBrowserProfileName(configName) {
	return `JavascriptDebugType_${configName.replace(/[^A-Za-z0-9]/g, "_")}`;
}
/**
* The name of the launch configuration that attaches the bridge's editor to the Debug browser on `port`.
*
* @example
* chromeConfigName(9222) // => 'dw debug: Chrome 9222'
*/
function chromeConfigName(port) {
	return `dw debug: Chrome ${port}`;
}
/**
* The launch configuration the bridge is sent to attach js-debug to the Debug browser.
*
* @param browser - The Debug browser's port and the address it was opened with.
* @param project - The project folder, js-debug's `webRoot`.
* @returns A `chrome` `attach` configuration limited to pages of the browser's origin.
* @example
* bridgeChromeAttachConfig({ port: 9222, url: 'http://localhost:3000/cart' }, '/abs/web')
* // => { type: 'chrome', request: 'attach', name: 'dw debug: Chrome 9222', port: 9222,
* //      webRoot: '/abs/web', urlFilter: 'http://localhost:3000/*' }
*/
function bridgeChromeAttachConfig(browser, project) {
	return {
		type: "chrome",
		request: "attach",
		name: chromeConfigName(browser.port),
		port: browser.port,
		webRoot: project,
		urlFilter: `${new URL(browser.url).origin}/*`
	};
}
// src/utils/plainPath.ts
/**
* Turns a path an IDE returned into a plain path; both backends call it on every position, frame and
* breakpoint they read, so the commands compare and print plain paths only.
*
* @param filePath - A path or a `file://` URL, as the debugger reported it.
* @returns
* - For a `file://` URL: its path as Node reads it (escapes decoded, no query, no fragment)
* - For a `file://` URL Node refuses: what follows its host, with the escapes decoded (another host),
*   or as written when they cannot be (a stray `%`)
* - For anything else: the text as it is
* @example
* plainPath('file:///Users/me/web/src/Cart%20Form.tsx') // => '/Users/me/web/src/Cart Form.tsx'
* plainPath('/Users/me/web/src/a.ts')                    // => '/Users/me/web/src/a.ts'
*/
function plainPath(filePath) {
	if (!filePath.startsWith("file://")) return filePath;
	try {
		return fileURLToPath(filePath);
	} catch {
		const afterScheme = filePath.slice(7);
		const written = afterScheme.startsWith("/") ? afterScheme : afterScheme.slice(Math.max(afterScheme.indexOf("/"), 0));
		try {
			return decodeURIComponent(written);
		} catch {
			return written;
		}
	}
}
// src/utils/readNumber.ts
/**
* Reads a number property of a JSON object an IDE or a state file returned.
*
* @param record - The object.
* @param key - The property's name.
* @returns
* - The property's value when it is a finite number
* - `undefined` when it is missing or anything else
* @example
* readNumber({ line: 31 }, 'line')   // => 31
* readNumber({ line: '31' }, 'line') // => undefined
*/
function readNumber(record, key) {
	const value = record[key];
	return typeof value === "number" && Number.isFinite(value) ? value : void 0;
}
// src/utils/readRecords.ts
/**
* Reads a list property of a JSON object, keeping the entries that are objects.
*
* @param record - The object.
* @param key - The property's name.
* @returns
* - The objects of the list, in order
* - `[]` when the property is missing or no list
* @example
* readRecords({ frames: [{ index: 0 }, 'x'] }, 'frames') // => [{ index: 0 }]
* readRecords({}, 'frames')                              // => []
*/
function readRecords(record, key) {
	const value = record[key];
	return Array.isArray(value) ? value.filter(isRecord) : [];
}
// src/utils/readString.ts
/**
* Reads a text property of a JSON object an IDE or a state file returned.
*
* @param record - The object.
* @param key - The property's name.
* @returns
* - The property's value when it is a string
* - `undefined` when it is missing or anything else
* @example
* readString({ sessionId: 'abc' }, 'sessionId') // => 'abc'
* readString({ sessionId: 7 }, 'sessionId')     // => undefined
*/
function readString(record, key) {
	const value = record[key];
	return typeof value === "string" ? value : void 0;
}
// src/utils/waitRequestTimeout.ts
/**
* How long one request of a wait may take: the time left until the wait's deadline, and
* {@link WAIT_ANSWER_MARGIN_MS} for an answer to arrive. Both backends' `waitForPause` give it to each
* request they send, and `dw debug wait` to the look before it, so a wait keeps its budget when the
* IDE stops answering.
*
* @param deadline - When the wait's time is over, in milliseconds since 1970.
* @param now - The time now, on the same clock.
* @returns Milliseconds: never less than the margin, also once the deadline has passed.
* @example
* waitRequestTimeout(10_000, 4_000)  // => 8000
* waitRequestTimeout(10_000, 12_000) // => 2000
*/
function waitRequestTimeout(deadline, now) {
	return Math.max(deadline - now, 0) + WAIT_ANSWER_MARGIN_MS;
}
// src/bridge.ts
/**
* The `vscode-bridge` backend: the Debug MCP Bridge extension (`laststance/vscode-debug-mcp`) of
* Cursor and VS Code, plain HTTP on 127.0.0.1.
*
* The bridge tracks one debug session per editor window and gives a breakpoint no id, so this
* backend's session id is always {@link BRIDGE_SESSION_ID} and a breakpoint's id is `<file>:<line>`.
* Its `/state` says `stopped` for a session that is paused, `inactive` when there is none.
*/
/** The bridge's `/state` in this package's words. */
var BRIDGE_STATES = {
	stopped: "paused",
	running: "running",
	inactive: "stopped"
};
/** The scope whose variables are a frame's own: js-debug calls it `Local`, the PHP adapter `Locals`. */
var LOCAL_SCOPE = "local";
var BRIDGE_START_HELP = "the Debug MCP Bridge does not answer: open the project in the editor and run \"Debug MCP Bridge: Start Server\" from the Command Palette";
/**
* {@link DebuggerBackend} over the Debug MCP Bridge's HTTP operations.
*
* Made by `cli.ts` for a session whose `--ide` is `cursor` or `code`.
*
* @example
* ```ts
* const backend = new BridgeBackend({ ide: 'cursor', project: '/abs/web', endpoint: 'http://127.0.0.1:7779' })
* await backend.connect()
* await backend.setBreakpoints([{ filePath: '/abs/web/src/CartForm.tsx', line: 31 }])
* ```
*/
var BridgeBackend = class {
	options;
	sleep;
	now;
	callTimeoutMs;
	constructor(options) {
		this.options = options;
		this.sleep = options.sleep ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
		this.now = options.now ?? Date.now;
		this.callTimeoutMs = options.callTimeoutMs ?? 3e4;
	}
	async connect() {
		await this.http("GET", "/health");
	}
	start(config) {
		return this.launch({ configName: config });
	}
	async startBrowserDebug(target, project) {
		const { port } = target;
		if (port === void 0) throw new DebugError("DEBUG_BROWSER", "no Debug browser runs: dw debug browser <url> first");
		return {
			...await this.launch({ config: bridgeChromeAttachConfig({
				port,
				url: target.url
			}, project) }),
			config: chromeConfigName(port),
			wroteConfig: null,
			ideBrowserProfile: null
		};
	}
	async isRunning(_config) {
		return (await this.status(BRIDGE_SESSION_ID)).state !== "stopped";
	}
	async listBreakpoints() {
		return readRecords(await this.http("GET", "/breakpoints"), "breakpoints").flatMap((entry) => {
			const file = readString(entry, "file");
			const line = readNumber(entry, "line");
			if (file === void 0 || line === void 0) return [];
			const filePath = this.localPath(file);
			return [{
				id: breakpointId(filePath, line),
				position: {
					filePath,
					line
				}
			}];
		});
	}
	async setBreakpoints(points) {
		const set = [];
		try {
			for (const point of points) if ((await this.http("POST", "/breakpoint", {
				file: point.filePath,
				line: point.line
			}))["success"] === true) set.push({
				id: breakpointId(point.filePath, point.line),
				position: point
			});
		} catch (error) {
			const left = [];
			for (const breakpoint of set) await this.removeBreakpoints([breakpoint]).catch(() => left.push(breakpoint));
			throw left.length > 0 && error instanceof DebugError ? new LeftBreakpointsError(error, left, "the editor") : error;
		}
		return set;
	}
	async removeBreakpoints(breakpoints) {
		for (const { position } of breakpoints) await this.http("DELETE", "/breakpoint", {
			file: position.filePath,
			line: position.line
		});
	}
	status(_sessionId) {
		return this.statusWithin(this.callTimeoutMs);
	}
	async waitForPause(_sessionId, timeoutMs) {
		const deadline = this.now() + timeoutMs;
		for (;;) {
			let status;
			try {
				status = await this.statusWithin(waitRequestTimeout(deadline, this.now()));
			} catch (error) {
				if (error instanceof BridgeNoAnswerError) return { state: "running" };
				throw error;
			}
			if (status.state !== "running" || this.now() >= deadline) return status;
			await this.sleep(250);
		}
	}
	async stack(_sessionId) {
		return (await this.frames()).map(({ frame }) => frame);
	}
	/**
	* What `/state` says alone, without the place of a pause: `launch` asks it, since a session that
	* runs or sits paused is a session either way, whatever its call stack does.
	*/
	async stateWithin(timeoutMs = this.callTimeoutMs) {
		return BRIDGE_STATES[readString(await this.http("GET", "/state", void 0, timeoutMs), "state") ?? ""] ?? "stopped";
	}
	/** The session's state, each request to the bridge taking `timeoutMs` at most. */
	async statusWithin(timeoutMs) {
		const state = await this.stateWithin(timeoutMs);
		if (state !== "paused") return { state };
		const top = (await this.frames(timeoutMs).catch((error) => {
			throw error instanceof BridgeNoAnswerError ? new DebugError("DEBUG_IDE", error.message) : error;
		}))[0]?.frame;
		return top?.file === void 0 || top.line === void 0 ? { state } : {
			state,
			position: {
				filePath: top.file,
				line: top.line
			}
		};
	}
	async frameValues(_sessionId, frameIndex) {
		return (await this.frameVariables(frameIndex)).map(({ value }) => value);
	}
	async valueAt(_sessionId, frameIndex, valuePath) {
		let level = await this.frameVariables(frameIndex);
		let found;
		for (const [depth, part] of valuePath.entries()) {
			found = level.find((variable) => variable.value.name === part);
			if (found === void 0) break;
			if (depth < valuePath.length - 1) level = variablesOf(await this.http("POST", "/debug/expand", { variablesReference: found.reference }));
		}
		if (found === void 0) throw new DebugError("DEBUG_STATE", `no value ${valuePath.join(".")} in this frame`);
		return {
			...found.value,
			name: valuePath.join(".")
		};
	}
	async evaluate(_sessionId, frameIndex, expression) {
		const answer = await this.http("POST", "/debug/evaluate", {
			expression,
			frameId: await this.frameId(frameIndex)
		});
		const failure = readString(answer, "error");
		if (failure !== void 0) throw new DebugError("DEBUG_STATE", `the debugger could not evaluate it: ${failure}`);
		return {
			name: expression,
			value: readString(answer, "result") ?? ""
		};
	}
	async resume(_sessionId) {
		this.mustSucceed(await this.http("POST", "/debug/continue"), "continue");
	}
	async stop(sessionId) {
		if ((await this.http("POST", "/debug/stop"))["success"] === false && (await this.status(sessionId)).state !== "stopped") throw new DebugError("DEBUG_IDE", "the Debug MCP Bridge did not stop the session: stop it in the editor");
	}
	removeConfig(_file, _config) {
		return Promise.resolve("removed");
	}
	close() {
		return Promise.resolve();
	}
	async launch(body) {
		const before = await this.stateWithin().catch(() => null);
		let answer;
		try {
			answer = await this.http("POST", "/debug/launch", body);
		} catch (error) {
			if (!(error instanceof BridgeNoAnswerError)) throw error;
			const now = await this.stateWithin().catch(() => null);
			if (now === null || now === "stopped") throw error;
			if (before === null || before !== "stopped") throw new DebugError("DEBUG_IDE", "the Debug MCP Bridge did not answer the launch, and the editor debugged something before it already: dw cannot tell whether its own session started. Look in the editor, stop what dw should not keep, then run this command again");
			return {
				sessionId: BRIDGE_SESSION_ID,
				state: now
			};
		}
		if (answer["success"] !== true) return {
			sessionId: BRIDGE_SESSION_ID,
			state: "failed_to_start",
			output: readString(answer, "error") ?? "the editor did not start the debug session"
		};
		return {
			sessionId: BRIDGE_SESSION_ID,
			state: await this.status(BRIDGE_SESSION_ID).then((status) => status.state, () => "running")
		};
	}
	/** The call stack with the bridge's own frame ids, which its other routes take. */
	async frames(timeoutMs = this.callTimeoutMs) {
		return readRecords(await this.http("GET", "/debug/callstack", void 0, timeoutMs), "frames").map((entry) => {
			const source = readString(entry, "source");
			const line = readNumber(entry, "line");
			return {
				id: readNumber(entry, "id"),
				frame: {
					label: readString(entry, "name") ?? "",
					...source === void 0 ? {} : { file: this.localPath(source) },
					...line === void 0 ? {} : { line }
				}
			};
		});
	}
	/** The bridge's id of the frame at `frameIndex`; `undefined` lets the bridge take the top frame. */
	async frameId(frameIndex) {
		return (await this.frames())[frameIndex]?.id;
	}
	/** A frame's own variables: its local scope, or every scope where the debugger names none "local". */
	async frameVariables(frameIndex) {
		const frameId = await this.frameId(frameIndex);
		const locals = variablesOf(await this.http("POST", "/debug/variables", {
			frameId,
			scope: LOCAL_SCOPE
		}));
		return locals.length > 0 ? locals : variablesOf(await this.http("POST", "/debug/variables", { frameId }));
	}
	mustSucceed(answer, action) {
		if (answer["success"] === true) return;
		throw new DebugError("DEBUG_STATE", `the editor did not ${action}: ${readString(answer, "error") ?? "no reason given"}`);
	}
	/** One request to the bridge and its JSON answer, `timeoutMs` at most. */
	async http(method, route, body, timeoutMs = this.callTimeoutMs) {
		const noAnswer = () => new BridgeNoAnswerError(`the Debug MCP Bridge took ${method} ${route} and did not answer within ${Math.round(timeoutMs / 1e3)} s: look at the editor's window (it may wait at a prompt, such as whether the folder is trusted)`);
		let response;
		try {
			response = await fetch(`${this.options.endpoint}${route}`, {
				method,
				...body === void 0 ? {} : {
					headers: { "content-type": "application/json" },
					body: JSON.stringify(body)
				},
				signal: AbortSignal.timeout(timeoutMs)
			});
		} catch (error) {
			if (error instanceof Error && error.name === "TimeoutError") throw noAnswer();
			throw new DebugError("DEBUG_IDE", BRIDGE_START_HELP);
		}
		const answer = await response.json().catch((error) => {
			if (error instanceof Error && error.name === "TimeoutError") throw noAnswer();
			return null;
		});
		if (response.status === 401 || response.status === 403) throw new DebugError("DEBUG_AUTH", `the Debug MCP Bridge at ${this.options.endpoint} refused the connection`);
		if (!response.ok || !isRecord(answer)) {
			const reason = isRecord(answer) ? readString(answer, "error") : void 0;
			throw new DebugError("DEBUG_IDE", `the Debug MCP Bridge at ${this.options.endpoint} answered HTTP ${response.status} to ${method} ${route}${reason === void 0 ? "" : `: ${reason}`}`);
		}
		return answer;
	}
	/** A path of the bridge's as a plain absolute path. */
	localPath(filePath) {
		return path.resolve(this.options.project, plainPath(filePath));
	}
};
/**
* `DEBUG_IDE` for a request the bridge took and did not answer in time, as opposed to a bridge that
* refused it or is not there. `launch` looks at the bridge's state after one, since the editor may
* have started the session all the same; `waitForPause` reads one as a wait that ran out.
*/
var BridgeNoAnswerError = class extends DebugError {
	constructor(message) {
		super("DEBUG_IDE", message);
		this.name = "BridgeNoAnswerError";
	}
};
/** The variables of a `/debug/variables` or `/debug/expand` answer, each with the reference its children are read by. */
function variablesOf(answer) {
	return readRecords(answer, "variables").flatMap((entry) => {
		const name = readString(entry, "name");
		if (name === void 0) return [];
		return [{
			reference: readNumber(entry, "variablesReference") ?? 0,
			value: {
				name,
				value: readString(entry, "value") ?? ""
			}
		}];
	});
}
/** The id this backend gives a breakpoint: the bridge addresses one by its file and line. */
function breakpointId(filePath, line) {
	return `${filePath}:${line}`;
}
/**
* Refuses a second session with a bridge IDE; `dw debug attach` calls it before it starts one.
* The bridge tracks one debug session per editor window, so a second attach would steer the first.
*
* @param sessions - The sessions dw debug has open, by name, with the backend each uses.
* @throws {@link DebugError} `DEBUG_STATE` naming the session that exists.
* @example
* refuseSecondBridgeSession({ fe: { backend: 'vscode-bridge' } }) // throws: … "fe" …
* refuseSecondBridgeSession({ be: { backend: 'jetbrains' } })     // returns
*/
function refuseSecondBridgeSession(sessions) {
	const existing = Object.entries(sessions).find(([, session]) => session.backend === "vscode-bridge");
	if (existing === void 0) return;
	throw new DebugError("DEBUG_STATE", `the Debug MCP Bridge tracks one debug session and "${existing[0]}" uses it: dw debug end ${existing[0]} first`);
}
// src/utils/isSameAddress.ts
/**
* Whether two web addresses name one page, compared as a browser normalizes them; `goToPage` asks it of
* a tab's address and the page it is sent to, so a tab that is there already is not loaded again.
*
* @param left - An address, or `undefined` for a tab that reports none.
* @param right - The other address.
* @returns
* - `true` when both parse and their normalized forms are equal
* - `false` when either is missing or no address
* @example
* isSameAddress('http://localhost:3457', 'http://localhost:3457/') // => true
* isSameAddress('http://localhost:3457/cart', 'http://localhost:3457/') // => false
* isSameAddress(undefined, 'http://localhost:3457/')                // => false
*/
function isSameAddress(left, right) {
	if (left === void 0 || right === void 0) return false;
	if (!URL.canParse(left) || !URL.canParse(right)) return false;
	return new URL(left).href === new URL(right).href;
}
// src/cdp.ts
/**
* The Debug browser's debugging port: whether Chrome answers on it, which port is free for a new
* one, setting a cookie through it (Chrome DevTools Protocol, `Storage.setCookies`) and taking it to
* another page (`Page.navigate`).
*
* `dw debug browser` and `dw debug cookie` call these; an IDE attaches to the same port by itself.
*/
/** How long one look at `/json/version` may take. */
var VERSION_TIMEOUT_MS = 1e3;
/**
* Asks Chrome's debugging port who is there.
*
* @param port - The debugging port.
* @returns
* - The WebSocket address of the browser's own DevTools target when Chrome answers
* - `null` when nothing answers, or something that is no Chrome
* @example
* await browserSocket(9222) // => 'ws://127.0.0.1:9222/devtools/browser/0b1c…'
*/
async function browserSocket(port) {
	try {
		const version = await (await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(VERSION_TIMEOUT_MS) })).json();
		const address = isRecord(version) ? readString(version, "webSocketDebuggerUrl") : void 0;
		return address !== void 0 && isLocalSocketOn(address, port) ? address : null;
	} catch {
		return null;
	}
}
/** Whether `address` is a WebSocket on this Mac's own `port` (what a Chrome answers for its debugging port). */
function isLocalSocketOn(address, port) {
	if (!URL.canParse(address)) return false;
	const socket = new URL(address);
	return socket.protocol === "ws:" && (socket.hostname === "127.0.0.1" || socket.hostname === "localhost") && Number(socket.port) === port;
}
/**
* Waits for a Chrome that was just launched to open its debugging port.
*
* @param port - The debugging port it was launched with.
* @param waitMs - How long it gets.
* @throws {@link DebugError} `DEBUG_BROWSER` when the port does not answer in time.
* @example
* await waitForBrowser(9222, 15_000)
*/
async function waitForBrowser(port, waitMs) {
	const deadline = Date.now() + waitMs;
	for (;;) {
		if (await browserSocket(port) !== null) return;
		if (Date.now() >= deadline) throw new DebugError("DEBUG_BROWSER", `Chrome did not open its debugging port ${port} within ${Math.round(waitMs / 1e3)} s`);
		await new Promise((resolve) => setTimeout(resolve, 250));
	}
}
/**
* Finds the first port of a range that nothing listens on; `dw debug browser` calls it when no
* `--port` is given.
*
* @param firstPort - The first port to try.
* @param lastPort - The last one.
* @returns
* - The first free port
* - `null` when every port of the range is taken
* @example
* await firstFreePort(9222, 9229) // => 9222
*/
async function firstFreePort(firstPort, lastPort) {
	for (let port = firstPort; port <= lastPort; port++) if (await isPortFree(port)) return port;
	return null;
}
/** Whether a listener can be bound to the port on 127.0.0.1 right now. */
function isPortFree(port) {
	return new Promise((resolve) => {
		const probe = net.createServer();
		probe.once("error", () => resolve(false));
		probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(true)));
	});
}
/**
* Sets one cookie in the Debug browser; `dw debug cookie` calls it (Xdebug's trigger cookie, so
* requests from the Debug browser start the PHP debugger).
*
* @param port - The Debug browser's debugging port.
* @param cookie - The cookie's name and value, and the address it belongs to.
* @param options - `browserPid`: the process `scripts/dw` checked on that port; a browser that names
*   another process as its own, or names none, gets no cookie. `timeoutMs`: how long the browser may take to open
*   its socket, and to answer (the tests pass a short one).
* @throws {@link DebugError} `DEBUG_BROWSER` when the browser does not answer, refuses the cookie, or
*   is not the process that was checked.
* @example
* await setCookie(9222, { name: 'XDEBUG_TRIGGER', value: 'dw', url: 'http://localhost:8080' }, { browserPid: 4301 })
*/
async function setCookie(port, cookie, options = {}) {
	const { browserPid } = options;
	await withBrowserSocket(port, async (call) => {
		if (browserPid !== void 0) {
			const answeringPid = browserProcessId(await call("SystemInfo.getProcessInfo"));
			if (answeringPid !== browserPid) throw new DebugError("DEBUG_BROWSER", answeringPid === null ? `the browser on port ${port} did not name its process, so dw cannot tell that it is the one it checked (pid ${browserPid}): the cookie was not sent` : `the browser on port ${port} is not the process dw checked (pid ${browserPid}): the cookie was not sent`);
		}
		resultOf(await call("Storage.setCookies", { cookies: [cookie] }), "take the cookie");
	}, options.timeoutMs);
}
/**
* The process id a browser names as its own in a `SystemInfo.getProcessInfo` answer; {@link setCookie}
* compares it with the process `scripts/dw` checked.
*
* @returns
* - The id of its browser process
* - `null` when it refuses the request or names no browser process
* @example
* browserProcessId({ result: { processInfo: [{ type: 'browser', id: 4301, cpuTime: 1 }] } }) // => 4301
* browserProcessId({ result: {} })                                                           // => null
*/
function browserProcessId(answer) {
	if ("refusal" in answer) return null;
	const browserProcess = readRecords(answer.result, "processInfo").find((processInfo) => readString(processInfo, "type") === "browser");
	return (browserProcess === void 0 ? void 0 : readNumber(browserProcess, "id")) ?? null;
}
/**
* Takes the Debug browser to another page: its tab of the page's origin goes there, and a browser
* with no tab of that origin opens one on it (a tab of another origin stays where it is). Going to a
* page again would reload it, so nothing is sent when a tab is on the page already, or when dw sent
* the browser there last and a tab of the origin is still open (the app took it on from there).
* `dw debug browser` calls it when it is asked for a page of the origin its Debug browser is on.
*
* @param port - The Debug browser's debugging port.
* @param url - The page to go to.
* @param lastSentTo - The address dw sent this browser to last: with several tabs of the origin open,
*   the tab on that address is the one dw opened, and it is the one that goes.
* @throws {@link DebugError} `DEBUG_BROWSER` when the browser does not answer, refuses a step, or
*   says that it could not load the page.
* @example
* await goToPage(9222, 'http://localhost:3457/cart', 'http://localhost:3457/')
*/
async function goToPage(port, url, lastSentTo) {
	const origin = new URL(url).origin;
	await withBrowserSocket(port, async (call) => {
		const tabsOfOrigin = readRecords(resultOf(await call("Target.getTargets"), "list its tabs"), "targetInfos").filter((target) => readString(target, "type") === "page").filter((target) => originOf(readString(target, "url")) === origin);
		if (tabsOfOrigin.some((target) => isSameAddress(readString(target, "url"), url))) return;
		if (tabsOfOrigin.length > 0 && isSameAddress(lastSentTo, url)) return;
		const tab = tabsOfOrigin.find((target) => isSameAddress(readString(target, "url"), lastSentTo)) ?? tabsOfOrigin[0];
		const targetId = tab === void 0 ? readString(resultOf(await call("Target.createTarget", { url: "about:blank" }), `open ${origin}`), "targetId") : readString(tab, "targetId");
		if (targetId === void 0) throw new DebugError("DEBUG_BROWSER", `the Debug browser named no tab to take to ${origin}`);
		const attached = resultOf(await call("Target.attachToTarget", {
			targetId,
			flatten: true
		}), `go to ${origin}`);
		const loadFailure = readString(resultOf(await call("Page.navigate", { url }, readString(attached, "sessionId")), `go to ${origin}`), "errorText");
		if (loadFailure !== void 0 && loadFailure !== "") throw new DebugError("DEBUG_BROWSER", `the Debug browser could not load ${origin}: ${loadFailure}`);
	});
}
/**
* Opens the browser's own DevTools socket on `port`, runs `use` with it, and closes it again. Each
* request waits for its own answer; the browser's events on the same socket are passed over.
* {@link setCookie} and {@link goToPage} talk to the Debug browser through it.
*
* @param timeoutMs - How long the socket may take to open, and each request to be answered.
* @throws {@link DebugError} `DEBUG_BROWSER` when nothing answers on the port, the socket does not
*   open or a request goes unanswered for `timeoutMs`, or the browser closes the connection first.
* @example
* ```ts
* await withBrowserSocket(9222, async (call) => resultOf(await call('Target.getTargets'), 'list its tabs'))
* ```
*/
async function withBrowserSocket(port, use, timeoutMs = IDE_CALL_TIMEOUT_MS) {
	const socketAddress = await browserSocket(port);
	if (socketAddress === null) throw new DebugError("DEBUG_BROWSER", `the Debug browser does not answer on its debugging port ${port}`);
	const socket = new WebSocket(socketAddress);
	const waiting = /* @__PURE__ */ new Map();
	let lost = null;
	const lose = (reason) => {
		lost ??= new DebugError("DEBUG_BROWSER", reason);
		for (const settle of waiting.values()) settle(lost);
		waiting.clear();
		return lost;
	};
	const opened = new Promise((resolve, reject) => {
		const opening = setTimeout(() => reject(lose(`the Debug browser did not answer on its debugging port ${port}`)), timeoutMs);
		socket.addEventListener("open", () => {
			clearTimeout(opening);
			resolve();
		});
		socket.addEventListener("error", () => {
			clearTimeout(opening);
			reject(lose(`the Debug browser closed the connection on port ${port}`));
		});
		socket.addEventListener("close", () => {
			clearTimeout(opening);
			reject(lose(`the Debug browser closed the connection on port ${port} before it answered`));
		});
	});
	socket.addEventListener("message", (event) => {
		let answer;
		try {
			answer = JSON.parse(String(event.data));
		} catch {
			return;
		}
		const id = isRecord(answer) ? answer["id"] : void 0;
		const settle = typeof id === "number" ? waiting.get(id) : void 0;
		if (!isRecord(answer) || typeof id !== "number" || settle === void 0) return;
		waiting.delete(id);
		const refusal = answer["error"];
		const result = answer["result"];
		settle(isRecord(refusal) ? { refusal: readString(refusal, "message") ?? "no reason given" } : { result: isRecord(result) ? result : {} });
	});
	let nextId = 1;
	const call = (method, params, sessionId) => new Promise((resolve, reject) => {
		if (lost !== null) {
			reject(lost);
			return;
		}
		const id = nextId++;
		const timer = setTimeout(() => {
			waiting.delete(id);
			reject(new DebugError("DEBUG_BROWSER", `the Debug browser did not answer on its debugging port ${port}`));
		}, timeoutMs);
		waiting.set(id, (answer) => {
			clearTimeout(timer);
			if (answer instanceof DebugError) reject(answer);
			else resolve(answer);
		});
		socket.send(JSON.stringify({
			id,
			method,
			...params === void 0 ? {} : { params },
			...sessionId === void 0 ? {} : { sessionId }
		}));
	});
	try {
		await opened;
		return await use(call);
	} finally {
		socket.close();
	}
}
/**
* What a request returned, for the steps of {@link setCookie} and {@link goToPage}: a refusal ends the
* command with `DEBUG_BROWSER` and the browser's reason.
*
* @param what - The step, as the failure names it (`take the cookie`).
* @example
* resultOf({ result: { sessionId: 'S1' } }, 'go to http://localhost:3457') // => { sessionId: 'S1' }
*/
function resultOf(answer, what) {
	if ("refusal" in answer) throw new DebugError("DEBUG_BROWSER", `the Debug browser refused to ${what}: ${answer.refusal}`);
	return answer.result;
}
/**
* The origin of a tab's address, which {@link goToPage} picks the tab by.
*
* @example
* originOf('http://localhost:3457/cart') // => 'http://localhost:3457'
* originOf(undefined)                    // => null
*/
function originOf(address) {
	return address !== void 0 && URL.canParse(address) ? new URL(address).origin : null;
}
/**
* Asks a Chrome to close itself through its debugging port (`Browser.close`): its clean way out,
* which takes the profile's lock files with it. `ideBrowser.ts` calls it for a Chrome an IDE left open.
*
* @param port - The Chrome's debugging port.
* @returns
* - `true` when the Chrome took the request (it answered, or closed the socket as it went)
* - `false` when nothing answers on the port, or not within 5 s
* @example
* await closeBrowser(59582) // => true
*/
async function closeBrowser(port) {
	const socketAddress = await browserSocket(port);
	if (socketAddress === null) return false;
	return new Promise((resolve) => {
		const socket = new WebSocket(socketAddress);
		const finish = (wasTaken) => {
			clearTimeout(timer);
			socket.close();
			resolve(wasTaken);
		};
		const timer = setTimeout(() => finish(false), BROWSER_CLOSE_TIMEOUT_MS);
		socket.addEventListener("open", () => socket.send(JSON.stringify({
			id: 1,
			method: "Browser.close"
		})));
		socket.addEventListener("message", () => finish(true));
		socket.addEventListener("close", () => finish(true));
		socket.addEventListener("error", () => finish(false));
	});
}
// src/utils/isProcessAlive.ts
/**
* Tells whether a process still runs.
*
* @param pid - The process's id.
* @returns
* - `true` when a process has that id (one of another user counts: the signal is refused, not the id)
* - `false` when none has
* @example
* isProcessAlive(process.pid) // => true
*/
function isProcessAlive(pid) {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return error instanceof Error && "code" in error && error.code === "EPERM";
	}
}
// src/ideBrowser.ts
/**
* The Chrome a JetBrains IDE opens for a JavaScript Debug session, when it outlives that session.
*
* Why it exists: seen on PhpStorm 2026.3.1, the IDE does not always close that Chrome when its
* session is stopped, and a Chrome that was killed leaves its lock files in the profile. Either way
* the next session of the same configuration stops at the IDE's dialog "Another Browser Process Is
* Already Running", and the IDE's MCP server answers nothing until a person closes that dialog.
* `dw debug attach` (before it starts a page session) and `dw debug end` (after it stopped one) call
* {@link closeLeftoverIdeBrowser}, so the dialog does not come up.
*/
/** What a running Chrome keeps in its profile folder; all four are stale once that Chrome is gone. */
var PROFILE_RUN_FILES = [
	"SingletonLock",
	"SingletonCookie",
	"SingletonSocket",
	"DevToolsActivePort"
];
/**
* Whether a process's command line names the profile folder `profileDir` itself: the flag ends there,
* or another argument follows. A folder whose name only begins like it (`…localhost_3000` and
* `…localhost_30001`) is another Chrome's.
*
* @example
* namesProfile('Chrome --user-data-dir=/p/x_3000 --flag', '/p/x_3000') // => true
* namesProfile('Chrome --user-data-dir=/p/x_30001', '/p/x_3000')       // => false
*/
function namesProfile(command, profileDir) {
	const flag = `--user-data-dir=${profileDir}`;
	const at = command.indexOf(flag);
	if (at === -1) return false;
	const after = command[at + flag.length];
	return after === void 0 || /\s/.test(after);
}
/**
* The real machine. Only the `--user-data-dir` flag of one process is looked at, and no argument of
* any process is printed.
*
* @param cachesRoot - Where the IDEs keep their caches (the tests and `dw-check` name a scratch folder).
* @example
* await closeLeftoverIdeBrowser(profileName, { host: realHost() })
*/
function realHost(cachesRoot = path.join(os.homedir(), "Library", "Caches", "JetBrains")) {
	return {
		cachesRoot,
		isAlive: isProcessAlive,
		usesProfile: (pid, profileDir) => {
			try {
				return namesProfile(execFileSync("ps", [
					"-o",
					"command=",
					"-p",
					String(pid)
				], { encoding: "utf8" }), profileDir);
			} catch {
				return false;
			}
		},
		closeThroughPort: closeBrowser,
		terminate: (pid) => {
			try {
				process.kill(pid, "SIGTERM");
			} catch {}
		},
		sleep: (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds))
	};
}
/** A caches folder as JetBrains names one for a product and its version: `PhpStorm2026.3`, `IntelliJIdea2026.3`. */
var JETBRAINS_PRODUCT_FOLDER = /^[A-Za-z]+\d{4}\.\d+/;
/**
* Closes the Chrome an IDE left open on a debug configuration's profile and removes the lock files a
* dead one left there.
*
* @param profile - The profile's folder, or its name and the IDE among whose caches it lies. A profile
*   of a configuration dw did not make is never touched.
* @param options - `graceMs`: how long the IDE gets to close its Chrome itself first (`dw debug end`
*   gives it a moment after `STOP`); `host`: the machine.
* @returns
* - `closed` when a Chrome still ran on the profile after the grace time and was closed: asked
*   through its debugging port first, sent SIGTERM if it stayed
* - `cleaned` when no Chrome ran but lock files of a dead one were removed
* - `nothing` otherwise (also when the IDE closed its Chrome itself within the grace time)
* @example
* await closeLeftoverIdeBrowser({ name: 'JavascriptDebugType_dw_debug__http___localhost_3000', ide: 'phpstorm' }) // => 'nothing'
*/
async function closeLeftoverIdeBrowser(profile, options = {}) {
	if (!("dir" in profile ? path.basename(profile.dir) : profile.name).startsWith("JavascriptDebugType_dw_debug_")) return "nothing";
	const host = options.host ?? realHost();
	const folders = "dir" in profile ? [profile.dir].filter(isFolder) : profileDirs(profile, host.cachesRoot);
	let outcome = "nothing";
	for (const profileDir of folders) {
		const pid = lockOwner$1(profileDir);
		const runs = () => pid !== null && host.isAlive(pid) && host.usesProfile(pid, profileDir);
		if (pid !== null && runs() && !await isGoneWithin(runs, options.graceMs ?? 0, host)) {
			const port = debuggingPort(profileDir);
			if (port !== null) await host.closeThroughPort(port);
			if (!await isGoneWithin(runs, 5e3, host)) {
				host.terminate(pid);
				if (!await isGoneWithin(runs, 2e3, host)) throw new DebugError("DEBUG_BROWSER", `the Chrome the IDE opened for an earlier debug session (pid ${pid}) does not quit: quit it by hand, then run this command again`);
			}
			outcome = "closed";
		}
		if (!runs() && removeRunFiles(profileDir) && outcome === "nothing") outcome = "cleaned";
	}
	return outcome;
}
/**
* Every folder named `name` among the debug profiles of one IDE (`<IDE><version>/JavaScriptDebugger/chrome-profiles/<id>/`,
* of every version of that IDE): never another JetBrains product's, whose Chrome of the same name may be
* one the user debugs in. Caches under a folder that is no product's (an IDE whose caches were moved)
* may be this IDE's, and are looked through too. `debug_ide_browser` in `scripts/dw` finds a session's
* Chrome by the same rule.
*/
function profileDirs({ name, ide }, cachesRoot) {
	const product = Object.entries(JETBRAINS_PRODUCT_FOLDERS).find(([jetbrainsIde]) => jetbrainsIde === ide)?.[1];
	if (product === void 0) return [];
	return entriesOf(cachesRoot).filter((folder) => folder.startsWith(product) || !JETBRAINS_PRODUCT_FOLDER.test(folder)).flatMap((folder) => {
		const profiles = path.join(cachesRoot, folder, "JavaScriptDebugger", "chrome-profiles");
		return entriesOf(profiles).map((id) => path.join(profiles, id, name)).filter(isFolder);
	});
}
/**
* Whether a profile folder is there, for {@link closeLeftoverIdeBrowser}: a recorded one the IDE
* removed since, or a name not found under an id, is passed over.
*
* @example
* isFolder('/caches/PhpStorm2026.3/JavaScriptDebugger/chrome-profiles/1/JavascriptDebugType_dw_debug__http___localhost_3000') // => true
*/
function isFolder(candidate) {
	return fs.statSync(candidate, { throwIfNoEntry: false })?.isDirectory() === true;
}
function entriesOf(dir) {
	try {
		return fs.readdirSync(dir);
	} catch {
		return [];
	}
}
/** The process the profile's lock names (`SingletonLock` is a link to `<host>-<pid>`), or `null` without a lock. */
function lockOwner$1(profileDir) {
	try {
		const pid = /-(\d+)$/.exec(fs.readlinkSync(path.join(profileDir, "SingletonLock")));
		return pid === null ? null : Number(pid[1]);
	} catch {
		return null;
	}
}
/** The debugging port a Chrome wrote into its profile (the first line of `DevToolsActivePort`), or `null`. */
function debuggingPort(profileDir) {
	try {
		const firstLine = fs.readFileSync(path.join(profileDir, "DevToolsActivePort"), "utf8").split("\n")[0] ?? "";
		return /^\d+$/.test(firstLine.trim()) ? Number(firstLine.trim()) : null;
	} catch {
		return null;
	}
}
/** Removes the files of {@link PROFILE_RUN_FILES} that are there; says whether one was. */
function removeRunFiles(profileDir) {
	let wasThere = false;
	for (const name of PROFILE_RUN_FILES) {
		const file = path.join(profileDir, name);
		if (fs.lstatSync(file, { throwIfNoEntry: false }) === void 0) continue;
		fs.rmSync(file, { force: true });
		wasThere = true;
	}
	return wasThere;
}
/** Waits until `runs` says no, for `waitMs` at most; tells whether it is gone. */
async function isGoneWithin(runs, waitMs, host) {
	for (let waitedMs = 0; waitedMs < waitMs && runs(); waitedMs += 250) await host.sleep(250);
	return !runs();
}
// src/mcp.ts
/**
* A small MCP client over Streamable HTTP: what `jetbrains.ts` needs to call the tools of an IDE's
* built-in MCP server, and nothing more (no resources, no prompts, no server-sent requests).
*
* Every JSON-RPC message is one POST. A request's answer arrives as one JSON object or as an event
* stream that holds it; both are read.
*/
/**
* A tool that ran and reported a failure of its own (`isError`), as opposed to a server that could
* not be reached. The backends decide which `DEBUG_*` code it becomes.
*/
var McpToolError = class extends Error {
	tool;
	text;
	constructor(tool, text) {
		super(`${tool}: ${text}`);
		this.tool = tool;
		this.text = text;
		this.name = "McpToolError";
	}
};
/**
* `DEBUG_IDE` for a request the server took and did not answer in time, as opposed to a server that
* refused it or is not there. A caller that knows why an answer can be late (the IDE asks its user
* in a dialog first) looks at the IDE again instead of giving up.
*/
var McpNoAnswerError = class extends DebugError {
	constructor(message) {
		super("DEBUG_IDE", message);
		this.name = "McpNoAnswerError";
	}
};
/** What the IDE's settings page offers when the server wants a header this client does not send. */
var MCP_AUTH_HELP = "the IDE's MCP server refused the connection: in the IDE, Settings | Tools | MCP Server, copy the HTTP Stream config, put its url in DW_DEBUG_MCP_URL and its headers as JSON in a 0600 file named by DW_DEBUG_MCP_HEADERS_FILE";
/**
* One session with an MCP server over Streamable HTTP.
*
* Made by `jetbrains.ts` once per `dw debug` command; {@link McpClient.initialize} runs first, every
* later request carries the session id the server returned then.
*
* @example
* ```ts
* const client = new McpClient({ url: 'http://127.0.0.1:64442/stream' })
* await client.initialize()
* const tools = await client.listTools()
* const status = await client.callTool('xdebug_get_debugger_status', {})
* ```
*/
var McpClient = class {
	url;
	extraHeaders;
	callTimeoutMs;
	sessionId = null;
	protocolVersion = null;
	nextRequestId = 1;
	constructor(options) {
		this.url = options.url;
		this.extraHeaders = options.headers ?? {};
		this.callTimeoutMs = options.callTimeoutMs ?? 3e4;
	}
	/**
	* Opens the session: `initialize`, then `notifications/initialized`.
	*
	* @throws {@link DebugError} `DEBUG_IDE` when the server does not answer, `DEBUG_AUTH` on 401 or 403.
	* @example
	* await client.initialize()
	*/
	async initialize() {
		const result = await this.request("initialize", {
			protocolVersion: MCP_PROTOCOL_VERSION,
			capabilities: {},
			clientInfo: {
				name: "dw-debug",
				version: "1"
			}
		});
		this.protocolVersion = isRecord(result) && readString(result, "protocolVersion") || "2025-06-18";
		await this.post({
			jsonrpc: "2.0",
			method: "notifications/initialized"
		}, this.callTimeoutMs);
	}
	/**
	* Ends the session on the server; each `dw debug` command calls it when it is done, so the IDE
	* keeps no session per command until it expires. Never throws: a server that has no such request,
	* or is gone, changes nothing for a command that is over.
	*
	* @example
	* await client.close()
	*/
	async close() {
		if (this.sessionId === null) return;
		const sessionId = this.sessionId;
		this.sessionId = null;
		await fetch(this.url, {
			method: "DELETE",
			redirect: "error",
			headers: {
				...this.extraHeaders,
				"mcp-session-id": sessionId
			},
			signal: AbortSignal.timeout(MCP_CLOSE_TIMEOUT_MS)
		}).then((response) => response.body?.cancel()).catch(() => void 0);
	}
	/**
	* Lists the server's tools, every page of them.
	*
	* @returns The tools with their input schemas, in the server's order.
	* @example
	* const names = (await client.listTools()).map((tool) => tool.name)
	*/
	async listTools() {
		const tools = [];
		let pages = 0;
		let cursor;
		do {
			const result = await this.request("tools/list", cursor === void 0 ? {} : { cursor });
			if (!isRecord(result)) break;
			for (const entry of readRecords(result, "tools")) {
				const name = readString(entry, "name");
				if (name === void 0) continue;
				const description = readString(entry, "description");
				const inputSchema = entry["inputSchema"];
				tools.push({
					name,
					...description === void 0 ? {} : { description },
					...isRecord(inputSchema) ? { inputSchema } : {}
				});
			}
			const next = readString(result, "nextCursor");
			if (next !== void 0 && next !== "" && (next === cursor || ++pages >= 50)) throw new DebugError("DEBUG_IDE", `the IDE's MCP server at ${this.url} does not end its list of tools (the same page again, or more than 50 pages)`);
			cursor = next;
		} while (cursor !== void 0 && cursor !== "");
		return tools;
	}
	/**
	* Calls one tool and returns what it produced.
	*
	* @param name - The tool's name.
	* @param toolArguments - Its arguments.
	* @param timeoutMs - How long the HTTP request may take (a waiting tool needs more than the default).
	* @returns
	* - The tool's structured content when it sent some
	* - Else its text parsed as JSON when it is JSON
	* - Else its text as it is
	* @throws {@link McpToolError} when the tool reports a failure of its own.
	* @example
	* await client.callTool('xdebug_control_session', { sessionId: 's1', action: 'RESUME', timeout: 0 })
	*/
	async callTool(name, toolArguments, timeoutMs = this.callTimeoutMs) {
		const result = await this.request("tools/call", {
			name,
			arguments: toolArguments
		}, timeoutMs);
		if (!isRecord(result)) return result;
		const text = readRecords(result, "content").map((part) => readString(part, "text") ?? "").join("\n");
		if (result["isError"] === true) throw new McpToolError(name, text.trim() || "the tool reported an error");
		const structured = result["structuredContent"];
		if (isRecord(structured)) return structured;
		try {
			return JSON.parse(text);
		} catch {
			return text;
		}
	}
	/** One JSON-RPC request and its result; a JSON-RPC error becomes `DEBUG_IDE`. */
	async request(method, params, timeoutMs = this.callTimeoutMs) {
		const id = this.nextRequestId++;
		const message = await this.post({
			jsonrpc: "2.0",
			id,
			method,
			params
		}, timeoutMs, id);
		if (message === null) throw new McpNoAnswerError(`the IDE's MCP server at ${this.url} gave no answer to ${method}`);
		const error = message["error"];
		if (isRecord(error)) throw new DebugError("DEBUG_IDE", `the IDE's MCP server at ${this.url} refused ${method}: ${readString(error, "message") ?? "no reason given"}`);
		return message["result"];
	}
	/**
	* POSTs one JSON-RPC message. With `expectedId` it returns the response that carries that id, read
	* from a JSON body or from an event stream; without, it returns `null` (a notification has no answer).
	*/
	async post(body, timeoutMs, expectedId) {
		let response;
		try {
			response = await fetch(this.url, {
				method: "POST",
				redirect: "error",
				headers: {
					...this.extraHeaders,
					"content-type": "application/json",
					accept: "application/json, text/event-stream",
					...this.sessionId === null ? {} : { "mcp-session-id": this.sessionId },
					...this.protocolVersion === null ? {} : { "mcp-protocol-version": this.protocolVersion }
				},
				body: JSON.stringify(body),
				signal: AbortSignal.timeout(timeoutMs)
			});
		} catch (error) {
			if (isTimeout(error)) throw this.noAnswerWithin(timeoutMs);
			throw new DebugError("DEBUG_IDE", `the IDE's MCP server does not answer at ${this.url} (${sendFailureReason(error)}): start the IDE and enable Settings | Tools | MCP Server`);
		}
		if (response.status === 401 || response.status === 403) {
			await response.body?.cancel();
			throw new DebugError("DEBUG_AUTH", MCP_AUTH_HELP);
		}
		if (!response.ok) {
			await response.body?.cancel();
			throw new DebugError("DEBUG_IDE", `the IDE's MCP server at ${this.url} answered HTTP ${response.status}`);
		}
		const returnedSession = response.headers.get("mcp-session-id");
		if (returnedSession !== null && returnedSession !== "") this.sessionId = returnedSession;
		if (expectedId === void 0) {
			await response.body?.cancel();
			return null;
		}
		const contentType = response.headers.get("content-type") ?? "";
		let text;
		try {
			if (contentType.includes("text/event-stream")) return await readEventStream(response, expectedId);
			text = await response.text();
		} catch (error) {
			if (isTimeout(error)) throw this.noAnswerWithin(timeoutMs);
			throw new DebugError("DEBUG_IDE", `the IDE's MCP server at ${this.url} closed the connection before it answered: is the IDE still running?`);
		}
		try {
			const parsed = JSON.parse(text);
			return isRecord(parsed) && isAnswerTo(parsed, expectedId) ? parsed : null;
		} catch {
			return null;
		}
	}
	noAnswerWithin(timeoutMs) {
		return new McpNoAnswerError(`the IDE's MCP server at ${this.url} gave no answer within ${Math.round(timeoutMs / 1e3)} s`);
	}
};
/** Whether a request ended because its time ran out (`AbortSignal.timeout`). */
function isTimeout(error) {
	return error instanceof Error && error.name === "TimeoutError";
}
/**
* Why a request could not be sent, in the system's own word (`ECONNREFUSED`). fetch's text for a
* request it never sent is not passed on: for a header it will not send it quotes the header's value,
* and that value is a credential.
*/
function sendFailureReason(error) {
	const cause = error instanceof Error ? error.cause : void 0;
	return (isRecord(cause) ? readString(cause, "code") : void 0) ?? "the request could not be sent";
}
/**
* Reads an event stream until the JSON-RPC response with `expectedId` arrives, then lets the stream go.
* Notifications the server sends first (progress, logging) are passed over, and so is a request of
* the server's own, whose id may be the same number.
*/
async function readEventStream(response, expectedId) {
	if (response.body === null) return null;
	const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
	let buffered = "";
	try {
		for (;;) {
			const { value, done } = await reader.read();
			buffered += value ?? "";
			const events = buffered.split(/\r?\n\r?\n/);
			buffered = done ? "" : events.pop() ?? "";
			for (const event of events) {
				const message = eventMessage(event);
				if (message !== null && isAnswerTo(message, expectedId)) return message;
			}
			if (done) return null;
		}
	} finally {
		await reader.cancel().catch(() => void 0);
	}
}
/**
* Whether a JSON-RPC message is the answer to the request `expectedId`: it carries that id and no
* method (a message with a method is the server asking, not answering). `post` asks it of a JSON body
* and of each event of a stream.
*
* @example
* isAnswerTo({ jsonrpc: '2.0', id: 2, result: {} }, 2)              // => true
* isAnswerTo({ jsonrpc: '2.0', id: 2, method: 'roots/list' }, 2)    // => false
* isAnswerTo({ jsonrpc: '2.0', id: 1, result: {} }, 2)              // => false
*/
function isAnswerTo(message, expectedId) {
	return message["id"] === expectedId && message["method"] === void 0;
}
/** The JSON object in one event's `data:` lines, or `null` when it holds none. */
function eventMessage(event) {
	const data = event.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).replace(/^ /, "")).join("\n");
	if (data === "") return null;
	try {
		const parsed = JSON.parse(data);
		return isRecord(parsed) ? parsed : null;
	} catch {
		return null;
	}
}
// src/utils/inBatches.ts
/**
* Cuts a list into runs of at most `size`, in order; the JetBrains backend sends its breakpoints
* this way because one tool call takes 50 of them.
*
* @param items - The list.
* @param size - The most one run holds (1 or more).
* @returns The runs; none for an empty list.
* @example
* inBatches([1, 2, 3], 2) // => [[1, 2], [3]]
*/
function inBatches(items, size) {
	const batches = [];
	for (let start = 0; start < items.length; start += size) batches.push(items.slice(start, start + size));
	return batches;
}
// src/utils/isSameFile.ts
/**
* Whether two paths name one file, links followed; the commands and the JetBrains backend compare a
* path dw recorded with the one an IDE reports (`/tmp/a.ts` and `/private/tmp/a.ts`). For a file that
* is gone, the folders above it that are still there decide.
*
* @example
* isSameFile('/tmp/a.ts', '/private/tmp/a.ts')       // => true on macOS, where /tmp is a link
* isSameFile('/tmp/gone.ts', '/private/tmp/gone.ts') // => true there too, though no such file exists
*/
function isSameFile(left, right) {
	return path.resolve(left) === path.resolve(right) || realPathOf(left) === realPathOf(right);
}
/** A path with its links followed: the file's own, or for a file that is gone its nearest folder's that is there, and the rest as written. */
function realPathOf(file) {
	const resolved = path.resolve(file);
	try {
		return fs.realpathSync(resolved);
	} catch {
		const folder = path.dirname(resolved);
		return folder === resolved ? resolved : path.join(realPathOf(folder), path.basename(resolved));
	}
}
// src/jetbrains.ts
/**
* The `jetbrains` backend: PhpStorm's Debugger MCP Toolset, called through the IDE's built-in MCP
* server. The `xdebug_*` tools are the IntelliJ Platform's XDebugger, so the same calls drive the
* JavaScript debugger and the PHP debugger.
*
* What each method sends is one row of {@link SENT_PROPERTIES}; `connect` checks those rows against
* the schemas the IDE itself lists, so a toolset that changed fails there, by name, not in mid-walkthrough.
*/
/**
* Every tool this backend calls, with the properties it sends to it. `a[].b` is property `b` of the
* items of list `a`. `projectPath` is not listed: it is sent wherever a tool's schema has it.
*/
var SENT_PROPERTIES = {
	xdebug_start_debugger_session: ["configurationName", "timeout"],
	xdebug_control_session: [
		"sessionId",
		"action",
		"timeout"
	],
	xdebug_get_debugger_status: ["sessionId"],
	xdebug_get_stack: ["sessionId"],
	xdebug_get_frame_values: ["sessionId", "frameIndex"],
	xdebug_get_value_by_path: [
		"sessionId",
		"frameIndex",
		"path"
	],
	xdebug_evaluate_expression: [
		"sessionId",
		"frameIndex",
		"expression"
	],
	xdebug_set_breakpoints: [
		"breakpoints",
		"breakpoints[].filePath",
		"breakpoints[].line"
	],
	xdebug_remove_breakpoints: [
		"breakpoints",
		"breakpoints[].breakpointId",
		"breakpoints[].owner"
	],
	xdebug_list_breakpoints: [],
	get_run_configurations: []
};
/** What a session on a page sends besides: its run configuration is written through the IDE. */
var PAGE_CONFIG_PROPERTIES = { create_new_file: [
	"pathInProject",
	"text",
	"overwrite"
] };
/** How long the IDE gets to end a session before `STOP` returns. */
var STOP_TIMEOUT_MS = 5e3;
/**
* {@link DebuggerBackend} over PhpStorm's Debugger MCP Toolset.
*
* Made by `cli.ts` for a session whose `--ide` is `phpstorm` or `webstorm`; {@link JetBrainsBackend.connect}
* runs before any other method.
*
* @example
* ```ts
* const backend = new JetBrainsBackend({ ide: 'phpstorm', project: '/abs/web', endpoint: 'http://127.0.0.1:64442/stream' })
* await backend.connect()
* const started = await backend.start('dw debug: Chrome 9222')
* ```
*/
var JetBrainsBackend = class {
	options;
	client;
	sleep;
	now;
	tools = [];
	schemas = /* @__PURE__ */ new Map();
	constructor(options) {
		this.options = options;
		this.client = new McpClient({
			url: options.endpoint,
			...options.headers === void 0 ? {} : { headers: options.headers }
		});
		this.sleep = options.sleep ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
		this.now = options.now ?? Date.now;
	}
	async connect() {
		await this.client.initialize();
		this.tools = await this.client.listTools();
		this.schemas = new Map(this.tools.map((tool) => [tool.name, tool.inputSchema ?? {}]));
		const missing = missingFromToolset(this.tools);
		if (missing !== null) throw new DebugError("DEBUG_IDE", `the MCP server of ${this.options.ide} at ${this.options.endpoint} ${missing}`);
	}
	async start(config) {
		const before = (await this.liveSessions(config)).map((session) => session.sessionId);
		let answer = {};
		try {
			const result = await this.callTool("xdebug_start_debugger_session", {
				configurationName: config,
				timeout: SESSION_START_TIMEOUT_MS
			}, SESSION_START_TIMEOUT_MS + IDE_WAIT_GRACE_MS);
			if (isRecord(result)) answer = result;
		} catch (error) {
			if (error instanceof McpToolError) throw toolFailure(error, "DEBUG_CONFIG");
			if (!(error instanceof McpNoAnswerError)) throw error;
		}
		const sessionId = readString(answer, "sessionId");
		if (sessionId !== void 0 && before.includes(sessionId)) throw new DebugError("DEBUG_STATE", `"${config}" runs in the IDE already (session ${sessionId}): stop it there, then run this command again (dw ends what it started, so it starts its own)`);
		const output = readString(answer, "output");
		const state = sessionState(readString(answer, "state"));
		if (sessionId !== void 0 || state === "failed_to_start") return {
			sessionId: sessionId ?? "",
			state: state ?? "running",
			...output === void 0 ? {} : { output }
		};
		const started = (await this.liveSessions(config)).find((session) => !before.includes(session.sessionId));
		if (started !== void 0) return started;
		throw new DebugError("DEBUG_CONFIG", `the IDE started no session for "${config}": it asks in a dialog ("Confirm Command Execution") before it runs a configuration for an MCP client. If that dialog is still open, press Deny (an Allow now would start a session dw no longer waits for), run this command again and press Allow while it waits; or switch on "Run shell commands or run configurations without confirmation (brave mode)" in Settings | Tools | MCP Server`);
	}
	async isRunning(config) {
		return (await this.liveSessions(config)).length > 0;
	}
	/**
	* Starts a page session in a Chrome the IDE opens itself, through dw's run configuration of the
	* page's origin (written through the IDE when it is not there as it should be). When no session
	* comes of it, the file is deleted only while its text is exactly what this call started with: an
	* edit made meanwhile, in the IDE or by hand, keeps it. `wroteConfig` names the file while it is there.
	*/
	async startBrowserDebug(target, project) {
		const config = pageConfigName(new URL(target.url).origin);
		const file = pageRunConfigFile(project);
		const existing = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
		const kind = existing === null ? null : pageRunConfigKind(existing, config);
		if (kind === "foreign") throw new DebugError("DEBUG_CONFIG", `${file} holds a run configuration dw did not write as it is now (it was changed in the IDE, or is another one): dw does not overwrite it. Move the file away, or delete that configuration in the IDE, and run this command again`);
		const xml = existing !== null && kind === "changed" ? withPageAddress(existing, target.url) : pageRunConfigXml(config, target.url);
		const isListed = (await this.runConfigurationNames()).includes(config);
		const isWritten = existing === xml;
		let wroteNow = false;
		if (!isListed || existing !== null && !isWritten) {
			const missing = missingFromToolset(this.tools, PAGE_CONFIG_PROPERTIES);
			if (missing !== null) throw new DebugError("DEBUG_IDE", `the MCP server of ${this.options.ide} at ${this.options.endpoint} ${missing}`);
			await this.call("create_new_file", {
				pathInProject: path.relative(project, file),
				text: xml,
				overwrite: true
			});
			wroteNow = true;
			if (!await this.listsRunConfiguration(config).catch(async (error) => {
				await this.removeAsWritten(file, config, xml);
				throw error;
			})) {
				await this.removeAsWritten(file, config, xml);
				throw new DebugError("DEBUG_CONFIG", `the IDE does not list "${config}": create it by hand (Run | Edit Configurations | + | JavaScript Debug, with the page's address as its URL) and run this command again`);
			}
		}
		const started = await this.start(config).catch(async (error) => {
			if (wroteNow) await this.removeAsWritten(file, config, xml);
			throw error;
		});
		if (started.state === "failed_to_start") await this.removeAsWritten(file, config, xml);
		return {
			...started,
			config,
			wroteConfig: fs.existsSync(file) ? file : null,
			ideBrowserProfile: ideBrowserProfileName(config)
		};
	}
	async listBreakpoints() {
		const result = await this.call("xdebug_list_breakpoints", {});
		if (!isRecord(result)) return [];
		return readRecords(result, "breakpoints").flatMap((entry) => {
			const id = readString(entry, "id");
			const file = readString(entry, "file");
			const line = readNumber(entry, "line");
			if (id === void 0 || file === void 0 || line === void 0) return [];
			return [{
				id,
				position: {
					filePath: this.localPath(file),
					line
				}
			}];
		});
	}
	async setBreakpoints(points) {
		const set = [];
		try {
			for (const batch of inBatches(points, 50)) {
				const result = await this.call("xdebug_set_breakpoints", { breakpoints: batch.map((point) => ({
					filePath: point.filePath,
					line: point.line
				})) }, "DEBUG_BREAKPOINT");
				for (const [position, entry] of (isRecord(result) ? readRecords(result, "results") : []).entries()) {
					const point = batch[readNumber(entry, "index") ?? position];
					const added = entry["added"];
					const id = readString(entry, "breakpointId") ?? (isRecord(added) ? readString(added, "id") : void 0);
					if (point !== void 0 && id !== void 0 && entry["success"] !== false) set.push({
						id,
						position: point
					});
				}
			}
		} catch (error) {
			throw !await this.removeBreakpoints(set).then(() => true, () => false) && error instanceof DebugError ? new LeftBreakpointsError(error, set, "the IDE") : error;
		}
		return set;
	}
	async removeBreakpoints(breakpoints) {
		if (breakpoints.length === 0) return;
		const removal = async (owner, ids) => {
			const refused = [];
			for (const batch of inBatches(ids, 50)) {
				const answer = await this.call("xdebug_remove_breakpoints", { breakpoints: batch.map((breakpointId) => ({
					breakpointId,
					owner
				})) }, "DEBUG_BREAKPOINT");
				for (const [position, result] of (isRecord(answer) ? readRecords(answer, "results") : []).entries()) {
					if (result["removed"] !== false && result["success"] !== false) continue;
					const id = readString(result, "breakpointId") ?? batch[readNumber(result, "index") ?? position];
					if (id !== void 0) refused.push(id);
				}
			}
			return refused;
		};
		const notRemoved = await removal("agent", breakpoints.map((breakpoint) => breakpoint.id));
		if (notRemoved.length === 0) return;
		const inIde = await this.listBreakpoints();
		const stillOwn = breakpoints.filter((own) => notRemoved.includes(own.id) && inIde.some((listed) => listed.id === own.id && listed.position.line === own.position.line && isSameFile(listed.position.filePath, own.position.filePath)));
		if (stillOwn.length === 0) return;
		const left = await removal("user", stillOwn.map((breakpoint) => breakpoint.id));
		if (left.length > 0) throw new DebugError("DEBUG_BREAKPOINT", `the IDE did not remove ${left.length} breakpoint(s) dw set (${left.join(", ")})`);
	}
	status(sessionId) {
		return this.statusWithin(sessionId, IDE_CALL_TIMEOUT_MS);
	}
	async waitForPause(sessionId, timeoutMs) {
		const deadline = this.now() + timeoutMs;
		let result;
		try {
			result = await this.callTool("xdebug_control_session", {
				sessionId,
				action: "WAIT_FOR_PAUSE",
				timeout: timeoutMs
			}, waitRequestTimeout(deadline, this.now()));
		} catch (error) {
			if (error instanceof McpNoAnswerError) return { state: "running" };
			if (error instanceof McpToolError) return this.statusWithin(sessionId, waitRequestTimeout(deadline, this.now()));
			throw error;
		}
		const answer = isRecord(result) ? result : {};
		const waited = this.statusOf(readString(answer, "status"), answer["newPosition"]);
		return waited.state === "paused" && waited.position === void 0 ? this.statusWithin(sessionId, waitRequestTimeout(deadline, this.now())) : waited;
	}
	/** {@link JetBrainsBackend.status} with requests that may take `timeoutMs` at most each. */
	async statusWithin(sessionId, timeoutMs) {
		let result;
		try {
			result = await this.callTool("xdebug_get_debugger_status", { sessionId }, timeoutMs);
		} catch (error) {
			if (!(error instanceof McpToolError)) throw error;
			if (await this.isListed(sessionId, timeoutMs)) throw toolFailure(error, "DEBUG_IDE");
			return { state: "stopped" };
		}
		const session = (isRecord(result) ? readRecords(result, "sessions") : []).find((entry) => readString(entry, "sessionId") === sessionId);
		if (session === void 0) return { state: "stopped" };
		return this.statusOf(readString(session, "state"), session["currentPosition"]);
	}
	async stack(sessionId) {
		const result = await this.call("xdebug_get_stack", { sessionId });
		if (!isRecord(result)) return [];
		return readRecords(result, "frames").map((entry) => {
			const file = readString(entry, "file");
			const line = readNumber(entry, "line");
			return {
				label: readString(entry, "presentation") ?? "",
				...file === void 0 ? {} : { file: this.localPath(file) },
				...line === void 0 ? {} : { line }
			};
		});
	}
	async frameValues(sessionId, frameIndex) {
		return parseValueTree(textOf(await this.call("xdebug_get_frame_values", {
			sessionId,
			frameIndex
		})));
	}
	async valueAt(sessionId, frameIndex, valuePath) {
		return {
			...presentedValue(textOf(await this.call("xdebug_get_value_by_path", {
				sessionId,
				frameIndex,
				path: valuePath
			})), valuePath.at(-1)),
			name: valuePath.join(".")
		};
	}
	async evaluate(sessionId, frameIndex, expression) {
		return {
			...presentedValue(textOf(await this.call("xdebug_evaluate_expression", {
				sessionId,
				frameIndex,
				expression
			})), expression),
			name: expression
		};
	}
	async resume(sessionId) {
		await this.call("xdebug_control_session", {
			sessionId,
			action: "RESUME",
			timeout: 0
		});
	}
	async stop(sessionId) {
		try {
			await this.callTool("xdebug_control_session", {
				sessionId,
				action: "STOP",
				timeout: STOP_TIMEOUT_MS
			});
		} catch (error) {
			if (!(error instanceof McpToolError)) throw error;
			if ((await this.status(sessionId)).state !== "stopped") throw toolFailure(error, "DEBUG_IDE");
		}
	}
	close() {
		return this.client.close();
	}
	async removeConfig(file, config) {
		const written = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
		if (written !== null && !isPageRunConfigOf(written, config)) return "kept";
		fs.rmSync(file, { force: true });
		if (this.schemas.has("invoke_ide_action")) await this.callTool("invoke_ide_action", { actionId: "Synchronize" });
		return "removed";
	}
	/**
	* Deletes the page run configuration file of a start that came to nothing, only while its text is
	* exactly `written`, the text the start went with: an edit made while the start waited (its address
	* changed by hand, a setting added in the IDE) keeps the file. Never throws: the start's own failure
	* is the one the user needs.
	*/
	async removeAsWritten(file, config, written) {
		if ((fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null) !== written) return;
		await this.removeConfig(file, config).catch(() => void 0);
	}
	/**
	* Whether the IDE's list of debugger sessions still has `sessionId` as a live one (running or paused).
	*
	* Why it exists: the status call for a session can be refused for a reason that has nothing to do
	* with the session, and only a session the IDE no longer lists has ended. Asked by
	* {@link JetBrainsBackend.statusWithin} after such a refusal.
	*
	* @param sessionId - The debugger session's id.
	* @param timeoutMs - How long the request may take.
	* @returns `false` when the list has no such session, or lists it as stopped.
	* @throws {@link DebugError} `DEBUG_IDE` when the IDE refuses the list too.
	* @example
	* ```ts
	* await this.isListed('sess-1', 30_000) // => true while sess-1 runs or sits paused
	* ```
	*/
	async isListed(sessionId, timeoutMs) {
		const result = await this.call("xdebug_get_debugger_status", {}, "DEBUG_IDE", timeoutMs);
		return (isRecord(result) ? readRecords(result, "sessions") : []).some((session) => {
			const state = sessionState(readString(session, "state"));
			return readString(session, "sessionId") === sessionId && (state === "running" || state === "paused");
		});
	}
	/** The live sessions (running or paused) of run configuration `config`, in the IDE's order. */
	async liveSessions(config) {
		const result = await this.call("xdebug_get_debugger_status", {});
		return (isRecord(result) ? readRecords(result, "sessions") : []).flatMap((session) => {
			const sessionId = readString(session, "sessionId");
			const state = sessionState(readString(session, "state"));
			const ofConfig = [readString(session, "runConfigurationName"), readString(session, "name")].includes(config);
			return sessionId !== void 0 && ofConfig && (state === "running" || state === "paused") ? [{
				sessionId,
				state
			}] : [];
		});
	}
	/** The names of the project's run configurations, as `get_run_configurations` lists them. */
	async runConfigurationNames() {
		return namesIn(await this.call("get_run_configurations", {}));
	}
	/** Asks for the run configurations every 500 ms, for 10 s by the clock, until `config` is among them. */
	async listsRunConfiguration(config) {
		const deadline = this.now() + RUN_CONFIG_WAIT_MS;
		do {
			await this.sleep(500);
			if ((await this.runConfigurationNames()).includes(config)) return true;
		} while (this.now() < deadline);
		return false;
	}
	/** A tool call whose own failure ends the command with `failure`. */
	async call(tool, toolArguments, failure = "DEBUG_IDE", timeoutMs = IDE_CALL_TIMEOUT_MS) {
		try {
			return await this.callTool(tool, toolArguments, timeoutMs);
		} catch (error) {
			throw error instanceof McpToolError ? toolFailure(error, failure) : error;
		}
	}
	/** A tool call in this project: `projectPath` goes along wherever the tool's schema lists it. */
	callTool(tool, toolArguments, timeoutMs = IDE_CALL_TIMEOUT_MS) {
		const takesProject = propertiesOf(this.schemas.get(tool))?.["projectPath"] !== void 0;
		return this.client.callTool(tool, takesProject ? {
			...toolArguments,
			projectPath: this.options.project
		} : toolArguments, timeoutMs);
	}
	statusOf(state, position) {
		const filePath = isRecord(position) ? readString(position, "filePath") : void 0;
		const line = isRecord(position) ? readNumber(position, "line") : void 0;
		return {
			state: sessionState(state) ?? "stopped",
			...filePath === void 0 || line === void 0 ? {} : { position: {
				filePath: this.localPath(filePath),
				line
			} }
		};
	}
	/** A path of the IDE's as a plain absolute path: a `file://` URL decoded, a relative one under the project. */
	localPath(filePath) {
		return path.resolve(this.options.project, plainPath(filePath));
	}
};
/** The failure of a tool as the command's failure. The tool's text may quote values: secrets are masked. */
function toolFailure(error, code) {
	return new DebugError(code, `${error.tool}: ${maskSecrets(error.text)}`);
}
/**
* Says what the IDE's tool list lacks of what this backend sends; `connect` and `dw doctor` call it
* on the answer to `tools/list`.
*
* @param tools - The tools the IDE's MCP server lists.
* @param sent - The tools to look for, each with the properties sent to it ({@link SENT_PROPERTIES} unless given).
* @returns
* - `null` when every tool of `sent` is there with every property sent to it
* - Else the reason, naming the missing tools or the first tool and property that is missing
* @example
* missingFromToolset([]) // => 'has no tool xdebug_start_debugger_session, …: dw debug needs the Debugger MCP Toolset …'
*/
function missingFromToolset(tools, sent = SENT_PROPERTIES) {
	const schemas = new Map(tools.map((tool) => [tool.name, tool.inputSchema ?? {}]));
	const missingTools = Object.keys(sent).filter((tool) => !schemas.has(tool));
	if (missingTools.length > 0) return `has no tool ${missingTools.join(", ")}: dw debug needs the Debugger MCP Toolset (PhpStorm has it, WebStorm does not)`;
	for (const [tool, properties] of Object.entries(sent)) for (const property of properties) if (!schemaLists(schemas.get(tool), property)) return `lists no property "${property}" for its tool ${tool}: this version's Debugger MCP Toolset differs from the one dw debug was written for`;
	return null;
}
/** Whether a tool's input schema lists `property` (`a[].b`: `b` of the items of `a`). */
function schemaLists(schema, property) {
	const [listName, itemProperty] = property.split("[].");
	const topLevel = propertiesOf(schema);
	if (listName === void 0 || topLevel === void 0) return false;
	if (itemProperty === void 0) return topLevel[listName] !== void 0;
	const list = topLevel[listName];
	const ofItems = propertiesOf(isRecord(list) ? resolved(list["items"], schema) : void 0);
	return ofItems === void 0 || ofItems[itemProperty] !== void 0;
}
function propertiesOf(schema) {
	const properties = schema?.["properties"];
	return isRecord(properties) ? properties : void 0;
}
/** A sub-schema, with a local `$ref` (`#/$defs/Name`) followed into the tool's schema. */
function resolved(subSchema, root) {
	if (!isRecord(subSchema)) return void 0;
	const reference = readString(subSchema, "$ref");
	if (reference === void 0 || !reference.startsWith("#/")) return subSchema;
	let target = root;
	for (const key of reference.slice(2).split("/")) target = isRecord(target) ? target[key] : void 0;
	return isRecord(target) ? target : void 0;
}
/** A state the IDE reported, in this package's words; `undefined` for a text that is none of them. */
function sessionState(state) {
	return [
		"running",
		"paused",
		"stopped",
		"failed_to_start"
	].find((candidate) => candidate === state?.toLowerCase());
}
/** Every text found under a key `name` in a tool's answer, however the answer nests its entries. */
function namesIn(answer) {
	if (Array.isArray(answer)) return answer.flatMap(namesIn);
	if (!isRecord(answer)) return [];
	const ownName = readString(answer, "name");
	return [...ownName === void 0 ? [] : [ownName], ...Object.values(answer).flatMap(namesIn)];
}
/** The text of a tool that answers in text, whether it arrived bare or as the one text of an object. */
function textOf(result) {
	if (typeof result === "string") return result;
	if (isRecord(result)) return Object.values(result).find((value) => typeof value === "string") ?? "";
	return result === null || result === void 0 ? "" : JSON.stringify(result);
}
/** A type the debugger appends to a value: ` {int}`, ` {App\Models\Cart}`. An object's own braces hold `:` or spaces. */
var TYPE_SUFFIX = /(?:^| )\{([^{}:,="\s]+)\}$/;
/**
* Reads one value as the toolset presents it: `name = value {type}`, the type being optional.
*
* Called for each line of {@link parseValueTree} and for the answers of `xdebug_get_value_by_path`
* and `xdebug_evaluate_expression`.
*
* @param presentation - One line of the toolset's text (the first line of a longer answer is used).
* @param knownName - The name the text starts with, when the caller knows it: an expression can
*   hold ` = ` itself.
* @returns The value: its name (`''` when the text has none) and its text without its type. The
*   comment mark the JavaScript debugger puts before an object's preview is left out.
* @example
* presentedValue('count = 3 {int}')                           // => { name: 'count', value: '3' }
* presentedValue('body =  // Object {total: 1200}', 'body')   // => { name: 'body', value: 'Object {total: 1200}' }
* presentedValue('"WELCOME10"')                               // => { name: '', value: '"WELCOME10"' }
*/
function presentedValue(presentation, knownName) {
	const firstLine = presentation.trim().split(/\r?\n/)[0] ?? "";
	const separator = knownName !== void 0 && firstLine.startsWith(`${knownName} = `) ? knownName.length : firstLine.indexOf(" = ");
	const name = separator === -1 ? "" : firstLine.slice(0, separator);
	const shown = (separator === -1 ? firstLine : firstLine.slice(separator + 3)).trim().replace(/^\/\/\s*/, "");
	const type = TYPE_SUFFIX.exec(shown);
	if (type === null) return {
		name,
		value: shown
	};
	const withoutType = shown.slice(0, type.index).trim();
	return {
		name,
		value: withoutType === "" ? `{${type[1]}}` : withoutType
	};
}
/** One line of the value tree: its indent (nested lines have one), its `+` mark and the value's text. */
var TREE_LINE = /^(?<indent>[│\s]*)(?<branch>[├└]─ ?)?(?<mark>\+ ?)?(?<presentation>.*)$/u;
/**
* Reads the top-level values of the tree `xdebug_get_frame_values` returns: one value per line,
* `├─ ` or `└─ ` before it, `+` before a value that has children, nested values indented under theirs.
*
* @param tree - The toolset's text.
* @returns The frame's own values in the tree's order; children are left out.
* @example
* parseValueTree('├─ count = 3 {int}\n└─ +cart = {Cart}\n   └─ items = 2')
* // => [{ name: 'count', value: '3' }, { name: 'cart', value: '{Cart}' }]
*/
function parseValueTree(tree) {
	const values = [];
	const lines = tree.split(/\r?\n/);
	const isDrawnWithBranches = lines.some((line) => /^[│\s]*[├└]─/u.test(line));
	for (const line of lines) {
		const parts = TREE_LINE.exec(line)?.groups;
		if (parts === void 0 || parts["presentation"] === void 0 || parts["presentation"].trim() === "") continue;
		const previous = values.at(-1);
		if (isDrawnWithBranches && parts["branch"] === void 0 && previous !== void 0) {
			if (!line.startsWith("│")) previous.value = `${previous.value} ${parts["presentation"].trim()}`;
			continue;
		}
		if (parts["indent"] !== "") continue;
		const value = presentedValue(parts["presentation"]);
		if (value.name === "" && previous !== void 0) {
			previous.value = `${previous.value} ${value.value}`;
			continue;
		}
		values.push(value);
	}
	return values;
}
// src/layout.ts
/**
* The arithmetic of `dw debug layout`: the Debug browser on the left, the IDE on the right, and
* under the browser a free strip where the Note goes.
*
* `scripts/dw` reads the screen and moves the windows; this file only computes the frames.
*/
/**
* Computes where `dw debug layout` puts the Debug browser, the IDE windows and the Note.
*
* @param screen - The screen's size, the top and Dock allowances, and the two shares.
* @returns
* - `browser`: from the left edge, as wide as its share, above the Note strip
* - `ide`: the rest of the width, the whole usable height
* - `note`: an anchor just under the browser (the HUD puts a Note to the right of its anchor, its top
*   on the anchor's), and the browser's width less the margins
* @example
* debugLayout({ width: 1728, height: 1117, top: 33, dock: 0 })
* // => { browser: [0, 33, 725, 694], ide: [725, 33, 1003, 1084], note: { anchor: [0, 735, 1, 1], width: 703 } }
*/
function debugLayout(screen) {
	const usableHeight = screen.height - screen.top - screen.dock;
	const browserWidth = Math.floor(screen.width * (screen.browserPercent ?? 42) / 100);
	const noteHeight = Math.floor(usableHeight * (screen.notePercent ?? 36) / 100);
	return {
		browser: [
			0,
			screen.top,
			browserWidth,
			usableHeight - noteHeight
		],
		ide: [
			browserWidth,
			screen.top,
			screen.width - browserWidth,
			usableHeight
		],
		note: {
			anchor: [
				0,
				screen.top + usableHeight - noteHeight + 8,
				1,
				1
			],
			width: browserWidth - 22
		}
	};
}
// src/utils/inlineCode.ts
/**
* Wraps a text as Markdown inline code, whatever backticks it holds; the Note and the page use it
* for run-time values and paths.
*
* @param text - One line of text.
* @returns The text between backticks: one more than its longest run of them, padded where it
*   starts or ends with one.
* @example
* inlineCode('count = 3')   // => '`count = 3`'
* inlineCode('tpl = `a`')   // => '`` tpl = `a` ``'
*/
function inlineCode(text) {
	text = text.replace(/\s+/g, " ");
	const longestRun = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
	const fence = "`".repeat(longestRun + 1);
	const padding = longestRun > 0 ? " " : "";
	return `${fence}${padding}${text}${padding}${fence}`;
}
// src/pausePage.ts
/**
* The Markdown of one Pause: the Explainer page (what the line means, the code around it with its
* run-time values, a picture of the browser) and the Note (the meaning and the values).
*
* `dw debug show` builds both from one {@link PauseSnapshot}; `scripts/dw` then shows them with
* `dw explain` and `dw note`. Nothing here talks to an IDE.
*/
/** The code fence language of each file extension the Explainer highlights. */
var LANGUAGES = /* @__PURE__ */ new Set([
	"ts",
	"tsx",
	"js",
	"jsx",
	"mjs",
	"php",
	"vue",
	"py",
	"rb",
	"go",
	"java",
	"kt"
]);
/** The first and the last line of a private key written in a source file. */
var PRIVATE_KEY_BEGIN = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;
var PRIVATE_KEY_END = /-----END [A-Z ]*PRIVATE KEY-----/;
/**
* Cuts the lines around a paused line out of its file; {@link pageMarkdown} shows them as the page's code.
*
* @param source - The whole file's text.
* @param line - The paused line, counted from 1.
* @returns
* - `code`: the paused line with up to 6 lines before and 6 after
* - `row`: where the paused line is in `code`, counted from 1 (the row a `values` fence names)
* - `null` when the file has no such line
* @example
* excerpt('a\nb\nc\n', 2) // => { code: 'a\nb\nc', row: 2 }
* excerpt('a\nb\nc\n', 9) // => null
*/
function excerpt(source, line) {
	const lines = source.split(/\r?\n/);
	if (lines.at(-1) === "") lines.pop();
	if (!Number.isInteger(line) || line < 1 || line > lines.length) return null;
	const firstLine = Math.max(1, line - 6);
	const lastLine = Math.min(lines.length, line + 6);
	let isInPrivateKey = false;
	return {
		code: lines.map((text, index) => {
			if (PRIVATE_KEY_BEGIN.test(text)) isInPrivateKey = true;
			let masked = isInPrivateKey ? SECRET_MASK : maskSecrets(text);
			if (PRIVATE_KEY_END.test(text)) isInPrivateKey = false;
			const above = lines[index - 1];
			if (!isInPrivateKey && above !== void 0) {
				const together = maskSecrets(`${above}\n${masked}`).split("\n");
				if (together.length === 2 && together[1] !== void 0) masked = together[1];
			}
			return masked;
		}).slice(firstLine - 1, lastLine).join("\n"),
		row: line - firstLine + 1
	};
}
/**
* Builds the Explainer page of a Pause.
*
* @param page.meaning - The content of the `--meaning` file.
* @param page.title - The Pause's title, used in the picture's `alt`.
* @param page.snapshot - What was read at the Pause.
* @param page.source - The paused file's text, or `null` when the local file could not be read.
* @param page.picture - The picture's file name under `images/`, or `null` when there is none.
* @returns
* - The meaning (a secret-shaped text in it masked), the paused position, the code around the line, a
*   `values` fence on the line's row, the picture
* - Without values: no `values` fence. Without a picture: no image line
* - Without the file (or with a line it does not have): no code and no fence, the values as a list
* @example
* pageMarkdown({ meaning: 'カートを送る。', title: '1/3 送信', snapshot, source: fileText, picture: 'pause-20261209-231500-1.png' })
*/
function pageMarkdown(page) {
	const { snapshot } = page;
	const blocks = [maskSecrets(page.meaning).trim(), `**止まった位置** ${inlineCode(maskSecrets(`${snapshot.shownFile}:${snapshot.line}`))}（${snapshot.label === "" ? "" : `${inlineCode(maskSecrets(snapshot.label))}・`}${escapeHtml(snapshot.session)}）`];
	const around = page.source === null ? null : excerpt(page.source, snapshot.line);
	if (around === null) {
		if (snapshot.valueLines.length > 0) blocks.push(valueList(snapshot.valueLines));
	} else {
		const { code } = around;
		const fence = fenceFor(code);
		blocks.push(`${fence}${languageOf(snapshot.file)}\n${code}\n${fence}`);
		if (snapshot.valueLines.length > 0) {
			const rows = snapshot.valueLines.map((valueLine) => `${around.row}: ${valueLine}`);
			blocks.push([
				"```values",
				"source: run",
				...rows,
				"```"
			].join("\n"));
		}
	}
	if (page.picture !== null) blocks.push(`<img src="../images/${escapeHtml(page.picture)}" alt="${escapeHtml(page.title)} のときのブラウザ" width="860">`);
	return `${blocks.filter((block) => block !== "").join("\n\n")}\n`;
}
/**
* Builds the Note of a Pause: the meaning, then the values.
*
* @param note.meaning - The content of the `--meaning` file.
* @param note.valueLines - One `name = value` line per chosen value.
* @returns The meaning (a secret-shaped text in it masked), then `**値**` and the values as a list of
*   inline code; the meaning alone when there are none.
* @example
* noteMarkdown({ meaning: 'カートを送る。', valueLines: ['count = 3'] })
* // => 'カートを送る。\n\n**値**\n\n- `count = 3`\n'
*/
function noteMarkdown(note) {
	const blocks = [maskSecrets(note.meaning).trim()];
	if (note.valueLines.length > 0) blocks.push("**値**", valueList(note.valueLines));
	return `${blocks.filter((block) => block !== "").join("\n\n")}\n`;
}
function valueList(valueLines) {
	return valueLines.map((valueLine) => `- ${inlineCode(valueLine)}`).join("\n");
}
/** The fence language of a file, by its extension; `''` for one the Explainer does not highlight. */
function languageOf(file) {
	const extension = path.extname(file).slice(1).toLowerCase();
	return LANGUAGES.has(extension) ? extension : "";
}
/** A code fence longer than any run of backticks in the code, three at least. */
function fenceFor(code) {
	let longestRun = 0;
	for (const run of code.matchAll(/`+/g)) longestRun = Math.max(longestRun, run[0].length);
	return "`".repeat(Math.max(3, longestRun + 1));
}
// src/state.ts
/**
* What `dw debug` keeps between two commands, under `$DW_HOME/debug` (folder 0700, files 0600):
* `browser.json` (the Debug browser: the last one recorded), `sessions.json` (the Debug sessions, their
* own breakpoints, the Chrome each one's IDE opened and the Pause each is at), `counter.json` (how many Pauses so far) and `layout.json` (the frames of
* `dw debug layout`).
*
* Every file is read whole, checked, and replaced by a rename, so a command that stops halfway
* leaves the file as it was. A read, change and write runs while the command holds the folder
* `state.lock` ({@link DebugState.locked}), so two commands at once never write over each other.
*/
var STATE_FILES = [
	"browser.json",
	"sessions.json",
	"counter.json",
	"layout.json"
];
/** The lock folder: held by one command at a time, around a read, change and write of the state files. */
var LOCK = "state.lock";
/** Held for an instant by the one command that takes over a lock whose owner is gone. */
var LOCK_BREAKER = "state.lock.break";
/** The file in a lock folder that names its owner's pid. */
var LOCK_OWNER_FILE = "pid";
/**
* The state folder of `dw debug`.
*
* Made once per command by `cli.ts` with `$DW_HOME/debug`.
*
* @example
* ```ts
* const state = new DebugState('/Users/me/.local/state/desktop-walkthrough/debug')
* const number = state.nextPauseNumber() // 1 for the first Pause
* ```
*/
var DebugState = class {
	dir;
	/** How many {@link DebugState.locked} steps of this process run now: a step inside a step does not take the lock again. */
	lockDepth = 0;
	constructor(dir) {
		this.dir = dir;
	}
	/**
	* Runs one read, change and write of the state files while this command holds `state.lock`, so
	* two `dw debug` commands at once never write over each other's change.
	*
	* Every other command waits while it is held: hold it around file reads and writes only, never
	* across a call to an IDE. `updateSession`, `nextPauseNumber`, `attach`'s claim of its name and
	* `end`'s removal of the last state files run under it.
	*
	* @param step - The reads, the change and the writes. It may call `locked` again.
	* @returns What `step` returns.
	* @throws {@link DebugError} `DEBUG_STATE` when another command holds the lock for longer than
	*   {@link STATE_LOCK_WAIT_MS}, naming the lock folder and that command's pid.
	* @example
	* ```ts
	* state.locked(() => {
	*   if (state.sessions()['fe'] === undefined) state.updateSession('fe', () => record)
	* })
	* ```
	*/
	locked(step) {
		const isOutermost = this.lockDepth === 0;
		if (isOutermost) this.takeLock();
		this.lockDepth += 1;
		try {
			return step();
		} finally {
			this.lockDepth -= 1;
			if (isOutermost) removeLockFolder(path.join(this.dir, LOCK));
		}
	}
	/** The Chrome profile of the Debug browser: it holds the app's login, so `dw debug end` keeps it. */
	get profileDir() {
		return path.join(this.dir, "chrome-profile");
	}
	browser() {
		const stored = this.read("browser.json");
		if (!isRecord(stored)) return null;
		const pid = readNumber(stored, "pid");
		const port = readNumber(stored, "port");
		const profile = readString(stored, "profile");
		const url = readString(stored, "url");
		if (pid === void 0 || port === void 0 || profile === void 0 || url === void 0) return null;
		return {
			pid,
			port,
			profile,
			url,
			owner: readString(stored, "owner") === "ide" ? "ide" : "dw"
		};
	}
	saveBrowser(browser) {
		this.write("browser.json", browser);
	}
	forgetBrowser() {
		fs.rmSync(path.join(this.dir, "browser.json"), { force: true });
	}
	/**
	* The Debug sessions: the records whose debugger session is known. A record without one is left out
	* ({@link DebugState.records} has it), so a `wait` on every session passes it over.
	*/
	sessions() {
		const sessions = Object.create(null);
		for (const [name, stored] of Object.entries(this.records())) {
			const session = withDebuggerSession(stored);
			if (session !== null) sessions[name] = session;
		}
		return sessions;
	}
	/**
	* The record named `name`, for a command that works on its debugger session (`break`, `wait <name>`,
	* `show`, `resume`).
	*
	* @throws {@link DebugError} `DEBUG_STATE` when no session has that name, or when its record has no
	*   debugger session (the message says to run `dw debug end <name>`).
	* @example
	* ```ts
	* const session = state.attachedSession('fe') // session.sessionId is the debugger session's id
	* ```
	*/
	attachedSession(name) {
		const session = withDebuggerSession(this.storedSession(name));
		if (session === null) throw new DebugError("DEBUG_STATE", `"${name}" has no debugger session (its attach did not finish, or dw debug end stopped it and left something to clean up): run dw debug end ${name}`);
		return session;
	}
	/**
	* The record named `name`, with or without a debugger session: what `dw debug end <name>` cleans up.
	*
	* @throws {@link DebugError} `DEBUG_STATE` when no session has that name.
	* @example
	* ```ts
	* const stored = state.storedSession('fe') // stored.sessionId is null when no debugger session is known
	* ```
	*/
	storedSession(name) {
		const stored = this.records()[name];
		if (stored === void 0) throw new DebugError("DEBUG_STATE", `no session named "${name}": dw debug status lists them, dw debug attach starts one`);
		return stored;
	}
	/**
	* Every record of `sessions.json`, also those without a debugger session: `attach` reads them for its
	* refusals, `status` and `end` for what they list and clean up.
	*
	* @throws {@link DebugError} `DEBUG_STATE` when the file, or a record in it, cannot be read.
	* @example
	* ```ts
	* Object.keys(state.records()) // ['fe', 'be']
	* ```
	*/
	records() {
		const stored = this.read("sessions.json");
		const sessions = Object.create(null);
		if (stored === null) return sessions;
		if (!isRecord(stored)) throw new DebugError("DEBUG_STATE", `${path.join(this.dir, "sessions.json")} does not hold sessions by their names: look at the file, then move it away (the sessions it names are then ended in the IDE by hand)`);
		for (const [name, entry] of Object.entries(stored)) {
			const session = isRecord(entry) ? readStoredSession(entry) : null;
			if (session === null) throw new DebugError("DEBUG_STATE", `the record of session "${name}" in ${path.join(this.dir, "sessions.json")} cannot be read: look at the file, then move it away (its sessions are then ended in the IDE by hand)`);
			sessions[name] = session;
		}
		return sessions;
	}
	/**
	* Changes one session's record, or drops it. With no record left, `sessions.json` goes.
	*
	* @param name - The session's name.
	* @param change - Given the record as stored now (`undefined` for a new session; a record without a
	*   debugger session too), returns the one to store, or `null` to drop the session.
	* @example
	* state.updateSession('fe', (session) => (session === undefined ? null : { ...session, pause: null }))
	*/
	updateSession(name, change) {
		this.locked(() => {
			const sessions = this.records();
			const changed = change(sessions[name]);
			if (changed === null) delete sessions[name];
			else sessions[name] = changed;
			if (Object.keys(sessions).length === 0) fs.rmSync(path.join(this.dir, "sessions.json"), { force: true });
			else this.write("sessions.json", sessions);
		});
	}
	/** Counts one more Pause and returns its number (1 for the first). */
	nextPauseNumber() {
		return this.locked(() => {
			const stored = this.read("counter.json");
			const pauses = (isRecord(stored) ? readNumber(stored, "pauses") ?? 0 : 0) + 1;
			this.write("counter.json", { pauses });
			return pauses;
		});
	}
	layout() {
		const stored = this.read("layout.json");
		if (!isRecord(stored)) return null;
		const note = stored["note"];
		const browser = frame4(stored["browser"]);
		const ide = frame4(stored["ide"]);
		const anchor = isRecord(note) ? frame4(note["anchor"]) : null;
		const width = isRecord(note) ? readNumber(note, "width") : void 0;
		if (browser === null || ide === null || anchor === null || width === void 0) return null;
		return {
			browser,
			ide,
			note: {
				anchor,
				width
			}
		};
	}
	saveLayout(layout) {
		this.write("layout.json", layout);
	}
	/** Removes the four state files. The Chrome profile stays: it holds the app's login. */
	clear() {
		for (const file of STATE_FILES) fs.rmSync(path.join(this.dir, file), { force: true });
	}
	read(file) {
		const target = path.join(this.dir, file);
		let text;
		try {
			text = fs.readFileSync(target, "utf8");
		} catch (error) {
			if (isRecord(error) && error["code"] === "ENOENT") return null;
			throw new DebugError("DEBUG_STATE", `${target} cannot be read (${isRecord(error) ? String(error["code"]) : "unknown"}): dw debug keeps its sessions there`);
		}
		try {
			return JSON.parse(text);
		} catch {
			throw new DebugError("DEBUG_STATE", `${target} is no JSON: look at it, then move it away (the sessions it names are then ended in the IDE by hand)`);
		}
	}
	write(file, content) {
		fs.mkdirSync(this.dir, {
			recursive: true,
			mode: 448
		});
		const target = path.join(this.dir, file);
		const staged = `${target}.part.${process.pid}`;
		fs.writeFileSync(staged, `${JSON.stringify(content, null, 2)}\n`, { mode: 384 });
		fs.renameSync(staged, target);
	}
	/** Waits for `state.lock` and takes it; a lock whose owner is gone is taken over. */
	takeLock() {
		fs.mkdirSync(this.dir, {
			recursive: true,
			mode: 448
		});
		const lock = path.join(this.dir, LOCK);
		const deadline = Date.now() + STATE_LOCK_WAIT_MS;
		for (;;) {
			if (placeLockFolder(lock)) return;
			const owner = lockOwner(lock);
			if (owner !== null && !isProcessAlive(owner) && this.breakLock(lock)) continue;
			if (Date.now() >= deadline) throw this.lockTimeout(lock);
			sleepFor(10);
		}
	}
	/**
	* Removes a lock whose owner is gone, while this command holds the breaker. Under the breaker the
	* lock cannot change (its owner is gone, and no other command breaks it), so two commands that saw
	* the same dead owner never both take the lock.
	*
	* @returns `false` when another command holds the breaker right now.
	*/
	breakLock(lock) {
		const breaker = path.join(this.dir, LOCK_BREAKER);
		if (!placeLockFolder(breaker)) return false;
		try {
			const owner = lockOwner(lock);
			if (owner !== null && !isProcessAlive(owner)) removeLockFolder(lock);
		} finally {
			removeLockFolder(breaker);
		}
		return true;
	}
	/** The failure of a command that waited for the lock in vain, naming the folder in its way and that folder's owner. */
	lockTimeout(lock) {
		const breaker = path.join(this.dir, LOCK_BREAKER);
		const breakerOwner = lockOwner(breaker);
		const isBreakerLeft = breakerOwner !== null && !isProcessAlive(breakerOwner);
		const folder = isBreakerLeft ? breaker : lock;
		return new DebugError("DEBUG_STATE", `${folder} is held by pid ${(isBreakerLeft ? breakerOwner : lockOwner(lock)) ?? "(none named)"} and was not let go within ${STATE_LOCK_WAIT_MS / 1e3} s: run this command again once that dw debug command is done (if no dw debug command runs, remove ${folder})`);
	}
};
/**
* Makes the lock folder `target` holding this process's pid, unless it exists. The folder is made
* whole under another name and renamed into place, so no command ever sees it without its owner.
*
* @returns `false` when the folder exists (another command holds it).
*/
function placeLockFolder(target) {
	const staged = fs.mkdtempSync(`${target}.new-`);
	fs.writeFileSync(path.join(staged, LOCK_OWNER_FILE), `${process.pid}\n`, { mode: 384 });
	try {
		fs.renameSync(staged, target);
		return true;
	} catch (error) {
		fs.rmSync(staged, {
			recursive: true,
			force: true
		});
		if (isRecord(error) && (error["code"] === "ENOTEMPTY" || error["code"] === "EEXIST")) return false;
		throw error;
	}
}
/** The pid a lock folder names; `null` when the folder is gone or names none that can be read. */
function lockOwner(folder) {
	try {
		const pid = Number(fs.readFileSync(path.join(folder, LOCK_OWNER_FILE), "utf8").trim());
		return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
	} catch {
		return null;
	}
}
/**
* Removes a lock folder. It is moved away in one step first: removed in place, it would be an empty
* folder for a moment, and a rename by another command could replace it and then lose its own.
*/
function removeLockFolder(folder) {
	const away = `${folder}.gone-${randomUUID()}`;
	try {
		fs.renameSync(folder, away);
	} catch (error) {
		if (isRecord(error) && error["code"] === "ENOENT") return;
		throw error;
	}
	fs.rmSync(away, {
		recursive: true,
		force: true
	});
}
/** Blocks this process for `milliseconds`: the state's methods are synchronous, and so is their wait for the lock. */
function sleepFor(milliseconds) {
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}
/**
* A record as the Debug session's whose debugger session it names; `null` for a record without one.
* `DebugState` reads the sessions through it, and so do `status` and `end` for a record they hold.
*
* @example
* ```ts
* withDebuggerSession({ ...stored, sessionId: null }) // => null
* ```
*/
function withDebuggerSession(stored) {
	const { sessionId } = stored;
	return sessionId === null ? null : {
		...stored,
		sessionId
	};
}
/** A session as `sessions.json` holds it, or `null` for an entry that is not one. */
function readStoredSession(entry) {
	const ide = readString(entry, "ide");
	const project = readString(entry, "project");
	const endpoint = readString(entry, "endpoint");
	const sessionId = entry["sessionId"] === null ? null : readString(entry, "sessionId");
	const config = readString(entry, "config");
	if (ide === void 0 || !isIdeName(ide)) return null;
	if (project === void 0 || endpoint === void 0 || sessionId === void 0 || config === void 0) return null;
	const pause = entry["pause"];
	const attachPid = readNumber(entry, "attachPid");
	return {
		ide,
		backend: IDE_BACKENDS[ide],
		project,
		endpoint,
		sessionId,
		...attachPid === void 0 || sessionId !== null ? {} : { attachPid },
		config,
		wroteConfig: readString(entry, "wroteConfig") ?? null,
		ideBrowserProfile: readString(entry, "ideBrowserProfile") ?? null,
		ideBrowser: isRecord(entry["ideBrowser"]) ? chromeOf(entry["ideBrowser"]) : null,
		pageUrl: readString(entry, "pageUrl") ?? null,
		holdLimit: readNumber(entry, "holdLimit") ?? null,
		breakpoints: readRecords(entry, "breakpoints").flatMap((breakpoint) => {
			const id = readString(breakpoint, "id");
			const file = readString(breakpoint, "file");
			const line = readNumber(breakpoint, "line");
			return id === void 0 || file === void 0 || line === void 0 ? [] : [{
				id,
				file,
				line
			}];
		}),
		pause: isRecord(pause) ? pauseRecord(pause) : null
	};
}
/**
* A Chrome as a session's record names it (its process, its debugging port, its profile), or `null`
* for an entry that is not one; `readStoredSession` reads `ideBrowser` through it.
*
* @example
* chromeOf({ pid: 4301, port: 41234, profile: '/caches/p' }) // => { pid: 4301, port: 41234, profile: '/caches/p' }
*/
function chromeOf(entry) {
	const pid = readNumber(entry, "pid");
	const port = readNumber(entry, "port");
	const profile = readString(entry, "profile");
	return pid === void 0 || port === void 0 || profile === void 0 ? null : {
		pid,
		port,
		profile
	};
}
function pauseRecord(entry) {
	const n = readNumber(entry, "n");
	const since = readNumber(entry, "since");
	const file = readString(entry, "file");
	const line = readNumber(entry, "line");
	return n === void 0 || since === void 0 || file === void 0 || line === void 0 ? null : {
		n,
		since,
		file,
		line
	};
}
function frame4(value) {
	if (!Array.isArray(value) || value.length !== 4) return null;
	const [x, y, width, height] = value;
	return typeof x === "number" && typeof y === "number" && typeof width === "number" && typeof height === "number" ? [
		x,
		y,
		width,
		height
	] : null;
}
// src/values.ts
/**
* Which run-time values a Pause shows, and how each is written: the ones the agent asked for, then
* the ones the paused line names, six at most, each as one short line with secrets masked.
*
* `dw debug show` calls {@link chooseValues} with the frame's values, then {@link valueLine} on each.
*/
/** A `--values` entry made of these characters alone is a name or a dotted path; anything else is an expression. */
var NAME_OR_PATH = /^[A-Za-z0-9_$.]+$/;
/** A character that can be part of a variable's name: a name on a line stands as a whole word between two that are not. */
var NAME_CHARACTER = /[A-Za-z0-9_$]/;
/** A name on a line of code: not part of a longer one, and no property behind a dot. */
var NAME_ON_A_LINE = /(?<![A-Za-z0-9_$.])[$A-Za-z_][A-Za-z0-9_$]*/g;
/** Texts in quotes and a comment at the end of a line: the names inside them are no variables. */
var QUOTED_OR_COMMENT = /(["'`])(?:\\.|(?!\1).)*\1|\/\/.*$/g;
/** A name that says its value is a secret. */
var SECRET_NAME = /token|secret|passw|passphrase|credential|pwd|authorization|cookie|api[_-]?key|access[_-]?key|private[_-]?key|session/i;
/** `pass` and `auth` as a word of their own in a name, in any case (`pass`, `Auth`, `db_pass`, `AUTH`), not `passed` or `author`. */
var SECRET_SHORT_WORD = /(?:^|[^A-Za-z])(?:pass|auth)(?![A-Za-z])/i;
/** The same two as a word inside a camel-case name (`dbPass`, `basicAuth`), not `compass`. */
var SECRET_SHORT_CAMEL_WORD = /[a-z](?:Pass|Auth)(?![a-z])/;
/** Whether a value's or a field's name sounds like a secret. */
function soundsSecret(name) {
	return SECRET_NAME.test(name) || SECRET_SHORT_WORD.test(name) || SECRET_SHORT_CAMEL_WORD.test(name);
}
/**
* A field's key in a value's preview, up to where its value begins: `password: `, `"token" => `, `apiKey=`.
* A key begins where a word does: a long word with no field in it (an encoded file) is then read
* once, not again from each of its characters.
*/
var FIELD_KEY = /((?:\\?["'])?)(?<![\w$.-])([\w$.-]+)\1\s*(?:=>|[:=])\s*/g;
/**
* Masks every field of a value's preview whose key sounds like a secret, with all of its value: a
* quoted text, a bare word, or a whole `{…}` / `[…]` however deep. A value the debugger cut off
* before it closed is masked to the end of the text.
*
* @example
* maskSecretFields('Object {session: {user: {id: 1}, sid: "x"}, total: 5}') // => 'Object {session: •••, total: 5}'
*/
function maskSecretFields(preview) {
	let masked = "";
	let from = 0;
	FIELD_KEY.lastIndex = 0;
	for (let key = FIELD_KEY.exec(preview); key !== null; key = FIELD_KEY.exec(preview)) {
		if (!soundsSecret(key[2] ?? "")) continue;
		const valueStart = key.index + key[0].length;
		const valueEnd = endOfValue(preview, valueStart);
		masked += preview.slice(from, valueStart) + SECRET_MASK;
		from = valueEnd;
		FIELD_KEY.lastIndex = valueEnd;
	}
	return masked + preview.slice(from);
}
/** How many backslashes stand right before `index`. */
function backslashesBefore(text, index) {
	let count = 0;
	while (text[index - 1 - count] === "\\") count++;
	return count;
}
/** Where the value that begins at `start` ends: after its closing quote or bracket, or before the next separator. */
function endOfValue(text, start) {
	if (text.startsWith("\\\"", start) || text.startsWith("\\'", start)) {
		const quote = text.slice(start, start + 2);
		let close = text.indexOf(quote, start + 2);
		while (close !== -1 && backslashesBefore(text, close) % 4 === 2) close = text.indexOf(quote, close + 2);
		return close === -1 ? text.length : close + 2;
	}
	const first = text[start] ?? "";
	if (first === "\"" || first === "'") {
		for (let index = start + 1; index < text.length; index++) if (text[index] === "\\") index++;
		else if (text[index] === first) return index + 1;
		return text.length;
	}
	if (first === "{" || first === "[") {
		let depth = 0;
		let quote = "";
		for (let index = start; index < text.length; index++) {
			const character = text[index] ?? "";
			if (quote !== "") {
				if (character === "\\") index++;
				else if (character === quote) quote = "";
			} else if (character === "\"" || character === "'") quote = character;
			else if (character === "{" || character === "[") depth++;
			else if ((character === "}" || character === "]") && --depth === 0) return index + 1;
		}
		return text.length;
	}
	let depth = 0;
	for (let index = start; index < text.length; index++) {
		const character = text[index] ?? "";
		if ("([{".includes(character)) depth++;
		else if (")]}".includes(character)) {
			if (depth === 0) return index;
			depth--;
		} else if (character === "," && depth === 0) return index;
	}
	return text.length;
}
/** PHP's superglobals that preview the environment, the server's settings, cookies and the session. */
var SECRET_SUPERGLOBAL = /\$_(?:ENV|SERVER|COOKIE|SESSION)(?![A-Za-z0-9_])/;
/** PHP's superglobals: request data and the environment, never picked unasked. */
var SUPERGLOBAL = /^\$(?:_(?:ENV|SERVER|COOKIE|SESSION|REQUEST|GET|POST|FILES)|GLOBALS)$/;
/** Words of JavaScript, TypeScript and PHP that are no variables. */
var KEYWORDS = new Set(`abstract array as async await break case catch class clone const continue declare default delete do echo
  else elseif empty enum export extends false final finally fn for foreach from function get global if
  implements import in instanceof interface isset keyof let list match namespace new null of print private
  protected public readonly require return satisfies self set static super switch this throw true try type
  typeof undefined unset use var void while yield`.split(/\s+/));
/**
* Picks the values a Pause shows; `dw debug show` calls it once per Pause.
*
* @param requested - The `--values` entries, in the order given: a top-level name, a dotted path below
*   one, or (with any character outside `[A-Za-z0-9_$.]`) an expression.
* @param pausedLine - The text of the paused line, or `null` when the local file could not be read.
* @param readers - How the frame's values are read.
* @returns
* - First each requested entry, then the values the paused line names as a whole word
* - With neither: the frame's first values
* - Six at most; an entry the debugger could not read is kept and says so; PHP's superglobals are
*   never picked unasked
* @example
* await chooseValues(['cart.items'], 'const total = sum(cart, coupon)', readers)
* // => [{ name: 'cart.items', value: 'Array(3)' }, { name: 'total', … }, { name: 'cart', … }, { name: 'coupon', … }]
*/
async function chooseValues(requested, pausedLine, readers) {
	const listsValues = readers.topLevel.length > 0;
	const chosen = [];
	for (const entry of requested.slice(0, 6)) chosen.push(await readRequested(entry, readers, listsValues));
	if (chosen.length >= 6) return chosen;
	const candidates = listsValues ? listedCandidates(readers.topLevel, pausedLine, chosen.length > 0) : await evaluatedCandidates(pausedLine, readers);
	for (const value of candidates) {
		if (chosen.length >= 6) break;
		if (!chosen.some((earlier) => earlier.name === value.name)) chosen.push({
			name: value.name,
			value: value.value
		});
	}
	return chosen;
}
/** One `--values` entry read the way its spelling asks for; a read that fails is shown as not readable. */
async function readRequested(entry, readers, listsValues) {
	try {
		if (!listsValues || !NAME_OR_PATH.test(entry)) return {
			name: entry,
			value: (await readers.evaluate(entry)).value
		};
		if (entry.includes(".")) return {
			name: entry,
			value: (await readers.valueAt(entry.split("."))).value
		};
		return {
			name: entry,
			value: (readers.topLevel.find((value) => value.name === entry) ?? await readers.evaluate(entry)).value
		};
	} catch {
		return {
			name: entry,
			value: UNREADABLE_VALUE
		};
	}
}
/**
* What a frame's own list offers beside the asked-for values: the values the paused line names; when
* it names none and nothing was asked for, the frame's first values.
*/
function listedCandidates(topLevel, pausedLine, wasAsked) {
	const offered = topLevel.filter((value) => !SUPERGLOBAL.test(value.name));
	const named = pausedLine === null ? [] : offered.filter((value) => standsAsWord(value.name, pausedLine));
	return named.length === 0 && !wasAsked ? offered : named;
}
/**
* Where a debugger lists no values for the frame: the names on the paused line, each asked of the
* evaluator. A name that is no value here (a type, a tag, a `const` not yet initialised) is passed over.
*/
async function evaluatedCandidates(pausedLine, readers) {
	if (pausedLine === null) return [];
	const values = [];
	for (const name of namesOn(pausedLine).slice(0, 12)) {
		if (values.length >= 6) break;
		try {
			values.push({
				name,
				value: (await readers.evaluate(name)).value
			});
		} catch {}
	}
	return values;
}
/**
* The names a line of code holds that can be variables, in the order they appear, each once: no
* keyword, no property behind a dot, no name that is called, nothing inside quotes or a comment.
*/
function namesOn(line) {
	const code = line.replace(QUOTED_OR_COMMENT, " ");
	const names = [];
	for (const found of code.matchAll(NAME_ON_A_LINE)) {
		const name = found[0];
		if (/^\s*\(/.test(code.slice(found.index + name.length)) || KEYWORDS.has(name) || SUPERGLOBAL.test(name) || names.includes(name)) continue;
		names.push(name);
	}
	return names;
}
/** Whether `name` appears on `line` with no name character right before or after it. */
function standsAsWord(name, line) {
	if (name === "") return false;
	for (let start = line.indexOf(name); start !== -1; start = line.indexOf(name, start + 1)) {
		const before = line[start - 1] ?? "";
		const after = line[start + name.length] ?? "";
		if (!NAME_CHARACTER.test(before) && !NAME_CHARACTER.test(after)) return true;
	}
	return false;
}
/**
* Splits a `--values` list at its commas, but not at a comma inside brackets or quotes: an entry may
* be an expression. `dw debug show` calls it on the option's text.
*
* @param list - The option's text.
* @returns The entries, trimmed, without empty ones.
* @example
* splitValues('count, items.slice(0, 2), names["a,b"]') // => ['count', 'items.slice(0, 2)', 'names["a,b"]']
*/
function splitValues(list) {
	const entries = [];
	let entry = "";
	let depth = 0;
	let quote = "";
	for (let index = 0; index < list.length; index++) {
		const character = list[index] ?? "";
		if (quote !== "") {
			if (character === "\\") entry += character + (list[++index] ?? "");
			else {
				if (character === quote) quote = "";
				entry += character;
			}
			continue;
		}
		if (character === "," && depth === 0) {
			entries.push(entry);
			entry = "";
			continue;
		}
		if (character === "\"" || character === "'" || character === "`") quote = character;
		else if ("([{".includes(character)) depth++;
		else if (")]}".includes(character)) depth = Math.max(0, depth - 1);
		entry += character;
	}
	entries.push(entry);
	return entries.map((piece) => piece.trim()).filter((piece) => piece !== "");
}
/**
* Writes one value as a Note and a page show it; `dw debug show` calls it on each chosen value.
*
* @param chosen - The value's name and text.
* @returns `name = value` on one line: white space collapsed, the value of a secret-named name, of
*   PHP's `$_ENV`, `$_SERVER`, `$_COOKIE` and `$_SESSION`, of a secret-named field inside the value's
*   preview (`body = Object {password: •••}`), and every secret-shaped text replaced with `•••`, cut
*   to 80 characters (79 and `…`).
* @example
* valueLine({ name: 'count', value: '3' })          // => 'count = 3'
* valueLine({ name: 'apiKey', value: '"ghp_…"' })   // => 'apiKey = •••'
*/
function valueLine(chosen) {
	const shown = soundsSecret(chosen.name) || SECRET_SUPERGLOBAL.test(chosen.name) ? SECRET_MASK : maskSecretFields(chosen.value);
	const line = maskSecrets(`${chosen.name} = ${shown}`.replace(/\s+/g, " ").trim());
	const characters = [...line];
	if (characters.length <= 80) return line;
	return `${characters.slice(0, 79).join("")}…`;
}
// src/cli.ts
/**
* CLI entry point compiled into `packages/debug/dist/debug.mjs`: the part of `dw debug` that talks
* to an IDE, keeps the state files and builds Markdown. `scripts/dw` (`cmd_debug`) runs it as
* `node debug.mjs <subcommand> …` with `DW_DEBUG_STATE_DIR` set, after its own gate; the screen
* (windows, `screencapture`, Chrome's launch) and the HUD (`dw explain`, `dw note`) stay in `scripts/dw`.
*
* Subcommands that `scripts/dw` reads print one JSON object: `tools`, `browser-plan`, `layout`,
* `show`, `show-markdown`. The others print the lines the user sees. A failure prints
* `dw: DEBUG_<CODE> <what and how to fix it>` on standard error and exits 1.
*/
/** A command called the wrong way: printed as `dw: <message>`, without a `DEBUG_` code. */
var UsageError = class extends Error {};
/** Exit statuses, as `SKILL.md` lists them for every dw command. */
var EXIT_DONE = 0;
var EXIT_FAILED = 1;
var EXIT_NOT_YET = 75;
var SESSION_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
/** How long `dw doctor` gives each IDE to answer: it must stay quick when none runs. */
var DOCTOR_TIMEOUT_MS = 2e3;
/** The options and positionals of one subcommand; an option it does not take is a usage error. */
function parsed(command, args, options) {
	try {
		return parseArgs({
			args,
			options,
			allowPositionals: true,
			strict: true
		});
	} catch (error) {
		throw new UsageError(`debug ${command}: ${error instanceof Error ? error.message : String(error)}`);
	}
}
function textOption(values, name) {
	const value = values[name];
	return typeof value === "string" ? value : void 0;
}
function requiredOption(command, values, name) {
	const value = textOption(values, name);
	if (value === void 0 || value === "") throw new UsageError(`debug ${command}: --${name} is required`);
	return value;
}
/** A whole number option within `[least, most]`; without the option, `fallback`, or a usage error when there is none. */
function numberOption(command, values, name, range) {
	const text = textOption(values, name);
	if (text === void 0 && range.fallback !== void 0) return range.fallback;
	const number = text !== void 0 && /^\d+$/.test(text) ? Number(text) : NaN;
	if (!(number >= range.least && number <= range.most)) throw new UsageError(`debug ${command}: --${name} takes a whole number from ${range.least} to ${range.most}`);
	return number;
}
/** The session a command works on, with its debugger session; refused with `DEBUG_STATE` for an unknown name or a record without one. */
function requireSession(context, name) {
	return {
		name: name ?? "",
		session: context.state.attachedSession(name ?? "")
	};
}
/** The backend of a session's IDE, connected and checked. */
async function connectedBackend(target, env) {
	const backend = IDE_BACKENDS[target.ide] === "jetbrains" ? new JetBrainsBackend({
		...target,
		headers: target.endpoint === endpointOf(target.ide, env) ? mcpHeaders(env) : {}
	}) : new BridgeBackend(target);
	openedAtIde.push(backend);
	await backend.connect();
	return backend;
}
/** What this command opened at an IDE (an MCP session per backend or client): `main` lets go of it at the end. */
var openedAtIde = [];
function endpointOf(ide, env) {
	return ide === "phpstorm" || ide === "webstorm" ? jetbrainsEndpoint(ide, env) : bridgeEndpoint(env);
}
/** A file as the commands print it: relative to the project where it lies inside it. */
function shownFile(project, file) {
	const relative = path.relative(project, file);
	const shown = relative === "" || relative.startsWith("..") || path.isAbsolute(relative) ? file : relative;
	return /https?:\/{1,2}/i.test(shown) ? shown.replace(/[?#].*$/, "") : shown;
}
function isSamePlace(left, right) {
	return left.line === right.line && isSameFile(left.filePath, right.filePath);
}
function nowSeconds() {
	return Math.floor(Date.now() / 1e3);
}
/** The recorded Debug browser while its process lives; `null` when none was opened or it has quit. */
function runningBrowser(context) {
	const browser = context.state.browser();
	return browser !== null && isProcessAlive(browser.pid) ? browser : null;
}
async function browserPlan(context, args) {
	const { values } = parsed("browser", args, {
		url: { type: "string" },
		port: { type: "string" },
		chrome: { type: "string" }
	});
	const url = requiredOption("browser", values, "url");
	if (!isWebAddress(url)) throw new UsageError(`debug browser: ${url} is no http(s) address (write it whole: http://localhost:3000/)`);
	const recorded = runningBrowser(context);
	if (recorded !== null && recorded.owner === "ide") throw new DebugError("DEBUG_BROWSER", `the Debug browser is the Chrome an IDE opened for a session (port ${recorded.port}): dw debug browser is for Cursor and VS Code`);
	if (recorded !== null && recorded.owner === "dw" && await browserSocket(recorded.port) !== null) {
		if (URL.canParse(recorded.url) && new URL(recorded.url).origin !== new URL(url).origin) throw new DebugError("DEBUG_BROWSER", `the Debug browser runs on ${new URL(recorded.url).origin} (port ${recorded.port}): dw debug end first, then open the page of ${new URL(url).origin}`);
		context.print(JSON.stringify({
			reuse: true,
			...recorded
		}));
		return EXIT_DONE;
	}
	const askedPort = textOption(values, "port");
	let port;
	if (askedPort === void 0) {
		port = await firstFreePort(BROWSER_FIRST_PORT, BROWSER_LAST_PORT);
		if (port === null) throw new DebugError("DEBUG_BROWSER", `every port from ${BROWSER_FIRST_PORT} to ${BROWSER_LAST_PORT} is in use: name a free one with --port`);
	} else {
		port = numberOption("browser", values, "port", {
			least: 1024,
			most: 65535
		});
		if (!await isPortFree(port)) throw new DebugError("DEBUG_BROWSER", `port ${port} is in use: name another with --port, or leave --port out`);
	}
	const app = textOption(values, "chrome") ?? "/Applications/Google Chrome.app";
	if (!fs.existsSync(app)) throw new DebugError("DEBUG_BROWSER", `no Chrome at ${app}: name one with --chrome <path to .app>`);
	context.print(JSON.stringify({
		reuse: false,
		port,
		profile: context.state.profileDir,
		url,
		app
	}));
	return EXIT_DONE;
}
async function browserRecord(context, args) {
	const { values } = parsed("browser", args, {
		pid: { type: "string" },
		port: { type: "string" },
		url: { type: "string" },
		owner: { type: "string" },
		profile: { type: "string" },
		session: { type: "string" }
	});
	const browser = {
		pid: numberOption("browser", values, "pid", {
			least: 1,
			most: Number.MAX_SAFE_INTEGER
		}),
		port: numberOption("browser", values, "port", {
			least: 1,
			most: 65535
		}),
		profile: textOption(values, "profile") ?? context.state.profileDir,
		url: requiredOption("browser", values, "url"),
		owner: textOption(values, "owner") === "ide" ? "ide" : "dw"
	};
	const session = textOption(values, "session");
	if (browser.owner === "ide" && session === void 0) throw new UsageError("debug browser-record: --owner ide needs --session <name>");
	context.state.locked(() => {
		if (session !== void 0) {
			const stored = context.state.storedSession(session);
			const { pid, port, profile } = browser;
			context.state.updateSession(session, () => ({
				...stored,
				ideBrowser: {
					pid,
					port,
					profile
				}
			}));
		}
		context.state.saveBrowser(browser);
	});
	return EXIT_DONE;
}
/**
* `browser-go --port <port> --url <url>`: takes the Debug browser dw opened, which `dw debug browser`
* uses again for another page of its origin, to that page, and records the page's address. `scripts/dw`
* (`debug_browser`) runs it after it checked that the recorded process still owns that port. The
* browser's own tabs say where it is: a tab already on that page is left as it is (going there again
* would reload it), and the recorded address only picks the tab dw opened among several of the origin.
*
* @example
* ```sh
* node debug.mjs browser-go --port 9222 --url http://localhost:3457/cart
* ```
*/
async function browserGo(context, args) {
	const { values } = parsed("browser", args, {
		port: { type: "string" },
		url: { type: "string" }
	});
	const port = numberOption("browser", values, "port", {
		least: 1,
		most: 65535
	});
	const url = requiredOption("browser", values, "url");
	const recorded = context.state.browser();
	await goToPage(port, url, recorded?.port === port ? recorded.url : void 0);
	context.state.locked(() => {
		const current = context.state.browser();
		if (current?.port === port) context.state.saveBrowser({
			...current,
			url
		});
	});
	return EXIT_DONE;
}
async function browserWait(_context, args) {
	const { values } = parsed("browser", args, { port: { type: "string" } });
	await waitForBrowser(numberOption("browser", values, "port", {
		least: 1,
		most: 65535
	}), BROWSER_START_WAIT_MS);
	return EXIT_DONE;
}
/**
* `cookie-target --url <url> [--session <name>]`: prints, once, the browser a cookie for `url` goes to
* (`{"pid":…,"port":…,"profile":"…"}`). `scripts/dw` (`debug_cookie`) checks that this process still
* listens on that port as a Chrome on that profile, then has {@link cookie} send to that port alone.
*
* @example
* ```sh
* node debug.mjs cookie-target --url http://localhost:3457/login   # {"pid":4301,"port":41234,"profile":"…"}
* ```
*/
async function cookieTarget(context, args) {
	const { values } = parsed("cookie", args, {
		url: { type: "string" },
		session: { type: "string" }
	});
	const { pid, port, profile } = cookieBrowser(context, requiredOption("cookie", values, "url"), textOption(values, "session"));
	context.print(JSON.stringify({
		pid,
		port,
		profile
	}));
	return EXIT_DONE;
}
/**
* The browser of the app a cookie is for. With page sessions in two projects there are two such
* Chromes, and `browser.json` names only the one recorded last: a cookie (it may be a credential)
* must not go to the other app's.
*
* @param url - The cookie's address: its origin picks the session whose page has that origin.
* @param sessionName - `--session`: that session's browser, whatever the address.
* @returns The chosen browser: the named session's; else the one candidate whose page has the
*   origin of `url`; else the only candidate. A session whose IDE opens a Chrome that dw knows
*   nothing of (attach did not find it, or did not finish) is a candidate too, so its cookie never
*   goes to another one's.
* @throws {@link DebugError} `DEBUG_BROWSER` when no browser is known, when the named session has
*   none, when the Chrome of the session the cookie is for was not found, or when several are and
*   none or more than one has the origin of `url` (the message lists each with its origin and asks
*   for `--session <name>`); `DEBUG_STATE` for an unknown session.
* @example
* ```ts
* cookieBrowser(context, 'http://localhost:3457/login', undefined) // the Chrome of the session on http://localhost:3457
* ```
*/
function cookieBrowser(context, url, sessionName) {
	const recorded = context.state.browser();
	const dwBrowser = recorded?.owner === "dw" ? recorded : null;
	if (sessionName !== void 0) {
		const session = context.state.attachedSession(sessionName);
		const ideBrowser = ideBrowserOf(session, recorded);
		if (ideBrowser !== null) return ideBrowser;
		if (session.ideBrowserProfile !== null) throw chromeNotFound(sessionName);
		if (session.backend === "vscode-bridge" && session.pageUrl !== null && dwBrowser !== null) return dwBrowser;
		throw new DebugError("DEBUG_BROWSER", `session "${sessionName}" has no browser dw knows of: name the session of the page the cookie is for`);
	}
	const candidates = [...Object.entries(context.state.records()).flatMap(([name, session]) => session.ideBrowser === null && session.ideBrowserProfile === null ? [] : [{
		name,
		origin: webOrigin(session.pageUrl),
		browser: ideBrowserOf(session, recorded)
	}]), ...dwBrowser === null ? [] : [{
		name: null,
		origin: webOrigin(dwBrowser.url),
		browser: dwBrowser
	}]];
	const asked = webOrigin(url);
	const matching = candidates.filter((candidate) => candidate.origin !== null && candidate.origin === asked);
	const chosen = matching.length === 1 ? matching[0] : candidates.length === 1 ? candidates[0] : void 0;
	if (chosen !== void 0) {
		if (chosen.browser === null) throw chromeNotFound(chosen.name ?? "");
		return chosen.browser;
	}
	if (candidates.length === 0) throw new DebugError("DEBUG_BROWSER", "no Debug browser runs: dw debug browser <url> first (for PhpStorm, dw debug attach a page session: the Chrome it opens is one)");
	const listed = candidates.map((candidate) => `${candidate.name ?? "the Debug browser dw opened"} (${candidate.origin ?? "no web address"})`).join(", ");
	throw new DebugError("DEBUG_BROWSER", `${asked ?? "that address"} is the page of ${matching.length === 0 ? "none" : "more than one"} of the ${candidates.length} Debug browsers: ${listed}: name the session the cookie is for with --session <name>`);
}
/**
* The Chrome a session's IDE opened, as dw knows it: the one in the session's record, else the one
* `browser.json` names as an IDE's on the session's profile. A dw before this record kept an IDE's
* Chrome in `browser.json` alone, so a session attached with it still takes its cookie after an
* update. {@link cookieBrowser} asks it; `scripts/dw` then checks that the process still listens.
*
* @param session - The session's record.
* @param recorded - What `browser.json` names, or `null` without one.
* @returns
* - The Chrome (its process, its debugging port, its profile folder)
* - `null` when dw knows none for the session
* @example
* ideBrowserOf({ ...session, ideBrowser: null, ideBrowserProfile: 'JavascriptDebugType_dw_debug__http___localhost_3000' }, null) // => null
*/
function ideBrowserOf(session, recorded) {
	if (session.ideBrowser !== null) return session.ideBrowser;
	return recorded?.owner === "ide" && isIdeBrowserOf(session, recorded) ? recorded : null;
}
/**
* The failure of a cookie for a session whose IDE opens a Chrome that dw knows nothing of:
* `dw debug attach` did not find it (attach said so then), or the attach did not finish.
* {@link cookieBrowser} refuses with it where the cookie would otherwise go to another session's
* browser.
*
* @param sessionName - The session the cookie is for.
* @example
* throw chromeNotFound('fe') // DEBUG_BROWSER the cookie is for session "fe", and dw knows no Chrome of it (…): …
*/
function chromeNotFound(sessionName) {
	return new DebugError("DEBUG_BROWSER", `the cookie is for session "${sessionName}", and dw knows no Chrome of it (its attach did not find the one its IDE opened, or did not finish): dw debug end ${sessionName}, then dw debug attach it again`);
}
/**
* The origin of a web address, for {@link cookieBrowser}: the origins it compares and the only part of
* an address it prints.
*
* @returns The origin; `null` for no address or one that is no http(s) address.
* @example
* webOrigin('http://localhost:3457/login?next=/cart') // => 'http://localhost:3457'
* webOrigin('about:blank')                            // => null
*/
function webOrigin(address) {
	return address !== null && isWebAddress(address) ? new URL(address).origin : null;
}
/**
* `cookie <name>[=<value>] --url <url> --port <port>`: sets one cookie in the Chrome on `port`, the one
* `scripts/dw` checked after {@link cookieTarget} named it. No record is read again here. Without
* `=<value>` the value is read from standard input, so a credential is no argument of this process.
*/
async function cookie(context, args) {
	const { values, positionals } = parsed("cookie", args, {
		url: { type: "string" },
		port: { type: "string" },
		pid: { type: "string" }
	});
	const typed = positionals[0] ?? "";
	const separator = typed.indexOf("=");
	const name = separator === -1 ? typed : typed.slice(0, separator);
	if (name === "") throw new UsageError("usage: dw debug cookie <name>[=<value>] --url <url> [--session <name>]");
	const url = requiredOption("cookie", values, "url");
	const port = numberOption("cookie", values, "port", {
		least: 1,
		most: 65535
	});
	const value = separator === -1 ? fs.readFileSync(0, "utf8") : typed.slice(separator + 1);
	if (separator === -1 && value === "") throw new UsageError("debug cookie: no value came on standard input");
	const browserPid = textOption(values, "pid") === void 0 ? void 0 : numberOption("cookie", values, "pid", {
		least: 1,
		most: Number.MAX_SAFE_INTEGER
	});
	await setCookie(port, {
		name,
		value,
		url
	}, browserPid === void 0 ? {} : { browserPid });
	context.print(`debug cookie: ${name} set for ${URL.canParse(url) ? new URL(url).origin : "that address"}`);
	return EXIT_DONE;
}
/**
* Plans the frames of `dw debug layout`, or records them once the windows took them.
*
* `scripts/dw` (`debug_layout`) runs it twice with the same screen: first without `--record`, for the
* frames it places the windows at; then with `--record` once every window took its frame, which keeps
* them in `layout.json` (the Note's anchor). A layout that was not applied (the gate ended the
* command, or a window kept its own size) never reaches `layout.json`: the one before stays.
*
* @example
* ```sh
* node debug.mjs layout --width 1728 --height 1117 --top 33 --dock 0           # prints the frames as JSON
* node debug.mjs layout --width 1728 --height 1117 --top 33 --dock 0 --record  # keeps them in layout.json
* ```
*/
async function layout(context, args) {
	const { values } = parsed("layout", args, {
		width: { type: "string" },
		height: { type: "string" },
		top: { type: "string" },
		dock: { type: "string" },
		browser: { type: "string" },
		note: { type: "string" },
		record: { type: "boolean" }
	});
	const pixels = {
		least: 0,
		most: 1e5,
		fallback: 0
	};
	const percent = {
		least: 10,
		most: 90
	};
	const frames = debugLayout({
		width: numberOption("layout", values, "width", pixels),
		height: numberOption("layout", values, "height", pixels),
		top: numberOption("layout", values, "top", pixels),
		dock: numberOption("layout", values, "dock", pixels),
		browserPercent: numberOption("layout", values, "browser", {
			...percent,
			fallback: 42
		}),
		notePercent: numberOption("layout", values, "note", {
			...percent,
			fallback: 36
		})
	});
	if (values["record"] === true) {
		context.state.saveLayout(frames);
		return EXIT_DONE;
	}
	const [, , browserWidth, browserHeight] = frames.browser;
	const [, , ideWidth, ideHeight] = frames.ide;
	context.print(JSON.stringify({
		...frames,
		line: `debug layout: browser ${browserWidth}x${browserHeight} | note under it | ide ${ideWidth}x${ideHeight}`
	}));
	return EXIT_DONE;
}
async function attach(context, args) {
	const usage = "usage: dw debug attach <name> --ide phpstorm|webstorm|cursor|code --project <dir> --config <name>|@chrome [--url <url>] [--break <file>:<line>]... [--hold-limit SECONDS]";
	const { values, positionals } = parsed("attach", args, {
		ide: { type: "string" },
		project: { type: "string" },
		config: { type: "string" },
		url: { type: "string" },
		break: {
			type: "string",
			multiple: true
		},
		"hold-limit": { type: "string" }
	});
	const name = positionals[0];
	const ide = textOption(values, "ide");
	if (name === void 0 || !SESSION_NAME.test(name) || ide === void 0 || !isIdeName(ide)) throw new UsageError(usage);
	const project = path.resolve(requiredOption("attach", values, "project"));
	const config = requiredOption("attach", values, "config");
	if (!fs.statSync(project, { throwIfNoEntry: false })?.isDirectory()) throw new UsageError(`debug attach: --project is no folder: ${project}`);
	const holdLimit = textOption(values, "hold-limit") === void 0 ? null : numberOption("attach", values, "hold-limit", {
		least: 1,
		most: 86400
	});
	const isJetBrains = IDE_BACKENDS[ide] === "jetbrains";
	const page = config === "@chrome" ? pageOf(context, textOption(values, "url"), isJetBrains) : null;
	const asked = values["break"];
	const points = (Array.isArray(asked) ? asked : []).map((typed) => pointOf(project, String(typed)));
	const target = {
		ide,
		project,
		endpoint: endpointOf(ide, context.env)
	};
	const pageRuns = isJetBrains && page !== null ? pageConfigName(new URL(page.url).origin) : null;
	const claimed = {
		...target,
		backend: IDE_BACKENDS[ide],
		sessionId: null,
		attachPid: process.pid,
		config: pageRuns ?? config,
		wroteConfig: pageRuns === null ? null : pageRunConfigFile(project),
		ideBrowserProfile: pageRuns === null ? null : ideBrowserProfileName(pageRuns),
		ideBrowser: null,
		pageUrl: page?.url ?? null,
		holdLimit,
		breakpoints: [],
		pause: null
	};
	claimSession(context, name, claimed);
	try {
		const backend = await connectedBackend(target, context.env);
		if (pageRuns !== null) {
			if (await backend.isRunning(pageRuns)) throw new DebugError("DEBUG_STATE", `"${pageRuns}" runs in the IDE already: stop it there, then run this command again (dw ends what it started, so it starts its own)`);
			if (await closeLeftoverIdeBrowser({
				name: ideBrowserProfileName(pageRuns),
				ide
			}, { host: ideBrowserHost(context.env) }) === "closed") context.warn("debug attach: a Chrome of an earlier debug session was still open on this configuration: closed");
		}
		const placed = await placeBreakpoints(backend, [], points);
		context.state.updateSession(name, (stored) => ({
			...stored ?? claimed,
			breakpoints: placed.set.map(asOwnBreakpoint)
		}));
		if (isJetBrains) context.warn("debug attach: the IDE may ask in a dialog (\"Confirm Command Execution\") to allow this run configuration: press Allow there (brave mode in Settings | Tools | MCP Server stops the question)");
		const started = await (page === null ? backend.start(config).then((answer) => ({
			...answer,
			config,
			wroteConfig: null,
			ideBrowserProfile: null
		})) : backend.startBrowserDebug(page, project)).catch(async (error) => {
			await takeBack(context, backend, placed.set, project);
			throw error;
		});
		if (started.state === "failed_to_start") {
			await takeBack(context, backend, placed.set, project);
			if (started.wroteConfig !== null) context.warn(`debug attach: ${shownFile(project, started.wroteConfig)} stays (it was changed since dw wrote it)`);
			const output = (started.output ?? "").trim().split(/\r?\n/).slice(0, 20).join("\n");
			throw new DebugError("DEBUG_CONFIG", `"${started.config}" failed to start${output === "" ? "" : `:\n${maskSecrets(output)}`}`);
		}
		context.state.updateSession(name, (stored) => {
			const attached = {
				...stored ?? claimed,
				sessionId: started.sessionId,
				config: started.config,
				wroteConfig: started.wroteConfig,
				ideBrowserProfile: started.ideBrowserProfile
			};
			delete attached.attachPid;
			return attached;
		});
		context.print(`debug attach: ${name} ${started.state} (${ide}, ${started.config})`);
		printPlaced(context, points, placed.users);
		return EXIT_DONE;
	} catch (error) {
		context.state.updateSession(name, (stored) => stored === void 0 || stored.attachPid === process.pid ? null : stored);
		throw error;
	}
}
/**
* Takes a session's name for an attach before the IDE hears of anything, in one locked step: every
* refusal that reads the other sessions runs, then the record is written without a debugger session.
* Two attaches at once can then never both pass a refusal, and one that is killed while it waits at
* the IDE leaves a record that `dw debug end <name>` cleans up after.
*
* @param claimed - The record as it is written: `sessionId` is `null`.
* @throws {@link DebugError} `DEBUG_STATE` when the name is taken, the bridge's one session is in use,
*   a session runs the same run configuration or the same page origin, or a page session of the
*   project exists (dw keeps one page run configuration file per project).
*/
function claimSession(context, name, claimed) {
	const { ide, project } = claimed;
	const isPage = claimed.pageUrl !== null;
	context.state.locked(() => {
		const sessions = context.state.records();
		if (sessions[name] !== void 0) throw new DebugError("DEBUG_STATE", `a session named "${name}" exists: dw debug end ${name} first`);
		if (claimed.backend !== "jetbrains") refuseSecondBridgeSession(sessions);
		else {
			const runs = claimed.config;
			const sharing = Object.entries(sessions).find(([, other]) => other.backend === "jetbrains" && (isPage ? other.ideBrowserProfile === claimed.ideBrowserProfile : other.ide === ide && other.project === project && other.config === runs));
			if (sharing !== void 0) throw new DebugError("DEBUG_STATE", `session "${sharing[0]}" already runs "${runs}": use it, or dw debug end ${sharing[0]} first`);
			const onProjectPage = isPage ? Object.entries(sessions).find(([, other]) => other.backend === "jetbrains" && other.pageUrl !== null && isSameFile(other.project, project)) : void 0;
			if (onProjectPage !== void 0) throw new DebugError("DEBUG_STATE", `session "${onProjectPage[0]}" already debugs a page of this project, and dw keeps one page run configuration per project: dw debug end ${onProjectPage[0]} first`);
		}
		context.state.updateSession(name, () => claimed);
	});
}
/**
* Removes the breakpoints an attach had set for a session that did not start. When the IDE cannot be
* told, they are named: no record will remember them.
*/
async function takeBack(context, backend, set, project) {
	if (set.length === 0) return;
	await backend.removeBreakpoints(set).catch(() => {
		context.warn(`debug attach: the breakpoints set for this session could not be taken back, remove them in the IDE: ${set.map((breakpoint) => `${shownFile(project, breakpoint.position.filePath)}:${breakpoint.position.line}`).join(", ")}`);
	});
}
/** Whether `address` is a page a browser can open and a debugger can match by its origin. */
function isWebAddress(address) {
	return URL.canParse(address) && ["http:", "https:"].includes(new URL(address).protocol);
}
/** The machine for `ideBrowser.ts`; `DW_DEBUG_JETBRAINS_CACHES` names another caches folder (the checks name a scratch one). */
function ideBrowserHost(env) {
	const caches = env["DW_DEBUG_JETBRAINS_CACHES"];
	return caches === void 0 || caches === "" ? realHost() : realHost(caches);
}
/**
* The page a `--config @chrome` session debugs. PhpStorm opens a Chrome of its own on the address, so
* it needs the address alone; the bridge's editor attaches to the Debug browser dw opened, by its port.
*/
function pageOf(context, url, opensOwnBrowser) {
	const browser = runningBrowser(context);
	const address = url ?? browser?.url;
	if (address === void 0) throw new DebugError("DEBUG_BROWSER", opensOwnBrowser ? "no address to debug: give --url <the page's address>" : "no Debug browser runs: dw debug browser <url> first");
	if (!isWebAddress(address)) throw new UsageError(`debug attach: ${address} is no http(s) address (write it whole: http://localhost:3000/)`);
	if (!opensOwnBrowser) {
		if (browser !== null && browser.owner !== "dw") throw new DebugError("DEBUG_BROWSER", `the Debug browser is the Chrome an IDE opened for a session (port ${browser.port}): dw debug end first, then dw debug browser <url>`);
		return {
			url: address,
			...browser === null ? {} : { port: browser.port }
		};
	}
	if (browser?.owner === "dw") throw new DebugError("DEBUG_BROWSER", `the Debug browser dw opened runs on port ${browser.port}, and this IDE debugs a page in a Chrome it opens itself: dw debug end first (dw debug browser is for Cursor and VS Code)`);
	return { url: address };
}
/** `<file>:<line>` as a place in a project, checked against the local file. */
function pointOf(project, typed) {
	const lineStart = typed.lastIndexOf(":");
	const lineText = typed.slice(lineStart + 1);
	if (lineStart < 1 || !/^[1-9]\d*$/.test(lineText)) throw new UsageError(`debug break: "${typed}" is no <file>:<line> (lines count from 1)`);
	const filePath = path.resolve(project, typed.slice(0, lineStart));
	const line = Number(lineText);
	const shown = `${shownFile(project, filePath)}:${line}`;
	const source = sourceOf(filePath);
	if (source === null) throw new DebugError("DEBUG_BREAKPOINT", `${shown}: no such source file (a path is relative to ${project}; a plain file of at most ${SOURCE_MAX_BYTES / 1024 / 1024} MB)`);
	const lineCount = source === "" ? 0 : source.split("\n").length - (source.endsWith("\n") ? 1 : 0);
	if (line > lineCount) throw new DebugError("DEBUG_BREAKPOINT", `${shown}: the file has ${lineCount} line(s): no breakpoint was set`);
	return {
		position: {
			filePath,
			line
		},
		shown
	};
}
async function breakpoints(context, args) {
	const { values, positionals } = parsed("break", args, { clear: { type: "boolean" } });
	const { name, session } = requireSession(context, positionals[0]);
	if (values["clear"] === true) {
		if (positionals.length > 1) throw new UsageError("debug break: --clear takes no <file>:<line>: it removes every breakpoint dw set for the session");
		const backend = await connectedBackend(session, context.env);
		const cleared = ownBreakpoints(session);
		await backend.removeBreakpoints(cleared);
		context.state.updateSession(name, (stored) => stored === void 0 ? null : {
			...stored,
			breakpoints: stored.breakpoints.filter((own) => !cleared.some((gone) => gone.id === own.id))
		});
		context.print(`break: ${cleared.length} removed`);
		return EXIT_DONE;
	}
	if (positionals.length < 2) throw new UsageError("usage: dw debug break <name> <file>:<line> [<file>:<line>...] | dw debug break <name> --clear");
	const points = positionals.slice(1).map((typed) => pointOf(session.project, typed));
	const placed = await placeBreakpoints(await connectedBackend(session, context.env), session.breakpoints, points);
	context.state.updateSession(name, (stored) => stored === void 0 ? null : {
		...stored,
		breakpoints: [...stored.breakpoints.filter((ownOne) => !placed.stale.some((gone) => gone.file === ownOne.file && gone.line === ownOne.line)), ...placed.set.map(asOwnBreakpoint)]
	});
	printPlaced(context, points, placed.users);
	if (session.backend === "jetbrains" && session.pageUrl !== null && placed.set.length > 0) context.warn(`debug break: ${name} debugs a page, and a breakpoint added while it runs may not pause in code the page has loaded already: dw debug end ${name}, then dw debug attach ${name} … --break <file>:<line>, is the sure way`);
	return EXIT_DONE;
}
/**
* Sets breakpoints at the points that have none yet, all or none; `attach --break` and `break` call it.
* A point where dw has one already is left as it is. A point where a breakpoint of the user's sits is
* not sent and not recorded: it stays the user's. A point dw has on record while the IDE lists no
* breakpoint there (the user removed it in the IDE) is set again.
*
* @param backend - The session's IDE.
* @param own - The breakpoints dw set for the session so far.
* @param points - The points asked for.
* @returns `set`: the breakpoints this call set; `users`: the points left to the user's own breakpoints;
*   `stale`: dw's records of breakpoints that are gone from the IDE, for the caller to drop.
* @throws {@link DebugError} `DEBUG_BREAKPOINT` when the IDE set none at one of the points it was
*   sent: what this call did set is removed again. A request that failed midway passes on its failure,
*   naming the points whose breakpoints the backend could not take back.
*/
async function placeBreakpoints(backend, own, points) {
	if (points.length === 0) return {
		set: [],
		users: [],
		stale: []
	};
	const inIde = await backend.listBreakpoints();
	const isInIde = (point) => inIde.some((existing) => isSamePlace(existing.position, point.position));
	const recordedAt = (point) => own.find((ownOne) => isSamePlace({
		filePath: ownOne.file,
		line: ownOne.line
	}, point.position));
	const stale = points.flatMap((point) => {
		const recorded = recordedAt(point);
		const isGone = recorded !== void 0 && !inIde.some((existing) => existing.id === recorded.id);
		return recorded !== void 0 && isGone && !isInIde(point) ? [recorded] : [];
	});
	const users = points.filter((point) => recordedAt(point) === void 0 && isInIde(point));
	const toSend = points.filter((point) => !isInIde(point));
	const set = await backend.setBreakpoints(toSend.map((point) => point.position)).catch((error) => {
		if (!(error instanceof LeftBreakpointsError)) throw error;
		const left = toSend.filter((point) => error.left.some((breakpoint) => isSamePlace(breakpoint.position, point.position)));
		throw new DebugError(error.code, `${error.failure.message}: the breakpoints this call set before it could not be taken back and may remain in the IDE, remove them there: ${left.map((point) => point.shown).join(", ")}`);
	});
	const refused = toSend.filter((point) => !set.some((breakpoint) => isSamePlace(breakpoint.position, point.position)));
	if (refused.length > 0) {
		const isTakenBack = await backend.removeBreakpoints(set).then(() => true, () => false);
		const others = toSend.filter((point) => !refused.includes(point)).map((point) => point.shown);
		throw new DebugError("DEBUG_BREAKPOINT", `the IDE set no breakpoint at ${refused.map((point) => point.shown).join(", ")} (is code on that line?): ${isTakenBack || others.length === 0 ? "no breakpoint of this call was kept" : `the ones this call did set could not be taken back, remove them in the IDE: ${others.join(", ")}`}`);
	}
	return {
		set,
		users,
		stale
	};
}
function asOwnBreakpoint({ id, position }) {
	return {
		id,
		file: position.filePath,
		line: position.line
	};
}
/** One line per point asked for: set, or left to the breakpoint the user has there. */
function printPlaced(context, points, users) {
	for (const point of points) context.print(users.includes(point) ? `break: ${point.shown} exists (kept, not dw's)` : `break: ${point.shown} set`);
}
/** The breakpoints dw set for a session, as a backend removes them: by id, at the place dw set them. */
function ownBreakpoints(session) {
	return session.breakpoints.map((own) => ({
		id: own.id,
		position: {
			filePath: own.file,
			line: own.line
		}
	}));
}
/**
* Records the Pause a paused session is at and returns it with the top frame.
* A session that already has a Pause recorded keeps its number and its start: only a session whose
* `pause` was `null` counts one more.
*/
async function recordPause(context, name, session, backend, status) {
	const top = (await backend.stack(session.sessionId))[0];
	const file = status.position?.filePath ?? top?.file ?? "";
	const line = status.position?.line ?? top?.line ?? 0;
	const earlier = session.pause !== null && session.pause.file === file && session.pause.line === line ? session.pause : null;
	const pause = {
		n: earlier?.n ?? context.state.nextPauseNumber(),
		since: earlier?.since ?? nowSeconds(),
		file,
		line
	};
	context.state.updateSession(name, (stored) => stored === void 0 ? null : {
		...stored,
		pause
	});
	return {
		pause,
		top
	};
}
async function wait(context, args) {
	const { values, positionals } = parsed("wait", args, { timeout: { type: "string" } });
	const asked = numberOption("wait", values, "timeout", {
		least: 0,
		most: 86400,
		fallback: 60
	});
	if (asked > 90) context.warn(`debug wait: --timeout is 90 s at most: waiting 90 s`);
	const timeoutMs = Math.min(asked, 90) * 1e3;
	const deadline = Date.now() + timeoutMs;
	const named = positionals.length > 0;
	const targets = named ? positionals.map((name) => requireSession(context, name)) : Object.entries(context.state.sessions()).map(([name, session]) => ({
		name,
		session
	}));
	if (targets.length === 0) throw new DebugError("DEBUG_STATE", "no sessions: dw debug attach <name> … starts one");
	const outcome = await firstOutcome(targets.map(async ({ name, session }) => {
		let watched;
		try {
			watched = await withinWait((async () => {
				const backend = await connectedBackend(session, context.env);
				return {
					name,
					session,
					backend,
					status: await backend.status(session.sessionId)
				};
			})(), deadline, name);
		} catch (error) {
			if (named || !(error instanceof DebugError) || error.code !== "DEBUG_IDE") throw error;
			context.warn(`debug wait: ${name} is not waited on: its IDE does not answer`);
			return {
				kind: "unreachable",
				error
			};
		}
		if (watched.status.state === "paused") return {
			kind: "paused",
			watched
		};
		if (watched.status.state !== "running") return {
			kind: "ended",
			watched
		};
		forgetPause(context, name, session);
		watched = {
			...watched,
			session: {
				...session,
				pause: null
			}
		};
		const left = deadline - Date.now();
		if (left <= 0) return {
			kind: "running",
			watched
		};
		let status;
		try {
			status = await watched.backend.waitForPause(session.sessionId, left);
		} catch (error) {
			if (named) throw error;
			return {
				kind: "unreachable",
				error
			};
		}
		if (status.state === "paused") return {
			kind: "paused",
			watched: {
				...watched,
				status
			}
		};
		return status.state === "running" ? {
			kind: "running",
			watched
		} : {
			kind: "ended",
			watched
		};
	}), named);
	if ("paused" in outcome) return reportPause(context, outcome.paused);
	if ("ended" in outcome) {
		context.print(`stopped ${outcome.ended.name}`);
		return EXIT_FAILED;
	}
	const stillRunning = targets.map((target) => target.name).filter((name) => outcome.stillRunning.includes(name));
	context.print(`running ${stillRunning.join(" ")}`);
	return EXIT_NOT_YET;
}
/**
* Settles as `promise` does, or fails with `DEBUG_IDE` once the wait's time and a margin are over:
* `wait` gives it a session's connect and first look, so it keeps its budget when an IDE stops
* answering (the backends' `waitForPause` keep it on their own). The request is left open: the
* command ends the process when it is done.
*
* @param deadline - When the wait's time is over, in milliseconds since 1970.
* @param name - The session's name, for the failure.
* @example
* const status = await withinWait(backend.status(session.sessionId), Date.now() + 10_000, 'fe')
*/
function withinWait(promise, deadline, name) {
	let timer;
	const late = new Promise((_resolve, reject) => {
		timer = setTimeout(() => reject(new DebugError("DEBUG_IDE", `the IDE of ${name} gave no answer within the time of this wait: is it still running?`)), waitRequestTimeout(deadline, Date.now()));
	});
	return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}
/**
* The outcome of a wait on several sessions. The first Pause wins. A named session that ended is
* said at once; without names a session that ended, or whose IDE does not answer, is passed over
* while another still runs.
*
* @throws The first failure, when no session paused, ended or is still running.
*/
function firstOutcome(chains, named) {
	return new Promise((resolve, reject) => {
		let stillWaited = chains.length;
		const stillRunning = [];
		let ended = null;
		let failure;
		for (const chain of chains) chain.then((chainEnd) => {
			if (chainEnd.kind === "paused") {
				resolve({ paused: chainEnd.watched });
				return;
			}
			if (chainEnd.kind === "ended" && named) {
				resolve({ ended: chainEnd.watched });
				return;
			}
			if (chainEnd.kind === "ended") ended ??= chainEnd.watched;
			else if (chainEnd.kind === "running") stillRunning.push(chainEnd.watched.name);
			else if (chainEnd.kind === "unreachable") failure ??= chainEnd.error;
			if (--stillWaited > 0) return;
			if (stillRunning.length > 0) resolve({ stillRunning });
			else if (ended !== null) resolve({ ended });
			else reject(failure);
		}, reject);
	});
}
/**
* Forgets the Pause dw recorded for a session that is seen running again (the user pressed Resume
* in the IDE): its number and its start belong to a Pause that is over.
*/
function forgetPause(context, name, session) {
	if (session.pause === null) return;
	context.state.updateSession(name, (stored) => stored === void 0 ? null : {
		...stored,
		pause: null
	});
}
async function reportPause(context, paused) {
	const { pause, top } = await recordPause(context, paused.name, paused.session, paused.backend, paused.status);
	context.print(`paused ${paused.name} ${shownFile(paused.session.project, pause.file)}:${pause.line} ${top?.label ?? ""}`.trimEnd());
	return EXIT_DONE;
}
async function show(context, args) {
	const { values, positionals } = parsed("show", args, {
		values: { type: "string" },
		scratch: { type: "string" }
	});
	const { name, session } = requireSession(context, positionals[0]);
	const scratch = requiredOption("show", values, "scratch");
	const backend = await connectedBackend(session, context.env);
	const status = await backend.status(session.sessionId);
	if (status.state !== "paused") {
		forgetPause(context, name, session);
		throw new DebugError("DEBUG_STATE", `${name} is ${status.state}, not paused: dw debug wait ${name} first`);
	}
	const { pause, top } = await recordPause(context, name, session, backend, status);
	const source = codeOf(context, {
		session: name,
		file: pause.file
	});
	const chosen = await chooseValues(splitValues(textOption(values, "values") ?? ""), source?.split(/\r?\n/)[pause.line - 1] ?? null, {
		topLevel: await backend.frameValues(session.sessionId, 0),
		valueAt: (valuePath) => backend.valueAt(session.sessionId, 0, valuePath),
		evaluate: (expression) => backend.evaluate(session.sessionId, 0, expression)
	});
	const shown = {
		n: pause.n,
		session: name,
		file: pause.file,
		shownFile: shownFile(session.project, pause.file),
		line: pause.line,
		label: top?.label ?? "",
		valueLines: chosen.map(valueLine),
		holdUntil: session.holdLimit === null ? null : pause.since + session.holdLimit
	};
	const kept = {
		...shown,
		source
	};
	fs.writeFileSync(path.join(scratch, "pause.json"), JSON.stringify(kept));
	context.print(JSON.stringify(shown));
	return EXIT_DONE;
}
/**
* The text of the file a session is paused in, for the code on its page and the names on its line;
* `show` reads it here once and keeps it for `show-markdown`. The path is the debugger's word (a
* source map can name any file), so only a file of the session's project is read: `null` for one
* elsewhere, and the Pause then lists its values under its position.
*/
function codeOf(context, paused) {
	const project = context.state.sessions()[paused.session]?.project;
	return project !== void 0 && isInside(project, paused.file) ? sourceOf(paused.file) : null;
}
/** Whether `file` lies in folder `root`, links followed on both. */
function isInside(root, file) {
	try {
		const relative = path.relative(fs.realpathSync(root), fs.realpathSync(file));
		const leavesRoot = relative === ".." || relative.startsWith(`..${path.sep}`);
		return relative !== "" && !leavesRoot && !path.isAbsolute(relative);
	} catch {
		return false;
	}
}
/** A source file's text, or `null` when it cannot be read here (a file of the server's, a built chunk). */
function sourceOf(file) {
	try {
		const found = fs.statSync(file);
		if (!found.isFile() || found.size > 4194304) return null;
		return fs.readFileSync(file, "utf8");
	} catch {
		return null;
	}
}
/** The Pause `show` left in the scratch folder, with the file's text as it read it. */
function shownPause(scratch) {
	let stored;
	try {
		stored = JSON.parse(fs.readFileSync(path.join(scratch, "pause.json"), "utf8"));
	} catch {
		stored = null;
	}
	const record = isRecord(stored) ? stored : {};
	const n = readNumber(record, "n");
	const session = readString(record, "session");
	const file = readString(record, "file");
	const shown = readString(record, "shownFile");
	const line = readNumber(record, "line");
	const valueLines = record["valueLines"];
	if (n === void 0 || session === void 0 || file === void 0 || shown === void 0 || line === void 0) throw new UsageError(`debug show: no Pause was read into ${scratch}`);
	return {
		n,
		session,
		file,
		shownFile: shown,
		line,
		label: readString(record, "label") ?? "",
		valueLines: Array.isArray(valueLines) ? valueLines.filter((entry) => typeof entry === "string") : [],
		source: readString(record, "source") ?? null
	};
}
async function showMarkdown(context, args) {
	const { values } = parsed("show", args, {
		scratch: { type: "string" },
		title: { type: "string" },
		meaning: { type: "string" },
		picture: { type: "string" }
	});
	const scratch = requiredOption("show", values, "scratch");
	const meaningFile = requiredOption("show", values, "meaning");
	const { source, ...snapshot } = shownPause(scratch);
	const meaning = fs.readFileSync(meaningFile, "utf8");
	const page = path.join(scratch, "page.md");
	const note = path.join(scratch, "note.md");
	fs.writeFileSync(page, pageMarkdown({
		meaning,
		title: requiredOption("show", values, "title"),
		snapshot,
		source,
		picture: textOption(values, "picture") ?? null
	}));
	fs.writeFileSync(note, noteMarkdown({
		meaning,
		valueLines: snapshot.valueLines
	}));
	const meaningBytes = Buffer.byteLength(meaning);
	context.print(JSON.stringify({
		page,
		note,
		meaningBytes,
		noteIsLong: meaningBytes > NOTE_MEANING_MAX_BYTES
	}));
	return EXIT_DONE;
}
async function resume(context, args) {
	const { positionals } = parsed("resume", args, {});
	const { name, session } = requireSession(context, positionals[0]);
	const backend = await connectedBackend(session, context.env);
	const status = await backend.status(session.sessionId);
	if (status.state !== "paused") {
		forgetPause(context, name, session);
		throw new DebugError("DEBUG_STATE", `${name} is ${status.state}, not paused: there is nothing to resume`);
	}
	await backend.resume(session.sessionId);
	context.state.updateSession(name, (stored) => stored === void 0 ? null : {
		...stored,
		pause: null
	});
	const pausedSeconds = session.pause === null ? 0 : nowSeconds() - session.pause.since;
	if (session.holdLimit !== null && pausedSeconds > session.holdLimit) context.warn(`dw: DEBUG_HOLD ${name} was paused ${pausedSeconds} s, over its hold limit of ${session.holdLimit} s: the request it held may have timed out`);
	context.print(`debug resume: ${name} runs on`);
	return EXIT_DONE;
}
async function listSessions(context, args) {
	parsed("status", args, {});
	const records = Object.entries(context.state.records());
	if (records.length === 0) {
		context.print("debug: no sessions");
		return EXIT_DONE;
	}
	for (const [name, stored] of records) {
		const session = withDebuggerSession(stored);
		if (session === null) {
			context.print(`${name} without a debugger session ${stored.ide} "${stored.config}" breakpoints ${stored.breakpoints.length} (its attach did not finish, or its end left something behind: dw debug end ${name} removes it)`);
			continue;
		}
		let state = "unreachable";
		let position;
		try {
			const current = await (await connectedBackend(session, context.env)).status(session.sessionId);
			state = current.state;
			position = current.position;
			if (state !== "paused") forgetPause(context, name, session);
		} catch {}
		const place = position === void 0 ? "" : ` ${shownFile(session.project, position.filePath)}:${position.line}`;
		context.print(`${name} ${state}${place} ${session.ide} "${session.config}" breakpoints ${session.breakpoints.length}`);
	}
	return EXIT_DONE;
}
async function end(context, args) {
	const { values, positionals } = parsed("end", args, { forget: { type: "boolean" } });
	const forgets = values["forget"] === true;
	const endsAll = positionals[0] === void 0;
	const targets = endsAll ? Object.entries(context.state.records()).map(([name, session]) => ({
		name,
		session
	})) : [{
		name: positionals[0] ?? "",
		session: context.state.storedSession(positionals[0] ?? "")
	}];
	const budget = endBudget(context.env);
	const ended = await Promise.all(targets.map(({ name, session }) => endSession(context, name, session, forgets, budget)));
	for (const { lines } of ended) for (const line of lines) if (line.isWarning) context.warn(line.text);
	else context.print(line.text);
	if (endsAll) {
		context.state.locked(() => {
			if (Object.keys(context.state.records()).length === 0) context.state.clear();
		});
		if (targets.length === 0) context.print("debug end: no sessions");
	}
	const failures = ended.flatMap((one) => one.failures);
	for (const failure of failures) context.warn(`dw: ${failure}`);
	return failures.length === 0 ? EXIT_DONE : EXIT_FAILED;
}
/**
* The budget of one `dw debug end`: {@link END_BUDGET_MS}, or the whole seconds in `DW_DEBUG_END_BUDGET`
* (the checks give it a few). `end` takes it once, before it ends any session.
*
* @example
* ```ts
* endBudget({ DW_DEBUG_END_BUDGET: '2' }).seconds // => 2
* ```
*/
function endBudget(env) {
	const asked = env["DW_DEBUG_END_BUDGET"];
	const seconds = asked !== void 0 && /^[1-9]\d*$/.test(asked) ? Number(asked) : END_BUDGET_MS / 1e3;
	return {
		deadline: Date.now() + seconds * 1e3,
		seconds
	};
}
/**
* Runs one step of `dw debug end` in the time its budget has left.
*
* @param step - Started here, unless no time is left.
* @param what - What the step does, as the failure names it (`the IDE answered`).
* @throws {@link DebugError} `DEBUG_IDE` when the budget runs out first. The step may still be out:
*   `main` exits the process all the same.
*/
function withinBudget(step, budget, what) {
	const ranOut = new DebugError("DEBUG_IDE", `the ${budget.seconds} s dw debug end has for all its sessions ran out before ${what}`);
	const left = budget.deadline - Date.now();
	if (left <= 0) return Promise.reject(ranOut);
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(ranOut), left);
		step().then((value) => {
			clearTimeout(timer);
			resolve(value);
		}, (error) => {
			clearTimeout(timer);
			reject(error);
		});
	});
}
/**
* Ends one session for `dw debug end`: its breakpoints removed and its debugger session stopped, then
* the IDE's Chrome and the page run configuration file cleaned up. Each step is tried whatever the one
* before it did, in the time the budget has left. A session that could not be ended keeps its record
* as it is (unless `forgets`); one that stopped but left its Chrome or its file keeps a record of
* those alone. `end` runs one per session, all at the same time.
*/
async function endSession(context, name, session, forgets, budget) {
	const lines = [];
	const failures = [];
	const print = (text) => {
		lines.push({
			isWarning: false,
			text
		});
	};
	const warn = (text) => {
		lines.push({
			isWarning: true,
			text
		});
	};
	const noteFailure = (error) => {
		const failure = error instanceof DebugError ? `${error.code} ${name}: ${error.message}` : `DEBUG_IDE ${name}: ${String(error)}`;
		if (!failures.includes(failure)) failures.push(failure);
		return null;
	};
	const { sessionId, attachPid } = session;
	if (sessionId === null && attachPid !== void 0 && isProcessAlive(attachPid)) {
		failures.push(`DEBUG_STATE ${name}: its dw debug attach still runs (pid ${attachPid}), at the IDE's dialog or on its way there: wait for it, or stop that command, then run dw debug end ${name} again`);
		return {
			lines,
			failures
		};
	}
	const isLeftoverOnly = sessionId === null && attachPid === void 0;
	let runsInIde = false;
	const backend = await withinBudget(() => connectedBackend(session, context.env), budget, "the IDE answered").catch(isLeftoverOnly ? () => null : noteFailure);
	let areBreakpointsLeft = backend === null;
	if (backend !== null) {
		await withinBudget(() => backend.removeBreakpoints(ownBreakpoints(session)), budget, "the IDE answered").catch((error) => {
			areBreakpointsLeft = true;
			return noteFailure(error);
		});
		if (sessionId !== null) await withinBudget(() => backend.stop(sessionId), budget, "the IDE answered").catch(noteFailure);
		else {
			runsInIde = await withinBudget(() => backend.isRunning(session.config), budget, "the IDE answered").catch(noteFailure) === true;
			if (runsInIde) {
				failures.push(forgets ? `DEBUG_STATE ${name}: "${session.config}" runs in the IDE, and dw knows no debugger session of it: stop it there (its record is dropped, and nothing it uses is removed)` : `DEBUG_STATE ${name}: "${session.config}" runs in the IDE, and dw knows no debugger session of it: stop it there, then run dw debug end ${name} again`);
				if (!forgets) return {
					lines,
					failures
				};
			}
		}
	}
	const isEnded = failures.length === 0;
	if (!isEnded && !forgets) {
		failures.push(`DEBUG_STATE ${name}: not ended, and its record is kept: run dw debug end ${name} again once the IDE answers (it may still sit paused there), or dw debug end ${name} --forget to drop the record as it is`);
		return {
			lines,
			failures
		};
	}
	if (!isEnded && areBreakpointsLeft && session.breakpoints.length > 0) failures.push(`DEBUG_BREAKPOINT ${name}: the breakpoints dw set may still be in the IDE, remove them there: ${session.breakpoints.map((own) => `${shownFile(session.project, own.file)}:${own.line}`).join(", ")}`);
	let isChromeLeft = false;
	const ideProfile = session.ideBrowser !== null ? { dir: session.ideBrowser.profile } : session.ideBrowserProfile !== null ? {
		name: session.ideBrowserProfile,
		ide: session.ide
	} : null;
	if (ideProfile !== null && !runsInIde) {
		const leftover = await withinBudget(() => closeLeftoverIdeBrowser(ideProfile, {
			graceMs: IDE_BROWSER_OWN_CLOSE_WAIT_MS,
			host: ideBrowserHost(context.env)
		}), budget, "the IDE's Chrome was closed").catch((error) => {
			noteFailure(error);
			return "left";
		});
		isChromeLeft = leftover === "left";
		if (leftover === "closed") print(`debug end: ${name}: the Chrome the IDE had opened was still running: closed`);
	}
	let isConfigLeft = false;
	if (session.wroteConfig !== null && !runsInIde) {
		const { wroteConfig } = session;
		const kept = await withinBudget(() => removePageConfig(backend, wroteConfig, session.config), budget, "the run configuration file was removed").catch((error) => {
			if (fs.existsSync(wroteConfig)) {
				noteFailure(error);
				return "left";
			}
			warn(`debug end: ${name}: the IDE may still list "${session.config}" until it reloads from disk (its file is deleted)`);
			return "removed";
		});
		isConfigLeft = kept === "left";
		if (kept === "kept") print(`debug end: ${name}: ${shownFile(session.project, wroteConfig)} stays (it was changed in the IDE since dw wrote it)`);
	}
	if ((isChromeLeft || isConfigLeft) && !forgets) {
		context.state.updateSession(name, (stored) => {
			if (stored === void 0) return null;
			const leftover = {
				...stored,
				sessionId: null,
				breakpoints: [],
				pause: null,
				ideBrowserProfile: isChromeLeft ? stored.ideBrowserProfile : null,
				ideBrowser: isChromeLeft ? stored.ideBrowser : null,
				wroteConfig: isConfigLeft ? stored.wroteConfig : null
			};
			delete leftover.attachPid;
			return leftover;
		});
		const left = [...isChromeLeft ? ["the Chrome the IDE opened"] : [], ...isConfigLeft && session.wroteConfig !== null ? [shownFile(session.project, session.wroteConfig)] : []];
		failures.push(`DEBUG_STATE ${name}: its debugger session is over, but ${left.join(" and ")} could not be removed, and its record keeps them: run dw debug end ${name} again`);
		return {
			lines,
			failures
		};
	}
	if (isConfigLeft) failures.push(`DEBUG_CONFIG ${name}: ${session.wroteConfig} could not be deleted: delete it by hand`);
	context.state.locked(() => {
		const browser = context.state.browser();
		if (browser?.owner === "ide" && isIdeBrowserOf(session, browser)) {
			const next = Object.entries(context.state.sessions()).flatMap(([other, record]) => other !== name && record.ideBrowser !== null && isProcessAlive(record.ideBrowser.pid) ? [{
				...record.ideBrowser,
				url: record.pageUrl ?? "about:blank",
				owner: "ide"
			}] : [])[0];
			if (next === void 0) context.state.forgetBrowser();
			else context.state.saveBrowser(next);
		}
		context.state.updateSession(name, () => null);
	});
	print(!isEnded ? `debug end: ${name} forgotten (it was not ended)` : sessionId === null ? `debug end: ${name} cleaned up (it had no debugger session to stop)` : `debug end: ${name} ended`);
	return {
		lines,
		failures
	};
}
/**
* Removes the run configuration file dw had an IDE write, unless the user changed it since: through
* the IDE when it answers (it then forgets the configuration at once), else from disk.
*/
async function removePageConfig(backend, file, config) {
	if (backend !== null) return backend.removeConfig(file, config);
	const written = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
	if (written !== null && !isPageRunConfigOf(written, config)) return "kept";
	fs.rmSync(file, { force: true });
	return "removed";
}
/**
* Whether the Debug browser `browser.json` names is the Chrome this session's IDE opened: the one
* recorded with the session, or, for a record that names none, a Chrome on its profile's folder.
* `endSession` asks it before it drops the session's record.
*
* @example
* isIdeBrowserOf(session, context.state.browser()) // => true when browser.json names session.ideBrowser
*/
function isIdeBrowserOf(session, browser) {
	if (session.ideBrowser !== null) return session.ideBrowser.pid === browser.pid && session.ideBrowser.profile === browser.profile;
	return session.ideBrowserProfile !== null && path.basename(browser.profile) === session.ideBrowserProfile;
}
async function doctor(context, args) {
	parsed("doctor", args, {});
	const endpoint = jetbrainsEndpoint("phpstorm", context.env);
	try {
		const client = new McpClient({
			url: endpoint,
			headers: mcpHeaders(context.env),
			callTimeoutMs: DOCTOR_TIMEOUT_MS
		});
		openedAtIde.push(client);
		await client.initialize();
		const tools = await client.listTools();
		const debuggerTools = tools.filter((tool) => tool.name.startsWith("xdebug_")).length;
		const missing = missingFromToolset(tools);
		if (debuggerTools === 0) context.print(`• PhpStorm debugger: no Debugger MCP Toolset at ${endpoint}`);
		else context.print(`• PhpStorm debugger: ${debuggerTools} xdebug tools at ${endpoint}${missing === null ? "" : ` (dw debug cannot use them: its MCP server ${missing})`}`);
	} catch (error) {
		context.print(error instanceof DebugError && error.code === "DEBUG_AUTH" ? `• PhpStorm debugger: refused the connection at ${endpoint} (set DW_DEBUG_MCP_URL and DW_DEBUG_MCP_HEADERS_FILE: references/debug.md)` : "• PhpStorm debugger: not reachable (start PhpStorm; Settings | Tools | MCP Server)");
	}
	const bridge = bridgeEndpoint(context.env);
	try {
		const response = await fetch(`${bridge}/health`, { signal: AbortSignal.timeout(DOCTOR_TIMEOUT_MS) });
		const health = await response.json();
		if (!response.ok || !isRecord(health) || readString(health, "status") !== "ok") throw new Error("not the bridge");
		context.print(`• Debug MCP Bridge (Cursor, VS Code): ok ${isRecord(health) && readString(health, "version") || ""}`.trimEnd());
	} catch {
		context.print(`• Debug MCP Bridge (Cursor, VS Code): no answer on ${bridge.replace("http://", "")}`);
	}
	return EXIT_DONE;
}
/** `tools --ide phpstorm --raw`: the IDE's own answer to `tools/list`, for `fixtures/debug/tools-list.json`. */
async function listIdeTools(context, args) {
	const { values } = parsed("tools", args, {
		ide: { type: "string" },
		raw: { type: "boolean" }
	});
	const ide = textOption(values, "ide") ?? "phpstorm";
	if (ide !== "phpstorm" && ide !== "webstorm") throw new UsageError("usage: debug.mjs tools --ide phpstorm|webstorm [--raw]");
	const endpoint = jetbrainsEndpoint(ide, context.env);
	const client = new McpClient({
		url: endpoint,
		headers: mcpHeaders(context.env)
	});
	openedAtIde.push(client);
	await client.initialize();
	const listed = await client.listTools();
	context.print(values["raw"] === true ? JSON.stringify({
		_source: `recorded from ${ide} at ${endpoint} on ${(/* @__PURE__ */ new Date()).toISOString().slice(0, 10)}`,
		tools: listed
	}, null, 2) : listed.map((tool) => tool.name).join("\n"));
	return EXIT_DONE;
}
var COMMANDS = {
	"browser-plan": browserPlan,
	"browser-go": browserGo,
	"browser-wait": browserWait,
	"browser-record": browserRecord,
	"cookie-target": cookieTarget,
	cookie,
	layout,
	attach,
	break: breakpoints,
	wait,
	show,
	"show-markdown": showMarkdown,
	resume,
	status: listSessions,
	end,
	doctor,
	tools: listIdeTools
};
/** The subcommands that read and write no state file: they run without a state folder (`tools` records the fixture). */
var STATELESS_COMMANDS = /* @__PURE__ */ new Set(["doctor", "tools"]);
async function main() {
	const [commandName = "", ...args] = process.argv.slice(2);
	const context = {
		state: new DebugState(process.env["DW_DEBUG_STATE_DIR"] ?? ""),
		env: process.env,
		print: (line) => process.stdout.write(`${line}\n`),
		warn: (line) => process.stderr.write(`${line}\n`)
	};
	try {
		const command = COMMANDS[commandName];
		if (command === void 0) throw new UsageError(`debug: no such subcommand: ${commandName}`);
		if (context.state.dir === "" && !STATELESS_COMMANDS.has(commandName)) throw new UsageError("debug: DW_DEBUG_STATE_DIR is not set (run this through scripts/dw)");
		return await command(context, args);
	} catch (error) {
		if (error instanceof DebugError) context.warn(`dw: ${error.code} ${error.message}`);
		else context.warn(`dw: ${error instanceof Error ? error.message : String(error)}`);
		return EXIT_FAILED;
	} finally {
		await Promise.all(openedAtIde.map((opened) => opened.close()));
	}
}
var exitStatus = await main();
process.stdout.write("", () => process.stderr.write("", () => process.exit(exitStatus)));
