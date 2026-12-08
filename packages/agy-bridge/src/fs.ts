/**
 * Shared state-folder paths and atomic file helpers for the Antigravity bridge.
 *
 * Why it exists: StatusHUD polls the state folder every 30–400 ms, so every write from the bridge
 * uses temp-file + atomic rename to guarantee the HUD never reads a half-written JSON document.
 */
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
    toolAt: path.join(bridge, 'tool-at'),
    ack: path.join(bridge, 'ack'),
    mirrorTranscript: path.join(bridge, 'mirror-transcript.json'),
    mirrorLive: path.join(bridge, 'mirror-live.json'),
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
  fs.writeFileSync(tmp, content, { encoding: 'utf8', mode })
  fs.renameSync(tmp, targetPath)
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

/** Read current `bridge/state.json` if present and valid. */
export function readBridgeState(p: BridgePaths): BridgeState | undefined {
  return readJson<BridgeState>(p.state)
}

/** Write `bridge/state.json` atomically. */
export function writeBridgeState(p: BridgePaths, state: BridgeState): void {
  atomicWrite(p.state, JSON.stringify(state))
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
