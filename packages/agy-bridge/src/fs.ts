/**
 * Shared state-folder paths and atomic file helpers for the Antigravity bridge.
 *
 * Why it exists: StatusHUD polls the state folder every 30–400 ms, so every write from the bridge
 * uses temp-file + atomic rename to guarantee the HUD never reads a half-written JSON document.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import type { BridgePaths, BridgeState } from './types'

/** A HUD heartbeat older than this means the HUD is gone and its typing flag is stale. */
export const HUD_STALE_MS = 8_000

/**
 * Resolve every file path shared between the Antigravity bridge, `scripts/dw`, and `StatusHUD`.
 *
 * @param customHome - Optional state directory override (defaults to `$DW_HOME` or `~/.local/state/desktop-walkthrough`).
 * @returns Absolute paths for the state and bridge files.
 */
export function resolvePaths(customHome?: string): BridgePaths {
  let home: string
  if (customHome && customHome.trim() !== '') {
    home = customHome
  } else if (process.env.DW_HOME && process.env.DW_HOME.trim() !== '') {
    home = process.env.DW_HOME
  } else {
    home = path.join(os.homedir(), '.local', 'state', 'desktop-walkthrough')
  }
  const bridge = path.join(home, 'bridge')
  return {
    home,
    bridge,
    feed: path.join(bridge, 'feed.jsonl'),
    state: path.join(bridge, 'state.json'),
    inbox: path.join(bridge, 'inbox.jsonl'),
    inboxOffset: path.join(bridge, 'inbox.offset'),
    control: path.join(bridge, 'control.jsonl'),
    controlOffset: path.join(bridge, 'control.offset'),
    stop: path.join(bridge, 'stop'),
    owner: path.join(bridge, 'owner'),
    harness: path.join(bridge, 'harness'),
    watchGen: path.join(bridge, 'watch.gen'),
    log: path.join(bridge, 'mod.log'),
    errors: path.join(bridge, 'errors.txt'),
    status: path.join(home, 'status.txt'),
    ask: path.join(home, 'ask.json'),
    typing: path.join(home, 'typing'),
    alive: path.join(home, 'hud.alive'),
    toolClass: path.join(bridge, 'tool-class'),
    toolRunning: path.join(bridge, 'tool-running'),
    toolAt: path.join(bridge, 'tool-at'),
    ack: path.join(bridge, 'ack'),
    mirrorTranscript: path.join(bridge, 'mirror-transcript.json'),
    mirrorLive: path.join(bridge, 'mirror-live.json'),
    transcriptCache: path.join(bridge, 'transcript-cache.json'),
    lock: path.join(bridge, 'bridge.lock'),
  }
}

/**
 * Atomically replace `targetPath` with `content` via a sibling temp file and rename.
 *
 * @param targetPath - Destination file path.
 * @param content - UTF-8 text to write.
 * @param mode - Optional file permissions (default `0o600` for bridge files).
 */
export function atomicWrite(targetPath: string, content: string, mode = 0o600): void {
  const dir = path.dirname(targetPath)
  fs.mkdirSync(dir, { recursive: true })
  const tmp = `${targetPath}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 8)}`
  try {
    fs.writeFileSync(tmp, content, { encoding: 'utf8', mode })
    fs.renameSync(tmp, targetPath)
  } catch (err) {
    try {
      fs.unlinkSync(tmp)
    } catch {
      // Best-effort cleanup of temp file; preserve the original write/rename error
    }
    throw err
  }
}

/** Low-level synchronous write signature matching `fs.writeSync(fd, buf, offset, length)`. */
export type SyncFdWriter = (fd: number, buffer: Buffer, offset: number, length: number) => number

const EAGAIN_MAX_RETRIES = 200
const EAGAIN_WAIT_MS = 5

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
export function writeAllSync(fd: number, text: string, writeFn: SyncFdWriter = fs.writeSync): void {
  const buf = Buffer.from(text, 'utf8')
  let offset = 0
  let eagainRetries = 0
  const waitArr = new Int32Array(new SharedArrayBuffer(4))
  while (offset < buf.length) {
    let written: number
    try {
      written = writeFn(fd, buf, offset, buf.length - offset)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code
      if (code === 'EINTR') continue
      if ((code === 'EAGAIN' || code === 'EWOULDBLOCK') && eagainRetries < EAGAIN_MAX_RETRIES) {
        eagainRetries += 1
        Atomics.wait(waitArr, 0, 0, EAGAIN_WAIT_MS)
        continue
      }
      throw err
    }
    if (written <= 0) {
      throw new Error(`short write on fd ${fd}: wrote ${offset} of ${buf.length} bytes`)
    }
    offset += written
    eagainRetries = 0
  }
}

/** Read trimmed UTF-8 text from `filePath`, or empty string when missing/unreadable. */
export function readTrimmed(filePath: string): string {
  try {
    return fs.readFileSync(filePath, 'utf8').trim()
  } catch {
    return ''
  }
}

/** Parse a JSON file, returning `undefined` if missing or malformed. */
export function readJson<T>(filePath: string): T | undefined {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T
  } catch {
    return undefined
  }
}

/** True while a HUD is alive: it rewrites `hud.alive` every second. */
export function isHudAlive(p: BridgePaths, now = Date.now()): boolean {
  try {
    const stat = fs.statSync(p.alive)
    return now - stat.mtimeMs < HUD_STALE_MS
  } catch {
    return false
  }
}

/** True when `bridge/stop` is explicitly `"on"`. */
export function isStopOn(p: BridgePaths): boolean {
  return readTrimmed(p.stop) === 'on'
}

/** True while a live HUD holds the `typing` flag (user typing in the Mirror input box). */
export function shouldWait(p: BridgePaths, now = Date.now()): boolean {
  if (!fs.existsSync(p.typing)) return false
  return isHudAlive(p, now)
}

/** True when `conversationId` is the registered owner and the active harness is `antigravity`. */
export function isAntigravityOwner(p: BridgePaths, conversationId: string | undefined): boolean {
  if (!conversationId) return false
  const owner = readTrimmed(p.owner)
  if (owner === '' || owner !== conversationId) return false
  const harness = readTrimmed(p.harness)
  // Empty harness defaults to non-Antigravity (legacy Claude Code `dw start` writes no harness file).
  return harness === 'antigravity'
}

/** True when `conversationId` still owns the Antigravity walkthrough under the same `watch.gen` generation. */
export function isSameOwnership(p: BridgePaths, expectedOwner: string, expectedGen: string): boolean {
  return isAntigravityOwner(p, expectedOwner) && readTrimmed(p.watchGen) === expectedGen
}

/** Payload for the short `bridge.lock`-protected `PreToolUse` check and HUD state commit. */
export interface PreToolHudWrite {
  expectedOwner: string
  expectedGen: string
  nowMs: number
  /** When true, evaluate heartbeat age against the live clock read AFTER acquiring `bridge.lock`. */
  useLiveClock: boolean
  /** When true (GUI command within typing-wait budget), return `'typing'` if live HUD holds the typing flag. */
  checkTyping: boolean
  /** When false, only validate ownership + Stop under `bridge.lock` without writing HUD files. */
  writeHud?: boolean
  /** Maximum seconds to wait for `bridge.lock` before returning `'timeout'` (0 = unbounded). */
  lockTimeoutSec?: number
  /** Tool call identifier from Antigravity hook payload, used to pop matching call from `bridge/tool-running`. */
  toolCallId?: string
  toolClass?: string
  statusText?: string
  checkAskAbsent: boolean
}

/** Result of a `bridge.lock`-protected `PreToolUse` ownership/Stop/typing check and optional HUD stamp. */
export type PreToolCommitResult = 'committed' | 'stopped' | 'typing' | 'stale_owner' | 'timeout'

const PRETOOL_COMMIT_PERL = `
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
`

/**
 * Revalidate ownership, generation, stop state, heartbeat age, and optional typing flag under a
 * deadline-bounded kernel `flock(2)` on `bridge.lock`, then optionally stamp `tool-at`, `tool-class`,
 * and `status.txt`.
 *
 * Returns `'stopped'` only when Stop is active for the still-owning `(owner, watch.gen)` pair,
 * `'stale_owner'` after a takeover, `'typing'` when a GUI tool must return to its bounded wait,
 * `'timeout'` when the lock wait budget expired, or `'committed'` otherwise.
 */
export function commitPreToolHudState(p: BridgePaths, write: PreToolHudWrite): PreToolCommitResult {
  fs.mkdirSync(p.bridge, { recursive: true })
  const writeHud = write.writeHud !== false
  const hasStatus = writeHud && write.statusText !== undefined
  const lockTimeoutSec =
    typeof write.lockTimeoutSec === 'number' &&
    Number.isFinite(write.lockTimeoutSec) &&
    write.lockTimeoutSec > 0
      ? Math.max(1, Math.ceil(write.lockTimeoutSec))
      : 0
  try {
    execFileSync(
      'perl',
      [
        '-e',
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
        write.useLiveClock ? '1' : '0',
        write.checkTyping ? '1' : '0',
        writeHud ? '1' : '0',
        String(lockTimeoutSec),
        write.toolCallId ?? '',
        write.toolClass ?? '',
        hasStatus ? '1' : '0',
        write.checkAskAbsent ? '1' : '0',
      ],
      {
        input: hasStatus ? Buffer.from(write.statusText!, 'utf8') : Buffer.alloc(0),
        stdio: ['pipe', 'ignore', 'pipe'],
        ...(lockTimeoutSec > 0 ? { timeout: (lockTimeoutSec + 2) * 1000 } : {}),
      },
    )
    return 'committed'
  } catch (err) {
    const e = err as { status?: number; code?: string; killed?: boolean } | null
    if (e?.status === 42) return 'stopped'
    if (e?.status === 43) return 'typing'
    if (e?.status === 44 || e?.code === 'ETIMEDOUT' || e?.killed === true) return 'timeout'
    if (e?.status === 45) return 'stale_owner'
    throw err
  }
}

/** Read current `bridge/state.json` if present and valid. */
export function readBridgeState(p: BridgePaths): BridgeState | undefined {
  return readJson<BridgeState>(p.state)
}

/** Write `bridge/state.json` atomically (always advertising `tools: true`). */
export function writeBridgeState(p: BridgePaths, state: BridgeState): void {
  atomicWrite(p.state, JSON.stringify({ ...state, tools: true }))
}

interface RunningToolDoc {
  count: number
  class: string
  startedAt: number
  calls?: { id?: string; class: string; startedAt: number }[]
}

/**
 * Remove one finished tool call from `bridge/tool-running` (deleting the file once none remain).
 *
 * Called under `bridge.lock` by `PostToolUse`.
 */
export function finishRunningTool(p: BridgePaths, toolCallId?: string): void {
  const existing = readJson<RunningToolDoc>(p.toolRunning)
  if (!existing) return
  const calls = Array.isArray(existing.calls) ? [...existing.calls] : []
  if (calls.length === 0) {
    clearToolRunning(p)
    return
  }
  let idx = -1
  if (toolCallId && toolCallId !== '') {
    for (let i = calls.length - 1; i >= 0; i -= 1) {
      if (calls[i]?.id === toolCallId) {
        idx = i
        break
      }
    }
    // Never pop an unrelated running tool carrying a different non-empty id; only fall back to an untagged entry.
    if (idx < 0) {
      for (let i = calls.length - 1; i >= 0; i -= 1) {
        if (!calls[i]?.id) {
          idx = i
          break
        }
      }
    }
    if (idx < 0) return
  } else {
    idx = calls.length - 1
  }
  calls.splice(idx, 1)
  const latest = calls[calls.length - 1]
  if (!latest) {
    clearToolRunning(p)
    return
  }
  atomicWrite(
    p.toolRunning,
    JSON.stringify({ count: calls.length, class: latest.class, startedAt: latest.startedAt, calls }),
  )
}

/** Remove `bridge/tool-running` if present (called on turn end, stop, or session start). */
export function clearToolRunning(p: BridgePaths): void {
  try {
    fs.unlinkSync(p.toolRunning)
  } catch {
    // Missing file is the desired state
  }
}

/** Record an acknowledgement in `bridge/ack` so `Pending.swift` can advance delivery progress. */
export function writeAck(p: BridgePaths, kind: 'inbox' | 'control', offset?: number, now = Date.now()): void {
  const payload = offset === undefined ? { kind, at: now } : { kind, at: now, offset }
  atomicWrite(p.ack, JSON.stringify(payload))
}

/** Append one session-load line to `bridge/mod.log` (keeping the newest 50 lines). */
export function appendModLog(p: BridgePaths, conversationId: string, now = new Date()): void {
  let lines: string[] = []
  try {
    lines = fs
      .readFileSync(p.log, 'utf8')
      .split('\n')
      .filter((line) => line !== '')
  } catch {
    lines = []
  }
  lines.push(`${now.toISOString()} ${conversationId}`)
  atomicWrite(p.log, `${lines.slice(-50).join('\n')}\n`)
}

/** Record an unexpected bridge error without throwing and disrupting the agent loop. */
export function logBridgeError(p: BridgePaths, context: string, error: unknown): void {
  try {
    fs.mkdirSync(p.bridge, { recursive: true })
    fs.appendFileSync(p.errors, `${new Date().toISOString()} [agy-bridge] ${context}: ${String(error)}\n`)
  } catch {
    // Last-resort silence: error logging must never break tool execution
  }
}
