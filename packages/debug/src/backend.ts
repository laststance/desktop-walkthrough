/**
 * The one seam between `dw debug` and an IDE's debugger: {@link DebuggerBackend}, the types it speaks
 * and the error every command of `dw debug` ends with.
 *
 * Two backends implement it: `jetbrains.ts` (PhpStorm's Debugger MCP Toolset) and `bridge.ts` (the
 * Debug MCP Bridge of Cursor and VS Code). `cli.ts` picks one by `--ide` and never names a tool or a
 * route itself.
 */

/** What `dw: DEBUG_<CODE>` a failed command prints. `DEBUG_NODE` and `DEBUG_HOLD` are raised elsewhere. */
export type DebugCode =
  'DEBUG_IDE' | 'DEBUG_AUTH' | 'DEBUG_CONFIG' | 'DEBUG_BREAKPOINT' | 'DEBUG_STATE' | 'DEBUG_BROWSER'

/**
 * A failure of `dw debug` with its stable code.
 *
 * Thrown by the backends, the state files and the commands; `cli.ts` prints it as
 * `dw: <code> <message>` on standard error and exits 1.
 *
 * @example
 * ```ts
 * throw new DebugError('DEBUG_STATE', 'no session named fe: dw debug status lists them')
 * ```
 */
export class DebugError extends Error {
  constructor(
    readonly code: DebugCode,
    message: string,
  ) {
    super(message)
    this.name = 'DebugError'
  }
}

/**
 * A `setBreakpoints` that failed midway and could not take back what it had set before the failure:
 * `left` are those breakpoints, still in the IDE, and no record of dw's names them.
 *
 * Thrown by the backends' `setBreakpoints`; `cli.ts` names `left` the way the command names places.
 *
 * @example
 * ```ts
 * throw new LeftBreakpointsError(failure, [{ id: 'bp-1', position: { filePath: '/web/a.ts', line: 3 } }], 'the IDE')
 * // message: "<failure's message>; the breakpoints set before it could not be taken back, remove them in the IDE: /web/a.ts:3"
 * ```
 */
export class LeftBreakpointsError extends DebugError {
  /**
   * @param failure - What made the placement fail.
   * @param left - The breakpoints it set before and could not remove again.
   * @param where - Where the user removes them: `the IDE`, `the editor`.
   */
  constructor(
    readonly failure: DebugError,
    readonly left: Breakpoint[],
    where: string,
  ) {
    super(
      failure.code,
      `${failure.message}; the breakpoints set before it could not be taken back, remove them in ${where}: ${left
        .map(({ position }) => `${position.filePath}:${position.line}`)
        .join(', ')}`,
    )
    this.name = 'LeftBreakpointsError'
  }
}

export type SessionState = 'running' | 'paused' | 'stopped' | 'failed_to_start'
/** A place in a source file. `line` counts from 1; `filePath` is a plain absolute path once a backend returns it. */
export type SourcePosition = { filePath: string; line: number }
export type Frame = { label: string; file?: string; line?: number }
export type Value = { name: string; value: string }
export type Breakpoint = { id: string; position: SourcePosition }
export type SessionStatus = { state: SessionState; position?: SourcePosition }
export type Started = { sessionId: string; state: SessionState; output?: string }
/** The page a browser session debugs: its address, and the debugging port of the Debug browser dw opened for it (if it opened one). */
export type BrowserTarget = { url: string; port?: number }
/**
 * A started session on a page: the configuration's name, the file dw had written for it (if any), and
 * for an IDE that opens a Chrome of its own the last folder of that Chrome's profile.
 */
export type BrowserDebug = Started & {
  config: string
  wroteConfig: string | null
  ideBrowserProfile: string | null
}

/**
 * What `dw debug` needs from an IDE's debugger, whichever IDE it is.
 *
 * Every method throws a {@link DebugError}: `DEBUG_IDE` when the IDE does not answer or lacks what the
 * call needs, `DEBUG_AUTH` when it refuses the connection.
 */
export interface DebuggerBackend {
  /** Reach the IDE's API and check it has what this backend sends. */
  connect(): Promise<void>
  /** Start the run configuration (JetBrains) or launch configuration (bridge) named `config`. */
  start(config: string): Promise<Started>
  /** Whether a session of the configuration named `config` runs or sits paused in the IDE right now. */
  isRunning(config: string): Promise<boolean>
  /**
   * Start a debugger session on a page in a browser, creating its configuration when none exists:
   * attached to the Debug browser dw opened (the bridge), or in a Chrome the IDE opens itself (PhpStorm).
   */
  startBrowserDebug(target: BrowserTarget, project: string): Promise<BrowserDebug>
  listBreakpoints(): Promise<Breakpoint[]>
  /**
   * One breakpoint per point, in the order given. A point the IDE gave no id for is left out. All or
   * none: on a failure midway what was set is removed again, and what cannot be is named
   * ({@link LeftBreakpointsError}).
   */
  setBreakpoints(points: SourcePosition[]): Promise<Breakpoint[]>
  /**
   * Remove these breakpoints, each by the id the IDE gave it: one that moved along with its code keeps
   * its id and goes too, one that is gone is passed over. When the IDE no longer says a breakpoint is
   * dw's (after its restart), it goes only while it still sits where dw set it.
   */
  removeBreakpoints(breakpoints: Breakpoint[]): Promise<void>
  status(sessionId: string): Promise<SessionStatus>
  /** Wait until the session pauses or ends, `timeoutMs` at most: `running` when it did neither in time. */
  waitForPause(sessionId: string, timeoutMs: number): Promise<SessionStatus>
  stack(sessionId: string): Promise<Frame[]>
  /** The top-level values of a frame, in the debugger's order. */
  frameValues(sessionId: string, frameIndex: number): Promise<Value[]>
  /** The value below a top-level value: `['cart', 'items']` is `cart.items`. */
  valueAt(sessionId: string, frameIndex: number, path: string[]): Promise<Value>
  evaluate(sessionId: string, frameIndex: number, expression: string): Promise<Value>
  /** Let the session run on, without waiting for its next pause. */
  resume(sessionId: string): Promise<void>
  stop(sessionId: string): Promise<void>
  /**
   * Delete the configuration file dw had written for a session, and have the IDE forget the
   * configuration named `config`. `kept`: the file was changed in the IDE since (it is the user's),
   * or holds another configuration by now, and stays.
   */
  removeConfig(file: string, config: string): Promise<'removed' | 'kept'>
  /** Let go of what `connect` opened at the IDE (an MCP session), when the command is done. Never throws. */
  close(): Promise<void>
}
