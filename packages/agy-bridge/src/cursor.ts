/**
 * Raw-byte cursor for HUD -> bridge JSONL files (`inbox.jsonl` and `control.jsonl`).
 *
 * Why it exists: HUD appends UTF-8 JSON lines while hooks and `dw watch-inbox` consume them under
 * the shared kernel flock (`bridge/bridge.lock`). Reading raw bytes up to the last complete `\n`
 * guarantees multi-byte UTF-8 characters never skew offsets and a partially written trailing record
 * is left untouched until its newline arrives.
 */
import fs from 'node:fs'

import { atomicWrite } from './fs'

/** Result of inspecting unread complete JSONL records without advancing the persisted cursor yet. */
export interface UnreadBatch {
  /** Parsed JSON objects from complete newline-terminated lines in file order. */
  records: Record<string, unknown>[]
  /** Exact raw byte offset immediately after the last complete `\n` read. */
  nextOffset: number
  /** True when the offset file did not exist yet (or the file shrank) and was initialized to EOF. */
  initializedToEnd: boolean
  /** True when at least one complete newline-terminated byte range was consumed past the stored offset. */
  consumedCompleteBytes: boolean
}

/** Chunk size used when scanning backward for the last complete newline boundary on cursor init. */
const TAIL_SCAN_CHUNK_BYTES = 4_096

/**
 * Find the byte offset immediately after the last `\n` in `filePath` (or `0` if none exists).
 *
 * Keeps cursor initialization on a complete record boundary so an in-flight partial write without
 * its trailing newline is left unread rather than skipped mid-line.
 */
function findLastNewlineOffset(filePath: string, fileSize: number): number {
  if (fileSize <= 0) return 0
  const fd = fs.openSync(filePath, 'r')
  try {
    let remaining = fileSize
    const buf = Buffer.allocUnsafe(Math.min(TAIL_SCAN_CHUNK_BYTES, fileSize))
    while (remaining > 0) {
      const chunkLen = Math.min(buf.length, remaining)
      const chunkStart = remaining - chunkLen
      let got = 0
      while (got < chunkLen) {
        const n = fs.readSync(fd, buf, got, chunkLen - got, chunkStart + got)
        if (n <= 0) break
        got += n
      }
      const idx = buf.subarray(0, got).lastIndexOf(0x0a)
      if (idx !== -1) {
        return chunkStart + idx + 1
      }
      remaining = chunkStart
    }
    return 0
  } finally {
    fs.closeSync(fd)
  }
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
    return { records: [], nextOffset: 0, initializedToEnd: false, consumedCompleteBytes: false }
  }

  // Distinguish a genuinely missing offset file (ENOENT -> initialize) from a read error
  // (EACCES/EISDIR/EIO -> leave the existing cursor untouched instead of skipping to EOF).
  let rawOffset: string
  try {
    rawOffset = fs.readFileSync(offsetPath, 'utf8').trim()
  } catch (err) {
    if ((err as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
      const boundary = findLastNewlineOffset(filePath, stat.size)
      return { records: [], nextOffset: boundary, initializedToEnd: true, consumedCompleteBytes: false }
    }
    return { records: [], nextOffset: 0, initializedToEnd: false, consumedCompleteBytes: false }
  }

  // Validate the entire decimal string so corrupt prefixes like "0junk" take malformed recovery
  // instead of replaying from byte 0.
  const parsed = /^\d+$/.test(rawOffset) ? Number(rawOffset) : Number.NaN
  // Empty/malformed offset or file truncated/replaced: start after the last complete newline
  // so old lines are never replayed while any in-flight partial trailing write remains unread.
  if (!Number.isSafeInteger(parsed) || parsed < 0 || stat.size < parsed) {
    const boundary = findLastNewlineOffset(filePath, stat.size)
    return { records: [], nextOffset: boundary, initializedToEnd: true, consumedCompleteBytes: false }
  }
  if (stat.size === parsed) {
    return { records: [], nextOffset: parsed, initializedToEnd: false, consumedCompleteBytes: false }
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
    return { records: [], nextOffset: parsed, initializedToEnd: false, consumedCompleteBytes: false }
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
  return { records, nextOffset, initializedToEnd: false, consumedCompleteBytes: true }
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
