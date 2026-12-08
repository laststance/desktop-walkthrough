import fs from "node:fs";
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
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
		toolRunning: path.join(bridge, "tool-running"),
		toolAt: path.join(bridge, "tool-at"),
		ack: path.join(bridge, "ack"),
		mirrorTranscript: path.join(bridge, "mirror-transcript.json"),
		mirrorLive: path.join(bridge, "mirror-live.json"),
		transcriptCache: path.join(bridge, "transcript-cache.json"),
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
	try {
		fs.writeFileSync(tmp, content, {
			encoding: "utf8",
			mode
		});
		fs.renameSync(tmp, targetPath);
	} catch (err) {
		try {
			fs.unlinkSync(tmp);
		} catch {}
		throw err;
	}
}
var EAGAIN_MAX_RETRIES = 200;
var EAGAIN_WAIT_MS = 5;
/**
* Write every UTF-8 byte of `text` to `fd`, looping across partial writes and transient `EAGAIN`/`EINTR`.
*
* Throws on a zero-byte write or unrecoverable error so callers never commit or acknowledge
* an incompletely published prompt or hook response.
*
* @param fd - Target file descriptor (e.g. `1` for stdout).
* @param text - UTF-8 string to write completely.
* @param writeFn - Optional writer override for deterministic unit tests.
*/
function writeAllSync(fd, text, writeFn = fs.writeSync) {
	const buf = Buffer.from(text, "utf8");
	let offset = 0;
	let eagainRetries = 0;
	const waitArr = new Int32Array(new SharedArrayBuffer(4));
	while (offset < buf.length) {
		let written;
		try {
			written = writeFn(fd, buf, offset, buf.length - offset);
		} catch (err) {
			const code = err?.code;
			if (code === "EINTR") continue;
			if ((code === "EAGAIN" || code === "EWOULDBLOCK") && eagainRetries < EAGAIN_MAX_RETRIES) {
				eagainRetries += 1;
				Atomics.wait(waitArr, 0, 0, EAGAIN_WAIT_MS);
				continue;
			}
			throw err;
		}
		if (written <= 0) throw new Error(`short write on fd ${fd}: wrote ${offset} of ${buf.length} bytes`);
		offset += written;
		eagainRetries = 0;
	}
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
/** True when `conversationId` still owns the Antigravity walkthrough under the same `watch.gen` generation. */
function isSameOwnership(p, expectedOwner, expectedGen) {
	return isAntigravityOwner(p, expectedOwner) && readTrimmed(p.watchGen) === expectedGen;
}
var PRETOOL_COMMIT_PERL = `
use strict;
use warnings;
use Fcntl qw(:flock);
use JSON::PP qw(decode_json encode_json);
use Time::HiRes qw(stat time);
binmode(STDIN, ':raw');
my ($lock_p, $owner_p, $harness_p, $gen_p, $stop_p, $control_p, $control_off_p, $state_p,
    $alive_p, $typing_p, $ask_p, $tool_at_p, $tool_class_p, $tool_running_p, $status_p,
    $exp_owner, $exp_gen, $now_ms, $stale_ms, $use_live_clock, $check_typing,
    $write_hud, $lock_timeout_sec, $tool_call_id, $tool_class, $has_status, $check_ask) = @ARGV;
sub read_trim {
  my ($f) = @_;
  open(my $fh, '<:raw', $f) or return '';
  local $/;
  my $s = <$fh>;
  close($fh);
  return '' unless defined $s;
  $s =~ s/^\\s+|\\s+$//g;
  return $s;
}
sub read_running_turn_id {
  my ($state_file, $owner) = @_;
  open(my $sfh, '<:raw', $state_file) or return undef;
  local $/;
  my $raw = <$sfh>;
  close($sfh);
  return undef unless defined $raw;
  my $obj = eval { decode_json($raw) };
  return undef unless ref($obj) eq 'HASH';
  return undef unless $obj->{busy};
  return undef unless defined $obj->{sessionId} && $obj->{sessionId} eq $owner;
  my $tid = $obj->{turnId};
  return (defined $tid && !ref($tid) && $tid =~ /\\S/) ? $tid : undef;
}
sub is_stop_active {
  my ($stop_file, $ctrl_file, $off_file, $state_file, $owner) = @_;
  my $stop_on = read_trim($stop_file) eq 'on' ? 1 : 0;
  my $running_turn = read_running_turn_id($state_file, $owner);
  my @cst = stat($ctrl_file);
  if (@cst) {
    if (open(my $ofh, '<:raw', $off_file)) {
      local $/;
      my $raw_off = <$ofh>;
      close($ofh);
      if (defined $raw_off) {
        $raw_off =~ s/^\\s+|\\s+$//g;
        if ($raw_off =~ /^\\d+$/ && $raw_off < $cst[7]) {
          if (open(my $cfh, '<:raw', $ctrl_file)) {
            seek($cfh, $raw_off, 0);
            local $/;
            my $tail = <$cfh>;
            close($cfh);
            if (defined $tail) {
              my $nl = rindex($tail, "\\n");
              if ($nl >= 0) {
                my $complete = substr($tail, 0, $nl + 1);
                my $last_cmd = '';
                for my $line (split /\\n/, $complete) {
                  $line =~ s/^\\s+|\\s+$//g;
                  next if $line eq '';
                  my $obj = eval { decode_json($line) };
                  if (ref($obj) eq 'HASH' && defined $obj->{cmd}) {
                    if ($obj->{cmd} eq 'stop') {
                      my $tid = $obj->{turnId};
                      my $has_tid = (defined $tid && !ref($tid) && $tid =~ /\\S/) ? 1 : 0;
                      if (!$stop_on && $has_tid && (!defined $running_turn || $tid ne $running_turn)) {
                        next;
                      }
                      $stop_on = 1;
                      $last_cmd = 'stop';
                    } elsif ($obj->{cmd} eq 'resume') {
                      $stop_on = 0;
                      $last_cmd = 'resume';
                    }
                  }
                }
                return $last_cmd eq 'stop' ? 1 : 0 if $last_cmd ne '';
              }
            }
          }
        }
      }
    }
  }
  return $stop_on;
}
sub atomic_write {
  my ($dest, $content) = @_;
  my $tmp = "$dest.tmp.$$." . int(rand(1_000_000));
  my $ok = eval {
    open(my $fh, '>:raw', $tmp) or die $!;
    chmod(0600, $tmp);
    print {$fh} $content or die $!;
    close($fh) or die $!;
    rename($tmp, $dest) or die $!;
    1;
  };
  if (!$ok) {
    my $err = $@;
    unlink($tmp);
    die $err;
  }
}
if ($lock_timeout_sec > 0) {
  $SIG{ALRM} = sub { exit 44 };
  alarm($lock_timeout_sec);
}
open(my $lock, '+>>', $lock_p) or exit 1;
flock($lock, LOCK_EX) or exit 1;
alarm(0);
my $harness = read_trim($harness_p);
my $owner = read_trim($owner_p);
my $gen = read_trim($gen_p);
exit 45 if $harness ne 'antigravity' || $owner eq '' || $owner ne $exp_owner || $gen ne $exp_gen;
exit 42 if is_stop_active($stop_p, $control_p, $control_off_p, $state_p, $exp_owner);
exit 0 if $write_hud ne '1';
my @st = stat($alive_p);
my $age_now_ms = $use_live_clock eq '1' ? (time() * 1000) : $now_ms;
my $hud_alive = (@st && ($age_now_ms - $st[9] * 1000) < $stale_ms) ? 1 : 0;
exit 43 if $hud_alive && $check_typing eq '1' && -e $typing_p;
# Track running tool calls independently of hud.alive freshness so a HUD restarting mid-call still sees it.
{
  my @calls = ();
  if (open(my $rfh, '<:raw', $tool_running_p)) {
    local $/;
    my $raw = <$rfh>;
    close($rfh);
    my $parsed = eval { decode_json($raw) };
    if (ref($parsed) eq 'HASH' && ref($parsed->{calls}) eq 'ARRAY') {
      @calls = grep { ref($_) eq 'HASH' } @{ $parsed->{calls} };
    }
  }
  my $eff_class = $tool_class ne '' ? $tool_class : 'other';
  my $started_num = 0 + $now_ms;
  push @calls, { id => $tool_call_id, class => $eff_class, startedAt => $started_num };
  my $latest = $calls[-1];
  my $doc = {
    count => scalar(@calls),
    class => $latest->{class},
    startedAt => $latest->{startedAt},
    calls => \\@calls,
  };
  atomic_write($tool_running_p, encode_json($doc));
}
exit 0 unless $hud_alive;
atomic_write($tool_at_p, $now_ms);
atomic_write($tool_class_p, $tool_class) if $tool_class ne '';
if ($has_status eq '1' && ($check_ask ne '1' || !-e $ask_p)) {
  local $/;
  my $status_bytes = <STDIN>;
  $status_bytes = '' unless defined $status_bytes;
  atomic_write($status_p, $status_bytes);
}
exit 0;
`;
/**
* Revalidate ownership, generation, stop state, heartbeat age, and optional typing flag under a
* deadline-bounded kernel `flock(2)` on `bridge.lock`, then optionally stamp `tool-at`, `tool-class`,
* and `status.txt`.
*
* Returns `'stopped'` only when Stop is active for the still-owning `(owner, watch.gen)` pair,
* `'stale_owner'` after a takeover, `'typing'` when a GUI tool must return to its bounded wait,
* `'timeout'` when the lock wait budget expired, or `'committed'` otherwise.
*/
function commitPreToolHudState(p, write) {
	fs.mkdirSync(p.bridge, { recursive: true });
	const writeHud = write.writeHud !== false;
	const hasStatus = writeHud && write.statusText !== void 0;
	const lockTimeoutSec = typeof write.lockTimeoutSec === "number" && Number.isFinite(write.lockTimeoutSec) && write.lockTimeoutSec > 0 ? Math.max(1, Math.ceil(write.lockTimeoutSec)) : 0;
	try {
		execFileSync("perl", [
			"-e",
			PRETOOL_COMMIT_PERL,
			p.lock,
			p.owner,
			p.harness,
			p.watchGen,
			p.stop,
			p.control,
			p.controlOffset,
			p.state,
			p.alive,
			p.typing,
			p.ask,
			p.toolAt,
			p.toolClass,
			p.toolRunning,
			p.status,
			write.expectedOwner,
			write.expectedGen,
			String(write.nowMs),
			String(HUD_STALE_MS),
			write.useLiveClock ? "1" : "0",
			write.checkTyping ? "1" : "0",
			writeHud ? "1" : "0",
			String(lockTimeoutSec),
			write.toolCallId ?? "",
			write.toolClass ?? "",
			hasStatus ? "1" : "0",
			write.checkAskAbsent ? "1" : "0"
		], {
			input: hasStatus ? Buffer.from(write.statusText, "utf8") : Buffer.alloc(0),
			stdio: [
				"pipe",
				"ignore",
				"pipe"
			],
			...lockTimeoutSec > 0 ? { timeout: (lockTimeoutSec + 2) * 1e3 } : {}
		});
		return "committed";
	} catch (err) {
		const e = err;
		if (e?.status === 42) return "stopped";
		if (e?.status === 43) return "typing";
		if (e?.status === 44 || e?.code === "ETIMEDOUT" || e?.killed === true) return "timeout";
		if (e?.status === 45) return "stale_owner";
		throw err;
	}
}
/** Read current `bridge/state.json` if present and valid. */
function readBridgeState(p) {
	return readJson(p.state);
}
/** Write `bridge/state.json` atomically (always advertising `tools: true`). */
function writeBridgeState(p, state) {
	atomicWrite(p.state, JSON.stringify({
		...state,
		tools: true
	}));
}
/**
* Remove one finished tool call from `bridge/tool-running` (deleting the file once none remain).
*
* Called under `bridge.lock` by `PostToolUse`.
*/
function finishRunningTool(p, toolCallId) {
	const existing = readJson(p.toolRunning);
	if (!existing) return;
	const calls = Array.isArray(existing.calls) ? [...existing.calls] : [];
	if (calls.length === 0) {
		clearToolRunning(p);
		return;
	}
	let idx = -1;
	if (toolCallId && toolCallId !== "") {
		for (let i = calls.length - 1; i >= 0; i -= 1) if (calls[i]?.id === toolCallId) {
			idx = i;
			break;
		}
		if (idx < 0) {
			for (let i = calls.length - 1; i >= 0; i -= 1) if (!calls[i]?.id) {
				idx = i;
				break;
			}
		}
		if (idx < 0) return;
	} else idx = calls.length - 1;
	calls.splice(idx, 1);
	const latest = calls[calls.length - 1];
	if (!latest) {
		clearToolRunning(p);
		return;
	}
	atomicWrite(p.toolRunning, JSON.stringify({
		count: calls.length,
		class: latest.class,
		startedAt: latest.startedAt,
		calls
	}));
}
/** Remove `bridge/tool-running` if present (called on turn end, stop, or session start). */
function clearToolRunning(p) {
	try {
		fs.unlinkSync(p.toolRunning);
	} catch {}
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
* Split a shell command string into simple commands (executable + first arg) while respecting
* single quotes, double quotes, backslash escapes, and `$(...)` command substitutions.
*/
function extractSimpleCommands(command) {
	const result = [];
	let tokens = [];
	let cur = "";
	let hasToken = false;
	let curSingleQuoted = false;
	let curHadOther = false;
	let inSingle = false;
	let inDouble = false;
	const subshellFrames = [];
	const flushToken = () => {
		if (!hasToken) return;
		tokens.push({
			value: cur,
			singleQuoted: curSingleQuoted && !curHadOther
		});
		cur = "";
		hasToken = false;
		curSingleQuoted = false;
		curHadOther = false;
	};
	const flushCommand = () => {
		flushToken();
		let idx = 0;
		while (idx < tokens.length) {
			const tok = tokens[idx];
			if (!tok.singleQuoted && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tok.value)) {
				idx += 1;
				continue;
			}
			break;
		}
		const exeTok = tokens[idx];
		if (exeTok) {
			const argTok = tokens[idx + 1];
			result.push({
				exe: exeTok.value,
				exeSingleQuoted: exeTok.singleQuoted,
				...argTok ? { firstArg: argTok.value } : {}
			});
		}
		tokens = [];
	};
	for (let i = 0; i < command.length; i += 1) {
		const ch = command[i];
		if (inSingle) {
			if (ch === "'") inSingle = false;
			else {
				cur += ch;
				hasToken = true;
			}
			continue;
		}
		if (inDouble) {
			if (ch === "\"") inDouble = false;
			else if (ch === "\\" && i + 1 < command.length) {
				i += 1;
				cur += command[i];
				hasToken = true;
				curHadOther = true;
			} else if (ch === "$" && command[i + 1] === "(") {
				flushCommand();
				subshellFrames.push({
					resumeDouble: true,
					parenDepth: 1
				});
				inDouble = false;
				i += 1;
			} else {
				cur += ch;
				hasToken = true;
				curHadOther = true;
			}
			continue;
		}
		if (ch === "'") {
			inSingle = true;
			hasToken = true;
			curSingleQuoted = true;
			continue;
		}
		if (ch === "\"") {
			inDouble = true;
			hasToken = true;
			curHadOther = true;
			continue;
		}
		if (ch === "\\" && i + 1 < command.length) {
			i += 1;
			cur += command[i];
			hasToken = true;
			curHadOther = true;
			continue;
		}
		if (ch === "(") {
			const top = subshellFrames[subshellFrames.length - 1];
			if (top) top.parenDepth += 1;
			flushCommand();
			continue;
		}
		if (ch === ")") {
			flushCommand();
			const top = subshellFrames[subshellFrames.length - 1];
			if (top) {
				top.parenDepth -= 1;
				if (top.parenDepth === 0) {
					subshellFrames.pop();
					inDouble = top.resumeDouble;
				}
			}
			continue;
		}
		if (ch === ";" || ch === "&" || ch === "|" || ch === "\n") {
			flushCommand();
			continue;
		}
		if (ch === " " || ch === "	" || ch === "\r") {
			flushToken();
			continue;
		}
		cur += ch;
		hasToken = true;
		curHadOther = true;
	}
	flushCommand();
	return result;
}
/** True when a command executable token invokes `dw` (bare, path-qualified, or `$DW` / `${DW}`). */
function isDwExecutable(cmd) {
	if (!cmd.exeSingleQuoted && /^\$\{?DW\}?$/.test(cmd.exe)) return true;
	return cmd.exe.slice(cmd.exe.lastIndexOf("/") + 1) === "dw";
}
/** True when a command executable token invokes `dw` or `agent-desktop`. */
function isGuiExecutable(cmd) {
	if (isDwExecutable(cmd)) return true;
	return cmd.exe.slice(cmd.exe.lastIndexOf("/") + 1) === "agent-desktop";
}
/** Files belonging to this skill's own source or private notes. */
var SKILL_FILE = /(skills|plugins|repository)\/desktop-walkthrough\/|\.config\/desktop-walkthrough\/notes\.md/;
/** Shell commands that edit, build, or test this skill rather than running a walkthrough with it. */
var SKILL_COMMAND = /desktop-walkthrough\/(hud|hooks|packages|explainer|references|\.claude-plugin|\.antigravity-plugin|hooks\.json|SKILL\.md|README\.md|scripts\/(check|agy-hook|hud-unit|hud-acting-check|hud-preview-check|dw-check|handout-check))|cd\s+\S*(skills|plugins|repository)\/desktop-walkthrough(?![\w/.-])|\bStatusHUD\b|\bDW_HOME=/;
/** True when any simple command in `command` runs `dw wait-user` or `dw ask`. */
function isWaitCommand(command) {
	return extractSimpleCommands(command).some((cmd) => isDwExecutable(cmd) && (cmd.firstArg === "wait-user" || cmd.firstArg === "ask"));
}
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
	return command !== "" && extractSimpleCommands(command).some(isGuiExecutable);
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
		if (!(args.IsDaemon === true || waitMs <= 1e3) && isWaitCommand(command)) return "waiting";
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
/** Chunk size used when scanning backward for the last complete newline boundary on cursor init. */
var TAIL_SCAN_CHUNK_BYTES = 4096;
/**
* Find the byte offset immediately after the last `\n` in `filePath` (or `0` if none exists).
*
* Keeps cursor initialization on a complete record boundary so an in-flight partial write without
* its trailing newline is left unread rather than skipped mid-line.
*/
function findLastNewlineOffset(filePath, fileSize) {
	if (fileSize <= 0) return 0;
	const fd = fs.openSync(filePath, "r");
	try {
		let remaining = fileSize;
		const buf = Buffer.allocUnsafe(Math.min(TAIL_SCAN_CHUNK_BYTES, fileSize));
		while (remaining > 0) {
			const chunkLen = Math.min(buf.length, remaining);
			const chunkStart = remaining - chunkLen;
			let got = 0;
			while (got < chunkLen) {
				const n = fs.readSync(fd, buf, got, chunkLen - got, chunkStart + got);
				if (n <= 0) break;
				got += n;
			}
			const idx = buf.subarray(0, got).lastIndexOf(10);
			if (idx !== -1) return chunkStart + idx + 1;
			remaining = chunkStart;
		}
		return 0;
	} finally {
		fs.closeSync(fd);
	}
}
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
			initializedToEnd: false,
			consumedCompleteBytes: false
		};
	}
	let rawOffset;
	try {
		rawOffset = fs.readFileSync(offsetPath, "utf8").trim();
	} catch (err) {
		if (err?.code === "ENOENT") return {
			records: [],
			nextOffset: findLastNewlineOffset(filePath, stat.size),
			initializedToEnd: true,
			consumedCompleteBytes: false
		};
		return {
			records: [],
			nextOffset: 0,
			initializedToEnd: false,
			consumedCompleteBytes: false
		};
	}
	const parsed = /^\d+$/.test(rawOffset) ? Number(rawOffset) : NaN;
	if (!Number.isSafeInteger(parsed) || parsed < 0 || stat.size < parsed) return {
		records: [],
		nextOffset: findLastNewlineOffset(filePath, stat.size),
		initializedToEnd: true,
		consumedCompleteBytes: false
	};
	if (stat.size === parsed) return {
		records: [],
		nextOffset: parsed,
		initializedToEnd: false,
		consumedCompleteBytes: false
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
		initializedToEnd: false,
		consumedCompleteBytes: false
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
		initializedToEnd: false,
		consumedCompleteBytes: true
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
	let origCut = -1;
	for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", at + 1)) {
		if (lines === maxLines && origCut === -1) origCut = at;
		lines += 1;
	}
	const masked = maskSecrets(text);
	if (origCut === -1 && text.length <= maxChars && masked.length <= maxChars) return masked;
	let maskedCut = -1;
	let maskedLines = 1;
	for (let at = masked.indexOf("\n"); at !== -1; at = masked.indexOf("\n", at + 1)) {
		if (maskedLines === maxLines && maskedCut === -1) {
			maskedCut = at;
			break;
		}
		maskedLines += 1;
	}
	const end = Math.min(maskedCut === -1 ? masked.length : maskedCut, maxChars);
	return {
		head: masked.slice(0, end),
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
	const out = {};
	for (const [rawKey, item] of Object.entries(value)) {
		const maskedKey = maskSecrets(rawKey);
		let key = maskedKey;
		if (Object.hasOwn(out, key)) {
			let suffix = 2;
			while (Object.hasOwn(out, `${maskedKey}#${suffix}`)) suffix += 1;
			key = `${maskedKey}#${suffix}`;
		}
		Object.defineProperty(out, key, {
			value: clipValue(item, depth + 1),
			enumerable: true,
			writable: true,
			configurable: true
		});
	}
	return out;
}
/** Mask and bound a prompt, reply, notice, or feed summary text block. */
function rowText(text, maxChars = TEXT_CHARS) {
	const masked = maskSecrets(text);
	return masked.length > maxChars ? `${masked.slice(0, maxChars)}…` : masked;
}
/**
* Unwrap Antigravity's JSON-stringified tool argument fields (e.g., `"\"echo hi\""` -> `"echo hi"`,
* `"5000"` -> `5000`) so Mirror tool renderers receive natural values.
*/
function unwrapToolArgs(args) {
	if (!args || typeof args !== "object") return {};
	const out = {};
	for (const [key, value] of Object.entries(args)) {
		let unwrapped = value;
		if (typeof value === "string") {
			const trimmed = value.trim();
			if (trimmed.startsWith("\"") && trimmed.endsWith("\"") || trimmed.startsWith("{") && trimmed.endsWith("}") || trimmed.startsWith("[") && trimmed.endsWith("]") || trimmed === "true" || trimmed === "false" || /^-?\d+(?:\.\d+)?$/.test(trimmed)) try {
				unwrapped = JSON.parse(trimmed);
			} catch {}
		}
		Object.defineProperty(out, key, {
			value: unwrapped,
			enumerable: true,
			writable: true,
			configurable: true
		});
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
/** Transcript step statuses that explicitly indicate an interrupted or cancelled execution. */
var INTERRUPTED_STATUSES = /* @__PURE__ */ new Set([
	"CANCELLED",
	"CANCELED",
	"INTERRUPTED"
]);
/** True when a transcript step carries an explicit cancelled/interrupted status. */
function isInterruptedStatus(status) {
	return typeof status === "string" && INTERRUPTED_STATUSES.has(status.toUpperCase());
}
/**
* Detect whether a paired tool result represents an error.
*
* Uses structured `status === 'ERROR'` across all tools. For `run_command`, non-zero exit codes
* arrive with `status === 'DONE'`, so restrict the text fallback strictly to the `run_command`
* metadata header before `Command output:` (never inspecting command stdout or other tools' output).
*/
function isToolResultError(toolName, resultStep) {
	if (!resultStep) return false;
	if (resultStep.status === "ERROR") return true;
	if (toolName !== "run_command" || typeof resultStep.content !== "string") return false;
	const outputIdx = resultStep.content.search(/^Command output:/m);
	const header = outputIdx === -1 ? resultStep.content : resultStep.content.slice(0, outputIdx);
	return /^Command exited with code [1-9]\d*\.?$/m.test(header);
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
/** Parse ISO timestamp to epoch ms, returning `undefined` when absent or invalid. */
function parseOptionalTimestamp(iso) {
	if (!iso) return void 0;
	const ms = Date.parse(iso);
	return Number.isFinite(ms) ? ms : void 0;
}
/** Minimal `LiveDocument` published when an explicit busy/idle transition occurs without a readable transcript. */
function buildFallbackLive(isBusy) {
	return {
		v: 1,
		isBusy,
		...isBusy ? { spinner: {
			word: "Working",
			suffix: "…",
			mode: "responding"
		} } : {}
	};
}
/** Current on-disk schema version of `bridge/transcript-cache.json`. */
var TRANSCRIPT_CACHE_VERSION = 1;
/** Create a clean empty transcript reducer accumulator. */
function createEmptyAccumulator() {
	return {
		stepCount: 0,
		dropped: 0,
		rows: [],
		feed: [],
		turnOutputTokens: 0,
		activePlanner: null,
		unresolvedTools: []
	};
}
/** Create a clean empty persisted cache anchored to `(sessionId, sourcePath, dev, ino)`. */
function createEmptyCache(sessionId, sourcePath, dev, ino) {
	return {
		v: TRANSCRIPT_CACHE_VERSION,
		sessionId,
		sourcePath,
		dev,
		ino,
		offset: 0,
		...createEmptyAccumulator()
	};
}
/** Build the protocol `TranscriptDocument` view from a reducer accumulator. */
function buildTranscriptDocument(sessionId, state) {
	return {
		v: 1,
		sessionId,
		dropped: state.dropped,
		rows: state.rows
	};
}
/** Build the protocol `LiveDocument` from busy state and current-turn timing/token counters. */
function buildLiveDocument(isBusy, lastTurnStartMs, turnOutputTokens) {
	return {
		v: 1,
		isBusy,
		...isBusy && lastTurnStartMs !== void 0 ? { startedAt: lastTurnStartMs } : {},
		...isBusy && turnOutputTokens > 0 ? { responseLength: turnOutputTokens * 4 } : {},
		...isBusy ? { spinner: {
			word: "Working",
			suffix: "…",
			mode: "responding"
		} } : {}
	};
}
/** Serialize `FeedEntry[]` to newline-terminated JSONL (empty string when empty). */
function formatFeedJsonl(feed) {
	return feed.length === 0 ? "" : `${feed.map((entry) => JSON.stringify(entry)).join("\n")}\n`;
}
/** Remove one resolved tool call from `unresolvedTools`. */
function removeUnresolved(state, rowAbsIdx) {
	const idx = state.unresolvedTools.findIndex((entry) => entry.rowAbsIdx === rowAbsIdx);
	if (idx !== -1) state.unresolvedTools.splice(idx, 1);
}
/** Clear `isRunning` on every retained unresolved tool row from an ending turn. */
function clearTurnUnresolvedRunning(state) {
	let changed = false;
	for (const entry of state.unresolvedTools) {
		const idx = entry.rowAbsIdx - state.dropped;
		if (idx < 0 || idx >= state.rows.length) continue;
		const row = state.rows[idx];
		if (row?.kind === "tool" && row.isRunning) {
			state.rows[idx] = {
				...row,
				isRunning: false
			};
			changed = true;
		}
	}
	return changed;
}
/** Mark every retained unresolved tool call in the current turn as superseded by a later planner step. */
function markHasLaterPlanner(state) {
	let changed = false;
	for (const entry of state.unresolvedTools) {
		entry.hasLaterPlanner = true;
		const idx = entry.rowAbsIdx - state.dropped;
		if (idx < 0 || idx >= state.rows.length) continue;
		const row = state.rows[idx];
		if (row?.kind === "tool" && row.isRunning) {
			state.rows[idx] = {
				...row,
				isRunning: false
			};
			changed = true;
		}
	}
	return changed;
}
/** Mark every retained unresolved tool call in the current turn as interrupted by an `ERROR_MESSAGE`. */
function markTurnUnresolvedInterrupted(state) {
	let changed = false;
	for (const entry of state.unresolvedTools) {
		const idx = entry.rowAbsIdx - state.dropped;
		if (idx < 0 || idx >= state.rows.length) continue;
		const row = state.rows[idx];
		if (row?.kind === "tool" && (!row.isInterrupted || row.isRunning)) {
			state.rows[idx] = {
				...row,
				isRunning: false,
				isInterrupted: true
			};
			changed = true;
		}
	}
	return changed;
}
/**
* Reconcile `isRunning` on current-turn unresolved tool rows against `isBusy`.
*
* Returns true if at least one retained row changed so callers can skip rewriting
* `mirror-transcript.json` on busy/idle transitions when no tool row flipped.
*/
function reconcileRunningFlags(state, isBusy) {
	let changed = false;
	for (const entry of state.unresolvedTools) {
		const idx = entry.rowAbsIdx - state.dropped;
		if (idx < 0 || idx >= state.rows.length) continue;
		const row = state.rows[idx];
		if (row?.kind !== "tool") continue;
		const nextRunning = isBusy && !row.isInterrupted && !entry.hasLaterPlanner;
		if (row.isRunning !== nextRunning) {
			state.rows[idx] = {
				...row,
				isRunning: nextRunning
			};
			changed = true;
		}
	}
	return changed;
}
/**
* Advance `state` by one ordered batch of newly parsed `TranscriptStep` records.
*
* Preserves associative equivalence (`apply(apply(empty, A), B) === apply(empty, A ++ B)`),
* ordered `PLANNER_RESPONSE` -> contiguous `GENERIC` pairing across batches, secret masking,
* and `ROW_LIMIT` / `FEED_LIMIT` truncation.
*/
function applyTranscriptSteps(state, steps) {
	let rowsMutated = false;
	let feedMutated = false;
	for (const step of steps) {
		const ordinal = state.stepCount;
		state.stepCount += 1;
		if (!step) {
			state.activePlanner = null;
			continue;
		}
		if (step.type === "GENERIC" && state.activePlanner !== null) {
			const planner = state.activePlanner;
			const slot = planner.calls[planner.pairedCount] ?? null;
			planner.pairedCount += 1;
			if (planner.pairedCount >= planner.totalCalls) state.activePlanner = null;
			if (slot !== null) {
				removeUnresolved(state, slot.rowAbsIdx);
				const rowIdx = slot.rowAbsIdx - state.dropped;
				if (rowIdx >= 0 && rowIdx < state.rows.length) {
					const existing = state.rows[rowIdx];
					if (existing?.kind === "tool") {
						const rawOutput = typeof step.content === "string" ? step.content : void 0;
						const errored = isToolResultError(slot.toolName, step);
						const interrupted = isInterruptedStatus(step.status);
						const updated = {
							kind: "tool",
							id: existing.id,
							tool: existing.tool,
							input: existing.input,
							isRunning: false,
							isErrored: errored,
							isInterrupted: interrupted,
							...rawOutput === void 0 ? {} : { output: clipText(rawOutput) }
						};
						state.rows[rowIdx] = updated;
						rowsMutated = true;
					}
				}
			}
			continue;
		}
		state.activePlanner = null;
		const stepIdx = typeof step.step_index === "number" ? step.step_index : ordinal;
		const parsedTs = parseOptionalTimestamp(step.created_at);
		const ts = parsedTs ?? stepIdx;
		if (step.type === "USER_INPUT" && typeof step.content === "string") {
			const extracted = extractUserRequest(step.content);
			if (!extracted) continue;
			if (extracted.origin === "composer") {
				if (clearTurnUnresolvedRunning(state)) rowsMutated = true;
				state.unresolvedTools = [];
				state.lastTurnStartMs = parsedTs;
				state.turnOutputTokens = 0;
			}
			const text = rowText(extracted.text);
			state.rows.push({
				kind: "prompt",
				id: `prompt-${stepIdx}`,
				text,
				origin: extracted.origin
			});
			state.feed.push({
				role: "you",
				text,
				ts
			});
			rowsMutated = true;
			feedMutated = true;
			continue;
		}
		if (step.type === "PLANNER_RESPONSE") {
			if (markHasLaterPlanner(state)) rowsMutated = true;
			if (typeof step.output_tokens === "number" && Number.isFinite(step.output_tokens)) state.turnOutputTokens += step.output_tokens;
			const content = typeof step.content === "string" ? step.content.trim() : "";
			if (content !== "") {
				const text = rowText(content);
				state.rows.push({
					kind: "reply",
					id: `reply-${stepIdx}`,
					text,
					isFirstOfReply: true
				});
				state.feed.push({
					role: "agent",
					text,
					ts
				});
				rowsMutated = true;
				feedMutated = true;
			}
			const calls = Array.isArray(step.tool_calls) ? step.tool_calls : [];
			if (calls.length > 0) {
				const plannerInterrupted = isInterruptedStatus(step.status);
				const slots = [];
				for (let cIdx = 0; cIdx < calls.length; cIdx += 1) {
					const call = calls[cIdx];
					if (!call) {
						slots.push(null);
						continue;
					}
					const toolName = typeof call.name === "string" && call.name !== "" ? call.name : "tool";
					const unwrappedArgs = unwrapToolArgs(call.args);
					const rowAbsIdx = state.dropped + state.rows.length;
					const toolRow = {
						kind: "tool",
						id: `tool-${stepIdx}-${cIdx}`,
						tool: toolName,
						input: clipValue(unwrappedArgs),
						isRunning: false,
						isErrored: false,
						isInterrupted: plannerInterrupted
					};
					state.rows.push(toolRow);
					state.feed.push({
						role: "tool",
						text: rowText(formatFeedTool(toolName, unwrappedArgs), HEAD_CHARS),
						ts
					});
					slots.push({
						rowAbsIdx,
						toolName
					});
					state.unresolvedTools.push({
						rowAbsIdx,
						hasLaterPlanner: false
					});
					rowsMutated = true;
					feedMutated = true;
				}
				state.activePlanner = {
					totalCalls: calls.length,
					pairedCount: 0,
					calls: slots
				};
			}
			continue;
		}
		if (step.type === "ERROR_MESSAGE") {
			if (markTurnUnresolvedInterrupted(state)) rowsMutated = true;
			if (typeof step.content === "string") {
				const trimmed = step.content.trim();
				if (trimmed !== "") {
					const text = rowText(trimmed);
					state.rows.push({
						kind: "notice",
						id: `notice-${stepIdx}`,
						text,
						command: null
					});
					state.feed.push({
						role: "hud",
						text: `⚠️ ${text}`,
						ts
					});
					rowsMutated = true;
					feedMutated = true;
				}
			}
		}
	}
	if (state.rows.length > 400) {
		const overflow = state.rows.length - 400;
		state.rows = state.rows.slice(overflow);
		state.dropped += overflow;
		if (state.unresolvedTools.length > 0) state.unresolvedTools = state.unresolvedTools.filter((entry) => entry.rowAbsIdx >= state.dropped);
	}
	if (state.feed.length > 300) state.feed = state.feed.slice(state.feed.length - 300);
	return {
		rowsMutated,
		feedMutated
	};
}
function isPlainObject(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isNonNegativeSafeInt(value) {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
function isNonNegativeFinite(value) {
	return typeof value === "number" && Number.isFinite(value) && value >= 0;
}
function isValidClipped(value) {
	return isPlainObject(value) && typeof value.head === "string" && typeof value.lines === "number" && Number.isFinite(value.lines) && typeof value.chars === "number" && Number.isFinite(value.chars);
}
function isValidCachedRow(value) {
	if (!isPlainObject(value) || typeof value.id !== "string") return false;
	if (value.kind === "prompt") return typeof value.text === "string" && typeof value.origin === "string";
	if (value.kind === "reply") return typeof value.text === "string" && typeof value.isFirstOfReply === "boolean";
	if (value.kind === "tool") {
		if (typeof value.tool !== "string" || !Object.hasOwn(value, "input") || typeof value.isRunning !== "boolean" || typeof value.isErrored !== "boolean" || typeof value.isInterrupted !== "boolean") return false;
		if (Object.hasOwn(value, "output") && value.output !== void 0) return typeof value.output === "string" || isValidClipped(value.output);
		return true;
	}
	if (value.kind === "notice") return typeof value.text === "string" && (value.command === null || typeof value.command === "string");
	return false;
}
function isValidFeedEntry(value) {
	return isPlainObject(value) && (value.role === "you" || value.role === "agent" || value.role === "tool" || value.role === "hud") && typeof value.text === "string" && typeof value.ts === "number" && Number.isFinite(value.ts);
}
/**
* Validate and narrow a parsed `bridge/transcript-cache.json` payload at the disk boundary.
*
* Returns `undefined` on any missing field, schema mismatch, or invariant violation so callers
* cleanly fall back to a full transcript rebuild.
*/
function parseTranscriptCache(raw) {
	if (!isPlainObject(raw)) return void 0;
	if (raw.v !== TRANSCRIPT_CACHE_VERSION) return void 0;
	if (typeof raw.sessionId !== "string") return void 0;
	if (typeof raw.sourcePath !== "string" || raw.sourcePath === "") return void 0;
	if (!isNonNegativeFinite(raw.dev) || !isNonNegativeFinite(raw.ino)) return void 0;
	if (!isNonNegativeSafeInt(raw.offset) || !isNonNegativeSafeInt(raw.stepCount) || !isNonNegativeSafeInt(raw.dropped)) return;
	if (typeof raw.turnOutputTokens !== "number" || !Number.isFinite(raw.turnOutputTokens)) return void 0;
	if (Object.hasOwn(raw, "lastTurnStartMs") && raw.lastTurnStartMs !== void 0 && (typeof raw.lastTurnStartMs !== "number" || !Number.isFinite(raw.lastTurnStartMs))) return;
	if (!Array.isArray(raw.rows) || raw.rows.length > 400) return void 0;
	if (raw.dropped > 0 && raw.rows.length !== 400) return void 0;
	if (!raw.rows.every(isValidCachedRow)) return void 0;
	if (!Array.isArray(raw.feed) || raw.feed.length > 300) return void 0;
	if (!raw.feed.every(isValidFeedEntry)) return void 0;
	const rows = raw.rows;
	const dropped = raw.dropped;
	const totalRowsSeen = dropped + rows.length;
	if (!Array.isArray(raw.unresolvedTools)) return void 0;
	const unresolvedTools = [];
	const unresolvedSet = /* @__PURE__ */ new Set();
	for (const item of raw.unresolvedTools) {
		if (!isPlainObject(item) || !isNonNegativeSafeInt(item.rowAbsIdx) || typeof item.hasLaterPlanner !== "boolean") return;
		if (item.rowAbsIdx < dropped || item.rowAbsIdx >= totalRowsSeen) return void 0;
		if (rows[item.rowAbsIdx - dropped]?.kind !== "tool") return void 0;
		if (unresolvedSet.has(item.rowAbsIdx)) return void 0;
		unresolvedSet.add(item.rowAbsIdx);
		unresolvedTools.push({
			rowAbsIdx: item.rowAbsIdx,
			hasLaterPlanner: item.hasLaterPlanner
		});
	}
	let activePlanner = null;
	if (raw.activePlanner !== null) {
		if (!isPlainObject(raw.activePlanner)) return void 0;
		const ap = raw.activePlanner;
		if (!isNonNegativeSafeInt(ap.totalCalls) || ap.totalCalls === 0) return void 0;
		if (!isNonNegativeSafeInt(ap.pairedCount) || ap.pairedCount >= ap.totalCalls) return void 0;
		if (!Array.isArray(ap.calls) || ap.calls.length !== ap.totalCalls) return void 0;
		const calls = [];
		for (let idx = 0; idx < ap.calls.length; idx += 1) {
			const slot = ap.calls[idx];
			if (slot === null) {
				calls.push(null);
				continue;
			}
			if (!isPlainObject(slot) || !isNonNegativeSafeInt(slot.rowAbsIdx) || typeof slot.toolName !== "string" || slot.toolName === "" || slot.rowAbsIdx >= totalRowsSeen) return;
			if (slot.rowAbsIdx >= dropped && rows[slot.rowAbsIdx - dropped]?.kind !== "tool") return;
			if (idx < ap.pairedCount && unresolvedSet.has(slot.rowAbsIdx)) return void 0;
			if (idx >= ap.pairedCount && slot.rowAbsIdx >= dropped && !unresolvedSet.has(slot.rowAbsIdx)) return;
			calls.push({
				rowAbsIdx: slot.rowAbsIdx,
				toolName: slot.toolName
			});
		}
		activePlanner = {
			totalCalls: ap.totalCalls,
			pairedCount: ap.pairedCount,
			calls
		};
	}
	return {
		v: TRANSCRIPT_CACHE_VERSION,
		sessionId: raw.sessionId,
		sourcePath: raw.sourcePath,
		dev: raw.dev,
		ino: raw.ino,
		offset: raw.offset,
		stepCount: raw.stepCount,
		dropped,
		rows,
		feed: raw.feed,
		...typeof raw.lastTurnStartMs === "number" ? { lastTurnStartMs: raw.lastTurnStartMs } : {},
		turnOutputTokens: raw.turnOutputTokens,
		activePlanner,
		unresolvedTools
	};
}
/** Read and validate `bridge/transcript-cache.json`, returning `undefined` when missing or invalid. */
function readTranscriptCache(cachePath) {
	return parseTranscriptCache(readJson(cachePath));
}
/** Persist `bridge/transcript-cache.json` atomically; log errors without failing an already-published sync. */
function tryWriteTranscriptCache(p, cache) {
	try {
		atomicWrite(p.transcriptCache, JSON.stringify(cache));
	} catch (err) {
		logBridgeError(p, "syncTranscript writeCache", err);
	}
}
/**
* Read raw bytes `[startOffset, fileSize)` from an open file descriptor and parse only complete
* newline-terminated JSONL lines, leaving any trailing partial write unread.
*/
function readCompleteDeltaFromFd(fd, startOffset, fileSize) {
	const length = fileSize - startOffset;
	if (length <= 0) return {
		steps: [],
		nextOffset: startOffset,
		consumedCompleteBytes: false
	};
	const buf = Buffer.allocUnsafe(length);
	let bytesRead = 0;
	while (bytesRead < length) {
		const n = fs.readSync(fd, buf, bytesRead, length - bytesRead, startOffset + bytesRead);
		if (n <= 0) break;
		bytesRead += n;
	}
	const slice = buf.subarray(0, bytesRead);
	const lastNewline = slice.lastIndexOf(10);
	if (lastNewline === -1) return {
		steps: [],
		nextOffset: startOffset,
		consumedCompleteBytes: false
	};
	const completeBytes = slice.subarray(0, lastNewline + 1);
	return {
		steps: parseTranscriptLines(completeBytes.toString("utf8")),
		nextOffset: startOffset + completeBytes.length,
		consumedCompleteBytes: true
	};
}
/** Update `bridge/state.json.syncSeq` for the active session (monotonic unless the active file was reset/rotated). */
function updateSyncSeq(p, currentState, sameSession, prevSeq, stepCount, allowReset = false) {
	if (sameSession && currentState) {
		const nextSeq = allowReset ? stepCount : Math.max(prevSeq, stepCount);
		if (nextSeq !== currentState.syncSeq) writeBridgeState(p, {
			...currentState,
			syncSeq: nextSeq
		});
	}
}
/** Leading header byte budget for checking `mirror-transcript.json` ownership (matches `hud/MirrorPage.swift`). */
var MIRROR_HEADER_BYTES = 512;
/**
* Check whether `bridge/mirror-transcript.json` exists and belongs to `sessionId` by reading only its leading bytes.
*
* Why it exists: Antigravity and Claude Code share `bridge/mirror-transcript.json` and `bridge/feed.jsonl`,
* while Claude Code never deletes `bridge/transcript-cache.json`. Checking the leading header lets a cache-hit
* or incremental sync detect cross-harness overwrites without reading hundreds of kilobytes of rows or
* re-reading `transcript_full.jsonl`.
*
* @param mirrorTranscriptPath - Path to `bridge/mirror-transcript.json`.
* @param sessionId - Expected owning Antigravity conversation ID.
* @returns True only when the file is readable and its top-level `sessionId` matches `sessionId`.
*/
function mirrorBelongsToSession(mirrorTranscriptPath, sessionId) {
	if (sessionId === "") return false;
	let fd;
	try {
		fd = fs.openSync(mirrorTranscriptPath, "r");
	} catch {
		return false;
	}
	try {
		const readLen = Math.max(MIRROR_HEADER_BYTES, Buffer.byteLength(JSON.stringify(sessionId), "utf8") + 64);
		const buf = Buffer.allocUnsafe(readLen);
		let bytesRead = 0;
		while (bytesRead < readLen) {
			const n = fs.readSync(fd, buf, bytesRead, readLen - bytesRead, bytesRead);
			if (n <= 0) break;
			bytesRead += n;
		}
		if (bytesRead <= 0) return false;
		const head = buf.subarray(0, bytesRead).toString("utf8");
		const match = /^\s*\{(?:\s*"(?:v|dropped)"\s*:\s*\d+\s*,)*\s*"sessionId"\s*:\s*("(?:\\.|[^"\\])*")/.exec(head);
		if (!match?.[1]) return false;
		return JSON.parse(match[1]) === sessionId;
	} catch {
		return false;
	} finally {
		fs.closeSync(fd);
	}
}
/**
* Determine whether both `mirror-transcript.json` and `feed.jsonl` must be rewritten from cache.
*
* True on the first sync of a fresh `state.json` (no `syncSeq` yet, e.g. right after `dw start`)
* or whenever `mirror-transcript.json` is missing or owned by another session (e.g. Claude Code
* overwrote the shared bridge files without removing `transcript-cache.json`).
*/
function needsSessionMirrorRefresh(mirrorTranscriptPath, sessionId, currentState, sameSession) {
	return sameSession && currentState?.syncSeq === void 0 || !mirrorBelongsToSession(mirrorTranscriptPath, sessionId);
}
/** Publish a cache-hit sync when no new complete transcript lines arrived. */
function publishWithoutNewSteps(p, cache, currentState, sameSession, prevSeq, effectiveBusy, overrideBusy) {
	if (cache.stepCount < prevSeq) {
		if (overrideBusy !== void 0) atomicWrite(p.mirrorLive, JSON.stringify(buildFallbackLive(overrideBusy)));
		return false;
	}
	const runningChanged = reconcileRunningFlags(cache, effectiveBusy);
	const forceMirrorRefresh = needsSessionMirrorRefresh(p.mirrorTranscript, cache.sessionId, currentState, sameSession);
	if (forceMirrorRefresh || runningChanged) atomicWrite(p.mirrorTranscript, JSON.stringify(buildTranscriptDocument(cache.sessionId, cache)));
	if (forceMirrorRefresh || !fs.existsSync(p.feed)) atomicWrite(p.feed, formatFeedJsonl(cache.feed));
	atomicWrite(p.mirrorLive, JSON.stringify(buildLiveDocument(effectiveBusy, cache.lastTurnStartMs, cache.turnOutputTokens)));
	if (runningChanged) tryWriteTranscriptCache(p, cache);
	updateSyncSeq(p, currentState, sameSession, prevSeq, cache.stepCount);
	return true;
}
/** Perform a full rebuild from byte 0 on an open transcript descriptor and publish outputs atomically. */
function rebuildAndPublishFromFd(p, fd, fdStat, sessionId, transcriptPath, currentState, sameSession, prevSeq, effectiveBusy, overrideBusy, isSameSourceReset) {
	const delta = readCompleteDeltaFromFd(fd, 0, fdStat.size);
	const rebuilt = createEmptyCache(sessionId, transcriptPath, fdStat.dev, fdStat.ino);
	applyTranscriptSteps(rebuilt, delta.steps);
	reconcileRunningFlags(rebuilt, effectiveBusy);
	rebuilt.offset = delta.nextOffset;
	if (!isSameSourceReset && rebuilt.stepCount < prevSeq) {
		if (overrideBusy !== void 0) atomicWrite(p.mirrorLive, JSON.stringify(buildFallbackLive(overrideBusy)));
		return false;
	}
	atomicWrite(p.mirrorTranscript, JSON.stringify(buildTranscriptDocument(sessionId, rebuilt)));
	atomicWrite(p.mirrorLive, JSON.stringify(buildLiveDocument(effectiveBusy, rebuilt.lastTurnStartMs, rebuilt.turnOutputTokens)));
	atomicWrite(p.feed, formatFeedJsonl(rebuilt.feed));
	tryWriteTranscriptCache(p, rebuilt);
	updateSyncSeq(p, currentState, sameSession, prevSeq, rebuilt.stepCount, isSameSourceReset);
	return true;
}
/**
* Incrementally read `transcriptPath` and publish Mirror documents atomically, rejecting stale syncs.
*
* Must be called under `bridge/bridge.lock`. Persists `(sourcePath, dev, ino, offset)` alongside bounded
* Mirror state in `bridge/transcript-cache.json` so appends read only O(delta) bytes and unchanged files
* skip reading `transcriptPath` altogether while still publishing `mirror-live.json` transitions. Falls
* back to a full rebuild whenever the cache is missing/corrupt or the file was replaced, truncated, or
* switched to a new session.
*
* @param p - Resolved bridge paths.
* @param sessionId - Owning Antigravity conversation ID.
* @param transcriptPath - Path to Antigravity's `transcript_full.jsonl`.
* @param overrideBusy - Explicit busy state from `PreInvocation`/`Stop`, or undefined to preserve state.
* @param _now - Current epoch ms (retained for caller compatibility).
* @returns True if Mirror files were synced, false if skipped (missing file or stale revision).
*/
function syncTranscript(p, sessionId, transcriptPath, overrideBusy, _now = Date.now()) {
	if (!transcriptPath) {
		if (overrideBusy !== void 0) atomicWrite(p.mirrorLive, JSON.stringify(buildFallbackLive(overrideBusy)));
		return false;
	}
	let stat;
	try {
		stat = fs.statSync(transcriptPath);
	} catch {
		if (overrideBusy !== void 0) atomicWrite(p.mirrorLive, JSON.stringify(buildFallbackLive(overrideBusy)));
		return false;
	}
	if (!stat.isFile()) {
		if (overrideBusy !== void 0) atomicWrite(p.mirrorLive, JSON.stringify(buildFallbackLive(overrideBusy)));
		return false;
	}
	const currentState = readBridgeState(p);
	const sameSession = currentState?.sessionId === sessionId;
	const prevSeq = sameSession && typeof currentState?.syncSeq === "number" ? currentState.syncSeq : -1;
	let effectiveBusy = false;
	if (overrideBusy !== void 0) effectiveBusy = overrideBusy;
	else if (sameSession) effectiveBusy = currentState?.busy ?? false;
	const cached = readTranscriptCache(p.transcriptCache);
	const isSameSourceCache = cached !== void 0 && cached.sessionId === sessionId && cached.sourcePath === transcriptPath;
	const canUseCache = isSameSourceCache && cached.dev === stat.dev && cached.ino === stat.ino && stat.size >= cached.offset;
	if (canUseCache && stat.size === cached.offset) return publishWithoutNewSteps(p, cached, currentState, sameSession, prevSeq, effectiveBusy, overrideBusy);
	let fd;
	try {
		fd = fs.openSync(transcriptPath, "r");
	} catch {
		if (overrideBusy !== void 0) atomicWrite(p.mirrorLive, JSON.stringify(buildFallbackLive(overrideBusy)));
		return false;
	}
	try {
		const fdStat = fs.fstatSync(fd);
		if (!fdStat.isFile()) {
			if (overrideBusy !== void 0) atomicWrite(p.mirrorLive, JSON.stringify(buildFallbackLive(overrideBusy)));
			return false;
		}
		if (canUseCache && fdStat.dev === cached.dev && fdStat.ino === cached.ino && fdStat.size >= cached.offset) {
			const delta = readCompleteDeltaFromFd(fd, cached.offset, fdStat.size);
			if (!delta.consumedCompleteBytes) return publishWithoutNewSteps(p, cached, currentState, sameSession, prevSeq, effectiveBusy, overrideBusy);
			const mutation = applyTranscriptSteps(cached, delta.steps);
			const runningChanged = reconcileRunningFlags(cached, effectiveBusy);
			cached.offset = delta.nextOffset;
			if (cached.stepCount < prevSeq) {
				if (overrideBusy !== void 0) atomicWrite(p.mirrorLive, JSON.stringify(buildFallbackLive(overrideBusy)));
				return false;
			}
			const forceMirrorRefresh = needsSessionMirrorRefresh(p.mirrorTranscript, sessionId, currentState, sameSession);
			if (forceMirrorRefresh || mutation.rowsMutated || runningChanged) atomicWrite(p.mirrorTranscript, JSON.stringify(buildTranscriptDocument(sessionId, cached)));
			if (forceMirrorRefresh || mutation.feedMutated || !fs.existsSync(p.feed)) atomicWrite(p.feed, formatFeedJsonl(cached.feed));
			atomicWrite(p.mirrorLive, JSON.stringify(buildLiveDocument(effectiveBusy, cached.lastTurnStartMs, cached.turnOutputTokens)));
			tryWriteTranscriptCache(p, cached);
			updateSyncSeq(p, currentState, sameSession, prevSeq, cached.stepCount);
			return true;
		}
		const isSameSourceReset = isSameSourceCache && (fdStat.dev !== cached.dev || fdStat.ino !== cached.ino || fdStat.size < cached.offset);
		return rebuildAndPublishFromFd(p, fd, fdStat, sessionId, transcriptPath, currentState, sameSession, prevSeq, effectiveBusy, overrideBusy, isSameSourceReset);
	} finally {
		fs.closeSync(fd);
	}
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
var TYPING_POLL_MS = 200;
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
* True when a `control.jsonl` stop record belongs to an ended turn after `bridge/stop` is already off.
*
* Mirrors `isStaleStopCommand` in `hooks/register.ts`: records without `turnId` or arriving while
* `bridge/stop` is still `"on"` are never dropped.
*/
function isStaleStopCommand(cmdTurnId, runningTurn, stopOn) {
	if (stopOn) return false;
	if (typeof cmdTurnId !== "string" || cmdTurnId.trim() === "") return false;
	return cmdTurnId !== runningTurn;
}
/** Read the currently running turn's `turnId` from `bridge/state.json` when this session is busy. */
function readRunningTurnId(p, sid) {
	const state = readBridgeState(p);
	if (!state || state.sessionId !== sid || !state.busy) return void 0;
	return typeof state.turnId === "string" && state.turnId.trim() !== "" ? state.turnId : void 0;
}
/**
* Step 1 of deterministic batch precedence: apply all unread `control.jsonl` entries in file order.
* Last entry wins; drops stale `stop` entries whose `turnId` does not match `runningTurn` once
* `bridge/stop` is off; commits offset and writes `bridge/ack` (`kind: "control"`) if any applied.
*/
function processControlBatch(p, now, runningTurn) {
	const batch = peekUnreadJsonl(p.control, p.controlOffset);
	if (batch.initializedToEnd) {
		commitOffset(p.controlOffset, batch.nextOffset);
		return {
			freshStop: false,
			hadControl: false
		};
	}
	if (batch.records.length === 0) {
		if (batch.consumedCompleteBytes) commitOffset(p.controlOffset, batch.nextOffset);
		return {
			freshStop: false,
			hadControl: false
		};
	}
	let stopOn = isStopOn(p);
	let freshStop = false;
	let hadControl = false;
	for (const record of batch.records) if (record.cmd === "stop") {
		if (isStaleStopCommand(record.turnId, runningTurn, stopOn)) continue;
		atomicWrite(p.stop, "on");
		stopOn = true;
		freshStop = true;
		hadControl = true;
	} else if (record.cmd === "resume") {
		atomicWrite(p.stop, "off");
		stopOn = false;
		freshStop = false;
		hadControl = true;
	}
	let offsetCommitted = false;
	try {
		commitOffset(p.controlOffset, batch.nextOffset);
		offsetCommitted = true;
	} catch (err) {
		logBridgeError(p, "processControlBatch commitOffset", err);
	}
	if (hadControl && offsetCommitted) try {
		writeAck(p, "control", batch.nextOffset, now);
	} catch (err) {
		logBridgeError(p, "processControlBatch writeAck", err);
	}
	return {
		freshStop,
		hadControl
	};
}
/**
* Read-only stop check for `PreToolUse` (which runs outside `bridge.lock`).
*
* Inspects any unread complete `control.jsonl` commands first so a newly appended `stop` record
* blocks tool calls immediately even before `bridge/stop` flips or a lifecycle hook drains controls,
* while ignoring stale stops from ended turns once `bridge/stop` is off, without mutating `control.offset`.
*/
function isStopActiveForPreTool(p, runningTurn) {
	let stopOn = isStopOn(p);
	const batch = peekUnreadJsonl(p.control, p.controlOffset);
	if (!batch.initializedToEnd && batch.records.length > 0) {
		let lastCmd;
		for (const record of batch.records) if (record.cmd === "stop") {
			if (isStaleStopCommand(record.turnId, runningTurn, stopOn)) continue;
			stopOn = true;
			lastCmd = "stop";
		} else if (record.cmd === "resume") {
			stopOn = false;
			lastCmd = "resume";
		}
		if (lastCmd !== void 0) return lastCmd === "stop";
	}
	return stopOn;
}
/**
* Step 3 of deterministic batch precedence: peek unread `inbox.jsonl` lines without committing
* deliverable prompts yet.
*
* Initializes a missing offset and advances past complete rejected/blank lines (without ack), but
* leaves `inbox.offset`, `stop`, and `bridge/ack` untouched until {@link publishInboxDelivery}
* confirms the hook response was written completely.
*/
function peekInboxPrompts(p) {
	const batch = peekUnreadJsonl(p.inbox, p.inboxOffset);
	if (batch.initializedToEnd) {
		commitOffset(p.inboxOffset, batch.nextOffset);
		return;
	}
	if (batch.records.length === 0) {
		if (batch.consumedCompleteBytes) commitOffset(p.inboxOffset, batch.nextOffset);
		return;
	}
	const texts = [];
	for (const record of batch.records) {
		const text = typeof record.text === "string" ? record.text.trim() : "";
		if (text !== "") texts.push(text);
	}
	if (texts.length === 0) {
		commitOffset(p.inboxOffset, batch.nextOffset);
		return;
	}
	return {
		texts,
		nextOffset: batch.nextOffset
	};
}
/** Best-effort Mirror transcript sync that logs errors without replacing a prepared hook response. */
function trySyncTranscript(p, context, sessionId, transcriptPath, overrideBusy, nowMs) {
	try {
		syncTranscript(p, sessionId, transcriptPath, overrideBusy, nowMs);
	} catch (err) {
		logBridgeError(p, `${context} syncTranscript`, err);
	}
}
/** Best-effort `bridge/state.json` write that logs errors without aborting a prepared termination response. */
function tryWriteBridgeState(p, context, state) {
	try {
		writeBridgeState(p, state);
	} catch (err) {
		logBridgeError(p, `${context} writeBridgeState`, err);
	}
}
/**
* Publish an inbox-delivery hook response completely before committing `inbox.offset`, clearing
* `stop`, writing `bridge/ack`, and updating Mirror/state documents.
*
* Guarantees a broken stdout pipe never drops or acknowledges a prompt, an uncommitted cursor is
* never acknowledged, and a Mirror error never replaces a prepared delivery response with `{}`.
*/
function publishInboxDelivery(p, event, stdoutObj, pending, sid, turnId, prevSeq, transcriptPath, hudUp, markOtherClass, deps, now) {
	if (deps.writeStdout) deps.writeStdout(`${JSON.stringify(stdoutObj)}\n`);
	let offsetCommitted = false;
	try {
		commitOffset(p.inboxOffset, pending.nextOffset);
		offsetCommitted = true;
	} catch (err) {
		logBridgeError(p, `${event} commitOffset`, err);
	}
	try {
		atomicWrite(p.stop, "off");
	} catch (err) {
		logBridgeError(p, `${event} clearStop`, err);
	}
	if (offsetCommitted) try {
		writeAck(p, "inbox", pending.nextOffset, now());
	} catch (err) {
		logBridgeError(p, `${event} writeAck`, err);
	}
	if (markOtherClass && hudUp) try {
		atomicWrite(p.toolClass, "other");
	} catch (err) {
		logBridgeError(p, `${event} toolClass`, err);
	}
	tryWriteBridgeState(p, event, {
		busy: true,
		turnId,
		stopped: false,
		sessionId: sid,
		at: now(),
		...prevSeq === void 0 ? {} : { syncSeq: prevSeq }
	});
	if (hudUp) trySyncTranscript(p, event, sid, transcriptPath, true, now());
	return {
		stdout: stdoutObj,
		exitCode: 0,
		...deps.writeStdout ? { stdoutWritten: true } : {}
	};
}
/** Format one or more HUD inbox messages for injection into the Antigravity trajectory. */
function formatInjectedPrompts(texts) {
	return `The user sent this message from the HUD while you were working:\n${texts.join("\n\n")}`;
}
/** Standard stop-termination message displayed in Antigravity when ⏹ Stop halts a loop. */
var STOP_TERMINATE_MESSAGE = "⏹ HUD の停止ボタンが押されたため中断しました。再開するにはチャットまたは HUD ミラーからメッセージを送ってください。";
/**
* Fixed system-level reason returned by `Stop` when unread HUD prompts are queued.
*
* Antigravity injects a `Stop` hook's `reason` in the system role, so the actual user prompt text
* stays unread in `inbox.jsonl` until the continuation's `PreInvocation` injects it as `userMessage`.
*/
var STOP_CONTINUE_REASON = "desktop-walkthrough: unread HUD prompt pending; continue so PreInvocation injects it as a user message.";
/**
* Execute one Antigravity lifecycle hook event against the shared state directory `p`.
*
* @param event - Hook event name (`SessionStart`, `PreInvocation`, `PreToolUse`, `PostToolUse`, `PostInvocation`, `Stop`).
* @param payload - Parsed camelCase JSON payload from stdin.
* @param p - Resolved bridge paths.
* @param deps - Optional clock/sleep/stdout overrides for CLI and deterministic tests.
* @returns Structured stdout payload (`null` for empty stdout) and process exit code.
*/
function handleHookEvent(event, payload, p, deps = {}) {
	const now = deps.now ?? Date.now;
	const sleepMs = deps.sleepMs ?? defaultSleepMs;
	const commitHud = deps.commitPreToolHudState ?? commitPreToolHudState;
	const conversationId = payload.conversationId;
	if (isSubagent(payload)) return passthrough(event);
	if (event === "SessionStart") {
		if (conversationId) appendModLog(p, conversationId, new Date(now()));
		if (isAntigravityOwner(p, conversationId)) {
			clearToolRunning(p);
			if (isHudAlive(p, now())) {
				const existing = readBridgeState(p);
				writeBridgeState(p, {
					busy: false,
					stopped: isStopOn(p),
					sessionId: conversationId,
					at: now(),
					...existing !== void 0 && existing.sessionId === conversationId && existing.syncSeq !== void 0 ? { syncSeq: existing.syncSeq } : {}
				});
				trySyncTranscript(p, event, conversationId, payload.transcriptPath, false, now());
			}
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
		const initialGen = readTrimmed(p.watchGen);
		const started = now();
		const remainingLockTimeoutSec = () => {
			const remainingMs = 105e3 - (now() - started);
			return Math.max(1, Math.min(15, Math.ceil(remainingMs / 1e3)));
		};
		/** Confirm ownership, generation, and Stop atomically under bridge.lock before ever returning deny. */
		const checkStopUnderLock = (denyReason) => {
			let stopCheck;
			try {
				stopCheck = commitHud(p, {
					expectedOwner: sid,
					expectedGen: initialGen,
					nowMs: now(),
					useLiveClock: deps.now === void 0,
					checkTyping: false,
					writeHud: false,
					lockTimeoutSec: remainingLockTimeoutSec(),
					checkAskAbsent: true
				});
			} catch (err) {
				logBridgeError(p, "PreToolUse confirmStop", err);
				return;
			}
			if (stopCheck === "stale_owner") return {
				stdout: null,
				exitCode: 0
			};
			if (stopCheck === "timeout") {
				logBridgeError(p, "PreToolUse confirmStop", "bridge.lock wait timed out");
				return {
					stdout: null,
					exitCode: 0
				};
			}
			if (stopCheck === "stopped") return {
				stdout: {
					decision: "deny",
					reason: denyReason
				},
				exitCode: 0
			};
		};
		if (isStopActiveForPreTool(p, readRunningTurnId(p, sid))) {
			const result = checkStopUnderLock("desktop-walkthrough: the user pressed ⏹ Stop on the HUD. Do not continue; wait for their message.");
			if (result) return result;
		}
		const toolName = payload.toolCall?.name ?? "";
		const args = payload.toolCall?.args ?? {};
		const isGui = isGuiToolCall(toolName, args);
		const toolClass = classifyAntigravityTool(toolName, args);
		while (true) {
			if (isGui) {
				while (shouldWait(p, now())) {
					if (!isSameOwnership(p, sid, initialGen)) return {
						stdout: null,
						exitCode: 0
					};
					if (isStopActiveForPreTool(p, readRunningTurnId(p, sid))) {
						const result = checkStopUnderLock("desktop-walkthrough: stopped from the HUD while waiting.");
						if (result) return result;
					}
					if (now() - started >= TYPING_WAIT_LIMIT_MS) break;
					sleepMs(TYPING_POLL_MS);
				}
				if (!isSameOwnership(p, sid, initialGen)) return {
					stdout: null,
					exitCode: 0
				};
				if (isStopActiveForPreTool(p, readRunningTurnId(p, sid))) {
					const result = checkStopUnderLock("desktop-walkthrough: stopped from the HUD while waiting.");
					if (result) return result;
				}
			}
			if (!isSameOwnership(p, sid, initialGen)) return {
				stdout: null,
				exitCode: 0
			};
			const statusText = showsToolOnBar(toolName, isGui, fs.existsSync(p.ask)) ? maskSecrets(describeAntigravityTool(toolName, args)) : void 0;
			const checkTyping = isGui && now() - started < TYPING_WAIT_LIMIT_MS;
			let commitOutcome = "committed";
			try {
				commitOutcome = commitHud(p, {
					expectedOwner: sid,
					expectedGen: initialGen,
					nowMs: now(),
					useLiveClock: deps.now === void 0,
					checkTyping,
					writeHud: true,
					lockTimeoutSec: remainingLockTimeoutSec(),
					...payload.toolCall?.id ? { toolCallId: payload.toolCall.id } : {},
					...toolClass === void 0 ? {} : { toolClass },
					...statusText === void 0 ? {} : { statusText },
					checkAskAbsent: true
				});
			} catch (err) {
				logBridgeError(p, "PreToolUse commitHud", err);
			}
			if (commitOutcome === "stale_owner") return {
				stdout: null,
				exitCode: 0
			};
			if (commitOutcome === "timeout") {
				logBridgeError(p, "PreToolUse commitHud", "bridge.lock wait timed out");
				return {
					stdout: null,
					exitCode: 0
				};
			}
			if (commitOutcome === "stopped") return {
				stdout: {
					decision: "deny",
					reason: "desktop-walkthrough: the user pressed ⏹ Stop on the HUD. Do not continue; wait for their message."
				},
				exitCode: 0
			};
			if (commitOutcome === "typing" && now() - started < TYPING_WAIT_LIMIT_MS) {
				sleepMs(TYPING_POLL_MS);
				continue;
			}
			break;
		}
		return {
			stdout: null,
			exitCode: 0
		};
	}
	if (event === "PostToolUse") {
		try {
			finishRunningTool(p, payload.toolCall?.id);
		} catch (err) {
			logBridgeError(p, "PostToolUse finishRunningTool", err);
		}
		if (hudUp) trySyncTranscript(p, event, sid, payload.transcriptPath, void 0, now());
		return {
			stdout: null,
			exitCode: 0
		};
	}
	if (event === "PreInvocation") {
		clearToolRunning(p);
		const existing = readBridgeState(p);
		const prevSeq = existing?.sessionId === sid ? existing.syncSeq : void 0;
		const existingTurnId = existing?.sessionId === sid && existing.busy && typeof existing.turnId === "string" && existing.turnId.trim() !== "" ? existing.turnId : void 0;
		const isNewTurn = payload.invocationNum === 0;
		const activeTurnId = isNewTurn ? randomUUID() : existingTurnId ?? randomUUID();
		const stopBeforeControl = isStopOn(p);
		const control = processControlBatch(p, now(), activeTurnId);
		if (isNewTurn && stopBeforeControl && !control.freshStop) {
			atomicWrite(p.stop, "off");
			processControlBatch(p, now(), activeTurnId);
		}
		const pendingInbox = peekInboxPrompts(p);
		if (pendingInbox) return publishInboxDelivery(p, event, { injectSteps: [{ userMessage: formatInjectedPrompts(pendingInbox.texts) }] }, pendingInbox, sid, activeTurnId, prevSeq, payload.transcriptPath, hudUp, isNewTurn, deps, now);
		if (isStopOn(p)) {
			clearToolRunning(p);
			tryWriteBridgeState(p, event, {
				busy: false,
				stopped: true,
				sessionId: sid,
				at: now(),
				...prevSeq === void 0 ? {} : { syncSeq: prevSeq }
			});
			if (hudUp) trySyncTranscript(p, event, sid, payload.transcriptPath, false, now());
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
			turnId: activeTurnId,
			stopped: false,
			sessionId: sid,
			at: now(),
			...prevSeq === void 0 ? {} : { syncSeq: prevSeq }
		});
		if (hudUp) trySyncTranscript(p, event, sid, payload.transcriptPath, true, now());
		return {
			stdout: {},
			exitCode: 0
		};
	}
	const existing = readBridgeState(p);
	const prevSeq = existing?.sessionId === sid ? existing.syncSeq : void 0;
	const runningTurnId = existing?.sessionId === sid && existing.busy && typeof existing.turnId === "string" && existing.turnId.trim() !== "" ? existing.turnId : void 0;
	processControlBatch(p, now(), runningTurnId);
	if (event === "PostInvocation") {
		const pendingInbox = peekInboxPrompts(p);
		if (pendingInbox) return publishInboxDelivery(p, event, {
			injectSteps: [{ userMessage: formatInjectedPrompts(pendingInbox.texts) }],
			terminationBehavior: "force_continue"
		}, pendingInbox, sid, runningTurnId ?? randomUUID(), prevSeq, payload.transcriptPath, hudUp, false, deps, now);
		if (isStopOn(p)) {
			clearToolRunning(p);
			tryWriteBridgeState(p, event, {
				busy: false,
				stopped: true,
				sessionId: sid,
				at: now(),
				...prevSeq === void 0 ? {} : { syncSeq: prevSeq }
			});
			if (hudUp) trySyncTranscript(p, event, sid, payload.transcriptPath, false, now());
			return {
				stdout: {
					injectSteps: [{ errorMessage: { userMessage: STOP_TERMINATE_MESSAGE } }],
					terminationBehavior: "terminate"
				},
				exitCode: 0
			};
		}
		if (hudUp) trySyncTranscript(p, event, sid, payload.transcriptPath, void 0, now());
		return {
			stdout: {},
			exitCode: 0
		};
	}
	if (payload.continuationActive !== true && !isStopOn(p)) {
		if (peekInboxPrompts(p)) {
			writeBridgeState(p, {
				busy: true,
				turnId: runningTurnId ?? randomUUID(),
				stopped: false,
				sessionId: sid,
				at: now(),
				...prevSeq === void 0 ? {} : { syncSeq: prevSeq }
			});
			if (hudUp) trySyncTranscript(p, event, sid, payload.transcriptPath, true, now());
			return {
				stdout: {
					decision: "continue",
					reason: STOP_CONTINUE_REASON
				},
				exitCode: 0
			};
		}
	}
	clearToolRunning(p);
	writeBridgeState(p, {
		busy: false,
		stopped: isStopOn(p),
		sessionId: sid,
		at: now(),
		...prevSeq === void 0 ? {} : { syncSeq: prevSeq }
	});
	if (hudUp) trySyncTranscript(p, event, sid, payload.transcriptPath, false, now());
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
* @param writeStdout - Synchronous output writer (e.g. `writeAllSync(1, text)`).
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
	if (batch.records.length === 0) {
		if (batch.consumedCompleteBytes) commitOffset(p.inboxOffset, batch.nextOffset);
		return { exitCode: 11 };
	}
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
	const warnings = [];
	try {
		atomicWrite(p.stop, "off");
	} catch (err) {
		warnings.push(`watch-inbox: stop write failed: ${String(err)}`);
	}
	try {
		writeAck(p, "inbox", batch.nextOffset, now());
	} catch (err) {
		warnings.push(`watch-inbox: ack write failed: ${String(err)}`);
	}
	if (warnings.length > 0) return {
		exitCode: 0,
		stderr: `${warnings.join("\n")}\n`
	};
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
/** Best-effort fallback `{}` write on error paths where stdout may already be closed. */
function tryWriteEmptyJson() {
	try {
		writeAllSync(1, "{}\n");
	} catch {}
}
function main() {
	const args = process.argv.slice(2);
	const mode = args[0] ?? "";
	const p = resolvePaths();
	if (mode === "watch-claim") {
		const result = handleWatchClaim(p, parseFlag(args, "--owner"), parseFlag(args, "--gen"), (text) => {
			writeAllSync(1, text);
		});
		if (result.stderr) try {
			writeAllSync(2, result.stderr);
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
	} catch {
		logBridgeError(p, `${event} invalid stdin JSON`, "malformed JSON on stdin");
		if (event !== "PreToolUse" && event !== "PostToolUse") tryWriteEmptyJson();
		process.exit(0);
	}
	let stdoutStarted = false;
	try {
		const response = handleHookEvent(event, payload, p, { writeStdout: (text) => {
			stdoutStarted = true;
			writeAllSync(1, text);
		} });
		if (response.stdout !== null && !response.stdoutWritten) {
			stdoutStarted = true;
			writeAllSync(1, `${JSON.stringify(response.stdout)}\n`);
		}
		process.exit(response.exitCode);
	} catch (err) {
		logBridgeError(p, event, err);
		if (!stdoutStarted && event !== "PreToolUse" && event !== "PostToolUse") tryWriteEmptyJson();
		process.exit(0);
	}
}
main();
