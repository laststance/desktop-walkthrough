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

import { logBridgeError, resolvePaths } from './fs'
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

function main(): void {
  const args = process.argv.slice(2)
  const mode = args[0] ?? ''
  const p = resolvePaths()

  if (mode === 'watch-claim') {
    const owner = parseFlag(args, '--owner')
    const gen = parseFlag(args, '--gen')
    const result = handleWatchClaim(p, owner, gen, (text) => {
      fs.writeSync(1, text, undefined, 'utf8')
    })
    if (result.stderr) {
      try {
        fs.writeSync(2, result.stderr, undefined, 'utf8')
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
    } catch (err) {
      logBridgeError(p, `${event} invalid stdin JSON`, err)
      if (event !== 'PreToolUse' && event !== 'PostToolUse') {
        fs.writeSync(1, '{}\n', undefined, 'utf8')
      }
      process.exit(0)
    }
  }

  try {
    const response = handleHookEvent(event, payload, p)
    if (response.stdout !== null) {
      fs.writeSync(1, `${JSON.stringify(response.stdout)}\n`, undefined, 'utf8')
    }
    process.exit(response.exitCode)
  } catch (err) {
    logBridgeError(p, event, err)
    // Fail open on unexpected bridge errors so a bug never wedges unrelated Antigravity sessions
    if (event !== 'PreToolUse' && event !== 'PostToolUse') {
      fs.writeSync(1, '{}\n', undefined, 'utf8')
    }
    process.exit(0)
  }
}

main()
