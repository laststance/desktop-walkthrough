import type { TranscriptDocument } from '@dw/protocol'
import { useLayoutEffect, useRef } from 'react'

import { LiveArea } from './live/LiveArea'
import { Transcript } from './rows/Transcript'
import { useLive, useTranscript } from './store'
import { useStickToBottom } from './terminal'

/**
 * Whether an incoming Transcript starts a fresh conversation rather than extending the current one.
 *
 * Why it exists: loading the first Transcript, switching Sessions (`sessionId` change), or replacing
 * all Rows with an unrelated set (e.g. `/clear`) should re-pin the Mirror to the newest Row even if
 * the reader had scrolled up earlier. Called by {@link App}.
 *
 * @param previous - The Transcript shown on the prior commit, if any.
 * @param next - The Transcript being committed now, if any.
 * @returns True when the Mirror should re-pin and scroll to the bottom.
 */
function isFreshTranscript(
  previous: TranscriptDocument | undefined,
  next: TranscriptDocument | undefined,
): boolean {
  if (!next) return false
  if (!previous || previous.sessionId !== next.sessionId) return true
  // Clearing rows (/clear), repopulating an empty Transcript, or resetting `dropped` starts a fresh Transcript
  if (
    (previous.rows.length > 0 && next.rows.length === 0) ||
    (previous.rows.length === 0 && next.rows.length > 0) ||
    next.dropped < previous.dropped
  ) {
    return true
  }
  // Same Session without ring-buffer trimming: completely disjoint non-empty Rows signal a fresh Transcript
  if (next.dropped === 0 && previous.rows.length > 0 && next.rows.length > 0) {
    const previousIds = new Set(previous.rows.map((row) => row.id))
    return !next.rows.some((row) => previousIds.has(row.id))
  }
  return false
}

/**
 * The Mirror: the Session's Transcript, drawn row by row, scrolling to follow new Rows, with the live
 * area under it.
 *
 * Why it exists: it is the page's root; `main.tsx` renders it and the HUD's documents reach it through
 * the store.
 */
export function App() {
  const transcript = useTranscript()
  const live = useLive()
  const { ref: scrollRef, follow, pin } = useStickToBottom()
  const previousTranscriptRef = useRef<TranscriptDocument | undefined>(undefined)

  // Sync scroll before paint on every Transcript or live-area commit so layout changes never race scroll events
  useLayoutEffect(() => {
    const isFresh = isFreshTranscript(previousTranscriptRef.current, transcript)
    previousTranscriptRef.current = transcript
    if (isFresh) {
      pin()
      return
    }
    follow()
  })

  return (
    <div className="mirror">
      <div ref={scrollRef} className="mirror-scroll">
        {/* The first child is what grows; the scroll hook watches it */}
        {transcript ? (
          <Transcript key={transcript.sessionId} rows={transcript.rows} />
        ) : (
          <p className="mirror-empty dim dim-inactive">Waiting for the session…</p>
        )}
      </div>
      <LiveArea live={live} />
    </div>
  )
}
