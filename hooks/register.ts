import type { EngineInterface, Register } from 'claude-code'

import { flushMirror, noteTurnComplete, noteTurnStart, registerMirror } from './mirror'
import { maskSecrets } from './secrets'

export { maskSecrets } from './secrets'

/**
 * hud-bridge: connects a Claude Code session to the desktop-walkthrough HUD through plain files,
 * so the person can read the conversation, talk to the agent and stop it from any desktop
 * without switching to the terminal that hosts the session.
 *
 * It exists because the first HUD mirrored the terminal as an image and typed messages into it,
 * which was unreadable and collided with focus. It ships as this plugin's hooks module, so it
 * loads in every Claude Code session; it stays dormant unless a HUD is running and `dw start`
 * named this session as the walkthrough's owner.
 *
 * Files under the state folder (`$DW_HOME`, default `~/.local/state/desktop-walkthrough`):
 * - `bridge/feed.jsonl`    mod → HUD  the conversation: prompts, the agent's text, one line per tool call
 * - `bridge/owner`         dw → mod   id of the session the walkthrough belongs to
 * - `bridge/mod.log`       mod → dw   one line per load: time and session id
 * - `bridge/state.json`    mod → HUD  `{ busy, turnId, stopped, sessionId, at, tools }`
 * - `bridge/inbox.jsonl`   HUD → mod  `{"text": "..."}` lines typed in the HUD's message box
 * - `bridge/control.jsonl` HUD → mod  `{"cmd": "stop", "turnId"?: "..."}` | `{"cmd": "resume"}` lines from the stop button or shortcut
 * - `bridge/stop`          both       "on" / "off": the one source of truth for stop
 * - `bridge/tool-class`    mod → HUD  what the newest tool call of the running turn is: "skill", "waiting" or "other"
 * - `bridge/tool-running`  mod → HUD  present while one or more tool calls run: `{ count, class, startedAt }`
 * - `bridge/tool-at`       mod → HUD  rewritten at every tool call: the agent reacted (ends the HUD's delivery progress)
 * - `bridge/ack`           mod → HUD  `{ kind, at, offset }` after a HUD message or stop was handed to the session
 * - `bridge/mirror-transcript.json`, `bridge/mirror-live.json`  mod → HUD  the Mirror's documents (see mirror.ts)
 * - `status.txt`           mod → HUD  the status line, for tools that do not narrate through `dw say`
 * - `typing`, `hud.alive`   HUD → mod  message being typed, heartbeat
 */
const FEED_LIMIT = 300
/** A heartbeat older than this means the HUD is gone and its typing flag is stale. */
const HUD_STALE_MS = 8000
/** Bash commands that drive the GUI: these wait while the person has taken over the Mac. */
const GUI_COMMAND = /agent-desktop|desktop-walkthrough|(^|[\s;&|(])dw\s/

/** Maximum consecutive delivery failures for one inbox line before skipping it. */
const MAX_INBOX_RETRIES = 5

type Paths = {
  feed: string
  state: string
  inbox: string
  control: string
  stop: string
  owner: string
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
  bridge: string
}

type FeedEntry = { role: 'you' | 'agent' | 'tool' | 'hud'; text: string; ts: number }
type RunningTool = { id: number; toolClass: ToolClass; startedAt: number }

/** Bridge state; module variables start over on every reload, the files carry what the HUD needs. */
const S = {
  paths: undefined as Paths | undefined,
  feed: [] as FeedEntry[],
  seenMessage: undefined as string | undefined,
  inboxOffset: -1,
  controlOffset: -1,
  anchoredOwnerKey: undefined as string | undefined,
  controlAnchoredKey: undefined as string | undefined,
  inboxAnchoredKey: undefined as string | undefined,
  inboxFailedOffset: -1,
  inboxFailures: 0,
  runningTurn: undefined as string | undefined,
  runningTools: [] as RunningTool[],
  nextToolSeq: 0,
  wasActive: false,
  polling: false,
  controlPolling: false,
  inboxPolling: false,
  stopSeq: 0,
  toolSyncChain: Promise.resolve(),
  errorWriteChain: Promise.resolve(),
}

/** Reset in-memory session state on session start or reload. */
function resetSessionState() {
  S.paths = undefined
  S.feed = []
  S.seenMessage = undefined
  S.inboxOffset = -1
  S.controlOffset = -1
  S.anchoredOwnerKey = undefined
  S.controlAnchoredKey = undefined
  S.inboxAnchoredKey = undefined
  S.inboxFailedOffset = -1
  S.inboxFailures = 0
  S.runningTurn = undefined
  S.runningTools = []
  S.nextToolSeq = 0
  S.wasActive = false
  S.polling = false
  S.controlPolling = false
  S.inboxPolling = false
  S.stopSeq = 0
  S.toolSyncChain = Promise.resolve()
  S.errorWriteChain = Promise.resolve()
}

/**
 * Resolve the state folder once per load, from the same variables the `dw` script uses.
 *
 * @returns Absolute paths of every file shared with the HUD.
 */
async function paths($: EngineInterface): Promise<Paths> {
  if (S.paths) return S.paths
  const custom = await $.env.get('DW_HOME')
  const home = custom ?? `${(await $.env.get('HOME')) ?? ''}/.local/state/desktop-walkthrough`
  const bridge = `${home}/bridge`
  S.paths = {
    feed: `${bridge}/feed.jsonl`,
    state: `${bridge}/state.json`,
    inbox: `${bridge}/inbox.jsonl`,
    control: `${bridge}/control.jsonl`,
    stop: `${bridge}/stop`,
    owner: `${bridge}/owner`,
    log: `${bridge}/mod.log`,
    errors: `${bridge}/errors.txt`,
    status: `${home}/status.txt`,
    ask: `${home}/ask.json`,
    typing: `${home}/typing`,
    alive: `${home}/hud.alive`,
    toolClass: `${bridge}/tool-class`,
    toolRunning: `${bridge}/tool-running`,
    toolAt: `${bridge}/tool-at`,
    ack: `${bridge}/ack`,
    bridge,
  }
  return S.paths
}

/** True while a HUD is running: it rewrites its heartbeat file every second. */
async function isHudAlive($: EngineInterface): Promise<boolean> {
  try {
    const { mtimeMs } = await $.fs.stat((await paths($)).alive)
    return Date.now() - mtimeMs < HUD_STALE_MS
  } catch {
    return false
  }
}

/**
 * True when this session owns the running walkthrough.
 *
 * The plugin loads in every Claude Code session, so each session's copy of the mod must ignore
 * a HUD started from another session. `dw start` records `CLAUDE_CODE_SESSION_ID` in the owner
 * file; called before anything that reads or answers the HUD.
 */
async function isOwner($: EngineInterface): Promise<boolean> {
  try {
    const { owner } = await paths($)
    if (!(await $.fs.exists(owner))) return false
    const id = String(await $.fs.read(owner)).trim()
    return id !== '' && id === (await $.session.id())
  } catch {
    return false
  }
}

/** Active = a HUD is running and it belongs to this session. */
async function isActive($: EngineInterface): Promise<boolean> {
  return (await isHudAlive($)) && (await isOwner($))
}

/** Leave a trace that the mod loaded here: `dw start` reads it to tell "not loaded" from "not answering". */
async function logLoaded($: EngineInterface) {
  const { log } = await paths($)
  let lines: string[] = []
  try {
    if (await $.fs.exists(log)) lines = String(await $.fs.read(log)).split('\n').filter(l => l !== '')
  } catch {
    lines = []
  }
  lines.push(`${new Date().toISOString()} ${await $.session.id()}`)
  await $.fs.write(log, lines.slice(-50).join('\n') + '\n')
}

/** Read the shared stop switch; hooks and timers may not share memory, so the file decides. */
async function isStopOn($: EngineInterface): Promise<boolean> {
  try {
    const { stop } = await paths($)
    return (await $.fs.exists(stop)) && String(await $.fs.read(stop)).trim() === 'on'
  } catch {
    return false
  }
}

/** True while a live HUD asks GUI automation to wait: the person is typing a message in it. */
async function shouldWait($: EngineInterface): Promise<boolean> {
  const p = await paths($)
  if (!(await $.fs.exists(p.typing))) return false
  return isHudAlive($)
}

/** Append one diagnostic line to `bridge/errors.txt` without discarding earlier lines. */
function appendError($: EngineInterface, errorPath: string, message: string): Promise<void> {
  const run = async () => {
    let existing = ''
    try {
      existing = String(await $.fs.read(errorPath))
    } catch (err: unknown) {
      // Do not overwrite existing diagnostics if reading failed for any reason other than missing file
      if (!(await isConfirmedMissing($, errorPath, err))) return
      existing = ''
    }
    const prefix = existing === '' || existing.endsWith('\n') ? existing : `${existing}\n`
    await $.fs.write(errorPath, `${prefix}${new Date().toISOString()} ${message}\n`).catch(() => undefined)
  }
  const next = S.errorWriteChain.then(run, run)
  S.errorWriteChain = next
  return next
}

/** End the main loop's running turn, the id taken from memory or from the state file. */
async function abortRunningTurn($: EngineInterface) {
  const p = await paths($)
  let turnId = S.runningTurn
  if (turnId === undefined) {
    try {
      turnId = (JSON.parse(String(await $.fs.read(p.state))) as { turnId?: string }).turnId
    } catch {
      turnId = undefined
    }
  }
  if (turnId === undefined) return
  await $.turn.abort({ turnId }).catch(async (err: unknown) => {
    // Recorded, not swallowed: a stop that did not stop must be diagnosable
    await appendError($, p.errors, `turn.abort(${turnId}) failed: ${String(err)}`)
  })
}

/**
 * Rewrite the feed file with the newest entries (the HUD re-reads it on change).
 *
 * @param force - Write even without new entries: used when this session takes the HUD over,
 *   so a feed left by another session is replaced.
 */
async function pushFeed($: EngineInterface, entries: FeedEntry[], force = false) {
  if (entries.length === 0 && !force) return
  // Secrets are hidden here, the one place every mirror entry passes through
  const shown = entries.map(entry => ({ ...entry, text: maskSecrets(entry.text) }))
  S.feed = [...S.feed, ...shown].slice(-FEED_LIMIT)
  await $.fs.write((await paths($)).feed, S.feed.map(e => JSON.stringify(e)).join('\n') + '\n')
}

async function writeState($: EngineInterface) {
  const state = {
    busy: S.runningTurn !== undefined,
    turnId: S.runningTurn,
    stopped: await isStopOn($),
    sessionId: await $.session.id(),
    at: Date.now(),
    // Tells StatusHUD this Bridge maintains `bridge/tool-running` so it can tell thinking from acting
    tools: true,
  }
  await $.fs.write((await paths($)).state, JSON.stringify(state))
}

/** Serialize updates to `bridge/tool-running` so an older stalled write cannot recreate a removed marker. */
function syncToolRunning($: EngineInterface, p: Paths, expectedOwnerKey?: string): Promise<void> {
  const run = async () => {
    const owned =
      expectedOwnerKey !== undefined ? await isSameActiveOwner($, p, expectedOwnerKey) : await isActive($)
    if (!owned) return
    const latest = S.runningTools[S.runningTools.length - 1]
    if (!latest) {
      await $.fs.remove(p.toolRunning).catch(() => undefined)
      return
    }
    await $.fs
      .write(
        p.toolRunning,
        JSON.stringify({ count: S.runningTools.length, class: latest.toolClass, startedAt: latest.startedAt }),
      )
      .catch(() => undefined)
  }
  const next = S.toolSyncChain.then(run, run)
  S.toolSyncChain = next
  return next
}

/** Tools that only look: a line about them tells the person nothing about what is happening on screen. */
const QUIET_TOOLS: ReadonlySet<string> = new Set(['Read', 'Grep', 'Glob', 'ToolSearch', 'TodoWrite'])

/**
 * Whether a tool call may replace the status line of the bar with its own description.
 *
 * Why it exists: the bar showed `Read: /tmp/…png` for minutes while the person was meant to answer a
 * question, because every un-narrated tool call overwrote the narration. Called by the `tool.call` hook.
 *
 * @param tool - Name of the tool being called.
 * @param isGuiCommand - True for `dw` / agent-desktop commands, which narrate through `dw say`.
 * @param questionPending - True while a `dw ask` / `dw wait-user` question is open: its line stays.
 * @returns False when the line already on the bar should stay.
 *
 * @example
 * showsToolOnBar('Read', false, false) // false: the last narration stays
 * showsToolOnBar('Bash', false, false) // true: an un-narrated command is shown
 */
export function showsToolOnBar(tool: string, isGuiCommand: boolean, questionPending: boolean): boolean {
  return !isGuiCommand && !questionPending && !QUIET_TOOLS.has(tool)
}

/** What a tool call is, for the state the bar shows at its trailing end. */
export type ToolClass = 'skill' | 'waiting' | 'other'

/**
 * Files of this skill: its source, in an install (a `skills/` folder) or in the checkout of its
 * repository (`~/repository/desktop-walkthrough`), and its private notes. The parent folder is
 * named because other folders share the skill's name without holding its source
 * (`~/.local/state/desktop-walkthrough`, `~/.config/Product Inspiration/desktop-walkthrough`).
 */
const SKILL_FILE = /(skills|repository)\/desktop-walkthrough\/|\.config\/desktop-walkthrough\/notes\.md/
/**
 * A Bash command that works on the skill rather than with it: it names a source folder of the
 * skill or any script under `desktop-walkthrough/scripts/` except `dw`, runs one of the skill's
 * check scripts from inside the skill folder (`scripts/hud-unit`, `scripts/dw-check`, …),
 * changes into the skill folder, builds or runs the HUD binary, or drives a scratch HUD.
 * Merely calling `…/desktop-walkthrough/scripts/dw` is using the skill and does not match.
 */
const SKILL_COMMAND =
  /desktop-walkthrough\/(hud|hud-tests|hooks|explainer|references|\.claude-plugin|SKILL\.md|README\.md|scripts\/(?!dw(?![\w-]))[\w-]+)|(?:^|[\s;&|(])(?:\.\/)?scripts\/(hud-unit|hud-acting-check|hud-preview-check|hud-golden|dw-check|handout-check|typecheck-hooks)(?![\w-])|cd\s+\S*(skills|repository)\/desktop-walkthrough(?![\w/.-])|\bStatusHUD\b|\bDW_HOME=/
/** A Bash command that blocks until the user answers on the HUD. */
const WAIT_COMMAND = /(^|[\s;&|(/])dw["']?\s+(wait-user|ask)\b|\$\{?DW\}?["']?\s+(wait-user|ask)\b/
/** Tools that exist to wait: for the user, for a timer, for a background task. */
const WAITING_TOOLS: ReadonlySet<string> = new Set(['AskUserQuestion', 'Monitor', 'ScheduleWakeup'])

/**
 * Class of a tool call, so the HUD can tell "updating the skill" and "waiting" from other work.
 * Whether the walkthrough itself is acting is not decided here: `dw` reports that when it runs.
 *
 * Why it exists: the bar showed a stop button all the time, also while the agent edited its own
 * skill or waited for an answer. Called by the `tool.call` hook, which writes the result for the HUD.
 *
 * @param tool - Name of the tool being called.
 * @param input - Its input (`command`, `file_path`, `run_in_background`, …).
 * @returns The class, or undefined for a tool that only looks at something outside the skill:
 *   the class of the call before it stays.
 *
 * @example
 * classifyTool('Edit', { file_path: '/x/repository/desktop-walkthrough/hud/Bar.swift' }) // 'skill'
 * classifyTool('Bash', { command: '$DW wait-user "読んでください"' })                  // 'waiting'
 * classifyTool('Bash', { command: 'git status' })                                    // 'other'
 */
export function classifyTool(tool: string, input: Record<string, unknown>): ToolClass | undefined {
  const text = (key: string) => (typeof input[key] === 'string' ? (input[key] as string) : '')
  if (WAITING_TOOLS.has(tool)) return 'waiting'
  if (tool === 'Bash') {
    const command = text('command')
    // A wait in the background returns at once: the agent goes on working
    if (input.run_in_background !== true && WAIT_COMMAND.test(command)) return 'waiting'
    return SKILL_COMMAND.test(command) ? 'skill' : 'other'
  }
  const target = text('file_path') || text('path') || text('notebook_path')
  if (SKILL_FILE.test(target)) return 'skill'
  // Looking at a file outside the skill says nothing about what the agent is busy with
  return QUIET_TOOLS.has(tool) ? undefined : 'other'
}

/** One line describing a tool call: the Bash description when the model gave one. */
function describeTool(tool: string, input: Record<string, unknown>): string {
  const pick = (k: string) => (typeof input[k] === 'string' ? (input[k] as string) : undefined)
  // Bash: the description and the whole command, never shortened, so the user can follow every step
  if (tool === 'Bash') {
    const desc = pick('description')
    const command = pick('command') ?? ''
    return `${tool}${desc ? `: ${desc}` : ''}\n$ ${command}${input.run_in_background === true ? '\n(background)' : ''}`
  }
  const detail = pick('description') ?? pick('file_path') ?? pick('pattern') ?? pick('url') ?? pick('query') ?? pick('name_path_pattern') ?? pick('relative_path') ?? pick('prompt') ?? ''
  return `${tool}${detail ? `: ${detail}` : ''}`
}

/** Compute UTF-8 byte length of a string without depending on DOM/Node globals. */
function utf8ByteLength(text: string): number {
  let bytes = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code <= 0x7f) {
      bytes += 1
    } else if (code <= 0x7ff) {
      bytes += 2
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4
        i += 1
      } else {
        bytes += 3
      }
    } else {
      bytes += 3
    }
  }
  return bytes
}

type JsonlEntry = {
  startOffset: number
  endOffset: number
  complete: boolean
  parsed?: Record<string, unknown>
}

/**
 * Read the bytes appended to a HUD → mod file since the last poll, tracking exact UTF-8 byte
 * offsets per line so failed deliveries can retry the same line without advancing past it.
 *
 * Uses a single `stat` call on an idle tick (no `exists` check first; a missing file counts as empty).
 */
type ReadLinesResult = { lines: JsonlEntry[]; offset: number; reset: boolean }

/** True only when a filesystem error specifically reports a missing file (ENOENT / no such file). */
function isNotFoundError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code
  if (code === 'ENOENT') return true
  return /\bENOENT\b|no such file|not found/i.test(String(err))
}

/** Confirm a failed `stat` is a genuinely absent file (not a transient permission/IO error on an existing file). */
async function isConfirmedMissing($: EngineInterface, path: string, err: unknown): Promise<boolean> {
  if (isNotFoundError(err)) return true
  try {
    return !(await $.fs.exists(path))
  } catch {
    return false
  }
}

async function readNewLines($: EngineInterface, path: string, offset: number): Promise<ReadLinesResult> {
  let size: number
  try {
    size = (await $.fs.stat(path)).size
  } catch (err: unknown) {
    // Only a confirmed missing file resets to 0; propagate permission/IO errors so cursors stay intact
    if (await isConfirmedMissing($, path, err)) return { lines: [] as JsonlEntry[], offset: 0, reset: offset > 0 }
    throw err
  }
  // First poll (or a truncated file): start at the end so old lines are not replayed
  if (offset < 0 || size < offset) return { lines: [] as JsonlEntry[], offset: size, reset: true }
  if (size === offset) return { lines: [] as JsonlEntry[], offset, reset: false }
  const added = String(await $.fs.read(path, { offset, length: size - offset }))
  const lines: JsonlEntry[] = []
  let cursor = offset
  let pos = 0
  while (pos < added.length) {
    const nl = added.indexOf('\n', pos)
    const complete = nl !== -1
    const rawEnd = complete ? nl + 1 : added.length
    const chunk = added.slice(pos, rawEnd)
    const trimmed = (complete ? added.slice(pos, nl) : chunk).trim()
    const startOffset = cursor
    const endOffset = cursor + utf8ByteLength(chunk)
    cursor = endOffset
    pos = rawEnd
    let parsed: Record<string, unknown> | undefined
    // Wait for the terminating newline before parsing so a half-written JSONL record is never acted on early
    if (complete && trimmed !== '') {
      try {
        const value: unknown = JSON.parse(trimmed)
        if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
          parsed = value as Record<string, unknown>
        }
      } catch {
        parsed = undefined
      }
    }
    lines.push({ startOffset, endOffset, complete, parsed })
  }
  return { lines, offset: size, reset: false }
}

/** Pull the conversation rows stored since the last poll into the feed. */
async function syncFeed($: EngineInterface) {
  const fresh = await $.session.messages(S.seenMessage === undefined ? { last: 60 } : { after: S.seenMessage })
  if (!Array.isArray(fresh)) return
  const entries: FeedEntry[] = []
  for (const m of fresh) {
    if (m.uuid) S.seenMessage = m.uuid
    const text = m.text.trim()
    // The person's prompts; reminders and tool results are left out of the mirror
    if (m.role === 'user' && text !== '' && !text.startsWith('<') && (m.toolResults ?? []).length === 0) {
      entries.push({ role: 'you', text, ts: Date.now() })
    }
    if (m.role === 'assistant') {
      if (text !== '') entries.push({ role: 'agent', text, ts: Date.now() })
      for (const use of m.toolUses) entries.push({ role: 'tool', text: describeTool(use.tool, use.input), ts: Date.now() })
    }
  }
  await pushFeed($, entries)
}

/** Identify the current walkthrough owner generation (`undefined` on `stat` error so callers never synthesize a bogus key). */
async function ownerGenerationKey($: EngineInterface, ownerPath: string): Promise<string | undefined> {
  const sid = await $.session.id()
  try {
    const st = await $.fs.stat(ownerPath)
    return `${sid}:${st.mtimeMs}`
  } catch {
    return undefined
  }
}

/** True when this session still owns the walkthrough under the exact owner generation that started the operation. */
async function isSameOwner($: EngineInterface, p: Paths, expectedKey: string): Promise<boolean> {
  if (!(await isOwner($))) return false
  return (await ownerGenerationKey($, p.owner)) === expectedKey
}

/** True when this session still actively owns a live HUD under the exact owner generation that read the message. */
async function isSameActiveOwner($: EngineInterface, p: Paths, expectedKey: string): Promise<boolean> {
  if (!(await isActive($))) return false
  return (await ownerGenerationKey($, p.owner)) === expectedKey
}

/** Deactivate only if the HUD is still on `expectedKey`, so a stale poll never clobbers a newer generation. */
async function deactivateIfSameGeneration($: EngineInterface, expectedKey: string) {
  if (S.anchoredOwnerKey !== expectedKey) return
  S.wasActive = false
  const stillOwner = await isOwner($)
  if (!stillOwner && S.anchoredOwnerKey === expectedKey) {
    S.anchoredOwnerKey = undefined
    S.controlAnchoredKey = undefined
    S.inboxAnchoredKey = undefined
  }
}

type StopBoundary = { controlSize: number; stopSeq: number }

/** Current byte length of `control.jsonl` (0 if absent, -1 on non-ENOENT error), paired with `S.stopSeq`. */
async function captureStopBoundary($: EngineInterface, controlPath: string): Promise<StopBoundary> {
  const stopSeq = S.stopSeq
  try {
    return { controlSize: (await $.fs.stat(controlPath)).size, stopSeq }
  } catch (err: unknown) {
    return { controlSize: (await isConfirmedMissing($, controlPath, err)) ? 0 : -1, stopSeq }
  }
}

/**
 * Lift `bridge/stop` only when no newer `stop` command arrived (processed or still unread in
 * `control.jsonl`) after `boundary` was captured, and the original owner generation still holds the HUD.
 */
async function liftStopIfSuperseded(
  $: EngineInterface,
  p: Paths,
  boundary: StopBoundary,
  ownerKey: string,
  requireLiveHud: boolean,
) {
  if (S.stopSeq !== boundary.stopSeq || boundary.controlSize < 0) return
  try {
    let newer = await readNewLines($, p.control, boundary.controlSize)
    if (newer.reset && newer.offset > 0) {
      newer = await readNewLines($, p.control, 0)
    }
    if (newer.lines.some(item => !item.complete || item.parsed?.cmd === 'stop')) return
  } catch {
    // If control.jsonl became unreadable while pending, keep Stop conservative rather than clearing it blindly
    return
  }
  if (S.stopSeq !== boundary.stopSeq) return
  const stillOwned = requireLiveHud ? await isSameActiveOwner($, p, ownerKey) : await isSameOwner($, p, ownerKey)
  // Re-check stopSeq after the ownership await so a Stop processed during that await is never cleared
  if (!stillOwned || S.stopSeq !== boundary.stopSeq) return
  await $.fs.write(p.stop, 'off').catch(() => undefined)
  await writeState($).catch(() => undefined)
}

/**
 * True when a `control.jsonl` stop record belongs to an ended turn after `bridge/stop` is already off.
 *
 * Why it exists: the HUD attaches `turnId` from `state.json` to stop records and may re-send stop when
 * the first request goes unacknowledged. Once `bridge/stop` is off and another turn begins (or the
 * session goes idle), a delayed stop for an older turn must be dropped so it never aborts the newer turn.
 * Records without `turnId` or arriving while `bridge/stop` is still on are never dropped.
 *
 * @param cmdTurnId - Optional `turnId` field from the `control.jsonl` record.
 * @param runningTurn - Current `S.runningTurn` (undefined when idle).
 * @param stopOn - True when `bridge/stop` is currently `"on"`.
 * @returns True when the stop record is stale and must be ignored.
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

/** Apply ⏹ stop / resume requests independently of inbox IO and pending prompt submissions. */
async function pollControl($: EngineInterface) {
  const ownerKey = S.controlAnchoredKey
  if (ownerKey === undefined || ownerKey !== S.anchoredOwnerKey) return
  const p = await paths($)
  let control: ReadLinesResult
  try {
    control = await readNewLines($, p.control, S.controlOffset)
  } catch {
    return
  }
  if (S.controlAnchoredKey !== ownerKey) return
  if (control.lines.length === 0) {
    S.controlOffset = control.offset
    return
  }
  if (!(await isSameActiveOwner($, p, ownerKey))) {
    await deactivateIfSameGeneration($, ownerKey)
    return
  }

  for (const item of control.lines) {
    if (S.controlAnchoredKey !== ownerKey) return
    if (!item.parsed) {
      if (item.complete) S.controlOffset = item.endOffset
      else break
      continue
    }
    S.controlOffset = item.endOffset
    const c = item.parsed
    if (c.cmd === 'stop') {
      // Only check bridge/stop when a turnId is present and differs from the running turn so matching or legacy stops add zero I/O
      const hasTurnId = typeof c.turnId === 'string' && c.turnId.trim() !== ''
      if (hasTurnId && c.turnId !== S.runningTurn) {
        const stopOn = await isStopOn($)
        if (S.controlAnchoredKey !== ownerKey) return
        if (isStaleStopCommand(c.turnId, S.runningTurn, stopOn)) {
          continue
        }
        if (!(await isSameActiveOwner($, p, ownerKey))) return
      }
      S.stopSeq += 1
      S.runningTools = []
      // Immediate stop: abort the running turn BEFORE best-effort disk/feed updates so a feed write error cannot block Stop
      await abortRunningTurn($)
      await syncToolRunning($, p, ownerKey)
      if (await isSameActiveOwner($, p, ownerKey)) {
        await pushFeed($, [{ role: 'hud', text: '⏹ 停止ボタンが押されました（処理を中断）', ts: Date.now() }]).catch(() => undefined)
      }
    }
    if (!(await isSameActiveOwner($, p, ownerKey))) return
    await writeState($).catch(() => undefined)
    // The HUD shows the press as "on its way" until this says the session took it
    await $.fs.write(p.ack, JSON.stringify({ kind: 'control', at: Date.now(), offset: S.controlOffset })).catch(() => undefined)
  }
}

/** Deliver messages typed in the HUD sequentially; runs independently of Stop control polling. */
async function pollInbox($: EngineInterface) {
  const ownerKey = S.inboxAnchoredKey
  if (ownerKey === undefined || ownerKey !== S.anchoredOwnerKey) return
  const p = await paths($)
  let inbox: ReadLinesResult
  try {
    inbox = await readNewLines($, p.inbox, S.inboxOffset)
  } catch {
    return
  }
  if (S.inboxAnchoredKey !== ownerKey) return
  if (inbox.lines.length === 0) {
    S.inboxOffset = inbox.offset
    if (inbox.reset) {
      S.inboxFailedOffset = -1
      S.inboxFailures = 0
    }
    return
  }
  // Re-verify active ownership under the exact generation that read inbox.jsonl
  if (!(await isSameActiveOwner($, p, ownerKey))) {
    await deactivateIfSameGeneration($, ownerKey)
    return
  }

  for (const item of inbox.lines) {
    if (S.inboxAnchoredKey !== ownerKey) return
    if (!item.parsed) {
      if (item.complete) {
        S.inboxOffset = item.endOffset
        S.inboxFailedOffset = -1
        S.inboxFailures = 0
        continue
      }
      // Partial line without trailing newline: wait for the next tick once writing finishes
      break
    }
    const text = typeof item.parsed.text === 'string' ? item.parsed.text.trim() : ''
    if (text === '') {
      S.inboxOffset = item.endOffset
      S.inboxFailedOffset = -1
      S.inboxFailures = 0
      continue
    }
    let submittedViaPrompt = false
    let stopBoundary: StopBoundary = { controlSize: -1, stopSeq: S.stopSeq }
    try {
      if (S.runningTurn !== undefined && !(await isStopOn($))) {
        // Mid-turn: reaches the agent with its next request, like a message typed while it works
        const result = (await $.session.append({
          message: { type: 'user', content: [{ type: 'text', text: `The user sent this message from the HUD while you were working:\n${text}` }] },
        })) as { deny?: string } | undefined
        if (result?.deny !== undefined) {
          throw new Error(`session.append denied: ${result.deny}`)
        }
      } else {
        // Idle (or stopped): snapshot Stop boundary before submit so a Stop pressed while pending is preserved
        stopBoundary = await captureStopBoundary($, p.control)
        const result = (await $.prompt.submit({ text, asUser: true })) as { drop?: unknown } | undefined
        if (result?.drop !== undefined) {
          throw new Error('prompt.submit dropped')
        }
        submittedViaPrompt = true
      }
    } catch (err: unknown) {
      // Do not touch retry/cursor state if ownership moved to a newer generation while delivery was pending
      if (S.inboxAnchoredKey !== ownerKey) return
      if (S.inboxFailedOffset === item.startOffset) {
        S.inboxFailures += 1
      } else {
        S.inboxFailedOffset = item.startOffset
        S.inboxFailures = 1
      }
      if (S.inboxFailures >= MAX_INBOX_RETRIES) {
        // Skip after 5 consecutive failures so one bad delivery cannot block later messages forever
        S.inboxOffset = item.endOffset
        S.inboxFailedOffset = -1
        S.inboxFailures = 0
        if (!(await isSameActiveOwner($, p, ownerKey))) {
          await deactivateIfSameGeneration($, ownerKey)
          return
        }
        await appendError($, p.errors, `inbox delivery failed after ${MAX_INBOX_RETRIES} attempts: ${String(err)}`)
        await pushFeed($, [{ role: 'hud', text: '✉️ メッセージを渡せませんでした', ts: Date.now() }]).catch(() => undefined)
        continue
      }
      // Keep S.inboxOffset before this line and retry on the next fast-timer tick
      break
    }
    // Only commit cursor for the same owner generation (never overwrite a newer generation's EOF anchor)
    if (S.inboxAnchoredKey !== ownerKey) return
    S.inboxOffset = item.endOffset
    S.inboxFailedOffset = -1
    S.inboxFailures = 0
    // Discard shared-file completion effects if another session took ownership while delivery was pending
    if (!(await isSameActiveOwner($, p, ownerKey))) {
      await deactivateIfSameGeneration($, ownerKey)
      return
    }
    if (submittedViaPrompt) {
      await liftStopIfSuperseded($, p, stopBoundary, ownerKey, true)
    }
    if (!(await isSameActiveOwner($, p, ownerKey))) return
    await pushFeed($, [{ role: 'hud', text: `✉️ HUDから送信: ${text}`, ts: Date.now() }]).catch(() => undefined)
    await $.fs
      .write(p.ack, JSON.stringify({ kind: 'inbox', at: Date.now(), startOffset: item.startOffset, offset: S.inboxOffset }))
      .catch(() => undefined)
  }
}

export const register: Register = on => {
  // The Mirror's documents come from watching what the terminal draws (mirror.ts)
  registerMirror(on, () => S.wasActive)

  on('session.start', async ($, e, next) => {
    resetSessionState()
    const started = await next(e)
    await logLoaded($).catch(() => undefined)
    // Clear any leftover tool-running marker from an earlier crashed run if we already own the HUD
    if (await isOwner($)) {
      await $.fs.remove((await paths($)).toolRunning).catch(() => undefined)
    }
    // Fast non-overlapping timers for HUD stops and inbox messages while this session owns a live HUD:
    // control polling runs independently of inbox IO/prompt submissions so Stop always aborts immediately.
    $.clock.every(100, () => {
      if (!S.wasActive) return
      if (!S.controlPolling && S.controlAnchoredKey !== undefined && S.controlAnchoredKey === S.anchoredOwnerKey) {
        S.controlPolling = true
        void pollControl($)
          .catch(() => undefined)
          .finally(() => {
            S.controlPolling = false
          })
      }
      if (!S.inboxPolling && S.inboxAnchoredKey !== undefined && S.inboxAnchoredKey === S.anchoredOwnerKey) {
        S.inboxPolling = true
        void pollInbox($)
          .catch(() => undefined)
          .finally(() => {
            S.inboxPolling = false
          })
      }
    })
    // The Mirror's documents are written a few times a second, while this session owns a live HUD
    $.clock.every(200, () => {
      if (!S.wasActive) return
      void (async () => {
        const p = await paths($)
        await flushMirror($, p.bridge, await $.session.id())
      })().catch(() => undefined)
    })
    // Ownership, state file and feed sync; idle unless this session owns a live HUD
    $.clock.every(600, () => {
      // A slow tick must not overlap the next one
      if (S.polling) return
      S.polling = true
      void (async () => {
        const ownerMatch = await isOwner($)
        if (!ownerMatch) {
          S.wasActive = false
          S.anchoredOwnerKey = undefined
          S.controlAnchoredKey = undefined
          S.inboxAnchoredKey = undefined
          return
        }
        if (!(await isHudAlive($))) {
          // Keep anchoredOwnerKey/controlAnchoredKey/inboxAnchoredKey so a brief heartbeat hiccup preserves unread offsets
          S.wasActive = false
          return
        }
        const p = await paths($)
        const ownerKey = await ownerGenerationKey($, p.owner)
        if (ownerKey === undefined) {
          if (!(await isOwner($))) {
            S.wasActive = false
            S.anchoredOwnerKey = undefined
            S.controlAnchoredKey = undefined
            S.inboxAnchoredKey = undefined
          }
          return
        }
        const taking = !S.wasActive || S.anchoredOwnerKey !== ownerKey
        if (S.anchoredOwnerKey !== ownerKey) {
          S.anchoredOwnerKey = ownerKey
          S.controlAnchoredKey = undefined
          S.inboxAnchoredKey = undefined
          S.inboxFailedOffset = -1
          S.inboxFailures = 0
        }
        // Anchor control.jsonl and inbox.jsonl independently so an inbox stat failure never disables Stop polling
        if (S.controlAnchoredKey !== ownerKey) {
          try {
            const offset = (await readNewLines($, p.control, -1)).offset
            if (S.anchoredOwnerKey !== ownerKey) return
            S.controlOffset = offset
            S.controlAnchoredKey = ownerKey
          } catch {
            // Retry on the next 600 ms tick
          }
        }
        if (S.inboxAnchoredKey !== ownerKey) {
          try {
            const offset = (await readNewLines($, p.inbox, -1)).offset
            if (S.anchoredOwnerKey !== ownerKey) return
            S.inboxOffset = offset
            S.inboxFailedOffset = -1
            S.inboxFailures = 0
            S.inboxAnchoredKey = ownerKey
          } catch {
            // Keep inbox polling disabled until inbox.jsonl anchors on a later 600 ms tick
          }
        }
        // Re-verify generation and active ownership after anchoring awaits before writing shared files
        if (S.anchoredOwnerKey !== ownerKey || !(await isSameActiveOwner($, p, ownerKey))) return
        if (taking) {
          // Publish currently executing root tools (or remove any leftover marker from a prior session)
          await syncToolRunning($, p, ownerKey)
        }
        if (S.anchoredOwnerKey !== ownerKey) return
        S.wasActive = true
        // `dw start` deletes the state file and waits for the owning session to write it back
        if (taking || !(await $.fs.exists(p.state))) await writeState($)
        await syncFeed($).catch(() => undefined)
        if (taking && (await isSameActiveOwner($, p, ownerKey))) {
          await pushFeed($, [], true)
          await flushMirror($, p.bridge, await $.session.id(), true).catch(() => undefined)
        }
      })()
        .catch(() => undefined)
        .finally(() => {
          S.polling = false
        })
    })
    return started
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      S.runningTurn = e.turnId
      noteTurnStart(e.turnId)
      if (await isActive($)) {
        // A new turn starts as "other work" until a tool call or `dw` says more
        await $.fs.write((await paths($)).toolClass, 'other').catch(() => undefined)
        await writeState($)
      }
    }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    if (e.agentId === undefined) {
      S.runningTurn = undefined
      S.runningTools = []
      noteTurnComplete()
      if (await isActive($)) {
        await syncToolRunning($, await paths($))
        await writeState($)
        await syncFeed($).catch(() => undefined)
      }
    }
    return done
  })

  // A prompt from the person (typed or sent from the HUD) lifts a prior stop once accepted, in the owning session only
  on('prompt.submit', async ($, e, next) => {
    const p = await paths($)
    const ownedBefore = await isOwner($)
    const ownerKey = ownedBefore ? await ownerGenerationKey($, p.owner) : undefined
    const boundary = ownedBefore ? await captureStopBoundary($, p.control) : undefined
    const result = await next(e)
    const dropped = (result as { drop?: unknown } | undefined)?.drop !== undefined
    if (!dropped && ownerKey !== undefined && boundary !== undefined && (await isStopOn($))) {
      await liftStopIfSuperseded($, p, boundary, ownerKey, false)
    }
    return result
  })

  on('tool.call', async ($, e, next) => {
    // Other sessions' tools are never touched: only the walkthrough's owner is gated
    if (e.agentId === undefined && (await isOwner($))) {
      if (await isStopOn($)) {
        await abortRunningTurn($)
        return { deny: `${$.plugin.name}: the user pressed ⏹ Stop on the HUD. Do not continue; wait for their message.` }
      }
      const input = e as unknown as Record<string, unknown>
      const command = e.tool === 'Bash' && typeof input.command === 'string' ? input.command : ''
      const isGuiCommand = GUI_COMMAND.test(command)
      const p = await paths($)
      // Write tool-at BEFORE waiting for typing so a call that started before a new HUD message
      // never clears that message's pending "応答を待っています…" bar once the wait ends
      if (await isHudAlive($)) await $.fs.write(p.toolAt, String(Date.now())).catch(() => undefined)
      // GUI automation waits while the person types a message in the HUD
      if (isGuiCommand) {
        while (await shouldWait($)) {
          await $.clock.sleep(500, { signal: next.signal })
          if (await isStopOn($)) return { deny: `${$.plugin.name}: stopped from the HUD while waiting.` }
        }
      }
      // `dw say` narrates in the person's language; only un-narrated tools get this generic line,
      // never over an open question and never for a tool that only looks
      // The class of this call, for the state badge of the bar
      const toolClass = classifyTool(e.tool, input)
      if (toolClass !== undefined && (await isHudAlive($))) await $.fs.write(p.toolClass, toolClass).catch(() => undefined)
      if ((await isHudAlive($)) && showsToolOnBar(e.tool, isGuiCommand, await $.fs.exists(p.ask))) {
        await $.fs.write(p.status, maskSecrets(describeTool(e.tool, input))).catch(() => undefined)
      }
    }
    return next(e)
  })

  // Track executing root tools in memory regardless of HUD availability so heartbeat recovery
  // immediately publishes any tool still in flight; only the active owning session writes bridge/tool-running.
  on('tool.run', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    const p = await paths($)
    const input = e as unknown as Record<string, unknown>
    const entry: RunningTool = {
      id: ++S.nextToolSeq,
      toolClass: classifyTool(e.tool, input) ?? 'other',
      startedAt: Date.now(),
    }
    S.runningTools.push(entry)
    if (await isActive($)) await syncToolRunning($, p).catch(() => undefined)
    try {
      return await next(e)
    } finally {
      const idx = S.runningTools.findIndex(item => item.id === entry.id)
      if (idx >= 0) S.runningTools.splice(idx, 1)
      if (await isActive($)) await syncToolRunning($, p).catch(() => undefined)
    }
  })
}
