// Unit tests of hud/LayoutRules.swift (issue 14): the height of the menu bar's strip (U107 to U110),
// the Status bar's frame in Default Layout (U111 to U113), a surface moved out from under the bar's
// strip (U114 to U118), the area left to the other surfaces (U119 and U120), the height of the bar's
// controls (U121 to U124), when the bar is in the layout and the `top` dw reads (U125, U126 and U134),
// how long the surfaces take to move (U127), where the bar starts at launch from its saved files
// (U128 to U133 and U135), and when layout.json is written again (U136); whether a saved bar is on a
// connected screen (U137).
// Each test is named by what the user sees and compares with hard-coded values.
import Foundation

/// A 1728 × 1117 display with a 32 pt notch and its 38 pt menu bar shown.
private let notchScreen = CGRect(x: 0, y: 0, width: 1728, height: 1117)
private let notchVisible = CGRect(x: 0, y: 0, width: 1728, height: 1079)
/// The Status bar in Default Layout on a display without a notch and a 24 pt menu bar, 1117 pt high.
private let layoutBar = CGRect(x: 0, y: 1069, width: 1728, height: 24)

/// U107 to U110: how high the menu bar's strip is.
func menuBarHeightTests(_ report: TestReport) {
    // Value: protects=issue 14: on a display whose menu bar is 38 pt high the strip is 38 pt, so the
    //   bar sits under it and not over its lower part;
    //   fails_when=the rule takes the notch's 32 pt or the status bar's 24 pt in place of the visible frame's gap;
    //   why_new=nothing measured the menu bar before;
    //   seam=none, a pure function;
    //   no_claim=that NSScreen reports these numbers on a Mac with a notch (no such display in the VM; references/this-mac.md)
    report.test("U107", "a menu bar shown 38 pt high above a notch counts as 38 pt") { expect in
        // Arrange: the visible frame ends 38 pt under the screen's top; the notch is 32 pt, the status bar 24
        // Act
        let height = LayoutRule.menuBarHeight(frame: notchScreen, visible: notchVisible, safeTop: 32, statusThickness: 24)
        // Assert
        expect.equal(height, 38, "the menu bar's strip")
    }

    // Value: protects=issue 14: a menu bar that hides itself still has the strip it comes down into, so
    //   Default Layout does not put the bar at the screen's very top, under the menu bar when it shows;
    //   fails_when=the rule takes the visible frame's gap alone, which is 0 while the menu bar hides;
    //   why_new=nothing measured the menu bar before;
    //   seam=none, a pure function;
    //   no_claim=what NSStatusBar.system.thickness says on each macOS version
    report.test("U108", "a hidden menu bar on a display without a notch counts as the status bar's thickness") { expect in
        // Arrange: no gap, no notch, a status bar 24 pt thick
        let screen = CGRect(x: 0, y: 0, width: 1728, height: 1117)
        // Act
        let height = LayoutRule.menuBarHeight(frame: screen, visible: screen, safeTop: 0, statusThickness: 24)
        // Assert
        expect.equal(height, 24, "the menu bar's strip")
    }

    // Value: protects=issue 14: on a display with a notch a hidden menu bar counts as high as the notch,
    //   so the bar never lies beside the camera housing;
    //   fails_when=the notch's height is left out of the rule;
    //   why_new=nothing measured the menu bar before;
    //   seam=none, a pure function;
    //   no_claim=that NSScreen.safeAreaInsets.top is the notch's height (the HUD's notchRect reads it the same way)
    report.test("U109", "a hidden menu bar on a display with a 32 pt notch counts as 32 pt") { expect in
        // Arrange: no gap, a notch of 32 pt, a status bar 24 pt thick
        // Act
        let height = LayoutRule.menuBarHeight(frame: notchScreen, visible: notchScreen, safeTop: 32, statusThickness: 24)
        // Assert
        expect.equal(height, 32, "the menu bar's strip")
    }

    // Value: protects=on a display without a notch the shown menu bar's own height counts when it is more than the
    //   status bar's thickness;
    //   fails_when=the rule takes the smallest of the three, or the status bar's thickness alone;
    //   why_new=U107 has a gap larger than the other two because of a notch; this one has no notch;
    //   seam=none, a pure function;
    //   no_claim=none beyond protects
    report.test("U110", "a menu bar shown 24 pt high on a display without a notch counts as 24 pt, more than a 22 pt status bar") { expect in
        // Arrange
        let screen = CGRect(x: 0, y: 0, width: 1440, height: 900)
        let visible = CGRect(x: 0, y: 0, width: 1440, height: 876)
        // Act
        let height = LayoutRule.menuBarHeight(frame: screen, visible: visible, safeTop: 0, statusThickness: 22)
        // Assert
        expect.equal(height, 24, "the menu bar's strip")
    }
}

/// U111 to U113: where the Status bar goes in Default Layout.
func defaultBarFrameTests(_ report: TestReport) {
    // Value: protects=issue 14: on a screen with a 38 pt menu bar the bar is 38 pt high, directly under
    //   the menu bar, across the whole screen;
    //   fails_when=the bar keeps its own height (60), is not full width, or its top edge is not the menu bar's lower edge;
    //   why_new=the bar's first place was the bottom centre;
    //   seam=none, a pure function;
    //   no_claim=the frame the HUD's panel takes (hud-acting-check W35)
    report.test("U111", "with a 38 pt menu bar the Status bar is 38 pt high, directly under it, across the screen") { expect in
        // Arrange: the notch display
        // Act
        let frame = LayoutRule.defaultBarFrame(frame: notchScreen, visible: notchVisible, safeTop: 32, statusThickness: 24)
        // Assert
        expect.equal(frame, CGRect(x: 0, y: 1041, width: 1728, height: 38), "the bar's frame")
    }

    // Value: protects=issue 14: under a menu bar of 20 pt the bar keeps 24 pt, the least a control can
    //   be used in, and its top edge stays at the menu bar's lower edge;
    //   fails_when=the floor of 24 is lost, or the bar is grown upward over the menu bar;
    //   why_new=nothing placed the bar by the menu bar before;
    //   seam=none, a pure function;
    //   no_claim=none beyond protects
    report.test("U112", "under a 20 pt menu bar the Status bar is 24 pt high, its top edge at the menu bar's lower edge") { expect in
        // Arrange
        let screen = CGRect(x: 0, y: 0, width: 1440, height: 900)
        let visible = CGRect(x: 0, y: 0, width: 1440, height: 880)
        // Act
        let frame = LayoutRule.defaultBarFrame(frame: screen, visible: visible, safeTop: 0, statusThickness: 20)
        // Assert
        expect.equal(frame, CGRect(x: 0, y: 856, width: 1440, height: 24), "the bar's frame")
    }

    // Value: protects=issue 14: under a menu bar of 50 pt the bar is at most 44 pt high, and on a
    //   screen right of the primary one it starts at that screen's left edge;
    //   fails_when=the ceiling of 44 is lost, or the bar starts at x 0 whatever the screen;
    //   why_new=nothing placed the bar by the menu bar before;
    //   seam=none, a pure function;
    //   no_claim=a screen arrangement read from NSScreen
    report.test("U113", "under a 50 pt menu bar of a second screen the Status bar is 44 pt high and spans that screen") { expect in
        // Arrange: a 1920 × 1080 screen to the right of a 1728 pt wide one
        let screen = CGRect(x: 1728, y: 0, width: 1920, height: 1080)
        let visible = CGRect(x: 1728, y: 0, width: 1920, height: 1030)
        // Act
        let frame = LayoutRule.defaultBarFrame(frame: screen, visible: visible, safeTop: 0, statusThickness: 24)
        // Assert
        expect.equal(frame, CGRect(x: 1728, y: 986, width: 1920, height: 44), "the bar's frame")
    }
}

/// U114 to U118: a surface moved out from under the Status bar's strip.
func clearedTests(_ report: TestReport) {
    // Value: protects=issue 14: a surface the strip does not touch stays where it is (the HUD then
    //   rewrites none of its saved frame);
    //   fails_when=every surface is moved under the bar, or lowered by the bar's height;
    //   why_new=nothing moved a surface for the bar before;
    //   seam=none, a pure function;
    //   no_claim=that the HUD leaves mirror-frame untouched (hud-acting-check W41)
    report.test("U114", "a surface the Status bar's strip does not touch stays where it is") { expect in
        // Arrange: a Mirror in the lower half of the screen
        let mirror = CGRect(x: 864, y: 40, width: 864, height: 500)
        // Act
        let frame = LayoutRule.cleared(mirror, of: layoutBar, minHeight: 220)
        // Assert
        expect.equal(frame, CGRect(x: 864, y: 40, width: 864, height: 500), "the Mirror's frame")
    }

    // Value: protects=issue 14: an Explainer whose top lies under the strip keeps its
    //   lower edge and loses the part under the bar;
    //   fails_when=the whole frame is moved down (its lower edge leaves the screen) or the top is left under the bar;
    //   why_new=nothing moved a surface for the bar before;
    //   seam=none, a pure function;
    //   no_claim=the frame the HUD's panel takes and keeps in explain-frame (hud-acting-check W41)
    report.test("U115", "an Explainer whose top lies under the strip keeps its lower edge and ends at the bar's lower edge") { expect in
        // Arrange: the Explainer as high as the visible frame under a 24 pt menu bar
        let explainer = CGRect(x: 1002, y: 0, width: 726, height: 1093)
        // Act
        let frame = LayoutRule.cleared(explainer, of: layoutBar, minHeight: 240)
        // Assert
        expect.equal(frame, CGRect(x: 1002, y: 0, width: 726, height: 1069), "the Explainer's frame")
    }

    // Value: protects=issue 14: a surface that would be left under its least height keeps that height,
    //   its top edge at the bar's lower edge;
    //   fails_when=the surface is shrunk below its least height, or left under the bar;
    //   why_new=nothing moved a surface for the bar before;
    //   seam=none, a pure function;
    //   no_claim=none beyond protects
    report.test("U116", "a Mirror left with less than 220 pt keeps 220 pt and hangs from the bar's lower edge") { expect in
        // Arrange: a Mirror 230 pt high whose top is the menu bar's lower edge: 206 pt of it lie under the bar
        let mirror = CGRect(x: 864, y: 863, width: 864, height: 230)
        // Act
        let frame = LayoutRule.cleared(mirror, of: layoutBar, minHeight: 220)
        // Assert
        expect.equal(frame, CGRect(x: 864, y: 849, width: 864, height: 220), "the Mirror's frame")
    }

    // Value: protects=issue 14: clearing the bar wins over staying on screen;
    //   fails_when=the frame is pushed back onto the screen, over the bar again;
    //   why_new=nothing moved a surface for the bar before;
    //   seam=none, a pure function;
    //   no_claim=none beyond protects
    report.test("U117", "a Prompt card as high as the strip goes under the bar, though its lower edge then passes the screen's") { expect in
        // Arrange: a screen 60 pt high whose bar lies at 20 to 44, and a card 58 pt high over it
        let bar = CGRect(x: 0, y: 20, width: 800, height: 24)
        let card = CGRect(x: 100, y: 2, width: 420, height: 58)
        // Act
        let frame = LayoutRule.cleared(card, of: bar, minHeight: 58)
        // Assert
        expect.equal(frame, CGRect(x: 100, y: -38, width: 420, height: 58), "the card's frame")
        expect.isTrue(frame.minY < 0, found: "lower edge at \(frame.minY)", expected: "under the screen's lower edge at 0")
    }

    // Value: protects=a Status bar left low on the screen (dragged there, or the fixture of the on-screen checks)
    //   does not push the Explainer's default frame under it: the rule clears a top edge, not a bottom one;
    //   fails_when=every intersecting surface has its top lowered to the bar's lower edge, which put an Explainer
    //   reset under a bar at the bottom of the screen, almost all of it off screen;
    //   why_new=the rule as first written cleared any frame the bar crossed;
    //   seam=none, a pure function;
    //   no_claim=a bar dragged across a surface's middle (the halves decide)
    report.test("U118", "a Status bar across a surface's lower half leaves the surface where it is") { expect in
        // Arrange: the bar of the on-screen checks, low on the screen, across the Explainer's default frame
        let bar = CGRect(x: 20, y: 120, width: 1000, height: 60)
        let explainer = CGRect(x: 1002, y: 0, width: 726, height: 1093)
        // Act
        let frame = LayoutRule.cleared(explainer, of: bar, minHeight: 240)
        // Assert
        expect.equal(frame, CGRect(x: 1002, y: 0, width: 726, height: 1093), "the Explainer's frame")
    }
}

/// U119 and U120: the area left to the other surfaces.
func usableFrameTests(_ report: TestReport) {
    // Value: protects=issue 14: in Default Layout every other surface (a Code preview's header first) is placed and
    //   clamped under the bar's lower edge;
    //   fails_when=the visible frame is handed on whole, and a preview's header lies under the bar;
    //   why_new=surfaces were placed in the visible frame;
    //   seam=none, a pure function;
    //   no_claim=that every placing in the HUD goes through it (scripts/check reads that) or what a preview does
    //   (hud-preview-check W43)
    report.test("U119", "with the Status bar in its layout the other surfaces' area ends at the bar's lower edge") { expect in
        // Arrange: a visible frame with a Dock of 70 pt and a menu bar of 24
        let visible = CGRect(x: 0, y: 70, width: 1728, height: 1023)
        // Act
        let area = LayoutRule.usable(visible: visible, bar: layoutBar, inLayout: true)
        // Assert
        expect.equal(area, CGRect(x: 0, y: 70, width: 1728, height: 999), "the usable frame")
    }

    // Value: protects=a bar dragged out of its layout covers what it covers, as before: the other surfaces keep the
    //   whole visible frame;
    //   fails_when=the area is cut at a bar that is anywhere on the screen;
    //   why_new=surfaces were placed in the visible frame;
    //   seam=none, a pure function;
    //   no_claim=none beyond protects
    report.test("U120", "with the Status bar out of its layout the other surfaces keep the whole visible frame") { expect in
        // Arrange: the bar dragged 100 pt down
        let visible = CGRect(x: 0, y: 70, width: 1728, height: 1023)
        let dragged = CGRect(x: 0, y: 969, width: 1728, height: 24)
        // Act
        let area = LayoutRule.usable(visible: visible, bar: dragged, inLayout: false)
        // Assert
        expect.equal(area, CGRect(x: 0, y: 70, width: 1728, height: 1023), "the usable frame")
    }
}

/// U121 to U124: how high the Status bar's controls are.
func barControlHeightTests(_ report: TestReport) {
    // Value: protects=issue 14: on the thinnest bar the handles allow every control is 20 pt high,
    //   2 pt under the bar's height;
    //   fails_when=the controls shrink to 14 pt (18 for those with text), or grow past the bar's edges;
    //   why_new=the heights were worked out inside HUD.layoutBarForHeight, out of the unit build;
    //   seam=none, a pure function;
    //   no_claim=the frames AppKit gives the buttons (hud-acting-check W21 and W38)
    report.test("U121", "on a bar of 22 pt the controls are 20 pt high") { expect in
        // Arrange and act
        let height = barControlHeight(22)
        // Assert
        expect.equal(height, 20, "control height")
    }

    // Value: protects=issue 14: on a bar of 24 pt, Default Layout's least, every control is 20 pt high;
    //   fails_when=a control is under 20 pt there;
    //   why_new=the heights were worked out inside HUD.layoutBarForHeight;
    //   seam=none, a pure function;
    //   no_claim=the frames AppKit gives the buttons (hud-acting-check W38)
    report.test("U122", "on a bar of 24 pt the controls are 20 pt high") { expect in
        // Arrange and act
        let height = barControlHeight(24)
        // Assert
        expect.equal(height, 20, "control height")
    }

    // Value: protects=issue 14: on a bar as high as a 38 pt menu bar the controls are 30 pt high;
    //   fails_when=the margin of 8 pt changes, or the controls keep 36 pt and touch the bar's edges;
    //   why_new=the heights were worked out inside HUD.layoutBarForHeight;
    //   seam=none, a pure function;
    //   no_claim=the frames AppKit gives the buttons (hud-acting-check W38)
    report.test("U123", "on a bar of 38 pt the controls are 30 pt high") { expect in
        // Arrange and act
        let height = barControlHeight(38)
        // Assert
        expect.equal(height, 30, "control height")
    }

    // Value: protects=a bar of the old default height keeps its 36 pt controls: the trailing end looks as before;
    //   fails_when=the ceiling of 36 is lost and the controls grow with a tall bar;
    //   why_new=the heights were worked out inside HUD.layoutBarForHeight;
    //   seam=none, a pure function;
    //   no_claim=none beyond protects
    report.test("U124", "on a bar of 60 pt the controls are 36 pt high, as before") { expect in
        // Arrange and act
        let height = barControlHeight(60)
        // Assert
        expect.equal(height, 36, "control height")
    }
}

/// U125 to U127 and U134: when the bar is in the layout, the `top` dw reads, and how long the surfaces move.
func layoutStateTests(_ report: TestReport) {
    // Value: protects=issue 14: the bar counts as in Default Layout within 0.5 pt of each of its four numbers, which
    //   is the test the Layout row's title and checkmark, `top` in layout.json and the usable frame share;
    //   fails_when=a frame the window server rounded counts as out of the layout, or a bar dragged 1 pt as in it;
    //   why_new=nothing compared the bar with a layout before;
    //   seam=none, a pure function;
    //   no_claim=that the three readers call it (hud-acting-check W34 and W37 read two of them)
    report.test("U125", "a bar within 0.5 pt of the layout's frame is in the layout, one 0.6 pt away is not") { expect in
        // Arrange
        let near = CGRect(x: 0.5, y: 1068.5, width: 1728, height: 24.5)
        let off = CGRect(x: 0, y: 1068.4, width: 1728, height: 24)
        // Act
        let inLayout = [LayoutRule.isIn(near, layout: layoutBar), LayoutRule.isIn(off, layout: layoutBar)]
        // Assert
        expect.equal(inLayout, [true, false], "in the layout: within 0.5 pt, 0.6 pt off")
    }

    // Value: protects=issue 14: `top` is the bar's lower edge under the screen's top, rounded up, so a window dw
    //   starts there never reaches under the bar;
    //   fails_when=it is rounded down or measured from the bar's top edge;
    //   why_new=dw put windows at a fixed 33 pt;
    //   seam=none, a pure function;
    //   no_claim=what dw does with it (scripts/dw-check)
    report.test("U126", "dw's top is the bar's lower edge under the screen's top, rounded up") { expect in
        // Arrange: a screen 1117 pt high and a bar whose lower edge is 47.6 pt under its top
        let bar = CGRect(x: 0, y: 1069.4, width: 1728, height: 24)
        // Act
        let top = LayoutRule.top(screen: notchScreen, bar: bar)
        // Assert
        expect.equal(top, 48, "top")
    }

    // Value: protects=issue 14: a chosen layout moves the surfaces in 0.25 s, and at once with Reduce motion;
    //   fails_when=Reduce motion is ignored, or the move is instant for everyone;
    //   why_new=nothing moved the surfaces on its own before;
    //   seam=none, a pure function;
    //   no_claim=the frames the window takes on the way (hud-acting-check W36, in the form this Mac's setting selects)
    report.test("U127", "a chosen layout moves the surfaces in 0.25 s, at once with Reduce motion") { expect in
        // Arrange and act
        let durations = [LayoutRule.moveDuration(reduceMotion: false), LayoutRule.moveDuration(reduceMotion: true)]
        // Assert
        expect.equal(durations, [0.25, 0], "seconds without and with Reduce motion")
    }

    // Value: protects=issue 14: a bar 1 pt off Default Layout in its left edge, width or height is out of the layout
    //   for the Layout row, `top` in layout.json and the usable frame;
    //   fails_when=isIn stops comparing one of those three numbers;
    //   why_new=U125 tells the lower edge apart only: the other three numbers are equal or within 0.5 pt there;
    //   seam=none, a pure function;
    //   no_claim=the lower edge (U125) and the readers of isIn (hud-acting-check W34 and W37)
    report.test("U134", "a bar 1 pt off Default Layout in its left edge, its width or its height is out of the layout") { expect in
        // Arrange: the layout's bar is (0, 1069, 1728, 24); each of these differs from it in one number
        let moved = CGRect(x: 1, y: 1069, width: 1728, height: 24)
        let narrowed = CGRect(x: 0, y: 1069, width: 1727, height: 24)
        let raised = CGRect(x: 0, y: 1069, width: 1728, height: 25)
        // Act
        let inLayout = [moved, narrowed, raised].map { LayoutRule.isIn($0, layout: layoutBar) }
        // Assert
        expect.equal(inLayout, [false, false, false], "in the layout: left edge 1 pt right, width 1 pt less, height 1 pt more")
    }
}

/// U128 to U133 and U135: where the Status bar starts at launch, from the frame files a drag or a resize saved.
func launchFrameTests(_ report: TestReport) {
    // Value: protects=issue 14: a bar with a saved place and nothing else, the usual files of an install made before
    //   layouts, starts where the version before put it: 1240 pt wide and 60 high at that place, its stop button on
    //   the screen;
    //   fails_when=the missing width and height are taken from Default Layout, so the bar is as wide as the screen
    //   from its old place and its trailing end lies off the screen;
    //   why_new=the place at launch was worked out inside HUD.placeStatusBar, out of the unit build;
    //   seam=none, a pure function;
    //   no_claim=that placeStatusBar reads the three files into it (hud-acting-check W46 and W47)
    report.test("U128", "a bar with a saved place alone starts there 1240 pt wide and 60 high, as before layouts") { expect in
        // Arrange: a 1728 pt screen, its layout's bar, and only hud-position saved
        // Act
        let frame = LayoutRule.launchFrame(screen: CGRect(x: 0, y: 0, width: 1728, height: 1117), layout: layoutBar,
                                           place: CGPoint(x: 244, y: 22), width: nil, height: nil)
        // Assert
        expect.equal(frame, CGRect(x: 244, y: 22, width: 1240, height: 60), "the bar's frame")
    }

    // Value: protects=issue 14: a saved place keeps the saved width with the height the version before gave;
    //   fails_when=the height is Default Layout's whenever a place is saved;
    //   why_new=the place at launch was worked out inside HUD.placeStatusBar;
    //   seam=none, a pure function;
    //   no_claim=none beyond protects
    report.test("U129", "a bar with a saved place and width starts there that wide and 60 high") { expect in
        // Arrange and act
        let frame = LayoutRule.launchFrame(screen: CGRect(x: 0, y: 0, width: 1728, height: 1117), layout: layoutBar,
                                           place: CGPoint(x: 244, y: 22), width: 900, height: nil)
        // Assert
        expect.equal(frame, CGRect(x: 244, y: 22, width: 900, height: 60), "the bar's frame")
    }

    // Value: protects=issue 14: a saved place keeps the saved height with the width the version before gave;
    //   fails_when=the width is Default Layout's (the whole screen) whenever a place is saved;
    //   why_new=the place at launch was worked out inside HUD.placeStatusBar;
    //   seam=none, a pure function;
    //   no_claim=none beyond protects
    report.test("U130", "a bar with a saved place and height starts there that high and 1240 pt wide") { expect in
        // Arrange and act
        let frame = LayoutRule.launchFrame(screen: CGRect(x: 0, y: 0, width: 1728, height: 1117), layout: layoutBar,
                                           place: CGPoint(x: 244, y: 22), width: nil, height: 33)
        // Assert
        expect.equal(frame, CGRect(x: 244, y: 22, width: 1240, height: 33), "the bar's frame")
    }

    // Value: protects=issue 14: on a screen narrower than 1280 pt a saved place alone gives the bar the screen's width
    //   less 40, as the version before did;
    //   fails_when=the 1240 pt are taken whatever the screen, or the screen's whole width;
    //   why_new=the place at launch was worked out inside HUD.placeStatusBar;
    //   seam=none, a pure function;
    //   no_claim=none beyond protects
    report.test("U131", "on a screen 1200 pt wide a bar with a saved place alone starts 1160 pt wide") { expect in
        // Arrange: a 1200 × 800 screen and its layout's bar
        let layout = CGRect(x: 0, y: 752, width: 1200, height: 24)
        // Act
        let frame = LayoutRule.launchFrame(screen: CGRect(x: 0, y: 0, width: 1200, height: 800), layout: layout,
                                           place: CGPoint(x: 244, y: 22), width: nil, height: nil)
        // Assert
        expect.equal(frame, CGRect(x: 244, y: 22, width: 1160, height: 60), "the bar's frame")
    }

    // Value: protects=issue 14: a bar with no saved file starts in Default Layout;
    //   fails_when=it starts at the bottom centre, or at the old 1240 by 60;
    //   why_new=the place at launch was worked out inside HUD.placeStatusBar;
    //   seam=none, a pure function;
    //   no_claim=the frame the HUD's panel takes (hud-acting-check W39)
    report.test("U132", "a bar with nothing saved starts in Default Layout") { expect in
        // Arrange and act
        let frame = LayoutRule.launchFrame(screen: CGRect(x: 0, y: 0, width: 1728, height: 1117), layout: layoutBar,
                                           place: nil, width: nil, height: nil)
        // Assert
        expect.equal(frame, CGRect(x: 0, y: 1069, width: 1728, height: 24), "the bar's frame")
    }

    // Value: protects=issue 14: a saved width without a saved place keeps Default Layout's top-left corner and height;
    //   fails_when=the bar goes to the bottom centre, or the width is dropped;
    //   why_new=the place at launch was worked out inside HUD.placeStatusBar;
    //   seam=none, a pure function;
    //   no_claim=none beyond protects
    report.test("U133", "a bar with a saved width alone starts at Default Layout's top-left corner that wide") { expect in
        // Arrange and act
        let frame = LayoutRule.launchFrame(screen: CGRect(x: 0, y: 0, width: 1728, height: 1117), layout: layoutBar,
                                           place: nil, width: 1000, height: nil)
        // Assert
        expect.equal(frame, CGRect(x: 0, y: 1069, width: 1000, height: 24), "the bar's frame")
    }

    // Value: protects=issue 14: a saved height with no saved place starts the bar at the layout's left edge, that high,
    //   its top edge on the menu bar's lower edge;
    //   fails_when=the bar keeps the layout's lower edge whatever its height, so a taller bar reaches up over the menu bar;
    //   why_new=U132 and U133 use the layout's own height, where lower edge and top edge give the same y;
    //   seam=none, a pure function;
    //   no_claim=how placeStatusBar reads hud-height (hud-acting-check W48 and W49)
    report.test("U135", "a bar with a saved height alone starts at Default Layout's left edge that high, its top edge under the menu bar") { expect in
        // Arrange and act: the layout's bar has its top edge at 1093; a bar of 44 pt hangs from there
        let frame = LayoutRule.launchFrame(screen: CGRect(x: 0, y: 0, width: 1728, height: 1117), layout: layoutBar,
                                           place: nil, width: nil, height: 44)
        // Assert
        expect.equal(frame, CGRect(x: 0, y: 1049, width: 1728, height: 44), "the bar's frame")
    }

    // Value: protects=issue 14: a bar saved in Default Layout on a taller display (2560 x 1440: its frame 0, 1392,
    //   2560, 24), one more than 1 pt across a top or bottom edge, or one on a display beside the main one that is gone
    //   (touching an edge is not on it), or under it, is not on the connected displays, so its launch shows it in
    //   Default Layout and not where its stop button cannot be pressed; a bar whose top edge a display holds 24 pt or
    //   more above its bottom edge is on it: on a second display left of the main one, 1 pt over the top edge
    //   (rounding), and dragged past the right or the bottom edge too;
    //   fails_when=the rule only asks whether the frame meets a screen (as the Explainer's saved frame does), so a bar
    //   with 17 pt above the top edge passes; or it asks for the whole frame, so a bar the user dragged 20 pt past the
    //   right edge is moved; or it reads the first display alone; or its 1 pt is missing or reaches across, so a bar
    //   touching a display it has gone from passes;
    //   why_new=every launch before restored a saved frame without asking where the screens are;
    //   seam=none, a pure function;
    //   no_claim=how placeStatusBar acts on the answer (hud-acting-check W56, W42)
    report.test("U137", "a bar saved on a taller display, across the top edge, beside or under the displays is off them; one whose top edge a display holds is on it, past its right or bottom edge too") { expect in
        // Arrange: the main display, 1728 x 1117, and a second one of 1920 x 1080 on its left
        let main = CGRect(x: 0, y: 0, width: 1728, height: 1117)
        let screens = [main, CGRect(x: -1920, y: 0, width: 1920, height: 1080)]
        // Act and assert
        expect.equal(LayoutRule.isOnScreen(CGRect(x: 0, y: 1392, width: 2560, height: 24), screens: screens), false,
                     "Default Layout of a 2560 x 1440 display, above the main one's top edge")
        expect.equal(LayoutRule.isOnScreen(CGRect(x: 0, y: 1110, width: 1728, height: 24), screens: screens), false,
                     "a bar with 17 pt of its height above the main display's top edge")
        expect.equal(LayoutRule.isOnScreen(CGRect(x: 0, y: 1094.5, width: 1728, height: 24), screens: screens), false,
                     "a bar 1.5 pt above the main display's top edge")
        expect.equal(LayoutRule.isOnScreen(CGRect(x: 0, y: -1.5, width: 1728, height: 24), screens: screens), false,
                     "a 24 pt bar 1.5 pt under the main display's bottom edge: its top edge 22.5 pt up")
        expect.equal(LayoutRule.isOnScreen(CGRect(x: 0, y: -24, width: 1728, height: 24), screens: screens), false,
                     "Default Layout of a display under the main one that is gone: its top edge on the bottom edge")
        expect.equal(LayoutRule.isOnScreen(CGRect(x: 1728, y: 1069, width: 1728, height: 24), screens: screens), false,
                     "a bar on a display right of the main one that is gone, touching its right edge")
        expect.equal(LayoutRule.isOnScreen(CGRect(x: 0, y: 1094, width: 1728, height: 24), screens: screens), true,
                     "a bar 1 pt above the main display's top edge (rounding)")
        expect.equal(LayoutRule.isOnScreen(CGRect(x: 0, y: 1069, width: 1728, height: 24), screens: screens), true,
                     "the main display's own Default Layout, edge to edge")
        expect.equal(LayoutRule.isOnScreen(CGRect(x: -1920, y: 1032, width: 1920, height: 24), screens: screens), true,
                     "Default Layout of the display on the left")
        expect.equal(LayoutRule.isOnScreen(CGRect(x: 20, y: 120, width: 1728, height: 24), screens: screens), true,
                     "a bar dragged 20 pt past the main display's right edge")
        expect.equal(LayoutRule.isOnScreen(CGRect(x: 100, y: -10, width: 1240, height: 60), screens: screens), true,
                     "a 60 pt bar dragged 10 pt past the main display's bottom edge")
    }
}

/// U136: when `layout.json` is written again.
func layoutRecordTests(_ report: TestReport) {
    // Value: protects=issue 14: a bar that did not move but is no longer in Default Layout, because the layout's frame
    //   changed under it (the menu bar hid itself, the display's settings changed), gets a layout.json without top, and
    //   the Layout row is synced with it: what the HUD keeps of the last write holds whether the bar was in the layout;
    //   fails_when=the writer compares the bar, its screen and primary alone, so it writes nothing: the row still reads
    //   Default Layout and dw stage trusts a stale top;
    //   why_new=the decision to write again lay inside HUD.writeLayoutFile, out of the unit build;
    //   seam=none, a pure function and the record's own comparison, which the writer uses;
    //   no_claim=what makes the layout's frame change on a real Mac (the HUD asks NSScreen and NSStatusBar every refresh)
    report.test("U136", "a bar that stays while Default Layout's frame moves away from it gets a layout.json without top, written again") { expect in
        // Arrange: the bar in the layout under a 24 pt menu bar; then the menu bar hides itself and the layout's frame moves up
        let screen = CGRect(x: 0, y: 0, width: 1728, height: 1117)
        let written = LayoutRule.record(name: "Default Layout", pid: 42, screen: screen, bar: layoutBar, primary: true, layout: layoutBar)
        // Act
        let now = LayoutRule.record(name: "Default Layout", pid: 42, screen: screen, bar: layoutBar, primary: true,
                                    layout: CGRect(x: 0, y: 1093, width: 1728, height: 24))
        // Assert
        expect.equal([written.top, now.top], [48, nil], "top before and after the layout's frame moved")
        expect.equal(now != written, true, "the file is written again (the new record differs from the last one)")
    }
}
