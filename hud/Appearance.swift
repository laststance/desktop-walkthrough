// Look shared by every surface of the HUD: following the system's light and dark appearance, the
// colours each surface is known by, the materials behind translucent surfaces (including optional
// Liquid Glass on macOS 26+), and the user's accessibility display settings.
import AppKit

/// The user's display settings under System Settings → Accessibility → Display.
///
/// Why it exists: the HUD is on screen all day, over every app, so it follows these settings the way
/// a part of the system would. Read wherever a surface decides how to draw; {@link HUD.applyDisplayOptions}
/// redraws the surfaces when one of them changes.
enum DisplayOptions {
    /// "Reduce motion": no slides, sweeps or repeating animations.
    static var reduceMotion: Bool { NSWorkspace.shared.accessibilityDisplayShouldReduceMotion }
    /// "Reduce transparency": every surface is opaque.
    static var reduceTransparency: Bool { NSWorkspace.shared.accessibilityDisplayShouldReduceTransparency }
    /// "Increase contrast": stronger outlines and separators.
    static var increaseContrast: Bool { NSWorkspace.shared.accessibilityDisplayShouldIncreaseContrast }
}

/// True while macOS is currently in Dark Mode.
var isDarkAppearance: Bool {
    AppearanceRule.isDark(appearanceName: NSApp.effectiveAppearance.bestMatch(from: [.darkAqua, .aqua])?.rawValue)
}

/// Always-dark appearance for surfaces that stay dark over any app (the status bar, Liquid Glass dark
/// scrim, dark TUI Mirror, and dark Code preview), in its high-contrast variant while "Increase contrast" is on.
var hudDarkAppearance: NSAppearance {
    let name = AppearanceRule.resolvedAppearanceName(isDark: true, increaseContrast: DisplayOptions.increaseContrast)
    return NSAppearance(named: NSAppearance.Name(name)) ?? NSAppearance.currentDrawing()
}

/// Effective appearance of HUD surfaces that follow the system's light and dark theme, in its
/// high-contrast variant while "Increase contrast" is on.
var hudAppearance: NSAppearance {
    let name = AppearanceRule.resolvedAppearanceName(isDark: isDarkAppearance, increaseContrast: DisplayOptions.increaseContrast)
    return NSAppearance(named: NSAppearance.Name(name)) ?? NSApp.effectiveAppearance
}

extension NSView {
    /// True when this view's effective appearance is dark (handles both always-dark status bar
    /// controls and system-following panel controls from one rule).
    var isDarkEffectiveAppearance: Bool {
        AppearanceRule.isDark(appearanceName: effectiveAppearance.bestMatch(from: [.darkAqua, .aqua])?.rawValue)
    }
}

extension NSColor {
    /// Build an `NSColor` from a pure-rule sRGB colour.
    convenience init(rgba: AppearanceRule.RGBAColor) {
        self.init(srgbRed: CGFloat(rgba.red), green: CGFloat(rgba.green), blue: CGFloat(rgba.blue), alpha: CGFloat(rgba.alpha))
    }

    /// Resolve a dynamic system colour to a `CGColor` under a specific appearance.
    func resolvedCG(for appearance: NSAppearance) -> CGColor {
        var resolved = cgColor
        appearance.performAsCurrentDrawingAppearance { resolved = self.cgColor }
        return resolved
    }

    /// The colour as a layer needs it, resolved in the HUD's current appearance. Layers keep whatever
    /// `CGColor` value they were given, so callers re-apply this in `applyDisplayOptions`.
    var hudCG: CGColor { resolvedCG(for: hudAppearance) }
}

// MARK: colours

/// Colour of the mirror and of what belongs to the conversation (its border, the agent's name): a
/// thin line on a window. The HUD's other blue, the glow at the edge of the screen while the agent
/// has the Mac, is {@link BorderGlow}'s own and means nothing else.
let accent = NSColor.systemBlue
/// Fill of the main answer and of a switch that is on: the system's colour for the primary control.
let primaryFill = NSColor.controlAccentColor
/// Border and highlight colour of the explainer, adapted for light/dark appearance and Increase contrast.
var explainAccent: NSColor {
    NSColor(rgba: AppearanceRule.explainAccent(isDark: isDarkAppearance, increaseContrast: DisplayOptions.increaseContrast))
}
/// Always-dark variant of {@link explainAccent}, for dark-pinned surfaces (the status bar and Code preview).
var explainDarkAccent: NSColor {
    NSColor(rgba: AppearanceRule.explainAccent(isDark: true, increaseContrast: DisplayOptions.increaseContrast))
}
/// Border colour of the note, so it is not mistaken for the explainer or the mirror.
let noteAccent = NSColor.systemYellow
/// Shared palette of the Code preview panel, matching `:root` in `explainer/code.html`.
enum CodePreviewPalette {
    static let page = NSColor(srgbRed: 13 / 255, green: 17 / 255, blue: 23 / 255, alpha: 1)
    static let header = NSColor(srgbRed: 22 / 255, green: 27 / 255, blue: 34 / 255, alpha: 1)
    static let path = NSColor(srgbRed: 230 / 255, green: 237 / 255, blue: 243 / 255, alpha: 1)
    static var muted: NSColor {
        DisplayOptions.increaseContrast
            ? NSColor(srgbRed: 177 / 255, green: 186 / 255, blue: 196 / 255, alpha: 1)
            : NSColor(srgbRed: 139 / 255, green: 148 / 255, blue: 158 / 255, alpha: 1)
    }
    static var rule: NSColor {
        NSColor(srgbRed: 240 / 255, green: 246 / 255, blue: 252 / 255, alpha: DisplayOptions.increaseContrast ? 0.35 : 0.1)
    }
}
/// Heading text/icon colour of the note: bright yellow on dark surfaces, deep amber on light surfaces.
var noteHeadingColor: NSColor {
    NSColor(rgba: AppearanceRule.noteHeadingColor(isDark: isDarkAppearance))
}
/// Corner radius of every floating surface (explainer, note, mirror, prompt card, settings card).
let surfaceCornerRadius: CGFloat = 14
/// Width of the outline of every surface (bar, explainer, note, mirror, prompt card, settings card):
/// one point, two while "Increase contrast" is on. The colour says which surface it is; the line
/// itself stays as thin as a window's edge.
var surfaceBorderWidth: CGFloat { DisplayOptions.increaseContrast ? 2 : 1 }

/// Opacity of a surface's background: the wanted value, or opaque while "Reduce transparency" is on.
func surfaceAlpha(_ wanted: CGFloat) -> CGFloat {
    CGFloat(AppearanceRule.surfaceAlpha(Double(wanted), reduceTransparency: DisplayOptions.reduceTransparency))
}

// MARK: materials

/// A stretchable mask with rounded corners, for a material that must not show outside its surface.
func roundedMask(radius: CGFloat) -> NSImage {
    let side = radius * 2 + 1
    let image = NSImage(size: NSSize(width: side, height: side), flipped: false) { rect in
        NSColor.black.setFill()
        NSBezierPath(roundedRect: rect, xRadius: radius, yRadius: radius).fill()
        return true
    }
    image.capInsets = NSEdgeInsets(top: radius, left: radius, bottom: radius, right: radius)
    image.resizingMode = .stretch
    return image
}

/// The material behind a translucent surface: it blurs what is under the surface, so text on it
/// stays readable over any app (a menu bar, a page of text).
///
/// Why it exists: a plain half-transparent colour let the words underneath show through the status
/// line and the conversation. The HUD's windows are never active, and a material follows its
/// window's state by default, so the state is pinned to active. Used by the bar and the mirror,
/// with the surface's own colour over it as a tint.
func makeHUDMaterial(cornerRadius: CGFloat) -> NSVisualEffectView {
    let view = NSVisualEffectView()
    view.material = .hudWindow
    view.blendingMode = .behindWindow
    view.state = .active
    view.maskImage = roundedMask(radius: cornerRadius)
    view.autoresizingMask = [.width, .height]
    return view
}

// MARK: Liquid Glass (macOS 26+)

/// True when running on macOS 26+ and AppKit exposes `NSGlassEffectView` at runtime.
///
/// Why runtime class lookup: referencing the `NSGlassEffectView` symbol directly fails to compile
/// on macOS 15 SDKs even inside `#available(macOS 26, *)`. Runtime lookup keeps one source tree
/// compiling cleanly on both macOS 15 and macOS 26+ SDKs.
var isLiquidGlassRuntimeAvailable: Bool {
    if #available(macOS 26, *) {
        return NSClassFromString("NSGlassEffectView") is NSView.Type
    }
    return false
}

/// Create and configure an `NSGlassEffectView` for the Status bar on macOS 26+, or nil on earlier macOS.
///
/// Uses regular style, dark appearance (so white bar text stays legible over bright content), dark tint,
/// and embeds `contentView` inside `NSGlassEffectView.contentView` as required by AppKit's z-order contract.
///
/// @param cornerRadius - Current bar corner radius.
/// @param tintColor - Dark (or stopped-red) tint applied to the glass.
/// @param contentView - The bar's dimming/controls view embedded inside the glass.
/// @returns The configured glass view, or nil when unavailable.
func makeBarGlassView(cornerRadius: CGFloat, tintColor: NSColor, contentView: NSView) -> NSView? {
    guard #available(macOS 26, *),
          let glassClass = NSClassFromString("NSGlassEffectView") as? NSView.Type else {
        return nil
    }
    let glass = glassClass.init(frame: .zero)
    glass.appearance = hudDarkAppearance
    glass.autoresizingMask = [.width, .height]
    if glass.responds(to: Selector(("setStyle:"))) {
        glass.setValue(NSNumber(value: LiquidGlassRule.regularStyleRawValue), forKey: "style")
    }
    updateBarGlassView(glass, cornerRadius: cornerRadius, tintColor: tintColor)
    if glass.responds(to: Selector(("setContentView:"))) {
        glass.setValue(contentView, forKey: "contentView")
    }
    return glass
}

/// Update an existing `NSGlassEffectView`'s corner radius, dark appearance, and tint colour.
func updateBarGlassView(_ glass: NSView, cornerRadius: CGFloat, tintColor: NSColor) {
    glass.appearance = hudDarkAppearance
    if glass.responds(to: Selector(("setCornerRadius:"))) {
        glass.setValue(NSNumber(value: Double(cornerRadius)), forKey: "cornerRadius")
    }
    if glass.responds(to: Selector(("setTintColor:"))) {
        glass.setValue(tintColor, forKey: "tintColor")
    }
}
