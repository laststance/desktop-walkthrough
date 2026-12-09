/**
 * The Debug browser's debugging port: whether Chrome answers on it, which port is free for a new
 * one, and setting a cookie through it (Chrome DevTools Protocol, `Storage.setCookies`).
 *
 * `dw debug browser` and `dw debug cookie` call these; an IDE attaches to the same port by itself.
 */
import net from 'node:net'

import { DebugError } from './backend'
import { BROWSER_CLOSE_TIMEOUT_MS, BROWSER_POLL_INTERVAL_MS, IDE_CALL_TIMEOUT_MS } from './constants'
import { isRecord } from './utils/isRecord'
import { readString } from './utils/readString'

/** How long one look at `/json/version` may take. */
const VERSION_TIMEOUT_MS = 1_000

/**
 * Asks Chrome's debugging port who is there.
 *
 * @param port - The debugging port.
 * @returns
 * - The WebSocket address of the browser's own DevTools target when Chrome answers
 * - `null` when nothing answers, or something that is no Chrome
 * @example
 * await browserSocket(9222) // => 'ws://127.0.0.1:9222/devtools/browser/0b1c…'
 */
export async function browserSocket(port: number): Promise<string | null> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/version`, {
      signal: AbortSignal.timeout(VERSION_TIMEOUT_MS),
    })
    const version: unknown = await response.json()
    const address = isRecord(version) ? readString(version, 'webSocketDebuggerUrl') : undefined
    // Only the browser on this very port is talked to: an answer that points elsewhere is not it
    return address !== undefined && isLocalSocketOn(address, port) ? address : null
  } catch {
    return null
  }
}

/** Whether `address` is a WebSocket on this Mac's own `port` (what a Chrome answers for its debugging port). */
function isLocalSocketOn(address: string, port: number): boolean {
  if (!URL.canParse(address)) return false
  const socket = new URL(address)
  return (
    socket.protocol === 'ws:' &&
    (socket.hostname === '127.0.0.1' || socket.hostname === 'localhost') &&
    Number(socket.port) === port
  )
}

/**
 * Waits for a Chrome that was just launched to open its debugging port.
 *
 * @param port - The debugging port it was launched with.
 * @param waitMs - How long it gets.
 * @throws {@link DebugError} `DEBUG_BROWSER` when the port does not answer in time.
 * @example
 * await waitForBrowser(9222, 15_000)
 */
export async function waitForBrowser(port: number, waitMs: number): Promise<void> {
  const deadline = Date.now() + waitMs
  for (;;) {
    if ((await browserSocket(port)) !== null) return
    if (Date.now() >= deadline) {
      throw new DebugError(
        'DEBUG_BROWSER',
        `Chrome did not open its debugging port ${port} within ${Math.round(waitMs / 1000)} s`,
      )
    }
    await new Promise((resolve) => setTimeout(resolve, BROWSER_POLL_INTERVAL_MS))
  }
}

/**
 * Finds the first port of a range that nothing listens on; `dw debug browser` calls it when no
 * `--port` is given.
 *
 * @param firstPort - The first port to try.
 * @param lastPort - The last one.
 * @returns
 * - The first free port
 * - `null` when every port of the range is taken
 * @example
 * await firstFreePort(9222, 9229) // => 9222
 */
export async function firstFreePort(firstPort: number, lastPort: number): Promise<number | null> {
  for (let port = firstPort; port <= lastPort; port++) {
    if (await isPortFree(port)) return port
  }
  return null
}

/** Whether a listener can be bound to the port on 127.0.0.1 right now. */
export function isPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = net.createServer()
    probe.once('error', () => resolve(false))
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)))
  })
}

/**
 * Sets one cookie in the Debug browser; `dw debug cookie` calls it (Xdebug's trigger cookie, so
 * requests from the Debug browser start the PHP debugger).
 *
 * @param port - The Debug browser's debugging port.
 * @param cookie - The cookie's name and value, and the address it belongs to.
 * @throws {@link DebugError} `DEBUG_BROWSER` when the browser does not answer or refuses the cookie.
 * @example
 * await setCookie(9222, { name: 'XDEBUG_TRIGGER', value: 'dw', url: 'http://localhost:8080' })
 */
export async function setCookie(
  port: number,
  cookie: { name: string; value: string; url: string },
): Promise<void> {
  const socketAddress = await browserSocket(port)
  if (socketAddress === null) {
    throw new DebugError('DEBUG_BROWSER', `the Debug browser does not answer on its debugging port ${port}`)
  }
  const requestId = 1
  await new Promise<void>((resolve, reject) => {
    const socket = new WebSocket(socketAddress)
    let isFinished = false
    const finish = (failure: string | null): void => {
      // The socket's own close, which follows an answer, an error or the timer, changes nothing
      if (isFinished) return
      isFinished = true
      clearTimeout(timer)
      socket.close()
      if (failure === null) resolve()
      else reject(new DebugError('DEBUG_BROWSER', failure))
    }
    const timer = setTimeout(
      () => finish(`the Debug browser did not answer on its debugging port ${port}`),
      IDE_CALL_TIMEOUT_MS,
    )
    socket.addEventListener('open', () => {
      socket.send(
        JSON.stringify({ id: requestId, method: 'Storage.setCookies', params: { cookies: [cookie] } }),
      )
    })
    socket.addEventListener('message', (event) => {
      let answer: unknown
      try {
        answer = JSON.parse(String(event.data))
      } catch {
        return
      }
      // Events of the browser's own arrive on the same socket: only the answer to this request counts
      if (!isRecord(answer) || answer['id'] !== requestId) return
      const refusal = answer['error']
      finish(
        isRecord(refusal)
          ? `the Debug browser refused the cookie: ${readString(refusal, 'message') ?? 'no reason given'}`
          : null,
      )
    })
    socket.addEventListener('error', () => finish(`the Debug browser closed the connection on port ${port}`))
    // A Chrome that goes away cleanly closes the socket without an error: no answer can come after that
    socket.addEventListener('close', () =>
      finish(`the Debug browser closed the connection on port ${port} before it answered`),
    )
  })
}

/**
 * Asks a Chrome to close itself through its debugging port (`Browser.close`): its clean way out,
 * which takes the profile's lock files with it. `ideBrowser.ts` calls it for a Chrome an IDE left open.
 *
 * @param port - The Chrome's debugging port.
 * @returns
 * - `true` when the Chrome took the request (it answered, or closed the socket as it went)
 * - `false` when nothing answers on the port, or not within 5 s
 * @example
 * await closeBrowser(59582) // => true
 */
export async function closeBrowser(port: number): Promise<boolean> {
  const socketAddress = await browserSocket(port)
  if (socketAddress === null) return false
  return new Promise<boolean>((resolve) => {
    const socket = new WebSocket(socketAddress)
    const finish = (wasTaken: boolean): void => {
      clearTimeout(timer)
      socket.close()
      resolve(wasTaken)
    }
    const timer = setTimeout(() => finish(false), BROWSER_CLOSE_TIMEOUT_MS)
    socket.addEventListener('open', () => socket.send(JSON.stringify({ id: 1, method: 'Browser.close' })))
    // Chrome answers and then goes, or goes without an answer: either way it took the request
    socket.addEventListener('message', () => finish(true))
    socket.addEventListener('close', () => finish(true))
    socket.addEventListener('error', () => finish(false))
  })
}
