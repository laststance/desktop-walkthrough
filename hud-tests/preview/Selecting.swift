// The W assertions of a selection dragged in a code preview (issue 12): the code scrolls while the
// selection is dragged toward an edge, the preview stays while the drag is held outside it, the
// selection let go outside it owns Command-C for a while, and a drag whose release never reached the
// page ends 0.3 s after the button is up.
// There is no driver of the real pointer: the cases hand the preview's web view mouse events they
// build, as AppKit hands it the pointer's (mouseDown, mouseDragged, mouseUp), and hold the button
// for the previews (`CodePreviews.buttons`) and for WebKit (`NSEvent.pressedMouseButtons`, below).
// Such events do not prove that the window server delivers a release outside the panel to the page.
import AppKit
import WebKit

/// The mouse buttons the check holds down (1: the primary): what the previews read while a drag case runs.
var heldButtons = 0

/// True while `NSEvent.pressedMouseButtons` answers with {@link heldButtons} (see {@link holdButton}).
private var answersHeldButtons = false

extension NSEvent {
    /// What `NSEvent.pressedMouseButtons` answers while the check holds the button.
    ///
    /// Why it exists: WebKit does not take the buttons of a mouse event from the event itself. It
    /// asks `NSEvent.pressedMouseButtons` for every event it sends a page (WebEventFactory.mm and
    /// PlatformEventFactoryMac.mm, read on 2026-12-08), so a drag handed to the web view in process
    /// would reach the page as a move with no button held, and the page would stop scrolling at once.
    @objc class var previewCheckPressedMouseButtons: Int { heldButtons }
}

/// Hold the primary button down, or let it go: for the previews and for every mouse event WebKit sends a page.
///
/// The two answers of `NSEvent.pressedMouseButtons` are swapped while the button is held: WebKit
/// itself does the same in its own tests (WebKitTestRunner swaps that method). Letting go swaps them back.
///
/// @param held - True to hold the primary button down.
func holdButton(_ held: Bool) {
    heldButtons = held ? 1 : 0
    // Swapped once on holding and once on letting go, never twice in a row
    guard held != answersHeldButtons,
          let real = class_getClassMethod(NSEvent.self, #selector(getter: NSEvent.pressedMouseButtons)),
          let check = class_getClassMethod(NSEvent.self, #selector(getter: NSEvent.previewCheckPressedMouseButtons)) else { return }
    method_exchangeImplementations(real, check)
    answersHeldButtons = held
}

extension PreviewCheck {
    // MARK: mouse events handed to a preview's page

    /// Where a row of a preview's page is, in the panel window's own coordinates.
    ///
    /// @param line - The row's number.
    /// @param x - CSS px from the view's left edge; a negative number counts from its right edge.
    /// @returns The point at that x, level with the middle of the row; nil when the page has no such
    ///   row or gave no answer within 3 s.
    func place(row line: Int, x: CGFloat, in panel: CodePreviewPanel) -> NSPoint? {
        guard let web = views(WKWebView.self, in: panel.panel.contentView).first else { return nil }
        let answer = text(panel, "(() => { const row = document.querySelector('.row[data-line=\"\(line)\"]'); if (!row) return ''; const box = row.getBoundingClientRect(); return (box.top + box.height / 2) + ',' + (document.documentElement.clientWidth || innerWidth); })()")
        let numbers = answer.split(separator: ",").compactMap { Double($0) }
        guard numbers.count == 2 else { return nil }
        let cssX = x >= 0 ? Double(x) : numbers[1] + Double(x)
        // The page counts CSS pixels from the web view's top-left corner; the zoom makes points of them
        let box = web.convert(web.bounds, to: nil)
        return NSPoint(x: box.minX + CGFloat(cssX) * web.pageZoom, y: box.maxY - CGFloat(numbers[0]) * web.pageZoom)
    }

    /// Hand a preview's web view one mouse event, at a place in its window, as AppKit hands it the pointer's.
    ///
    /// @param type - `.leftMouseDown`, `.leftMouseDragged` or `.leftMouseUp`.
    /// @param place - In the panel window's own coordinates; it may lie outside the window.
    func send(_ type: NSEvent.EventType, at place: NSPoint, to panel: CodePreviewPanel) {
        guard let web = views(WKWebView.self, in: panel.panel.contentView).first,
              let event = NSEvent.mouseEvent(with: type, location: place, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                                             windowNumber: panel.panel.windowNumber, context: nil, eventNumber: 0, clickCount: 1,
                                             pressure: type == .leftMouseUp ? 0 : 1) else { return }
        switch type {
        case .leftMouseDown: web.mouseDown(with: event)
        case .leftMouseDragged: web.mouseDragged(with: event)
        case .leftMouseUp: web.mouseUp(with: event)
        default: break
        }
        // The page takes the event in its own process
        spin(0.03)
    }

    /// Press the primary button at one place of a preview and drag to another, as a reader's hand
    /// does: the press, then five moves on the straight line between, and no release.
    func drag(from start: NSPoint, to end: NSPoint, in panel: CodePreviewPanel) {
        holdButton(true)
        send(.leftMouseDown, at: start, to: panel)
        for step in 1...5 {
            let share = CGFloat(step) / 5
            send(.leftMouseDragged, at: NSPoint(x: start.x + (end.x - start.x) * share, y: start.y + (end.y - start.y) * share), to: panel)
        }
    }

    /// Let the primary button go at a place of a preview's window (it may lie outside the window).
    func release(at place: NSPoint, in panel: CodePreviewPanel) {
        holdButton(false)
        send(.leftMouseUp, at: place, to: panel)
    }

    /// The horizontal scroll of a preview's page, in CSS px ("" when the page gave no answer).
    func scrollLeft(of panel: CodePreviewPanel) -> String {
        text(panel, "String(document.scrollingElement.scrollLeft)")
    }

    /// The vertical scroll of a preview's page and the most it can scroll down, in CSS px (0 and 0 when
    /// the page gave no answer).
    func scrollTop(of panel: CodePreviewPanel) -> (top: Double, most: Double) {
        let answer = text(panel, "(() => { const s = document.scrollingElement; return s.scrollTop + ',' + (s.scrollHeight - s.clientHeight); })()")
        let numbers = answer.split(separator: ",").compactMap { Double($0) }
        return numbers.count == 2 ? (numbers[0], numbers[1]) : (0, 0)
    }

    // MARK: the cases

    func selectsWhileItScrolls() {
        // Value: protects=issue 12, cause 1 and criteria 1 and 6: a reader who drags a selection from the code of a
        //   row scrolled sideways to the number cells at the left (which cover the code under them) sees the code
        //   scroll back to its left edge while the pointer is still in the panel, and selects up to the first
        //   character of the row the drag ended on; the selection holds the code of the rows between and no row
        //   number; a release in the panel pins nothing;
        //   fails_when=nothing scrolls while the pointer is inside the view (only WebKit's own autoscroll, outside
        //   it), the scroll stops before the left edge, the selection stops at the first character that was in
        //   view, a row number is selected, or a release inside pins the preview;
        //   why_new=no case dragged in a preview before: W1 to W22 read pages without a press;
        //   seam=CodePreviews.buttons and NSEvent.pressedMouseButtons, held by the check (Selecting.swift);
        //   no_claim=the real pointer: the events are handed to the web view in process, and the window server
        //   is not involved; Command-C on the selection (its own path, PageSelection)
        report.test("W23", "a drag from a code cell to the number cells scrolls the code to its left edge within 2 s and selects from the first character of the row it ended on, with no row number") { expect in
            // Arrange: the preview of Board.tsx#L289-L307, scrolled 300 px to the right; the pointer on it
            startOver()
            guard let panel = hover(Fixture.board), let start = place(row: 301, x: -60, in: panel), let end = place(row: 294, x: 20, in: panel) else {
                expect.isTrue(false, found: "no preview of Board.tsx#L289-L307, or its page gave no place for rows 294 and 301", expected: "the preview with both rows in view")
                startOver()
                return
            }
            let scrolled = text(panel, "(() => { const s = document.scrollingElement; s.scrollLeft = 300; return String(s.scrollLeft); })()")
            leave(to: panel.panel.convertPoint(toScreen: start))
            // Act: a press on row 301, 60 px from the view's right edge, and a drag to the number cell of row 294
            drag(from: start, to: end, in: panel)
            leave(to: panel.panel.convertPoint(toScreen: end))
            let home = reach(within: 2) { self.scrollLeft(of: panel) == "0" }
            let atHome = scrollLeft(of: panel)
            let selected = text(panel, "String(getSelection())").components(separatedBy: "\n")
            picture(panel, "w23-selected")
            // Act: the release there, inside the preview
            release(at: end, in: panel)
            letTicksRun()
            let pinned = panel.isPinned
            startOver()
            // Assert
            expect.equal(scrolled, "300", "scrollLeft before the drag")
            expect.equal([String(home), atHome], ["true", "0"], "scrollLeft 0 reached within 2 s, and scrollLeft then")
            expect.equal(Array(selected.prefix(7)), [
                "  // row 294: a comment long enough to need a scroll to the right, so that a preview shows how a long row reads when it is cut at its edge",
                "const label295 = `card ${295} of ${total}`",
                "export const row296 = (card: Card): string => card.title.slice(0, 296)",
                "export const row297 = (card: Card): string => card.title.slice(0, 297)",
                "export const row298 = (card: Card): string => card.title.slice(0, 298)",
                "export const row299 = (card: Card): string => card.title.slice(0, 299)",
                "const label300 = `card ${300} of ${total}`",
            ], "the selected text, rows 294 to 300 (row 294 from its first character)")
            expect.equal(selected.count, 8, "lines of the selected text (rows 294 to 301)")
            expect.equal(pinned, false, "the preview is pinned after a release inside it")
        }
    }

    func staysWhileADragIsHeldOutside() {
        // Value: protects=issue 12, cause 2 and criterion 3 with design decision 1: a reader who drags a selection
        //   out of the preview's left edge and holds still there keeps the preview for 3 s and more, while the code
        //   scrolls to its left edge and the selection reaches the first character of the row; released there with
        //   code selected, the preview is pinned (its pin shows pin.fill), so the selection is still there to copy;
        //   fails_when=the preview closes 0.4 s after the pointer came to rest outside it with the button held, the
        //   page stops scrolling once the pointer is out of the view, or the release outside leaves the preview to
        //   close with the selection;
        //   why_new=W3 and W17 close a preview 0.4 s after the pointer rests elsewhere, with no button held;
        //   seam=CodePreviews.buttons and NSEvent.pressedMouseButtons, held by the check (Selecting.swift);
        //   no_claim=the real pointer and the window server: the release outside is handed to the web view in
        //   process; what WebKit's own autoscroll adds outside the view (both scroll the same way there: the page
        //   adds the edge's 20 px a frame, WebKit about 20 px/s for each px of distance); the
        //   fixture's rows reach about 380 px of sideways scroll, so the case starts there, not at 1500
        report.test("W24", "a drag held still 100 pt left of the preview keeps it for 3 s and scrolls its code to the left edge; released there with code selected, the preview is pinned and stays") { expect in
            // Arrange: the preview of Board.tsx#L289-L307, scrolled as far right as its rows go; the pointer on it
            startOver()
            guard let panel = hover(Fixture.board), let start = place(row: 301, x: -60, in: panel), let row294 = place(row: 294, x: 20, in: panel) else {
                expect.isTrue(false, found: "no preview of Board.tsx#L289-L307, or its page gave no place for rows 294 and 301", expected: "the preview with both rows in view")
                startOver()
                return
            }
            let scrolled = Double(text(panel, "(() => { const s = document.scrollingElement; s.scrollLeft = 1500; return String(s.scrollLeft); })()")) ?? 0
            // 100 pt left of the panel's left edge, level with row 294
            let outside = NSPoint(x: -100, y: row294.y)
            leave(to: panel.panel.convertPoint(toScreen: start))
            // Act: a press on row 301 and a drag out of the panel; the pointer then rests there 3 s, the button held
            drag(from: start, to: outside, in: panel)
            leave(to: panel.panel.convertPoint(toScreen: outside))
            for _ in 0..<30 { advance(0.1) }
            let stayed = previews.unpinned === panel && panel.panel.isVisible && panel.content != nil
            let home = reach(within: 3) { self.scrollLeft(of: panel) == "0" }
            let firstLine = text(panel, "String(getSelection())").components(separatedBy: "\n").first ?? ""
            picture(panel, "w24-held-outside")
            // Act: the release there, then 3 s at rest
            release(at: outside, in: panel)
            let pinned = reach { panel.isPinned }
            advance(3)
            let pin = views(IconButton.self, in: panel.panel.contentView).first { $0.toolTip == "ピン留めを外す" }
            let pinSymbol = pin?.shownSymbol ?? "no pin that unpins"
            let afterRelease = panel.panel.isVisible && panel.content != nil
            startOver()
            // Assert
            expect.isTrue(scrolled >= 300, found: "scrollLeft \(scrolled) after asking for 1500", expected: "300 or more: some rows of Board.tsx are wider than the preview")
            expect.equal(stayed, true, "the preview follows the pointer and is on screen after 3 s held outside")
            expect.equal(home, true, "scrollLeft 0 reached")
            expect.equal(firstLine, "  // row 294: a comment long enough to need a scroll to the right, so that a preview shows how a long row reads when it is cut at its edge",
                         "the first line of the selection, row 294 from its first character")
            expect.equal([pinned, afterRelease], [true, true], "the preview is pinned after the release outside, and on screen 3 s later")
            expect.equal(pinSymbol, "pin.fill", "the symbol of its pin")
        }
    }

    func closesAfterAReleaseWithNothingSelected() {
        // Value: protects=issue 12, design decision 1, its other half: a press in the code that selects nothing and
        //   is let go outside the preview does not pin it, and the preview goes 0.4 s after the release as any
        //   preview the pointer rests away from;
        //   fails_when=every release outside pins the preview (nothing selected included), or a release leaves the
        //   preview held for ever;
        //   why_new=W24 releases with code selected; no other case releases a press of the code;
        //   seam=CodePreviews.buttons and NSEvent.pressedMouseButtons, held by the check (Selecting.swift);
        //   no_claim=as W24 for the real pointer and the window server
        report.test("W25", "a press in the code let go 100 pt left of the preview with nothing selected leaves it unpinned, and it closes between 0.4 s and 0.5 s later") { expect in
            // Arrange: the preview of Board.tsx#L289-L307; the pointer on row 294's code
            startOver()
            guard let panel = hover(Fixture.board), let on = place(row: 294, x: 200, in: panel) else {
                expect.isTrue(false, found: "no preview of Board.tsx#L289-L307, or its page gave no place for row 294", expected: "the preview with row 294 in view")
                startOver()
                return
            }
            let outside = NSPoint(x: -100, y: on.y)
            leave(to: panel.panel.convertPoint(toScreen: on))
            // Act: a press with no move, the pointer taken 100 pt left of the preview, the release there
            holdButton(true)
            send(.leftMouseDown, at: on, to: panel)
            leave(to: panel.panel.convertPoint(toScreen: outside))
            release(at: outside, in: panel)
            letTicksRun()
            let unpinned = !panel.isPinned && previews.unpinned === panel
            advance(0.39)
            let justBefore = previews.unpinned === panel && panel.panel.isVisible
            advance(0.11)
            let gone = reach { self.previews.unpinned == nil && !panel.panel.isVisible }
            startOver()
            // Assert
            expect.equal(unpinned, true, "the preview still follows the pointer after the release")
            expect.equal(justBefore, true, "it is on screen 0.39 s after the release")
            expect.equal(gone, true, "it is gone 0.50 s after the release")
        }
    }

    /// Drag a selection in a preview from row 301 to 100 pt left of the preview and let it go there, the
    /// pointer left there. Command-C looks for the check's pointer in that preview from here on, never the
    /// user's: the case gives it back with {@link giveBackThePointer}.
    ///
    /// @param movingAtTheRelease - True to let the button go while the pointer still moves, as a hand does:
    ///   the button's answer goes up first, then the web view takes one more mouse-dragged event, which
    ///   WebKit hands the page as a move with no button held, then the release.
    /// @returns False when the preview's page gave no place for row 301, and nothing was dragged.
    private func letGoOutside(of panel: CodePreviewPanel, movingAtTheRelease: Bool = false) -> Bool {
        guard let start = place(row: 301, x: -60, in: panel) else { return false }
        panel.selection.pointer = { [unowned self] in self.point }
        let outside = NSPoint(x: -100, y: start.y)
        leave(to: panel.panel.convertPoint(toScreen: start))
        drag(from: start, to: outside, in: panel)
        leave(to: panel.panel.convertPoint(toScreen: outside))
        // The last move reaches the page after the button went up: it reads as no button held
        if movingAtTheRelease {
            holdButton(false)
            send(.leftMouseDragged, at: outside, to: panel)
        }
        release(at: outside, in: panel)
        return true
    }

    /// Show the preview of Board.tsx#L289-L307 and let a selection dragged out of it go outside it ({@link letGoOutside}).
    ///
    /// @returns The preview, pinned by the release; nil when it did not show, its page gave no place for
    ///   row 301, or the release pinned nothing within 3 s.
    private func dragOutAndLetGo() -> CodePreviewPanel? {
        guard let panel = hover(Fixture.board), letGoOutside(of: panel) else { return nil }
        return reach { panel.isPinned } ? panel : nil
    }

    /// Command-C of a preview looks for the user's pointer again, as the HUD ships.
    private func giveBackThePointer(_ panel: CodePreviewPanel?) {
        panel?.selection.pointer = { NSEvent.mouseLocation }
    }

    /// Whether Command-C copies a preview's selection now, and whether the HUD has taken the key for it,
    /// once the HUD's fast timer has run.
    private func copyState(of panel: CodePreviewPanel) -> [Bool] {
        letTicksRun()
        return [panel.selection.canCopy, hud.copyHotKey.isEnabled]
    }

    func ownsCommandCAfterARelease() {
        // Value: protects=issue 12, design decision 1: copying is why a preview is kept when a selection dragged out of
        //   it is let go outside it, so right after that release Command-C copies the selection though the pointer is
        //   not on the preview, and the HUD takes the key for it; a click anywhere, or 10 s, ends that; with the
        //   pointer back on the preview Command-C copies as before;
        //   fails_when=Command-C needs the pointer on the preview right after the release (it goes to the app in
        //   front), the selection keeps Command-C after a click elsewhere or from 10 s on, or the HUD's hot key does
        //   not follow;
        //   why_new=W24 pins such a preview but never asks what Command-C does then;
        //   seam=PageSelection.pointer, the check's held pointer for this preview; PageSelection.clock, the previews'
        //   clock, held by the check; the HUD's Command-C moved to Control-Option-Command-F19 (hold), so the scratch
        //   HUD takes no key a person presses;
        //   no_claim=the key press and the clipboard (PageSelection.copy); that the HUD's watcher hears a real click
        //   (the case reports one to the selection as the watcher does); that a copy or another file ends the
        //   ownership
        report.test("W33", "after a selection drag let go 100 pt left of the preview, Command-C copies it with the pointer still there, until a click elsewhere or 10 s later; with the pointer back on the preview it copies as before") { expect in
            // Arrange: a selection dragged from row 301 to 100 pt left of the preview, and let go there
            startOver()
            guard let first = dragOutAndLetGo() else {
                expect.isTrue(false, found: "no preview of Board.tsx#L289-L307 pinned by the release, or its page gave no place for row 301", expected: "the preview, pinned")
                startOver()
                return
            }
            // Act: the page reports its selection 60 ms after it last changed; then a click elsewhere, which the
            // HUD's watcher of clicks reports to every selection
            let firstSelected = reach { first.selection.canCopy }
            let afterRelease = copyState(of: first)
            first.selection.clicked(inside: false)
            let afterClick = copyState(of: first)
            giveBackThePointer(first)
            // Arrange: the same release again
            startOver()
            guard let second = dragOutAndLetGo() else {
                expect.isTrue(false, found: "no preview of Board.tsx#L289-L307 pinned by the second release", expected: "the preview, pinned")
                startOver()
                return
            }
            let secondSelected = reach { second.selection.canCopy }
            // Act: 9.9 s and 10 s after the release on the previews' clock, the pointer still outside; then the
            // pointer back on the preview
            advance(9.9)
            let before10 = copyState(of: second)
            advance(0.1)
            let at10 = copyState(of: second)
            leave(to: NSPoint(x: second.panel.frame.midX, y: second.panel.frame.midY))
            let onThePreview = copyState(of: second)
            giveBackThePointer(second)
            startOver()
            // Assert
            expect.equal([firstSelected, secondSelected], [true, true], "Command-C copies the selection within 3 s of each release, the pointer outside")
            expect.equal(afterRelease, [true, true], "Command-C copies the selection, and the HUD takes the key, after the first release")
            expect.equal(afterClick, [false, false], "the same after a click elsewhere")
            expect.equal(before10, [true, true], "the same 9.9 s after the second release")
            expect.equal(at10, [false, false], "the same 10 s after it")
            expect.equal(onThePreview, [true, true], "the same with the pointer back on the preview")
        }
    }

    func ownsCommandCAfterAReleaseFromAPinnedPreview() {
        // Value: protects=a selection dragged out of a preview that is pinned already (the code scrolls fastest
        //   outside it, where WebKit's own autoscroll adds to the page's) and let go outside it owns Command-C as one
        //   let go outside the preview that follows the pointer does: Command-C right after the release copies it,
        //   with the pointer still outside;
        //   fails_when=only a release that pins a preview gives its selection Command-C, so Command-C after a drag out
        //   of a pinned preview goes to the app in front;
        //   why_new=W33 lets go outside the preview that follows the pointer, whose release pins it;
        //   seam=as W33;
        //   no_claim=as W33; what ends the ownership (W33, W36)
        report.test("W35", "a selection dragged out of a pinned preview and let go 100 pt left of it: Command-C copies it with the pointer still there") { expect in
            // Arrange: the preview of Board.tsx#L289-L307, pinned with its pin
            startOver()
            guard let panel = hover(Fixture.board), press("コードをピン留め", in: panel), panel.isPinned else {
                expect.isTrue(false, found: "no preview of Board.tsx#L289-L307, or its pin did not pin it", expected: "the preview, pinned")
                startOver()
                return
            }
            // Act: a selection dragged from row 301 to 100 pt left of the preview, let go there
            let dragged = letGoOutside(of: panel)
            // The page reports its selection 60 ms after it last changed
            let owns = reach { panel.selection.canCopy }
            let state = copyState(of: panel)
            let stillPinned = panel.isPinned
            giveBackThePointer(panel)
            startOver()
            // Assert
            expect.equal(dragged, true, "the pinned preview's page gave a place for row 301")
            expect.equal(owns, true, "Command-C copies the selection within 3 s of the release, the pointer outside")
            expect.equal(state, [true, true], "Command-C copies it, and the HUD takes the key")
            expect.equal(stillPinned, true, "the preview is pinned after the release")
        }
    }

    func givesCommandCBackWhenAnotherAppComesToTheFront() {
        // Value: protects=a reader who lets a selection go outside a preview and then goes to another app (Command-Tab)
        //   gets that app's Command-C there, not the preview's selection, within the 10 s after the release too; back
        //   on the preview, Command-C copies the selection as before; the notification of another app coming to the
        //   front reaches the handler through an AppActivationWatcher, and the HUD's own activation does not;
        //   fails_when=the selection keeps Command-C after another app came to the front, so Command-C in that app puts
        //   the preview's code on the clipboard; or the selection itself is forgotten (no copy with the pointer on it);
        //   or the watcher misses another app's activation, or takes the HUD's own for another app's;
        //   why_new=W33 ends the ownership with a click and with time only; the HUD's watcher is off in the check;
        //   seam=as W33; the HUD's watcher of apps that come to the front is off in the check (hold), and the case calls
        //   its handler, HUD.anotherAppActivated, as the watcher does; a watcher of the case's own hears the
        //   notification the case posts (the scratch HUD's mirror hears it too, and takes Finder for the app the
        //   user was in: nothing of the check reads that);
        //   no_claim=that NSWorkspace posts didActivateApplicationNotification for Command-Tab (AppKit's own)
        report.test("W36", "after a selection drag let go 100 pt left of the preview, another app coming to the front takes Command-C back; with the pointer on the preview it copies as before; the watcher hears Finder come to the front, not the HUD itself") { expect in
            // Arrange: a selection dragged from row 301 to 100 pt left of the preview and let go there
            startOver()
            guard let panel = dragOutAndLetGo() else {
                expect.isTrue(false, found: "no preview of Board.tsx#L289-L307 pinned by the release, or its page gave no place for row 301", expected: "the preview, pinned")
                startOver()
                return
            }
            // The page reports its selection 60 ms after it last changed
            let owns = reach { panel.selection.canCopy }
            // Act: another app comes to the front, the pointer still outside; then the pointer on the preview
            hud.anotherAppActivated()
            let afterTheSwitch = copyState(of: panel)
            leave(to: NSPoint(x: panel.panel.frame.midX, y: panel.panel.frame.midY))
            let onThePreview = copyState(of: panel)
            giveBackThePointer(panel)
            startOver()
            // Act: the notification NSWorkspace posts when an app comes to the front, for Finder and then for this
            // process, heard by a watcher of the case's own
            var heard = 0
            let watcher = AppActivationWatcher()
            watcher.start { heard += 1 }
            let finder = NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.finder").first
            if let finder { postActivation(of: finder) }
            let heardForFinder = heard
            postActivation(of: NSRunningApplication.current)
            let heardForItself = heard - heardForFinder
            watcher.stop()
            // Assert
            expect.equal(owns, true, "Command-C copies the selection within 3 s of the release, the pointer outside")
            expect.equal(afterTheSwitch, [false, false], "Command-C copies it, and the HUD takes the key, once another app came to the front")
            expect.equal(onThePreview, [true, true], "the same with the pointer on the preview")
            // Without Finder there is no other app to post for: only the half for this process is asserted
            if finder == nil { log("W36: Finder is not running; the activation of another app was not posted") }
            expect.equal(finder == nil ? 1 : heardForFinder, 1, "the watcher's handler calls for Finder coming to the front")
            expect.equal(heardForItself, 0, "the watcher's handler calls for this process coming to the front")
        }
    }

    func pinsWhenLetGoWhileMoving() {
        // Value: protects=issue 12, design decision 1, for a real hand: a selection dragged out of the preview and let
        //   go while the pointer still moves pins the preview, and Command-C copies it with the pointer outside;
        //   fails_when=the page takes the last move, which WebKit reads after the button went up (no button held),
        //   for a lost release and ends the drag, so the release that follows pins nothing and the preview closes
        //   with the selection (7 of 9 releases with the real pointer, cliclick, 2026-12-08);
        //   why_new=W24 and W33 hand the page their release with the button's answer still held for every move;
        //   seam=as W33; the button's answer goes up before the last mouse-dragged event (letGoOutside);
        //   no_claim=the window server's own order of events: the case plays the order the real pointer showed
        report.test("W37", "a selection dragged 100 pt left of the preview and let go while still moving pins the preview, and Command-C copies it with the pointer still there") { expect in
            // Arrange: the preview of Board.tsx#L289-L307
            startOver()
            guard let panel = hover(Fixture.board) else {
                expect.isTrue(false, found: "no preview of Board.tsx#L289-L307", expected: "its preview")
                startOver()
                return
            }
            // Act: a selection dragged from row 301 to 100 pt left of the preview, let go with a last move
            let dragged = letGoOutside(of: panel, movingAtTheRelease: true)
            let pinned = reach { panel.isPinned }
            // The page reports its selection 60 ms after it last changed
            let owns = reach { panel.selection.canCopy }
            giveBackThePointer(panel)
            startOver()
            // Assert
            expect.equal(dragged, true, "the preview's page gave a place for row 301")
            expect.equal(pinned, true, "the preview is pinned within 3 s of the release")
            expect.equal(owns, true, "Command-C copies the selection within 3 s of the release, the pointer outside")
        }
    }

    func endsWebKitsAutoscrollWithALostRelease() {
        // Value: protects=a selection drag whose release never reached the preview, with the pointer held below it,
        //   stops scrolling the code 0.3 s after the button is up on every Mac: WebKit's own autoscroll runs there
        //   too, and it ends only with a release, which the HUD hands the web view with the page's end;
        //   fails_when=the HUD ends the page's drag alone, so WebKit's autoscroll, which never got a release, scrolls
        //   on until the next mouse event; or that end pins the preview;
        //   why_new=W34 holds the pointer inside the view, where WebKit's autoscroll runs only over the scroll bars'
        //   strips when scroll bars show always (a Mac with a mouse only, or the setting);
        //   seam=CodePreviews.buttons and NSEvent.pressedMouseButtons, held by the check (Selecting.swift): the button
        //   is let go there and no release is handed to the web view by the case; the release the HUD hands it is
        //   the product's own;
        //   no_claim=how a real release gets lost; the 0.3 s are steps of the check's clock, the scroll is read on the
        //   real one
        report.test("W39", "a drag held 40 pt below the preview whose release never reaches it ends 0.3 s after the button is up: the code stops scrolling, WebKit's own autoscroll too, and the preview is not pinned") { expect in
            // Arrange: the preview of Board.tsx#L289-L307; a selection dragged from row 290 to 40 pt below the
            // preview's lower edge and held there, where the page and WebKit's own autoscroll both scroll it down
            startOver()
            guard let panel = hover(Fixture.board), let start = place(row: 290, x: 200, in: panel) else {
                expect.isTrue(false, found: "no preview of Board.tsx#L289-L307, or its page gave no place for row 290", expected: "the preview with row 290 in view")
                startOver()
                return
            }
            let below = NSPoint(x: start.x, y: -40)
            let opened = scrollTop(of: panel).top
            leave(to: panel.panel.convertPoint(toScreen: start))
            drag(from: start, to: below, in: panel)
            leave(to: panel.panel.convertPoint(toScreen: below))
            let scrolling = reach { self.scrollTop(of: panel).top > opened + 100 }
            // Read both ends (anchor and focus) and text of the selection to verify endLostDrag keeps them intact
            let selectionQuery = """
            (() => {
              const sel = getSelection();
              const rowOf = n => {
                const el = n && (n.nodeType === 1 ? n : n.parentElement);
                return el && el.closest ? (el.closest('.row')?.dataset.line || '') : '';
              };
              return [rowOf(sel.anchorNode), sel.anchorOffset, rowOf(sel.focusNode), sel.focusOffset, String(sel)].join('|');
            })()
            """
            // Act: the button goes up and no release reaches the preview; 0.3 s on the previews' clock
            holdButton(false)
            letTicksRun()
            let scrollBeforeEnd = scrollTop(of: panel).top
            let selBeforeEnd = text(panel, selectionQuery)
            advance(0.3)
            let dragging = panel.isDragging
            // The page and WebKit take the end in their own process; then two readings 0.3 s apart on the real clock
            spin(0.1)
            let first = scrollTop(of: panel)
            let selAfterEnd = text(panel, selectionQuery)
            spin(0.3)
            let second = scrollTop(of: panel)
            let selLater = text(panel, selectionQuery)
            let pinned = panel.isPinned
            startOver()
            let beforeParts = selBeforeEnd.split(separator: "|", maxSplits: 4, omittingEmptySubsequences: false).map(String.init)
            let afterParts = selAfterEnd.split(separator: "|", maxSplits: 4, omittingEmptySubsequences: false).map(String.init)
            // Assert
            expect.equal(scrolling, true, "the code scrolled down 100 px or more while the button was held")
            expect.equal(dragging, false, "the panel's drag 0.3 s after the button went up")
            expect.isTrue(first.top < first.most, found: "scrollTop \(first.top) of \(first.most)", expected: "short of the end: the drag ended while there was more to scroll")
            expect.equal(second.top, first.top, "scrollTop 0.3 s after the first reading")
            expect.equal(pinned, false, "the preview is pinned")
            expect.equal(beforeParts.first, "290", "selection anchor stays on row 290 before endLostDrag")
            expect.equal(Array(afterParts.prefix(2)), Array(beforeParts.prefix(2)), "selection anchor (row and offset) stays identical across endLostDrag")
            expect.isTrue((Int(afterParts.count > 2 ? afterParts[2] : "") ?? 0) >= (Int(beforeParts.count > 2 ? beforeParts[2] : "") ?? 1)
                          && !(afterParts.last ?? "").isEmpty,
                          found: "selection after endLostDrag \(selAfterEnd)",
                          expected: "non-empty selection with focus at or past its pre-end row")
            if first.top == scrollBeforeEnd {
                expect.equal(selAfterEnd, selBeforeEnd, "both ends and text of selection unchanged across endLostDrag")
            }
            expect.equal(selLater, selAfterEnd, "both ends (anchor, focus) and text of selection stay identical 0.3 s after endLostDrag")
        }
    }

    /// Post the notification NSWorkspace posts when an application comes to the front, and let the main
    /// queue take it.
    private func postActivation(of app: NSRunningApplication) {
        NSWorkspace.shared.notificationCenter.post(name: NSWorkspace.didActivateApplicationNotification, object: NSWorkspace.shared,
                                                   userInfo: [NSWorkspace.applicationUserInfoKey: app])
        spin(0.05)
    }

    /// Let the button go at a place of a preview's window and hand the web view the release, without
    /// letting the HUD take the page's answer: the case may change the held pointer before it does.
    private func releaseUnheard(at place: NSPoint, in panel: CodePreviewPanel) {
        holdButton(false)
        guard let web = views(WKWebView.self, in: panel.panel.contentView).first,
              let event = NSEvent.mouseEvent(with: .leftMouseUp, location: place, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                                             windowNumber: panel.panel.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 0) else { return }
        web.mouseUp(with: event)
    }

    func decidesFromWhereTheButtonWasLetGo() {
        // Value: protects=issue 12, decision from the review of the pull request: whether a release keeps the
        //   selection is decided from where the button was let go, which the page's message says, not from where the
        //   pointer is when the HUD handles that message; and the selection takes Command-C with the text the release
        //   left, without waiting 60 ms for the page's own report of it;
        //   fails_when=a release outside, with the pointer back on the panel when the message is handled, does not pin
        //   the preview; a release inside, with the pointer outside by then, pins it; or Command-C right after a
        //   release outside goes to the app in front until the selection report comes;
        //   why_new=W24, W33 and W35 hand the HUD the message with the pointer still where the button was let go,
        //   and the selection report already in;
        //   seam=as W33; the held pointer is moved between the release handed to the web view and the HUD's turn
        //   (movePointerAtOnce); the selection is emptied before the release (PageSelection.update), as when the
        //   page's report has not come;
        //   no_claim=the real window server's timing between a release and its message
        report.test("W41", "a release decides from where the button was let go: outside with the pointer back on the panel it pins, inside with the pointer outside it does not, and Command-C copies at once") { expect in
            // Arrange: the preview of Board.tsx#L289-L307; a selection dragged from row 301 to 100 pt left of it
            startOver()
            guard let first = hover(Fixture.board), let start = place(row: 301, x: -60, in: first) else {
                expect.isTrue(false, found: "no preview of Board.tsx#L289-L307, or its page gave no place for row 301", expected: "the preview with row 301 in view")
                startOver()
                return
            }
            let outside = NSPoint(x: -100, y: start.y)
            leave(to: first.panel.convertPoint(toScreen: start))
            drag(from: start, to: outside, in: first)
            leave(to: first.panel.convertPoint(toScreen: outside))
            // Act: let go there, and the held pointer onto the panel before the HUD takes the page's answer
            releaseUnheard(at: outside, in: first)
            movePointerAtOnce(to: NSPoint(x: first.panel.frame.midX, y: first.panel.frame.midY))
            let pinnedOutside = reach { first.isPinned }
            // Arrange: again, a selection dragged from row 301 to row 298 inside the preview
            startOver()
            guard let second = hover(Fixture.board), let from = place(row: 301, x: -60, in: second), let inside = place(row: 298, x: 200, in: second) else {
                expect.isTrue(false, found: "no second preview of Board.tsx#L289-L307, or no place for rows 301 and 298", expected: "the preview")
                startOver()
                return
            }
            leave(to: second.panel.convertPoint(toScreen: from))
            drag(from: from, to: inside, in: second)
            leave(to: second.panel.convertPoint(toScreen: inside))
            // Act: let go there, and the held pointer 100 pt left of the panel before the HUD takes the answer
            releaseUnheard(at: inside, in: second)
            movePointerAtOnce(to: second.panel.convertPoint(toScreen: NSPoint(x: -100, y: inside.y)))
            letTicksRun()
            spin(0.3)
            let pinnedInside = second.isPinned
            // Arrange: again outside, the selection's report not come yet (it is emptied), Command-C read on the held pointer
            startOver()
            guard let third = hover(Fixture.board), let begin = place(row: 301, x: -60, in: third) else {
                expect.isTrue(false, found: "no third preview of Board.tsx#L289-L307", expected: "the preview")
                startOver()
                return
            }
            third.selection.pointer = { [unowned self] in self.point }
            let away = NSPoint(x: -100, y: begin.y)
            leave(to: third.panel.convertPoint(toScreen: begin))
            drag(from: begin, to: away, in: third)
            leave(to: third.panel.convertPoint(toScreen: away))
            // Let the page's scroll and its selection report settle, then empty the selection as before a report
            reach(within: 3) { self.scrollLeft(of: third) == "0" }
            spin(0.2)
            third.selection.update(text: "")
            // Act: let go there; Command-C as soon as the HUD has taken the release
            releaseUnheard(at: away, in: third)
            let pinnedThird = reach { third.isPinned }
            let copiesAtOnce = third.selection.canCopy
            giveBackThePointer(third)
            startOver()
            // Assert
            expect.equal(pinnedOutside, true, "pinned after a release outside, the pointer back on the panel when the message was handled")
            expect.equal(pinnedInside, false, "pinned after a release inside, the pointer outside when the message was handled")
            expect.equal([pinnedThird, copiesAtOnce], [true, true], "pinned after a release outside, and Command-C copies the selection as soon as the release was handled")
        }
    }

    func refusesCommandCWhenAnotherAppCameBetween() {
        // Value: protects=issue 12, decision from the review of the pull request: another app that comes to the front
        //   while a selection is dragged out of a preview, before the page's release message reaches the HUD, keeps
        //   Command-C: the release still pins the preview (the selection stays to be read) but its selection does
        //   not take the key with the pointer outside;
        //   fails_when=the activation finds no release to end and is lost, and the release then gives the preview's
        //   selection Command-C in the other app for up to 10 s;
        //   why_new=W36 brings another app to the front after the release;
        //   seam=as W33; the HUD's watcher of apps that come to the front is off in the check, and the case calls
        //   its handler, HUD.anotherAppActivated, while the button is held;
        //   no_claim=a click elsewhere in that time, which the HUD weighs the same way (hud-unit U106)
        report.test("W42", "another app coming to the front during a selection drag out of the preview: the release outside still pins the preview, and Command-C is not taken with the pointer outside") { expect in
            // Arrange: the preview of Board.tsx#L289-L307; a selection dragged from row 301 to 100 pt left of it, held
            startOver()
            guard let panel = hover(Fixture.board), let start = place(row: 301, x: -60, in: panel) else {
                expect.isTrue(false, found: "no preview of Board.tsx#L289-L307, or its page gave no place for row 301", expected: "the preview with row 301 in view")
                startOver()
                return
            }
            panel.selection.pointer = { [unowned self] in self.point }
            let outside = NSPoint(x: -100, y: start.y)
            leave(to: panel.panel.convertPoint(toScreen: start))
            drag(from: start, to: outside, in: panel)
            leave(to: panel.panel.convertPoint(toScreen: outside))
            // Act: another app comes to the front, the button still held; then the release there
            hud.anotherAppActivated()
            release(at: outside, in: panel)
            let pinned = reach { panel.isPinned }
            // The page's own report of the selection comes 60 ms after its last change: read after it
            spin(0.3)
            let afterTheRelease = copyState(of: panel)
            giveBackThePointer(panel)
            startOver()
            // Assert
            expect.equal(pinned, true, "the preview is pinned within 3 s of the release")
            expect.equal(afterTheRelease, [false, false], "Command-C copies the selection, and the HUD takes the key, the pointer outside")
        }
    }

    func selectsInTheFirstRowWithoutScrolling() {
        // Value: protects=issue 12, decision from the pre-landing review: a selection dragged to the right inside the
        //   first visible row of a preview, and held there, scrolls nothing and stays in that row, as on main; taken
        //   above the code, the drag scrolls up;
        //   fails_when=the top edge pulls while the drag never left its band (the first row lies wholly inside it), so
        //   the code scrolls up under a selection of one row (286 to 207 in about 1.4 s with the real pointer); or a
        //   drag begun there can no longer scroll up past the edge;
        //   why_new=W23 and W24 press in the middle of the code, out of every band;
        //   seam=CodePreviews.buttons and NSEvent.pressedMouseButtons, held by the check (Selecting.swift); the 1 s is
        //   held on the check's clock (the preview's hold) and on the real one (the page's frames);
        //   no_claim=the real pointer; what WebKit's own autoscroll adds above the view
        report.test("W38", "a selection dragged 100 px to the right inside the first visible row of Board.tsx#L289-L307 and held 1 s scrolls nothing and stays in that row; taken above the code, it scrolls up") { expect in
            // Arrange: the preview of Board.tsx#L289-L307, which opens with row 286 first; the pointer on that row
            startOver()
            guard let panel = hover(Fixture.board), let start = place(row: 286, x: 100, in: panel), let end = place(row: 286, x: 200, in: panel),
                  let web = views(WKWebView.self, in: panel.panel.contentView).first else {
                expect.isTrue(false, found: "no preview of Board.tsx#L289-L307, or its page gave no place for row 286", expected: "the preview with row 286 in view")
                startOver()
                return
            }
            let firstRows = rowsInView(panel)
            let opened = scrollTop(of: panel).top
            leave(to: panel.panel.convertPoint(toScreen: start))
            // Act: a press on row 286 and a drag 100 px to the right in it, then held 1 s on both clocks
            drag(from: start, to: end, in: panel)
            leave(to: panel.panel.convertPoint(toScreen: end))
            let heldFrom = ProcessInfo.processInfo.systemUptime
            for _ in 0..<10 { advance(0.1) }
            spin(max(0, heldFrom + 1 - ProcessInfo.processInfo.systemUptime))
            let afterTheHold = scrollTop(of: panel).top
            let selected = text(panel, "String(getSelection())")
            // Act: the pointer onto the header, 10 pt above the code's view, the button still held
            let above = NSPoint(x: end.x, y: web.convert(web.bounds, to: nil).maxY + 10)
            send(.leftMouseDragged, at: above, to: panel)
            leave(to: panel.panel.convertPoint(toScreen: above))
            let scrolledUp = reach(within: 2) { self.scrollTop(of: panel).top < afterTheHold - 20 }
            release(at: above, in: panel)
            startOver()
            // Assert
            expect.isTrue(firstRows.hasPrefix("286-"), found: "rows \(firstRows) in view", expected: "row 286 first")
            expect.equal(afterTheHold, opened, "scrollTop after 1 s held 100 px right in the first row")
            expect.isTrue(!selected.isEmpty && !selected.contains("\n"), found: "the selection \(selected.debugDescription)",
                          expected: "some text of row 286 and no line break: one row")
            expect.equal(scrolledUp, true, "the code scrolled up 20 px or more within 2 s of the pointer going above it")
        }
    }

    func selectsInTheSecondRowThatWobbles() {
        // Value: protects=issue 12, decision 4 from the pre-landing review: a selection dragged to the right along the
        //   second visible row, whose moves wobble 3 px up and down across the top band's inner line (28 px under the
        //   code's top, 8 px into that row), and held 1 s, scrolls nothing and stays in that row;
        //   fails_when=the top edge is armed at the band's own line, so the wobble arms it and the code scrolls up
        //   about eight rows a second while the pointer is above the line;
        //   why_new=W38 holds the first visible row, which lies wholly inside the band, and does not wobble;
        //   seam=CodePreviews.buttons and NSEvent.pressedMouseButtons, held by the check (Selecting.swift); the 1 s is
        //   held on the check's clock (the preview's hold) and on the real one (the page's frames);
        //   no_claim=the real pointer
        report.test("W40", "a selection dragged 100 px to the right along the second visible row of Board.tsx#L289-L307, each move 3 px up or down across the band's inner line, and held 1 s scrolls nothing and stays in that row") { expect in
            // Arrange: the preview of Board.tsx#L289-L307, which opens with row 286 first; the pointer on row 287
            startOver()
            guard let panel = hover(Fixture.board), let start = place(row: 287, x: 100, in: panel) else {
                expect.isTrue(false, found: "no preview of Board.tsx#L289-L307, or its page gave no place for row 287", expected: "the preview with row 287 in view")
                startOver()
                return
            }
            let firstRows = rowsInView(panel)
            let opened = scrollTop(of: panel).top
            leave(to: panel.panel.convertPoint(toScreen: start))
            // Act: a press in the middle of row 287 (36 px under the code's top), ten moves of 10 pt to the right, at
            // 39 and 33 px under the top by turns (the window counts upward); the last at 33, above the band's line
            holdButton(true)
            send(.leftMouseDown, at: start, to: panel)
            var last = start
            for n in 1...10 {
                last = NSPoint(x: start.x + CGFloat(10 * n), y: start.y + (n % 2 == 1 ? -3 : 3))
                send(.leftMouseDragged, at: last, to: panel)
            }
            leave(to: panel.panel.convertPoint(toScreen: last))
            let heldFrom = ProcessInfo.processInfo.systemUptime
            for _ in 0..<10 { advance(0.1) }
            spin(max(0, heldFrom + 1 - ProcessInfo.processInfo.systemUptime))
            let afterTheHold = scrollTop(of: panel).top
            let selected = text(panel, "String(getSelection())")
            release(at: last, in: panel)
            startOver()
            // Assert
            expect.isTrue(firstRows.hasPrefix("286-"), found: "rows \(firstRows) in view", expected: "row 286 first, row 287 second")
            expect.equal(afterTheHold, opened, "scrollTop after 1 s held along the second row")
            expect.isTrue(!selected.isEmpty && !selected.contains("\n"), found: "the selection \(selected.debugDescription)",
                          expected: "some text of row 287 and no line break: one row")
        }
    }

    func endsADragWhoseReleaseIsLost() {
        // Value: protects=a selection drag whose release never reached the page (the button let go over another app,
        //   with no move over the preview after it) stops scrolling the code 0.3 s after the button is up, and pins
        //   nothing; with scroll bars shown always (a Mac with a mouse only, or the setting), WebKit's own
        //   autoscroll, which runs over the horizontal scroll bar's strip where the case holds the pointer, ends too;
        //   fails_when=the page scrolls on toward the edge with no button held, the panel keeps the drag, it ends
        //   before 0.3 s, or such an end pins the preview;
        //   why_new=W23 to W25 hand the page their release;
        //   seam=CodePreviews.buttons and NSEvent.pressedMouseButtons, held by the check (Selecting.swift): the button
        //   is let go there, and no release is handed to the web view;
        //   no_claim=how a real release gets lost; WebKit's own autoscroll outside the view (W39); with scroll bars
        //   that show only while scrolling, only the page scrolls where the case holds the pointer, so this case then
        //   says nothing of WebKit's; the 0.3 s are steps of the check's clock, the scroll is read on the real one
        report.test("W34", "a drag whose release never reaches the page ends 0.3 s after the button is up: the code stops scrolling and the preview is not pinned") { expect in
            // Arrange: the preview of Board.tsx#L289-L307; a selection dragged from row 290 to 10 px above the lower
            // edge of the code and held there, so the page scrolls the code down
            startOver()
            guard let panel = hover(Fixture.board), let start = place(row: 290, x: 200, in: panel),
                  let web = views(WKWebView.self, in: panel.panel.contentView).first else {
                expect.isTrue(false, found: "no preview of Board.tsx#L289-L307, or its page gave no place for row 290", expected: "the preview with row 290 in view")
                startOver()
                return
            }
            // The code ends 6 CSS px above the view's lower edge: 10 px above that, in the window's own coordinates
            let inTheBand = NSPoint(x: start.x, y: web.convert(web.bounds, to: nil).minY + 16 * web.pageZoom)
            let opened = scrollTop(of: panel).top
            leave(to: panel.panel.convertPoint(toScreen: start))
            drag(from: start, to: inTheBand, in: panel)
            leave(to: panel.panel.convertPoint(toScreen: inTheBand))
            let scrolling = reach { self.scrollTop(of: panel).top > opened + 100 }
            // Act: the button goes up and no release reaches the page; 0.29 s, then 0.01 s more on the previews' clock
            holdButton(false)
            letTicksRun()
            advance(0.29)
            let draggingAt029 = panel.isDragging
            advance(0.01)
            let draggingAt030 = panel.isDragging
            // The page takes the end in its own process; then two readings 0.3 s apart on the real clock
            spin(0.1)
            let first = scrollTop(of: panel)
            spin(0.3)
            let second = scrollTop(of: panel)
            let pinned = panel.isPinned
            startOver()
            // Assert
            expect.equal(scrolling, true, "the code scrolled down 100 px or more while the button was held")
            expect.equal([draggingAt029, draggingAt030], [true, false], "the panel's drag 0.29 s and 0.3 s after the button went up")
            expect.isTrue(first.top < first.most, found: "scrollTop \(first.top) of \(first.most)", expected: "short of the end: the drag ended while there was more to scroll")
            expect.equal(second.top, first.top, "scrollTop 0.3 s after the first reading")
            expect.equal(pinned, false, "the preview is pinned")
        }
    }

    func copiesSelectionWithCommandC() {
        // Value: protects=PageSelection.copy() for a selection dragged out of a preview: writes the selected code
        //   (without row numbers) to the scratch pasteboard, leaves NSPasteboard.general untouched, and ends
        //   post-release Command-C ownership after copying;
        //   fails_when=PageSelection.copy() writes nothing, includes row numbers, touches NSPasteboard.general,
        //   or leaves post-release ownership active after the copy;
        //   why_new=W33 and W35 checked canCopy only, without invoking PageSelection.copy();
        //   seam=PageSelection.pasteboard (set to previews.pasteboard in CodePreviews);
        //   no_claim=macOS global hotkey dispatch for Command-C
        report.test("W47", "Command-C copies a preview's selected code without row numbers onto the scratch pasteboard and ends post-release ownership") { expect in
            // Arrange
            startOver()
            guard let panel = dragOutAndLetGo() else {
                expect.isTrue(false, found: "no preview of Board.tsx#L289-L307 pinned by the release", expected: "the preview, pinned")
                startOver()
                return
            }
            let ready = reach { panel.selection.canCopy }
            let expectedSelection = text(panel, "String(getSelection())")
            previews.pasteboard.clearContents()
            let generalCountBefore = NSPasteboard.general.changeCount
            // Act
            panel.selection.copy()
            let copied = clipboard
            let generalCountAfter = NSPasteboard.general.changeCount
            let afterCopy = copyState(of: panel)
            giveBackThePointer(panel)
            startOver()
            // Assert
            expect.equal(ready, true, "selection owns Command-C after release outside")
            expect.isTrue(!expectedSelection.isEmpty, found: "empty selection", expected: "non-empty selected code")
            expect.equal(copied, expectedSelection, "scratch pasteboard holds the selected code without row numbers")
            expect.equal(generalCountAfter, generalCountBefore, "NSPasteboard.general changeCount is untouched")
            expect.equal(afterCopy, [false, false], "post-release Command-C ownership ends once copied")
        }
    }
}
