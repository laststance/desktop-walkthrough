/**
 * Turns a path an IDE returned into a plain path; both backends call it on every position, frame and
 * breakpoint they read, so the commands compare and print plain paths only.
 *
 * @param filePath - A path or a `file://` URL, as the debugger reported it.
 * @returns
 * - For a `file://` URL: the path without its scheme, percent escapes decoded
 * - For anything else: the text as it is
 * @example
 * plainPath('file:///Users/me/web/src/Cart%20Form.tsx') // => '/Users/me/web/src/Cart Form.tsx'
 * plainPath('/Users/me/web/src/a.ts')                    // => '/Users/me/web/src/a.ts'
 */
export function plainPath(filePath: string): string {
  if (!filePath.startsWith('file://')) return filePath
  const afterScheme = filePath.slice('file://'.length)
  // file://localhost/path and file:///path both name /path
  const path = afterScheme.startsWith('/')
    ? afterScheme
    : afterScheme.slice(Math.max(afterScheme.indexOf('/'), 0))
  try {
    return decodeURIComponent(path)
  } catch {
    // A stray % that is no escape: the path is kept as written
    return path
  }
}
