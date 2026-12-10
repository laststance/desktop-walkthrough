/**
 * What `dw debug` keeps between two commands, under `$DW_HOME/debug` (folder 0700, files 0600):
 * `browser.json` (the Debug browser: the last one recorded), `sessions.json` (the Debug sessions, their
 * own breakpoints, the Chrome each one's IDE opened and the Pause each is at), `counter.json` (how many Pauses so far) and `layout.json` (the frames of
 * `dw debug layout`).
 *
 * Every file is read whole, checked, and replaced by a rename, so a command that stops halfway
 * leaves the file as it was. A read, change and write runs while the command holds the folder
 * `state.lock` ({@link DebugState.locked}), so two commands at once never write over each other.
 */
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import { IDE_BACKENDS, isIdeName, type BackendName, type IdeName } from './configs'
import { DebugError } from './backend'
import { STATE_DIR_MODE, STATE_FILE_MODE, STATE_LOCK_POLL_MS, STATE_LOCK_WAIT_MS } from './constants'
import type { DebugLayout, Frame4 } from './layout'
import { isProcessAlive } from './utils/isProcessAlive'
import { isRecord } from './utils/isRecord'
import { readNumber } from './utils/readNumber'
import { readRecords } from './utils/readRecords'
import { readString } from './utils/readString'

/** The Debug browser: the Chrome the page being debugged is in. */
export type BrowserRecord = {
  pid: number
  port: number
  profile: string
  url: string
  /** Who opened it: `dw debug browser`, or an IDE for its own debug session (dw never quits that one). */
  owner: 'dw' | 'ide'
}
/** The Pause a session is at: its number across all sessions, since when (Unix seconds), and where. */
export type PauseRecord = { n: number; since: number; file: string; line: number }
/** A breakpoint dw set itself: the only kind `--clear` and `dw debug end` remove. */
export type OwnBreakpoint = { id: string; file: string; line: number }
/** The record of a Debug session whose debugger session is known: what `break`, `wait`, `show` and `resume` work on. */
export type SessionRecord = {
  ide: IdeName
  backend: BackendName
  project: string
  endpoint: string
  sessionId: string
  config: string
  /**
   * The page run configuration file dw has the IDE write for this session, named from the attach's
   * first write on (a killed attach's file is found too); removed at its end while it is as dw wrote it.
   */
  wroteConfig: string | null
  /** For a session whose IDE opens a Chrome of its own: the last folder of that Chrome's profile, from the attach's first write on. */
  ideBrowserProfile: string | null
  /**
   * The Chrome this session's IDE opened, once `scripts/dw` found it (`profile` is the folder's full
   * path): `dw debug cookie` sends a cookie for this session's page there, whichever Chrome
   * `browser.json` names.
   */
  ideBrowser: Pick<BrowserRecord, 'pid' | 'port' | 'profile'> | null
  /** For a session on a page (`--config @chrome`): the page's address. */
  pageUrl: string | null
  /** The longest this session may stay paused, in seconds. */
  holdLimit: number | null
  breakpoints: OwnBreakpoint[]
  pause: PauseRecord | null
}
/**
 * A session's record as `sessions.json` holds it. `sessionId: null`: no debugger session is known for
 * it. Its attach waits at the IDE or was killed there, or `dw debug end` stopped the debugger and left
 * something to clean up; `dw debug end <name>` removes what the record names, and no other command
 * works on it. `attachPid`: the `dw debug attach` that claimed the name, from its claim until its
 * session is recorded; while that process runs, the record is its own, and `dw debug end` leaves it.
 */
export type StoredSession = Omit<SessionRecord, 'sessionId'> & {
  sessionId: string | null
  attachPid?: number
}
export type Sessions = Record<string, SessionRecord>
export type StoredSessions = Record<string, StoredSession>

const STATE_FILES = ['browser.json', 'sessions.json', 'counter.json', 'layout.json'] as const
type StateFile = (typeof STATE_FILES)[number]

/** The lock folder: held by one command at a time, around a read, change and write of the state files. */
const LOCK = 'state.lock'
/** Held for an instant by the one command that takes over a lock whose owner is gone. */
const LOCK_BREAKER = 'state.lock.break'
/** The file in a lock folder that names its owner's pid. */
const LOCK_OWNER_FILE = 'pid'

/**
 * The state folder of `dw debug`.
 *
 * Made once per command by `cli.ts` with `$DW_HOME/debug`.
 *
 * @example
 * ```ts
 * const state = new DebugState('/Users/me/.local/state/desktop-walkthrough/debug')
 * const number = state.nextPauseNumber() // 1 for the first Pause
 * ```
 */
export class DebugState {
  /** How many {@link DebugState.locked} steps of this process run now: a step inside a step does not take the lock again. */
  private lockDepth = 0

  constructor(readonly dir: string) {}

  /**
   * Runs one read, change and write of the state files while this command holds `state.lock`, so
   * two `dw debug` commands at once never write over each other's change.
   *
   * Every other command waits while it is held: hold it around file reads and writes only, never
   * across a call to an IDE. `updateSession`, `nextPauseNumber`, `attach`'s claim of its name and
   * `end`'s removal of the last state files run under it.
   *
   * @param step - The reads, the change and the writes. It may call `locked` again.
   * @returns What `step` returns.
   * @throws {@link DebugError} `DEBUG_STATE` when another command holds the lock for longer than
   *   {@link STATE_LOCK_WAIT_MS}, naming the lock folder and that command's pid.
   * @example
   * ```ts
   * state.locked(() => {
   *   if (state.sessions()['fe'] === undefined) state.updateSession('fe', () => record)
   * })
   * ```
   */
  locked<T>(step: () => T): T {
    const isOutermost = this.lockDepth === 0
    if (isOutermost) this.takeLock()
    this.lockDepth += 1
    try {
      return step()
    } finally {
      this.lockDepth -= 1
      if (isOutermost) removeLockFolder(path.join(this.dir, LOCK))
    }
  }

  /** The Chrome profile of the Debug browser: it holds the app's login, so `dw debug end` keeps it. */
  get profileDir(): string {
    return path.join(this.dir, 'chrome-profile')
  }

  browser(): BrowserRecord | null {
    const stored = this.read('browser.json')
    if (!isRecord(stored)) return null
    const pid = readNumber(stored, 'pid')
    const port = readNumber(stored, 'port')
    const profile = readString(stored, 'profile')
    const url = readString(stored, 'url')
    if (pid === undefined || port === undefined || profile === undefined || url === undefined) return null
    return { pid, port, profile, url, owner: readString(stored, 'owner') === 'ide' ? 'ide' : 'dw' }
  }

  saveBrowser(browser: BrowserRecord): void {
    this.write('browser.json', browser)
  }

  forgetBrowser(): void {
    fs.rmSync(path.join(this.dir, 'browser.json'), { force: true })
  }

  /**
   * The Debug sessions: the records whose debugger session is known. A record without one is left out
   * ({@link DebugState.records} has it), so a `wait` on every session passes it over.
   */
  sessions(): Sessions {
    // No prototype: a session may be named `constructor` or `toString` like any other
    const sessions = Object.create(null) as Sessions
    for (const [name, stored] of Object.entries(this.records())) {
      const session = withDebuggerSession(stored)
      // A record without a debugger session is for `dw debug end` alone
      if (session !== null) sessions[name] = session
    }
    return sessions
  }

  /**
   * The record named `name`, for a command that works on its debugger session (`break`, `wait <name>`,
   * `show`, `resume`).
   *
   * @throws {@link DebugError} `DEBUG_STATE` when no session has that name, or when its record has no
   *   debugger session (the message says to run `dw debug end <name>`).
   * @example
   * ```ts
   * const session = state.attachedSession('fe') // session.sessionId is the debugger session's id
   * ```
   */
  attachedSession(name: string): SessionRecord {
    const session = withDebuggerSession(this.storedSession(name))
    if (session === null) {
      throw new DebugError(
        'DEBUG_STATE',
        `"${name}" has no debugger session (its attach did not finish, or dw debug end stopped it and left something to clean up): run dw debug end ${name}`,
      )
    }
    return session
  }

  /**
   * The record named `name`, with or without a debugger session: what `dw debug end <name>` cleans up.
   *
   * @throws {@link DebugError} `DEBUG_STATE` when no session has that name.
   * @example
   * ```ts
   * const stored = state.storedSession('fe') // stored.sessionId is null when no debugger session is known
   * ```
   */
  storedSession(name: string): StoredSession {
    const stored = this.records()[name]
    if (stored === undefined) {
      throw new DebugError(
        'DEBUG_STATE',
        `no session named "${name}": dw debug status lists them, dw debug attach starts one`,
      )
    }
    return stored
  }

  /**
   * Every record of `sessions.json`, also those without a debugger session: `attach` reads them for its
   * refusals, `status` and `end` for what they list and clean up.
   *
   * @throws {@link DebugError} `DEBUG_STATE` when the file, or a record in it, cannot be read.
   * @example
   * ```ts
   * Object.keys(state.records()) // ['fe', 'be']
   * ```
   */
  records(): StoredSessions {
    const stored = this.read('sessions.json')
    // No prototype: a session may be named `constructor` or `toString` like any other
    const sessions = Object.create(null) as StoredSessions
    // No file yet: no sessions
    if (stored === null) return sessions
    if (!isRecord(stored)) {
      // Read as empty, the file would be deleted at the next `dw debug end`, and with it every handle on its sessions
      throw new DebugError(
        'DEBUG_STATE',
        `${path.join(this.dir, 'sessions.json')} does not hold sessions by their names: look at the file, then move it away (the sessions it names are then ended in the IDE by hand)`,
      )
    }
    for (const [name, entry] of Object.entries(stored)) {
      const session = isRecord(entry) ? readStoredSession(entry) : null
      if (session === null) {
        // Passed over, it would be gone at the next write, and with it the only handle on its session
        throw new DebugError(
          'DEBUG_STATE',
          `the record of session "${name}" in ${path.join(this.dir, 'sessions.json')} cannot be read: look at the file, then move it away (its sessions are then ended in the IDE by hand)`,
        )
      }
      sessions[name] = session
    }
    return sessions
  }

  /**
   * Changes one session's record, or drops it. With no record left, `sessions.json` goes.
   *
   * @param name - The session's name.
   * @param change - Given the record as stored now (`undefined` for a new session; a record without a
   *   debugger session too), returns the one to store, or `null` to drop the session.
   * @example
   * state.updateSession('fe', (session) => (session === undefined ? null : { ...session, pause: null }))
   */
  updateSession(name: string, change: (session: StoredSession | undefined) => StoredSession | null): void {
    this.locked(() => {
      const sessions = this.records()
      const changed = change(sessions[name])
      if (changed === null) delete sessions[name]
      else sessions[name] = changed
      // No sessions, no file: a failed attach leaves nothing behind
      if (Object.keys(sessions).length === 0) fs.rmSync(path.join(this.dir, 'sessions.json'), { force: true })
      else this.write('sessions.json', sessions)
    })
  }

  /** Counts one more Pause and returns its number (1 for the first). */
  nextPauseNumber(): number {
    return this.locked(() => {
      const stored = this.read('counter.json')
      const pauses = (isRecord(stored) ? (readNumber(stored, 'pauses') ?? 0) : 0) + 1
      this.write('counter.json', { pauses })
      return pauses
    })
  }

  layout(): DebugLayout | null {
    const stored = this.read('layout.json')
    if (!isRecord(stored)) return null
    const note = stored['note']
    const browser = frame4(stored['browser'])
    const ide = frame4(stored['ide'])
    const anchor = isRecord(note) ? frame4(note['anchor']) : null
    const width = isRecord(note) ? readNumber(note, 'width') : undefined
    if (browser === null || ide === null || anchor === null || width === undefined) return null
    return { browser, ide, note: { anchor, width } }
  }

  saveLayout(layout: DebugLayout): void {
    this.write('layout.json', layout)
  }

  /** Removes the four state files. The Chrome profile stays: it holds the app's login. */
  clear(): void {
    for (const file of STATE_FILES) fs.rmSync(path.join(this.dir, file), { force: true })
  }

  private read(file: StateFile): unknown {
    const target = path.join(this.dir, file)
    let text: string
    try {
      text = fs.readFileSync(target, 'utf8')
    } catch (error) {
      // No file yet: nothing is stored
      if (isRecord(error) && error['code'] === 'ENOENT') return null
      throw new DebugError(
        'DEBUG_STATE',
        `${target} cannot be read (${isRecord(error) ? String(error['code']) : 'unknown'}): dw debug keeps its sessions there`,
      )
    }
    try {
      return JSON.parse(text)
    } catch {
      // Read as empty, it would be written over: the sessions it names could never be ended
      throw new DebugError(
        'DEBUG_STATE',
        `${target} is no JSON: look at it, then move it away (the sessions it names are then ended in the IDE by hand)`,
      )
    }
  }

  private write(file: StateFile, content: unknown): void {
    fs.mkdirSync(this.dir, { recursive: true, mode: STATE_DIR_MODE })
    const target = path.join(this.dir, file)
    const staged = `${target}.part.${process.pid}`
    fs.writeFileSync(staged, `${JSON.stringify(content, null, 2)}\n`, { mode: STATE_FILE_MODE })
    fs.renameSync(staged, target)
  }

  /** Waits for `state.lock` and takes it; a lock whose owner is gone is taken over. */
  private takeLock(): void {
    fs.mkdirSync(this.dir, { recursive: true, mode: STATE_DIR_MODE })
    const lock = path.join(this.dir, LOCK)
    const deadline = Date.now() + STATE_LOCK_WAIT_MS
    for (;;) {
      if (placeLockFolder(lock)) return
      const owner = lockOwner(lock)
      // Its owner is gone (a command that was killed while it held it): taken over, by one command at a time
      if (owner !== null && !isProcessAlive(owner) && this.breakLock(lock)) continue
      if (Date.now() >= deadline) throw this.lockTimeout(lock)
      sleepFor(STATE_LOCK_POLL_MS)
    }
  }

  /**
   * Removes a lock whose owner is gone, while this command holds the breaker. Under the breaker the
   * lock cannot change (its owner is gone, and no other command breaks it), so two commands that saw
   * the same dead owner never both take the lock.
   *
   * @returns `false` when another command holds the breaker right now.
   */
  private breakLock(lock: string): boolean {
    const breaker = path.join(this.dir, LOCK_BREAKER)
    if (!placeLockFolder(breaker)) return false
    try {
      const owner = lockOwner(lock)
      if (owner !== null && !isProcessAlive(owner)) removeLockFolder(lock)
    } finally {
      removeLockFolder(breaker)
    }
    return true
  }

  /** The failure of a command that waited for the lock in vain, naming the folder in its way and that folder's owner. */
  private lockTimeout(lock: string): DebugError {
    const breaker = path.join(this.dir, LOCK_BREAKER)
    const breakerOwner = lockOwner(breaker)
    // A command that died while it took over a lock left the breaker: nothing frees that one but a person
    const isBreakerLeft = breakerOwner !== null && !isProcessAlive(breakerOwner)
    const folder = isBreakerLeft ? breaker : lock
    const owner = isBreakerLeft ? breakerOwner : lockOwner(lock)
    return new DebugError(
      'DEBUG_STATE',
      `${folder} is held by pid ${owner ?? '(none named)'} and was not let go within ${STATE_LOCK_WAIT_MS / 1000} s: run this command again once that dw debug command is done (if no dw debug command runs, remove ${folder})`,
    )
  }
}

/**
 * Makes the lock folder `target` holding this process's pid, unless it exists. The folder is made
 * whole under another name and renamed into place, so no command ever sees it without its owner.
 *
 * @returns `false` when the folder exists (another command holds it).
 */
function placeLockFolder(target: string): boolean {
  const staged = fs.mkdtempSync(`${target}.new-`)
  fs.writeFileSync(path.join(staged, LOCK_OWNER_FILE), `${process.pid}\n`, { mode: STATE_FILE_MODE })
  try {
    fs.renameSync(staged, target)
    return true
  } catch (error) {
    fs.rmSync(staged, { recursive: true, force: true })
    // A folder with something in it is never replaced by a rename
    if (isRecord(error) && (error['code'] === 'ENOTEMPTY' || error['code'] === 'EEXIST')) return false
    throw error
  }
}

/** The pid a lock folder names; `null` when the folder is gone or names none that can be read. */
function lockOwner(folder: string): number | null {
  try {
    const pid = Number(fs.readFileSync(path.join(folder, LOCK_OWNER_FILE), 'utf8').trim())
    return Number.isSafeInteger(pid) && pid > 0 ? pid : null
  } catch {
    return null
  }
}

/**
 * Removes a lock folder. It is moved away in one step first: removed in place, it would be an empty
 * folder for a moment, and a rename by another command could replace it and then lose its own.
 */
function removeLockFolder(folder: string): void {
  const away = `${folder}.gone-${randomUUID()}`
  try {
    fs.renameSync(folder, away)
  } catch (error) {
    // Gone already: nothing to remove
    if (isRecord(error) && error['code'] === 'ENOENT') return
    throw error
  }
  fs.rmSync(away, { recursive: true, force: true })
}

/** Blocks this process for `milliseconds`: the state's methods are synchronous, and so is their wait for the lock. */
function sleepFor(milliseconds: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds)
}

/**
 * A record as the Debug session's whose debugger session it names; `null` for a record without one.
 * `DebugState` reads the sessions through it, and so do `status` and `end` for a record they hold.
 *
 * @example
 * ```ts
 * withDebuggerSession({ ...stored, sessionId: null }) // => null
 * ```
 */
export function withDebuggerSession(stored: StoredSession): SessionRecord | null {
  const { sessionId } = stored
  return sessionId === null ? null : { ...stored, sessionId }
}

/** A session as `sessions.json` holds it, or `null` for an entry that is not one. */
function readStoredSession(entry: Record<string, unknown>): StoredSession | null {
  const ide = readString(entry, 'ide')
  const project = readString(entry, 'project')
  const endpoint = readString(entry, 'endpoint')
  // `null`: no debugger session is known for the record; a record without the field is no record of dw's
  const sessionId = entry['sessionId'] === null ? null : readString(entry, 'sessionId')
  const config = readString(entry, 'config')
  if (ide === undefined || !isIdeName(ide)) return null
  if (project === undefined || endpoint === undefined || sessionId === undefined || config === undefined)
    return null
  const pause = entry['pause']
  const attachPid = readNumber(entry, 'attachPid')
  return {
    ide,
    backend: IDE_BACKENDS[ide],
    project,
    endpoint,
    sessionId,
    // Kept only while no debugger session is recorded: the attach that claimed the name
    ...(attachPid === undefined || sessionId !== null ? {} : { attachPid }),
    config,
    wroteConfig: readString(entry, 'wroteConfig') ?? null,
    ideBrowserProfile: readString(entry, 'ideBrowserProfile') ?? null,
    ideBrowser: isRecord(entry['ideBrowser']) ? chromeOf(entry['ideBrowser']) : null,
    pageUrl: readString(entry, 'pageUrl') ?? null,
    holdLimit: readNumber(entry, 'holdLimit') ?? null,
    breakpoints: readRecords(entry, 'breakpoints').flatMap((breakpoint) => {
      const id = readString(breakpoint, 'id')
      const file = readString(breakpoint, 'file')
      const line = readNumber(breakpoint, 'line')
      return id === undefined || file === undefined || line === undefined ? [] : [{ id, file, line }]
    }),
    pause: isRecord(pause) ? pauseRecord(pause) : null,
  }
}

/**
 * A Chrome as a session's record names it (its process, its debugging port, its profile), or `null`
 * for an entry that is not one; `readStoredSession` reads `ideBrowser` through it.
 *
 * @example
 * chromeOf({ pid: 4301, port: 41234, profile: '/caches/p' }) // => { pid: 4301, port: 41234, profile: '/caches/p' }
 */
function chromeOf(entry: Record<string, unknown>): SessionRecord['ideBrowser'] {
  const pid = readNumber(entry, 'pid')
  const port = readNumber(entry, 'port')
  const profile = readString(entry, 'profile')
  return pid === undefined || port === undefined || profile === undefined ? null : { pid, port, profile }
}

function pauseRecord(entry: Record<string, unknown>): PauseRecord | null {
  const n = readNumber(entry, 'n')
  const since = readNumber(entry, 'since')
  const file = readString(entry, 'file')
  const line = readNumber(entry, 'line')
  return n === undefined || since === undefined || file === undefined || line === undefined
    ? null
    : { n, since, file, line }
}

function frame4(value: unknown): Frame4 | null {
  if (!Array.isArray(value) || value.length !== 4) return null
  const [x, y, width, height]: unknown[] = value
  return typeof x === 'number' &&
    typeof y === 'number' &&
    typeof width === 'number' &&
    typeof height === 'number'
    ? [x, y, width, height]
    : null
}
