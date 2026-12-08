// Pure-function rules for the HUD's macOS HIG additions (issue #2):
// - Menu bar NSStatusItem state presentation (SF Symbols and menu labels)
// - Stop and summon-Mirror shortcuts plus macOS standard shortcut conflict detection
// - System notifications for out-of-sight / unanswered prompt cards (trigger, urgency, safe backend, verb defaults)
// - Light and dark system appearance resolution, surface palettes, and Mermaid theme choice
// - Optional Liquid Glass gating and dimming alpha on macOS 26+
// - Parked prompt card strip click and hand-button reveal state machine
//
// Foundation only: scripts/hud-unit compiles this file alongside ActingRules.swift without AppKit or Carbon.
import Foundation

// MARK: - Menu Bar Status Item

/// Compact presentation for the menu bar `NSStatusItem` and its pull-down menu.
///
/// Why it exists: the menu bar extra summarizes whose turn the Mac is as a single monochrome SF Symbol
/// and populates its standard NSMenu (never a popover) without duplicating activity-label logic.
/// Produced by {@link MenuBarStateRule.presentation}; read by `MenuBarItemController`.
struct MenuBarStatePresentation: Equatable {
    /// SF Symbol name for the status bar button (rendered as a template image).
    let symbol: String
    /// VoiceOver accessibility description for the status bar button.
    let accessibilityDescription: String
    /// Disabled status line at the top of the menu.
    let statusTitle: String
    /// Title of the stop / clear-stop menu item.
    let stopTitle: String
    /// Whether the stop / clear-stop item is enabled.
    let stopEnabled: Bool
}

/// Pure mapping from session activity to menu bar `NSStatusItem` presentation.
///
/// Why it exists: keeps compact state icons, VoiceOver descriptions, and menu item titles testable
/// without instantiating `NSStatusBar`. Called by `MenuBarItemController.update`.
enum MenuBarStateRule {
    /// Build the menu bar symbol and menu titles for the current HUD state.
    ///
    /// @param activity - Current session activity from {@link ActivityRule}.
    /// @param stopped - True when `bridge/stop` is `"on"`.
    /// @param hudHidden - True while the user hid HUD surfaces with their shortcut.
    /// @param agentLabel - Active harness name (e.g. `"Claude"` or `"Antigravity"`).
    /// @returns The SF Symbol, VoiceOver label, status line, and stop item configuration.
    static func presentation(activity: Activity, stopped: Bool, hudHidden: Bool,
                             agentLabel: String = AgentIdentity.defaultLabel) -> MenuBarStatePresentation {
        let effective: Activity = stopped ? .stopped : activity
        let symbol: String
        let baseStatus: String
        switch effective {
        case .stopped:
            symbol = "stop.circle.fill"
            baseStatus = "状態：停止中"
        case .performing:
            symbol = "cursorarrow.motionlines"
            baseStatus = "状態：\(agentLabel) が Mac を操作中"
        case .preparing:
            symbol = "ellipsis.circle"
            baseStatus = "状態：\(agentLabel) が次の操作を準備中"
        case .skill:
            symbol = "hammer.fill"
            baseStatus = "状態：スキル更新中"
        case .thinking:
            symbol = "brain"
            baseStatus = "状態：考え中"
        case .other:
            symbol = "gearshape.fill"
            baseStatus = "状態：その他作業中"
        case .waiting:
            symbol = "pause.circle.fill"
            baseStatus = "状態：待機中"
        }
        let statusTitle = hudHidden ? "\(baseStatus)（HUD 非表示）" : baseStatus
        let stopTitle = stopped ? "停止を解除" : "エージェントを停止"
        return MenuBarStatePresentation(
            symbol: symbol,
            accessibilityDescription: statusTitle,
            statusTitle: statusTitle,
            stopTitle: stopTitle,
            stopEnabled: true
        )
    }
}

// MARK: - Global Shortcuts & Standard Conflict Check

/// Outcome of checking whether a recorded shortcut can be assigned to a HUD action.
enum ShortcutValidation: Equatable {
    case ok
    case rejected(String)
}

/// Pure rules for HUD global shortcuts and macOS HIG standard shortcut conflict checks.
///
/// Why it exists: global Carbon hot keys steal chords from every app and from macOS itself.
/// `Control-Option-Command-Period` collided with the HIG standard "Increase screen contrast" shortcut,
/// so stop moved to `Control-Option-Command-S` and summon-Mirror defaults to `Control-Option-Command-M`.
/// Read by `Shortcut`, `ShortcutRecorder`, and `HUD`.
enum ShortcutConflictRule {
    // Carbon modifier masks (match <Carbon/HIToolbox/Events.h>)
    static let cmdFlag = 256       // cmdKey
    static let shiftFlag = 512     // shiftKey
    static let optionFlag = 2048   // optionKey
    static let controlFlag = 4096  // controlKey
    static let commandModifierMask = cmdFlag | controlFlag | optionFlag
    static let controlOptionCommand = controlFlag | optionFlag | cmdFlag

    // Virtual key codes (match <Carbon/HIToolbox/Events.h>)
    static let keyA = 0
    static let keyS = 1
    static let keyF = 3
    static let keyH = 4
    static let keyZ = 6
    static let keyX = 7
    static let keyC = 8
    static let keyV = 9
    static let keyQ = 12
    static let keyW = 13
    static let key3 = 20
    static let key4 = 21
    static let key5 = 23
    static let keyEqual = 24
    static let keyMinus = 27
    static let key8 = 28
    static let keyO = 31
    static let keyP = 35
    static let keyComma = 43
    static let keyN = 45
    static let keyM = 46
    static let keyPeriod = 47
    static let keyTab = 48
    static let keySpace = 49
    static let keyEscape = 53

    /// Stop shortcut: `⌃⌥⌘S` (moved off `⌃⌥⌘.`, which conflicts with HIG Increase screen contrast).
    static let stopKeyCode = keyS
    static let stopModifiers = controlOptionCommand
    static let stopDisplay = "⌃⌥⌘S"

    /// Default shortcut that summons the Mirror on the active Space with the message box focused: `⌃⌥⌘M`.
    static let summonMirrorKeyCode = keyM
    static let summonMirrorModifiers = controlOptionCommand
    static let summonMirrorDisplay = "⌃⌥⌘M"

    /// Copy shortcut used temporarily while a reading surface selection owns Command-C.
    static let copyKeyCode = keyC
    static let copyModifiers = cmdFlag

    /// Lookup key for matching a virtual key code and Carbon modifier bitmask.
    private struct KeyChord: Hashable {
        let keyCode: Int
        let modifiers: Int
    }

    /// Standard macOS HIG system, accessibility, and app-level shortcuts that a global HUD shortcut must not steal.
    private static let standardShortcuts: [KeyChord: String] = [
        // Accessibility Display (HIG: Keyboards / Accessibility)
        KeyChord(keyCode: keyPeriod, modifiers: controlOptionCommand): "画面のコントラストを上げる（macOS 標準）",
        KeyChord(keyCode: keyComma, modifiers: controlOptionCommand): "画面のコントラストを下げる（macOS 標準）",
        KeyChord(keyCode: key8, modifiers: controlOptionCommand): "カラー反転（macOS 標準）",
        KeyChord(keyCode: key8, modifiers: optionFlag | cmdFlag): "ズームの切り替え（macOS 標準）",
        KeyChord(keyCode: keyEqual, modifiers: optionFlag | cmdFlag): "ズームイン（macOS 標準）",
        KeyChord(keyCode: keyMinus, modifiers: optionFlag | cmdFlag): "ズームアウト（macOS 標準）",
        // System-wide macOS shortcuts
        KeyChord(keyCode: keySpace, modifiers: cmdFlag): "Spotlight（macOS 標準）",
        KeyChord(keyCode: keyTab, modifiers: cmdFlag): "アプリ切り替え（macOS 標準）",
        KeyChord(keyCode: keyEscape, modifiers: optionFlag | cmdFlag): "強制終了（macOS 標準）",
        KeyChord(keyCode: keyQ, modifiers: controlFlag | cmdFlag): "画面をロック（macOS 標準）",
        KeyChord(keyCode: keyF, modifiers: controlFlag | cmdFlag): "フルスクリーン（macOS 標準）",
        KeyChord(keyCode: key3, modifiers: shiftFlag | cmdFlag): "スクリーンショット（macOS 標準）",
        KeyChord(keyCode: key4, modifiers: shiftFlag | cmdFlag): "スクリーンショット（macOS 標準）",
        KeyChord(keyCode: key5, modifiers: shiftFlag | cmdFlag): "スクリーンショット（macOS 標準）",
        // Standard App / File / Edit / Window shortcuts
        KeyChord(keyCode: keyQ, modifiers: cmdFlag): "アプリを終了（macOS 標準）",
        KeyChord(keyCode: keyH, modifiers: cmdFlag): "アプリを隠す（macOS 標準）",
        KeyChord(keyCode: keyH, modifiers: optionFlag | cmdFlag): "ほかを隠す（macOS 標準）",
        KeyChord(keyCode: keyM, modifiers: cmdFlag): "しまう（macOS 標準）",
        KeyChord(keyCode: keyW, modifiers: cmdFlag): "ウィンドウを閉じる（macOS 標準）",
        KeyChord(keyCode: keyComma, modifiers: cmdFlag): "設定（macOS 標準）",
        KeyChord(keyCode: keyN, modifiers: cmdFlag): "新規（macOS 標準）",
        KeyChord(keyCode: keyO, modifiers: cmdFlag): "開く（macOS 標準）",
        KeyChord(keyCode: keyS, modifiers: cmdFlag): "保存（macOS 標準）",
        KeyChord(keyCode: keyS, modifiers: shiftFlag | cmdFlag): "別名で保存（macOS 標準）",
        KeyChord(keyCode: keyP, modifiers: cmdFlag): "プリント（macOS 標準）",
        KeyChord(keyCode: keyZ, modifiers: cmdFlag): "取り消す（macOS 標準）",
        KeyChord(keyCode: keyZ, modifiers: shiftFlag | cmdFlag): "やり直す（macOS 標準）",
        KeyChord(keyCode: keyX, modifiers: cmdFlag): "カット（macOS 標準）",
        KeyChord(keyCode: keyV, modifiers: cmdFlag): "ペースト（macOS 標準）",
        KeyChord(keyCode: keyA, modifiers: cmdFlag): "すべてを選択（macOS 標準）",
        KeyChord(keyCode: keyF, modifiers: cmdFlag): "検索（macOS 標準）",
    ]

    /// Name of the macOS standard shortcut that uses this chord, or nil when free.
    ///
    /// @param keyCode - Carbon virtual key code.
    /// @param modifiers - Carbon modifier bitmask (`cmdFlag`, `shiftFlag`, `optionFlag`, `controlFlag`).
    /// @returns Human-readable conflict description, or nil if not a standard macOS shortcut.
    static func standardConflict(keyCode: Int, modifiers: Int) -> String? {
        standardShortcuts[KeyChord(keyCode: keyCode, modifiers: modifiers)]
    }

    /// Validate a candidate shortcut against command-modifier rules, fixed HUD shortcuts,
    /// other user-configured HUD shortcuts, and macOS HIG standard shortcuts.
    ///
    /// @param keyCode - Virtual key code (or `999` for modifier-only chords).
    /// @param modifiers - Carbon modifier bitmask, or `ModifierKeys` bits when `isModifiersOnly` is true.
    /// @param isModifiersOnly - True for modifier-only chords (left/right side bits).
    /// @param assigned - Other HUD shortcuts currently bound to other settings.
    /// @returns `.ok` when acceptable, or `.rejected(reason)` for the recorder's inline hint.
    static func validate(keyCode: Int, modifiers: Int, isModifiersOnly: Bool,
                         assigned: [(label: String, keyCode: Int, modifiers: Int, isModifiersOnly: Bool)] = []) -> ShortcutValidation {
        if !isModifiersOnly {
            if modifiers & commandModifierMask == 0 {
                return .rejected("修飾キーが必要")
            }
            if keyCode == stopKeyCode && modifiers == stopModifiers {
                return .rejected("停止で使用中")
            }
            if keyCode == copyKeyCode && modifiers == copyModifiers {
                return .rejected("コピーで使用中")
            }
            if standardConflict(keyCode: keyCode, modifiers: modifiers) != nil {
                return .rejected("macOS 標準と競合")
            }
        }
        // Reject collisions with another HUD setting (e.g. toggle HUD vs summon Mirror)
        if let hit = assigned.first(where: { $0.isModifiersOnly == isModifiersOnly && $0.keyCode == keyCode && $0.modifiers == modifiers }) {
            return .rejected("\(hit.label)で使用中")
        }
        return .ok
    }
}

// MARK: - System Notifications for Prompt Card

/// Pure rules for sending a system notification when a prompt card waits out of sight or unanswered.
///
/// Why it exists: the standalone `StatusHUD` binary has no `.app` bundle, so calling
/// `UNUserNotificationCenter.current()` unconditionally throws an uncaught Objective-C exception.
/// Keeping trigger timing, once-per-question dedup, urgency, verb defaults, and backend selection
/// as plain functions guarantees safety and testability. Read by `AskNotifier` and `HUD.updateAsk`.
enum AskNotificationRule {
    /// Default primary answer label: a verb for the outcome, never "OK" (HIG: Alerts).
    static let defaultOKLabel = "続ける"
    /// Default secondary answer label.
    static let defaultNoLabel = "キャンセル"
    /// Seconds the prompt card stays out of sight before notifying (avoids transient Space/layout flickers).
    static let outOfSightGrace: Double = 2.0
    /// Seconds an open question stays unanswered before notifying even while in sight.
    static let unansweredDelay: Double = 30.0

    /// Notification interruption level mapped from whether active work is blocked on the question.
    enum Urgency: Equatable {
        /// Standard notification that respects Focus modes.
        case active
        /// Time-sensitive notification when running walkthrough work is actively waiting for an answer.
        case timeSensitive
    }

    /// Which OS delivery path is safe for the current process packaging.
    enum DeliveryBackend: Equatable {
        /// Full `UNUserNotificationCenter` with action buttons (requires a real `.app` bundle).
        case userNotifications
        /// Safe non-crashing fallback via `/usr/bin/osascript` for standalone unsigned binaries.
        case osascriptFallback
    }

    /// Resolve an answer label from `ask.json`, falling back to a verb when missing or blank.
    static func resolvedLabel(_ raw: String?, fallback: String) -> String {
        let trimmed = (raw ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? fallback : trimmed
    }

    /// Choose notification urgency: time-sensitive only when a `dw ask`/`dw wait-user` waiter blocks on it.
    static func urgency(waiterAlive: Bool) -> Urgency {
        waiterAlive ? .timeSensitive : .active
    }

    /// True only when the current executable lives inside a `.app` bundle with a non-empty bundle ID.
    ///
    /// Calling `UNUserNotificationCenter.current()` when this returns false crashes macOS processes with
    /// an uncaught `NSInternalInconsistencyException` (`bundleProxyForCurrentProcess is nil`).
    static func canUseUserNotifications(bundleIdentifier: String?, bundlePathExtension: String) -> Bool {
        let id = (bundleIdentifier ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return !id.isEmpty && bundlePathExtension.lowercased() == "app"
    }

    /// Select the safe notification delivery backend for this process.
    static func backend(bundleIdentifier: String?, bundlePathExtension: String) -> DeliveryBackend {
        canUseUserNotifications(bundleIdentifier: bundleIdentifier, bundlePathExtension: bundlePathExtension)
            ? .userNotifications
            : .osascriptFallback
    }

    /// Decide whether to send a notification for the currently open question.
    ///
    /// Guarantees at most one notification per `askID`.
    ///
    /// @param askID - Id of the open question (empty means no open question).
    /// @param alreadyNotifiedID - Id of the question already notified, if any.
    /// @param settingOn - Value of the `ask.notify` setting.
    /// @param outOfSightFor - Seconds the card has continuously been out of sight (0 while in sight).
    /// @param unansweredFor - Seconds since the question arrived.
    /// @returns True when a notification should be delivered right now.
    static func shouldNotify(askID: String, alreadyNotifiedID: String?, settingOn: Bool,
                             outOfSightFor: Double, unansweredFor: Double) -> Bool {
        guard !askID.isEmpty, settingOn, alreadyNotifiedID != askID else { return false }
        return outOfSightFor >= outOfSightGrace || unansweredFor >= unansweredDelay
    }

    /// Build argv for `/usr/bin/osascript`, terminating options with `"--"` so a question starting
    /// with `"-"` (e.g. `"-e ..."` or `"- 確認"`) is always passed as `item 1 of argv`, never parsed as flags.
    static func osascriptArguments(script: String, question: String, title: String, subtitle: String) -> [String] {
        ["-e", script, "--", question, title, subtitle]
    }
}

// MARK: - System Light / Dark Appearance & Surface Palettes

/// Pure rules for following the system's Light and Dark appearance across HUD surfaces and pages.
///
/// Why it exists: the HUD used to pin every window to `.darkAqua`. Dropping the pin requires each
/// surface to pick a balanced light or dark background, border, and accent while keeping the status
/// bar and TUI Mirror readable. Read by `Appearance.swift`, `SettingsCard.swift`, `AskPrompt.swift`,
/// `Mirror.swift`, `Explainer.swift`, `Note.swift`, and `Controls.swift`.
enum AppearanceRule {
    /// Device-independent sRGB colour value used by pure rules and unit tests.
    struct RGBAColor: Equatable {
        let red: Double
        let green: Double
        let blue: Double
        let alpha: Double

        /// Greyscale convenience constructor.
        static func white(_ level: Double, alpha: Double = 1.0) -> RGBAColor {
            RGBAColor(red: level, green: level, blue: level, alpha: alpha)
        }
    }

    /// Whether an `NSAppearance.Name` raw value represents a dark appearance.
    ///
    /// Defaults to dark when unknown so fallback rendering stays high-contrast.
    static func isDark(appearanceName: String?) -> Bool {
        guard let name = appearanceName, !name.isEmpty else { return true }
        return name.localizedCaseInsensitiveContains("dark")
    }

    /// `NSAppearance.Name` raw value matching the system light/dark mode and Increase contrast setting.
    static func resolvedAppearanceName(isDark: Bool, increaseContrast: Bool) -> String {
        switch (isDark, increaseContrast) {
        case (true, true): return "NSAppearanceNameAccessibilityHighContrastDarkAqua"
        case (true, false): return "NSAppearanceNameDarkAqua"
        case (false, true): return "NSAppearanceNameAccessibilityHighContrastAqua"
        case (false, false): return "NSAppearanceNameAqua"
        }
    }

    /// Mermaid theme name for explainer pages.
    ///
    /// Handouts always keep the dark theme because `handout.css` paints a dark `#121212` panel.
    static func mermaidTheme(isDark: Bool, isHandout: Bool) -> String {
        (!isHandout && !isDark) ? "default" : "dark"
    }

    /// Surface opacity obeying "Reduce transparency".
    static func surfaceAlpha(_ wanted: Double, reduceTransparency: Bool) -> Double {
        reduceTransparency ? 1.0 : wanted
    }

    /// Opaque background of the Explainer panel.
    static func explainerBackground(isDark: Bool) -> RGBAColor {
        isDark ? .white(0.07) : .white(0.98)
    }

    /// Opaque background of the Note popup.
    static func noteBackground(isDark: Bool) -> RGBAColor {
        isDark ? .white(0.09) : .white(0.98)
    }

    /// Background of the Settings card.
    static func settingsBackground(isDark: Bool, reduceTransparency: Bool) -> RGBAColor {
        let alpha = surfaceAlpha(0.97, reduceTransparency: reduceTransparency)
        return isDark ? .white(0.09, alpha: alpha) : .white(0.96, alpha: alpha)
    }

    /// Background of the Prompt card.
    static func askBackground(isDark: Bool, reduceTransparency: Bool) -> RGBAColor {
        let alpha = surfaceAlpha(0.96, reduceTransparency: reduceTransparency)
        return isDark ? .white(0.08, alpha: alpha) : .white(0.98, alpha: alpha)
    }

    /// Tint over the Mirror's material.
    ///
    /// When the Mirror renders `MirrorPage` (Claude Code's dark terminal TUI with white text), the
    /// tint stays dark so terminal output never turns white-on-white in Light Mode.
    static func mirrorTint(isDark: Bool, isPagedTUI: Bool, opacity: Double, reduceTransparency: Bool) -> RGBAColor {
        let alpha = surfaceAlpha(opacity, reduceTransparency: reduceTransparency)
        return (isDark || isPagedTUI) ? .white(0.07, alpha: alpha) : .white(0.96, alpha: alpha)
    }

    /// Accent colour of the Explainer panel, with higher contrast in Light Mode and under Increase contrast.
    static func explainAccent(isDark: Bool, increaseContrast: Bool) -> RGBAColor {
        switch (isDark, increaseContrast) {
        case (true, true): return RGBAColor(red: 0.53, green: 0.92, blue: 0.77, alpha: 1)
        case (true, false): return RGBAColor(red: 0.36, green: 0.80, blue: 0.62, alpha: 1)
        case (false, true): return RGBAColor(red: 0.05, green: 0.43, blue: 0.28, alpha: 1)
        case (false, false): return RGBAColor(red: 0.10, green: 0.56, blue: 0.39, alpha: 1)
        }
    }

    /// Heading colour for the Note popup (systemYellow is legible on dark surfaces; light needs deep amber).
    static func noteHeadingColor(isDark: Bool) -> RGBAColor {
        isDark
            ? RGBAColor(red: 1.0, green: 0.84, blue: 0.04, alpha: 1)
            : RGBAColor(red: 0.62, green: 0.42, blue: 0.0, alpha: 1)
    }
}

// MARK: - Optional Liquid Glass (macOS 26+)

/// Pure rules for opting the Status bar into `NSGlassEffectView` on macOS 26+.
///
/// Why it exists: Liquid Glass belongs only to the control layer (never content surfaces like the
/// Explainer, Note, or Mirror), is opt-in, and falls back to opaque standard material under
/// "Reduce transparency" or on macOS versions prior to 26. Read by `Appearance.swift` and `Bar.swift`.
enum LiquidGlassRule {
    /// Raw value of `NSGlassEffectViewStyleRegular` (`NSGlassEffectView.Style.regular`).
    static let regularStyleRawValue = 0

    /// True when the Status bar should mount `NSGlassEffectView` instead of `NSVisualEffectView`.
    ///
    /// @param settingOn - Value of `bar.liquidGlass`.
    /// @param macOS26OrLater - Runtime OS version check (`#available(macOS 26, *)`).
    /// @param reduceTransparency - System "Reduce transparency" display setting.
    /// @param glassClassAvailable - Whether `NSClassFromString("NSGlassEffectView")` resolved.
    static func usesGlass(settingOn: Bool, macOS26OrLater: Bool, reduceTransparency: Bool,
                          glassClassAvailable: Bool = true) -> Bool {
        settingOn && macOS26OrLater && !reduceTransparency && glassClassAvailable
    }

    /// Opacity of the dark dimming layer placed over Liquid Glass so white status text stays readable
    /// even over a bright window or wallpaper.
    ///
    /// @param barOpacity - Stored `bar.opacity` setting (0.2…1.0).
    /// @param stopped - True while stopped (red state needs stronger backing).
    /// @param increaseContrast - System "Increase contrast" display setting.
    static func dimmingAlpha(barOpacity: Double, stopped: Bool, increaseContrast: Bool) -> Double {
        let clamped = min(1.0, max(0.2, barOpacity))
        if stopped { return max(0.66, clamped) }
        // Under Increase contrast, strengthen dimming so white text meets high contrast over bright glass
        if increaseContrast { return max(0.72, clamped) }
        // Keep enough dark scrim for legible white text while letting glass refraction show through
        return max(0.32, min(0.75, clamped * 0.85))
    }

    /// Tint colour applied to `NSGlassEffectView.tintColor` for running vs stopped states.
    static func tintRGBA(stopped: Bool) -> AppearanceRule.RGBAColor {
        stopped
            ? AppearanceRule.RGBAColor(red: 0.70, green: 0.08, blue: 0.10, alpha: 0.55)
            : AppearanceRule.RGBAColor(red: 0.03, green: 0.04, blue: 0.08, alpha: 0.45)
    }

    /// Corner radius matching the Status bar's capsule rule (`min(height / 2, 22)`), falling back to
    /// `14` before the bar has a non-zero frame (e.g. during initial build before `placeStatusBar`).
    static func barCornerRadius(height: Double) -> Double {
        height > 0 ? min(height / 2, 22) : 14
    }
}

// MARK: - Parked Prompt Card Reveal Rules

/// Pure state transitions for a Prompt card parked at a screen edge.
///
/// Why it exists: a parked card used to show in full only while hovering its 44 pt strip; clicking the
/// strip or pressing the bar's hand button should also open it in full and keep it open until
/// dismissed, collapsed, dragged, or answered. Read by `HUD.askFrame`, `HUD.showAsk`, and `HUD.updateAsk`.
enum ParkedPromptRule {
    /// Action the bar's hand button takes for the current card state.
    enum HandButtonAction: Equatable {
        /// Bring a hidden, tucked, or other-Space card onto the active Space (pinning it open if parked).
        case show(summon: Bool, pinOpen: Bool)
        /// Open a parked card that is currently showing only its 44 pt strip on the active Space.
        case revealParked
        /// Collapse a parked card that was pinned open back to its screen-edge strip.
        case collapseParked
        /// Return a card summoned from another Space back to its stage Space.
        case returnToStage
        /// Hide an ordinary on-screen card until the user presses the hand button again.
        case putAway
    }

    /// True when the whole card (including its answer buttons) is shown on screen.
    static func isShownInFull(parked: Bool, hoverRevealed: Bool, pinnedOpen: Bool) -> Bool {
        !parked || hoverRevealed || pinnedOpen
    }

    /// Decide what clicking the bar's hand button does.
    ///
    /// @param visibleOnActiveSpace - Card window is visible on the user's current Space.
    /// @param tucked - Card is currently tucked behind the Explainer.
    /// @param parked - Card's saved position is parked partly off-screen.
    /// @param shownInFull - Whole card is currently expanded on screen ({@link isShownInFull}).
    /// @param summoned - Card was summoned away from its stage Space.
    /// @param stageElsewhere - The Explainer or Note the question belongs to is on another Space.
    static func handButtonAction(visibleOnActiveSpace: Bool, tucked: Bool, parked: Bool,
                                 shownInFull: Bool, summoned: Bool, stageElsewhere: Bool) -> HandButtonAction {
        let onStageHere = visibleOnActiveSpace && !tucked
        if !onStageHere {
            return .show(summon: stageElsewhere, pinOpen: parked)
        }
        if parked {
            return shownInFull ? (summoned && stageElsewhere ? .returnToStage : .collapseParked) : .revealParked
        }
        if summoned && stageElsewhere {
            return .returnToStage
        }
        return .putAway
    }

    /// Advance hover-reveal state for a parked card on each frame check.
    ///
    /// When `pinnedOpen` is true (opened via strip click or hand button), hover never collapses the card.
    static func nextHoverState(parked: Bool, pinnedOpen: Bool, hoverRevealed: Bool, revealArmed: Bool,
                               onStrip: Bool, onExpandedCard: Bool) -> (hoverRevealed: Bool, revealArmed: Bool) {
        guard parked else { return (false, revealArmed) }
        if pinnedOpen { return (true, true) }
        if hoverRevealed {
            return (onExpandedCard, revealArmed)
        }
        let nextArmed = revealArmed || !onStrip
        return (nextArmed && onStrip, nextArmed)
    }
}
