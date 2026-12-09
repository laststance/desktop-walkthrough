/**
 * The `jetbrains` backend: PhpStorm's Debugger MCP Toolset, called through the IDE's built-in MCP
 * server. The `xdebug_*` tools are the IntelliJ Platform's XDebugger, so the same calls drive the
 * JavaScript debugger and the PHP debugger.
 *
 * What each method sends is one row of {@link SENT_PROPERTIES}; `connect` checks those rows against
 * the schemas the IDE itself lists, so a toolset that changed fails there, by name, not in mid-walkthrough.
 */
import fs from 'node:fs'
import path from 'node:path'

import { maskSecrets } from '../../../hooks/secrets'
import {
  DebugError,
  LeftBreakpointsError,
  type Breakpoint,
  type BrowserDebug,
  type BrowserTarget,
  type DebugCode,
  type DebuggerBackend,
  type Frame,
  type SessionState,
  type SessionStatus,
  type SourcePosition,
  type Started,
  type Value,
} from './backend'
import {
  ideBrowserProfileName,
  pageConfigName,
  pageRunConfigFile,
  isPageRunConfigOf,
  pageRunConfigKind,
  pageRunConfigXml,
  withPageAddress,
} from './configs'
import {
  BREAKPOINTS_PER_CALL,
  IDE_CALL_TIMEOUT_MS,
  IDE_WAIT_GRACE_MS,
  RUN_CONFIG_POLL_INTERVAL_MS,
  RUN_CONFIG_WAIT_MS,
  SESSION_START_TIMEOUT_MS,
} from './constants'
import { McpClient, McpNoAnswerError, McpToolError, type McpTool } from './mcp'
import { inBatches } from './utils/inBatches'
import { isRecord } from './utils/isRecord'
import { isSameFile } from './utils/isSameFile'
import { plainPath } from './utils/plainPath'
import { readNumber } from './utils/readNumber'
import { readRecords } from './utils/readRecords'
import { readString } from './utils/readString'
import { waitRequestTimeout } from './utils/waitRequestTimeout'

/**
 * Every tool this backend calls, with the properties it sends to it. `a[].b` is property `b` of the
 * items of list `a`. `projectPath` is not listed: it is sent wherever a tool's schema has it.
 */
export const SENT_PROPERTIES = {
  xdebug_start_debugger_session: ['configurationName', 'timeout'],
  xdebug_control_session: ['sessionId', 'action', 'timeout'],
  xdebug_get_debugger_status: ['sessionId'],
  xdebug_get_stack: ['sessionId'],
  xdebug_get_frame_values: ['sessionId', 'frameIndex'],
  xdebug_get_value_by_path: ['sessionId', 'frameIndex', 'path'],
  xdebug_evaluate_expression: ['sessionId', 'frameIndex', 'expression'],
  xdebug_set_breakpoints: ['breakpoints', 'breakpoints[].filePath', 'breakpoints[].line'],
  xdebug_remove_breakpoints: ['breakpoints', 'breakpoints[].breakpointId', 'breakpoints[].owner'],
  xdebug_list_breakpoints: [],
  get_run_configurations: [],
} as const satisfies Record<string, readonly string[]>
/** What a session on a page sends besides: its run configuration is written through the IDE. */
export const PAGE_CONFIG_PROPERTIES = {
  create_new_file: ['pathInProject', 'text', 'overwrite'],
} as const satisfies Record<string, readonly string[]>
/** The IDE's "Reload All from Disk", called when the IDE has it: it then forgets a configuration whose file dw deleted. */
type OptionalTool = 'invoke_ide_action'
type ToolName = keyof typeof SENT_PROPERTIES | keyof typeof PAGE_CONFIG_PROPERTIES | OptionalTool

/** How long the IDE gets to end a session before `STOP` returns. */
const STOP_TIMEOUT_MS = 5_000

export type JetBrainsOptions = {
  /** `phpstorm` or `webstorm`, as `--ide` named it. */
  ide: string
  /** The project folder: sent as `projectPath`, and what relative paths of the IDE are relative to. */
  project: string
  /** The MCP server's Streamable HTTP endpoint. */
  endpoint: string
  headers?: Record<string, string>
  /** The wait between two looks for a new run configuration: the tests pass one that returns at once. */
  sleep?: (milliseconds: number) => Promise<void>
  /** The clock a wait is measured with: the tests pass their own. */
  now?: () => number
}

/**
 * {@link DebuggerBackend} over PhpStorm's Debugger MCP Toolset.
 *
 * Made by `cli.ts` for a session whose `--ide` is `phpstorm` or `webstorm`; {@link JetBrainsBackend.connect}
 * runs before any other method.
 *
 * @example
 * ```ts
 * const backend = new JetBrainsBackend({ ide: 'phpstorm', project: '/abs/web', endpoint: 'http://127.0.0.1:64442/stream' })
 * await backend.connect()
 * const started = await backend.start('dw debug: Chrome 9222')
 * ```
 */
export class JetBrainsBackend implements DebuggerBackend {
  private readonly client: McpClient
  private readonly sleep: (milliseconds: number) => Promise<void>
  private readonly now: () => number
  private tools: McpTool[] = []
  private schemas = new Map<string, Record<string, unknown>>()

  constructor(private readonly options: JetBrainsOptions) {
    this.client = new McpClient({
      url: options.endpoint,
      ...(options.headers === undefined ? {} : { headers: options.headers }),
    })
    this.sleep =
      options.sleep ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)))
    this.now = options.now ?? Date.now
  }

  async connect(): Promise<void> {
    await this.client.initialize()
    this.tools = await this.client.listTools()
    this.schemas = new Map(this.tools.map((tool) => [tool.name, tool.inputSchema ?? {}]))
    const missing = missingFromToolset(this.tools)
    if (missing !== null) {
      throw new DebugError(
        'DEBUG_IDE',
        `the MCP server of ${this.options.ide} at ${this.options.endpoint} ${missing}`,
      )
    }
  }

  async start(config: string): Promise<Started> {
    // What runs under this name before the start is someone else's (the user's own run, another
    // session of dw's): only a session that is new afterwards can be the one this call started
    const before = (await this.liveSessions(config)).map((session) => session.sessionId)
    let answer: Record<string, unknown> = {}
    try {
      const result = await this.callTool(
        'xdebug_start_debugger_session',
        { configurationName: config, timeout: SESSION_START_TIMEOUT_MS },
        SESSION_START_TIMEOUT_MS + IDE_WAIT_GRACE_MS,
      )
      if (isRecord(result)) answer = result
    } catch (error) {
      if (error instanceof McpToolError) throw toolFailure(error, 'DEBUG_CONFIG')
      // No answer in time is no verdict yet: the IDE asks its user in a dialog before it runs a
      // configuration for an MCP client, and the call waits for that answer. A refusal is a verdict
      if (!(error instanceof McpNoAnswerError)) throw error
    }
    const sessionId = readString(answer, 'sessionId')
    if (sessionId !== undefined && before.includes(sessionId)) {
      // The IDE answered with a session that ran before this start: it is not dw's to resume or stop
      throw new DebugError(
        'DEBUG_STATE',
        `"${config}" runs in the IDE already (session ${sessionId}): stop it there, then run this command again (dw ends what it started, so it starts its own)`,
      )
    }
    const output = readString(answer, 'output')
    const state = sessionState(readString(answer, 'state'))
    if (sessionId !== undefined || state === 'failed_to_start') {
      return {
        sessionId: sessionId ?? '',
        state: state ?? 'running',
        ...(output === undefined ? {} : { output }),
      }
    }
    // An answer without a session: the session may have started all the same (the dialog was answered late)
    const started = (await this.liveSessions(config)).find((session) => !before.includes(session.sessionId))
    if (started !== undefined) return started
    throw new DebugError(
      'DEBUG_CONFIG',
      `the IDE started no session for "${config}": it asks in a dialog ("Confirm Command Execution") before it runs a configuration for an MCP client. If that dialog is still open, press Deny (an Allow now would start a session dw no longer waits for), run this command again and press Allow while it waits; or switch on "Run shell commands or run configurations without confirmation (brave mode)" in Settings | Tools | MCP Server`,
    )
  }

  async isRunning(config: string): Promise<boolean> {
    return (await this.liveSessions(config)).length > 0
  }

  /**
   * Starts a page session in a Chrome the IDE opens itself, through dw's run configuration of the
   * page's origin (written through the IDE when it is not there as it should be). When no session
   * comes of it, the file is deleted only while its text is exactly what this call started with: an
   * edit made meanwhile, in the IDE or by hand, keeps it. `wroteConfig` names the file while it is there.
   */
  async startBrowserDebug(target: BrowserTarget, project: string): Promise<BrowserDebug> {
    // One name per origin: the IDE keeps the profile of the Chrome it opens under it, and with it a login
    const config = pageConfigName(new URL(target.url).origin)
    const file = pageRunConfigFile(project)
    const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
    const kind = existing === null ? null : pageRunConfigKind(existing, config)
    if (kind === 'foreign') {
      throw new DebugError(
        'DEBUG_CONFIG',
        `${file} holds a run configuration dw did not write as it is now (it was changed in the IDE, or is another one): dw does not overwrite it. Move the file away, or delete that configuration in the IDE, and run this command again`,
      )
    }
    // What the user added to dw's configuration in the IDE stays: only its address follows the page
    const xml =
      existing !== null && kind === 'changed'
        ? withPageAddress(existing, target.url)
        : pageRunConfigXml(config, target.url)
    const isListed = (await this.runConfigurationNames()).includes(config)
    const isWritten = existing === xml
    let wroteNow = false
    // A configuration of that name the user made elsewhere (listed, no file of dw's) is used as it is
    if (!isListed || (existing !== null && !isWritten)) {
      const missing = missingFromToolset(this.tools, PAGE_CONFIG_PROPERTIES)
      if (missing !== null) {
        throw new DebugError(
          'DEBUG_IDE',
          `the MCP server of ${this.options.ide} at ${this.options.endpoint} ${missing}`,
        )
      }
      // Written through the IDE: it lists a file of its own making within seconds, and one that only
      // appeared on disk not for a long while (seen on PhpStorm 2026.3.1)
      await this.call('create_new_file', {
        pathInProject: path.relative(project, file),
        text: xml,
        overwrite: true,
      })
      wroteNow = true
      const isNowListed = await this.listsRunConfiguration(config).catch(async (error: unknown) => {
        // The IDE went away while it was asked: the file this call wrote does not stay behind
        await this.removeAsWritten(file, config, xml)
        throw error
      })
      if (!isNowListed) {
        // Whatever the IDE says to that, the message below is the one the user needs
        await this.removeAsWritten(file, config, xml)
        throw new DebugError(
          'DEBUG_CONFIG',
          `the IDE does not list "${config}": create it by hand (Run | Edit Configurations | + | JavaScript Debug, with the page's address as its URL) and run this command again`,
        )
      }
    }
    const started = await this.start(config).catch(async (error: unknown) => {
      // No session came of it (nobody pressed Allow, the IDE refused): the file this call wrote does
      // not stay in the user's project
      if (wroteNow) await this.removeAsWritten(file, config, xml)
      throw error
    })
    // The IDE tried and failed: nothing runs on the file, whoever wrote it
    if (started.state === 'failed_to_start') await this.removeAsWritten(file, config, xml)
    return {
      ...started,
      config,
      wroteConfig: fs.existsSync(file) ? file : null,
      ideBrowserProfile: ideBrowserProfileName(config),
    }
  }

  async listBreakpoints(): Promise<Breakpoint[]> {
    const result = await this.call('xdebug_list_breakpoints', {})
    if (!isRecord(result)) return []
    return readRecords(result, 'breakpoints').flatMap((entry) => {
      const id = readString(entry, 'id')
      const file = readString(entry, 'file')
      const line = readNumber(entry, 'line')
      if (id === undefined || file === undefined || line === undefined) return []
      return [{ id, position: { filePath: this.localPath(file), line } }]
    })
  }

  async setBreakpoints(points: SourcePosition[]): Promise<Breakpoint[]> {
    const set: Breakpoint[] = []
    try {
      for (const batch of inBatches(points, BREAKPOINTS_PER_CALL)) {
        const result = await this.call(
          'xdebug_set_breakpoints',
          { breakpoints: batch.map((point) => ({ filePath: point.filePath, line: point.line })) },
          'DEBUG_BREAKPOINT',
        )
        for (const [position, entry] of (isRecord(result) ? readRecords(result, 'results') : []).entries()) {
          const point = batch[readNumber(entry, 'index') ?? position]
          const added = entry['added']
          const id =
            readString(entry, 'breakpointId') ?? (isRecord(added) ? readString(added, 'id') : undefined)
          // A point the IDE refused (success false) or gave no id for is left out: the caller sees it is missing
          if (point !== undefined && id !== undefined && entry['success'] !== false) {
            set.push({ id, position: point })
          }
        }
      }
    } catch (error) {
      // A later batch failed: the caller never learns what the earlier ones set, so they go again. When
      // the IDE does not remove them, they are named (it may have removed some)
      const isTakenBack = await this.removeBreakpoints(set).then(
        () => true,
        () => false,
      )
      throw !isTakenBack && error instanceof DebugError
        ? new LeftBreakpointsError(error, set, 'the IDE')
        : error
    }
    return set
  }

  async removeBreakpoints(breakpoints: Breakpoint[]): Promise<void> {
    if (breakpoints.length === 0) return
    // Always by id: an item with an owner alone would remove every breakpoint of that owner.
    // Returns the ids the IDE says it did not remove
    const removal = async (owner: 'agent' | 'user', ids: string[]): Promise<string[]> => {
      const refused: string[] = []
      for (const batch of inBatches(ids, BREAKPOINTS_PER_CALL)) {
        const answer = await this.call(
          'xdebug_remove_breakpoints',
          { breakpoints: batch.map((breakpointId) => ({ breakpointId, owner })) },
          'DEBUG_BREAKPOINT',
        )
        for (const [position, result] of (isRecord(answer) ? readRecords(answer, 'results') : []).entries()) {
          if (result['removed'] !== false && result['success'] !== false) continue
          const id = readString(result, 'breakpointId') ?? batch[readNumber(result, 'index') ?? position]
          if (id !== undefined) refused.push(id)
        }
      }
      return refused
    }
    const notRemoved = await removal(
      'agent',
      breakpoints.map((breakpoint) => breakpoint.id),
    )
    if (notRemoved.length === 0) return
    // After a restart the IDE says dw's breakpoints are the user's. One is still dw's only while a
    // breakpoint of that id sits where dw set it: an id the IDE gave to another place is left alone
    const inIde = await this.listBreakpoints()
    const stillOwn = breakpoints.filter(
      (own) =>
        notRemoved.includes(own.id) &&
        inIde.some(
          (listed) =>
            listed.id === own.id &&
            listed.position.line === own.position.line &&
            isSameFile(listed.position.filePath, own.position.filePath),
        ),
    )
    if (stillOwn.length === 0) return
    const left = await removal(
      'user',
      stillOwn.map((breakpoint) => breakpoint.id),
    )
    if (left.length > 0) {
      // Said, not passed over: the caller keeps its record of them and can try again
      throw new DebugError(
        'DEBUG_BREAKPOINT',
        `the IDE did not remove ${left.length} breakpoint(s) dw set (${left.join(', ')})`,
      )
    }
  }

  status(sessionId: string): Promise<SessionStatus> {
    return this.statusWithin(sessionId, IDE_CALL_TIMEOUT_MS)
  }

  async waitForPause(sessionId: string, timeoutMs: number): Promise<SessionStatus> {
    const deadline = this.now() + timeoutMs
    let result: unknown
    try {
      result = await this.callTool(
        'xdebug_control_session',
        { sessionId, action: 'WAIT_FOR_PAUSE', timeout: timeoutMs },
        waitRequestTimeout(deadline, this.now()),
      )
    } catch (error) {
      // No answer within the wait's time: as far as dw can tell it neither paused nor ended in time
      // (the next look at its status finds out more)
      if (error instanceof McpNoAnswerError) return { state: 'running' }
      // The wait ran out, or the session ended meanwhile: the session's own state says which
      if (error instanceof McpToolError)
        return this.statusWithin(sessionId, waitRequestTimeout(deadline, this.now()))
      throw error
    }
    const answer = isRecord(result) ? result : {}
    const waited = this.statusOf(readString(answer, 'status'), answer['newPosition'])
    // A pause reported without its place: the status call has it
    return waited.state === 'paused' && waited.position === undefined
      ? this.statusWithin(sessionId, waitRequestTimeout(deadline, this.now()))
      : waited
  }

  /** {@link JetBrainsBackend.status} with requests that may take `timeoutMs` at most each. */
  private async statusWithin(sessionId: string, timeoutMs: number): Promise<SessionStatus> {
    let result: unknown
    try {
      result = await this.callTool('xdebug_get_debugger_status', { sessionId }, timeoutMs)
    } catch (error) {
      if (!(error instanceof McpToolError)) throw error
      // A refusal alone does not say that the session ended (the IDE may be busy for a moment): the
      // IDE's list of sessions does. Read as an end, a refusal would drop the record of a live session
      if (await this.isListed(sessionId, timeoutMs)) throw toolFailure(error, 'DEBUG_IDE')
      return { state: 'stopped' }
    }
    const sessions = isRecord(result) ? readRecords(result, 'sessions') : []
    const session = sessions.find((entry) => readString(entry, 'sessionId') === sessionId)
    if (session === undefined) return { state: 'stopped' }
    return this.statusOf(readString(session, 'state'), session['currentPosition'])
  }

  async stack(sessionId: string): Promise<Frame[]> {
    const result = await this.call('xdebug_get_stack', { sessionId })
    if (!isRecord(result)) return []
    return readRecords(result, 'frames').map((entry) => {
      const file = readString(entry, 'file')
      const line = readNumber(entry, 'line')
      return {
        label: readString(entry, 'presentation') ?? '',
        ...(file === undefined ? {} : { file: this.localPath(file) }),
        ...(line === undefined ? {} : { line }),
      }
    })
  }

  async frameValues(sessionId: string, frameIndex: number): Promise<Value[]> {
    return parseValueTree(textOf(await this.call('xdebug_get_frame_values', { sessionId, frameIndex })))
  }

  async valueAt(sessionId: string, frameIndex: number, valuePath: string[]): Promise<Value> {
    const text = textOf(
      await this.call('xdebug_get_value_by_path', { sessionId, frameIndex, path: valuePath }),
    )
    return { ...presentedValue(text, valuePath.at(-1)), name: valuePath.join('.') }
  }

  async evaluate(sessionId: string, frameIndex: number, expression: string): Promise<Value> {
    const text = textOf(await this.call('xdebug_evaluate_expression', { sessionId, frameIndex, expression }))
    return { ...presentedValue(text, expression), name: expression }
  }

  async resume(sessionId: string): Promise<void> {
    await this.call('xdebug_control_session', { sessionId, action: 'RESUME', timeout: 0 })
  }

  async stop(sessionId: string): Promise<void> {
    try {
      await this.callTool('xdebug_control_session', { sessionId, action: 'STOP', timeout: STOP_TIMEOUT_MS })
    } catch (error) {
      if (!(error instanceof McpToolError)) throw error
      // A session that has ended already is what STOP was for; any other refusal is said
      if ((await this.status(sessionId)).state !== 'stopped') throw toolFailure(error, 'DEBUG_IDE')
    }
  }

  close(): Promise<void> {
    return this.client.close()
  }

  async removeConfig(file: string, config: string): Promise<'removed' | 'kept'> {
    const written = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
    // A configuration the user changed in the IDE is theirs now, and the one file per project may by
    // now hold another session's page: only the file as dw wrote it for this configuration goes
    if (written !== null && !isPageRunConfigOf(written, config)) return 'kept'
    fs.rmSync(file, { force: true })
    // The IDE goes on listing a configuration whose file is gone until it reloads from disk
    if (this.schemas.has('invoke_ide_action')) {
      await this.callTool('invoke_ide_action', { actionId: 'Synchronize' })
    }
    return 'removed'
  }

  /**
   * Deletes the page run configuration file of a start that came to nothing, only while its text is
   * exactly `written`, the text the start went with: an edit made while the start waited (its address
   * changed by hand, a setting added in the IDE) keeps the file. Never throws: the start's own failure
   * is the one the user needs.
   */
  private async removeAsWritten(file: string, config: string, written: string): Promise<void> {
    const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
    // Gone already, or changed since: nothing of this call's to delete
    if (text !== written) return
    await this.removeConfig(file, config).catch(() => undefined)
  }

  /**
   * Whether the IDE's list of debugger sessions still has `sessionId` as a live one (running or paused).
   *
   * Why it exists: the status call for a session can be refused for a reason that has nothing to do
   * with the session, and only a session the IDE no longer lists has ended. Asked by
   * {@link JetBrainsBackend.statusWithin} after such a refusal.
   *
   * @param sessionId - The debugger session's id.
   * @param timeoutMs - How long the request may take.
   * @returns `false` when the list has no such session, or lists it as stopped.
   * @throws {@link DebugError} `DEBUG_IDE` when the IDE refuses the list too.
   * @example
   * ```ts
   * await this.isListed('sess-1', 30_000) // => true while sess-1 runs or sits paused
   * ```
   */
  private async isListed(sessionId: string, timeoutMs: number): Promise<boolean> {
    const result = await this.call('xdebug_get_debugger_status', {}, 'DEBUG_IDE', timeoutMs)
    return (isRecord(result) ? readRecords(result, 'sessions') : []).some((session) => {
      const state = sessionState(readString(session, 'state'))
      return readString(session, 'sessionId') === sessionId && (state === 'running' || state === 'paused')
    })
  }

  /** The live sessions (running or paused) of run configuration `config`, in the IDE's order. */
  private async liveSessions(config: string): Promise<Started[]> {
    const result = await this.call('xdebug_get_debugger_status', {})
    const sessions = isRecord(result) ? readRecords(result, 'sessions') : []
    return sessions.flatMap((session) => {
      const sessionId = readString(session, 'sessionId')
      const state = sessionState(readString(session, 'state'))
      const ofConfig = [readString(session, 'runConfigurationName'), readString(session, 'name')].includes(
        config,
      )
      return sessionId !== undefined && ofConfig && (state === 'running' || state === 'paused')
        ? [{ sessionId, state }]
        : []
    })
  }

  /** The names of the project's run configurations, as `get_run_configurations` lists them. */
  private async runConfigurationNames(): Promise<string[]> {
    return namesIn(await this.call('get_run_configurations', {}))
  }

  /** Asks for the run configurations every 500 ms, for 10 s by the clock, until `config` is among them. */
  private async listsRunConfiguration(config: string): Promise<boolean> {
    // By the clock, not by the sleeps: each answer of the IDE takes its own time too
    const deadline = this.now() + RUN_CONFIG_WAIT_MS
    do {
      await this.sleep(RUN_CONFIG_POLL_INTERVAL_MS)
      if ((await this.runConfigurationNames()).includes(config)) return true
    } while (this.now() < deadline)
    return false
  }

  /** A tool call whose own failure ends the command with `failure`. */
  private async call(
    tool: ToolName,
    toolArguments: Record<string, unknown>,
    failure: DebugCode = 'DEBUG_IDE',
    timeoutMs: number = IDE_CALL_TIMEOUT_MS,
  ): Promise<unknown> {
    try {
      return await this.callTool(tool, toolArguments, timeoutMs)
    } catch (error) {
      throw error instanceof McpToolError ? toolFailure(error, failure) : error
    }
  }

  /** A tool call in this project: `projectPath` goes along wherever the tool's schema lists it. */
  private callTool(
    tool: ToolName,
    toolArguments: Record<string, unknown>,
    timeoutMs: number = IDE_CALL_TIMEOUT_MS,
  ): Promise<unknown> {
    const takesProject = propertiesOf(this.schemas.get(tool))?.['projectPath'] !== undefined
    return this.client.callTool(
      tool,
      takesProject ? { ...toolArguments, projectPath: this.options.project } : toolArguments,
      timeoutMs,
    )
  }

  private statusOf(state: string | undefined, position: unknown): SessionStatus {
    const filePath = isRecord(position) ? readString(position, 'filePath') : undefined
    const line = isRecord(position) ? readNumber(position, 'line') : undefined
    return {
      state: sessionState(state) ?? 'stopped',
      ...(filePath === undefined || line === undefined
        ? {}
        : { position: { filePath: this.localPath(filePath), line } }),
    }
  }

  /** A path of the IDE's as a plain absolute path: a `file://` URL decoded, a relative one under the project. */
  private localPath(filePath: string): string {
    return path.resolve(this.options.project, plainPath(filePath))
  }
}

/** The failure of a tool as the command's failure. The tool's text may quote values: secrets are masked. */
function toolFailure(error: McpToolError, code: DebugCode): DebugError {
  return new DebugError(code, `${error.tool}: ${maskSecrets(error.text)}`)
}

/**
 * Says what the IDE's tool list lacks of what this backend sends; `connect` and `dw doctor` call it
 * on the answer to `tools/list`.
 *
 * @param tools - The tools the IDE's MCP server lists.
 * @param sent - The tools to look for, each with the properties sent to it ({@link SENT_PROPERTIES} unless given).
 * @returns
 * - `null` when every tool of `sent` is there with every property sent to it
 * - Else the reason, naming the missing tools or the first tool and property that is missing
 * @example
 * missingFromToolset([]) // => 'has no tool xdebug_start_debugger_session, …: dw debug needs the Debugger MCP Toolset …'
 */
export function missingFromToolset(
  tools: McpTool[],
  sent: Record<string, readonly string[]> = SENT_PROPERTIES,
): string | null {
  const schemas = new Map(tools.map((tool) => [tool.name, tool.inputSchema ?? {}]))
  const missingTools = Object.keys(sent).filter((tool) => !schemas.has(tool))
  if (missingTools.length > 0) {
    return `has no tool ${missingTools.join(', ')}: dw debug needs the Debugger MCP Toolset (PhpStorm has it, WebStorm does not)`
  }
  for (const [tool, properties] of Object.entries(sent)) {
    for (const property of properties) {
      if (!schemaLists(schemas.get(tool), property)) {
        return `lists no property "${property}" for its tool ${tool}: this version's Debugger MCP Toolset differs from the one dw debug was written for`
      }
    }
  }
  return null
}

/** Whether a tool's input schema lists `property` (`a[].b`: `b` of the items of `a`). */
function schemaLists(schema: Record<string, unknown> | undefined, property: string): boolean {
  const [listName, itemProperty] = property.split('[].')
  const topLevel = propertiesOf(schema)
  if (listName === undefined || topLevel === undefined) return false
  if (itemProperty === undefined) return topLevel[listName] !== undefined
  const list = topLevel[listName]
  const items = isRecord(list) ? resolved(list['items'], schema) : undefined
  const ofItems = propertiesOf(items)
  // A list whose items the schema does not describe cannot be checked: it is taken as it is
  return ofItems === undefined || ofItems[itemProperty] !== undefined
}

function propertiesOf(schema: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  const properties = schema?.['properties']
  return isRecord(properties) ? properties : undefined
}

/** A sub-schema, with a local `$ref` (`#/$defs/Name`) followed into the tool's schema. */
function resolved(
  subSchema: unknown,
  root: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!isRecord(subSchema)) return undefined
  const reference = readString(subSchema, '$ref')
  if (reference === undefined || !reference.startsWith('#/')) return subSchema
  let target: unknown = root
  for (const key of reference.slice('#/'.length).split('/')) {
    target = isRecord(target) ? target[key] : undefined
  }
  return isRecord(target) ? target : undefined
}

/** A state the IDE reported, in this package's words; `undefined` for a text that is none of them. */
function sessionState(state: string | undefined): SessionState | undefined {
  const known: readonly SessionState[] = ['running', 'paused', 'stopped', 'failed_to_start']
  return known.find((candidate) => candidate === state?.toLowerCase())
}

/** Every text found under a key `name` in a tool's answer, however the answer nests its entries. */
function namesIn(answer: unknown): string[] {
  if (Array.isArray(answer)) return answer.flatMap(namesIn)
  if (!isRecord(answer)) return []
  const ownName = readString(answer, 'name')
  return [...(ownName === undefined ? [] : [ownName]), ...Object.values(answer).flatMap(namesIn)]
}

/** The text of a tool that answers in text, whether it arrived bare or as the one text of an object. */
function textOf(result: unknown): string {
  if (typeof result === 'string') return result
  if (isRecord(result)) return Object.values(result).find((value) => typeof value === 'string') ?? ''
  return result === null || result === undefined ? '' : JSON.stringify(result)
}

/** A type the debugger appends to a value: ` {int}`, ` {App\Models\Cart}`. An object's own braces hold `:` or spaces. */
const TYPE_SUFFIX = /(?:^| )\{([^{}:,="\s]+)\}$/

/**
 * Reads one value as the toolset presents it: `name = value {type}`, the type being optional.
 *
 * Called for each line of {@link parseValueTree} and for the answers of `xdebug_get_value_by_path`
 * and `xdebug_evaluate_expression`.
 *
 * @param presentation - One line of the toolset's text (the first line of a longer answer is used).
 * @param knownName - The name the text starts with, when the caller knows it: an expression can
 *   hold ` = ` itself.
 * @returns The value: its name (`''` when the text has none) and its text without its type. The
 *   comment mark the JavaScript debugger puts before an object's preview is left out.
 * @example
 * presentedValue('count = 3 {int}')                           // => { name: 'count', value: '3' }
 * presentedValue('body =  // Object {total: 1200}', 'body')   // => { name: 'body', value: 'Object {total: 1200}' }
 * presentedValue('"WELCOME10"')                               // => { name: '', value: '"WELCOME10"' }
 */
export function presentedValue(presentation: string, knownName?: string): Value {
  const firstLine = presentation.trim().split(/\r?\n/)[0] ?? ''
  const separator =
    knownName !== undefined && firstLine.startsWith(`${knownName} = `)
      ? knownName.length
      : firstLine.indexOf(' = ')
  const name = separator === -1 ? '' : firstLine.slice(0, separator)
  const shown = (separator === -1 ? firstLine : firstLine.slice(separator + ' = '.length))
    .trim()
    .replace(/^\/\/\s*/, '')
  const type = TYPE_SUFFIX.exec(shown)
  if (type === null) return { name, value: shown }
  const withoutType = shown.slice(0, type.index).trim()
  // A value that is nothing but its type (`$cart =  {array}`) keeps the braces as its text
  return { name, value: withoutType === '' ? `{${type[1]}}` : withoutType }
}

/** One line of the value tree: its indent (nested lines have one), its `+` mark and the value's text. */
const TREE_LINE = /^(?<indent>[│\s]*)(?<branch>[├└]─ ?)?(?<mark>\+ ?)?(?<presentation>.*)$/u

/**
 * Reads the top-level values of the tree `xdebug_get_frame_values` returns: one value per line,
 * `├─ ` or `└─ ` before it, `+` before a value that has children, nested values indented under theirs.
 *
 * @param tree - The toolset's text.
 * @returns The frame's own values in the tree's order; children are left out.
 * @example
 * parseValueTree('├─ count = 3 {int}\n└─ +cart = {Cart}\n   └─ items = 2')
 * // => [{ name: 'count', value: '3' }, { name: 'cart', value: '{Cart}' }]
 */
export function parseValueTree(tree: string): Value[] {
  const values: Value[] = []
  const lines = tree.split(/\r?\n/)
  // In a tree drawn with branches every value begins at one: a line without is the rest of a value
  // that holds a line break, whatever it looks like (`pin = 1234` inside a text is no value `pin`)
  const isDrawnWithBranches = lines.some((line) => /^[│\s]*[├└]─/u.test(line))
  for (const line of lines) {
    const parts = TREE_LINE.exec(line)?.groups
    if (parts === undefined || parts['presentation'] === undefined || parts['presentation'].trim() === '')
      continue
    const previous = values.at(-1)
    if (isDrawnWithBranches && parts['branch'] === undefined && previous !== undefined) {
      if (!line.startsWith('│')) previous.value = `${previous.value} ${parts['presentation'].trim()}`
      continue
    }
    // An indented line is a child of the value above it
    if (parts['indent'] !== '') continue
    const value = presentedValue(parts['presentation'])
    if (value.name === '' && previous !== undefined) {
      // A line without a name continues a value that holds a line break
      previous.value = `${previous.value} ${value.value}`
      continue
    }
    values.push(value)
  }
  return values
}
