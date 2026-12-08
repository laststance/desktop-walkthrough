// Unit tests of hud/BorderGlow.swift (U11 to U17, U22 to U25, U230 to U231): the border's line, its glow, its rounded
// outline, the stretchable image (on a Retina screen too), the fade, when the glow is left out, and how
// wide the line may be. Expected values of the opacity are compared within
// 0.0005, other decimals within 1e-9 unless a test says otherwise.
import Foundation

/// U22: the display settings that ask for the line alone. Printed after U21.
func borderGlowFormTests(_ report: TestReport) {
    report.test("U22", "with Reduce transparency or Increase contrast the border is the line alone") { expect in
        // Arrange
        let cases: [(reduceTransparency: Bool, increaseContrast: Bool)] = [(false, false), (true, false), (false, true), (true, true)]
        // Act
        let glows = cases.map { BorderGlow.glows(reduceTransparency: $0.reduceTransparency, increaseContrast: $0.increaseContrast) }
        // Assert
        expect.equal(glows, [true, false, false, false], "glow with neither setting, Reduce transparency, Increase contrast, both")
    }
}

/// U23: the border's image on a Retina screen. Printed after U22.
func borderGlowRetinaTests(_ report: TestReport) {
    // Written by the coverage audit of /gstack-ship.
    // Value: protects=on a Retina screen the border's image is 258 px square, its line solid from the outermost pixel
    //   row and 2 pt (4 px) thick, its middle clear;
    //   fails_when=pixels() stops dividing pixel centres by the scale or scaling the edge coverage, so a Retina border
    //   shifts or its outer row turns translucent;
    //   why_new=U16 draws at scale 1, where both are identities; W12, W13 and W18 reach scale 2 only on a Retina screen
    //   (scripts/check runs them only with --screen), and never read the outermost row;
    //   seam=none;
    //   no_claim=what the window server shows on screen (R1 to R3 capture that); the image's bytes only
    report.test("U23", "on a Retina screen the border's image has twice the pixels, and its line is solid from the screen's edge and 2 points thick") { expect in
        // Arrange
        let side = 258
        // Act
        let bytes = BorderGlow.pixels(scale: 2, lineWidth: 2, glow: true)
        func pixel(_ column: Int, _ row: Int) -> [Int] {
            let offset = (row * side + column) * 4
            guard offset >= 0, offset + 4 <= bytes.count else { return [] }
            return bytes[offset..<(offset + 4)].map { Int($0) }
        }
        let justInsideTheLine = pixel(128, 4)
        // Assert
        expect.equal(bytes.count, 258 * 258 * 4, "bytes of the image")
        expect.equal(pixel(0, 0), [0, 0, 0, 0], "pixel outside the corner")
        expect.equal(pixel(128, 0), [64, 156, 255, 255], "outermost pixel row, at the screen's edge")
        expect.equal(pixel(128, 3), [64, 156, 255, 255], "fourth pixel row, the line's last half point")
        expect.isTrue(zip(justInsideTheLine, [24, 59, 96, 96]).allSatisfy { abs($0 - $1) <= 1 },
                      found: "fifth pixel row, just inside the line: \(justInsideTheLine)", expected: "[24, 59, 96, 96] with each byte within 1")
        expect.equal(pixel(128, 128), [0, 0, 0, 0], "pixel in the middle")
    }
}

/// U24 and U25: how wide the line may be. Printed after U23.
func borderGlowWidthTests(_ report: TestReport) {
    // Value: protects=a settings.json edited by hand to a border.width far above the slider's 8 pt draws an 8-point
    //   line, and the thin and "Increase contrast" floors still hold;
    //   fails_when=lineWidth() loses its upper bound (the screen is faintly tinted (1/255) from about 18 pt,
    //   visibly blue from about 40 pt, solid from about 65 pt) or one of its floors;
    //   why_new=the store hands a stored number over as it is and only the slider clamps, so nothing else bounds it;
    //   seam=none;
    //   no_claim=what the settings card prints for such a value (the stored number)
    report.test("U24", "a border width far above the slider's top is drawn as an 8-point line, and the thin and Increase contrast floors hold") { expect in
        // Arrange
        let handEdited = 64.0
        let absurd = 1_000_000.0
        // Act
        let fromHandEdited = BorderGlow.lineWidth(chosen: handEdited, scale: 2, increaseContrast: false)
        let fromAbsurd = BorderGlow.lineWidth(chosen: absurd, scale: 1, increaseContrast: false)
        let fromHandEditedWithContrast = BorderGlow.lineWidth(chosen: handEdited, scale: 2, increaseContrast: true)
        let inRange = BorderGlow.lineWidth(chosen: 4, scale: 2, increaseContrast: false)
        let thinOnRetina = BorderGlow.lineWidth(chosen: 0.1, scale: 2, increaseContrast: false)
        let thinOnOneX = BorderGlow.lineWidth(chosen: 0.1, scale: 1, increaseContrast: false)
        let thinWithContrast = BorderGlow.lineWidth(chosen: 1, scale: 2, increaseContrast: true)
        // Assert
        expect.near(fromHandEdited, 8, within: 1e-9, "width for a stored 64 pt")
        expect.near(fromAbsurd, 8, within: 1e-9, "width for a stored 1,000,000 pt")
        expect.near(fromHandEditedWithContrast, 8, within: 1e-9, "width for a stored 64 pt with Increase contrast")
        expect.near(inRange, 4, within: 1e-9, "width for a stored 4 pt")
        expect.near(thinOnRetina, 0.5, within: 1e-9, "width for a stored 0.1 pt on a Retina screen (one physical pixel)")
        expect.near(thinOnOneX, 1, within: 1e-9, "width for a stored 0.1 pt on a 1x screen (one physical pixel)")
        expect.near(thinWithContrast, 2, within: 1e-9, "width for a stored 1 pt with Increase contrast")
    }

    // Value: protects=the image's unstretched margin holds the widest line and its whole glow, so the stretched middle
    //   (the whole screen) stays clear;
    //   fails_when=widestLine moves off 8 pt, or the image no longer keeps the 8 pt line's glow out of its stretched
    //   middle (a line of about 18 pt already tints it);
    //   why_new=U16 and U23 draw a 2-point line only;
    //   seam=none;
    //   no_claim=the slider's top itself (Settings.swift reads BorderGlow.widestLine)
    report.test("U25", "the border's image keeps its middle clear for the widest line the setting allows") { expect in
        // Arrange
        let widest = BorderGlow.lineWidth(chosen: 64, scale: 1, increaseContrast: false)
        // Act
        let bytes = BorderGlow.pixels(scale: 1, lineWidth: widest, glow: true)
        func pixel(_ column: Int, _ row: Int) -> [Int] {
            let offset = (row * 129 + column) * 4
            guard offset >= 0, offset + 4 <= bytes.count else { return [] }
            return bytes[offset..<(offset + 4)].map { Int($0) }
        }
        // Assert
        expect.near(widest, 8, within: 1e-9, "widest line")
        expect.equal(pixel(64, 7), [64, 156, 255, 255], "eighth pixel row, the widest line's last point")
        expect.equal(pixel(64, 64), [0, 0, 0, 0], "pixel in the middle, stretched over the screen")
    }
}

/// U11 to U17: the screen border's shape, fall-off, image and fade.
func borderGlowTests(_ report: TestReport) {
    report.test("U11", "the border is solid across its line and starts its glow at 42% just inside") { expect in
        // Arrange
        let lineWidth = 2.0
        // Act
        let onTheLine = BorderGlow.alpha(depth: 1, lineWidth: lineWidth, glow: true)
        let justInside = BorderGlow.alpha(depth: 2, lineWidth: lineWidth, glow: true)
        // Assert
        expect.near(onTheLine, 1, within: 0.0005, "opacity 1 pt in")
        expect.near(justInside, 0.42, within: 0.0005, "opacity 2 pt in")
    }

    report.test("U12", "the glow falls off as the reference does") { expect in
        // Arrange
        let depths = [4.0, 10.0, 18.0, 32.0]
        // Act
        let opacities = depths.map { BorderGlow.alpha(depth: $0, lineWidth: 2, glow: true) }
        // Assert
        expect.near(opacities[0], 0.2121, within: 0.0005, "opacity 4 pt in")
        expect.near(opacities[1], 0.1167, within: 0.0005, "opacity 10 pt in")
        expect.near(opacities[2], 0.0789, within: 0.0005, "opacity 18 pt in")
        expect.near(opacities[3], 0.0224, within: 0.0005, "opacity 32 pt in")
    }

    report.test("U13", "nothing is drawn past the glow's reach or outside the outline") { expect in
        // Arrange
        let pastTheReach = 50.5, outside = -1.0
        // Act
        let beyond = BorderGlow.alpha(depth: pastTheReach, lineWidth: 2, glow: true)
        let outer = BorderGlow.alpha(depth: outside, lineWidth: 2, glow: true)
        // Assert
        expect.near(beyond, 0, within: 0.0005, "opacity 50.5 pt in")
        expect.near(outer, 0, within: 0.0005, "opacity 1 pt outside")
    }

    report.test("U14", "with Reduce transparency only the line is drawn") { expect in
        // Arrange
        let glow = false
        // Act
        let inside = BorderGlow.alpha(depth: 3, lineWidth: 2, glow: glow)
        let onTheLine = BorderGlow.alpha(depth: 1, lineWidth: 2, glow: glow)
        // Assert
        expect.near(inside, 0, within: 0.0005, "opacity 3 pt in without the glow")
        expect.near(onTheLine, 1, within: 0.0005, "opacity 1 pt in without the glow")
    }

    report.test("U15", "the outline has corners of a 15-point radius") { expect in
        // Arrange
        let side = 129.0, radius = 15.0
        // Act
        let edge = BorderGlow.depth(x: 64.5, y: 10, side: side, radius: radius)
        let outerCorner = BorderGlow.depth(x: 0, y: 0, side: side, radius: radius)
        let onTheArc = BorderGlow.depth(x: 4.3934, y: 4.3934, side: side, radius: radius)
        let centre = BorderGlow.depth(x: 64.5, y: 64.5, side: side, radius: radius)
        // Assert
        expect.near(edge, 10, within: 1e-9, "depth 10 pt under the middle of the top edge")
        expect.near(outerCorner, -6.2132, within: 0.0001, "depth at the square's own corner")
        expect.near(onTheArc, 0, within: 0.0001, "depth on the arc")
        expect.near(centre, 64.5, within: 0.0001, "depth at the centre")
    }

    report.test("U16", "the stretchable image is clear outside a corner, solid on the line, tinted in the glow and clear in its middle") { expect in
        // Arrange
        let side = 129
        // Act
        let bytes = BorderGlow.pixels(scale: 1, lineWidth: 2, glow: true)
        func pixel(_ column: Int, _ row: Int) -> [Int] {
            let offset = (row * side + column) * 4
            guard offset >= 0, offset + 4 <= bytes.count else { return [] }
            return bytes[offset..<(offset + 4)].map { Int($0) }
        }
        let glow = pixel(64, 10)
        // Assert
        expect.equal(bytes.count, 129 * 129 * 4, "bytes of the image")
        expect.equal(pixel(0, 0), [0, 0, 0, 0], "pixel outside the corner")
        expect.equal(pixel(64, 0), [64, 156, 255, 255], "pixel on the line")
        expect.isTrue(zip(glow, [7, 18, 29, 29]).allSatisfy { abs($0 - $1) <= 1 }, found: "pixel 10 pt in: \(glow)", expected: "[7, 18, 29, 29] with each byte within 1")
        expect.equal(pixel(64, 64), [0, 0, 0, 0], "pixel in the middle")
    }

    report.test("U17", "the border fades in 0.2 seconds in equal steps, and at once under Reduce motion or while the HUD is hidden") { expect in
        // Arrange
        let tick = 0.03
        // Act
        let durations = [BorderGlow.fadeDuration(reduceMotion: false, hudHidden: false),
                         BorderGlow.fadeDuration(reduceMotion: true, hudHidden: false),
                         BorderGlow.fadeDuration(reduceMotion: false, hudHidden: true)]
        let firstStep = BorderGlow.fadeStep(current: 0, target: 1, dt: tick, duration: 0.2)
        let lastStep = BorderGlow.fadeStep(current: 0.9, target: 1, dt: tick, duration: 0.2)
        let downward = BorderGlow.fadeStep(current: 0.1, target: 0, dt: tick, duration: 0.2)
        let atOnce = BorderGlow.fadeStep(current: 0.4, target: 1, dt: tick, duration: 0)
        // Assert
        expect.equal(durations, [0.2, 0, 0], "fade lengths: as usual, with Reduce motion, while hidden")
        expect.near(firstStep, 0.15, within: 1e-9, "opacity one tick after 0")
        expect.near(lastStep, 1, within: 1e-9, "opacity one tick after 0.9")
        expect.near(downward, 0, within: 1e-9, "opacity one tick after 0.1 on the way out")
        expect.near(atOnce, 1, within: 1e-9, "opacity with a fade of no length")
    }
}

/// U230 and U231: half-point border widths on 1x screens and the dark inner keyline without glow.
func borderGlowFollowupTests(_ report: TestReport) {
    // Value: protects=half-point slider stops (1.5 pt, 2.5 pt) on a 1x screen produce distinct inner-edge pixels
    //   instead of snapping to the nearest integer point;
    //   fails_when=pixels() samples only pixel centres so 1.5 pt draws identically to 1 pt or 2 pt on 1x;
    //   no_claim=window server compositing
    report.test("U230", "on a 1x screen half-point border widths draw distinct anti-aliased inner edges from integer widths") { expect in
        // Arrange
        let side = 129
        func pixel(_ bytes: [UInt8], _ column: Int, _ row: Int) -> [Int] {
            let offset = (row * side + column) * 4
            guard offset >= 0, offset + 4 <= bytes.count else { return [] }
            return bytes[offset..<(offset + 4)].map { Int($0) }
        }
        // Act: inspect row 1 (depth 1..2 pt) across 1.0, 1.5, 2.0 pt, and row 2 (depth 2..3 pt) across 2.0, 2.5, 3.0 pt
        let plain10 = pixel(BorderGlow.pixels(scale: 1, lineWidth: 1.0, glow: false), 64, 1)
        let plain15 = pixel(BorderGlow.pixels(scale: 1, lineWidth: 1.5, glow: false), 64, 1)
        let plain20 = pixel(BorderGlow.pixels(scale: 1, lineWidth: 2.0, glow: false), 64, 1)
        let glow10 = pixel(BorderGlow.pixels(scale: 1, lineWidth: 1.0, glow: true), 64, 1)
        let glow15 = pixel(BorderGlow.pixels(scale: 1, lineWidth: 1.5, glow: true), 64, 1)
        let glow20 = pixel(BorderGlow.pixels(scale: 1, lineWidth: 2.0, glow: true), 64, 1)
        let glow25Row2 = pixel(BorderGlow.pixels(scale: 1, lineWidth: 2.5, glow: true), 64, 2)
        let glow20Row2 = pixel(BorderGlow.pixels(scale: 1, lineWidth: 2.0, glow: true), 64, 2)
        let glow30Row2 = pixel(BorderGlow.pixels(scale: 1, lineWidth: 3.0, glow: true), 64, 2)
        // Assert
        expect.equal(plain10, [0, 0, 0, 153], "1.0 pt without glow at row 1 (keyline)")
        expect.equal(plain15, [32, 78, 128, 204], "1.5 pt without glow at row 1 (half line + half keyline)")
        expect.equal(plain20, [64, 156, 255, 255], "2.0 pt without glow at row 1 (solid line)")
        expect.isTrue(glow10[3] < glow15[3] && glow15[3] < glow20[3],
                      found: "alphas at row 1 with glow: 1.0=\(glow10[3]), 1.5=\(glow15[3]), 2.0=\(glow20[3])",
                      expected: "strictly increasing alpha from 1.0 to 1.5 to 2.0 pt")
        expect.isTrue(glow20Row2[3] < glow25Row2[3] && glow25Row2[3] < glow30Row2[3],
                      found: "alphas at row 2 with glow: 2.0=\(glow20Row2[3]), 2.5=\(glow25Row2[3]), 3.0=\(glow30Row2[3])",
                      expected: "strictly increasing alpha from 2.0 to 2.5 to 3.0 pt")
    }

    // Value: protects=without glow (Increase contrast / Reduce transparency), a 1 pt dark inner keyline lifts
    //   contrast on white past 3:1 while staying < 255 alpha and clearing to transparent past lineWidth + 1 pt;
    //   fails_when=keyline is missing, opaque (breaking solid-line width checks), or leaks past lineWidth + 1 pt;
    //   no_claim=live Increase contrast display setting (verified manually)
    report.test("U231", "without glow a 1 pt dark keyline sits right inside the blue line and clears past lineWidth + 1 pt") { expect in
        // Arrange
        let side = 258
        // Act
        let bytes = BorderGlow.pixels(scale: 2, lineWidth: 2, glow: false)
        func pixel(_ column: Int, _ row: Int) -> [Int] {
            let offset = (row * side + column) * 4
            guard offset >= 0, offset + 4 <= bytes.count else { return [] }
            return bytes[offset..<(offset + 4)].map { Int($0) }
        }
        let lineLastRow = pixel(128, 3)
        let keylineFirstRow = pixel(128, 4)
        let keylineSecondRow = pixel(128, 5)
        let justPastKeyline = pixel(128, 6)
        let middle = pixel(128, 128)
        // Assert: black at 60% over white has contrast 5.74:1 (>= 3:1) and alpha 153 (< 255)
        expect.equal(lineLastRow, [64, 156, 255, 255], "last half-point of 2 pt solid blue line")
        expect.equal(keylineFirstRow, [0, 0, 0, 153], "first half-point of 1 pt dark keyline")
        expect.equal(keylineSecondRow, [0, 0, 0, 153], "second half-point of 1 pt dark keyline")
        expect.equal(justPastKeyline, [0, 0, 0, 0], "pixel at 3.25 pt is completely clear")
        expect.equal(middle, [0, 0, 0, 0], "stretched middle is completely clear")
    }
}
