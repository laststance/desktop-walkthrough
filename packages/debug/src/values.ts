/**
 * Which run-time values a Pause shows, and how each is written: the ones the agent asked for, then
 * the ones the paused line names, six at most, each as one short line with secrets masked.
 *
 * `dw debug show` calls {@link chooseValues} with the frame's values, then {@link valueLine} on each.
 */
import { maskSecrets } from '../../../hooks/secrets'
import type { Value } from './backend'
import {
  MAX_EVALUATED_NAMES,
  MAX_SHOWN_VALUES,
  SECRET_MASK,
  UNREADABLE_VALUE,
  VALUE_LINE_MAX_CHARS,
} from './constants'

/** A value picked for a Pause: the name it is shown under and its text as the debugger gave it. */
export type ChosenValue = Pick<Value, 'name' | 'value'>

/** How the values of the paused frame are read. */
export type ValueReaders = {
  /**
   * The frame's top-level values, in the debugger's order. Empty where a debugger lists none for a
   * frame (PhpStorm's JavaScript debugger): values are then read by evaluating names.
   */
  topLevel: Value[]
  /** The value below a top-level one: `['cart', 'items']`. */
  valueAt: (path: string[]) => Promise<Value>
  evaluate: (expression: string) => Promise<Value>
}

/** A `--values` entry made of these characters alone is a name or a dotted path; anything else is an expression. */
const NAME_OR_PATH = /^[A-Za-z0-9_$.]+$/
/** A character that can be part of a variable's name: a name on a line stands as a whole word between two that are not. */
const NAME_CHARACTER = /[A-Za-z0-9_$]/
/** A name on a line of code: not part of a longer one, and no property behind a dot. */
const NAME_ON_A_LINE = /(?<![A-Za-z0-9_$.])[$A-Za-z_][A-Za-z0-9_$]*/g
/** Texts in quotes and a comment at the end of a line: the names inside them are no variables. */
const QUOTED_OR_COMMENT = /(["'`])(?:\\.|(?!\1).)*\1|\/\/.*$/g
/** A name that says its value is a secret. */
const SECRET_NAME =
  /token|secret|passw|passphrase|credential|pwd|authorization|cookie|api[_-]?key|access[_-]?key|private[_-]?key|session/i
/** `pass` and `auth` as a word of their own in a name, in any case (`pass`, `Auth`, `db_pass`, `AUTH`), not `passed` or `author`. */
const SECRET_SHORT_WORD = /(?:^|[^A-Za-z])(?:pass|auth)(?![A-Za-z])/i
/** The same two as a word inside a camel-case name (`dbPass`, `basicAuth`), not `compass`. */
const SECRET_SHORT_CAMEL_WORD = /[a-z](?:Pass|Auth)(?![a-z])/

/** Whether a value's or a field's name sounds like a secret. */
function soundsSecret(name: string): boolean {
  return SECRET_NAME.test(name) || SECRET_SHORT_WORD.test(name) || SECRET_SHORT_CAMEL_WORD.test(name)
}
/**
 * A field's key in a value's preview, up to where its value begins: `password: `, `"token" => `, `apiKey=`.
 * A key begins where a word does: a long word with no field in it (an encoded file) is then read
 * once, not again from each of its characters.
 */
const FIELD_KEY = /((?:\\?["'])?)(?<![\w$.-])([\w$.-]+)\1\s*(?:=>|[:=])\s*/g

/**
 * Masks every field of a value's preview whose key sounds like a secret, with all of its value: a
 * quoted text, a bare word, or a whole `{…}` / `[…]` however deep. A value the debugger cut off
 * before it closed is masked to the end of the text.
 *
 * @example
 * maskSecretFields('Object {session: {user: {id: 1}, sid: "x"}, total: 5}') // => 'Object {session: •••, total: 5}'
 */
function maskSecretFields(preview: string): string {
  let masked = ''
  let from = 0
  FIELD_KEY.lastIndex = 0
  for (let key = FIELD_KEY.exec(preview); key !== null; key = FIELD_KEY.exec(preview)) {
    if (!soundsSecret(key[2] ?? '')) continue
    const valueStart = key.index + key[0].length
    const valueEnd = endOfValue(preview, valueStart)
    masked += preview.slice(from, valueStart) + SECRET_MASK
    from = valueEnd
    FIELD_KEY.lastIndex = valueEnd
  }
  return masked + preview.slice(from)
}

/** How many backslashes stand right before `index`. */
function backslashesBefore(text: string, index: number): number {
  let count = 0
  while (text[index - 1 - count] === '\\') count++
  return count
}

/** Where the value that begins at `start` ends: after its closing quote or bracket, or before the next separator. */
function endOfValue(text: string, start: number): number {
  if (text.startsWith('\\"', start) || text.startsWith("\\'", start)) {
    // A text inside a text (JSON in a string): it ends at its own escaped quote
    const quote = text.slice(start, start + 2)
    // A quote inside that text has two more backslashes before it (`\\\"`), a backslash that ends the
    // text four (`\\\\\"`): only a quote with a multiple of four before it closes the text
    let close = text.indexOf(quote, start + 2)
    while (close !== -1 && backslashesBefore(text, close) % 4 === 2) close = text.indexOf(quote, close + 2)
    return close === -1 ? text.length : close + 2
  }
  const first = text[start] ?? ''
  if (first === '"' || first === "'") {
    for (let index = start + 1; index < text.length; index++) {
      if (text[index] === '\\') index++
      else if (text[index] === first) return index + 1
    }
    return text.length
  }
  if (first === '{' || first === '[') {
    let depth = 0
    let quote = ''
    for (let index = start; index < text.length; index++) {
      const character = text[index] ?? ''
      if (quote !== '') {
        if (character === '\\') index++
        else if (character === quote) quote = ''
      } else if (character === '"' || character === "'") quote = character
      else if (character === '{' || character === '[') depth++
      else if ((character === '}' || character === ']') && --depth === 0) return index + 1
    }
    // Cut off by the debugger before it closed: the rest belongs to it
    return text.length
  }
  // A bare value may be several words or pairs (`Authorization: Bearer abc`, `Cookie: a=(1); sid=…`): it
  // runs to the next comma, or to the bracket that closes what holds it (one it did not open itself).
  // Too much masked is the safe side
  let depth = 0
  for (let index = start; index < text.length; index++) {
    const character = text[index] ?? ''
    if ('([{'.includes(character)) depth++
    else if (')]}'.includes(character)) {
      if (depth === 0) return index
      depth--
    } else if (character === ',' && depth === 0) return index
  }
  return text.length
}

/** PHP's superglobals that preview the environment, the server's settings, cookies and the session. */
const SECRET_SUPERGLOBAL = /\$_(?:ENV|SERVER|COOKIE|SESSION)(?![A-Za-z0-9_])/
/** PHP's superglobals: request data and the environment, never picked unasked. */
const SUPERGLOBAL = /^\$(?:_(?:ENV|SERVER|COOKIE|SESSION|REQUEST|GET|POST|FILES)|GLOBALS)$/
/** Words of JavaScript, TypeScript and PHP that are no variables. */
const KEYWORDS = new Set(
  `abstract array as async await break case catch class clone const continue declare default delete do echo
  else elseif empty enum export extends false final finally fn for foreach from function get global if
  implements import in instanceof interface isset keyof let list match namespace new null of print private
  protected public readonly require return satisfies self set static super switch this throw true try type
  typeof undefined unset use var void while yield`.split(/\s+/),
)

/**
 * Picks the values a Pause shows; `dw debug show` calls it once per Pause.
 *
 * @param requested - The `--values` entries, in the order given: a top-level name, a dotted path below
 *   one, or (with any character outside `[A-Za-z0-9_$.]`) an expression.
 * @param pausedLine - The text of the paused line, or `null` when the local file could not be read.
 * @param readers - How the frame's values are read.
 * @returns
 * - First each requested entry, then the values the paused line names as a whole word
 * - With neither: the frame's first values
 * - Six at most; an entry the debugger could not read is kept and says so; PHP's superglobals are
 *   never picked unasked
 * @example
 * await chooseValues(['cart.items'], 'const total = sum(cart, coupon)', readers)
 * // => [{ name: 'cart.items', value: 'Array(3)' }, { name: 'total', … }, { name: 'cart', … }, { name: 'coupon', … }]
 */
export async function chooseValues(
  requested: string[],
  pausedLine: string | null,
  readers: ValueReaders,
): Promise<ChosenValue[]> {
  const listsValues = readers.topLevel.length > 0
  const chosen: ChosenValue[] = []
  for (const entry of requested.slice(0, MAX_SHOWN_VALUES)) {
    chosen.push(await readRequested(entry, readers, listsValues))
  }
  // The asked-for values fill every place: what the paused line names would be read and then dropped
  if (chosen.length >= MAX_SHOWN_VALUES) return chosen
  const candidates = listsValues
    ? listedCandidates(readers.topLevel, pausedLine, chosen.length > 0)
    : await evaluatedCandidates(pausedLine, readers)
  for (const value of candidates) {
    if (chosen.length >= MAX_SHOWN_VALUES) break
    if (!chosen.some((earlier) => earlier.name === value.name))
      chosen.push({ name: value.name, value: value.value })
  }
  return chosen
}

/** One `--values` entry read the way its spelling asks for; a read that fails is shown as not readable. */
async function readRequested(
  entry: string,
  readers: ValueReaders,
  listsValues: boolean,
): Promise<ChosenValue> {
  try {
    // A debugger that lists no values has nothing to look a name or a path up in: everything is evaluated
    if (!listsValues || !NAME_OR_PATH.test(entry))
      return { name: entry, value: (await readers.evaluate(entry)).value }
    if (entry.includes('.')) return { name: entry, value: (await readers.valueAt(entry.split('.'))).value }
    const ownValue = readers.topLevel.find((value) => value.name === entry)
    // A name the frame does not list itself (a closure's variable) is asked of the evaluator
    return { name: entry, value: (ownValue ?? (await readers.evaluate(entry))).value }
  } catch {
    return { name: entry, value: UNREADABLE_VALUE }
  }
}

/**
 * What a frame's own list offers beside the asked-for values: the values the paused line names; when
 * it names none and nothing was asked for, the frame's first values.
 */
function listedCandidates(topLevel: Value[], pausedLine: string | null, wasAsked: boolean): ChosenValue[] {
  const offered = topLevel.filter((value) => !SUPERGLOBAL.test(value.name))
  const named = pausedLine === null ? [] : offered.filter((value) => standsAsWord(value.name, pausedLine))
  return named.length === 0 && !wasAsked ? offered : named
}

/**
 * Where a debugger lists no values for the frame: the names on the paused line, each asked of the
 * evaluator. A name that is no value here (a type, a tag, a `const` not yet initialised) is passed over.
 */
async function evaluatedCandidates(pausedLine: string | null, readers: ValueReaders): Promise<ChosenValue[]> {
  if (pausedLine === null) return []
  const values: ChosenValue[] = []
  for (const name of namesOn(pausedLine).slice(0, MAX_EVALUATED_NAMES)) {
    if (values.length >= MAX_SHOWN_VALUES) break
    try {
      values.push({ name, value: (await readers.evaluate(name)).value })
    } catch {
      // Not a value at this line
    }
  }
  return values
}

/**
 * The names a line of code holds that can be variables, in the order they appear, each once: no
 * keyword, no property behind a dot, no name that is called, nothing inside quotes or a comment.
 */
function namesOn(line: string): string[] {
  const code = line.replace(QUOTED_OR_COMMENT, ' ')
  const names: string[] = []
  for (const found of code.matchAll(NAME_ON_A_LINE)) {
    const name = found[0]
    const isCalled = /^\s*\(/.test(code.slice(found.index + name.length))
    if (isCalled || KEYWORDS.has(name) || SUPERGLOBAL.test(name) || names.includes(name)) continue
    names.push(name)
  }
  return names
}

/** Whether `name` appears on `line` with no name character right before or after it. */
function standsAsWord(name: string, line: string): boolean {
  if (name === '') return false
  for (let start = line.indexOf(name); start !== -1; start = line.indexOf(name, start + 1)) {
    const before = line[start - 1] ?? ''
    const after = line[start + name.length] ?? ''
    if (!NAME_CHARACTER.test(before) && !NAME_CHARACTER.test(after)) return true
  }
  return false
}

/**
 * Splits a `--values` list at its commas, but not at a comma inside brackets or quotes: an entry may
 * be an expression. `dw debug show` calls it on the option's text.
 *
 * @param list - The option's text.
 * @returns The entries, trimmed, without empty ones.
 * @example
 * splitValues('count, items.slice(0, 2), names["a,b"]') // => ['count', 'items.slice(0, 2)', 'names["a,b"]']
 */
export function splitValues(list: string): string[] {
  const entries: string[] = []
  let entry = ''
  let depth = 0
  let quote = ''
  for (let index = 0; index < list.length; index++) {
    const character = list[index] ?? ''
    if (quote !== '') {
      // Inside a quoted text only its own closing quote counts; a backslash takes the next character with it
      if (character === '\\') entry += character + (list[++index] ?? '')
      else {
        if (character === quote) quote = ''
        entry += character
      }
      continue
    }
    if (character === ',' && depth === 0) {
      entries.push(entry)
      entry = ''
      continue
    }
    if (character === '"' || character === "'" || character === '`') quote = character
    else if ('([{'.includes(character)) depth++
    else if (')]}'.includes(character)) depth = Math.max(0, depth - 1)
    entry += character
  }
  entries.push(entry)
  return entries.map((piece) => piece.trim()).filter((piece) => piece !== '')
}

/**
 * Writes one value as a Note and a page show it; `dw debug show` calls it on each chosen value.
 *
 * @param chosen - The value's name and text.
 * @returns `name = value` on one line: white space collapsed, the value of a secret-named name, of
 *   PHP's `$_ENV`, `$_SERVER`, `$_COOKIE` and `$_SESSION`, of a secret-named field inside the value's
 *   preview (`body = Object {password: •••}`), and every secret-shaped text replaced with `•••`, cut
 *   to 80 characters (79 and `…`).
 * @example
 * valueLine({ name: 'count', value: '3' })          // => 'count = 3'
 * valueLine({ name: 'apiKey', value: '"ghp_…"' })   // => 'apiKey = •••'
 */
export function valueLine(chosen: ChosenValue): string {
  const isSecret = soundsSecret(chosen.name) || SECRET_SUPERGLOBAL.test(chosen.name)
  const shown = isSecret ? SECRET_MASK : maskSecretFields(chosen.value)
  const line = maskSecrets(`${chosen.name} = ${shown}`.replace(/\s+/g, ' ').trim())
  const characters = [...line]
  if (characters.length <= VALUE_LINE_MAX_CHARS) return line
  return `${characters.slice(0, VALUE_LINE_MAX_CHARS - 1).join('')}…`
}
