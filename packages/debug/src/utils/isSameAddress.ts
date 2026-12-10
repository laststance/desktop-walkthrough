/**
 * Whether two web addresses name one page, compared as a browser normalizes them; `goToPage` asks it of
 * a tab's address and the page it is sent to, so a tab that is there already is not loaded again.
 *
 * @param left - An address, or `undefined` for a tab that reports none.
 * @param right - The other address.
 * @returns
 * - `true` when both parse and their normalized forms are equal
 * - `false` when either is missing or no address
 * @example
 * isSameAddress('http://localhost:3457', 'http://localhost:3457/') // => true
 * isSameAddress('http://localhost:3457/cart', 'http://localhost:3457/') // => false
 * isSameAddress(undefined, 'http://localhost:3457/')                // => false
 */
export function isSameAddress(left: string | undefined, right: string | undefined): boolean {
  if (left === undefined || right === undefined) return false
  if (!URL.canParse(left) || !URL.canParse(right)) return false
  return new URL(left).href === new URL(right).href
}
