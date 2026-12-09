import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { execFile } from "node:child_process";
import os from "node:os";
import net from "node:net";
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
// src/constants.ts
/** Numbers and fixed texts of `dw debug`. One place, so a limit is changed once. */
/** The MCP protocol version this client asks for at `initialize`. */
var MCP_PROTOCOL_VERSION = "2025-06-18";
/** How long one call to an IDE's API may take before it is given up. */
var IDE_CALL_TIMEOUT_MS = 3e4;
/** How much longer than its own `timeout` a waiting tool call may take before the HTTP request is given up. */
var IDE_WAIT_GRACE_MS = 15e3;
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
/** How long one look for an IDE's MCP server on a port may take. */
var ENDPOINT_PROBE_TIMEOUT_MS = 1500;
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
/** What a value whose name says it is a secret is replaced with (the mark `maskSecrets` uses). */
var SECRET_MASK = "•••";
/** What a value the debugger could not read is shown as. */
var UNREADABLE_VALUE = "(not readable here)";
/** A `--meaning` file longer than this gets a warning: a Note is a few sentences. */
var NOTE_MEANING_MAX_BYTES = 1200;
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
* const client = new McpClient({ url: 'http://127.0.0.1:64342/stream' })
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
	serverName = null;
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
		const serverInfo = isRecord(result) ? result["serverInfo"] : void 0;
		this.serverName = isRecord(serverInfo) ? readString(serverInfo, "name") ?? null : null;
		await this.post({
			jsonrpc: "2.0",
			method: "notifications/initialized"
		}, this.callTimeoutMs);
	}
	/** The name the server gave itself at `initialize` (`PhpStorm MCP Server`), or `null` before it or without one. */
	get server() {
		return this.serverName;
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
			cursor = readString(result, "nextCursor");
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
		if (message === null) throw new DebugError("DEBUG_IDE", `the IDE's MCP server at ${this.url} gave no answer to ${method}`);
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
			const reason = error instanceof Error ? error.message : String(error);
			throw new DebugError("DEBUG_IDE", `the IDE's MCP server does not answer at ${this.url} (${reason}): start the IDE and enable Settings | Tools | MCP Server`);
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
		if ((response.headers.get("content-type") ?? "").includes("text/event-stream")) return readEventStream(response, expectedId);
		const parsed = await response.json().catch(() => null);
		return isRecord(parsed) ? parsed : null;
	}
};
/**
* Reads an event stream until the JSON-RPC response with `expectedId` arrives, then lets the stream go.
* Notifications the server sends first (progress, logging) are passed over.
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
				if (message !== null && message["id"] === expectedId) return message;
			}
			if (done) return null;
		}
	} finally {
		await reader.cancel().catch(() => void 0);
	}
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
/** The settings folder's product name of each JetBrains IDE (`PhpStorm2026.3`). */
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
/** The name each IDE's MCP server gives itself at `initialize`, and its process's name as `lsof` lists it. */
var JETBRAINS_SERVER_NAMES = {
	phpstorm: "PhpStorm MCP Server",
	webstorm: "WebStorm MCP Server"
};
var JETBRAINS_PROCESS_NAMES = {
	phpstorm: "phpstorm",
	webstorm: "webstorm"
};
var DEFAULT_SETTINGS_ROOT = path.join(os.homedir(), "Library", "Application Support", "JetBrains");
/**
* Finds the Streamable HTTP endpoint of a running JetBrains IDE's MCP server; `dw debug attach` and
* `dw doctor` call it before they connect, so no port has to be told.
*
* @param ide - `phpstorm` or `webstorm`.
* @param env - The environment.
* @param probes - How this Mac is looked at.
* @param settingsRoot - Where JetBrains IDEs keep their settings folders.
* @returns
* - The endpoint `DW_DEBUG_MCP_URL` or the IDE's settings name, when one does
* - Else the IDE's default port when that IDE's MCP server answers there
* - Else the port of the IDE's process that answers as that IDE's MCP server
* - Else the default port's endpoint (nothing answers: the connect then says so)
* @example
* await findJetbrainsEndpoint('phpstorm', {}) // => 'http://127.0.0.1:64442/stream'
*/
async function findJetbrainsEndpoint(ide, env, probes = MAC_PROBES, settingsRoot = DEFAULT_SETTINGS_ROOT) {
	const pinned = pinnedEndpoint(ide, env, settingsRoot);
	if (pinned !== null) return pinned;
	const byDefault = streamUrl(JETBRAINS_DEFAULT_MCP_PORTS[ide]);
	if (await probes.serverNameAt(byDefault) === JETBRAINS_SERVER_NAMES[ide]) return byDefault;
	for (const port of await probes.listeningPorts(JETBRAINS_PROCESS_NAMES[ide])) {
		const candidate = streamUrl(port);
		if (candidate !== byDefault && await probes.serverNameAt(candidate) === JETBRAINS_SERVER_NAMES[ide]) return candidate;
	}
	return byDefault;
}
function streamUrl(port) {
	return `http://127.0.0.1:${port}/stream`;
}
/** The endpoint the environment or the IDE's settings name, or `null` when neither does. */
function pinnedEndpoint(ide, env, settingsRoot) {
	const override = env["DW_DEBUG_MCP_URL"];
	if (override !== void 0 && override !== "") return override;
	const configured = configuredMcpPort(ide, settingsRoot);
	return configured === null ? null : streamUrl(configured);
}
/** The real probes: an MCP `initialize`, and `lsof` for the ports a process listens on. */
var MAC_PROBES = {
	serverNameAt: async (url) => {
		const client = new McpClient({
			url,
			callTimeoutMs: ENDPOINT_PROBE_TIMEOUT_MS
		});
		try {
			await client.initialize();
			return client.server;
		} catch {
			return null;
		}
	},
	listeningPorts: (processName) => new Promise((resolve) => {
		execFile("lsof", [
			"-nP",
			"-iTCP",
			"-sTCP:LISTEN"
		], { timeout: ENDPOINT_PROBE_TIMEOUT_MS * 3 }, (error, stdout) => {
			if (error !== null) {
				resolve([]);
				return;
			}
			const ports = stdout.split("\n").flatMap((line) => {
				const port = /:(\d+) \(LISTEN\)$/.exec(line);
				return line.split(/\s+/)[0]?.toLowerCase() === processName && port !== null ? [Number(port[1])] : [];
			});
			resolve([...new Set(ports)].toSorted((left, right) => left - right));
		});
	})
};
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
	if (!isRecord(parsed) || Object.keys(headers).length !== Object.keys(parsed).length) throw new DebugError("DEBUG_AUTH", `DW_DEBUG_MCP_HEADERS_FILE must hold one JSON object of header names and text values: ${file}`);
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
* The name of the configuration that attaches an IDE to the Debug browser on `port`.
*
* @example
* chromeConfigName(9222) // => 'dw debug: Chrome 9222'
*/
function chromeConfigName(port) {
	return `dw debug: Chrome ${port}`;
}
/**
* Where dw writes PhpStorm's run configuration for the Debug browser on `port`.
*
* @example
* chromeRunConfigFile('/abs/web', 9222) // => '/abs/web/.idea/runConfigurations/dw_debug_chrome_9222.xml'
*/
function chromeRunConfigFile(project, port) {
	return path.join(project, ".idea", "runConfigurations", `dw_debug_chrome_${port}.xml`);
}
/**
* PhpStorm's "Attach to Node.js/Chrome" run configuration for the Debug browser, as a project file.
*
* @param port - The Debug browser's debugging port.
* @returns The XML of `.idea/runConfigurations/dw_debug_chrome_<port>.xml`.
* @example
* chromeRunConfigXml(9222) // contains 'type="ChromiumRemoteDebugType"' and 'port="9222"'
*/
function chromeRunConfigXml(port) {
	return [
		"<component name=\"ProjectRunConfigurationManager\">",
		`  <configuration default="false" name="${chromeConfigName(port)}" type="ChromiumRemoteDebugType" factoryName="Chromium Remote" port="${port}" restartOnDisconnect="true">`,
		"    <method v=\"2\" />",
		"  </configuration>",
		"</component>",
		""
	].join("\n");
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
* - For a `file://` URL: the path without its scheme, percent escapes decoded
* - For anything else: the text as it is
* @example
* plainPath('file:///Users/me/web/src/Cart%20Form.tsx') // => '/Users/me/web/src/Cart Form.tsx'
* plainPath('/Users/me/web/src/a.ts')                    // => '/Users/me/web/src/a.ts'
*/
function plainPath(filePath) {
	if (!filePath.startsWith("file://")) return filePath;
	const afterScheme = filePath.slice(7);
	const path = afterScheme.startsWith("/") ? afterScheme : afterScheme.slice(Math.max(afterScheme.indexOf("/"), 0));
	try {
		return decodeURIComponent(path);
	} catch {
		return path;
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
	constructor(options) {
		this.options = options;
		this.sleep = options.sleep ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
		this.now = options.now ?? Date.now;
	}
	async connect() {
		await this.http("GET", "/health");
		return {
			ide: this.options.ide,
			tools: []
		};
	}
	start(config) {
		return this.launch({ configName: config });
	}
	async startChromeAttach(browser, project) {
		return {
			...await this.launch({ config: bridgeChromeAttachConfig(browser, project) }),
			config: chromeConfigName(browser.port),
			wroteConfig: null
		};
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
		for (const point of points) if ((await this.http("POST", "/breakpoint", {
			file: point.filePath,
			line: point.line
		}))["success"] === true) set.push({
			id: breakpointId(point.filePath, point.line),
			position: point
		});
		return set;
	}
	async removeBreakpoints(ids) {
		for (const id of ids) {
			const lineStart = id.lastIndexOf(":");
			await this.http("DELETE", "/breakpoint", {
				file: id.slice(0, lineStart),
				line: Number(id.slice(lineStart + 1))
			});
		}
	}
	async status(_sessionId) {
		const state = BRIDGE_STATES[readString(await this.http("GET", "/state"), "state") ?? ""] ?? "stopped";
		if (state !== "paused") return { state };
		const top = (await this.stack(BRIDGE_SESSION_ID))[0];
		return top?.file === void 0 || top.line === void 0 ? { state } : {
			state,
			position: {
				filePath: top.file,
				line: top.line
			}
		};
	}
	async waitForPause(sessionId, timeoutMs) {
		const deadline = this.now() + timeoutMs;
		for (;;) {
			const status = await this.status(sessionId);
			if (status.state !== "running" || this.now() >= deadline) return status;
			await this.sleep(250);
		}
	}
	async stack(_sessionId) {
		return (await this.frames()).map(({ frame }) => frame);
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
		const type = readString(answer, "type");
		return {
			name: expression,
			value: readString(answer, "result") ?? "",
			...type === void 0 ? {} : { type },
			hasChildren: (readNumber(answer, "variablesReference") ?? 0) > 0
		};
	}
	async resume(_sessionId) {
		this.mustSucceed(await this.http("POST", "/debug/continue"), "continue");
	}
	async stop(_sessionId) {
		await this.http("POST", "/debug/stop");
	}
	async launch(body) {
		const answer = await this.http("POST", "/debug/launch", body);
		if (answer["success"] !== true) return {
			sessionId: BRIDGE_SESSION_ID,
			state: "failed_to_start",
			output: readString(answer, "error") ?? "the editor did not start the debug session"
		};
		return {
			sessionId: BRIDGE_SESSION_ID,
			state: (await this.status(BRIDGE_SESSION_ID)).state
		};
	}
	/** The call stack with the bridge's own frame ids, which its other routes take. */
	async frames() {
		return readRecords(await this.http("GET", "/debug/callstack"), "frames").map((entry, index) => {
			const source = readString(entry, "source");
			const line = readNumber(entry, "line");
			return {
				id: readNumber(entry, "id"),
				frame: {
					index,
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
	/** One request to the bridge and its JSON answer. */
	async http(method, route, body) {
		let response;
		try {
			response = await fetch(`${this.options.endpoint}${route}`, {
				method,
				...body === void 0 ? {} : {
					headers: { "content-type": "application/json" },
					body: JSON.stringify(body)
				},
				signal: AbortSignal.timeout(IDE_CALL_TIMEOUT_MS)
			});
		} catch {
			throw new DebugError("DEBUG_IDE", BRIDGE_START_HELP);
		}
		const answer = await response.json().catch(() => null);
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
/** The variables of a `/debug/variables` or `/debug/expand` answer, each with the reference its children are read by. */
function variablesOf(answer) {
	return readRecords(answer, "variables").flatMap((entry) => {
		const name = readString(entry, "name");
		if (name === void 0) return [];
		const type = readString(entry, "type");
		const reference = readNumber(entry, "variablesReference") ?? 0;
		return [{
			reference,
			value: {
				name,
				value: readString(entry, "value") ?? "",
				...type === void 0 ? {} : { type },
				hasChildren: reference > 0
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
// src/cdp.ts
/**
* The Debug browser's debugging port: whether Chrome answers on it, which port is free for a new
* one, and setting a cookie through it (Chrome DevTools Protocol, `Storage.setCookies`).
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
		return isRecord(version) ? readString(version, "webSocketDebuggerUrl") ?? null : null;
	} catch {
		return null;
	}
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
* @throws {@link DebugError} `DEBUG_BROWSER` when the browser does not answer or refuses the cookie.
* @example
* await setCookie(9222, { name: 'XDEBUG_TRIGGER', value: 'dw', url: 'http://localhost:8080' })
*/
async function setCookie(port, cookie) {
	const socketAddress = await browserSocket(port);
	if (socketAddress === null) throw new DebugError("DEBUG_BROWSER", `the Debug browser does not answer on its debugging port ${port}`);
	const requestId = 1;
	await new Promise((resolve, reject) => {
		const socket = new WebSocket(socketAddress);
		const finish = (failure) => {
			clearTimeout(timer);
			socket.close();
			if (failure === null) resolve();
			else reject(new DebugError("DEBUG_BROWSER", failure));
		};
		const timer = setTimeout(() => finish(`the Debug browser did not answer on its debugging port ${port}`), IDE_CALL_TIMEOUT_MS);
		socket.addEventListener("open", () => {
			socket.send(JSON.stringify({
				id: requestId,
				method: "Storage.setCookies",
				params: { cookies: [cookie] }
			}));
		});
		socket.addEventListener("message", (event) => {
			let answer;
			try {
				answer = JSON.parse(String(event.data));
			} catch {
				return;
			}
			if (!isRecord(answer) || answer["id"] !== requestId) return;
			const refusal = answer["error"];
			finish(isRecord(refusal) ? `the Debug browser refused the cookie: ${readString(refusal, "message") ?? "no reason given"}` : null);
		});
		socket.addEventListener("error", () => finish(`the Debug browser closed the connection on port ${port}`));
	});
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
	xdebug_remove_breakpoints: ["breakpoints", "breakpoints[].breakpointId"],
	xdebug_list_breakpoints: [],
	get_run_configurations: []
};
/** What an attach to the Debug browser sends besides: the run configuration is written through the IDE. */
var CHROME_ATTACH_PROPERTIES = { create_new_file: [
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
* const backend = new JetBrainsBackend({ ide: 'phpstorm', project: '/abs/web', endpoint: 'http://127.0.0.1:64342/stream' })
* await backend.connect()
* const started = await backend.start('dw debug: Chrome 9222')
* ```
*/
var JetBrainsBackend = class {
	options;
	client;
	sleep;
	tools = [];
	schemas = /* @__PURE__ */ new Map();
	constructor(options) {
		this.options = options;
		this.client = new McpClient({
			url: options.endpoint,
			...options.headers === void 0 ? {} : { headers: options.headers }
		});
		this.sleep = options.sleep ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
	}
	async connect() {
		await this.client.initialize();
		this.tools = await this.client.listTools();
		this.schemas = new Map(this.tools.map((tool) => [tool.name, tool.inputSchema ?? {}]));
		const missing = missingFromToolset(this.tools);
		if (missing !== null) throw new DebugError("DEBUG_IDE", `the MCP server of ${this.options.ide} at ${this.options.endpoint} ${missing}`);
		return {
			ide: this.options.ide,
			tools: this.tools.map((tool) => tool.name)
		};
	}
	async start(config) {
		let answer = {};
		try {
			const result = await this.callTool("xdebug_start_debugger_session", {
				configurationName: config,
				timeout: SESSION_START_TIMEOUT_MS
			}, SESSION_START_TIMEOUT_MS + IDE_WAIT_GRACE_MS);
			if (isRecord(result)) answer = result;
		} catch (error) {
			if (error instanceof McpToolError) throw toolFailure(error, "DEBUG_CONFIG");
			if (!(error instanceof DebugError) || error.code !== "DEBUG_IDE") throw error;
		}
		const sessionId = readString(answer, "sessionId");
		const output = readString(answer, "output");
		const state = sessionState(readString(answer, "state"));
		if (sessionId !== void 0 || state === "failed_to_start") return {
			sessionId: sessionId ?? "",
			state: state ?? "running",
			...output === void 0 ? {} : { output }
		};
		const started = await this.sessionOf(config);
		if (started !== null) return started;
		throw new DebugError("DEBUG_CONFIG", `the IDE started no session for "${config}": it asks in a dialog ("Confirm Command Execution") before it runs a configuration for an MCP client. Press Allow there and run this command again, or switch on "Run shell commands or run configurations without confirmation (brave mode)" in Settings | Tools | MCP Server`);
	}
	async startChromeAttach(browser, project) {
		const config = chromeConfigName(browser.port);
		let wroteConfig = null;
		if (!(await this.runConfigurationNames()).includes(config)) {
			const missing = missingFromToolset(this.tools, CHROME_ATTACH_PROPERTIES);
			if (missing !== null) throw new DebugError("DEBUG_IDE", `the MCP server of ${this.options.ide} at ${this.options.endpoint} ${missing}`);
			wroteConfig = chromeRunConfigFile(project, browser.port);
			await this.call("create_new_file", {
				pathInProject: path.relative(project, wroteConfig),
				text: chromeRunConfigXml(browser.port),
				overwrite: true
			});
			if (!await this.listsRunConfiguration(config)) {
				fs.rmSync(wroteConfig, { force: true });
				throw new DebugError("DEBUG_CONFIG", `the IDE does not list "${config}": create it by hand (Run | Edit Configurations | + | Attach to Node.js/Chrome, port ${browser.port}) and run this command again`);
			}
		}
		return {
			...await this.start(config),
			config,
			wroteConfig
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
		if (points.length === 0) return [];
		const result = await this.call("xdebug_set_breakpoints", { breakpoints: points.map((point) => ({
			filePath: point.filePath,
			line: point.line
		})) }, "DEBUG_BREAKPOINT");
		if (!isRecord(result)) return [];
		return readRecords(result, "results").flatMap((entry, position) => {
			const point = points[readNumber(entry, "index") ?? position];
			const added = entry["added"];
			const id = readString(entry, "breakpointId") ?? (isRecord(added) ? readString(added, "id") : void 0);
			if (point === void 0 || id === void 0 || entry["success"] === false) return [];
			return [{
				id,
				position: point
			}];
		});
	}
	async removeBreakpoints(ids) {
		if (ids.length === 0) return;
		await this.call("xdebug_remove_breakpoints", { breakpoints: ids.map((breakpointId) => ({ breakpointId })) }, "DEBUG_BREAKPOINT");
	}
	async status(sessionId) {
		let result;
		try {
			result = await this.callTool("xdebug_get_debugger_status", { sessionId });
		} catch (error) {
			if (error instanceof McpToolError) return { state: "stopped" };
			throw error;
		}
		const session = (isRecord(result) ? readRecords(result, "sessions") : []).find((entry) => readString(entry, "sessionId") === sessionId);
		if (session === void 0) return { state: "stopped" };
		return this.statusOf(readString(session, "state"), session["currentPosition"]);
	}
	async waitForPause(sessionId, timeoutMs) {
		let result;
		try {
			result = await this.callTool("xdebug_control_session", {
				sessionId,
				action: "WAIT_FOR_PAUSE",
				timeout: timeoutMs
			}, timeoutMs + IDE_WAIT_GRACE_MS);
		} catch (error) {
			if (error instanceof McpToolError) return this.status(sessionId);
			throw error;
		}
		const answer = isRecord(result) ? result : {};
		const waited = this.statusOf(readString(answer, "status"), answer["newPosition"]);
		return waited.state === "paused" && waited.position === void 0 ? this.status(sessionId) : waited;
	}
	async stack(sessionId) {
		const result = await this.call("xdebug_get_stack", { sessionId });
		if (!isRecord(result)) return [];
		return readRecords(result, "frames").map((entry, position) => {
			const file = readString(entry, "file");
			const line = readNumber(entry, "line");
			return {
				index: readNumber(entry, "index") ?? position,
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
			}))),
			name: valuePath.join(".")
		};
	}
	async evaluate(sessionId, frameIndex, expression) {
		return {
			...presentedValue(textOf(await this.call("xdebug_evaluate_expression", {
				sessionId,
				frameIndex,
				expression
			}))),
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
	/** The live session of run configuration `config`, or `null` when the IDE runs none. */
	async sessionOf(config) {
		const result = await this.call("xdebug_get_debugger_status", {});
		const sessions = isRecord(result) ? readRecords(result, "sessions") : [];
		for (const session of sessions) {
			const sessionId = readString(session, "sessionId");
			const state = sessionState(readString(session, "state"));
			const ofConfig = [readString(session, "runConfigurationName"), readString(session, "name")].includes(config);
			if (sessionId !== void 0 && ofConfig && (state === "running" || state === "paused")) return {
				sessionId,
				state
			};
		}
		return null;
	}
	/** The names of the project's run configurations, as `get_run_configurations` lists them. */
	async runConfigurationNames() {
		return namesIn(await this.call("get_run_configurations", {}));
	}
	/** Asks for the run configurations every 500 ms, for up to 10 s, until `config` is among them. */
	async listsRunConfiguration(config) {
		for (let waitedMs = 0; waitedMs < RUN_CONFIG_WAIT_MS; waitedMs += 500) {
			await this.sleep(500);
			if ((await this.runConfigurationNames()).includes(config)) return true;
		}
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
		const column = isRecord(position) ? readNumber(position, "column") : void 0;
		return {
			state: sessionState(state) ?? "stopped",
			...filePath === void 0 || line === void 0 ? {} : { position: {
				filePath: this.localPath(filePath),
				line,
				...column === void 0 ? {} : { column }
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
* @returns The value: its name (`''` when the text has none), its text, its type when one is given.
* @example
* presentedValue('count = 3 {int}')   // => { name: 'count', value: '3', type: 'int', hasChildren: false }
* presentedValue('"WELCOME10"')       // => { name: '', value: '"WELCOME10"', hasChildren: false }
*/
function presentedValue(presentation) {
	const firstLine = presentation.trim().split(/\r?\n/)[0] ?? "";
	const separator = firstLine.indexOf(" = ");
	const name = separator === -1 ? "" : firstLine.slice(0, separator);
	const shown = separator === -1 ? firstLine : firstLine.slice(separator + 3);
	const type = TYPE_SUFFIX.exec(shown);
	if (type === null) return {
		name,
		value: shown,
		hasChildren: false
	};
	const withoutType = shown.slice(0, type.index).trim();
	return {
		name,
		value: withoutType === "" ? `{${type[1]}}` : withoutType,
		type: type[1] ?? "",
		hasChildren: false
	};
}
/** One line of the value tree: its indent (nested lines have one), its `+` mark and the value's text. */
var TREE_LINE = /^(?<indent>[│\s]*)(?:[├└]─ ?)?(?<mark>\+ ?)?(?<presentation>.*)$/u;
/**
* Reads the top-level values of the tree `xdebug_get_frame_values` returns: one value per line,
* `├─ ` or `└─ ` before it, `+` before a value that has children, nested values indented under theirs.
*
* @param tree - The toolset's text.
* @returns The frame's own values in the tree's order; children are left out.
* @example
* parseValueTree('├─ count = 3 {int}\n└─ +cart = {Cart}\n   └─ items = 2')
* // => [{ name: 'count', value: '3', type: 'int', hasChildren: false },
* //     { name: 'cart', value: '{Cart}', type: 'Cart', hasChildren: true }]
*/
function parseValueTree(tree) {
	const values = [];
	for (const line of tree.split(/\r?\n/)) {
		const parts = TREE_LINE.exec(line)?.groups;
		if (parts === void 0 || parts["presentation"] === void 0 || parts["presentation"].trim() === "") continue;
		if (parts["indent"] !== "") continue;
		const value = presentedValue(parts["presentation"]);
		const previous = values.at(-1);
		if (value.name === "" && previous !== void 0) {
			previous.value = `${previous.value} ${value.value}`;
			continue;
		}
		values.push({
			...value,
			hasChildren: parts["mark"] !== void 0
		});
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
// src/utils/escapeHtml.ts
/**
* Escapes a text for HTML, in an attribute or between tags; the Pause page uses it for a title in
* an `alt` and for a frame's label (`<anonymous>` would otherwise be read as a tag).
*
* @param text - Any text.
* @returns The text with `&`, `<`, `>` and `"` as entities.
* @example
* escapeHtml('<anonymous> & "x"') // => '&lt;anonymous&gt; &amp; &quot;x&quot;'
*/
function escapeHtml(text) {
	return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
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
	return {
		code: lines.slice(firstLine - 1, lastLine).join("\n"),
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
* - The meaning, the paused position, the code around the line, a `values` fence on the line's row, the picture
* - Without values: no `values` fence. Without a picture: no image line
* - Without the file (or with a line it does not have): no code and no fence, the values as a list
* @example
* pageMarkdown({ meaning: 'カートを送る。', title: '1/3 送信', snapshot, source: fileText, picture: 'pause-20261209-231500-1.png' })
*/
function pageMarkdown(page) {
	const { snapshot } = page;
	const blocks = [page.meaning.trim(), `**止まった位置** ${inlineCode(`${snapshot.shownFile}:${snapshot.line}`)}（${escapeHtml(snapshot.label)}・${escapeHtml(snapshot.session)}）`];
	const around = page.source === null ? null : excerpt(page.source, snapshot.line);
	if (around === null) {
		if (snapshot.valueLines.length > 0) blocks.push(valueList(snapshot.valueLines));
	} else {
		const fence = fenceFor(around.code);
		blocks.push(`${fence}${languageOf(snapshot.file)}\n${around.code}\n${fence}`);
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
* @returns The meaning, then `**値**` and the values as a list of inline code; the meaning alone when there are none.
* @example
* noteMarkdown({ meaning: 'カートを送る。', valueLines: ['count = 3'] })
* // => 'カートを送る。\n\n**値**\n\n- `count = 3`\n'
*/
function noteMarkdown(note) {
	const blocks = [note.meaning.trim()];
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
	const longestRun = Math.max(0, ...(code.match(/`+/g) ?? []).map((run) => run.length));
	return "`".repeat(Math.max(3, longestRun + 1));
}
// src/state.ts
/**
* What `dw debug` keeps between two commands, under `$DW_HOME/debug` (folder 0700, files 0600):
* `browser.json` (the Debug browser), `sessions.json` (the Debug sessions, their own breakpoints and
* the Pause each is at), `counter.json` (how many Pauses so far) and `layout.json` (the frames of
* `dw debug layout`).
*
* Every file is read whole, checked, and replaced by a rename, so a command that stops halfway
* leaves the file as it was.
*/
var STATE_FILES = [
	"browser.json",
	"sessions.json",
	"counter.json",
	"layout.json"
];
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
	constructor(dir) {
		this.dir = dir;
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
		const app = readString(stored, "app");
		if (pid === void 0 || port === void 0 || profile === void 0 || url === void 0 || app === void 0) return null;
		return {
			pid,
			port,
			profile,
			url,
			app
		};
	}
	saveBrowser(browser) {
		this.write("browser.json", browser);
	}
	sessions() {
		const stored = this.read("sessions.json");
		const sessions = {};
		if (!isRecord(stored)) return sessions;
		for (const [name, entry] of Object.entries(stored)) {
			const session = isRecord(entry) ? sessionRecord(entry) : null;
			if (session !== null) sessions[name] = session;
		}
		return sessions;
	}
	/**
	* Changes one session's record, or drops it.
	*
	* @param name - The session's name.
	* @param change - Given the record as stored now (`undefined` for a new session), returns the one
	*   to store, or `null` to drop the session.
	* @example
	* state.updateSession('fe', (session) => (session === undefined ? null : { ...session, pause: null }))
	*/
	updateSession(name, change) {
		const sessions = this.sessions();
		const changed = change(sessions[name]);
		if (changed === null) delete sessions[name];
		else sessions[name] = changed;
		this.write("sessions.json", sessions);
	}
	/** Counts one more Pause and returns its number (1 for the first). */
	nextPauseNumber() {
		const stored = this.read("counter.json");
		const pauses = (isRecord(stored) ? readNumber(stored, "pauses") ?? 0 : 0) + 1;
		this.write("counter.json", { pauses });
		return pauses;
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
	/** Removes the four state files. The Chrome profile stays unless `forgetBrowser` is set. */
	clear(forgetBrowser) {
		for (const file of STATE_FILES) fs.rmSync(path.join(this.dir, file), { force: true });
		if (forgetBrowser) fs.rmSync(this.profileDir, {
			recursive: true,
			force: true
		});
	}
	read(file) {
		try {
			return JSON.parse(fs.readFileSync(path.join(this.dir, file), "utf8"));
		} catch {
			return null;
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
};
/** A session as `sessions.json` holds it, or `null` for an entry that is not one. */
function sessionRecord(entry) {
	const ide = readString(entry, "ide");
	const project = readString(entry, "project");
	const endpoint = readString(entry, "endpoint");
	const sessionId = readString(entry, "sessionId");
	const config = readString(entry, "config");
	if (ide === void 0 || !isIdeName(ide)) return null;
	if (project === void 0 || endpoint === void 0 || sessionId === void 0 || config === void 0) return null;
	const pause = entry["pause"];
	return {
		ide,
		backend: IDE_BACKENDS[ide],
		project,
		endpoint,
		sessionId,
		config,
		wroteConfig: readString(entry, "wroteConfig") ?? null,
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
/** A name that says its value is a secret. */
var SECRET_NAME = /token|secret|passw|authorization|cookie|api[_-]?key|session/i;
/**
* Picks the values a Pause shows; `dw debug show` calls it once per Pause.
*
* @param requested - The `--values` entries, in the order given: a top-level name, a dotted path below
*   one, or (with any character outside `[A-Za-z0-9_$.]`) an expression.
* @param pausedLine - The text of the paused line, or `null` when the local file could not be read.
* @param readers - How the frame's values are read.
* @returns
* - First each requested entry, then the top-level values the paused line names as a whole word
* - With neither: the first top-level values
* - Six at most; an entry the debugger could not read is kept and says so
* @example
* await chooseValues(['cart.items'], 'const total = sum(cart, coupon)', readers)
* // => [{ name: 'cart.items', value: 'Array(3)' }, { name: 'total', … }, { name: 'cart', … }, { name: 'coupon', … }]
*/
async function chooseValues(requested, pausedLine, readers) {
	const chosen = [];
	for (const entry of requested.slice(0, 6)) chosen.push(await readRequested(entry, readers));
	const named = pausedLine === null ? [] : readers.topLevel.filter((value) => standsAsWord(value.name, pausedLine));
	const fallback = chosen.length === 0 && named.length === 0 ? readers.topLevel : named;
	for (const value of fallback) {
		if (chosen.length >= 6) break;
		if (!chosen.some((earlier) => earlier.name === value.name)) chosen.push({
			name: value.name,
			value: value.value
		});
	}
	return chosen;
}
/** One `--values` entry read the way its spelling asks for; a read that fails is shown as not readable. */
async function readRequested(entry, readers) {
	try {
		if (!NAME_OR_PATH.test(entry)) return {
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
* Writes one value as a Note and a page show it; `dw debug show` calls it on each chosen value.
*
* @param chosen - The value's name and text.
* @returns `name = value` on one line: white space collapsed, the value of a secret-named name and
*   every secret-shaped text replaced with `•••`, cut to 80 characters (79 and `…`).
* @example
* valueLine({ name: 'count', value: '3' })          // => 'count = 3'
* valueLine({ name: 'apiKey', value: '"ghp_…"' })   // => 'apiKey = •••'
*/
function valueLine(chosen) {
	const shownValue = SECRET_NAME.test(chosen.name) ? SECRET_MASK : chosen.value;
	const line = maskSecrets(`${chosen.name} = ${shownValue}`.replace(/\s+/g, " ").trim());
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
function requireSession(context, name) {
	const session = name === void 0 ? void 0 : context.state.sessions()[name];
	if (name === void 0 || session === void 0) throw new DebugError("DEBUG_STATE", `no session named "${name ?? ""}": dw debug status lists them, dw debug attach starts one`);
	return {
		name,
		session
	};
}
/** The backend of a session's IDE, connected and checked. */
async function connectedBackend(target, env) {
	const backend = IDE_BACKENDS[target.ide] === "jetbrains" ? new JetBrainsBackend({
		...target,
		headers: mcpHeaders(env)
	}) : new BridgeBackend(target);
	await backend.connect();
	return backend;
}
function endpointOf(ide, env) {
	return ide === "phpstorm" || ide === "webstorm" ? findJetbrainsEndpoint(ide, env) : Promise.resolve(bridgeEndpoint(env));
}
/** A file as the commands print it: relative to the project where it lies inside it. */
function shownFile(project, file) {
	const relative = path.relative(project, file);
	return relative === "" || relative.startsWith("..") || path.isAbsolute(relative) ? file : relative;
}
/** Whether two paths name one file, links followed (`/tmp/a.ts` and `/private/tmp/a.ts`). */
function isSameFile(left, right) {
	if (path.resolve(left) === path.resolve(right)) return true;
	try {
		return fs.realpathSync(left) === fs.realpathSync(right);
	} catch {
		return false;
	}
}
function isSamePlace(left, right) {
	return left.line === right.line && isSameFile(left.filePath, right.filePath);
}
function nowSeconds() {
	return Math.floor(Date.now() / 1e3);
}
function isProcessAlive(pid) {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return error instanceof Error && "code" in error && error.code === "EPERM";
	}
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
	const recorded = runningBrowser(context);
	if (recorded !== null && await browserSocket(recorded.port) !== null) {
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
		app: { type: "string" }
	});
	context.state.saveBrowser({
		pid: numberOption("browser", values, "pid", {
			least: 1,
			most: Number.MAX_SAFE_INTEGER
		}),
		port: numberOption("browser", values, "port", {
			least: 1,
			most: 65535
		}),
		profile: context.state.profileDir,
		url: requiredOption("browser", values, "url"),
		app: requiredOption("browser", values, "app")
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
async function cookie(context, args) {
	const { values, positionals } = parsed("cookie", args, { url: { type: "string" } });
	const pair = positionals[0] ?? "";
	const separator = pair.indexOf("=");
	if (separator < 1) throw new UsageError("usage: dw debug cookie <name>=<value> --url <url>");
	const url = requiredOption("cookie", values, "url");
	const browser = runningBrowser(context);
	if (browser === null) throw new DebugError("DEBUG_BROWSER", "no Debug browser runs: dw debug browser <url> first");
	const name = pair.slice(0, separator);
	await setCookie(browser.port, {
		name,
		value: pair.slice(separator + 1),
		url
	});
	context.print(`debug cookie: ${name} set for ${url}`);
	return EXIT_DONE;
}
async function layout(context, args) {
	const { values } = parsed("layout", args, {
		width: { type: "string" },
		height: { type: "string" },
		top: { type: "string" },
		dock: { type: "string" },
		browser: { type: "string" },
		note: { type: "string" }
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
	context.state.saveLayout(frames);
	const [, , browserWidth, browserHeight] = frames.browser;
	const [, , ideWidth, ideHeight] = frames.ide;
	context.print(JSON.stringify({
		...frames,
		line: `debug layout: browser ${browserWidth}x${browserHeight} | note under it | ide ${ideWidth}x${ideHeight}`
	}));
	return EXIT_DONE;
}
async function attach(context, args) {
	const usage = "usage: dw debug attach <name> --ide phpstorm|webstorm|cursor|code --project <dir> --config <name>|@chrome [--hold-limit SECONDS]";
	const { values, positionals } = parsed("attach", args, {
		ide: { type: "string" },
		project: { type: "string" },
		config: { type: "string" },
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
	const sessions = context.state.sessions();
	if (sessions[name] !== void 0) throw new DebugError("DEBUG_STATE", `a session named "${name}" exists: dw debug end ${name} first`);
	if (IDE_BACKENDS[ide] === "vscode-bridge") refuseSecondBridgeSession(sessions);
	const browser = config === "@chrome" ? runningBrowser(context) : null;
	if (config === "@chrome" && browser === null) throw new DebugError("DEBUG_BROWSER", "no Debug browser runs: dw debug browser <url> first");
	const target = {
		ide,
		project,
		endpoint: await endpointOf(ide, context.env)
	};
	const backend = await connectedBackend(target, context.env);
	if (IDE_BACKENDS[ide] === "jetbrains") context.warn("debug attach: the IDE may ask in a dialog (\"Confirm Command Execution\") to allow this run configuration: press Allow there (brave mode in Settings | Tools | MCP Server stops the question)");
	const started = browser === null ? {
		...await backend.start(config),
		config,
		wroteConfig: null
	} : await backend.startChromeAttach(browser, project);
	if (started.state === "failed_to_start") {
		if (started.wroteConfig !== null) fs.rmSync(started.wroteConfig, { force: true });
		const output = (started.output ?? "").trim().split(/\r?\n/).slice(0, 20).join("\n");
		throw new DebugError("DEBUG_CONFIG", `"${started.config}" failed to start${output === "" ? "" : `:\n${maskSecrets(output)}`}`);
	}
	context.state.updateSession(name, () => ({
		...target,
		backend: IDE_BACKENDS[ide],
		sessionId: started.sessionId,
		config: started.config,
		wroteConfig: started.wroteConfig,
		holdLimit,
		breakpoints: [],
		pause: null
	}));
	context.print(`debug attach: ${name} ${started.state} (${ide}, ${started.config})`);
	return EXIT_DONE;
}
/** `<file>:<line>` as a place in the session's project, checked against the local file. */
function pointOf(session, typed) {
	const lineStart = typed.lastIndexOf(":");
	const lineText = typed.slice(lineStart + 1);
	if (lineStart < 1 || !/^[1-9]\d*$/.test(lineText)) throw new UsageError(`debug break: "${typed}" is no <file>:<line> (lines count from 1)`);
	const filePath = path.resolve(session.project, typed.slice(0, lineStart));
	const line = Number(lineText);
	const shown = `${shownFile(session.project, filePath)}:${line}`;
	let source;
	try {
		source = fs.readFileSync(filePath, "utf8");
	} catch {
		throw new DebugError("DEBUG_BREAKPOINT", `${shown}: no such file (a path is relative to ${session.project})`);
	}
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
		await (await connectedBackend(session, context.env)).removeBreakpoints(session.breakpoints.map((breakpoint) => breakpoint.id));
		context.state.updateSession(name, (stored) => stored === void 0 ? null : {
			...stored,
			breakpoints: []
		});
		context.print(`break: ${session.breakpoints.length} removed`);
		return EXIT_DONE;
	}
	if (positionals.length < 2) throw new UsageError("usage: dw debug break <name> <file>:<line> [<file>:<line>...] | dw debug break <name> --clear");
	const points = positionals.slice(1).map((typed) => pointOf(session, typed));
	const backend = await connectedBackend(session, context.env);
	const inIde = await backend.listBreakpoints();
	const isOwn = (point) => session.breakpoints.some((own) => isSamePlace({
		filePath: own.file,
		line: own.line
	}, point.position));
	const isUsers = (point) => !isOwn(point) && inIde.some((existing) => isSamePlace(existing.position, point.position));
	const toSend = points.filter((point) => !isOwn(point) && !isUsers(point));
	const set = await backend.setBreakpoints(toSend.map((point) => point.position));
	const refused = toSend.filter((point) => !set.some((breakpoint) => isSamePlace(breakpoint.position, point.position)));
	if (refused.length > 0) {
		await backend.removeBreakpoints(set.map((breakpoint) => breakpoint.id)).catch(() => void 0);
		throw new DebugError("DEBUG_BREAKPOINT", `the IDE set no breakpoint at ${refused.map((point) => point.shown).join(", ")} (is code on that line?): no breakpoint of this call was kept`);
	}
	context.state.updateSession(name, (stored) => stored === void 0 ? null : {
		...stored,
		breakpoints: [...stored.breakpoints, ...set.map(({ id, position }) => ({
			id,
			file: position.filePath,
			line: position.line
		}))]
	});
	for (const point of points) context.print(isUsers(point) ? `break: ${point.shown} exists (kept, not dw's)` : `break: ${point.shown} set`);
	return EXIT_DONE;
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
	const pause = {
		n: session.pause?.n ?? context.state.nextPauseNumber(),
		since: session.pause?.since ?? nowSeconds(),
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
	const named = positionals.length > 0;
	const targets = named ? positionals.map((name) => requireSession(context, name)) : Object.entries(context.state.sessions()).map(([name, session]) => ({
		name,
		session
	}));
	if (targets.length === 0) throw new DebugError("DEBUG_STATE", "no sessions: dw debug attach <name> … starts one");
	const watched = [];
	for (const { name, session } of targets) {
		const backend = await connectedBackend(session, context.env);
		watched.push({
			name,
			session,
			backend,
			status: await backend.status(session.sessionId)
		});
	}
	const pausedNow = watched.find((session) => session.status.state === "paused");
	if (pausedNow !== void 0) return reportPause(context, pausedNow);
	const running = watched.filter((session) => session.status.state === "running");
	const ended = watched.filter((session) => session.status.state !== "running");
	if (ended[0] !== void 0 && (named || running.length === 0)) {
		context.print(`stopped ${ended[0].name}`);
		return EXIT_FAILED;
	}
	const first = await firstToPauseOrEnd(running, timeoutMs);
	if (first === null) {
		context.print(`running ${running.map((session) => session.name).join(" ")}`);
		return EXIT_NOT_YET;
	}
	if (first.status.state === "paused") return reportPause(context, first);
	context.print(`stopped ${first.name}`);
	return EXIT_FAILED;
}
/** Waits on every session at the same time: the first to pause or end wins; `null` when none did in time. */
function firstToPauseOrEnd(running, timeoutMs) {
	return new Promise((resolve, reject) => {
		let stillRunning = running.length;
		for (const session of running) session.backend.waitForPause(session.session.sessionId, timeoutMs).then((status) => {
			if (status.state !== "running") resolve({
				...session,
				status
			});
			else if (--stillRunning === 0) resolve(null);
		}, reject);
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
	if (status.state !== "paused") throw new DebugError("DEBUG_STATE", `${name} is ${status.state}, not paused: dw debug wait ${name} first`);
	const { pause, top } = await recordPause(context, name, session, backend, status);
	const source = sourceOf(pause.file);
	const chosen = await chooseValues((textOption(values, "values") ?? "").split(",").map((entry) => entry.trim()).filter((entry) => entry !== ""), source?.split(/\r?\n/)[pause.line - 1] ?? null, {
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
		holdLimit: session.holdLimit,
		holdLeft: session.holdLimit === null ? null : session.holdLimit - (nowSeconds() - pause.since)
	};
	fs.writeFileSync(path.join(scratch, "pause.json"), JSON.stringify(shown));
	context.print(JSON.stringify(shown));
	return EXIT_DONE;
}
/** A source file's text, or `null` when it cannot be read here (a file of the server's, a built chunk). */
function sourceOf(file) {
	try {
		return fs.readFileSync(file, "utf8");
	} catch {
		return null;
	}
}
/** The Pause `show` left in the scratch folder. */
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
		valueLines: Array.isArray(valueLines) ? valueLines.filter((entry) => typeof entry === "string") : []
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
	const snapshot = shownPause(scratch);
	const meaning = fs.readFileSync(meaningFile, "utf8");
	const page = path.join(scratch, "page.md");
	const note = path.join(scratch, "note.md");
	fs.writeFileSync(page, pageMarkdown({
		meaning,
		title: requiredOption("show", values, "title"),
		snapshot,
		source: sourceOf(snapshot.file),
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
	if (status.state !== "paused") throw new DebugError("DEBUG_STATE", `${name} is ${status.state}, not paused: there is nothing to resume`);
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
	const sessions = Object.entries(context.state.sessions());
	if (sessions.length === 0) {
		context.print("debug: no sessions");
		return EXIT_DONE;
	}
	for (const [name, session] of sessions) {
		let state = "unreachable";
		let position;
		try {
			const current = await (await connectedBackend(session, context.env)).status(session.sessionId);
			state = current.state;
			position = current.position;
		} catch {}
		const place = position === void 0 ? "" : ` ${shownFile(session.project, position.filePath)}:${position.line}`;
		context.print(`${name} ${state}${place} ${session.ide} "${session.config}" breakpoints ${session.breakpoints.length}`);
	}
	return EXIT_DONE;
}
async function end(context, args) {
	const { values, positionals } = parsed("end", args, { "forget-browser": { type: "boolean" } });
	const endsAll = positionals[0] === void 0;
	const targets = endsAll ? Object.entries(context.state.sessions()).map(([name, session]) => ({
		name,
		session
	})) : [requireSession(context, positionals[0])];
	const failures = [];
	for (const { name, session } of targets) {
		const noteFailure = (error) => {
			failures.push(error instanceof DebugError ? `${error.code} ${name}: ${error.message}` : `DEBUG_IDE ${name}: ${String(error)}`);
			return null;
		};
		const backend = await connectedBackend(session, context.env).catch(noteFailure);
		if (backend !== null) {
			await backend.removeBreakpoints(session.breakpoints.map((breakpoint) => breakpoint.id)).catch(noteFailure);
			await backend.stop(session.sessionId).catch(noteFailure);
		}
		if (session.wroteConfig !== null) fs.rmSync(session.wroteConfig, { force: true });
		context.state.updateSession(name, () => null);
		context.print(`debug end: ${name} ended`);
	}
	if (endsAll) {
		context.state.clear(values["forget-browser"] === true);
		if (targets.length === 0) context.print("debug end: no sessions");
	}
	for (const failure of failures) context.warn(`dw: ${failure}`);
	return failures.length === 0 ? EXIT_DONE : EXIT_FAILED;
}
async function doctor(context, args) {
	parsed("doctor", args, {});
	const endpoint = await findJetbrainsEndpoint("phpstorm", context.env);
	try {
		const client = new McpClient({
			url: endpoint,
			headers: mcpHeaders(context.env),
			callTimeoutMs: DOCTOR_TIMEOUT_MS
		});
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
		const health = await (await fetch(`${bridge}/health`, { signal: AbortSignal.timeout(DOCTOR_TIMEOUT_MS) })).json();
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
	const endpoint = await findJetbrainsEndpoint(ide, context.env);
	const client = new McpClient({
		url: endpoint,
		headers: mcpHeaders(context.env)
	});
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
	"browser-wait": browserWait,
	"browser-record": browserRecord,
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
		if (context.state.dir === "") throw new UsageError("debug: DW_DEBUG_STATE_DIR is not set (run this through scripts/dw)");
		return await command(context, args);
	} catch (error) {
		if (error instanceof DebugError) context.warn(`dw: ${error.code} ${error.message}`);
		else context.warn(`dw: ${error instanceof Error ? error.message : String(error)}`);
		return EXIT_FAILED;
	}
}
var exitStatus = await main();
process.stdout.write("", () => process.stderr.write("", () => process.exit(exitStatus)));
