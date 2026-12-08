// Real pointer and keyboard input via CGEvent (.cghidEventTap), window-server visibility checks,
// guarded window captures, and full clipboard save/restore for the real-pointer preview check (issue #17).
import AppKit
import Carbon.HIToolbox

/// Let the HUD's timers, AppKit events and WebKit IPC run for a while on the main run loop.
///
/// Why it exists: the check shares the main run loop with the scratch HUD; blocking the main thread
/// would stall AppKit and WebKit event delivery. Called by BackdropProcess, RealPointer and Checks.
///
/// @param seconds - Duration in seconds to run the main run loop.
func spin(_ seconds: TimeInterval) {
    RunLoop.current.run(until: Date().addingTimeInterval(seconds))
}

/// Wait until a condition becomes true while pumping the main run loop.
///
/// @param limit - Seconds after which waiting stops and returns false.
/// @param condition - Predicate polled every 20 ms on the main thread.
/// @returns True when the condition held before the deadline.
@discardableResult
func reach(within limit: TimeInterval = 3, _ condition: () -> Bool) -> Bool {
    let deadline = Date().addingTimeInterval(limit)
    while !condition() {
        if Date() > deadline { return false }
        spin(0.02)
    }
    return true
}

/// Convert an AppKit screen point (bottom-left origin of primary screen) to a CoreGraphics display
/// point (top-left origin of primary screen) for CGEvent posting.
///
/// @param point - Point in AppKit global screen coordinates.
/// @param primaryHeight - Height of the primary display (`NSScreen.screens.first?.frame.height`).
/// @returns Point in CoreGraphics global coordinates.
func cgPoint(fromAppKit point: NSPoint, primaryHeight: CGFloat) -> CGPoint {
    CGPoint(x: point.x, y: primaryHeight - point.y)
}

/// Queries the macOS window server for on-screen windows and captures a window only while on screen.
///
/// Why it exists: real-pointer assertions must confirm the preview window is on screen according to
/// the window server (not just AppKit's in-process `isVisible`), and PR frames must run
/// `screencapture -l <id>` only while that window ID is on screen. Used by BackdropProcess and Checks.
enum WindowServer {
    /// Bounds of an on-screen window in CoreGraphics coordinates, or nil when that window ID is not on screen.
    ///
    /// @param windowNumber - AppKit `NSWindow.windowNumber` / `CGWindowID`.
    /// @returns The window's on-screen bounds, or nil when absent or transparent.
    static func onScreenBounds(of windowNumber: Int) -> CGRect? {
        guard windowNumber > 0,
              let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]
        else { return nil }
        for info in list {
            guard (info[kCGWindowNumber as String] as? NSNumber)?.intValue == windowNumber else { continue }
            let alpha = (info[kCGWindowAlpha as String] as? NSNumber)?.doubleValue ?? 1
            guard alpha > 0,
                  let dict = info[kCGWindowBounds as String] as? NSDictionary,
                  let bounds = CGRect(dictionaryRepresentation: dict),
                  bounds.width > 0, bounds.height > 0 else { return nil }
            return bounds
        }
        return nil
    }

    /// True when the window server currently lists `windowNumber` as on screen with non-zero alpha and size.
    static func isWindowOnScreen(_ windowNumber: Int) -> Bool {
        onScreenBounds(of: windowNumber) != nil
    }

    /// Capture a single window with `screencapture -x -o -l <id>`, only while that window ID is on screen.
    ///
    /// @param windowNumber - Window ID to capture.
    /// @param path - Destination PNG path.
    /// @returns True when the window was on screen and `screencapture` exited with status 0.
    @discardableResult
    static func captureOnScreenWindow(_ windowNumber: Int, to path: String) -> Bool {
        guard isWindowOnScreen(windowNumber) else { return false }
        let task = Process()
        task.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
        task.arguments = ["-x", "-o", "-l", "\(windowNumber)", path]
        guard (try? task.run()) != nil else { return false }
        task.waitUntilExit()
        return task.terminationStatus == 0
    }
}

/// Saves every item and representation currently on the general clipboard and restores them after the check.
///
/// Why it exists: the real-pointer check writes sentinels and verifies real Command-C and copy-button
/// writes on `NSPasteboard.general`, so the user's clipboard contents must be put back intact.
/// Created once by main.swift before running checks and restored in cleanup.
final class ClipboardGuard {
    private struct SavedItem {
        let representations: [(NSPasteboard.PasteboardType, Data)]
    }

    private let board = NSPasteboard.general
    private let saved: [SavedItem]
    private var restored = false

    init() {
        saved = (board.pasteboardItems ?? []).map { item in
            let reps = item.types.compactMap { type -> (NSPasteboard.PasteboardType, Data)? in
                guard let data = item.data(forType: type) else { return nil }
                return (type, data)
            }
            return SavedItem(representations: reps)
        }
    }

    /// Write a unique sentinel string to the general clipboard so a subsequent copy can be observed cleanly.
    ///
    /// @returns The sentinel string written to `NSPasteboard.general`.
    func writeSentinel() -> String {
        let sentinel = "__dw_preview_pointer_sentinel_\(UUID().uuidString)__"
        board.clearContents()
        board.setString(sentinel, forType: .string)
        return sentinel
    }

    /// Current plain-text string on `NSPasteboard.general`, or nil when none is present.
    var currentString: String? {
        board.string(forType: .string)
    }

    /// Restore the previously saved clipboard items to `NSPasteboard.general`. Idempotent.
    func restore() {
        guard !restored else { return }
        restored = true
        board.clearContents()
        let items: [NSPasteboardItem] = saved.compactMap { entry in
            guard !entry.representations.isEmpty else { return nil }
            let item = NSPasteboardItem()
            for (type, data) in entry.representations {
                item.setData(data, forType: type)
            }
            return item
        }
        if !items.isEmpty { board.writeObjects(items) }
    }
}

/// Posts real pointer and keyboard events through CGEvent (.cghidEventTap) from a background queue
/// while pumping the main run loop so the HUD and WebKit handle events without stalling.
///
/// Why it exists: replaces the external `cliclick` dependency (issue #17) and reproduces the exact
/// move-then-release order (`cliclick du:`) that exposed the WebKit selection-drag defect of issue #12.
/// Created by main.swift after Accessibility permission (N4) and the inert backdrop are verified.
final class RealPointer {
    private let queue = DispatchQueue(label: "dw.preview-pointer.driver", qos: .userInteractive)
    private let lock = NSLock()
    private let savedPosition: NSPoint
    private var currentPosition: NSPoint
    private var isButtonDown = false
    private var eventNumber: Int64 = 1

    init() {
        let initial = NSEvent.mouseLocation
        savedPosition = initial
        currentPosition = initial
    }

    private var primaryHeight: CGFloat {
        NSScreen.screens.first?.frame.height ?? NSScreen.main?.frame.height ?? 0
    }

    private func toCG(_ point: NSPoint) -> CGPoint {
        cgPoint(fromAppKit: point, primaryHeight: primaryHeight)
    }

    private func nextEventNumber() -> Int64 {
        lock.lock()
        defer { lock.unlock() }
        eventNumber += 1
        return eventNumber
    }

    private func postMouse(_ type: CGEventType, at cg: CGPoint, delta: CGPoint = .zero, clickState: Int64 = 0, number: Int64 = 0) {
        let source = CGEventSource(stateID: .hidSystemState)
        guard let event = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: cg, mouseButton: .left) else { return }
        if clickState > 0 {
            event.setIntegerValueField(.mouseEventClickState, value: clickState)
        }
        if number > 0 {
            event.setIntegerValueField(.mouseEventNumber, value: number)
        }
        if delta != .zero {
            event.setIntegerValueField(.mouseEventDeltaX, value: Int64(delta.x.rounded()))
            event.setIntegerValueField(.mouseEventDeltaY, value: Int64(delta.y.rounded()))
        }
        event.post(tap: .cghidEventTap)
    }

    /// Run a posting block on the background driver queue while pumping the main run loop until it completes.
    private func performOnDriver(_ work: @escaping () -> Void) {
        let doneLock = NSLock()
        var done = false
        queue.async {
            work()
            doneLock.lock()
            done = true
            doneLock.unlock()
        }
        while true {
            doneLock.lock()
            let finished = done
            doneLock.unlock()
            if finished { break }
            spin(0.01)
        }
    }

    /// Move the real pointer smoothly to an AppKit screen point.
    ///
    /// @param target - Destination in AppKit global screen points.
    /// @param steps - Number of interpolated mouseMoved events (at least 1).
    /// @param stepDelay - Pause between steps, in seconds.
    func move(to target: NSPoint, steps: Int = 6, stepDelay: TimeInterval = 0.012) {
        let start = currentPosition
        let startCG = toCG(start)
        let endCG = toCG(target)
        let count = max(1, steps)
        performOnDriver {
            var previous = startCG
            for step in 1...count {
                let fraction = CGFloat(step) / CGFloat(count)
                let next = CGPoint(x: startCG.x + (endCG.x - startCG.x) * fraction,
                                   y: startCG.y + (endCG.y - startCG.y) * fraction)
                self.postMouse(.mouseMoved, at: next, delta: CGPoint(x: next.x - previous.x, y: next.y - previous.y))
                previous = next
                if stepDelay > 0 { usleep(useconds_t(stepDelay * 1_000_000)) }
            }
        }
        currentPosition = target
    }

    /// Move to a point and press the primary mouse button down (leaving it held for subsequent drags).
    ///
    /// @param point - Press location in AppKit global screen points.
    /// @returns The event number assigned to this press/drag/release sequence.
    @discardableResult
    func pressDown(at point: NSPoint) -> Int64 {
        move(to: point, steps: 4, stepDelay: 0.01)
        spin(0.04)
        let cg = toCG(point)
        let number = nextEventNumber()
        performOnDriver {
            self.postMouse(.leftMouseDown, at: cg, clickState: 1, number: number)
            usleep(25_000)
        }
        lock.lock()
        isButtonDown = true
        lock.unlock()
        currentPosition = point
        return number
    }

    /// Drag with the primary mouse button held from the current point to `target`.
    ///
    /// @param target - Destination in AppKit global screen points.
    /// @param steps - Interpolated `.leftMouseDragged` steps.
    /// @param stepDelay - Delay between steps (~16 ms = 60 Hz).
    /// @param number - Sequence number returned by {@link RealPointer.pressDown}.
    func drag(to target: NSPoint, steps: Int = 18, stepDelay: TimeInterval = 0.016, number: Int64) {
        let startCG = toCG(currentPosition)
        let endCG = toCG(target)
        let count = max(1, steps)
        performOnDriver {
            var previous = startCG
            for step in 1...count {
                let fraction = CGFloat(step) / CGFloat(count)
                let next = CGPoint(x: startCG.x + (endCG.x - startCG.x) * fraction,
                                   y: startCG.y + (endCG.y - startCG.y) * fraction)
                self.postMouse(.leftMouseDragged, at: next,
                               delta: CGPoint(x: next.x - previous.x, y: next.y - previous.y),
                               clickState: 1, number: number)
                previous = next
                if stepDelay > 0 { usleep(useconds_t(stepDelay * 1_000_000)) }
            }
        }
        currentPosition = target
    }

    /// Release the primary mouse button at `target`.
    ///
    /// When `moving` is true, posts a final `.leftMouseDragged` into `target` immediately before
    /// `.leftMouseUp` (reproducing `cliclick du:`'s move-then-release order that exposed issue #12).
    ///
    /// @param target - Release point in AppKit global screen points.
    /// @param moving - True to post a move immediately before the release.
    /// @param number - Sequence number returned by {@link RealPointer.pressDown}.
    func release(at target: NSPoint, moving: Bool, number: Int64) {
        let startCG = toCG(currentPosition)
        let endCG = toCG(target)
        performOnDriver {
            if moving {
                // Reproduces cliclick du: — a queued move right before mouseUp so WebKit sees buttons == 0 on the move
                let leadCG = CGPoint(x: endCG.x - 3, y: endCG.y - 3)
                self.postMouse(.leftMouseDragged, at: leadCG,
                               delta: CGPoint(x: leadCG.x - startCG.x, y: leadCG.y - startCG.y),
                               clickState: 1, number: number)
                self.postMouse(.leftMouseDragged, at: endCG,
                               delta: CGPoint(x: endCG.x - leadCG.x, y: endCG.y - leadCG.y),
                               clickState: 1, number: number)
                usleep(1_000)
            }
            self.postMouse(.leftMouseUp, at: endCG, clickState: 1, number: number)
        }
        lock.lock()
        isButtonDown = false
        lock.unlock()
        currentPosition = target
    }

    /// Move to a point and perform a single primary click.
    ///
    /// @param point - Click target in AppKit global screen points.
    func click(at point: NSPoint) {
        let number = pressDown(at: point)
        spin(0.04)
        release(at: point, moving: false, number: number)
    }

    /// Press Command-C through the HID event tap (triggers the HUD's Carbon copyHotKey when enabled).
    func pressCommandC() {
        performOnDriver {
            let source = CGEventSource(stateID: .hidSystemState)
            guard let down = CGEvent(keyboardEventSource: source, virtualKey: CGKeyCode(kVK_ANSI_C), keyDown: true),
                  let up = CGEvent(keyboardEventSource: source, virtualKey: CGKeyCode(kVK_ANSI_C), keyDown: false) else { return }
            down.flags = .maskCommand
            up.flags = .maskCommand
            down.post(tap: .cghidEventTap)
            usleep(30_000)
            up.post(tap: .cghidEventTap)
        }
    }

    /// Release any held mouse button and return the pointer to where it stood before the check began.
    func cleanup() {
        lock.lock()
        let stuck = isButtonDown
        isButtonDown = false
        lock.unlock()
        if stuck {
            postMouse(.leftMouseUp, at: toCG(currentPosition), clickState: 1)
            usleep(20_000)
        }
        postMouse(.mouseMoved, at: toCG(savedPosition))
        currentPosition = savedPosition
    }
}
