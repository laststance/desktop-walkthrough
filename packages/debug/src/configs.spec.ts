import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, test } from 'vitest'

import {
  bridgeChromeAttachConfig,
  bridgeEndpoint,
  chromeRunConfigXml,
  findJetbrainsEndpoint,
  jetbrainsEndpoint,
  mcpHeaders,
  type EndpointProbes,
} from './configs'

let folder: string

beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-debug-configs-'))
})

afterEach(() => {
  fs.rmSync(folder, { recursive: true, force: true })
})

/** What `act` throws, or `undefined` when it throws nothing. */
function failureOf(act: () => unknown): unknown {
  try {
    act()
    return undefined
  } catch (error) {
    return error
  }
}

/** A JetBrains settings folder `<name>` under the scratch root, its mcpServer.xml holding `options`. */
function settingsFolder(name: string, options: string): void {
  fs.mkdirSync(path.join(folder, name, 'options'), { recursive: true })
  fs.writeFileSync(
    path.join(folder, name, 'options', 'mcpServer.xml'),
    `<application>\n  <component name="McpServerSettings">\n${options}\n  </component>\n</application>\n`,
  )
}

// Value: protects=the run configuration dw writes for PhpStorm attaches to the Debug browser's own port under the name dw starts it by;
//   fails_when=a wrong port or name is written (the IDE would attach to another browser, or dw would start a configuration that is not there);
//   no_claim=that this XML is what the IDE accepts (unknown U5): live check L2
test('the run configuration names the Debug browser port', () => {
  // Arrange
  const port = 9224

  // Act
  const xml = chromeRunConfigXml(port)

  // Assert
  expect(xml).toBe(
    [
      '<component name="ProjectRunConfigurationManager">',
      '  <configuration default="false" name="dw debug: Chrome 9224" type="ChromiumRemoteDebugType" factoryName="Chromium Remote" port="9224" restartOnDisconnect="true">',
      '    <method v="2" />',
      '  </configuration>',
      '</component>',
      '',
    ].join('\n'),
  )
})

// Value: protects=the attach configuration sent to the bridge names the Debug browser's port, the project as webRoot, and only pages of the browser's own origin;
//   fails_when=a wrong port is sent, or the filter keeps the page's path and query (js-debug would attach to that one address only);
//   no_claim=that js-debug needs nothing else for a Turbopack page: live check L6
test('the bridge attach configuration names the port, the project and the origin', () => {
  // Arrange
  const browser = { port: 9223, url: 'https://app.test:8443/cart/checkout?step=2#pay' }

  // Act
  const config = bridgeChromeAttachConfig(browser, '/abs/web')

  // Assert
  expect(config).toEqual({
    type: 'chrome',
    request: 'attach',
    name: 'dw debug: Chrome 9223',
    port: 9223,
    webRoot: '/abs/web',
    urlFilter: 'https://app.test:8443/*',
  })
})

// Value: protects=the endpoint is the IDE's own setting: the mcpServerPort of the newest version's settings folder of that IDE;
//   fails_when=an older version's port, another IDE's port, or a folder that is no version (a backup) is taken;
//   no_claim=that the running IDE is the newest installed one
test('the endpoint uses the port of the newest settings folder of that IDE', () => {
  // Arrange
  settingsFolder('PhpStorm2026.2', '    <option name="mcpServerPort" value="61111" />')
  settingsFolder(
    'PhpStorm2026.3',
    '    <option name="enableMcpServer" value="true" />\n    <option name="mcpServerPort" value="62222" />',
  )
  settingsFolder('PhpStorm2026.10-backup', '    <option name="mcpServerPort" value="63333" />')
  settingsFolder('WebStorm2027.1', '    <option name="mcpServerPort" value="64444" />')

  // Act
  const endpoint = jetbrainsEndpoint('phpstorm', {}, folder)

  // Assert
  expect(endpoint).toBe('http://127.0.0.1:62222/stream')
})

// Value: protects=without a port in the settings the endpoint is the IDE's own default (PhpStorm 64442, WebStorm 64542), DW_DEBUG_MCP_URL overrides everything, and the bridge is at 7779 unless VSCODE_DEBUG_PORT names another port;
//   fails_when=a settings file without a port breaks the lookup, every JetBrains IDE is looked for on one port, or an override is ignored;
//   no_claim=another IDE version's defaults (these are read from the 2026.3.1 jar; PhpStorm's was seen live on 2026-12-09), or a default port that was taken when the IDE started
test("the endpoint falls back to the IDE's own default port, and the environment overrides it", () => {
  // Arrange: the settings of this Mac's PhpStorm, which name no port
  settingsFolder(
    'PhpStorm2026.3',
    '    <option name="consent" value="GRANTED" />\n    <option name="enableMcpServer" value="true" />',
  )

  // Act
  const fromDefault = jetbrainsEndpoint('phpstorm', {}, folder)
  const withoutSettings = jetbrainsEndpoint('webstorm', {}, folder)
  const fromEnvironment = jetbrainsEndpoint(
    'phpstorm',
    { DW_DEBUG_MCP_URL: 'http://127.0.0.1:5000/mcp' },
    folder,
  )
  const bridge = bridgeEndpoint({})
  const bridgeOnOtherPort = bridgeEndpoint({ VSCODE_DEBUG_PORT: '7800' })

  // Assert
  expect(fromDefault).toBe('http://127.0.0.1:64442/stream')
  expect(withoutSettings).toBe('http://127.0.0.1:64542/stream')
  expect(fromEnvironment).toBe('http://127.0.0.1:5000/mcp')
  expect(bridge).toBe('http://127.0.0.1:7779')
  expect(bridgeOnOtherPort).toBe('http://127.0.0.1:7800')
})

// Value: protects=the IDE's MCP server is found with no manual step: on the IDE's default port when it answers there as that IDE, else on the port of the IDE's process that does; a port the settings or the environment name is taken unasked;
//   fails_when=another IDE's server on a port is taken for this one (two JetBrains IDEs run), a port that does not answer is returned although the IDE listens elsewhere, or a named port is probed;
//   no_claim=the real probes (an MCP initialize and lsof stand behind `probes`): live check L1
test("the IDE's MCP server is found on its default port, else among the ports its process listens on", async () => {
  // Arrange: which server answers on which port, and what the IDE's process listens on
  const probed: string[] = []
  const probesWith = (servers: Record<number, string>): EndpointProbes => ({
    serverNameAt: (url) => {
      probed.push(url)
      return Promise.resolve(servers[Number(new URL(url).port)] ?? null)
    },
    listeningPorts: () => Promise.resolve([21972, 63342, 64999]),
  })

  // Act
  const onDefault = await findJetbrainsEndpoint(
    'phpstorm',
    {},
    probesWith({ 64442: 'PhpStorm MCP Server' }),
    folder,
  )
  const onAnotherPort = await findJetbrainsEndpoint(
    'phpstorm',
    {},
    probesWith({
      64442: 'IntelliJ IDEA MCP Server',
      63342: 'WebStorm MCP Server',
      64999: 'PhpStorm MCP Server',
    }),
    folder,
  )
  const nowhere = await findJetbrainsEndpoint('phpstorm', {}, probesWith({}), folder)
  probed.length = 0
  const named = await findJetbrainsEndpoint(
    'phpstorm',
    { DW_DEBUG_MCP_URL: 'http://127.0.0.1:5000/mcp' },
    probesWith({}),
    folder,
  )

  // Assert
  expect(onDefault).toBe('http://127.0.0.1:64442/stream')
  expect(onAnotherPort).toBe('http://127.0.0.1:64999/stream')
  expect(nowhere).toBe('http://127.0.0.1:64442/stream')
  expect(named).toBe('http://127.0.0.1:5000/mcp')
  expect(probed).toEqual([])
})

// Value: protects=the headers file is read only when it is readable by its owner alone, and nothing of its content is ever in a message;
//   fails_when=a headers file readable by others is accepted, or a failure quotes the credential;
//   no_claim=other ways a credential could leak (the process list, the IDE's own log)
test('a headers file must be mode 0600, and its content is never quoted', () => {
  // Arrange
  const headersFile = path.join(folder, 'headers.json')
  fs.writeFileSync(headersFile, '{"X-Test":"h-123"}', { mode: 0o644 })
  const brokenFile = path.join(folder, 'broken.json')
  fs.writeFileSync(brokenFile, '{"X-Test": h-123', { mode: 0o600 })

  // Act
  const refusedForItsMode = failureOf(() => mcpHeaders({ DW_DEBUG_MCP_HEADERS_FILE: headersFile }))
  const refusedForItsContent = failureOf(() => mcpHeaders({ DW_DEBUG_MCP_HEADERS_FILE: brokenFile }))
  fs.chmodSync(headersFile, 0o600)
  const headers = mcpHeaders({ DW_DEBUG_MCP_HEADERS_FILE: headersFile })
  const unset = mcpHeaders({})

  // Assert
  expect(refusedForItsMode).toMatchObject({ code: 'DEBUG_AUTH' })
  expect(String(refusedForItsMode)).toContain('chmod 600')
  expect(refusedForItsContent).toMatchObject({ code: 'DEBUG_AUTH' })
  expect(`${String(refusedForItsMode)}${String(refusedForItsContent)}`).not.toContain('h-123')
  expect(headers).toEqual({ 'X-Test': 'h-123' })
  expect(unset).toEqual({})
})
