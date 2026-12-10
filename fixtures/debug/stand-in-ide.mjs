#!/usr/bin/env node
/**
 * Stand-in IDE: a local HTTP server that answers like the built-in MCP server of PhpStorm with its
 * Debugger MCP Toolset (Streamable HTTP, the 16 `xdebug_*` tools, `get_run_configurations`,
 * `create_new_file` and `invoke_ide_action`).
 *
 * Why it exists: `scripts/dw-check` and the unit tests of `packages/debug` run `dw debug` against it,
 * so no IDE has to run. What it stands in for and what it does not is said in each test's card.
 *
 * It is driven by one JSON file, the scene, read again for every request and written back when a
 * tool changes something (a session starts, resumes or stops; a breakpoint is set or removed):
 *
 *   auth                 { header, value }: answer 401 unless a request carries that header
 *   sse                  true: answer requests as an event stream, a notification before each result
 *   withoutTools         tool names left out of tools/list
 *   runConfigurations    names get_run_configurations lists
 *   readsProjectFiles    false: a file written with create_new_file never becomes a listed configuration
 *   projectConfigurations  names it lists from <projectPath>/.idea/runConfigurations: a file it wrote
 *                        itself (create_new_file) is listed at once; one that changed on disk only after
 *                        invoke_ide_action Synchronize, as in the real IDE
 *   start                { state, output, silent }: what xdebug_start_debugger_session answers (default
 *                        running); silent: the session starts, but the call is answered with an empty body
 *                        (as the IDE does when its "Confirm Command Execution" dialog is answered late)
 *   startReturnsRunning  true: xdebug_start_debugger_session answers with the session of that configuration
 *                        that runs already, and starts none
 *   endlessTools         true: tools/list always names a next page
 *   startsNothing        true: xdebug_start_debugger_session is answered with an empty body and no session
 *                        starts (nobody answered the dialog)
 *   holdTools            { <tool name>: milliseconds }: a call of that tool is answered that much later (an IDE
 *                        that waits at its dialog, or hangs); one whose client gave up meanwhile is not carried out
 *   sessions             { <sessionId>: { state, position: { filePath, line }, config } }
 *   breakpoints          [{ id, file, line, owner }]: a removal names an id and an owner, and removes
 *                        only a breakpoint of that owner; an item with an owner alone removes all of them
 *   refuseBreakpointsAt  lines the IDE sets no breakpoint on
 *   failsSetBreakpointsAt  a line: an xdebug_set_breakpoints call that holds it is a tool error and sets nothing
 *   refusesRemovals      true: xdebug_remove_breakpoints removes nothing and answers success false per item
 *   frames               the paused session's stack (presentation, index, file, line, isCurrent)
 *   frameValues          the text xdebug_get_frame_values answers
 *   values               { "<path joined by .>": text } for xdebug_get_value_by_path
 *   evaluations          { "<expression>": text } for xdebug_evaluate_expression
 *   serverName           the name it gives itself at initialize (default "PhpStorm MCP Server")
 *   waitTimeoutIsError   true: a WAIT_FOR_PAUSE that runs out is a tool error, not a `running` result
 *   failsStatusOf        a session id: an xdebug_get_debugger_status call that names it is a tool error although the
 *                        session is there (an IDE that is busy for a moment); the call without an id lists it
 *   hangs                JSON-RPC methods and tool names it takes and never answers (an IDE that stops answering)
 *
 * Every JSON-RPC message it receives is one line of the requests file:
 *   { method, tool, arguments, sessionHeader, headers }
 * A DELETE (the client ends its MCP session) is a line with method "DELETE" and no tool, and is answered
 * 200 with no body, as PhpStorm 2026.3.1 does.
 *
 * Usage: node stand-in-ide.mjs --scene <scene.json> --requests <requests.jsonl> --tools <tools-list.json> --port-file <file>
 *        (the port it listens on is written to <file>; it runs until it is killed)
 */
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const WAIT_POLL_MS = 50

/** The names of the run configurations stored as files in a project. */
function projectConfigurations(projectPath) {
  const folder = path.join(projectPath ?? '', '.idea', 'runConfigurations')
  if (!fs.existsSync(folder)) return []
  return fs.readdirSync(folder).flatMap((file) => {
    const named = /<configuration[^>]* name="([^"]+)"/.exec(fs.readFileSync(path.join(folder, file), 'utf8'))
    return named ? [named[1].replace(/&amp;/g, '&').replace(/&quot;/g, '"')] : []
  })
}

/**
 * Starts a stand-in IDE on a free port of 127.0.0.1.
 *
 * @param {{ sceneFile: string, requestsFile: string, toolsFile: string }} files - The scene it is
 *   driven by, the file it logs requests to, and the `tools/list` answer it gives.
 * @returns {Promise<{ url: string, port: number, close: () => Promise<void> }>} Its Streamable HTTP
 *   endpoint and how to stop it.
 *
 * @example
 * const ide = await startStandInIde({ sceneFile, requestsFile, toolsFile: 'fixtures/debug/tools-list.json' })
 * // DW_DEBUG_MCP_URL=ide.url dw debug attach s --ide phpstorm …
 * await ide.close()
 */
export async function startStandInIde({ sceneFile, requestsFile, toolsFile }) {
  const listedTools = JSON.parse(fs.readFileSync(toolsFile, 'utf8')).tools
  let mcpSessions = 0
  // The ids this server gave out and has not been told to end: a request with any other id is refused
  const liveMcpSessions = new Set()
  let breakpointsSet = 0
  const readScene = () => JSON.parse(fs.readFileSync(sceneFile, 'utf8'))
  const writeScene = (scene) => fs.writeFileSync(sceneFile, `${JSON.stringify(scene, null, 2)}\n`)

  /** The answer of one tool: `{ value }`, `{ text }` for a tool that answers in text, or `{ error }`. */
  async function callTool(name, args) {
    const scene = readScene()
    const session = (scene.sessions ?? {})[args.sessionId]
    switch (name) {
      case 'get_run_configurations': {
        const names = [...(scene.runConfigurations ?? []), ...(scene.projectConfigurations ?? [])]
        return { value: { configurations: names.map((configurationName) => ({ name: configurationName })) } }
      }
      case 'create_new_file': {
        const file = path.join(args.projectPath ?? '', args.pathInProject)
        if (fs.existsSync(file) && args.overwrite !== true)
          return { error: `File already exists: ${args.pathInProject}` }
        fs.mkdirSync(path.dirname(file), { recursive: true })
        fs.writeFileSync(file, args.text ?? '')
        // A file of its own making is known to the IDE at once
        if (scene.readsProjectFiles !== false) {
          scene.projectConfigurations = projectConfigurations(args.projectPath)
          writeScene(scene)
        }
        return { text: '[success]' }
      }
      case 'invoke_ide_action': {
        if (args.actionId !== 'Synchronize')
          return { error: `The stand-in IDE has no action ${args.actionId}` }
        // "Reload All from Disk": what changed on disk is known from now on
        if (scene.readsProjectFiles !== false) {
          scene.projectConfigurations = projectConfigurations(args.projectPath)
          writeScene(scene)
        }
        return { text: '[success]' }
      }
      case 'xdebug_start_debugger_session': {
        const listed = await callTool('get_run_configurations', args)
        if (
          !listed.value.configurations.some((configuration) => configuration.name === args.configurationName)
        ) {
          return { error: `Run configuration '${args.configurationName}' not found` }
        }
        const start = scene.start ?? { state: 'running' }
        if (scene.startsNothing) return { silent: true }
        const running = Object.entries(scene.sessions ?? {}).find(
          ([, entry]) => entry.config === args.configurationName,
        )
        if (scene.startReturnsRunning && running) {
          return { value: { sessionId: running[0], name: args.configurationName, state: running[1].state } }
        }
        if (start.state === 'failed_to_start') {
          return {
            value: { name: args.configurationName, state: 'failed_to_start', output: start.output ?? '' },
          }
        }
        // The first number no session of the scene has: a scene may begin with `sess-2` alone
        let sessionNumber = 1
        while (`sess-${sessionNumber}` in (scene.sessions ?? {})) sessionNumber++
        const sessionId = `sess-${sessionNumber}`
        scene.sessions = {
          ...scene.sessions,
          [sessionId]: { state: start.state, position: null, config: args.configurationName },
        }
        writeScene(scene)
        if (start.silent) return { silent: true }
        return {
          value: {
            sessionId,
            name: args.configurationName,
            state: start.state,
            runConfigurationName: args.configurationName,
            output: start.output ?? '',
          },
        }
      }
      case 'xdebug_get_debugger_status': {
        if (args.sessionId !== undefined && session === undefined)
          return { error: `No session ${args.sessionId}` }
        if (args.sessionId !== undefined && args.sessionId === scene.failsStatusOf)
          return { error: 'The IDE is busy, try again' }
        const sessions = Object.entries(scene.sessions ?? {})
          .filter(([sessionId]) => args.sessionId === undefined || sessionId === args.sessionId)
          .map(([sessionId, entry]) => ({
            sessionId,
            name: entry.config ?? sessionId,
            state: entry.state,
            ...(entry.config ? { runConfigurationName: entry.config } : {}),
            ...(entry.position ? { currentPosition: entry.position } : {}),
          }))
        return { value: { sessions, activeSessionId: sessions[0]?.sessionId ?? null } }
      }
      case 'xdebug_control_session': {
        if (session === undefined) return { error: `No session ${args.sessionId}` }
        if (args.action === 'RESUME' || args.action === 'STOP') {
          session.state = args.action === 'RESUME' ? 'running' : 'stopped'
          session.position = null
          writeScene(scene)
          return { value: { status: session.state, sessionId: args.sessionId } }
        }
        if (args.action === 'WAIT_FOR_PAUSE') {
          const deadline = Date.now() + (args.timeout ?? 30000)
          for (;;) {
            const now = readScene()
            const waited = (now.sessions ?? {})[args.sessionId] ?? { state: 'stopped' }
            if (waited.state !== 'running') {
              return {
                value: {
                  status: waited.state,
                  sessionId: args.sessionId,
                  ...(waited.position ? { newPosition: waited.position } : {}),
                },
              }
            }
            if (Date.now() >= deadline) {
              const message = `Session '${args.sessionId}' is still running after ${args.timeout}ms.`
              return now.waitTimeoutIsError
                ? { error: message }
                : { value: { status: 'running', sessionId: args.sessionId, message } }
            }
            await new Promise((resolve) => setTimeout(resolve, WAIT_POLL_MS))
          }
        }
        return { error: `The stand-in IDE does not do ${args.action}` }
      }
      case 'xdebug_get_stack':
        if (session?.state !== 'paused') return { error: 'Session is not suspended.' }
        return { value: { frames: scene.frames ?? [], totalFrames: (scene.frames ?? []).length } }
      case 'xdebug_get_frame_values':
        if (session?.state !== 'paused') return { error: 'Session is not suspended.' }
        return { text: scene.frameValues ?? '' }
      case 'xdebug_get_value_by_path': {
        const text = (scene.values ?? {})[(args.path ?? []).join('.')]
        return text === undefined ? { error: `No value at ${(args.path ?? []).join('.')}` } : { text }
      }
      case 'xdebug_evaluate_expression': {
        const text = (scene.evaluations ?? {})[args.expression]
        return text === undefined ? { error: `Cannot evaluate ${args.expression}` } : { text }
      }
      case 'xdebug_list_breakpoints':
        return {
          value: { breakpoints: scene.breakpoints ?? [], totalCount: (scene.breakpoints ?? []).length },
        }
      case 'xdebug_set_breakpoints': {
        if ((args.breakpoints ?? []).some((request) => request.line === scene.failsSetBreakpointsAt))
          return { error: `Cannot set breakpoints: line ${scene.failsSetBreakpointsAt} failed` }
        const results = (args.breakpoints ?? []).map((request, index) => {
          if ((scene.refuseBreakpointsAt ?? []).includes(request.line)) {
            return { index, success: false, error: `Cannot set a breakpoint at line ${request.line}` }
          }
          breakpointsSet += 1
          const added = {
            id: `bp-${breakpointsSet}`,
            file: request.filePath,
            line: request.line,
            owner: 'agent',
          }
          scene.breakpoints = [...(scene.breakpoints ?? []), added]
          return { index, success: true, breakpointId: added.id, added }
        })
        writeScene(scene)
        return { value: { results, totalBreakpoints: scene.breakpoints?.length ?? 0 } }
      }
      case 'xdebug_remove_breakpoints': {
        const results = (args.breakpoints ?? []).map((request, index) => {
          if (scene.refusesRemovals) {
            return { index, success: false, error: 'The breakpoint could not be removed.' }
          }
          const owner = request.owner ?? 'agent'
          const isMeant = (breakpoint) =>
            breakpoint.owner === owner &&
            (request.breakpointId === undefined || breakpoint.id === request.breakpointId)
          const removedCount = (scene.breakpoints ?? []).filter(isMeant).length
          scene.breakpoints = (scene.breakpoints ?? []).filter((breakpoint) => !isMeant(breakpoint))
          return {
            index,
            success: true,
            removed: removedCount > 0,
            removedCount,
            ...(request.breakpointId === undefined ? {} : { breakpointId: request.breakpointId }),
            ...(removedCount > 0 ? {} : { message: `No matching breakpoint found for owner=${owner}.` }),
          }
        })
        writeScene(scene)
        return { value: { results, totalBreakpoints: (scene.breakpoints ?? []).length } }
      }
      default:
        return { error: `The stand-in IDE has no tool ${name}` }
    }
  }

  /** The JSON-RPC result of one request, or `{ rpcError }`. */
  async function answerTo(message) {
    const scene = readScene()
    if (message.method === 'initialize') {
      return {
        protocolVersion: message.params?.protocolVersion ?? '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: scene.serverName ?? 'PhpStorm MCP Server', version: 'stand-in' },
      }
    }
    if (message.method === 'tools/list') {
      return {
        tools: listedTools.filter((tool) => !(scene.withoutTools ?? []).includes(tool.name)),
        ...(scene.endlessTools ? { nextCursor: 'the-same-page' } : {}),
      }
    }
    if (message.method === 'tools/call') {
      const { name, arguments: args = {} } = message.params ?? {}
      if (!listedTools.some((tool) => tool.name === name) || (scene.withoutTools ?? []).includes(name)) {
        return { rpcError: { code: -32602, message: `Unknown tool: ${name}` } }
      }
      const answer = await callTool(name, args)
      if (answer.silent) return { silent: true }
      if (answer.error !== undefined)
        return { content: [{ type: 'text', text: answer.error }], isError: true }
      if (answer.text !== undefined) return { content: [{ type: 'text', text: answer.text }] }
      return {
        content: [{ type: 'text', text: JSON.stringify(answer.value) }],
        structuredContent: answer.value,
      }
    }
    return { rpcError: { code: -32601, message: `Method not found: ${message.method}` } }
  }

  const server = http.createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    // The client ends its MCP session: no JSON-RPC message, logged under the name of its HTTP method
    const endsSession = request.method === 'DELETE'
    let message = {}
    try {
      message = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    } catch {
      // Logged as it is: a request that is no JSON
    }
    const scene = readScene()
    fs.appendFileSync(
      requestsFile,
      `${JSON.stringify({
        method: endsSession ? 'DELETE' : message.method,
        tool: message.params?.name,
        arguments: message.params?.arguments,
        sessionHeader: request.headers['mcp-session-id'] ?? null,
        headers: request.headers,
      })}\n`,
    )
    if (scene.auth && request.headers[scene.auth.header.toLowerCase()] !== scene.auth.value) {
      response.writeHead(401).end()
      return
    }
    if (endsSession) {
      liveMcpSessions.delete(request.headers['mcp-session-id'])
      response.writeHead(200).end()
      return
    }
    const sessionHeaders = {}
    if (message.method === 'initialize') {
      mcpSessions += 1
      sessionHeaders['mcp-session-id'] = `stand-in-${mcpSessions}`
      liveMcpSessions.add(sessionHeaders['mcp-session-id'])
    } else if (!liveMcpSessions.has(request.headers['mcp-session-id'])) {
      // As the real server does for a request outside the session it opened
      response.writeHead(400, { 'content-type': 'application/json' })
      response.end(
        JSON.stringify({
          jsonrpc: '2.0',
          error: { code: -32600, message: 'Bad Request: no mcp-session-id' },
        }),
      )
      return
    }
    // A request it takes and never answers: the connection stays open until the client gives up
    if ((scene.hangs ?? []).some((hung) => hung === message.method || hung === message.params?.name)) return
    // A notification has no answer
    if (message.id === undefined) {
      response.writeHead(202, sessionHeaders).end()
      return
    }
    const heldMs = message.method === 'tools/call' ? (scene.holdTools ?? {})[message.params?.name] : undefined
    if (typeof heldMs === 'number') {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, heldMs)
        request.socket.once('close', () => {
          clearTimeout(timer)
          resolve()
        })
      })
      // The client gave up (a killed command, a timeout): nothing of the call reaches the scene of a later case
      if (request.socket.destroyed) return
    }
    const result = await answerTo(message)
    if (result.silent) {
      // An answer with nothing in it
      response.writeHead(200, { ...sessionHeaders, 'content-type': 'application/json' }).end()
      return
    }
    const reply =
      result.rpcError === undefined
        ? { jsonrpc: '2.0', id: message.id, result }
        : { jsonrpc: '2.0', id: message.id, error: result.rpcError }
    if (scene.sse) {
      response.writeHead(200, { ...sessionHeaders, 'content-type': 'text/event-stream' })
      const progress = { jsonrpc: '2.0', method: 'notifications/progress', params: { progress: 1 } }
      response.end(
        `event: message\ndata: ${JSON.stringify(progress)}\n\nevent: message\ndata: ${JSON.stringify(reply)}\n\n`,
      )
      return
    }
    response.writeHead(200, { ...sessionHeaders, 'content-type': 'application/json' })
    response.end(JSON.stringify(reply))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  return {
    url: `http://127.0.0.1:${port}/stream`,
    port,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  }
}

/** The value that follows the option `name` on the command line. */
function option(name) {
  return process.argv[process.argv.indexOf(name) + 1]
}

// Run as a program: `node stand-in-ide.mjs --scene … --requests … --tools … --port-file …`
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  const ide = await startStandInIde({
    sceneFile: option('--scene'),
    requestsFile: option('--requests'),
    toolsFile: option('--tools'),
  })
  fs.writeFileSync(option('--port-file'), `${ide.port}\n`)
}
