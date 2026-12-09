import { afterEach, beforeEach, expect, test } from 'vitest'

import { startStandInIde, type StandIn } from '../../../fixtures/debug/stand-in-ide.mjs'
import { DebugError } from './backend'
import { MCP_AUTH_HELP, McpClient, McpToolError } from './mcp'
import { makeScratch, TOOLS_FILE, type Scratch } from './testing/scratch'

let scratch: Scratch
let ide: StandIn

beforeEach(async () => {
  scratch = makeScratch({ breakpoints: [{ id: 'user-1', file: '/web/a.ts', line: 3, owner: 'user' }] })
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

// Value: protects=opening a session is initialize followed by notifications/initialized, the notification already inside the session, and the server's own name is kept (dw finds the right IDE by it);
//   fails_when=the notification is not sent (a strict server then refuses every call) or goes out without the session id;
//   no_claim=that a real IDE insists on the notification (the stand-in is node:http): live check L1
test('opening a session announces it to the server', async () => {
  // Arrange
  const client = new McpClient({ url: ide.url })

  // Act
  await client.initialize()

  // Assert
  expect(client.server).toBe('PhpStorm MCP Server')
  expect(scratch.requests().map((request) => [request['method'], request['sessionHeader']])).toEqual([
    ['initialize', null],
    ['notifications/initialized', 'stand-in-1'],
  ])
})

// Value: protects=a tool call reaches the IDE in the session it opened: every request after initialize carries the mcp-session-id the server returned;
//   fails_when=the session id header is dropped (the stand-in answers 400, as the real server does);
//   no_claim=that a real IDE rejects a request without the header the same way: live check L1
test('a tool call goes out in the session that initialize opened', async () => {
  // Arrange
  const client = new McpClient({ url: ide.url })
  await client.initialize()

  // Act
  await client.listTools()
  await client.callTool('xdebug_list_breakpoints', {})

  // Assert
  const afterInitialize = scratch.requests().slice(1)
  expect(afterInitialize.map((request) => request['sessionHeader'])).toEqual([
    'stand-in-1',
    'stand-in-1',
    'stand-in-1',
  ])
})

// Value: protects=a tool's result that arrives as one JSON object is read;
//   fails_when=the result is read as empty or as its text;
//   no_claim=which of structuredContent and the text a real IDE sends (the stand-in sends both): live check L1
test("a tool's result that arrives as JSON is read", async () => {
  // Arrange
  const client = new McpClient({ url: ide.url })
  await client.initialize()

  // Act
  const result = await client.callTool('xdebug_list_breakpoints', {})

  // Assert
  expect(result).toEqual({
    breakpoints: [{ id: 'user-1', file: '/web/a.ts', line: 3, owner: 'user' }],
    totalCount: 1,
  })
})

// Value: protects=a tool's result that arrives as a data: line of an event stream is read, also behind a notification the server sends first;
//   fails_when=an event-stream result is read as empty, or the notification is taken for the result;
//   no_claim=a stream the server keeps open after the result (the stand-in closes it)
test("a tool's result that arrives in an event stream is read, behind a notification", async () => {
  // Arrange
  scratch.arrange({ sse: true, breakpoints: [{ id: 'user-1', file: '/web/a.ts', line: 3, owner: 'user' }] })
  const client = new McpClient({ url: ide.url })
  await client.initialize()

  // Act
  const result = await client.callTool('xdebug_list_breakpoints', {})

  // Assert
  expect(result).toEqual({
    breakpoints: [{ id: 'user-1', file: '/web/a.ts', line: 3, owner: 'user' }],
    totalCount: 1,
  })
})

// Value: protects=a server that refuses the connection ends the command with DEBUG_AUTH and the steps to give dw the IDE's own headers;
//   fails_when=a 401 is taken for success or reported as an unreachable IDE;
//   no_claim=whether a real IDE asks a local client for a header at all (unknown U1): live check L1
test('a server that answers 401 is reported as DEBUG_AUTH with the settings to copy', async () => {
  // Arrange
  scratch.arrange({ auth: { header: 'x-test', value: 'h-123' } })
  const client = new McpClient({ url: ide.url })

  // Act
  const failure = await client.initialize().catch((error: unknown) => error)

  // Assert
  expect(failure).toBeInstanceOf(DebugError)
  expect(failure).toMatchObject({ code: 'DEBUG_AUTH', message: MCP_AUTH_HELP })
})

// Value: protects=a tool that ran and reported an error of its own is no result: the caller gets the tool's name and its text;
//   fails_when=a tool error is returned as a value (a failed evaluation would be shown as the value);
//   no_claim=the wording of a real IDE's tool errors
test('a tool that reports an error of its own is no result', async () => {
  // Arrange
  const client = new McpClient({ url: ide.url })
  await client.initialize()

  // Act
  const failure = await client
    .callTool('xdebug_evaluate_expression', { sessionId: 'sess-1', expression: 'nope' })
    .catch((error: unknown) => error)

  // Assert
  expect(failure).toBeInstanceOf(McpToolError)
  expect(failure).toMatchObject({ tool: 'xdebug_evaluate_expression', text: 'Cannot evaluate nope' })
})
