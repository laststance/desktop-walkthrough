// On-screen W assertions for debugger-style values (issue 16: W44 to W46).
// Drives page 3 (fixtures/code-preview/page-3.md) inside the real WKWebView of both the Explainer
// panel and the Code preview panel, verifying rendered .val chips, source note row height, sticky
// row numbers under sideways scroll, and selection exclusion of .val and hidden 値：.
import AppKit
import WebKit

extension PreviewCheck {
    /// Evaluate a JS expression in the explainer's web view and wait for a string answer (within 3 s).
    private func explainerText(_ script: String) -> String {
        guard let web = views(WKWebView.self, in: explainer.panel.contentView).first else { return "" }
        var value: Any?
        var answered = false
        web.evaluateJavaScript(script) { result, _ in
            value = result
            answered = true
        }
        reach { answered }
        if let number = value as? NSNumber { return number.stringValue }
        return value as? String ?? ""
    }

    /// Hand a mouse event directly to the explainer's web view at a point in the explainer panel's coordinates.
    private func sendToExplainer(_ type: NSEvent.EventType, at place: NSPoint) {
        guard let web = views(WKWebView.self, in: explainer.panel.contentView).first,
              let event = NSEvent.mouseEvent(with: type, location: place, modifierFlags: [],
                                             timestamp: ProcessInfo.processInfo.systemUptime,
                                             windowNumber: explainer.panel.windowNumber, context: nil,
                                             eventNumber: 0, clickCount: 1,
                                             pressure: type == .leftMouseUp ? 0 : 1) else { return }
        switch type {
        case .leftMouseDown: web.mouseDown(with: event)
        case .leftMouseDragged: web.mouseDragged(with: event)
        case .leftMouseUp: web.mouseUp(with: event)
        default: break
        }
        spin(0.03)
    }

    /// W44: Resting on a code link with `@` values opens a preview showing the values beside rows
    /// 112 and 113, `値：テストの値` in `#note.val-note`, and +1 row (20 pt) taller height.
    func showsValuesOnCodePreview() {
        // Value: protects=issue 16, criteria 6 and 15: resting on checkout.ts#L110-L115 on page 3 opens a Code preview with .val chips beside rows 112 and 113, #note.val-note reading 値：テストの値, and height 304 pt (+20 pt over 12 rows without values);
        //   fails_when=values fail to travel from page.html through Explainer/CodePreview to code.html, the note row is missing or yellow, or panel height omits the note row;
        //   no_claim=real pointer dwell (pointer and clock are held by the check)
        report.test("W44", "a code link with @ values shows .val chips on rows 112 and 113, 値：テストの値 in the note row, and one extra row of height") { expect in
            // Arrange: switch explainer to page 3
            startOver()
            let paged = showPage(3)
            // Act: hover the checkout link
            let panel = paged ? hover(Fixture.checkout) : nil
            let noteText = panel.map { text($0, "document.getElementById('note')?.textContent || ''") } ?? ""
            let noteIsVal = panel.map { text($0, "String(document.getElementById('note')?.classList.contains('val-note') === true)") } ?? ""
            let val112 = panel.map { text($0, "document.querySelector('.row[data-line=\"112\"] .val')?.textContent || ''") } ?? ""
            let val113 = panel.map { text($0, "document.querySelector('.row[data-line=\"113\"] .val')?.textContent || ''") } ?? ""
            let height = panel?.panel.frame.height ?? 0
            if let panel { picture(panel, "w44-preview-values") }
            startOver()
            // Assert: open is 107...118 (12 rows) + 1 note row = 13 rows -> 32 + (13 * 20 + 12) = 304 pt
            expect.equal(paged, true, "explainer switched to page 3")
            expect.equal(panel != nil, true, "preview opened for checkout.ts#L110-L115")
            expect.equal(noteText, "値：テストの値", "note row text")
            expect.equal(noteIsVal, "true", "note row has val-note class")
            expect.equal(val112, "値：cart.items.length = 3", "row 112 value text (including hidden 値：)")
            expect.equal(val113, "値：limit = 50", "row 113 value text (including hidden 値：)")
            expect.equal(height, 304, "preview height for 12 code rows + 1 values note row at 100%")
        }
    }

    /// W45: Dragging a selection across rows 112 and 113 in the Code preview reports only the code
    /// (no value text, no `値：`), and `.num` remains sticky at left while scrolled sideways.
    func excludesValuesFromCodePreviewSelection() {
        // Value: protects=issue 16, criteria 7 and 17: dragging a selection across rows 112 and 113 in WKWebView reports code without .val text or hidden 値：, and row numbers stick to left when scrolled sideways;
        //   fails_when=WebKit includes user-select:none .val or .val-sr text in window.getSelection(), or .val breaks sticky .num layout;
        //   no_claim=real window-server drag events (mouse events are dispatched to the preview's WKWebView in process)
        report.test("W45", "a drag over rows 112 and 113 in the Code preview selects code without values or 値：, and number cells stay sticky when scrolled sideways") { expect in
            // Arrange
            startOver()
            let paged = showPage(3)
            guard paged, let panel = hover(Fixture.checkout),
                  let start = place(row: 112, x: 52, in: panel),
                  let end = place(row: 113, x: -20, in: panel) else {
                expect.isTrue(false, found: "could not open checkout preview or locate rows 112 and 113", expected: "checkout preview with rows 112 and 113 visible")
                startOver()
                return
            }
            // Act 1: drag selection across rows 112 and 113 (covering both code and .val chips)
            leave(to: panel.panel.convertPoint(toScreen: start))
            drag(from: start, to: end, in: panel)
            let selected = text(panel, "String(getSelection())")
            release(at: end, in: panel)
            // Act 2: scroll sideways and verify .num stays pinned at left edge (0 px)
            let scrollAndNumLeft = text(panel, "(() => { const s = document.scrollingElement; s.scrollLeft = 200; const n = document.querySelector('.row[data-line=\"112\"] .num'); return s.scrollLeft + ',' + (n ? Math.round(n.getBoundingClientRect().left) : -1); })()")
            startOver()
            // Assert
            expect.isTrue(selected.contains("if (cart.items.length > limit)"), found: "selection: \(selected)", expected: "row 112 code selected")
            expect.isTrue(selected.contains("const remaining = limit - cart.items.length;"), found: "selection: \(selected)", expected: "row 113 code selected")
            expect.isTrue(!selected.contains("cart.items.length = 3") && !selected.contains("limit = 50") && !selected.contains("値："),
                          found: "selection leaked values: \(selected)", expected: "selection contains no value chip text and no 値：")
            let parts = scrollAndNumLeft.split(separator: ",").compactMap { Double($0) }
            expect.isTrue(parts.count == 2 && parts[0] > 0 && parts[1] == 0,
                          found: "scrollLeft,numLeft=\(scrollAndNumLeft)", expected: "scrollLeft > 0 and sticky .num left == 0")
        }
    }

    /// W46: On page 3 of the Explainer, the `applyCoupon` code block renders 3 `.val` chips and
    /// `値：実行時の値`, and dragging a selection over rows 1–4 reports only code (no values or `値：`).
    func excludesValuesFromExplainerSelection() {
        // Value: protects=issue 16, criteria 1, 2, 14 and 17: on the Explainer page, applyCoupon shows 3 .val chips and 値：実行時の値, and dragging a selection over rows 1 to 4 reports code and no value text or 値：;
        //   fails_when=values or hidden 値： leak into Explainer selection, or chips/source line fail to render in real WKWebView;
        //   no_claim=real window-server drag events (mouse events are dispatched to the explainer's WKWebView in process)
        report.test("W46", "a drag over rows 1 to 4 of a code block with values in the Explainer selects code without values or 値：") { expect in
            // Arrange: page 3 on screen and rendered
            startOver()
            defer {
                _ = showPage(1)
                startOver()
            }
            let paged = showPage(3)
            let rendered = paged && reach(within: 5) { self.explainerText("String(document.querySelectorAll('pre.has-values .val').length)") == "3" }
            guard rendered, let web = views(WKWebView.self, in: explainer.panel.contentView).first else {
                expect.isTrue(false, found: "could not show page 3 in explainer (paged=\(paged))", expected: "page 3 rendered with 3 .val chips")
                return
            }
            let chipCount = explainerText("String(document.querySelectorAll('pre.has-values .val').length)")
            let sourceText = explainerText("document.querySelector('pre.has-values .val-source')?.textContent || ''")
            // Locate top-left and bottom-right of rows 1-4 inside the visible <pre> box, convert to explainer window points
            let coords = explainerText("(() => { const c = document.querySelector('pre.has-values code'); if (!c || !c.parentElement) return ''; c.scrollIntoView({ block: 'center', behavior: 'instant' }); const r = c.getBoundingClientRect(); const p = c.parentElement.getBoundingClientRect(); const x1 = Math.max(r.left - 2, p.left + 2); const x2 = Math.min(r.right - 4, p.right - 8); return [x1, r.top + 8, x2, r.bottom - 18].join(','); })()")
            let nums = coords.split(separator: ",").compactMap { Double($0) }
            var selected = ""
            if nums.count == 4 {
                let webBox = web.convert(web.bounds, to: nil)
                let startPt = NSPoint(x: webBox.minX + CGFloat(nums[0]) * web.pageZoom, y: webBox.maxY - CGFloat(nums[1]) * web.pageZoom)
                let endPt = NSPoint(x: webBox.minX + CGFloat(nums[2]) * web.pageZoom, y: webBox.maxY - CGFloat(nums[3]) * web.pageZoom)
                holdButton(true)
                sendToExplainer(.leftMouseDown, at: startPt)
                for step in 1...5 {
                    let t = CGFloat(step) / 5
                    sendToExplainer(.leftMouseDragged, at: NSPoint(x: startPt.x + (endPt.x - startPt.x) * t, y: startPt.y + (endPt.y - startPt.y) * t))
                }
                selected = explainerText("String(getSelection())")
                holdButton(false)
                sendToExplainer(.leftMouseUp, at: endPt)
            }
            if wantsCaptures {
                let path = "\(scratch)/w46-explainer-values.png"
                let proc = Process()
                proc.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
                proc.arguments = ["-x", "-o", "-l", String(explainer.panel.windowNumber), path]
                try? proc.run()
                proc.waitUntilExit()
            }
            // Assert
            expect.equal(chipCount, "3", "number of .val chips in applyCoupon block")
            expect.equal(sourceText, "値：実行時の値", "source line under applyCoupon block")
            expect.isTrue(selected.contains("export function applyCoupon")
                          && selected.contains("const coupon = coupons.find")
                          && selected.contains("total: cart.total - coupon.amount"),
                          found: "selection: \(selected)", expected: "rows 1–4 of applyCoupon selected")
            expect.isTrue(!selected.contains("SPRING10") && !selected.contains("4860") && !selected.contains("値："),
                          found: "selection leaked values: \(selected)", expected: "selection contains no value chip text and no 値：")
        }
    }
}
