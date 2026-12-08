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
    /// The menu bar takes the strip between the screen's frame and its visible frame; when that strip
    /// is shown (greater than 0), its measured height wins (clearing any display notch), without being
    /// inflated by `statusThickness` (which leaves a gap under a 22 pt menu bar with a 24 pt status
    /// bar thickness). While the menu bar hides itself (strip is 0), the strip it shows in when it
    /// comes down is the notch's height on a display with one, else the status bar's thickness.
    ///
    /// @param frame - The screen's frame.
    /// @param visible - The screen's visible frame (without the menu bar and the Dock).
    /// @param safeTop - The top of the screen's safe area: the notch's height, 0 without a notch.
    /// @param statusThickness - The thickness of the system's status bar.
    /// @returns The shown strip's height (at least `safeTop`), or max(`safeTop`, `statusThickness`) while hidden.
    ///
    /// @example
    /// ```swift
    /// LayoutRule.menuBarHeight(frame: CGRect(x: 0, y: 0, width: 1728, height: 1117),
    ///                          visible: CGRect(x: 0, y: 0, width: 1728, height: 1079), safeTop: 32, statusThickness: 24) // 38
    /// ```
    static func menuBarHeight(frame: CGRect, visible: CGRect, safeTop: Double, statusThickness: Double) -> Double {
        let gap = Double(frame.maxY - visible.maxY)
        // A shown menu bar has its own measured strip; statusThickness is only the hidden-bar fallback
        if gap > 0 { return max(gap, safeTop) }
        return max(safeTop, statusThickness)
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

    /// Height of a surface's header strip (Explainer and Mirror are 36 pt): a floating bar only
    /// trims a surface when it overlaps this header strip, not anywhere across the upper half.
    static let surfaceHeaderHeight = 36.0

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
    /// @param inLayout - True when `bar` is a Default Layout bar: any intersecting surface is cleared
    ///   even when the bar crosses its lower half (for example a Mirror spanning a taller second display).
    ///   False for a floating bar: only clears when the bar overlaps the surface's header strip.
    /// @param headerHeight - Height of the surface's header strip for the floating-bar guard.
    /// @returns The frame unchanged when it does not intersect the bar (or, for a floating bar, when
    ///   the bar does not overlap its header strip); else the cleared frame.
    ///
    /// @example
    /// ```swift
    /// LayoutRule.cleared(CGRect(x: 1002, y: 0, width: 726, height: 1093), of: CGRect(x: 0, y: 1069, width: 1728, height: 24), minHeight: 240)
    /// // (1002, 0, 726, 1069)
    /// ```
    static func cleared(_ surface: CGRect, of bar: CGRect, minHeight: Double,
                        inLayout: Bool = false, headerHeight: Double = surfaceHeaderHeight) -> CGRect {
        guard surface.intersects(bar) else { return surface }
        // A floating bar only obscures a surface's header when it intersects that top strip
        if !inLayout {
            let band = min(surface.height, max(0, CGFloat(headerHeight)))
            let header = CGRect(x: surface.minX, y: surface.maxY - band, width: surface.width, height: band)
            guard header.intersects(bar) else { return surface }
        }
        let top = Double(bar.minY)
        let left = top - Double(surface.minY)
        // Enough is left under the bar: the lower edge stays where it was
        if left >= minHeight {
            return CGRect(x: Double(surface.minX), y: Double(surface.minY), width: Double(surface.width), height: left)
        }
        // Too little is left: the least height, hanging from the bar's lower edge
        return CGRect(x: Double(surface.minX), y: top - minHeight, width: Double(surface.width), height: minHeight)
    }

    /// Hold a dragged surface's top edge under a Default Layout bar at drag release, keeping its
    /// height whenever it fits in the usable height below the bar.
    ///
    /// Why it exists: dragging an Explainer, Mirror or Note upward after Default Layout was applied
    /// leaves its header under the bar. Called on drag release of those three surfaces.
    ///
    /// @param surface - The surface's frame at drag release.
    /// @param bar - The Status bar's frame.
    /// @param usable - The usable frame of the surface's screen ({@link LayoutRule.usable}).
    /// @param inLayout - True while the Status bar is in Default Layout.
    /// @param minHeight - Minimum height if the surface is taller than the room under the bar.
    /// @returns The frame unchanged when the bar is not in Default Layout or does not intersect the
    ///   surface; else shifted so its top edge sits at `bar.minY` (trimmed only if taller than usable).
    static func heldUnderBar(_ surface: CGRect, bar: CGRect, usable: CGRect, inLayout: Bool, minHeight: Double) -> CGRect {
        guard inLayout, surface.intersects(bar) else { return surface }
        let top = Double(bar.minY)
        let maxHeight = max(minHeight, top - Double(usable.minY))
        let height = min(Double(surface.height), maxHeight)
        return CGRect(x: Double(surface.minX), y: top - height, width: Double(surface.width), height: height)
    }

    /// Resolve a stored `layout.name` value from `settings.json` to a name in {@link LayoutRule.names}
    /// without trapping on values outside `Int`'s range (such as `1e20`, `-1e20`, `NaN`, or infinity).
    ///
    /// @param storedValue - Raw Double value of `layout.name`.
    /// @returns The matching layout name, or Default Layout when out of range or non-finite.
    static func name(for storedValue: Double) -> String {
        guard storedValue.isFinite, storedValue >= 0, storedValue < Double(names.count) else { return names[0] }
        let index = Int(storedValue)
        return names.indices.contains(index) ? names[index] : names[0]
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

    /// True when the bar's saved frame matches the frame recorded when Default Layout last placed it.
    ///
    /// Why it exists: a bar saved in Default Layout on a wider display (for example 2560 × 1117) and
    /// restored on a narrower display of the same height (1728 × 1117) would otherwise keep the wider
    /// width and put 停止 past the right edge. When the saved frame matches the recorded layout frame,
    /// launch recomputes Default Layout for the screen it starts on.
    static func wasInLayout(saved: CGRect, recordedLayoutFrame: CGRect?) -> Bool {
        guard let recorded = recordedLayoutFrame else { return false }
        return isIn(saved, layout: recorded)
    }

    /// How `HUD.placeStatusBar` places the Status bar at launch from its saved files.
    enum LaunchPlacement: Equatable {
        /// Restore a user-placed bar on a connected screen as saved.
        case saved(CGRect)
        /// Place in Default Layout (or with a saved width/height and no saved place) and persist if allowed.
        case inLayout(CGRect)
        /// Show in Default Layout without modifying the saved files (the saved frame lies off every screen).
        case offScreenFallback(CGRect)
    }

    /// Resolve the Status bar's launch placement from its saved files and the recorded Default Layout frame.
    ///
    /// @param screen - The frame of the screen the bar starts on.
    /// @param layout - Default Layout's frame on that screen.
    /// @param screens - Frames of all connected screens.
    /// @param place - Saved `hud-position`, nil when absent.
    /// @param width - Saved `hud-width`, nil when absent.
    /// @param height - Saved `hud-height`, nil when absent.
    /// @param recordedLayoutFrame - Saved `hud-layout` frame written when the bar was placed in Default Layout.
    /// @returns Whether to restore `saved`, recompute Default Layout, or fall back off-screen without writing files.
    static func resolveLaunch(screen: CGRect, layout: CGRect, screens: [CGRect],
                              place: CGPoint?, width: Double?, height: Double?,
                              recordedLayoutFrame: CGRect?) -> LaunchPlacement {
        let saved = launchFrame(screen: screen, layout: layout, place: place, width: width, height: height)
        // A bar saved in Default Layout (all three files match hud-layout): recompute for this screen
        if place != nil, width != nil, height != nil, wasInLayout(saved: saved, recordedLayoutFrame: recordedLayoutFrame) {
            return .inLayout(layout)
        }
        // No saved place (new install or reset): start at launchFrame if on screen, else Default Layout fallback
        if place == nil {
            return isOnScreen(saved, screens: screens) ? .inLayout(saved) : .offScreenFallback(layout)
        }
        // User-placed bar: restore if on a connected screen, else show in Default Layout keeping its files
        return isOnScreen(saved, screens: screens) ? .saved(saved) : .offScreenFallback(layout)
    }

    /// Result of placing a user-dragged Prompt card: its resting frame, whether it is parked off a
    /// screen edge, and where it reveals on hover (inside the usable frame, never behind the bar).
    struct AskPlacement: Equatable {
        let resting: CGRect
        let parked: Bool
        let revealed: CGRect
    }

    /// Place a user-dragged Prompt card on a display, deciding parking before clamping under the
    /// usable top and revealing a parked card inside `visible` (clear of the Status bar).
    ///
    /// @param origin - Saved bottom-left origin (`ask-position`).
    /// @param size - Card width and height in whole points.
    /// @param screen - Full display frame.
    /// @param visible - Usable frame of the display (`HUD.usableFrame`).
    /// @param strip - Points kept on screen when parked (default 44).
    /// @param grewFromUnparked - True when this exact saved origin was previously placed unparked on
    ///   screen and only grew upward on a taller question: grows down under `visible.maxY` instead of parking.
    static func askPlacement(origin: CGPoint, size: CGSize, screen: CGRect, visible: CGRect,
                             strip: Double = 44, grewFromUnparked: Bool = false) -> AskPlacement {
        let w = Double(size.width), h = Double(size.height)
        let clampedX = min(max(Double(screen.minX) - w + strip, Double(origin.x)), Double(screen.maxX) - strip)
        let clampedY = min(max(Double(screen.minY) - h + strip, Double(origin.y)), Double(screen.maxY) - strip)
        var frame = CGRect(x: clampedX, y: clampedY, width: w, height: h)
        // An unparked card that grew taller grows down under visible.maxY before checking screen edges,
        // so upward height growth keeps it unparked while horizontal or bottom overflow still parks it
        if grewFromUnparked, Double(frame.maxY) > Double(visible.maxY) {
            frame.origin.y = CGFloat(Double(visible.maxY) - h)
        }
        // Decide parked BEFORE pulling non-grown cards under visible.maxY so a card saved partly
        // above the top edge stays parked
        let parked = !screen.contains(frame)
        if !parked, Double(frame.maxY) > Double(visible.maxY) {
            // Keep its upper edge at the usable frame's top: never inside the bar's strip
            frame.origin.y = CGFloat(Double(visible.maxY) - h)
        }
        // Reveal inside the usable frame so a card parked at the top opens under the bar, not behind it
        let revealX = min(max(Double(visible.minX), Double(frame.minX)), Double(visible.maxX) - w)
        let revealY = min(max(Double(visible.minY), Double(frame.minY)), Double(visible.maxY) - h)
        let revealed = CGRect(x: revealX, y: revealY, width: w, height: h)
        return AskPlacement(resting: frame, parked: parked, revealed: revealed)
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

/// Fast-path bounding and hit-testing rules for the Status bar's click-through (issue 8).
///
/// Why it exists: the global pointer monitor fires on every `.mouseMoved` and `.leftMouseDragged`
/// event across the whole screen. Keeping the bounding check, margin constants and pure hit-test
/// rules here lets off-bar pointer moves take a single O(1) rect check without converting subview
/// coordinates, and lets `scripts/hud-unit` test every boundary case without a screen. Read by
/// `HUD.updateClickThrough`, `HUD.barTakesPointer` and `HUD.barHeightHandle`.
enum BarPointerRule {
    /// Extra hit padding around every bar button, grip and right-edge resize handle, in points.
    static let controlMargin: Double = 4
    /// Extra vertical hit padding around the top and bottom height-resize handles, in points.
    static let heightHandleMargin: Double = 2
    /// Bounding margin around the bar's frame that strictly encloses every control and handle hot
    /// zone (larger than {@link BarPointerRule.controlMargin} for rounding slack).
    static let hotZoneMargin: Double = 8

    /// True when a point on screen lies within `margin` points of the Status bar's frame.
    ///
    /// Why it exists: every interactive control and edge handle sits inside `barFrame`, so any point
    /// outside `barFrame` expanded by `hotZoneMargin` cannot hit a bar control. An empty frame
    /// (before the bar is placed) always returns false so it never matches points around the origin.
    ///
    /// @param point - Pointer location in screen coordinates.
    /// @param barFrame - The Status bar's window frame in screen coordinates.
    /// @param margin - Margin around `barFrame` in points (defaults to {@link BarPointerRule.hotZoneMargin}).
    /// @returns True when `barFrame` is non-empty and its expanded rect contains `point`.
    static func isNearBar(_ point: CGPoint, barFrame: CGRect, margin: Double = hotZoneMargin) -> Bool {
        guard !barFrame.isEmpty else { return false }
        return barFrame.insetBy(dx: -margin, dy: -margin).contains(point)
    }

    /// True when a pointer event or polling tick must run the full per-control click-through update.
    ///
    /// Why it exists: off-bar pointer movement makes up almost all global `.mouseMoved` traffic. When
    /// the bar is already click-through with no hovered control or active edge cursor (`!barIsActive`),
    /// moves outside the expanded bar frame can return immediately. When `barIsActive` is true, the
    /// update still runs after the pointer jumps far outside the bar so hover, click-through and any
    /// resize cursor clear immediately. During a drag started in another app (`leftButtonDown` while
    /// `!barIsActive`), sweeping across the bar skips activation so the bar neither flashes a resize
    /// cursor nor latches a bar drag.
    ///
    /// @param pointer - Pointer location in screen coordinates.
    /// @param barFrame - The Status bar's window frame in screen coordinates.
    /// @param barIsActive - True while the bar accepts mouse events, hovers a button or holds an edge cursor.
    /// @param leftButtonDown - True while the primary mouse button is currently pressed.
    /// @param margin - Bounding margin around `barFrame` in points.
    /// @returns True when the full per-control update must run; false when it can be skipped in O(1).
    static func needsUpdate(pointer: CGPoint, barFrame: CGRect, barIsActive: Bool,
                            leftButtonDown: Bool = false, margin: Double = hotZoneMargin) -> Bool {
        // Ignore drags that began outside the bar while the primary button stays held
        if leftButtonDown && !barIsActive { return false }
        return barIsActive || isNearBar(pointer, barFrame: barFrame, margin: margin)
    }

    /// True when a point on screen hits any visible control's hot zone or a height-resize handle.
    ///
    /// @param point - Pointer location in screen coordinates.
    /// @param controls - Screen rects of visible interactive controls (buttons, grip, right handle).
    /// @param shownButtons - Screen rects of currently visible bar buttons (height handles yield to them).
    /// @param heightHandles - Screen rects of the top and bottom height-resize handles.
    /// @returns True when the bar should accept clicks at `point`.
    static func takesPointer(at point: CGPoint, controls: [CGRect], shownButtons: [CGRect], heightHandles: [CGRect]) -> Bool {
        if controls.contains(where: { $0.insetBy(dx: -controlMargin, dy: -controlMargin).contains(point) }) {
            return true
        }
        return heightHandleIndex(at: point, shownButtons: shownButtons, heightHandles: heightHandles) != nil
    }

    /// Index of the height-resize handle that takes the pointer at `point`, or nil when none does
    /// (including over any visible button's face, where the button wins).
    ///
    /// @param point - Pointer location in screen coordinates.
    /// @param shownButtons - Screen rects of currently visible bar buttons.
    /// @param heightHandles - Screen rects of the top and bottom height-resize handles.
    /// @returns Index into `heightHandles` of the first matching handle, or nil.
    static func heightHandleIndex(at point: CGPoint, shownButtons: [CGRect], heightHandles: [CGRect]) -> Int? {
        // Over a button's face the button takes the pointer (issue 14)
        if shownButtons.contains(where: { $0.contains(point) }) { return nil }
        return heightHandles.firstIndex { $0.insetBy(dx: 0, dy: -heightHandleMargin).contains(point) }
    }
}
