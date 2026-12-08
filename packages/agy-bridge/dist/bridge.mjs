import fs from "node:fs";
import os from "node:os";
import path from "node:path";
// src/fs.ts
/**
* Shared state-folder paths and atomic file helpers for the Antigravity bridge.
*
* Why it exists: StatusHUD polls the state folder every 30–400 ms, so every write from the bridge
* uses temp-file + atomic rename to guarantee the HUD never reads a half-written JSON document.
*/
/** A HUD heartbeat older than this means the HUD is gone and its typing flag is stale. */
var HUD_STALE_MS = 8e3;
/**
* Resolve every file path shared between the Antigravity bridge, `scripts/dw`, and `StatusHUD`.
*
* @param customHome - Optional state directory override (defaults to `$DW_HOME` or `~/.local/state/desktop-walkthrough`).
* @returns Absolute paths for the state and bridge files.
*/
function resolvePaths(customHome) {
	let home;
	if (customHome && customHome.trim() !== "") home = customHome;
	else if (process.env.DW_HOME && process.env.DW_HOME.trim() !== "") home = process.env.DW_HOME;
	else home = path.join(os.homedir(), ".local", "state", "desktop-walkthrough");
	const bridge = path.join(home, "bridge");
	return {
		home,
		bridge,
		feed: path.join(bridge, "feed.jsonl"),
		state: path.join(bridge, "state.json"),
		inbox: path.join(bridge, "inbox.jsonl"),
		inboxOffset: path.join(bridge, "inbox.offset"),
		control: path.join(bridge, "control.jsonl"),
		controlOffset: path.join(bridge, "control.offset"),
		stop: path.join(bridge, "stop"),
		owner: path.join(bridge, "owner"),
		harness: path.join(bridge, "harness"),
		watchGen: path.join(bridge, "watch.gen"),
		log: path.join(bridge, "mod.log"),
		errors: path.join(bridge, "errors.txt"),
		status: path.join(home, "status.txt"),
		ask: path.join(home, "ask.json"),
		typing: path.join(home, "typing"),
		alive: path.join(home, "hud.alive"),
		toolClass: path.join(bridge, "tool-class"),
		toolAt: path.join(bridge, "tool-at"),
		ack: path.join(bridge, "ack"),
		mirrorTranscript: path.join(bridge, "mirror-transcript.json"),
		mirrorLive: path.join(bridge, "mirror-live.json"),
		lock: path.join(bridge, "bridge.lock")
	};
}
/**
* Atomically replace `targetPath` with `content` via a sibling temp file and rename.
*
* @param targetPath - Destination file path.
* @param content - UTF-8 text to write.
* @param mode - Optional file permissions (default `0o600` for bridge files).
*/
function atomicWrite(targetPath, content, mode = 384) {
	const dir = path.dirname(targetPath);
	fs.mkdirSync(dir, { recursive: true });
	const tmp = `${targetPath}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 8)}`;
	fs.writeFileSync(tmp, content, {
		encoding: "utf8",
		mode
	});
	fs.renameSync(tmp, targetPath);
}
/** Read trimmed UTF-8 text from `filePath`, or empty string when missing/unreadable. */
function readTrimmed(filePath) {
	try {
		return fs.readFileSync(filePath, "utf8").trim();
	} catch {
		return "";
	}
}
/** Parse a JSON file, returning `undefined` if missing or malformed. */
function readJson(filePath) {
	try {
		return JSON.parse(fs.readFileSync(filePath, "utf8"));
	} catch {
		return;
	}
}
/** True while a HUD is alive: it rewrites `hud.alive` every second. */
function isHudAlive(p, now = Date.now()) {
	try {
		return now - fs.statSync(p.alive).mtimeMs < HUD_STALE_MS;
	} catch {
		return false;
	}
}
/** True when `bridge/stop` is explicitly `"on"`. */
function isStopOn(p) {
	return readTrimmed(p.stop) === "on";
}
/** True while a live HUD holds the `typing` flag (user typing in the Mirror input box). */
function shouldWait(p, now = Date.now()) {
	if (!fs.existsSync(p.typing)) return false;
	return isHudAlive(p, now);
}
/** True when `conversationId` is the registered owner and the active harness is `antigravity`. */
function isAntigravityOwner(p, conversationId) {
	if (!conversationId) return false;
	const owner = readTrimmed(p.owner);
	if (owner === "" || owner !== conversationId) return false;
	return readTrimmed(p.harness) === "antigravity";
}
/** Read current `bridge/state.json` if present and valid. */
function readBridgeState(p) {
	return readJson(p.state);
}
/** Write `bridge/state.json` atomically. */
function writeBridgeState(p, state) {
	atomicWrite(p.state, JSON.stringify(state));
}
/** Record an acknowledgement in `bridge/ack` so `Pending.swift` can advance delivery progress. */
function writeAck(p, kind, offset, now = Date.now()) {
	const payload = offset === void 0 ? {
		kind,
		at: now
	} : {
		kind,
		at: now,
		offset
	};
	atomicWrite(p.ack, JSON.stringify(payload));
}
/** Append one session-load line to `bridge/mod.log` (keeping the newest 50 lines). */
function appendModLog(p, conversationId, now = /* @__PURE__ */ new Date()) {
	let lines = [];
	try {
		lines = fs.readFileSync(p.log, "utf8").split("\n").filter((line) => line !== "");
	} catch {
		lines = [];
	}
	lines.push(`${now.toISOString()} ${conversationId}`);
	atomicWrite(p.log, `${lines.slice(-50).join("\n")}\n`);
}
/** Record an unexpected bridge error without throwing and disrupting the agent loop. */
function logBridgeError(p, context, error) {
	try {
		fs.mkdirSync(p.bridge, { recursive: true });
		fs.appendFileSync(p.errors, `${(/* @__PURE__ */ new Date()).toISOString()} [agy-bridge] ${context}: ${String(error)}\n`);
	} catch {}
}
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
// src/classify.ts
/**
* Antigravity tool classification and status-bar formatting, mirroring `hooks/register.ts`.
*
* Why it exists: the HUD decides whether the bar shows `<Agent> using Mac`, `スキル更新中`,
* `待機中`, or `その他作業中`, and whether an un-narrated tool replaces the status line.
*/
/** Shell commands that drive the GUI: these wait while the person is typing in the HUD. */
var GUI_COMMAND = /agent-desktop|desktop-walkthrough|(^|[\s;&|(])dw\s/;
/** Files belonging to this skill's own source or private notes. */
var SKILL_FILE = /(skills|plugins|repository)\/desktop-walkthrough\/|\.config\/desktop-walkthrough\/notes\.md/;
/** Shell commands that edit, build, or test this skill rather than running a walkthrough with it. */
var SKILL_COMMAND = /desktop-walkthrough\/(hud|hooks|packages|explainer|references|\.claude-plugin|\.antigravity-plugin|hooks\.json|SKILL\.md|README\.md|scripts\/(check|agy-hook|hud-unit|hud-acting-check|hud-preview-check|dw-check|handout-check))|cd\s+\S*(skills|plugins|repository)\/desktop-walkthrough(?![\w/.-])|\bStatusHUD\b|\bDW_HOME=/;
/** Shell commands that block until the user answers a HUD prompt card. */
var WAIT_COMMAND = /(^|[\s;&|(/])dw["']?\s+(wait-user|ask)\b|\$\{?DW\}?["']?\s+(wait-user|ask)\b/;
/** Antigravity tools that exist solely to wait for the user or a timer. */
var WAITING_TOOLS = /* @__PURE__ */ new Set(["ask_question", "schedule"]);
/** Antigravity tools that only read or update internal chat UI state: never overwrite the bar narration. */
var QUIET_TOOLS = /* @__PURE__ */ new Set([
	"read_file",
	"update_focus",
	"update_steps",
	"list_resources",
	"read_resource",
	"list_plugin_accounts"
]);
/**
* Extract the shell command line from an Antigravity `run_command` tool call.
*
* @param tool - Tool name from `PreToolUse`.
* @param args - Tool arguments object.
* @returns The command string, or empty string for non-shell tools.
*/
function commandOfTool(tool, args) {
	if (tool !== "run_command") return "";
	return typeof args.CommandLine === "string" ? args.CommandLine : "";
}
/**
* True when a tool call drives the Mac GUI through `dw` or `agent-desktop`.
*
* @param tool - Tool name from `PreToolUse`.
* @param args - Tool arguments object.
* @returns Whether `PreToolUse` should hold the call while the user types in the HUD.
*/
function isGuiToolCall(tool, args) {
	const command = commandOfTool(tool, args);
	return command !== "" && GUI_COMMAND.test(command);
}
/**
* Whether an Antigravity tool call may replace `status.txt` on the bar with its own description.
*
* Mirrors `showsToolOnBar` in `hooks/register.ts`.
*
* @param tool - Tool name from `PreToolUse`.
* @param isGuiCommand - True for `dw` / `agent-desktop` calls, which narrate via `dw say`.
* @param questionPending - True while `ask.json` is open: the question's status line stays.
* @returns False when the existing status line should remain untouched.
*/
function showsToolOnBar(tool, isGuiCommand, questionPending) {
	return !isGuiCommand && !questionPending && !QUIET_TOOLS.has(tool);
}
/**
* Classify an Antigravity tool call so the HUD shows `スキル更新中`, `待機中`, or `その他作業中`.
*
* @param tool - Tool name from `PreToolUse`.
* @param args - Tool arguments object (`CommandLine`, `Path`, `WaitMsBeforeAsync`, ...).
* @returns The tool class, or `undefined` for quiet read/bookkeeping calls outside the skill.
*/
function classifyAntigravityTool(tool, args) {
	const text = (key) => typeof args[key] === "string" ? args[key] : "";
	if (WAITING_TOOLS.has(tool)) return "waiting";
	if (tool === "run_command") {
		const command = text("CommandLine");
		const waitMs = typeof args.WaitMsBeforeAsync === "number" ? args.WaitMsBeforeAsync : 5e3;
		if (!(args.IsDaemon === true || waitMs <= 1e3) && WAIT_COMMAND.test(command)) return "waiting";
		return SKILL_COMMAND.test(command) ? "skill" : "other";
	}
	const target = text("Path") || text("Cwd") || text("ScriptPath");
	if (target !== "" && SKILL_FILE.test(target)) return "skill";
	return QUIET_TOOLS.has(tool) ? void 0 : "other";
}
/**
* Produce a concise, readable status line describing an un-narrated Antigravity tool call.
*
* @param tool - Tool name from `PreToolUse`.
* @param args - Tool arguments object.
* @returns Multi-line or single-line description (caller masks secrets before writing `status.txt`).
*/
function describeAntigravityTool(tool, args) {
	const pick = (key) => typeof args[key] === "string" ? args[key] : void 0;
	if (tool === "run_command") {
		const summary = pick("toolSummary");
		const command = pick("CommandLine") ?? "";
		return `run_command${summary ? `: ${summary}` : ""}\n$ ${command}`;
	}
	const detail = pick("Path") ?? pick("query") ?? pick("Role") ?? pick("Description") ?? pick("ToolName") ?? pick("Uri") ?? "";
	return `${tool}${detail ? `: ${detail}` : ""}`;
}
// src/cursor.ts
/**
* Raw-byte cursor for HUD -> bridge JSONL files (`inbox.jsonl` and `control.jsonl`).
*
* Why it exists: HUD appends UTF-8 JSON lines while hooks and `dw watch-inbox` consume them under
* the shared kernel flock (`bridge/bridge.lock`). Reading raw bytes up to the last complete `\n`
* guarantees multi-byte UTF-8 characters never skew offsets and a partially written trailing record
* is left untouched until its newline arrives.
*/
/**
* Read unread complete JSON lines from `filePath` starting at the byte offset in `offsetPath`.
*
* Does NOT commit `nextOffset` — callers call {@link commitOffset} only after handling/flushing
* output, so a broken pipe or crash before delivery never silently drops a message.
*
* @param filePath - JSONL file written by the HUD (`inbox.jsonl` or `control.jsonl`).
* @param offsetPath - Persisted raw-byte cursor file (`inbox.offset` or `control.offset`).
* @returns Parsed records and the new raw-byte offset to commit.
*/
function peekUnreadJsonl(filePath, offsetPath) {
	let stat;
	try {
		stat = fs.statSync(filePath);
	} catch {
		return {
			records: [],
			nextOffset: 0,
			initializedToEnd: false
		};
	}
	const rawOffset = readTrimmed(offsetPath);
	const parsed = rawOffset === "" ? NaN : Number.parseInt(rawOffset, 10);
	if (!Number.isFinite(parsed) || parsed < 0 || stat.size < parsed) return {
		records: [],
		nextOffset: stat.size,
		initializedToEnd: true
	};
	if (stat.size === parsed) return {
		records: [],
		nextOffset: parsed,
		initializedToEnd: false
	};
	const length = stat.size - parsed;
	const buf = Buffer.allocUnsafe(length);
	const fd = fs.openSync(filePath, "r");
	let bytesRead = 0;
	try {
		while (bytesRead < length) {
			const n = fs.readSync(fd, buf, bytesRead, length - bytesRead, parsed + bytesRead);
			if (n <= 0) break;
			bytesRead += n;
		}
	} finally {
		fs.closeSync(fd);
	}
	const slice = buf.subarray(0, bytesRead);
	const lastNewline = slice.lastIndexOf(10);
	if (lastNewline === -1) return {
		records: [],
		nextOffset: parsed,
		initializedToEnd: false
	};
	const completeBytes = slice.subarray(0, lastNewline + 1);
	const nextOffset = parsed + completeBytes.length;
	const records = [];
	for (const line of completeBytes.toString("utf8").split("\n")) {
		const trimmed = line.trim();
		if (trimmed === "") continue;
		try {
			const item = JSON.parse(trimmed);
			if (typeof item === "object" && item !== null && !Array.isArray(item)) records.push(item);
		} catch {}
	}
	return {
		records,
		nextOffset,
		initializedToEnd: false
	};
}
/**
* Persist the raw-byte offset atomically after records have been delivered or initialized.
*
* @param offsetPath - Persisted offset file path.
* @param offset - Non-negative byte offset.
*/
function commitOffset(offsetPath, offset) {
	atomicWrite(offsetPath, `${Math.max(0, Math.floor(offset))}\n`);
}
/** Long tool input/output clipping limits (matches `hooks/mirror.ts`). */
var HEAD_LINES = 40;
var HEAD_CHARS = 6e3;
/** Maximum prompt/reply text length (matches `hooks/mirror.ts`). */
var TEXT_CHARS = 6e4;
/** Maximum array items retained in clipped tool values (matches `hooks/mirror.ts`). */
var LIST_ITEMS = 200;
/**
* Cut a long text down to its head while preserving whole-text counts and masking secrets.
*
* Mirrors `clipText` in `hooks/mirror.ts`.
*
* @param text - Raw string from a tool input or output.
* @param maxLines - Maximum lines to retain.
* @param maxChars - Maximum characters to retain.
* @returns Masked string when short, otherwise a {@link Text} clipped descriptor.
*/
function clipText(text, maxLines = HEAD_LINES, maxChars = HEAD_CHARS) {
	let lines = 1;
	let cut = -1;
	for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", at + 1)) {
		if (lines === maxLines && cut === -1) cut = at;
		lines += 1;
	}
	if (cut === -1 && text.length <= maxChars) return maskSecrets(text);
	const end = Math.min(cut === -1 ? text.length : cut, maxChars);
	return {
		head: maskSecrets(text.slice(0, end + 256)).slice(0, end),
		lines,
		chars: text.length
	};
}
/**
* Recursively clip and mask an arbitrary tool argument or output value for the Mirror.
*
* @param value - Unstructured value from transcript JSON.
* @param depth - Current recursion depth guard.
* @returns Safe, bounded, secret-masked value.
*/
function clipValue(value, depth = 0) {
	if (typeof value === "string") return clipText(value);
	if (value === null || typeof value !== "object") return value;
	if (depth >= 8) return void 0;
	if (Array.isArray(value)) {
		const kept = value.slice(0, LIST_ITEMS).map((item) => clipValue(item, depth + 1));
		if (value.length > LIST_ITEMS) kept.push({ __dwMore: value.length - LIST_ITEMS });
		return kept;
	}
	return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clipValue(item, depth + 1)]));
}
/** Mask and bound a prompt or reply text block. */
function rowText(text) {
	const masked = maskSecrets(text);
	return masked.length > TEXT_CHARS ? `${masked.slice(0, TEXT_CHARS)}…` : masked;
}
/**
* Unwrap Antigravity's JSON-stringified tool argument fields (e.g., `"\"echo hi\""` -> `"echo hi"`,
* `"5000"` -> `5000`) so Mirror tool renderers receive natural values.
*/
function unwrapToolArgs(args) {
	if (!args || typeof args !== "object") return {};
	const out = {};
	for (const [key, value] of Object.entries(args)) {
		if (typeof value === "string") {
			const trimmed = value.trim();
			if (trimmed.startsWith("\"") && trimmed.endsWith("\"") || trimmed.startsWith("{") && trimmed.endsWith("}") || trimmed.startsWith("[") && trimmed.endsWith("]") || trimmed === "true" || trimmed === "false" || /^-?\d+(?:\.\d+)?$/.test(trimmed)) try {
				out[key] = JSON.parse(trimmed);
				continue;
			} catch {}
		}
		out[key] = value;
	}
	return out;
}
/**
* Extract the human-written prompt from Antigravity's `USER_INPUT` content wrapper.
*
* @param content - Raw `content` field of a `USER_INPUT` step.
* @returns Cleaned prompt text and prompt origin (`composer` or `task-notification`).
*/
function extractUserRequest(content) {
	const trimmed = content.trim();
	if (trimmed === "") return void 0;
	const userMatch = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/.exec(trimmed);
	if (userMatch?.[1] !== void 0) {
		const body = userMatch[1].trim();
		return body === "" ? void 0 : {
			text: body,
			origin: "composer"
		};
	}
	const sysMatch = /<SYSTEM_MESSAGE>\s*([\s\S]*?)\s*<\/SYSTEM_MESSAGE>/.exec(trimmed);
	if (sysMatch?.[1] !== void 0) {
		const firstLine = sysMatch[1].trim().split("\n")[0] ?? "";
		return firstLine === "" ? void 0 : {
			text: firstLine,
			origin: "task-notification"
		};
	}
	const stripped = trimmed.replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, "").replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/g, "").trim();
	return stripped === "" ? void 0 : {
		text: stripped,
		origin: "composer"
	};
}
/** Parse valid JSONL steps from a transcript file, ignoring an incomplete or malformed trailing line. */
function parseTranscriptLines(raw) {
	const steps = [];
	for (const line of raw.split("\n")) {
		const trimmed = line.trim();
		if (trimmed === "") continue;
		try {
			const parsed = JSON.parse(trimmed);
			if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) steps.push(parsed);
		} catch {}
	}
	return steps;
}
/** Detect whether a `GENERIC` tool result represents an error. */
function isToolOutputError(content) {
	return /Encountered error in tool execution/.test(content) || /Command exited with code [1-9]\d*/.test(content);
}
/** Summarize a tool call for the plain `feed.jsonl` fallback view. */
function formatFeedTool(tool, args) {
	const pick = (key) => typeof args[key] === "string" ? args[key] : void 0;
	if (tool === "run_command") {
		const summary = pick("toolSummary");
		const cmd = pick("CommandLine") ?? "";
		return `run_command${summary ? `: ${summary}` : ""}\n$ ${cmd}`;
	}
	const detail = pick("Path") ?? pick("query") ?? pick("Role") ?? pick("ToolName") ?? "";
	return `${tool}${detail ? `: ${detail}` : ""}`;
}
/** Parse ISO timestamp to epoch ms, falling back to `fallback`. */
function parseTimestamp(iso, fallback) {
	if (!iso) return fallback;
	const ms = Date.parse(iso);
	return Number.isFinite(ms) ? ms : fallback;
}
/**
* Convert parsed Antigravity transcript steps into `@dw/protocol` documents and plain feed entries.
*
* Deterministic IDs (`prompt-<S>`, `reply-<S>`, `tool-<S>-<I>`, `notice-<S>`) ensure repeated
* conversions produce identical rows with zero duplication.
*
* @param steps - Ordered transcript steps from `transcript_full.jsonl`.
* @param sessionId - Owning Antigravity conversation ID.
* @param isBusy - Whether a turn is currently running.
* @param now - Current epoch ms used when step timestamps are absent.
* @returns Schema-valid `TranscriptDocument`, `LiveDocument`, `FeedEntry[]`, and `stepCount`.
*/
function convertTranscript(steps, sessionId, isBusy, now = Date.now()) {
	const rows = [];
	const feed = [];
	let lastTurnStartMs;
	let turnOutputTokens = 0;
	for (let i = 0; i < steps.length; i += 1) {
		const step = steps[i];
		if (!step) continue;
		const stepIdx = typeof step.step_index === "number" ? step.step_index : i;
		const ts = parseTimestamp(step.created_at, now);
		if (step.type === "USER_INPUT" && typeof step.content === "string") {
			const extracted = extractUserRequest(step.content);
			if (!extracted) continue;
			if (extracted.origin === "composer") {
				lastTurnStartMs = ts;
				turnOutputTokens = 0;
			}
			const text = rowText(extracted.text);
			rows.push({
				kind: "prompt",
				id: `prompt-${stepIdx}`,
				text,
				origin: extracted.origin
			});
			feed.push({
				role: "you",
				text,
				ts
			});
			continue;
		}
		if (step.type === "PLANNER_RESPONSE") {
			if (typeof step.output_tokens === "number" && Number.isFinite(step.output_tokens)) turnOutputTokens += step.output_tokens;
			const content = typeof step.content === "string" ? step.content.trim() : "";
			if (content !== "") {
				const text = rowText(content);
				rows.push({
					kind: "reply",
					id: `reply-${stepIdx}`,
					text,
					isFirstOfReply: true
				});
				feed.push({
					role: "agent",
					text,
					ts
				});
			}
			const calls = Array.isArray(step.tool_calls) ? step.tool_calls : [];
			if (calls.length > 0) {
				const pairedResults = [];
				for (let offset = 1; offset <= calls.length && i + offset < steps.length; offset += 1) {
					const candidate = steps[i + offset];
					if (candidate?.type !== "GENERIC") break;
					pairedResults.push(candidate);
				}
				for (let cIdx = 0; cIdx < calls.length; cIdx += 1) {
					const call = calls[cIdx];
					if (!call) continue;
					const toolName = typeof call.name === "string" && call.name !== "" ? call.name : "tool";
					const unwrappedArgs = unwrapToolArgs(call.args);
					const resultStep = pairedResults[cIdx];
					const hasResult = resultStep !== void 0;
					const rawOutput = typeof resultStep?.content === "string" ? resultStep.content : void 0;
					const errored = rawOutput !== void 0 && isToolOutputError(rawOutput) || resultStep?.status === "ERROR";
					const toolEntry = {
						tool: toolName,
						input: clipValue(unwrappedArgs),
						isRunning: !hasResult && isBusy,
						isErrored: errored,
						isInterrupted: false,
						...rawOutput === void 0 ? {} : { output: clipText(rawOutput) }
					};
					rows.push({
						kind: "tool",
						id: `tool-${stepIdx}-${cIdx}`,
						...toolEntry
					});
					feed.push({
						role: "tool",
						text: maskSecrets(formatFeedTool(toolName, unwrappedArgs)),
						ts
					});
				}
				i += pairedResults.length;
			}
			continue;
		}
		if (step.type === "ERROR_MESSAGE" && typeof step.content === "string") {
			const trimmed = step.content.trim();
			if (trimmed === "") continue;
			const text = maskSecrets(trimmed);
			rows.push({
				kind: "notice",
				id: `notice-${stepIdx}`,
				text,
				command: null
			});
			feed.push({
				role: "hud",
				text: `⚠️ ${text}`,
				ts
			});
		}
	}
	const dropped = Math.max(0, rows.length - 400);
	const keptRows = dropped > 0 ? rows.slice(rows.length - 400) : rows;
	const keptFeed = feed.length > 300 ? feed.slice(feed.length - 300) : feed;
	return {
		transcript: {
			v: 1,
			sessionId,
			dropped,
			rows: keptRows
		},
		live: {
			v: 1,
			isBusy,
			...isBusy && lastTurnStartMs !== void 0 ? { startedAt: lastTurnStartMs } : {},
			...isBusy && turnOutputTokens > 0 ? { responseLength: turnOutputTokens * 4 } : {},
			...isBusy ? { spinner: {
				word: "Working",
				suffix: "…",
				mode: "responding"
			} } : {}
		},
		feed: keptFeed,
		stepCount: steps.length
	};
}
/**
* Read `transcriptPath` and publish Mirror documents atomically, rejecting stale out-of-order syncs.
*
* Must be called under `bridge/bridge.lock`. When `overrideBusy` is undefined (e.g. `PostToolUse`),
* preserves the current `busy` flag in `bridge/state.json` so a delayed hook never overwrites an
* idle state written by `Stop`.
*
* @param p - Resolved bridge paths.
* @param sessionId - Owning Antigravity conversation ID.
* @param transcriptPath - Path to Antigravity's `transcript_full.jsonl`.
* @param overrideBusy - Explicit busy state from `PreInvocation`/`Stop`, or undefined to preserve state.
* @param now - Current epoch ms.
* @returns True if Mirror files were updated, false if skipped (missing file or stale revision).
*/
function syncTranscript(p, sessionId, transcriptPath, overrideBusy, now = Date.now()) {
	if (!transcriptPath) return false;
	let raw;
	try {
		raw = fs.readFileSync(transcriptPath, "utf8");
	} catch {
		return false;
	}
	const steps = parseTranscriptLines(raw);
	const currentState = readBridgeState(p);
	const sameSession = currentState?.sessionId === sessionId;
	const prevSeq = sameSession && typeof currentState?.syncSeq === "number" ? currentState.syncSeq : -1;
	if (steps.length < prevSeq && overrideBusy === void 0) return false;
	let effectiveBusy = false;
	if (overrideBusy !== void 0) effectiveBusy = overrideBusy;
	else if (sameSession) effectiveBusy = currentState?.busy ?? false;
	const converted = convertTranscript(steps, sessionId, effectiveBusy, now);
	atomicWrite(p.mirrorTranscript, JSON.stringify(converted.transcript));
	atomicWrite(p.mirrorLive, JSON.stringify(converted.live));
	const feedText = converted.feed.length === 0 ? "" : `${converted.feed.map((entry) => JSON.stringify(entry)).join("\n")}\n`;
	atomicWrite(p.feed, feedText);
	if (sameSession && currentState) {
		const nextSeq = Math.max(prevSeq, converted.stepCount);
		if (nextSeq !== currentState.syncSeq) writeBridgeState(p, {
			...currentState,
			syncSeq: nextSeq
		});
	}
	return true;
}
// src/hooks.ts
/**
* Antigravity lifecycle hook handlers and locked `dw watch-inbox` claim handler.
*
* Every state-mutating lifecycle hook (`SessionStart`, `PreInvocation`, `PostToolUse`,
* `PostInvocation`, `Stop`) and `watch-claim` executes while holding kernel `flock(2)` on
* `bridge/bridge.lock`, serializing inbox/control cursor updates, stop transitions, and Mirror writes.
*/
/** Maximum seconds `PreToolUse` waits while the user is typing in the HUD (leaves margin under 120 s hook timeout). */
var TYPING_WAIT_LIMIT_MS = 9e4;
var TYPING_POLL_MS = 500;
/** Synchronous sleep using Atomics.wait (zero CPU spin, works cleanly in Node CLI). */
function defaultSleepMs(ms) {
	const sab = new SharedArrayBuffer(4);
	Atomics.wait(new Int32Array(sab), 0, 0, Math.max(0, ms));
}
/** True when this hook invocation comes from a subagent rather than the root conversation. */
function isSubagent(payload) {
	return typeof payload.rootConversationId === "string" && payload.rootConversationId !== "" && typeof payload.conversationId === "string" && payload.conversationId !== "" && payload.conversationId !== payload.rootConversationId;
}
/** Empty passthrough response per event contract: `PreToolUse`/`PostToolUse` MUST emit empty stdout. */
function passthrough(event) {
	if (event === "PreToolUse" || event === "PostToolUse") return {
		stdout: null,
		exitCode: 0
	};
	return {
		stdout: {},
		exitCode: 0
	};
}
/**
* Step 1 of deterministic batch precedence: apply all unread `control.jsonl` entries in file order.
* Last entry wins; commits offset and writes `bridge/ack` (`kind: "control"`) if any were read.
*/
function processControlBatch(p, now) {
	const batch = peekUnreadJsonl(p.control, p.controlOffset);
	if (batch.initializedToEnd) {
		commitOffset(p.controlOffset, batch.nextOffset);
		return {
			freshStop: false,
			hadControl: false
		};
	}
	if (batch.records.length === 0) return {
		freshStop: false,
		hadControl: false
	};
	let freshStop = false;
	let hadControl = false;
	for (const record of batch.records) if (record.cmd === "stop") {
		atomicWrite(p.stop, "on");
		freshStop = true;
		hadControl = true;
	} else if (record.cmd === "resume") {
		atomicWrite(p.stop, "off");
		freshStop = false;
		hadControl = true;
	}
	commitOffset(p.controlOffset, batch.nextOffset);
	if (hadControl) writeAck(p, "control", batch.nextOffset, now);
	return {
		freshStop,
		hadControl
	};
}
/**
* Step 3 of deterministic batch precedence: consume unread `inbox.jsonl` lines only when delivery is allowed.
* Returns collected prompt texts and commits offset + `bridge/ack` (`kind: "inbox"`).
*/
function consumeInboxBatch(p, now) {
	const batch = peekUnreadJsonl(p.inbox, p.inboxOffset);
	if (batch.initializedToEnd) {
		commitOffset(p.inboxOffset, batch.nextOffset);
		return [];
	}
	if (batch.records.length === 0) return [];
	const texts = [];
	for (const record of batch.records) {
		const text = typeof record.text === "string" ? record.text.trim() : "";
		if (text !== "") texts.push(text);
	}
	commitOffset(p.inboxOffset, batch.nextOffset);
	if (texts.length > 0) {
		atomicWrite(p.stop, "off");
		writeAck(p, "inbox", batch.nextOffset, now);
	}
	return texts;
}
/** Format one or more HUD inbox messages for injection into the Antigravity trajectory. */
function formatInjectedPrompts(texts) {
	return `The user sent this message from the HUD while you were working:\n${texts.join("\n\n")}`;
}
/** Standard stop-termination message displayed in Antigravity when ⏹ Stop halts a loop. */
var STOP_TERMINATE_MESSAGE = "⏹ HUD の停止ボタンが押されたため中断しました。再開するにはチャットまたは HUD ミラーからメッセージを送ってください。";
/**
* Execute one Antigravity lifecycle hook event against the shared state directory `p`.
*
* @param event - Hook event name (`SessionStart`, `PreInvocation`, `PreToolUse`, `PostToolUse`, `PostInvocation`, `Stop`).
* @param payload - Parsed camelCase JSON payload from stdin.
* @param p - Resolved bridge paths.
* @param deps - Optional clock/sleep overrides for deterministic tests.
* @returns Structured stdout payload (`null` for empty stdout) and process exit code.
*/
function handleHookEvent(event, payload, p, deps = {}) {
	const now = deps.now ?? Date.now;
	const sleepMs = deps.sleepMs ?? defaultSleepMs;
	const conversationId = payload.conversationId;
	if (isSubagent(payload)) return passthrough(event);
	if (event === "SessionStart") {
		if (conversationId) appendModLog(p, conversationId, new Date(now()));
		if (isAntigravityOwner(p, conversationId) && isHudAlive(p, now())) {
			const existing = readBridgeState(p);
			writeBridgeState(p, {
				busy: false,
				stopped: isStopOn(p),
				sessionId: conversationId,
				at: now(),
				...existing !== void 0 && existing.sessionId === conversationId && existing.syncSeq !== void 0 ? { syncSeq: existing.syncSeq } : {}
			});
			syncTranscript(p, conversationId, payload.transcriptPath, false, now());
		}
		return {
			stdout: {},
			exitCode: 0
		};
	}
	if (!isAntigravityOwner(p, conversationId)) return passthrough(event);
	const sid = conversationId;
	const hudUp = isHudAlive(p, now());
	if (event === "PreToolUse") {
		if (isStopOn(p)) return {
			stdout: {
				decision: "deny",
				reason: "desktop-walkthrough: the user pressed ⏹ Stop on the HUD. Do not continue; wait for their message."
			},
			exitCode: 0
		};
		const toolName = payload.toolCall?.name ?? "";
		const args = payload.toolCall?.args ?? {};
		const isGui = isGuiToolCall(toolName, args);
		if (isGui) {
			const started = now();
			while (shouldWait(p, now())) {
				if (isStopOn(p)) return {
					stdout: {
						decision: "deny",
						reason: "desktop-walkthrough: stopped from the HUD while waiting."
					},
					exitCode: 0
				};
				if (now() - started >= TYPING_WAIT_LIMIT_MS) break;
				sleepMs(TYPING_POLL_MS);
			}
			if (isStopOn(p)) return {
				stdout: {
					decision: "deny",
					reason: "desktop-walkthrough: stopped from the HUD while waiting."
				},
				exitCode: 0
			};
		}
		if (isHudAlive(p, now())) {
			atomicWrite(p.toolAt, String(now()));
			const toolClass = classifyAntigravityTool(toolName, args);
			if (toolClass !== void 0) atomicWrite(p.toolClass, toolClass);
			if (showsToolOnBar(toolName, isGui, fs.existsSync(p.ask))) atomicWrite(p.status, maskSecrets(describeAntigravityTool(toolName, args)));
		}
		return {
			stdout: null,
			exitCode: 0
		};
	}
	if (event === "PostToolUse") {
		if (hudUp) syncTranscript(p, sid, payload.transcriptPath, void 0, now());
		return {
			stdout: null,
			exitCode: 0
		};
	}
	const control = processControlBatch(p, now());
	if (event === "PreInvocation") {
		const isNewTurn = payload.invocationNum === 0;
		if (isNewTurn && !control.freshStop && isStopOn(p)) atomicWrite(p.stop, "off");
		const prompts = consumeInboxBatch(p, now());
		const existing = readBridgeState(p);
		const prevSeq = existing?.sessionId === sid ? existing.syncSeq : void 0;
		if (prompts.length > 0) {
			if (isNewTurn && hudUp) atomicWrite(p.toolClass, "other");
			writeBridgeState(p, {
				busy: true,
				stopped: false,
				sessionId: sid,
				at: now(),
				...prevSeq === void 0 ? {} : { syncSeq: prevSeq }
			});
			if (hudUp) syncTranscript(p, sid, payload.transcriptPath, true, now());
			return {
				stdout: { injectSteps: [{ userMessage: formatInjectedPrompts(prompts) }] },
				exitCode: 0
			};
		}
		if (isStopOn(p)) {
			writeBridgeState(p, {
				busy: false,
				stopped: true,
				sessionId: sid,
				at: now(),
				...prevSeq === void 0 ? {} : { syncSeq: prevSeq }
			});
			if (hudUp) syncTranscript(p, sid, payload.transcriptPath, false, now());
			return {
				stdout: {
					injectSteps: [{ errorMessage: { userMessage: STOP_TERMINATE_MESSAGE } }],
					terminationBehavior: "terminate"
				},
				exitCode: 0
			};
		}
		if (isNewTurn && hudUp) atomicWrite(p.toolClass, "other");
		writeBridgeState(p, {
			busy: true,
			stopped: false,
			sessionId: sid,
			at: now(),
			...prevSeq === void 0 ? {} : { syncSeq: prevSeq }
		});
		if (hudUp) syncTranscript(p, sid, payload.transcriptPath, true, now());
		return {
			stdout: {},
			exitCode: 0
		};
	}
	if (event === "PostInvocation") {
		const prompts = consumeInboxBatch(p, now());
		const existing = readBridgeState(p);
		const prevSeq = existing?.sessionId === sid ? existing.syncSeq : void 0;
		if (prompts.length > 0) {
			writeBridgeState(p, {
				busy: true,
				stopped: false,
				sessionId: sid,
				at: now(),
				...prevSeq === void 0 ? {} : { syncSeq: prevSeq }
			});
			if (hudUp) syncTranscript(p, sid, payload.transcriptPath, true, now());
			return {
				stdout: {
					injectSteps: [{ userMessage: formatInjectedPrompts(prompts) }],
					terminationBehavior: "force_continue"
				},
				exitCode: 0
			};
		}
		if (isStopOn(p)) {
			writeBridgeState(p, {
				busy: false,
				stopped: true,
				sessionId: sid,
				at: now(),
				...prevSeq === void 0 ? {} : { syncSeq: prevSeq }
			});
			if (hudUp) syncTranscript(p, sid, payload.transcriptPath, false, now());
			return {
				stdout: {
					injectSteps: [{ errorMessage: { userMessage: STOP_TERMINATE_MESSAGE } }],
					terminationBehavior: "terminate"
				},
				exitCode: 0
			};
		}
		if (hudUp) syncTranscript(p, sid, payload.transcriptPath, void 0, now());
		return {
			stdout: {},
			exitCode: 0
		};
	}
	const existing = readBridgeState(p);
	const prevSeq = existing?.sessionId === sid ? existing.syncSeq : void 0;
	if (payload.continuationActive !== true && !isStopOn(p)) {
		const prompts = consumeInboxBatch(p, now());
		if (prompts.length > 0) {
			writeBridgeState(p, {
				busy: true,
				stopped: false,
				sessionId: sid,
				at: now(),
				...prevSeq === void 0 ? {} : { syncSeq: prevSeq }
			});
			if (hudUp) syncTranscript(p, sid, payload.transcriptPath, true, now());
			return {
				stdout: {
					decision: "continue",
					reason: formatInjectedPrompts(prompts)
				},
				exitCode: 0
			};
		}
	}
	writeBridgeState(p, {
		busy: false,
		stopped: isStopOn(p),
		sessionId: sid,
		at: now(),
		...prevSeq === void 0 ? {} : { syncSeq: prevSeq }
	});
	if (hudUp) syncTranscript(p, sid, payload.transcriptPath, false, now());
	return {
		stdout: {},
		exitCode: 0
	};
}
/**
* Attempt one locked claim of unread HUD prompts while the owning Antigravity session is idle.
*
* Must run under `bridge/bridge.lock`. Validates `(harness == "antigravity", owner, watch.gen)`
* and session-matched `state.json` (`busy === false`) before reading. Advances `inbox.offset` and
* writes `bridge/ack` ONLY AFTER `writeStdout` succeeds so a broken pipe never drops a prompt.
*
* @param p - Resolved bridge paths.
* @param expectedOwner - Conversation ID captured when `dw watch-inbox` started.
* @param expectedGen - Generation token from `bridge/watch.gen` captured at watcher startup.
* @param writeStdout - Synchronous output writer (e.g. `fs.writeSync(1, text)`).
* @param now - Clock function for tests.
* @returns Exit code guiding `dw watch-inbox`.
*/
function handleWatchClaim(p, expectedOwner, expectedGen, writeStdout, now = Date.now) {
	const owner = readTrimmed(p.owner);
	const harness = readTrimmed(p.harness);
	const gen = readTrimmed(p.watchGen);
	if (harness !== "antigravity" || owner === "" || owner !== expectedOwner || gen === "" || gen !== expectedGen) return {
		exitCode: 2,
		stderr: "watch-inbox: ended (walkthrough closed or owner changed)\n"
	};
	if (!isHudAlive(p, now())) return {
		exitCode: 2,
		stderr: "watch-inbox: ended (HUD is not running)\n"
	};
	const state = readBridgeState(p);
	if (!state || state.sessionId !== expectedOwner || state.busy) return { exitCode: 11 };
	const batch = peekUnreadJsonl(p.inbox, p.inboxOffset);
	if (batch.initializedToEnd) {
		commitOffset(p.inboxOffset, batch.nextOffset);
		return { exitCode: 11 };
	}
	if (batch.records.length === 0) return { exitCode: 11 };
	const texts = [];
	for (const record of batch.records) {
		const text = typeof record.text === "string" ? record.text.trim() : "";
		if (text !== "") texts.push(text);
	}
	if (texts.length === 0) {
		commitOffset(p.inboxOffset, batch.nextOffset);
		return { exitCode: 11 };
	}
	const output = `${texts.join("\n\n")}\n`;
	try {
		writeStdout(output);
	} catch (err) {
		return {
			exitCode: 1,
			stderr: `watch-inbox: stdout write failed: ${String(err)}\n`
		};
	}
	commitOffset(p.inboxOffset, batch.nextOffset);
	atomicWrite(p.stop, "off");
	writeAck(p, "inbox", batch.nextOffset, now());
	return { exitCode: 0 };
}
// src/cli.ts
/**
* CLI entry point compiled into `packages/agy-bridge/dist/bridge.mjs`.
*
* Modes:
*   node bridge.mjs <SessionStart|PreInvocation|PreToolUse|PostToolUse|PostInvocation|Stop>
*     Reads Antigravity hook JSON from stdin and writes protocol-compliant stdout.
*   node bridge.mjs watch-claim --owner <id> --gen <token>
*     Single locked claim probe invoked by `scripts/dw watch-inbox`.
*/
var VALID_EVENTS = /* @__PURE__ */ new Set([
	"SessionStart",
	"PreInvocation",
	"PreToolUse",
	"PostToolUse",
	"PostInvocation",
	"Stop"
]);
/** Read stdin fully as UTF-8, returning empty string on error. */
function readStdin() {
	try {
		return fs.readFileSync(0, "utf8");
	} catch {
		return "";
	}
}
/** Parse `--flag value` pairs for `watch-claim`. */
function parseFlag(args, name) {
	const idx = args.indexOf(name);
	return idx !== -1 && typeof args[idx + 1] === "string" ? args[idx + 1] : "";
}
function main() {
	const args = process.argv.slice(2);
	const mode = args[0] ?? "";
	const p = resolvePaths();
	if (mode === "watch-claim") {
		const result = handleWatchClaim(p, parseFlag(args, "--owner"), parseFlag(args, "--gen"), (text) => {
			fs.writeSync(1, text, void 0, "utf8");
		});
		if (result.stderr) try {
			fs.writeSync(2, result.stderr, void 0, "utf8");
		} catch {}
		process.exit(result.exitCode);
	}
	if (!VALID_EVENTS.has(mode)) process.exit(0);
	const event = mode;
	const raw = readStdin().trim();
	let payload = {};
	if (raw !== "") try {
		const parsed = JSON.parse(raw);
		if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) payload = parsed;
	} catch (err) {
		logBridgeError(p, `${event} invalid stdin JSON`, err);
		if (event !== "PreToolUse" && event !== "PostToolUse") fs.writeSync(1, "{}\n", void 0, "utf8");
		process.exit(0);
	}
	try {
		const response = handleHookEvent(event, payload, p);
		if (response.stdout !== null) fs.writeSync(1, `${JSON.stringify(response.stdout)}\n`, void 0, "utf8");
		process.exit(response.exitCode);
	} catch (err) {
		logBridgeError(p, event, err);
		if (event !== "PreToolUse" && event !== "PostToolUse") fs.writeSync(1, "{}\n", void 0, "utf8");
		process.exit(0);
	}
}
main();
