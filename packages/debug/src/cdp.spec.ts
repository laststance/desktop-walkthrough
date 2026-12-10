import crypto from 'node:crypto'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'

import { afterEach, beforeEach, expect, test } from 'vitest'

import { startStandInChrome } from '../../../fixtures/debug/stand-in-chrome.mjs'
import type { StandIn } from '../../../fixtures/debug/stand-in-ide.mjs'
import { browserSocket, closeBrowser, firstFreePort, goToPage, isPortFree, setCookie } from './cdp'
import { makeScratch, type Scratch } from './testing/standInFiles'

let scratch: Scratch
let chrome: StandIn

beforeEach(async () => {
  scratch = makeScratch({})
  chrome = await startStandInChrome({ sceneFile: scratch.sceneFile, requestsFile: scratch.requestsFile })
})

afterEach(async () => {
  await chrome.close()
  scratch.remove()
})

// Value: protects=a cookie is set in the Debug browser through its debugging port: Storage.setCookies on the browser's own WebSocket, with the cookie's name, value and address;
//   fails_when=another method or target is used (a page's target would set it for one tab's context only), or the cookie's address is left out (Chrome then refuses it);
//   no_claim=that Chrome accepts a WebSocket from Node and this request (the stand-in speaks the framing, not Chrome's rules): checked once by hand against a headless Chrome, and live check L5
test('a cookie is set through Storage.setCookies on the browser socket', async () => {
  // Arrange
  const cookie = { name: 'XDEBUG_SESSION', value: 'PHPSTORM', url: 'http://localhost:8080' }

  // Act
  await setCookie(chrome.port, cookie)

  // Assert
  expect(scratch.requests()).toEqual([
    {
      id: 1,
      method: 'Storage.setCookies',
      params: { cookies: [{ name: 'XDEBUG_SESSION', value: 'PHPSTORM', url: 'http://localhost:8080' }] },
    },
  ])
})

// Value: protects=a cookie the browser refuses, and a browser that is not there, end the command with DEBUG_BROWSER and the browser's reason;
//   fails_when=a refused cookie is reported as set (the PHP debugger then never starts and nobody knows why);
//   no_claim=Chrome's own wording
test('a refused cookie and a missing browser fail with DEBUG_BROWSER', async () => {
  // Arrange
  scratch.arrange({ refuses: { 'Storage.setCookies': 'Invalid cookie fields' } })
  const cookie = { name: 'XDEBUG_SESSION', value: 'PHPSTORM', url: 'not an address' }
  const closed = await startStandInChrome({
    sceneFile: scratch.sceneFile,
    requestsFile: scratch.requestsFile,
  })
  await closed.close()

  // Act
  const refused = await setCookie(chrome.port, cookie).catch((error: unknown) => error)
  const missing = await setCookie(closed.port, cookie).catch((error: unknown) => error)

  // Assert
  expect(refused).toMatchObject({ code: 'DEBUG_BROWSER' })
  expect(String(refused)).toContain('Invalid cookie fields')
  expect(missing).toMatchObject({ code: 'DEBUG_BROWSER' })
})

// Value: protects=a Chrome's debugging port is told from a free port and from a port something else listens on: only a port that answers /json/version with a browser socket is a Debug browser, and a new one is given the first port nothing listens on;
//   fails_when=a port that is taken is chosen for a new Debug browser (Chrome then starts without its debugging port), or any open port is taken for a Chrome;
//   no_claim=ports bound to another address than 127.0.0.1
test('a debugging port answers as a browser, and a taken port is not offered for a new one', async () => {
  // Arrange: the stand-in's port is taken; the one after a closed server's is free
  const closed = await startStandInChrome({
    sceneFile: scratch.sceneFile,
    requestsFile: scratch.requestsFile,
  })
  await closed.close()

  // Act
  const socket = await browserSocket(chrome.port)
  const nothingThere = await browserSocket(closed.port)
  const isTakenFree = await isPortFree(chrome.port)
  const offered = await firstFreePort(chrome.port, chrome.port)
  const offeredFree = await firstFreePort(closed.port, closed.port)

  // Assert
  expect(socket).toBe(`ws://127.0.0.1:${chrome.port}/devtools/browser/stand-in`)
  expect(nothingThere).toBeNull()
  expect(isTakenFree).toBe(false)
  expect(offered).toBeNull()
  expect(offeredFree).toBe(closed.port)
})

// Value: protects=a Chrome is asked to close itself through its debugging port, with Browser.close on the browser's own WebSocket, and a port nothing answers on is told apart;
//   fails_when=another method is sent (a page's close would close one tab and leave the Chrome running), or a dead port is reported as a Chrome that took the request;
//   no_claim=that a real Chrome ends and removes its lock files on Browser.close (the stand-in only answers): seen once by hand with Chrome 159
test('a Chrome is asked to close through Browser.close on the browser socket', async () => {
  // Arrange
  const closed = await startStandInChrome({
    sceneFile: scratch.sceneFile,
    requestsFile: scratch.requestsFile,
  })
  await closed.close()

  // Act
  const wasTaken = await closeBrowser(chrome.port)
  const wasTakenByNothing = await closeBrowser(closed.port)

  // Assert
  expect(wasTaken).toBe(true)
  expect(wasTakenByNothing).toBe(false)
  expect(scratch.requests()).toEqual([{ id: 1, method: 'Browser.close' }])
})

// Value: protects=only a browser on the asked port itself is talked to: an answer whose socket address points to another host or port is no Debug browser;
//   fails_when=the cookie (it may be a credential) is sent to whatever address the listener on that port names;
//   no_claim=that a real Chrome always names 127.0.0.1 and its own port (it did, Chrome 159)
test('a debugging port whose answer points elsewhere is no browser', async () => {
  // Arrange: a listener that names a socket on another host
  const elsewhere = http.createServer((_request, response) => {
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify({ webSocketDebuggerUrl: 'ws://example.invalid:9222/devtools/browser/x' }))
  })
  await new Promise<void>((resolve) => elsewhere.listen(0, '127.0.0.1', resolve))
  const { port } = elsewhere.address() as AddressInfo

  // Act
  const socket = await browserSocket(port)
  const failure: unknown = await setCookie(port, { name: 'a', value: 'b', url: 'http://localhost/' }).catch(
    (error: unknown) => error,
  )
  await new Promise<void>((resolve) => elsewhere.close(() => resolve()))

  // Assert
  expect(socket).toBeNull()
  expect(failure).toMatchObject({ code: 'DEBUG_BROWSER' })
})

// Value: protects=a Debug browser that closes the socket before it answers ends `dw debug cookie` at once with DEBUG_BROWSER;
//   fails_when=only the socket's error is listened for: a clean close leaves the command waiting out its 30 s for an answer that cannot come (this test runs into its time limit);
//   no_claim=when a real Chrome closes that socket (it does as it quits)
test('a browser that closes the socket before it answers fails the cookie at once', async () => {
  // Arrange: a debugging port that takes the WebSocket and closes it without an answer
  const server = http.createServer((_request, response) => {
    const { port: ownPort } = server.address() as AddressInfo
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify({ webSocketDebuggerUrl: `ws://127.0.0.1:${ownPort}/devtools/browser/x` }))
  })
  const taken: Duplex[] = []
  server.on('upgrade', (request, socket) => {
    taken.push(socket)
    const accept = crypto
      .createHash('sha1')
      .update(`${request.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64')
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    )
    // A close frame with no body, then the end of the connection
    socket.end(Buffer.from([0x88, 0x00]))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo

  // Act
  const failure: unknown = await setCookie(port, {
    name: 'XDEBUG_SESSION',
    value: 'PHPSTORM',
    url: 'http://localhost:8080',
  }).catch((error: unknown) => error)
  // A socket the server took over is its own to end: the server waits for it otherwise
  for (const socket of taken) socket.destroy()
  await new Promise<void>((resolve) => {
    server.closeAllConnections()
    server.close(() => resolve())
  })

  // Assert
  expect(failure).toMatchObject({ code: 'DEBUG_BROWSER' })
  expect(String(failure)).toContain('closed the connection')
})

// Value: protects=a Debug browser that takes the WebSocket's connection and never finishes its handshake ends `dw debug cookie` with DEBUG_BROWSER once the time one request has is over;
//   fails_when=the command waits for the handshake without a limit (the limit starts with a request, and none is sent before the socket is open): `dw debug cookie` then hangs until its tool call is given up;
//   no_claim=that a real Chrome ever stalls there
test('a browser that never finishes the WebSocket handshake fails the cookie when its time is over', async () => {
  // Arrange: a debugging port that answers /json/version, then takes the upgrade and never answers it
  const server = http.createServer((_request, response) => {
    const { port: ownPort } = server.address() as AddressInfo
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify({ webSocketDebuggerUrl: `ws://127.0.0.1:${ownPort}/devtools/browser/x` }))
  })
  const taken: Duplex[] = []
  server.on('upgrade', (_request, socket) => {
    taken.push(socket)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  let givenUp: ReturnType<typeof setTimeout> | undefined

  // Act: the browser gets 200 ms; the test itself gives up after 2 s
  const outcome: unknown = await Promise.race([
    setCookie(port, { name: 'XDEBUG_SESSION', value: 'PHPSTORM', url: 'http://localhost:8080' }, 200).catch(
      (error: unknown) => error,
    ),
    new Promise((resolve) => {
      givenUp = setTimeout(() => resolve('still waiting after 2 s'), 2000)
    }),
  ])
  clearTimeout(givenUp)
  for (const socket of taken) socket.destroy()
  await new Promise<void>((resolve) => {
    server.closeAllConnections()
    server.close(() => resolve())
  })

  // Assert
  expect(outcome).toMatchObject({ code: 'DEBUG_BROWSER' })
  expect(String(outcome)).toContain('did not answer on its debugging port')
})

/** What the stand-in answers to list and attach to tabs: a worker, a tab of another site and the app's tab. */
const TABS = {
  'Target.getTargets': {
    targetInfos: [
      { targetId: 'worker-1', type: 'service_worker', url: 'http://localhost:3457/sw.js' },
      { targetId: 'tab-docs', type: 'page', url: 'https://example.com/docs' },
      { targetId: 'tab-app', type: 'page', url: 'http://localhost:3457/' },
    ],
  },
  'Target.attachToTarget': { sessionId: 'S-app' },
}

// Value: protects=#55 row 20: the Debug browser goes to another page of its origin in its tab of that origin: the tab is attached through the browser's own socket and navigated there, and no tab is added;
//   fails_when=another tab goes there (the user's tab of another site), a new tab opens beside the page, or the page is not asked for;
//   no_claim=that Chrome loads the page (the stand-in only answers)
test("the Debug browser goes to another page of its origin in that origin's tab", async () => {
  // Arrange
  scratch.arrange({ answers: TABS })

  // Act
  await goToPage(chrome.port, 'http://localhost:3457/cart')

  // Assert
  expect(scratch.requests()).toEqual([
    { id: 1, method: 'Target.getTargets' },
    { id: 2, method: 'Target.attachToTarget', params: { targetId: 'tab-app', flatten: true } },
    { id: 3, method: 'Page.navigate', params: { url: 'http://localhost:3457/cart' }, sessionId: 'S-app' },
  ])
})

// Value: protects=a Debug browser whose tabs are all on other origins opens a new tab on the page: a tab of another origin (the user's own, a form half filled in) is never taken there;
//   fails_when=the first tab goes to the page whatever its origin, and what the user had open in it is gone;
//   no_claim=that Chrome shows the new tab in front
test('a Debug browser with tabs of other origins alone opens a new tab on the page', async () => {
  // Arrange: one tab, on another origin
  scratch.arrange({
    answers: {
      'Target.getTargets': {
        targetInfos: [{ targetId: 'tab-docs', type: 'page', url: 'https://example.com/docs' }],
      },
    },
  })

  // Act
  await goToPage(chrome.port, 'http://localhost:3457/cart')

  // Assert
  expect(scratch.requests()).toEqual([
    { id: 1, method: 'Target.getTargets' },
    { id: 2, method: 'Target.createTarget', params: { url: 'http://localhost:3457/cart' } },
  ])
})

// Value: protects=a Debug browser with no tab open (Chrome on macOS runs on without a window) opens one on the page;
//   fails_when=the command fails, or goes nowhere, when the browser lists no tab;
//   no_claim=that Chrome opens a window for Target.createTarget
test('a Debug browser with no tab open opens one on the page', async () => {
  // Arrange: the stand-in lists no tab

  // Act
  await goToPage(chrome.port, 'http://localhost:3457/cart')

  // Assert
  expect(scratch.requests()).toEqual([
    { id: 1, method: 'Target.getTargets' },
    { id: 2, method: 'Target.createTarget', params: { url: 'http://localhost:3457/cart' } },
  ])
})

// Value: protects=a page the Debug browser refuses to go to ends the command with DEBUG_BROWSER, and the failure names the page's origin, never its address (it may carry a token in its query);
//   fails_when=a refused navigation is reported as done, or the address with its query is printed;
//   no_claim=Chrome's own wording
test('a refused page fails with DEBUG_BROWSER and names its origin alone', async () => {
  // Arrange
  scratch.arrange({ answers: TABS, refuses: { 'Page.navigate': 'Cannot navigate to invalid URL' } })

  // Act
  const failure: unknown = await goToPage(chrome.port, 'http://localhost:3457/cart?token=s3cr3t').catch(
    (error: unknown) => error,
  )

  // Assert
  expect(failure).toMatchObject({ code: 'DEBUG_BROWSER' })
  expect(String(failure)).toContain('refused to go to http://localhost:3457: Cannot navigate to invalid URL')
  expect(String(failure)).not.toContain('s3cr3t')
})
