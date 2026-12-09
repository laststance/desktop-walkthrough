/**
 * Wraps a text as Markdown inline code, whatever backticks it holds; the Note and the page use it
 * for run-time values and paths.
 *
 * @param text - One line of text.
 * @returns The text between backticks: one more than its longest run of them, padded where it
 *   starts or ends with one.
 * @example
 * inlineCode('count = 3')   // => '`count = 3`'
 * inlineCode('tpl = `a`')   // => '`` tpl = `a` ``'
 */
export function inlineCode(text: string): string {
  // One line: a line break would end the code span, and what follows would be read as Markdown
  text = text.replace(/\s+/g, ' ')
  const longestRun = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length))
  const fence = '`'.repeat(longestRun + 1)
  const padding = longestRun > 0 ? ' ' : ''
  return `${fence}${padding}${text}${padding}${fence}`
}
