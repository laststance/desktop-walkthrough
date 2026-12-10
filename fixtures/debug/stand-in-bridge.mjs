#!/usr/bin/env node
/**
 * Stand-in bridge: a local HTTP server that answers like the Debug MCP Bridge extension of Cursor
 * and VS Code (`laststance/vscode-debug-mcp` 0.1.3), route by route.
 *
 * Why it exists: `scripts/dw-check` and the unit tests of `packages/debug` run `dw debug --ide cursor`
 * against it, so no editor has to run.
 *
 * It is driven by one JSON file, the scene, read again for every request and written back when a
 * route changes something (a breakpoint, the session's state):
 *
 *   state            "inactive" | "running" | "stopped" (the bridge says "stopped" for a paused session)
 *   launchFails      true: /debug/launch answers { success: false }
 *   launchHangs      "started": /debug/launch starts the session and never answers (as Cursor 3.34.3 was seen not to);
 *                    "nothing": it never answers and starts nothing
 *   launchLeaves     the state a launch leaves the session in ("stopped": paused at once); "running" unless given
 *   stopFails        true: /debug/stop answers { success: false } and the session stays as it is
 *   stateFails       true: GET /state is answered HTTP 500 (a bridge that took a launch and then fails)
 *   hangs            routes ("GET /state") it takes and never answers (an editor that stops answering)
 *   stallsBody       routes whose answer's headers it sends, and whose body never comes
 *   breakpoints      [{ file, line, enabled }]
 *   failsBreakpointAtLine  a line: POST /breakpoint for it is answered HTTP 500 (a request that fails midway)
 *   failsRemovalAtLine     a line: DELETE /breakpoint for it is answered HTTP 500 and removes nothing
 *   frames           the paused session's stack: [{ id, name, source, line, column }]
 *   variables        { local: [...], all: [...] }: what /debug/variables answers with and without a scope
 *   children         { "<variablesReference>": [...] } for /debug/expand
 *   evaluations      { "<expression>": "<result>" } for /debug/evaluate
 *
 * Every request it receives is one line of the requests file: { method, url, body }
 *
 * Usage: node stand-in-bridge.mjs --scene <scene.json> --requests <requests.jsonl> --port-file <file>
 *        (the port it listens on is written to <file>; it runs until it is killed)
 */
import fs from 'node:fs'
import http from 'node:http'
import { fileURLToPath } from 'node:url'

/**
 * Starts a stand-in bridge on a free port of 127.0.0.1.
 *
 * @param {{ sceneFile: string, requestsFile: string }} files - The scene it is driven by and the
 *   file it logs requests to.
 * @returns {Promise<{ url: string, port: number, close: () => Promise<void> }>} Its address and how
 *   to stop it.
 *
 * @example
 * const bridge = await startStandInBridge({ sceneFile, requestsFile })
 * // VSCODE_DEBUG_PORT=bridge.port dw debug attach s --ide cursor …
 * await bridge.close()
 */
export async function startStandInBridge({ sceneFile, requestsFile }) {
  const readScene = () => JSON.parse(fs.readFileSync(sceneFile, 'utf8'))
  const writeScene = (scene) => fs.writeFileSync(sceneFile, `${JSON.stringify(scene, null, 2)}\n`)

  /** The answer of one route, or `null` for a route the bridge does not have. */
  function route(method, url, body) {
    const scene = readScene()
    const isSamePlace = (breakpoint) => breakpoint.file === body.file && breakpoint.line === body.line
    if ((scene.hangs ?? []).includes(`${method} ${url}`)) return { hangs: true }
    if ((scene.stallsBody ?? []).includes(`${method} ${url}`)) return { stallsBody: true }
    switch (`${method} ${url}`) {
      case 'GET /health':
        return { status: 'ok', version: '0.1.3' }
      case 'GET /state':
        if (scene.stateFails) return { httpStatus: 500 }
        return {
          state: scene.state ?? 'inactive',
          threadId: scene.state === 'stopped' ? 1 : null,
          sessionName: 'stand-in',
        }
      case 'POST /breakpoint':
        if (scene.failsBreakpointAtLine === body.line) return { httpStatus: 500 }
        scene.breakpoints = [
          ...(scene.breakpoints ?? []),
          { file: body.file, line: body.line, enabled: true },
        ]
        writeScene(scene)
        return { success: true }
      case 'DELETE /breakpoint': {
        if (scene.failsRemovalAtLine === body.line) return { httpStatus: 500 }
        const removed = (scene.breakpoints ?? []).filter(isSamePlace).length
        scene.breakpoints = (scene.breakpoints ?? []).filter((breakpoint) => !isSamePlace(breakpoint))
        writeScene(scene)
        return { removed }
      }
      case 'GET /breakpoints':
        return { breakpoints: scene.breakpoints ?? [] }
      case 'POST /debug/launch':
        if (scene.launchFails) return { success: false, error: 'Error: configuration not found' }
        if (scene.launchHangs === 'nothing') return { hangs: true }
        if ((scene.state ?? 'inactive') === 'inactive') {
          scene.state = scene.launchLeaves ?? 'running'
          writeScene(scene)
        }
        return scene.launchHangs === 'started' ? { hangs: true } : { success: true }
      case 'POST /debug/continue':
        scene.state = 'running'
        writeScene(scene)
        return { success: true }
      case 'POST /debug/stop':
        // As the bridge answers both without a session and when it could not stop one
        if (scene.stopFails || (scene.state ?? 'inactive') === 'inactive') return { success: false }
        scene.state = 'inactive'
        writeScene(scene)
        return { success: true }
      case 'GET /debug/callstack':
        return { frames: scene.frames ?? [] }
      case 'POST /debug/variables':
        return { variables: (scene.variables ?? {})[body.scope === undefined ? 'all' : body.scope] ?? [] }
      case 'POST /debug/expand':
        return { variables: (scene.children ?? {})[String(body.variablesReference)] ?? [] }
      case 'POST /debug/evaluate': {
        const result = (scene.evaluations ?? {})[body.expression]
        return result === undefined
          ? { result: '', error: `ReferenceError: ${body.expression} is not defined` }
          : { result, variablesReference: 0 }
      }
      default:
        return null
    }
  }

  const server = http.createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    let body = {}
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
    } catch {
      // As the bridge does: a body that is no JSON is an empty one
    }
    fs.appendFileSync(requestsFile, `${JSON.stringify({ method: request.method, url: request.url, body })}\n`)
    const answer = route(request.method ?? '', request.url ?? '', body)
    response.setHeader('content-type', 'application/json')
    if (answer === null) {
      response
        .writeHead(404)
        .end(JSON.stringify({ error: `Unknown route: ${request.method} ${request.url}` }))
      return
    }
    // A request the bridge took and never answers: the connection stays open until the client gives up
    if (answer.hangs) return
    // The headers go out and the body never does: the client has an answer that does not end
    if (answer.stallsBody) {
      response.writeHead(200)
      response.write('{')
      return
    }
    if (answer.httpStatus !== undefined) {
      response.writeHead(answer.httpStatus).end(JSON.stringify({ error: 'Internal error' }))
      return
    }
    response.writeHead(200).end(JSON.stringify(answer))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  return {
    url: `http://127.0.0.1:${port}`,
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

// Run as a program: `node stand-in-bridge.mjs --scene … --requests … --port-file …`
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  const bridge = await startStandInBridge({
    sceneFile: option('--scene'),
    requestsFile: option('--requests'),
  })
  fs.writeFileSync(option('--port-file'), `${bridge.port}\n`)
}
