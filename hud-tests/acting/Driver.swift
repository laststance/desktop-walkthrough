// What the acting check uses to drive the HUD under test: letting the HUD's own timers run, the
// files a session would write, the clock and the voice the check holds, and how the run ends when
// the process is stopped from outside. Compiled with every hud/*.swift but hud/main.swift.
import AppKit

/// Let the HUD's own timers, layout and drawing run for a while.
///
/// Why it exists: the check and the HUD share one thread. The check never calls the HUD's refresh
/// itself; it waits here while the HUD's timers do their work, as they do in a walkthrough.
///
/// @param seconds - How long to run the run loop, on the real clock.
func spin(_ seconds: TimeInterval) {
    RunLoop.current.run(until: Date().addingTimeInterval(seconds))
}

/// Wait until something is true of the HUD: "reached" in the Testing Plan.
///
/// On the real clock the check asserts only that a state is reached, never how long it took: a
/// timer on a busy machine fires late.
///
/// @param limit - Seconds on the real clock after which the state counts as not reached.
/// @param condition - What must become true.
/// @returns False when the condition did not hold within the limit.
@discardableResult
func reach(within limit: TimeInterval = 3, _ condition: () -> Bool) -> Bool {
    let deadline = Date().addingTimeInterval(limit)
    while !condition() {
        if Date() > deadline { return false }
        spin(0.02)
    }
    return true
}

/// The files a session writes, written here in its place (paths from hud/HUD.swift).
enum Session {
    /// `bridge/state.json`: whether a turn runs, whether the Bridge writes `bridge/tool-running`, and optional `turnId`.
    static func busy(_ value: Bool, tools: Bool = false, turnId: String? = nil) {
        try? FileManager.default.createDirectory(atPath: bridgeDir, withIntermediateDirectories: true)
        var obj: [String: Any] = ["busy": value]
        if tools { obj["tools"] = true }
        if let turnId { obj["turnId"] = turnId }
        if let data = try? JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys]),
           let body = String(data: data, encoding: .utf8) {
            try? (body + "\n").write(toFile: statePath, atomically: true, encoding: .utf8)
        }
    }

    /// `bridge/ack`: simulate the bridge acknowledging a HUD inbox or control line.
    static func ack(_ kind: String) {
        try? FileManager.default.createDirectory(atPath: bridgeDir, withIntermediateDirectories: true)
        let ms = Int(Date().timeIntervalSince1970 * 1000)
        try? "{\"kind\":\"\(kind)\",\"at\":\(ms)}\n".write(toFile: bridgeAckPath, atomically: true, encoding: .utf8)
    }

    /// Remove `bridge/state.json` so the HUD runs without a bridge (`modBusy == nil`).
    static func noBridge() {
        try? FileManager.default.removeItem(atPath: statePath)
    }

    /// `activity-action`: `dw` has just acted on the screen.
    static func act() {
        FileManager.default.createFile(atPath: actionStampPath, contents: Data())
    }

    /// `activity-narration`: `dw` has just narrated (`dw say`).
    static func narrate() {
        FileManager.default.createFile(atPath: narrationStampPath, contents: Data())
    }

    /// Backdate `activity-action` and `activity-narration` so the no-bridge recency window (15 s)
    /// expires immediately and the check waits only for the real 6 s hold.
    ///
    /// @param seconds - How many seconds in the past to stamp both files (when present).
    static func ageActivityStamps(by seconds: TimeInterval) {
        let past = Date().addingTimeInterval(-seconds)
        for path in [actionStampPath, narrationStampPath] where exists(path) {
            try? FileManager.default.setAttributes([.modificationDate: past], ofItemAtPath: path)
        }
    }

    /// `bridge/tool-running`: present while a tool call executes; removed when none runs.
    static func toolRunning(_ running: Bool, className: String = "other") {
        if running {
            let startedAt = Int(Date().timeIntervalSince1970 * 1000)
            try? "{\"count\": 1, \"class\": \"\(className)\", \"startedAt\": \(startedAt)}\n".write(toFile: toolRunningPath, atomically: true, encoding: .utf8)
        } else {
            try? FileManager.default.removeItem(atPath: toolRunningPath)
        }
    }

    /// `bridge/tool-class`: what the newest tool call of the turn is ("skill", "other").
    static func toolClass(_ name: String) {
        try? name.write(toFile: toolClassPath, atomically: true, encoding: .utf8)
    }

    /// `bridge/stop`: the stop switch.
    static func stop(_ on: Bool) {
        try? (on ? "on" : "off").write(toFile: stopSwitchPath, atomically: true, encoding: .utf8)
    }

    /// `place.json`: where `dw stage` wants the bar, applied by the HUD on its next refresh.
    static func placeBar(x: CGFloat, y: CGFloat, width: CGFloat) {
        try? "{\"bar\": [\(x), \(y), \(width)]}\n".write(toFile: placeRequestPath, atomically: true, encoding: .utf8)
    }
}

/// The clock the check holds in place of the HUD's own: it moves only when the check moves it.
///
/// Why it exists: a fade or a rhythm timed on the real clock can be missed or mistaken on a busy
/// machine. The check steps this clock by an exact amount and lets the HUD's own timer take the step.
final class CheckClock {
    /// Seconds. It starts away from zero so that a clock that restarts at zero would show.
    var now: TimeInterval = 100
}

// MARK: endings

/// Pre-allocated C buffer written by the signal handler (async-signal-safe: no Swift Array bridging).
private var endingMessagePtr: UnsafePointer<CChar>?
private var endingMessageLen: Int = 0

/// End the run with a line that says where the evidence is, when the process crashes, is interrupted
/// (SIGINT, SIGTERM, SIGHUP), or runs too long.
///
/// Why it exists: the script becomes this program, so no wrapper is left to say what happened. A
/// crash, signal or hang would otherwise end without a last line and with a scratch HUD nobody
/// explains. Sets O_NONBLOCK on stdout before writing so a full unread pipe never blocks `_exit`.
///
/// @param folder - The scratch folder, named in the line.
/// @param limit - Seconds after which the run ends itself, whatever it is doing.
func installEndings(folder: String, limit: UInt32) {
    let text = "hud-acting-check: the check's process was ended by a signal (interrupted, crashed, or \(limit) s passed) and nothing of it is left on screen; "
        + "kept \(folder): read acting.log there, then run the check again\n"
    if let dup = strdup(text) {
        endingMessagePtr = UnsafePointer(dup)
        endingMessageLen = strlen(dup)
    }
    for number in [SIGINT, SIGTERM, SIGHUP, SIGALRM, SIGSEGV, SIGBUS, SIGILL, SIGTRAP, SIGABRT] {
        signal(number) { sig in
            if let ptr = endingMessagePtr, endingMessageLen > 0 {
                // Non-blocking write: a caller holding stdout open without reading must never stall exit
                let flags = fcntl(STDOUT_FILENO, F_GETFL, 0)
                if flags >= 0 { _ = fcntl(STDOUT_FILENO, F_SETFL, flags | O_NONBLOCK) }
                _ = write(STDOUT_FILENO, ptr, endingMessageLen)
            }
            let code: Int32 = (sig == SIGINT || sig == SIGTERM || sig == SIGHUP) ? (128 + sig) : 1
            _exit(code)
        }
    }
    alarm(limit)
}
