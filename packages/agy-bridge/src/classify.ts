/**
 * Antigravity tool classification and status-bar formatting, mirroring `hooks/register.ts`.
 *
 * Why it exists: the HUD decides whether the bar shows `<Agent> using Mac`, `スキル更新中`,
 * `待機中`, or `その他作業中`, and whether an un-narrated tool replaces the status line.
 */

/** Command-position prefix: start of command or shell separator followed by optional env assignments. */
const CMD_PREFIX = /(?:^|[;&|(\n])\s*(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|[^\s;&|()]*)\s+)*/

/** Shell commands that drive the GUI: these wait while the person is typing in the HUD. */
export const GUI_COMMAND = new RegExp(
  `${CMD_PREFIX.source}(?:"?(?:[^\\s"'\`;&|()]*\\/)?(?:agent-desktop|dw)"?|"?\\$\\{?DW\\}?"?)(?=$|[\\s;&|)\\n])`,
)

/** Files belonging to this skill's own source or private notes. */
const SKILL_FILE =
  /(skills|plugins|repository)\/desktop-walkthrough\/|\.config\/desktop-walkthrough\/notes\.md/

/** Shell commands that edit, build, or test this skill rather than running a walkthrough with it. */
const SKILL_COMMAND =
  /desktop-walkthrough\/(hud|hooks|packages|explainer|references|\.claude-plugin|\.antigravity-plugin|hooks\.json|SKILL\.md|README\.md|scripts\/(check|agy-hook|hud-unit|hud-acting-check|hud-preview-check|dw-check|handout-check))|cd\s+\S*(skills|plugins|repository)\/desktop-walkthrough(?![\w/.-])|\bStatusHUD\b|\bDW_HOME=/

/** Shell commands that block until the user answers a HUD prompt card. */
const WAIT_COMMAND = new RegExp(
  `${CMD_PREFIX.source}(?:"?(?:[^\\s"'\`;&|()]*\\/)?dw"?|"?\\$\\{?DW\\}?"?)\\s+(?:wait-user|ask)\\b`,
)

/** Antigravity tools that exist solely to wait for the user or a timer. */
const WAITING_TOOLS: ReadonlySet<string> = new Set(['ask_question', 'schedule'])

/** Antigravity tools that only read or update internal chat UI state: never overwrite the bar narration. */
const QUIET_TOOLS: ReadonlySet<string> = new Set([
  'read_file',
  'update_focus',
  'update_steps',
  'list_resources',
  'read_resource',
  'list_plugin_accounts',
])

/** What a tool call represents for the state badge at the trailing end of the bar. */
export type ToolClass = 'skill' | 'waiting' | 'other'

/**
 * Extract the shell command line from an Antigravity `run_command` tool call.
 *
 * @param tool - Tool name from `PreToolUse`.
 * @param args - Tool arguments object.
 * @returns The command string, or empty string for non-shell tools.
 */
export function commandOfTool(tool: string, args: Record<string, unknown>): string {
  if (tool !== 'run_command') return ''
  return typeof args.CommandLine === 'string' ? args.CommandLine : ''
}

/**
 * True when a tool call drives the Mac GUI through `dw` or `agent-desktop`.
 *
 * @param tool - Tool name from `PreToolUse`.
 * @param args - Tool arguments object.
 * @returns Whether `PreToolUse` should hold the call while the user types in the HUD.
 */
export function isGuiToolCall(tool: string, args: Record<string, unknown>): boolean {
  const command = commandOfTool(tool, args)
  return command !== '' && GUI_COMMAND.test(command)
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
export function showsToolOnBar(tool: string, isGuiCommand: boolean, questionPending: boolean): boolean {
  return !isGuiCommand && !questionPending && !QUIET_TOOLS.has(tool)
}

/**
 * Classify an Antigravity tool call so the HUD shows `スキル更新中`, `待機中`, or `その他作業中`.
 *
 * @param tool - Tool name from `PreToolUse`.
 * @param args - Tool arguments object (`CommandLine`, `Path`, `WaitMsBeforeAsync`, ...).
 * @returns The tool class, or `undefined` for quiet read/bookkeeping calls outside the skill.
 */
export function classifyAntigravityTool(tool: string, args: Record<string, unknown>): ToolClass | undefined {
  const text = (key: string) => (typeof args[key] === 'string' ? (args[key] as string) : '')
  if (WAITING_TOOLS.has(tool)) return 'waiting'
  if (tool === 'run_command') {
    const command = text('CommandLine')
    const waitMs = typeof args.WaitMsBeforeAsync === 'number' ? args.WaitMsBeforeAsync : 5_000
    // Commands backgrounded immediately (<= 1000 ms wait or daemon) keep the agent moving
    const isBackgroundWait = args.IsDaemon === true || waitMs <= 1_000
    if (!isBackgroundWait && WAIT_COMMAND.test(command)) return 'waiting'
    return SKILL_COMMAND.test(command) ? 'skill' : 'other'
  }
  const target = text('Path') || text('Cwd') || text('ScriptPath')
  if (target !== '' && SKILL_FILE.test(target)) return 'skill'
  return QUIET_TOOLS.has(tool) ? undefined : 'other'
}

/**
 * Produce a concise, readable status line describing an un-narrated Antigravity tool call.
 *
 * @param tool - Tool name from `PreToolUse`.
 * @param args - Tool arguments object.
 * @returns Multi-line or single-line description (caller masks secrets before writing `status.txt`).
 */
export function describeAntigravityTool(tool: string, args: Record<string, unknown>): string {
  const pick = (key: string) => (typeof args[key] === 'string' ? (args[key] as string) : undefined)
  if (tool === 'run_command') {
    const summary = pick('toolSummary')
    const command = pick('CommandLine') ?? ''
    return `run_command${summary ? `: ${summary}` : ''}\n$ ${command}`
  }
  const detail =
    pick('Path') ??
    pick('query') ??
    pick('Role') ??
    pick('Description') ??
    pick('ToolName') ??
    pick('Uri') ??
    ''
  return `${tool}${detail ? `: ${detail}` : ''}`
}
