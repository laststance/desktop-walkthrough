// Unit tests of BarPointerRule in hud/LayoutRules.swift (issue 8): fast off-bar bounding check
// (U175), skipping off-bar moves when idle while clearing active bar state on departure (U176,
// U177), ignoring drags started outside the bar while preserving active bar drags (U178), and
// control hot-zone / height-handle hit testing including button priority on thin bars (U179).
// Each test is named by observable behavior and compares with hard-coded values.
import Foundation

/// U175 to U179: fast bounding, pointer-update gating and hit-testing rules for the Status bar.
func barPointerTests(_ report: TestReport) {
    // Value: protects=issue 8: off-bar pointer moves are rejected by one O(1) rect check while
    //   points inside the bar or within its 8 pt hot-zone margin (including negative coordinates
    //   on a secondary display) are accepted, and an unplaced zero frame never matches the origin;
    //   fails_when=hotZoneMargin shrinks below controlMargin, empty bar frames match near (0, 0),
    //   or negative screen coordinates fail the bounding check;
    //   why_new=the global pointer monitor fires on every mouse move across the whole screen;
    //   seam=none, a pure function;
    //   no_claim=that AppKit delivers global .mouseMoved events to PointerMoveWatcher
    report.test("U175", "points inside the bar or its 8 pt hot-zone margin match; distant points and an empty bar frame do not") { expect in
        // Arrange
        let bar = CGRect(x: 100, y: 1050, width: 1000, height: 24)
        let leftDisplayBar = CGRect(x: -1920, y: 1032, width: 1920, height: 24)
        // Act
        let results = [
            BarPointerRule.isNearBar(CGPoint(x: 500, y: 1062), barFrame: bar),
            BarPointerRule.isNearBar(CGPoint(x: 92, y: 1042), barFrame: bar),
            BarPointerRule.isNearBar(CGPoint(x: 1107.9, y: 1081.9), barFrame: bar),
            BarPointerRule.isNearBar(CGPoint(x: 91.9, y: 1062), barFrame: bar),
            BarPointerRule.isNearBar(CGPoint(x: 500, y: 1041.9), barFrame: bar),
            BarPointerRule.isNearBar(CGPoint(x: 500, y: 1082.0), barFrame: bar),
            BarPointerRule.isNearBar(CGPoint(x: -1927, y: 1040), barFrame: leftDisplayBar),
            BarPointerRule.isNearBar(CGPoint(x: 0, y: 0), barFrame: .zero),
        ]
        // Assert
        expect.equal(results, [true, true, true, false, false, false, true, false],
                     "near bar: inside, lower-left margin edge, upper-right inside margin, past left, below, above, left display margin, empty frame at origin")
    }

    // Value: protects=issue 8: while the bar is already click-through with no active hover or edge
    //   cursor, pointer moves far from the bar skip per-control work; moves arriving on the bar or
    //   inside its margin run immediately so clicks within 0.03 s do not fall through;
    //   fails_when=off-bar idle moves run the full update on every event, or arrival inside the bar
    //   margin is skipped;
    //   why_new=updateClickThrough had no fast-path skip before adding the global pointer monitor;
    //   seam=none, a pure function;
    //   no_claim=AppKit event dispatch latency
    report.test("U176", "off-bar moves skip the per-control update while the bar is idle, and arrival near the bar runs it immediately") { expect in
        // Arrange
        let bar = CGRect(x: 0, y: 1069, width: 1728, height: 24)
        let farAway = CGPoint(x: 800, y: 300)
        let approachingTop = CGPoint(x: 1650, y: 1096)
        let overStopButton = CGPoint(x: 1660, y: 1081)
        // Act
        let decisions = [
            BarPointerRule.needsUpdate(pointer: farAway, barFrame: bar, barIsActive: false),
            BarPointerRule.needsUpdate(pointer: approachingTop, barFrame: bar, barIsActive: false),
            BarPointerRule.needsUpdate(pointer: overStopButton, barFrame: bar, barIsActive: false),
        ]
        // Assert
        expect.equal(decisions, [false, true, true],
                     "needsUpdate while idle: far away, within margin above bar, over stop button")
    }

    // Value: protects=issue 8: when the pointer jumps in one move from a hovered control or resize
    //   edge to far outside the bar, the update still runs so hover, click-through and the resize
    //   cursor clear immediately instead of getting stuck;
    //   fails_when=the bounding rect check runs before checking barIsActive, leaving the resize
    //   cursor or click capture stuck after a fast pointer flick;
    //   why_new=a fast-path bounding check would otherwise suppress cleanup on departure;
    //   seam=none, a pure function;
    //   no_claim=that HUD resets NSCursor.arrow (checked by HUD.updateClickThrough)
    report.test("U177", "a pointer that jumps far outside the bar still triggers cleanup while the bar holds active pointer state") { expect in
        // Arrange
        let bar = CGRect(x: 0, y: 1069, width: 1728, height: 24)
        let farAway = CGPoint(x: 500, y: 200)
        // Act
        let duringDeparture = BarPointerRule.needsUpdate(pointer: farAway, barFrame: bar, barIsActive: true)
        let afterCleanup = BarPointerRule.needsUpdate(pointer: farAway, barFrame: bar, barIsActive: false)
        // Assert
        expect.equal(duringDeparture, true, "runs once to clear hover, click-through and resize cursor")
        expect.equal(afterCleanup, false, "skips subsequent off-bar moves once bar state is cleared")
    }

    // Value: protects=issue 8: dragging a window or selection in another app across the bar does
    //   not activate bar controls or flash a resize cursor while the primary button stays held,
    //   whereas an active drag started on the bar keeps updating even if the pointer runs ahead of
    //   the bar frame;
    //   fails_when=a foreign drag over the bar flips ignoresMouseEvents to false and latches a
    //   stuck resize cursor, or a real bar resize drag stops updating outside barFrame;
    //   why_new=monitoring .leftMouseDragged globally delivers every drag event from other apps;
    //   seam=none, a pure function;
    //   no_claim=that leftMouseUp re-arms a button when a foreign drag is released over it
    report.test("U178", "a drag started outside the bar is ignored when sweeping across it, while an active bar drag keeps updating anywhere") { expect in
        // Arrange
        let bar = CGRect(x: 0, y: 1069, width: 1728, height: 24)
        let overBar = CGPoint(x: 1660, y: 1081)
        let farBelowBar = CGPoint(x: 1660, y: 400)
        // Act
        let foreignDragOnBar = BarPointerRule.needsUpdate(pointer: overBar, barFrame: bar, barIsActive: false, leftButtonDown: true)
        let barDragOnBar = BarPointerRule.needsUpdate(pointer: overBar, barFrame: bar, barIsActive: true, leftButtonDown: true)
        let barDragAheadOfBar = BarPointerRule.needsUpdate(pointer: farBelowBar, barFrame: bar, barIsActive: true, leftButtonDown: true)
        let releasedOverBar = BarPointerRule.needsUpdate(pointer: overBar, barFrame: bar, barIsActive: false, leftButtonDown: false)
        // Assert
        expect.equal(foreignDragOnBar, false, "foreign drag sweeping across the bar")
        expect.equal(barDragOnBar, true, "active bar drag over the bar")
        expect.equal(barDragAheadOfBar, true, "active bar drag whose pointer ran ahead of the bar")
        expect.equal(releasedOverBar, true, "pointer over the bar once the primary button is released")
    }

    // Value: protects=issue 8 & issue 14: the bar takes the pointer within 4 pt of visible controls
    //   and 2 pt of top/bottom height handles while letting status/plate clicks pass through, and
    //   on a thin bar the height handles yield to a shown button's face (preserving the arrow over
    //   the button and showing resize cursors only beside buttons or when the button is hidden);
    //   fails_when=controlMargin/heightHandleMargin changes, non-control areas capture clicks, or
    //   heightHandleIndex sets a resize cursor over a shown button's face;
    //   why_new=extracted from HUD.barTakesPointer and HUD.barHeightHandle for pure-function coverage;
    //   seam=none, a pure function;
    //   no_claim=EdgeResizeHandle's own tracking-area cursor (hud-acting-check W55)
    report.test("U179", "control hot zones, pass-through areas, and height-handle priority over shown buttons match the bar rules") { expect in
        // Arrange: a 1000 x 38 bar for hot-zone / pass-through checks, and a thin 24 pt bar where a 20 pt button overlaps 5 pt height handles
        let grip = CGRect(x: 0, y: 1041, width: 34, height: 38)
        let settingsButton = CGRect(x: 700, y: 1045, width: 38, height: 30)
        let stopButton = CGRect(x: 894, y: 1045, width: 88, height: 30)
        let rightHandle = CGRect(x: 988, y: 1041, width: 12, height: 38)
        let topHandle = CGRect(x: 14, y: 1074, width: 972, height: 5)
        let bottomHandle = CGRect(x: 14, y: 1041, width: 972, height: 5)
        let shownButtons = [settingsButton, stopButton]
        let controls = shownButtons + [rightHandle, grip]
        let heightHandles = [topHandle, bottomHandle]

        let thinStopButton = CGRect(x: 894, y: 1071, width: 88, height: 20)
        let thinTopHandle = CGRect(x: 14, y: 1088, width: 972, height: 5)
        let thinBottomHandle = CGRect(x: 14, y: 1069, width: 972, height: 5)
        let thinHandles = [thinTopHandle, thinBottomHandle]
        let insideStopTop = CGPoint(x: 938, y: 1090)
        let aboveStopFaceOnTopEdge = CGPoint(x: 938, y: 1092)
        // Act
        let hitResults = [
            BarPointerRule.takesPointer(at: CGPoint(x: 938, y: 1060), controls: controls, shownButtons: shownButtons, heightHandles: heightHandles),
            BarPointerRule.takesPointer(at: CGPoint(x: 890.5, y: 1060), controls: controls, shownButtons: shownButtons, heightHandles: heightHandles),
            BarPointerRule.takesPointer(at: CGPoint(x: 400, y: 1080.5), controls: controls, shownButtons: shownButtons, heightHandles: heightHandles),
            BarPointerRule.takesPointer(at: CGPoint(x: 400, y: 1039.5), controls: controls, shownButtons: shownButtons, heightHandles: heightHandles),
            BarPointerRule.takesPointer(at: CGPoint(x: 400, y: 1060), controls: controls, shownButtons: shownButtons, heightHandles: heightHandles),
            BarPointerRule.takesPointer(at: CGPoint(x: 820, y: 1060), controls: controls, shownButtons: shownButtons, heightHandles: heightHandles),
            BarPointerRule.takesPointer(at: CGPoint(x: 400, y: 1082), controls: controls, shownButtons: shownButtons, heightHandles: heightHandles),
        ]
        let overShownButton = BarPointerRule.heightHandleIndex(at: insideStopTop, shownButtons: [thinStopButton], heightHandles: thinHandles)
        let aboveShownButton = BarPointerRule.heightHandleIndex(at: aboveStopFaceOnTopEdge, shownButtons: [thinStopButton], heightHandles: thinHandles)
        let overHiddenButton = BarPointerRule.heightHandleIndex(at: insideStopTop, shownButtons: [], heightHandles: thinHandles)
        let overStatusTop = BarPointerRule.heightHandleIndex(at: CGPoint(x: 400, y: 1091), shownButtons: [thinStopButton], heightHandles: thinHandles)
        let overStatusBottom = BarPointerRule.heightHandleIndex(at: CGPoint(x: 400, y: 1070), shownButtons: [thinStopButton], heightHandles: thinHandles)
        // Assert
        expect.equal(hitResults, [true, true, true, true, false, false, false],
                     "takesPointer: stop center, 3.5 pt left of stop, 1.5 pt above top handle, 1.5 pt below bottom handle, status text middle, acting plate area, 3 pt above top handle")
        expect.equal(overShownButton, nil, "1 pt inside a shown button's top edge yields to the button")
        expect.equal(aboveShownButton, 0, "1 pt above the button's face on the bar's top edge selects the top handle")
        expect.equal(overHiddenButton, 0, "the same point selects the top handle when the button is hidden")
        expect.equal(overStatusTop, 0, "top edge over the status text selects the top handle")
        expect.equal(overStatusBottom, 1, "bottom edge over the status text selects the bottom handle")
    }
}
