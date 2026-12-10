/**
 * The Debug browser's debugging port: whether Chrome answers on it, which port is free for a new
 * one, setting a cookie through it (Chrome DevTools Protocol, `Storage.setCookies`) and taking it to
 * another page (`Page.navigate`).
 *
 * `dw debug browser` and `dw debug cookie` call these; an IDE attaches to the same port by itself.
 */
import net from 'node:net'

import { DebugError } from './backend'
import { BROWSER_CLOSE_TIMEOUT_MS, BROWSER_POLL_INTERVAL_MS, IDE_CALL_TIMEOUT_MS } from './constants'
import { isRecord } from './utils/isRecord'
import { isSameAddress } from './utils/isSameAddress'
import { readNumber } from './utils/readNumber'
import { readRecords } from './utils/readRecords'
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
 * @param options - `browserPid`: the process `scripts/dw` checked on that port; a browser that names
 *   another process as its own, or names none, gets no cookie. `timeoutMs`: how long the browser may take to open
 *   its socket, and to answer (the tests pass a short one).
 * @throws {@link DebugError} `DEBUG_BROWSER` when the browser does not answer, refuses the cookie, or
 *   is not the process that was checked.
 * @example
 * await setCookie(9222, { name: 'XDEBUG_TRIGGER', value: 'dw', url: 'http://localhost:8080' }, { browserPid: 4301 })
 */
export async function setCookie(
  port: number,
  cookie: { name: string; value: string; url: string },
  options: { browserPid?: number; timeoutMs?: number } = {},
): Promise<void> {
  const { browserPid } = options
  await withBrowserSocket(
    port,
    async (call) => {
      // The socket is whoever listens on the port by now (a port is used again), and the cookie may be
      // a credential: the browser names its own process first, and one that names none is not the
      // checked one either
      if (browserPid !== undefined) {
        const answeringPid = browserProcessId(await call('SystemInfo.getProcessInfo'))
        if (answeringPid !== browserPid) {
          throw new DebugError(
            'DEBUG_BROWSER',
            answeringPid === null
              ? `the browser on port ${port} did not name its process, so dw cannot tell that it is the one it checked (pid ${browserPid}): the cookie was not sent`
              : `the browser on port ${port} is not the process dw checked (pid ${browserPid}): the cookie was not sent`,
          )
        }
      }
      resultOf(await call('Storage.setCookies', { cookies: [cookie] }), 'take the cookie')
    },
    options.timeoutMs,
  )
}

/**
 * The process id a browser names as its own in a `SystemInfo.getProcessInfo` answer; {@link setCookie}
 * compares it with the process `scripts/dw` checked.
 *
 * @returns
 * - The id of its browser process
 * - `null` when it refuses the request or names no browser process
 * @example
 * browserProcessId({ result: { processInfo: [{ type: 'browser', id: 4301, cpuTime: 1 }] } }) // => 4301
 * browserProcessId({ result: {} })                                                           // => null
 */
function browserProcessId(answer: BrowserAnswer): number | null {
  if ('refusal' in answer) return null
  const browserProcess = readRecords(answer.result, 'processInfo').find(
    (processInfo) => readString(processInfo, 'type') === 'browser',
  )
  return (browserProcess === undefined ? undefined : readNumber(browserProcess, 'id')) ?? null
}

/**
 * Takes the Debug browser to another page: its tab of the page's origin goes there, and a browser
 * with no tab of that origin opens one on it (a tab of another origin stays where it is). Going to a
 * page again would reload it, so nothing is sent when a tab is on the page already, or when dw sent
 * the browser there last and a tab of the origin is still open (the app took it on from there).
 * `dw debug browser` calls it when it is asked for a page of the origin its Debug browser is on.
 *
 * @param port - The Debug browser's debugging port.
 * @param url - The page to go to.
 * @param lastSentTo - The address dw sent this browser to last: with several tabs of the origin open,
 *   the tab on that address is the one dw opened, and it is the one that goes.
 * @throws {@link DebugError} `DEBUG_BROWSER` when the browser does not answer, refuses a step, or
 *   says that it could not load the page.
 * @example
 * await goToPage(9222, 'http://localhost:3457/cart', 'http://localhost:3457/')
 */
export async function goToPage(port: number, url: string, lastSentTo?: string): Promise<void> {
  // The origin alone in what is said: an address may carry a token in its query
  const origin = new URL(url).origin
  await withBrowserSocket(port, async (call) => {
    const tabs = readRecords(
      resultOf(await call('Target.getTargets'), 'list its tabs'),
      'targetInfos',
    ).filter((target) => readString(target, 'type') === 'page')
    // Its tabs of the page's origin alone: a tab of another origin is the user's own, and goes nowhere
    const tabsOfOrigin = tabs.filter((target) => originOf(readString(target, 'url')) === origin)
    // A tab is on that page already: nothing is sent
    if (tabsOfOrigin.some((target) => isSameAddress(readString(target, 'url'), url))) return
    // dw sent the browser to that page last, and its tab of the origin is still open: the app took it
    // on from there (a redirect to its login page, the user's own clicks), and it is not sent back
    if (tabsOfOrigin.length > 0 && isSameAddress(lastSentTo, url)) return
    // With several tabs of the origin, the one dw sent there last is the one that goes on
    const tab =
      tabsOfOrigin.find((target) => isSameAddress(readString(target, 'url'), lastSentTo)) ?? tabsOfOrigin[0]
    // No tab of that origin (the app's tab was closed, or Chrome on macOS runs on without a window):
    // a blank one is opened, and goes to the page like a tab that was there. Opened on the page
    // itself, its answer would name the tab and say nothing of a page that did not load
    const targetId =
      tab === undefined
        ? readString(
            resultOf(await call('Target.createTarget', { url: 'about:blank' }), `open ${origin}`),
            'targetId',
          )
        : readString(tab, 'targetId')
    if (targetId === undefined) {
      throw new DebugError('DEBUG_BROWSER', `the Debug browser named no tab to take to ${origin}`)
    }
    const attached = resultOf(
      await call('Target.attachToTarget', { targetId, flatten: true }),
      `go to ${origin}`,
    )
    const navigated = resultOf(
      await call('Page.navigate', { url }, readString(attached, 'sessionId')),
      `go to ${origin}`,
    )
    // A page Chrome could not load (the dev server is down) comes back as an answer that names the reason
    const loadFailure = readString(navigated, 'errorText')
    if (loadFailure !== undefined && loadFailure !== '') {
      throw new DebugError('DEBUG_BROWSER', `the Debug browser could not load ${origin}: ${loadFailure}`)
    }
  })
}

/** The answer of a Chrome to one request: what it returned, or the reason it gave for refusing. */
type BrowserAnswer = { result: Record<string, unknown> } | { refusal: string }

/** Sends one request on the open socket and waits for its answer; `sessionId` sends it to a tab `Target.attachToTarget` attached. */
type BrowserCall = (
  method: string,
  params?: Record<string, unknown>,
  sessionId?: string,
) => Promise<BrowserAnswer>

/**
 * Opens the browser's own DevTools socket on `port`, runs `use` with it, and closes it again. Each
 * request waits for its own answer; the browser's events on the same socket are passed over.
 * {@link setCookie} and {@link goToPage} talk to the Debug browser through it.
 *
 * @param timeoutMs - How long the socket may take to open, and each request to be answered.
 * @throws {@link DebugError} `DEBUG_BROWSER` when nothing answers on the port, the socket does not
 *   open or a request goes unanswered for `timeoutMs`, or the browser closes the connection first.
 * @example
 * ```ts
 * await withBrowserSocket(9222, async (call) => resultOf(await call('Target.getTargets'), 'list its tabs'))
 * ```
 */
async function withBrowserSocket<T>(
  port: number,
  use: (call: BrowserCall) => Promise<T>,
  timeoutMs: number = IDE_CALL_TIMEOUT_MS,
): Promise<T> {
  const socketAddress = await browserSocket(port)
  if (socketAddress === null) {
    throw new DebugError('DEBUG_BROWSER', `the Debug browser does not answer on its debugging port ${port}`)
  }
  const socket = new WebSocket(socketAddress)
  const waiting = new Map<number, (answer: BrowserAnswer | DebugError) => void>()
  let lost: DebugError | null = null
  // Once the socket is gone no answer can come: every request still out fails with the reason
  const lose = (reason: string): DebugError => {
    lost ??= new DebugError('DEBUG_BROWSER', reason)
    for (const settle of waiting.values()) settle(lost)
    waiting.clear()
    return lost
  }
  const opened = new Promise<void>((resolve, reject) => {
    // A browser that takes the connection and never finishes the handshake is waited for no longer than
    // for an answer: no request is out yet, so no request's own limit runs
    const opening = setTimeout(
      () => reject(lose(`the Debug browser did not answer on its debugging port ${port}`)),
      timeoutMs,
    )
    socket.addEventListener('open', () => {
      clearTimeout(opening)
      resolve()
    })
    socket.addEventListener('error', () => {
      clearTimeout(opening)
      reject(lose(`the Debug browser closed the connection on port ${port}`))
    })
    // A Chrome that goes away cleanly closes the socket without an error
    socket.addEventListener('close', () => {
      clearTimeout(opening)
      reject(lose(`the Debug browser closed the connection on port ${port} before it answered`))
    })
  })
  socket.addEventListener('message', (event) => {
    let answer: unknown
    try {
      answer = JSON.parse(String(event.data))
    } catch {
      return
    }
    // Events of the browser's own arrive on the same socket: only the answer to a request counts
    const id = isRecord(answer) ? answer['id'] : undefined
    const settle = typeof id === 'number' ? waiting.get(id) : undefined
    if (!isRecord(answer) || typeof id !== 'number' || settle === undefined) return
    waiting.delete(id)
    const refusal = answer['error']
    const result = answer['result']
    settle(
      isRecord(refusal)
        ? { refusal: readString(refusal, 'message') ?? 'no reason given' }
        : { result: isRecord(result) ? result : {} },
    )
  })
  let nextId = 1
  const call: BrowserCall = (method, params, sessionId) =>
    new Promise((resolve, reject) => {
      if (lost !== null) {
        reject(lost)
        return
      }
      const id = nextId++
      const timer = setTimeout(() => {
        waiting.delete(id)
        reject(
          new DebugError('DEBUG_BROWSER', `the Debug browser did not answer on its debugging port ${port}`),
        )
      }, timeoutMs)
      waiting.set(id, (answer) => {
        clearTimeout(timer)
        if (answer instanceof DebugError) reject(answer)
        else resolve(answer)
      })
      socket.send(
        JSON.stringify({
          id,
          method,
          ...(params === undefined ? {} : { params }),
          ...(sessionId === undefined ? {} : { sessionId }),
        }),
      )
    })
  try {
    await opened
    return await use(call)
  } finally {
    socket.close()
  }
}

/**
 * What a request returned, for the steps of {@link setCookie} and {@link goToPage}: a refusal ends the
 * command with `DEBUG_BROWSER` and the browser's reason.
 *
 * @param what - The step, as the failure names it (`take the cookie`).
 * @example
 * resultOf({ result: { sessionId: 'S1' } }, 'go to http://localhost:3457') // => { sessionId: 'S1' }
 */
function resultOf(answer: BrowserAnswer, what: string): Record<string, unknown> {
  if ('refusal' in answer) {
    throw new DebugError('DEBUG_BROWSER', `the Debug browser refused to ${what}: ${answer.refusal}`)
  }
  return answer.result
}

/**
 * The origin of a tab's address, which {@link goToPage} picks the tab by.
 *
 * @example
 * originOf('http://localhost:3457/cart') // => 'http://localhost:3457'
 * originOf(undefined)                    // => null
 */
function originOf(address: string | undefined): string | null {
  return address !== undefined && URL.canParse(address) ? new URL(address).origin : null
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
