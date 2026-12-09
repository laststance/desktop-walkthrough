/**
 * Reads a text property of a JSON object an IDE or a state file returned.
 *
 * @param record - The object.
 * @param key - The property's name.
 * @returns
 * - The property's value when it is a string
 * - `undefined` when it is missing or anything else
 * @example
 * readString({ sessionId: 'abc' }, 'sessionId') // => 'abc'
 * readString({ sessionId: 7 }, 'sessionId')     // => undefined
 */
export function readString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key]
  return typeof value === 'string' ? value : undefined
}
