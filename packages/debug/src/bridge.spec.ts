import http from 'node:http'
import type { AddressInfo } from 'node:net'

import { afterEach, beforeEach, expect, test } from 'vitest'

import { startStandInBridge } from '../../../fixtures/debug/stand-in-bridge.mjs'
import type { StandIn } from '../../../fixtures/debug/stand-in-ide.mjs'
import { BRIDGE_START_HELP, BridgeBackend, refuseSecondBridgeSession } from './bridge'
import { makeScratch, type Scratch } from './testing/standInFiles'

let scratch: Scratch
let bridge: StandIn

/** A backend talking to the stand-in bridge; its waits between two looks at /state return at once. */
function backendFor(endpoint: string = bridge.url): BridgeBackend {
  return new BridgeBackend({ ide: 'cursor', project: '/web', endpoint, sleep: () => Promise.resolve() })
}

/** Every request the stand-in received, as `METHOD /route` and its body. */
function received(): [string, unknown][] {
  return scratch
    .requests()
    .map((request) => [`${String(request['method'])} ${String(request['url'])}`, request['body']])
}

beforeEach(async () => {
  scratch = makeScratch({ state: 'inactive' })
  bridge = await startStandInBridge({ sceneFile: scratch.sceneFile, requestsFile: scratch.requestsFile })
})

afterEach(async () => {
  await bridge.close()
  scratch.remove()
})

// Value: protects=a bridge that takes a request and never answers is told apart from one that is not running: the command says which request hung and to look at the editor's window;
//   fails_when=a hung /debug/launch is reported as "the bridge does not answer: start its server" (its server runs; the advice sends the user the wrong way);
//   no_claim=why a real editor hangs (seen once with Cursor 3.34.3, cause not found)
test('a bridge that takes a request and never answers is not reported as a bridge to start', async () => {
  // Arrange: a server that accepts every request and answers none
  const silent = http.createServer(() => undefined)
  await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve))
  const { port } = silent.address() as AddressInfo
  const backend = new BridgeBackend({
    ide: 'cursor',
    project: '/web',
    endpoint: `http://127.0.0.1:${port}`,
    callTimeoutMs: 50,
  })

  // Act
  const failure: unknown = await backend.connect().catch((error: unknown) => error)
  silent.closeAllConnections()
  await new Promise<void>((resolve) => silent.close(() => resolve()))

  // Assert
  expect(failure).toMatchObject({ code: 'DEBUG_IDE' })
  expect(String(failure)).toContain('took GET /health and did not answer within 0 s')
  expect(String(failure)).not.toContain(BRIDGE_START_HELP)
})

// Value: protects=connect asks the bridge's /health; a bridge that does not answer ends the command with DEBUG_IDE and how to start it;
//   fails_when=an editor without a started bridge is reported as connected, or the user is not told the Command Palette entry;
//   no_claim=that the real extension answers this way: live check L6
test('connecting asks /health, and a bridge that does not answer says how to start it', async () => {
  // Arrange: a second address nothing listens on (the stand-in's own, after it closed)
  const closed = await startStandInBridge({
    sceneFile: scratch.sceneFile,
    requestsFile: scratch.requestsFile,
  })
  await closed.close()

  // Act
  const connecting = backendFor().connect()
  await connecting
  const failure = await backendFor(closed.url)
    .connect()
    .catch((error: unknown) => error)

  // Assert
  await expect(connecting).resolves.toBeUndefined()
  expect(received()).toEqual([['GET /health', {}]])
  expect(failure).toMatchObject({ code: 'DEBUG_IDE', message: BRIDGE_START_HELP })
})

// Value: protects=a launch configuration is started by its name (configName); a page is debugged by attaching to the Debug browser dw opened, with a chrome attach configuration naming its port, the project and its origin; without that browser there is nothing to attach to;
//   fails_when=a wrong path, verb or key is sent, a launch the editor refused is reported as a running session, or an attach is posted without a port;
//   no_claim=that js-debug binds breakpoints of a Turbopack page with this configuration: live check L6
test('a session is started by name, or as an attach to the Debug browser', async () => {
  // Arrange
  const backend = backendFor()

  // Act
  const byName = await backend.start('Listen for Xdebug')
  const attached = await backend.startBrowserDebug(
    { port: 9222, url: 'http://localhost:3000/cart?x=1' },
    '/web',
  )
  const withoutBrowser = await backend
    .startBrowserDebug({ url: 'http://localhost:3000/cart' }, '/web')
    .catch((error: unknown) => error)
  scratch.arrange({ state: 'inactive', launchFails: true })
  const refused = await backend.start('Nope')

  // Assert
  expect(byName).toEqual({ sessionId: 'active', state: 'running' })
  expect(attached).toEqual({
    sessionId: 'active',
    state: 'running',
    config: 'dw debug: Chrome 9222',
    wroteConfig: null,
    ideBrowserProfile: null,
  })
  expect(withoutBrowser).toMatchObject({ code: 'DEBUG_BROWSER' })
  expect(refused).toEqual({
    sessionId: 'active',
    state: 'failed_to_start',
    output: 'Error: configuration not found',
  })
  expect(received().filter(([route]) => route === 'POST /debug/launch')).toEqual([
    ['POST /debug/launch', { configName: 'Listen for Xdebug' }],
    [
      'POST /debug/launch',
      {
        config: {
          type: 'chrome',
          request: 'attach',
          name: 'dw debug: Chrome 9222',
          port: 9222,
          webRoot: '/web',
          urlFilter: 'http://localhost:3000/*',
        },
      },
    ],
    ['POST /debug/launch', { configName: 'Nope' }],
  ])
})

// Value: protects=a launch the bridge took is a started session even when the look at /state after it fails: attach records it (and keeps its breakpoints), and the next wait finds out what it does;
//   fails_when=the failed look is passed on as a refused launch: attach removes the breakpoints and records no session while the debugger may run in the editor;
//   no_claim=why a real bridge would fail /state right after a launch (the CodeRabbit review of #54 found the gap in the code)
test('a launch the bridge took is a started session even when its state cannot be read after it', async () => {
  // Arrange
  scratch.arrange({ state: 'inactive', stateFails: true })
  const backend = backendFor()

  // Act
  const started = await backend.start('Listen for Xdebug')

  // Assert
  expect(started).toEqual({ sessionId: 'active', state: 'running' })
  // The first look is the one before the launch (what the editor debugged already)
  expect(received().map(([route]) => route)).toEqual(['GET /state', 'POST /debug/launch', 'GET /state'])
})

// Value: protects=a launch that gets no answer in time is no verdict: a session that runs in the bridge's /state afterwards is the one it started; only when none runs is it the failure that names the hung request;
//   fails_when=a launch that started the session but never answered (seen with Cursor 3.34.3, issue 51) is reported as failed: attach removes the breakpoints and records nothing while the session runs;
//   no_claim=why a real editor leaves the launch unanswered (issue 51: not found)
test('a launch without an answer is a started session when the bridge then shows one running', async () => {
  // Arrange
  const backend = new BridgeBackend({
    ide: 'cursor',
    project: '/web',
    endpoint: bridge.url,
    callTimeoutMs: 100,
  })
  scratch.arrange({ state: 'inactive', launchHangs: 'started' })

  // Act
  const started = await backend.start('Listen for Xdebug')
  scratch.arrange({ state: 'inactive', launchHangs: 'nothing' })
  const failure: unknown = await backend.start('Listen for Xdebug').catch((error: unknown) => error)

  // Assert
  expect(started).toEqual({ sessionId: 'active', state: 'running' })
  expect(failure).toMatchObject({ code: 'DEBUG_IDE' })
  expect(String(failure)).toContain('took POST /debug/launch and did not answer within 0 s')
  // Each start looks at /state before its launch (what the editor debugged already) and after it
  expect(received().map(([route]) => route)).toEqual([
    'GET /state',
    'POST /debug/launch',
    'GET /state',
    'GET /state',
    'POST /debug/launch',
    'GET /state',
  ])
})

// Value: protects=a session the user debugs in the editor already is never taken for dw's own: when the launch gets no answer and a session ran before it, attach fails and records nothing, so `dw debug end` cannot stop the user's session;
//   fails_when=a session that runs after an unanswered launch is recorded as started whatever ran before the launch;
//   no_claim=that the bridge's /state shows a session the user started by hand (the stand-in's scene says it does)
test('a launch without an answer is no started session when the editor debugged something before it', async () => {
  // Arrange: the editor runs a session of the user's, and the launch hangs without starting anything
  const backend = new BridgeBackend({
    ide: 'cursor',
    project: '/web',
    endpoint: bridge.url,
    callTimeoutMs: 100,
  })
  scratch.arrange({ state: 'running', launchHangs: 'nothing' })

  // Act
  const failure: unknown = await backend.start('Listen for Xdebug').catch((error: unknown) => error)

  // Assert
  expect(failure).toMatchObject({ code: 'DEBUG_IDE' })
  expect(String(failure)).toContain('the editor debugged something before it already')
  expect(received().map(([route]) => route)).toEqual(['GET /state', 'POST /debug/launch', 'GET /state'])
})

// Value: protects=a launch without an answer that left the session paused is a started session, whatever the call stack does: attach records it, so `dw debug end` can stop the program that sits paused;
//   fails_when=the look after the launch also asks for the call stack, and a stack that does not come is read as no session: the launch's timeout is reported and the paused session has no record;
//   no_claim=that a real editor pauses a session whose launch it never answered (issue 51)
test('a launch without an answer is a started session when it sits paused and its call stack does not come', async () => {
  // Arrange: the launch starts the session, leaves it paused and never answers; the call stack hangs
  const backend = new BridgeBackend({
    ide: 'cursor',
    project: '/web',
    endpoint: bridge.url,
    callTimeoutMs: 100,
  })
  scratch.arrange({
    state: 'inactive',
    launchHangs: 'started',
    launchLeaves: 'stopped',
    hangs: ['GET /debug/callstack'],
  })

  // Act
  const started = await backend.start('Listen for Xdebug')

  // Assert
  expect(started).toEqual({ sessionId: 'active', state: 'paused' })
  expect(received().map(([route]) => route)).toEqual(['GET /state', 'POST /debug/launch', 'GET /state'])
})

// Value: protects=an answer whose headers come and whose body never does is no answer: a wait says `running` when its time is over, as for a request that got nothing at all;
//   fails_when=the stalled body is read as a broken answer, and `dw debug wait` fails with DEBUG_IDE while the session may run on;
//   no_claim=that a real bridge stalls after its headers (issue 51)
test('a wait whose answer never ends says running when its time is over', async () => {
  // Arrange
  const backend = new BridgeBackend({
    ide: 'cursor',
    project: '/web',
    endpoint: bridge.url,
    callTimeoutMs: 100,
  })
  scratch.arrange({ state: 'running', stallsBody: ['GET /state'] })

  // Act
  const waited = await backend.waitForPause('active', 150)

  // Assert
  expect(waited).toEqual({ state: 'running' })
})

// Value: protects=breakpoints are set one POST /breakpoint per point and get the id <file>:<line>; they are listed from /breakpoints; removing sends one DELETE /breakpoint per breakpoint, with its file and line;
//   fails_when=a wrong path or verb, or a removal that names another place than the breakpoint's;
//   no_claim=that the real extension answers this way: live check L6
test('breakpoints are set, listed and removed one request per point', async () => {
  // Arrange: the user's own breakpoint is there already
  scratch.arrange({ state: 'running', breakpoints: [{ file: '/web/src/b.ts', line: 2, enabled: true }] })
  const backend = backendFor()

  // Act
  const set = await backend.setBreakpoints([{ filePath: '/web/src/a:1.ts', line: 3 }])
  const listed = await backend.listBreakpoints()
  await backend.removeBreakpoints(set)

  // Assert
  expect(set).toEqual([{ id: '/web/src/a:1.ts:3', position: { filePath: '/web/src/a:1.ts', line: 3 } }])
  expect(listed.map((breakpoint) => breakpoint.id)).toEqual(['/web/src/b.ts:2', '/web/src/a:1.ts:3'])
  expect(received()).toEqual([
    ['POST /breakpoint', { file: '/web/src/a:1.ts', line: 3 }],
    ['GET /breakpoints', {}],
    ['DELETE /breakpoint', { file: '/web/src/a:1.ts', line: 3 }],
  ])
  expect(scratch.scene()['breakpoints']).toEqual([{ file: '/web/src/b.ts', line: 2, enabled: true }])
})

// Value: protects=breakpoints are set all or none even when a request fails midway: what the earlier requests set is taken back before the failure is passed on;
//   fails_when=a failure at the second point leaves the first in the editor with no record of it (dw would later take it for the user's and never remove it);
//   no_claim=that the real bridge answers a failing request with HTTP 500 (the stand-in does)
test('a breakpoint request that fails midway takes back the breakpoints set before it', async () => {
  // Arrange
  scratch.arrange({ state: 'inactive', failsBreakpointAtLine: 9 })
  const backend = backendFor()

  // Act
  const failure: unknown = await backend
    .setBreakpoints([
      { filePath: '/web/a.ts', line: 3 },
      { filePath: '/web/a.ts', line: 9 },
    ])
    .catch((error: unknown) => error)

  // Assert
  expect(failure).toMatchObject({ code: 'DEBUG_IDE' })
  expect(await backend.listBreakpoints()).toEqual([])
  expect(received().filter(([route]) => route.endsWith('/breakpoint'))).toEqual([
    ['POST /breakpoint', { file: '/web/a.ts', line: 3 }],
    ['POST /breakpoint', { file: '/web/a.ts', line: 9 }],
    ['DELETE /breakpoint', { file: '/web/a.ts', line: 3 }],
  ])
})

// Value: protects=when a breakpoint request fails midway and taking back an earlier one fails too, the failure names the breakpoints that stay in the editor (and only those);
//   fails_when=the failed take-back is passed over: the breakpoint stays in the editor, dw has no record of it, and nobody is told to remove it;
//   no_claim=that the real bridge ever fails a DELETE /breakpoint (the stand-in does)
test('a take-back that fails after a breakpoint request failed names the breakpoints that stay', async () => {
  // Arrange
  scratch.arrange({ state: 'inactive', failsBreakpointAtLine: 9, failsRemovalAtLine: 3 })
  const backend = backendFor()

  // Act
  const failure: unknown = await backend
    .setBreakpoints([
      { filePath: '/web/a.ts', line: 3 },
      { filePath: '/web/a.ts', line: 5 },
      { filePath: '/web/a.ts', line: 9 },
    ])
    .catch((error: unknown) => error)

  // Assert
  expect(failure).toMatchObject({
    code: 'DEBUG_IDE',
    left: [{ id: '/web/a.ts:3', position: { filePath: '/web/a.ts', line: 3 } }],
  })
  expect(String(failure)).toContain('could not be taken back, remove them in the editor: /web/a.ts:3')
  expect(String(failure)).not.toContain('/web/a.ts:5')
  expect(scratch.scene()['breakpoints']).toEqual([{ file: '/web/a.ts', line: 3, enabled: true }])
})

// Value: protects=the bridge's states are read in this issue's words: `stopped` is a pause (with the top frame's place), `inactive` an ended session;
//   fails_when=`stopped` is reported as ended (dw would never show a Pause), or the pause comes without its place;
//   no_claim=that the real extension answers this way: live check L6
test('the state `stopped` is read as paused at the top frame, and `inactive` as ended', async () => {
  // Arrange
  scratch.arrange({
    state: 'stopped',
    frames: [
      { id: 7, name: 'onSubmit', source: '/web/src/a.ts', line: 3, column: 5 },
      { id: 8, name: 'callCallback', source: '/web/node_modules/react-dom/index.js', line: 90, column: 1 },
    ],
  })
  const backend = backendFor()

  // Act
  const paused = await backend.status('active')
  scratch.arrange({ state: 'inactive' })
  const ended = await backend.status('active')

  // Assert
  expect(paused).toEqual({ state: 'paused', position: { filePath: '/web/src/a.ts', line: 3 } })
  expect(ended).toEqual({ state: 'stopped' })
})

// Value: protects=waiting asks /state again and again until the session pauses, and returns `running` when it does not in time;
//   fails_when=the wait returns at the first `running`, or never ends once its time is over;
//   no_claim=the 250 ms between two looks (the test's wait returns at once)
test('waiting for a pause asks /state until the session pauses, or until the time is over', async () => {
  // Arrange: the session pauses once /state has been asked three times; the clock moves 100 ms per look
  scratch.arrange({
    state: 'running',
    frames: [{ id: 7, name: 'onSubmit', source: '/web/src/a.ts', line: 3 }],
  })
  let looks = 0
  let clock = 0
  const backend = new BridgeBackend({
    ide: 'cursor',
    project: '/web',
    endpoint: bridge.url,
    now: () => clock,
    sleep: () => {
      looks += 1
      clock += 100
      if (looks === 3) scratch.arrange({ ...scratch.scene(), state: 'stopped' })
      return Promise.resolve()
    },
  })

  // Act
  const ranOut = await backend.waitForPause('active', 200)
  const paused = await backend.waitForPause('active', 60_000)

  // Assert
  expect(ranOut).toEqual({ state: 'running' })
  expect(paused).toEqual({ state: 'paused', position: { filePath: '/web/src/a.ts', line: 3 } })
})

// Value: protects=a wait keeps its budget when the bridge stops answering: each look at /state is given up once the wait's time and a margin of 2 s are over, and the wait says `running`;
//   fails_when=a look outlasts the wait by the bridge's 30 s per request: a 10 s slice of dw debug wait lasts about 40 s, and a stop pressed meanwhile is not read;
//   no_claim=that the real bridge ever stops answering /state (the stand-in does)
test('a wait the bridge does not answer ends once its time and a margin are over, as still running', async () => {
  // Arrange
  scratch.arrange({ state: 'running', hangs: ['GET /state'] })
  const startedAt = Date.now()

  // Act
  const waited = await backendFor().waitForPause('active', 200)

  // Assert
  expect(waited).toEqual({ state: 'running' })
  expect(Date.now() - startedAt).toBeLessThan(4_000)
})

// Value: protects=a pause the bridge confirmed is never reported as `running`: when /state says the session is paused and the call stack then does not come within the wait's time, the wait fails with DEBUG_IDE and names the request that hung;
//   fails_when=the wait says `running` about a session that sits paused: the agent waits again while the program holds its request past its Hold limit;
//   no_claim=that the real bridge ever answers /state and then stops answering /debug/callstack (the stand-in does)
test('a wait on a paused session fails with DEBUG_IDE when the call stack does not come, and never says running', async () => {
  // Arrange
  scratch.arrange({ state: 'stopped', hangs: ['GET /debug/callstack'] })

  // Act
  const outcome: unknown = await backendFor()
    .waitForPause('active', 200)
    .catch((error: unknown) => error)

  // Assert
  expect(outcome).toMatchObject({ code: 'DEBUG_IDE' })
  expect(String(outcome)).toContain('GET /debug/callstack')
})

// Value: protects=the paused frame's values come from /debug/callstack and /debug/variables (its local scope); a value below one is read one /debug/expand per path part; an expression by /debug/evaluate;
//   fails_when=the frame's id is not sent, a nested value is looked up at the top level, or a failed evaluation is shown as a value;
//   no_claim=the scope names of js-debug and the PHP adapter ("local" is matched by the real bridge, not by the stand-in): live check L6
test('the stack and the values of the paused frame are read', async () => {
  // Arrange
  scratch.arrange({
    state: 'stopped',
    frames: [{ id: 7, name: 'onSubmit', source: '/web/src/a.ts', line: 3, column: 5 }],
    variables: {
      local: [
        { name: 'count', value: '3', type: 'number', variablesReference: 0 },
        { name: 'cart', value: '{items: Array(2)}', type: 'Object', variablesReference: 41 },
      ],
    },
    children: { 41: [{ name: 'total', value: '4200', type: 'number', variablesReference: 0 }] },
    evaluations: { 'count + 1': '4' },
  })
  const backend = backendFor()

  // Act
  const frames = await backend.stack('active')
  const values = await backend.frameValues('active', 0)
  const nested = await backend.valueAt('active', 0, ['cart', 'total'])
  const evaluated = await backend.evaluate('active', 0, 'count + 1')
  const failure = await backend.evaluate('active', 0, 'nope').catch((error: unknown) => error)

  // Assert
  expect(frames).toEqual([{ label: 'onSubmit', file: '/web/src/a.ts', line: 3 }])
  expect(values).toEqual([
    { name: 'count', value: '3' },
    { name: 'cart', value: '{items: Array(2)}' },
  ])
  expect(nested).toEqual({ name: 'cart.total', value: '4200' })
  expect(evaluated).toEqual({ name: 'count + 1', value: '4' })
  expect(failure).toMatchObject({ code: 'DEBUG_STATE' })
  expect(received()).toContainEqual(['POST /debug/variables', { frameId: 7, scope: 'local' }])
  expect(received()).toContainEqual(['POST /debug/expand', { variablesReference: 41 }])
  expect(received()).toContainEqual(['POST /debug/evaluate', { expression: 'count + 1', frameId: 7 }])
})

// Value: protects=resume posts /debug/continue and stop posts /debug/stop; a second session with a bridge IDE is refused, naming the one that exists;
//   fails_when=a wrong route is posted, or a second attach is allowed to steer the first session (the bridge tracks one);
//   no_claim=that the real extension answers this way: live check L6
test('resume and stop post their routes, and a second bridge session is refused', async () => {
  // Arrange
  scratch.arrange({ state: 'stopped' })
  const backend = backendFor()

  // Act
  await backend.resume('active')
  await backend.stop('active')

  // Assert
  expect(received()).toEqual([
    ['POST /debug/continue', {}],
    ['POST /debug/stop', {}],
  ])
  expect(scratch.scene()['state']).toBe('inactive')
  expect(() =>
    refuseSecondBridgeSession({ be: { backend: 'jetbrains' }, fe: { backend: 'vscode-bridge' } }),
  ).toThrow('"fe" uses it: dw debug end fe first')
  expect(() => refuseSecondBridgeSession({ be: { backend: 'jetbrains' } })).not.toThrow()
})

// Value: protects=a stop the bridge refuses while its session still runs is a failure; the same answer without a session is what stop was for;
//   fails_when=`success: false` is taken for done: dw debug end drops the record of a session that still sits paused in the editor;
//   no_claim=that the real bridge answers a failed stop this way (it answered `success: false` without a session: seen on 2026-12-10)
test('a stop the bridge refuses fails while the session runs, and passes when there is none', async () => {
  // Arrange
  const backend = backendFor()
  scratch.arrange({ state: 'stopped', stopFails: true })

  // Act
  const refused: unknown = await backend.stop('active').catch((error: unknown) => error)
  scratch.arrange({ state: 'inactive' })
  const withoutSession = await backend.stop('active').then(
    () => 'done',
    () => 'failed',
  )

  // Assert
  expect(refused).toMatchObject({ code: 'DEBUG_IDE' })
  expect(String(refused)).toContain('did not stop the session')
  expect(withoutSession).toBe('done')
})
