import { fileURLToPath } from 'node:url'

/**
 * Turns a path an IDE returned into a plain path; both backends call it on every position, frame and
 * breakpoint they read, so the commands compare and print plain paths only.
 *
 * @param filePath - A path or a `file://` URL, as the debugger reported it.
 * @returns
 * - For a `file://` URL: its path as Node reads it (escapes decoded, no query, no fragment)
 * - For a `file://` URL Node refuses: its path with the escapes decoded (another host), or as written
 *   when they cannot be (a stray `%`)
 * - For anything else: the text as it is
 * @example
 * plainPath('file:///Users/me/web/src/Cart%20Form.tsx') // => '/Users/me/web/src/Cart Form.tsx'
 * plainPath('/Users/me/web/src/a.ts')                    // => '/Users/me/web/src/a.ts'
 */
export function plainPath(filePath: string): string {
  if (!filePath.startsWith('file://')) return filePath
  try {
    return fileURLToPath(filePath)
  } catch {
    // A URL Node does not turn into a path here (another host, a stray %): its path, with the escapes
    // decoded where they can be
    const written = URL.canParse(filePath) ? new URL(filePath).pathname : filePath.slice('file://'.length)
    try {
      return decodeURIComponent(written)
    } catch {
      return written
    }
  }
}
