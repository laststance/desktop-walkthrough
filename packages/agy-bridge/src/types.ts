/**
 * Antigravity lifecycle hook payload and response contracts, plus shared bridge file shapes.
 *
 * Verified against Antigravity's protojson hook stdin/stdout format (camelCase keys).
 */

/** Lifecycle hook events declared in root `hooks.json`. */
export type HookEventName =
  'SessionStart' | 'PreInvocation' | 'PreToolUse' | 'PostToolUse' | 'PostInvocation' | 'Stop'

/** Common metadata fields sent on stdin for every Antigravity hook event. */
export interface CommonHookPayload {
  conversationId?: string
  rootConversationId?: string
  transcriptPath?: string
  artifactDirectoryPath?: string
  modelName?: string
  lastUserInput?: string
  hookEventName?: string
  cwd?: string
  workspacePaths?: string[]
}

/** Tool call descriptor received on `PreToolUse` and `PostToolUse`. */
export interface HookToolCall {
  id?: string
  name?: string
  args?: Record<string, unknown>
}

/** Full union of fields received across the six Antigravity hook events. */
export interface AntigravityHookPayload extends CommonHookPayload {
  stepIdx?: number
  toolCall?: HookToolCall
  error?: string
  result?: string
  invocationNum?: number
  initialNumSteps?: number
  executionNum?: number
  terminationReason?: string
  fullyIdle?: boolean
  continuationActive?: boolean
}

/** Step injected into the Antigravity trajectory via `PreInvocation` or `PostInvocation`. */
export type InjectedStep =
  | { userMessage: string }
  | { systemMessage: { systemMessage: string; metadata?: Record<string, unknown> } }
  | { errorMessage: { userMessage: string } }

/** Result returned by the bridge dispatcher: `null` emits empty stdout (required for PreToolUse/PostToolUse passthrough). */
export interface HookResponse {
  /** JSON object to print on stdout, or `null` to emit empty stdout (passthrough). */
  stdout: Record<string, unknown> | null
  exitCode: number
  /** True when the handler already flushed `stdout` before committing side effects (e.g. inbox delivery). */
  stdoutWritten?: boolean
}

/** `bridge/state.json` shared with StatusHUD and `dw`. */
export interface BridgeState {
  busy: boolean
  turnId?: string
  stopped: boolean
  sessionId: string
  at: number
  /** Tells StatusHUD this Bridge maintains `bridge/tool-running` so it can tell thinking from acting. */
  tools?: boolean
  /** Highest transcript step count / monotonic sync guard against out-of-order delayed hooks. */
  syncSeq?: number
}

/** One entry in `bridge/feed.jsonl` (plain feed fallback in `hud/Mirror.swift`). */
export interface FeedEntry {
  role: 'you' | 'agent' | 'tool' | 'hud'
  text: string
  ts: number
}

/** Paths of every file the Antigravity bridge shares with `scripts/dw` and `StatusHUD`. */
export interface BridgePaths {
  home: string
  bridge: string
  feed: string
  state: string
  inbox: string
  inboxOffset: string
  control: string
  controlOffset: string
  stop: string
  owner: string
  harness: string
  watchGen: string
  log: string
  errors: string
  status: string
  ask: string
  typing: string
  alive: string
  toolClass: string
  toolRunning: string
  toolAt: string
  ack: string
  mirrorTranscript: string
  mirrorLive: string
  transcriptCache: string
  lock: string
}
