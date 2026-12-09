import http from 'node:http'
import type { AddressInfo } from 'node:net'

import { afterEach, beforeEach, expect, test } from 'vitest'

import { startStandInChrome } from '../../../fixtures/debug/stand-in-chrome.mjs'
import type { StandIn } from '../../../fixtures/debug/stand-in-ide.mjs'
import { browserSocket, closeBrowser, firstFreePort, isPortFree, setCookie } from './cdp'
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
