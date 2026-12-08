// Inert fullscreen backdrop for the real-pointer preview check (issue #17).
//
// Runs as a separate accessory process (`hud-preview-pointer-check <scratch> --backdrop <timeout> <parentPID>`):
// one borderless, non-activating panel per connected display at window level normal + 1 (above all
// normal user app windows, below the scratch HUD's floating Explainer and Code previews). Every
// mouse, scroll, keyboard and gesture event that lands on it is swallowed, and the process exits on
// its own after the timeout, when the parent process exits, or on SIGTERM/SIGINT.
import AppKit

/// Borderless non-activating panel that swallows every user input event.
///
/// Why it exists: real CGEvent clicks and drags that miss or leave the scratch HUD must never reach
/// a user app window underneath. Created once per display by {@link runBackdropMode}.
final class InertBackdropPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }

    override func sendEvent(_ event: NSEvent) {
        switch event.type {
        case .appKitDefined, .systemDefined, .applicationDefined:
            super.sendEvent(event)
        default:
            // Swallow every mouse, scroll, keyboard and gesture event so nothing reaches apps underneath
            break
        }
    }
}

/// Run the process in inert-backdrop mode: cover every connected screen, report ready window IDs on
/// standard output, and quit automatically on timeout, parent exit or termination signal.
///
/// Why it exists: keeping the backdrop in a separate process isolates stray clicks from the scratch
/// HUD's own local event monitors and guarantees independent self-destruction if the check crashes.
/// Called by main.swift when invoked with `--backdrop <timeoutSeconds> <parentPID>`.
///
/// @param timeoutSeconds - Hard upper bound in seconds before the backdrop exits itself (clamped to 1...600).
/// @param parentPID - PID of the parent check process to watch; 0 disables parent watching.
func runBackdropMode(timeoutSeconds: Int, parentPID: pid_t) -> Never {
    let clampedTimeout = max(1, min(600, timeoutSeconds))
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)

    // OS-level hard limit and immediate exit on termination signals so no backdrop can linger
    signal(SIGALRM) { _ in _exit(0) }
    signal(SIGTERM) { _ in _exit(0) }
    signal(SIGINT) { _ in _exit(0) }
    alarm(UInt32(clampedTimeout))

    // Strictly between .normal (0) and .floating (3): covers user apps, stays under floating Explainer and Code previews
    let level = NSWindow.Level(rawValue: NSWindow.Level.normal.rawValue + 1)
    let scrim = NSColor(srgbRed: 0.05, green: 0.07, blue: 0.10, alpha: 0.55)
    var panels: [InertBackdropPanel] = []
    var windowIDs: [String] = []

    for screen in NSScreen.screens {
        let panel = InertBackdropPanel(contentRect: screen.frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.level = level
        panel.collectionBehavior = [.canJoinAllSpaces, .stationary, .ignoresCycle]
        panel.isOpaque = false
        // Non-zero alpha ensures WindowServer hit-tests every pixel as solid instead of click-through
        panel.backgroundColor = scrim
        panel.hasShadow = false
        panel.hidesOnDeactivate = false
        panel.ignoresMouseEvents = false
        panel.orderFrontRegardless()
        panels.append(panel)
        windowIDs.append("\(panel.windowNumber)")
    }

    // Notify parent once all backdrop panels are ordered on screen
    print("backdrop-ready \(windowIDs.joined(separator: " "))")
    fflush(stdout)

    // Graceful AppKit self-destruct timer matching the alarm limit
    Timer.scheduledTimer(withTimeInterval: TimeInterval(clampedTimeout), repeats: false) { _ in
        _ = panels.count
        NSApp.terminate(nil)
    }
    // Quit within 0.5 s if the parent check process exits or is killed
    if parentPID > 1 {
        Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { _ in
            if kill(parentPID, 0) != 0 { NSApp.terminate(nil) }
        }
    }

    app.run()
    exit(0)
}

/// Manages the child inert-backdrop process for one run of the real-pointer check.
///
/// Why it exists: the check must confirm the inert backdrop is genuinely on screen before starting
/// the scratch HUD or posting any CGEvent, and must tear it down cleanly on every exit path.
/// Created and stopped by main.swift.
final class BackdropProcess {
    private let executablePath: String
    private let scratchFolder: String
    private let timeoutSeconds: Int
    private var process: Process?
    private var outputPipe: Pipe?
    /// Window numbers reported by the backdrop child process once ordered on screen.
    private(set) var windowIDs: [Int] = []

    /// @param executablePath - Path of the compiled `hud-preview-pointer-check` binary.
    /// @param scratchFolder - Scratch state folder passed as argument 1 to the child process.
    /// @param timeoutSeconds - Self-destruct timeout handed to the backdrop child.
    init(executablePath: String, scratchFolder: String, timeoutSeconds: Int = 300) {
        self.executablePath = executablePath
        self.scratchFolder = scratchFolder
        self.timeoutSeconds = timeoutSeconds
    }

    /// Launch the inert backdrop child and wait until its windows are reported and visible on the window server.
    ///
    /// @param limit - Maximum seconds to wait for the backdrop to appear on screen.
    /// @returns True when at least one backdrop window is live on the window server.
    func start(within limit: TimeInterval = 10) -> Bool {
        let task = Process()
        let pipe = Pipe()
        task.executableURL = URL(fileURLWithPath: executablePath)
        task.arguments = [scratchFolder, "--backdrop", "\(timeoutSeconds)", "\(ProcessInfo.processInfo.processIdentifier)"]
        task.standardOutput = pipe
        task.standardError = FileHandle.standardError

        let lock = NSLock()
        var readyLine: String?
        let reader = pipe.fileHandleForReading
        DispatchQueue.global(qos: .userInitiated).async {
            var accumulated = Data()
            while true {
                let chunk = reader.availableData
                if chunk.isEmpty { break }
                accumulated.append(chunk)
                if let text = String(data: accumulated, encoding: .utf8),
                   let line = text.split(separator: "\n").first(where: { $0.hasPrefix("backdrop-ready") }) {
                    lock.lock()
                    readyLine = String(line)
                    lock.unlock()
                    break
                }
            }
        }

        guard (try? task.run()) != nil else { return false }
        process = task
        outputPipe = pipe

        let gotLine = reach(within: limit) {
            lock.lock()
            let done = readyLine != nil
            lock.unlock()
            return done || !task.isRunning
        }
        lock.lock()
        let line = readyLine
        lock.unlock()
        guard gotLine, let line, task.isRunning else {
            stop()
            return false
        }

        let ids = line.split(separator: " ").dropFirst().compactMap { Int($0) }.filter { $0 > 0 }
        guard !ids.isEmpty else {
            stop()
            return false
        }
        windowIDs = ids

        // Confirm through the window server that at least one backdrop window is genuinely on screen
        let visible = reach(within: limit) {
            ids.contains { WindowServer.isWindowOnScreen($0) }
        }
        if !visible { stop() }
        return visible
    }

    /// Terminate the backdrop child process if it is running. Safe to call more than once.
    func stop() {
        defer { outputPipe = nil }
        guard let task = process else { return }
        process = nil
        if task.isRunning {
            let pid = task.processIdentifier
            task.terminate()
            let deadline = Date().addingTimeInterval(1.0)
            while task.isRunning && Date() < deadline {
                usleep(20_000)
            }
            if task.isRunning && pid > 0 { kill(pid, SIGKILL) }
        }
    }
}
