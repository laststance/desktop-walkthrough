// Real-pointer assertions (P1 to P4) for the Code preview (issue #17).
//
// Unlike hud-tests/preview/, none of the HUD's seams are replaced: CodePreviews reads the real
// pointer (NSEvent.mouseLocation), real system clock and real mouse buttons, copyHotKey is the real
// Command-C Carbon hot key, and the copy button writes NSPasteboard.general. Every pointer move,
// drag, release, click and Command-C goes through CGEvent (.cghidEventTap) and the macOS window
// server while an inert backdrop catches any event outside the scratch HUD.
import AppKit
import WebKit

/// Fixture link constants shared with fixtures/code-preview/page-1.md.
private enum PointerFixture {
    static let boardHref = "src/board/Board.tsx#L289-L307"
    static let boardPath = "src/board/Board.tsx"
    static let boardLines = 289...307

    /// Exact rows 289 to 307 of Board.tsx as scripts/hud-preview-pointer-check writes them.
    static let boardRows289To307 = [
        "export const row289 = (card: Card): string => card.title.slice(0, 289)",
        "const label290 = `card ${290} of ${total}`",
        "export const row291 = (card: Card): string => card.title.slice(0, 291)",
        "export const row292 = (card: Card): string => card.title.slice(0, 292)",
        "export const row293 = (card: Card): string => card.title.slice(0, 293)",
        "  // row 294: a comment long enough to need a scroll to the right, so that a preview shows how a long row reads when it is cut at its edge",
        "const label295 = `card ${295} of ${total}`",
        "export const row296 = (card: Card): string => card.title.slice(0, 296)",
        "export const row297 = (card: Card): string => card.title.slice(0, 297)",
        "export const row298 = (card: Card): string => card.title.slice(0, 298)",
        "export const row299 = (card: Card): string => card.title.slice(0, 299)",
        "const label300 = `card ${300} of ${total}`",
        "  // row 301: a comment long enough to need a scroll to the right, so that a preview shows how a long row reads when it is cut at its edge",
        "export const row302 = (card: Card): string => card.title.slice(0, 302)",
        "export const row303 = (card: Card): string => card.title.slice(0, 303)",
        "export const row304 = (card: Card): string => card.title.slice(0, 304)",
        "const label305 = `card ${305} of ${total}`",
        "export const row306 = (card: Card): string => card.title.slice(0, 306)",
        "export const row307 = (card: Card): string => card.title.slice(0, 307)",
    ].joined(separator: "\n")

    static let row296 = "export const row296 = (card: Card): string => card.title.slice(0, 296)"
}

/// Runs the real-pointer scenarios P1 to P4 against the live scratch HUD over the inert backdrop.
///
/// Why it exists: verifies window-server event delivery, move-then-release pinning (issue #12),
/// left-edge drag autoscroll, Command-C hot key handling and real copy-button clicks (issue #13).
/// Created once by main.swift after S4 succeeds.
final class PointerPreviewCheck {
    let hud: HUD
    let report: TestReport
    let pointer: RealPointer
    let clipboard: ClipboardGuard
    let scratch: String
    let wantsCaptures: Bool

    var previews: CodePreviews { hud.codePreviews }
    var explainer: Explainer { hud.explainer }
    var visible: NSRect { (explainer.panel.screen ?? NSScreen.main)?.visibleFrame ?? .zero }

    init(hud: HUD, report: TestReport, pointer: RealPointer, clipboard: ClipboardGuard, scratch: String, wantsCaptures: Bool) {
        self.hud = hud
        self.report = report
        self.pointer = pointer
        self.clipboard = clipboard
        self.scratch = scratch
        self.wantsCaptures = wantsCaptures
    }

    /// Run P1 through P4 in order.
    func run() {
        guard let opened = opensPreviewWithRealPointer() else {
            // Without an open preview on screen, P2 to P4 cannot run meaningful drags or clicks
            report.notChecked("P2", "a selection dragged out of the preview and let go while moving pins it and Command-C copies the selection")
            report.notChecked("P3", "a selection dragged right then back onto the row numbers scrolls to the left edge and Command-C starts at the row's first character")
            report.notChecked("P4", "a real click on the copy button puts the linked rows on the clipboard")
            return
        }
        dragsOutWhileMovingAndCopies(initialPanel: opened)
        dragsRightThenToRowNumbersAndCopies()
        clicksCopyButtonWithRealPointer()
        resetState()
    }

    // MARK: inspection helpers (read-only on the HUD)

    /// Write one diagnostic line to pointer.log (stderr).
    func log(_ line: String) {
        FileHandle.standardError.write(Data((line + "\n").utf8))
    }

    /// Find all views of a given type inside a view hierarchy.
    private func views<View: NSView>(_ type: View.Type, in view: NSView?) -> [View] {
        guard let view else { return [] }
        return view.subviews.flatMap { subview in ((subview as? View).map { [$0] } ?? []) + views(type, in: subview) }
    }

    /// Evaluate JavaScript in a preview panel's web view and return its string result.
    private func text(_ panel: CodePreviewPanel, _ script: String) -> String {
        var value: Any?
        var answered = false
        panel.evaluate(script) { value = $0; answered = true }
        reach { answered }
        if let number = value as? NSNumber { return number.stringValue }
        return value as? String ?? ""
    }

    /// Screen point at the center of the first code link (`Board.tsx#L289-L307`) on page 1.
    ///
    /// @returns AppKit screen point, or nil if the page has not rendered that link yet.
    func firstCodeLinkCenter() -> NSPoint? {
        guard let web = views(WKWebView.self, in: explainer.panel.contentView).first, let window = web.window else { return nil }
        var answer: Any?
        var answered = false
        let script = """
        (() => {
          const link = [...document.querySelectorAll('a[href]')].find(a => a.getAttribute('href').endsWith('\(PointerFixture.boardHref)'));
          const box = link && link.getClientRects()[0];
          return box ? [box.left + box.width / 2, box.top + box.height / 2] : null;
        })()
        """
        web.evaluateJavaScript(script) { value, _ in answer = value; answered = true }
        reach { answered }
        guard let middle = answer as? [NSNumber], middle.count == 2 else { return nil }
        let onScreen = window.convertToScreen(web.convert(web.bounds, to: nil))
        return NSPoint(x: onScreen.minX + CGFloat(middle[0].doubleValue) * web.pageZoom,
                       y: onScreen.maxY - CGFloat(middle[1].doubleValue) * web.pageZoom)
    }

    /// Screen point on a given row of a preview panel's code page.
    ///
    /// @param line - 1-based line number in the file.
    /// @param cssX - CSS px from the web view's left edge; negative counts inward from its right edge.
    /// @param panel - Open CodePreviewPanel showing the file.
    /// @returns AppKit screen point at that x and the vertical center of the row, or nil if unavailable.
    private func rowPoint(line: Int, cssX: CGFloat, in panel: CodePreviewPanel) -> NSPoint? {
        guard let web = views(WKWebView.self, in: panel.panel.contentView).first, let window = web.window else { return nil }
        let answer = text(panel, "(() => { const row = document.querySelector('.row[data-line=\"\(line)\"]'); if (!row) return ''; const box = row.getBoundingClientRect(); return (box.top + box.height / 2) + ',' + (document.documentElement.clientWidth || innerWidth); })()")
        let numbers = answer.split(separator: ",").compactMap { Double($0) }
        guard numbers.count == 2 else { return nil }
        let x = cssX >= 0 ? Double(cssX) : numbers[1] + Double(cssX)
        let onScreen = window.convertToScreen(web.convert(web.bounds, to: nil))
        return NSPoint(x: onScreen.minX + CGFloat(x) * web.pageZoom,
                       y: onScreen.maxY - CGFloat(numbers[0]) * web.pageZoom)
    }

    /// Horizontal scroll offset of a preview's page in CSS px.
    private func scrollLeft(of panel: CodePreviewPanel) -> Double {
        Double(text(panel, "String(document.scrollingElement.scrollLeft)")) ?? 0
    }

    /// A safe point on the inert backdrop clear of the explainer, status bar and any open preview.
    private func neutralBackdropPoint() -> NSPoint {
        let candidates = [
            NSPoint(x: visible.minX + 24, y: visible.minY + 24),
            NSPoint(x: visible.minX + 24, y: visible.maxY - 24),
            NSPoint(x: visible.midX, y: visible.minY + 24),
        ]
        let surfaces = [hud.panel.frame, explainer.panel.frame] + previews.panels.filter { $0.content != nil }.map(\.panel.frame)
        return candidates.first { point in !surfaces.contains { $0.insetBy(dx: -8, dy: -8).contains(point) } }
            ?? NSPoint(x: visible.minX + 12, y: visible.minY + 12)
    }

    /// Choose a release point outside the preview panel, preferring below its lower edge (issue #17 step 5).
    ///
    /// Keeps the release point on screen over the inert backdrop and clear of the status bar and explainer.
    private func outsideReleasePoint(for panel: CodePreviewPanel) -> NSPoint {
        let frame = panel.panel.frame
        let avoid = [hud.panel.frame, explainer.panel.frame]
        // Prefer 50 pt below the lower edge of the preview
        let belowY = frame.minY - 50
        let below = NSPoint(x: min(max(frame.midX, visible.minX + 20), visible.maxX - 20), y: belowY)
        if belowY >= visible.minY + 16 && !avoid.contains(where: { $0.insetBy(dx: -6, dy: -6).contains(below) }) {
            return below
        }
        // Fallback for short displays: 60 pt left of the preview panel
        let leftX = frame.minX - 60
        let left = NSPoint(x: max(visible.minX + 16, leftX), y: frame.midY)
        if !frame.contains(left) && !avoid.contains(where: { $0.insetBy(dx: -6, dy: -6).contains(left) }) {
            return left
        }
        return neutralBackdropPoint()
    }

    /// Save a window-only screenshot (`screencapture -l <id>`) when `--captures` is set and the window is on screen.
    private func capture(_ panel: CodePreviewPanel?, _ name: String) {
        guard wantsCaptures, let panel else { return }
        spin(0.25)
        let id = panel.panel.windowNumber
        let ok = WindowServer.captureOnScreenWindow(id, to: "\(scratch)/\(name).png")
        log("capture \(name): window=\(id) ok=\(ok)")
    }

    /// Close all previews and park the real pointer on the inert backdrop before starting a case.
    private func resetState() {
        previews.closeAll()
        pointer.move(to: neutralBackdropPoint(), steps: 4, stepDelay: 0.01)
        reach(within: 3) { self.previews.unpinned == nil && self.previews.pinned.isEmpty && self.previews.link == nil }
        spin(0.1)
    }

    /// Rest the real pointer on the first code link and wait until the preview window is drawn and on screen.
    private func hoverFirstLink() -> CodePreviewPanel? {
        guard let linkPoint = firstCodeLinkCenter() else { return nil }
        // Start off the link so PagePointer always receives a fresh entry/move
        pointer.move(to: neutralBackdropPoint(), steps: 3, stepDelay: 0.01)
        spin(0.05)
        pointer.move(to: linkPoint, steps: 8, stepDelay: 0.015)
        let shown = reach(within: 5) {
            guard let panel = self.previews.unpinned,
                  panel.isDrawn,
                  panel.link?.path == PointerFixture.boardPath,
                  panel.link?.lines == PointerFixture.boardLines else { return false }
            return WindowServer.isWindowOnScreen(panel.panel.windowNumber)
        }
        return shown ? previews.unpinned : nil
    }

    // MARK: P1–P4

    /// P1 (issue #17 step 4): rest the real pointer on page 1's first code link and verify the preview window is on screen.
    private func opensPreviewWithRealPointer() -> CodePreviewPanel? {
        var result: CodePreviewPanel?
        report.test("P1", "resting the real pointer on page 1's first code link shows the Code preview window on screen") { expect in
            // Arrange
            resetState()
            let linkPoint = firstCodeLinkCenter()
            // Act
            let panel = linkPoint != nil ? hoverFirstLink() : nil
            let onScreen = panel.map { WindowServer.isWindowOnScreen($0.panel.windowNumber) } ?? false
            capture(panel, "p1-opened")
            result = panel
            // Assert
            expect.isTrue(linkPoint != nil, found: "no box for Board.tsx#L289-L307 on page 1", expected: "a visible code link")
            expect.isTrue(panel != nil, found: "no Code preview appeared within 5 s of resting the real pointer on the link", expected: "an open preview of Board.tsx#L289-L307")
            expect.equal(onScreen, true, "preview window listed on screen by the window server")
        }
        return result
    }

    /// P2 (issue #17 steps 5 & 6): drag to the lower edge and out of the preview, release while moving (cliclick du: order),
    /// assert the preview stays on screen 1.5 s later and real Command-C copies the selected rows over a sentinel.
    private func dragsOutWhileMovingAndCopies(initialPanel: CodePreviewPanel) {
        report.test("P2", "dragging a selection out of the preview and releasing while moving (3 runs) pins the preview on screen 1.5 s later and real Command-C copies the selection") { expect in
            // Repeat 3 times to catch the intermittent move-before-release race of issue #12 (which failed 7 of 9 runs)
            let trials = 3
            var allStayedOnScreen = true
            var allPinned = true
            var lastCopied = ""
            var lastSentinel = ""
            var failedTrialInfo = ""

            for trial in 1...trials {
                // Arrange
                let panel: CodePreviewPanel?
                if trial == 1 && previews.unpinned === initialPanel && WindowServer.isWindowOnScreen(initialPanel.panel.windowNumber) {
                    panel = initialPanel
                } else {
                    resetState()
                    panel = hoverFirstLink()
                }
                guard let panel, let start = rowPoint(line: 294, cssX: 120, in: panel) else {
                    failedTrialInfo = "trial \(trial): preview or row 294 unavailable"
                    allStayedOnScreen = false
                    allPinned = false
                    break
                }
                let windowID = panel.panel.windowNumber
                let lowerBandY = min(start.y - 12, panel.panel.frame.minY + 14)
                let lowerBand = NSPoint(x: start.x, y: lowerBandY)
                let outside = outsideReleasePoint(for: panel)
                // Keep final move-before-release point 6 pt further outward from the panel, inside the screen
                let dx: CGFloat = outside.x < panel.panel.frame.minX ? -6 : 6
                let dy: CGFloat = outside.y < panel.panel.frame.minY ? -6 : 6
                let releasePoint = NSPoint(x: min(max(outside.x + dx, visible.minX + 12), visible.maxX - 12),
                                           y: min(max(outside.y + dy, visible.minY + 12), visible.maxY - 12))

                // Act: press on row 294, drag to lower edge, hold to scroll, drag outside, then release while moving
                let sequence = pointer.pressDown(at: start)
                pointer.drag(to: lowerBand, steps: 14, stepDelay: 0.016, number: sequence)
                spin(0.35)
                pointer.drag(to: outside, steps: 10, stepDelay: 0.016, number: sequence)
                spin(0.25)
                if trial == 1 { capture(panel, "p2-dragging-outside") }
                pointer.release(at: releasePoint, moving: true, number: sequence)

                // Wait 1.5 s on the real clock with the pointer resting outside on the inert backdrop
                spin(1.5)
                let stillOnScreen = WindowServer.isWindowOnScreen(windowID)
                let pinned = panel.isPinned
                if trial == 1 { capture(panel, "p2-pinned-after-release") }
                log("P2 trial \(trial): window=\(windowID) onScreen=\(stillOnScreen) pinned=\(pinned) copyHotKey=\(hud.copyHotKey.isEnabled)")

                if !stillOnScreen { allStayedOnScreen = false }
                if !pinned { allPinned = false }

                // On trial 1 (or any passing trial), test real Command-C over a clipboard sentinel with pointer still outside
                if trial == 1 {
                    lastSentinel = clipboard.writeSentinel()
                    let hotKeyReady = reach(within: 1.5) { self.hud.copyHotKey.isEnabled }
                    if hotKeyReady {
                        pointer.pressCommandC()
                        reach(within: 2.5) { (self.clipboard.currentString ?? "") != lastSentinel }
                    }
                    lastCopied = clipboard.currentString ?? ""
                    log("P2 trial 1 Command-C: hotKeyReady=\(hotKeyReady) copiedChars=\(lastCopied.count)")
                }

                if !stillOnScreen || !pinned {
                    failedTrialInfo = "trial \(trial): onScreen=\(stillOnScreen), pinned=\(pinned)"
                    break
                }
            }

            // Assert
            let lines = lastCopied.components(separatedBy: "\n").filter { !$0.isEmpty }
            let looksLikeBoardCode = lastCopied.contains("row") || lastCopied.contains("label")
            let hasLeadingRowNumber = lines.contains { line in
                // A row number stuck onto the selection would begin with three digits followed by tab/space+code
                let trimmed = line.trimmingCharacters(in: .whitespaces)
                return trimmed.count >= 4 && trimmed.prefix(3).allSatisfy(\.isNumber)
            }
            expect.isTrue(allStayedOnScreen, found: failedTrialInfo.isEmpty ? "preview closed within 1.5 s" : failedTrialInfo,
                          expected: "preview window still on screen 1.5 s after release in all \(trials) runs")
            expect.isTrue(allPinned, found: failedTrialInfo.isEmpty ? "preview not pinned" : failedTrialInfo,
                          expected: "preview pinned after release outside while moving in all \(trials) runs")
            expect.isTrue(lastCopied != lastSentinel && !lastCopied.isEmpty,
                          found: lastCopied == lastSentinel ? "clipboard stayed on sentinel (Command-C did not copy)" : "empty clipboard",
                          expected: "selected rows from Board.tsx on the clipboard after real Command-C")
            expect.isTrue(lines.count >= 2 && looksLikeBoardCode && !hasLeadingRowNumber,
                          found: "lines=\(lines.count), sample='\(String(lastCopied.prefix(120)))'",
                          expected: "at least 2 selected rows of Board.tsx without row numbers")
        }
    }

    /// P3 (issue #17 step 7): drag to the right edge to scroll right, drag back onto the row numbers
    /// to scroll back to the left edge, release inside, and verify real Command-C starts with the row's first character.
    private func dragsRightThenToRowNumbersAndCopies() {
        report.test("P3", "dragging to the right edge then back onto the row numbers and releasing inside scrolls to the left edge and real Command-C starts at row 296's first character") { expect in
            // Arrange
            resetState()
            guard let panel = hoverFirstLink(),
                  let start = rowPoint(line: 298, cssX: 180, in: panel),
                  let rightEdge = rowPoint(line: 298, cssX: -8, in: panel),
                  let row296Num = rowPoint(line: 296, cssX: 16, in: panel) else {
                expect.isTrue(false, found: "preview of Board.tsx#L289-L307 or rows 296/298 unavailable", expected: "open preview with rows 296 and 298")
                return
            }

            // Act: press on row 298, drag to right edge and hold to scroll right
            let sequence = pointer.pressDown(at: start)
            pointer.drag(to: rightEdge, steps: 14, stepDelay: 0.016, number: sequence)
            let scrolledRight = reach(within: 2.5) { self.scrollLeft(of: panel) >= 80 }
            let peakScrollLeft = scrollLeft(of: panel)

            // Drag back left onto the row number cell of row 296 and hold until scrollLeft returns to 0
            pointer.drag(to: row296Num, steps: 18, stepDelay: 0.016, number: sequence)
            let returnedLeft = reach(within: 2.5) { self.scrollLeft(of: panel) == 0 }
            // Allow at least two animation frames at scrollLeft == 0 so extendSelection reaches column 0
            spin(0.08)
            let finalScrollLeft = scrollLeft(of: panel)

            // Release inside the preview
            pointer.release(at: row296Num, moving: false, number: sequence)
            spin(0.2)
            capture(panel, "p3-left-edge-selected")
            let pinnedInside = panel.isPinned

            // Copy with real Command-C over a sentinel while the pointer rests on the preview
            let sentinel = clipboard.writeSentinel()
            let hotKeyReady = reach(within: 2.0) { self.hud.copyHotKey.isEnabled }
            if hotKeyReady {
                pointer.pressCommandC()
                reach(within: 2.5) { (self.clipboard.currentString ?? "") != sentinel }
            }
            let copied = clipboard.currentString ?? ""
            let firstLine = copied.components(separatedBy: "\n").first ?? ""
            log("P3: peakScrollLeft=\(peakScrollLeft) finalScrollLeft=\(finalScrollLeft) pinnedInside=\(pinnedInside) hotKeyReady=\(hotKeyReady) firstLine='\(firstLine)'")

            // Assert
            expect.isTrue(scrolledRight, found: "scrollLeft reached \(peakScrollLeft)", expected: "horizontal scroll >= 80 px when dragging to the right edge")
            expect.isTrue(returnedLeft, found: "scrollLeft stayed at \(finalScrollLeft)", expected: "scrollLeft 0 when dragging back onto row 296's number cell")
            expect.equal(pinnedInside, false, "preview pinned after releasing inside it")
            expect.isTrue(copied != sentinel, found: "clipboard stayed on sentinel (hotKeyReady=\(hotKeyReady))", expected: "selection copied by real Command-C")
            expect.equal(firstLine, PointerFixture.row296, "first line of selection copied from row 296")
        }
    }

    /// P4 (issue #17 step 8): a real click on the preview's copy button puts the linked rows on the clipboard.
    private func clicksCopyButtonWithRealPointer() {
        report.test("P4", "a real click on the copy button puts rows 289 to 307 on the clipboard") { expect in
            // Arrange
            resetState()
            guard let panel = hoverFirstLink() else {
                expect.isTrue(false, found: "no preview of Board.tsx#L289-L307 opened", expected: "open preview with copy button")
                return
            }
            panel.panel.contentView?.layoutSubtreeIfNeeded()
            let buttonRect = panel.panel.convertToScreen(panel.copyButton.convert(panel.copyButton.bounds, to: nil))
            let buttonCenter = NSPoint(x: buttonRect.midX, y: buttonRect.midY)
            let sentinel = clipboard.writeSentinel()

            // Act: click the copy button with the real pointer
            pointer.click(at: buttonCenter)
            let changed = reach(within: 2.5) { (self.clipboard.currentString ?? "") != sentinel }
            let copied = clipboard.currentString ?? ""
            let feedbackSymbol = panel.copyButton.shownSymbol
            capture(panel, "p4-copied")
            log("P4: buttonCenter=\(buttonCenter) changed=\(changed) copiedChars=\(copied.count) feedback=\(feedbackSymbol)")

            // Assert
            expect.isTrue(changed, found: "clipboard stayed on sentinel after clicking copy button at \(buttonCenter)", expected: "linked rows written to clipboard")
            expect.equal(copied, PointerFixture.boardRows289To307, "clipboard text after clicking the copy button")
            expect.equal(feedbackSymbol, "checkmark", "copy button symbol right after a real click")
        }
    }
}
