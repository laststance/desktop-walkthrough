#!/usr/bin/env node
/**
 * Stand-in Chrome: a local server that answers like the debugging port of a Chrome started with
 * `--remote-debugging-port`: `GET /json/version` names the browser's WebSocket, and that WebSocket
 * takes Chrome DevTools Protocol requests.
 *
 * Why it exists: `scripts/dw-check` and the unit tests of `packages/debug` run `dw debug browser`
 * and `dw debug cookie` against it, so no Chrome has to start.
 *
 * It is driven by one JSON file, the scene, read again for every request:
 *
 *   refuses   { "<method>": "<message>" }: answer that method with an error instead of a result
 *   answers   { "<method>": <result> }: answer that method with this result (the tabs of
 *             Target.getTargets, the sessionId of Target.attachToTarget). Without one it answers {},
 *             except where dw's checks rest on what a Chrome says by itself: SystemInfo.getProcessInfo
 *             names its browser process (--browser-pid, else this process), Target.createTarget the
 *             new tab "tab-new", and Target.attachToTarget the session "S-new"
 *
 * Every protocol request it receives is one line of the requests file: { id, method, params, sessionId }
 *
 * Usage: node stand-in-chrome.mjs --scene <scene.json> --requests <requests.jsonl> --port-file <file> [--port N] [--browser-pid N]
 *        (the port it listens on is written to <file>; it runs until it is killed)
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import { fileURLToPath } from 'node:url'

const WEBSOCKET_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'

/**
 * Starts a stand-in Chrome on 127.0.0.1.
 *
 * @param {{ sceneFile: string, requestsFile: string, port?: number, browserPid?: number }} options - The
 *   scene it is driven by, the file it logs requests to, the port to listen on (a free one unless
 *   given), and the process it names as its browser process (this one unless given: `scripts/dw-check`
 *   names the process its `lsof` stand-in reports as the port's listener).
 * @returns {Promise<{ url: string, port: number, close: () => Promise<void> }>} Its address and how
 *   to stop it.
 *
 * @example
 * const chrome = await startStandInChrome({ sceneFile, requestsFile })
 * // dw debug cookie XDEBUG_SESSION=PHPSTORM --url http://localhost:8080 (browser.json names chrome.port)
 * await chrome.close()
 */
export async function startStandInChrome({ sceneFile, requestsFile, port = 0, browserPid = process.pid }) {
  /** What a Chrome answers by itself, where dw's checks rest on it; a scene's `answers` come first. */
  const ownAnswers = {
    'SystemInfo.getProcessInfo': { processInfo: [{ type: 'browser', id: browserPid, cpuTime: 0 }] },
    'Target.createTarget': { targetId: 'tab-new' },
    'Target.attachToTarget': { sessionId: 'S-new' },
  }
  const server = http.createServer((request, response) => {
    if (request.url !== '/json/version') {
      response.writeHead(404).end()
      return
    }
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(
      JSON.stringify({
        Browser: 'Chrome/stand-in',
        webSocketDebuggerUrl: `ws://127.0.0.1:${server.address().port}/devtools/browser/stand-in`,
      }),
    )
  })
  server.on('upgrade', (request, socket) => {
    const accept = crypto
      .createHash('sha1')
      .update(`${request.headers['sec-websocket-key']}${WEBSOCKET_GUID}`)
      .digest('base64')
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    )
    let buffered = Buffer.alloc(0)
    socket.on('data', (chunk) => {
      buffered = Buffer.concat([buffered, chunk])
      for (let frame = readFrame(buffered); frame !== null; frame = readFrame(buffered)) {
        buffered = buffered.subarray(frame.length)
        // 1: a text frame; 8: the client closes
        if (frame.opcode === 8) socket.end()
        if (frame.opcode !== 1) continue
        const message = JSON.parse(frame.text)
        fs.appendFileSync(requestsFile, `${JSON.stringify(message)}\n`)
        const scene = JSON.parse(fs.readFileSync(sceneFile, 'utf8'))
        const refusal = (scene.refuses ?? {})[message.method]
        const answer =
          refusal === undefined
            ? {
                id: message.id,
                result: (scene.answers ?? {})[message.method] ?? ownAnswers[message.method] ?? {},
              }
            : { id: message.id, error: { code: -32000, message: refusal } }
        socket.write(textFrame(JSON.stringify(answer)))
      }
    })
    socket.on('error', () => socket.destroy())
  })
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    port: server.address().port,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  }
}

/** One complete client frame at the start of `buffer` ({ opcode, text, length }), or `null` while it is not all there. */
function readFrame(buffer) {
  if (buffer.length < 2) return null
  let size = buffer[1] & 0x7f
  let offset = 2
  if (size === 126) {
    if (buffer.length < 4) return null
    size = buffer.readUInt16BE(2)
    offset = 4
  } else if (size === 127) {
    if (buffer.length < 10) return null
    size = Number(buffer.readBigUInt64BE(2))
    offset = 10
  }
  // A client always masks what it sends
  const mask = buffer.subarray(offset, offset + 4)
  offset += 4
  if (buffer.length < offset + size) return null
  const payload = Buffer.from(buffer.subarray(offset, offset + size))
  for (let index = 0; index < payload.length; index++) payload[index] ^= mask[index % 4]
  return { opcode: buffer[0] & 0x0f, text: payload.toString('utf8'), length: offset + size }
}

/** A server's text frame holding `text` (never masked). */
function textFrame(text) {
  const payload = Buffer.from(text, 'utf8')
  const header =
    payload.length < 126
      ? Buffer.from([0x81, payload.length])
      : Buffer.from([0x81, 126, payload.length >> 8, payload.length & 0xff])
  return Buffer.concat([header, payload])
}

/** The value that follows the option `name` on the command line, or `undefined`. */
function option(name) {
  const at = process.argv.indexOf(name)
  return at === -1 ? undefined : process.argv[at + 1]
}

// Run as a program: `node stand-in-chrome.mjs --scene … --requests … --port-file … [--port N] [--browser-pid N]`
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  const chrome = await startStandInChrome({
    sceneFile: option('--scene'),
    requestsFile: option('--requests'),
    port: Number(option('--port') ?? 0),
    ...(option('--browser-pid') === undefined ? {} : { browserPid: Number(option('--browser-pid')) }),
  })
  fs.writeFileSync(option('--port-file'), `${chrome.port}\n`)
}
