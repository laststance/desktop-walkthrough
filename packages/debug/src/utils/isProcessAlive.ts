/**
 * Tells whether a process still runs.
 *
 * @param pid - The process's id.
 * @returns
 * - `true` when a process has that id (one of another user counts: the signal is refused, not the id)
 * - `false` when none has
 * @example
 * isProcessAlive(process.pid) // => true
 */
export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'EPERM'
  }
}
