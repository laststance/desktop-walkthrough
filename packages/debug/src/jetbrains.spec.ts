import fs from 'node:fs'
import path from 'node:path'

import { afterEach, beforeEach, expect, test } from 'vitest'

import { startStandInIde, type StandIn } from '../../../fixtures/debug/stand-in-ide.mjs'
import { DebugError } from './backend'
import { JetBrainsBackend, parseValueTree } from './jetbrains'
import { makeScratch, TOOLS_FILE, type Scratch } from './testing/scratch'
import { isRecord } from './utils/isRecord'
import { readRecords } from './utils/readRecords'

let scratch: Scratch
let ide: StandIn
let project: string

/** A backend for the scratch project, talking to the stand-in IDE; its waits between two looks return at once. */
function backendFor(endpoint: string = ide.url): JetBrainsBackend {
  return new JetBrainsBackend({ ide: 'phpstorm', project, endpoint, sleep: () => Promise.resolve() })
}

/** The arguments the stand-in received for each call of `tool`, in order. */
function callsOf(tool: string): unknown[] {
  return scratch
    .requests()
    .filter((request) => request['tool'] === tool)
    .map((request) => request['arguments'])
}

beforeEach(async () => {
  scratch = makeScratch({ runConfigurations: ['X'] })
  project = path.join(scratch.dir, 'web')
  fs.mkdirSync(project)
  ide = await startStandInIde({
    sceneFile: scratch.sceneFile,
    requestsFile: scratch.requestsFile,
    toolsFile: TOOLS_FILE,
  })
})

afterEach(async () => {
  await ide.close()
  scratch.remove()
})

// Value: protects=connect passes on an IDE that lists every tool dw debug calls, with every property it sends;
//   fails_when=a complete toolset is refused;
//   no_claim=that the hand-written tools/list (fixtures/debug/tools-list.json) is what PhpStorm lists: live check L1
test('connecting to an IDE with the Debugger MCP Toolset succeeds', async () => {
  // Arrange
  const backend = backendFor()

  // Act
  const connected = await backend.connect()

  // Assert
  expect(connected.ide).toBe('phpstorm')
  expect(connected.tools).toHaveLength(18)
})

// Value: protects=an IDE without a tool dw debug needs is refused at connect, by the tool's name (WebStorm has no Debugger MCP Toolset);
//   fails_when=a server without a needed tool passes connect and fails later, in the middle of a Walkthrough;
//   no_claim=none beyond protects
test('connecting to an IDE without xdebug_set_breakpoints fails with DEBUG_IDE and names the tool', async () => {
  // Arrange
  scratch.arrange({ withoutTools: ['xdebug_set_breakpoints'] })
  const backend = backendFor()

  // Act
  const failure = await backend.connect().catch((error: unknown) => error)

  // Assert
  expect(failure).toBeInstanceOf(DebugError)
  expect(failure).toMatchObject({ code: 'DEBUG_IDE' })
  expect(String(failure)).toContain('has no tool xdebug_set_breakpoints')
})

// Value: protects=a toolset whose tool no longer takes a property dw debug sends is refused at connect, naming the tool and the property;
//   fails_when=a wrong property name would be sent to a newer toolset and silently ignored;
//   no_claim=a property that changed its meaning but kept its name
test('connecting to an IDE whose tool lacks a property dw sends fails with DEBUG_IDE and names both', async () => {
  // Arrange: the same toolset, its xdebug_get_frame_values without frameIndex
  const listed: unknown = JSON.parse(fs.readFileSync(TOOLS_FILE, 'utf8'))
  const tools = isRecord(listed) ? readRecords(listed, 'tools') : []
  for (const tool of tools) {
    const schema = tool['inputSchema']
    const properties = isRecord(schema) ? schema['properties'] : undefined
    if (tool['name'] === 'xdebug_get_frame_values' && isRecord(properties)) delete properties['frameIndex']
  }
  const olderToolsFile = path.join(scratch.dir, 'tools-list.json')
  fs.writeFileSync(olderToolsFile, JSON.stringify({ tools }))
  const older = await startStandInIde({
    sceneFile: scratch.sceneFile,
    requestsFile: scratch.requestsFile,
    toolsFile: olderToolsFile,
  })

  // Act
  const failure = await backendFor(older.url)
    .connect()
    .catch((error: unknown) => error)
  await older.close()

  // Assert
  expect(failure).toMatchObject({ code: 'DEBUG_IDE' })
  expect(String(failure)).toContain('lists no property "frameIndex" for its tool xdebug_get_frame_values')
})

// Value: protects=start calls xdebug_start_debugger_session with the configuration's name and the project's path, and reads the session's id and state;
//   fails_when=a wrong tool or property name is sent, or projectPath is left out (the IDE would pick whatever project is in front);
//   no_claim=that PhpStorm starts a "PHP Remote Debug" configuration this way (unknown U3): live check L5
test('starting a run configuration names it and the project, and returns the session', async () => {
  // Arrange
  const backend = backendFor()
  await backend.connect()

  // Act
  const started = await backend.start('X')

  // Assert
  expect(started).toEqual({ sessionId: 'sess-1', state: 'running', output: '' })
  expect(callsOf('xdebug_start_debugger_session')).toEqual([
    { configurationName: 'X', timeout: 60000, projectPath: project },
  ])
})

// Value: protects=a run configuration the IDE does not have ends the command with DEBUG_CONFIG;
//   fails_when=the IDE's refusal is reported as an unreachable IDE (DEBUG_IDE) or taken for a started session;
//   no_claim=the wording of PhpStorm's own refusal
test('starting a run configuration the IDE does not have fails with DEBUG_CONFIG', async () => {
  // Arrange
  const backend = backendFor()
  await backend.connect()

  // Act
  const failure = await backend.start('Nope').catch((error: unknown) => error)

  // Assert
  expect(failure).toMatchObject({ code: 'DEBUG_CONFIG' })
  expect(String(failure)).toContain("Run configuration 'Nope' not found")
})

// Value: protects=attaching to the Debug browser writes the run configuration as a project file through the IDE's own create_new_file when the IDE lists none, then starts it by name;
//   fails_when=the file is written past the IDE (PhpStorm 2026.3.1 did not list such a file within 10 s), names another port, or the session is started under another name;
//   no_claim=how long a real IDE takes to list the file it wrote (2 s were seen on 2026-12-09): live check L2
test('attaching to the Debug browser writes the run configuration through the IDE and starts it', async () => {
  // Arrange
  const backend = backendFor()
  await backend.connect()

  // Act
  const attached = await backend.startChromeAttach({ port: 9222, url: 'http://localhost:3000/' }, project)

  // Assert
  const written = path.join(project, '.idea', 'runConfigurations', 'dw_debug_chrome_9222.xml')
  expect(attached).toMatchObject({ config: 'dw debug: Chrome 9222', wroteConfig: written, state: 'running' })
  expect(callsOf('create_new_file')).toEqual([
    {
      pathInProject: '.idea/runConfigurations/dw_debug_chrome_9222.xml',
      text: fs.readFileSync(written, 'utf8'),
      overwrite: true,
      projectPath: project,
    },
  ])
  expect(fs.readFileSync(written, 'utf8')).toContain('type="ChromiumRemoteDebugType"')
  expect(fs.readFileSync(written, 'utf8')).toContain('port="9222"')
  expect(callsOf('xdebug_start_debugger_session')).toEqual([
    { configurationName: 'dw debug: Chrome 9222', timeout: 60000, projectPath: project },
  ])
})

// Value: protects=an IDE that cannot write a file for dw (no create_new_file) is refused before anything is written, by the tool's name;
//   fails_when=the attach goes on and waits for a configuration nobody wrote;
//   no_claim=none beyond protects
test('attaching to the Debug browser on an IDE without create_new_file fails with DEBUG_IDE and names the tool', async () => {
  // Arrange
  scratch.arrange({ withoutTools: ['create_new_file'] })
  const backend = backendFor()
  await backend.connect()

  // Act
  const failure = await backend
    .startChromeAttach({ port: 9222, url: 'http://localhost:3000/' }, project)
    .catch((error: unknown) => error)

  // Assert
  expect(failure).toMatchObject({ code: 'DEBUG_IDE' })
  expect(String(failure)).toContain('has no tool create_new_file')
  expect(fs.existsSync(path.join(project, '.idea'))).toBe(false)
})

// Value: protects=when the IDE never lists the configuration dw wrote, the attach ends with DEBUG_CONFIG and the steps to create it by hand, and the file is gone again;
//   fails_when=a session is started under a name the IDE does not know, or the file is left in the project;
//   no_claim=how long PhpStorm really takes to pick up a new project file: live check L2
test('attaching to the Debug browser fails with DEBUG_CONFIG when the IDE never lists the written configuration', async () => {
  // Arrange
  scratch.arrange({ readsProjectFiles: false })
  const backend = backendFor()
  await backend.connect()

  // Act
  const failure = await backend
    .startChromeAttach({ port: 9222, url: 'http://localhost:3000/' }, project)
    .catch((error: unknown) => error)

  // Assert
  expect(failure).toMatchObject({ code: 'DEBUG_CONFIG' })
  expect(String(failure)).toContain('Run | Edit Configurations | + | Attach to Node.js/Chrome, port 9222')
  expect(fs.existsSync(path.join(project, '.idea', 'runConfigurations', 'dw_debug_chrome_9222.xml'))).toBe(
    false,
  )
  expect(callsOf('xdebug_start_debugger_session')).toEqual([])
})

// Value: protects=a start the IDE answers with nothing (its "Confirm Command Execution" dialog was answered late) still finds the session it started, by the configuration's name;
//   fails_when=an empty answer is taken for a failed start although the session runs (the user allowed it and dw says it failed);
//   no_claim=how PhpStorm really answers after a late Allow (an empty body was seen once, on 2026-12-09)
test('a start that is answered with nothing still returns the session the IDE started', async () => {
  // Arrange
  scratch.arrange({ runConfigurations: ['X'], start: { state: 'running', silent: true } })
  const backend = backendFor()
  await backend.connect()

  // Act
  const started = await backend.start('X')

  // Assert
  expect(started).toEqual({ sessionId: 'sess-1', state: 'running' })
})

// Value: protects=a start nobody allowed in the IDE ends with DEBUG_CONFIG and names the dialog and the brave mode switch;
//   fails_when=the command reports an unreachable IDE, or a session that does not exist;
//   no_claim=the dialog's wording in other IDE versions
test('a start that is answered with nothing and started no session fails with DEBUG_CONFIG and names the dialog', async () => {
  // Arrange
  scratch.arrange({ runConfigurations: ['X'], startsNothing: true })
  const backend = backendFor()
  await backend.connect()

  // Act
  const failure = await backend.start('X').catch((error: unknown) => error)

  // Assert
  expect(failure).toMatchObject({ code: 'DEBUG_CONFIG' })
  expect(String(failure)).toContain('"Confirm Command Execution"')
  expect(String(failure)).toContain('brave mode')
})

// Value: protects=setting breakpoints returns the IDE's id for each point; listing reads every breakpoint with a plain path; removing sends exactly the ids given;
//   fails_when=an id is lost, a file:// URL of the IDE is kept as it is (dw would not recognise the user's breakpoint), or a removal names anything but the ids;
//   no_claim=the ids PhpStorm gives (the stand-in's are bp-1, bp-2)
test('breakpoints are set with their ids, listed with plain paths, and removed by id', async () => {
  // Arrange: the user's own breakpoint, reported by the IDE as a URL
  const source = path.join(project, 'a b.ts')
  scratch.arrange({
    breakpoints: [{ id: 'user-1', file: `file://${encodeURI(source)}`, line: 3, owner: 'user' }],
  })
  const backend = backendFor()
  await backend.connect()

  // Act
  const set = await backend.setBreakpoints([
    { filePath: source, line: 5 },
    { filePath: source, line: 8 },
  ])
  const listed = await backend.listBreakpoints()
  await backend.removeBreakpoints(['bp-1', 'bp-2'])

  // Assert
  expect(set).toEqual([
    { id: 'bp-1', position: { filePath: source, line: 5 } },
    { id: 'bp-2', position: { filePath: source, line: 8 } },
  ])
  expect(
    listed.map((breakpoint) => [breakpoint.id, breakpoint.position.filePath, breakpoint.position.line]),
  ).toEqual([
    ['user-1', source, 3],
    ['bp-1', source, 5],
    ['bp-2', source, 8],
  ])
  expect(callsOf('xdebug_remove_breakpoints')).toEqual([
    { breakpoints: [{ breakpointId: 'bp-1' }, { breakpointId: 'bp-2' }], projectPath: project },
  ])
  expect(scratch.scene()['breakpoints']).toEqual([
    { id: 'user-1', file: `file://${encodeURI(source)}`, line: 3, owner: 'user' },
  ])
})

// Value: protects=a point the IDE set no breakpoint on is missing from the result, so the command can see it and take the others back;
//   fails_when=a refused point is reported as set;
//   no_claim=which lines PhpStorm refuses
test('a point the IDE refuses is left out of the breakpoints that were set', async () => {
  // Arrange
  scratch.arrange({ refuseBreakpointsAt: [7] })
  const backend = backendFor()
  await backend.connect()

  // Act
  const set = await backend.setBreakpoints([
    { filePath: '/web/a.ts', line: 7 },
    { filePath: '/web/a.ts', line: 9 },
  ])

  // Assert
  expect(set).toEqual([{ id: 'bp-1', position: { filePath: '/web/a.ts', line: 9 } }])
})

// Value: protects=status reads a session's state and where it is paused; a session the IDE no longer knows has ended;
//   fails_when=the position is dropped, a relative path of the IDE is not put under the project, or an unknown session is an error;
//   no_claim=whether PhpStorm's paths for a Turbopack page are source files or built chunks (unknown U2): live check L2
test('status says where a session is paused, and that an unknown session has ended', async () => {
  // Arrange: the IDE names the file relative to the project
  scratch.arrange({
    sessions: { 'sess-1': { state: 'paused', position: { filePath: 'src/a.ts', line: 3, column: 5 } } },
  })
  const backend = backendFor()
  await backend.connect()

  // Act
  const paused = await backend.status('sess-1')
  const gone = await backend.status('sess-9')

  // Assert
  expect(paused).toEqual({
    state: 'paused',
    position: { filePath: path.join(project, 'src/a.ts'), line: 3, column: 5 },
  })
  expect(gone).toEqual({ state: 'stopped' })
  expect(callsOf('xdebug_get_debugger_status')).toEqual([
    { sessionId: 'sess-1', projectPath: project },
    { sessionId: 'sess-9', projectPath: project },
  ])
})

// Value: protects=waiting returns the pause with its place once the session pauses, and `running` when it does not in time, however the IDE words a wait that ran out;
//   fails_when=a wait that ran out is taken for a pause or an error ends the command; WAIT_FOR_PAUSE or its timeout is not sent;
//   no_claim=how PhpStorm really answers a WAIT_FOR_PAUSE that runs out (both ways are read)
test('waiting for a pause returns the pause, and `running` when the wait runs out', async () => {
  // Arrange
  scratch.arrange({ sessions: { 'sess-1': { state: 'running', position: null } } })
  const backend = backendFor()
  await backend.connect()

  // Act: the wait runs out as a result, then as a tool error, then the session pauses
  const ranOut = await backend.waitForPause('sess-1', 100)
  scratch.arrange({ waitTimeoutIsError: true, sessions: { 'sess-1': { state: 'running', position: null } } })
  const ranOutAsError = await backend.waitForPause('sess-1', 100)
  scratch.arrange({
    sessions: { 'sess-1': { state: 'paused', position: { filePath: '/web/a.ts', line: 3 } } },
  })
  const paused = await backend.waitForPause('sess-1', 100)

  // Assert
  expect(ranOut).toEqual({ state: 'running' })
  expect(ranOutAsError).toEqual({ state: 'running' })
  expect(paused).toEqual({ state: 'paused', position: { filePath: '/web/a.ts', line: 3 } })
  expect(callsOf('xdebug_control_session')[0]).toEqual({
    sessionId: 'sess-1',
    action: 'WAIT_FOR_PAUSE',
    timeout: 100,
    projectPath: project,
  })
})

// Value: protects=the stack and the values of the paused frame are read from the toolset's answers: frames with plain paths, values from its text tree, a nested value and an expression by their own tools;
//   fails_when=a frame's file stays a URL, a child of a value is listed as a frame value, or frameIndex, path or expression is sent under another name;
//   no_claim=that the tree PhpStorm prints looks like the one read from its jar (├─, +, ` {type}`): live check L3
test('the stack and the values of the paused frame are read', async () => {
  // Arrange
  scratch.arrange({
    sessions: { 'sess-1': { state: 'paused', position: { filePath: '/web/a.ts', line: 3 } } },
    frames: [
      { presentation: 'onSubmit (a.ts:3)', index: 0, file: 'file:///web/a.ts', line: 3, isCurrent: true },
      { presentation: 'callCallback', index: 1, file: null, line: null, isCurrent: false },
    ],
    frameValues:
      '├─ count = 3 {number}\n├─ +cart = {items: Array(2), total: 4200}\n│  └─ total = 4200\n└─ coupon = "WELCOME10"',
    values: { 'cart.total': 'total = 4200 {number}' },
    evaluations: { 'count + 1': '4' },
  })
  const backend = backendFor()
  await backend.connect()

  // Act
  const frames = await backend.stack('sess-1')
  const values = await backend.frameValues('sess-1', 0)
  const nested = await backend.valueAt('sess-1', 0, ['cart', 'total'])
  const evaluated = await backend.evaluate('sess-1', 0, 'count + 1')

  // Assert
  expect(frames).toEqual([
    { index: 0, label: 'onSubmit (a.ts:3)', file: '/web/a.ts', line: 3 },
    { index: 1, label: 'callCallback' },
  ])
  expect(values).toEqual([
    { name: 'count', value: '3', type: 'number', hasChildren: false },
    { name: 'cart', value: '{items: Array(2), total: 4200}', hasChildren: true },
    { name: 'coupon', value: '"WELCOME10"', hasChildren: false },
  ])
  expect(nested).toEqual({ name: 'cart.total', value: '4200', type: 'number', hasChildren: false })
  expect(evaluated).toEqual({ name: 'count + 1', value: '4', hasChildren: false })
  expect(callsOf('xdebug_get_frame_values')).toEqual([
    { sessionId: 'sess-1', frameIndex: 0, projectPath: project },
  ])
  expect(callsOf('xdebug_get_value_by_path')).toEqual([
    { sessionId: 'sess-1', frameIndex: 0, path: ['cart', 'total'], projectPath: project },
  ])
  expect(callsOf('xdebug_evaluate_expression')).toEqual([
    { sessionId: 'sess-1', frameIndex: 0, expression: 'count + 1', projectPath: project },
  ])
})

// Value: protects=resume lets the session run on without waiting for its next pause (RESUME, timeout 0); stop ends it (STOP), and a session that has ended already is no failure;
//   fails_when=RESUME is sent with a waiting timeout (the command would hang until the next breakpoint), or ending an ended session fails;
//   no_claim=that PhpStorm's RESUME with timeout 0 returns at once: live check L4
test('resume sends RESUME with timeout 0, and stop sends STOP', async () => {
  // Arrange
  scratch.arrange({
    sessions: { 'sess-1': { state: 'paused', position: { filePath: '/web/a.ts', line: 3 } } },
  })
  const backend = backendFor()
  await backend.connect()

  // Act
  await backend.resume('sess-1')
  await backend.stop('sess-1')
  await backend.stop('sess-9')

  // Assert
  expect(callsOf('xdebug_control_session')).toEqual([
    { sessionId: 'sess-1', action: 'RESUME', timeout: 0, projectPath: project },
    { sessionId: 'sess-1', action: 'STOP', timeout: 5000, projectPath: project },
    { sessionId: 'sess-9', action: 'STOP', timeout: 5000, projectPath: project },
  ])
  expect(scratch.scene()['sessions']).toEqual({ 'sess-1': { state: 'stopped', position: null } })
})

// Value: protects=the value tree's top level is read whatever a value's text holds: an object's own braces are no type, a value that is only its type keeps it, a text over two lines stays one value;
//   fails_when=`{items: 2}` is cut off as a type, `$cart =  {array}` (no text before its type) is shown empty, or a line break in a text starts a new value;
//   no_claim=that PhpStorm prints these shapes: live check L3
test('the value tree is read when a value holds braces, only a type, or a line break', () => {
  // Arrange
  const tree = [
    '├─ $cart =  {array}',
    '├─ options = {items: 2}',
    '├─ note = "first',
    'second"',
    '└─ +$user = {App\\Models\\User}',
  ].join('\n')

  // Act
  const values = parseValueTree(tree)

  // Assert
  expect(values).toEqual([
    { name: '$cart', value: '{array}', type: 'array', hasChildren: false },
    { name: 'options', value: '{items: 2}', hasChildren: false },
    { name: 'note', value: '"first second"', hasChildren: false },
    { name: '$user', value: '{App\\Models\\User}', type: 'App\\Models\\User', hasChildren: true },
  ])
})
