/**
 * Convert Antigravity's `transcript_full.jsonl` into the Mirror's `@dw/protocol` documents
 * (`mirror-transcript.json`, `mirror-live.json`) and plain `feed.jsonl`.
 *
 * Why it exists: Antigravity has no `on('ui.render')` terminal drawing hook; instead it appends
 * structured JSONL records per step to `transcriptPath`. Rebuilding deterministically from the
 * transcript file guarantees idempotent syncs (no duplicate rows) and reuses `hooks/secrets.ts`
 * so every text reaching the HUD passes the exact same secret masking as Claude Code.
 */
import fs from 'node:fs'

import type { LiveDocument, Row, Text, ToolCall, TranscriptDocument } from '@dw/protocol'

import { maskSecrets } from '../../../hooks/secrets'
import { atomicWrite, readBridgeState, writeBridgeState } from './fs'
import type { BridgePaths, FeedEntry } from './types'

/** Maximum rows kept in `mirror-transcript.json` (matches `hooks/mirror.ts`). */
export const ROW_LIMIT = 400
/** Maximum entries kept in `feed.jsonl` (matches `hooks/register.ts`). */
export const FEED_LIMIT = 300
/** Long tool input/output clipping limits (matches `hooks/mirror.ts`). */
const HEAD_LINES = 40
const HEAD_CHARS = 6_000
/** Maximum prompt/reply text length (matches `hooks/mirror.ts`). */
const TEXT_CHARS = 60_000
/** Maximum array items retained in clipped tool values (matches `hooks/mirror.ts`). */
const LIST_ITEMS = 200

/** Raw step shape observed in Antigravity `transcript_full.jsonl` / `transcript.jsonl`. */
export interface TranscriptStep {
  step_index?: number
  source?: string
  type?: string
  status?: string
  created_at?: string
  model?: string
  content?: string
  thinking?: string
  input_tokens?: number
  cache_read_tokens?: number
  output_tokens?: number
  tool_calls?: Array<{
    name?: string
    args?: Record<string, unknown>
  }>
}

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
export function clipText(text: string, maxLines = HEAD_LINES, maxChars = HEAD_CHARS): Text {
  let lines = 1
  let origCut = -1
  for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', at + 1)) {
    if (lines === maxLines && origCut === -1) origCut = at
    lines += 1
  }
  // Mask the full original text before clipping so credentials requiring evidence past the cut
  // (e.g. a trailing digit or closing delimiter) are never retained in unmasked form.
  const masked = maskSecrets(text)
  if (origCut === -1 && text.length <= maxChars && masked.length <= maxChars) return masked
  let maskedCut = -1
  let maskedLines = 1
  for (let at = masked.indexOf('\n'); at !== -1; at = masked.indexOf('\n', at + 1)) {
    if (maskedLines === maxLines && maskedCut === -1) {
      maskedCut = at
      break
    }
    maskedLines += 1
  }
  const end = Math.min(maskedCut === -1 ? masked.length : maskedCut, maxChars)
  return { head: masked.slice(0, end), lines, chars: text.length }
}

/**
 * Recursively clip and mask an arbitrary tool argument or output value for the Mirror.
 *
 * @param value - Unstructured value from transcript JSON.
 * @param depth - Current recursion depth guard.
 * @returns Safe, bounded, secret-masked value.
 */
export function clipValue(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return clipText(value)
  if (value === null || typeof value !== 'object') return value
  if (depth >= 8) return undefined
  if (Array.isArray(value)) {
    const kept = value.slice(0, LIST_ITEMS).map((item) => clipValue(item, depth + 1))
    if (value.length > LIST_ITEMS) kept.push({ __dwMore: value.length - LIST_ITEMS })
    return kept
  }
  const out: Record<string, unknown> = {}
  for (const [rawKey, item] of Object.entries(value as Record<string, unknown>)) {
    const maskedKey = maskSecrets(rawKey)
    let key = maskedKey
    if (Object.hasOwn(out, key)) {
      let suffix = 2
      while (Object.hasOwn(out, `${maskedKey}#${suffix}`)) {
        suffix += 1
      }
      key = `${maskedKey}#${suffix}`
    }
    // Use defineProperty so an own "__proto__" key is preserved instead of invoking the prototype setter.
    Object.defineProperty(out, key, {
      value: clipValue(item, depth + 1),
      enumerable: true,
      writable: true,
      configurable: true,
    })
  }
  return out
}

/** Mask and bound a prompt, reply, notice, or feed summary text block. */
function rowText(text: string, maxChars = TEXT_CHARS): string {
  const masked = maskSecrets(text)
  return masked.length > maxChars ? `${masked.slice(0, maxChars)}…` : masked
}

/**
 * Unwrap Antigravity's JSON-stringified tool argument fields (e.g., `"\"echo hi\""` -> `"echo hi"`,
 * `"5000"` -> `5000`) so Mirror tool renderers receive natural values.
 */
export function unwrapToolArgs(args: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!args || typeof args !== 'object') return {}
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(args)) {
    let unwrapped: unknown = value
    if (typeof value === 'string') {
      const trimmed = value.trim()
      if (
        (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
        (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
        (trimmed.startsWith('[') && trimmed.endsWith(']')) ||
        trimmed === 'true' ||
        trimmed === 'false' ||
        /^-?\d+(?:\.\d+)?$/.test(trimmed)
      ) {
        try {
          unwrapped = JSON.parse(trimmed)
        } catch {
          // Leave raw string as-is when not valid JSON
        }
      }
    }
    Object.defineProperty(out, key, {
      value: unwrapped,
      enumerable: true,
      writable: true,
      configurable: true,
    })
  }
  return out
}

/**
 * Extract the human-written prompt from Antigravity's `USER_INPUT` content wrapper.
 *
 * @param content - Raw `content` field of a `USER_INPUT` step.
 * @returns Cleaned prompt text and prompt origin (`composer` or `task-notification`).
 */
export function extractUserRequest(content: string): { text: string; origin: string } | undefined {
  const trimmed = content.trim()
  if (trimmed === '') return undefined
  const userMatch = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/.exec(trimmed)
  if (userMatch?.[1] !== undefined) {
    const body = userMatch[1].trim()
    return body === '' ? undefined : { text: body, origin: 'composer' }
  }
  const sysMatch = /<SYSTEM_MESSAGE>\s*([\s\S]*?)\s*<\/SYSTEM_MESSAGE>/.exec(trimmed)
  if (sysMatch?.[1] !== undefined) {
    const firstLine = sysMatch[1].trim().split('\n')[0] ?? ''
    return firstLine === '' ? undefined : { text: firstLine, origin: 'task-notification' }
  }
  // Strip trailing metadata tags if present without <USER_REQUEST>
  const stripped = trimmed
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, '')
    .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/g, '')
    .trim()
  return stripped === '' ? undefined : { text: stripped, origin: 'composer' }
}

/** Parse valid JSONL steps from a transcript file, ignoring an incomplete or malformed trailing line. */
export function parseTranscriptLines(raw: string): TranscriptStep[] {
  const steps: TranscriptStep[] = []
  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (trimmed === '') continue
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        steps.push(parsed as TranscriptStep)
      }
    } catch {
      // Ignore partial trailing write or corrupt line
    }
  }
  return steps
}

/** Transcript step statuses that explicitly indicate an interrupted or cancelled execution. */
const INTERRUPTED_STATUSES: ReadonlySet<string> = new Set(['CANCELLED', 'CANCELED', 'INTERRUPTED'])

/** True when a transcript step carries an explicit cancelled/interrupted status. */
function isInterruptedStatus(status: string | undefined): boolean {
  return typeof status === 'string' && INTERRUPTED_STATUSES.has(status.toUpperCase())
}

/**
 * Detect whether a paired tool result represents an error.
 *
 * Uses structured `status === 'ERROR'` across all tools. For `run_command`, non-zero exit codes
 * arrive with `status === 'DONE'`, so restrict the text fallback strictly to the `run_command`
 * metadata header before `Command output:` (never inspecting command stdout or other tools' output).
 */
function isToolResultError(toolName: string, resultStep: TranscriptStep | undefined): boolean {
  if (!resultStep) return false
  if (resultStep.status === 'ERROR') return true
  if (toolName !== 'run_command' || typeof resultStep.content !== 'string') return false
  const outputIdx = resultStep.content.search(/^Command output:/m)
  const header = outputIdx === -1 ? resultStep.content : resultStep.content.slice(0, outputIdx)
  return /^Command exited with code [1-9]\d*\.?$/m.test(header)
}

/** Summarize a tool call for the plain `feed.jsonl` fallback view. */
function formatFeedTool(tool: string, args: Record<string, unknown>): string {
  const pick = (key: string) => (typeof args[key] === 'string' ? (args[key] as string) : undefined)
  if (tool === 'run_command') {
    const summary = pick('toolSummary')
    const cmd = pick('CommandLine') ?? ''
    return `run_command${summary ? `: ${summary}` : ''}\n$ ${cmd}`
  }
  const detail = pick('Path') ?? pick('query') ?? pick('Role') ?? pick('ToolName') ?? ''
  return `${tool}${detail ? `: ${detail}` : ''}`
}

/** Parse ISO timestamp to epoch ms, returning `undefined` when absent or invalid. */
function parseOptionalTimestamp(iso: string | undefined): number | undefined {
  if (!iso) return undefined
  const ms = Date.parse(iso)
  return Number.isFinite(ms) ? ms : undefined
}

/** Minimal `LiveDocument` published when an explicit busy/idle transition occurs without a readable transcript. */
function buildFallbackLive(isBusy: boolean): LiveDocument {
  return {
    v: 1,
    isBusy,
    ...(isBusy ? { spinner: { word: 'Working', suffix: '…', mode: 'responding' } } : {}),
  }
}

/** Converted Mirror documents and plain feed derived from one Antigravity transcript snapshot. */
export interface ConvertedTranscript {
  transcript: TranscriptDocument
  live: LiveDocument
  feed: FeedEntry[]
  stepCount: number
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
export function convertTranscript(
  steps: readonly TranscriptStep[],
  sessionId: string,
  isBusy: boolean,
  _now = Date.now(),
): ConvertedTranscript {
  const rows: Row[] = []
  const feed: FeedEntry[] = []
  let lastTurnStartMs: number | undefined
  let turnOutputTokens = 0

  // Single O(N) reverse pass computes:
  // 1) `lastTurnStartIdx`: the latest composer USER_INPUT index so only current-turn calls can be running;
  // 2) `hasLaterErrorInTurn[i]` and `hasLaterPlannerInTurn[i]`: suffix flags within each turn so
  //    unresolved calls never trigger an O(N^2) inner scan while holding bridge.lock.
  let lastTurnStartIdx = -1
  const hasLaterErrorInTurn = new Uint8Array(steps.length)
  const hasLaterPlannerInTurn = new Uint8Array(steps.length)
  let seenErrorInTurn = false
  let seenPlannerInTurn = false
  for (let idx = steps.length - 1; idx >= 0; idx -= 1) {
    hasLaterErrorInTurn[idx] = seenErrorInTurn ? 1 : 0
    hasLaterPlannerInTurn[idx] = seenPlannerInTurn ? 1 : 0
    const candidate = steps[idx]
    if (!candidate) continue
    if (
      candidate.type === 'USER_INPUT' &&
      typeof candidate.content === 'string' &&
      extractUserRequest(candidate.content)?.origin === 'composer'
    ) {
      if (lastTurnStartIdx === -1) {
        lastTurnStartIdx = idx
      }
      seenErrorInTurn = false
      seenPlannerInTurn = false
    } else if (candidate.type === 'ERROR_MESSAGE') {
      seenErrorInTurn = true
    } else if (candidate.type === 'PLANNER_RESPONSE') {
      seenPlannerInTurn = true
    }
  }

  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i]
    if (!step) continue
    const stepIdx = typeof step.step_index === 'number' ? step.step_index : i
    const parsedTs = parseOptionalTimestamp(step.created_at)
    // Use a deterministic step index when a transcript record has no created_at so repeated syncs
    // of untimed steps produce byte-identical feed.jsonl entries and stable fold keys.
    const ts = parsedTs ?? stepIdx

    if (step.type === 'USER_INPUT' && typeof step.content === 'string') {
      const extracted = extractUserRequest(step.content)
      if (!extracted) continue
      if (extracted.origin === 'composer') {
        // Only publish startedAt when the transcript carries a real timestamp so repeated syncs
        // never drift the turn start time forward.
        lastTurnStartMs = parsedTs
        turnOutputTokens = 0
      }
      const text = rowText(extracted.text)
      rows.push({ kind: 'prompt', id: `prompt-${stepIdx}`, text, origin: extracted.origin })
      feed.push({ role: 'you', text, ts })
      continue
    }

    if (step.type === 'PLANNER_RESPONSE') {
      if (typeof step.output_tokens === 'number' && Number.isFinite(step.output_tokens)) {
        turnOutputTokens += step.output_tokens
      }
      const content = typeof step.content === 'string' ? step.content.trim() : ''
      if (content !== '') {
        const text = rowText(content)
        rows.push({ kind: 'reply', id: `reply-${stepIdx}`, text, isFirstOfReply: true })
        feed.push({ role: 'agent', text, ts })
      }
      const calls = Array.isArray(step.tool_calls) ? step.tool_calls : []
      if (calls.length > 0) {
        // Pair immediately following GENERIC steps 1-to-1 by ordinal index with tool_calls.
        const pairedResults: TranscriptStep[] = []
        for (let offset = 1; offset <= calls.length && i + offset < steps.length; offset += 1) {
          const candidate = steps[i + offset]
          if (candidate?.type !== 'GENERIC') break
          pairedResults.push(candidate)
        }
        const inCurrentTurn = i > lastTurnStartIdx
        const tailIdx = i + pairedResults.length
        const turnInterruptedAfter = hasLaterErrorInTurn[tailIdx] === 1
        const hasLaterPlanner = hasLaterPlannerInTurn[tailIdx] === 1
        for (let cIdx = 0; cIdx < calls.length; cIdx += 1) {
          const call = calls[cIdx]
          if (!call) continue
          const toolName = typeof call.name === 'string' && call.name !== '' ? call.name : 'tool'
          const unwrappedArgs = unwrapToolArgs(call.args)
          const resultStep = pairedResults[cIdx]
          const hasResult = resultStep !== undefined
          const rawOutput = typeof resultStep?.content === 'string' ? resultStep.content : undefined
          const errored = isToolResultError(toolName, resultStep)
          const interrupted =
            isInterruptedStatus(resultStep?.status) ||
            (!hasResult && (isInterruptedStatus(step.status) || turnInterruptedAfter))
          const isRunning = !hasResult && isBusy && inCurrentTurn && !interrupted && !hasLaterPlanner
          const toolEntry: ToolCall = {
            tool: toolName,
            input: clipValue(unwrappedArgs),
            isRunning,
            isErrored: errored,
            isInterrupted: interrupted,
            ...(rawOutput === undefined ? {} : { output: clipText(rawOutput) }),
          }
          rows.push({ kind: 'tool', id: `tool-${stepIdx}-${cIdx}`, ...toolEntry })
          feed.push({ role: 'tool', text: rowText(formatFeedTool(toolName, unwrappedArgs), HEAD_CHARS), ts })
        }
        // Advance past the paired GENERIC steps so they are not reprocessed.
        i += pairedResults.length
      }
      continue
    }

    if (step.type === 'ERROR_MESSAGE' && typeof step.content === 'string') {
      const trimmed = step.content.trim()
      if (trimmed === '') continue
      const text = rowText(trimmed)
      rows.push({ kind: 'notice', id: `notice-${stepIdx}`, text, command: null })
      feed.push({ role: 'hud', text: `⚠️ ${text}`, ts })
    }
  }

  const dropped = Math.max(0, rows.length - ROW_LIMIT)
  const keptRows = dropped > 0 ? rows.slice(rows.length - ROW_LIMIT) : rows
  const keptFeed = feed.length > FEED_LIMIT ? feed.slice(feed.length - FEED_LIMIT) : feed

  const transcript: TranscriptDocument = {
    v: 1,
    sessionId,
    dropped,
    rows: keptRows,
  }
  const live: LiveDocument = {
    v: 1,
    isBusy,
    ...(isBusy && lastTurnStartMs !== undefined ? { startedAt: lastTurnStartMs } : {}),
    ...(isBusy && turnOutputTokens > 0 ? { responseLength: turnOutputTokens * 4 } : {}),
    ...(isBusy ? { spinner: { word: 'Working', suffix: '…', mode: 'responding' } } : {}),
  }

  return { transcript, live, feed: keptFeed, stepCount: steps.length }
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
export function syncTranscript(
  p: BridgePaths,
  sessionId: string,
  transcriptPath: string | undefined,
  overrideBusy?: boolean,
  now = Date.now(),
): boolean {
  if (!transcriptPath) {
    if (overrideBusy !== undefined) {
      atomicWrite(p.mirrorLive, JSON.stringify(buildFallbackLive(overrideBusy)))
    }
    return false
  }
  let raw: string
  try {
    raw = fs.readFileSync(transcriptPath, 'utf8')
  } catch {
    // Still publish explicit idle/busy transitions (e.g. Stop clearing busy) while preserving the last readable transcript.
    if (overrideBusy !== undefined) {
      atomicWrite(p.mirrorLive, JSON.stringify(buildFallbackLive(overrideBusy)))
    }
    return false
  }
  const steps = parseTranscriptLines(raw)
  const currentState = readBridgeState(p)
  const sameSession = currentState?.sessionId === sessionId
  const prevSeq = sameSession && typeof currentState?.syncSeq === 'number' ? currentState.syncSeq : -1

  // Reject stale snapshot from a delayed hook (fewer steps than already published for this session)
  // while still publishing any explicit busy/idle transition to mirror-live.json.
  if (steps.length < prevSeq) {
    if (overrideBusy !== undefined) {
      atomicWrite(p.mirrorLive, JSON.stringify(buildFallbackLive(overrideBusy)))
    }
    return false
  }

  // Preserve idle state if Stop already transitioned busy -> false for this session
  let effectiveBusy = false
  if (overrideBusy !== undefined) {
    effectiveBusy = overrideBusy
  } else if (sameSession) {
    effectiveBusy = currentState?.busy ?? false
  }

  const converted = convertTranscript(steps, sessionId, effectiveBusy, now)
  atomicWrite(p.mirrorTranscript, JSON.stringify(converted.transcript))
  atomicWrite(p.mirrorLive, JSON.stringify(converted.live))
  const feedText =
    converted.feed.length === 0 ? '' : `${converted.feed.map((entry) => JSON.stringify(entry)).join('\n')}\n`
  atomicWrite(p.feed, feedText)

  if (sameSession && currentState) {
    const nextSeq = Math.max(prevSeq, converted.stepCount)
    if (nextSeq !== currentState.syncSeq) {
      writeBridgeState(p, { ...currentState, syncSeq: nextSeq })
    }
  }
  return true
}
