import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, test } from 'vitest'

import { DebugState, type SessionRecord } from './state'

let dir: string

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-debug-state-'))
})

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

const SESSION: SessionRecord = {
  ide: 'phpstorm',
  project: '/web',
  endpoint: 'http://127.0.0.1:64442/stream',
  backend: 'jetbrains',
  sessionId: 'sess-1',
  config: 'X',
  wroteConfig: null,
  ideBrowserProfile: null,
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
