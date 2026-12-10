import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { closeLeftoverIdeBrowser, namesProfile, type IdeBrowserHost } from './ideBrowser'

const PROFILE_NAME = 'JavascriptDebugType_dw_debug__http___localhost_3000'
const RUN_FILES = ['SingletonLock', 'SingletonCookie', 'SingletonSocket', 'DevToolsActivePort']
/** The profile `dw debug attach` looks for among PhpStorm's caches before a page session of http://localhost:3000 starts. */
const PHPSTORM_PROFILE = { name: PROFILE_NAME, ide: 'phpstorm' } as const

let cachesRoot: string

beforeEach(() => {
  cachesRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-debug-caches-'))
})

afterEach(() => {
  fs.rmSync(cachesRoot, { recursive: true, force: true })
})

/**
 * A debug profile as a Chrome of process `pid` leaves it while it runs: its lock, its cookie, its
 * socket, its port. It lies among the caches of the IDE whose folder is `ideFolder`.
 */
function makeProfile(name: string, pid: number, ideFolder = 'PhpStorm2026.3'): string {
  const profileDir = path.join(
    cachesRoot,
    ideFolder,
    'JavaScriptDebugger',
    'chrome-profiles',
    '17301dde',
    name,
  )
  fs.mkdirSync(profileDir, { recursive: true })
  fs.symlinkSync(`my-mac.local-${pid}`, path.join(profileDir, 'SingletonLock'))
  fs.symlinkSync('3509485070337236365', path.join(profileDir, 'SingletonCookie'))
  fs.symlinkSync('/tmp/com.google.Chrome.abc/SingletonSocket', path.join(profileDir, 'SingletonSocket'))
  fs.writeFileSync(path.join(profileDir, 'DevToolsActivePort'), '59582\n/devtools/browser/abc\n')
  return profileDir
}

function runFilesLeft(profileDir: string): string[] {
  return RUN_FILES.filter(
    (name) => fs.lstatSync(path.join(profileDir, name), { throwIfNoEntry: false }) !== undefined,
  )
}

/** A machine on which one Chrome runs until `stop` is called. */
function hostWithChrome(): { host: IdeBrowserHost; stop: () => void } {
  let isRunning = true
  return {
    stop: () => {
      isRunning = false
    },
    host: {
      cachesRoot,
      isAlive: () => isRunning,
      usesProfile: () => true,
      closeThroughPort: vi.fn(async () => true),
      terminate: vi.fn(),
      sleep: vi.fn(async () => undefined),
    },
  }
}

// Value: protects=the next page session of a configuration can start: a Chrome the IDE left open on its profile is closed the clean way, through its debugging port, and no lock file stays;
//   fails_when=the Chrome is left running (the IDE then stops at "Another Browser Process Is Already Running"), it is killed although it would close when asked, or its lock files stay behind;
//   no_claim=that a real Chrome closes on Browser.close and that the IDE's dialog stays away (the machine is a stand-in here): seen once by hand on PhpStorm 2026.3.1 with Chrome 159
test('a Chrome the IDE left open is asked to close through its debugging port', async () => {
  // Arrange
  const profileDir = makeProfile(PROFILE_NAME, 4242)
  const { host, stop } = hostWithChrome()
  host.closeThroughPort = vi.fn(async () => {
    stop()
    return true
  })

  // Act
  const outcome = await closeLeftoverIdeBrowser(PHPSTORM_PROFILE, { host })

  // Assert
  expect(outcome).toBe('closed')
  expect(host.closeThroughPort).toHaveBeenCalledWith(59582)
  expect(host.terminate).not.toHaveBeenCalled()
  expect(runFilesLeft(profileDir)).toEqual([])
})

// Value: protects=a Chrome that does not go when asked is ended all the same, so the profile is free for the next session;
//   fails_when=dw gives up after the request through the port and leaves the Chrome running;
//   no_claim=how long a real Chrome takes to end after SIGTERM (the stand-in ends at once)
test('a Chrome that stays after it was asked is sent SIGTERM', async () => {
  // Arrange
  makeProfile(PROFILE_NAME, 4242)
  const { host, stop } = hostWithChrome()
  host.terminate = vi.fn(() => stop())

  // Act
  const outcome = await closeLeftoverIdeBrowser(PHPSTORM_PROFILE, { host })

  // Assert
  expect(outcome).toBe('closed')
  expect(host.terminate).toHaveBeenCalledWith(4242)
})

// Value: protects=dw debug end lets the IDE close its own Chrome: one that goes within the grace time is not touched;
//   fails_when=dw closes a Chrome the IDE is closing itself (two closers at once), or reports that it closed one;
//   no_claim=none beyond protects
test('a Chrome the IDE closes itself within the grace time is left to it', async () => {
  // Arrange
  makeProfile(PROFILE_NAME, 4242)
  const { host, stop } = hostWithChrome()
  host.sleep = vi.fn(async () => stop())

  // Act
  const outcome = await closeLeftoverIdeBrowser(PHPSTORM_PROFILE, { graceMs: 3000, host })

  // Assert
  expect(host.closeThroughPort).not.toHaveBeenCalled()
  expect(host.terminate).not.toHaveBeenCalled()
  expect(outcome).not.toBe('closed')
})

// Value: protects=the lock files a killed Chrome left do not stop the next session: they are removed when no Chrome runs on the profile;
//   fails_when=a stale SingletonLock or DevToolsActivePort stays (the IDE takes the lock for a running browser, dw would read the old port);
//   no_claim=none beyond protects
test('the lock files of a Chrome that is gone are removed', async () => {
  // Arrange
  const profileDir = makeProfile(PROFILE_NAME, 4242)
  const { host, stop } = hostWithChrome()
  stop()

  // Act
  const outcome = await closeLeftoverIdeBrowser(PHPSTORM_PROFILE, { host })

  // Assert
  expect(outcome).toBe('cleaned')
  expect(runFilesLeft(profileDir)).toEqual([])
})

// Value: protects=a leftover is looked for among the caches of the attached IDE and among caches under a folder that is no JetBrains product's (an IDE whose caches were moved), and never among another product's;
//   fails_when=a stale lock under `<caches>/team/…` stays and stops the next start at "Another Browser Process Is Already Running" (the scan before #55 row 6 found it), or a PhpStorm attach cleans a profile of that name under IntelliJIdea2026.3;
//   no_claim=where the caches of a real IDE lie once they were moved
test("a PhpStorm attach cleans a profile under a caches folder of another name, and leaves another product's alone", async () => {
  // Arrange: no Chrome runs; both profiles hold the run files of a dead one
  const moved = makeProfile(PROFILE_NAME, 4242, 'team')
  const otherProduct = makeProfile(PROFILE_NAME, 4242, 'IntelliJIdea2026.3')
  const { host, stop } = hostWithChrome()
  stop()

  // Act
  const outcome = await closeLeftoverIdeBrowser(PHPSTORM_PROFILE, { host })

  // Assert
  expect(outcome).toBe('cleaned')
  expect(runFilesLeft(moved)).toEqual([])
  expect(runFilesLeft(otherProduct)).toEqual(RUN_FILES)
})

// Value: protects=no unrelated process is ever ended: a lock whose pid now belongs to another program is only a stale lock;
//   fails_when=the process that got the dead Chrome's pid is asked to close or sent SIGTERM;
//   no_claim=that `ps` names a real Chrome's profile the way the check reads it (the stand-in answers for it): live check L2
test('a process that only has the old pid of the Chrome is not touched', async () => {
  // Arrange
  const profileDir = makeProfile(PROFILE_NAME, 4242)
  const { host } = hostWithChrome()
  host.usesProfile = () => false

  // Act
  const outcome = await closeLeftoverIdeBrowser(PHPSTORM_PROFILE, { host })

  // Assert
  expect(host.closeThroughPort).not.toHaveBeenCalled()
  expect(host.terminate).not.toHaveBeenCalled()
  expect(outcome).toBe('cleaned')
  expect(runFilesLeft(profileDir)).toEqual([])
})

// Value: protects=a debug profile of a configuration the user made is theirs: its Chrome and its lock files are never touched, looked up by its name or named by its folder;
//   fails_when=a profile whose name does not start with dw's prefix is closed or cleaned;
//   no_claim=none beyond protects
test('a profile of a configuration dw did not make is never touched', async () => {
  // Arrange
  const usersProfile = 'JavascriptDebugType_Next_js__debug_client_side'
  const profileDir = makeProfile(usersProfile, 4242)
  const { host } = hostWithChrome()

  // Act
  const byName = await closeLeftoverIdeBrowser({ name: usersProfile, ide: 'phpstorm' }, { host })
  const byFolder = await closeLeftoverIdeBrowser({ dir: profileDir }, { host })

  // Assert
  expect([byName, byFolder]).toEqual(['nothing', 'nothing'])
  expect(host.closeThroughPort).not.toHaveBeenCalled()
  expect(runFilesLeft(profileDir)).toEqual([
    'SingletonLock',
    'SingletonCookie',
    'SingletonSocket',
    'DevToolsActivePort',
  ])
})

// Value: protects=#55 row 6: one origin gives the same profile name under PhpStorm's and WebStorm's caches, and an attach
//   of one IDE looks for a leftover Chrome among that IDE's caches alone: the Chrome of a page the user debugs in the other
//   IDE runs on;
//   fails_when=a WebStorm attach closes the Chrome on that profile name under PhpStorm's caches, or removes its lock files;
//   no_claim=that the two IDEs name the profile alike (they derive it from the configuration's name, PhpStorm 2026.3.1)
test("an attach of WebStorm leaves the Chrome on that profile name under PhpStorm's caches running", async () => {
  // Arrange
  const phpStormProfile = makeProfile(PROFILE_NAME, 4242, 'PhpStorm2026.3')
  const { host } = hostWithChrome()

  // Act
  const outcome = await closeLeftoverIdeBrowser({ name: PROFILE_NAME, ide: 'webstorm' }, { host })

  // Assert
  expect(outcome).toBe('nothing')
  expect(host.closeThroughPort).not.toHaveBeenCalled()
  expect(host.terminate).not.toHaveBeenCalled()
  expect(runFilesLeft(phpStormProfile)).toEqual(RUN_FILES)
})

// Value: protects=#55 row 6: dw debug end closes the Chrome on the profile folder recorded with the session, and no
//   other Chrome on a profile of the same name;
//   fails_when=the end looks the Chrome up by its folder's name again and also closes the one under another IDE's caches;
//   no_claim=none beyond protects
test('the Chrome on the recorded profile folder is closed, and not one on a folder of the same name', async () => {
  // Arrange
  const recorded = makeProfile(PROFILE_NAME, 4242, 'PhpStorm2026.3')
  const sameName = makeProfile(PROFILE_NAME, 4242, 'WebStorm2026.3')
  const { host, stop } = hostWithChrome()
  host.closeThroughPort = vi.fn(async () => {
    stop()
    return true
  })

  // Act
  const outcome = await closeLeftoverIdeBrowser({ dir: recorded }, { host })

  // Assert
  expect(outcome).toBe('closed')
  expect(host.closeThroughPort).toHaveBeenCalledTimes(1)
  expect(runFilesLeft(recorded)).toEqual([])
  expect(runFilesLeft(sameName)).toEqual(RUN_FILES)
})

// Value: protects=a Chrome that survives the close request and the signal is said, with its pid: the next start would otherwise run into the IDE's own dialog and fail 75 s later with the wrong advice;
//   fails_when=the cleanup answers `closed` for a Chrome that still runs;
//   no_claim=why a real Chrome would ignore SIGTERM
test('a Chrome that does not quit is reported, not called closed', async () => {
  // Arrange
  const profileDir = makeProfile(PROFILE_NAME, 4242)
  const { host } = hostWithChrome()

  // Act
  const failure: unknown = await closeLeftoverIdeBrowser(PHPSTORM_PROFILE, { host }).catch(
    (error: unknown) => error,
  )

  // Assert
  expect(failure).toMatchObject({ code: 'DEBUG_BROWSER' })
  expect(String(failure)).toContain('(pid 4242) does not quit')
  expect(host.terminate).toHaveBeenCalledWith(4242)
  expect(runFilesLeft(profileDir)).toEqual(RUN_FILES)
})

// Value: protects=a process counts as the Chrome of a profile only when its flag names that folder itself;
//   fails_when=a Chrome on `…localhost_30001` is taken for the one on `…localhost_3000` (a reused pid in a stale lock): the cleanup sends it a signal;
//   no_claim=a profile path with a space in it (JetBrains' caches folder has none)
test('a profile is named only by the folder itself, not by one whose name begins like it', () => {
  // Act
  const answers = [
    namesProfile('Google Chrome --user-data-dir=/caches/p_3000 --remote-debugging-port=0', '/caches/p_3000'),
    namesProfile('Google Chrome --user-data-dir=/caches/p_3000', '/caches/p_3000'),
    namesProfile('Google Chrome --user-data-dir=/caches/p_30001 --remote-debugging-port=0', '/caches/p_3000'),
    namesProfile('Google Chrome --remote-debugging-port=0', '/caches/p_3000'),
  ]

  // Assert
  expect(answers).toEqual([true, true, false, false])
})
