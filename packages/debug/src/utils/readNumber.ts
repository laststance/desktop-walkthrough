/**
 * Reads a number property of a JSON object an IDE or a state file returned.
 *
 * @param record - The object.
 * @param key - The property's name.
 * @returns
 * - The property's value when it is a finite number
 * - `undefined` when it is missing or anything else
 * @example
 * readNumber({ line: 31 }, 'line')   // => 31
 * readNumber({ line: '31' }, 'line') // => undefined
 */
export function readNumber(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}
