/**
 * Escapes a text for HTML or XML, in an attribute or between tags; the Pause page uses it for a title
 * in an `alt` and for a frame's label (`<anonymous>` would otherwise be read as a tag), the run
 * configuration for a page's address.
 *
 * @param text - Any text.
 * @returns The text with `&`, `<`, `>` and `"` as entities.
 * @example
 * escapeHtml('<anonymous> & "x"') // => '&lt;anonymous&gt; &amp; &quot;x&quot;'
 */
export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}
