/**
 * A `dw debug` command in miniature, for the specs of `state.ts`: a child process that changes a state
 * folder the way the commands do, so that two of them at once show whether `state.lock` holds.
 *
 * `state.spec.ts` bundles it and runs `node <bundle> <state folder> <action> [<argument>...]`:
 * - `count <n>`: counts `n` Pauses and prints the numbers it was given, as one JSON list
 * - `add <prefix> <n>`: adds the sessions `<prefix>-1` to `<prefix>-<n>`, one at a time
 * - `hold`: takes the lock, prints `held` and keeps it until it is killed
 */
import fs from 'node:fs'

import { DebugState, type SessionRecord } from '../state'

const [dir = '', action = '', first = '', second = ''] = process.argv.slice(2)
const state = new DebugState(dir)

const RECORD: SessionRecord = {
  ide: 'phpstorm',
  backend: 'jetbrains',
  project: '/web',
  endpoint: 'http://127.0.0.1:64442/stream',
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

if (action === 'count') {
  const given: number[] = []
  for (let counted = 0; counted < Number(first); counted += 1) given.push(state.nextPauseNumber())
  fs.writeSync(1, `${JSON.stringify(given)}\n`)
} else if (action === 'add') {
  for (let added = 1; added <= Number(second); added += 1) {
    state.updateSession(`${first}-${added}`, () => RECORD)
  }
} else if (action === 'hold') {
  state.locked(() => {
    // Written at once, not through a stream: the parent kills this process as soon as it reads it
    fs.writeSync(1, 'held\n')
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)
  })
} else {
  throw new Error(`stateChild: no such action: ${action}`)
}
