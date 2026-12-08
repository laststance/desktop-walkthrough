// W43 of the preview check: with the Status bar in Default Layout (issue 14) a code preview keeps its
// header out from under the bar. Compiled with every hud/*.swift but hud/main.swift.
import AppKit

extension PreviewCheck {
    /// W43: a preview of a link at the top of the Explainer, and a pinned one dragged upward, under a bar in Default Layout.
    func keepsClearOfTheBar() {
        // Value: protects=issue 14, criterion 13: with the bar in Default Layout a preview of a link at the top of the
        //   Explainer has its upper edge at or under the bar's lower edge, so its header (path, copy, pin, close) can
        //   be read and pressed, and a pinned preview dragged upward comes to rest there too;
        //   fails_when=CodePreviews places or keeps a preview in the screen's visible frame, whose top is the menu
        //   bar's lower edge: the header lies under the bar;
        //   why_new=previews were placed in the visible frame, which the bar did not cut;
        //   seam=the layout is chosen through the setting's action, as the Layout row chooses it; the drag is the
        //   window's origin set, which reaches the same delegate call as a drag (as in W15), with no button held;
        //   no_claim=a drag the pointer still holds (the preview follows it over the bar and drops under it when it is
        //   let go: only the real pointer shows that); a display with a 38 pt menu bar (the VM's is 24)
        report.test("W43", "under a Status bar in Default Layout a preview of a link at the top of the Explainer lies under the bar, and a pinned one dragged up comes to rest there") { expect in
            // Arrange: the layout chosen, page 2 at its top
            startOver()
            let barBefore = hud.panel.frame
            settings.set("layout.name", 0)
            settings.perform("layout.name")
            let inLayout = reach { self.hud.isInDefaultLayout && !self.hud.isMovingSurfaces }
            let bar = hud.panel.frame
            let paged = showPage(2)
            // Act: the pointer rests on the link at the top of the page
            let panel = hover(Fixture.top, scroll: "document.querySelector('h1').scrollIntoView({ block: 'start', behavior: 'instant' })")
            let shown = panel?.panel.frame ?? .zero
            // Assert
            expect.equal([inLayout, paged], [true, true], "the bar in Default Layout, page 2 shown")
            expect.near(Double(explainer.panel.frame.maxY), Double(bar.minY), within: 0.5, "the Explainer's upper edge against the bar's lower edge")
            expect.isTrue(panel != nil, found: "no preview of the link at the top of page 2", expected: "its preview")
            expect.isTrue(shown.maxY <= bar.minY + 0.5, found: "the preview's upper edge at \(shown.maxY), the bar's lower edge at \(bar.minY)",
                          expected: "at or under the bar's lower edge")
            // Act: pinned, then moved so that its upper edge is 100 pt over the bar's lower edge, as a drag moves it
            if let panel { press("コードをピン留め", in: panel) }
            panel?.panel.setFrameOrigin(NSPoint(x: shown.minX, y: bar.minY + 100 - shown.height))
            let rested = reach { (panel?.panel.frame.maxY ?? .infinity) <= bar.minY + 0.5 }
            let after = panel?.panel.frame ?? .zero
            // Assert
            expect.equal(panel?.isPinned, true, "the preview is pinned")
            expect.isTrue(rested, found: "the pinned preview's upper edge at \(after.maxY) after the drag, the bar's lower edge at \(bar.minY)",
                          expected: "at or under the bar's lower edge")
            expect.near(Double(after.maxY), Double(bar.minY), within: 0.5, "the pinned preview's upper edge against the bar's lower edge (it stops there)")
            expect.equal(after.minX, shown.minX, "the pinned preview's left edge (only its height on screen changes)")
            // Back to the fixture: the bar low on the screen, the Explainer in its default frame, page 1
            startOver()
            hud.panel.setFrame(barBefore, display: true)
            hud.layoutBarForHeight()
            settings.perform("explain.reset")
            showPage(1)
        }
    }
}
