import { isRecord } from './isRecord'

/**
 * Reads a list property of a JSON object, keeping the entries that are objects.
 *
 * @param record - The object.
 * @param key - The property's name.
 * @returns
 * - The objects of the list, in order
 * - `[]` when the property is missing or no list
 * @example
 * readRecords({ frames: [{ index: 0 }, 'x'] }, 'frames') // => [{ index: 0 }]
 * readRecords({}, 'frames')                              // => []
 */
export function readRecords(record: Record<string, unknown>, key: string): Record<string, unknown>[] {
  const value = record[key]
  return Array.isArray(value) ? value.filter(isRecord) : []
}
