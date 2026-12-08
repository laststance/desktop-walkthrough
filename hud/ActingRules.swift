// Rules of the acting UI as plain functions: which state the bar shows, how the acting label's light
// and dots run, when the screen border and the labels show, what VoiceOver hears, and how wide the
// end of the bar is.
// Foundation only: scripts/hud-unit compiles this file without the rest of the HUD (hud-tests/unit).
import Foundation

/// Identity of the agent harness driving the walkthrough (`Claude` / `Claude Code` by default, or
/// `Antigravity` / `Antigravity` when `DW_AGENT_LABEL` / `DW_AGENT_APP` are passed by `scripts/dw`).
///
/// Why it exists: the Status bar plates, VoiceOver handoff lines, Mirror header, and delivery status
/// reflect the active harness while keeping byte-for-byte Claude defaults when env vars are unset.
struct AgentIdentity: Equatable {
    static let defaultLabel = "Claude"
    static let defaultApp = "Claude Code"

    let label: String
    let app: String

    init(label: String? = nil, app: String? = nil) {
        let trimmedLabel = label?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let trimmedApp = app?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        self.label = trimmedLabel.isEmpty ? Self.defaultLabel : trimmedLabel
        self.app = trimmedApp.isEmpty ? Self.defaultApp : trimmedApp
    }

    /// Resolve agent identity from an environment dictionary (defaults to `ProcessInfo.processInfo.environment`).
    static func fromEnvironment(_ env: [String: String] = ProcessInfo.processInfo.environment) -> AgentIdentity {
        AgentIdentity(label: env["DW_AGENT_LABEL"], app: env["DW_AGENT_APP"])
    }

    /// Active identity for this HUD process.
    static let current = AgentIdentity.fromEnvironment()
}

/// Rules for validating delivery acknowledgement (`bridge/ack`) across harnesses.
///
/// Why it exists: under Antigravity, transcript sync rewrites `feed.jsonl` on every tool call, so
/// `feed.jsonl` mtime cannot prove an inbox prompt or stop was delivered. Antigravity requires
/// `bridge/ack` written after the press with a matching `kind` (`"inbox"` or `"control"`).
enum BridgeAckRule {
    /// Expected `kind` value inside `bridge/ack` for a pending message vs stop.
    static func expectedAckKind(isStop: Bool) -> String {
        isStop ? "control" : "inbox"
    }

    /// True when `ackData` written at `ackMtime` (strictly after `since`) matches `expectedKind`.
    static func matches(ackData: Data?, ackMtime: Date?, since: Date, expectedKind: String) -> Bool {
        guard let ackMtime, ackMtime > since else { return false }
        guard let ackData,
              let obj = try? JSONSerialization.jsonObject(with: ackData) as? [String: Any],
              let kind = obj["kind"] as? String else { return false }
        return kind == expectedKind
    }
}

/// Which HUD input triggered a stop action.
enum StopTrigger {
    /// The Stop / 解除 button on the status bar: stops, re-sends an unacknowledged stop, or clears a stop.
    case button
    /// A stop-only trigger (`⌃⌥⌘.` global hotkey or Mirror Esc): stops or re-sends an unacknowledged stop, never clears a stop.
    case stopOnly
}

/// Decision for a HUD stop press ({@link StopControlRule.action}).
enum StopAction: Equatable {
    /// First stop: append stop line with current `turnId`, flip `bridge/stop` to on, track delivery, open Mirror.
    case stop
    /// Re-send stop: `bridge/stop` is already on, the turn still runs, and nothing acknowledged the first stop.
    case resendStop
    /// Clear stop: append resume line and flip `bridge/stop` to off.
    case resume
    /// Do nothing (stop-only trigger while already stopped and either idle or already acknowledged).
    case ignore
}

/// Rules for HUD stop / re-send / resume decisions and `control.jsonl` stop payload construction.
///
/// Why it exists: if the first `control.jsonl` stop line is lost while `bridge/stop` is already on
/// and the turn still runs, pressing Stop again must re-send `{"cmd":"stop","turnId":...}` instead
/// of toggling to resume or being ignored; once the turn is idle or the stop was acknowledged, the
/// button still toggles to resume while shortcuts stay stop-only. Read by {@link HUD.performStop}
/// and {@link HUD.syncModState}; U170–U174 in hud-tests/unit cover every case.
enum StopControlRule {
    /// Decide what a stop trigger should do given the current flag, bridge turn state, and delivery ack.
    ///
    /// @param trigger - Whether the press came from the Stop/解除 button or a stop-only shortcut.
    /// @param stopOn - True when `bridge/stop` is `"on"`.
    /// @param modBusy - `busy` from `bridge/state.json`, or `nil` without a connected bridge.
    /// @param stopAcknowledged - True when an in-flight `.stop` pending input already received delivery acknowledgement.
    /// @returns The action the HUD should perform.
    static func action(trigger: StopTrigger, stopOn: Bool, modBusy: Bool?, stopAcknowledged: Bool) -> StopAction {
        guard stopOn else { return .stop }
        // Re-send when the turn still runs and nothing acknowledged the first stop
        if modBusy == true && !stopAcknowledged { return .resendStop }
        return trigger == .button ? .resume : .ignore
    }

    /// Extract the running turn's `turnId` from parsed `bridge/state.json` fields.
    ///
    /// @param state - Parsed JSON object from `bridge/state.json`.
    /// @returns Non-empty `turnId` when `busy` is not `false`; `nil` when idle, missing, or blank.
    static func turnId(from state: [String: Any]) -> String? {
        if (state["busy"] as? Bool) == false { return nil }
        guard let raw = state["turnId"] as? String,
              !raw.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        return raw
    }

    /// Extract the running turn's `turnId` from raw `bridge/state.json` bytes.
    static func turnId(from stateData: Data?) -> String? {
        guard let stateData,
              let obj = try? JSONSerialization.jsonObject(with: stateData) as? [String: Any] else { return nil }
        return turnId(from: obj)
    }

    /// Build the `control.jsonl` object for a stop command, attaching `turnId` when known.
    ///
    /// @param turnId - Current running turn identifier from `bridge/state.json`, if any.
    /// @returns Dictionary suitable for `appendLine(controlPath, ...)`.
    static func stopRecord(turnId: String?) -> [String: String] {
        guard let turnId, !turnId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            return ["cmd": "stop"]
        }
        return ["cmd": "stop", "turnId": turnId]
    }
}

/// Header parsing for `bridge/mirror-transcript.json` from a fixed prefix of raw bytes.
///
/// Why it exists: `MirrorPage.sessionOfTranscript()` reads the first 512 bytes of the transcript
/// file to check `sessionId` without loading hundreds of kilobytes. A multi-byte UTF-8 character
/// (such as Japanese text or `✓`) straddling byte 512 makes `String(data:encoding: .utf8)` return
/// `nil`, which silently hides the Mirror web view. Decoding lossily (`String(decoding:as:)`) keeps
/// the ASCII `sessionId` prefix intact regardless of where the 512-byte slice cuts.
enum MirrorTranscriptHeader {
    /// Extract `"sessionId":"..."` from the leading byte prefix of `mirror-transcript.json`.
    static func sessionId(from prefix: Data) -> String? {
        let head = String(decoding: prefix, as: UTF8.self)
        guard let match = head.range(of: #""sessionId":"[^"]+""#, options: .regularExpression) else { return nil }
        return String(head[match].dropFirst(13).dropLast())
    }
}

/// Safe clamping and formatting rules for persisted HUD settings.
///
/// Why it exists: `settings.json` can be edited by hand to out-of-range or huge numbers (e.g.
/// `9.2e18`), which previously bypassed slider bounds on load and trapped `Int(_:)` at launch.
/// Foundation-only so `scripts/hud-unit` tests every edge case without a screen.
enum SettingsValueRule {
    /// Clamp a loaded slider value to `[min, max]`, falling back to `defaultValue` when non-finite.
    static func clampSlider(_ raw: Double, min: Double, max: Double, defaultValue: Double) -> Double {
        guard raw.isFinite else { return defaultValue }
        return Swift.min(max, Swift.max(min, raw))
    }

    /// Convert a Double to Int without trapping on NaN, infinity, or out-of-Int-range values (`>= 2^63`).
    static func safeInt(_ raw: Double) -> Int? {
        guard raw.isFinite else { return nil }
        return Int(exactly: raw.rounded(.towardZero))
    }

    /// Format a percentage (e.g. `0.95 -> "95%"`) without ever trapping `Int(_:)`.
    static func formatPercent(_ value: Double) -> String {
        guard value.isFinite else { return "0%" }
        let scaled = (value * 100).rounded()
        if let whole = Int(exactly: scaled) { return "\(whole)%" }
        return String(format: "%.0f%%", scaled)
    }

    /// Format a slider value with an optional unit (`"2 pt"`, `"0.5 pt"`, or `"95%"`) without trapping.
    static func formatSliderValue(_ value: Double, unit: String?) -> String {
        guard let unit else { return formatPercent(value) }
        guard value.isFinite else { return "0 \(unit)" }
        if value == value.rounded(), let whole = Int(exactly: value) {
            return "\(whole) \(unit)"
        }
        return "\(String(format: "%g", value)) \(unit)"
    }

    /// Format a finite Double for `settings.json` without ever trapping `Int(_:)`; nil for NaN/Infinity.
    static func formatJSONNumber(_ value: Double) -> String? {
        guard value.isFinite else { return nil }
        if value == value.rounded(), let whole = Int(exactly: value) {
            return String(whole)
        }
        let fixed = String(format: "%.3f", value)
            .replacingOccurrences(of: "0+$", with: "", options: .regularExpression)
        return fixed.hasSuffix(".") ? String(fixed.dropLast()) : fixed
    }
}

/// What the session is doing, as the bar shows it at its trailing end.
///
/// Here, with Foundation only, so the unit tests can replay a sequence of states through
/// {@link ActivityRule}. {@link HUD.currentActivity} works it out on every refresh tick.
enum Activity: String {
    /// The walkthrough itself is acting (narrating, clicking, typing, selecting): the stop button shows.
    case performing
    /// The user pressed stop.
    case stopped
    /// The turn has ended, or the agent waits for the user or for something it started.
    case waiting
    /// The agent is changing this skill (the HUD, `dw`, the hooks, the documents).
    case skill
    /// The turn runs and no tool call is running: the model is thinking or writing.
    case thinking
    /// The agent is working on something else (reading, checking).
    case other
    /// The agent prepares the next stretch of a walkthrough: other work or thinking after a dw action, once the
    /// hold of {@link ActivityRule.holdSeconds} has ended. The Mac is the user's: no border, no stop button.
    case preparing
}

/// Which state the bar shows, from the state the files say and when the walkthrough last acted.
///
/// Why it exists: the raw file decision, the hold after a dw action, the preparing state, and the
/// badge settle timer depend on what came before, and a check must be able to replay a sequence
/// without a HUD or a clock. Called by {@link HUD.currentActivity} on every refresh tick.
enum ActivityRule {
    /// Seconds the acting state holds past the last dw action or narration. Between two performed
    /// steps the agent often reads or checks something for a second or two, and a stop button and a
    /// border that blink off and on would say "you may use the Mac" when the next key press is a
    /// moment away.
    static let holdSeconds = 6.0

    /// Seconds a change between `.thinking` and `.other` must persist unbroken before switching badges.
    static let settleSeconds = 2.0

    /// The state the files say this instant.
    ///
    /// - Parameters:
    ///   - stopped: True when `bridge/stop` is `"on"`.
    ///   - busy: `busy` from `bridge/state.json`, or `nil` when no bridge is connected.
    ///   - toolRunning: `true`/`false` from `bridge/tool-running` when the Bridge reports `tools: true`,
    ///     or `nil` for an older Bridge without `tools: true` (preserves pre-tool-running rules).
    ///   - toolClass: Trimmed contents of `bridge/tool-class` (`"skill"`, `"waiting"`, `"other"`, or `""`).
    ///   - actedSinceTool: True when `activity-action` was written at or after `bridge/tool-class`.
    ///   - narratedSinceTool: True when `activity-narration` was written at or after `bridge/tool-class`.
    ///   - recentWithoutBridge: True when `dw` acted or narrated within the last 15 s without a bridge.
    ///   - askOpen: True when `ask.json` exists.
    static func raw(stopped: Bool, busy: Bool?, toolRunning: Bool?, toolClass: String,
                    actedSinceTool: Bool, narratedSinceTool: Bool,
                    recentWithoutBridge: Bool, askOpen: Bool) -> Activity {
        if stopped { return .stopped }
        guard let busy else {
            return recentWithoutBridge ? .performing : (askOpen ? .waiting : .other)
        }
        if !busy { return .waiting }
        // New Bridge with no tool call currently running: the model is thinking or writing
        if toolRunning == false { return .thinking }
        // Tool call running (or older Bridge without `tools: true`): keys/clicks outrank everything
        if actedSinceTool { return .performing }
        if toolClass == "skill" { return .skill }
        if toolClass == "waiting" { return .waiting }
        return narratedSinceTool ? .performing : .other
    }

    /// One refresh: the state to show, when the walkthrough last acted, and when the stretch last ended.
    ///
    /// Why `actedAt` is taken here: the 6 s hold counts from when `dw` actually wrote its action or
    /// narration stamp, not from when the HUD's refresh timer noticed it — so a brief `dw say` that
    /// began and ended between two refreshes still starts its 6 s hold at `actedAt`.
    ///
    /// @param raw - The state the files say this instant ({@link ActivityRule.raw}).
    /// @param lastPerformingAt - When the walkthrough last acted since the last wait or stop; nil if never.
    /// @param actedAt - Later of `activity-action` and `activity-narration` mtimes; counts only when strictly after `lastEndedAt`.
    /// @param lastEndedAt - When `.waiting` or `.stopped` last occurred (ends any prior walkthrough stretch).
    /// @param now - This refresh's time.
    /// @param bridge - The bridge reports turns (its state file has `busy`).
    /// @param turnChanged - True when `bridge/state.json` switched to a new `turnId` without an
    ///   intervening `.waiting` tick (a queued turn started within one refresh).
    /// @param turnStartedAt - Timestamp of the new turn's `state.json` (used with `turnChanged` to
    ///   discard stale `actedAt` stamps written during the previous turn).
    static func step(raw: Activity, lastPerformingAt: Date?, actedAt: Date? = nil, lastEndedAt: Date? = nil,
                     now: Date, bridge: Bool, turnChanged: Bool = false, turnStartedAt: Date? = nil)
        -> (shown: Activity, lastPerformingAt: Date?, lastEndedAt: Date?) {
        // A queued turn started within one refresh of the previous turn's end: the prior stretch ended
        // even though no tick observed `.waiting`, so never carry its 6 s hold into the new turn.
        let priorPerforming = turnChanged ? nil : lastPerformingAt
        let effectiveEndedAt: Date? = {
            guard turnChanged else { return lastEndedAt }
            let boundary = turnStartedAt ?? now
            if let lastEndedAt { return max(lastEndedAt, boundary) }
            return boundary
        }()
        let freshActed: Date? = {
            guard let actedAt else { return nil }
            if turnChanged {
                // On a turn boundary only an action recorded at or after the new turn started counts
                guard let turnStartedAt, actedAt >= turnStartedAt else { return nil }
                return actedAt
            }
            if let effectiveEndedAt, actedAt <= effectiveEndedAt { return nil }
            return actedAt
        }()
        let stretchStart: Date? = {
            switch (priorPerforming, freshActed) {
            case let (last?, acted?): return max(last, acted)
            case let (last?, nil): return last
            case let (nil, acted?): return acted
            case (nil, nil): return nil
            }
        }()
        switch raw {
        case .performing:
            // Count the hold from the last refresh that saw performing (preserving legacy bridges and
            // long-running dw actions); short dw calls that end between refreshes arrive as .thinking
            // and anchor their 6 s hold at freshActed via stretchStart above.
            return (.performing, now, effectiveEndedAt)
        // Waiting and stopped mean it: the agent will not touch the screen until the user acts. They
        // end the stretch too: other work or thinking after them is no pause between two performed steps,
        // and showing it as acting would say (and tell VoiceOver) that the agent took the Mac
        case .waiting, .stopped:
            return (raw, nil, now)
        case .skill, .other, .thinking, .preparing:
            let plain: Activity = raw == .skill ? .skill : (raw == .thinking ? .thinking : .other)
            guard let last = stretchStart else { return (plain, nil, effectiveEndedAt) }
            // Within the hold the walkthrough still acts
            if now.timeIntervalSince(last) < holdSeconds { return (.performing, last, effectiveEndedAt) }
            // Past it, other work or thinking is the agent preparing the next stretch. Without the bridge
            // there is no turn, so nothing would ever end the stretch: the plain state stays
            return ((plain == .other || plain == .thinking) && bridge ? .preparing : plain, last, effectiveEndedAt)
        }
    }

    /// Prevent rapid badge flicker between `.thinking` (`考え中`) and `.other` (`その他作業中`) when
    /// short tool calls come and go. Every other state transition takes effect immediately.
    ///
    /// @param raw - The stepped activity from {@link ActivityRule.step}.
    /// @param shown - The activity currently displayed on the bar (nil on first refresh).
    /// @param differsSince - When `raw` first diverged from `shown` across `.thinking`/`.other`.
    /// @param now - This refresh's time.
    static func settle(raw: Activity, shown: Activity?, differsSince: Date?, now: Date)
        -> (shown: Activity, differsSince: Date?) {
        guard let shown else { return (raw, nil) }
        if raw == shown { return (shown, nil) }
        let isDebouncedPair = (shown == .thinking && raw == .other) || (shown == .other && raw == .thinking)
        guard isDebouncedPair else { return (raw, nil) }
        let since = differsSince ?? now
        if now.timeIntervalSince(since) >= settleSeconds {
            return (raw, nil)
        }
        return (shown, since)
    }

    /// Which activity `StateBadge` draws when the bar shows the badge (including while `.preparing`
    /// cannot fit its plate on a narrow bar or under the notch).
    ///
    /// While `.preparing`, a bar without room for the plate shows `.thinking` (`考え中`) when no tool
    /// call is running (`toolRunning == false`), and `.other` (`その他作業中`) when one is (or for an
    /// older Bridge without `tools: true`).
    static func badgeActivity(for shown: Activity, toolRunning: Bool?) -> Activity {
        guard shown == .preparing else { return shown }
        return toolRunning == false ? .thinking : .other
    }
}

/// Timing and colours of the acting label ("Claude using Mac" with dots and a band of light).
///
/// Why it exists: the numbers were measured from the owner's reference capture, and a check must be
/// able to ask "what shows 1.2 seconds in" without a screen or a clock. Read by {@link ActingLabel}
/// for every drawing; U1 to U8 and U19 in hud-tests/unit hold each value.
enum ActingTiming {
    /// The label's words; the dots follow them without a space.
    static let words = "Claude using Mac"
    /// The words of the preparing label, which runs the same way between two stretches of a walkthrough.
    static let preparingWords = "Claude preparing"
    /// Acting plate words for the given agent label (e.g. `"Antigravity using Mac"`).
    static func words(for agentLabel: String) -> String { "\(agentLabel) using Mac" }
    /// Preparing plate words for the given agent label (e.g. `"Antigravity preparing"`).
    static func preparingWords(for agentLabel: String) -> String { "\(agentLabel) preparing" }
    /// VoiceOver label for the acting plate.
    static func spokenActingName(for agentLabel: String) -> String { "状態：\(agentLabel) が Mac を操作中" }
    /// VoiceOver label for the preparing plate.
    static func spokenPreparingName(for agentLabel: String) -> String { "状態：\(agentLabel) が次の操作を準備中" }
    /// Seconds from the start of one pass of the band to the start of the next.
    static let period = 2.2
    /// Seconds the band takes to cross the label; nothing is lit for the rest of the period.
    static let sweep = 1.2
    /// How far the band reaches to either side of its centre, as a fraction of the label's width.
    static let bandHalfWidth = 0.21
    /// Seconds each number of dots stays.
    static let dotStep = 0.4
    /// Most dots after the words; the label's width is always that of the words with all of them.
    static let dotLimit = 3

    /// The lit colour as sRGB bytes.
    static let litColour: (red: UInt8, green: UInt8, blue: UInt8) = (255, 255, 255)
    /// The plate's fill as sRGB bytes: the dark pill the reference's text sits on.
    static let plateColour: (red: UInt8, green: UInt8, blue: UInt8) = (25, 31, 47)

    /// Whole milliseconds of `elapsed` seconds, never negative.
    ///
    /// Why it exists: in floating point 1.2 / 0.4 is just under 3, so a rule written in seconds showed
    /// two dots at 1.2 s. Every rule below counts in these whole numbers instead.
    ///
    /// @param elapsed - Seconds since the label last went from hidden to shown.
    /// @returns The elapsed time in milliseconds, rounded to the nearest one.
    private static func milliseconds(_ elapsed: Double) -> Int {
        max(0, Int((elapsed * 1000).rounded()))
    }

    /// Dots after the words: 0, 1, 2, 3, 0, … one step every 0.4 s.
    ///
    /// Called by {@link ActingLabel} for every drawing while it animates.
    ///
    /// @param elapsed - Seconds since the label last went from hidden to shown.
    /// @returns The number of dots to draw, 0 to {@link ActingTiming.dotLimit}.
    static func dotCount(elapsed: Double) -> Int {
        let step = Int((dotStep * 1000).rounded())
        return (milliseconds(elapsed) / step) % (dotLimit + 1)
    }

    /// Centre of the band of light as a fraction of the label's width.
    ///
    /// The band enters from before the first letter (−0.21) and leaves after the last (1.21), so a
    /// pass begins and ends with nothing lit.
    ///
    /// @param elapsed - Seconds since the label last went from hidden to shown.
    /// @returns The centre while a pass runs; nil between two passes.
    static func bandCentre(elapsed: Double) -> Double? {
        let phase = milliseconds(elapsed) % Int((period * 1000).rounded())
        let sweepTime = Int((sweep * 1000).rounded())
        guard phase < sweepTime else { return nil }
        return -bandHalfWidth + (1 + 2 * bandHalfWidth) * Double(phase) / Double(sweepTime)
    }

    /// How lit a point of the label is: 1 under the middle of the band, falling in a straight line
    /// to 0 at {@link ActingTiming.bandHalfWidth} away from it.
    ///
    /// Called by {@link ActingLabel} once per character, with the character's horizontal centre.
    ///
    /// @param x - The point as a fraction of the label's width (0 is its left end).
    /// @param elapsed - Seconds since the label last went from hidden to shown.
    /// @returns 0 (the resting colour) to 1 (the lit colour).
    static func light(at x: Double, elapsed: Double) -> Double {
        guard let centre = bandCentre(elapsed: elapsed) else { return 0 }
        return max(0, 1 - abs(x - centre) / bandHalfWidth)
    }

    /// True when the light and the dots run.
    ///
    /// The motion is the one repeating animation on the HUD, so two switches stop it: the setting
    /// `bar.shimmer`, and the system's "Reduce motion".
    ///
    /// @param settingOn - The value of the setting `bar.shimmer`.
    /// @param reduceMotion - The system's "Reduce motion" display setting.
    /// @returns False when either switch asks for a label that stands still.
    static func animates(settingOn: Bool, reduceMotion: Bool) -> Bool {
        settingOn && !reduceMotion
    }

    /// The label's colour at rest as sRGB bytes.
    ///
    /// @param increaseContrast - The system's "Increase contrast" display setting.
    /// @returns The reference's dim blue-grey, or the lit colour with "Increase contrast": the
    ///   label is then white, the band cannot be seen, and the dots still run.
    static func restingColour(increaseContrast: Bool) -> (red: UInt8, green: UInt8, blue: UInt8) {
        increaseContrast ? litColour : (150, 159, 180)
    }
}

/// What shows, and what is said, while the walkthrough acts.
///
/// Why it exists: the screen border, the acting label and VoiceOver must agree about who has the
/// Mac, and each used to be decided where it was drawn. Asked by {@link HUD.updatePerformingBorder}
/// and {@link HUD.applyActivity} on every refresh tick; U18, U20 and U21 hold each rule.
enum ActingRule {
    /// What VoiceOver hears when the agent takes the Mac.
    static let takesLine = "Claude が Mac を操作します"
    /// What VoiceOver hears when the agent gives the Mac back.
    static let givesBackLine = "Claude の操作が終わりました"
    /// What VoiceOver hears when `agentLabel` takes the Mac.
    static func takesLine(for agentLabel: String) -> String { "\(agentLabel) が Mac を操作します" }
    /// What VoiceOver hears when `agentLabel` gives the Mac back.
    static func givesBackLine(for agentLabel: String) -> String { "\(agentLabel) の操作が終わりました" }
    /// Points kept clear on either side of the display notch (the status line's hole uses it too).
    static let notchMargin = 10.0
    /// Seconds to hold a VoiceOver give-back line so a question arriving in the same or next refresh
    /// replaces it cleanly instead of cutting it off mid-speech.
    static let giveBackDelay = 0.5

    /// True when the user is told that the agent has the Mac.
    ///
    /// While the user types in the Mirror the status line says that the agent's screen actions
    /// wait, so no cue may say the opposite.
    ///
    /// @param performing - The session state is `.performing`.
    /// @param typing - The HUD's mode is `typing`.
    /// @returns True while the agent acts and the user is not typing.
    static func handoff(performing: Bool, typing: Bool) -> Bool {
        performing && !typing
    }

    /// True when the border around every screen is wanted.
    ///
    /// @param performing - The session state is `.performing`.
    /// @param typing - The HUD's mode is `typing`.
    /// @param hudHidden - The user has hidden the HUD with its shortcut.
    /// @param settingOn - The value of the setting `border.performing`.
    /// @returns True while the agent has the Mac, the HUD is in sight and the setting is on.
    static func showsBorder(performing: Bool, typing: Bool, hudHidden: Bool, settingOn: Bool) -> Bool {
        handoff(performing: performing, typing: typing) && !hudHidden && settingOn
    }

    /// True when the plate and its label show on the bar.
    ///
    /// @param performing - The session state is `.performing`.
    /// @param typing - The HUD's mode is `typing`.
    /// @param fits - The bar is wide enough for the label ({@link TrailingSlot.labelFits}).
    /// @param underNotch - The plate lies under the display notch ({@link ActingRule.underNotch}).
    /// @param hudHidden - The user has hidden the HUD with its shortcut (hiding resets the label clock on re-show).
    /// @returns True while the agent has the Mac, the HUD is in sight, and the plate has room in a readable place.
    static func showsLabel(performing: Bool, typing: Bool, fits: Bool, underNotch: Bool, hudHidden: Bool = false) -> Bool {
        !hudHidden && handoff(performing: performing, typing: typing) && fits && !underNotch
    }

    /// True when the compact ownership mark beside the stop button shows on a narrow bar or when the
    /// full plate is hidden under the display notch.
    ///
    /// @param performing - The session state is `.performing`.
    /// @param typing - The HUD's mode is `typing`.
    /// @param labelShown - True when the full acting plate is already visible.
    /// @param markUnderNotch - True when the compact mark itself lies under a display notch.
    /// @param hudHidden - True while the HUD is hidden with its shortcut.
    /// @returns True while the agent has the Mac, the full plate is hidden, and the mark is visible.
    static func showsCompactMark(performing: Bool, typing: Bool, labelShown: Bool, markUnderNotch: Bool, hudHidden: Bool = false) -> Bool {
        !hudHidden && handoff(performing: performing, typing: typing) && !labelShown && !markUnderNotch
    }

    /// True when the preparing plate shows on the bar.
    ///
    /// The plate does not say that the agent has the Mac, so typing in the Mirror does not hide it.
    ///
    /// @param preparing - The session state is `.preparing`.
    /// @param fits - The bar is wide enough for the acting label ({@link TrailingSlot.labelFits}); the
    ///   slot is then 241 points wide, and the 142-point preparing plate fits in it (V10).
    /// @param underNotch - The preparing plate lies under the display notch ({@link ActingRule.underNotch}).
    /// @param hudHidden - The user has hidden the HUD with its shortcut (hiding resets the label clock on re-show).
    /// @returns True while preparing, with room, away from the notch, and HUD in sight. While preparing
    ///   without it, the state badge shows その他作業中 / 考え中 in the plate's place.
    ///
    /// @example
    /// ```swift
    /// ActingRule.showsPreparingLabel(preparing: true, fits: true, underNotch: false)  // true
    /// ActingRule.showsPreparingLabel(preparing: true, fits: false, underNotch: false) // false: the badge shows
    /// ```
    static func showsPreparingLabel(preparing: Bool, fits: Bool, underNotch: Bool, hudHidden: Bool = false) -> Bool {
        !hudHidden && preparing && fits && !underNotch
    }

    /// True when the plate lies under the display notch widened by `margin` on its left and its right.
    ///
    /// Touching the widened notch is not under it: a plate that ends where the margin begins shows,
    /// and so does a plate on a bar below the notch. Called by {@link HUD.applyActivity} on every
    /// refresh tick with the plate's place on screen.
    ///
    /// @param plate - The plate's rectangle, in screen points.
    /// @param notch - The notch's rectangle, in screen points.
    /// @param margin - Points kept clear on either side of the notch.
    /// @returns True when any part of the plate is under the notch or within the margin beside it.
    static func underNotch(plate: CGRect, notch: CGRect, margin: Double) -> Bool {
        plate.intersects(notch.insetBy(dx: -margin, dy: 0))
    }

    /// True when `rect` lies under any display's notch (a bar spanning two displays checks every display it touches).
    static func underAnyNotch(rect: CGRect, notches: [CGRect], margin: Double = notchMargin) -> Bool {
        notches.contains { underNotch(plate: rect, notch: $0, margin: margin) }
    }

    /// True when this transition is a standalone give-back (eligible for the short question-coalescing hold).
    static func isGiveBack(before: Bool, after: Bool, modeLine: String?, hudHidden: Bool = false) -> Bool {
        !hudHidden && before && !after && modeLine == nil
    }

    /// The one line VoiceOver hears at a refresh: control of the Mac changing hands, a changed
    /// mode's own line, or both in one sentence.
    ///
    /// Why one line: two announcements in the same refresh talk over each other. A mode that takes
    /// the Mac away (the user types, the user stops the agent) says so in its own line, so the
    /// handoff's line is left out. A mode that gives it back (typing ended while the agent still
    /// acts) only brings the agent's status line, which does not say who has the Mac: the takeover
    /// is said first, because the agent's next key press may be a moment away.
    /// Called by {@link HUD.applyActivity} on every refresh tick.
    ///
    /// @param before - {@link ActingRule.handoff} at the previous refresh.
    /// @param after - {@link ActingRule.handoff} now.
    /// @param modeLine - The status line of a mode that changed in this refresh; nil when the mode did not change.
    /// @param agent - Agent name for the announcement.
    /// @param hudHidden - True while the HUD is hidden with its shortcut: stay silent so announcements
    ///   never talk over "HUD を隠しました" or fire out of sight.
    /// @returns The line to announce, or nil when there is nothing to say.
    ///
    /// @example
    /// ```swift
    /// ActingRule.spokenLine(before: false, after: true, modeLine: "Safari を開きます")
    /// // "Claude が Mac を操作します。Safari を開きます"
    /// ```
    static func spokenLine(before: Bool, after: Bool, modeLine: String?, agent: String = AgentIdentity.defaultLabel,
                           hudHidden: Bool = false) -> String? {
        guard !hudHidden else { return nil }
        let takes = !before && after
        let takesText = takesLine(for: agent)
        let givesBackText = givesBackLine(for: agent)
        // The mode did not change: only a change of hands is said
        guard let modeLine else {
            if takes { return takesText }
            return before && !after ? givesBackText : nil
        }
        // The mode changed and the agent takes the Mac: the takeover first, then the mode's line
        if takes { return modeLine.isEmpty ? takesText : takesText + "。" + modeLine }
        // The mode changed otherwise: its own line says what happened
        return modeLine.isEmpty ? nil : modeLine
    }
}

/// Widths at the trailing end of the bar: the slot that holds the acting label with the stop
/// button, or the state badge.
///
/// Why it exists: the slot used to be 88 points wide for the stop button and 132 for the badge, so
/// the divider and the three icon buttons jumped by 44 points at every change of state. It now has
/// one width in every state. Read by {@link HUD.buildStatusBar} and {@link HUD.layoutBarForHeight};
/// U9 and U10 hold the rules, and the acting check reads the real layout against them (W4, W10).
enum TrailingSlot {
    /// Width of the stop button.
    static let stopWidth = 88.0
    /// Width of the state badge: its longest label fits.
    static let badgeWidth = 132.0
    /// Gap between the plate and the stop button.
    static let gap = 8.0
    /// Room of the plate on either side of its text.
    static let plateInset = 10.0
    /// Point size of the type in the slot: the state badge and the acting label, both semibold.
    static let typeSize = 13.0
    /// The bar's fixed parts with the prompt button and the status icon showing: the grip, the
    /// icon and its gaps, the four buttons and their gaps, the divider and the resize handle.
    static let fixedChrome = 293.0
    /// The least width the status line keeps, whatever else shows.
    static let minimumStatusWidth = 200.0

    /// Width of the plate for a text of a given width.
    ///
    /// @param textWidth - Width of the words with all their dots, in points.
    /// @returns The text rounded up to a whole point, and the plate's room on both sides.
    static func plateWidth(textWidth: Double) -> Double {
        textWidth.rounded(.up) + 2 * plateInset
    }

    /// True when the status line keeps its least width with the label on the bar.
    ///
    /// @param barWidth - Width of the bar, in points.
    /// @param plateWidth - Width of the plate ({@link TrailingSlot.plateWidth}).
    /// @returns False on a bar too narrow for the label; the label is then never shown.
    static func labelFits(barWidth: Double, plateWidth: Double) -> Bool {
        barWidth - fixedChrome - width(plateWidth: plateWidth, labelFits: true) >= minimumStatusWidth
    }

    /// Width of the slot, the same in every state of the session.
    ///
    /// @param plateWidth - Width of the plate ({@link TrailingSlot.plateWidth}).
    /// @param labelFits - Whether the bar has room for the label ({@link TrailingSlot.labelFits}).
    /// @returns The plate, the gap and the stop button, never less than the badge; the badge's
    ///   width when the label does not fit.
    static func width(plateWidth: Double, labelFits: Bool) -> Double {
        labelFits ? max(badgeWidth, plateWidth + gap + stopWidth) : badgeWidth
    }

    /// Notch-clearance plan for the bar's trailing controls: whether the full plate slot is used
    /// and any extra horizontal offsets needed to keep the stop button and icon buttons clear of a
    /// display notch.
    struct NotchControlPlan: Equatable {
        /// True when the trailing slot keeps the full width (241 pt+); false for compact (132 pt).
        let useFullSlot: Bool
        /// Extra points between `trailingSlot` and `resizeHandle` to move the stop button clear of a notch.
        let slotTrailingInset: Double
        /// Extra points between `settingsButton` and `divider` to move the icon buttons clear of a notch.
        let controlsExtraGap: Double
    }

    /// Compute notch-safe trailing slot and control offsets for a bar at `barFrame`.
    ///
    /// Why it exists: the notch rules previously covered only the status text and the acting plate,
    /// leaving the icon buttons and stop button behind the camera housing when the bar was dragged
    /// near the notch (and leaving a narrow status span completely blank under the notch). Called
    /// by {@link HUD.layoutBarForHeight} and {@link HUD.windowDidMove}.
    ///
    /// @param barFrame - The bar's frame in screen points.
    /// @param plateWidth - Wider of the acting and preparing plate widths.
    /// @param hasAskButton - True while the prompt hand button is shown on the bar.
    /// @param notches - Notch rectangles of every display the bar touches, in screen points.
    /// @param margin - Horizontal clearance around each notch ({@link ActingRule.notchMargin}).
    /// @returns Plan describing whether to keep the full slot and any notch-avoidance offsets.
    static func plan(barFrame: CGRect, plateWidth: Double, hasAskButton: Bool,
                     notches: [CGRect], margin: Double = ActingRule.notchMargin) -> NotchControlPlan {
        let baseFits = labelFits(barWidth: Double(barFrame.width), plateWidth: plateWidth)
        let activeNotches = notches.filter { barFrame.minY < $0.maxY && barFrame.maxY > $0.minY }
        guard !activeNotches.isEmpty else {
            return NotchControlPlan(useFullSlot: baseFits, slotTrailingInset: 0, controlsExtraGap: 0)
        }

        // Fixed bar layout constants matching buildStatusBar():
        // resizeHandle(12) + gap(6) + slot + gap(12) + divider(1) + gap(12) + icons(126 or 170) + gap(12) + status + gap(4) + grip(34)
        let iconsWidth = 126.0 + (hasAskButton ? 44.0 : 0.0)
        let minControlsX = Double(barFrame.minX) + 34.0 + 4.0 + 12.0

        func stopRect(trailingInset: Double) -> CGRect {
            let slotMaxX = Double(barFrame.maxX) - 18.0 - trailingInset
            return CGRect(x: slotMaxX - stopWidth, y: Double(barFrame.minY), width: stopWidth, height: Double(barFrame.height))
        }

        func iconsRect(slotW: Double, trailingInset: Double, extraGap: Double) -> CGRect {
            let slotMaxX = Double(barFrame.maxX) - 18.0 - trailingInset
            let iconsMaxX = slotMaxX - slotW - 25.0 - extraGap
            return CGRect(x: iconsMaxX - iconsWidth, y: Double(barFrame.minY), width: iconsWidth, height: Double(barFrame.height))
        }

        func statusHasReadableSpan(slotW: Double, trailingInset: Double, extraGap: Double) -> Bool {
            let statusMinX = Double(barFrame.minX) + 38.0
            let statusMaxX = Double(iconsRect(slotW: slotW, trailingInset: trailingInset, extraGap: extraGap).minX) - 12.0
            guard statusMaxX > statusMinX + 24.0 else { return false }
            // Check every notch against the status span using StatusLabel's 24 pt minimum readable span
            for notch in activeNotches {
                let holeMin = Double(notch.minX) - margin
                let holeMax = Double(notch.maxX) + margin
                if holeMin < statusMaxX && holeMax > statusMinX {
                    let leftSpan = max(0, holeMin - statusMinX)
                    let rightSpan = max(0, statusMaxX - holeMax)
                    if leftSpan <= 24.0 && rightSpan <= 24.0 { return false }
                }
            }
            return true
        }

        // 1. If the stop button lies under a notch, shift the trailing slot left of that notch
        let rawStop = stopRect(trailingInset: 0)
        if let hitNotch = activeNotches.first(where: { ActingRule.underNotch(plate: rawStop, notch: $0, margin: margin) }) {
            let neededInset = max(0, Double(rawStop.maxX) - (Double(hitNotch.minX) - margin))
            let shiftedIcons = iconsRect(slotW: badgeWidth, trailingInset: neededInset, extraGap: 0)
            if Double(shiftedIcons.minX) >= minControlsX {
                return NotchControlPlan(useFullSlot: false, slotTrailingInset: neededInset, controlsExtraGap: 0)
            }
        }

        // 2. Stop button clears the notch: check whether full slot pushes icon buttons into a notch
        //    or leaves the status line completely swallowed by the notch
        var useFull = baseFits
        let fullW = width(plateWidth: plateWidth, labelFits: true)
        if useFull {
            let fullIcons = iconsRect(slotW: fullW, trailingInset: 0, extraGap: 0)
            let fullIconsHit = activeNotches.contains { ActingRule.underNotch(plate: fullIcons, notch: $0, margin: margin) }
            let fullStatusBlocked = !statusHasReadableSpan(slotW: fullW, trailingInset: 0, extraGap: 0)
                && statusHasReadableSpan(slotW: badgeWidth, trailingInset: 0, extraGap: 0)
            if fullIconsHit || fullStatusBlocked {
                useFull = false
            }
        }

        // 3. If the icon buttons STILL lie under a notch in the chosen slot, bridge them left of it
        let chosenSlotW = width(plateWidth: plateWidth, labelFits: useFull)
        let currentIcons = iconsRect(slotW: chosenSlotW, trailingInset: 0, extraGap: 0)
        if let hitNotch = activeNotches.first(where: { ActingRule.underNotch(plate: currentIcons, notch: $0, margin: margin) }) {
            // Re-evaluate against compact slot first so the divider stays as close as possible
            let compactIcons = iconsRect(slotW: badgeWidth, trailingInset: 0, extraGap: 0)
            let neededGap = max(0, Double(compactIcons.maxX) - (Double(hitNotch.minX) - margin))
            let shiftedIcons = iconsRect(slotW: badgeWidth, trailingInset: 0, extraGap: neededGap)
            if Double(shiftedIcons.minX) >= minControlsX {
                return NotchControlPlan(useFullSlot: false, slotTrailingInset: 0, controlsExtraGap: neededGap)
            }
        }

        return NotchControlPlan(useFullSlot: useFull, slotTrailingInset: 0, controlsExtraGap: 0)
    }
}
