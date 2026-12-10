/**
 * The `vscode-bridge` backend: the Debug MCP Bridge extension (`laststance/vscode-debug-mcp`) of
 * Cursor and VS Code, plain HTTP on 127.0.0.1.
 *
 * The bridge tracks one debug session per editor window and gives a breakpoint no id, so this
 * backend's session id is always {@link BRIDGE_SESSION_ID} and a breakpoint's id is `<file>:<line>`.
 * Its `/state` says `stopped` for a session that is paused, `inactive` when there is none.
 */
import path from 'node:path'

import {
  DebugError,
  LeftBreakpointsError,
  type Breakpoint,
  type BrowserDebug,
  type BrowserTarget,
  type DebuggerBackend,
  type Frame,
  type SessionState,
  type SessionStatus,
  type SourcePosition,
  type Started,
  type Value,
} from './backend'
import { bridgeChromeAttachConfig, chromeConfigName } from './configs'
import { BRIDGE_POLL_INTERVAL_MS, BRIDGE_SESSION_ID, IDE_CALL_TIMEOUT_MS } from './constants'
import { isRecord } from './utils/isRecord'
import { plainPath } from './utils/plainPath'
import { readNumber } from './utils/readNumber'
import { readRecords } from './utils/readRecords'
import { readString } from './utils/readString'
import { waitRequestTimeout } from './utils/waitRequestTimeout'

/** The bridge's `/state` in this package's words. */
const BRIDGE_STATES: Record<string, SessionState> = {
  stopped: 'paused',
  running: 'running',
  inactive: 'stopped',
}

/** The scope whose variables are a frame's own: js-debug calls it `Local`, the PHP adapter `Locals`. */
const LOCAL_SCOPE = 'local'

export const BRIDGE_START_HELP =
  'the Debug MCP Bridge does not answer: open the project in the editor and run "Debug MCP Bridge: Start Server" from the Command Palette'

export type BridgeOptions = {
  /** `cursor` or `code`, as `--ide` named it. */
  ide: string
  /** The project folder: what relative paths of the bridge are relative to. */
  project: string
  /** The bridge's address, `http://127.0.0.1:<port>`. */
  endpoint: string
  /** The wait between two looks at `/state`: the tests pass one that returns at once. */
  sleep?: (milliseconds: number) => Promise<void>
  /** The clock a wait is measured with: the tests pass their own. */
  now?: () => number
  /** How long one request to the bridge may take (the tests pass a short time). */
  callTimeoutMs?: number
}

/**
 * {@link DebuggerBackend} over the Debug MCP Bridge's HTTP operations.
 *
 * Made by `cli.ts` for a session whose `--ide` is `cursor` or `code`.
 *
 * @example
 * ```ts
 * const backend = new BridgeBackend({ ide: 'cursor', project: '/abs/web', endpoint: 'http://127.0.0.1:7779' })
 * await backend.connect()
 * await backend.setBreakpoints([{ filePath: '/abs/web/src/CartForm.tsx', line: 31 }])
 * ```
 */
export class BridgeBackend implements DebuggerBackend {
  private readonly sleep: (milliseconds: number) => Promise<void>
  private readonly now: () => number
  private readonly callTimeoutMs: number

  constructor(private readonly options: BridgeOptions) {
    this.sleep =
      options.sleep ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)))
    this.now = options.now ?? Date.now
    this.callTimeoutMs = options.callTimeoutMs ?? IDE_CALL_TIMEOUT_MS
  }

  async connect(): Promise<void> {
    await this.http('GET', '/health')
  }

  start(config: string): Promise<Started> {
    return this.launch({ configName: config })
  }

  async startBrowserDebug(target: BrowserTarget, project: string): Promise<BrowserDebug> {
    const { port } = target
    // The editor attaches to a Chrome that runs already: the Debug browser dw opened
    if (port === undefined) {
      throw new DebugError('DEBUG_BROWSER', 'no Debug browser runs: dw debug browser <url> first')
    }
    const started = await this.launch({
      config: bridgeChromeAttachConfig({ port, url: target.url }, project),
    })
    return { ...started, config: chromeConfigName(port), wroteConfig: null, ideBrowserProfile: null }
  }

  async isRunning(_config: string): Promise<boolean> {
    // The bridge has one session per editor window, whatever its configuration
    return (await this.status(BRIDGE_SESSION_ID)).state !== 'stopped'
  }

  async listBreakpoints(): Promise<Breakpoint[]> {
    const answer = await this.http('GET', '/breakpoints')
    return readRecords(answer, 'breakpoints').flatMap((entry) => {
      const file = readString(entry, 'file')
      const line = readNumber(entry, 'line')
      if (file === undefined || line === undefined) return []
      const filePath = this.localPath(file)
      return [{ id: breakpointId(filePath, line), position: { filePath, line } }]
    })
  }

  async setBreakpoints(points: SourcePosition[]): Promise<Breakpoint[]> {
    const set: Breakpoint[] = []
    try {
      for (const point of points) {
        const answer = await this.http('POST', '/breakpoint', { file: point.filePath, line: point.line })
        // A point the bridge refused is left out: the caller sees it is missing
        if (answer['success'] === true)
          set.push({ id: breakpointId(point.filePath, point.line), position: point })
      }
    } catch (error) {
      // One request per point: when one fails midway, the caller never learns what the earlier ones
      // set, so they are taken back here (its rule is all or none), each on its own; one that cannot
      // be is named
      const left: Breakpoint[] = []
      for (const breakpoint of set) {
        await this.removeBreakpoints([breakpoint]).catch(() => left.push(breakpoint))
      }
      throw left.length > 0 && error instanceof DebugError
        ? new LeftBreakpointsError(error, left, 'the editor')
        : error
    }
    return set
  }

  async removeBreakpoints(breakpoints: Breakpoint[]): Promise<void> {
    // The bridge addresses a breakpoint by its place, so one that is gone is simply not there to remove
    for (const { position } of breakpoints) {
      await this.http('DELETE', '/breakpoint', { file: position.filePath, line: position.line })
    }
  }

  status(_sessionId: string): Promise<SessionStatus> {
    return this.statusWithin(this.callTimeoutMs)
  }

  async waitForPause(_sessionId: string, timeoutMs: number): Promise<SessionStatus> {
    const deadline = this.now() + timeoutMs
    for (;;) {
      let status: SessionStatus
      try {
        status = await this.statusWithin(waitRequestTimeout(deadline, this.now()))
      } catch (error) {
        // No answer within the wait's time: as far as dw can tell it neither paused nor ended in time
        if (error instanceof BridgeNoAnswerError) return { state: 'running' }
        throw error
      }
      if (status.state !== 'running' || this.now() >= deadline) return status
      await this.sleep(BRIDGE_POLL_INTERVAL_MS)
    }
  }

  async stack(_sessionId: string): Promise<Frame[]> {
    return (await this.frames()).map(({ frame }) => frame)
  }

  /**
   * What `/state` says alone, without the place of a pause: `launch` asks it, since a session that
   * runs or sits paused is a session either way, whatever its call stack does.
   */
  private async stateWithin(timeoutMs: number = this.callTimeoutMs): Promise<SessionState> {
    const answer = await this.http('GET', '/state', undefined, timeoutMs)
    return BRIDGE_STATES[readString(answer, 'state') ?? ''] ?? 'stopped'
  }

  /** The session's state, each request to the bridge taking `timeoutMs` at most. */
  private async statusWithin(timeoutMs: number): Promise<SessionStatus> {
    const state = await this.stateWithin(timeoutMs)
    if (state !== 'paused') return { state }
    // /state names no place: the top frame of the call stack is where the session is paused. A stack
    // that does not come fails this look: the pause is confirmed, and a wait must not take the hung
    // request for a wait that ran out (it would say `running` about a paused session)
    const top = (
      await this.frames(timeoutMs).catch((error: unknown) => {
        throw error instanceof BridgeNoAnswerError ? new DebugError('DEBUG_IDE', error.message) : error
      })
    )[0]?.frame
    return top?.file === undefined || top.line === undefined
      ? { state }
      : { state, position: { filePath: top.file, line: top.line } }
  }

  async frameValues(_sessionId: string, frameIndex: number): Promise<Value[]> {
    return (await this.frameVariables(frameIndex)).map(({ value }) => value)
  }

  async valueAt(_sessionId: string, frameIndex: number, valuePath: string[]): Promise<Value> {
    let level = await this.frameVariables(frameIndex)
    let found: Variable | undefined
    // One level per path part: each part is looked up among the children of the one before it
    for (const [depth, part] of valuePath.entries()) {
      found = level.find((variable) => variable.value.name === part)
      if (found === undefined) break
      if (depth < valuePath.length - 1) {
        level = variablesOf(await this.http('POST', '/debug/expand', { variablesReference: found.reference }))
      }
    }
    if (found === undefined) {
      throw new DebugError('DEBUG_STATE', `no value ${valuePath.join('.')} in this frame`)
    }
    return { ...found.value, name: valuePath.join('.') }
  }

  async evaluate(_sessionId: string, frameIndex: number, expression: string): Promise<Value> {
    const answer = await this.http('POST', '/debug/evaluate', {
      expression,
      frameId: await this.frameId(frameIndex),
    })
    const failure = readString(answer, 'error')
    if (failure !== undefined)
      throw new DebugError('DEBUG_STATE', `the debugger could not evaluate it: ${failure}`)
    return { name: expression, value: readString(answer, 'result') ?? '' }
  }

  async resume(_sessionId: string): Promise<void> {
    this.mustSucceed(await this.http('POST', '/debug/continue'), 'continue')
  }

  async stop(sessionId: string): Promise<void> {
    const answer = await this.http('POST', '/debug/stop')
    // The bridge says `success: false` both when it has no session (what STOP was for) and when it
    // could not stop one: only its state tells them apart
    if (answer['success'] === false && (await this.status(sessionId)).state !== 'stopped') {
      throw new DebugError(
        'DEBUG_IDE',
        'the Debug MCP Bridge did not stop the session: stop it in the editor',
      )
    }
  }

  removeConfig(_file: string, _config: string): Promise<'removed' | 'kept'> {
    // The bridge is sent its configuration with each launch: dw writes no file for it
    return Promise.resolve('removed')
  }

  close(): Promise<void> {
    // Each request to the bridge stands alone: nothing stays open
    return Promise.resolve()
  }

  private async launch(body: Record<string, unknown>): Promise<Started> {
    // What the editor debugs before the launch: a session that is there already is the user's own
    const before = await this.stateWithin().catch(() => null)
    let answer: Record<string, unknown>
    try {
      answer = await this.http('POST', '/debug/launch', body)
    } catch (error) {
      if (!(error instanceof BridgeNoAnswerError)) throw error
      // No answer in time is no verdict (Cursor 3.34.3 left a launch unanswered): a session that runs
      // now is the one this launch started; with none, the hung request is what the user is told
      const now = await this.stateWithin().catch(() => null)
      if (now === null || now === 'stopped') throw error
      // A session ran before the launch already, or that could not be seen: the one that runs now may
      // be the user's own, and dw debug end would stop it
      if (before === null || before !== 'stopped') {
        throw new DebugError(
          'DEBUG_IDE',
          'the Debug MCP Bridge did not answer the launch, and the editor debugged something before it already: dw cannot tell whether its own session started. Look in the editor, stop what dw should not keep, then run this command again',
        )
      }
      return { sessionId: BRIDGE_SESSION_ID, state: now }
    }
    if (answer['success'] !== true) {
      return {
        sessionId: BRIDGE_SESSION_ID,
        state: 'failed_to_start',
        output: readString(answer, 'error') ?? 'the editor did not start the debug session',
      }
    }
    // The editor took the launch: a session started, whatever a look at its state says. One that fails is
    // left to the next wait, which finds out what the session does
    const state = await this.status(BRIDGE_SESSION_ID).then(
      (status) => status.state,
      (): SessionState => 'running',
    )
    return { sessionId: BRIDGE_SESSION_ID, state }
  }

  /** The call stack with the bridge's own frame ids, which its other routes take. */
  private async frames(
    timeoutMs: number = this.callTimeoutMs,
  ): Promise<{ frame: Frame; id: number | undefined }[]> {
    const answer = await this.http('GET', '/debug/callstack', undefined, timeoutMs)
    return readRecords(answer, 'frames').map((entry) => {
      const source = readString(entry, 'source')
      const line = readNumber(entry, 'line')
      return {
        id: readNumber(entry, 'id'),
        frame: {
          label: readString(entry, 'name') ?? '',
          ...(source === undefined ? {} : { file: this.localPath(source) }),
          ...(line === undefined ? {} : { line }),
        },
      }
    })
  }

  /** The bridge's id of the frame at `frameIndex`; `undefined` lets the bridge take the top frame. */
  private async frameId(frameIndex: number): Promise<number | undefined> {
    return (await this.frames())[frameIndex]?.id
  }

  /** A frame's own variables: its local scope, or every scope where the debugger names none "local". */
  private async frameVariables(frameIndex: number): Promise<Variable[]> {
    const frameId = await this.frameId(frameIndex)
    const locals = variablesOf(await this.http('POST', '/debug/variables', { frameId, scope: LOCAL_SCOPE }))
    return locals.length > 0 ? locals : variablesOf(await this.http('POST', '/debug/variables', { frameId }))
  }

  private mustSucceed(answer: Record<string, unknown>, action: string): void {
    if (answer['success'] === true) return
    throw new DebugError(
      'DEBUG_STATE',
      `the editor did not ${action}: ${readString(answer, 'error') ?? 'no reason given'}`,
    )
  }

  /** One request to the bridge and its JSON answer, `timeoutMs` at most. */
  private async http(
    method: string,
    route: string,
    body?: Record<string, unknown>,
    timeoutMs: number = this.callTimeoutMs,
  ): Promise<Record<string, unknown>> {
    // A bridge that took the request and never answered does run: its editor waits for something
    // (seen with Cursor 3.34.3: /debug/launch for an attach gave no answer for 40 s)
    const noAnswer = (): BridgeNoAnswerError =>
      new BridgeNoAnswerError(
        `the Debug MCP Bridge took ${method} ${route} and did not answer within ${Math.round(timeoutMs / 1000)} s: look at the editor's window (it may wait at a prompt, such as whether the folder is trusted)`,
      )
    let response: Response
    try {
      response = await fetch(`${this.options.endpoint}${route}`, {
        method,
        ...(body === undefined
          ? {}
          : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (error) {
      if (error instanceof Error && error.name === 'TimeoutError') throw noAnswer()
      throw new DebugError('DEBUG_IDE', BRIDGE_START_HELP)
    }
    const answer: unknown = await response.json().catch((error: unknown) => {
      // The headers came and the body did not end within the request's time: no answer either
      if (error instanceof Error && error.name === 'TimeoutError') throw noAnswer()
      return null
    })
    if (response.status === 401 || response.status === 403) {
      throw new DebugError(
        'DEBUG_AUTH',
        `the Debug MCP Bridge at ${this.options.endpoint} refused the connection`,
      )
    }
    if (!response.ok || !isRecord(answer)) {
      const reason = isRecord(answer) ? readString(answer, 'error') : undefined
      throw new DebugError(
        'DEBUG_IDE',
        `the Debug MCP Bridge at ${this.options.endpoint} answered HTTP ${response.status} to ${method} ${route}${reason === undefined ? '' : `: ${reason}`}`,
      )
    }
    return answer
  }

  /** A path of the bridge's as a plain absolute path. */
  private localPath(filePath: string): string {
    return path.resolve(this.options.project, plainPath(filePath))
  }
}

/**
 * `DEBUG_IDE` for a request the bridge took and did not answer in time, as opposed to a bridge that
 * refused it or is not there. `launch` looks at the bridge's state after one, since the editor may
 * have started the session all the same; `waitForPause` reads one as a wait that ran out.
 */
class BridgeNoAnswerError extends DebugError {
  constructor(message: string) {
    super('DEBUG_IDE', message)
    this.name = 'BridgeNoAnswerError'
  }
}

type Variable = { value: Value; reference: number }

/** The variables of a `/debug/variables` or `/debug/expand` answer, each with the reference its children are read by. */
function variablesOf(answer: Record<string, unknown>): Variable[] {
  return readRecords(answer, 'variables').flatMap((entry) => {
    const name = readString(entry, 'name')
    if (name === undefined) return []
    return [
      {
        reference: readNumber(entry, 'variablesReference') ?? 0,
        value: { name, value: readString(entry, 'value') ?? '' },
      },
    ]
  })
}

/** The id this backend gives a breakpoint: the bridge addresses one by its file and line. */
function breakpointId(filePath: string, line: number): `${string}:${number}` {
  return `${filePath}:${line}`
}

/**
 * Refuses a second session with a bridge IDE; `dw debug attach` calls it before it starts one.
 * The bridge tracks one debug session per editor window, so a second attach would steer the first.
 *
 * @param sessions - The sessions dw debug has open, by name, with the backend each uses.
 * @throws {@link DebugError} `DEBUG_STATE` naming the session that exists.
 * @example
 * refuseSecondBridgeSession({ fe: { backend: 'vscode-bridge' } }) // throws: … "fe" …
 * refuseSecondBridgeSession({ be: { backend: 'jetbrains' } })     // returns
 */
export function refuseSecondBridgeSession(sessions: Record<string, { backend: string }>): void {
  const existing = Object.entries(sessions).find(([, session]) => session.backend === 'vscode-bridge')
  if (existing === undefined) return
  throw new DebugError(
    'DEBUG_STATE',
    `the Debug MCP Bridge tracks one debug session and "${existing[0]}" uses it: dw debug end ${existing[0]} first`,
  )
}
