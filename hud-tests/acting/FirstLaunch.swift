// First launches of the HUD for the acting check (issue 14): the acting check starts this same program
// once more on a scratch folder of its own (`hud-acting-check <folder> --first-launch`), which starts the
// real HUD as hud/main.swift does, writes what that HUD shows into `first-launch.json` and ends. The
// HUD of the check itself cannot start a second time: its state folder is fixed for its process.
// W41 to W43, W46 to W49, W51, W52, W56 and the second half of W39 read those reports and the files the HUD left in the folder.
import AppKit

/// What one first launch reported: the HUD's own objects a moment after it started.
struct FirstLaunchReport {
    /// The Status bar's frame.
    let bar: NSRect
    /// Default Layout's frame on the bar's screen, as that HUD works it out.
    let layoutBar: NSRect
    /// The Explainer panel's frame.
    let explainer: NSRect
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
        // A bar that is never shown makes no report: the case then fails on the missing report, not on frames alone
        guard reach(within: 10, { hud.panel.isVisible && hud.box.frame.width > 0 }) else {
            FileHandle.standardError.write(Data("first launch: the bar was not shown within 10 s (frame \(hud.panel.frame), visible \(hud.panel.isVisible))\n".utf8))
            exit(1)
        }
        // The first refreshes: the status line, and what the launch said
        spin(0.6)
        // A setting's action the check asked for after the launch (`first-launch-then`), as the card's button calls it
        if let action = (try? String(contentsOfFile: "\(folder)/first-launch-then", encoding: .utf8))?.trimmingCharacters(in: .whitespacesAndNewlines),
           !action.isEmpty {
            if action == "drag-bar" {
                let b = hud.panel.frame
                hud.panel.setFrameOrigin(NSPoint(x: b.minX + 40, y: b.minY - 80))
            } else {
                settings.perform(action)
            }
            spin(0.6)
        }
        let screen = hud.panel.screen ?? NSScreen.main
        func numbers(_ rect: NSRect?) -> [Double] { rect.map { [$0.minX, $0.minY, $0.width, $0.height].map { Double($0) } } ?? [] }
        let report: [String: Any] = [
            "bar": numbers(hud.panel.frame),
            "layoutBar": numbers(screen.map { hud.defaultBarFrame(on: $0) }),
            "explainer": numbers(hud.explainer.panel.frame),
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
          "ask.notify": 0,
          "ask.sound": 0,
          "explain.visible": 0,
          "feedback.sound": 0,
          "hud.toggleKey": 0,
          "keycast.show": 0,
          "mirror.summonKey": 0,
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
    /// @param action - A setting's action that HUD performs once it has started (`bar.reset`), as the settings
    ///   card's button calls it; the report is read after it. None without one.
    /// @returns The report, or nil when the launch wrote none within 30 s.
    func firstLaunch(in folder: String, then action: String? = nil) -> FirstLaunchReport? {
        let run = ProcessInfo.processInfo.environment["HUD_ACTING_CHECK_RUN"] ?? ""
        try? "\(run)\n".write(toFile: "\(folder)/.hud-acting-check", atomically: true, encoding: .utf8)
        if let action {
            try? action.write(toFile: "\(folder)/first-launch-then", atomically: true, encoding: .utf8)
        } else {
            try? FileManager.default.removeItem(atPath: "\(folder)/first-launch-then")
        }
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
        return FirstLaunchReport(bar: rect("bar"), layoutBar: rect("layoutBar"), explainer: rect("explainer"),
                                 screen: rect("screen"), visible: rect("visible"),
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

    /// W41 to W43, W51, W52, W46 to W49 and W56: a first launch applies Default Layout once and keeps what was
    /// there, whatever happens to settings.json or to a launch cut off; a later launch leaves a dragged bar
    /// where it is; a launch that cannot keep what was there applies nothing, and a bar with a saved place
    /// alone then starts as before layouts; README.md's way back
    /// gives the next launch the bar from before the layout; a bar the HUD placed by itself, at a launch
    /// or by 位置と幅 → リセット, is in Default Layout at the next launch too; a bar saved off every connected
    /// screen is shown in Default Layout and its files are left as they are.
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
            expect.equal(kept, [".applied", ".kept"] + names, "the files in layout-before/ (the copies, and the marks of a whole set and of the layout applied)")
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
        //   layout.applied, and hud.log says why; the next launch, with the folder writable, tries again: it keeps the
        //   earlier frames byte for byte and applies the layout;
        //   fails_when=the layout is applied anyway and the earlier frames are lost, it is marked as applied, or the next
        //   launch keeps no copies or copies of something else;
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
            // Act: the next launch, the folder writable
            let again = firstLaunch(in: refused)
            // Assert: it tries again, and keeps the earlier frames
            expect.isTrue(again.map { same($0.bar, $0.layoutBar) } ?? false, found: "the bar at \(again?.bar ?? .zero) at the next launch",
                          expected: "Default Layout, applied by the next launch")
            for name in names {
                expect.equal(try? String(contentsOfFile: "\(refused)/layout-before/\(name)", encoding: .utf8), earlier[name],
                             "layout-before/\(name) after the next launch, byte for byte")
            }
        }

        // Value: protects=issue 14: the frames kept in layout-before/ are those from before the first try, and the layout is
        //   applied by itself once, whatever happens to settings.json: with layout.applied lost (the file deleted, or
        //   written again without it), a launch leaves the bar where the user dragged it, says nothing, keeps the earlier
        //   bytes in layout-before/ and puts layout.applied back;
        //   fails_when=a launch without layout.applied copies the frames the layout wrote (or the user's later ones) over
        //   the only copy of the earlier arrangement, applies the layout again over a bar the user dragged away, or shows
        //   the notice and tells VoiceOver a second time;
        //   why_new=W42 restarts with layout.applied in settings.json, which is what the HUD read until now;
        //   seam=first launches of this program on a folder of its own; settings.json written again by the check with the
        //   keys that keep that HUD off the keyboard and without layout.applied, as a lost file is (a file deleted for good
        //   would arm the default shortcuts, which the check's program refuses);
        //   no_claim=a settings.json that cannot be parsed (the store starts empty the same way), and a launch by dw
        report.test("W51", "with layout.applied lost from settings.json, a launch keeps the earlier frames in layout-before/ and leaves a dragged bar where it is") { expect in
            // Arrange: a first launch on the earlier frames; then settings.json loses layout.applied and the bar is dragged
            let screen = NSScreen.main?.frame ?? .zero
            let folder = firstLaunchFolder("settings-lost", appliedBefore: false, frames: earlier)
            let first = firstLaunch(in: folder)
            _ = firstLaunchFolder("settings-lost", appliedBefore: false, frames: [
                "hud-position": "\(Int(screen.minX) + 300),\(Int(screen.minY) + 200)", "hud-width": "900", "hud-height": "40",
            ])
            // Act
            let launched = firstLaunch(in: folder)
            // Assert
            guard let first, let launched else { return expect.isTrue(false, found: "a launch wrote no report (see \(folder))", expected: "both reports") }
            expect.isTrue(same(first.bar, first.layoutBar), found: "the first launch's bar at \(first.bar)", expected: "Default Layout, applied by the first launch")
            expect.equal(launched.bar, NSRect(x: screen.minX + 300, y: screen.minY + 200, width: 900, height: 40), "the bar's frame at the launch after layout.applied was lost")
            expect.equal(launched.statusLine == Self.noticeLine, false, "the status line says the layout was applied")
            expect.equal(launched.spoken.contains("Default Layout を適用しました"), false, "VoiceOver heard Default Layout を適用しました")
            for name in names {
                expect.equal(try? String(contentsOfFile: "\(folder)/layout-before/\(name)", encoding: .utf8), earlier[name], "layout-before/\(name), byte for byte")
            }
            let settingsFile = (try? JSONSerialization.jsonObject(with: FileManager.default.contents(atPath: "\(folder)/settings.json") ?? Data())) as? [String: Any]
            expect.equal(settingsFile?["layout.applied"] as? Int, 1, "layout.applied in settings.json after that launch")
        }

        // Value: protects=issue 14: a first launch cut off after its copies and before it marked the layout as applied (the
        //   HUD killed, or its write of settings.json lost) is finished by the next launch: the layout is applied on the
        //   copies already kept, and those are not replaced by the frames the cut-off launch had moved;
        //   fails_when=the next launch copies the moved frames over the earlier ones, or keeps the copies and applies nothing;
        //   why_new=every first launch the check made ran to its end;
        //   seam=the folder's state written by the check as a cut-off launch leaves it: layout-before/ with the earlier
        //   frames and the mark of finished copies (.kept), no mark of the layout applied (.applied), the bar's files
        //   moved, and settings.json without layout.applied; a first launch of this program on it;
        //   no_claim=the moment a real launch is cut off (any moment between the two marks leaves this state)
        report.test("W52", "a first launch cut off after its copies is finished by the next one, which applies the layout on the frames kept before") { expect in
            // Arrange: a launch cut off between its copies and the mark that the layout was applied
            let screen = NSScreen.main?.frame ?? .zero
            let folder = firstLaunchFolder("cut-off", appliedBefore: false, frames: [
                "hud-position": "\(Int(screen.minX) + 300),\(Int(screen.minY) + 200)", "hud-width": "900", "hud-height": "40",
            ])
            try? FileManager.default.createDirectory(atPath: "\(folder)/layout-before", withIntermediateDirectories: true)
            for name in names { try? earlier[name]?.write(toFile: "\(folder)/layout-before/\(name)", atomically: true, encoding: .utf8) }
            FileManager.default.createFile(atPath: "\(folder)/layout-before/.kept", contents: Data())
            // Act
            let launched = firstLaunch(in: folder)
            // Assert
            guard let launched else { return expect.isTrue(false, found: "no report (see \(folder)/first-launch.out and hud.log)", expected: "the launch's report") }
            expect.isTrue(same(launched.bar, launched.layoutBar), found: "the bar at \(launched.bar)", expected: "Default Layout's frame \(launched.layoutBar), applied")
            expect.equal(launched.statusLine, Self.noticeLine, "the status line at that launch")
            for name in names {
                expect.equal(try? String(contentsOfFile: "\(folder)/layout-before/\(name)", encoding: .utf8), earlier[name], "layout-before/\(name), byte for byte")
            }
        }

        // The frame a version before layouts gave a bar with a saved place and nothing else: 1240 pt wide at most, 60 high.
        // The place is the centred one that version gave the bar, so the bar fits on a display of any width
        let screen = NSScreen.main?.frame ?? .zero
        let widthBefore = min(1240, screen.width - 40)
        let placeX = Int(screen.midX - widthBefore / 2)
        let place = "\(placeX),\(Int(screen.minY) + 22)"
        let before = NSRect(x: CGFloat(placeX), y: screen.minY + 22, width: widthBefore, height: 60)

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
        //   seam=the line of the README's sh block, run by /bin/sh in the folder with HOME pointing to a scratch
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

        // Value: protects=issue 14: a HUD that has applied the layout once and has no saved frame starts in Default
        //   Layout, and its next launch does too: a bar this version placed by itself is kept in all three of its files;
        //   fails_when=the bar placed by itself is not kept in all three files: a move that keeps its size (a drag, or a
        //   programmatic one: AppKit posts windowDidMove then) leaves hud-position alone, which the next launch reads as an
        //   earlier version's place and gives 1240 by 60 there, its top over the menu bar;
        //   why_new=W39's launch with no saved frame is a single launch, and nothing started a HUD twice on one folder;
        //   seam=two first launches of this program on one folder of its own (FirstLaunch.swift);
        //   no_claim=a launch by dw (the same startHUD, dw's own build); a screen whose menu bar is 38 pt (the VM's is smaller)
        report.test("W48", "a HUD with the layout applied once and no saved frame starts in Default Layout, keeps it in the bar's three files, and starts there again") { expect in
            // Arrange: settings that say the layout was applied, and no frame file
            let folder = firstLaunchFolder("no-frame-twice", appliedBefore: true, frames: [:])
            // Act
            let first = firstLaunch(in: folder)
            let kept = savedBarFrame(in: folder)
            let second = firstLaunch(in: folder)
            // Assert
            guard let first, let second else { return expect.isTrue(false, found: "a launch wrote no report (see \(folder))", expected: "both reports") }
            expect.isTrue(same(first.bar, first.layoutBar), found: "the bar at \(first.bar) at the first launch", expected: "Default Layout's frame \(first.layoutBar)")
            expect.isTrue(same(kept, first.layoutBar), found: "the bar's files after the first launch: \(kept)", expected: "the layout's frame \(first.layoutBar) in all three")
            expect.isTrue(same(second.bar, second.layoutBar), found: "the bar at \(second.bar) at the second launch", expected: "Default Layout's frame \(second.layoutBar)")
        }

        // Value: protects=issue 14: ステータスバー → 位置と幅 → リセット puts the bar in Default Layout for the next launches
        //   too: the HUD started again on the same state folder starts there, and layout.json has `top` for dw;
        //   fails_when=the reset leaves hud-position alone (windowDidMove writes it after the files were removed, for a bar
        //   whose size the reset keeps), so the next launch gives 1240 by 60 at the layout's corner, over the menu bar, and
        //   dw stage loses its top;
        //   why_new=W39 reads the reset in the check's own HUD, which is never started again;
        //   seam=a first launch of this program that performs bar.reset as the card's リセット button does
        //   (`first-launch-then`), then a second launch on the same folder (FirstLaunch.swift);
        //   no_claim=the press on the card's button itself (W34 chooses in the same card); a launch by dw
        report.test("W49", "after 位置と幅 → リセット the HUD started again starts in Default Layout, and layout.json has top") { expect in
            // Arrange: the layout applied once, and the bar of the layout's size dragged 100 pt down: the reset then keeps
            // its size, and AppKit tells the HUD of the move (windowDidMove)
            let layout = layoutFrame
            let folder = firstLaunchFolder("reset-then-launch", appliedBefore: true,
                                           frames: ["hud-position": "\(layout.minX),\(layout.minY - 100)", "hud-width": "\(layout.width)", "hud-height": "\(layout.height)"])
            // Act: 位置と幅 → リセット, the HUD ended, and started again
            let reset = firstLaunch(in: folder, then: "bar.reset")
            let kept = savedBarFrame(in: folder)
            let again = firstLaunch(in: folder)
            let file = (try? JSONSerialization.jsonObject(with: FileManager.default.contents(atPath: "\(folder)/layout.json") ?? Data())) as? [String: Any]
            // Assert
            guard let reset, let again else { return expect.isTrue(false, found: "a launch wrote no report (see \(folder))", expected: "both reports") }
            expect.isTrue(same(reset.bar, reset.layoutBar), found: "the bar at \(reset.bar) after the reset", expected: "Default Layout's frame \(reset.layoutBar)")
            expect.isTrue(same(again.bar, again.layoutBar), found: "the bar at \(again.bar) at the next launch", expected: "Default Layout's frame \(again.layoutBar)")
            expect.isTrue(same(kept, reset.layoutBar), found: "the bar's files after the reset: \(kept)", expected: "the layout's frame \(reset.layoutBar) in all three")
            expect.equal(file?["pid"] as? Int, again.pid, "layout.json's pid (the second launch's)")
            expect.equal(file?["top"] as? Int, Int((again.screen.maxY - again.layoutBar.minY).rounded(.up)), "layout.json's top")
        }

        // Value: protects=issue 14: a bar whose saved frame lies on no connected screen (Default Layout chosen on a
        //   taller display that is gone, or under another scaling) is shown in Default Layout on the screen it starts on,
        //   its stop button there, and its three files keep the saved frame byte for byte, for when that display is back
        //   (and so that a launch whose copies into layout-before/ failed overwrites no original);
        //   fails_when=placeStatusBar restores the saved frame as it was saved: the bar starts above every screen, where
        //   neither its stop button nor its settings can be pressed; or the move onto the screen writes the bar's files
        //   (saveBarFrame, or windowDidMove for a move that keeps the bar's size, which this fixture's size makes);
        //   why_new=every launch before restored a saved frame on the screen it was saved on;
        //   seam=the bar's three files written by the check with Default Layout's own size on the main screen, 275 pt above
        //   the top edge of the highest connected screen; a first launch of this program on a folder of its own;
        //   no_claim=a display unplugged while the HUD runs (nothing observes a change of the screens); a fixture of
        //   another size than the layout's (no windowDidMove: the same code path)
        report.test("W56", "a bar saved off every connected screen, as Default Layout on a taller display leaves it, is shown in Default Layout on this screen, and its files keep the saved frame") { expect in
            // Arrange: the layout applied before, and the bar's three files holding Default Layout's size above every screen
            let layout = NSScreen.main.map { hud.defaultBarFrame(on: $0) } ?? .zero
            let above = Int((NSScreen.screens.map(\.frame.maxY).max() ?? screen.maxY) + 275)
            let files = ["hud-position": "\(Int(layout.minX)),\(above)", "hud-width": "\(Int(layout.width))", "hud-height": "\(Int(layout.height))"]
            let folder = firstLaunchFolder("off-screen", appliedBefore: true, frames: files)
            // Act
            let launched = firstLaunch(in: folder)
            // Assert
            guard let launched else { return expect.isTrue(false, found: "no report (see \(folder)/first-launch.out and hud.log)", expected: "the launch's report") }
            expect.isTrue(same(launched.bar, launched.layoutBar), found: "the bar at \(launched.bar)", expected: "Default Layout's frame \(launched.layoutBar)")
            expect.isTrue(launched.screen.contains(launched.bar), found: "the bar at \(launched.bar), the screen at \(launched.screen)",
                          expected: "the whole bar on the screen")
            for name in ["hud-position", "hud-width", "hud-height"] {
                expect.equal(try? String(contentsOfFile: "\(folder)/\(name)", encoding: .utf8), files[name], "\(name) after the launch, byte for byte")
            }
        }

        // Value: protects=issue 22: a bar shown in Default Layout because its saved frame is off every screen
        //   also moves an overlapping saved Explainer out from under it without touching saved files, and the
        //   first drag of that bar writes all three of its files (barShownForSavedFrameOffScreen);
        //   fails_when=an Explainer as tall as the screen keeps its header under the fallback bar, or the first
        //   drag writes hud-position alone leaving the off-screen width and height behind;
        //   seam=first launches of this program on a folder of its own, driving the drag via first-launch-then
        report.test("W82", "a bar shown in Default Layout for an off-screen saved frame clears an overlapping Explainer on launch, and its first drag saves all three bar files") { expect in
            // Arrange: off-screen bar with wider dimensions + full-height saved Explainer overlapping the layout strip
            let layout = NSScreen.main.map { hud.defaultBarFrame(on: $0) } ?? .zero
            let above = Int((NSScreen.screens.map(\.frame.maxY).max() ?? screen.maxY) + 275)
            let files: [String: String] = [
                "hud-position": "\(Int(layout.minX)),\(above)",
                "hud-width": "2560",
                "hud-height": "38",
                "explain-frame": earlier["explain-frame"] ?? "",
            ]
            let folder = firstLaunchFolder("off-screen-drag", appliedBefore: true, frames: files)
            // Act 1: launch without dragging
            let launched = firstLaunch(in: folder)
            guard let launched else { return expect.isTrue(false, found: "no report (see \(folder))", expected: "first launch report") }
            // Assert 1: Explainer cleared under the bar on screen, saved files untouched
            expect.isTrue(launched.explainer.maxY <= launched.bar.minY + 0.5,
                          found: "Explainer maxY \(launched.explainer.maxY), bar minY \(launched.bar.minY)",
                          expected: "Explainer cleared under the fallback Default Layout bar")
            for (name, expected) in files {
                expect.equal(try? String(contentsOfFile: "\(folder)/\(name)", encoding: .utf8), expected, "\(name) untouched before drag")
            }
            // Act 2: launch and drive the first drag of the bar
            let dragged = firstLaunch(in: folder, then: "drag-bar")
            guard let dragged else { return expect.isTrue(false, found: "no report after drag (see \(folder))", expected: "drag launch report") }
            let saved = savedBarFrame(in: folder)
            // Assert 2: all three bar files now hold the dragged on-screen frame (not the off-screen 2560 x 38)
            expect.isTrue(same(saved, dragged.bar), found: "saved bar files \(saved), dragged bar \(dragged.bar)",
                          expected: "all three bar files updated to the dragged frame")
        }

        // Value: protects=issue 22 coverage audit: copies left in layout-before/ by an earlier failed try
        //   (no .kept mark) are replaced from scratch and copies of absent source files are removed;
        //   fails_when=keepFramesBeforeLayout keeps stale partial copies or refuses to overwrite them;
        //   seam=pre-populated layout-before/ without .kept, then a first launch of this program
        report.test("W83", "stale copies left in layout-before/ from an earlier unfinished try are replaced and stale absent files are removed") { expect in
            // Arrange: earlier frames without ask-position, plus an unfinished layout-before/ holding stale copies
            let folder = firstLaunchFolder("earlier-try-copies", appliedBefore: false, frames: earlier)
            try? FileManager.default.createDirectory(atPath: "\(folder)/layout-before", withIntermediateDirectories: true)
            try? "9,9".write(toFile: "\(folder)/layout-before/hud-position", atomically: true, encoding: .utf8)
            try? "1,2".write(toFile: "\(folder)/layout-before/ask-position", atomically: true, encoding: .utf8)
            // Act
            let launched = firstLaunch(in: folder)
            // Assert
            guard let launched else { return expect.isTrue(false, found: "no report (see \(folder))", expected: "launch report") }
            expect.isTrue(same(launched.bar, launched.layoutBar), found: "bar \(launched.bar)", expected: "Default Layout applied")
            expect.equal(try? String(contentsOfFile: "\(folder)/layout-before/hud-position", encoding: .utf8),
                         earlier["hud-position"], "stale hud-position copy replaced with real original")
            expect.equal(exists("\(folder)/layout-before/ask-position"), false, "stale ask-position copy removed")
            expect.equal(exists("\(folder)/layout-before/.kept"), true, ".kept written")
        }

        // Value: protects=issue 22: a hand-edited layout.name of 1e20 does not trap at launch, a stale place.json
        //   left by an earlier HUD is dropped instead of applied after Default Layout, and the first-launch lock
        //   serializes `.kept`/`.applied` on the state folder;
        //   fails_when=Int(1e20) traps in writeLayoutFile or SettingsStore.save, stale place.json moves the bar,
        //   or a launch writes layout-before/ while another process holds .layout-lock;
        //   seam=first launches of this program on dedicated scratch folders
        report.test("W84", "layout.name 1e20 launches without trapping, stale place.json is discarded at launch, and .layout-lock serializes first launch") { expect in
            // Arrange & Act 1: layout.name = 1e20 + stale place.json
            let folder = firstLaunchFolder("huge-name-and-stale-place", appliedBefore: false, frames: earlier)
            let withHugeName = """
            {
              "ask.notify": 0,
              "ask.sound": 0,
              "explain.visible": 0,
              "feedback.sound": 0,
              "hud.toggleKey": 0,
              "keycast.show": 0,
              "layout.name": 1e20,
              "mirror.summonKey": 0,
              "mirror.visible": 0,
              "stop.hotkey": 0
            }
            """
            try? withHugeName.write(toFile: "\(folder)/settings.json", atomically: true, encoding: .utf8)
            try? "{\"bar\": [20, 120, 800]}".write(toFile: "\(folder)/place.json", atomically: true, encoding: .utf8)
            let launched = firstLaunch(in: folder)
            let layoutObj = (try? JSONSerialization.jsonObject(with: FileManager.default.contents(atPath: "\(folder)/layout.json") ?? Data())) as? [String: Any]
            // Assert 1
            guard let launched else { return expect.isTrue(false, found: "no report (see \(folder)/hud.log)", expected: "launch report without trap") }
            expect.isTrue(same(launched.bar, launched.layoutBar), found: "bar \(launched.bar)", expected: "Default Layout kept (stale place.json ignored)")
            expect.equal(exists("\(folder)/place.json"), false, "stale place.json removed at launch")
            expect.equal(layoutObj?["name"] as? String, "Default Layout", "layout.json fell back to Default Layout")
            // Arrange & Act 2: hold .layout-lock before starting a first launch and verify it waits before copying
            let locked = firstLaunchFolder("locked-first-launch", appliedBefore: false, frames: earlier)
            let run = ProcessInfo.processInfo.environment["HUD_ACTING_CHECK_RUN"] ?? ""
            try? "\(run)\n".write(toFile: "\(locked)/.hud-acting-check", atomically: true, encoding: .utf8)
            let lockFD = open("\(locked)/.layout-lock", O_CREAT | O_RDWR, 0o600)
            let gotLock = lockFD >= 0 && flock(lockFD, LOCK_EX) == 0
            FileManager.default.createFile(atPath: "\(locked)/first-launch.out", contents: nil)
            FileManager.default.createFile(atPath: "\(locked)/hud.log", contents: nil)
            let child = Process()
            child.executableURL = URL(fileURLWithPath: Bundle.main.executablePath ?? CommandLine.arguments[0])
            child.arguments = [locked, "--first-launch"]
            child.standardOutput = FileHandle(forWritingAtPath: "\(locked)/first-launch.out")
            child.standardError = FileHandle(forWritingAtPath: "\(locked)/hud.log")
            let started = (try? child.run()) != nil
            spin(0.35)
            let keptWhileLocked = exists("\(locked)/layout-before/.kept")
            if lockFD >= 0 {
                _ = flock(lockFD, LOCK_UN)
                close(lockFD)
            }
            reach(within: 30) { !child.isRunning }
            if child.isRunning { child.terminate() }
            // Assert 2
            expect.equal([gotLock, started, keptWhileLocked], [true, true, false], "child waited for .layout-lock before writing .kept")
            expect.equal(exists("\(locked)/layout-before/.kept") && exists("\(locked)/layout-before/.applied"), true, "child completed after unlock")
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
