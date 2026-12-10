/**
 * CLI entry point compiled into `packages/debug/dist/debug.mjs`: the part of `dw debug` that talks
 * to an IDE, keeps the state files and builds Markdown. `scripts/dw` (`cmd_debug`) runs it as
 * `node debug.mjs <subcommand> …` with `DW_DEBUG_STATE_DIR` set, after its own gate; the screen
 * (windows, `screencapture`, Chrome's launch) and the HUD (`dw explain`, `dw note`) stay in `scripts/dw`.
 *
 * Subcommands that `scripts/dw` reads print one JSON object: `tools`, `browser-plan`, `layout`,
 * `show`, `show-markdown`. The others print the lines the user sees. A failure prints
 * `dw: DEBUG_<CODE> <what and how to fix it>` on standard error and exits 1.
 */
import fs from 'node:fs'
import path from 'node:path'
import { parseArgs, type ParseArgsOptionsConfig } from 'node:util'

import { maskSecrets } from '../../../hooks/secrets'
import {
  DebugError,
  LeftBreakpointsError,
  type Breakpoint,
  type BrowserTarget,
  type DebuggerBackend,
  type Frame,
  type SessionState,
  type SessionStatus,
  type SourcePosition,
} from './backend'
import { BridgeBackend, refuseSecondBridgeSession } from './bridge'
import { browserSocket, firstFreePort, goToPage, isPortFree, setCookie, waitForBrowser } from './cdp'
import {
  bridgeEndpoint,
  ideBrowserProfileName,
  jetbrainsEndpoint,
  IDE_BACKENDS,
  isIdeName,
  mcpHeaders,
  isPageRunConfigOf,
  pageConfigName,
  pageRunConfigFile,
  type IdeName,
} from './configs'
import {
  BROWSER_FIRST_PORT,
  BROWSER_LAST_PORT,
  BROWSER_START_WAIT_MS,
  DEFAULT_CHROME_APP,
  END_BUDGET_MS,
  FAILED_START_OUTPUT_LINES,
  IDE_BROWSER_OWN_CLOSE_WAIT_MS,
  SOURCE_MAX_BYTES,
  LAYOUT_BROWSER_DEFAULT_PERCENT,
  LAYOUT_MAX_PERCENT,
  LAYOUT_MIN_PERCENT,
  LAYOUT_NOTE_DEFAULT_PERCENT,
  NOTE_MEANING_MAX_BYTES,
  WAIT_DEFAULT_SECONDS,
  WAIT_MAX_SECONDS,
} from './constants'
import { closeLeftoverIdeBrowser, realHost, type IdeBrowserHost, type IdeBrowserProfile } from './ideBrowser'
import { JetBrainsBackend, missingFromToolset } from './jetbrains'
import { debugLayout } from './layout'
import { McpClient } from './mcp'
import { noteMarkdown, pageMarkdown, type PauseSnapshot } from './pausePage'
import {
  DebugState,
  withDebuggerSession,
  type BrowserRecord,
  type OwnBreakpoint,
  type PauseRecord,
  type SessionRecord,
  type StoredSession,
} from './state'
import { isProcessAlive } from './utils/isProcessAlive'
import { isRecord } from './utils/isRecord'
import { isSameFile } from './utils/isSameFile'
import { readNumber } from './utils/readNumber'
import { readString } from './utils/readString'
import { waitRequestTimeout } from './utils/waitRequestTimeout'
import { chooseValues, splitValues, valueLine } from './values'

/** A command called the wrong way: printed as `dw: <message>`, without a `DEBUG_` code. */
class UsageError extends Error {}

type Context = {
  state: DebugState
  env: Record<string, string | undefined>
  /** One line for the user (or the JSON `scripts/dw` reads), on standard output. */
  print: (line: string) => void
  /** One line on standard error. */
  warn: (line: string) => void
}

/** Exit statuses, as `SKILL.md` lists them for every dw command. */
const EXIT_DONE = 0
const EXIT_FAILED = 1
const EXIT_NOT_YET = 75

const SESSION_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*$/
/** How long `dw doctor` gives each IDE to answer: it must stay quick when none runs. */
const DOCTOR_TIMEOUT_MS = 2_000

// ---- arguments -------------------------------------------------------------------------------

/** The options and positionals of one subcommand; an option it does not take is a usage error. */
function parsed(command: string, args: string[], options: ParseArgsOptionsConfig) {
  try {
    return parseArgs({ args, options, allowPositionals: true, strict: true })
  } catch (error) {
    throw new UsageError(`debug ${command}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

function textOption(values: Record<string, unknown>, name: string): string | undefined {
  const value = values[name]
  return typeof value === 'string' ? value : undefined
}

function requiredOption(command: string, values: Record<string, unknown>, name: string): string {
  const value = textOption(values, name)
  if (value === undefined || value === '') throw new UsageError(`debug ${command}: --${name} is required`)
  return value
}

/** A whole number option within `[least, most]`; without the option, `fallback`, or a usage error when there is none. */
function numberOption(
  command: string,
  values: Record<string, unknown>,
  name: string,
  range: { least: number; most: number; fallback?: number },
): number {
  const text = textOption(values, name)
  if (text === undefined && range.fallback !== undefined) return range.fallback
  const number = text !== undefined && /^\d+$/.test(text) ? Number(text) : Number.NaN
  if (!(number >= range.least && number <= range.most)) {
    throw new UsageError(
      `debug ${command}: --${name} takes a whole number from ${range.least} to ${range.most}`,
    )
  }
  return number
}

// ---- sessions and backends -------------------------------------------------------------------

/** The session a command works on, with its debugger session; refused with `DEBUG_STATE` for an unknown name or a record without one. */
function requireSession(
  context: Context,
  name: string | undefined,
): { name: string; session: SessionRecord } {
  return { name: name ?? '', session: context.state.attachedSession(name ?? '') }
}

/** The backend of a session's IDE, connected and checked. */
async function connectedBackend(
  target: Pick<SessionRecord, 'ide' | 'project' | 'endpoint'>,
  env: Context['env'],
): Promise<DebuggerBackend> {
  const backend: DebuggerBackend =
    IDE_BACKENDS[target.ide] === 'jetbrains'
      ? new JetBrainsBackend({
          ...target,
          // The headers file is for the address this environment names: a session recorded on another
          // address is reconnected without them
          headers: target.endpoint === endpointOf(target.ide, env) ? mcpHeaders(env) : {},
        })
      : new BridgeBackend(target)
  // Before connect: an IDE that fails the check after it opened the session is let go of too
  openedAtIde.push(backend)
  await backend.connect()
  return backend
}

/** What this command opened at an IDE (an MCP session per backend or client): `main` lets go of it at the end. */
const openedAtIde: { close(): Promise<void> }[] = []

function endpointOf(ide: IdeName, env: Context['env']): string {
  return ide === 'phpstorm' || ide === 'webstorm' ? jetbrainsEndpoint(ide, env) : bridgeEndpoint(env)
}

/** A file as the commands print it: relative to the project where it lies inside it. */
function shownFile(project: string, file: string): string {
  const relative = path.relative(project, file)
  const shown = relative === '' || relative.startsWith('..') || path.isAbsolute(relative) ? file : relative
  // A script the debugger names by its address (the backends hand it on as a path that still holds
  // `https:/…`): without its query, which may carry a signature
  return /https?:\/{1,2}/i.test(shown) ? shown.replace(/[?#].*$/, '') : shown
}

function isSamePlace(left: SourcePosition, right: SourcePosition): boolean {
  return left.line === right.line && isSameFile(left.filePath, right.filePath)
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000)
}

// ---- the Debug browser -----------------------------------------------------------------------

/** The recorded Debug browser while its process lives; `null` when none was opened or it has quit. */
function runningBrowser(context: Context): BrowserRecord | null {
  const browser = context.state.browser()
  return browser !== null && isProcessAlive(browser.pid) ? browser : null
}

async function browserPlan(context: Context, args: string[]): Promise<number> {
  const { values } = parsed('browser', args, {
    url: { type: 'string' },
    port: { type: 'string' },
    chrome: { type: 'string' },
  })
  const url = requiredOption('browser', values, 'url')
  if (!isWebAddress(url)) {
    throw new UsageError(
      `debug browser: ${url} is no http(s) address (write it whole: http://localhost:3000/)`,
    )
  }
  const recorded = runningBrowser(context)
  if (recorded !== null && recorded.owner === 'ide') {
    // A second browser would take the record: show would picture it, the cookie would go into it,
    // and the IDE would go on debugging the first
    throw new DebugError(
      'DEBUG_BROWSER',
      `the Debug browser is the Chrome an IDE opened for a session (port ${recorded.port}): dw debug browser is for Cursor and VS Code`,
    )
  }
  // A Debug browser dw opened that still answers is used again: nothing is started
  if (recorded !== null && recorded.owner === 'dw' && (await browserSocket(recorded.port)) !== null) {
    if (URL.canParse(recorded.url) && new URL(recorded.url).origin !== new URL(url).origin) {
      // Named again as if it had opened the new address, it would leave the session on the old one
      // The origins alone: an address may carry a token in its query
      throw new DebugError(
        'DEBUG_BROWSER',
        `the Debug browser runs on ${new URL(recorded.url).origin} (port ${recorded.port}): dw debug end first, then open the page of ${new URL(url).origin}`,
      )
    }
    context.print(JSON.stringify({ reuse: true, ...recorded }))
    return EXIT_DONE
  }
  const askedPort = textOption(values, 'port')
  let port: number | null
  if (askedPort === undefined) {
    port = await firstFreePort(BROWSER_FIRST_PORT, BROWSER_LAST_PORT)
    if (port === null) {
      throw new DebugError(
        'DEBUG_BROWSER',
        `every port from ${BROWSER_FIRST_PORT} to ${BROWSER_LAST_PORT} is in use: name a free one with --port`,
      )
    }
  } else {
    port = numberOption('browser', values, 'port', { least: 1024, most: 65535 })
    if (!(await isPortFree(port))) {
      throw new DebugError(
        'DEBUG_BROWSER',
        `port ${port} is in use: name another with --port, or leave --port out`,
      )
    }
  }
  const app = textOption(values, 'chrome') ?? DEFAULT_CHROME_APP
  if (!fs.existsSync(app))
    throw new DebugError('DEBUG_BROWSER', `no Chrome at ${app}: name one with --chrome <path to .app>`)
  context.print(JSON.stringify({ reuse: false, port, profile: context.state.profileDir, url, app }))
  return EXIT_DONE
}

async function browserRecord(context: Context, args: string[]): Promise<number> {
  const { values } = parsed('browser', args, {
    pid: { type: 'string' },
    port: { type: 'string' },
    url: { type: 'string' },
    owner: { type: 'string' },
    profile: { type: 'string' },
    session: { type: 'string' },
  })
  const browser: BrowserRecord = {
    pid: numberOption('browser', values, 'pid', { least: 1, most: Number.MAX_SAFE_INTEGER }),
    port: numberOption('browser', values, 'port', { least: 1, most: 65535 }),
    // A Chrome an IDE opened has a profile of the IDE's; the one dw opens has dw's
    profile: textOption(values, 'profile') ?? context.state.profileDir,
    url: requiredOption('browser', values, 'url'),
    owner: textOption(values, 'owner') === 'ide' ? 'ide' : 'dw',
  }
  const session = textOption(values, 'session')
  if (browser.owner === 'ide' && session === undefined)
    throw new UsageError('debug browser-record: --owner ide needs --session <name>')
  context.state.locked(() => {
    if (session !== undefined) {
      // The Chrome an IDE opened belongs to its session: a cookie for that session's page goes there
      const stored = context.state.storedSession(session)
      const { pid, port, profile } = browser
      context.state.updateSession(session, () => ({ ...stored, ideBrowser: { pid, port, profile } }))
    }
    // browser.json stays the Debug browser: the one recorded last
    context.state.saveBrowser(browser)
  })
  return EXIT_DONE
}

/**
 * `browser-go --port <port> --url <url>`: takes the Debug browser dw opened, which `dw debug browser`
 * uses again for another page of its origin, to that page, and records the page's address. `scripts/dw`
 * (`debug_browser`) runs it after it checked that the recorded process still owns that port. The
 * browser's own tabs say where it is: a tab already on that page is left as it is (going there again
 * would reload it), and the recorded address only picks the tab dw opened among several of the origin.
 *
 * @example
 * ```sh
 * node debug.mjs browser-go --port 9222 --url http://localhost:3457/cart
 * ```
 */
async function browserGo(context: Context, args: string[]): Promise<number> {
  const { values } = parsed('browser', args, { port: { type: 'string' }, url: { type: 'string' } })
  const port = numberOption('browser', values, 'port', { least: 1, most: 65535 })
  const url = requiredOption('browser', values, 'url')
  const recorded = context.state.browser()
  await goToPage(port, url, recorded?.port === port ? recorded.url : undefined)
  context.state.locked(() => {
    const current = context.state.browser()
    // Recorded with its new address while the record still names this browser
    if (current?.port === port) context.state.saveBrowser({ ...current, url })
  })
  return EXIT_DONE
}

async function browserWait(_context: Context, args: string[]): Promise<number> {
  const { values } = parsed('browser', args, { port: { type: 'string' } })
  await waitForBrowser(
    numberOption('browser', values, 'port', { least: 1, most: 65535 }),
    BROWSER_START_WAIT_MS,
  )
  return EXIT_DONE
}

/**
 * `cookie-target --url <url> [--session <name>]`: prints, once, the browser a cookie for `url` goes to
 * (`{"pid":…,"port":…,"profile":"…"}`). `scripts/dw` (`debug_cookie`) checks that this process still
 * listens on that port as a Chrome on that profile, then has {@link cookie} send to that port alone.
 *
 * @example
 * ```sh
 * node debug.mjs cookie-target --url http://localhost:3457/login   # {"pid":4301,"port":41234,"profile":"…"}
 * ```
 */
async function cookieTarget(context: Context, args: string[]): Promise<number> {
  const { values } = parsed('cookie', args, { url: { type: 'string' }, session: { type: 'string' } })
  const { pid, port, profile } = cookieBrowser(
    context,
    requiredOption('cookie', values, 'url'),
    textOption(values, 'session'),
  )
  context.print(JSON.stringify({ pid, port, profile }))
  return EXIT_DONE
}

/**
 * A browser a cookie can go to: the Chrome a session's IDE opened, or the Debug browser dw opened
 * (`name: null`). `browser: null`: the session's IDE opened a Chrome and `dw debug attach` did not find it.
 */
type CookieCandidate = {
  name: string | null
  origin: string | null
  browser: Pick<BrowserRecord, 'pid' | 'port' | 'profile'> | null
}

/**
 * The browser of the app a cookie is for. With page sessions in two projects there are two such
 * Chromes, and `browser.json` names only the one recorded last: a cookie (it may be a credential)
 * must not go to the other app's.
 *
 * @param url - The cookie's address: its origin picks the session whose page has that origin.
 * @param sessionName - `--session`: that session's browser, whatever the address.
 * @returns The chosen browser: the named session's; else the one candidate whose page has the
 *   origin of `url`; else the only candidate. A session whose IDE opens a Chrome that dw knows
 *   nothing of (attach did not find it, or did not finish) is a candidate too, so its cookie never
 *   goes to another one's.
 * @throws {@link DebugError} `DEBUG_BROWSER` when no browser is known, when the named session has
 *   none, when the Chrome of the session the cookie is for was not found, or when several are and
 *   none or more than one has the origin of `url` (the message lists each with its origin and asks
 *   for `--session <name>`); `DEBUG_STATE` for an unknown session.
 * @example
 * ```ts
 * cookieBrowser(context, 'http://localhost:3457/login', undefined) // the Chrome of the session on http://localhost:3457
 * ```
 */
function cookieBrowser(
  context: Context,
  url: string,
  sessionName: string | undefined,
): Pick<BrowserRecord, 'pid' | 'port' | 'profile'> {
  const recorded = context.state.browser()
  const dwBrowser = recorded?.owner === 'dw' ? recorded : null
  if (sessionName !== undefined) {
    const session = context.state.attachedSession(sessionName)
    const ideBrowser = ideBrowserOf(session, recorded)
    if (ideBrowser !== null) return ideBrowser
    if (session.ideBrowserProfile !== null) throw chromeNotFound(sessionName)
    // Cursor and VS Code debug their page in the Debug browser dw opened
    if (session.backend === 'vscode-bridge' && session.pageUrl !== null && dwBrowser !== null)
      return dwBrowser
    throw new DebugError(
      'DEBUG_BROWSER',
      `session "${sessionName}" has no browser dw knows of: name the session of the page the cookie is for`,
    )
  }
  const candidates: CookieCandidate[] = [
    // Every record of a session whose IDE opens a Chrome of its own, also one whose Chrome dw debug
    // attach did not find and one whose attach did not finish (no debugger session): left out, the
    // cookie for its page would go to the only other browser
    ...Object.entries(context.state.records()).flatMap(([name, session]) =>
      session.ideBrowser === null && session.ideBrowserProfile === null
        ? []
        : [{ name, origin: webOrigin(session.pageUrl), browser: ideBrowserOf(session, recorded) }],
    ),
    ...(dwBrowser === null ? [] : [{ name: null, origin: webOrigin(dwBrowser.url), browser: dwBrowser }]),
  ]
  const asked = webOrigin(url)
  const matching = candidates.filter((candidate) => candidate.origin !== null && candidate.origin === asked)
  // The browser of the app the address belongs to; else the one browser there is
  const chosen = matching.length === 1 ? matching[0] : candidates.length === 1 ? candidates[0] : undefined
  if (chosen !== undefined) {
    // Its session's Chrome was not found: the cookie waits for it, and goes to no other browser
    if (chosen.browser === null) throw chromeNotFound(chosen.name ?? '')
    return chosen.browser
  }
  if (candidates.length === 0) {
    throw new DebugError(
      'DEBUG_BROWSER',
      'no Debug browser runs: dw debug browser <url> first (for PhpStorm, dw debug attach a page session: the Chrome it opens is one)',
    )
  }
  // The origins alone: an address may carry a token in its query
  const listed = candidates
    .map(
      (candidate) =>
        `${candidate.name ?? 'the Debug browser dw opened'} (${candidate.origin ?? 'no web address'})`,
    )
    .join(', ')
  throw new DebugError(
    'DEBUG_BROWSER',
    `${asked ?? 'that address'} is the page of ${matching.length === 0 ? 'none' : 'more than one'} of the ${candidates.length} Debug browsers: ${listed}: name the session the cookie is for with --session <name>`,
  )
}

/**
 * The Chrome a session's IDE opened, as dw knows it: the one in the session's record, else the one
 * `browser.json` names as an IDE's on the session's profile. A dw before this record kept an IDE's
 * Chrome in `browser.json` alone, so a session attached with it still takes its cookie after an
 * update. {@link cookieBrowser} asks it; `scripts/dw` then checks that the process still listens.
 *
 * @param session - The session's record.
 * @param recorded - What `browser.json` names, or `null` without one.
 * @returns
 * - The Chrome (its process, its debugging port, its profile folder)
 * - `null` when dw knows none for the session
 * @example
 * ideBrowserOf({ ...session, ideBrowser: null, ideBrowserProfile: 'JavascriptDebugType_dw_debug__http___localhost_3000' }, null) // => null
 */
function ideBrowserOf(
  session: StoredSession,
  recorded: BrowserRecord | null,
): Pick<BrowserRecord, 'pid' | 'port' | 'profile'> | null {
  if (session.ideBrowser !== null) return session.ideBrowser
  return recorded?.owner === 'ide' && isIdeBrowserOf(session, recorded) ? recorded : null
}

/**
 * The failure of a cookie for a session whose IDE opens a Chrome that dw knows nothing of:
 * `dw debug attach` did not find it (attach said so then), or the attach did not finish.
 * {@link cookieBrowser} refuses with it where the cookie would otherwise go to another session's
 * browser.
 *
 * @param sessionName - The session the cookie is for.
 * @example
 * throw chromeNotFound('fe') // DEBUG_BROWSER the cookie is for session "fe", and dw knows no Chrome of it (…): …
 */
function chromeNotFound(sessionName: string): DebugError {
  return new DebugError(
    'DEBUG_BROWSER',
    `the cookie is for session "${sessionName}", and dw knows no Chrome of it (its attach did not find the one its IDE opened, or did not finish): dw debug end ${sessionName}, then dw debug attach it again`,
  )
}

/**
 * The origin of a web address, for {@link cookieBrowser}: the origins it compares and the only part of
 * an address it prints.
 *
 * @returns The origin; `null` for no address or one that is no http(s) address.
 * @example
 * webOrigin('http://localhost:3457/login?next=/cart') // => 'http://localhost:3457'
 * webOrigin('about:blank')                            // => null
 */
function webOrigin(address: string | null): string | null {
  return address !== null && isWebAddress(address) ? new URL(address).origin : null
}

/**
 * `cookie <name>[=<value>] --url <url> --port <port>`: sets one cookie in the Chrome on `port`, the one
 * `scripts/dw` checked after {@link cookieTarget} named it. No record is read again here. Without
 * `=<value>` the value is read from standard input, so a credential is no argument of this process.
 */
async function cookie(context: Context, args: string[]): Promise<number> {
  const { values, positionals } = parsed('cookie', args, {
    url: { type: 'string' },
    port: { type: 'string' },
    pid: { type: 'string' },
  })
  const typed = positionals[0] ?? ''
  const separator = typed.indexOf('=')
  const name = separator === -1 ? typed : typed.slice(0, separator)
  if (name === '')
    throw new UsageError('usage: dw debug cookie <name>[=<value>] --url <url> [--session <name>]')
  const url = requiredOption('cookie', values, 'url')
  const port = numberOption('cookie', values, 'port', { least: 1, most: 65535 })
  // The name alone: the value comes on standard input, where `scripts/dw` hands it on
  const value = separator === -1 ? fs.readFileSync(0, 'utf8') : typed.slice(separator + 1)
  if (separator === -1 && value === '') throw new UsageError('debug cookie: no value came on standard input')
  // The process the shell checked on that port: the browser that answers there must be that one
  const browserPid =
    textOption(values, 'pid') === undefined
      ? undefined
      : numberOption('cookie', values, 'pid', { least: 1, most: Number.MAX_SAFE_INTEGER })
  await setCookie(port, { name, value, url }, browserPid === undefined ? {} : { browserPid })
  // The value is never printed: it may be a credential
  context.print(`debug cookie: ${name} set for ${URL.canParse(url) ? new URL(url).origin : 'that address'}`)
  return EXIT_DONE
}

// ---- layout ----------------------------------------------------------------------------------

/**
 * Plans the frames of `dw debug layout`, or records them once the windows took them.
 *
 * `scripts/dw` (`debug_layout`) runs it twice with the same screen: first without `--record`, for the
 * frames it places the windows at; then with `--record` once every window took its frame, which keeps
 * them in `layout.json` (the Note's anchor). A layout that was not applied (the gate ended the
 * command, or a window kept its own size) never reaches `layout.json`: the one before stays.
 *
 * @example
 * ```sh
 * node debug.mjs layout --width 1728 --height 1117 --top 33 --dock 0           # prints the frames as JSON
 * node debug.mjs layout --width 1728 --height 1117 --top 33 --dock 0 --record  # keeps them in layout.json
 * ```
 */
async function layout(context: Context, args: string[]): Promise<number> {
  const { values } = parsed('layout', args, {
    width: { type: 'string' },
    height: { type: 'string' },
    top: { type: 'string' },
    dock: { type: 'string' },
    browser: { type: 'string' },
    note: { type: 'string' },
    record: { type: 'boolean' },
  })
  const pixels = { least: 0, most: 100_000, fallback: 0 }
  const percent = { least: LAYOUT_MIN_PERCENT, most: LAYOUT_MAX_PERCENT }
  const frames = debugLayout({
    width: numberOption('layout', values, 'width', pixels),
    height: numberOption('layout', values, 'height', pixels),
    top: numberOption('layout', values, 'top', pixels),
    dock: numberOption('layout', values, 'dock', pixels),
    browserPercent: numberOption('layout', values, 'browser', {
      ...percent,
      fallback: LAYOUT_BROWSER_DEFAULT_PERCENT,
    }),
    notePercent: numberOption('layout', values, 'note', {
      ...percent,
      fallback: LAYOUT_NOTE_DEFAULT_PERCENT,
    }),
  })
  // The windows took these frames: the Note goes under the browser from now on
  if (values['record'] === true) {
    context.state.saveLayout(frames)
    return EXIT_DONE
  }
  const [, , browserWidth, browserHeight] = frames.browser
  const [, , ideWidth, ideHeight] = frames.ide
  context.print(
    JSON.stringify({
      ...frames,
      line: `debug layout: browser ${browserWidth}x${browserHeight} | note under it | ide ${ideWidth}x${ideHeight}`,
    }),
  )
  return EXIT_DONE
}

// ---- attach ----------------------------------------------------------------------------------

async function attach(context: Context, args: string[]): Promise<number> {
  const usage =
    'usage: dw debug attach <name> --ide phpstorm|webstorm|cursor|code --project <dir> --config <name>|@chrome [--url <url>] [--break <file>:<line>]... [--hold-limit SECONDS]'
  const { values, positionals } = parsed('attach', args, {
    ide: { type: 'string' },
    project: { type: 'string' },
    config: { type: 'string' },
    url: { type: 'string' },
    break: { type: 'string', multiple: true },
    'hold-limit': { type: 'string' },
  })
  const name = positionals[0]
  const ide = textOption(values, 'ide')
  if (name === undefined || !SESSION_NAME.test(name) || ide === undefined || !isIdeName(ide))
    throw new UsageError(usage)
  const project = path.resolve(requiredOption('attach', values, 'project'))
  const config = requiredOption('attach', values, 'config')
  if (!fs.statSync(project, { throwIfNoEntry: false })?.isDirectory()) {
    throw new UsageError(`debug attach: --project is no folder: ${project}`)
  }
  const holdLimit =
    textOption(values, 'hold-limit') === undefined
      ? null
      : numberOption('attach', values, 'hold-limit', { least: 1, most: 86_400 })
  const isJetBrains = IDE_BACKENDS[ide] === 'jetbrains'
  const page = config === '@chrome' ? pageOf(context, textOption(values, 'url'), isJetBrains) : null
  // Checked before the IDE hears of anything: one bad point starts no session
  const asked = values['break']
  const points = (Array.isArray(asked) ? asked : []).map((typed) => pointOf(project, String(typed)))
  const target = { ide, project, endpoint: endpointOf(ide, context.env) }
  // PhpStorm runs a page in dw's run configuration of the page's origin, written to one file per project,
  // in a Chrome on that configuration's profile: named in the record at once, so cleanup finds them
  const pageRuns = isJetBrains && page !== null ? pageConfigName(new URL(page.url).origin) : null
  const claimed: StoredSession = {
    ...target,
    backend: IDE_BACKENDS[ide],
    sessionId: null,
    // The record is this attach's own until its session is in it: dw debug end leaves it while this process runs
    attachPid: process.pid,
    config: pageRuns ?? config,
    wroteConfig: pageRuns === null ? null : pageRunConfigFile(project),
    ideBrowserProfile: pageRuns === null ? null : ideBrowserProfileName(pageRuns),
    ideBrowser: null,
    pageUrl: page?.url ?? null,
    holdLimit,
    breakpoints: [],
    pause: null,
  }
  claimSession(context, name, claimed)
  try {
    const backend = await connectedBackend(target, context.env)
    if (pageRuns !== null) {
      // Asked before anything is closed: a Chrome on this configuration's profile may be the one the
      // user debugs in right now, having started the configuration in the IDE themselves
      if (await backend.isRunning(pageRuns)) {
        throw new DebugError(
          'DEBUG_STATE',
          `"${pageRuns}" runs in the IDE already: stop it there, then run this command again (dw ends what it started, so it starts its own)`,
        )
      }
      // A Chrome an earlier session left on this configuration's profile stops the IDE at a dialog: looked
      // for among the caches of this IDE alone (another IDE's Chrome on that name may be one the user debugs in)
      const leftover = await closeLeftoverIdeBrowser(
        { name: ideBrowserProfileName(pageRuns), ide },
        { host: ideBrowserHost(context.env) },
      )
      if (leftover === 'closed') {
        context.warn(
          'debug attach: a Chrome of an earlier debug session was still open on this configuration: closed',
        )
      }
    }
    // Set before the session starts: a breakpoint the IDE knows at the start is bound for certain, one
    // added to code that is loaded already was seen not to pause (PhpStorm 2026.3.1, a page's first lines)
    const placed = await placeBreakpoints(backend, [], points)
    // Recorded before the start: the breakpoints of an attach killed while it waits are taken back by dw debug end
    context.state.updateSession(name, (stored) => ({
      ...(stored ?? claimed),
      breakpoints: placed.set.map(asOwnBreakpoint),
    }))
    if (isJetBrains) {
      // The tool call waits for a person when the IDE asks: said before the wait, so the agent can say it on
      context.warn(
        'debug attach: the IDE may ask in a dialog ("Confirm Command Execution") to allow this run configuration: press Allow there (brave mode in Settings | Tools | MCP Server stops the question)',
      )
    }
    const started = await (
      page === null
        ? backend
            .start(config)
            .then((answer) => ({ ...answer, config, wroteConfig: null, ideBrowserProfile: null }))
        : backend.startBrowserDebug(page, project)
    ).catch(async (error: unknown) => {
      // No session: the breakpoints set for it go again
      await takeBack(context, backend, placed.set, project)
      throw error
    })
    if (started.state === 'failed_to_start') {
      await takeBack(context, backend, placed.set, project)
      // The backend deleted the file it wrote; one that is still there was changed since, and is the user's
      if (started.wroteConfig !== null) {
        context.warn(
          `debug attach: ${shownFile(project, started.wroteConfig)} stays (it was changed since dw wrote it)`,
        )
      }
      const output = (started.output ?? '')
        .trim()
        .split(/\r?\n/)
        .slice(0, FAILED_START_OUTPUT_LINES)
        .join('\n')
      throw new DebugError(
        'DEBUG_CONFIG',
        `"${started.config}" failed to start${output === '' ? '' : `:\n${maskSecrets(output)}`}`,
      )
    }
    // Written back also when the record is gone by now (a dw debug end after this process was taken
    // for dead): the session runs, and only its record ends it
    context.state.updateSession(name, (stored) => {
      const attached: StoredSession = {
        ...(stored ?? claimed),
        sessionId: started.sessionId,
        config: started.config,
        wroteConfig: started.wroteConfig,
        ideBrowserProfile: started.ideBrowserProfile,
      }
      // The session is in the record: no attach owns it any more
      delete attached.attachPid
      return attached
    })
    context.print(`debug attach: ${name} ${started.state} (${ide}, ${started.config})`)
    printPlaced(context, points, placed.users)
    return EXIT_DONE
  } catch (error) {
    // No session came of it, and what this attach set in the IDE went again above: its record goes,
    // while it still is this attach's claim (a record another attach took under the name since stays)
    context.state.updateSession(name, (stored) =>
      stored === undefined || stored.attachPid === process.pid ? null : stored,
    )
    throw error
  }
}

/**
 * Takes a session's name for an attach before the IDE hears of anything, in one locked step: every
 * refusal that reads the other sessions runs, then the record is written without a debugger session.
 * Two attaches at once can then never both pass a refusal, and one that is killed while it waits at
 * the IDE leaves a record that `dw debug end <name>` cleans up after.
 *
 * @param claimed - The record as it is written: `sessionId` is `null`.
 * @throws {@link DebugError} `DEBUG_STATE` when the name is taken, the bridge's one session is in use,
 *   a session runs the same run configuration or the same page origin, or a page session of the
 *   project exists (dw keeps one page run configuration file per project).
 */
function claimSession(context: Context, name: string, claimed: StoredSession): void {
  const { ide, project } = claimed
  const isPage = claimed.pageUrl !== null
  context.state.locked(() => {
    const sessions = context.state.records()
    if (sessions[name] !== undefined) {
      throw new DebugError('DEBUG_STATE', `a session named "${name}" exists: dw debug end ${name} first`)
    }
    if (claimed.backend !== 'jetbrains') refuseSecondBridgeSession(sessions)
    else {
      // The IDE has one session per run configuration, and one Chrome per page origin: a second
      // session of dw's on either would be handed the first one's, and would end it
      const runs = claimed.config
      const sharing = Object.entries(sessions).find(
        ([, other]) =>
          other.backend === 'jetbrains' &&
          (isPage
            ? other.ideBrowserProfile === claimed.ideBrowserProfile
            : other.ide === ide && other.project === project && other.config === runs),
      )
      if (sharing !== undefined) {
        throw new DebugError(
          'DEBUG_STATE',
          `session "${sharing[0]}" already runs "${runs}": use it, or dw debug end ${sharing[0]} first`,
        )
      }
      // dw keeps one page run configuration file per project: a second page session there would write
      // over the first one's, whatever IDE has the project open and whatever link names its folder
      const onProjectPage = isPage
        ? Object.entries(sessions).find(
            ([, other]) =>
              other.backend === 'jetbrains' && other.pageUrl !== null && isSameFile(other.project, project),
          )
        : undefined
      if (onProjectPage !== undefined) {
        throw new DebugError(
          'DEBUG_STATE',
          `session "${onProjectPage[0]}" already debugs a page of this project, and dw keeps one page run configuration per project: dw debug end ${onProjectPage[0]} first`,
        )
      }
    }
    context.state.updateSession(name, () => claimed)
  })
}

/**
 * Removes the breakpoints an attach had set for a session that did not start. When the IDE cannot be
 * told, they are named: no record will remember them.
 */
async function takeBack(
  context: Context,
  backend: DebuggerBackend,
  set: Breakpoint[],
  project: string,
): Promise<void> {
  if (set.length === 0) return
  await backend.removeBreakpoints(set).catch(() => {
    context.warn(
      `debug attach: the breakpoints set for this session could not be taken back, remove them in the IDE: ${set
        .map(
          (breakpoint) => `${shownFile(project, breakpoint.position.filePath)}:${breakpoint.position.line}`,
        )
        .join(', ')}`,
    )
  })
}

/** Whether `address` is a page a browser can open and a debugger can match by its origin. */
function isWebAddress(address: string): boolean {
  return URL.canParse(address) && ['http:', 'https:'].includes(new URL(address).protocol)
}

/** The machine for `ideBrowser.ts`; `DW_DEBUG_JETBRAINS_CACHES` names another caches folder (the checks name a scratch one). */
function ideBrowserHost(env: Context['env']): IdeBrowserHost {
  const caches = env['DW_DEBUG_JETBRAINS_CACHES']
  return caches === undefined || caches === '' ? realHost() : realHost(caches)
}

/**
 * The page a `--config @chrome` session debugs. PhpStorm opens a Chrome of its own on the address, so
 * it needs the address alone; the bridge's editor attaches to the Debug browser dw opened, by its port.
 */
function pageOf(context: Context, url: string | undefined, opensOwnBrowser: boolean): BrowserTarget {
  const browser = runningBrowser(context)
  const address = url ?? browser?.url
  if (address === undefined) {
    throw new DebugError(
      'DEBUG_BROWSER',
      opensOwnBrowser
        ? "no address to debug: give --url <the page's address>"
        : 'no Debug browser runs: dw debug browser <url> first',
    )
  }
  if (!isWebAddress(address)) {
    throw new UsageError(
      `debug attach: ${address} is no http(s) address (write it whole: http://localhost:3000/)`,
    )
  }
  if (!opensOwnBrowser) {
    if (browser !== null && browser.owner !== 'dw') {
      // A second debugger on the page an IDE already debugs in its own Chrome
      throw new DebugError(
        'DEBUG_BROWSER',
        `the Debug browser is the Chrome an IDE opened for a session (port ${browser.port}): dw debug end first, then dw debug browser <url>`,
      )
    }
    return { url: address, ...(browser === null ? {} : { port: browser.port }) }
  }
  if (browser?.owner === 'dw') {
    // The IDE's Chrome becomes the Debug browser, and dw's record of the one it opened would go with
    // that: it would run on, its debugging port open, with nothing left that quits it
    throw new DebugError(
      'DEBUG_BROWSER',
      `the Debug browser dw opened runs on port ${browser.port}, and this IDE debugs a page in a Chrome it opens itself: dw debug end first (dw debug browser is for Cursor and VS Code)`,
    )
  }
  return { url: address }
}

// ---- break -----------------------------------------------------------------------------------

type Point = { position: SourcePosition; shown: string }

/** `<file>:<line>` as a place in a project, checked against the local file. */
function pointOf(project: string, typed: string): Point {
  const lineStart = typed.lastIndexOf(':')
  const lineText = typed.slice(lineStart + 1)
  if (lineStart < 1 || !/^[1-9]\d*$/.test(lineText)) {
    throw new UsageError(`debug break: "${typed}" is no <file>:<line> (lines count from 1)`)
  }
  const filePath = path.resolve(project, typed.slice(0, lineStart))
  const line = Number(lineText)
  const shown = `${shownFile(project, filePath)}:${line}`
  const source = sourceOf(filePath)
  if (source === null) {
    throw new DebugError(
      'DEBUG_BREAKPOINT',
      `${shown}: no such source file (a path is relative to ${project}; a plain file of at most ${SOURCE_MAX_BYTES / 1024 / 1024} MB)`,
    )
  }
  const lineCount = source === '' ? 0 : source.split('\n').length - (source.endsWith('\n') ? 1 : 0)
  if (line > lineCount) {
    throw new DebugError(
      'DEBUG_BREAKPOINT',
      `${shown}: the file has ${lineCount} line(s): no breakpoint was set`,
    )
  }
  return { position: { filePath, line }, shown }
}

async function breakpoints(context: Context, args: string[]): Promise<number> {
  const { values, positionals } = parsed('break', args, { clear: { type: 'boolean' } })
  const { name, session } = requireSession(context, positionals[0])
  if (values['clear'] === true) {
    if (positionals.length > 1) {
      throw new UsageError(
        'debug break: --clear takes no <file>:<line>: it removes every breakpoint dw set for the session',
      )
    }
    const backend = await connectedBackend(session, context.env)
    const cleared = ownBreakpoints(session)
    await backend.removeBreakpoints(cleared)
    // Only the ones this call removed leave the record: one a dw debug break recorded meanwhile stays dw's
    context.state.updateSession(name, (stored) =>
      stored === undefined
        ? null
        : {
            ...stored,
            breakpoints: stored.breakpoints.filter((own) => !cleared.some((gone) => gone.id === own.id)),
          },
    )
    context.print(`break: ${cleared.length} removed`)
    return EXIT_DONE
  }
  if (positionals.length < 2) {
    throw new UsageError(
      'usage: dw debug break <name> <file>:<line> [<file>:<line>...] | dw debug break <name> --clear',
    )
  }
  // Every point is checked before the IDE hears of any: one bad point sets none
  const points = positionals.slice(1).map((typed) => pointOf(session.project, typed))
  const backend = await connectedBackend(session, context.env)
  const placed = await placeBreakpoints(backend, session.breakpoints, points)
  context.state.updateSession(name, (stored) =>
    stored === undefined
      ? null
      : {
          ...stored,
          breakpoints: [
            ...stored.breakpoints.filter(
              (ownOne) =>
                !placed.stale.some((gone) => gone.file === ownOne.file && gone.line === ownOne.line),
            ),
            ...placed.set.map(asOwnBreakpoint),
          ],
        },
  )
  printPlaced(context, points, placed.users)
  if (session.backend === 'jetbrains' && session.pageUrl !== null && placed.set.length > 0) {
    // Seen on PhpStorm 2026.3.1 (issue 52): a breakpoint added to a page session that runs did not always
    // pause in code the page had loaded already, while one named at attach always did
    context.warn(
      `debug break: ${name} debugs a page, and a breakpoint added while it runs may not pause in code the page has loaded already: dw debug end ${name}, then dw debug attach ${name} … --break <file>:<line>, is the sure way`,
    )
  }
  return EXIT_DONE
}

/**
 * Sets breakpoints at the points that have none yet, all or none; `attach --break` and `break` call it.
 * A point where dw has one already is left as it is. A point where a breakpoint of the user's sits is
 * not sent and not recorded: it stays the user's. A point dw has on record while the IDE lists no
 * breakpoint there (the user removed it in the IDE) is set again.
 *
 * @param backend - The session's IDE.
 * @param own - The breakpoints dw set for the session so far.
 * @param points - The points asked for.
 * @returns `set`: the breakpoints this call set; `users`: the points left to the user's own breakpoints;
 *   `stale`: dw's records of breakpoints that are gone from the IDE, for the caller to drop.
 * @throws {@link DebugError} `DEBUG_BREAKPOINT` when the IDE set none at one of the points it was
 *   sent: what this call did set is removed again. A request that failed midway passes on its failure,
 *   naming the points whose breakpoints the backend could not take back.
 */
async function placeBreakpoints(
  backend: DebuggerBackend,
  own: OwnBreakpoint[],
  points: Point[],
): Promise<{ set: Breakpoint[]; users: Point[]; stale: OwnBreakpoint[] }> {
  if (points.length === 0) return { set: [], users: [], stale: [] }
  const inIde = await backend.listBreakpoints()
  const isInIde = (point: Point): boolean =>
    inIde.some((existing) => isSamePlace(existing.position, point.position))
  const recordedAt = (point: Point): OwnBreakpoint | undefined =>
    own.find((ownOne) => isSamePlace({ filePath: ownOne.file, line: ownOne.line }, point.position))
  // dw's record alone does not say a breakpoint is there: the user can have removed it in the IDE
  const stale = points.flatMap((point) => {
    const recorded = recordedAt(point)
    // One whose id the IDE still lists has moved with its code: it is still dw's, and still recorded
    const isGone = recorded !== undefined && !inIde.some((existing) => existing.id === recorded.id)
    return recorded !== undefined && isGone && !isInIde(point) ? [recorded] : []
  })
  const users = points.filter((point) => recordedAt(point) === undefined && isInIde(point))
  const toSend = points.filter((point) => !isInIde(point))
  const set = await backend.setBreakpoints(toSend.map((point) => point.position)).catch((error: unknown) => {
    if (!(error instanceof LeftBreakpointsError)) throw error
    // A failure midway that the IDE could not take back: named as this command names its points
    const left = toSend.filter((point) =>
      error.left.some((breakpoint) => isSamePlace(breakpoint.position, point.position)),
    )
    throw new DebugError(
      error.code,
      `${error.failure.message}: the breakpoints this call set before it could not be taken back and may remain in the IDE, remove them there: ${left.map((point) => point.shown).join(', ')}`,
    )
  })
  const refused = toSend.filter(
    (point) => !set.some((breakpoint) => isSamePlace(breakpoint.position, point.position)),
  )
  if (refused.length > 0) {
    // All or none: what this call did set goes again
    const isTakenBack = await backend.removeBreakpoints(set).then(
      () => true,
      () => false,
    )
    const others = toSend.filter((point) => !refused.includes(point)).map((point) => point.shown)
    throw new DebugError(
      'DEBUG_BREAKPOINT',
      `the IDE set no breakpoint at ${refused.map((point) => point.shown).join(', ')} (is code on that line?): ${
        isTakenBack || others.length === 0
          ? 'no breakpoint of this call was kept'
          : `the ones this call did set could not be taken back, remove them in the IDE: ${others.join(', ')}`
      }`,
    )
  }
  return { set, users, stale }
}

function asOwnBreakpoint({ id, position }: Breakpoint): OwnBreakpoint {
  return { id, file: position.filePath, line: position.line }
}

/** One line per point asked for: set, or left to the breakpoint the user has there. */
function printPlaced(context: Context, points: Point[], users: Point[]): void {
  for (const point of points) {
    context.print(
      users.includes(point) ? `break: ${point.shown} exists (kept, not dw's)` : `break: ${point.shown} set`,
    )
  }
}

/** The breakpoints dw set for a session, as a backend removes them: by id, at the place dw set them. */
function ownBreakpoints(session: Pick<SessionRecord, 'breakpoints'>): Breakpoint[] {
  return session.breakpoints.map((own) => ({ id: own.id, position: { filePath: own.file, line: own.line } }))
}

// ---- a Pause ---------------------------------------------------------------------------------

/**
 * Records the Pause a paused session is at and returns it with the top frame.
 * A session that already has a Pause recorded keeps its number and its start: only a session whose
 * `pause` was `null` counts one more.
 */
async function recordPause(
  context: Context,
  name: string,
  session: SessionRecord,
  backend: DebuggerBackend,
  status: SessionStatus,
): Promise<{ pause: PauseRecord; top: Frame | undefined }> {
  const top = (await backend.stack(session.sessionId))[0]
  const file = status.position?.filePath ?? top?.file ?? ''
  const line = status.position?.line ?? top?.line ?? 0
  // The same Pause seen again keeps its number and its start; a Pause at another place is a new one
  // (the user resumed in the IDE, and the program went on to the next breakpoint)
  const earlier =
    session.pause !== null && session.pause.file === file && session.pause.line === line
      ? session.pause
      : null
  const pause: PauseRecord = {
    n: earlier?.n ?? context.state.nextPauseNumber(),
    since: earlier?.since ?? nowSeconds(),
    file,
    line,
  }
  context.state.updateSession(name, (stored) => (stored === undefined ? null : { ...stored, pause }))
  return { pause, top }
}

type Watched = { name: string; session: SessionRecord; backend: DebuggerBackend; status: SessionStatus }
/** How a wait on several sessions ended: one paused, one ended, or the time ran out on those named. */
type WaitOutcome = { paused: Watched } | { ended: Watched } | { stillRunning: string[] }

async function wait(context: Context, args: string[]): Promise<number> {
  const { values, positionals } = parsed('wait', args, { timeout: { type: 'string' } })
  const asked = numberOption('wait', values, 'timeout', {
    least: 0,
    most: 86_400,
    fallback: WAIT_DEFAULT_SECONDS,
  })
  if (asked > WAIT_MAX_SECONDS) {
    context.warn(`debug wait: --timeout is ${WAIT_MAX_SECONDS} s at most: waiting ${WAIT_MAX_SECONDS} s`)
  }
  const timeoutMs = Math.min(asked, WAIT_MAX_SECONDS) * 1000
  const deadline = Date.now() + timeoutMs
  const named = positionals.length > 0
  const targets = named
    ? positionals.map((name) => requireSession(context, name))
    : Object.entries(context.state.sessions()).map(([name, session]) => ({ name, session }))
  if (targets.length === 0) {
    throw new DebugError('DEBUG_STATE', 'no sessions: dw debug attach <name> … starts one')
  }
  // One chain per session, all at the same time: ask its IDE, then wait on it. The first Pause wins,
  // whichever IDE is slow to answer
  const chains = targets.map(async ({ name, session }): Promise<ChainEnd> => {
    let watched: Watched
    try {
      // Connecting and the first look keep the wait's time too, whatever the IDE's own limits are
      watched = await withinWait(
        (async () => {
          const backend = await connectedBackend(session, context.env)
          return { name, session, backend, status: await backend.status(session.sessionId) }
        })(),
        deadline,
        name,
      )
    } catch (error) {
      // Without names every session is watched: one whose IDE is closed does not end the wait on the others
      if (named || !(error instanceof DebugError) || error.code !== 'DEBUG_IDE') throw error
      context.warn(`debug wait: ${name} is not waited on: its IDE does not answer`)
      return { kind: 'unreachable', error }
    }
    if (watched.status.state === 'paused') return { kind: 'paused', watched }
    if (watched.status.state !== 'running') return { kind: 'ended', watched }
    // Seen running: the Pause dw recorded is over, in the file and for the rest of this wait
    forgetPause(context, name, session)
    watched = { ...watched, session: { ...session, pause: null } }
    // No time to wait is a look, not a wait: the IDE is not asked to wait "0 ms" (it may read that as no
    // limit), also when the look took the whole time
    const left = deadline - Date.now()
    if (left <= 0) return { kind: 'running', watched }
    let status: SessionStatus
    try {
      status = await watched.backend.waitForPause(session.sessionId, left)
    } catch (error) {
      if (named) throw error
      return { kind: 'unreachable', error }
    }
    if (status.state === 'paused') return { kind: 'paused', watched: { ...watched, status } }
    return status.state === 'running' ? { kind: 'running', watched } : { kind: 'ended', watched }
  })
  const outcome = await firstOutcome(chains, named)
  if ('paused' in outcome) return reportPause(context, outcome.paused)
  if ('ended' in outcome) {
    context.print(`stopped ${outcome.ended.name}`)
    return EXIT_FAILED
  }
  const stillRunning = targets
    .map((target) => target.name)
    .filter((name) => outcome.stillRunning.includes(name))
  context.print(`running ${stillRunning.join(' ')}`)
  return EXIT_NOT_YET
}

/**
 * Settles as `promise` does, or fails with `DEBUG_IDE` once the wait's time and a margin are over:
 * `wait` gives it a session's connect and first look, so it keeps its budget when an IDE stops
 * answering (the backends' `waitForPause` keep it on their own). The request is left open: the
 * command ends the process when it is done.
 *
 * @param deadline - When the wait's time is over, in milliseconds since 1970.
 * @param name - The session's name, for the failure.
 * @example
 * const status = await withinWait(backend.status(session.sessionId), Date.now() + 10_000, 'fe')
 */
function withinWait<T>(promise: Promise<T>, deadline: number, name: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new DebugError(
            'DEBUG_IDE',
            `the IDE of ${name} gave no answer within the time of this wait: is it still running?`,
          ),
        ),
      waitRequestTimeout(deadline, Date.now()),
    )
  })
  return Promise.race([promise, late]).finally(() => clearTimeout(timer))
}

/** How one session's chain of a wait ended. */
type ChainEnd =
  { kind: 'paused' | 'ended' | 'running'; watched: Watched } | { kind: 'unreachable'; error: unknown }

/**
 * The outcome of a wait on several sessions. The first Pause wins. A named session that ended is
 * said at once; without names a session that ended, or whose IDE does not answer, is passed over
 * while another still runs.
 *
 * @throws The first failure, when no session paused, ended or is still running.
 */
function firstOutcome(chains: Promise<ChainEnd>[], named: boolean): Promise<WaitOutcome> {
  return new Promise((resolve, reject) => {
    let stillWaited = chains.length
    const stillRunning: string[] = []
    let ended: Watched | null = null
    let failure: unknown
    for (const chain of chains) {
      chain.then((chainEnd) => {
        if (chainEnd.kind === 'paused') {
          resolve({ paused: chainEnd.watched })
          return
        }
        if (chainEnd.kind === 'ended' && named) {
          resolve({ ended: chainEnd.watched })
          return
        }
        if (chainEnd.kind === 'ended') ended ??= chainEnd.watched
        else if (chainEnd.kind === 'running') stillRunning.push(chainEnd.watched.name)
        else if (chainEnd.kind === 'unreachable') failure ??= chainEnd.error
        if (--stillWaited > 0) return
        if (stillRunning.length > 0) resolve({ stillRunning })
        else if (ended !== null) resolve({ ended })
        else reject(failure)
      }, reject)
    }
  })
}

/**
 * Forgets the Pause dw recorded for a session that is seen running again (the user pressed Resume
 * in the IDE): its number and its start belong to a Pause that is over.
 */
function forgetPause(context: Context, name: string, session: SessionRecord): void {
  if (session.pause === null) return
  context.state.updateSession(name, (stored) => (stored === undefined ? null : { ...stored, pause: null }))
}

async function reportPause(context: Context, paused: Watched): Promise<number> {
  const { pause, top } = await recordPause(
    context,
    paused.name,
    paused.session,
    paused.backend,
    paused.status,
  )
  context.print(
    `paused ${paused.name} ${shownFile(paused.session.project, pause.file)}:${pause.line} ${top?.label ?? ''}`.trimEnd(),
  )
  return EXIT_DONE
}

/** What `show` keeps for `show-markdown` in the scratch folder: the Pause as read, and the time left to hold it. */
/** `holdUntil`: when the Hold limit of this Pause is over, in seconds since 1970 (`null` without a limit). */
type ShownPause = PauseSnapshot & { holdUntil: number | null }
/** The paused file's text as `show` read it, for the page's code (`null`: it could not be read here). */
type ShownSource = { source: string | null }

async function show(context: Context, args: string[]): Promise<number> {
  const { values, positionals } = parsed('show', args, {
    values: { type: 'string' },
    scratch: { type: 'string' },
  })
  const { name, session } = requireSession(context, positionals[0])
  const scratch = requiredOption('show', values, 'scratch')
  const backend = await connectedBackend(session, context.env)
  const status = await backend.status(session.sessionId)
  if (status.state !== 'paused') {
    forgetPause(context, name, session)
    throw new DebugError('DEBUG_STATE', `${name} is ${status.state}, not paused: dw debug wait ${name} first`)
  }
  const { pause, top } = await recordPause(context, name, session, backend, status)
  const source = codeOf(context, { session: name, file: pause.file })
  const requested = splitValues(textOption(values, 'values') ?? '')
  const chosen = await chooseValues(requested, source?.split(/\r?\n/)[pause.line - 1] ?? null, {
    topLevel: await backend.frameValues(session.sessionId, 0),
    valueAt: (valuePath) => backend.valueAt(session.sessionId, 0, valuePath),
    evaluate: (expression) => backend.evaluate(session.sessionId, 0, expression),
  })
  const shown: ShownPause = {
    n: pause.n,
    session: name,
    file: pause.file,
    shownFile: shownFile(session.project, pause.file),
    line: pause.line,
    label: top?.label ?? '',
    valueLines: chosen.map(valueLine),
    // The moment, not the seconds left: what is left is worked out when it is printed, after the
    // picture and the page took their time
    holdUntil: session.holdLimit === null ? null : pause.since + session.holdLimit,
  }
  // The file's text goes along: the page shows the code the values were read on, not a second read
  // after the picture, when the file may have changed
  const kept: ShownPause & ShownSource = { ...shown, source }
  fs.writeFileSync(path.join(scratch, 'pause.json'), JSON.stringify(kept))
  context.print(JSON.stringify(shown))
  return EXIT_DONE
}

/**
 * The text of the file a session is paused in, for the code on its page and the names on its line;
 * `show` reads it here once and keeps it for `show-markdown`. The path is the debugger's word (a
 * source map can name any file), so only a file of the session's project is read: `null` for one
 * elsewhere, and the Pause then lists its values under its position.
 */
function codeOf(context: Context, paused: { session: string; file: string }): string | null {
  const project = context.state.sessions()[paused.session]?.project
  return project !== undefined && isInside(project, paused.file) ? sourceOf(paused.file) : null
}

/** Whether `file` lies in folder `root`, links followed on both. */
function isInside(root: string, file: string): boolean {
  try {
    const relative = path.relative(fs.realpathSync(root), fs.realpathSync(file))
    // `..` or `../…` leaves the folder; a file named `..draft.ts` lies in it
    const leavesRoot = relative === '..' || relative.startsWith(`..${path.sep}`)
    return relative !== '' && !leavesRoot && !path.isAbsolute(relative)
  } catch {
    return false
  }
}

/** A source file's text, or `null` when it cannot be read here (a file of the server's, a built chunk). */
function sourceOf(file: string): string | null {
  try {
    // The path is the debugger's word: only a plain file of a source's size is read
    const found = fs.statSync(file)
    if (!found.isFile() || found.size > SOURCE_MAX_BYTES) return null
    return fs.readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

/** The Pause `show` left in the scratch folder, with the file's text as it read it. */
function shownPause(scratch: string): PauseSnapshot & ShownSource {
  let stored: unknown
  try {
    stored = JSON.parse(fs.readFileSync(path.join(scratch, 'pause.json'), 'utf8'))
  } catch {
    stored = null
  }
  const record = isRecord(stored) ? stored : {}
  const n = readNumber(record, 'n')
  const session = readString(record, 'session')
  const file = readString(record, 'file')
  const shown = readString(record, 'shownFile')
  const line = readNumber(record, 'line')
  const valueLines = record['valueLines']
  if (
    n === undefined ||
    session === undefined ||
    file === undefined ||
    shown === undefined ||
    line === undefined
  ) {
    throw new UsageError(`debug show: no Pause was read into ${scratch}`)
  }
  return {
    n,
    session,
    file,
    shownFile: shown,
    line,
    label: readString(record, 'label') ?? '',
    valueLines: Array.isArray(valueLines) ? valueLines.filter((entry) => typeof entry === 'string') : [],
    source: readString(record, 'source') ?? null,
  }
}

async function showMarkdown(context: Context, args: string[]): Promise<number> {
  const { values } = parsed('show', args, {
    scratch: { type: 'string' },
    title: { type: 'string' },
    meaning: { type: 'string' },
    picture: { type: 'string' },
  })
  const scratch = requiredOption('show', values, 'scratch')
  const meaningFile = requiredOption('show', values, 'meaning')
  const { source, ...snapshot } = shownPause(scratch)
  const meaning = fs.readFileSync(meaningFile, 'utf8')
  const page = path.join(scratch, 'page.md')
  const note = path.join(scratch, 'note.md')
  fs.writeFileSync(
    page,
    pageMarkdown({
      meaning,
      title: requiredOption('show', values, 'title'),
      snapshot,
      source,
      picture: textOption(values, 'picture') ?? null,
    }),
  )
  fs.writeFileSync(note, noteMarkdown({ meaning, valueLines: snapshot.valueLines }))
  const meaningBytes = Buffer.byteLength(meaning)
  context.print(
    JSON.stringify({ page, note, meaningBytes, noteIsLong: meaningBytes > NOTE_MEANING_MAX_BYTES }),
  )
  return EXIT_DONE
}

async function resume(context: Context, args: string[]): Promise<number> {
  const { positionals } = parsed('resume', args, {})
  const { name, session } = requireSession(context, positionals[0])
  const backend = await connectedBackend(session, context.env)
  const status = await backend.status(session.sessionId)
  if (status.state !== 'paused') {
    forgetPause(context, name, session)
    throw new DebugError('DEBUG_STATE', `${name} is ${status.state}, not paused: there is nothing to resume`)
  }
  await backend.resume(session.sessionId)
  context.state.updateSession(name, (stored) => (stored === undefined ? null : { ...stored, pause: null }))
  const pausedSeconds = session.pause === null ? 0 : nowSeconds() - session.pause.since
  if (session.holdLimit !== null && pausedSeconds > session.holdLimit) {
    // A warning, not a failure: the session runs on, and the exit status says so
    context.warn(
      `dw: DEBUG_HOLD ${name} was paused ${pausedSeconds} s, over its hold limit of ${session.holdLimit} s: the request it held may have timed out`,
    )
  }
  context.print(`debug resume: ${name} runs on`)
  return EXIT_DONE
}

// ---- status, end -----------------------------------------------------------------------------

async function listSessions(context: Context, args: string[]): Promise<number> {
  parsed('status', args, {})
  const records = Object.entries(context.state.records())
  if (records.length === 0) {
    context.print('debug: no sessions')
    return EXIT_DONE
  }
  for (const [name, stored] of records) {
    const session = withDebuggerSession(stored)
    if (session === null) {
      // Nothing to ask the IDE: no debugger session is known for it
      context.print(
        `${name} without a debugger session ${stored.ide} "${stored.config}" breakpoints ${stored.breakpoints.length} (its attach did not finish, or its end left something behind: dw debug end ${name} removes it)`,
      )
      continue
    }
    let state: SessionState | 'unreachable' = 'unreachable'
    let position: SourcePosition | undefined
    try {
      const current = await (await connectedBackend(session, context.env)).status(session.sessionId)
      state = current.state
      position = current.position
      if (state !== 'paused') forgetPause(context, name, session)
    } catch {
      // An IDE that is closed is said per session: the other sessions are still listed
    }
    const place =
      position === undefined ? '' : ` ${shownFile(session.project, position.filePath)}:${position.line}`
    context.print(
      `${name} ${state}${place} ${session.ide} "${session.config}" breakpoints ${session.breakpoints.length}`,
    )
  }
  return EXIT_DONE
}

async function end(context: Context, args: string[]): Promise<number> {
  const { values, positionals } = parsed('end', args, { forget: { type: 'boolean' } })
  const forgets = values['forget'] === true
  const endsAll = positionals[0] === undefined
  // A record without a debugger session is ended too: what it names is cleaned up
  const targets = endsAll
    ? Object.entries(context.state.records()).map(([name, session]) => ({ name, session }))
    : [{ name: positionals[0] ?? '', session: context.state.storedSession(positionals[0] ?? '') }]
  // One budget for the whole command, within a tool call's two minutes: the sessions end at the same
  // time, so an IDE that hangs takes no time from another one
  const budget = endBudget(context.env)
  const ended = await Promise.all(
    targets.map(({ name, session }) => endSession(context, name, session, forgets, budget)),
  )
  // Said in the order of the sessions, whichever IDE answered first
  for (const { lines } of ended) {
    for (const line of lines) {
      if (line.isWarning) context.warn(line.text)
      else context.print(line.text)
    }
  }
  if (endsAll) {
    // The other state files go with the last session: one that could not be ended keeps them, and so
    // does a session another command records meanwhile (the look and the removal are one locked step)
    context.state.locked(() => {
      if (Object.keys(context.state.records()).length === 0) context.state.clear()
    })
    if (targets.length === 0) context.print('debug end: no sessions')
  }
  const failures = ended.flatMap((one) => one.failures)
  for (const failure of failures) context.warn(`dw: ${failure}`)
  return failures.length === 0 ? EXIT_DONE : EXIT_FAILED
}

/** The time `dw debug end` has for all its sessions: when it is over, and how many seconds it was. */
type EndBudget = { deadline: number; seconds: number }

/**
 * The budget of one `dw debug end`: {@link END_BUDGET_MS}, or the whole seconds in `DW_DEBUG_END_BUDGET`
 * (the checks give it a few). `end` takes it once, before it ends any session.
 *
 * @example
 * ```ts
 * endBudget({ DW_DEBUG_END_BUDGET: '2' }).seconds // => 2
 * ```
 */
function endBudget(env: Context['env']): EndBudget {
  const asked = env['DW_DEBUG_END_BUDGET']
  const seconds = asked !== undefined && /^[1-9]\d*$/.test(asked) ? Number(asked) : END_BUDGET_MS / 1000
  return { deadline: Date.now() + seconds * 1000, seconds }
}

/**
 * Runs one step of `dw debug end` in the time its budget has left.
 *
 * @param step - Started here, unless no time is left.
 * @param what - What the step does, as the failure names it (`the IDE answered`).
 * @throws {@link DebugError} `DEBUG_IDE` when the budget runs out first. The step may still be out:
 *   `main` exits the process all the same.
 */
function withinBudget<T>(step: () => Promise<T>, budget: EndBudget, what: string): Promise<T> {
  const ranOut = new DebugError(
    'DEBUG_IDE',
    `the ${budget.seconds} s dw debug end has for all its sessions ran out before ${what}`,
  )
  const left = budget.deadline - Date.now()
  // Nothing is started that could not finish in time
  if (left <= 0) return Promise.reject(ranOut)
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(ranOut), left)
    step().then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}

/** What ending one session has to say: its lines in their order, and its failures for the end of the output. */
type SessionEnd = { lines: { isWarning: boolean; text: string }[]; failures: string[] }

/**
 * Ends one session for `dw debug end`: its breakpoints removed and its debugger session stopped, then
 * the IDE's Chrome and the page run configuration file cleaned up. Each step is tried whatever the one
 * before it did, in the time the budget has left. A session that could not be ended keeps its record
 * as it is (unless `forgets`); one that stopped but left its Chrome or its file keeps a record of
 * those alone. `end` runs one per session, all at the same time.
 */
async function endSession(
  context: Context,
  name: string,
  session: StoredSession,
  forgets: boolean,
  budget: EndBudget,
): Promise<SessionEnd> {
  const lines: SessionEnd['lines'] = []
  const failures: string[] = []
  const print = (text: string): void => {
    lines.push({ isWarning: false, text })
  }
  const warn = (text: string): void => {
    lines.push({ isWarning: true, text })
  }
  const noteFailure = (error: unknown): null => {
    const failure =
      error instanceof DebugError
        ? `${error.code} ${name}: ${error.message}`
        : `DEBUG_IDE ${name}: ${String(error)}`
    // Once the budget is over every later step fails the same way: said once
    if (!failures.includes(failure)) failures.push(failure)
    return null
  }
  const { sessionId, attachPid } = session
  // The record of an attach that still runs is that attach's own: its breakpoints and its run
  // configuration file are in use, and it writes its session into the record once the IDE started it
  if (sessionId === null && attachPid !== undefined && isProcessAlive(attachPid)) {
    failures.push(
      `DEBUG_STATE ${name}: its dw debug attach still runs (pid ${attachPid}), at the IDE's dialog or on its way there: wait for it, or stop that command, then run dw debug end ${name} again`,
    )
    return { lines, failures }
  }
  // A record that keeps only what an earlier end could not remove (no debugger session, no attach)
  // has nothing left to ask the IDE: an IDE that is gone does not stop its clean-up
  const isLeftoverOnly = sessionId === null && attachPid === undefined
  let runsInIde = false
  const backend = await withinBudget(
    () => connectedBackend(session, context.env),
    budget,
    'the IDE answered',
  ).catch(isLeftoverOnly ? () => null : noteFailure)
  // Whether dw's breakpoints may still be in the IDE: it could not be asked, or it did not remove them
  let areBreakpointsLeft = backend === null
  if (backend !== null) {
    await withinBudget(
      () => backend.removeBreakpoints(ownBreakpoints(session)),
      budget,
      'the IDE answered',
    ).catch((error: unknown) => {
      areBreakpointsLeft = true
      return noteFailure(error)
    })
    if (sessionId !== null)
      await withinBudget(() => backend.stop(sessionId), budget, 'the IDE answered').catch(noteFailure)
    else {
      // No debugger session is known to stop: the IDE may run one all the same (a start allowed
      // after its attach was killed), and only the user can tell it from one of their own
      runsInIde =
        (await withinBudget(() => backend.isRunning(session.config), budget, 'the IDE answered').catch(
          noteFailure,
        )) === true
      if (runsInIde) {
        // A program may sit paused in that session, and dw has no id to stop it by: the command fails,
        // and the record stays (unless forgotten) so that a later end looks again
        failures.push(
          forgets
            ? `DEBUG_STATE ${name}: "${session.config}" runs in the IDE, and dw knows no debugger session of it: stop it there (its record is dropped, and nothing it uses is removed)`
            : `DEBUG_STATE ${name}: "${session.config}" runs in the IDE, and dw knows no debugger session of it: stop it there, then run dw debug end ${name} again`,
        )
        if (!forgets) return { lines, failures }
      }
    }
  }
  const isEnded = failures.length === 0
  if (!isEnded && !forgets) {
    // The session id and dw's breakpoints are the only handle on a program that may still sit
    // paused: the record stays, so the same command can be run again
    failures.push(
      `DEBUG_STATE ${name}: not ended, and its record is kept: run dw debug end ${name} again once the IDE answers (it may still sit paused there), or dw debug end ${name} --forget to drop the record as it is`,
    )
    return { lines, failures }
  }
  if (!isEnded && areBreakpointsLeft && session.breakpoints.length > 0) {
    // Forgotten with its breakpoints unremoved: named here, the last time dw can
    failures.push(
      `DEBUG_BREAKPOINT ${name}: the breakpoints dw set may still be in the IDE, remove them there: ${session.breakpoints
        .map((own) => `${shownFile(session.project, own.file)}:${own.line}`)
        .join(', ')}`,
    )
  }
  let isChromeLeft = false
  // The Chrome by the profile folder recorded with the session; by its name among the session's IDE's
  // caches when none was recorded (an attach that did not get as far as finding it)
  const ideProfile: IdeBrowserProfile | null =
    session.ideBrowser !== null
      ? { dir: session.ideBrowser.profile }
      : session.ideBrowserProfile !== null
        ? { name: session.ideBrowserProfile, ide: session.ide }
        : null
  // A Chrome of a configuration that runs is in use, not left: it stays
  if (ideProfile !== null && !runsInIde) {
    // The IDE closes the Chrome it opened most of the time, not always: one left open stops the
    // next session of this configuration at a dialog
    const leftover = await withinBudget(
      () =>
        closeLeftoverIdeBrowser(ideProfile, {
          graceMs: IDE_BROWSER_OWN_CLOSE_WAIT_MS,
          host: ideBrowserHost(context.env),
        }),
      budget,
      "the IDE's Chrome was closed",
    ).catch((error: unknown) => {
      noteFailure(error)
      return 'left' as const
    })
    isChromeLeft = leftover === 'left'
    if (leftover === 'closed')
      print(`debug end: ${name}: the Chrome the IDE had opened was still running: closed`)
  }
  let isConfigLeft = false
  // The file of a configuration that runs is in use, like its Chrome: it stays with the forgotten record
  if (session.wroteConfig !== null && !runsInIde) {
    const { wroteConfig } = session
    const kept = await withinBudget(
      () => removePageConfig(backend, wroteConfig, session.config),
      budget,
      'the run configuration file was removed',
    ).catch((error: unknown) => {
      // The file itself could not be removed: said, not passed off as done
      if (fs.existsSync(wroteConfig)) {
        noteFailure(error)
        return 'left' as const
      }
      // The file is gone; an IDE that could not be told goes on listing it until it reloads
      warn(
        `debug end: ${name}: the IDE may still list "${session.config}" until it reloads from disk (its file is deleted)`,
      )
      return 'removed' as const
    })
    isConfigLeft = kept === 'left'
    if (kept === 'kept') {
      print(
        `debug end: ${name}: ${shownFile(session.project, wroteConfig)} stays (it was changed in the IDE since dw wrote it)`,
      )
    }
  }
  if ((isChromeLeft || isConfigLeft) && !forgets) {
    // The debugger is stopped and dw's breakpoints are gone: the record keeps only what is still to
    // clean up, so that a second end tries that alone
    context.state.updateSession(name, (stored) => {
      if (stored === undefined) return null
      const leftover: StoredSession = {
        ...stored,
        sessionId: null,
        breakpoints: [],
        pause: null,
        ideBrowserProfile: isChromeLeft ? stored.ideBrowserProfile : null,
        ideBrowser: isChromeLeft ? stored.ideBrowser : null,
        wroteConfig: isConfigLeft ? stored.wroteConfig : null,
      }
      // No attach owns what is left: the next end needs no IDE for it
      delete leftover.attachPid
      return leftover
    })
    const left = [
      ...(isChromeLeft ? ['the Chrome the IDE opened'] : []),
      ...(isConfigLeft && session.wroteConfig !== null
        ? [shownFile(session.project, session.wroteConfig)]
        : []),
    ]
    failures.push(
      `DEBUG_STATE ${name}: its debugger session is over, but ${left.join(' and ')} could not be removed, and its record keeps them: run dw debug end ${name} again`,
    )
    return { lines, failures }
  }
  if (isConfigLeft) {
    // Forgotten with its file in the project: named here, the last time dw can
    failures.push(`DEBUG_CONFIG ${name}: ${session.wroteConfig} could not be deleted: delete it by hand`)
  }
  context.state.locked(() => {
    // The Chrome an IDE opened for this session closes with it: it is no longer the Debug browser, and
    // another session's Chrome that still runs is
    const browser = context.state.browser()
    if (browser?.owner === 'ide' && isIdeBrowserOf(session, browser)) {
      const next = Object.entries(context.state.sessions()).flatMap(([other, record]) =>
        other !== name && record.ideBrowser !== null && isProcessAlive(record.ideBrowser.pid)
          ? [{ ...record.ideBrowser, url: record.pageUrl ?? 'about:blank', owner: 'ide' as const }]
          : [],
      )[0]
      if (next === undefined) context.state.forgetBrowser()
      else context.state.saveBrowser(next)
    }
    context.state.updateSession(name, () => null)
  })
  print(
    !isEnded
      ? `debug end: ${name} forgotten (it was not ended)`
      : sessionId === null
        ? `debug end: ${name} cleaned up (it had no debugger session to stop)`
        : `debug end: ${name} ended`,
  )
  return { lines, failures }
}

/**
 * Removes the run configuration file dw had an IDE write, unless the user changed it since: through
 * the IDE when it answers (it then forgets the configuration at once), else from disk.
 */
async function removePageConfig(
  backend: DebuggerBackend | null,
  file: string,
  config: string,
): Promise<'removed' | 'kept'> {
  if (backend !== null) return backend.removeConfig(file, config)
  const written = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
  if (written !== null && !isPageRunConfigOf(written, config)) return 'kept'
  fs.rmSync(file, { force: true })
  return 'removed'
}

/**
 * Whether the Debug browser `browser.json` names is the Chrome this session's IDE opened: the one
 * recorded with the session, or, for a record that names none, a Chrome on its profile's folder.
 * `endSession` asks it before it drops the session's record.
 *
 * @example
 * isIdeBrowserOf(session, context.state.browser()) // => true when browser.json names session.ideBrowser
 */
function isIdeBrowserOf(session: StoredSession, browser: BrowserRecord): boolean {
  if (session.ideBrowser !== null)
    return session.ideBrowser.pid === browser.pid && session.ideBrowser.profile === browser.profile
  return session.ideBrowserProfile !== null && path.basename(browser.profile) === session.ideBrowserProfile
}

// ---- doctor, tools ---------------------------------------------------------------------------

async function doctor(context: Context, args: string[]): Promise<number> {
  parsed('doctor', args, {})
  const endpoint = jetbrainsEndpoint('phpstorm', context.env)
  try {
    const client = new McpClient({
      url: endpoint,
      headers: mcpHeaders(context.env),
      callTimeoutMs: DOCTOR_TIMEOUT_MS,
    })
    openedAtIde.push(client)
    await client.initialize()
    const tools = await client.listTools()
    const debuggerTools = tools.filter((tool) => tool.name.startsWith('xdebug_')).length
    const missing = missingFromToolset(tools)
    if (debuggerTools === 0) context.print(`• PhpStorm debugger: no Debugger MCP Toolset at ${endpoint}`)
    else {
      context.print(
        `• PhpStorm debugger: ${debuggerTools} xdebug tools at ${endpoint}${missing === null ? '' : ` (dw debug cannot use them: its MCP server ${missing})`}`,
      )
    }
  } catch (error) {
    context.print(
      error instanceof DebugError && error.code === 'DEBUG_AUTH'
        ? `• PhpStorm debugger: refused the connection at ${endpoint} (set DW_DEBUG_MCP_URL and DW_DEBUG_MCP_HEADERS_FILE: references/debug.md)`
        : '• PhpStorm debugger: not reachable (start PhpStorm; Settings | Tools | MCP Server)',
    )
  }
  const bridge = bridgeEndpoint(context.env)
  try {
    const response = await fetch(`${bridge}/health`, { signal: AbortSignal.timeout(DOCTOR_TIMEOUT_MS) })
    const health: unknown = await response.json()
    if (!response.ok || !isRecord(health) || readString(health, 'status') !== 'ok')
      throw new Error('not the bridge')
    context.print(
      `• Debug MCP Bridge (Cursor, VS Code): ok ${(isRecord(health) && readString(health, 'version')) || ''}`.trimEnd(),
    )
  } catch {
    context.print(`• Debug MCP Bridge (Cursor, VS Code): no answer on ${bridge.replace('http://', '')}`)
  }
  return EXIT_DONE
}

/** `tools --ide phpstorm --raw`: the IDE's own answer to `tools/list`, for `fixtures/debug/tools-list.json`. */
async function listIdeTools(context: Context, args: string[]): Promise<number> {
  const { values } = parsed('tools', args, { ide: { type: 'string' }, raw: { type: 'boolean' } })
  const ide = textOption(values, 'ide') ?? 'phpstorm'
  if (ide !== 'phpstorm' && ide !== 'webstorm')
    throw new UsageError('usage: debug.mjs tools --ide phpstorm|webstorm [--raw]')
  const endpoint = jetbrainsEndpoint(ide, context.env)
  const client = new McpClient({ url: endpoint, headers: mcpHeaders(context.env) })
  openedAtIde.push(client)
  await client.initialize()
  const listed = await client.listTools()
  context.print(
    values['raw'] === true
      ? JSON.stringify(
          {
            _source: `recorded from ${ide} at ${endpoint} on ${new Date().toISOString().slice(0, 10)}`,
            tools: listed,
          },
          null,
          2,
        )
      : listed.map((tool) => tool.name).join('\n'),
  )
  return EXIT_DONE
}

// ---- entry -----------------------------------------------------------------------------------

const COMMANDS: Record<string, (context: Context, args: string[]) => Promise<number>> = {
  'browser-plan': browserPlan,
  'browser-go': browserGo,
  'browser-wait': browserWait,
  'browser-record': browserRecord,
  'cookie-target': cookieTarget,
  cookie,
  layout,
  attach,
  break: breakpoints,
  wait,
  show,
  'show-markdown': showMarkdown,
  resume,
  status: listSessions,
  end,
  doctor,
  tools: listIdeTools,
}

/** The subcommands that read and write no state file: they run without a state folder (`tools` records the fixture). */
const STATELESS_COMMANDS = new Set(['doctor', 'tools'])

async function main(): Promise<number> {
  const [commandName = '', ...args] = process.argv.slice(2)
  const context: Context = {
    state: new DebugState(process.env['DW_DEBUG_STATE_DIR'] ?? ''),
    env: process.env,
    print: (line) => process.stdout.write(`${line}\n`),
    warn: (line) => process.stderr.write(`${line}\n`),
  }
  try {
    const command = COMMANDS[commandName]
    if (command === undefined) throw new UsageError(`debug: no such subcommand: ${commandName}`)
    if (context.state.dir === '' && !STATELESS_COMMANDS.has(commandName))
      throw new UsageError('debug: DW_DEBUG_STATE_DIR is not set (run this through scripts/dw)')
    return await command(context, args)
  } catch (error) {
    if (error instanceof DebugError) context.warn(`dw: ${error.code} ${error.message}`)
    else context.warn(`dw: ${error instanceof Error ? error.message : String(error)}`)
    return EXIT_FAILED
  } finally {
    await Promise.all(openedAtIde.map((opened) => opened.close()))
  }
}

// A wait that another session won leaves its requests open, so the process is ended here; both
// streams are let out first (a pipe takes a long JSON in more than one write)
const exitStatus = await main()
process.stdout.write('', () => process.stderr.write('', () => process.exit(exitStatus)))
