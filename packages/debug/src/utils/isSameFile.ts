import fs from 'node:fs'
import path from 'node:path'

/**
 * Whether two paths name one file, links followed; the commands and the JetBrains backend compare a
 * path dw recorded with the one an IDE reports (`/tmp/a.ts` and `/private/tmp/a.ts`). For a file that
 * is gone, the folders above it that are still there decide.
 *
 * @example
 * isSameFile('/tmp/a.ts', '/private/tmp/a.ts')       // => true on macOS, where /tmp is a link
 * isSameFile('/tmp/gone.ts', '/private/tmp/gone.ts') // => true there too, though no such file exists
 */
export function isSameFile(left: string, right: string): boolean {
  return path.resolve(left) === path.resolve(right) || realPathOf(left) === realPathOf(right)
}

/** A path with its links followed: the file's own, or for a file that is gone its nearest folder's that is there, and the rest as written. */
function realPathOf(file: string): string {
  const resolved = path.resolve(file)
  try {
    return fs.realpathSync(resolved)
  } catch {
    const folder = path.dirname(resolved)
    // At the root nothing is left to follow: the path stays as written
    return folder === resolved ? resolved : path.join(realPathOf(folder), path.basename(resolved))
  }
}
