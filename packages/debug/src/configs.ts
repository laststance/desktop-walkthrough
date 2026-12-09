/**
 * Where an IDE's debugger API is and what an attach to the Debug browser looks like in each IDE:
 * the endpoint of the built-in MCP server (PhpStorm, WebStorm), its extra headers, the run
 * configuration dw writes for PhpStorm, and the launch configuration it posts to the bridge.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { DebugError, type BrowserTarget } from './backend'
import { BRIDGE_DEFAULT_PORT, JETBRAINS_DEFAULT_MCP_PORTS, STATE_FILE_MODE } from './constants'
import { isRecord } from './utils/isRecord'

export const IDE_BACKENDS = {
  phpstorm: 'jetbrains',
  webstorm: 'jetbrains',
  cursor: 'vscode-bridge',
  code: 'vscode-bridge',
} as const
export type IdeName = keyof typeof IDE_BACKENDS
export type BackendName = (typeof IDE_BACKENDS)[IdeName]

/** The settings folder's product name of each JetBrains IDE (`PhpStorm2026.3`). */
const JETBRAINS_PRODUCT_FOLDERS = { phpstorm: 'PhpStorm', webstorm: 'WebStorm' } as const
type JetBrainsIde = keyof typeof JETBRAINS_PRODUCT_FOLDERS

type Environment = Record<string, string | undefined>

/**
 * Tells whether `--ide` named an IDE dw debug knows; `cli.ts` calls it on the option's value.
 *
 * @param name - The option's value.
 * @returns
 * - `true` for `phpstorm`, `webstorm`, `cursor` and `code`
 * - `false` otherwise
 * @example
 * isIdeName('phpstorm') // => true
 * isIdeName('zed')      // => false
 */
export function isIdeName(name: string): name is IdeName {
  return Object.hasOwn(IDE_BACKENDS, name)
}

/**
 * Finds the Streamable HTTP endpoint of a JetBrains IDE's built-in MCP server; `dw debug attach` and
 * `dw doctor` call it before they connect.
 *
 * @param ide - `phpstorm` or `webstorm`.
 * @param env - The environment (`DW_DEBUG_MCP_URL` overrides everything).
 * @param settingsRoot - Where JetBrains IDEs keep their settings folders.
 * @returns
 * - `DW_DEBUG_MCP_URL` when it is set
 * - Else `http://127.0.0.1:<port>/stream`, the port being `mcpServerPort` of the newest version's
 *   `options/mcpServer.xml`, or that IDE's own default when the file names none
 * @example
 * jetbrainsEndpoint('phpstorm', {}) // => 'http://127.0.0.1:64442/stream'
 */
export function jetbrainsEndpoint(
  ide: JetBrainsIde,
  env: Environment,
  settingsRoot: string = path.join(os.homedir(), 'Library', 'Application Support', 'JetBrains'),
): string {
  const override = env['DW_DEBUG_MCP_URL']
  if (override !== undefined && override !== '') return override
  return `http://127.0.0.1:${configuredMcpPort(ide, settingsRoot) ?? JETBRAINS_DEFAULT_MCP_PORTS[ide]}/stream`
}

/** The `mcpServerPort` of the newest settings folder of `ide`, or `null` when none names one. */
function configuredMcpPort(ide: JetBrainsIde, settingsRoot: string): number | null {
  const versionFolder = new RegExp(`^${JETBRAINS_PRODUCT_FOLDERS[ide]}(\\d+)\\.(\\d+)$`)
  let folderNames: string[]
  try {
    folderNames = fs.readdirSync(settingsRoot)
  } catch {
    return null
  }
  const newestFirst = folderNames
    .flatMap((folderName) => {
      const version = versionFolder.exec(folderName)
      return version === null ? [] : [{ folderName, year: Number(version[1]), release: Number(version[2]) }]
    })
    .toSorted((left, right) => right.year - left.year || right.release - left.release)
  const newest = newestFirst[0]
  if (newest === undefined) return null
  try {
    const settings = fs.readFileSync(
      path.join(settingsRoot, newest.folderName, 'options', 'mcpServer.xml'),
      'utf8',
    )
    const port = /<option\s+name="mcpServerPort"\s+value="(\d+)"/.exec(settings)
    return port === null ? null : Number(port[1])
  } catch {
    return null
  }
}

/**
 * Reads the extra request headers for an IDE's MCP server from the file `DW_DEBUG_MCP_HEADERS_FILE`
 * names; called once per command that talks to a JetBrains IDE. The file's content is never printed.
 *
 * @param env - The environment.
 * @returns
 * - The headers when the variable names a 0600 file holding one JSON object of texts
 * - `{}` when the variable is not set
 * @throws {@link DebugError} `DEBUG_AUTH` when the file is readable by others, missing, or no such object.
 * @example
 * mcpHeaders({ DW_DEBUG_MCP_HEADERS_FILE: '/Users/me/.dw-mcp-headers.json' }) // => { Authorization: '…' }
 */
export function mcpHeaders(env: Environment): Record<string, string> {
  const file = env['DW_DEBUG_MCP_HEADERS_FILE']
  if (file === undefined || file === '') return {}
  let mode: number
  let text: string
  try {
    mode = fs.statSync(file).mode & 0o777
    text = fs.readFileSync(file, 'utf8')
  } catch {
    throw new DebugError('DEBUG_AUTH', `DW_DEBUG_MCP_HEADERS_FILE names a file that cannot be read: ${file}`)
  }
  if (mode !== STATE_FILE_MODE) {
    throw new DebugError(
      'DEBUG_AUTH',
      `DW_DEBUG_MCP_HEADERS_FILE must be readable by you alone: chmod 600 ${file} (its mode is ${mode.toString(8)})`,
    )
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    parsed = null
  }
  const headers: Record<string, string> = {}
  if (isRecord(parsed)) {
    for (const [headerName, headerValue] of Object.entries(parsed)) {
      if (typeof headerValue === 'string') headers[headerName] = headerValue
    }
  }
  if (!isRecord(parsed) || Object.keys(headers).length !== Object.keys(parsed).length) {
    // Nothing of the file is quoted: it holds a credential
    throw new DebugError(
      'DEBUG_AUTH',
      `DW_DEBUG_MCP_HEADERS_FILE must hold one JSON object of header names and text values: ${file}`,
    )
  }
  return headers
}

/**
 * The Debug MCP Bridge's address in Cursor or VS Code.
 *
 * @param env - The environment (`VSCODE_DEBUG_PORT` is the bridge's own setting).
 * @returns `http://127.0.0.1:<VSCODE_DEBUG_PORT or 7779>`.
 * @example
 * bridgeEndpoint({}) // => 'http://127.0.0.1:7779'
 */
export function bridgeEndpoint(env: Environment): string {
  const port = env['VSCODE_DEBUG_PORT']
  return `http://127.0.0.1:${port !== undefined && /^\d+$/.test(port) ? port : BRIDGE_DEFAULT_PORT}`
}

/**
 * The name of the configuration that attaches an IDE to the Debug browser on `port`.
 *
 * @example
 * chromeConfigName(9222) // => 'dw debug: Chrome 9222'
 */
export function chromeConfigName(port: number): `dw debug: Chrome ${number}` {
  return `dw debug: Chrome ${port}`
}

/**
 * Where dw writes PhpStorm's run configuration for the Debug browser on `port`.
 *
 * @example
 * chromeRunConfigFile('/abs/web', 9222) // => '/abs/web/.idea/runConfigurations/dw_debug_chrome_9222.xml'
 */
export function chromeRunConfigFile(project: string, port: number): string {
  return path.join(project, '.idea', 'runConfigurations', `dw_debug_chrome_${port}.xml`)
}

/**
 * PhpStorm's "Attach to Node.js/Chrome" run configuration for the Debug browser, as a project file.
 *
 * @param port - The Debug browser's debugging port.
 * @returns The XML of `.idea/runConfigurations/dw_debug_chrome_<port>.xml`.
 * @example
 * chromeRunConfigXml(9222) // contains 'type="ChromiumRemoteDebugType"' and 'port="9222"'
 */
export function chromeRunConfigXml(port: number): string {
  return [
    '<component name="ProjectRunConfigurationManager">',
    `  <configuration default="false" name="${chromeConfigName(port)}" type="ChromiumRemoteDebugType" factoryName="Chromium Remote" port="${port}" restartOnDisconnect="true">`,
    '    <method v="2" />',
    '  </configuration>',
    '</component>',
    '',
  ].join('\n')
}

/**
 * The launch configuration the bridge is sent to attach js-debug to the Debug browser.
 *
 * @param browser - The Debug browser's port and the address it was opened with.
 * @param project - The project folder, js-debug's `webRoot`.
 * @returns A `chrome` `attach` configuration limited to pages of the browser's origin.
 * @example
 * bridgeChromeAttachConfig({ port: 9222, url: 'http://localhost:3000/cart' }, '/abs/web')
 * // => { type: 'chrome', request: 'attach', name: 'dw debug: Chrome 9222', port: 9222,
 * //      webRoot: '/abs/web', urlFilter: 'http://localhost:3000/*' }
 */
export function bridgeChromeAttachConfig(browser: BrowserTarget, project: string): Record<string, unknown> {
  return {
    type: 'chrome',
    request: 'attach',
    name: chromeConfigName(browser.port),
    port: browser.port,
    webRoot: project,
    urlFilter: `${new URL(browser.url).origin}/*`,
  }
}
