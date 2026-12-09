import fs from 'node:fs'
import path from 'node:path'

/**
 * Whether two paths name one file, links followed; the commands and the JetBrains backend compare a
 * path dw recorded with the one an IDE reports (`/tmp/a.ts` and `/private/tmp/a.ts`).
 *
 * @example
 * isSameFile('/tmp/a.ts', '/private/tmp/a.ts') // => true on macOS, where /tmp is a link
 */
export function isSameFile(left: string, right: string): boolean {
  if (path.resolve(left) === path.resolve(right)) return true
  try {
    return fs.realpathSync(left) === fs.realpathSync(right)
  } catch {
    return false
  }
}
