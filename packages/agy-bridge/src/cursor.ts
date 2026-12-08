/**
 * Raw-byte cursor for HUD -> bridge JSONL files (`inbox.jsonl` and `control.jsonl`).
 *
 * Why it exists: HUD appends UTF-8 JSON lines while hooks and `dw watch-inbox` consume them under
 * the shared kernel flock (`bridge/bridge.lock`). Reading raw bytes up to the last complete `\n`
 * guarantees multi-byte UTF-8 characters never skew offsets and a partially written trailing record
 * is left untouched until its newline arrives.
 */
import fs from 'node:fs'

import { atomicWrite, readTrimmed } from './fs'

/** Result of inspecting unread complete JSONL records without advancing the persisted cursor yet. */
export interface UnreadBatch {
  /** Parsed JSON objects from complete newline-terminated lines in file order. */
  records: Record<string, unknown>[]
  /** Exact raw byte offset immediately after the last complete `\n` read. */
  nextOffset: number
  /** True when the offset file did not exist yet (or the file shrank) and was initialized to EOF. */
  initializedToEnd: boolean
}

/**
 * Read unread complete JSON lines from `filePath` starting at the byte offset in `offsetPath`.
 *
 * Does NOT commit `nextOffset` — callers call {@link commitOffset} only after handling/flushing
 * output, so a broken pipe or crash before delivery never silently drops a message.
 *
 * @param filePath - JSONL file written by the HUD (`inbox.jsonl` or `control.jsonl`).
 * @param offsetPath - Persisted raw-byte cursor file (`inbox.offset` or `control.offset`).
 * @returns Parsed records and the new raw-byte offset to commit.
 */
export function peekUnreadJsonl(filePath: string, offsetPath: string): UnreadBatch {
  let stat: fs.Stats
  try {
    stat = fs.statSync(filePath)
  } catch {
    return { records: [], nextOffset: 0, initializedToEnd: false }
  }

  const rawOffset = readTrimmed(offsetPath)
  const parsed = rawOffset === '' ? Number.NaN : Number.parseInt(rawOffset, 10)
  // First poll (no offset file) or file truncated/replaced: start at EOF so old lines are never replayed.
  if (!Number.isFinite(parsed) || parsed < 0 || stat.size < parsed) {
    return { records: [], nextOffset: stat.size, initializedToEnd: true }
  }
  if (stat.size === parsed) {
    return { records: [], nextOffset: parsed, initializedToEnd: false }
  }

  const length = stat.size - parsed
  const buf = Buffer.allocUnsafe(length)
  const fd = fs.openSync(filePath, 'r')
  let bytesRead = 0
  try {
    while (bytesRead < length) {
      const n = fs.readSync(fd, buf, bytesRead, length - bytesRead, parsed + bytesRead)
      if (n <= 0) break
      bytesRead += n
    }
  } finally {
    fs.closeSync(fd)
  }

  const slice = buf.subarray(0, bytesRead)
  // Only advance through the last newline byte so a partial trailing write stays unread.
  const lastNewline = slice.lastIndexOf(0x0a)
  if (lastNewline === -1) {
    return { records: [], nextOffset: parsed, initializedToEnd: false }
  }

  const completeBytes = slice.subarray(0, lastNewline + 1)
  const nextOffset = parsed + completeBytes.length
  const records: Record<string, unknown>[] = []
  for (const line of completeBytes.toString('utf8').split('\n')) {
    const trimmed = line.trim()
    if (trimmed === '') continue
    try {
      const item: unknown = JSON.parse(trimmed)
      if (typeof item === 'object' && item !== null && !Array.isArray(item)) {
        records.push(item as Record<string, unknown>)
      }
    } catch {
      // Skip corrupt line while still advancing past its newline so one bad line cannot wedge the queue.
    }
  }
  return { records, nextOffset, initializedToEnd: false }
}

/**
 * Persist the raw-byte offset atomically after records have been delivered or initialized.
 *
 * @param offsetPath - Persisted offset file path.
 * @param offset - Non-negative byte offset.
 */
export function commitOffset(offsetPath: string, offset: number): void {
  atomicWrite(offsetPath, `${Math.max(0, Math.floor(offset))}\n`)
}
