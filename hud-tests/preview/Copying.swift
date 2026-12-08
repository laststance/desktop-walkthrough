// The W assertions of the copy button in a code preview's header (issue 13): what a press puts on the
// clipboard, what the button shows and says, when it has no button, and where it stands. The button
// is pressed the way the pin and the close button are (`press`, by its label). The previews write a
// pasteboard of the check's own in place of the clipboard (`CodePreviews.pasteboard`, set by `hold`),
// and the cases read that one: the user's clipboard is never written.
import AppKit

/// Rows 289 to 307 of the fixture's Board.tsx as scripts/hud-preview-check writes them, joined as a press copies them.
private let boardRows289To307 = [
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

/// Row 12 of the fixture's Card.tsx, as a press copies it.
private let cardRow12 = "export function card12(title: string) { return <li>{title}</li> }"

extension PreviewCheck {
    /// The system's clock in seconds: the copy button's 1.2 s are timed on it, not on the check's clock.
    var uptime: TimeInterval { ProcessInfo.processInfo.systemUptime }

    /// The text on the pasteboard the previews write to in place of the clipboard ({@link CodePreviews.pasteboard},
    /// the check's own), or "nothing" when it holds no text.
    var clipboard: String { previews.pasteboard.string(forType: .string) ?? "nothing" }

    /// The copy button's symbol, tooltip and accessibility label, as the reader sees and hears them.
    func looks(of button: IconButton) -> [String] {
        [button.shownSymbol, button.toolTip ?? "no tooltip", button.accessibilityLabel() ?? "no label"]
    }

    /// Where a view of a preview's header is, in the panel window's own coordinates, after layout.
    func frame(of view: NSView?, in panel: CodePreviewPanel) -> NSRect {
        panel.panel.contentView?.layoutSubtreeIfNeeded()
        return view.map { $0.convert($0.bounds, to: nil) } ?? .zero
    }

    /// Run the cases of the copy button.
    func copiesWithItsButton() {
        copiesTheLinkedRows()
        hasNoButtonWithNothingToCopy()
        saysWhenTheClipboardRefuses()
        fitsTheNarrowestHeader()
        copiesFromEachPinnedPreview()
        startsAfreshForAnotherLink()
        hasItsSymbols()
    }

    func copiesTheLinkedRows() {
        // Value: protects=issue 13, criteria 1, 6 and 11: the copy button of a link to rows 289 to 307 says what it
        //   copies, a press puts exactly those rows on the clipboard, and the button then shows a checkmark and its
        //   tooltip says コピーしました for 1.2 s, once to VoiceOver, while its accessibility label still names what a
        //   press copies; a second press 0.6 s later copies again and keeps the checkmark until 1.2 s after it;
        //   fails_when=the button copies other rows, row numbers or a last line break, shows no feedback, keeps it, ends
        //   it 1.2 s after the first of two presses, tells VoiceOver nothing or twice, its name for assistive tools
        //   becomes the result of the press, or it draws no image during or after the feedback (W32 checks only that
        //   the symbols' names exist);
        //   why_new=no case pressed a button of a preview that writes the clipboard;
        //   seam=HUD.speak, replaced for this case to hear what VoiceOver is told;
        //   no_claim=that VoiceOver speaks the line; the press is AppKit's performClick, not the pointer's click; the
        //   1.2 s are read on the real clock, between 1.1 s and 1.7 s: a timer fires late, never early, and 0.5 s late
        //   at most is allowed for a slow machine (the VM), while a feedback that ends 1.2 s after the first of two
        //   presses still fails
        report.test("W26", "the copy button of Board.tsx#L289-L307 puts rows 289 to 307 on the clipboard, then shows a checkmark and its tooltip says コピーしました for 1.2 s, its accessibility label unchanged; a second press 0.6 s later keeps them 1.2 s after it") { expect in
            // Arrange
            startOver()
            guard let panel = hover(Fixture.board) else {
                expect.isTrue(false, found: "no preview of Board.tsx#L289-L307", expected: "its preview")
                startOver()
                return
            }
            let button = panel.copyButton
            let before = looks(of: button)
            var said: [String] = []
            hud.speak = { said.append($0) }
            previews.pasteboard.clearContents()
            // Act: a press, then the 1.2 s
            let pressed = press("L289–307 をコピー", in: panel)
            let firstAt = uptime
            let copied = clipboard
            let during = looks(of: button)
            let imageDuring = button.image != nil
            reach(within: 3) { button.shownSymbol == "doc.on.doc" }
            let firstLasted = uptime - firstAt
            let after = looks(of: button)
            let imageAfter = button.image != nil
            // Act: two presses 0.6 s apart, and a look 1.3 s after the first of them
            press("L289–307 をコピー", in: panel)
            let pairAt = uptime
            // Put another string on the pasteboard so the second press proves it copies the rows back
            previews.pasteboard.clearContents()
            previews.pasteboard.setString("other text", forType: .string)
            spin(max(0, pairAt + 0.6 - uptime))
            let pressedAgain = press("コピーしました", in: panel)
            let againAt = uptime
            let copiedAgain = clipboard
            spin(max(0, pairAt + 1.3 - uptime))
            let pastTheFirst = button.shownSymbol
            reach(within: 3) { button.shownSymbol == "doc.on.doc" }
            let secondLasted = uptime - againAt
            hud.speak = { _ in }
            startOver()
            // Assert
            expect.equal(before, ["doc.on.doc", "L289–307 をコピー", "L289–307 をコピー"], "symbol, tooltip and accessibility label before a press")
            expect.equal([pressed, pressedAgain], [true, true], "the header has a button labelled L289–307 をコピー, and コピーしました right after a press")
            expect.equal(copied, boardRows289To307, "the clipboard after the press")
            expect.equal(copiedAgain, boardRows289To307, "the clipboard after the second press overwrote another string")
            expect.equal(during, ["checkmark", "コピーしました", "L289–307 をコピー"], "symbol, tooltip and accessibility label right after the press")
            expect.isTrue(firstLasted >= 1.1 && firstLasted <= 1.7, found: "they were back \(firstLasted) s after the press",
                          expected: "1.2 s: between 1.1 s and 1.7 s (a timer fires late, never early)")
            expect.equal(after, before, "symbol, tooltip and accessibility label once the feedback is over")
            expect.equal([imageDuring, imageAfter], [true, true], "the button draws an image during the feedback, and after it")
            expect.equal(pastTheFirst, "checkmark", "the symbol 1.3 s after the first of two presses 0.6 s apart")
            expect.isTrue(secondLasted >= 1.1 && secondLasted <= 1.7, found: "the symbol was back \(secondLasted) s after the second press",
                          expected: "1.2 s: between 1.1 s and 1.7 s (a timer fires late, never early)")
            expect.equal(said, ["コピーしました", "コピーしました", "コピーしました"], "what VoiceOver was told, one line per press")
        }
    }

    func hasNoButtonWithNothingToCopy() {
        // Value: protects=issue 13, criteria 3 and 4 with design decision 4: a link whose lines all lie past the end of
        //   its file, and a link whose code cannot be shown (a notice), have no copy button, on screen or for
        //   VoiceOver; the grip then reaches the pin, and the pin and the close button keep their places;
        //   fails_when=a button shows that would copy nothing or the rows in view, it stays in the accessibility tree
        //   while hidden, or it leaves a gap in the header;
        //   why_new=W18 reads the pin and the close button with code to copy only;
        //   seam=none;
        //   no_claim=that VoiceOver's own tree leaves the hidden button out (the button says it is no element)
        report.test("W27", "a link whose lines all lie past the end of its file, and a link with a notice, have no copy button on screen or for VoiceOver, and the grip reaches the pin") { expect in
            // Arrange: the preview of Board.tsx#L600-L620 (581 rows)
            startOver()
            let past = hover(Fixture.pastTheEnd)
            // Act
            let pastButton = past.map { [$0.copyButton.isHidden, $0.copyButton.isAccessibilityElement()] } ?? []
            let pastGap = past.map { gripToPinGap(in: $0) } ?? -1
            // Arrange: the preview of src/status/missing.ts, a notice
            startOver()
            let notice = hover(Fixture.status("missing"))
            // Act
            let noticeButton = notice.map { [$0.copyButton.isHidden, $0.copyButton.isAccessibilityElement()] } ?? []
            let noticeGap = notice.map { gripToPinGap(in: $0) } ?? -1
            let noticeHeader = notice.map { headerButtons(of: $0) } ?? []
            startOver()
            // Assert
            expect.equal([past != nil, notice != nil], [true, true], "a preview showed for each of the two links")
            expect.equal(pastButton, [true, false], "the copy button of the link past the end: is it hidden, is it an accessibility element")
            expect.equal(noticeButton, [true, false], "the copy button of the notice: is it hidden, is it an accessibility element")
            expect.equal([pastGap, noticeGap], [2, 2], "points between the grip and the pin, past the end and for the notice")
            expect.equal(noticeHeader, [[32, 3, 26, 26], [4, 3, 26, 26]], "pin, then close, for the notice: from the right edge, from the top edge, width, height")
        }
    }

    /// Points between the right end of a preview's grip and its pin.
    private func gripToPinGap(in panel: CodePreviewPanel) -> CGFloat {
        // The grip right of the lines is the one that ends furthest right
        let grip = views(DragHandle.self, in: panel.panel.contentView).max { frame(of: $0, in: panel).maxX < frame(of: $1, in: panel).maxX }
        let pin = views(IconButton.self, in: panel.panel.contentView).first { $0.toolTip == "コードをピン留め" }
        return frame(of: pin, in: panel).minX - frame(of: grip, in: panel).maxX
    }

    func saysWhenTheClipboardRefuses() {
        // Value: protects=issue 13, criterion 12 and design decision 2: when the clipboard refuses the write, the
        //   button shows a yellow warning triangle, no checkmark, and its tooltip says コピーできませんでした for 1.2 s,
        //   once to VoiceOver, while its accessibility label still names what a press copies;
        //   fails_when=a refused write shows the checkmark (the reader would paste something else), keeps the button's
        //   own symbol (nothing shows that the press failed), says nothing, or its name for assistive tools becomes the
        //   result of the press;
        //   why_new=W26 writes to a clipboard that takes the text;
        //   seam=CodePreviews.copyToClipboard, replaced for this case by one that fails; HUD.speak, to hear VoiceOver's line;
        //   no_claim=what makes a real clipboard refuse a write (none was seen); the 1.2 s are read on the real clock,
        //   between 1.1 s and 1.7 s: a timer fires late, never early, and 0.5 s late at most is allowed for a slow
        //   machine (the VM)
        report.test("W28", "when the clipboard refuses the write, the copy button shows a yellow exclamationmark.triangle for 1.2 s and keeps コピーできませんでした in its tooltip until the next press") { expect in
            // Arrange: the preview of Card.tsx#L12, and a clipboard that refuses every write
            startOver()
            guard let panel = hover(Fixture.card) else {
                expect.isTrue(false, found: "no preview of Card.tsx#L12", expected: "its preview")
                startOver()
                return
            }
            let button = panel.copyButton
            let wired = previews.copyToClipboard
            previews.copyToClipboard = { _ in false }
            var said: [String] = []
            hud.speak = { said.append($0) }
            // Act: refused copy keeps コピーできませんでした in the tooltip after the 1.2 s icon flash
            let pressed = press("L12 をコピー", in: panel)
            let pressedAt = uptime
            let during = looks(of: button)
            let yellow = button.contentTintColor == NSColor.systemYellow
            reach(within: 3) { button.shownSymbol == "doc.on.doc" }
            let lasted = uptime - pressedAt
            let after = looks(of: button)
            // Restore clipboard and press again: the retained failure tooltip clears on the next successful copy
            previews.copyToClipboard = wired
            let retried = press("コピーできませんでした", in: panel)
            reach(within: 3) { button.shownSymbol == "doc.on.doc" }
            let afterRetry = looks(of: button)
            hud.speak = { _ in }
            startOver()
            // Assert
            expect.equal(pressed, true, "the header has a button labelled L12 をコピー")
            expect.equal(during, ["exclamationmark.triangle", "コピーできませんでした", "L12 をコピー"], "symbol, tooltip and accessibility label right after the press")
            expect.equal(yellow, true, "the symbol is in the system's yellow right after the press")
            expect.isTrue(lasted >= 1.1 && lasted <= 1.7, found: "the symbol was back \(lasted) s after the press",
                          expected: "1.2 s: between 1.1 s and 1.7 s (a timer fires late, never early)")
            expect.equal(after, ["doc.on.doc", "コピーできませんでした", "L12 をコピー"], "symbol resets while failure tooltip remains until the next press")
            expect.equal(retried, true, "pressing the button with its retained failure tooltip works")
            expect.equal(afterRetry, ["doc.on.doc", "L12 をコピー", "L12 をコピー"], "symbol, tooltip and accessibility label after a successful retry")
            expect.equal(said, ["コピーできませんでした", "コピーしました"], "what VoiceOver was told")
        }
    }

    func fitsTheNarrowestHeader() {
        // Value: protects=issue 13, criterion 7: at the preview's narrowest, 360 pt, the path and the lines end before
        //   the copy button, the grip ends at it, and the copy, pin and close buttons are 26 pt squares 2 pt apart;
        //   fails_when=the path runs under the copy button, a button overlaps the next, or the copy button pushes the
        //   pin and the close button from their places;
        //   why_new=W18 reads the header at the width the preview opened with;
        //   seam=none: the panel is made 360 pt wide by place(_:), as the HUD places it;
        //   no_claim=how a cut path reads (the fixture's path fits at 360 pt; a longer one is cut in its middle)
        report.test("W29", "at 360 pt the path and the lines end before the copy button, and the copy, pin and close buttons stand 2 pt apart") { expect in
            // Arrange: the preview of Board.tsx#L289-L307, pinned so that only the check sizes it
            startOver()
            guard let panel = hover(Fixture.board) else {
                expect.isTrue(false, found: "no preview of Board.tsx#L289-L307", expected: "its preview")
                startOver()
                return
            }
            press("コードをピン留め", in: panel)
            let opened = panel.panel.frame
            // Act
            panel.place(NSRect(x: opened.minX, y: opened.minY, width: 360, height: opened.height))
            let width = panel.panel.frame.width
            let controls = views(CodeHeaderControl.self, in: panel.panel.contentView)
            let path = frame(of: controls.first { $0.text == "src/board/Board.tsx" }, in: panel)
            let lines = frame(of: controls.first { $0.text == "L289–307" }, in: panel)
            let grip = frame(of: views(DragHandle.self, in: panel.panel.contentView).max { $0.frame.maxX < $1.frame.maxX }, in: panel)
            let copy = frame(of: panel.copyButton, in: panel)
            let pin = frame(of: views(IconButton.self, in: panel.panel.contentView).first { $0.toolTip == "ピン留めを外す" }, in: panel)
            let close = frame(of: views(IconButton.self, in: panel.panel.contentView).first { $0.toolTip == "コードを閉じる" }, in: panel)
            picture(panel, "w29-narrowest")
            startOver()
            // Assert
            expect.equal(width, 360, "width of the preview")
            expect.isTrue(path.maxX <= lines.minX && lines.maxX <= copy.minX,
                          found: "the path ends at \(path.maxX), the lines run from \(lines.minX) to \(lines.maxX), the copy button starts at \(copy.minX)",
                          expected: "the path, then the lines, each ending before the copy button starts")
            expect.equal(copy.minX - grip.maxX, 2, "points between the grip and the copy button")
            expect.equal([360 - copy.maxX, copy.width, copy.height], [60, 26, 26], "the copy button: from the right edge, width, height")
            expect.equal([pin.minX - copy.maxX, close.minX - pin.maxX], [2, 2], "points between copy and pin, and between pin and close")
        }
    }

    func copiesFromEachPinnedPreview() {
        // Value: protects=issue 13, criterion 8: with two previews of different files pinned, the copy button of each
        //   copies its own file's rows;
        //   fails_when=a button copies what another preview shows (one text kept for all panels), or the last one shown;
        //   why_new=W26 has one preview;
        //   seam=none;
        //   no_claim=as W26 for the press
        report.test("W30", "with Board.tsx#L289-L307 and Card.tsx#L12 pinned, the copy button of each puts its own rows on the clipboard") { expect in
            // Arrange: the two previews, each pinned
            startOver()
            let board = hover(Fixture.board)
            if let board { press("コードをピン留め", in: board) }
            let card = hover(Fixture.card)
            if let card { press("コードをピン留め", in: card) }
            let bothPinned = board?.isPinned == true && card?.isPinned == true
            previews.pasteboard.clearContents()
            // Act: the copy button of Board.tsx, then that of Card.tsx
            let pressedBoard = board.map { press("L289–307 をコピー", in: $0) } ?? false
            let fromBoard = clipboard
            let pressedCard = card.map { press("L12 をコピー", in: $0) } ?? false
            let fromCard = clipboard
            startOver()
            // Assert
            expect.equal([board != nil, card != nil, board !== card, bothPinned], [true, true, true, true], "two previews showed and both are pinned")
            expect.equal([pressedBoard, pressedCard], [true, true], "each has its copy button")
            expect.equal(fromBoard, boardRows289To307, "the clipboard after a press in the preview of Board.tsx")
            expect.equal(fromCard, cardRow12, "the clipboard after a press in the preview of Card.tsx")
        }
    }

    func startsAfreshForAnotherLink() {
        // Value: protects=issue 13, criterion 13 and engineering decision 3: a press, then another link's code shown in
        //   the same preview within 1.2 s: the button of that code shows doc.on.doc and its own tooltip and label at
        //   once (during the press's feedback its accessibility label was still the first file's action);
        //   fails_when=the checkmark or コピーしました of the first file stays over the second file's button, or the
        //   label of the first file stays;
        //   why_new=W26 keeps one file in the preview;
        //   seam=none;
        //   no_claim=as W26 for the press; the second link is shown by the check's held pointer and clock
        report.test("W31", "a press, then another link shown in the same preview within 1.2 s: its copy button shows doc.on.doc and its own label at once") { expect in
            // Arrange: the preview of Board.tsx#L289-L307, its button just pressed
            startOver()
            guard let panel = hover(Fixture.board) else {
                expect.isTrue(false, found: "no preview of Board.tsx#L289-L307", expected: "its preview")
                startOver()
                return
            }
            press("L289–307 をコピー", in: panel)
            let pressedAt = uptime
            let during = looks(of: panel.copyButton)
            // Act: a rest of 0.3 s on Card.tsx#L12 puts its code in the same preview
            rest(on: Fixture.card)
            advance(0.3)
            let swapped = reach { Fixture.card.isThe(self.previews.unpinned?.link) } && previews.unpinned === panel
            let shownAfter = uptime - pressedAt
            let after = looks(of: panel.copyButton)
            startOver()
            // Assert
            expect.equal(during, ["checkmark", "コピーしました", "L289–307 をコピー"], "symbol, tooltip and accessibility label after the press")
            expect.equal(swapped, true, "Card.tsx#L12 in the same preview")
            expect.isTrue(shownAfter < 1.2, found: "Card.tsx#L12 showed \(shownAfter) s after the press", expected: "within 1.2 s, while the feedback would still show")
            expect.equal(after, ["doc.on.doc", "L12 をコピー", "L12 をコピー"], "symbol, tooltip and accessibility label once Card.tsx#L12 shows")
        }
    }

    func hasItsSymbols() {
        // Value: protects=issue 13, engineering decision 2: the three symbols of the copy button exist on this system;
        //   fails_when=a name is not an SF Symbol here: the button would draw nothing, with no error;
        //   why_new=W26 reads the name the button holds, not that it makes an image;
        //   seam=none;
        //   no_claim=how the symbols look
        report.test("W32", "the symbols of the copy button, doc.on.doc, checkmark and exclamationmark.triangle, exist on this system") { expect in
            // Arrange
            let names = ["doc.on.doc", "checkmark", "exclamationmark.triangle"]
            // Act
            let made = names.map { NSImage(systemSymbolName: $0, accessibilityDescription: nil) != nil }
            // Assert
            expect.equal(made, [true, true, true], "an image made for doc.on.doc, checkmark and exclamationmark.triangle")
        }
    }
}
