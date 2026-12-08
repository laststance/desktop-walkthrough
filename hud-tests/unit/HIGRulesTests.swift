// Unit tests of hud/HIGRules.swift (issue #2, Later HIG additions to the HUD):
// - Menu bar NSStatusItem state presentation (U245 to U247)
// - Stop shortcut move, summon-Mirror default, and macOS HIG shortcut conflict detection (U248 to U250)
// - System notifications for out-of-sight / unanswered Prompt cards, safe backend selection, and verb defaults (U251 to U254)
// - System Light/Dark appearance palettes, TUI Mirror protection, and Mermaid theme choice (U255 to U259)
// - Optional Liquid Glass gating and dark dimming scrim on macOS 26+ (U260 to U261)
// - Parked Prompt card strip click and hand-button reveal state machine (U262 to U265)
// Each test is named by observable behavior and asserts hard-coded expected values.
import Foundation

/// U245 to U247: menu bar NSStatusItem SF Symbols, labels, and stop menu item titles.
func menuBarStateRuleTests(_ report: TestReport) {
    report.test("U245", "menu bar status item shows cursor-motionlines symbol and agent name while acting") { expect in
        // Arrange
        let activity: Activity = .performing
        // Act
        let shown = MenuBarStateRule.presentation(activity: activity, stopped: false, hudHidden: false, agentLabel: "Claude")
        // Assert
        expect.equal(shown.symbol, "cursorarrow.motionlines", "SF Symbol while acting")
        expect.equal(shown.statusTitle, "状態：Claude が Mac を操作中", "menu status title while acting")
        expect.equal(shown.accessibilityDescription, "状態：Claude が Mac を操作中", "VoiceOver description")
        expect.equal(shown.stopTitle, "エージェントを停止", "stop menu item title")
        expect.equal(shown.stopEnabled, true, "stop menu item enabled")
    }

    report.test("U246", "stopped state overrides underlying activity in menu bar and switches action to resume") { expect in
        // Arrange
        let activity: Activity = .performing
        // Act
        let shown = MenuBarStateRule.presentation(activity: activity, stopped: true, hudHidden: false, agentLabel: "Antigravity")
        // Assert
        expect.equal(shown.symbol, "stop.circle.fill", "SF Symbol while stopped")
        expect.equal(shown.statusTitle, "状態：停止中", "menu status title while stopped")
        expect.equal(shown.stopTitle, "停止を解除", "clear-stop menu item title")
    }

    report.test("U247", "hidden HUD appends hidden note in menu bar and maps every non-acting activity to a distinct SF Symbol") { expect in
        // Arrange & Act
        let preparing = MenuBarStateRule.presentation(activity: .preparing, stopped: false, hudHidden: true, agentLabel: "Antigravity")
        let waiting = MenuBarStateRule.presentation(activity: .waiting, stopped: false, hudHidden: false)
        let thinking = MenuBarStateRule.presentation(activity: .thinking, stopped: false, hudHidden: false)
        let skill = MenuBarStateRule.presentation(activity: .skill, stopped: false, hudHidden: false)
        let other = MenuBarStateRule.presentation(activity: .other, stopped: false, hudHidden: false)
        // Assert
        expect.equal(preparing.symbol, "ellipsis.circle", "preparing SF Symbol")
        expect.equal(preparing.statusTitle, "状態：Antigravity が次の操作を準備中（HUD 非表示）", "hidden preparing status title")
        expect.equal(waiting.symbol, "pause.circle.fill", "waiting SF Symbol")
        expect.equal(thinking.symbol, "brain", "thinking SF Symbol")
        expect.equal(skill.symbol, "hammer.fill", "skill SF Symbol")
        expect.equal(other.symbol, "gearshape.fill", "other SF Symbol")
    }
}

/// U248 to U250: stop shortcut move, summon-Mirror default, and HIG standard shortcut conflict checks.
func shortcutConflictRuleTests(_ report: TestReport) {
    report.test("U248", "stop shortcut uses Control-Option-Command-S and summon-Mirror defaults to Control-Option-Command-M, neither conflicting with macOS") { expect in
        // Arrange & Act
        let stopConflict = ShortcutConflictRule.standardConflict(
            keyCode: ShortcutConflictRule.stopKeyCode,
            modifiers: ShortcutConflictRule.stopModifiers
        )
        let summonConflict = ShortcutConflictRule.standardConflict(
            keyCode: ShortcutConflictRule.summonMirrorKeyCode,
            modifiers: ShortcutConflictRule.summonMirrorModifiers
        )
        // Assert
        expect.equal(ShortcutConflictRule.stopKeyCode, 1, "stop key code (kVK_ANSI_S)")
        expect.equal(ShortcutConflictRule.stopModifiers, 6400, "stop modifiers (control | option | command)")
        expect.equal(ShortcutConflictRule.stopDisplay, "⌃⌥⌘S", "stop display text")
        expect.equal(ShortcutConflictRule.summonMirrorKeyCode, 46, "summon-Mirror key code (kVK_ANSI_M)")
        expect.equal(ShortcutConflictRule.summonMirrorModifiers, 6400, "summon-Mirror modifiers (control | option | command)")
        expect.equal(ShortcutConflictRule.summonMirrorDisplay, "⌃⌥⌘M", "summon-Mirror display text")
        expect.equal(stopConflict, nil, "no macOS conflict for ⌃⌥⌘S")
        expect.equal(summonConflict, nil, "no macOS conflict for ⌃⌥⌘M")
    }

    report.test("U249", "Control-Option-Command-Period and standard macOS shortcuts are rejected by the recorder") { expect in
        // Arrange
        let oldStopModifiers = ShortcutConflictRule.controlOptionCommand
        // Act
        let oldStop = ShortcutConflictRule.validate(keyCode: ShortcutConflictRule.keyPeriod, modifiers: oldStopModifiers, isModifiersOnly: false)
        let spotlight = ShortcutConflictRule.validate(keyCode: ShortcutConflictRule.keySpace, modifiers: ShortcutConflictRule.cmdFlag, isModifiersOnly: false)
        let quit = ShortcutConflictRule.validate(keyCode: ShortcutConflictRule.keyQ, modifiers: ShortcutConflictRule.cmdFlag, isModifiersOnly: false)
        let screenshot = ShortcutConflictRule.validate(keyCode: ShortcutConflictRule.key4, modifiers: ShortcutConflictRule.shiftFlag | ShortcutConflictRule.cmdFlag, isModifiersOnly: false)
        // Assert
        expect.equal(oldStop, .rejected("macOS 標準と競合"), "⌃⌥⌘. conflicts with HIG Increase screen contrast")
        expect.equal(spotlight, .rejected("macOS 標準と競合"), "⌘Space conflicts with Spotlight")
        expect.equal(quit, .rejected("macOS 標準と競合"), "⌘Q conflicts with Quit")
        expect.equal(screenshot, .rejected("macOS 標準と競合"), "⇧⌘4 conflicts with Screenshot")
    }

    report.test("U250", "recorder rejects bare keys, fixed stop/copy shortcuts, and sibling HUD shortcuts while accepting free chords") { expect in
        // Arrange
        let assigned = [(label: "HUD を隠す", keyCode: 4, modifiers: ShortcutConflictRule.controlOptionCommand, isModifiersOnly: false)]
        // Act
        let bare = ShortcutConflictRule.validate(keyCode: ShortcutConflictRule.keyM, modifiers: ShortcutConflictRule.shiftFlag, isModifiersOnly: false)
        let stopHit = ShortcutConflictRule.validate(keyCode: ShortcutConflictRule.stopKeyCode, modifiers: ShortcutConflictRule.stopModifiers, isModifiersOnly: false)
        let copyHit = ShortcutConflictRule.validate(keyCode: ShortcutConflictRule.copyKeyCode, modifiers: ShortcutConflictRule.copyModifiers, isModifiersOnly: false)
        let siblingHit = ShortcutConflictRule.validate(keyCode: 4, modifiers: ShortcutConflictRule.controlOptionCommand, isModifiersOnly: false, assigned: assigned)
        let freeSummon = ShortcutConflictRule.validate(keyCode: ShortcutConflictRule.summonMirrorKeyCode, modifiers: ShortcutConflictRule.summonMirrorModifiers, isModifiersOnly: false, assigned: assigned)
        let modifierChord = ShortcutConflictRule.validate(keyCode: 999, modifiers: 0b0010_0010, isModifiersOnly: true, assigned: assigned)
        // Assert
        expect.equal(bare, .rejected("修飾キーが必要"), "shift-only key rejected")
        expect.equal(stopHit, .rejected("停止で使用中"), "fixed stop shortcut rejected")
        expect.equal(copyHit, .rejected("コピーで使用中"), "fixed copy shortcut rejected")
        expect.equal(siblingHit, .rejected("HUD を隠すで使用中"), "sibling HUD shortcut rejected")
        expect.equal(freeSummon, .ok, "⌃⌥⌘M accepted")
        expect.equal(modifierChord, .ok, "modifier-only chord accepted")
    }
}

/// U251 to U254: system notification trigger, urgency, safe backend selection, and verb defaults.
func askNotificationRuleTests(_ report: TestReport) {
    report.test("U251", "default prompt answer label uses verb 続ける instead of OK and falls back on blank strings") { expect in
        // Arrange & Act
        let missing = AskNotificationRule.resolvedLabel(nil, fallback: AskNotificationRule.defaultOKLabel)
        let blank = AskNotificationRule.resolvedLabel("   \n ", fallback: AskNotificationRule.defaultOKLabel)
        let custom = AskNotificationRule.resolvedLabel("  実行する ", fallback: AskNotificationRule.defaultOKLabel)
        // Assert
        expect.equal(AskNotificationRule.defaultOKLabel, "続ける", "default OK label is verb 続ける")
        expect.equal(AskNotificationRule.defaultNoLabel, "キャンセル", "default No label is キャンセル")
        expect.equal(missing, "続ける", "nil falls back to 続ける")
        expect.equal(blank, "続ける", "whitespace falls back to 続ける")
        expect.equal(custom, "実行する", "explicit verb label is trimmed and kept")
    }

    report.test("U252", "notification urgency is time-sensitive only when a walkthrough waiter blocks on the answer") { expect in
        // Arrange & Act
        let blocking = AskNotificationRule.urgency(waiterAlive: true)
        let idle = AskNotificationRule.urgency(waiterAlive: false)
        // Assert
        expect.equal(blocking, .timeSensitive, "active waiter uses time-sensitive")
        expect.equal(idle, .active, "no waiter uses active (respects Focus)")
    }

    report.test("U253", "standalone StatusHUD binary without .app bundle uses osascript fallback instead of crashing UNUserNotificationCenter") { expect in
        // Arrange & Act
        let standalone = AskNotificationRule.backend(bundleIdentifier: nil, bundlePathExtension: "")
        let bareWithId = AskNotificationRule.backend(bundleIdentifier: "dev.dw.hud", bundlePathExtension: "")
        let appNoId = AskNotificationRule.backend(bundleIdentifier: nil, bundlePathExtension: "app")
        let bundledApp = AskNotificationRule.backend(bundleIdentifier: "dev.dw.StatusHUD", bundlePathExtension: "app")
        // Assert
        expect.equal(standalone, .osascriptFallback, "unsigned binary without bundle ID uses safe fallback")
        expect.equal(bareWithId, .osascriptFallback, "non-.app executable uses safe fallback")
        expect.equal(appNoId, .osascriptFallback, ".app without bundle ID uses safe fallback")
        expect.equal(bundledApp, .userNotifications, "proper .app bundle with bundle ID uses UNUserNotificationCenter")
    }

    report.test("U254", "prompt notification fires at most once per question after 2 s out of sight or 30 s unanswered") { expect in
        // Arrange & Act
        let transient = AskNotificationRule.shouldNotify(askID: "q1", alreadyNotifiedID: nil, settingOn: true, outOfSightFor: 1.9, unansweredFor: 5.0)
        let outOfSight = AskNotificationRule.shouldNotify(askID: "q1", alreadyNotifiedID: nil, settingOn: true, outOfSightFor: 2.0, unansweredFor: 5.0)
        let alreadySent = AskNotificationRule.shouldNotify(askID: "q1", alreadyNotifiedID: "q1", settingOn: true, outOfSightFor: 10.0, unansweredFor: 40.0)
        let unanswered = AskNotificationRule.shouldNotify(askID: "q2", alreadyNotifiedID: "q1", settingOn: true, outOfSightFor: 0.0, unansweredFor: 30.0)
        let settingOff = AskNotificationRule.shouldNotify(askID: "q2", alreadyNotifiedID: nil, settingOn: false, outOfSightFor: 10.0, unansweredFor: 60.0)
        let noQuestion = AskNotificationRule.shouldNotify(askID: "", alreadyNotifiedID: nil, settingOn: true, outOfSightFor: 10.0, unansweredFor: 60.0)
        // Assert
        expect.equal(transient, false, "brief 1.9 s flicker does not notify")
        expect.equal(outOfSight, true, "2.0 s out of sight triggers notification")
        expect.equal(alreadySent, false, "same question never notifies twice")
        expect.equal(unanswered, true, "30 s unanswered triggers notification for new question")
        expect.equal(settingOff, false, "ask.notify off suppresses notification")
        expect.equal(noQuestion, false, "empty askID never notifies")
    }

    report.test("U266", "osascript fallback inserts -- before user text so leading dashes are never parsed as CLI flags") { expect in
        // Arrange
        let script = "on run argv\nend run"
        // Act
        let args = AskNotificationRule.osascriptArguments(script: script, question: "-e 確認しますか", title: "Claude からの確認", subtitle: "「続ける」／「キャンセル」")
        // Assert
        expect.equal(args, ["-e", script, "--", "-e 確認しますか", "Claude からの確認", "「続ける」／「キャンセル」"], "argv separates options with -- before payload")
    }
}

/// U255 to U259: system Light/Dark appearance palettes, TUI Mirror protection, and Mermaid theme choice.
func appearanceRuleTests(_ report: TestReport) {
    report.test("U255", "appearance helper classifies Light and Dark Aqua and resolves Increase contrast variants") { expect in
        // Arrange & Act & Assert
        expect.equal(AppearanceRule.isDark(appearanceName: "NSAppearanceNameDarkAqua"), true, "DarkAqua is dark")
        expect.equal(AppearanceRule.isDark(appearanceName: "NSAppearanceNameAqua"), false, "Aqua is light")
        expect.equal(AppearanceRule.isDark(appearanceName: nil), true, "nil falls back to dark")
        expect.equal(AppearanceRule.resolvedAppearanceName(isDark: true, increaseContrast: false), "NSAppearanceNameDarkAqua", "dark normal")
        expect.equal(AppearanceRule.resolvedAppearanceName(isDark: true, increaseContrast: true), "NSAppearanceNameAccessibilityHighContrastDarkAqua", "dark high contrast")
        expect.equal(AppearanceRule.resolvedAppearanceName(isDark: false, increaseContrast: false), "NSAppearanceNameAqua", "light normal")
        expect.equal(AppearanceRule.resolvedAppearanceName(isDark: false, increaseContrast: true), "NSAppearanceNameAccessibilityHighContrastAqua", "light high contrast")
    }

    report.test("U256", "reading and floating surfaces switch to light backgrounds in Light Mode and stay opaque under Reduce transparency") { expect in
        // Arrange & Act
        let explainerLight = AppearanceRule.explainerBackground(isDark: false)
        let explainerDark = AppearanceRule.explainerBackground(isDark: true)
        let noteLight = AppearanceRule.noteBackground(isDark: false)
        let settingsLight = AppearanceRule.settingsBackground(isDark: false, reduceTransparency: false)
        let settingsOpaque = AppearanceRule.settingsBackground(isDark: false, reduceTransparency: true)
        let askLight = AppearanceRule.askBackground(isDark: false, reduceTransparency: false)
        let askDark = AppearanceRule.askBackground(isDark: true, reduceTransparency: false)
        // Assert
        expect.equal(explainerLight, .white(0.98), "light explainer background")
        expect.equal(explainerDark, .white(0.07), "dark explainer background")
        expect.equal(noteLight, .white(0.98), "light note background")
        expect.equal(settingsLight, .white(0.96, alpha: 0.97), "light translucent settings background")
        expect.equal(settingsOpaque, .white(0.96, alpha: 1.0), "light opaque settings under Reduce transparency")
        expect.equal(askLight, .white(0.98, alpha: 0.96), "light prompt card background")
        expect.equal(askDark, .white(0.08, alpha: 0.96), "dark prompt card background")
    }

    report.test("U257", "Mirror tint follows Light Mode for the plain feed but stays dark while hosting dark terminal TUI MirrorPage") { expect in
        // Arrange & Act
        let feedLight = AppearanceRule.mirrorTint(isDark: false, isPagedTUI: false, opacity: 0.72, reduceTransparency: false)
        let tuiLight = AppearanceRule.mirrorTint(isDark: false, isPagedTUI: true, opacity: 0.72, reduceTransparency: false)
        let tuiOpaque = AppearanceRule.mirrorTint(isDark: false, isPagedTUI: true, opacity: 0.72, reduceTransparency: true)
        // Assert
        expect.equal(feedLight, .white(0.96, alpha: 0.72), "plain feed uses light tint in Light Mode")
        expect.equal(tuiLight, .white(0.07, alpha: 0.72), "dark TUI Mirror stays dark in Light Mode")
        expect.equal(tuiOpaque, .white(0.07, alpha: 1.0), "Reduce transparency makes TUI Mirror opaque")
    }

    report.test("U258", "Explainer Mermaid theme switches to default in Light Mode for live HUD pages while Handouts always stay dark") { expect in
        // Arrange & Act & Assert
        expect.equal(AppearanceRule.mermaidTheme(isDark: false, isHandout: false), "default", "live HUD Light Mode uses default Mermaid theme")
        expect.equal(AppearanceRule.mermaidTheme(isDark: true, isHandout: false), "dark", "live HUD Dark Mode uses dark Mermaid theme")
        expect.equal(AppearanceRule.mermaidTheme(isDark: false, isHandout: true), "dark", "Handout stays dark even in Light Mode")
    }

    report.test("U259", "Explainer accent and Note heading darken in Light Mode so they stay legible on light panels") { expect in
        // Arrange & Act
        let darkAccent = AppearanceRule.explainAccent(isDark: true, increaseContrast: false)
        let lightAccent = AppearanceRule.explainAccent(isDark: false, increaseContrast: false)
        let lightContrastAccent = AppearanceRule.explainAccent(isDark: false, increaseContrast: true)
        let darkNote = AppearanceRule.noteHeadingColor(isDark: true)
        let lightNote = AppearanceRule.noteHeadingColor(isDark: false)
        // Assert
        expect.isTrue(lightAccent.green < darkAccent.green, found: "\(lightAccent.green) vs \(darkAccent.green)", expected: "darker green in Light Mode")
        expect.isTrue(lightContrastAccent.green < lightAccent.green, found: "\(lightContrastAccent.green) vs \(lightAccent.green)", expected: "even darker green under Light Mode + Increase contrast")
        expect.isTrue(lightNote.green < darkNote.green, found: "\(lightNote.green) vs \(darkNote.green)", expected: "deep amber heading in Light Mode")
    }
}

/// U260 to U261: optional Liquid Glass gating and dark dimming scrim on macOS 26+.
func liquidGlassRuleTests(_ report: TestReport) {
    report.test("U260", "Liquid Glass activates only when opt-in toggle is on, macOS 26+ class exists, and Reduce transparency is off") { expect in
        // Arrange & Act & Assert
        expect.equal(LiquidGlassRule.usesGlass(settingOn: false, macOS26OrLater: true, reduceTransparency: false), false, "off by default")
        expect.equal(LiquidGlassRule.usesGlass(settingOn: true, macOS26OrLater: false, reduceTransparency: false), false, "off on macOS < 26")
        expect.equal(LiquidGlassRule.usesGlass(settingOn: true, macOS26OrLater: true, reduceTransparency: true), false, "falls back under Reduce transparency")
        expect.equal(LiquidGlassRule.usesGlass(settingOn: true, macOS26OrLater: true, reduceTransparency: false, glassClassAvailable: false), false, "off when runtime class missing")
        expect.equal(LiquidGlassRule.usesGlass(settingOn: true, macOS26OrLater: true, reduceTransparency: false, glassClassAvailable: true), true, "active when all prerequisites hold")
    }

    report.test("U261", "Liquid Glass dimming scrim keeps dark backing for legible white text and strengthens for stopped and Increase contrast") { expect in
        // Arrange & Act
        let lowOpacity = LiquidGlassRule.dimmingAlpha(barOpacity: 0.2, stopped: false, increaseContrast: false)
        let defaultOpacity = LiquidGlassRule.dimmingAlpha(barOpacity: 0.72, stopped: false, increaseContrast: false)
        let stoppedAlpha = LiquidGlassRule.dimmingAlpha(barOpacity: 0.4, stopped: true, increaseContrast: false)
        let contrastAlpha = LiquidGlassRule.dimmingAlpha(barOpacity: 0.5, stopped: false, increaseContrast: true)
        let runningTint = LiquidGlassRule.tintRGBA(stopped: false)
        let stoppedTint = LiquidGlassRule.tintRGBA(stopped: true)
        // Assert
        expect.near(lowOpacity, 0.32, within: 0.001, "minimum dimming floor")
        expect.near(defaultOpacity, 0.612, within: 0.001, "calibrated dimming at 0.72 bar opacity")
        expect.near(stoppedAlpha, 0.66, within: 0.001, "stronger red dimming while stopped")
        expect.near(contrastAlpha, 0.72, within: 0.001, "stronger dimming under Increase contrast")
        expect.isTrue(stoppedTint.red > runningTint.red, found: "stopped red \(stoppedTint.red) vs running \(runningTint.red)", expected: "red glass tint while stopped")
    }

    report.test("U267", "Liquid Glass bar corner radius matches thin bars down to 22 pt and caps at 22 pt on tall bars") { expect in
        // Arrange & Act & Assert
        expect.equal(LiquidGlassRule.barCornerRadius(height: 0), 14, "pre-layout zero height falls back to 14")
        expect.equal(LiquidGlassRule.barCornerRadius(height: 22), 11, "22 pt min bar height uses 11 pt radius")
        expect.equal(LiquidGlassRule.barCornerRadius(height: 24), 12, "24 pt Default Layout bar uses 12 pt radius")
        expect.equal(LiquidGlassRule.barCornerRadius(height: 38), 19, "38 pt bar uses 19 pt radius")
        expect.equal(LiquidGlassRule.barCornerRadius(height: 60), 22, "60 pt bar caps at 22 pt radius")
    }
}

/// U262 to U265: parked Prompt card strip click and hand-button reveal state machine.
func parkedPromptRuleTests(_ report: TestReport) {
    report.test("U262", "a parked prompt card counts as shown in full only when hovered or pinned open") { expect in
        // Arrange & Act & Assert
        expect.equal(ParkedPromptRule.isShownInFull(parked: false, hoverRevealed: false, pinnedOpen: false), true, "unparked card is always shown in full")
        expect.equal(ParkedPromptRule.isShownInFull(parked: true, hoverRevealed: false, pinnedOpen: false), false, "parked collapsed strip is not shown in full")
        expect.equal(ParkedPromptRule.isShownInFull(parked: true, hoverRevealed: true, pinnedOpen: false), true, "hover-revealed parked card is shown in full")
        expect.equal(ParkedPromptRule.isShownInFull(parked: true, hoverRevealed: false, pinnedOpen: true), true, "click-pinned parked card is shown in full")
    }

    report.test("U263", "hand button opens a parked collapsed strip in full and collapses a pinned parked card back to its strip") { expect in
        // Arrange & Act
        let openAction = ParkedPromptRule.handButtonAction(
            visibleOnActiveSpace: true, tucked: false, parked: true,
            shownInFull: false, summoned: false, stageElsewhere: false
        )
        let collapseAction = ParkedPromptRule.handButtonAction(
            visibleOnActiveSpace: true, tucked: false, parked: true,
            shownInFull: true, summoned: false, stageElsewhere: false
        )
        // Assert
        expect.equal(openAction, .revealParked, "pressing hand button on collapsed parked strip reveals card")
        expect.equal(collapseAction, .collapseParked, "pressing hand button on expanded parked card collapses back to strip")
    }

    report.test("U264", "hand button summons an out-of-sight card and pins it open when parked, or returns a summoned card to its stage") { expect in
        // Arrange & Act
        let showParkedHidden = ParkedPromptRule.handButtonAction(
            visibleOnActiveSpace: false, tucked: false, parked: true,
            shownInFull: false, summoned: false, stageElsewhere: true
        )
        let raiseTucked = ParkedPromptRule.handButtonAction(
            visibleOnActiveSpace: true, tucked: true, parked: false,
            shownInFull: true, summoned: false, stageElsewhere: false
        )
        let returnStage = ParkedPromptRule.handButtonAction(
            visibleOnActiveSpace: true, tucked: false, parked: true,
            shownInFull: true, summoned: true, stageElsewhere: true
        )
        let putAwayNormal = ParkedPromptRule.handButtonAction(
            visibleOnActiveSpace: true, tucked: false, parked: false,
            shownInFull: true, summoned: false, stageElsewhere: false
        )
        // Assert
        expect.equal(showParkedHidden, .show(summon: true, pinOpen: true), "summons from other Space and pins parked card open")
        expect.equal(raiseTucked, .show(summon: false, pinOpen: false), "raises tucked card above Explainer")
        expect.equal(returnStage, .returnToStage, "returns summoned card to its stage Space")
        expect.equal(putAwayNormal, .putAway, "puts away ordinary on-screen card")
    }

    report.test("U265", "hover leave keeps a click-pinned parked card open while unpinned hover waits until pointer leaves the strip once") { expect in
        // Arrange & Act
        let pinnedAway = ParkedPromptRule.nextHoverState(
            parked: true, pinnedOpen: true, hoverRevealed: true, revealArmed: true,
            onStrip: false, onExpandedCard: false
        )
        let rightAfterPark = ParkedPromptRule.nextHoverState(
            parked: true, pinnedOpen: false, hoverRevealed: false, revealArmed: false,
            onStrip: true, onExpandedCard: true
        )
        let pointerLeft = ParkedPromptRule.nextHoverState(
            parked: true, pinnedOpen: false, hoverRevealed: false, revealArmed: false,
            onStrip: false, onExpandedCard: false
        )
        let pointerReturned = ParkedPromptRule.nextHoverState(
            parked: true, pinnedOpen: false, hoverRevealed: false, revealArmed: true,
            onStrip: true, onExpandedCard: true
        )
        let unpinnedLeft = ParkedPromptRule.nextHoverState(
            parked: true, pinnedOpen: false, hoverRevealed: true, revealArmed: true,
            onStrip: false, onExpandedCard: false
        )
        // Assert
        expect.equal(pinnedAway.hoverRevealed, true, "pinned card stays open when pointer moves away")
        expect.equal(rightAfterPark.hoverRevealed, false, "unarmed hover does not jump open immediately after parking")
        expect.equal(rightAfterPark.revealArmed, false, "remains unarmed while pointer still rests on strip")
        expect.equal(pointerLeft.revealArmed, true, "arms hover once pointer leaves strip")
        expect.equal(pointerReturned.hoverRevealed, true, "armed hover reveals card on strip entry")
        expect.equal(unpinnedLeft.hoverRevealed, false, "unpinned hover collapses when pointer leaves expanded card")
    }
}
