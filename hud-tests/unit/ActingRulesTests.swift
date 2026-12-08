// Unit tests of hud/ActingRules.swift: the label's dots and band (U1 to U8), the end of the bar
// (U9, U10), what shows and what is said while the walkthrough acts (U18 to U21), and which state
// the bar shows between two stretches of a walkthrough (U71 to U77).
// Each test is named by what the user sees and compares with hard-coded values.
import Foundation

/// U1 to U8: how the acting label's dots and light run.
func actingTimingTests(_ report: TestReport) {
    report.test("U1", "the acting label starts with no dots and gains one every 0.4 seconds up to three") { expect in
        // Arrange
        let moments = [0.0, 0.4, 0.8, 1.2]
        // Act
        let dots = moments.map { ActingTiming.dotCount(elapsed: $0) }
        // Assert
        expect.equal(dots, [0, 1, 2, 3], "dots at 0, 0.4, 0.8 and 1.2 s")
    }

    report.test("U2", "the dots start over after the third") { expect in
        // Arrange
        let moments = [1.6, 2.0]
        // Act
        let dots = moments.map { ActingTiming.dotCount(elapsed: $0) }
        // Assert
        expect.equal(dots, [0, 1], "dots at 1.6 and 2.0 s")
    }

    report.test("U3", "a dot does not show before its 0.4 seconds are up, and shows when they are") { expect in
        // Arrange
        let moments = [0.39, 0.79, 1.199, 1.2]
        // Act
        let dots = moments.map { ActingTiming.dotCount(elapsed: $0) }
        // Assert
        expect.equal(dots, [0, 1, 2, 3], "dots at 0.39, 0.79, 1.199 and 1.2 s")
    }

    report.test("U4", "the light enters before the first letter and is at the middle halfway through a pass") { expect in
        // Arrange
        let start = 0.0, halfway = 0.6
        // Act
        let entering = ActingTiming.bandCentre(elapsed: start)
        let middle = ActingTiming.bandCentre(elapsed: halfway)
        // Assert
        expect.near(entering ?? .nan, -0.21, within: 1e-9, "band centre at 0 s")
        expect.near(middle ?? .nan, 0.5, within: 1e-9, "band centre at 0.6 s")
    }

    report.test("U5", "nothing is lit between two passes") { expect in
        // Arrange
        let afterThePass = 1.2, beforeTheNext = 2.19, resting = 1.7
        // Act
        let first = ActingTiming.bandCentre(elapsed: afterThePass)
        let second = ActingTiming.bandCentre(elapsed: beforeTheNext)
        let light = ActingTiming.light(at: 0.5, elapsed: resting)
        // Assert
        expect.isTrue(first == nil, found: "band centre at 1.2 s: \(String(describing: first))", expected: "nil")
        expect.isTrue(second == nil, found: "band centre at 2.19 s: \(String(describing: second))", expected: "nil")
        expect.near(light, 0, within: 1e-9, "light on the middle letter at 1.7 s")
    }

    report.test("U6", "a new pass starts every 2.2 seconds") { expect in
        // Arrange
        let secondStart = 2.2, secondHalfway = 2.8
        // Act
        let entering = ActingTiming.bandCentre(elapsed: secondStart)
        let middle = ActingTiming.bandCentre(elapsed: secondHalfway)
        // Assert
        expect.near(entering ?? .nan, -0.21, within: 1e-9, "band centre at 2.2 s")
        expect.near(middle ?? .nan, 0.5, within: 1e-9, "band centre at 2.8 s")
    }

    report.test("U7", "a letter under the middle of the band is fully lit and one 0.21 of the label away is not") { expect in
        // Arrange
        let halfway = 0.6
        // Act
        let under = ActingTiming.light(at: 0.5, elapsed: halfway)
        let away = ActingTiming.light(at: 0.71, elapsed: halfway)
        let between = ActingTiming.light(at: 0.605, elapsed: halfway)
        // Assert
        expect.near(under, 1, within: 1e-9, "light at 0.5")
        expect.near(away, 0, within: 1e-9, "light at 0.71")
        expect.near(between, 0.5, within: 1e-9, "light at 0.605")
    }

    report.test("U8", "the label stands still under Reduce motion and when its setting is off") { expect in
        // Arrange
        let cases: [(settingOn: Bool, reduceMotion: Bool)] = [(true, true), (false, false), (true, false)]
        // Act
        let animates = cases.map { ActingTiming.animates(settingOn: $0.settingOn, reduceMotion: $0.reduceMotion) }
        // Assert
        expect.equal(animates, [false, false, true], "animates with Reduce motion, with the setting off, with neither")
    }
}

/// U9 and U10: the end of the bar keeps one width, and a narrow bar leaves the label out.
func trailingSlotTests(_ report: TestReport) {
    report.test("U9", "the label is left out when the status line would get under 200 points") { expect in
        // Arrange
        let plate = 145.0
        // Act
        let atTheLimit = TrailingSlot.labelFits(barWidth: 734, plateWidth: plate)
        let onePointLess = TrailingSlot.labelFits(barWidth: 733, plateWidth: plate)
        // Assert
        expect.equal(atTheLimit, true, "fits on a bar of 734 pt")
        expect.equal(onePointLess, false, "fits on a bar of 733 pt")
    }

    report.test("U10", "the end of the bar has one width whatever the state") { expect in
        // Arrange
        let textWidth = 124.28
        // Act
        let plate = TrailingSlot.plateWidth(textWidth: textWidth)
        let withLabel = TrailingSlot.width(plateWidth: 145, labelFits: true)
        let withoutLabel = TrailingSlot.width(plateWidth: 145, labelFits: false)
        let shortPlate = TrailingSlot.width(plateWidth: 30, labelFits: true)
        // Assert
        expect.near(plate, 145, within: 1e-9, "plate for a text of 124.28 pt")
        expect.near(withLabel, 241, within: 1e-9, "slot with the label")
        expect.near(withoutLabel, 132, within: 1e-9, "slot without the label")
        expect.near(shortPlate, 132, within: 1e-9, "slot with a plate of 30 pt")
    }
}

/// U18 to U21: every cue agrees about who has the Mac.
func actingRuleTests(_ report: TestReport) {
    report.test("U18", "neither the border nor the label shows while the user types in the Mirror") { expect in
        // Arrange
        let acting = true
        // Act
        let borderWhileTyping = ActingRule.showsBorder(performing: acting, typing: true, hudHidden: false, settingOn: true)
        let border = ActingRule.showsBorder(performing: acting, typing: false, hudHidden: false, settingOn: true)
        let borderWhileHidden = ActingRule.showsBorder(performing: acting, typing: false, hudHidden: true, settingOn: true)
        let borderSwitchedOff = ActingRule.showsBorder(performing: acting, typing: false, hudHidden: false, settingOn: false)
        let labelWhileTyping = ActingRule.showsLabel(performing: acting, typing: true, fits: true, underNotch: false)
        let label = ActingRule.showsLabel(performing: acting, typing: false, fits: true, underNotch: false)
        let labelWithoutRoom = ActingRule.showsLabel(performing: acting, typing: false, fits: false, underNotch: false)
        let labelUnderNotch = ActingRule.showsLabel(performing: acting, typing: false, fits: true, underNotch: true)
        let labelAtRest = ActingRule.showsLabel(performing: false, typing: false, fits: true, underNotch: false)
        let handoffs = [ActingRule.handoff(performing: true, typing: false), ActingRule.handoff(performing: true, typing: true),
                        ActingRule.handoff(performing: false, typing: false)]
        // Assert
        expect.equal([borderWhileTyping, border, borderWhileHidden, borderSwitchedOff], [false, true, false, false],
                     "border while typing, acting, hidden, switched off")
        expect.equal([labelWhileTyping, label, labelWithoutRoom, labelUnderNotch, labelAtRest], [false, true, false, false, false],
                     "label while typing, acting, without room, under the notch, at rest")
        expect.equal(handoffs, [true, false, false], "the agent has the Mac while acting, while the user types, at rest")
    }

    report.test("U19", "with Increase contrast the label is white at rest") { expect in
        // Arrange
        let contrast = true
        // Act
        let white = ActingTiming.restingColour(increaseContrast: contrast)
        let dim = ActingTiming.restingColour(increaseContrast: false)
        // Assert
        expect.equal([white.red, white.green, white.blue], [255, 255, 255], "resting colour with Increase contrast")
        expect.equal([dim.red, dim.green, dim.blue], [150, 159, 180], "resting colour without it")
    }

    report.test("U20", "the plate hides when any part of it lies under the notch or within 10 points of it, and shows below it") { expect in
        // Arrange
        let notch = CGRect(x: 771.5, y: 1085, width: 185, height: 32)
        func under(x: Double, y: Double) -> Bool {
            ActingRule.underNotch(plate: CGRect(x: x, y: y, width: 145, height: 36), notch: notch, margin: 10)
        }
        // Act
        let endsAtTheMargin = under(x: 616.5, y: 1081)
        let reachesIntoTheMargin = under(x: 617, y: 1081)
        let startsAtTheMargin = under(x: 966.5, y: 1081)
        let startsInTheMargin = under(x: 966, y: 1081)
        let inside = under(x: 800, y: 1081)
        let below = under(x: 800, y: 1000)
        // Assert
        expect.equal([endsAtTheMargin, reachesIntoTheMargin, startsAtTheMargin, startsInTheMargin, inside, below],
                     [false, true, false, true, true, false],
                     "under the notch: ending at the margin, reaching into it, starting at it, starting in it, inside, below it")
    }

    report.test("U21", "VoiceOver hears one line per change: the handoff each way, and the takeover first when typing ends while the agent acts") { expect in
        // Arrange
        let typing = "入力中のため、エージェントの画面操作は待機しています", narration = "Safari を開きます"
        let cases: [(before: Bool, after: Bool, modeLine: String?)] = [
            (false, true, nil), (true, false, nil), (true, true, nil), (false, false, nil),
            (true, false, typing), (false, true, narration), (false, true, ""), (false, false, typing), (false, false, ""),
        ]
        // Act
        let lines = cases.map { ActingRule.spokenLine(before: $0.before, after: $0.after, modeLine: $0.modeLine) ?? "nothing" }
        // Assert
        expect.equal(lines, [
            "Claude が Mac を操作します", "Claude の操作が終わりました", "nothing", "nothing",
            "入力中のため、エージェントの画面操作は待機しています", "Claude が Mac を操作します。Safari を開きます", "Claude が Mac を操作します",
            "入力中のため、エージェントの画面操作は待機しています", "nothing",
        ], "lines for: taking, giving back, no change while acting, no change at rest; typing takes the Mac away, typing ends while acting (with and without a status line), a mode changes at rest (with and without a line)")
    }
}

/// U71 to U77: between two stretches of a walkthrough the bar says Claude is preparing, not
/// その他作業中, and nowhere else.
func activityRuleTests(_ report: TestReport) {
    /// The moment of the last dw action in every test below.
    let actedAt = Date(timeIntervalSinceReferenceDate: 0)

    // Value: protects=other work 6 s after a dw action shows "Claude preparing" instead of ⚙ その他作業中;
    //   fails_when=the bar falls back to その他作業中, or keeps saying Claude using Mac, once the hold ends;
    //   no_claim=that the HUD calls the rule (W29 does)
    report.test("U71", "the bar says Claude preparing once the six-second hold after a dw action ends") { expect in
        // Arrange
        let now = actedAt.addingTimeInterval(6.0)
        // Act
        let step = ActivityRule.step(raw: .other, lastPerformingAt: actedAt, now: now, bridge: true)
        // Assert
        expect.equal(step.shown, .preparing, "state 6.0 s after a dw action")
        expect.equal(step.lastPerformingAt, actedAt, "the dw action is kept")
    }

    // Value: protects=the hold after a dw action is as before: Claude using Mac, the border and 停止 stay for 6 s;
    //   fails_when=the preparing state cuts the hold short, for other work or for a skill edit;
    //   no_claim=none beyond protects
    report.test("U72", "the bar still says Claude using Mac within six seconds of a dw action") { expect in
        // Arrange
        let now = actedAt.addingTimeInterval(5.9)
        // Act
        let other = ActivityRule.step(raw: .other, lastPerformingAt: actedAt, now: now, bridge: true).shown
        let skill = ActivityRule.step(raw: .skill, lastPerformingAt: actedAt, now: now, bridge: true).shown
        let acting = ActivityRule.step(raw: .performing, lastPerformingAt: actedAt, now: now, bridge: true)
        // Assert
        expect.equal([other, skill], [.performing, .performing], "other work and a skill edit 5.9 s after a dw action")
        expect.equal(acting.shown, .performing, "a dw action")
        expect.equal(acting.lastPerformingAt, now, "a dw action is remembered at its own moment")
    }

    // Value: protects=work with no dw action since the last wait or stop still says ⚙ その他作業中;
    //   fails_when=plain work outside a walkthrough is shown as Claude preparing;
    //   no_claim=none beyond protects
    report.test("U73", "plain work with no dw action since the last wait still says その他作業中") { expect in
        // Arrange
        let now = actedAt.addingTimeInterval(60)
        // Act
        let step = ActivityRule.step(raw: .other, lastPerformingAt: nil, now: now, bridge: true)
        // Assert
        expect.equal(step.shown, .other, "state of other work with no dw action")
        expect.equal(step.lastPerformingAt, nil, "no dw action is made up")
    }

    // Value: protects=a skill edit in the middle of a walkthrough shows スキル更新中, and other work after it is
    //   Claude preparing again;
    //   fails_when=the skill edit forgets the dw action, so the next preparation reads その他作業中;
    //   no_claim=none beyond protects
    report.test("U74", "after a skill edit mid-walkthrough the bar goes back to Claude preparing") { expect in
        // Arrange
        let acted = ActivityRule.step(raw: .performing, lastPerformingAt: nil, now: actedAt, bridge: true)
        // Act
        let skill = ActivityRule.step(raw: .skill, lastPerformingAt: acted.lastPerformingAt, now: actedAt.addingTimeInterval(10), bridge: true)
        let other = ActivityRule.step(raw: .other, lastPerformingAt: skill.lastPerformingAt, now: actedAt.addingTimeInterval(20), bridge: true)
        // Assert
        expect.equal([acted.shown, skill.shown, other.shown], [.performing, .skill, .preparing],
                     "a dw action, a skill edit 10 s later, other work 20 s later")
    }

    // Value: protects=a wait (待機中) or a stop ends the stretch: other work after either says ⚙ その他作業中;
    //   fails_when=the dw action survives a wait or a stop, so the next turn's plain work reads Claude preparing;
    //   no_claim=that the bridge reports the end of a turn as a wait (the bridge's own tests do)
    report.test("U75", "a wait or a stop ends the walkthrough stretch: plain work after it says その他作業中") { expect in
        // Arrange
        let later = actedAt.addingTimeInterval(30), after = actedAt.addingTimeInterval(40)
        // Act
        let waited = ActivityRule.step(raw: .waiting, lastPerformingAt: actedAt, now: later, bridge: true)
        let afterWait = ActivityRule.step(raw: .other, lastPerformingAt: waited.lastPerformingAt, now: after, bridge: true)
        let stopped = ActivityRule.step(raw: .stopped, lastPerformingAt: actedAt, now: later, bridge: true)
        let afterStop = ActivityRule.step(raw: .other, lastPerformingAt: stopped.lastPerformingAt, now: after, bridge: true)
        // Assert
        expect.equal([waited.shown, afterWait.shown], [.waiting, .other], "a wait, then other work")
        expect.equal([stopped.shown, afterStop.shown], [.stopped, .other], "a stop, then other work")
    }

    // Value: protects=without the bridge (no turns) the bar never says Claude preparing;
    //   fails_when=a HUD without the bridge says Claude preparing for ever after its first dw action;
    //   no_claim=none beyond protects
    report.test("U76", "without the bridge the bar never says Claude preparing") { expect in
        // Arrange
        let now = actedAt.addingTimeInterval(60)
        // Act
        let step = ActivityRule.step(raw: .other, lastPerformingAt: actedAt, now: now, bridge: false)
        // Assert
        expect.equal(step.shown, .other, "state of other work 60 s after a dw action, without the bridge")
    }

    // Value: protects=the preparing plate shows only while preparing, on a bar wide enough, away from the notch,
    //   and typing in the Mirror does not hide it;
    //   fails_when=any of the five rows is inverted;
    //   no_claim=which badge shows in its place (W31 reads that)
    report.test("U77", "the preparing plate shows only while preparing, on a bar wide enough, away from the notch") { expect in
        // Arrange
        let cases: [(preparing: Bool, fits: Bool, underNotch: Bool)] = [
            (true, true, false), (true, false, false), (true, true, true), (false, true, false), (false, false, true),
        ]
        // Act
        let shows = cases.map { ActingRule.showsPreparingLabel(preparing: $0.preparing, fits: $0.fits, underNotch: $0.underNotch) }
        // Assert
        expect.equal(shows, [true, false, false, false, false],
                     "plate while preparing with room, on a narrow bar, under the notch; at rest; at rest on a narrow bar under the notch")
    }

    // Value: protects=AgentIdentity reads DW_AGENT_LABEL and DW_AGENT_APP, trims whitespace, and preserves Claude / Claude Code defaults when unset or blank;
    //   fails_when=unset env stops defaulting to Claude / Claude Code or Antigravity env is ignored;
    //   no_claim=process environment propagation from scripts/dw (verified in scripts/dw-check)
    report.test("U138", "AgentIdentity resolves Antigravity env vars and falls back to Claude / Claude Code when unset or blank") { expect in
        // Arrange & Act
        let fallback = AgentIdentity.fromEnvironment([:])
        let blank = AgentIdentity.fromEnvironment(["DW_AGENT_LABEL": "  \n ", "DW_AGENT_APP": ""])
        let antigravity = AgentIdentity.fromEnvironment(["DW_AGENT_LABEL": " Antigravity ", "DW_AGENT_APP": "Antigravity"])
        // Assert
        expect.equal(fallback, AgentIdentity(label: "Claude", app: "Claude Code"), "unset env falls back to Claude defaults")
        expect.equal(blank, AgentIdentity(label: "Claude", app: "Claude Code"), "blank env falls back to Claude defaults")
        expect.equal(antigravity.label, "Antigravity", "trimmed Antigravity label")
        expect.equal(antigravity.app, "Antigravity", "trimmed Antigravity app")
    }

    // Value: protects=ActingTiming and ActingRule format Antigravity bar words and VoiceOver announcements without changing default Claude strings;
    //   fails_when=Antigravity strings still say Claude or default strings stop saying Claude;
    //   no_claim=real VoiceOver speech output
    report.test("U139", "ActingTiming and ActingRule format Antigravity words and VoiceOver lines while preserving Claude defaults") { expect in
        // Arrange & Act
        let agyActing = ActingTiming.words(for: "Antigravity")
        let agyPreparing = ActingTiming.preparingWords(for: "Antigravity")
        let agyTakes = ActingRule.spokenLine(before: false, after: true, modeLine: "Safari を開きます", agent: "Antigravity")
        let agyGivesBack = ActingRule.spokenLine(before: true, after: false, modeLine: nil, agent: "Antigravity")
        let defaultTakes = ActingRule.spokenLine(before: false, after: true, modeLine: nil)
        // Assert
        expect.equal(agyActing, "Antigravity using Mac", "Antigravity acting words")
        expect.equal(agyPreparing, "Antigravity preparing", "Antigravity preparing words")
        expect.equal(agyTakes, "Antigravity が Mac を操作します。Safari を開きます", "Antigravity VoiceOver takeover + mode line")
        expect.equal(agyGivesBack, "Antigravity の操作が終わりました", "Antigravity VoiceOver hand-back line")
        expect.equal(defaultTakes, "Claude が Mac を操作します", "default VoiceOver takeover stays Claude")
    }

    // Value: protects=TrailingSlot.labelFits enforces the exact 758 vs 759 pt width boundary for the 170 pt Antigravity plate (266 pt slot);
    //   fails_when=a bar of 758 pt shows the Antigravity plate and squeezes status under 200 pt, or 759 pt hides it;
    //   no_claim=system font metric drift (V14 checks actual AppKit plateWidth)
    report.test("U140", "TrailingSlot fits the 170 pt Antigravity plate at 759 pt bar width and hides it at 758 pt") { expect in
        // Arrange: 170 pt plate -> slot = 170 + 8 + 88 = 266 pt; fixedChrome (293) + 266 + minimumStatusWidth (200) = 759 pt
        let agyPlate = 170.0
        // Act
        let slot = TrailingSlot.width(plateWidth: agyPlate, labelFits: true)
        let fitsAt758 = TrailingSlot.labelFits(barWidth: 758, plateWidth: agyPlate)
        let fitsAt759 = TrailingSlot.labelFits(barWidth: 759, plateWidth: agyPlate)
        // Assert
        expect.equal(slot, 266.0, "slot width for 170 pt Antigravity plate")
        expect.equal(fitsAt758, false, "758 pt bar cannot keep 200 pt status width")
        expect.equal(fitsAt759, true, "759 pt bar keeps exactly 200 pt status width")
    }

    // Value: protects=BridgeAckRule requires a matching bridge/ack kind written strictly after the press so Antigravity feed rewrites never trigger false delivery;
    //   fails_when=stale ack, mismatched kind (control vs inbox), or malformed JSON counts as delivered;
    //   no_claim=Claude Code legacy feedPath fallback (unchanged in Pending.swift)
    report.test("U141", "BridgeAckRule accepts only a newer bridge/ack whose kind matches the pending route") { expect in
        // Arrange
        let pressedAt = Date(timeIntervalSinceReferenceDate: 100)
        let afterPress = Date(timeIntervalSinceReferenceDate: 101)
        let beforePress = Date(timeIntervalSinceReferenceDate: 99)
        let inboxAck = "{\"kind\":\"inbox\",\"at\":101000}".data(using: .utf8)
        let controlAck = "{\"kind\":\"control\",\"at\":101000}".data(using: .utf8)
        let corruptAck = "not-json".data(using: .utf8)
        // Act & Assert
        expect.equal(BridgeAckRule.matches(ackData: inboxAck, ackMtime: afterPress, since: pressedAt, expectedKind: "inbox"), true, "newer inbox ack matches message")
        expect.equal(BridgeAckRule.matches(ackData: controlAck, ackMtime: afterPress, since: pressedAt, expectedKind: "inbox"), false, "control ack must not satisfy message")
        expect.equal(BridgeAckRule.matches(ackData: controlAck, ackMtime: afterPress, since: pressedAt, expectedKind: "control"), true, "newer control ack matches stop")
        expect.equal(BridgeAckRule.matches(ackData: inboxAck, ackMtime: beforePress, since: pressedAt, expectedKind: "inbox"), false, "stale ack before press must be rejected")
        expect.equal(BridgeAckRule.matches(ackData: corruptAck, ackMtime: afterPress, since: pressedAt, expectedKind: "inbox"), false, "malformed ack JSON must be rejected")
    }

    // Value: protects=MirrorPage extracts sessionId from the first 512 bytes of mirror-transcript.json even when a multi-byte UTF-8 character straddles byte 512;
    //   fails_when=strict UTF-8 decoding returns nil on a split trailing character and causes MirrorPage to hide the web view;
    //   no_claim=WKWebView rendering of the transcript document (verified in Cua VM visual QA)
    report.test("U142", "MirrorTranscriptHeader extracts sessionId even when byte 512 splits a multi-byte UTF-8 character") { expect in
        // Arrange: pad ASCII to 511 bytes so the 3-byte UTF-8 checkmark (E2 9C 93) starts at byte 511
        let prefix = "{\"v\":1,\"sessionId\":\"conv-utf8-split\",\"text\":\""
        let padCount = 511 - prefix.utf8.count
        let json = prefix + String(repeating: "a", count: padCount) + "✓日本語\"}"
        let first512 = Data(json.utf8.prefix(512))
        // Act
        let strictDecode = String(data: first512, encoding: .utf8)
        let extracted = MirrorTranscriptHeader.sessionId(from: first512)
        // Assert
        expect.isTrue(strictDecode == nil, found: "strictDecode=\(String(describing: strictDecode))", expected: "nil (proving byte 512 splits UTF-8)")
        expect.equal(extracted ?? "", "conv-utf8-split", "extracted sessionId from split-UTF8 512-byte prefix")
    }

    // Value: protects=ActivityRule.raw covers all six running-turn rows (dw action, thinking after dw say, running tool, thinking alone, other tool alone, waiting);
    //   fails_when=any row returns the wrong raw activity;
    //   no_claim=file reading in HUD.swift (verified in hud-acting-check)
    report.test("U143", "ActivityRule.raw distinguishes thinking, running tools, skill edits, waiting and dw actions") { expect in
        // Arrange & Act
        let acting = ActivityRule.raw(stopped: false, busy: true, toolRunning: true, toolClass: "other", actedSinceTool: true, narratedSinceTool: false, recentWithoutBridge: false, askOpen: false)
        let thinking = ActivityRule.raw(stopped: false, busy: true, toolRunning: false, toolClass: "other", actedSinceTool: true, narratedSinceTool: true, recentWithoutBridge: false, askOpen: false)
        let runningOther = ActivityRule.raw(stopped: false, busy: true, toolRunning: true, toolClass: "other", actedSinceTool: false, narratedSinceTool: false, recentWithoutBridge: false, askOpen: false)
        let runningSkill = ActivityRule.raw(stopped: false, busy: true, toolRunning: true, toolClass: "skill", actedSinceTool: false, narratedSinceTool: false, recentWithoutBridge: false, askOpen: false)
        let runningWait = ActivityRule.raw(stopped: false, busy: true, toolRunning: true, toolClass: "waiting", actedSinceTool: false, narratedSinceTool: false, recentWithoutBridge: false, askOpen: false)
        let idle = ActivityRule.raw(stopped: false, busy: false, toolRunning: false, toolClass: "other", actedSinceTool: false, narratedSinceTool: false, recentWithoutBridge: false, askOpen: false)
        let stopped = ActivityRule.raw(stopped: true, busy: true, toolRunning: true, toolClass: "other", actedSinceTool: true, narratedSinceTool: true, recentWithoutBridge: false, askOpen: false)
        // Assert
        expect.equal([acting, thinking, runningOther, runningSkill, runningWait, idle, stopped],
                     [.performing, .thinking, .other, .skill, .waiting, .waiting, .stopped],
                     "raw activities across running, thinking, tool classes, idle and stopped")
    }

    // Value: protects=with an older Bridge (toolRunning == nil), every state matches the pre-issue-15 rule;
    //   fails_when=an older Bridge without tools: true returns .thinking or breaks no-bridge fallback;
    //   no_claim=reading tools: true from state.json (HUD.swift / Mirror.swift)
    report.test("U144", "ActivityRule.raw preserves legacy behavior when toolRunning is nil (older Bridge or no Bridge)") { expect in
        // Arrange & Act
        let legacyNarrated = ActivityRule.raw(stopped: false, busy: true, toolRunning: nil, toolClass: "other", actedSinceTool: false, narratedSinceTool: true, recentWithoutBridge: false, askOpen: false)
        let legacyOther = ActivityRule.raw(stopped: false, busy: true, toolRunning: nil, toolClass: "other", actedSinceTool: false, narratedSinceTool: false, recentWithoutBridge: false, askOpen: false)
        let noBridgeActed = ActivityRule.raw(stopped: false, busy: nil, toolRunning: nil, toolClass: "", actedSinceTool: false, narratedSinceTool: false, recentWithoutBridge: true, askOpen: false)
        let noBridgeAsk = ActivityRule.raw(stopped: false, busy: nil, toolRunning: nil, toolClass: "", actedSinceTool: false, narratedSinceTool: false, recentWithoutBridge: false, askOpen: true)
        let noBridgeIdle = ActivityRule.raw(stopped: false, busy: nil, toolRunning: nil, toolClass: "", actedSinceTool: false, narratedSinceTool: false, recentWithoutBridge: false, askOpen: false)
        // Assert
        expect.equal([legacyNarrated, legacyOther, noBridgeActed, noBridgeAsk, noBridgeIdle],
                     [.performing, .other, .performing, .waiting, .other],
                     "older Bridge and no-Bridge raw states")
    }

    // Value: protects=a brief dw say that began and ended between refreshes counts its 6 s hold from actedAt (performing at 1 s, preparing at 7 s);
    //   fails_when=actedAt is ignored when raw is .thinking, or a stale actedAt from before waiting/stopped leaks into the next turn;
    //   no_claim=how long the model itself takes to respond
    report.test("U145", "ActivityRule.step holds performing for 6 s from actedAt even when the dw say tool call already ended") { expect in
        // Arrange: dw say wrote narration at t=0 and its tool call ended before the refresh
        let sayAt = Date(timeIntervalSinceReferenceDate: 100)
        let prevWait = sayAt.addingTimeInterval(-10)
        // Act: 1 s later (still within 6 s hold), 7 s later (past hold), and after a wait ends the stretch
        let at1s = ActivityRule.step(raw: .thinking, lastPerformingAt: nil, actedAt: sayAt, lastEndedAt: prevWait, now: sayAt.addingTimeInterval(1), bridge: true)
        let at7s = ActivityRule.step(raw: .thinking, lastPerformingAt: at1s.lastPerformingAt, actedAt: sayAt, lastEndedAt: at1s.lastEndedAt, now: sayAt.addingTimeInterval(7), bridge: true)
        let waited = ActivityRule.step(raw: .waiting, lastPerformingAt: at7s.lastPerformingAt, actedAt: sayAt, lastEndedAt: at7s.lastEndedAt, now: sayAt.addingTimeInterval(10), bridge: true)
        let afterWait = ActivityRule.step(raw: .thinking, lastPerformingAt: waited.lastPerformingAt, actedAt: sayAt, lastEndedAt: waited.lastEndedAt, now: sayAt.addingTimeInterval(12), bridge: true)
        // Assert
        expect.equal([at1s.shown, at7s.shown, waited.shown, afterWait.shown],
                     [.performing, .preparing, .waiting, .thinking],
                     "1 s after dw say -> performing, 7 s -> preparing, wait -> waiting, next turn thinking -> thinking")
    }

    // Value: protects=60 s replay at 0.25 s refreshes after a dw say with no tool call shows performing for 6 s (±0.25 s) and preparing for the rest;
    //   fails_when=performing stays stuck for all 60 s or ends early;
    //   no_claim=how long the model itself takes to respond
    report.test("U146", "replayed at 0.25 s refreshes, dw say then 60 s thinking shows performing for 6 s and preparing for the rest") { expect in
        // Arrange
        let t0 = Date(timeIntervalSinceReferenceDate: 200)
        var lastPerforming: Date? = nil
        var lastEnded: Date? = t0.addingTimeInterval(-1)
        var performingTicks = 0
        var preparingTicks = 0
        var firstPreparingAt: Double? = nil
        // Act: 240 refreshes across 60.0 s (0.25 s each)
        for tick in 0..<240 {
            let elapsed = Double(tick) * 0.25
            let now = t0.addingTimeInterval(elapsed)
            let raw = ActivityRule.raw(stopped: false, busy: true, toolRunning: false, toolClass: "other", actedSinceTool: false, narratedSinceTool: true, recentWithoutBridge: false, askOpen: false)
            let step = ActivityRule.step(raw: raw, lastPerformingAt: lastPerforming, actedAt: t0, lastEndedAt: lastEnded, now: now, bridge: true)
            lastPerforming = step.lastPerformingAt
            lastEnded = step.lastEndedAt
            if step.shown == .performing { performingTicks += 1 }
            if step.shown == .preparing {
                preparingTicks += 1
                if firstPreparingAt == nil { firstPreparingAt = elapsed }
            }
        }
        // Assert: ticks 0..23 (0.00..5.75 s) are performing (24 ticks), ticks 24..239 (6.00..59.75 s) are preparing (216 ticks)
        expect.equal(performingTicks, 24, "performing ticks during first 6 s")
        expect.equal(preparingTicks, 216, "preparing ticks during remaining 54 s")
        expect.near(firstPreparingAt ?? -1, 6.0, within: 0.25, "moment preparing starts")
    }

    // Value: protects=short 1 s tool calls alternating with 1 s thinking for 20 s never flicker the badge;
    //   fails_when=ActivityRule.settle switches before 2 s unbroken duration;
    //   no_claim=real macOS display refresh
    report.test("U147", "ActivityRule.settle keeps one badge across 20 s of alternating 1 s tool calls and 1 s thinking") { expect in
        // Arrange
        let t0 = Date(timeIntervalSinceReferenceDate: 300)
        var shown: Activity? = nil
        var differsSince: Date? = nil
        var seen: Set<Activity> = []
        // Act: 80 ticks (20 s at 0.25 s): even seconds thinking, odd seconds other
        for tick in 0..<80 {
            let elapsed = Double(tick) * 0.25
            let raw: Activity = Int(elapsed) % 2 == 0 ? .thinking : .other
            let res = ActivityRule.settle(raw: raw, shown: shown, differsSince: differsSince, now: t0.addingTimeInterval(elapsed))
            shown = res.shown
            differsSince = res.differsSince
            seen.insert(res.shown)
        }
        // Assert
        expect.equal(Array(seen), [.thinking], "badge stays thinking across all 20 s of 1 s bursts")
    }

    // Value: protects=a 3 s tool call switches from thinking to other at 2 s after start, and back to thinking 2 s after ending;
    //   fails_when=the switch occurs early, never occurs, or fails to return 2 s after ending;
    //   no_claim=none beyond protects
    report.test("U148", "ActivityRule.settle switches to other 2 s into a 3 s tool call and back to thinking 2 s after it ends") { expect in
        // Arrange
        let t0 = Date(timeIntervalSinceReferenceDate: 400)
        var shown: Activity? = .thinking
        var differsSince: Date? = nil
        var switchedToOtherAt: Double? = nil
        var switchedBackAt: Double? = nil
        // Act: tool runs from 0.0 s to 3.0 s (raw = .other for ticks 0..<12, then .thinking for ticks 12..<28)
        for tick in 0..<28 {
            let elapsed = Double(tick) * 0.25
            let raw: Activity = elapsed < 3.0 ? .other : .thinking
            let res = ActivityRule.settle(raw: raw, shown: shown, differsSince: differsSince, now: t0.addingTimeInterval(elapsed))
            shown = res.shown
            differsSince = res.differsSince
            if res.shown == .other && switchedToOtherAt == nil { switchedToOtherAt = elapsed }
            if switchedToOtherAt != nil && res.shown == .thinking && switchedBackAt == nil { switchedBackAt = elapsed }
        }
        // Assert
        expect.near(switchedToOtherAt ?? -1, 2.0, within: 0.25, "moment badge switches to other")
        expect.near(switchedBackAt ?? -1, 5.0, within: 0.25, "moment badge returns to thinking (2 s after 3 s end)")
    }

    // Value: protects=stopped, waiting, performing, skill and preparing transitions bypass the 2 s settle delay;
    //   fails_when=urgent or distinct state changes are delayed by settle;
    //   no_claim=none beyond protects
    report.test("U149", "ActivityRule.settle applies stopped, waiting, performing, skill and preparing immediately") { expect in
        // Arrange
        let now = Date(timeIntervalSinceReferenceDate: 500)
        let targets: [Activity] = [.stopped, .waiting, .performing, .skill, .preparing]
        // Act
        let fromThinking = targets.map { ActivityRule.settle(raw: $0, shown: .thinking, differsSince: nil, now: now).shown }
        let fromOther = targets.map { ActivityRule.settle(raw: $0, shown: .other, differsSince: nil, now: now).shown }
        let fromWaitingToThinking = ActivityRule.settle(raw: .thinking, shown: .waiting, differsSince: nil, now: now).shown
        // Assert
        expect.equal(fromThinking, targets, "immediate transitions from thinking")
        expect.equal(fromOther, targets, "immediate transitions from other")
        expect.equal(fromWaitingToThinking, .thinking, "immediate transition from waiting to thinking")
    }

    // Value: protects=a narrow bar showing preparing falls back to 考え中 when no tool runs and その他作業中 when a tool runs (or older Bridge);
    //   fails_when=preparing always shows その他作業中 on a narrow bar regardless of toolRunning;
    //   no_claim=actual AppKit label width layout (verified in hud-acting-check)
    report.test("U150", "ActivityRule.badgeActivity maps preparing to thinking when no tool runs and other when a tool runs") { expect in
        // Arrange & Act
        let prepThinking = ActivityRule.badgeActivity(for: .preparing, toolRunning: false)
        let prepRunning = ActivityRule.badgeActivity(for: .preparing, toolRunning: true)
        let prepLegacy = ActivityRule.badgeActivity(for: .preparing, toolRunning: nil)
        let plainThinking = ActivityRule.badgeActivity(for: .thinking, toolRunning: false)
        let plainSkill = ActivityRule.badgeActivity(for: .skill, toolRunning: true)
        // Assert
        expect.equal([prepThinking, prepRunning, prepLegacy, plainThinking, plainSkill],
                     [.thinking, .other, .other, .thinking, .skill],
                     "narrow-bar badge mapping for preparing (no tool, tool running, legacy) and non-preparing states")
    }

    // Value: protects=a long-running dw action (>6 s) and an older Bridge (toolRunning == nil) keep a full 6 s hold after performing ends;
    //   fails_when=case .performing pins lastPerformingAt to actedAt instead of now so the hold vanishes after a >6 s action;
    //   no_claim=none beyond protects
    report.test("U151", "a long dw action (>6 s) keeps its six-second hold after performing ends") { expect in
        // Arrange: dw front touched activity-action at t=0 and kept running (.performing) through t=8
        let startedAt = Date(timeIntervalSinceReferenceDate: 600)
        let prevWait = startedAt.addingTimeInterval(-10)
        // Act: still performing at t=8, then ends at t=8.25 (.thinking), and passes 6 s hold at t=14.25
        let at8s = ActivityRule.step(raw: .performing, lastPerformingAt: startedAt, actedAt: startedAt, lastEndedAt: prevWait, now: startedAt.addingTimeInterval(8), bridge: true)
        let rightAfter = ActivityRule.step(raw: .thinking, lastPerformingAt: at8s.lastPerformingAt, actedAt: startedAt, lastEndedAt: at8s.lastEndedAt, now: startedAt.addingTimeInterval(8.25), bridge: true)
        let pastHold = ActivityRule.step(raw: .thinking, lastPerformingAt: rightAfter.lastPerformingAt, actedAt: startedAt, lastEndedAt: rightAfter.lastEndedAt, now: startedAt.addingTimeInterval(14.25), bridge: true)
        // Assert
        expect.equal([at8s.shown, rightAfter.shown, pastHold.shown], [.performing, .performing, .preparing],
                     "performing at 8 s, still performing 0.25 s after ending, preparing after 6 s hold")
    }
}

/// U170 to U174, U180: HUD stop re-send rules, `turnId` extraction for `control.jsonl`, and Stop Mirror focus mapping.
func stopControlRuleTests(_ report: TestReport) {
    // Value: protects=pressing the Stop button or stop-only shortcut while bridge/stop is off always starts a stop;
    //   fails_when=first stop press is ignored or resumes while bridge/stop is off;
    //   no_claim=writing bridge/stop or control.jsonl on disk (verified in hud-acting-check W70)
    report.test("U170", "pressing Stop button or shortcut while bridge/stop is off always starts a stop") { expect in
        // Arrange
        let states: [(trigger: StopTrigger, busy: Bool?, acked: Bool)] = [
            (.button, true, false), (.button, false, false), (.button, nil, false),
            (.stopOnly, true, false), (.stopOnly, false, false), (.stopOnly, nil, false),
        ]
        // Act
        let actions = states.map { StopControlRule.action(trigger: $0.trigger, stopOn: false, modBusy: $0.busy, stopAcknowledged: $0.acked) }
        // Assert
        expect.equal(actions, [.stop, .stop, .stop, .stop, .stop, .stop],
                     "button and shortcut while stop is off across busy, idle and no-bridge states")
    }

    // Value: protects=pressing Stop button or shortcut while bridge/stop is on, the turn still runs, and nothing acknowledged the first stop re-sends stop instead of resuming or ignoring;
    //   fails_when=Stop button toggles to resume or Stop shortcut ignores an unacknowledged stop while the turn still runs;
    //   no_claim=bridge ack file polling in Pending.swift (U141 and W70/W71 cover that)
    report.test("U171", "pressing Stop button or shortcut while stop is on, turn still runs, and unacknowledged re-sends stop") { expect in
        // Arrange
        let stopOn = true, modBusy: Bool? = true, stopAcknowledged = false
        // Act
        let buttonAction = StopControlRule.action(trigger: .button, stopOn: stopOn, modBusy: modBusy, stopAcknowledged: stopAcknowledged)
        let shortcutAction = StopControlRule.action(trigger: .stopOnly, stopOn: stopOn, modBusy: modBusy, stopAcknowledged: stopAcknowledged)
        // Assert
        expect.equal(buttonAction, .resendStop, "Stop button re-sends stop when busy and unacknowledged")
        expect.equal(shortcutAction, .resendStop, "Stop shortcut re-sends stop when busy and unacknowledged")
    }

    // Value: protects=once the turn is idle, no bridge is connected, or the first stop was acknowledged, the button still resumes and stop-only shortcuts stay stop-only (ignore);
    //   fails_when=解除 button stays stuck re-sending after ack/idle or shortcut clears a stop by accident;
    //   no_claim=none beyond protects
    report.test("U172", "once the turn is idle, unbridged, or the stop was acknowledged, the button resumes and shortcuts ignore") { expect in
        // Arrange
        let cases: [(busy: Bool?, acked: Bool)] = [(false, false), (false, true), (nil, false), (true, true)]
        // Act
        let buttonActions = cases.map { StopControlRule.action(trigger: .button, stopOn: true, modBusy: $0.busy, stopAcknowledged: $0.acked) }
        let shortcutActions = cases.map { StopControlRule.action(trigger: .stopOnly, stopOn: true, modBusy: $0.busy, stopAcknowledged: $0.acked) }
        // Assert
        expect.equal(buttonActions, [.resume, .resume, .resume, .resume],
                     "button resumes when idle (unacked/acked), no bridge, or already acknowledged")
        expect.equal(shortcutActions, [.ignore, .ignore, .ignore, .ignore],
                     "stop-only shortcut ignores when idle (unacked/acked), no bridge, or already acknowledged")
    }

    // Value: protects=StopControlRule.turnId reads turnId from busy bridge/state.json and returns nil when idle, missing, blank, or invalid JSON;
    //   fails_when=stale turnId leaks from idle state.json or valid busy turnId is dropped;
    //   no_claim=file read timing in HUD.syncModState
    report.test("U173", "StopControlRule.turnId extracts turnId from busy state.json and returns nil when idle, absent, blank, or invalid") { expect in
        // Arrange
        let busyData = "{\"busy\":true,\"turnId\":\"turn-42\"}".data(using: .utf8)
        let idleData = "{\"busy\":false,\"turnId\":\"turn-old\"}".data(using: .utf8)
        let missingData = "{\"busy\":true}".data(using: .utf8)
        let blankData = "{\"busy\":true,\"turnId\":\"   \"}".data(using: .utf8)
        let corruptData = "not-json".data(using: .utf8)
        // Act
        let results = [busyData, idleData, missingData, blankData, corruptData, nil].map { StopControlRule.turnId(from: $0) }
        // Assert
        expect.equal(results, ["turn-42", nil, nil, nil, nil, nil],
                     "turnId from busy, idle, missing-turnId, blank-turnId, corrupt, and nil state.json")
    }

    // Value: protects=StopControlRule.stopRecord includes turnId when non-empty and omits it when nil or blank;
    //   fails_when=control.jsonl stop record drops turnId or emits an empty turnId key;
    //   no_claim=JSONSerialization formatting in appendLine
    report.test("U174", "StopControlRule.stopRecord includes non-empty turnId and omits it when nil or blank") { expect in
        // Arrange & Act
        let withId = StopControlRule.stopRecord(turnId: "turn-99")
        let withoutId = StopControlRule.stopRecord(turnId: nil)
        let withBlank = StopControlRule.stopRecord(turnId: "  \n")
        // Assert
        expect.equal(withId, ["cmd": "stop", "turnId": "turn-99"], "stop record with active turnId")
        expect.equal(withoutId, ["cmd": "stop"], "stop record without turnId")
        expect.equal(withBlank, ["cmd": "stop"], "stop record with blank turnId omits turnId")
    }

    // Value: protects=issues #7 and #28: .stop and .resendStop apply MirrorFocusRule open/focus (or cancel when concealed),
    //   .resume cancels pending focus without opening/focusing, and .ignore returns nil (no Mirror action);
    //   fails_when=.resendStop is misclassified as resume because bridge/stop is already on, or .ignore touches the Mirror;
    //   no_claim=AppKit window ordering (covered by W60 to W63 and W70 to W71 in hud-acting-check)
    report.test("U180", "MirrorFocusRule.stopPlan(for:) maps stop and resendStop to open/focus, resume to cancel-only, and ignore to nil") { expect in
        // Arrange & Act
        let stopClear = MirrorFocusRule.stopPlan(for: .stop, hudHidden: false, mirrorSuspended: false, claudeInFront: false)
        let resendClear = MirrorFocusRule.stopPlan(for: .resendStop, hudHidden: false, mirrorSuspended: false, claudeInFront: false)
        let resendHidden = MirrorFocusRule.stopPlan(for: .resendStop, hudHidden: true, mirrorSuspended: false, claudeInFront: false)
        let resumeClear = MirrorFocusRule.stopPlan(for: .resume, hudHidden: false, mirrorSuspended: false, claudeInFront: false)
        let ignoreClear = MirrorFocusRule.stopPlan(for: .ignore, hudHidden: false, mirrorSuspended: false, claudeInFront: false)
        // Assert
        expect.equal(stopClear, StopMirrorPlan(openMirror: true, focusInput: true, cancelPendingFocus: false),
                     "stop plan for .stop while unconcealed")
        expect.equal(resendClear, StopMirrorPlan(openMirror: true, focusInput: true, cancelPendingFocus: false),
                     "stop plan for .resendStop while unconcealed")
        expect.equal(resendHidden, StopMirrorPlan(openMirror: true, focusInput: false, cancelPendingFocus: true),
                     "stop plan for .resendStop while concealed")
        expect.equal(resumeClear, StopMirrorPlan(openMirror: false, focusInput: false, cancelPendingFocus: true),
                     "stop plan for .resume cancels pending focus without opening or focusing")
        expect.equal(ignoreClear, nil, "stop plan for .ignore performs no Mirror action")
    }
}

/// U232 to U239: follow-ups for settings clamping, hidden-HUD silence/clock reset, turn-boundary hold
/// drop, compact ownership mark, multi-display notches, and notch-safe trailing control layout.
func actingFollowupTests(_ report: TestReport) {
    // Value: protects=hand-edited settings.json values (including 9.2e18, NaN, Infinity) are clamped to slider
    //   bounds on load and formatted without ever trapping Int(_:);
    //   fails_when=clampSlider lets out-of-range numbers through or safeInt/formatters trap on 9.2e18;
    //   no_claim=SettingsStore disk I/O (covered by W27)
    report.test("U232", "SettingsValueRule clamps out-of-range slider values and never traps on 9.2e18, Infinity or NaN") { expect in
        // Arrange: 9.2e18 overflows Int after *100 in formatPercent; 1e19 / -1e19 exceed Int.max / Int.min directly
        let huge = 9.2e18
        let pastIntMax = 1e19
        let pastIntMin = -1e19
        // Act
        let clampedHuge = SettingsValueRule.clampSlider(huge, min: 0.5, max: 8, defaultValue: 2)
        let clampedLow = SettingsValueRule.clampSlider(0.1, min: 0.5, max: 8, defaultValue: 2)
        let clampedNaN = SettingsValueRule.clampSlider(.nan, min: 0.5, max: 8, defaultValue: 2)
        let clampedInf = SettingsValueRule.clampSlider(.infinity, min: 0.5, max: 8, defaultValue: 2)
        let clampedNormal = SettingsValueRule.clampSlider(3.5, min: 0.5, max: 8, defaultValue: 2)
        let intPastMax = SettingsValueRule.safeInt(pastIntMax)
        let intPastMin = SettingsValueRule.safeInt(pastIntMin)
        let intNaN = SettingsValueRule.safeInt(.nan)
        let intNormal = SettingsValueRule.safeInt(42.0)
        let pctHuge = SettingsValueRule.formatPercent(huge)
        let pctNormal = SettingsValueRule.formatPercent(0.95)
        let pctNaN = SettingsValueRule.formatPercent(.nan)
        let sliderHuge = SettingsValueRule.formatSliderValue(pastIntMax, unit: "pt")
        let sliderHalf = SettingsValueRule.formatSliderValue(1.5, unit: "pt")
        let sliderWhole = SettingsValueRule.formatSliderValue(2.0, unit: "pt")
        let jsonHuge = SettingsValueRule.formatJSONNumber(pastIntMax)
        let jsonNaN = SettingsValueRule.formatJSONNumber(.nan)
        let jsonHalf = SettingsValueRule.formatJSONNumber(1.5)
        let jsonWhole = SettingsValueRule.formatJSONNumber(8.0)
        // Assert
        expect.near(clampedHuge, 8, within: 1e-9, "9.2e18 clamped to border max 8")
        expect.near(clampedLow, 0.5, within: 1e-9, "0.1 clamped to border min 0.5")
        expect.near(clampedNaN, 2, within: 1e-9, "NaN falls back to default 2")
        expect.near(clampedInf, 2, within: 1e-9, "Infinity falls back to default 2")
        expect.near(clampedNormal, 3.5, within: 1e-9, "in-range 3.5 preserved")
        expect.isTrue(intPastMax == nil && intPastMin == nil && intNaN == nil,
                      found: "safeInt pastMax=\(String(describing: intPastMax)), pastMin=\(String(describing: intPastMin)), nan=\(String(describing: intNaN))",
                      expected: "all nil without trapping")
        expect.equal(intNormal ?? -1, 42, "safeInt on 42.0")
        expect.isTrue(pctHuge.hasSuffix("%"), found: "formatPercent(9.2e18)=\(pctHuge)", expected: "formatted string ending in %")
        expect.equal(pctNormal, "95%", "formatPercent(0.95)")
        expect.equal(pctNaN, "0%", "formatPercent(NaN)")
        expect.isTrue(sliderHuge.hasSuffix(" pt"), found: "formatSliderValue(1e19)=\(sliderHuge)", expected: "formatted string ending in pt")
        expect.equal(sliderHalf, "1.5 pt", "formatSliderValue(1.5, pt)")
        expect.equal(sliderWhole, "2 pt", "formatSliderValue(2.0, pt)")
        expect.isTrue(jsonHuge != nil && !(jsonHuge ?? "").isEmpty, found: "formatJSONNumber(1e19)=\(String(describing: jsonHuge))", expected: "non-empty number string")
        expect.isTrue(jsonNaN == nil, found: "formatJSONNumber(NaN)=\(String(describing: jsonNaN))", expected: "nil")
        expect.equal(jsonHalf ?? "", "1.5", "formatJSONNumber(1.5)")
        expect.equal(jsonWhole ?? "", "8", "formatJSONNumber(8.0)")
    }

    // Value: protects=hiding the HUD suppresses VoiceOver handoff announcements, give-back queuing, and
    //   hides the acting/preparing plates so re-showing restarts their animation clock;
    //   fails_when=hudHidden is ignored by spokenLine, isGiveBack, showsLabel or showsPreparingLabel;
    //   no_claim=real VoiceOver output
    report.test("U233", "while the HUD is hidden, VoiceOver stays silent and both plates report hidden so re-show restarts the clock") { expect in
        // Arrange & Act
        let spokenTake = ActingRule.spokenLine(before: false, after: true, modeLine: nil, hudHidden: true)
        let spokenGiveBack = ActingRule.spokenLine(before: true, after: false, modeLine: nil, hudHidden: true)
        let spokenMode = ActingRule.spokenLine(before: false, after: false, modeLine: "入力中", hudHidden: true)
        let giveBackHidden = ActingRule.isGiveBack(before: true, after: false, modeLine: nil, hudHidden: true)
        let giveBackVisible = ActingRule.isGiveBack(before: true, after: false, modeLine: nil, hudHidden: false)
        let giveBackWithMode = ActingRule.isGiveBack(before: true, after: false, modeLine: "停止", hudHidden: false)
        let labelHidden = ActingRule.showsLabel(performing: true, typing: false, fits: true, underNotch: false, hudHidden: true)
        let prepHidden = ActingRule.showsPreparingLabel(preparing: true, fits: true, underNotch: false, hudHidden: true)
        // Assert
        expect.isTrue(spokenTake == nil && spokenGiveBack == nil && spokenMode == nil,
                      found: "spoken while hidden: \(String(describing: [spokenTake, spokenGiveBack, spokenMode]))",
                      expected: "all nil")
        expect.equal([giveBackHidden, giveBackVisible, giveBackWithMode], [false, true, false],
                     "isGiveBack: hidden, visible standalone, visible with modeLine")
        expect.equal([labelHidden, prepHidden], [false, false], "acting and preparing plates hidden when HUD is hidden")
    }

    // Value: protects=a queued turn starting within one refresh drops the previous turn's 6 s acting hold
    //   even when no refresh observed .waiting in between;
    //   fails_when=turnChanged carries lastPerformingAt or a previous-turn actedAt into the new turn;
    //   no_claim=state.json parsing (HUD/Mirror)
    report.test("U234", "a new turn starting within one refresh drops the previous turn's six-second acting hold") { expect in
        // Arrange: previous turn acted at t=0, new turn started at t=1.0, refresh runs at t=1.2
        let oldActed = Date(timeIntervalSinceReferenceDate: 1000)
        let newTurnAt = oldActed.addingTimeInterval(1.0)
        let now = oldActed.addingTimeInterval(1.2)
        // Act: new turn is .other or .thinking with old actedAt -> must NOT hold performing;
        //      new turn with a fresh action at t=1.1 -> keeps performing
        let newOther = ActivityRule.step(raw: .other, lastPerformingAt: oldActed, actedAt: oldActed, lastEndedAt: nil,
                                         now: now, bridge: true, turnChanged: true, turnStartedAt: newTurnAt)
        let newThinking = ActivityRule.step(raw: .thinking, lastPerformingAt: oldActed, actedAt: oldActed, lastEndedAt: nil,
                                            now: now, bridge: true, turnChanged: true, turnStartedAt: newTurnAt)
        let freshActed = ActivityRule.step(raw: .thinking, lastPerformingAt: oldActed, actedAt: newTurnAt.addingTimeInterval(0.1),
                                           lastEndedAt: nil, now: now, bridge: true, turnChanged: true, turnStartedAt: newTurnAt)
        // Assert
        expect.equal(newOther.shown, .other, "new turn .other drops previous turn's hold")
        expect.equal(newOther.lastPerformingAt, nil, "new turn clears prior lastPerformingAt")
        expect.equal(newThinking.shown, .thinking, "new turn .thinking drops previous turn's hold")
        expect.equal(freshActed.shown, .performing, "new turn with action at >= turnStartedAt shows performing")
    }

    // Value: protects=the compact ownership mark shows beside the stop button iff the agent has the Mac,
    //   the full plate is hidden, the mark itself is clear of the notch, and the HUD is visible;
    //   fails_when=the compact mark shows alongside the full plate, while typing, under the notch, or while hidden;
    //   no_claim=actual pixel drawing (U240 checks that)
    report.test("U235", "the compact ownership mark shows only while acting when the full plate cannot show") { expect in
        // Arrange & Act
        let narrowActing = ActingRule.showsCompactMark(performing: true, typing: false, labelShown: false, markUnderNotch: false, hudHidden: false)
        let withFullPlate = ActingRule.showsCompactMark(performing: true, typing: false, labelShown: true, markUnderNotch: false, hudHidden: false)
        let whileTyping = ActingRule.showsCompactMark(performing: true, typing: true, labelShown: false, markUnderNotch: false, hudHidden: false)
        let underNotch = ActingRule.showsCompactMark(performing: true, typing: false, labelShown: false, markUnderNotch: true, hudHidden: false)
        let whileHidden = ActingRule.showsCompactMark(performing: true, typing: false, labelShown: false, markUnderNotch: false, hudHidden: true)
        let atRest = ActingRule.showsCompactMark(performing: false, typing: false, labelShown: false, markUnderNotch: false, hudHidden: false)
        // Assert
        expect.equal([narrowActing, withFullPlate, whileTyping, underNotch, whileHidden, atRest],
                     [true, false, false, false, false, false],
                     "compact mark: narrow acting, full plate shown, typing, under notch, hidden, at rest")
    }

    // Value: protects=a bar straddling two displays detects the notch on a secondary display too;
    //   fails_when=only one display's notch is checked;
    //   no_claim=NSScreen.screens enumeration on multi-display hardware
    report.test("U236", "ActingRule.underAnyNotch detects a notch on a second display when a bar spans two screens") { expect in
        // Arrange: left display notch at x=771..956, right display notch at x=2500..2685
        let notches = [
            CGRect(x: 771.5, y: 1085, width: 185, height: 32),
            CGRect(x: 2500, y: 1085, width: 185, height: 32),
        ]
        // Act
        let hitsSecond = ActingRule.underAnyNotch(rect: CGRect(x: 2450, y: 1081, width: 145, height: 36), notches: notches)
        let clearsBoth = ActingRule.underAnyNotch(rect: CGRect(x: 1500, y: 1081, width: 145, height: 36), notches: notches)
        // Assert
        expect.equal([hitsSecond, clearsBoth], [true, false], "hits second display notch, clears both notches")
    }

    // Value: protects=Devin Review's 1000 pt bar at x=270..1270 switches to the compact slot so Explainer, Mirror
    //   and Settings move clear of the notch instead of hiding behind the camera housing;
    //   fails_when=TrailingSlot.plan keeps the 241 pt full slot and puts the three icon buttons at x=860..986 under the notch;
    //   no_claim=live AppKit constraint layout on a notched MacBook
    report.test("U237", "TrailingSlot.plan switches a 1000 pt bar centred over the notch to the compact slot so icon buttons clear the notch") { expect in
        // Arrange: notch [771.5, 956.5] (widened [761.5, 966.5]); 1000 pt bar [270, 1270] at notch height
        let bar = CGRect(x: 270, y: 1081, width: 1000, height: 36)
        let notches = [CGRect(x: 771.5, y: 1085, width: 185, height: 32)]
        // Act
        let plan = TrailingSlot.plan(barFrame: bar, plateWidth: 145, hasAskButton: false, notches: notches)
        // Assert: compact slot moves icon buttons from [860, 986] to [969, 1095], clear of 966.5
        expect.equal(plan, TrailingSlot.NotchControlPlan(useFullSlot: false, slotTrailingInset: 0, controlsExtraGap: 0),
                     "compact slot clears icon buttons from the notch with no extra offsets")
    }

    // Value: protects=when the stop button or compact icon buttons still intersect the notch, TrailingSlot.plan
    //   shifts them left of the notch with exact slotTrailingInset or controlsExtraGap;
    //   fails_when=stop or icon buttons remain behind the camera housing;
    //   no_claim=live AppKit constraint layout
    report.test("U238", "TrailingSlot.plan shifts the stop button or compact icon buttons left when they intersect a notch") { expect in
        // Arrange
        let notches = [CGRect(x: 771.5, y: 1085, width: 185, height: 32)]
        let stopUnderNotchBar = CGRect(x: 0, y: 1081, width: 900, height: 36)
        let iconsUnderNotchBar = CGRect(x: 200, y: 1081, width: 920, height: 36)
        // Act
        let stopPlan = TrailingSlot.plan(barFrame: stopUnderNotchBar, plateWidth: 145, hasAskButton: false, notches: notches)
        let iconsPlan = TrailingSlot.plan(barFrame: iconsUnderNotchBar, plateWidth: 145, hasAskButton: false, notches: notches)
        // Assert: stop [794, 882] needs inset 882 - 761.5 = 120.5; icons [819, 945] need gap 945 - 761.5 = 183.5
        expect.equal(stopPlan.useFullSlot, false, "stop-under-notch uses compact slot")
        expect.near(stopPlan.slotTrailingInset, 120.5, within: 1e-9, "trailing inset moving stop button left of notch")
        expect.near(stopPlan.controlsExtraGap, 0, within: 1e-9, "no extra divider gap needed when slot shifted")
        expect.equal(iconsPlan.useFullSlot, false, "icons-under-notch uses compact slot")
        expect.near(iconsPlan.slotTrailingInset, 0, within: 1e-9, "stop button already clears notch")
        expect.near(iconsPlan.controlsExtraGap, 183.5, within: 1e-9, "extra divider gap moving icon buttons left of notch")
    }

    // Value: protects=when the full slot leaves both status spans beside the notch <= 24 pt while the compact slot
    //   opens a readable span, TrailingSlot.plan switches to compact; a bar clear of the notch stays unchanged;
    //   fails_when=status text vanishes completely under the notch or a bar below the notch shrinks unnecessarily;
    //   no_claim=AppKit text drawing
    report.test("U239", "TrailingSlot.plan yields the full slot to open a readable status span beside a notch, and leaves clear bars unchanged") { expect in
        // Arrange: notch [771.5, 956.5] (widened [761.5, 966.5])
        // Bar [715, 1450] with ask button: statusMinX=753 (leftSpan=8.5 <= 24), full statusMaxX=984 (rightSpan=17.5 <= 24),
        // compact statusMaxX=1093 (rightSpan=126.5 > 24), while fullIcons [996, 1166] itself clears the notch
        let notches = [CGRect(x: 771.5, y: 1085, width: 185, height: 32)]
        let swallowedStatusBar = CGRect(x: 715, y: 1081, width: 735, height: 36)
        let belowNotchBar = CGRect(x: 270, y: 1000, width: 1000, height: 36)
        // Act
        let swallowedPlan = TrailingSlot.plan(barFrame: swallowedStatusBar, plateWidth: 145, hasAskButton: true, notches: notches)
        let clearPlan = TrailingSlot.plan(barFrame: belowNotchBar, plateWidth: 145, hasAskButton: false, notches: notches)
        // Assert
        expect.equal(swallowedPlan, TrailingSlot.NotchControlPlan(useFullSlot: false, slotTrailingInset: 0, controlsExtraGap: 0),
                     "yields full slot so status line gets a 126.5 pt readable span")
        expect.equal(clearPlan, TrailingSlot.NotchControlPlan(useFullSlot: true, slotTrailingInset: 0, controlsExtraGap: 0),
                     "bar below the notch keeps full slot with zero offsets")
    }
}
