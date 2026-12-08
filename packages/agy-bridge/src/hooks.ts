/**
 * Antigravity lifecycle hook handlers and locked `dw watch-inbox` claim handler.
 *
 * Every state-mutating lifecycle hook (`SessionStart`, `PreInvocation`, `PostToolUse`,
 * `PostInvocation`, `Stop`) and `watch-claim` executes while holding kernel `flock(2)` on
 * `bridge/bridge.lock`, serializing inbox/control cursor updates, stop transitions, and Mirror writes.
 */
import fs from 'node:fs'

import { maskSecrets } from '../../../hooks/secrets'
import { classifyAntigravityTool, describeAntigravityTool, isGuiToolCall, showsToolOnBar } from './classify'
import { commitOffset, peekUnreadJsonl } from './cursor'
import {
  appendModLog,
  atomicWrite,
  isAntigravityOwner,
  isHudAlive,
  isStopOn,
  readBridgeState,
  readTrimmed,
  shouldWait,
  writeAck,
  writeBridgeState,
} from './fs'
import { syncTranscript } from './transcript'
import type { AntigravityHookPayload, BridgePaths, HookEventName, HookResponse } from './types'

/** Maximum seconds `PreToolUse` waits while the user is typing in the HUD (leaves margin under 120 s hook timeout). */
const TYPING_WAIT_LIMIT_MS = 90_000
const TYPING_POLL_MS = 500

/** Optional dependencies injected by tests (clock and sleep). */
export interface HookRuntimeDeps {
  now?: () => number
  sleepMs?: (ms: number) => void
}

/** Synchronous sleep using Atomics.wait (zero CPU spin, works cleanly in Node CLI). */
function defaultSleepMs(ms: number): void {
  const sab = new SharedArrayBuffer(4)
  Atomics.wait(new Int32Array(sab), 0, 0, Math.max(0, ms))
}

/** True when this hook invocation comes from a subagent rather than the root conversation. */
function isSubagent(payload: AntigravityHookPayload): boolean {
  return (
    typeof payload.rootConversationId === 'string' &&
    payload.rootConversationId !== '' &&
    typeof payload.conversationId === 'string' &&
    payload.conversationId !== '' &&
    payload.conversationId !== payload.rootConversationId
  )
}

/** Empty passthrough response per event contract: `PreToolUse`/`PostToolUse` MUST emit empty stdout. */
function passthrough(event: HookEventName): HookResponse {
  if (event === 'PreToolUse' || event === 'PostToolUse') {
    return { stdout: null, exitCode: 0 }
  }
  return { stdout: {}, exitCode: 0 }
}

/** Outcome of Step 1 (processing unread `control.jsonl` entries in file order). */
interface ControlBatchResult {
  /** True when the last control entry in this batch was `stop` (not followed by `resume`). */
  freshStop: boolean
  /** True when at least one valid control command was processed. */
  hadControl: boolean
}

/**
 * Step 1 of deterministic batch precedence: apply all unread `control.jsonl` entries in file order.
 * Last entry wins; commits offset and writes `bridge/ack` (`kind: "control"`) if any were read.
 */
function processControlBatch(p: BridgePaths, now: number): ControlBatchResult {
  const batch = peekUnreadJsonl(p.control, p.controlOffset)
  if (batch.initializedToEnd) {
    commitOffset(p.controlOffset, batch.nextOffset)
    return { freshStop: false, hadControl: false }
  }
  if (batch.records.length === 0) {
    return { freshStop: false, hadControl: false }
  }
  let freshStop = false
  let hadControl = false
  for (const record of batch.records) {
    if (record.cmd === 'stop') {
      atomicWrite(p.stop, 'on')
      freshStop = true
      hadControl = true
    } else if (record.cmd === 'resume') {
      atomicWrite(p.stop, 'off')
      freshStop = false
      hadControl = true
    }
  }
  commitOffset(p.controlOffset, batch.nextOffset)
  if (hadControl) {
    writeAck(p, 'control', batch.nextOffset, now)
  }
  return { freshStop, hadControl }
}

/**
 * Step 3 of deterministic batch precedence: consume unread `inbox.jsonl` lines only when delivery is allowed.
 * Returns collected prompt texts and commits offset + `bridge/ack` (`kind: "inbox"`).
 */
function consumeInboxBatch(p: BridgePaths, now: number): string[] {
  const batch = peekUnreadJsonl(p.inbox, p.inboxOffset)
  if (batch.initializedToEnd) {
    commitOffset(p.inboxOffset, batch.nextOffset)
    return []
  }
  if (batch.records.length === 0) {
    return []
  }
  const texts: string[] = []
  for (const record of batch.records) {
    const text = typeof record.text === 'string' ? record.text.trim() : ''
    if (text !== '') texts.push(text)
  }
  commitOffset(p.inboxOffset, batch.nextOffset)
  if (texts.length > 0) {
    // Speaking lifts a stop, matching `hooks/register.ts`.
    atomicWrite(p.stop, 'off')
    writeAck(p, 'inbox', batch.nextOffset, now)
  }
  return texts
}

/** Format one or more HUD inbox messages for injection into the Antigravity trajectory. */
function formatInjectedPrompts(texts: readonly string[]): string {
  const joined = texts.join('\n\n')
  return `The user sent this message from the HUD while you were working:\n${joined}`
}

/** Standard stop-termination message displayed in Antigravity when ⏹ Stop halts a loop. */
const STOP_TERMINATE_MESSAGE =
  '⏹ HUD の停止ボタンが押されたため中断しました。再開するにはチャットまたは HUD ミラーからメッセージを送ってください。'

/**
 * Execute one Antigravity lifecycle hook event against the shared state directory `p`.
 *
 * @param event - Hook event name (`SessionStart`, `PreInvocation`, `PreToolUse`, `PostToolUse`, `PostInvocation`, `Stop`).
 * @param payload - Parsed camelCase JSON payload from stdin.
 * @param p - Resolved bridge paths.
 * @param deps - Optional clock/sleep overrides for deterministic tests.
 * @returns Structured stdout payload (`null` for empty stdout) and process exit code.
 */
export function handleHookEvent(
  event: HookEventName,
  payload: AntigravityHookPayload,
  p: BridgePaths,
  deps: HookRuntimeDeps = {},
): HookResponse {
  const now = deps.now ?? Date.now
  const sleepMs = deps.sleepMs ?? defaultSleepMs
  const conversationId = payload.conversationId

  // Never gate or overwrite bridge state from subagents.
  if (isSubagent(payload)) {
    return passthrough(event)
  }

  if (event === 'SessionStart') {
    if (conversationId) {
      appendModLog(p, conversationId, new Date(now()))
    }
    if (isAntigravityOwner(p, conversationId) && isHudAlive(p, now())) {
      const existing = readBridgeState(p)
      writeBridgeState(p, {
        busy: false,
        stopped: isStopOn(p),
        sessionId: conversationId!,
        at: now(),
        ...(existing !== undefined && existing.sessionId === conversationId && existing.syncSeq !== undefined
          ? { syncSeq: existing.syncSeq }
          : {}),
      })
      syncTranscript(p, conversationId!, payload.transcriptPath, false, now())
    }
    return { stdout: {}, exitCode: 0 }
  }

  // Re-verify active ownership (protects against delayed hooks after `dw end` or harness switch).
  if (!isAntigravityOwner(p, conversationId)) {
    return passthrough(event)
  }
  const sid = conversationId!
  const hudUp = isHudAlive(p, now())

  if (event === 'PreToolUse') {
    if (isStopOn(p)) {
      return {
        stdout: {
          decision: 'deny',
          reason:
            'desktop-walkthrough: the user pressed ⏹ Stop on the HUD. Do not continue; wait for their message.',
        },
        exitCode: 0,
      }
    }
    const toolName = payload.toolCall?.name ?? ''
    const args = payload.toolCall?.args ?? {}
    const isGui = isGuiToolCall(toolName, args)
    if (isGui) {
      const started = now()
      while (shouldWait(p, now())) {
        if (isStopOn(p)) {
          return {
            stdout: {
              decision: 'deny',
              reason: 'desktop-walkthrough: stopped from the HUD while waiting.',
            },
            exitCode: 0,
          }
        }
        if (now() - started >= TYPING_WAIT_LIMIT_MS) break
        sleepMs(TYPING_POLL_MS)
      }
      if (isStopOn(p)) {
        return {
          stdout: {
            decision: 'deny',
            reason: 'desktop-walkthrough: stopped from the HUD while waiting.',
          },
          exitCode: 0,
        }
      }
    }
    if (isHudAlive(p, now())) {
      atomicWrite(p.toolAt, String(now()))
      const toolClass = classifyAntigravityTool(toolName, args)
      if (toolClass !== undefined) {
        atomicWrite(p.toolClass, toolClass)
      }
      if (showsToolOnBar(toolName, isGui, fs.existsSync(p.ask))) {
        atomicWrite(p.status, maskSecrets(describeAntigravityTool(toolName, args)))
      }
    }
    // CRITICAL: empty stdout passes through without overriding Antigravity permission prompts.
    return { stdout: null, exitCode: 0 }
  }

  if (event === 'PostToolUse') {
    if (hudUp) {
      syncTranscript(p, sid, payload.transcriptPath, undefined, now())
    }
    return { stdout: null, exitCode: 0 }
  }

  // Deterministic 4-step precedence for PreInvocation / PostInvocation / Stop
  const control = processControlBatch(p, now())

  if (event === 'PreInvocation') {
    const isNewTurn = payload.invocationNum === 0
    // Step 2: a fresh user prompt from Antigravity chat lifts any pre-existing stop from an earlier turn
    if (isNewTurn && !control.freshStop && isStopOn(p)) {
      atomicWrite(p.stop, 'off')
    }
    // Step 3: unread HUD inbox prompts lift stop and inject into this invocation
    const prompts = consumeInboxBatch(p, now())
    const existing = readBridgeState(p)
    const prevSeq = existing?.sessionId === sid ? existing.syncSeq : undefined

    // Step 4: decide terminate vs continue
    if (prompts.length > 0) {
      if (isNewTurn && hudUp) atomicWrite(p.toolClass, 'other')
      writeBridgeState(p, {
        busy: true,
        stopped: false,
        sessionId: sid,
        at: now(),
        ...(prevSeq === undefined ? {} : { syncSeq: prevSeq }),
      })
      if (hudUp) syncTranscript(p, sid, payload.transcriptPath, true, now())
      return {
        stdout: {
          injectSteps: [{ userMessage: formatInjectedPrompts(prompts) }],
        },
        exitCode: 0,
      }
    }
    if (isStopOn(p)) {
      writeBridgeState(p, {
        busy: false,
        stopped: true,
        sessionId: sid,
        at: now(),
        ...(prevSeq === undefined ? {} : { syncSeq: prevSeq }),
      })
      if (hudUp) syncTranscript(p, sid, payload.transcriptPath, false, now())
      return {
        stdout: {
          injectSteps: [{ errorMessage: { userMessage: STOP_TERMINATE_MESSAGE } }],
          terminationBehavior: 'terminate',
        },
        exitCode: 0,
      }
    }

    if (isNewTurn && hudUp) {
      atomicWrite(p.toolClass, 'other')
    }
    writeBridgeState(p, {
      busy: true,
      stopped: false,
      sessionId: sid,
      at: now(),
      ...(prevSeq === undefined ? {} : { syncSeq: prevSeq }),
    })
    if (hudUp) syncTranscript(p, sid, payload.transcriptPath, true, now())
    return { stdout: {}, exitCode: 0 }
  }

  if (event === 'PostInvocation') {
    const prompts = consumeInboxBatch(p, now())
    const existing = readBridgeState(p)
    const prevSeq = existing?.sessionId === sid ? existing.syncSeq : undefined

    if (prompts.length > 0) {
      writeBridgeState(p, {
        busy: true,
        stopped: false,
        sessionId: sid,
        at: now(),
        ...(prevSeq === undefined ? {} : { syncSeq: prevSeq }),
      })
      if (hudUp) syncTranscript(p, sid, payload.transcriptPath, true, now())
      return {
        stdout: {
          injectSteps: [{ userMessage: formatInjectedPrompts(prompts) }],
          terminationBehavior: 'force_continue',
        },
        exitCode: 0,
      }
    }
    if (isStopOn(p)) {
      writeBridgeState(p, {
        busy: false,
        stopped: true,
        sessionId: sid,
        at: now(),
        ...(prevSeq === undefined ? {} : { syncSeq: prevSeq }),
      })
      if (hudUp) syncTranscript(p, sid, payload.transcriptPath, false, now())
      return {
        stdout: {
          injectSteps: [{ errorMessage: { userMessage: STOP_TERMINATE_MESSAGE } }],
          terminationBehavior: 'terminate',
        },
        exitCode: 0,
      }
    }
    if (hudUp) syncTranscript(p, sid, payload.transcriptPath, undefined, now())
    return { stdout: {}, exitCode: 0 }
  }

  // Stop event
  const existing = readBridgeState(p)
  const prevSeq = existing?.sessionId === sid ? existing.syncSeq : undefined
  const canContinue = payload.continuationActive !== true && !isStopOn(p)
  // Step 3: only consume inbox when Stop is actually allowed to continue; otherwise leave unread for watch-inbox.
  if (canContinue) {
    const prompts = consumeInboxBatch(p, now())
    if (prompts.length > 0) {
      writeBridgeState(p, {
        busy: true,
        stopped: false,
        sessionId: sid,
        at: now(),
        ...(prevSeq === undefined ? {} : { syncSeq: prevSeq }),
      })
      if (hudUp) syncTranscript(p, sid, payload.transcriptPath, true, now())
      return {
        stdout: {
          decision: 'continue',
          reason: formatInjectedPrompts(prompts),
        },
        exitCode: 0,
      }
    }
  }

  writeBridgeState(p, {
    busy: false,
    stopped: isStopOn(p),
    sessionId: sid,
    at: now(),
    ...(prevSeq === undefined ? {} : { syncSeq: prevSeq }),
  })
  if (hudUp) syncTranscript(p, sid, payload.transcriptPath, false, now())
  return { stdout: {}, exitCode: 0 }
}

/** Result of one locked `watch-claim` probe invoked by `dw watch-inbox`. */
export interface WatchClaimResult {
  /**
   * - `0`: message delivered to stdout, offset advanced, stop cleared, ack written.
   * - `2`: walkthrough ended or ownership/generation/harness changed — watcher must exit.
   * - `11`: still idle with no unread prompt, or session is currently busy — watcher keeps polling.
   * - `1`: output write failed (e.g. broken pipe) — offset was NOT advanced.
   */
  exitCode: 0 | 1 | 2 | 11
  /** Optional status message (printed on stderr for `2` or `1`). */
  stderr?: string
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
export function handleWatchClaim(
  p: BridgePaths,
  expectedOwner: string,
  expectedGen: string,
  writeStdout: (text: string) => void,
  now: () => number = Date.now,
): WatchClaimResult {
  const owner = readTrimmed(p.owner)
  const harness = readTrimmed(p.harness)
  const gen = readTrimmed(p.watchGen)

  if (
    harness !== 'antigravity' ||
    owner === '' ||
    owner !== expectedOwner ||
    gen === '' ||
    gen !== expectedGen
  ) {
    return { exitCode: 2, stderr: 'watch-inbox: ended (walkthrough closed or owner changed)\n' }
  }
  if (!isHudAlive(p, now())) {
    return { exitCode: 2, stderr: 'watch-inbox: ended (HUD is not running)\n' }
  }

  // Defer to hook injection while a turn is running (or before state.json matches this owner).
  const state = readBridgeState(p)
  if (!state || state.sessionId !== expectedOwner || state.busy) {
    return { exitCode: 11 }
  }

  const batch = peekUnreadJsonl(p.inbox, p.inboxOffset)
  if (batch.initializedToEnd) {
    commitOffset(p.inboxOffset, batch.nextOffset)
    return { exitCode: 11 }
  }
  if (batch.records.length === 0) {
    return { exitCode: 11 }
  }

  const texts: string[] = []
  for (const record of batch.records) {
    const text = typeof record.text === 'string' ? record.text.trim() : ''
    if (text !== '') texts.push(text)
  }
  if (texts.length === 0) {
    // Advance past blank/malformed lines so they do not spin forever.
    commitOffset(p.inboxOffset, batch.nextOffset)
    return { exitCode: 11 }
  }

  const output = `${texts.join('\n\n')}\n`
  try {
    // Strict order: flush stdout first -> commit offset -> lift stop -> write ack.
    writeStdout(output)
  } catch (err) {
    return { exitCode: 1, stderr: `watch-inbox: stdout write failed: ${String(err)}\n` }
  }

  commitOffset(p.inboxOffset, batch.nextOffset)
  atomicWrite(p.stop, 'off')
  writeAck(p, 'inbox', batch.nextOffset, now())
  return { exitCode: 0 }
}
