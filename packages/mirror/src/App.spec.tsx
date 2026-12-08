import { liveWhileToolRuns, turnInProgress } from '@dw/protocol/fixtures'
import type { TranscriptDocument } from '@dw/protocol'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, test } from 'vitest'

import { App } from './App'
import { receiveLive, receiveTranscript, resetStore } from './store'

/** Attach real clamping scroll geometry to `.mirror-scroll` under happy-dom (which has no layout engine). */
function attachScrollGeometry(
  container: HTMLElement,
  initial: { clientHeight: number; scrollHeight: number },
) {
  const scrollEl = container.querySelector<HTMLElement>('.mirror-scroll')
  if (!scrollEl) throw new Error('expected .mirror-scroll element')
  let clientHeight = initial.clientHeight
  let scrollHeight = initial.scrollHeight
  let scrollTop = 0

  Object.defineProperties(scrollEl, {
    clientHeight: {
      configurable: true,
      get: () => clientHeight,
    },
    scrollHeight: {
      configurable: true,
      get: () => scrollHeight,
    },
    scrollTop: {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = Math.max(0, Math.min(value, Math.max(0, scrollHeight - clientHeight)))
      },
    },
  })

  return {
    element: scrollEl,
    setGeometry(next: { clientHeight?: number; scrollHeight?: number }) {
      if (next.clientHeight !== undefined) clientHeight = next.clientHeight
      if (next.scrollHeight !== undefined) scrollHeight = next.scrollHeight
      // Mirror a real browser clamping scrollTop when content shrinks or the viewport grows
      scrollTop = Math.max(0, Math.min(scrollTop, Math.max(0, scrollHeight - clientHeight)))
    },
  }
}

function transcriptDoc(sessionId: string, rowIds: string[], dropped = 0): TranscriptDocument {
  return {
    v: 1,
    sessionId,
    dropped,
    rows: rowIds.map((id) => ({ kind: 'reply', id, text: `Reply ${id}`, isFirstOfReply: true })),
  }
}

beforeEach(() => {
  resetStore()
})

afterEach(() => {
  Reflect.deleteProperty(document, 'visibilityState')
  delete window.dwMirror
  delete window.dwMirrorPosted
})

test('shows the prompt of a turn the HUD handed over', () => {
  // Arrange
  render(<App />)

  // Act
  act(() => {
    receiveTranscript(turnInProgress)
  })

  // Assert
  expect(screen.getByText('run the tests').isConnected).toBe(true)
})

test('keeps the last transcript when the HUD hands over something that is not a transcript', () => {
  // Arrange
  render(<App />)
  act(() => {
    receiveTranscript(turnInProgress)
  })

  // Act
  let accepted = true
  act(() => {
    accepted = receiveTranscript({ rows: 'nonsense' })
  })

  // Assert
  expect(accepted).toBe(false)
  expect(screen.getByText('run the tests').isConnected).toBe(true)
})

test('scrolls to the newest Row immediately when the first Transcript arrives', () => {
  // Arrange
  const { container } = render(<App />)
  const scroll = attachScrollGeometry(container, { clientHeight: 200, scrollHeight: 100 })

  // Act: first Transcript arrives and makes content taller than the viewport
  act(() => {
    scroll.setGeometry({ scrollHeight: 900 })
    receiveTranscript(transcriptDoc('session-1', ['r1', 'r2']))
  })

  // Assert
  expect(scroll.element.scrollTop).toBe(700)
})

test('keeps following new Rows when shrink clamps scrollTop right before a new Transcript arrives', () => {
  // Arrange
  const { container } = render(<App />)
  const scroll = attachScrollGeometry(container, { clientHeight: 200, scrollHeight: 1000 })
  act(() => {
    receiveTranscript(transcriptDoc('session-1', ['r1', 'r2']))
  })

  // Act: zoom out or spinner hiding shrinks maxScrollTop (clamping scrollTop to 500), then a new Row arrives before scroll fires
  scroll.setGeometry({ scrollHeight: 700 })
  act(() => {
    scroll.setGeometry({ scrollHeight: 850 })
    receiveTranscript(transcriptDoc('session-1', ['r1', 'r2', 'r3']))
  })
  fireEvent.scroll(scroll.element)
  act(() => {
    scroll.setGeometry({ scrollHeight: 950 })
    receiveTranscript(transcriptDoc('session-1', ['r1', 'r2', 'r3', 'r4']))
  })

  // Assert
  expect(scroll.element.scrollTop).toBe(750)
})

test('re-pins and scrolls to the latest Row when switching to another Session after the reader scrolled up', () => {
  // Arrange
  const { container } = render(<App />)
  const scroll = attachScrollGeometry(container, { clientHeight: 200, scrollHeight: 1000 })
  act(() => {
    receiveTranscript(transcriptDoc('session-1', ['r1', 'r2']))
  })
  scroll.element.scrollTop = 150
  fireEvent.scroll(scroll.element)

  // Act: another Session arrives
  act(() => {
    scroll.setGeometry({ scrollHeight: 1200 })
    receiveTranscript(transcriptDoc('session-2', ['s2-r1', 's2-r2']))
  })

  // Assert
  expect(scroll.element.scrollTop).toBe(1000)
})

test('re-pins and scrolls to the latest Row when a fresh Transcript replaces all Rows in the same Session', () => {
  // Arrange
  const { container } = render(<App />)
  const scroll = attachScrollGeometry(container, { clientHeight: 200, scrollHeight: 1000 })
  act(() => {
    receiveTranscript(transcriptDoc('session-1', ['r1', 'r2']))
  })
  scroll.element.scrollTop = 150
  fireEvent.scroll(scroll.element)

  // Act: fresh Transcript with disjoint Rows replaces the old one (e.g. /clear)
  act(() => {
    scroll.setGeometry({ scrollHeight: 900 })
    receiveTranscript(transcriptDoc('session-1', ['fresh-1', 'fresh-2']))
  })

  // Assert
  expect(scroll.element.scrollTop).toBe(700)
})

test('leaves the reader where they scrolled up when new Rows arrive in the same Session', () => {
  // Arrange
  const { container } = render(<App />)
  const scroll = attachScrollGeometry(container, { clientHeight: 200, scrollHeight: 1000 })
  act(() => {
    receiveTranscript(transcriptDoc('session-1', ['r1', 'r2']))
  })
  scroll.element.scrollTop = 150
  fireEvent.scroll(scroll.element)

  // Act: another Row arrives in the same Session
  act(() => {
    scroll.setGeometry({ scrollHeight: 1200 })
    receiveTranscript(transcriptDoc('session-1', ['r1', 'r2', 'r3']))
  })

  // Assert
  expect(scroll.element.scrollTop).toBe(150)
})

test('scrolls to the bottom when the document becomes visible after mounting at zero height', () => {
  // Arrange: Mirror mounted hidden (`clientHeight === 0`) with an existing Transcript
  const { container } = render(<App />)
  const scroll = attachScrollGeometry(container, { clientHeight: 0, scrollHeight: 1000 })
  act(() => {
    receiveTranscript(transcriptDoc('session-1', ['r1', 'r2']))
  })
  fireEvent.scroll(scroll.element)

  // Act: web view becomes visible with real height
  scroll.setGeometry({ clientHeight: 200 })
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
  fireEvent(document, new Event('visibilitychange'))

  // Assert
  expect(scroll.element.scrollTop).toBe(800)
})

test('leaves the reader where they scrolled up when the document becomes visible again', () => {
  // Arrange
  const { container } = render(<App />)
  const scroll = attachScrollGeometry(container, { clientHeight: 200, scrollHeight: 1000 })
  act(() => {
    receiveTranscript(transcriptDoc('session-1', ['r1', 'r2']))
  })
  scroll.element.scrollTop = 150
  fireEvent.scroll(scroll.element)

  // Act: Mirror is revealed again without switching Sessions
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
  fireEvent(document, new Event('visibilitychange'))

  // Assert
  expect(scroll.element.scrollTop).toBe(150)
})

test('keeps following the bottom when the window resizes while pinned', () => {
  // Arrange
  const { container } = render(<App />)
  const scroll = attachScrollGeometry(container, { clientHeight: 200, scrollHeight: 1000 })
  act(() => {
    receiveTranscript(transcriptDoc('session-1', ['r1', 'r2']))
  })

  // Act: window narrows so lines wrap taller, resize runs before the frame scroll event
  scroll.setGeometry({ clientHeight: 150, scrollHeight: 1300 })
  fireEvent(window, new Event('resize'))
  fireEvent.scroll(scroll.element)

  // Assert
  expect(scroll.element.scrollTop).toBe(1150)
})

test('window.dwMirror.scrollToBottom re-pins and scrolls to the latest Row after scrolling up', async () => {
  // Arrange
  const { container } = render(<App />)
  const scroll = attachScrollGeometry(container, { clientHeight: 200, scrollHeight: 1000 })
  const { installHost } = await import('./host')
  installHost()
  act(() => {
    receiveTranscript(transcriptDoc('session-1', ['r1', 'r2']))
  })
  scroll.element.scrollTop = 150
  fireEvent.scroll(scroll.element)

  // Act: HUD explicitly requests scrollToBottom, then another Row arrives
  act(() => {
    window.dwMirror?.scrollToBottom()
  })
  act(() => {
    scroll.setGeometry({ scrollHeight: 1200 })
    receiveTranscript(transcriptDoc('session-1', ['r1', 'r2', 'r3']))
  })

  // Assert
  expect(scroll.element.scrollTop).toBe(1000)
})

test('leaves an unpinned reader in place when window resize reflow shifts scrollTop to the prior bottom', () => {
  // Arrange: reader scrolled up from the bottom (800)
  const { container } = render(<App />)
  const scroll = attachScrollGeometry(container, { clientHeight: 200, scrollHeight: 1000 })
  act(() => {
    receiveTranscript(transcriptDoc('session-1', ['r1', 'r2']))
  })
  scroll.element.scrollTop = 150
  fireEvent.scroll(scroll.element)

  // Act: narrowing wraps text taller and scroll-anchoring moves scrollTop to the old max (800)
  scroll.setGeometry({ scrollHeight: 1600 })
  scroll.element.scrollTop = 800
  fireEvent(window, new Event('resize'))

  // Assert
  expect(scroll.element.scrollTop).toBe(800)
})

test('re-pins and scrolls to the latest Row after the same Session clears to empty and receives new Rows', () => {
  // Arrange: reader scrolled up in session-1
  const { container } = render(<App />)
  const scroll = attachScrollGeometry(container, { clientHeight: 200, scrollHeight: 1000 })
  act(() => {
    receiveTranscript(transcriptDoc('session-1', ['r1', 'r2']))
  })
  scroll.element.scrollTop = 150
  fireEvent.scroll(scroll.element)

  // Act: /clear empties rows, then new rows arrive in the same Session
  act(() => {
    scroll.setGeometry({ scrollHeight: 0 })
    receiveTranscript(transcriptDoc('session-1', []))
  })
  act(() => {
    scroll.setGeometry({ scrollHeight: 900 })
    receiveTranscript(transcriptDoc('session-1', ['r3', 'r4']))
  })

  // Assert
  expect(scroll.element.scrollTop).toBe(700)
})

test('re-pins and scrolls to the latest Row when dropped decreases in the same Session', () => {
  // Arrange: reader scrolled up in a trimmed Transcript (`dropped: 5`)
  const { container } = render(<App />)
  const scroll = attachScrollGeometry(container, { clientHeight: 200, scrollHeight: 1000 })
  act(() => {
    receiveTranscript(transcriptDoc('session-1', ['r1', 'r2'], 5))
  })
  scroll.element.scrollTop = 150
  fireEvent.scroll(scroll.element)

  // Act: fresh Transcript resets dropped to 0 (even if a Row id matches)
  act(() => {
    scroll.setGeometry({ scrollHeight: 900 })
    receiveTranscript(transcriptDoc('session-1', ['r1', 'r3'], 0))
  })

  // Assert
  expect(scroll.element.scrollTop).toBe(700)
})

test('leaves the reader where they scrolled up when a live update commits before the scroll event fires', () => {
  // Arrange
  const { container } = render(<App />)
  const scroll = attachScrollGeometry(container, { clientHeight: 200, scrollHeight: 1000 })
  act(() => {
    receiveTranscript(transcriptDoc('session-1', ['r1', 'r2']))
  })

  // Act: reader scrolls up and a live update commits with unchanged scroll geometry before scroll fires
  scroll.element.scrollTop = 150
  act(() => {
    receiveLive(liveWhileToolRuns)
  })

  // Assert
  expect(scroll.element.scrollTop).toBe(150)
})

test('window.dwMirror.scrollToBottom still scrolls a mounted Mirror after a second Mirror unmounts', async () => {
  // Arrange: mount two App instances, then unmount the second
  const first = render(<App />)
  const second = render(<App />)
  const scroll = attachScrollGeometry(first.container, { clientHeight: 200, scrollHeight: 1000 })
  const { installHost } = await import('./host')
  installHost()
  act(() => {
    receiveTranscript(transcriptDoc('session-1', ['r1', 'r2']))
  })
  second.unmount()
  scroll.element.scrollTop = 150
  fireEvent.scroll(scroll.element)

  // Act
  act(() => {
    window.dwMirror?.scrollToBottom()
  })

  // Assert
  expect(scroll.element.scrollTop).toBe(800)
})
