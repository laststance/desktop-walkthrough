/**
 * A small MCP client over Streamable HTTP: what `jetbrains.ts` needs to call the tools of an IDE's
 * built-in MCP server, and nothing more (no resources, no prompts, no server-sent requests).
 *
 * Every JSON-RPC message is one POST. A request's answer arrives as one JSON object or as an event
 * stream that holds it; both are read.
 */
import { DebugError } from './backend'
import {
  IDE_CALL_TIMEOUT_MS,
  MCP_CLOSE_TIMEOUT_MS,
  MCP_PROTOCOL_VERSION,
  TOOL_LIST_MAX_PAGES,
} from './constants'
import { isRecord } from './utils/isRecord'
import { readRecords } from './utils/readRecords'
import { readString } from './utils/readString'

/** A tool as `tools/list` describes it. */
export type McpTool = { name: string; description?: string; inputSchema?: Record<string, unknown> }

export type McpClientOptions = {
  /** The server's Streamable HTTP endpoint. */
  url: string
  /** Extra request headers (the IDE's own auth header). Never printed. */
  headers?: Record<string, string>
  /** How long one request may take unless the call names its own limit (`dw doctor` passes a short one). */
  callTimeoutMs?: number
}

/**
 * A tool that ran and reported a failure of its own (`isError`), as opposed to a server that could
 * not be reached. The backends decide which `DEBUG_*` code it becomes.
 */
export class McpToolError extends Error {
  constructor(
    readonly tool: string,
    readonly text: string,
  ) {
    super(`${tool}: ${text}`)
    this.name = 'McpToolError'
  }
}

/**
 * `DEBUG_IDE` for a request the server took and did not answer in time, as opposed to a server that
 * refused it or is not there. A caller that knows why an answer can be late (the IDE asks its user
 * in a dialog first) looks at the IDE again instead of giving up.
 */
export class McpNoAnswerError extends DebugError {
  constructor(message: string) {
    super('DEBUG_IDE', message)
    this.name = 'McpNoAnswerError'
  }
}

/** What the IDE's settings page offers when the server wants a header this client does not send. */
export const MCP_AUTH_HELP =
  "the IDE's MCP server refused the connection: in the IDE, Settings | Tools | MCP Server, copy the HTTP Stream config, put its url in DW_DEBUG_MCP_URL and its headers as JSON in a 0600 file named by DW_DEBUG_MCP_HEADERS_FILE"

/**
 * One session with an MCP server over Streamable HTTP.
 *
 * Made by `jetbrains.ts` once per `dw debug` command; {@link McpClient.initialize} runs first, every
 * later request carries the session id the server returned then.
 *
 * @example
 * ```ts
 * const client = new McpClient({ url: 'http://127.0.0.1:64442/stream' })
 * await client.initialize()
 * const tools = await client.listTools()
 * const status = await client.callTool('xdebug_get_debugger_status', {})
 * ```
 */
export class McpClient {
  private readonly url: string
  private readonly extraHeaders: Record<string, string>
  private readonly callTimeoutMs: number
  private sessionId: string | null = null
  private protocolVersion: string | null = null
  private nextRequestId = 1

  constructor(options: McpClientOptions) {
    this.url = options.url
    this.extraHeaders = options.headers ?? {}
    this.callTimeoutMs = options.callTimeoutMs ?? IDE_CALL_TIMEOUT_MS
  }

  /**
   * Opens the session: `initialize`, then `notifications/initialized`.
   *
   * @throws {@link DebugError} `DEBUG_IDE` when the server does not answer, `DEBUG_AUTH` on 401 or 403.
   * @example
   * await client.initialize()
   */
  async initialize(): Promise<void> {
    const result = await this.request('initialize', {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'dw-debug', version: '1' },
    })
    this.protocolVersion = (isRecord(result) && readString(result, 'protocolVersion')) || MCP_PROTOCOL_VERSION
    await this.post({ jsonrpc: '2.0', method: 'notifications/initialized' }, this.callTimeoutMs)
  }

  /**
   * Ends the session on the server; each `dw debug` command calls it when it is done, so the IDE
   * keeps no session per command until it expires. Never throws: a server that has no such request,
   * or is gone, changes nothing for a command that is over.
   *
   * @example
   * await client.close()
   */
  async close(): Promise<void> {
    if (this.sessionId === null) return
    const sessionId = this.sessionId
    this.sessionId = null
    await fetch(this.url, {
      method: 'DELETE',
      redirect: 'error',
      headers: { ...this.extraHeaders, 'mcp-session-id': sessionId },
      signal: AbortSignal.timeout(MCP_CLOSE_TIMEOUT_MS),
    })
      .then((response) => response.body?.cancel())
      .catch(() => undefined)
  }

  /**
   * Lists the server's tools, every page of them.
   *
   * @returns The tools with their input schemas, in the server's order.
   * @example
   * const names = (await client.listTools()).map((tool) => tool.name)
   */
  async listTools(): Promise<McpTool[]> {
    const tools: McpTool[] = []
    let pages = 0
    let cursor: string | undefined
    do {
      const result = await this.request('tools/list', cursor === undefined ? {} : { cursor })
      if (!isRecord(result)) break
      for (const entry of readRecords(result, 'tools')) {
        const name = readString(entry, 'name')
        if (name === undefined) continue
        const description = readString(entry, 'description')
        const inputSchema = entry['inputSchema']
        tools.push({
          name,
          ...(description === undefined ? {} : { description }),
          ...(isRecord(inputSchema) ? { inputSchema } : {}),
        })
      }
      const next = readString(result, 'nextCursor')
      // A server that hands out the same page again would be asked for ever
      if (next !== undefined && next !== '' && (next === cursor || ++pages >= TOOL_LIST_MAX_PAGES)) {
        throw new DebugError(
          'DEBUG_IDE',
          `the IDE's MCP server at ${this.url} does not end its list of tools (the same page again, or more than ${TOOL_LIST_MAX_PAGES} pages)`,
        )
      }
      cursor = next
    } while (cursor !== undefined && cursor !== '')
    return tools
  }

  /**
   * Calls one tool and returns what it produced.
   *
   * @param name - The tool's name.
   * @param toolArguments - Its arguments.
   * @param timeoutMs - How long the HTTP request may take (a waiting tool needs more than the default).
   * @returns
   * - The tool's structured content when it sent some
   * - Else its text parsed as JSON when it is JSON
   * - Else its text as it is
   * @throws {@link McpToolError} when the tool reports a failure of its own.
   * @example
   * await client.callTool('xdebug_control_session', { sessionId: 's1', action: 'RESUME', timeout: 0 })
   */
  async callTool(
    name: string,
    toolArguments: Record<string, unknown>,
    timeoutMs: number = this.callTimeoutMs,
  ): Promise<unknown> {
    const result = await this.request('tools/call', { name, arguments: toolArguments }, timeoutMs)
    if (!isRecord(result)) return result
    const text = readRecords(result, 'content')
      .map((part) => readString(part, 'text') ?? '')
      .join('\n')
    if (result['isError'] === true) throw new McpToolError(name, text.trim() || 'the tool reported an error')
    const structured = result['structuredContent']
    if (isRecord(structured)) return structured
    try {
      return JSON.parse(text)
    } catch {
      // A tool that answers in plain text (a value tree): the text is the result
      return text
    }
  }

  /** One JSON-RPC request and its result; a JSON-RPC error becomes `DEBUG_IDE`. */
  private async request(
    method: string,
    params: unknown,
    timeoutMs: number = this.callTimeoutMs,
  ): Promise<unknown> {
    const id = this.nextRequestId++
    const message = await this.post({ jsonrpc: '2.0', id, method, params }, timeoutMs, id)
    if (message === null) {
      throw new McpNoAnswerError(`the IDE's MCP server at ${this.url} gave no answer to ${method}`)
    }
    const error = message['error']
    if (isRecord(error)) {
      throw new DebugError(
        'DEBUG_IDE',
        `the IDE's MCP server at ${this.url} refused ${method}: ${readString(error, 'message') ?? 'no reason given'}`,
      )
    }
    return message['result']
  }

  /**
   * POSTs one JSON-RPC message. With `expectedId` it returns the response that carries that id, read
   * from a JSON body or from an event stream; without, it returns `null` (a notification has no answer).
   */
  private async post(
    body: Record<string, unknown>,
    timeoutMs: number,
    expectedId?: number,
  ): Promise<Record<string, unknown> | null> {
    let response: Response
    try {
      response = await fetch(this.url, {
        method: 'POST',
        // The extra headers are a credential for this address alone: they follow no redirect
        redirect: 'error',
        headers: {
          ...this.extraHeaders,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          ...(this.sessionId === null ? {} : { 'mcp-session-id': this.sessionId }),
          ...(this.protocolVersion === null ? {} : { 'mcp-protocol-version': this.protocolVersion }),
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (error) {
      if (isTimeout(error)) throw this.noAnswerWithin(timeoutMs)
      throw new DebugError(
        'DEBUG_IDE',
        `the IDE's MCP server does not answer at ${this.url} (${sendFailureReason(error)}): start the IDE and enable Settings | Tools | MCP Server`,
      )
    }
    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel()
      throw new DebugError('DEBUG_AUTH', MCP_AUTH_HELP)
    }
    if (!response.ok) {
      await response.body?.cancel()
      throw new DebugError(
        'DEBUG_IDE',
        `the IDE's MCP server at ${this.url} answered HTTP ${response.status}`,
      )
    }
    const returnedSession = response.headers.get('mcp-session-id')
    if (returnedSession !== null && returnedSession !== '') this.sessionId = returnedSession
    if (expectedId === undefined) {
      await response.body?.cancel()
      return null
    }
    const contentType = response.headers.get('content-type') ?? ''
    let text: string
    try {
      if (contentType.includes('text/event-stream')) return await readEventStream(response, expectedId)
      text = await response.text()
    } catch (error) {
      // The headers came and the answer did not: the time ran out, or the IDE let go of the connection
      if (isTimeout(error)) throw this.noAnswerWithin(timeoutMs)
      throw new DebugError(
        'DEBUG_IDE',
        `the IDE's MCP server at ${this.url} closed the connection before it answered: is the IDE still running?`,
      )
    }
    try {
      const parsed: unknown = JSON.parse(text)
      // A message for another request, or the server asking, is no answer to this one
      return isRecord(parsed) && isAnswerTo(parsed, expectedId) ? parsed : null
    } catch {
      // A whole body that is no JSON holds no answer (the IDE sends an empty one when its dialog was answered late)
      return null
    }
  }

  private noAnswerWithin(timeoutMs: number): McpNoAnswerError {
    return new McpNoAnswerError(
      `the IDE's MCP server at ${this.url} gave no answer within ${Math.round(timeoutMs / 1000)} s`,
    )
  }
}

/** Whether a request ended because its time ran out (`AbortSignal.timeout`). */
function isTimeout(error: unknown): boolean {
  return error instanceof Error && error.name === 'TimeoutError'
}

/**
 * Why a request could not be sent, in the system's own word (`ECONNREFUSED`). fetch's text for a
 * request it never sent is not passed on: for a header it will not send it quotes the header's value,
 * and that value is a credential.
 */
function sendFailureReason(error: unknown): string {
  const cause: unknown = error instanceof Error ? error.cause : undefined
  return (isRecord(cause) ? readString(cause, 'code') : undefined) ?? 'the request could not be sent'
}

/**
 * Reads an event stream until the JSON-RPC response with `expectedId` arrives, then lets the stream go.
 * Notifications the server sends first (progress, logging) are passed over, and so is a request of
 * the server's own, whose id may be the same number.
 */
async function readEventStream(
  response: Response,
  expectedId: number,
): Promise<Record<string, unknown> | null> {
  if (response.body === null) return null
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffered = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      buffered += value ?? ''
      // Events end with a blank line; the last piece is kept until its end arrives (or the stream's)
      const events = buffered.split(/\r?\n\r?\n/)
      buffered = done ? '' : (events.pop() ?? '')
      for (const event of events) {
        const message = eventMessage(event)
        if (message !== null && isAnswerTo(message, expectedId)) return message
      }
      if (done) return null
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}

/**
 * Whether a JSON-RPC message is the answer to the request `expectedId`: it carries that id and no
 * method (a message with a method is the server asking, not answering). `post` asks it of a JSON body
 * and of each event of a stream.
 *
 * @example
 * isAnswerTo({ jsonrpc: '2.0', id: 2, result: {} }, 2)              // => true
 * isAnswerTo({ jsonrpc: '2.0', id: 2, method: 'roots/list' }, 2)    // => false
 * isAnswerTo({ jsonrpc: '2.0', id: 1, result: {} }, 2)              // => false
 */
function isAnswerTo(message: Record<string, unknown>, expectedId: number): boolean {
  return message['id'] === expectedId && message['method'] === undefined
}

/** The JSON object in one event's `data:` lines, or `null` when it holds none. */
function eventMessage(event: string): Record<string, unknown> | null {
  const data = event
    .split(/\r?\n/)
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice('data:'.length).replace(/^ /, ''))
    .join('\n')
  if (data === '') return null
  try {
    const parsed: unknown = JSON.parse(data)
    return isRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}
