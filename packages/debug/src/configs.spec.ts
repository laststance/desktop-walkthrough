import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, test } from 'vitest'

import {
  bridgeChromeAttachConfig,
  bridgeEndpoint,
  ideBrowserProfileName,
  jetbrainsEndpoint,
  mcpHeaders,
  pageConfigName,
  pageRunConfigXml,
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

// Value: protects=the run configuration dw has PhpStorm write is a JavaScript Debug one on the page's address, under the name dw starts it by; the name says where the IDE keeps its Chrome's profile;
//   fails_when=the attach-by-port type is written (PhpStorm 2026.3.1 never paused a page with it), an address with & or a quote breaks the XML, or the profile's folder is guessed wrong (dw would not find the IDE's Chrome);
//   no_claim=other IDE versions' configuration type and profile naming: live check L2 (passed on 2026-12-09)
test('the run configuration debugs the page in a Chrome the IDE opens', () => {
  // Arrange
  const name = pageConfigName('http://localhost:3457')

  // Act
  const xml = pageRunConfigXml(name, 'http://localhost:3457/cart?a=1&b="2"')
  const profile = ideBrowserProfileName(name)

  // Assert
  expect(xml).toBe(
    [
      '<component name="ProjectRunConfigurationManager">',
      '  <configuration default="false" name="dw debug: http://localhost:3457" type="JavascriptDebugType" uri="http://localhost:3457/cart?a=1&amp;b=&quot;2&quot;">',
      '    <method v="2" />',
      '  </configuration>',
      '</component>',
      '',
    ].join('\n'),
  )
  expect(profile).toBe('JavascriptDebugType_dw_debug__http___localhost_3457')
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

// Value: protects=a header fetch would refuse to send (a line break in its value, a space in its name) is refused when the file is read, with a message that quotes nothing;
//   fails_when=such a value reaches fetch, whose own error quotes it: the credential is printed on stderr;
//   no_claim=every value a server may refuse (only what HTTP itself does not carry)
test('a header that cannot be sent is refused without quoting it', () => {
  // Arrange
  const brokenValue = path.join(folder, 'value.json')
  fs.writeFileSync(brokenValue, JSON.stringify({ Authorization: 'Bearer h-123\nh-456' }), { mode: 0o600 })
  const brokenName = path.join(folder, 'name.json')
  fs.writeFileSync(brokenName, JSON.stringify({ 'X Test': 'h-123' }), { mode: 0o600 })

  // Act
  const refusedForItsValue = failureOf(() => mcpHeaders({ DW_DEBUG_MCP_HEADERS_FILE: brokenValue }))
  const refusedForItsName = failureOf(() => mcpHeaders({ DW_DEBUG_MCP_HEADERS_FILE: brokenName }))

  // Assert
  expect(refusedForItsValue).toMatchObject({ code: 'DEBUG_AUTH' })
  expect(refusedForItsName).toMatchObject({ code: 'DEBUG_AUTH' })
  expect(`${String(refusedForItsValue)}${String(refusedForItsName)}`).not.toMatch(/h-123|h-456|X Test/)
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
