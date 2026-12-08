/**
 * CLI entry point compiled into `packages/agy-bridge/dist/bridge.mjs`.
 *
 * Modes:
 *   node bridge.mjs <SessionStart|PreInvocation|PreToolUse|PostToolUse|PostInvocation|Stop>
 *     Reads Antigravity hook JSON from stdin and writes protocol-compliant stdout.
 *   node bridge.mjs watch-claim --owner <id> --gen <token>
 *     Single locked claim probe invoked by `scripts/dw watch-inbox`.
 */
import fs from 'node:fs'

import { logBridgeError, resolvePaths, writeAllSync } from './fs'
import { handleHookEvent, handleWatchClaim } from './hooks'
import type { AntigravityHookPayload, HookEventName } from './types'

const VALID_EVENTS: ReadonlySet<string> = new Set([
  'SessionStart',
  'PreInvocation',
  'PreToolUse',
  'PostToolUse',
  'PostInvocation',
  'Stop',
])

/** Read stdin fully as UTF-8, returning empty string on error. */
function readStdin(): string {
  try {
    return fs.readFileSync(0, 'utf8')
  } catch {
    return ''
  }
}

/** Parse `--flag value` pairs for `watch-claim`. */
function parseFlag(args: readonly string[], name: string): string {
  const idx = args.indexOf(name)
  return idx !== -1 && typeof args[idx + 1] === 'string' ? args[idx + 1]! : ''
}

/** Best-effort fallback `{}` write on error paths where stdout may already be closed. */
function tryWriteEmptyJson(): void {
  try {
    writeAllSync(1, '{}\n')
  } catch {
    // Ignore secondary stdout failure while already handling an error
  }
}

function main(): void {
  const args = process.argv.slice(2)
  const mode = args[0] ?? ''
  const p = resolvePaths()

  if (mode === 'watch-claim') {
    const owner = parseFlag(args, '--owner')
    const gen = parseFlag(args, '--gen')
    const result = handleWatchClaim(p, owner, gen, (text) => {
      writeAllSync(1, text)
    })
    if (result.stderr) {
      try {
        writeAllSync(2, result.stderr)
      } catch {
        // Ignore stderr write failure
      }
    }
    process.exit(result.exitCode)
  }

  if (!VALID_EVENTS.has(mode)) {
    process.exit(0)
  }
  const event = mode as HookEventName
  const raw = readStdin().trim()
  let payload: AntigravityHookPayload = {}
  if (raw !== '') {
    try {
      const parsed: unknown = JSON.parse(raw)
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        payload = parsed as AntigravityHookPayload
      }
    } catch {
      // Log a fixed message so malformed stdin containing private user text never persists in errors.txt.
      logBridgeError(p, `${event} invalid stdin JSON`, 'malformed JSON on stdin')
      if (event !== 'PreToolUse' && event !== 'PostToolUse') {
        tryWriteEmptyJson()
      }
      process.exit(0)
    }
  }

  let stdoutStarted = false
  try {
    const response = handleHookEvent(event, payload, p, {
      writeStdout: (text) => {
        stdoutStarted = true
        writeAllSync(1, text)
      },
    })
    if (response.stdout !== null && !response.stdoutWritten) {
      stdoutStarted = true
      writeAllSync(1, `${JSON.stringify(response.stdout)}\n`)
    }
    process.exit(response.exitCode)
  } catch (err) {
    logBridgeError(p, event, err)
    // Fail open on errors before response output begins; never append `{}` after a partial response write.
    if (!stdoutStarted && event !== 'PreToolUse' && event !== 'PostToolUse') {
      tryWriteEmptyJson()
    }
    process.exit(0)
  }
}

main()
