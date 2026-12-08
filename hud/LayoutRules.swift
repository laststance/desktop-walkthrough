// The rules of the layouts in the settings card's `Layout` menu, as plain functions: where the Status
// bar goes in Default Layout, how another surface keeps clear of the bar's strip, the area the other
// surfaces may take, and how high the bar's controls are. Foundation only: scripts/hud-unit compiles
// this file without the rest of the HUD (hud-tests/unit/LayoutRulesTests.swift).
import Foundation

/// Default Layout: the Status bar directly under the macOS menu bar, across the whole screen and about
/// as high as the menu bar, where it reads like a second menu bar (issue 14).
///
/// Why it exists: the owner keeps the bar there, and getting there took a drag and two resizes that
/// a reset undid. The place is a rule of the screen's own numbers, so it is the same on every Mac and
/// a test needs no screen. Read by the HUD wherever the bar is placed (`HUD.applyLayout`,
/// `HUD.placeStatusBar`, `HUD.usableFrame`, `layout.json`), and by the row of the `Layout` menu.
enum LayoutRule {
    /// The layouts the `Layout` menu lists, in its order: the value of `layout.name` is an index here.
    /// The names are the owner's and are shown as written, not translated.
    static let names = ["Default Layout"]
    /// How far, in points, each of the bar's four numbers may be from Default Layout's and the bar
    /// still counts as in it: a frame the window server rounded is the same place.
    static let tolerance = 0.5
    /// Seconds the surfaces take to reach their places when a layout is chosen.
    static let moveSeconds = 0.25
    /// Seconds the status line says that the layout was applied at the first launch, unless a
    /// narration replaces it sooner.
    static let noticeSeconds = 4.0

    /// Height of the menu bar's strip at the top of a screen, in points.
    ///
    /// The menu bar takes the strip between the screen's frame and its visible frame; while the
    /// menu bar hides itself that strip is 0, and the strip it shows in when it comes down is the
    /// notch's height on a display with one, else the status bar's thickness.
    ///
    /// @param frame - The screen's frame.
    /// @param visible - The screen's visible frame (without the menu bar and the Dock).
    /// @param safeTop - The top of the screen's safe area: the notch's height, 0 without a notch.
    /// @param statusThickness - The thickness of the system's status bar.
    /// @returns The largest of the three.
    ///
    /// @example
    /// ```swift
    /// LayoutRule.menuBarHeight(frame: CGRect(x: 0, y: 0, width: 1728, height: 1117),
    ///                          visible: CGRect(x: 0, y: 0, width: 1728, height: 1079), safeTop: 32, statusThickness: 24) // 38
    /// ```
    static func menuBarHeight(frame: CGRect, visible: CGRect, safeTop: Double, statusThickness: Double) -> Double {
        max(Double(frame.maxY - visible.maxY), safeTop, statusThickness)
    }

    /// Frame of the Status bar in Default Layout, in screen points (origin at the bottom left).
    ///
    /// Across the whole screen, its top edge on the menu bar's lower edge, as high as the menu bar
    /// between 24 and 44 pt: a control cannot be used in less, and more would cover more than a
    /// window's title bar.
    ///
    /// @param frame - The screen's frame.
    /// @param visible - The screen's visible frame.
    /// @param safeTop - The notch's height, 0 without a notch.
    /// @param statusThickness - The thickness of the system's status bar.
    /// @returns x = frame.minX, width = frame.width, height = min(44, max(24, m)), top edge at
    ///   frame.maxY − m, where m is {@link LayoutRule.menuBarHeight}.
    ///
    /// @example
    /// ```swift
    /// // A 38 pt menu bar: a bar 38 pt high directly under it
    /// LayoutRule.defaultBarFrame(frame: CGRect(x: 0, y: 0, width: 1728, height: 1117),
    ///                            visible: CGRect(x: 0, y: 0, width: 1728, height: 1079), safeTop: 32, statusThickness: 24)
    /// // (0, 1041, 1728, 38)
    /// ```
    static func defaultBarFrame(frame: CGRect, visible: CGRect, safeTop: Double, statusThickness: Double) -> CGRect {
        let menuBar = menuBarHeight(frame: frame, visible: visible, safeTop: safeTop, statusThickness: statusThickness)
        let height = min(44, max(24, menuBar))
        return CGRect(x: Double(frame.minX), y: Double(frame.maxY) - menuBar - height, width: Double(frame.width), height: height)
    }

    /// A surface's frame moved out from under the Status bar's strip.
    ///
    /// Why it exists: in Default Layout the bar lies over the top of the screen, where the Explainer,
    /// the Mirror and the Prompt card had their top edge. Applying the layout and the default frames
    /// of the Explainer and the Mirror take each frame through this rule. Its top edge is lowered to
    /// the bar's lower edge; when that leaves less than `minHeight`, the frame keeps `minHeight` with
    /// its top edge at the bar's lower edge and moves down instead. Clearing the bar wins over staying
    /// on screen: the lower edge may then pass the screen's lower edge.
    ///
    /// @param surface - The surface's frame.
    /// @param bar - The Status bar's frame.
    /// @param minHeight - The least height the surface keeps (the Explainer 240, the Mirror 220, the
    ///   Prompt card its own height).
    /// @returns The frame unchanged when it does not intersect the bar, or when the bar crosses its
    ///   lower half (a bar left low on the screen lies over no top edge, and lowering the top would
    ///   put the surface under it); else the cleared frame.
    ///
    /// @example
    /// ```swift
    /// LayoutRule.cleared(CGRect(x: 1002, y: 0, width: 726, height: 1093), of: CGRect(x: 0, y: 1069, width: 1728, height: 24), minHeight: 240)
    /// // (1002, 0, 726, 1069)
    /// ```
    static func cleared(_ surface: CGRect, of bar: CGRect, minHeight: Double) -> CGRect {
        // Nothing to clear: the bar is elsewhere, or it lies across the surface's lower half
        guard surface.intersects(bar), bar.midY >= surface.midY else { return surface }
        let top = Double(bar.minY)
        let left = top - Double(surface.minY)
        // Enough is left under the bar: the lower edge stays where it was
        if left >= minHeight {
            return CGRect(x: Double(surface.minX), y: Double(surface.minY), width: Double(surface.width), height: left)
        }
        // Too little is left: the least height, hanging from the bar's lower edge
        return CGRect(x: Double(surface.minX), y: top - minHeight, width: Double(surface.width), height: minHeight)
    }

    /// The area of a screen another surface may be placed or clamped in.
    ///
    /// Why it exists: a surface placed in the screen's visible frame starts right under the menu bar,
    /// which is where the Status bar lies in Default Layout, so a Code preview's header (path, copy,
    /// pin, close) ended under the bar. Called by `HUD.usableFrame(of:)`, which every placing and
    /// clamping of a surface goes through.
    ///
    /// @param visible - The screen's visible frame.
    /// @param bar - The Status bar's frame.
    /// @param inLayout - True while the bar is in its layout place on this screen.
    /// @returns The visible frame cut at the bar's lower edge while the bar is in its layout place;
    ///   the visible frame as it is otherwise.
    static func usable(visible: CGRect, bar: CGRect, inLayout: Bool) -> CGRect {
        // A bar dragged away covers what it covers: the other surfaces keep the whole visible frame
        guard inLayout, bar.minY < visible.maxY else { return visible }
        return CGRect(x: Double(visible.minX), y: Double(visible.minY), width: Double(visible.width),
                      height: max(0, Double(bar.minY - visible.minY)))
    }

    /// True when the bar is at a layout's frame, each of its four numbers within
    /// {@link LayoutRule.tolerance}.
    ///
    /// Why it exists: one test says whether the bar is in Default Layout, for the title of the
    /// `Layout` menu's button and its checkmark, for `top` in `layout.json` and for
    /// {@link LayoutRule.usable}, so the three never disagree.
    ///
    /// @param bar - The Status bar's frame.
    /// @param layout - The layout's frame for the bar on the same screen.
    static func isIn(_ bar: CGRect, layout: CGRect) -> Bool {
        let pairs = [(bar.minX, layout.minX), (bar.minY, layout.minY), (bar.width, layout.width), (bar.height, layout.height)]
        return pairs.allSatisfy { abs(Double($0.0 - $0.1)) <= tolerance }
    }

    /// The `top` of `layout.json`: how far the bar's lower edge is under the top edge of its screen.
    ///
    /// Why it exists: `dw stage` and `dw layout` start the app windows there, under the bar. Read
    /// by `HUD.writeLayoutFile`.
    ///
    /// @param screen - The frame of the screen the bar is on.
    /// @param bar - The Status bar's frame.
    /// @returns The distance in points, rounded up: a window placed there never reaches under the bar.
    static func top(screen: CGRect, bar: CGRect) -> Int {
        Int(Double(screen.maxY - bar.minY).rounded(.up))
    }

    /// The widest the Status bar started before layouts, and its height then, in points.
    static let widthBeforeLayouts = 1240.0
    static let heightBeforeLayouts = 60.0

    /// Where the Status bar starts at launch, from the frame files a drag or a resize saved
    /// (`hud-position`, `hud-width`, `hud-height`).
    ///
    /// Why it exists: a version before layouts saved the bar's place at every launch, but its width
    /// only after a resize of the width or a `dw stage`, and its height only after a resize of the
    /// height: a place alone is the usual state of such an install. Filled with Default Layout's
    /// numbers, that place gave a bar as wide as the screen from its old left edge, its stop button
    /// off the screen. A saved place keeps the frame the version before gave it; a bar with no saved
    /// place starts in Default Layout. Called by `HUD.placeStatusBar` at launch and after a reset.
    ///
    /// @param screen - The frame of the screen the bar starts on.
    /// @param layout - Default Layout's frame for the bar on that screen ({@link LayoutRule.defaultBarFrame}).
    /// @param place - The saved place (the bar's lower-left corner), nil when none is saved.
    /// @param width - The saved width, nil when none is saved.
    /// @param height - The saved height, nil when none is saved.
    /// @returns With a saved place: there, the saved width or min(1240, screen width − 40), the saved
    ///   height or 60. Without one: Default Layout's left and top edge, the saved width and height or
    ///   the layout's.
    ///
    /// @example
    /// ```swift
    /// LayoutRule.launchFrame(screen: CGRect(x: 0, y: 0, width: 1728, height: 1117), layout: CGRect(x: 0, y: 1069, width: 1728, height: 24),
    ///                        place: CGPoint(x: 244, y: 22), width: nil, height: nil) // (244, 22, 1240, 60)
    /// ```
    static func launchFrame(screen: CGRect, layout: CGRect, place: CGPoint?, width: Double?, height: Double?) -> CGRect {
        // A saved place: the frame the version before layouts gave it
        if let place {
            return CGRect(x: Double(place.x), y: Double(place.y), width: width ?? min(widthBeforeLayouts, Double(screen.width) - 40),
                          height: height ?? heightBeforeLayouts)
        }
        // No place: the layout's top-left corner, whatever width and height were saved
        let h = height ?? Double(layout.height)
        return CGRect(x: Double(layout.minX), y: Double(layout.maxY) - h, width: width ?? Double(layout.width), height: h)
    }

    /// Whether the bar's frame is on one of the connected screens: its top edge lies on one screen (within
    /// 1 pt over its top edge, for rounding) at least 24 pt above that screen's bottom edge (the bar's
    /// height when it is thinner), and the bar overlaps that screen across.
    ///
    /// Why it exists: the bar's saved frame is restored as it was saved, and Default Layout saves the
    /// top strip of the screen it was chosen on. A frame saved on a display that is gone, or on one
    /// taller than those connected now (an external display, another scaling), would leave the bar
    /// and its stop button above, below or beside the screen, where nothing can be pressed. A bar the
    /// user dragged partly past a side or the bottom edge stays theirs. Called by `HUD.placeStatusBar`
    /// at launch, which shows a bar that is not on a screen in Default Layout instead.
    ///
    /// @param frame - The bar's frame from its saved files ({@link LayoutRule.launchFrame}).
    /// @param screens - The frames of the connected screens.
    /// @returns True when one screen holds the bar's top edge with min(24, bar height) pt of the bar
    ///   above its bottom edge, and some of the bar's width lies on that screen.
    ///
    /// @example
    /// ```swift
    /// LayoutRule.isOnScreen(CGRect(x: 0, y: 1392, width: 2560, height: 24), screens: [CGRect(x: 0, y: 0, width: 1728, height: 1117)]) // false
    /// ```
    static func isOnScreen(_ frame: CGRect, screens: [CGRect]) -> Bool {
        screens.contains { screen in
            screen.minY + min(24, frame.height) <= frame.maxY && frame.maxY <= screen.maxY + 1
                && frame.minX < screen.maxX && screen.minX < frame.maxX
        }
    }

    /// How long the surfaces take to reach the places of a layout that was chosen.
    ///
    /// @param reduceMotion - The system's "Reduce motion".
    /// @returns {@link LayoutRule.moveSeconds} (0.25 s, ease-out); 0 with Reduce motion: they are at
    ///   their places at once.
    static func moveDuration(reduceMotion: Bool) -> Double { reduceMotion ? 0 : moveSeconds }
}

/// What `layout.json` says about the Status bar, as plain values: the HUD writes the file again
/// whenever the record differs from the one it wrote last.
///
/// Why it exists: whether the bar is in Default Layout depends on the layout's frame as well as on the
/// bar's (the menu bar's strip changes when it hides itself, or with the display's settings), so a bar
/// that did not move can leave the layout. The record holds that answer (`top`), and its comparison
/// sees it. Made by {@link LayoutRule.record}; compared and written by `HUD.writeLayoutFile`.
struct LayoutRecord: Equatable {
    let name: String
    let pid: Int
    let screen: CGRect
    let bar: CGRect
    let primary: Bool
    /// The bar's lower edge under the screen's top, rounded up; nil while the bar is out of the layout.
    let top: Int?
}

extension LayoutRule {
    /// What `layout.json` says, from the bar, its screen and Default Layout's frame there.
    ///
    /// @param name - The layout's name (`Default Layout`).
    /// @param pid - The HUD's process.
    /// @param screen - The frame of the screen the bar is on.
    /// @param bar - The bar's frame.
    /// @param primary - True when that screen is the primary display.
    /// @param layout - Default Layout's frame for the bar on that screen.
    /// @returns The record, with `top` only while the bar is in the layout ({@link LayoutRule.isIn}).
    static func record(name: String, pid: Int, screen: CGRect, bar: CGRect, primary: Bool, layout: CGRect) -> LayoutRecord {
        LayoutRecord(name: name, pid: pid, screen: screen, bar: bar, primary: primary, top: isIn(bar, layout: layout) ? top(screen: screen, bar: bar) : nil)
    }
}

/// Height of the Status bar's controls (its buttons, the state badge and the acting label's plate)
/// on a bar of a given height, in points.
///
/// Why it exists: on a bar as thin as the menu bar the controls shrank to 14 pt (18 for those with a
/// line of text), too small a target for a press (issue 14). Called by `HUD.layoutBarForHeight`
/// whenever the bar's frame is set; the render tests draw the acting label at its heights.
///
/// @param barHeight - The bar's height.
/// @returns min(36, max(20, barHeight − 8)), and never more than barHeight − 2: 20 on a bar of 22 or
///   24 pt, 30 on one of 38 pt, 36 on one of 44 pt or more.
func barControlHeight(_ barHeight: Double) -> Double {
    min(barHeight - 2, min(36, max(20, barHeight - 8)))
}
