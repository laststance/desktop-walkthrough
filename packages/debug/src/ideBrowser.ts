/**
 * The Chrome a JetBrains IDE opens for a JavaScript Debug session, when it outlives that session.
 *
 * Why it exists: seen on PhpStorm 2026.3.1, the IDE does not always close that Chrome when its
 * session is stopped, and a Chrome that was killed leaves its lock files in the profile. Either way
 * the next session of the same configuration stops at the IDE's dialog "Another Browser Process Is
 * Already Running", and the IDE's MCP server answers nothing until a person closes that dialog.
 * `dw debug attach` (before it starts a page session) and `dw debug end` (after it stopped one) call
 * {@link closeLeftoverIdeBrowser}, so the dialog does not come up.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { closeBrowser } from './cdp'
import { DebugError } from './backend'
import {
  DW_IDE_PROFILE_PREFIX,
  IDE_BROWSER_CLOSE_WAIT_MS,
  IDE_BROWSER_POLL_INTERVAL_MS,
  IDE_BROWSER_TERMINATE_WAIT_MS,
} from './constants'
import { isProcessAlive } from './utils/isProcessAlive'

/** What a running Chrome keeps in its profile folder; all four are stale once that Chrome is gone. */
const PROFILE_RUN_FILES = [
  'SingletonLock',
  'SingletonCookie',
  'SingletonSocket',
  'DevToolsActivePort',
] as const

/** The machine as this file uses it; the tests pass one of their own. */
export type IdeBrowserHost = {
  /** Where JetBrains IDEs keep their caches (`~/Library/Caches/JetBrains`). */
  cachesRoot: string
  isAlive: (pid: number) => boolean
  /** Whether process `pid` is a Chrome started on `profileDir` (a pid is given to another process later). */
  usesProfile: (pid: number, profileDir: string) => boolean
  /** Asks the Chrome on that debugging port to close itself. */
  closeThroughPort: (port: number) => Promise<boolean>
  terminate: (pid: number) => void
  sleep: (milliseconds: number) => Promise<void>
}

/**
 * Whether a process's command line names the profile folder `profileDir` itself: the flag ends there,
 * or another argument follows. A folder whose name only begins like it (`…localhost_3000` and
 * `…localhost_30001`) is another Chrome's.
 *
 * @example
 * namesProfile('Chrome --user-data-dir=/p/x_3000 --flag', '/p/x_3000') // => true
 * namesProfile('Chrome --user-data-dir=/p/x_30001', '/p/x_3000')       // => false
 */
export function namesProfile(command: string, profileDir: string): boolean {
  const flag = `--user-data-dir=${profileDir}`
  const at = command.indexOf(flag)
  if (at === -1) return false
  const after = command[at + flag.length]
  return after === undefined || /\s/.test(after)
}

/**
 * The real machine. Only the `--user-data-dir` flag of one process is looked at, and no argument of
 * any process is printed.
 *
 * @param cachesRoot - Where the IDEs keep their caches (the tests and `dw-check` name a scratch folder).
 * @example
 * await closeLeftoverIdeBrowser(profileName, { host: realHost() })
 */
export function realHost(
  cachesRoot: string = path.join(os.homedir(), 'Library', 'Caches', 'JetBrains'),
): IdeBrowserHost {
  return {
    cachesRoot,
    isAlive: isProcessAlive,
    usesProfile: (pid, profileDir) => {
      try {
        const command = execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' })
        return namesProfile(command, profileDir)
      } catch {
        return false
      }
    },
    closeThroughPort: closeBrowser,
    terminate: (pid) => {
      try {
        process.kill(pid, 'SIGTERM')
      } catch {
        // Gone already
      }
    },
    sleep: (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
  }
}

/** `closed`: a Chrome still ran and dw closed it. `cleaned`: only stale lock files were removed. */
export type LeftoverOutcome = 'nothing' | 'closed' | 'cleaned'

/**
 * Closes the Chrome an IDE left open on a debug configuration's profile and removes the lock files a
 * dead one left there.
 *
 * @param profileName - The profile folder's name (`JavascriptDebugType_dw_debug__http___localhost_3000`).
 *   A profile of a configuration dw did not make is never touched.
 * @param options - `graceMs`: how long the IDE gets to close its Chrome itself first (`dw debug end`
 *   gives it a moment after `STOP`); `host`: the machine.
 * @returns
 * - `closed` when a Chrome still ran on the profile after the grace time and was closed: asked
 *   through its debugging port first, sent SIGTERM if it stayed
 * - `cleaned` when no Chrome ran but lock files of a dead one were removed
 * - `nothing` otherwise (also when the IDE closed its Chrome itself within the grace time)
 * @example
 * await closeLeftoverIdeBrowser('JavascriptDebugType_dw_debug__http___localhost_3000') // => 'nothing'
 */
export async function closeLeftoverIdeBrowser(
  profileName: string,
  options: { graceMs?: number; host?: IdeBrowserHost } = {},
): Promise<LeftoverOutcome> {
  if (!profileName.startsWith(DW_IDE_PROFILE_PREFIX)) return 'nothing'
  const host = options.host ?? realHost()
  let outcome: LeftoverOutcome = 'nothing'
  for (const profileDir of profileDirs(profileName, host.cachesRoot)) {
    const pid = lockOwner(profileDir)
    const runs = (): boolean => pid !== null && host.isAlive(pid) && host.usesProfile(pid, profileDir)
    // The IDE closes its Chrome itself most of the time: it gets the grace time to do so
    if (pid !== null && runs() && !(await isGoneWithin(runs, options.graceMs ?? 0, host))) {
      const port = debuggingPort(profileDir)
      if (port !== null) await host.closeThroughPort(port)
      if (!(await isGoneWithin(runs, IDE_BROWSER_CLOSE_WAIT_MS, host))) {
        host.terminate(pid)
        if (!(await isGoneWithin(runs, IDE_BROWSER_TERMINATE_WAIT_MS, host))) {
          // Said as it is: the IDE would stop the next start at its "Another Browser Process" dialog
          throw new DebugError(
            'DEBUG_BROWSER',
            `the Chrome the IDE opened for an earlier debug session (pid ${pid}) does not quit: quit it by hand, then run this command again`,
          )
        }
      }
      outcome = 'closed'
    }
    // A Chrome that is gone took its lock with it unless it was killed: what is left would stop the next start
    if (!runs() && removeRunFiles(profileDir) && outcome === 'nothing') outcome = 'cleaned'
  }
  return outcome
}

/** Every folder named `profileName` among the IDEs' debug profiles (`<IDE>/JavaScriptDebugger/chrome-profiles/<id>/`). */
function profileDirs(profileName: string, cachesRoot: string): string[] {
  return entriesOf(cachesRoot).flatMap((ide) => {
    const profiles = path.join(cachesRoot, ide, 'JavaScriptDebugger', 'chrome-profiles')
    return entriesOf(profiles)
      .map((id) => path.join(profiles, id, profileName))
      .filter((profileDir) => fs.statSync(profileDir, { throwIfNoEntry: false })?.isDirectory() === true)
  })
}

function entriesOf(dir: string): string[] {
  try {
    return fs.readdirSync(dir)
  } catch {
    return []
  }
}

/** The process the profile's lock names (`SingletonLock` is a link to `<host>-<pid>`), or `null` without a lock. */
function lockOwner(profileDir: string): number | null {
  try {
    const pid = /-(\d+)$/.exec(fs.readlinkSync(path.join(profileDir, 'SingletonLock')))
    return pid === null ? null : Number(pid[1])
  } catch {
    return null
  }
}

/** The debugging port a Chrome wrote into its profile (the first line of `DevToolsActivePort`), or `null`. */
function debuggingPort(profileDir: string): number | null {
  try {
    const firstLine =
      fs.readFileSync(path.join(profileDir, 'DevToolsActivePort'), 'utf8').split('\n')[0] ?? ''
    return /^\d+$/.test(firstLine.trim()) ? Number(firstLine.trim()) : null
  } catch {
    return null
  }
}

/** Removes the files of {@link PROFILE_RUN_FILES} that are there; says whether one was. */
function removeRunFiles(profileDir: string): boolean {
  let wasThere = false
  for (const name of PROFILE_RUN_FILES) {
    const file = path.join(profileDir, name)
    // lstat: the lock is a link to a name that is no file
    if (fs.lstatSync(file, { throwIfNoEntry: false }) === undefined) continue
    fs.rmSync(file, { force: true })
    wasThere = true
  }
  return wasThere
}

/** Waits until `runs` says no, for `waitMs` at most; tells whether it is gone. */
async function isGoneWithin(runs: () => boolean, waitMs: number, host: IdeBrowserHost): Promise<boolean> {
  for (let waitedMs = 0; waitedMs < waitMs && runs(); waitedMs += IDE_BROWSER_POLL_INTERVAL_MS) {
    await host.sleep(IDE_BROWSER_POLL_INTERVAL_MS)
  }
  return !runs()
}
