import { WAIT_ANSWER_MARGIN_MS } from '../constants'

/**
 * How long one request of a wait may take: the time left until the wait's deadline, and
 * {@link WAIT_ANSWER_MARGIN_MS} for an answer to arrive. Both backends' `waitForPause` give it to each
 * request they send, and `dw debug wait` to the look before it, so a wait keeps its budget when the
 * IDE stops answering.
 *
 * @param deadline - When the wait's time is over, in milliseconds since 1970.
 * @param now - The time now, on the same clock.
 * @returns Milliseconds: never less than the margin, also once the deadline has passed.
 * @example
 * waitRequestTimeout(10_000, 4_000)  // => 8000
 * waitRequestTimeout(10_000, 12_000) // => 2000
 */
export function waitRequestTimeout(deadline: number, now: number): number {
  return Math.max(deadline - now, 0) + WAIT_ANSWER_MARGIN_MS
}
