import { expect, test } from 'vitest'

import { createPin } from './useStickToBottom'

/** A scroll container of the given height that clamps its position like a real one. */
function scrollBox(contentHeight: number, clientHeight = 100) {
  let top = 0
  return {
    clientHeight,
    scrollHeight: contentHeight,
    get scrollTop() {
      return top
    },
    set scrollTop(value: number) {
      top = Math.max(0, Math.min(value, Math.max(0, this.scrollHeight - this.clientHeight)))
    },
  }
}

test('stays at the newest Row when a Row arrives before the event of its own scroll', () => {
  // Arrange
  const box = scrollBox(500)
  const pin = createPin(box)
  pin.follow()

  // Act: a Row makes the content taller, and only then the container reports the pin's own scroll
  box.scrollHeight = 560
  pin.onScroll()
  pin.follow()

  // Assert
  expect(box.scrollTop).toBe(460)
})

test('leaves the reader where they scrolled to while new Rows arrive', () => {
  // Arrange
  const box = scrollBox(500)
  const pin = createPin(box)
  pin.follow()

  // Act
  box.scrollTop = 120
  pin.onScroll()
  box.scrollHeight = 560
  pin.follow()

  // Assert
  expect(box.scrollTop).toBe(120)
})

test('follows the newest Row again once the reader scrolls back to the bottom', () => {
  // Arrange
  const box = scrollBox(500)
  const pin = createPin(box)
  pin.follow()
  box.scrollTop = 120
  pin.onScroll()

  // Act
  box.scrollTop = 400
  pin.onScroll()
  box.scrollHeight = 560
  pin.follow()

  // Assert
  expect(box.scrollTop).toBe(460)
})

test('stays pinned when the container starts hidden at zero height and later becomes visible', () => {
  // Arrange: web view mounts hidden (`clientHeight === 0`) with an existing Transcript
  const box = scrollBox(500, 0)
  const pin = createPin(box)

  // Act: follow and a scroll event fire while hidden, then the container gets real height
  pin.follow()
  box.scrollTop = 0
  pin.onScroll()
  box.clientHeight = 100
  pin.follow()

  // Assert
  expect(box.scrollTop).toBe(400)
})

test('stays pinned when the container collapses to zero height and reopens with taller content', () => {
  // Arrange
  const box = scrollBox(500, 100)
  const pin = createPin(box)
  pin.follow()

  // Act: container hides and resets scrollTop, content grows, then container becomes visible again
  box.clientHeight = 0
  box.scrollTop = 0
  pin.onScroll()
  box.scrollHeight = 700
  box.clientHeight = 100
  pin.follow()

  // Assert
  expect(box.scrollTop).toBe(600)
})

test('stays pinned when layout reflow shifts scrollTop downward without reaching the new bottom', () => {
  // Arrange: pinned at the bottom of a wide layout
  const box = scrollBox(2000, 300)
  const pin = createPin(box)
  pin.follow()

  // Act: narrowing wraps text taller and WebKit scroll-anchoring moves scrollTop down before ResizeObserver
  box.scrollHeight = 2700
  box.scrollTop = 2200
  pin.onScroll()
  pin.follow()

  // Assert
  expect(box.scrollTop).toBe(2400)
})

test('stays pinned when the reader scrolls back to the bottom and a new Row arrives before scroll settles', () => {
  // Arrange: reader scrolled up, content grew, then reader scrolled back to the bottom
  const box = scrollBox(500, 100)
  const pin = createPin(box)
  pin.follow()
  box.scrollTop = 120
  pin.onScroll()
  box.scrollHeight = 600

  // Act: reader reaches the bottom, a new Row arrives, and an inertial scroll fires at the prior bottom
  box.scrollTop = 500
  pin.onScroll()
  box.scrollHeight = 660
  pin.onScroll()
  pin.follow()

  // Assert
  expect(box.scrollTop).toBe(560)
})

test('stays pinned when content shrinks and clamps scrollTop before new Rows arrive', () => {
  // Arrange
  const box = scrollBox(600, 100)
  const pin = createPin(box)
  pin.follow()

  // Act: content shrinks (e.g. zoom out or tool folding) clamping scrollTop, then grows before follow
  box.scrollHeight = 350
  box.scrollTop = 250
  pin.onScroll()
  box.scrollHeight = 450
  pin.onScroll()
  pin.follow()

  // Assert
  expect(box.scrollTop).toBe(350)
})

test('unpins when the reader scrolls up one pixel at a time past the bottom tolerance', () => {
  // Arrange
  const box = scrollBox(500, 100)
  const pin = createPin(box)
  pin.follow()

  // Act: slow trackpad scroll moves upward 1 px per event until past the 4 px tolerance
  for (const top of [399, 398, 397, 396, 395]) {
    box.scrollTop = top
    pin.onScroll()
  }
  box.scrollHeight = 560
  pin.follow()

  // Assert
  expect(box.scrollTop).toBe(395)
})

test('re-pins and scrolls to the newest Row when pin is called after the reader scrolled up', () => {
  // Arrange
  const box = scrollBox(500, 100)
  const pin = createPin(box)
  pin.follow()
  box.scrollTop = 120
  pin.onScroll()

  // Act: explicit pin (Session switch or reveal) followed by new Rows
  pin.pin()
  box.scrollHeight = 560
  pin.follow()

  // Assert
  expect(box.scrollTop).toBe(460)
})

test('stays pinned after elastic overscroll past the bottom bounces back while new Rows arrive', () => {
  // Arrange: macOS WebKit can transiently report scrollTop beyond scrollHeight - clientHeight
  let top = 0
  const box = {
    clientHeight: 100,
    scrollHeight: 500,
    get scrollTop() {
      return top
    },
    set scrollTop(value: number) {
      top = Math.max(0, Math.min(value, Math.max(0, this.scrollHeight - this.clientHeight)))
    },
  }
  const pin = createPin(box)
  pin.follow()

  // Act: elastic bounce goes past bottom to 420, returns to 400 after a new Row grows content
  top = 420
  pin.onScroll()
  box.scrollHeight = 540
  top = 400
  pin.onScroll()
  pin.follow()

  // Assert: still pinned, so follow moves from 400 to the new bottom 440
  expect(box.scrollTop).toBe(440)
})

test('re-pins when the reader scrolls back to the bottom in the same frame a new Row arrives before scroll fires', () => {
  // Arrange: reader scrolled up and content grew while they were reading
  const box = scrollBox(500, 100)
  const pin = createPin(box)
  pin.follow()
  box.scrollTop = 120
  pin.onScroll()
  box.scrollHeight = 600
  pin.follow()

  // Act: reader reaches the bottom (500), then a new Row arrives before the scroll event fires
  box.scrollTop = 500
  box.scrollHeight = 660
  pin.follow()
  pin.onScroll()

  // Assert
  expect(box.scrollTop).toBe(560)
})

test('leaves an unpinned reader in place when reflow shifts scrollTop past the prior bottom', () => {
  // Arrange: reader scrolled up from the bottom of a wide layout
  const box = scrollBox(2300, 300)
  const pin = createPin(box)
  pin.follow()
  box.scrollTop = 1000
  pin.onScroll()

  // Act: zoom-in or narrowing grows content and WebKit scroll-anchoring shifts scrollTop past prior max (2000)
  box.scrollHeight = 3500
  box.scrollTop = 2100
  pin.follow()

  // Assert
  expect(box.scrollTop).toBe(2100)
})

test('stays pinned when a scroll event fires on reopen after collapsing to zero height', () => {
  // Arrange: pinned at the bottom, then hidden/collapsed to zero height
  const box = scrollBox(500, 100)
  const pin = createPin(box)
  pin.follow()
  box.clientHeight = 0
  box.scrollTop = 0
  pin.follow()

  // Act: container reopens with taller content and fires scroll at 0 before ResizeObserver follows
  box.scrollHeight = 700
  box.clientHeight = 100
  box.scrollTop = 0
  pin.onScroll()
  pin.follow()

  // Assert
  expect(box.scrollTop).toBe(600)
})

test('does not pull the reader back down when follow runs after an upward scroll before scroll fires', () => {
  // Arrange: pinned at the bottom
  const box = scrollBox(500, 100)
  const pin = createPin(box)
  pin.follow()

  // Act: reader scrolls up, then a commit triggers follow with unchanged geometry before the scroll event fires
  box.scrollTop = 120
  pin.follow()
  box.scrollHeight = 560
  pin.follow()

  // Assert
  expect(box.scrollTop).toBe(120)
})

test('leaves an unpinned reader in place when onResize runs with scrollTop shifted onto the prior bottom', () => {
  // Arrange: reader scrolled up from the bottom (2000)
  const box = scrollBox(2300, 300)
  const pin = createPin(box)
  pin.follow()
  box.scrollTop = 1000
  pin.onScroll()

  // Act: viewport resize wraps content taller and scroll-anchoring lands directly on prior max (2000)
  box.scrollHeight = 3500
  box.scrollTop = 2000
  pin.onResize()

  // Assert
  expect(box.scrollTop).toBe(2000)
})

test('stays pinned on reopen after onScroll sees zero height and clears stale ownTop', () => {
  // Arrange: pinned at bottom, then collapsed and only onScroll observed zero height
  const box = scrollBox(500, 100)
  const pin = createPin(box)
  pin.follow()
  box.clientHeight = 0
  box.scrollTop = 0
  pin.onScroll()

  // Act: container reopens and fires scroll at 0 before follow runs
  box.scrollHeight = 700
  box.clientHeight = 100
  box.scrollTop = 0
  pin.onScroll()
  pin.follow()

  // Assert
  expect(box.scrollTop).toBe(600)
})
