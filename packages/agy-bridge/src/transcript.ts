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
  let cut = -1
  for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', at + 1)) {
    if (lines === maxLines && cut === -1) cut = at
    lines += 1
  }
  if (cut === -1 && text.length <= maxChars) return maskSecrets(text)
  const end = Math.min(cut === -1 ? text.length : cut, maxChars)
  return { head: maskSecrets(text.slice(0, end + 256)).slice(0, end), lines, chars: text.length }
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
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, clipValue(item, depth + 1)]),
  )
}

/** Mask and bound a prompt or reply text block. */
function rowText(text: string): string {
  const masked = maskSecrets(text)
  return masked.length > TEXT_CHARS ? `${masked.slice(0, TEXT_CHARS)}…` : masked
}

/**
 * Unwrap Antigravity's JSON-stringified tool argument fields (e.g., `"\"echo hi\""` -> `"echo hi"`,
 * `"5000"` -> `5000`) so Mirror tool renderers receive natural values.
 */
export function unwrapToolArgs(args: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!args || typeof args !== 'object') return {}
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(args)) {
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
          out[key] = JSON.parse(trimmed)
          continue
        } catch {
          // Leave raw string as-is when not valid JSON
        }
      }
    }
    out[key] = value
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

/** Detect whether a `GENERIC` tool result represents an error. */
function isToolOutputError(content: string): boolean {
  return (
    /Encountered error in tool execution/.test(content) || /Command exited with code [1-9]\d*/.test(content)
  )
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

/** Parse ISO timestamp to epoch ms, falling back to `fallback`. */
function parseTimestamp(iso: string | undefined, fallback: number): number {
  if (!iso) return fallback
  const ms = Date.parse(iso)
  return Number.isFinite(ms) ? ms : fallback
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
  now = Date.now(),
): ConvertedTranscript {
  const rows: Row[] = []
  const feed: FeedEntry[] = []
  let lastTurnStartMs: number | undefined
  let turnOutputTokens = 0

  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i]
    if (!step) continue
    const stepIdx = typeof step.step_index === 'number' ? step.step_index : i
    const ts = parseTimestamp(step.created_at, now)

    if (step.type === 'USER_INPUT' && typeof step.content === 'string') {
      const extracted = extractUserRequest(step.content)
      if (!extracted) continue
      if (extracted.origin === 'composer') {
        lastTurnStartMs = ts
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
        for (let cIdx = 0; cIdx < calls.length; cIdx += 1) {
          const call = calls[cIdx]
          if (!call) continue
          const toolName = typeof call.name === 'string' && call.name !== '' ? call.name : 'tool'
          const unwrappedArgs = unwrapToolArgs(call.args)
          const resultStep = pairedResults[cIdx]
          const hasResult = resultStep !== undefined
          const rawOutput = typeof resultStep?.content === 'string' ? resultStep.content : undefined
          const errored =
            (rawOutput !== undefined && isToolOutputError(rawOutput)) || resultStep?.status === 'ERROR'
          const toolEntry: ToolCall = {
            tool: toolName,
            input: clipValue(unwrappedArgs),
            isRunning: !hasResult && isBusy,
            isErrored: errored,
            isInterrupted: false,
            ...(rawOutput === undefined ? {} : { output: clipText(rawOutput) }),
          }
          rows.push({ kind: 'tool', id: `tool-${stepIdx}-${cIdx}`, ...toolEntry })
          feed.push({ role: 'tool', text: maskSecrets(formatFeedTool(toolName, unwrappedArgs)), ts })
        }
        // Advance past the paired GENERIC steps so they are not reprocessed.
        i += pairedResults.length
      }
      continue
    }

    if (step.type === 'ERROR_MESSAGE' && typeof step.content === 'string') {
      const trimmed = step.content.trim()
      if (trimmed === '') continue
      const text = maskSecrets(trimmed)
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
  if (!transcriptPath) return false
  let raw: string
  try {
    raw = fs.readFileSync(transcriptPath, 'utf8')
  } catch {
    return false
  }
  const steps = parseTranscriptLines(raw)
  const currentState = readBridgeState(p)
  const sameSession = currentState?.sessionId === sessionId
  const prevSeq = sameSession && typeof currentState?.syncSeq === 'number' ? currentState.syncSeq : -1

  // Reject stale snapshot from a delayed hook (fewer steps than already published for this session)
  if (steps.length < prevSeq && overrideBusy === undefined) {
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
