// First launches of the HUD for the acting check (issue 14): the acting check starts this same program
// once more on a scratch folder of its own (`hud-acting-check <folder> --first-launch`), which starts the
// real HUD as hud/main.swift does, writes what that HUD shows into `first-launch.json` and ends. The
// HUD of the check itself cannot start a second time: its state folder is fixed for its process.
// W41 to W43, W46, W47 and the second half of W39 read those reports and the files the HUD left in the folder.
import AppKit

/// What one first launch reported: the HUD's own objects a moment after it started.
struct FirstLaunchReport {
    /// The Status bar's frame.
    let bar: NSRect
    /// Default Layout's frame on the bar's screen, as that HUD works it out.
    let layoutBar: NSRect
    /// The frame and the visible frame of the bar's screen.
    let screen: NSRect
    let visible: NSRect
    /// The status line a moment after the launch.
    let statusLine: String
    /// What the HUD said to VoiceOver until then, the check holding its voice.
    let spoken: [String]
    /// The process the HUD ran in.
    let pid: Int
}

/// Run as the second form of the program: one first launch of the real HUD on the folder the acting
/// check prepared, reported to `first-launch.json` in it; then the process ends.
///
/// Why it exists: the first launch of a HUD with layouts applies Default Layout once (issue 14), and
/// only a HUD that starts on a state folder can show what it does then. Called by main.swift when the
/// check started it with `--first-launch`, after S3 accepted the folder.
///
/// @param folder - The scratch folder: the HUD's state folder, where the report goes.
func runFirstLaunch(folder: String) -> Never {
    let hud = startHUD()
    // Nothing goes to VoiceOver: what the HUD says is kept for the report. Replaced before the run loop
    // runs, which is when the HUD says what its launch did
    var spoken: [String] = []
    hud.speak = { spoken.append($0) }
    Timer.scheduledTimer(withTimeInterval: 0.05, repeats: false) { _ in
        reach(within: 10) { hud.panel.isVisible && hud.box.frame.width > 0 }
        // The first refreshes: the status line, and what the launch said
        spin(0.6)
        let screen = hud.panel.screen ?? NSScreen.main
        func numbers(_ rect: NSRect?) -> [Double] { rect.map { [$0.minX, $0.minY, $0.width, $0.height].map { Double($0) } } ?? [] }
        let report: [String: Any] = [
            "bar": numbers(hud.panel.frame),
            "layoutBar": numbers(screen.map { hud.defaultBarFrame(on: $0) }),
            "screen": numbers(screen?.frame),
            "visible": numbers(screen?.visibleFrame),
            "statusLine": hud.label.stringValue,
            "spoken": spoken,
            "pid": Int(ProcessInfo.processInfo.processIdentifier),
        ]
        if let data = try? JSONSerialization.data(withJSONObject: report) {
            try? data.write(to: URL(fileURLWithPath: "\(folder)/first-launch.json"), options: .atomic)
        }
        exit(0)
    }
    NSApplication.shared.run()
    exit(0)
}

extension ActingCheck {
    // MARK: first launches

    /// Make a scratch folder for one first launch, inside the check's own: its settings keep that HUD
    /// quiet and off the keyboard, and the frames are those a user's earlier version left.
    ///
    /// @param name - The folder's name.
    /// @param appliedBefore - True: its settings say Default Layout was applied once already.
    /// @param frames - The saved frames, by file name (`hud-position`, …), as their text.
    /// @returns The folder's path.
    func firstLaunchFolder(_ name: String, appliedBefore: Bool, frames: [String: String]) -> String {
        let folder = "\(scratch)/\(name)"
        try? FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true)
        let applied = appliedBefore ? "\n  \"layout.applied\": 1," : ""
        let quiet = """
        {\(applied)
          "ask.sound": 0,
          "explain.visible": 0,
          "feedback.sound": 0,
          "hud.toggleKey": 0,
          "keycast.show": 0,
          "mirror.visible": 0,
          "stop.hotkey": 0
        }
        """
        try? quiet.write(toFile: "\(folder)/settings.json", atomically: true, encoding: .utf8)
        try? "The first-launch check is running".write(toFile: "\(folder)/status.txt", atomically: true, encoding: .utf8)
        for (file, text) in frames { try? text.write(toFile: "\(folder)/\(file)", atomically: true, encoding: .utf8) }
        return folder
    }

    /// Start this program on a folder as a first launch of the HUD and read its report.
    ///
    /// The folder gets a marker of this run, which the program's S3 asks for and uses up. What that HUD
    /// wrote to standard error goes to `hud.log` in the folder, as `dw` sends it there.
    ///
    /// @param folder - A folder made by {@link ActingCheck.firstLaunchFolder}.
    /// @returns The report, or nil when the launch wrote none within 30 s.
    func firstLaunch(in folder: String) -> FirstLaunchReport? {
        let run = ProcessInfo.processInfo.environment["HUD_ACTING_CHECK_RUN"] ?? ""
        try? "\(run)\n".write(toFile: "\(folder)/.hud-acting-check", atomically: true, encoding: .utf8)
        try? FileManager.default.removeItem(atPath: "\(folder)/first-launch.json")
        FileManager.default.createFile(atPath: "\(folder)/first-launch.out", contents: nil)
        FileManager.default.createFile(atPath: "\(folder)/hud.log", contents: nil)
        let process = Process()
        process.executableURL = URL(fileURLWithPath: Bundle.main.executablePath ?? CommandLine.arguments[0])
        process.arguments = [folder, "--first-launch"]
        process.standardOutput = FileHandle(forWritingAtPath: "\(folder)/first-launch.out")
        process.standardError = FileHandle(forWritingAtPath: "\(folder)/hud.log")
        guard (try? process.run()) != nil else { return nil }
        // The check's own HUD keeps running meanwhile
        reach(within: 30) { !process.isRunning }
        if process.isRunning { process.terminate() }
        guard let data = FileManager.default.contents(atPath: "\(folder)/first-launch.json"),
              let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return nil }
        func rect(_ key: String) -> NSRect {
            let v = (object[key] as? [Double]) ?? []
            return v.count == 4 ? NSRect(x: v[0], y: v[1], width: v[2], height: v[3]) : .zero
        }
        return FirstLaunchReport(bar: rect("bar"), layoutBar: rect("layoutBar"), screen: rect("screen"), visible: rect("visible"),
                                 statusLine: object["statusLine"] as? String ?? "", spoken: object["spoken"] as? [String] ?? [],
                                 pid: object["pid"] as? Int ?? 0)
    }

    /// The saved frames an earlier version left: the bar 1000 × 60 pt low on the main screen, the Explainer as
    /// high as the visible frame on its right, the Mirror in the lower half. Written as a user's files may be
    /// written, in whole numbers, not in the HUD's own form, so a file the HUD writes again shows.
    func earlierFrames() -> [String: String] {
        let screen = NSScreen.main?.frame ?? .zero, visible = NSScreen.main?.visibleFrame ?? .zero
        let width = Int(min(max(560, visible.width * 0.42), visible.width))
        return [
            "hud-position": "\(Int(screen.minX) + 20),\(Int(screen.minY) + 120)",
            "hud-width": "1000",
            "hud-height": "60",
            "explain-frame": "\(Int(visible.maxX) - width),\(Int(visible.minY)),\(width),\(Int(visible.height))",
            "mirror-frame": "\(Int(screen.minX) + 40),\(Int(screen.minY) + 120),700,400",
        ]
    }

    /// W41 to W43, W46 and W47: a first launch applies Default Layout once and keeps what was there; a
    /// later launch leaves a dragged bar where it is; a launch that cannot keep what was there applies
    /// nothing, and a bar with a saved place alone then starts as before layouts; README.md's way back
    /// gives the next launch the bar from before the layout.
    func firstLaunches() {
        let earlier = earlierFrames()
        let folder = firstLaunchFolder("first-launch", appliedBefore: false, frames: earlier)
        let names = earlier.keys.sorted()

        // Value: protects=issue 14: the first launch of this version, on frames an earlier
        //   version saved, puts the bar in Default Layout once (settings.json then says layout.applied 1), copies the
        //   saved frames that existed into layout-before/ byte for byte, says so on the status line and to VoiceOver,
        //   lowers the Explainer's top to the bar's lower edge and leaves its lower edge, and leaves a Mirror in the
        //   lower half and its file alone;
        //   fails_when=the launch keeps the old bar, applies the layout on every launch, overwrites the frames
        //   without a copy, says nothing, moves the whole Explainer or rewrites mirror-frame;
        //   why_new=nothing changed the saved frames at a launch before;
        //   seam=a first launch of this program on a folder of its own (FirstLaunch.swift), its voice held;
        //   no_claim=a launch by dw (the same startHUD, but dw's own build and environment); ask-position (not in
        //   the fixture: layout-before/ must then hold no copy of it); a display with a notch
        report.test("W41", "the first launch applies Default Layout once, keeps the earlier frames in layout-before/, says so, and clears the Explainer of the bar") { expect in
            // Arrange: the folder above, with the earlier frames and no layout.applied
            // Act
            let launched = firstLaunch(in: folder)
            // Assert
            guard let launched else { return expect.isTrue(false, found: "no report (see \(folder)/first-launch.out and hud.log)", expected: "the first launch's report") }
            expect.isTrue(same(launched.bar, launched.layoutBar), found: "the bar at \(launched.bar)", expected: "Default Layout's frame \(launched.layoutBar)")
            if launched.screen.maxY - launched.visible.maxY > 0 {
                expect.near(Double(launched.bar.maxY), Double(launched.visible.maxY), within: 0.5, "the bar's top edge against the menu bar's lower edge")
            }
            let settingsFile = (try? JSONSerialization.jsonObject(with: FileManager.default.contents(atPath: "\(folder)/settings.json") ?? Data())) as? [String: Any]
            expect.equal(settingsFile?["layout.applied"] as? Int, 1, "layout.applied in settings.json")
            let kept = ((try? FileManager.default.contentsOfDirectory(atPath: "\(folder)/layout-before")) ?? []).sorted()
            expect.equal(kept, names, "the files in layout-before/")
            for name in names {
                let copy = try? String(contentsOfFile: "\(folder)/layout-before/\(name)", encoding: .utf8)
                expect.equal(copy, earlier[name], "layout-before/\(name), byte for byte")
            }
            expect.equal(launched.statusLine, Self.noticeLine, "the status line at launch")
            expect.equal(launched.spoken.filter { $0 == "Default Layout を適用しました" }.count, 1, "times VoiceOver heard Default Layout を適用しました")
            let explain = (try? String(contentsOfFile: "\(folder)/explain-frame", encoding: .utf8))?.split(separator: ",").compactMap { Double($0) } ?? []
            let earlierExplain = (earlier["explain-frame"] ?? "").split(separator: ",").compactMap { Double($0) }
            expect.isTrue(explain.count == 4 && earlierExplain.count == 4 && explain[1] == earlierExplain[1]
                          && abs(explain[1] + explain[3] - Double(launched.bar.minY)) <= 0.5,
                          found: "explain-frame \(explain) (it was \(earlierExplain)), the bar's lower edge at \(launched.bar.minY)",
                          expected: "the same lower edge, and the top edge at the bar's lower edge")
            expect.equal(try? String(contentsOfFile: "\(folder)/mirror-frame", encoding: .utf8), earlier["mirror-frame"], "mirror-frame, byte for byte")
        }

        // Value: protects=issue 14: a bar the user drags away after the first launch stays where they put
        //   it when the HUD starts again: the layout is applied once, not at every launch;
        //   fails_when=layout.applied is not stored or not read, so every launch moves the bar back under the menu bar;
        //   why_new=nothing applied a layout at a launch before;
        //   seam=a second launch of this program on the same folder (FirstLaunch.swift); the drag is the file it leaves;
        //   no_claim=the drag itself (W37 drags the check's own bar)
        report.test("W42", "a bar dragged to the bottom after the first launch is at the bottom when the HUD starts again") { expect in
            // Arrange: the bar dragged to the bottom, as the drag's own file says
            let bottom = NSPoint(x: (NSScreen.main?.frame.minX ?? 0) + 20, y: (NSScreen.main?.frame.minY ?? 0) + 120)
            try? "\(bottom.x),\(bottom.y)".write(toFile: "\(folder)/hud-position", atomically: true, encoding: .utf8)
            let keptBefore = names.map { try? String(contentsOfFile: "\(folder)/layout-before/\($0)", encoding: .utf8) }
            // Act
            let launched = firstLaunch(in: folder)
            // Assert
            guard let launched else { return expect.isTrue(false, found: "no report (see \(folder)/first-launch.out and hud.log)", expected: "the second launch's report") }
            expect.equal(launched.bar.origin, bottom, "the bar's place after the second launch")
            expect.equal(launched.statusLine == Self.noticeLine, false, "the status line says the layout was applied")
            expect.equal(launched.spoken.contains("Default Layout を適用しました"), false, "VoiceOver heard Default Layout を適用しました")
            expect.equal(names.map { try? String(contentsOfFile: "\(folder)/layout-before/\($0)", encoding: .utf8) }, keptBefore, "layout-before/ after the second launch")
        }

        // Value: protects=issue 14: when the earlier frames cannot be kept (layout-before/ cannot be
        //   written), the first launch applies nothing: the bar stays where its files put it, settings.json gets no
        //   layout.applied (the next launch tries again), and hud.log says why;
        //   fails_when=the layout is applied anyway and the earlier frames are lost, or it is marked as applied;
        //   why_new=nothing copied frames at a launch before;
        //   seam=layout-before/ made read-only (mode 0500) by the check; a first launch of this program on a folder of
        //   its own (FirstLaunch.swift);
        //   no_claim=a full disk or another reason a copy fails (each throws the same way); a check run as root, which
        //   can write the folder all the same
        report.test("W43", "a first launch that cannot keep the earlier frames in layout-before/ leaves the bar where it was and tries again next time") { expect in
            // Arrange: the earlier frames, and layout-before/ that cannot be written
            let refused = firstLaunchFolder("first-launch-refused", appliedBefore: false, frames: earlier)
            try? FileManager.default.createDirectory(atPath: "\(refused)/layout-before", withIntermediateDirectories: true)
            try? FileManager.default.setAttributes([.posixPermissions: 0o500], ofItemAtPath: "\(refused)/layout-before")
            // Act
            let launched = firstLaunch(in: refused)
            // Writable again, so the scratch folder can be removed
            try? FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: "\(refused)/layout-before")
            // Assert
            guard let launched else { return expect.isTrue(false, found: "no report (see \(refused)/first-launch.out and hud.log)", expected: "the launch's report") }
            let screen = NSScreen.main?.frame ?? .zero
            expect.equal(launched.bar, NSRect(x: screen.minX + 20, y: screen.minY + 120, width: 1000, height: 60), "the bar's frame")
            let settingsFile = (try? JSONSerialization.jsonObject(with: FileManager.default.contents(atPath: "\(refused)/settings.json") ?? Data())) as? [String: Any]
            expect.equal(settingsFile != nil && settingsFile?["layout.applied"] == nil, true, "settings.json without layout.applied")
            let log = (try? String(contentsOfFile: "\(refused)/hud.log", encoding: .utf8)) ?? ""
            expect.isTrue(log.contains("Default Layout was not applied"), found: "hud.log: \(log.prefix(200))", expected: "a line that says Default Layout was not applied")
            expect.equal(launched.statusLine == Self.noticeLine, false, "the status line says the layout was applied")
        }

        // The frame a version before layouts gave a bar with a saved place and nothing else: 1240 pt wide at most, 60 high
        let screen = NSScreen.main?.frame ?? .zero
        let place = "\(Int(screen.minX) + 244),\(Int(screen.minY) + 22)"
        let before = NSRect(x: screen.minX + 244, y: screen.minY + 22, width: min(1240, screen.width - 40), height: 60)

        // Value: protects=issue 14: an install made before layouts saved its bar's place alone (its width and height only
        //   after a resize); when the first launch cannot keep that in layout-before/, the bar stays where the version
        //   before put it, its stop button and its trailing end on the screen;
        //   fails_when=placeStatusBar gives a saved place Default Layout's width (the whole screen) and height, so the
        //   bar runs past the screen's right edge;
        //   why_new=W43's fixture saves all three of the bar's files, the state of an install whose bar was resized;
        //   seam=layout-before/ made read-only (mode 0500); a first launch of this program on a folder of its own;
        //   no_claim=a check run as root, which can write the folder all the same
        report.test("W46", "a bar with a saved place alone, which the first launch cannot keep, starts there as before layouts: 60 pt high, on the screen") { expect in
            // Arrange: hud-position alone, and layout-before/ that cannot be written
            let refused = firstLaunchFolder("place-alone-refused", appliedBefore: false, frames: ["hud-position": place])
            try? FileManager.default.createDirectory(atPath: "\(refused)/layout-before", withIntermediateDirectories: true)
            try? FileManager.default.setAttributes([.posixPermissions: 0o500], ofItemAtPath: "\(refused)/layout-before")
            // Act
            let launched = firstLaunch(in: refused)
            try? FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: "\(refused)/layout-before")
            // Assert
            guard let launched else { return expect.isTrue(false, found: "no report (see \(refused)/first-launch.out and hud.log)", expected: "the launch's report") }
            expect.equal(launched.bar, before, "the bar's frame")
            expect.isTrue(launched.bar.maxX <= launched.screen.maxX, found: "the bar's right edge at \(launched.bar.maxX), the screen's at \(launched.screen.maxX)",
                          expected: "the bar's right edge on the screen")
        }

        // Value: protects=issue 14: README.md's way back to the frames from before the layout, done as it is written there
        //   after a first launch that applied the layout to an install with a saved place alone, gives the next launch the
        //   bar the version before gave, and the layout is not applied again;
        //   fails_when=the way back leaves the width and height the layout wrote (the bar comes back as wide as the screen
        //   at the old place), the README's commands no longer remove the six frame files, or the launch applies the
        //   layout again;
        //   why_new=nothing ran the README's commands;
        //   seam=the three lines of the README's sh block, run by /bin/sh in the folder with HOME pointing to a scratch
        //   home whose ~/.local/state/desktop-walkthrough is that folder; first launches of this program;
        //   no_claim=quitting the HUD (the first launch's process has ended when the lines run), the owner's shell (zsh and
        //   fish refuse a pattern that matches nothing, which an empty layout-before/ gives), and the real state folder
        report.test("W47", "README.md's way back after the first launch gives the next launch the bar as before layouts, and the layout is not applied again") { expect in
            // Arrange: a first launch on hud-position alone, which applies the layout
            let folder = firstLaunchFolder("way-back", appliedBefore: false, frames: ["hud-position": place])
            let applied = firstLaunch(in: folder)
            // Act: the README's lines, as written there
            let ran = runReadmeWayBack(in: folder)
            let left = ["hud-position", "hud-width", "hud-height", "explain-frame", "mirror-frame", "ask-position"].filter { exists("\(folder)/\($0)") }
            let position = try? String(contentsOfFile: "\(folder)/hud-position", encoding: .utf8)
            let launched = firstLaunch(in: folder)
            // Assert
            expect.isTrue(applied.map { same($0.bar, $0.layoutBar) } ?? false, found: "the first launch's bar at \(applied?.bar ?? .zero)",
                          expected: "Default Layout, applied by the first launch")
            expect.isTrue(ran != nil, found: "no sh block under ## Default Layout in README.md, or it did not run", expected: "the README's way back")
            expect.equal(ran ?? -1, 0, "the exit status of the README's lines")
            expect.equal(left, ["hud-position"], "the frame files after the README's lines")
            expect.equal(position, place, "hud-position after the README's lines, byte for byte")
            guard let launched else { return expect.isTrue(false, found: "no report (see \(folder)/first-launch.out and hud.log)", expected: "the next launch's report") }
            expect.equal(launched.bar, before, "the bar's frame at the next launch")
            expect.equal(launched.statusLine == Self.noticeLine, false, "the status line says the layout was applied")
            expect.equal(launched.spoken.contains("Default Layout を適用しました"), false, "VoiceOver heard Default Layout を適用しました")
        }
    }

    /// Run README.md's way back to the earlier frames (the sh block under `## Default Layout`) as it is written,
    /// on a folder that stands in for `~/.local/state/desktop-walkthrough`.
    ///
    /// @param folder - The state folder: a scratch home's `.local/state/desktop-walkthrough` is a link to it.
    /// @returns The lines' exit status, or nil when README.md has no such block or the lines could not be started.
    func runReadmeWayBack(in folder: String) -> Int32? {
        guard let readme = try? String(contentsOfFile: "README.md", encoding: .utf8),
              let section = readme.components(separatedBy: "\n## Default Layout\n").dropFirst().first,
              let block = section.components(separatedBy: "```sh\n").dropFirst().first?.components(separatedBy: "\n```").first else { return nil }
        let home = "\(scratch)/home-\((folder as NSString).lastPathComponent)"
        try? FileManager.default.createDirectory(atPath: "\(home)/.local/state", withIntermediateDirectories: true)
        try? FileManager.default.createSymbolicLink(atPath: "\(home)/.local/state/desktop-walkthrough", withDestinationPath: folder)
        let shell = Process()
        shell.executableURL = URL(fileURLWithPath: "/bin/sh")
        shell.arguments = ["-c", block]
        shell.environment = ["HOME": home, "PATH": "/usr/bin:/bin"]
        guard (try? shell.run()) != nil else { return nil }
        shell.waitUntilExit()
        return shell.terminationStatus
    }
}
