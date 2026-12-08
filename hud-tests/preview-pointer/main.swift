// Entry point for the real-pointer Code preview check (issue #17), built and exec'd by
// scripts/hud-preview-pointer-check. Compiled with every hud/*.swift except hud/main.swift,
// alongside hud-tests/support/Report.swift and hud-tests/preview-pointer/*.swift.
//
// Two modes:
//   1. Backdrop child: `hud-preview-pointer-check <scratch> --backdrop <timeoutSeconds> <parentPID>`
//      Shows borderless non-activating inert backdrop panels over every screen and quits on its own.
//   2. Check runner:   `hud-preview-pointer-check <scratch> [--captures] [--keep]`
//      Enforces S3 guards (scratch marker, no live scratch HUD, no live walkthrough HUD, quiet
//      settings, no running StatusHUD), verifies screen (N0) and Accessibility permission (N4),
//      starts the inert backdrop child, starts the real HUD with no mocked seams, runs P1 to P4,
//      and restores the clipboard, pointer position and screen before exiting.
import AppKit
import ApplicationServices

let arguments = CommandLine.arguments
let scratchFolder = arguments.count > 1 ? arguments[1] : ""
let flags = Array(arguments.dropFirst(2))

// Mode 1: inert backdrop child process (never accesses HUD state globals or real state folder)
if flags.first == "--backdrop" {
    let timeout = flags.count > 1 ? (Int(flags[1]) ?? 300) : 300
    let parentPID = flags.count > 2 ? (pid_t(flags[2]) ?? 0) : 0
    runBackdropMode(timeoutSeconds: timeout, parentPID: parentPID)
}

let report = TestReport(script: "hud-preview-pointer-check")

/// Read a live PID from `<folder>/hud.pid`, or nil when absent, malformed or not running.
///
/// @param folder - State directory containing `hud.pid`.
/// @returns Running process ID if alive, otherwise nil.
func livePID(in folder: String) -> pid_t? {
    guard let text = try? String(contentsOfFile: "\(folder)/hud.pid", encoding: .utf8),
          let pid = pid_t(text.trimmingCharacters(in: .whitespacesAndNewlines)),
          pid > 0, kill(pid, 0) == 0 else { return nil }
    return pid
}

/// Find a running `StatusHUD` process (the live walkthrough HUD binary), if any.
///
/// @returns The first running `StatusHUD` PID, or nil when none is running.
func runningStatusHUDPid() -> pid_t? {
    let task = Process()
    let pipe = Pipe()
    task.executableURL = URL(fileURLWithPath: "/usr/bin/pgrep")
    task.arguments = ["-x", "StatusHUD"]
    task.standardOutput = pipe
    task.standardError = FileHandle.nullDevice
    guard (try? task.run()) != nil else { return nil }
    let data = pipe.fileHandleForReading.readDataToEndOfFile()
    task.waitUntilExit()
    guard task.terminationStatus == 0,
          let line = String(data: data, encoding: .utf8)?.split(separator: "\n").first,
          let pid = pid_t(line.trimmingCharacters(in: .whitespacesAndNewlines)),
          pid > 0 else { return nil }
    return pid
}

/// S3: verify scratch folder isolation, run marker, no live walkthrough HUD, and safe settings
/// BEFORE showing any window, starting the backdrop, starting the HUD, or moving the pointer.
///
/// @returns Fault description if the run must refuse, or nil when safe to proceed.
func scratchFolderFault() -> (found: String, expected: String)? {
    // Argument 1 must match the HUD's stateDir so the real state folder can never be used
    guard arguments.count > 1, !scratchFolder.hasPrefix("--"), stateDir == scratchFolder else {
        return ("state folder \(stateDir)", "the scratch folder as the first argument; run scripts/hud-preview-pointer-check, not this program")
    }
    // Single-use run marker written by scripts/hud-preview-pointer-check
    let marker = "\(scratchFolder)/.hud-preview-pointer-check"
    let run = ProcessInfo.processInfo.environment["HUD_PREVIEW_POINTER_CHECK_RUN"] ?? ""
    let written = (try? String(contentsOfFile: marker, encoding: .utf8))?.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !run.isEmpty, written == run else {
        return ("no marker of this run in \(scratchFolder)", "the marker scripts/hud-preview-pointer-check writes; run that script, which makes a new folder each time")
    }
    // Never touch a folder whose own HUD is alive
    if let pid = livePID(in: scratchFolder) {
        return ("a HUD is running on \(scratchFolder) (process \(pid))", "a folder no HUD uses")
    }
    // Refuse while a live walkthrough HUD runs in the real/configured state folder
    let env = ProcessInfo.processInfo.environment
    let liveState = [env["HUD_PREVIEW_POINTER_LIVE_STATE"], env["DW_HOME"]]
        .compactMap { $0 }
        .first { !$0.isEmpty }
        ?? "\(NSHomeDirectory())/.local/state/desktop-walkthrough"
    if let pid = livePID(in: liveState) {
        return ("a walkthrough HUD is running on \(liveState) (process \(pid))", "no live HUD before driving the real pointer")
    }
    // Scratch settings must never register global stop, hide, or summon-mirror shortcuts
    guard !settings.isOn("stop.hotkey"), settings.value("hud.toggleKey") == 0, settings.value("mirror.summonKey") == 0 else {
        return ("settings that register a system-wide shortcut (stop.hotkey \(settings.value("stop.hotkey")), hud.toggleKey \(settings.value("hud.toggleKey")), mirror.summonKey \(settings.value("mirror.summonKey")))",
                "all 0 in \(scratchFolder)/settings.json")
    }
    // Final defense: refuse if any StatusHUD binary is running anywhere on this machine
    if let pid = runningStatusHUDPid() {
        return ("a StatusHUD process is running (process \(pid))", "no live HUD before driving the real pointer")
    }
    try? FileManager.default.removeItem(atPath: marker)
    return nil
}

/// Prepared signal message written on crash or timeout (signal handlers may call only async-signal-safe functions).
private var pointerEndingMessage: [CChar] = []

/// Install a hard timeout and crash signal handlers so a hung run exits cleanly and reports its kept folder.
///
/// @param folder - Scratch folder path included in the abort line.
/// @param limit - Maximum seconds before SIGALRM terminates the run.
func installPointerEndings(folder: String, limit: UInt32) {
    pointerEndingMessage = Array(("hud-preview-pointer-check: the check's process was ended by a signal (a crash, or \(limit) s passed); "
        + "kept \(folder): read pointer.log there, then run the check again\n").utf8CString)
    for number in [SIGALRM, SIGSEGV, SIGBUS, SIGILL, SIGTRAP, SIGABRT] {
        signal(number) { _ in
            _ = write(STDOUT_FILENO, pointerEndingMessage, pointerEndingMessage.count - 1)
            _exit(1)
        }
    }
    alarm(limit)
}

/// Print final summary, keep or delete scratch folder, and exit.
func endRun(notChecked reason: String? = nil) -> Never {
    if report.failed == 0, reason == nil, !flags.contains("--keep"), !flags.contains("--captures") {
        try? FileManager.default.removeItem(atPath: scratchFolder)
    } else {
        print("hud-preview-pointer-check: kept \(scratchFolder)")
    }
    exit(report.finish(notChecked: reason))
}

// S3: all safety guards run before touching AppKit, backdrop, clipboard or pointer
if let fault = scratchFolderFault() {
    var s3 = Expectation()
    s3.isTrue(false, found: fault.found, expected: fault.expected)
    report.record("S3", "the check runs on a scratch folder made for this run, with no live walkthrough HUD and off global shortcuts", s3)
    exit(report.finish())
}
report.record("S3", "the check runs on a scratch folder made for this run, with no live walkthrough HUD and off global shortcuts", Expectation())
installPointerEndings(folder: scratchFolder, limit: 180)

// N0: verify a window-server screen session exists
_ = NSApplication.shared
guard let screen = NSScreen.main else {
    endRun(notChecked: "N0, this process has no screen to draw on (no window server session, as over ssh): run it in a logged-in macOS session. Nothing was checked")
}

// N4: verify Accessibility permission before showing the backdrop or posting any CGEvent
guard AXIsProcessTrusted() else {
    endRun(notChecked: "N4, Accessibility is not allowed for this terminal (System Settings, Privacy & Security, Accessibility): allow it and run the check again. Nothing was checked")
}

// Prepare clipboard guard, real pointer tracker and inert backdrop before launching the HUD
let clipboard = ClipboardGuard()
let pointer = RealPointer()
let backdrop = BackdropProcess(executablePath: arguments[0], scratchFolder: scratchFolder, timeoutSeconds: 300)

func cleanupAll() {
    pointer.cleanup()
    clipboard.restore()
    backdrop.stop()
}

// Graceful Ctrl-C / SIGTERM cleanup restores pointer, clipboard and tears down the backdrop immediately
var signalSources: [DispatchSourceSignal] = []
for sig in [SIGINT, SIGTERM] {
    signal(sig, SIG_IGN)
    let source = DispatchSource.makeSignalSource(signal: sig, queue: .main)
    source.setEventHandler {
        cleanupAll()
        print("hud-preview-pointer-check: interrupted; kept \(scratchFolder)")
        exit(1)
    }
    source.resume()
    signalSources.append(source)
}

// Start the inert fullscreen backdrop first so any subsequent stray press lands on nothing
guard backdrop.start(within: 10) else {
    cleanupAll()
    var s4 = Expectation()
    s4.isTrue(false, found: "the inert backdrop failed to appear on screen within 10 s; see \(scratchFolder)/pointer.log",
              expected: "an inert borderless non-activating backdrop covering the screen")
    report.record("S4", "the inert backdrop is on screen and the scratch HUD shows page 1 with real pointer, clock and Command-C", s4)
    endRun()
}

// Tuck the scratch status bar at the bottom-right under the explainer so the left side and the area
// below the Code preview are open inert backdrop
let visible = screen.visibleFrame
let barWidth: CGFloat = min(400, max(280, visible.width - 40))
try? "\(visible.maxX - barWidth - 12),\(visible.minY + 4)".write(toFile: positionPath, atomically: true, encoding: .utf8)
try? "\(Int(barWidth))".write(toFile: widthPath, atomically: true, encoding: .utf8)
try? "40".write(toFile: heightPath, atomically: true, encoding: .utf8)
try? "The real-pointer preview check is running".write(toFile: statusPath, atomically: true, encoding: .utf8)
try? FileManager.default.createDirectory(atPath: bridgeDir, withIntermediateDirectories: true)
try? "{\"busy\": false}\n".write(toFile: statePath, atomically: true, encoding: .utf8)

// Start the real HUD with zero mocked pointer/clock/button/clipboard/Command-C seams
let hud = startHUD()
// Keep VoiceOver silent and never launch external browsers during an automated run
hud.speak = { _ in }
hud.codePreviews.open = { _ in }

Timer.scheduledTimer(withTimeInterval: 0.05, repeats: false) { _ in
    let check = PointerPreviewCheck(hud: hud, report: report, pointer: pointer, clipboard: clipboard,
                                    scratch: scratchFolder, wantsCaptures: flags.contains("--captures"))
    // S4: verify bar, page 1, floating explainer above backdrop, no global stop/hide hotkeys, and link layout
    var s4 = Expectation()
    let drawn = reach(within: 10) { hud.panel.isVisible && hud.box.frame.width > 0 }
    let paged = reach(within: 10) { hud.explainer.shown == 1 && hud.explainer.panel.isVisible }
    if paged { hud.explainer.bringToFront() }
    let linkFound = paged ? reach(within: 15) { check.firstCodeLinkCenter() != nil } : false

    s4.isTrue(drawn, found: "status bar did not draw within 10 s; see \(scratchFolder)/pointer.log", expected: "the scratch status bar on screen")
    s4.isTrue(paged, found: "explainer shows page \(hud.explainer.shown) (visible: \(hud.explainer.panel.isVisible))", expected: "page 1 of the fixture in the explainer")
    s4.equal(hud.explainer.panel.level, .floating, "explainer window level (above inert backdrop)")
    s4.equal([hud.stopHotKey.isEnabled, hud.toggleHotKey.isEnabled, hud.toggleChord.isEnabled, hud.summonMirrorHotKey.isEnabled, hud.summonMirrorChord.isEnabled],
             [false, false, false, false, false],
             "global stop, hide, and summon-mirror shortcuts registered")
    s4.equal(hud.codePreviews.hearsClicks, true, "previews hear real mouse-down events")
    s4.isTrue(linkFound, found: "page 1 reported no box for Board.tsx#L289-L307 within 15 s", expected: "first code link rendered and measurable")
    report.record("S4", "the inert backdrop is on screen and the scratch HUD shows page 1 with real pointer, clock and Command-C", s4)

    guard drawn, paged, linkFound else {
        cleanupAll()
        endRun()
    }

    check.run()
    cleanupAll()
    endRun()
}
NSApplication.shared.run()
