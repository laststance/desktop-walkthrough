/**
 * Tells a JSON object from every other JSON value; the backends and the state files call it before
 * they read a key of something an IDE or a file returned.
 *
 * @param value - Any parsed JSON value.
 * @returns
 * - `true` for an object that is not an array and not `null`
 * - `false` otherwise
 * @example
 * isRecord({ state: 'paused' }) // => true
 * isRecord(['paused'])          // => false
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
