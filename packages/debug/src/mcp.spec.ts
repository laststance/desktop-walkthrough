import http from 'node:http'
import type { AddressInfo } from 'node:net'

import { afterEach, beforeEach, expect, test } from 'vitest'

import { startStandInIde, type StandIn } from '../../../fixtures/debug/stand-in-ide.mjs'
import { DebugError } from './backend'
import { MCP_AUTH_HELP, McpClient, McpNoAnswerError, McpToolError } from './mcp'
import { makeScratch, TOOLS_FILE, type Scratch } from './testing/standInFiles'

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

// Value: protects=opening a session is initialize followed by notifications/initialized, the notification already inside the session;
//   fails_when=the notification is not sent (a strict server then refuses every call) or goes out without the session id;
//   no_claim=that a real IDE insists on the notification (the stand-in is node:http): live check L1
test('opening a session announces it to the server', async () => {
  // Arrange
  const client = new McpClient({ url: ide.url })

  // Act
  await client.initialize()

  // Assert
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

/** A server that starts an event stream for every request and then does `afterHeaders` with it. */
async function startStreamServer(
  afterHeaders: (response: http.ServerResponse) => void,
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer((request, response) => {
    request.resume()
    response.writeHead(200, { 'content-type': 'text/event-stream', 'mcp-session-id': 's-1' })
    response.flushHeaders()
    afterHeaders(response)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${port}/stream`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  }
}

// Value: protects=an answer that stops after its headers still ends the command with a DEBUG_IDE that says what happened: no answer within the time (the kind a caller may look past: the IDE asks its user first), or the IDE let go of the connection;
//   fails_when=the read of an event stream fails outside the translation: the command prints "The operation was aborted due to timeout" or "terminated" with no DEBUG_ code, and a start that waits at the IDE's dialog is never looked at again;
//   no_claim=that PhpStorm answers a waiting tool call as an event stream (it was seen to answer both ways)
test('an event stream that never brings the answer, or breaks off, is a DEBUG_IDE that says which', async () => {
  // Arrange
  const silent = await startStreamServer(() => undefined)
  const broken = await startStreamServer((response) => response.destroy())

  // Act
  const noAnswer: unknown = await new McpClient({ url: silent.url, callTimeoutMs: 50 })
    .initialize()
    .catch((error: unknown) => error)
  const brokenOff: unknown = await new McpClient({ url: broken.url, callTimeoutMs: 2000 })
    .initialize()
    .catch((error: unknown) => error)
  await silent.close()
  await broken.close()

  // Assert
  expect(noAnswer).toBeInstanceOf(McpNoAnswerError)
  expect(noAnswer).toMatchObject({ code: 'DEBUG_IDE' })
  expect(String(noAnswer)).toContain('gave no answer within 0 s')
  expect(brokenOff).not.toBeInstanceOf(McpNoAnswerError)
  expect(brokenOff).toMatchObject({ code: 'DEBUG_IDE' })
  expect(String(brokenOff)).toContain('closed the connection before it answered')
})

// Value: protects=a JSON answer that breaks off after its headers is a broken connection (DEBUG_IDE that says so), not an answer that never came;
//   fails_when=it is read as "no answer": a start then waits on the IDE's dialog and ends with the advice to press Deny or Allow there, while the IDE let go of the connection;
//   no_claim=that PhpStorm ever breaks off a JSON answer (the CodeRabbit review of #54 found the gap in the code)
test('a JSON answer that breaks off after its headers is a broken connection, not a missing answer', async () => {
  // Arrange: a server that sends the headers of a JSON answer and half its body, then lets go
  const server = http.createServer((request, response) => {
    request.resume()
    response.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 's-1' })
    response.write('{"jsonrpc":"2.0","id":1,"res')
    setTimeout(() => response.destroy(), 20)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo

  // Act
  const failure: unknown = await new McpClient({
    url: `http://127.0.0.1:${port}/stream`,
    callTimeoutMs: 2000,
  })
    .initialize()
    .catch((error: unknown) => error)
  await new Promise<void>((resolve) => {
    server.closeAllConnections()
    server.close(() => resolve())
  })

  // Assert
  expect(failure).not.toBeInstanceOf(McpNoAnswerError)
  expect(failure).toMatchObject({ code: 'DEBUG_IDE' })
  expect(String(failure)).toContain('closed the connection before it answered')
})

// Value: protects=a request to the IDE follows no redirect: the headers of the private headers file are for that one address;
//   fails_when=a redirect is followed and the headers travel on to the address it names;
//   no_claim=that an IDE ever redirects (none was seen to)
test('a redirect is not followed, and the headers go nowhere else', async () => {
  // Arrange: a server that redirects to a second one, which records what reaches it
  const reached: string[] = []
  const second = http.createServer((request, response) => {
    reached.push(String(request.headers['x-test']))
    response.end('{}')
  })
  await new Promise<void>((resolve) => second.listen(0, '127.0.0.1', resolve))
  const secondPort = (second.address() as AddressInfo).port
  const first = http.createServer((request, response) => {
    request.resume()
    response.writeHead(307, { location: `http://127.0.0.1:${secondPort}/stream` }).end()
  })
  await new Promise<void>((resolve) => first.listen(0, '127.0.0.1', resolve))
  const firstPort = (first.address() as AddressInfo).port

  // Act
  const failure: unknown = await new McpClient({
    url: `http://127.0.0.1:${firstPort}/stream`,
    headers: { 'X-Test': 'h-123' },
  })
    .initialize()
    .catch((error: unknown) => error)
  await new Promise<void>((resolve) => first.close(() => resolve()))
  await new Promise<void>((resolve) => second.close(() => resolve()))

  // Assert
  expect(failure).toMatchObject({ code: 'DEBUG_IDE' })
  expect(String(failure)).not.toContain('h-123')
  expect(reached).toEqual([])
})

// Value: protects=a server whose list of tools never ends (the same next page again) ends the command with DEBUG_IDE;
//   fails_when=dw doctor and every command that connects ask for the next page for ever;
//   no_claim=that an IDE's server ever does this (a proxy in front of it could)
test('a list of tools that never ends is given up on', async () => {
  // Arrange
  scratch.arrange({ endlessTools: true })
  const client = new McpClient({ url: ide.url })
  await client.initialize()

  // Act
  const failure: unknown = await client.listTools().catch((error: unknown) => error)

  // Assert
  expect(failure).toMatchObject({ code: 'DEBUG_IDE' })
  expect(String(failure)).toContain('does not end its list of tools')
  expect(scratch.requests().filter((request) => request['method'] === 'tools/list')).toHaveLength(2)
})

// Value: protects=a command ends its MCP session when it is done (one DELETE with the session's id), and a server that is gone by then changes nothing;
//   fails_when=every dw debug command leaves a session in the IDE's MCP server until it expires, or the closing request fails a command that had succeeded;
//   no_claim=other servers' answer to DELETE (PhpStorm 2026.3.1 answered 200 and forgot the session; the stand-in does the same)
test('closing ends the session at the server once, and never fails', async () => {
  // Arrange
  const client = new McpClient({ url: ide.url })
  await client.initialize()
  const gone = new McpClient({ url: ide.url })
  await gone.initialize()

  // Act
  await client.close()
  await client.close()
  await ide.close()
  const closedAfterTheServerWent = await gone.close().then(
    () => 'resolved',
    () => 'rejected',
  )

  // Assert
  expect(
    scratch
      .requests()
      .filter((request) => request['method'] === 'DELETE')
      .map((request) => request['sessionHeader']),
  ).toEqual(['stand-in-1'])
  expect(closedAfterTheServerWent).toBe('resolved')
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

// Value: protects=in an event stream, a request of the server's own that carries the same id as the client's call is passed over: the call's result is the answer that follows;
//   fails_when=the first message with that id is taken for the answer: the call returns nothing and the real answer is lost;
//   no_claim=that an IDE's server sends requests to dw (none was seen to)
test("a server's own request with the call's id is not taken for the answer", async () => {
  // Arrange: every call is answered by a stream that first asks something under the call's id, then answers it
  const server = http.createServer((request, response) => {
    let body = ''
    request.on('data', (chunk: Buffer) => {
      body += chunk.toString()
    })
    request.on('end', () => {
      const asked = JSON.parse(body) as { id?: number; method: string }
      response.writeHead(200, { 'content-type': 'text/event-stream', 'mcp-session-id': 's-1' })
      if (asked.id === undefined) {
        response.end()
        return
      }
      const result =
        asked.method === 'tools/call'
          ? { content: [{ type: 'text', text: '{"state":"paused"}' }] }
          : { protocolVersion: '2025-03-26', capabilities: {}, serverInfo: { name: 'raw', version: '1' } }
      response.write(`data: ${JSON.stringify({ jsonrpc: '2.0', id: asked.id, method: 'roots/list' })}\n\n`)
      response.end(`data: ${JSON.stringify({ jsonrpc: '2.0', id: asked.id, result })}\n\n`)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  const client = new McpClient({ url: `http://127.0.0.1:${port}/stream` })
  await client.initialize()

  // Act
  const result = await client.callTool('xdebug_get_debugger_status', {})
  await new Promise<void>((resolve) => {
    server.closeAllConnections()
    server.close(() => resolve())
  })

  // Assert
  expect(result).toEqual({ state: 'paused' })
})

// Value: protects=a JSON answer is taken for the answer to a request only when it carries that request's id, as in an event stream;
//   fails_when=an answer meant for another request (here: initialize's, sent again) is read as the list of tools: the command goes on with a wrong result, without a word;
//   no_claim=that an IDE ever answers with another request's id (the CodeRabbit review of #54 found the gap in the code)
test("a JSON answer with another request's id is not taken for the answer", async () => {
  // Arrange: a server that answers every request as it answered the first one, id 1 and all
  const server = http.createServer((request, response) => {
    request.resume()
    const initialized = {
      protocolVersion: '2025-06-18',
      capabilities: {},
      serverInfo: { name: 'raw', version: '1' },
    }
    response.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 's-1' })
    response.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: initialized }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  const client = new McpClient({ url: `http://127.0.0.1:${port}/stream` })
  await client.initialize()

  // Act
  const listed: unknown = await client.listTools().catch((error: unknown) => error)
  await new Promise<void>((resolve) => {
    server.closeAllConnections()
    server.close(() => resolve())
  })

  // Assert
  expect(listed).toMatchObject({ code: 'DEBUG_IDE' })
  expect(String(listed)).toContain('gave no answer to tools/list')
})
