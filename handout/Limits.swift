// Limits — per-page/run timeout limit parsing and timeout diagnostic formatting for HandoutRenderer.
//
// Why it exists: kept separate from AppKit/WebKit startup in handout/main.swift so non-GUI checks
// (scripts/dw-check) can compile and exercise limit parsing and load-average diagnostics directly
// without opening a window on screen.
import Darwin
import Foundation

/// Default per-page render limit for `--hud` mode when `DW_HANDOUT_PAGE_LIMIT_MS` is unset or
/// invalid (matches `PAGE_RENDER_LIMIT_MS` in packages/handout/src/constants.ts).
let defaultHudPageLimitMs = 30_000

/// Parse a positive millisecond limit (up to 9 ASCII digits) from an environment variable, falling
/// back to `fallback` when unset, empty, non-numeric, out of range, or zero.
func parseLimitMs(_ raw: String?, fallback: Int) -> Int {
    guard let raw, !raw.isEmpty, raw.count <= 9,
          raw.unicodeScalars.allSatisfy({ $0.value >= 0x30 && $0.value <= 0x39 }),
          let value = Int(raw), value >= 1 else {
        return fallback
    }
    return value
}

/// Format 1-, 5- and 15-minute load averages for timeout diagnostics (`load average 1.23 1.00 0.90`),
/// using the POSIX locale so decimals always format with `.`.
func formatLoadAverage(_ samples: [Double]) -> String {
    guard !samples.isEmpty else { return "load average unavailable" }
    let posix = Locale(identifier: "en_US_POSIX")
    let values = samples.map { String(format: "%.2f", locale: posix, $0) }.joined(separator: " ")
    return "load average \(values)"
}

/// Current system load average from `getloadavg(3)`, formatted for timeout diagnostics.
func currentLoadAverage() -> String {
    var samples = [Double](repeating: 0, count: 3)
    let count = getloadavg(&samples, 3)
    guard count > 0 else { return "load average unavailable" }
    return formatLoadAverage(Array(samples.prefix(Int(count))))
}

/// Diagnostic text for a per-page render timeout, naming the limit hit and current load average.
func pageRenderTimeoutMessage(page: Int, limitMs: Int, loadAverage: String = currentLoadAverage()) -> String {
    "page \(page) did not finish rendering within \(limitMs / 1000) s (page render limit hit, \(loadAverage))"
}

/// Diagnostic text for a verification open timeout, naming the limit hit and current load average.
func verifyOpenTimeoutMessage(limitMs: Int, loadAverage: String = currentLoadAverage()) -> String {
    "the finished Handout did not open within \(limitMs / 1000) s (page render limit hit, \(loadAverage))"
}

/// Diagnostic text for a whole-run timeout, naming the limit hit and current load average.
func runTimeoutMessage(limitMs: Int, loadAverage: String = currentLoadAverage()) -> String {
    "the export took longer than \(limitMs / 1000) s (run limit hit, \(loadAverage))"
}

/// Diagnostic text for a `--hud` page timeout, naming the limit hit and current load average.
func hudRenderTimeoutMessage(page: String, limitMs: Int, loadAverage: String = currentLoadAverage()) -> String {
    "\(page) did not report within \(limitMs / 1000) s (page render limit hit, \(loadAverage))"
}
