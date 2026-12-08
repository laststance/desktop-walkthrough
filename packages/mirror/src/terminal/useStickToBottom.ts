import { useCallback, useEffect, useRef, type RefCallback } from 'react'

/** How close to the bottom, in pixels, still counts as being at the bottom. */
const BOTTOM_TOLERANCE_PX = 4

/** The part of a scroll container the pin reads and moves. */
export type Scrollable = Pick<HTMLElement, 'scrollTop' | 'scrollHeight' | 'clientHeight'>

/** Controls that keep a scroll container pinned to its bottom edge until the reader scrolls up. */
export type ScrollPin = {
  /** Scroll to the bottom if pinned, or if the reader just reached the prior bottom before `scroll` fired. */
  follow: () => void
  /** Sync after a layout or viewport resize: follow while pinned, without re-pinning an unpinned reader. */
  onResize: () => void
  /** Re-pin and scroll to the bottom (Session switch, fresh Transcript, or explicit reveal). */
  pin: () => void
  /** Handle a container scroll event: unpin only when the reader moves upward away from the bottom. */
  onScroll: () => void
}

/** Maximum valid `scrollTop` for a scroll container. */
function maxScrollTop(element: Scrollable): number {
  return Math.max(0, element.scrollHeight - element.clientHeight)
}

/**
 * Whether a scroll container shows its bottom edge.
 *
 * @param element - The scroll container.
 * @returns True when it is scrolled to the end, within a few pixels.
 */
export function isAtBottom(element: Scrollable): boolean {
  return element.scrollHeight - element.scrollTop - element.clientHeight <= BOTTOM_TOLERANCE_PX
}

/**
 * The rule that keeps a scroll container at its bottom: it follows the end until the reader scrolls up.
 *
 * Why it exists: the container reports every scroll with the same event — the reader's, the pin's own
 * (arriving a frame late after a new Row made the content taller), layout scroll-anchoring shifts when
 * narrowing wraps text taller, and clamping when content shrinks or hides. Remembering where the pin
 * last stood at the bottom lets `onScroll` ignore non-upward shifts and zero-height transitions while
 * still unpinning as soon as the reader scrolls upward past {@link BOTTOM_TOLERANCE_PX}. Used by
 * {@link useStickToBottom}.
 *
 * @param container - The scroll container.
 * @returns `follow` for content commits, `onResize` for viewport/layout resizes, `pin` for a new Session or reveal, `onScroll` for the scroll event.
 */
export function createPin(container: Scrollable): ScrollPin {
  let isPinned = true
  // Last scroll offset recorded at the bottom by the pin or a re-pinning reader; -1 before first layout
  let ownTop = -1
  // Last scroll offset observed while unpinned, to distinguish downward scroll from passive layout shifts
  let unpinnedTop = 0
  // Last maxScrollTop observed on a laid-out container, so reaching the bottom before a scroll event fires still re-pins
  let knownMax = -1

  function sync(allowUnpinnedRepin: boolean) {
    // Hidden or unlaid-out containers cannot be scrolled reliably; clear stale geometry so reopen stays pinned
    if (container.clientHeight <= 0) {
      ownTop = -1
      knownMax = -1
      return
    }
    const top = container.scrollTop
    const max = maxScrollTop(container)
    if (!isPinned) {
      // Only a content commit (not a resize/zoom reflow) may re-pin when the reader already reached the prior bottom
      if (
        allowUnpinnedRepin &&
        knownMax >= 0 &&
        top > unpinnedTop &&
        Math.abs(knownMax - top) <= BOTTOM_TOLERANCE_PX
      ) {
        isPinned = true
      } else {
        knownMax = max
        unpinnedTop = top
        return
      }
    } else if (ownTop >= 0 && max === knownMax && top < ownTop - BOTTOM_TOLERANCE_PX) {
      // Unread upward user scroll happened before the async scroll event fired while geometry stayed unchanged
      isPinned = false
      unpinnedTop = top
      return
    }
    container.scrollTop = container.scrollHeight
    ownTop = container.scrollTop
    knownMax = max
  }

  function follow() {
    sync(true)
  }

  function onResize() {
    sync(false)
  }

  return {
    follow,
    onResize,
    pin() {
      isPinned = true
      // Clear any previous Session's scroll geometry before measuring the current container
      ownTop = -1
      knownMax = -1
      sync(false)
    },
    onScroll() {
      // A hidden or zero-height container cannot be scrolled by the reader; clear stale geometry for reopen
      if (container.clientHeight <= 0) {
        ownTop = -1
        knownMax = -1
        return
      }
      const top = container.scrollTop
      const max = maxScrollTop(container)
      knownMax = max
      if (isAtBottom(container)) {
        if (!isPinned) {
          isPinned = true
          // Sync ownTop right away so an inertial scroll after new content does not immediately unpin
          ownTop = Math.min(max, top)
          return
        }
        // Lower ownTop only when max itself shrank; never lower on tiny upward nudges within tolerance
        ownTop = Math.min(max, Math.max(ownTop, top))
        return
      }
      if (!isPinned) {
        unpinnedTop = top
        return
      }
      // Staying put (delayed follow event) or moving down (browser scroll-anchoring) is not scrolling up
      if (top >= ownTop - 1) {
        ownTop = Math.min(max, Math.max(ownTop, top))
        return
      }
      isPinned = false
      unpinnedTop = top
    },
  }
}

/** Active scroll pin callbacks in mount order; the latest mounted Mirror handles `window.dwMirror.scrollToBottom()`. */
const activePins = new Set<() => void>()

/**
 * Re-pin the Mirror's transcript container and scroll to the newest Row.
 *
 * Why it exists: lets the HUD (`window.dwMirror.scrollToBottom()`) explicitly reveal the latest Row
 * after unhiding the web view. Triggered by the HUD; registered by {@link useStickToBottom}.
 */
export function scrollToBottom(): void {
  let latest: (() => void) | undefined
  for (const pin of activePins) latest = pin
  latest?.()
}

/** Return value of {@link useStickToBottom}: container ref plus imperative sync triggers for React commits. */
export type StickToBottomHandle = {
  ref: RefCallback<HTMLElement>
  follow: () => void
  pin: () => void
}

/**
 * Keeps a scroll container pinned to its bottom while its content grows, until the reader scrolls up.
 *
 * Why it exists: new Rows arrive while the user reads; the newest must stay in view like in a terminal,
 * but a reader who scrolled up to look at something must not be pulled away. Scrolling back to the
 * bottom, switching Sessions, or calling {@link scrollToBottom} pins it again. Used by {@link App} on
 * the transcript's scroll container.
 *
 * @returns A ref callback for the scroll container and stable `follow`/`pin` callbacks for layout effects.
 */
export function useStickToBottom(): StickToBottomHandle {
  const cleanupRef = useRef<(() => void) | undefined>(undefined)
  const pinRef = useRef<{ follow: () => void; pin: () => void } | null>(null)

  useEffect(() => () => cleanupRef.current?.(), [])

  const follow = useCallback(() => {
    pinRef.current?.follow()
  }, [])

  const pin = useCallback(() => {
    pinRef.current?.pin()
  }, [])

  const ref = useCallback((container: HTMLElement | null) => {
    cleanupRef.current?.()
    cleanupRef.current = undefined
    if (!container) return

    const controller = createPin(container)
    let rafId: number | undefined

    // Follow once more on the next animation frame after reveal/re-pin so async layout or font changes settle
    const scheduleFollow = () => {
      if (rafId !== undefined) cancelAnimationFrame(rafId)
      rafId = requestAnimationFrame(() => {
        rafId = undefined
        controller.onResize()
      })
    }

    const pinNow = () => {
      controller.pin()
      scheduleFollow()
    }

    const handle = { follow: controller.follow, pin: pinNow }
    pinRef.current = handle
    activePins.add(pinNow)

    container.addEventListener('scroll', controller.onScroll, { passive: true })
    // Window resize runs before the frame's scroll step without re-pinning an unpinned reader on reflow
    window.addEventListener('resize', controller.onResize, { passive: true })

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        controller.onResize()
        scheduleFollow()
      }
    }
    document.addEventListener('visibilitychange', onVisibilityChange)

    const observer = new ResizeObserver(controller.onResize)
    // The content element can be replaced (the empty notice gives way to the transcript, or a new Session): watch the new one
    const watch = () => {
      observer.disconnect()
      observer.observe(container)
      if (container.firstElementChild) observer.observe(container.firstElementChild)
      controller.onResize()
    }
    const replacement = new MutationObserver(watch)
    replacement.observe(container, { childList: true })
    watch()

    cleanupRef.current = () => {
      if (rafId !== undefined) cancelAnimationFrame(rafId)
      container.removeEventListener('scroll', controller.onScroll)
      window.removeEventListener('resize', controller.onResize)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      observer.disconnect()
      replacement.disconnect()
      if (pinRef.current === handle) pinRef.current = null
      activePins.delete(pinNow)
    }
  }, [])

  return { ref, follow, pin }
}
