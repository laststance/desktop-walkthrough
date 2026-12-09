/**
 * Cuts a list into runs of at most `size`, in order; the JetBrains backend sends its breakpoints
 * this way because one tool call takes 50 of them.
 *
 * @param items - The list.
 * @param size - The most one run holds (1 or more).
 * @returns The runs; none for an empty list.
 * @example
 * inBatches([1, 2, 3], 2) // => [[1, 2], [3]]
 */
export function inBatches<T>(items: readonly T[], size: number): T[][] {
  const batches: T[][] = []
  for (let start = 0; start < items.length; start += size) batches.push(items.slice(start, start + size))
  return batches
}
