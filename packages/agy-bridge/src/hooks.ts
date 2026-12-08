/**
 * Antigravity lifecycle hook handlers and locked `dw watch-inbox` claim handler.
 *
 * Every state-mutating lifecycle hook (`SessionStart`, `PreInvocation`, `PostToolUse`,
 * `PostInvocation`, `Stop`) and `watch-claim` executes while holding kernel `flock(2)` on
 * `bridge/bridge.lock`, serializing inbox/control cursor updates, stop transitions, and Mirror writes.
 */
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'

import { maskSecrets } from '../../../hooks/secrets'
import { classifyAntigravityTool, describeAntigravityTool, isGuiToolCall, showsToolOnBar } from './classify'
import { commitOffset, peekUnreadJsonl } from './cursor'
import {
  appendModLog,
  atomicWrite,
  clearToolRunning,
  commitPreToolHudState,
  finishRunningTool,
  isAntigravityOwner,
  isHudAlive,
  isSameOwnership,
  isStopOn,
  logBridgeError,
  type PreToolCommitResult,
  type PreToolHudWrite,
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
const TYPING_POLL_MS = 200

/** Optional dependencies injected by tests or CLI (clock, sleep, stdout flush, locked PreTool HUD commit). */
export interface HookRuntimeDeps {
  now?: () => number
  sleepMs?: (ms: number) => void
  writeStdout?: (text: string) => void
  commitPreToolHudState?: (p: BridgePaths, write: PreToolHudWrite) => PreToolCommitResult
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
 * True when a `control.jsonl` stop record belongs to an ended turn after `bridge/stop` is already off.
 *
 * Mirrors `isStaleStopCommand` in `hooks/register.ts`: records without `turnId` or arriving while
 * `bridge/stop` is still `"on"` are never dropped.
 */
export function isStaleStopCommand(
  cmdTurnId: unknown,
  runningTurn: string | undefined,
  stopOn: boolean,
): boolean {
  if (stopOn) return false
  if (typeof cmdTurnId !== 'string' || cmdTurnId.trim() === '') return false
  return cmdTurnId !== runningTurn
}

/** Read the currently running turn's `turnId` from `bridge/state.json` when this session is busy. */
function readRunningTurnId(p: BridgePaths, sid: string): string | undefined {
  const state = readBridgeState(p)
  if (!state || state.sessionId !== sid || !state.busy) return undefined
  return typeof state.turnId === 'string' && state.turnId.trim() !== '' ? state.turnId : undefined
}

/**
 * Step 1 of deterministic batch precedence: apply all unread `control.jsonl` entries in file order.
 * Last entry wins; drops stale `stop` entries whose `turnId` does not match `runningTurn` once
 * `bridge/stop` is off; commits offset and writes `bridge/ack` (`kind: "control"`) if any applied.
 */
function processControlBatch(
  p: BridgePaths,
  now: number,
  runningTurn: string | undefined,
): ControlBatchResult {
  const batch = peekUnreadJsonl(p.control, p.controlOffset)
  if (batch.initializedToEnd) {
    commitOffset(p.controlOffset, batch.nextOffset)
    return { freshStop: false, hadControl: false }
  }
  if (batch.records.length === 0) {
    // Advance past complete malformed/non-object lines without emitting an ack.
    if (batch.consumedCompleteBytes) {
      commitOffset(p.controlOffset, batch.nextOffset)
    }
    return { freshStop: false, hadControl: false }
  }
  let stopOn = isStopOn(p)
  let freshStop = false
  let hadControl = false
  for (const record of batch.records) {
    if (record.cmd === 'stop') {
      if (isStaleStopCommand(record.turnId, runningTurn, stopOn)) {
        continue
      }
      atomicWrite(p.stop, 'on')
      stopOn = true
      freshStop = true
      hadControl = true
    } else if (record.cmd === 'resume') {
      atomicWrite(p.stop, 'off')
      stopOn = false
      freshStop = false
      hadControl = true
    }
  }
  // Preserve applied Stop even if committing control.offset fails; leave record unread and skip ack.
  let offsetCommitted = false
  try {
    commitOffset(p.controlOffset, batch.nextOffset)
    offsetCommitted = true
  } catch (err) {
    logBridgeError(p, 'processControlBatch commitOffset', err)
  }
  if (hadControl && offsetCommitted) {
    // Best-effort ack: an ack write failure after committing stop must never cancel Stop termination.
    try {
      writeAck(p, 'control', batch.nextOffset, now)
    } catch (err) {
      logBridgeError(p, 'processControlBatch writeAck', err)
    }
  }
  return { freshStop, hadControl }
}

/**
 * Read-only stop check for `PreToolUse` (which runs outside `bridge.lock`).
 *
 * Inspects any unread complete `control.jsonl` commands first so a newly appended `stop` record
 * blocks tool calls immediately even before `bridge/stop` flips or a lifecycle hook drains controls,
 * while ignoring stale stops from ended turns once `bridge/stop` is off, without mutating `control.offset`.
 */
function isStopActiveForPreTool(p: BridgePaths, runningTurn: string | undefined): boolean {
  let stopOn = isStopOn(p)
  const batch = peekUnreadJsonl(p.control, p.controlOffset)
  if (!batch.initializedToEnd && batch.records.length > 0) {
    let lastCmd: 'stop' | 'resume' | undefined
    for (const record of batch.records) {
      if (record.cmd === 'stop') {
        if (isStaleStopCommand(record.turnId, runningTurn, stopOn)) continue
        stopOn = true
        lastCmd = 'stop'
      } else if (record.cmd === 'resume') {
        stopOn = false
        lastCmd = 'resume'
      }
    }
    if (lastCmd !== undefined) {
      return lastCmd === 'stop'
    }
  }
  return stopOn
}

/** Peeked unread inbox prompts ready to inject, pending stdout flush before committing cursor/ack. */
interface PendingInboxBatch {
  texts: string[]
  nextOffset: number
}

/**
 * Step 3 of deterministic batch precedence: peek unread `inbox.jsonl` lines without committing
 * deliverable prompts yet.
 *
 * Initializes a missing offset and advances past complete rejected/blank lines (without ack), but
 * leaves `inbox.offset`, `stop`, and `bridge/ack` untouched until {@link publishInboxDelivery}
 * confirms the hook response was written completely.
 */
function peekInboxPrompts(p: BridgePaths): PendingInboxBatch | undefined {
  const batch = peekUnreadJsonl(p.inbox, p.inboxOffset)
  if (batch.initializedToEnd) {
    commitOffset(p.inboxOffset, batch.nextOffset)
    return undefined
  }
  if (batch.records.length === 0) {
    if (batch.consumedCompleteBytes) {
      commitOffset(p.inboxOffset, batch.nextOffset)
    }
    return undefined
  }
  const texts: string[] = []
  for (const record of batch.records) {
    const text = typeof record.text === 'string' ? record.text.trim() : ''
    if (text !== '') texts.push(text)
  }
  if (texts.length === 0) {
    // Advance past valid JSON objects with empty text so they do not spin forever (no ack).
    commitOffset(p.inboxOffset, batch.nextOffset)
    return undefined
  }
  return { texts, nextOffset: batch.nextOffset }
}

/** Best-effort Mirror transcript sync that logs errors without replacing a prepared hook response. */
function trySyncTranscript(
  p: BridgePaths,
  context: string,
  sessionId: string,
  transcriptPath: string | undefined,
  overrideBusy: boolean | undefined,
  nowMs: number,
): void {
  try {
    syncTranscript(p, sessionId, transcriptPath, overrideBusy, nowMs)
  } catch (err) {
    logBridgeError(p, `${context} syncTranscript`, err)
  }
}

/** Best-effort `bridge/state.json` write that logs errors without aborting a prepared termination response. */
function tryWriteBridgeState(
  p: BridgePaths,
  context: string,
  state: Parameters<typeof writeBridgeState>[1],
): void {
  try {
    writeBridgeState(p, state)
  } catch (err) {
    logBridgeError(p, `${context} writeBridgeState`, err)
  }
}

/**
 * Publish an inbox-delivery hook response completely before committing `inbox.offset`, clearing
 * `stop`, writing `bridge/ack`, and updating Mirror/state documents.
 *
 * Guarantees a broken stdout pipe never drops or acknowledges a prompt, an uncommitted cursor is
 * never acknowledged, and a Mirror error never replaces a prepared delivery response with `{}`.
 */
function publishInboxDelivery(
  p: BridgePaths,
  event: HookEventName,
  stdoutObj: Record<string, unknown>,
  pending: PendingInboxBatch,
  sid: string,
  turnId: string,
  prevSeq: number | undefined,
  transcriptPath: string | undefined,
  hudUp: boolean,
  markOtherClass: boolean,
  deps: HookRuntimeDeps,
  now: () => number,
): HookResponse {
  if (deps.writeStdout) {
    deps.writeStdout(`${JSON.stringify(stdoutObj)}\n`)
  }

  // Stdout succeeded (or caller handles stdout in tests): commit cursor first, and only acknowledge
  // the batch when the cursor commit actually succeeded.
  let offsetCommitted = false
  try {
    commitOffset(p.inboxOffset, pending.nextOffset)
    offsetCommitted = true
  } catch (err) {
    logBridgeError(p, `${event} commitOffset`, err)
  }
  try {
    // Speaking lifts a stop, matching `hooks/register.ts`.
    atomicWrite(p.stop, 'off')
  } catch (err) {
    logBridgeError(p, `${event} clearStop`, err)
  }
  if (offsetCommitted) {
    try {
      writeAck(p, 'inbox', pending.nextOffset, now())
    } catch (err) {
      logBridgeError(p, `${event} writeAck`, err)
    }
  }
  if (markOtherClass && hudUp) {
    try {
      atomicWrite(p.toolClass, 'other')
    } catch (err) {
      logBridgeError(p, `${event} toolClass`, err)
    }
  }
  tryWriteBridgeState(p, event, {
    busy: true,
    turnId,
    stopped: false,
    sessionId: sid,
    at: now(),
    ...(prevSeq === undefined ? {} : { syncSeq: prevSeq }),
  })
  if (hudUp) {
    trySyncTranscript(p, event, sid, transcriptPath, true, now())
  }

  return {
    stdout: stdoutObj,
    exitCode: 0,
    ...(deps.writeStdout ? { stdoutWritten: true } : {}),
  }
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
 * Fixed system-level reason returned by `Stop` when unread HUD prompts are queued.
 *
 * Antigravity injects a `Stop` hook's `reason` in the system role, so the actual user prompt text
 * stays unread in `inbox.jsonl` until the continuation's `PreInvocation` injects it as `userMessage`.
 */
const STOP_CONTINUE_REASON =
  'desktop-walkthrough: unread HUD prompt pending; continue so PreInvocation injects it as a user message.'

/**
 * Execute one Antigravity lifecycle hook event against the shared state directory `p`.
 *
 * @param event - Hook event name (`SessionStart`, `PreInvocation`, `PreToolUse`, `PostToolUse`, `PostInvocation`, `Stop`).
 * @param payload - Parsed camelCase JSON payload from stdin.
 * @param p - Resolved bridge paths.
 * @param deps - Optional clock/sleep/stdout overrides for CLI and deterministic tests.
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
  const commitHud = deps.commitPreToolHudState ?? commitPreToolHudState
  const conversationId = payload.conversationId

  // Never gate or overwrite bridge state from subagents.
  if (isSubagent(payload)) {
    return passthrough(event)
  }

  if (event === 'SessionStart') {
    if (conversationId) {
      appendModLog(p, conversationId, new Date(now()))
    }
    if (isAntigravityOwner(p, conversationId)) {
      clearToolRunning(p)
      if (isHudAlive(p, now())) {
        const existing = readBridgeState(p)
        writeBridgeState(p, {
          busy: false,
          stopped: isStopOn(p),
          sessionId: conversationId!,
          at: now(),
          ...(existing !== undefined &&
          existing.sessionId === conversationId &&
          existing.syncSeq !== undefined
            ? { syncSeq: existing.syncSeq }
            : {}),
        })
        trySyncTranscript(p, event, conversationId!, payload.transcriptPath, false, now())
      }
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
    const initialGen = readTrimmed(p.watchGen)
    const started = now()
    // Remaining lock wait budget keeps the total PreToolUse hook well under the 120 s hook timeout.
    const remainingLockTimeoutSec = (): number => {
      const remainingMs = TYPING_WAIT_LIMIT_MS + 15_000 - (now() - started)
      return Math.max(1, Math.min(15, Math.ceil(remainingMs / 1000)))
    }
    /** Confirm ownership, generation, and Stop atomically under bridge.lock before ever returning deny. */
    const checkStopUnderLock = (denyReason: string): HookResponse | undefined => {
      let stopCheck: PreToolCommitResult
      try {
        stopCheck = commitHud(p, {
          expectedOwner: sid,
          expectedGen: initialGen,
          nowMs: now(),
          useLiveClock: deps.now === undefined,
          checkTyping: false,
          writeHud: false,
          lockTimeoutSec: remainingLockTimeoutSec(),
          checkAskAbsent: true,
        })
      } catch (err) {
        logBridgeError(p, 'PreToolUse confirmStop', err)
        return undefined
      }
      if (stopCheck === 'stale_owner') {
        return { stdout: null, exitCode: 0 }
      }
      if (stopCheck === 'timeout') {
        logBridgeError(p, 'PreToolUse confirmStop', 'bridge.lock wait timed out')
        return { stdout: null, exitCode: 0 }
      }
      if (stopCheck === 'stopped') {
        return {
          stdout: {
            decision: 'deny',
            reason: denyReason,
          },
          exitCode: 0,
        }
      }
      return undefined
    }

    if (isStopActiveForPreTool(p, readRunningTurnId(p, sid))) {
      const result = checkStopUnderLock(
        'desktop-walkthrough: the user pressed ⏹ Stop on the HUD. Do not continue; wait for their message.',
      )
      if (result) return result
    }
    const toolName = payload.toolCall?.name ?? ''
    const args = payload.toolCall?.args ?? {}
    const isGui = isGuiToolCall(toolName, args)
    const toolClass = classifyAntigravityTool(toolName, args)

    while (true) {
      if (isGui) {
        while (shouldWait(p, now())) {
          // Revalidate owner and generation after each wait so a takeover never applies another session's stop.
          if (!isSameOwnership(p, sid, initialGen)) {
            return { stdout: null, exitCode: 0 }
          }
          if (isStopActiveForPreTool(p, readRunningTurnId(p, sid))) {
            const result = checkStopUnderLock('desktop-walkthrough: stopped from the HUD while waiting.')
            if (result) return result
          }
          if (now() - started >= TYPING_WAIT_LIMIT_MS) break
          sleepMs(TYPING_POLL_MS)
        }
        if (!isSameOwnership(p, sid, initialGen)) {
          return { stdout: null, exitCode: 0 }
        }
        if (isStopActiveForPreTool(p, readRunningTurnId(p, sid))) {
          const result = checkStopUnderLock('desktop-walkthrough: stopped from the HUD while waiting.')
          if (result) return result
        }
      }
      if (!isSameOwnership(p, sid, initialGen)) {
        return { stdout: null, exitCode: 0 }
      }
      const mayShowStatus = showsToolOnBar(toolName, isGui, fs.existsSync(p.ask))
      const statusText = mayShowStatus ? maskSecrets(describeAntigravityTool(toolName, args)) : undefined
      const checkTyping = isGui && now() - started < TYPING_WAIT_LIMIT_MS
      let commitOutcome: PreToolCommitResult = 'committed'
      try {
        // Revalidate owner, generation, Stop state, live heartbeat, and GUI typing flag under a
        // deadline-bounded bridge.lock.
        commitOutcome = commitHud(p, {
          expectedOwner: sid,
          expectedGen: initialGen,
          nowMs: now(),
          useLiveClock: deps.now === undefined,
          checkTyping,
          writeHud: true,
          lockTimeoutSec: remainingLockTimeoutSec(),
          ...(payload.toolCall?.id ? { toolCallId: payload.toolCall.id } : {}),
          ...(toolClass === undefined ? {} : { toolClass }),
          ...(statusText === undefined ? {} : { statusText }),
          checkAskAbsent: true,
        })
      } catch (err) {
        logBridgeError(p, 'PreToolUse commitHud', err)
      }
      if (commitOutcome === 'stale_owner') {
        return { stdout: null, exitCode: 0 }
      }
      if (commitOutcome === 'timeout') {
        logBridgeError(p, 'PreToolUse commitHud', 'bridge.lock wait timed out')
        return { stdout: null, exitCode: 0 }
      }
      if (commitOutcome === 'stopped') {
        return {
          stdout: {
            decision: 'deny',
            reason:
              'desktop-walkthrough: the user pressed ⏹ Stop on the HUD. Do not continue; wait for their message.',
          },
          exitCode: 0,
        }
      }
      if (commitOutcome === 'typing' && now() - started < TYPING_WAIT_LIMIT_MS) {
        // User started typing while this GUI tool waited for bridge.lock: return to bounded wait outside lock.
        sleepMs(TYPING_POLL_MS)
        continue
      }
      break
    }
    // CRITICAL: empty stdout passes through without overriding Antigravity permission prompts.
    return { stdout: null, exitCode: 0 }
  }

  if (event === 'PostToolUse') {
    try {
      finishRunningTool(p, payload.toolCall?.id)
    } catch (err) {
      logBridgeError(p, 'PostToolUse finishRunningTool', err)
    }
    if (hudUp) {
      trySyncTranscript(p, event, sid, payload.transcriptPath, undefined, now())
    }
    return { stdout: null, exitCode: 0 }
  }

  if (event === 'PreInvocation') {
    // No foreground tool from a prior step runs when a new LLM invocation starts: clear any
    // leftover tool-running marker (for example after a denied/aborted PreToolUse without PostToolUse).
    clearToolRunning(p)
    const existing = readBridgeState(p)
    const prevSeq = existing?.sessionId === sid ? existing.syncSeq : undefined
    const existingTurnId =
      existing?.sessionId === sid &&
      existing.busy &&
      typeof existing.turnId === 'string' &&
      existing.turnId.trim() !== ''
        ? existing.turnId
        : undefined
    const isNewTurn = payload.invocationNum === 0
    const activeTurnId = isNewTurn ? randomUUID() : (existingTurnId ?? randomUUID())
    // Capture prior stop state BEFORE draining controls so a stop pressed after processControlBatch
    // reads controls cannot be misclassified as a stale stop from an earlier turn.
    const stopBeforeControl = isStopOn(p)
    const control = processControlBatch(p, now(), activeTurnId)
    // Step 2: a fresh user prompt from Antigravity chat lifts any pre-existing stop from an earlier turn.
    if (isNewTurn && stopBeforeControl && !control.freshStop) {
      atomicWrite(p.stop, 'off')
      // Re-check control.jsonl immediately in case a new stop landed between the first read and clearing stop.
      processControlBatch(p, now(), activeTurnId)
    }
    // Step 3: peek unread HUD inbox prompts (commit + ack only after stdout flushes completely).
    const pendingInbox = peekInboxPrompts(p)

    // Step 4: decide inject vs terminate vs continue
    if (pendingInbox) {
      return publishInboxDelivery(
        p,
        event,
        { injectSteps: [{ userMessage: formatInjectedPrompts(pendingInbox.texts) }] },
        pendingInbox,
        sid,
        activeTurnId,
        prevSeq,
        payload.transcriptPath,
        hudUp,
        isNewTurn,
        deps,
        now,
      )
    }
    if (isStopOn(p)) {
      clearToolRunning(p)
      tryWriteBridgeState(p, event, {
        busy: false,
        stopped: true,
        sessionId: sid,
        at: now(),
        ...(prevSeq === undefined ? {} : { syncSeq: prevSeq }),
      })
      if (hudUp) trySyncTranscript(p, event, sid, payload.transcriptPath, false, now())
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
      turnId: activeTurnId,
      stopped: false,
      sessionId: sid,
      at: now(),
      ...(prevSeq === undefined ? {} : { syncSeq: prevSeq }),
    })
    if (hudUp) trySyncTranscript(p, event, sid, payload.transcriptPath, true, now())
    return { stdout: {}, exitCode: 0 }
  }

  const existing = readBridgeState(p)
  const prevSeq = existing?.sessionId === sid ? existing.syncSeq : undefined
  const runningTurnId =
    existing?.sessionId === sid &&
    existing.busy &&
    typeof existing.turnId === 'string' &&
    existing.turnId.trim() !== ''
      ? existing.turnId
      : undefined
  // Deterministic 4-step precedence for PostInvocation / Stop
  processControlBatch(p, now(), runningTurnId)

  if (event === 'PostInvocation') {
    const pendingInbox = peekInboxPrompts(p)

    if (pendingInbox) {
      return publishInboxDelivery(
        p,
        event,
        {
          injectSteps: [{ userMessage: formatInjectedPrompts(pendingInbox.texts) }],
          terminationBehavior: 'force_continue',
        },
        pendingInbox,
        sid,
        runningTurnId ?? randomUUID(),
        prevSeq,
        payload.transcriptPath,
        hudUp,
        false,
        deps,
        now,
      )
    }
    if (isStopOn(p)) {
      clearToolRunning(p)
      tryWriteBridgeState(p, event, {
        busy: false,
        stopped: true,
        sessionId: sid,
        at: now(),
        ...(prevSeq === undefined ? {} : { syncSeq: prevSeq }),
      })
      if (hudUp) trySyncTranscript(p, event, sid, payload.transcriptPath, false, now())
      return {
        stdout: {
          injectSteps: [{ errorMessage: { userMessage: STOP_TERMINATE_MESSAGE } }],
          terminationBehavior: 'terminate',
        },
        exitCode: 0,
      }
    }
    if (hudUp) trySyncTranscript(p, event, sid, payload.transcriptPath, undefined, now())
    return { stdout: {}, exitCode: 0 }
  }

  // Stop event
  const canContinue = payload.continuationActive !== true && !isStopOn(p)
  // Step 3: when Stop is allowed to continue and unread HUD prompts exist, keep the prompts unread
  // in inbox.jsonl and return a fixed continuation reason so the continuation PreInvocation injects
  // the user's text in the user role (Antigravity delivers Stop.reason as a system message).
  if (canContinue) {
    const pendingInbox = peekInboxPrompts(p)
    if (pendingInbox) {
      writeBridgeState(p, {
        busy: true,
        turnId: runningTurnId ?? randomUUID(),
        stopped: false,
        sessionId: sid,
        at: now(),
        ...(prevSeq === undefined ? {} : { syncSeq: prevSeq }),
      })
      if (hudUp) trySyncTranscript(p, event, sid, payload.transcriptPath, true, now())
      return {
        stdout: {
          decision: 'continue',
          reason: STOP_CONTINUE_REASON,
        },
        exitCode: 0,
      }
    }
  }

  clearToolRunning(p)
  writeBridgeState(p, {
    busy: false,
    stopped: isStopOn(p),
    sessionId: sid,
    at: now(),
    ...(prevSeq === undefined ? {} : { syncSeq: prevSeq }),
  })
  if (hudUp) trySyncTranscript(p, event, sid, payload.transcriptPath, false, now())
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
  /** Optional status message (printed on stderr for `2`, `1`, or post-commit warnings). */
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
 * @param writeStdout - Synchronous output writer (e.g. `writeAllSync(1, text)`).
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
    // Advance past complete malformed/non-object lines without acknowledging a delivery.
    if (batch.consumedCompleteBytes) {
      commitOffset(p.inboxOffset, batch.nextOffset)
    }
    return { exitCode: 11 }
  }

  const texts: string[] = []
  for (const record of batch.records) {
    const text = typeof record.text === 'string' ? record.text.trim() : ''
    if (text !== '') texts.push(text)
  }
  if (texts.length === 0) {
    // Advance past blank/empty-text lines so they do not spin forever (no ack).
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
  // Once stdout succeeded and the offset is committed, post-commit stop/ack write failures
  // must not turn a delivered prompt into a failed-output status.
  const warnings: string[] = []
  try {
    atomicWrite(p.stop, 'off')
  } catch (err) {
    warnings.push(`watch-inbox: stop write failed: ${String(err)}`)
  }
  try {
    writeAck(p, 'inbox', batch.nextOffset, now())
  } catch (err) {
    warnings.push(`watch-inbox: ack write failed: ${String(err)}`)
  }
  if (warnings.length > 0) {
    return { exitCode: 0, stderr: `${warnings.join('\n')}\n` }
  }
  return { exitCode: 0 }
}
