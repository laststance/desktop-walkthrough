/**
 * The arithmetic of `dw debug layout`: the Debug browser on the left, the IDE on the right, and
 * under the browser a free strip where the Note goes.
 *
 * `scripts/dw` reads the screen and moves the windows; this file only computes the frames.
 */
import {
  LAYOUT_BROWSER_DEFAULT_PERCENT,
  LAYOUT_NOTE_DEFAULT_PERCENT,
  NOTE_ANCHOR_GAP_PX,
  NOTE_SIDE_MARGINS_PX,
} from './constants'

/** A window's frame in screen points from the top-left corner: x, y, width, height. */
export type Frame4 = [x: number, y: number, width: number, height: number]

/** The frames of one layout, as `layout.json` keeps them. */
export type DebugLayout = {
  browser: Frame4
  ide: Frame4
  /** Where `dw debug show` puts the Note: `dw note --anchor` and `--width`. */
  note: { anchor: Frame4; width: number }
}

export type LayoutScreen = {
  /** The primary display's size in points. */
  width: number
  height: number
  /** How far under the screen's top the windows start (the Status bar's lower edge, or 33). */
  top: number
  /** The room kept for a Dock that stays on screen. */
  dock: number
  /** The browser's share of the width, in percent. */
  browserPercent?: number
  /** The Note strip's share of the usable height, in percent. */
  notePercent?: number
}

/**
 * Computes where `dw debug layout` puts the Debug browser, the IDE windows and the Note.
 *
 * @param screen - The screen's size, the top and Dock allowances, and the two shares.
 * @returns
 * - `browser`: from the left edge, as wide as its share, above the Note strip
 * - `ide`: the rest of the width, the whole usable height
 * - `note`: an anchor just under the browser (the HUD puts a Note to the right of its anchor, its top
 *   on the anchor's), and the browser's width less the margins
 * @example
 * debugLayout({ width: 1728, height: 1117, top: 33, dock: 0 })
 * // => { browser: [0, 33, 725, 694], ide: [725, 33, 1003, 1084], note: { anchor: [0, 735, 1, 1], width: 703 } }
 */
export function debugLayout(screen: LayoutScreen): DebugLayout {
  const usableHeight = screen.height - screen.top - screen.dock
  const browserWidth = Math.floor(
    (screen.width * (screen.browserPercent ?? LAYOUT_BROWSER_DEFAULT_PERCENT)) / 100,
  )
  const noteHeight = Math.floor((usableHeight * (screen.notePercent ?? LAYOUT_NOTE_DEFAULT_PERCENT)) / 100)
  return {
    browser: [0, screen.top, browserWidth, usableHeight - noteHeight],
    ide: [browserWidth, screen.top, screen.width - browserWidth, usableHeight],
    note: {
      anchor: [0, screen.top + usableHeight - noteHeight + NOTE_ANCHOR_GAP_PX, 1, 1],
      width: browserWidth - NOTE_SIDE_MARGINS_PX,
    },
  }
}
