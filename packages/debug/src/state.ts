/**
 * What `dw debug` keeps between two commands, under `$DW_HOME/debug` (folder 0700, files 0600):
 * `browser.json` (the Debug browser), `sessions.json` (the Debug sessions, their own breakpoints and
 * the Pause each is at), `counter.json` (how many Pauses so far) and `layout.json` (the frames of
 * `dw debug layout`).
 *
 * Every file is read whole, checked, and replaced by a rename, so a command that stops halfway
 * leaves the file as it was.
 */
import fs from 'node:fs'
import path from 'node:path'

import { IDE_BACKENDS, isIdeName, type BackendName, type IdeName } from './configs'
import { DebugError } from './backend'
import { STATE_DIR_MODE, STATE_FILE_MODE } from './constants'
import type { DebugLayout, Frame4 } from './layout'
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
  app: string
  /** Who opened it: `dw debug browser`, or an IDE for its own debug session (dw never quits that one). */
  owner: 'dw' | 'ide'
}
/** The Pause a session is at: its number across all sessions, since when (Unix seconds), and where. */
export type PauseRecord = { n: number; since: number; file: string; line: number }
/** A breakpoint dw set itself: the only kind `--clear` and `dw debug end` remove. */
export type OwnBreakpoint = { id: string; file: string; line: number }
export type SessionRecord = {
  ide: IdeName
  backend: BackendName
  project: string
  endpoint: string
  sessionId: string
  config: string
  /** The run configuration file dw wrote for this session, removed again at its end. */
  wroteConfig: string | null
  /** For a session whose IDE opened a Chrome of its own: the last folder of that Chrome's profile. */
  ideBrowserProfile: string | null
  /** For a session on a page (`--config @chrome`): the page's address. */
  pageUrl: string | null
  /** The longest this session may stay paused, in seconds. */
  holdLimit: number | null
  breakpoints: OwnBreakpoint[]
  pause: PauseRecord | null
}
export type Sessions = Record<string, SessionRecord>

const STATE_FILES = ['browser.json', 'sessions.json', 'counter.json', 'layout.json'] as const
type StateFile = (typeof STATE_FILES)[number]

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
  constructor(readonly dir: string) {}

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
    const app = readString(stored, 'app')
    if (
      pid === undefined ||
      port === undefined ||
      profile === undefined ||
      url === undefined ||
      app === undefined
    ) {
      return null
    }
    return { pid, port, profile, url, app, owner: readString(stored, 'owner') === 'ide' ? 'ide' : 'dw' }
  }

  saveBrowser(browser: BrowserRecord): void {
    this.write('browser.json', browser)
  }

  forgetBrowser(): void {
    fs.rmSync(path.join(this.dir, 'browser.json'), { force: true })
  }

  sessions(): Sessions {
    const stored = this.read('sessions.json')
    // No prototype: a session may be named `constructor` or `toString` like any other
    const sessions = Object.create(null) as Sessions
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
      const session = isRecord(entry) ? sessionRecord(entry) : null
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
   * Changes one session's record, or drops it.
   *
   * @param name - The session's name.
   * @param change - Given the record as stored now (`undefined` for a new session), returns the one
   *   to store, or `null` to drop the session.
   * @example
   * state.updateSession('fe', (session) => (session === undefined ? null : { ...session, pause: null }))
   */
  updateSession(name: string, change: (session: SessionRecord | undefined) => SessionRecord | null): void {
    const sessions = this.sessions()
    const changed = change(sessions[name])
    if (changed === null) delete sessions[name]
    else sessions[name] = changed
    this.write('sessions.json', sessions)
  }

  /** Counts one more Pause and returns its number (1 for the first). */
  nextPauseNumber(): number {
    const stored = this.read('counter.json')
    const pauses = (isRecord(stored) ? (readNumber(stored, 'pauses') ?? 0) : 0) + 1
    this.write('counter.json', { pauses })
    return pauses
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
}

/** A session as `sessions.json` holds it, or `null` for an entry that is not one. */
function sessionRecord(entry: Record<string, unknown>): SessionRecord | null {
  const ide = readString(entry, 'ide')
  const project = readString(entry, 'project')
  const endpoint = readString(entry, 'endpoint')
  const sessionId = readString(entry, 'sessionId')
  const config = readString(entry, 'config')
  if (ide === undefined || !isIdeName(ide)) return null
  if (project === undefined || endpoint === undefined || sessionId === undefined || config === undefined)
    return null
  const pause = entry['pause']
  return {
    ide,
    backend: IDE_BACKENDS[ide],
    project,
    endpoint,
    sessionId,
    config,
    wroteConfig: readString(entry, 'wroteConfig') ?? null,
    ideBrowserProfile: readString(entry, 'ideBrowserProfile') ?? null,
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
