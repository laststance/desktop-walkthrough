/**
 * Where an IDE's debugger API is and what an attach to the Debug browser looks like in each IDE:
 * the endpoint of the built-in MCP server (PhpStorm, WebStorm), its extra headers, the run
 * configuration dw writes for PhpStorm, and the launch configuration it posts to the bridge.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { DebugError } from './backend'
import { BRIDGE_DEFAULT_PORT, JETBRAINS_DEFAULT_MCP_PORTS, STATE_FILE_MODE } from './constants'
import { escapeHtml } from './utils/escapeHtml'
import { isRecord } from './utils/isRecord'

export const IDE_BACKENDS = {
  phpstorm: 'jetbrains',
  webstorm: 'jetbrains',
  cursor: 'vscode-bridge',
  code: 'vscode-bridge',
} as const
export type IdeName = keyof typeof IDE_BACKENDS
export type BackendName = (typeof IDE_BACKENDS)[IdeName]

/** The product name of each JetBrains IDE's settings and caches folders (`PhpStorm2026.3`). */
export const JETBRAINS_PRODUCT_FOLDERS = { phpstorm: 'PhpStorm', webstorm: 'WebStorm' } as const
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
 * Names the Streamable HTTP endpoint of a JetBrains IDE's built-in MCP server; `dw debug attach` and
 * `dw doctor` call it before they connect. Nothing is probed: a request to another port of the IDE
 * can break it (a POST to PhpStorm's embedded browser's port ended that browser on 2026-12-09).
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

/** A header name HTTP allows (RFC 9110 token). */
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/
/** A header value HTTP allows: visible ASCII, spaces and tabs (no line break, no NUL, nothing a request cannot carry). */
const HEADER_VALUE = /^[\t\x20-\x7e]*$/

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
  // What fetch would not send is refused here, where nothing is quoted: fetch's own error quotes the value
  const isSendable = Object.entries(headers).every(
    ([headerName, headerValue]) => HEADER_NAME.test(headerName) && HEADER_VALUE.test(headerValue),
  )
  if (!isRecord(parsed) || Object.keys(headers).length !== Object.keys(parsed).length || !isSendable) {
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
 * The name of the run configuration PhpStorm debugs the pages of `origin` with. One name per origin:
 * the IDE keeps the profile of the Chrome it opens under that name, and with it the app's login.
 *
 * @example
 * pageConfigName('http://localhost:3000') // => 'dw debug: http://localhost:3000'
 */
export function pageConfigName(origin: string): `dw debug: ${string}` {
  return `${PAGE_CONFIG_PREFIX}${origin}`
}

/** What the name of every run configuration dw writes begins with. */
const PAGE_CONFIG_PREFIX = 'dw debug: '

/**
 * Where dw has PhpStorm write its run configuration for a page: one file per project, whatever the page.
 *
 * @example
 * pageRunConfigFile('/abs/web') // => '/abs/web/.idea/runConfigurations/dw_debug_page.xml'
 */
export function pageRunConfigFile(project: string): string {
  return path.join(project, '.idea', 'runConfigurations', 'dw_debug_page.xml')
}

/**
 * PhpStorm's "JavaScript Debug" run configuration for a page, as a project file. Started, the IDE
 * opens a Chrome of its own on that address and debugs it (its "Attach to Node.js/Chrome" type
 * attaches to a port but never pauses a page: seen on PhpStorm 2026.3.1).
 *
 * @param configName - The run configuration's name ({@link pageConfigName}).
 * @param url - The page's address.
 * @returns The XML of `.idea/runConfigurations/dw_debug_page.xml`.
 * @example
 * pageRunConfigXml('dw debug: http://localhost:3000', 'http://localhost:3000/cart')
 * // contains 'type="JavascriptDebugType"' and 'uri="http://localhost:3000/cart"'
 */
export function pageRunConfigXml(configName: string, url: string): string {
  return pageRunConfigText(escapeHtml(configName), escapeHtml(url))
}

/** The one shape dw writes, for a name and an address that are escaped already. */
function pageRunConfigText(escapedName: string, escapedUrl: string): string {
  return [
    '<component name="ProjectRunConfigurationManager">',
    `  <configuration default="false" name="${escapedName}" type="JavascriptDebugType" uri="${escapedUrl}">`,
    '    <method v="2" />',
    '  </configuration>',
    '</component>',
    '',
  ].join('\n')
}

/**
 * Whose a run configuration file is, read from its content; `jetbrains.ts` asks before it overwrites
 * or deletes `.idea/runConfigurations/dw_debug_page.xml`.
 *
 * @param xml - The file's content.
 * @param configName - The run configuration the caller is about to start (`''` when it only deletes).
 * @returns
 * - `dw`: exactly what dw writes, for whatever page: dw may overwrite and delete it
 * - `changed`: the configuration named `configName` with something added or changed in the IDE:
 *   its address may follow the page, the rest is the user's
 * - `foreign`: anything else: dw leaves it alone
 * @example
 * pageRunConfigKind(pageRunConfigXml('dw debug: http://localhost:3000', 'http://localhost:3000/'), '') // => 'dw'
 */
export function pageRunConfigKind(xml: string, configName: string): 'dw' | 'changed' | 'foreign' {
  const opening = /<configuration\b[^>]*>/.exec(xml)?.[0] ?? ''
  const escapedName = /\bname="([^"]*)"/.exec(opening)?.[1]
  const escapedUrl = /\buri="([^"]*)"/.exec(opening)?.[1]
  if (escapedName === undefined || escapedUrl === undefined) return 'foreign'
  const isAsWritten =
    escapedName.startsWith(escapeHtml(PAGE_CONFIG_PREFIX)) &&
    xml === pageRunConfigText(escapedName, escapedUrl)
  if (isAsWritten) return 'dw'
  return escapedName === escapeHtml(configName) ? 'changed' : 'foreign'
}

/**
 * Whether a run configuration file is exactly what dw writes for the configuration `configName` (for
 * whatever address of its page): the one file dw may delete when that configuration's session ends.
 *
 * @example
 * isPageRunConfigOf(pageRunConfigXml('dw debug: http://localhost:3000', 'http://localhost:3000/a'), 'dw debug: http://localhost:3000') // => true
 */
export function isPageRunConfigOf(xml: string, configName: string): boolean {
  return (
    pageRunConfigKind(xml, configName) === 'dw' &&
    /<configuration\b[^>]*\bname="([^"]*)"/.exec(xml)?.[1] === escapeHtml(configName)
  )
}

/**
 * A run configuration with its page address replaced and everything else as it is: what the user
 * added to dw's configuration in the IDE stays when the page's address changes.
 *
 * @example
 * withPageAddress(xml, 'http://localhost:3000/cart') // the same XML, uri="http://localhost:3000/cart"
 */
export function withPageAddress(xml: string, url: string): string {
  return xml.replace(
    /(<configuration\b[^>]*\buri=")[^"]*(")/,
    (_whole, before: string, after: string) => `${before}${escapeHtml(url)}${after}`,
  )
}

/**
 * The last folder of the profile PhpStorm gives the Chrome it opens for a JavaScript Debug run
 * configuration; `scripts/dw` finds that Chrome's process by it.
 *
 * @param configName - The run configuration's name.
 * @returns `JavascriptDebugType_` and the name with every character that is no letter or digit as `_`.
 * @example
 * ideBrowserProfileName('dw debug: http://localhost:3457') // => 'JavascriptDebugType_dw_debug__http___localhost_3457'
 */
export function ideBrowserProfileName(configName: string): `JavascriptDebugType_${string}` {
  return `JavascriptDebugType_${configName.replace(/[^A-Za-z0-9]/g, '_')}`
}

/**
 * The name of the launch configuration that attaches the bridge's editor to the Debug browser on `port`.
 *
 * @example
 * chromeConfigName(9222) // => 'dw debug: Chrome 9222'
 */
export function chromeConfigName(port: number): `dw debug: Chrome ${number}` {
  return `dw debug: Chrome ${port}`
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
export function bridgeChromeAttachConfig(
  browser: { port: number; url: string },
  project: string,
): Record<string, unknown> {
  return {
    type: 'chrome',
    request: 'attach',
    name: chromeConfigName(browser.port),
    port: browser.port,
    webRoot: project,
    urlFilter: `${new URL(browser.url).origin}/*`,
  }
}
