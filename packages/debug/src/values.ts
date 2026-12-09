/**
 * Which run-time values a Pause shows, and how each is written: the ones the agent asked for, then
 * the ones the paused line names, six at most, each as one short line with secrets masked.
 *
 * `dw debug show` calls {@link chooseValues} with the frame's values, then {@link valueLine} on each.
 */
import { maskSecrets } from '../../../hooks/secrets'
import type { Value } from './backend'
import { MAX_SHOWN_VALUES, SECRET_MASK, UNREADABLE_VALUE, VALUE_LINE_MAX_CHARS } from './constants'

/** A value picked for a Pause: the name it is shown under and its text as the debugger gave it. */
export type ChosenValue = Pick<Value, 'name' | 'value'>

/** How the values of the paused frame are read. */
export type ValueReaders = {
  /** The frame's top-level values, in the debugger's order. */
  topLevel: Value[]
  /** The value below a top-level one: `['cart', 'items']`. */
  valueAt: (path: string[]) => Promise<Value>
  evaluate: (expression: string) => Promise<Value>
}

/** A `--values` entry made of these characters alone is a name or a dotted path; anything else is an expression. */
const NAME_OR_PATH = /^[A-Za-z0-9_$.]+$/
/** A character that can be part of a variable's name: a name on a line stands as a whole word between two that are not. */
const NAME_CHARACTER = /[A-Za-z0-9_$]/
/** A name that says its value is a secret. */
const SECRET_NAME = /token|secret|passw|authorization|cookie|api[_-]?key|session/i

/**
 * Picks the values a Pause shows; `dw debug show` calls it once per Pause.
 *
 * @param requested - The `--values` entries, in the order given: a top-level name, a dotted path below
 *   one, or (with any character outside `[A-Za-z0-9_$.]`) an expression.
 * @param pausedLine - The text of the paused line, or `null` when the local file could not be read.
 * @param readers - How the frame's values are read.
 * @returns
 * - First each requested entry, then the top-level values the paused line names as a whole word
 * - With neither: the first top-level values
 * - Six at most; an entry the debugger could not read is kept and says so
 * @example
 * await chooseValues(['cart.items'], 'const total = sum(cart, coupon)', readers)
 * // => [{ name: 'cart.items', value: 'Array(3)' }, { name: 'total', … }, { name: 'cart', … }, { name: 'coupon', … }]
 */
export async function chooseValues(
  requested: string[],
  pausedLine: string | null,
  readers: ValueReaders,
): Promise<ChosenValue[]> {
  const chosen: ChosenValue[] = []
  for (const entry of requested.slice(0, MAX_SHOWN_VALUES)) {
    chosen.push(await readRequested(entry, readers))
  }
  const named =
    pausedLine === null ? [] : readers.topLevel.filter((value) => standsAsWord(value.name, pausedLine))
  // The line's own names follow what was asked for; with neither, the frame's first values stand in
  const fallback = chosen.length === 0 && named.length === 0 ? readers.topLevel : named
  for (const value of fallback) {
    if (chosen.length >= MAX_SHOWN_VALUES) break
    if (!chosen.some((earlier) => earlier.name === value.name))
      chosen.push({ name: value.name, value: value.value })
  }
  return chosen
}

/** One `--values` entry read the way its spelling asks for; a read that fails is shown as not readable. */
async function readRequested(entry: string, readers: ValueReaders): Promise<ChosenValue> {
  try {
    if (!NAME_OR_PATH.test(entry)) return { name: entry, value: (await readers.evaluate(entry)).value }
    if (entry.includes('.')) return { name: entry, value: (await readers.valueAt(entry.split('.'))).value }
    const ownValue = readers.topLevel.find((value) => value.name === entry)
    // A name the frame does not list itself (a closure's variable) is asked of the evaluator
    return { name: entry, value: (ownValue ?? (await readers.evaluate(entry))).value }
  } catch {
    return { name: entry, value: UNREADABLE_VALUE }
  }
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
 * Writes one value as a Note and a page show it; `dw debug show` calls it on each chosen value.
 *
 * @param chosen - The value's name and text.
 * @returns `name = value` on one line: white space collapsed, the value of a secret-named name and
 *   every secret-shaped text replaced with `•••`, cut to 80 characters (79 and `…`).
 * @example
 * valueLine({ name: 'count', value: '3' })          // => 'count = 3'
 * valueLine({ name: 'apiKey', value: '"ghp_…"' })   // => 'apiKey = •••'
 */
export function valueLine(chosen: ChosenValue): string {
  const shownValue = SECRET_NAME.test(chosen.name) ? SECRET_MASK : chosen.value
  const line = maskSecrets(`${chosen.name} = ${shownValue}`.replace(/\s+/g, ' ').trim())
  const characters = [...line]
  if (characters.length <= VALUE_LINE_MAX_CHARS) return line
  return `${characters.slice(0, VALUE_LINE_MAX_CHARS - 1).join('')}…`
}
