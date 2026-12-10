import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { build } from 'vite'
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'vitest'

import { DebugState, type SessionRecord } from './state'

let dir: string
/** `testing/stateChild.ts`, bundled once: a child process that changes the state the way a command does. */
let child: string

beforeAll(async () => {
  const bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-debug-state-child-'))
  await build({
    configFile: false,
    logLevel: 'silent',
    build: {
      ssr: path.join(import.meta.dirname, 'testing', 'stateChild.ts'),
      outDir: bundleDir,
      minify: false,
      rolldownOptions: { output: { entryFileNames: 'stateChild.mjs' } },
    },
  })
  child = path.join(bundleDir, 'stateChild.mjs')
}, 60_000)

afterAll(() => {
  fs.rmSync(path.dirname(child), { recursive: true, force: true })
})

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-debug-state-'))
})

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

type Ended = { code: number | null; stdout: string; stderr: string }

/** Runs the child on the test's state folder; `onLine` sees each line it prints, as it prints it. */
function runChild(args: string[], onLine?: (line: string, pid: number) => void): Promise<Ended> {
  return new Promise((resolve) => {
    const running = spawn(process.execPath, [child, dir, ...args])
    let stdout = ''
    let stderr = ''
    running.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString()
      for (const line of chunk.toString().split('\n').filter(Boolean)) onLine?.(line, running.pid ?? 0)
    })
    running.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    running.on('close', (code) => resolve({ code, stdout, stderr }))
  })
}

const SESSION: SessionRecord = {
  ide: 'phpstorm',
  project: '/web',
  endpoint: 'http://127.0.0.1:64442/stream',
  backend: 'jetbrains',
  sessionId: 'sess-1',
  config: 'X',
  wroteConfig: null,
  ideBrowserProfile: null,
  ideBrowser: null,
  pageUrl: null,
  holdLimit: null,
  breakpoints: [],
  pause: null,
}

// Value: protects=the sessions file is never taken for empty when it is there and cannot be understood: the command fails with DEBUG_STATE and the file stays as it is;
//   fails_when=a damaged sessions.json reads as "no sessions": dw debug end removes it, or an attach writes over it, and the sessions it named can no longer be ended;
//   no_claim=how the file would get damaged (dw writes it whole, through a rename)
test('a sessions file that is no JSON fails the command and is left alone', () => {
  // Arrange
  const state = new DebugState(dir)
  fs.writeFileSync(path.join(dir, 'sessions.json'), '{"fe": {"sessionId": ')

  // Act
  let failure: unknown
  try {
    state.sessions()
  } catch (error) {
    failure = error
  }

  // Assert
  expect(failure).toMatchObject({ code: 'DEBUG_STATE' })
  expect(String(failure)).toContain('is no JSON')
  expect(fs.readFileSync(path.join(dir, 'sessions.json'), 'utf8')).toBe('{"fe": {"sessionId": ')
})

// Value: protects=a session may have any name, also one every object has a member of (`constructor`, `toString`): it is unknown until it is stored, and then found;
//   fails_when=`dw debug attach constructor` says the session exists, or `dw debug end toString` fails on a function it took for a session;
//   no_claim=none beyond protects
test('a session named like a member of every object is stored and found like any other', () => {
  // Arrange
  const state = new DebugState(dir)

  // Act
  const before = [state.sessions()['constructor'], state.sessions()['toString']]
  state.updateSession('constructor', () => SESSION)
  const after = state.sessions()['constructor']

  // Assert
  expect(before).toEqual([undefined, undefined])
  expect(after).toEqual(SESSION)
  expect(Object.keys(state.sessions())).toEqual(['constructor'])
})

// Value: protects=a record in the sessions file that cannot be read fails the command and leaves the file as it is;
//   fails_when=the entry is passed over: the next write drops it, and `dw debug end` says "no sessions" while its program still sits paused;
//   no_claim=how an entry would lose a field (an older dw, an edit by hand)
test('a session record that cannot be read is not dropped', () => {
  // Arrange
  const state = new DebugState(dir)
  const stored = JSON.stringify({ fe: { ide: 'phpstorm', sessionId: 'sess-1' } })
  fs.writeFileSync(path.join(dir, 'sessions.json'), stored)

  // Act
  let failure: unknown
  try {
    state.updateSession('be', () => SESSION)
  } catch (error) {
    failure = error
  }

  // Assert
  expect(failure).toMatchObject({ code: 'DEBUG_STATE' })
  expect(String(failure)).toContain('the record of session "fe"')
  expect(fs.readFileSync(path.join(dir, 'sessions.json'), 'utf8')).toBe(stored)
})

// Value: protects=dw debug's state is readable by its owner alone: the folder 0700, each file 0600 (the folder also holds the Debug browser's profile, with the app's login);
//   fails_when=a state file or the folder is made with the default mode and other accounts of the Mac can read which sessions run and on which ports;
//   no_claim=the mode of the Chrome profile itself (Chrome makes it)
test('the state folder and its files are readable by their owner alone', () => {
  // Arrange
  const stateDir = path.join(dir, 'debug')
  const state = new DebugState(stateDir)

  // Act
  state.updateSession('fe', () => SESSION)

  // Assert
  expect(fs.statSync(stateDir).mode & 0o777).toBe(0o700)
  expect(fs.statSync(path.join(stateDir, 'sessions.json')).mode & 0o777).toBe(0o600)
})

// Value: protects=a sessions file that holds something other than sessions by their names (a list) fails the command and stays as it is;
//   fails_when=it reads as "no sessions": `dw debug end` then says so and removes the file, and with it the last record of the sessions it listed;
//   no_claim=how the file would come to hold a list (an older dw, an edit by hand)
test('a sessions file that holds a list fails the command and is left alone', () => {
  // Arrange
  const state = new DebugState(dir)
  const stored = JSON.stringify([{ ide: 'phpstorm', sessionId: 'sess-1' }])
  fs.writeFileSync(path.join(dir, 'sessions.json'), stored)

  // Act
  let failure: unknown
  try {
    state.sessions()
  } catch (error) {
    failure = error
  }

  // Assert
  expect(failure).toMatchObject({ code: 'DEBUG_STATE' })
  expect(String(failure)).toContain('does not hold sessions by their names')
  expect(fs.readFileSync(path.join(dir, 'sessions.json'), 'utf8')).toBe(stored)
})

// Value: protects=a record without a debugger session (an attach that was killed while it waited at the IDE) is kept
//   and read back as such, and a wait on every session passes it over;
//   fails_when=the record fails every command as unreadable, or is taken for a session and its null id is sent to the IDE;
//   no_claim=what `dw debug end` does with it (scripts/dw-check)
test('a record without a debugger session is kept, and left out of the sessions a wait looks at', () => {
  // Arrange
  const state = new DebugState(dir)
  const pending = { ...SESSION, sessionId: null, config: 'dw debug: http://localhost:3457' }

  // Act
  state.updateSession('fe', () => pending)
  state.updateSession('be', () => SESSION)

  // Assert
  expect(state.records()['fe']).toEqual(pending)
  expect(Object.keys(state.sessions())).toEqual(['be'])
})

// Value: protects=break, wait <name>, show and resume refuse a session whose record has no debugger session, and tell
//   the user what cleans it up;
//   fails_when=the command asks the IDE about a session id that is null, or says the name is unknown although
//   `dw debug status` lists it;
//   no_claim=none beyond protects
test('a command on a session without a debugger session is refused and told to run dw debug end', () => {
  // Arrange
  const state = new DebugState(dir)
  state.updateSession('fe', () => ({ ...SESSION, sessionId: null }))

  // Act
  let failure: unknown
  try {
    state.attachedSession('fe')
  } catch (error) {
    failure = error
  }

  // Assert
  expect(failure).toMatchObject({ code: 'DEBUG_STATE' })
  expect(String(failure)).toContain('"fe" has no debugger session')
  expect(String(failure)).toContain('run dw debug end fe')
})

// Value: protects=#53 row 6: the Debug browser's record holds what dw reads of it (its process, its debugging port, its
//   profile, its address and who opened it), and such a record is read back as the Debug browser;
//   fails_when=the record needs the Chrome app it was opened with again, a field nothing reads: a record without it is
//   taken for no Debug browser at all;
//   no_claim=none beyond protects
test('the Debug browser is read back from a record without the Chrome app it was opened with', () => {
  // Arrange
  const state = new DebugState(dir)
  fs.writeFileSync(
    path.join(dir, 'browser.json'),
    '{"pid":4242,"port":9222,"profile":"/state/debug/chrome-profile","url":"http://localhost:3457/","owner":"dw"}',
  )

  // Act
  const browser = state.browser()

  // Assert
  expect(browser).toEqual({
    pid: 4242,
    port: 9222,
    profile: '/state/debug/chrome-profile',
    url: 'http://localhost:3457/',
    owner: 'dw',
  })
})

// Value: protects=an attach that claimed its name and then failed leaves nothing behind: with its record dropped and no
//   other session, sessions.json goes (dw end then has no Debug session to end);
//   fails_when=an empty sessions file stays, and the next dw end runs dw debug end for nothing;
//   no_claim=none beyond protects
test('the sessions file goes with its last record', () => {
  // Arrange
  const state = new DebugState(dir)
  state.updateSession('fe', () => ({ ...SESSION, sessionId: null }))

  // Act
  state.updateSession('fe', () => null)

  // Assert
  expect(fs.existsSync(path.join(dir, 'sessions.json'))).toBe(false)
})

// Value: protects=two dw debug commands that count Pauses at the same moment (a `wait` and a `show` on two sessions)
//   give every Pause its own number: the counter is read, raised and written under one lock;
//   fails_when=both read the same count and write the same next one: two Pause pages carry one number;
//   no_claim=how long a command waits for the lock (STATE_LOCK_WAIT_MS)
test('two commands that count Pauses at once give every number once', async () => {
  // Arrange
  const counts = ['count', '50']

  // Act
  const ended = await Promise.all([runChild(counts), runChild(counts)])

  // Assert
  const given = ended
    .flatMap((one) => JSON.parse(one.stdout) as number[])
    .toSorted((left, right) => left - right)
  expect(ended.map((one) => one.code)).toEqual([0, 0])
  expect(given).toEqual(Array.from({ length: 100 }, (_unused, index) => index + 1))
  expect(JSON.parse(fs.readFileSync(path.join(dir, 'counter.json'), 'utf8'))).toEqual({ pauses: 100 })
})

// Value: protects=two dw debug commands that each write a session's record at the same moment both keep their
//   record: sessions.json is read, changed and written under one lock;
//   fails_when=the later write is made from what it read before the other's write: a session's record is gone, and
//   dw debug end can no longer stop it or take back its breakpoints;
//   no_claim=none beyond protects
test('two commands that add a session each at once both find both sessions afterwards', async () => {
  // Arrange
  const state = new DebugState(dir)

  // Act
  const ended = await Promise.all([runChild(['add', 'fe', '25']), runChild(['add', 'be', '25'])])

  // Assert
  const names = Object.keys(state.sessions()).toSorted()
  expect(ended.map((one) => one.code)).toEqual([0, 0])
  expect(names).toHaveLength(50)
  expect(names.filter((name) => name.startsWith('fe-'))).toHaveLength(25)
  expect(names.filter((name) => name.startsWith('be-'))).toHaveLength(25)
})

// Value: protects=a lock left by a command that was killed while it held it is taken over, by one command at a
//   time: the commands after it go on, and two that found the same dead owner do not both take the lock;
//   fails_when=every later command waits for a lock nobody will let go and fails with DEBUG_STATE, or two commands
//   that broke the same dead lock both write (a Pause number given twice);
//   no_claim=a lock whose pid now belongs to another program (it is waited for, then named)
test('a lock left by a killed command is taken over, by one command at a time', async () => {
  // Arrange
  const holding = runChild(['hold'], (line, pid) => {
    if (line === 'held') process.kill(pid, 'SIGKILL')
  })
  const killed = await holding
  const isLeft = fs.existsSync(path.join(dir, 'state.lock'))

  // Act
  const ended = await Promise.all([runChild(['count', '20']), runChild(['count', '20'])])

  // Assert
  const given = ended
    .flatMap((one) => JSON.parse(one.stdout || '[]') as number[])
    .toSorted((left, right) => left - right)
  expect([killed.code, isLeft]).toEqual([null, true])
  expect(ended.map((one) => [one.code, one.stderr])).toEqual([
    [0, ''],
    [0, ''],
  ])
  expect(given).toEqual(Array.from({ length: 40 }, (_unused, index) => index + 1))
  expect(fs.existsSync(path.join(dir, 'state.lock'))).toBe(false)
}, 20_000)

// Value: protects=a breaker left by a command that died while it took over a dead lock is the one folder no command frees by itself: the failure names that folder, and that it is the one to remove;
//   fails_when=the failure names state.lock (removing it changes nothing: the next command meets the breaker again), or names no folder to remove;
//   no_claim=that a breaker is left in practice (it takes a kill within the few file calls of a takeover)
test('a breaker left by a command that died during a takeover is named as the folder to remove', async () => {
  // Arrange: the lock of a killed command, and a breaker of the same dead owner beside it
  const killed = await runChild(['hold'], (line, pid) => {
    if (line === 'held') process.kill(pid, 'SIGKILL')
  })
  fs.cpSync(path.join(dir, 'state.lock'), path.join(dir, 'state.lock.break'), { recursive: true })
  const state = new DebugState(dir)

  // Act
  let failure: unknown
  try {
    state.locked(() => undefined)
  } catch (error) {
    failure = error
  }

  // Assert
  expect(killed.code).toBe(null)
  expect(failure).toMatchObject({ code: 'DEBUG_STATE' })
  expect(String(failure)).toContain('state.lock.break is held by pid')
  expect(String(failure)).toContain('if no dw debug command runs, remove')
  expect(String(failure)).toMatch(/remove \S*state\.lock\.break\)/)
}, 20_000)
