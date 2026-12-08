/**
 * Convert Antigravity's `transcript_full.jsonl` into the Mirror's `@dw/protocol` documents
 * (`mirror-transcript.json`, `mirror-live.json`) and plain `feed.jsonl`.
 *
 * Why it exists: Antigravity has no `on('ui.render')` terminal drawing hook; instead it appends
 * structured JSONL records per step to `transcriptPath`. Both full rebuilds and incremental byte-cursor
 * syncs run through the same single-pass reducer so incremental appends stay O(delta) under `bridge.lock`
 * while guaranteeing byte-identical Mirror output and secret masking via `hooks/secrets.ts`.
 */
import fs from 'node:fs'

import type { LiveDocument, Row, Text, ToolRow, TranscriptDocument } from '@dw/protocol'

import { maskSecrets } from '../../../hooks/secrets'
import { atomicWrite, logBridgeError, readBridgeState, readJson, writeBridgeState } from './fs'
import type { BridgePaths, BridgeState, FeedEntry } from './types'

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

/** Current on-disk schema version of `bridge/transcript-cache.json`. */
const TRANSCRIPT_CACHE_VERSION = 1

/** Converted Mirror documents and plain feed derived from one Antigravity transcript snapshot. */
export interface ConvertedTranscript {
  transcript: TranscriptDocument
  live: LiveDocument
  feed: FeedEntry[]
  stepCount: number
}

/** One tool call slot from an open `PLANNER_RESPONSE` awaiting its contiguous `GENERIC` step. */
export interface PendingToolSlot {
  /** Absolute 0-based row index (`dropped + indexInRows`) of the emitted `ToolRow`. */
  rowAbsIdx: number
  /** Tool name needed for `run_command` exit-code error detection when the paired `GENERIC` arrives. */
  toolName: string
}

/** Most recent `PLANNER_RESPONSE` still eligible to pair immediately contiguous `GENERIC` steps 1-to-1. */
export interface ActivePlannerState {
  totalCalls: number
  pairedCount: number
  calls: Array<PendingToolSlot | null>
}

/** Unresolved tool call in the current turn whose `isRunning` or `isInterrupted` can still change. */
export interface UnresolvedToolRef {
  rowAbsIdx: number
  hasLaterPlanner: boolean
}

/** Pure in-memory reducer state shared by full `convertTranscript` and incremental `syncTranscript`. */
interface TranscriptAccumulator {
  stepCount: number
  dropped: number
  rows: Row[]
  feed: FeedEntry[]
  lastTurnStartMs?: number | undefined
  turnOutputTokens: number
  activePlanner: ActivePlannerState | null
  unresolvedTools: UnresolvedToolRef[]
}

/** Persisted incremental transcript cursor and bounded Mirror state stored under `bridge.lock`. */
export interface TranscriptCache extends TranscriptAccumulator {
  v: typeof TRANSCRIPT_CACHE_VERSION
  sessionId: string
  sourcePath: string
  dev: number
  ino: number
  /** Byte offset immediately after the last complete `\n` consumed from `sourcePath`. */
  offset: number
}

interface ApplyMutation {
  rowsMutated: boolean
  feedMutated: boolean
}

interface ReadDeltaResult {
  steps: TranscriptStep[]
  nextOffset: number
  consumedCompleteBytes: boolean
}

/** Create a clean empty transcript reducer accumulator. */
function createEmptyAccumulator(): TranscriptAccumulator {
  return {
    stepCount: 0,
    dropped: 0,
    rows: [],
    feed: [],
    turnOutputTokens: 0,
    activePlanner: null,
    unresolvedTools: [],
  }
}

/** Create a clean empty persisted cache anchored to `(sessionId, sourcePath, dev, ino)`. */
function createEmptyCache(sessionId: string, sourcePath: string, dev: number, ino: number): TranscriptCache {
  return {
    v: TRANSCRIPT_CACHE_VERSION,
    sessionId,
    sourcePath,
    dev,
    ino,
    offset: 0,
    ...createEmptyAccumulator(),
  }
}

/** Build the protocol `TranscriptDocument` view from a reducer accumulator. */
function buildTranscriptDocument(sessionId: string, state: TranscriptAccumulator): TranscriptDocument {
  return {
    v: 1,
    sessionId,
    dropped: state.dropped,
    rows: state.rows,
  }
}

/** Build the protocol `LiveDocument` from busy state and current-turn timing/token counters. */
function buildLiveDocument(
  isBusy: boolean,
  lastTurnStartMs: number | undefined,
  turnOutputTokens: number,
): LiveDocument {
  return {
    v: 1,
    isBusy,
    ...(isBusy && lastTurnStartMs !== undefined ? { startedAt: lastTurnStartMs } : {}),
    ...(isBusy && turnOutputTokens > 0 ? { responseLength: turnOutputTokens * 4 } : {}),
    ...(isBusy ? { spinner: { word: 'Working', suffix: '…', mode: 'responding' } } : {}),
  }
}

/** Serialize `FeedEntry[]` to newline-terminated JSONL (empty string when empty). */
function formatFeedJsonl(feed: readonly FeedEntry[]): string {
  return feed.length === 0 ? '' : `${feed.map((entry) => JSON.stringify(entry)).join('\n')}\n`
}

/** Remove one resolved tool call from `unresolvedTools`. */
function removeUnresolved(state: TranscriptAccumulator, rowAbsIdx: number): void {
  const idx = state.unresolvedTools.findIndex((entry) => entry.rowAbsIdx === rowAbsIdx)
  if (idx !== -1) {
    state.unresolvedTools.splice(idx, 1)
  }
}

/** Clear `isRunning` on every retained unresolved tool row from an ending turn. */
function clearTurnUnresolvedRunning(state: TranscriptAccumulator): boolean {
  let changed = false
  for (const entry of state.unresolvedTools) {
    const idx = entry.rowAbsIdx - state.dropped
    if (idx < 0 || idx >= state.rows.length) continue
    const row = state.rows[idx]
    if (row?.kind === 'tool' && row.isRunning) {
      state.rows[idx] = { ...row, isRunning: false }
      changed = true
    }
  }
  return changed
}

/** Mark every retained unresolved tool call in the current turn as superseded by a later planner step. */
function markHasLaterPlanner(state: TranscriptAccumulator): boolean {
  let changed = false
  for (const entry of state.unresolvedTools) {
    entry.hasLaterPlanner = true
    const idx = entry.rowAbsIdx - state.dropped
    if (idx < 0 || idx >= state.rows.length) continue
    const row = state.rows[idx]
    if (row?.kind === 'tool' && row.isRunning) {
      state.rows[idx] = { ...row, isRunning: false }
      changed = true
    }
  }
  return changed
}

/** Mark every retained unresolved tool call in the current turn as interrupted by an `ERROR_MESSAGE`. */
function markTurnUnresolvedInterrupted(state: TranscriptAccumulator): boolean {
  let changed = false
  for (const entry of state.unresolvedTools) {
    const idx = entry.rowAbsIdx - state.dropped
    if (idx < 0 || idx >= state.rows.length) continue
    const row = state.rows[idx]
    if (row?.kind === 'tool' && (!row.isInterrupted || row.isRunning)) {
      state.rows[idx] = { ...row, isRunning: false, isInterrupted: true }
      changed = true
    }
  }
  return changed
}

/**
 * Reconcile `isRunning` on current-turn unresolved tool rows against `isBusy`.
 *
 * Returns true if at least one retained row changed so callers can skip rewriting
 * `mirror-transcript.json` on busy/idle transitions when no tool row flipped.
 */
function reconcileRunningFlags(state: TranscriptAccumulator, isBusy: boolean): boolean {
  let changed = false
  for (const entry of state.unresolvedTools) {
    const idx = entry.rowAbsIdx - state.dropped
    if (idx < 0 || idx >= state.rows.length) continue
    const row = state.rows[idx]
    if (row?.kind !== 'tool') continue
    const nextRunning = isBusy && !row.isInterrupted && !entry.hasLaterPlanner
    if (row.isRunning !== nextRunning) {
      state.rows[idx] = { ...row, isRunning: nextRunning }
      changed = true
    }
  }
  return changed
}

/**
 * Advance `state` by one ordered batch of newly parsed `TranscriptStep` records.
 *
 * Preserves associative equivalence (`apply(apply(empty, A), B) === apply(empty, A ++ B)`),
 * ordered `PLANNER_RESPONSE` -> contiguous `GENERIC` pairing across batches, secret masking,
 * and `ROW_LIMIT` / `FEED_LIMIT` truncation.
 */
function applyTranscriptSteps(state: TranscriptAccumulator, steps: readonly TranscriptStep[]): ApplyMutation {
  let rowsMutated = false
  let feedMutated = false

  for (const step of steps) {
    const ordinal = state.stepCount
    state.stepCount += 1
    if (!step) {
      state.activePlanner = null
      continue
    }

    // Pair immediately contiguous GENERIC steps 1-to-1 by ordinal index with the open PLANNER_RESPONSE.
    if (step.type === 'GENERIC' && state.activePlanner !== null) {
      const planner = state.activePlanner
      const slot = planner.calls[planner.pairedCount] ?? null
      planner.pairedCount += 1
      if (planner.pairedCount >= planner.totalCalls) {
        state.activePlanner = null
      }
      if (slot !== null) {
        removeUnresolved(state, slot.rowAbsIdx)
        const rowIdx = slot.rowAbsIdx - state.dropped
        if (rowIdx >= 0 && rowIdx < state.rows.length) {
          const existing = state.rows[rowIdx]
          if (existing?.kind === 'tool') {
            const rawOutput = typeof step.content === 'string' ? step.content : undefined
            const errored = isToolResultError(slot.toolName, step)
            const interrupted = isInterruptedStatus(step.status)
            const updated: ToolRow = {
              kind: 'tool',
              id: existing.id,
              tool: existing.tool,
              input: existing.input,
              isRunning: false,
              isErrored: errored,
              isInterrupted: interrupted,
              ...(rawOutput === undefined ? {} : { output: clipText(rawOutput) }),
            }
            state.rows[rowIdx] = updated
            rowsMutated = true
          }
        }
      }
      continue
    }

    // Any non-GENERIC step (or unpaired GENERIC) closes contiguous pairing for the active planner.
    state.activePlanner = null

    const stepIdx = typeof step.step_index === 'number' ? step.step_index : ordinal
    const parsedTs = parseOptionalTimestamp(step.created_at)
    // Use a deterministic step index when a transcript record has no created_at so repeated syncs
    // of untimed steps produce byte-identical feed.jsonl entries and stable fold keys.
    const ts = parsedTs ?? stepIdx

    if (step.type === 'USER_INPUT' && typeof step.content === 'string') {
      const extracted = extractUserRequest(step.content)
      if (!extracted) continue
      if (extracted.origin === 'composer') {
        if (clearTurnUnresolvedRunning(state)) {
          rowsMutated = true
        }
        state.unresolvedTools = []
        // Only publish startedAt when the transcript carries a real timestamp so repeated syncs
        // never drift the turn start time forward.
        state.lastTurnStartMs = parsedTs
        state.turnOutputTokens = 0
      }
      const text = rowText(extracted.text)
      state.rows.push({ kind: 'prompt', id: `prompt-${stepIdx}`, text, origin: extracted.origin })
      state.feed.push({ role: 'you', text, ts })
      rowsMutated = true
      feedMutated = true
      continue
    }

    if (step.type === 'PLANNER_RESPONSE') {
      if (markHasLaterPlanner(state)) {
        rowsMutated = true
      }
      if (typeof step.output_tokens === 'number' && Number.isFinite(step.output_tokens)) {
        state.turnOutputTokens += step.output_tokens
      }
      const content = typeof step.content === 'string' ? step.content.trim() : ''
      if (content !== '') {
        const text = rowText(content)
        state.rows.push({ kind: 'reply', id: `reply-${stepIdx}`, text, isFirstOfReply: true })
        state.feed.push({ role: 'agent', text, ts })
        rowsMutated = true
        feedMutated = true
      }
      const calls = Array.isArray(step.tool_calls) ? step.tool_calls : []
      if (calls.length > 0) {
        const plannerInterrupted = isInterruptedStatus(step.status)
        const slots: Array<PendingToolSlot | null> = []
        for (let cIdx = 0; cIdx < calls.length; cIdx += 1) {
          const call = calls[cIdx]
          if (!call) {
            slots.push(null)
            continue
          }
          const toolName = typeof call.name === 'string' && call.name !== '' ? call.name : 'tool'
          const unwrappedArgs = unwrapToolArgs(call.args)
          const rowAbsIdx = state.dropped + state.rows.length
          const toolRow: ToolRow = {
            kind: 'tool',
            id: `tool-${stepIdx}-${cIdx}`,
            tool: toolName,
            input: clipValue(unwrappedArgs),
            isRunning: false,
            isErrored: false,
            isInterrupted: plannerInterrupted,
          }
          state.rows.push(toolRow)
          state.feed.push({
            role: 'tool',
            text: rowText(formatFeedTool(toolName, unwrappedArgs), HEAD_CHARS),
            ts,
          })
          slots.push({ rowAbsIdx, toolName })
          state.unresolvedTools.push({ rowAbsIdx, hasLaterPlanner: false })
          rowsMutated = true
          feedMutated = true
        }
        state.activePlanner = {
          totalCalls: calls.length,
          pairedCount: 0,
          calls: slots,
        }
      }
      continue
    }

    if (step.type === 'ERROR_MESSAGE') {
      // Any ERROR_MESSAGE in the current turn interrupts unresolved calls even when content is blank.
      if (markTurnUnresolvedInterrupted(state)) {
        rowsMutated = true
      }
      if (typeof step.content === 'string') {
        const trimmed = step.content.trim()
        if (trimmed !== '') {
          const text = rowText(trimmed)
          state.rows.push({ kind: 'notice', id: `notice-${stepIdx}`, text, command: null })
          state.feed.push({ role: 'hud', text: `⚠️ ${text}`, ts })
          rowsMutated = true
          feedMutated = true
        }
      }
    }
  }

  // Enforce ROW_LIMIT / FEED_LIMIT once per batch so even a large full rebuild stays O(N).
  if (state.rows.length > ROW_LIMIT) {
    const overflow = state.rows.length - ROW_LIMIT
    state.rows = state.rows.slice(overflow)
    state.dropped += overflow
    if (state.unresolvedTools.length > 0) {
      state.unresolvedTools = state.unresolvedTools.filter((entry) => entry.rowAbsIdx >= state.dropped)
    }
  }
  if (state.feed.length > FEED_LIMIT) {
    state.feed = state.feed.slice(state.feed.length - FEED_LIMIT)
  }

  return { rowsMutated, feedMutated }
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
 * @param _now - Current epoch ms (retained for caller compatibility; timestamps come from step data).
 * @returns Schema-valid `TranscriptDocument`, `LiveDocument`, `FeedEntry[]`, and `stepCount`.
 */
export function convertTranscript(
  steps: readonly TranscriptStep[],
  sessionId: string,
  isBusy: boolean,
  _now = Date.now(),
): ConvertedTranscript {
  const acc = createEmptyAccumulator()
  applyTranscriptSteps(acc, steps)
  reconcileRunningFlags(acc, isBusy)
  return {
    transcript: buildTranscriptDocument(sessionId, acc),
    live: buildLiveDocument(isBusy, acc.lastTurnStartMs, acc.turnOutputTokens),
    feed: acc.feed,
    stepCount: acc.stepCount,
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isNonNegativeFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function isValidClipped(value: unknown): boolean {
  return (
    isPlainObject(value) &&
    typeof value.head === 'string' &&
    typeof value.lines === 'number' &&
    Number.isFinite(value.lines) &&
    typeof value.chars === 'number' &&
    Number.isFinite(value.chars)
  )
}

function isValidCachedRow(value: unknown): value is Row {
  if (!isPlainObject(value) || typeof value.id !== 'string') return false
  if (value.kind === 'prompt') {
    return typeof value.text === 'string' && typeof value.origin === 'string'
  }
  if (value.kind === 'reply') {
    return typeof value.text === 'string' && typeof value.isFirstOfReply === 'boolean'
  }
  if (value.kind === 'tool') {
    if (
      typeof value.tool !== 'string' ||
      !Object.hasOwn(value, 'input') ||
      typeof value.isRunning !== 'boolean' ||
      typeof value.isErrored !== 'boolean' ||
      typeof value.isInterrupted !== 'boolean'
    ) {
      return false
    }
    if (Object.hasOwn(value, 'output') && value.output !== undefined) {
      return typeof value.output === 'string' || isValidClipped(value.output)
    }
    return true
  }
  if (value.kind === 'notice') {
    return typeof value.text === 'string' && (value.command === null || typeof value.command === 'string')
  }
  return false
}

function isValidFeedEntry(value: unknown): value is FeedEntry {
  return (
    isPlainObject(value) &&
    (value.role === 'you' || value.role === 'agent' || value.role === 'tool' || value.role === 'hud') &&
    typeof value.text === 'string' &&
    typeof value.ts === 'number' &&
    Number.isFinite(value.ts)
  )
}

/**
 * Validate and narrow a parsed `bridge/transcript-cache.json` payload at the disk boundary.
 *
 * Returns `undefined` on any missing field, schema mismatch, or invariant violation so callers
 * cleanly fall back to a full transcript rebuild.
 */
export function parseTranscriptCache(raw: unknown): TranscriptCache | undefined {
  if (!isPlainObject(raw)) return undefined
  if (raw.v !== TRANSCRIPT_CACHE_VERSION) return undefined
  if (typeof raw.sessionId !== 'string') return undefined
  if (typeof raw.sourcePath !== 'string' || raw.sourcePath === '') return undefined
  if (!isNonNegativeFinite(raw.dev) || !isNonNegativeFinite(raw.ino)) return undefined
  if (
    !isNonNegativeSafeInt(raw.offset) ||
    !isNonNegativeSafeInt(raw.stepCount) ||
    !isNonNegativeSafeInt(raw.dropped)
  ) {
    return undefined
  }
  if (typeof raw.turnOutputTokens !== 'number' || !Number.isFinite(raw.turnOutputTokens)) return undefined
  if (
    Object.hasOwn(raw, 'lastTurnStartMs') &&
    raw.lastTurnStartMs !== undefined &&
    (typeof raw.lastTurnStartMs !== 'number' || !Number.isFinite(raw.lastTurnStartMs))
  ) {
    return undefined
  }
  if (!Array.isArray(raw.rows) || raw.rows.length > ROW_LIMIT) return undefined
  if (raw.dropped > 0 && raw.rows.length !== ROW_LIMIT) return undefined
  if (!raw.rows.every(isValidCachedRow)) return undefined

  if (!Array.isArray(raw.feed) || raw.feed.length > FEED_LIMIT) return undefined
  if (!raw.feed.every(isValidFeedEntry)) return undefined

  const rows = raw.rows
  const dropped = raw.dropped
  const totalRowsSeen = dropped + rows.length

  if (!Array.isArray(raw.unresolvedTools)) return undefined
  const unresolvedTools: UnresolvedToolRef[] = []
  const unresolvedSet = new Set<number>()
  for (const item of raw.unresolvedTools) {
    if (
      !isPlainObject(item) ||
      !isNonNegativeSafeInt(item.rowAbsIdx) ||
      typeof item.hasLaterPlanner !== 'boolean'
    ) {
      return undefined
    }
    if (item.rowAbsIdx < dropped || item.rowAbsIdx >= totalRowsSeen) return undefined
    if (rows[item.rowAbsIdx - dropped]?.kind !== 'tool') return undefined
    if (unresolvedSet.has(item.rowAbsIdx)) return undefined
    unresolvedSet.add(item.rowAbsIdx)
    unresolvedTools.push({ rowAbsIdx: item.rowAbsIdx, hasLaterPlanner: item.hasLaterPlanner })
  }

  let activePlanner: ActivePlannerState | null = null
  if (raw.activePlanner !== null) {
    if (!isPlainObject(raw.activePlanner)) return undefined
    const ap = raw.activePlanner
    if (!isNonNegativeSafeInt(ap.totalCalls) || ap.totalCalls === 0) return undefined
    if (!isNonNegativeSafeInt(ap.pairedCount) || ap.pairedCount >= ap.totalCalls) return undefined
    if (!Array.isArray(ap.calls) || ap.calls.length !== ap.totalCalls) return undefined
    const calls: Array<PendingToolSlot | null> = []
    for (let idx = 0; idx < ap.calls.length; idx += 1) {
      const slot = ap.calls[idx]
      if (slot === null) {
        calls.push(null)
        continue
      }
      if (
        !isPlainObject(slot) ||
        !isNonNegativeSafeInt(slot.rowAbsIdx) ||
        typeof slot.toolName !== 'string' ||
        slot.toolName === '' ||
        slot.rowAbsIdx >= totalRowsSeen
      ) {
        return undefined
      }
      if (slot.rowAbsIdx >= dropped && rows[slot.rowAbsIdx - dropped]?.kind !== 'tool') {
        return undefined
      }
      // Paired slots must already be removed from unresolvedTools; retained unpaired slots must be present.
      if (idx < ap.pairedCount && unresolvedSet.has(slot.rowAbsIdx)) return undefined
      if (idx >= ap.pairedCount && slot.rowAbsIdx >= dropped && !unresolvedSet.has(slot.rowAbsIdx)) {
        return undefined
      }
      calls.push({ rowAbsIdx: slot.rowAbsIdx, toolName: slot.toolName })
    }
    activePlanner = {
      totalCalls: ap.totalCalls,
      pairedCount: ap.pairedCount,
      calls,
    }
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
    ...(typeof raw.lastTurnStartMs === 'number' ? { lastTurnStartMs: raw.lastTurnStartMs } : {}),
    turnOutputTokens: raw.turnOutputTokens,
    activePlanner,
    unresolvedTools,
  }
}

/** Read and validate `bridge/transcript-cache.json`, returning `undefined` when missing or invalid. */
function readTranscriptCache(cachePath: string): TranscriptCache | undefined {
  return parseTranscriptCache(readJson<unknown>(cachePath))
}

/** Persist `bridge/transcript-cache.json` atomically; log errors without failing an already-published sync. */
function tryWriteTranscriptCache(p: BridgePaths, cache: TranscriptCache): void {
  try {
    atomicWrite(p.transcriptCache, JSON.stringify(cache))
  } catch (err) {
    logBridgeError(p, 'syncTranscript writeCache', err)
  }
}

/**
 * Read raw bytes `[startOffset, fileSize)` from an open file descriptor and parse only complete
 * newline-terminated JSONL lines, leaving any trailing partial write unread.
 */
function readCompleteDeltaFromFd(fd: number, startOffset: number, fileSize: number): ReadDeltaResult {
  const length = fileSize - startOffset
  if (length <= 0) {
    return { steps: [], nextOffset: startOffset, consumedCompleteBytes: false }
  }
  const buf = Buffer.allocUnsafe(length)
  let bytesRead = 0
  while (bytesRead < length) {
    const n = fs.readSync(fd, buf, bytesRead, length - bytesRead, startOffset + bytesRead)
    if (n <= 0) break
    bytesRead += n
  }
  const slice = buf.subarray(0, bytesRead)
  // Advance strictly to the last newline byte so a partial trailing write or split UTF-8 char waits cleanly.
  const lastNewline = slice.lastIndexOf(0x0a)
  if (lastNewline === -1) {
    return { steps: [], nextOffset: startOffset, consumedCompleteBytes: false }
  }
  const completeBytes = slice.subarray(0, lastNewline + 1)
  return {
    steps: parseTranscriptLines(completeBytes.toString('utf8')),
    nextOffset: startOffset + completeBytes.length,
    consumedCompleteBytes: true,
  }
}

/** Update `bridge/state.json.syncSeq` for the active session (monotonic unless the active file was reset/rotated). */
function updateSyncSeq(
  p: BridgePaths,
  currentState: BridgeState | undefined,
  sameSession: boolean,
  prevSeq: number,
  stepCount: number,
  allowReset = false,
): void {
  if (sameSession && currentState) {
    const nextSeq = allowReset ? stepCount : Math.max(prevSeq, stepCount)
    if (nextSeq !== currentState.syncSeq) {
      writeBridgeState(p, { ...currentState, syncSeq: nextSeq })
    }
  }
}

/** Leading header byte budget for checking `mirror-transcript.json` ownership (matches `hud/MirrorPage.swift`). */
const MIRROR_HEADER_BYTES = 512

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
function mirrorBelongsToSession(mirrorTranscriptPath: string, sessionId: string): boolean {
  if (sessionId === '') return false
  let fd: number
  try {
    fd = fs.openSync(mirrorTranscriptPath, 'r')
  } catch {
    return false
  }
  try {
    const readLen = Math.max(MIRROR_HEADER_BYTES, Buffer.byteLength(JSON.stringify(sessionId), 'utf8') + 64)
    const buf = Buffer.allocUnsafe(readLen)
    let bytesRead = 0
    while (bytesRead < readLen) {
      const n = fs.readSync(fd, buf, bytesRead, readLen - bytesRead, bytesRead)
      if (n <= 0) break
      bytesRead += n
    }
    if (bytesRead <= 0) return false
    // Lossy UTF-8 decode matches hud/ActingRules.swift MirrorTranscriptHeader.sessionId so a multi-byte
    // character straddling byte 512 never hides the leading ASCII sessionId field.
    const head = buf.subarray(0, bytesRead).toString('utf8')
    const match = /^\s*\{(?:\s*"(?:v|dropped)"\s*:\s*\d+\s*,)*\s*"sessionId"\s*:\s*("(?:\\.|[^"\\])*")/.exec(
      head,
    )
    if (!match?.[1]) return false
    return JSON.parse(match[1]) === sessionId
  } catch {
    return false
  } finally {
    fs.closeSync(fd)
  }
}

/**
 * Determine whether both `mirror-transcript.json` and `feed.jsonl` must be rewritten from cache.
 *
 * True on the first sync of a fresh `state.json` (no `syncSeq` yet, e.g. right after `dw start`)
 * or whenever `mirror-transcript.json` is missing or owned by another session (e.g. Claude Code
 * overwrote the shared bridge files without removing `transcript-cache.json`).
 */
function needsSessionMirrorRefresh(
  mirrorTranscriptPath: string,
  sessionId: string,
  currentState: BridgeState | undefined,
  sameSession: boolean,
): boolean {
  return (
    (sameSession && currentState?.syncSeq === undefined) ||
    !mirrorBelongsToSession(mirrorTranscriptPath, sessionId)
  )
}

/** Publish a cache-hit sync when no new complete transcript lines arrived. */
function publishWithoutNewSteps(
  p: BridgePaths,
  cache: TranscriptCache,
  currentState: BridgeState | undefined,
  sameSession: boolean,
  prevSeq: number,
  effectiveBusy: boolean,
  overrideBusy: boolean | undefined,
): boolean {
  if (cache.stepCount < prevSeq) {
    if (overrideBusy !== undefined) {
      atomicWrite(p.mirrorLive, JSON.stringify(buildFallbackLive(overrideBusy)))
    }
    return false
  }
  const runningChanged = reconcileRunningFlags(cache, effectiveBusy)
  const forceMirrorRefresh = needsSessionMirrorRefresh(
    p.mirrorTranscript,
    cache.sessionId,
    currentState,
    sameSession,
  )
  if (forceMirrorRefresh || runningChanged) {
    atomicWrite(p.mirrorTranscript, JSON.stringify(buildTranscriptDocument(cache.sessionId, cache)))
  }
  if (forceMirrorRefresh || !fs.existsSync(p.feed)) {
    atomicWrite(p.feed, formatFeedJsonl(cache.feed))
  }
  atomicWrite(
    p.mirrorLive,
    JSON.stringify(buildLiveDocument(effectiveBusy, cache.lastTurnStartMs, cache.turnOutputTokens)),
  )
  if (runningChanged) {
    tryWriteTranscriptCache(p, cache)
  }
  updateSyncSeq(p, currentState, sameSession, prevSeq, cache.stepCount)
  return true
}

/** Perform a full rebuild from byte 0 on an open transcript descriptor and publish outputs atomically. */
function rebuildAndPublishFromFd(
  p: BridgePaths,
  fd: number,
  fdStat: fs.Stats,
  sessionId: string,
  transcriptPath: string,
  currentState: BridgeState | undefined,
  sameSession: boolean,
  prevSeq: number,
  effectiveBusy: boolean,
  overrideBusy: boolean | undefined,
  isSameSourceReset: boolean,
): boolean {
  const delta = readCompleteDeltaFromFd(fd, 0, fdStat.size)
  const rebuilt = createEmptyCache(sessionId, transcriptPath, fdStat.dev, fdStat.ino)
  applyTranscriptSteps(rebuilt, delta.steps)
  reconcileRunningFlags(rebuilt, effectiveBusy)
  rebuilt.offset = delta.nextOffset

  // Reject stale snapshot from a delayed hook (fewer steps than already published for this session)
  // while still publishing any explicit busy/idle transition to mirror-live.json.
  // An explicit truncation or inode replacement of the active sourcePath resets the file instead.
  if (!isSameSourceReset && rebuilt.stepCount < prevSeq) {
    if (overrideBusy !== undefined) {
      atomicWrite(p.mirrorLive, JSON.stringify(buildFallbackLive(overrideBusy)))
    }
    return false
  }

  atomicWrite(p.mirrorTranscript, JSON.stringify(buildTranscriptDocument(sessionId, rebuilt)))
  atomicWrite(
    p.mirrorLive,
    JSON.stringify(buildLiveDocument(effectiveBusy, rebuilt.lastTurnStartMs, rebuilt.turnOutputTokens)),
  )
  atomicWrite(p.feed, formatFeedJsonl(rebuilt.feed))
  tryWriteTranscriptCache(p, rebuilt)
  updateSyncSeq(p, currentState, sameSession, prevSeq, rebuilt.stepCount, isSameSourceReset)
  return true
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
export function syncTranscript(
  p: BridgePaths,
  sessionId: string,
  transcriptPath: string | undefined,
  overrideBusy?: boolean,
  _now = Date.now(),
): boolean {
  if (!transcriptPath) {
    if (overrideBusy !== undefined) {
      atomicWrite(p.mirrorLive, JSON.stringify(buildFallbackLive(overrideBusy)))
    }
    return false
  }

  let stat: fs.Stats
  try {
    stat = fs.statSync(transcriptPath)
  } catch {
    // Still publish explicit idle/busy transitions (e.g. Stop clearing busy) while preserving the last readable transcript.
    if (overrideBusy !== undefined) {
      atomicWrite(p.mirrorLive, JSON.stringify(buildFallbackLive(overrideBusy)))
    }
    return false
  }
  if (!stat.isFile()) {
    if (overrideBusy !== undefined) {
      atomicWrite(p.mirrorLive, JSON.stringify(buildFallbackLive(overrideBusy)))
    }
    return false
  }

  const currentState = readBridgeState(p)
  const sameSession = currentState?.sessionId === sessionId
  const prevSeq = sameSession && typeof currentState?.syncSeq === 'number' ? currentState.syncSeq : -1

  // Preserve idle state if Stop already transitioned busy -> false for this session.
  let effectiveBusy = false
  if (overrideBusy !== undefined) {
    effectiveBusy = overrideBusy
  } else if (sameSession) {
    effectiveBusy = currentState?.busy ?? false
  }

  const cached = readTranscriptCache(p.transcriptCache)
  const isSameSourceCache =
    cached !== undefined && cached.sessionId === sessionId && cached.sourcePath === transcriptPath
  const canUseCache =
    isSameSourceCache && cached.dev === stat.dev && cached.ino === stat.ino && stat.size >= cached.offset

  // Fast path: no new bytes appended -> skip opening/reading transcriptPath completely.
  if (canUseCache && stat.size === cached.offset) {
    return publishWithoutNewSteps(p, cached, currentState, sameSession, prevSeq, effectiveBusy, overrideBusy)
  }

  let fd: number
  try {
    fd = fs.openSync(transcriptPath, 'r')
  } catch {
    if (overrideBusy !== undefined) {
      atomicWrite(p.mirrorLive, JSON.stringify(buildFallbackLive(overrideBusy)))
    }
    return false
  }

  try {
    const fdStat = fs.fstatSync(fd)
    if (!fdStat.isFile()) {
      if (overrideBusy !== undefined) {
        atomicWrite(p.mirrorLive, JSON.stringify(buildFallbackLive(overrideBusy)))
      }
      return false
    }

    // Re-verify inode/device/size on the opened descriptor to eliminate TOCTOU races with rotation/truncation.
    if (
      canUseCache &&
      fdStat.dev === cached.dev &&
      fdStat.ino === cached.ino &&
      fdStat.size >= cached.offset
    ) {
      const delta = readCompleteDeltaFromFd(fd, cached.offset, fdStat.size)
      if (!delta.consumedCompleteBytes) {
        return publishWithoutNewSteps(
          p,
          cached,
          currentState,
          sameSession,
          prevSeq,
          effectiveBusy,
          overrideBusy,
        )
      }

      const mutation = applyTranscriptSteps(cached, delta.steps)
      const runningChanged = reconcileRunningFlags(cached, effectiveBusy)
      cached.offset = delta.nextOffset

      if (cached.stepCount < prevSeq) {
        if (overrideBusy !== undefined) {
          atomicWrite(p.mirrorLive, JSON.stringify(buildFallbackLive(overrideBusy)))
        }
        return false
      }

      const forceMirrorRefresh = needsSessionMirrorRefresh(
        p.mirrorTranscript,
        sessionId,
        currentState,
        sameSession,
      )
      if (forceMirrorRefresh || mutation.rowsMutated || runningChanged) {
        atomicWrite(p.mirrorTranscript, JSON.stringify(buildTranscriptDocument(sessionId, cached)))
      }
      if (forceMirrorRefresh || mutation.feedMutated || !fs.existsSync(p.feed)) {
        atomicWrite(p.feed, formatFeedJsonl(cached.feed))
      }
      atomicWrite(
        p.mirrorLive,
        JSON.stringify(buildLiveDocument(effectiveBusy, cached.lastTurnStartMs, cached.turnOutputTokens)),
      )
      tryWriteTranscriptCache(p, cached)
      updateSyncSeq(p, currentState, sameSession, prevSeq, cached.stepCount)
      return true
    }

    const isSameSourceReset =
      isSameSourceCache &&
      (fdStat.dev !== cached.dev || fdStat.ino !== cached.ino || fdStat.size < cached.offset)

    return rebuildAndPublishFromFd(
      p,
      fd,
      fdStat,
      sessionId,
      transcriptPath,
      currentState,
      sameSession,
      prevSeq,
      effectiveBusy,
      overrideBusy,
      isSameSourceReset,
    )
  } finally {
    fs.closeSync(fd)
  }
}
