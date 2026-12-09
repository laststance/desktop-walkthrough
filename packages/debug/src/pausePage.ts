/**
 * The Markdown of one Pause: the Explainer page (what the line means, the code around it with its
 * run-time values, a picture of the browser) and the Note (the meaning and the values).
 *
 * `dw debug show` builds both from one {@link PauseSnapshot}; `scripts/dw` then shows them with
 * `dw explain` and `dw note`. Nothing here talks to an IDE.
 */
import path from 'node:path'

import { maskSecrets } from '../../../hooks/secrets'
import { EXCERPT_CONTEXT_LINES, PICTURE_WIDTH_PX, SECRET_MASK } from './constants'
import { escapeHtml } from './utils/escapeHtml'
import { inlineCode } from './utils/inlineCode'

/** What `dw debug show` read at a Pause, with the values already chosen, masked and cut. */
export type PauseSnapshot = {
  /** The Pause's number across all sessions, from 1. */
  n: number
  /** The session's name (`fe`, `be`). */
  session: string
  /** The paused file, absolute. */
  file: string
  /** The paused file as it is printed: relative to the session's project where it lies inside it. */
  shownFile: string
  /** The paused line, counted from 1. */
  line: number
  /** The label of frame 0. */
  label: string
  /** One `name = value` line per chosen value. */
  valueLines: string[]
}

/** The code fence language of each file extension the Explainer highlights. */
const LANGUAGES = new Set(['ts', 'tsx', 'js', 'jsx', 'mjs', 'php', 'vue', 'py', 'rb', 'go', 'java', 'kt'])

/** The first and the last line of a private key written in a source file. */
const PRIVATE_KEY_BEGIN = /-----BEGIN [A-Z ]*PRIVATE KEY-----/
const PRIVATE_KEY_END = /-----END [A-Z ]*PRIVATE KEY-----/

/**
 * Cuts the lines around a paused line out of its file; {@link pageMarkdown} shows them as the page's code.
 *
 * @param source - The whole file's text.
 * @param line - The paused line, counted from 1.
 * @returns
 * - `code`: the paused line with up to 6 lines before and 6 after
 * - `row`: where the paused line is in `code`, counted from 1 (the row a `values` fence names)
 * - `null` when the file has no such line
 * @example
 * excerpt('a\nb\nc\n', 2) // => { code: 'a\nb\nc', row: 2 }
 * excerpt('a\nb\nc\n', 9) // => null
 */
export function excerpt(source: string, line: number): { code: string; row: number } | null {
  const lines = source.split(/\r?\n/)
  // The text after a file's last line break is no line
  if (lines.at(-1) === '') lines.pop()
  if (!Number.isInteger(line) || line < 1 || line > lines.length) return null
  const firstLine = Math.max(1, line - EXCERPT_CONTEXT_LINES)
  const lastLine = Math.min(lines.length, line + EXCERPT_CONTEXT_LINES)
  // The page goes into the record and the handbook: a credential written in the source is masked like
  // one among the values. A private key is masked line by line from where it begins in the file, so
  // one whose first line lies above the excerpt does not show its body
  let isInPrivateKey = false
  const shown = lines.map((text, index) => {
    if (PRIVATE_KEY_BEGIN.test(text)) isInPrivateKey = true
    let masked = isInPrivateKey ? SECRET_MASK : maskSecrets(text)
    if (PRIVATE_KEY_END.test(text)) isInPrivateKey = false
    // A key on the line above and its value here (`"token":` then `"…"`): read together, as the
    // masker would see them on one line
    const above = lines[index - 1]
    // The line goes in as it is masked by now: what the masker hid in it alone stays hidden, and a
    // second credential on the line does not keep the one below its key from being found
    if (!isInPrivateKey && above !== undefined) {
      const together = maskSecrets(`${above}\n${masked}`).split('\n')
      if (together.length === 2 && together[1] !== undefined) masked = together[1]
    }
    return masked
  })
  return { code: shown.slice(firstLine - 1, lastLine).join('\n'), row: line - firstLine + 1 }
}

/**
 * Builds the Explainer page of a Pause.
 *
 * @param page.meaning - The content of the `--meaning` file.
 * @param page.title - The Pause's title, used in the picture's `alt`.
 * @param page.snapshot - What was read at the Pause.
 * @param page.source - The paused file's text, or `null` when the local file could not be read.
 * @param page.picture - The picture's file name under `images/`, or `null` when there is none.
 * @returns
 * - The meaning (a secret-shaped text in it masked), the paused position, the code around the line, a
 *   `values` fence on the line's row, the picture
 * - Without values: no `values` fence. Without a picture: no image line
 * - Without the file (or with a line it does not have): no code and no fence, the values as a list
 * @example
 * pageMarkdown({ meaning: 'カートを送る。', title: '1/3 送信', snapshot, source: fileText, picture: 'pause-20261209-231500-1.png' })
 */
export function pageMarkdown(page: {
  meaning: string
  title: string
  snapshot: PauseSnapshot
  source: string | null
  picture: string | null
}): string {
  const { snapshot } = page
  const blocks = [
    // The meaning is written at the Pause, with the run-time values in view: one quoted in it is
    // masked like the values themselves
    maskSecrets(page.meaning).trim(),
    // The frame's label is code too: as plain text, PHP's `__invoke` or `{closure}` would be read as Markdown
    `**止まった位置** ${inlineCode(maskSecrets(`${snapshot.shownFile}:${snapshot.line}`))}（${snapshot.label === '' ? '' : `${inlineCode(maskSecrets(snapshot.label))}・`}${escapeHtml(snapshot.session)}）`,
  ]
  const around = page.source === null ? null : excerpt(page.source, snapshot.line)
  if (around === null) {
    // No code to hang the values on: they follow the position as a list
    if (snapshot.valueLines.length > 0) blocks.push(valueList(snapshot.valueLines))
  } else {
    const { code } = around
    const fence = fenceFor(code)
    blocks.push(`${fence}${languageOf(snapshot.file)}\n${code}\n${fence}`)
    if (snapshot.valueLines.length > 0) {
      const rows = snapshot.valueLines.map((valueLine) => `${around.row}: ${valueLine}`)
      blocks.push(['```values', 'source: run', ...rows, '```'].join('\n'))
    }
  }
  if (page.picture !== null) {
    blocks.push(
      `<img src="../images/${escapeHtml(page.picture)}" alt="${escapeHtml(page.title)} のときのブラウザ" width="${PICTURE_WIDTH_PX}">`,
    )
  }
  return `${blocks.filter((block) => block !== '').join('\n\n')}\n`
}

/**
 * Builds the Note of a Pause: the meaning, then the values.
 *
 * @param note.meaning - The content of the `--meaning` file.
 * @param note.valueLines - One `name = value` line per chosen value.
 * @returns The meaning (a secret-shaped text in it masked), then `**値**` and the values as a list of
 *   inline code; the meaning alone when there are none.
 * @example
 * noteMarkdown({ meaning: 'カートを送る。', valueLines: ['count = 3'] })
 * // => 'カートを送る。\n\n**値**\n\n- `count = 3`\n'
 */
export function noteMarkdown(note: { meaning: string; valueLines: string[] }): string {
  const blocks = [maskSecrets(note.meaning).trim()]
  if (note.valueLines.length > 0) blocks.push('**値**', valueList(note.valueLines))
  return `${blocks.filter((block) => block !== '').join('\n\n')}\n`
}

function valueList(valueLines: string[]): string {
  return valueLines.map((valueLine) => `- ${inlineCode(valueLine)}`).join('\n')
}

/** The fence language of a file, by its extension; `''` for one the Explainer does not highlight. */
function languageOf(file: string): string {
  const extension = path.extname(file).slice(1).toLowerCase()
  return LANGUAGES.has(extension) ? extension : ''
}

/** A code fence longer than any run of backticks in the code, three at least. */
function fenceFor(code: string): string {
  let longestRun = 0
  // Counted one run at a time: a generated line can hold more runs than one call takes arguments
  for (const run of code.matchAll(/`+/g)) longestRun = Math.max(longestRun, run[0].length)
  return '`'.repeat(Math.max(3, longestRun + 1))
}
