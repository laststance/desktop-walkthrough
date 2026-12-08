// Phase I of the acting check: the preparing label between two stretches of a walkthrough (W29 to
// W33, W57 to W59, W64 to W66, and R7 in Captures.swift), read from the HUD's own objects. The hold after a dw
// action runs on the real clock ({@link ActivityRule.holdSeconds}), about 6 s per stretch.
import AppKit

extension ActingCheck {
    // MARK: I, preparing

    /// W29 to W33, W57 to W59, W64 to W66 and R7: the agent acts, then does other work past the hold, checks
    /// narrow/notch fallbacks, edits its skill, prepares again, handles thinking/narration, keeps
    /// the plate while typing, resumes acting on the next dw action, and stays off preparing without
    /// a bridge.
    func phasePreparing() {
        // Arrange: a turn runs and dw acts; read where the acting plate and the divider are
        Session.busy(true)
        Session.act()
        reach { self.hud.lastActivity == .performing && !self.hud.actingLabel.isHidden }
        finishFade()
        hud.box.layoutSubtreeIfNeeded()
        let actingFrame = hud.actingLabel.frame, divider = hud.divider.frame
        let spokenBefore = spoken.count
        // Act: the newest tool call is other work, newer than that action, and the hold runs out on the real clock
        Session.toolClass("other")
        let preparing = reach(within: ActivityRule.holdSeconds + 3) { self.hud.lastActivity == .preparing && !self.hud.preparingLabel.isHidden }

        // W33. Value: protects=the live preparing label's dots and light run on the HUD's clock while it shows;
        //   fails_when=the preparing label stands still while the setting is on, or the timer does not advance it;
        //   no_claim=frame rate on a real display (the check holds the clock)
        // Act: the check's clock steps from the moment the preparing label appeared
        var w33 = Expectation()
        let appeared = hud.preparingLabel.shownAt
        for moment in [(at: 0.2, dots: 0), (at: 0.4, dots: 1), (at: 0.8, dots: 2)] {
            clock.now = appeared + moment.at
            let dots = reduceMotion ? ActingTiming.dotLimit : moment.dots
            reach(within: 1) { self.hud.preparingLabel.drawn?.dots == dots }
            // Assert
            w33.equal(hud.preparingLabel.drawn?.dots ?? -1, dots, "dots drawn \(moment.at) s after the preparing label appeared")
        }
        report.record("W33", "the live preparing label draws its dots one by one, 0.4 seconds each (three still dots with Reduce motion)", w33)

        // The border's fade out runs to its end before the layout and the screen are read
        finishFade()
        hud.box.layoutSubtreeIfNeeded()

        // W29. Value: protects=a dw action then other work past the hold shows Claude preparing with no border, no
        //   stop button and no badge;
        //   fails_when=the bar keeps acting, falls back to the badge, or leaves the border or 停止 up;
        //   no_claim=real dw commands (the session files stand in for them)
        // Assert
        var w29 = Expectation()
        w29.isTrue(preparing, found: "state \(String(describing: hud.lastActivity)), preparing plate hidden: \(hud.preparingLabel.isHidden)",
                   expected: "preparing, with its plate, within \(ActivityRule.holdSeconds + 3) s")
        w29.equal(hud.preparingLabel.isHidden, false, "preparing plate hidden")
        w29.equal(hud.actingLabel.isHidden, true, "acting plate hidden")
        w29.equal(hud.stopButton.isHidden, true, "stop button hidden")
        w29.equal(hud.stateBadge.isHidden, true, "badge hidden")
        w29.equal(hud.borderTarget, 0, "border wanted")
        w29.equal(bordersOnScreen, 0, "border windows on screen")
        report.record("W29", "a dw action then other work past the six-second hold shows Claude preparing and gives the Mac back: no border, no stop button, no badge", w29)

        // W30. Value: protects="Claude" stays in place from acting to preparing and the divider does not move;
        //   fails_when=the preparing plate or the divider jumps when the state changes;
        //   no_claim=how it looks on screen (R7 reads that)
        // Assert
        var w30 = Expectation()
        w30.near(Double(hud.preparingLabel.frame.minX), Double(actingFrame.minX), within: 0.5, "left end of the preparing plate against the acting plate's")
        w30.near(Double(hud.preparingLabel.frame.width), Double(hud.preparingLabel.plateWidth), within: 0.5, "preparing plate width in the layout")
        w30.equal(hud.divider.frame, divider, "divider while preparing against while acting")
        if let atRest { w30.equal(hud.divider.frame, atRest.divider, "divider while preparing against at rest") }
        report.record("W30", "Claude stays in place from acting to preparing: the plate starts where the acting plate started and the divider does not move", w30)

        // R7: what the screen shows while preparing
        preparingPixels()

        // W31. Value: protects=a bar too narrow for the preparing plate shows the badge その他作業中, and the plate
        //   comes back with the width;
        //   fails_when=the badge says 待機中, the slot is empty, or the plate does not come back;
        //   no_claim=the notch path (same rule input; the VM has no notch, U77 holds the rule)
        // Act: the bar is made too narrow for the plate while preparing
        var w31 = Expectation()
        let narrowed = placeBar(x: home.minX, y: home.minY, width: 700)
        reach(within: 1) { self.hud.preparingLabel.isHidden && !self.hud.stateBadge.isHidden }
        // Assert
        w31.isTrue(narrowed, found: "bar \(hud.panel.frame.width) pt wide", expected: "700 pt after the request")
        w31.equal(hud.preparingLabel.isHidden, true, "preparing plate hidden on a bar of 700 pt")
        w31.equal(hud.stateBadge.isHidden, false, "badge hidden on a bar of 700 pt")
        w31.equal(badgeName, "状態：その他作業中", "badge on a bar of 700 pt while preparing")
        // Act: the bar gets its width back
        placeBar(x: home.minX, y: home.minY, width: home.width)
        let back = reach(within: 1) { !self.hud.preparingLabel.isHidden && self.hud.stateBadge.isHidden }
        // Assert
        w31.isTrue(back, found: "preparing plate hidden: \(hud.preparingLabel.isHidden), badge hidden: \(hud.stateBadge.isHidden)",
                   expected: "the plate back and the badge hidden on a bar of \(home.width) pt")
        report.record("W31", "a bar too narrow for the plate shows the badge その他作業中 while preparing, never 待機中 or an empty slot, and the plate comes back with the width", w31)

        // W64. Value: protects=the preparing plate under the display notch hides and shows the badge その他作業中,
        //   and comes back beside or below the notch (no notch: no hole and the plate stays shown);
        //   fails_when=updatePreparingLabelVisibility ignores notchRect or leaves the slot empty under the notch;
        //   no_claim=a display with a notch when run on a VM without one (U77 holds the rule)
        // Arrange: still preparing on the wide bar at home
        var w64 = Expectation()
        hud.box.layoutSubtreeIfNeeded()
        if let notch = hud.notchRect(), let screen = hud.panel.screen {
            let top = screen.frame.maxY - home.height
            // Horizontal offset of the preparing plate's centre from the bar's left edge
            let plateOffset = hud.screenRect(of: hud.preparingLabel).midX - hud.panel.frame.minX
            // Act: move the bar across the notch so the preparing plate lies under it
            let underX = notch.midX - plateOffset
            placeBar(x: underX, y: top, width: home.width)
            let hiddenUnderNotch = reach(within: 1) { self.hud.preparingLabel.isHidden && !self.hud.stateBadge.isHidden }
            // Assert
            w64.isTrue(hiddenUnderNotch, found: "preparing plate hidden: \(hud.preparingLabel.isHidden), badge hidden: \(hud.stateBadge.isHidden)",
                       expected: "preparing plate hidden and badge shown under the notch")
            w64.equal(hud.preparingLabel.isHidden, true, "preparing plate hidden under the notch")
            w64.equal(hud.stateBadge.isHidden, false, "badge hidden under the notch while preparing")
            w64.equal(badgeName, "状態：その他作業中", "badge under the notch while preparing")
            // Act: move the bar across the notch with the preparing plate clear beside it
            let crossX = notch.minX - 138
            placeBar(x: crossX, y: top, width: home.width)
            let besideNotch = reach(within: 1) { !self.hud.preparingLabel.isHidden && self.hud.stateBadge.isHidden && self.hud.label.hole != nil }
            // Assert
            w64.isTrue(besideNotch, found: "preparing plate hidden: \(hud.preparingLabel.isHidden), badge hidden: \(hud.stateBadge.isHidden), hole: \(String(describing: hud.label.hole))",
                       expected: "preparing plate shown, badge hidden and status hole present beside the notch")
            // Act: the first place again, moved down below the notch
            placeBar(x: underX, y: top - 200, width: home.width)
            let belowNotch = reach(within: 1) { !self.hud.preparingLabel.isHidden && self.hud.stateBadge.isHidden && self.hud.label.hole == nil }
            // Assert
            w64.isTrue(belowNotch, found: "preparing plate hidden: \(hud.preparingLabel.isHidden), badge hidden: \(hud.stateBadge.isHidden), hole: \(String(describing: hud.label.hole))",
                       expected: "preparing plate shown, badge hidden and no status hole below the notch")
            // Restore the bar to home before W32
            placeBar(x: home.minX, y: home.minY, width: home.width)
            reach(within: 1) { !self.hud.preparingLabel.isHidden && self.hud.stateBadge.isHidden && self.hud.label.hole == nil }
            hud.box.layoutSubtreeIfNeeded()
        } else {
            // Assert: a display without a notch
            w64.equal(hud.label.hole == nil, true, "the status line has no hole on a display without a notch")
            w64.equal(hud.preparingLabel.isHidden, false, "preparing plate hidden on a display without a notch")
            w64.equal(hud.stateBadge.isHidden, true, "badge hidden while preparing on a display without a notch")
        }
        report.record("W64", "under the display notch the preparing plate hides and shows the badge その他作業中; beside or below it the plate shows (no notch: no hole)", w64)

        // W32. Value: protects=VoiceOver hears the give-back once when preparing begins and nothing after a skill
        //   edit, preparing again or the end of the turn;
        //   fails_when=no line, a second line or a takeover line is said;
        //   no_claim=real VoiceOver speech (the check holds the voice)
        // Assert: what was said when preparing began
        var w32 = Expectation()
        w32.equal(Array(spoken[spokenBefore...]), [ActingRule.givesBackLine], "lines spoken from acting to preparing")
        let spokenWhilePreparing = spoken.count
        // Act: a skill edit
        Session.toolClass("skill")
        let skill = reach { self.hud.lastActivity == .skill && self.badgeName == "状態：スキル更新中" && !self.hud.stateBadge.isHidden }
        // Assert
        w32.isTrue(skill, found: "state \(String(describing: hud.lastActivity)), badge \(badgeName), badge hidden: \(hud.stateBadge.isHidden)",
                   expected: "the badge スキル更新中 during a skill edit")
        w32.equal(hud.preparingLabel.isHidden, true, "preparing plate hidden during a skill edit")
        // Act: other work again, then the turn ends
        Session.toolClass("other")
        let again = reach { self.hud.lastActivity == .preparing && !self.hud.preparingLabel.isHidden }
        w32.isTrue(again, found: "state \(String(describing: hud.lastActivity)), preparing plate hidden: \(hud.preparingLabel.isHidden)",
                   expected: "Claude preparing again after the skill edit")
        Session.busy(false)
        let waiting = reach { self.hud.lastActivity == .waiting && self.badgeName == "状態：待機中" && !self.hud.stateBadge.isHidden }
        // Assert
        w32.isTrue(waiting, found: "state \(String(describing: hud.lastActivity)), badge \(badgeName)", expected: "the badge 待機中 after the turn ended")
        w32.equal(hud.preparingLabel.isHidden, true, "preparing plate hidden after the turn ended")
        w32.equal(Array(spoken[spokenWhilePreparing...]), [], "lines spoken from preparing to a skill edit, back to preparing, and to waiting")
        report.record("W32", "VoiceOver hears the give-back once when preparing begins, and nothing when a skill edit, preparing again or the end of the turn follows", w32)

        // W57. Value: protects=with a Bridge advertising tools: true and no tool running (and no dw action in this stretch),
        //   the bar draws the 考え中 badge;
        //   fails_when=thinking shows その他作業中 or 待機中 instead of 考え中;
        //   no_claim=real Claude Code tool.run hook timing (the session files stand in for the Bridge)
        Session.toolRunning(false)
        Session.busy(true, tools: true)
        let thinking = reach { self.hud.lastActivity == .thinking && self.badgeName == "状態：考え中" && !self.hud.stateBadge.isHidden }
        var w57 = Expectation()
        w57.isTrue(thinking, found: "state \(String(describing: hud.lastActivity)), badge \(badgeName), badge hidden: \(hud.stateBadge.isHidden)",
                   expected: "the badge 考え中 while a turn runs with tools: true and no tool-running file")
        w57.equal(hud.stopButton.isHidden, true, "stop button hidden while thinking")
        w57.equal(hud.actingLabel.isHidden, true, "acting plate hidden while thinking")
        w57.equal(hud.preparingLabel.isHidden, true, "preparing plate hidden while thinking")
        report.record("W57", "with tools: true and no tool call running, the bar draws the badge 考え中", w57)

        // W58. Value: protects=a narration (dw say) with no tool call running holds acting for 6 s then shows Claude preparing,
        //   and on a narrow bar shows 考え中 while no tool runs and settles to その他作業中 after 2 s once a tool runs;
        //   fails_when=narration without tool-running stays stuck on acting, skips the 6 s hold, flips the narrow-bar badge before 2 s, or fails to settle;
        //   no_claim=how long the model itself takes to respond
        Session.narrate()
        let narratedActing = reach { self.hud.lastActivity == .performing && !self.hud.actingLabel.isHidden }
        let narratedPreparing = reach(within: ActivityRule.holdSeconds + 3) { self.hud.lastActivity == .preparing && !self.hud.preparingLabel.isHidden }
        // Narrow bar while preparing with no tool running -> 考え中; brief tool call (< 2 s) stays 考え中; after 2 s settles to その他作業中
        let narrowedForThink = placeBar(x: home.minX, y: home.minY, width: 700)
        let narrowThinkBadge = reach(within: 1) { self.hud.preparingLabel.isHidden && !self.hud.stateBadge.isHidden && self.badgeName == "状態：考え中" }
        Session.toolRunning(true)
        spin(0.8)
        let badgeBeforeSettle = badgeName
        let narrowOtherBadge = reach(within: ActivityRule.settleSeconds + 2) { self.badgeName == "状態：その他作業中" }
        Session.toolRunning(false)
        placeBar(x: home.minX, y: home.minY, width: home.width)
        reach(within: 1) { !self.hud.preparingLabel.isHidden && self.hud.stateBadge.isHidden }
        var w58 = Expectation()
        w58.isTrue(narratedActing, found: "acting reached after narrate: \(narratedActing)", expected: "acting after dw say")
        w58.isTrue(narratedPreparing, found: "preparing reached 6 s after narrate: \(narratedPreparing)", expected: "Claude preparing 6 s after dw say with no tool running")
        w58.isTrue(narrowedForThink && narrowThinkBadge, found: "narrowed=\(narrowedForThink), badge=\(badgeName)", expected: "badge 状態：考え中 on narrow bar while preparing with no tool running")
        w58.equal(badgeBeforeSettle, "状態：考え中", "narrow badge 1 s after tool starts (must wait out 2 s settle)")
        w58.isTrue(narrowOtherBadge, found: "narrow badge with tool running settled after 2 s: \(narrowOtherBadge)", expected: "badge 状態：その他作業中 on narrow bar after 2 s settle")
        report.record("W58", "a narration with no tool running shows Claude preparing after 6 s, and a narrow bar settles 考え中 -> その他作業中 after 2 s", w58)

        // W66. Value: protects=typing in the Mirror while preparing keeps the Claude preparing plate
        //   (preparing does not claim the Mac, so typing neither hides the plate nor triggers a handoff);
        //   fails_when=typing hides preparingLabel, shows the stop button or badge, or speaks a takeover when typing ends;
        //   no_claim=real keystrokes in the Mirror WebView (input.stringValue drives updateTypingFlag, as in W7)
        // Arrange: still preparing on the wide bar, preparing plate visible
        var w66 = Expectation()
        let spokenBeforeTyping = spoken.count
        // Act: leave a draft in the Mirror message box, as in W7
        hud.input.stringValue = "a draft"
        let typingWhilePreparing = reach { exists(typingPath) && self.hud.lastMode == "typing" }
        // Let two refresh ticks pass while typing to confirm nothing hides the plate
        spin(0.5)
        let saidWhenTyping = Array(spoken[spokenBeforeTyping...])
        let spokenBeforeClear = spoken.count
        // Assert: preparing plate stays visible, with no border, acting plate, stop button or badge
        w66.isTrue(typingWhilePreparing, found: "typing file: \(exists(typingPath)), mode \(hud.lastMode)",
                   expected: "the HUD's own typing file and mode typing while preparing")
        w66.equal(hud.lastActivity, .preparing, "state while typing during preparing")
        w66.equal(hud.preparingLabel.isHidden, false, "preparing plate hidden while typing")
        w66.equal(hud.actingLabel.isHidden, true, "acting plate hidden while typing during preparing")
        w66.equal(hud.stopButton.isHidden, true, "stop button hidden while typing during preparing")
        w66.equal(hud.stateBadge.isHidden, true, "badge hidden while typing during preparing")
        w66.equal(hud.borderTarget, 0, "border wanted while typing during preparing")
        w66.equal(bordersOnScreen, 0, "border windows on screen while typing during preparing")
        w66.equal(saidWhenTyping, ["入力中のため、エージェントの画面操作は待機しています"], "lines spoken when typing began while preparing")
        // Act: clear the draft
        hud.input.stringValue = ""
        let typingCleared = reach { !exists(typingPath) && self.hud.lastMode == "running" }
        // Assert: still preparing with the plate shown and no takeover spoken
        w66.isTrue(typingCleared, found: "typing file: \(exists(typingPath)), mode \(hud.lastMode)",
                   expected: "no typing file and mode running after clearing the draft")
        w66.equal(hud.lastActivity, .preparing, "state after typing ended during preparing")
        w66.equal(hud.preparingLabel.isHidden, false, "preparing plate hidden after typing ended")
        w66.equal(hud.borderTarget, 0, "border wanted after typing ended during preparing")
        w66.equal(bordersOnScreen, 0, "border windows on screen after typing ended during preparing")
        w66.equal(Array(spoken[spokenBeforeClear...]), ["The acting check is running"], "lines spoken when typing ended during preparing")
        report.record("W66", "typing in the Mirror while preparing keeps the Claude preparing plate, with no border, stop button, badge or handoff spoken", w66)

        // W59. Value: protects=after Claude preparing, the next dw action brings back the border, the acting plate
        //   and 停止, hides the preparing plate, and VoiceOver says the takeover;
        //   fails_when=preparing stays stuck, the border or 停止 stays hidden, or VoiceOver misses the takeover;
        //   no_claim=real dw commands (Session.act stands in for them)
        // Arrange: preparing plate is visible and the Mac is the user's (no border, no stop button)
        var w59 = Expectation()
        let spokenBeforeTakeover = spoken.count
        // Act: dw acts again on the screen
        Session.act()
        let actingAgain = reach { self.hud.lastActivity == .performing && !self.hud.actingLabel.isHidden }
        finishFade()
        hud.box.layoutSubtreeIfNeeded()
        // Assert: border, acting plate, 停止 and VoiceOver takeover are all back, and the preparing plate is gone
        w59.isTrue(actingAgain, found: "state \(String(describing: hud.lastActivity)), acting plate hidden: \(hud.actingLabel.isHidden)",
                   expected: "performing with the acting plate shown after dw acts during preparing")
        w59.equal(hud.actingLabel.isHidden, false, "acting plate hidden after dw action")
        w59.equal(hud.preparingLabel.isHidden, true, "preparing plate hidden after dw action")
        w59.equal(hud.stopButton.isHidden, false, "stop button hidden after dw action")
        w59.equal(hud.stopButton.attributedTitle.string.trimmingCharacters(in: .whitespaces), "停止", "stop button title after dw action")
        w59.equal(hud.stateBadge.isHidden, true, "badge hidden after dw action")
        w59.equal(hud.borderTarget, 1, "border wanted after dw action")
        w59.equal(bordersOnScreen, NSScreen.screens.count, "border windows on screen after dw action")
        w59.equal(borders.map { Double($0.alphaValue) }, borders.map { _ in 1 }, "border windows' opacity after dw action")
        w59.equal(Array(spoken[spokenBeforeTakeover...]), [ActingRule.takesLine], "lines spoken from preparing to acting")
        report.record("W59", "after Claude preparing, the next dw action brings back the border, the acting plate and 停止, and VoiceOver says the takeover", w59)

        // End the turn cleanly before testing the no-bridge path
        Session.busy(false, tools: true)
        reach { self.hud.lastActivity == .waiting && self.badgeName == "状態：待機中" && self.hud.borderTarget == 0 }
        finishFade()

        // W65. Value: protects=a HUD without the bridge (bridge/state.json absent, modBusy == nil) never shows
        //   Claude preparing after a dw action, falling back to the その他作業中 badge once the hold ends;
        //   fails_when=HUD.currentActivity stops passing bridge: modBusy != nil to ActivityRule.step or syncModState
        //   leaves a stale modBusy when bridge/state.json is missing;
        //   no_claim=waiting out the full 15 s no-bridge recency window on the real clock (stamps are aged past 15 s
        //   once performing is reached, then the real 6 s hold runs out)
        // Arrange: age prior stamps past the 15 s no-bridge window and remove bridge/state.json
        var w65 = Expectation()
        Session.ageActivityStamps(by: 20)
        Session.noBridge()
        let disconnected = reach { self.hud.modBusy == nil && self.hud.lastActivity == .other }
        // Act: dw acts while no bridge is connected
        Session.act()
        let actedWithoutBridge = reach { self.hud.lastActivity == .performing && !self.hud.actingLabel.isHidden && self.hud.modBusy == nil }
        finishFade()
        // Age the action stamp past 15 s so rawActivity returns .other and the real 6 s hold runs out
        Session.ageActivityStamps(by: 20)
        let holdEnded = reach(within: ActivityRule.holdSeconds + 3) { self.hud.lastActivity != .performing }
        finishFade()
        // Wait two more refresh ticks to confirm preparing never appears
        spin(0.6)
        // Assert: past the hold without a bridge, the bar shows その他作業中, never Claude preparing
        w65.isTrue(disconnected, found: "modBusy=\(String(describing: hud.modBusy)), state=\(String(describing: hud.lastActivity))",
                   expected: "modBusy nil and state other with bridge/state.json absent")
        w65.isTrue(actedWithoutBridge, found: "state \(String(describing: hud.lastActivity)), acting plate hidden: \(hud.actingLabel.isHidden), modBusy: \(String(describing: hud.modBusy))",
                   expected: "performing with the acting plate shown and no bridge")
        w65.isTrue(holdEnded, found: "state \(String(describing: hud.lastActivity))",
                   expected: "left performing within \(ActivityRule.holdSeconds + 3) s after the action aged out")
        w65.equal(hud.modBusy, nil, "bridge state without bridge/state.json")
        w65.equal(hud.lastActivity, .other, "state past the hold without the bridge")
        w65.equal(hud.preparingLabel.isHidden, true, "preparing plate hidden without the bridge")
        w65.equal(hud.actingLabel.isHidden, true, "acting plate hidden past the hold without the bridge")
        w65.equal(hud.stopButton.isHidden, true, "stop button hidden past the hold without the bridge")
        w65.equal(hud.stateBadge.isHidden, false, "badge hidden past the hold without the bridge")
        w65.equal(badgeName, "状態：その他作業中", "badge past the hold without the bridge")
        w65.equal(hud.borderTarget, 0, "border wanted past the hold without the bridge")
        w65.equal(bordersOnScreen, 0, "border windows on screen past the hold without the bridge")
        report.record("W65", "a HUD without the bridge never shows Claude preparing after a dw action: past the hold it shows the badge その他作業中", w65)

        // Restore bridge state at rest so phaseLayout() starts in waiting
        Session.busy(false)
        reach { self.hud.modBusy == false && self.hud.lastActivity == .waiting && self.badgeName == "状態：待機中" }
    }
}
