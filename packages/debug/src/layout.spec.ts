import { expect, test } from 'vitest'

import { debugLayout, type Frame4 } from './layout'

/** Whether two frames share any area. */
function overlap(
  [leftX, leftY, leftWidth, leftHeight]: Frame4,
  [rightX, rightY, rightWidth, rightHeight]: Frame4,
): boolean {
  return (
    leftX < rightX + rightWidth &&
    rightX < leftX + leftWidth &&
    leftY < rightY + rightHeight &&
    rightY < leftY + leftHeight
  )
}

// Value: protects=the frames of the default layout on a 1728 × 1117 display with the Status bar at 33: the example of the issue;
//   fails_when=the browser, the IDE or the Note's anchor and width differ from the documented numbers;
//   no_claim=where the HUD really places the Note beside that anchor: live check L3
test('the default layout on a 1728 × 1117 display', () => {
  // Arrange
  const screen = { width: 1728, height: 1117, top: 33, dock: 0 }

  // Act
  const frames = debugLayout(screen)

  // Assert
  expect(frames).toEqual({
    browser: [0, 33, 725, 694],
    ide: [725, 33, 1003, 1084],
    note: { anchor: [0, 735, 1, 1], width: 703 },
  })
})

// Value: protects=a Dock that stays on screen keeps its room: every frame ends above it, and the Status bar's own top is kept;
//   fails_when=a window reaches under the Dock or starts above the top;
//   no_claim=the Dock's real height (scripts/dw reads it)
test('a display with a Dock allowance keeps the windows above the Dock', () => {
  // Arrange
  const screen = { width: 1512, height: 982, top: 76, dock: 84 }

  // Act
  const frames = debugLayout(screen)

  // Assert
  expect(frames).toEqual({
    browser: [0, 76, 635, 527],
    ide: [635, 76, 877, 822],
    note: { anchor: [0, 611, 1, 1], width: 613 },
  })
})

// Value: protects=--browser and --note change the browser's width and the Note strip's height;
//   fails_when=a share is ignored or applied to the wrong side;
//   no_claim=none beyond protects
test('the browser and note shares change the browser width and the strip height', () => {
  // Arrange
  const screen = { width: 2000, height: 1033, top: 33, dock: 0, browserPercent: 50, notePercent: 20 }

  // Act
  const frames = debugLayout(screen)

  // Assert
  expect(frames).toEqual({
    browser: [0, 33, 1000, 800],
    ide: [1000, 33, 1000, 1000],
    note: { anchor: [0, 841, 1, 1], width: 978 },
  })
})

// Value: protects=the browser, the Note strip and the IDE do not overlap, stay on the usable screen and fill its width, whatever the display and the shares;
//   fails_when=two frames overlap or leave the screen;
//   no_claim=displays narrower than a window's own smallest size (the app decides then)
test('the browser, the note strip and the IDE never overlap or leave the usable screen', () => {
  // Arrange
  const screens = [
    { width: 1728, height: 1117, top: 33, dock: 0 },
    { width: 1280, height: 800, top: 33, dock: 84 },
    { width: 3008, height: 1692, top: 76, dock: 0, browserPercent: 10, notePercent: 90 },
    { width: 1440, height: 900, top: 57, dock: 71, browserPercent: 90, notePercent: 10 },
  ]

  for (const screen of screens) {
    // Act
    const { browser, ide, note } = debugLayout(screen)
    const bottom = screen.height - screen.dock
    // The strip under the browser, down to the usable screen's lower edge
    const strip: Frame4 = [0, browser[1] + browser[3], browser[2], bottom - (browser[1] + browser[3])]

    // Assert
    expect(overlap(browser, ide)).toBe(false)
    expect(overlap(strip, ide)).toBe(false)
    expect(overlap(browser, strip)).toBe(false)
    expect(browser[2] + ide[2]).toBe(screen.width)
    expect(browser[1]).toBe(screen.top)
    expect(ide[1] + ide[3]).toBe(bottom)
    expect(note.anchor[1]).toBeGreaterThanOrEqual(strip[1])
    expect(note.anchor[1]).toBeLessThan(bottom)
    expect(note.width).toBeLessThan(browser[2])
  }
})
