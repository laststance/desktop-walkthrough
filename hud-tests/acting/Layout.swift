// The last part of the acting check: the `Layout` menu and Default Layout (issue 14), W34 to W56, read from
// the HUD's own objects and files. W41 to W43, W46 to W49, W51, W52, W56 and the second half of W39 start this program once more
// as a first launch of the HUD on scratch folders of their own (FirstLaunch.swift). The phase moves
// the bar to the top of the screen, so it runs last.
import AppKit

extension ActingCheck {
    // MARK: layouts

    /// The sentence the status line shows after the first launch applied Default Layout.
    static let noticeLine = "Default Layout を適用しました（設定 → Layout）"

    /// Default Layout's frame for the bar on the screen it is on, worked out by the check from that
    /// screen's own numbers with the HUD's rule ({@link LayoutRule.defaultBarFrame}).
    var layoutFrame: NSRect {
        guard let screen = hud.panel.screen ?? NSScreen.main else { return .zero }
        return LayoutRule.defaultBarFrame(frame: screen.frame, visible: screen.visibleFrame, safeTop: Double(screen.safeAreaInsets.top),
                                          statusThickness: Double(NSStatusBar.system.thickness))
    }

    /// True when two frames are the same within half a point in each of their four numbers.
    func same(_ one: NSRect, _ other: NSRect) -> Bool {
        abs(one.minX - other.minX) <= 0.5 && abs(one.minY - other.minY) <= 0.5 && abs(one.width - other.width) <= 0.5 && abs(one.height - other.height) <= 0.5
    }

    /// The `Layout` row of the settings card.
    var layoutRow: SettingRow? { hud.settingsCard.list?.row("layout.name") }

    /// What the `Layout` row's pull-down shows: its title, and the options of its menu with their checkmarks.
    var layoutChoice: (title: String, items: [String], checked: [Bool]) {
        guard let choice = layoutRow?.choice else { return ("no pull-down", [], []) }
        let items = Array(choice.itemArray.dropFirst())
        return (choice.title, items.map(\.title), items.map { $0.state == .on })
    }

    /// `layout.json` as the HUD wrote it, or nil when it is missing or no JSON object.
    var layoutFile: [String: Any]? {
        guard let data = FileManager.default.contents(atPath: layoutPath) else { return nil }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }

    /// Choose an option in the `Layout` row's menu, as a click on it does.
    ///
    /// @returns False when the row or its option is missing.
    @discardableResult
    func chooseLayout(_ name: String) -> Bool {
        guard let choice = layoutRow?.choice, let index = choice.itemArray.firstIndex(where: { $0.title == name && $0 !== choice.itemArray.first }) else { return false }
        choice.menu?.performActionForItem(at: index)
        return true
    }

    /// Wait until the bar is in Default Layout and no layout moves the surfaces any more.
    @discardableResult
    func reachLayout() -> Bool {
        reach { self.hud.isInDefaultLayout && !self.hud.isMovingSurfaces }
    }

    /// Press the bar at a point on screen, as the window server hands a press and its release to the
    /// bar's window: the press goes to whatever view the window finds there, and the release waits in
    /// the queue for that view's own tracking of the press.
    ///
    /// @param point - Where the press lands, in screen coordinates.
    func pressBar(at point: NSPoint) {
        let location = hud.panel.convertPoint(fromScreen: point)
        func event(_ type: NSEvent.EventType) -> NSEvent? {
            NSEvent.mouseEvent(with: type, location: location, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                               windowNumber: hud.panel.windowNumber, context: nil, eventNumber: 0, clickCount: 1,
                               pressure: type == .leftMouseDown ? 1 : 0)
        }
        guard let down = event(.leftMouseDown), let up = event(.leftMouseUp) else { return }
        NSApp.postEvent(up, atStart: false)
        hud.panel.sendEvent(down)
        // A release nobody tracked is handed on now, not to the next press
        spin(0.05)
    }

    /// The `Layout` menu and Default Layout: W45, W44, W34 to W37, W40, W38, W55, W39, W50, W54, W53, W85, W80, W81, then the first launches (W41 to W43, W51, W52, W46 to W49, W56, W82 to W84).
    func phaseLayout() {
        symbolsExist()
        noticeLasts()
        choosingTheLayout()
        mirrorResetUnderTheBar()
        pressesAtTheEdges()
        cursorFollowsThePress()
        resetPutsTheBarInTheLayout()
        resetClearsTheOtherSurfaces()
        noteLeavesTheStrip()
        placedCardStaysUnderTheBar()
        placedCardStaysUnderTheBarAcrossDismissal()
        clearSurfacesMirrorAndPromptCard()
        surfacesAndDragsUnderTheBar()
        firstLaunches()
    }

    // MARK: the menu

    private func symbolsExist() {
        // Value: protects=issue 14: the symbols of the Layout section and of its row exist on this system, so the
        //   card shows them and not an empty space;
        //   fails_when=a symbol name is misspelt or missing on the macOS the check runs on;
        //   why_new=the section and the row are new;
        //   seam=none;
        //   no_claim=how the symbols look
        report.test("W45", "the symbols of the Layout section and of its row, rectangle.3.group and rectangle.topthird.inset.filled, exist on this system") { expect in
            // Arrange: the names the registry gives them
            let section = SettingsStore.sections.first { $0.id == "layout" }?.symbol ?? ""
            let row = SettingsStore.setting("layout.name")?.symbol ?? ""
            // Act
            let images = [section, row].map { NSImage(systemSymbolName: $0, accessibilityDescription: nil) != nil }
            // Assert
            expect.equal([section, row], ["rectangle.3.group", "rectangle.topthird.inset.filled"], "the symbols' names")
            expect.equal(images, [true, true], "an image for each")
        }
    }

    private func noticeLasts() {
        // Value: protects=issue 14: after the first launch applied Default Layout the status line says so, and where
        //   to change it, for 4 s, unless a narration replaces it sooner;
        //   fails_when=the sentence stays, goes before 4 s, or hides the agent's next narration;
        //   why_new=the status line had no line of the HUD's own about its frames;
        //   seam=the check's clock (HUD.actingClock) times the 4 s; HUD.showLayoutNotice starts the line as the
        //   first launch does (W41 reads it at a real first launch);
        //   no_claim=VoiceOver's own speech (the check holds the voice)
        var w44 = Expectation()
        // Arrange: the turn has ended and the status file holds the fixture's line
        reach { self.hud.lastActivity == .waiting }
        // Act
        hud.showLayoutNotice()
        let shown = reach { self.hud.label.stringValue == Self.noticeLine }
        clock.now += 3.9
        spin(0.3)
        let atAlmostFour = hud.label.stringValue
        clock.now += 0.2
        let gone = reach { self.hud.label.stringValue == "The acting check is running" }
        // Assert
        w44.isTrue(shown, found: "the status line: \(hud.label.stringValue)", expected: Self.noticeLine)
        w44.equal(atAlmostFour, Self.noticeLine, "the status line 3.9 s later")
        w44.isTrue(gone, found: "the status line 4.1 s later: \(hud.label.stringValue)", expected: "the agent's line again, The acting check is running")
        // Act: the sentence again, and a narration 0 s later
        hud.showLayoutNotice()
        reach { self.hud.label.stringValue == Self.noticeLine }
        try? "A narration".write(toFile: statusPath, atomically: true, encoding: .utf8)
        let narrated = reach { self.hud.label.stringValue == "A narration" }
        // Assert
        w44.isTrue(narrated, found: "the status line after a narration: \(hud.label.stringValue)", expected: "A narration, at once")
        try? "The acting check is running".write(toFile: statusPath, atomically: true, encoding: .utf8)
        reach { self.hud.label.stringValue == "The acting check is running" }
        report.record("W44", "the status line says Default Layout を適用しました（設定 → Layout） for 4 seconds, or until the agent's next narration", w44)
    }

    private func choosingTheLayout() {
        var w34 = Expectation(), w35 = Expectation(), w36 = Expectation(), w37 = Expectation()
        // W34. Value: protects=issue 14: the settings card's first section is Layout, with one row, Layout を適用, whose
        //   pull-down (the size and style of the リセット button, named Layout for assistive tools, its title as their
        //   value) reads 選択… with the bar out of the layout and Default Layout with a checkmark at its one item with
        //   the bar in it, and follows the bar: 選択… once it is dragged 100 pt down, Default Layout when it is chosen again;
        //   fails_when=the section is not first or has another row, the row shows the stored value instead of where the
        //   bar is, the checkmark stays after a drag, or the menu lists anything but Default Layout;
        //   why_new=the card had no Layout section and no kind of row that names an option;
        //   seam=the HUD's own toggleSettings opens the card; the option is chosen with the menu's
        //   performActionForItem, which is what a click on the item calls; the drag is the window's origin set, which
        //   reaches the same delegate calls as a drag by the grip;
        //   no_claim=the menu drawn and clicked with the real pointer (in the VM nothing is pressed on screen), and what
        //   VoiceOver reads aloud (the check reads the accessibility label and value only)
        // W34. Arrange: the bar at the fixture's place, low on the screen. Act: the settings button opens the card
        let before = hud.panel.frame
        hud.toggleSettings()
        reach { self.hud.settingsCard.isOpen }
        let list = hud.settingsCard.list
        let heading = (list?.arrangedSubviews.first as? NSTextField)?.stringValue
        let firstRow = list?.arrangedSubviews.dropFirst().first as? SettingRow
        let titles = firstRow.map { views(NSTextField.self, in: $0).map(\.stringValue) } ?? []
        let resetButton = hud.settingsCard.list?.row("bar.reset").flatMap { views(NSButton.self, in: $0).first }
        // Assert
        w34.equal(heading, "Layout", "the card's first section heading")
        w34.equal(SettingsStore.registry.filter { $0.section == "layout" }.map(\.id), ["layout.name"], "the rows of the section")
        w34.equal(firstRow?.setting.id, "layout.name", "the card's first row")
        w34.isTrue(titles.contains("Layout を適用"), found: "the row's texts \(titles)", expected: "the title Layout を適用")
        w34.equal(layoutRow?.choice?.pullsDown, true, "the row's control is a pull-down button")
        w34.equal([layoutRow?.choice?.bezelStyle == resetButton?.bezelStyle, layoutRow?.choice?.controlSize == resetButton?.controlSize], [true, true],
                  "the pull-down's bezel and size are those of the リセット button")
        w34.equal(layoutRow?.choice?.accessibilityLabel(), "Layout", "the pull-down's name for assistive tools")
        w34.isTrue(layoutChoice == ("選択…", ["Default Layout"], [false]), found: "\(layoutChoice)",
                   expected: "選択… on the button, Default Layout alone in the menu, no checkmark, with the bar elsewhere")
        w34.equal(layoutRow?.choice?.accessibilityValue() as? String, "選択…", "the pull-down's value for assistive tools")

        // W35. Value: protects=issue 14: choosing Default Layout puts the Status bar directly under the menu bar of the
        //   screen it is on, across that screen and as high as the menu bar (24 to 44 pt), its controls laid out for that
        //   height;
        //   fails_when=the bar keeps its own frame, is narrower than the screen, sits over or away from the menu bar, or
        //   keeps controls of another height;
        //   why_new=nothing put the bar by the menu bar before;
        //   seam=the frame is worked out by the check from the screen's own numbers with LayoutRule.defaultBarFrame, and
        //   compared once more with what the rule cannot fake: the top edge on the visible frame's top (the menu bar's
        //   lower edge) and the height against the menu bar's;
        //   no_claim=a display with a notch and its 38 pt menu bar (the VM's menu bar is smaller, and has no notch:
        //   U107, U109 and U111 hold the rule there), a menu bar that hides itself, a screen other than the main one
        // W36. Value: protects=issue 14: the choice closes the settings card, and the bar moves to its new place in steps
        //   (it is seen between the old and the new place within 0.3 s), or at once with Reduce motion;
        //   fails_when=the card stays open on a bar that moved away, the bar jumps with Reduce motion off, or moves in
        //   steps with it on;
        //   why_new=nothing moved the surfaces on its own before;
        //   seam=the bar's frame read every 10 ms on the real clock while AppKit animates the window; the form that this
        //   Mac's Reduce motion selects is asserted (U127 holds both durations);
        //   no_claim=the other form of Reduce motion than the VM's (off), the ease-out's curve, and the frames the window
        //   server draws (the window's own frame is read)
        // W35 and W36. Act: Default Layout is chosen; where the bar is is read every 10 ms for 0.3 s
        let target = layoutFrame
        let chose = chooseLayout("Default Layout")
        let closedAtOnce = !hud.settingsCard.isOpen
        let atOnce = hud.panel.frame
        var seen: [NSRect] = []
        let started = Date()
        while Date().timeIntervalSince(started) < 0.3 {
            seen.append(hud.panel.frame)
            spin(0.01)
        }
        let arrived = reachLayout()
        hud.box.layoutSubtreeIfNeeded()
        let bar = hud.panel.frame
        let screen = hud.panel.screen ?? NSScreen.main
        // Assert (W35): the rule's frame, and what the rule cannot fake: the top edge on the menu bar's lower edge
        w35.isTrue(chose, found: "no option Default Layout in the row's menu", expected: "the option")
        w35.isTrue(arrived && same(bar, target), found: "the bar at \(bar)", expected: "Default Layout's frame \(target)")
        if let screen, screen.frame.maxY - screen.visibleFrame.maxY > 0 {
            w35.near(Double(bar.maxY), Double(screen.visibleFrame.maxY), within: 0.5, "the bar's top edge against the menu bar's lower edge")
            w35.near(Double(bar.height), min(44, max(24, Double(screen.frame.maxY - screen.visibleFrame.maxY))), within: 0.5,
                     "the bar's height against the menu bar's (24 to 44)")
        }
        w35.equal([bar.minX, bar.width], [screen?.frame.minX ?? -1, screen?.frame.width ?? -1], "the bar's left edge and width against the screen's")
        w35.equal(hud.stopButton.frame.height, CGFloat(barControlHeight(Double(bar.height))), "the controls laid out for the bar's height (the stop button)")
        report.record("W35", "choosing Default Layout puts the Status bar directly under the menu bar, across the screen, as high as the menu bar", w35)
        // Assert (W36): the card closed with the choice; the bar was seen between its two places, or there at once
        w36.equal(closedAtOnce, true, "the settings card closed when the option was chosen")
        if reduceMotion {
            w36.isTrue(same(atOnce, target), found: "the bar at \(atOnce) right after the choice", expected: "at \(target) at once with Reduce motion")
        } else {
            let between = seen.filter { !same($0, before) && !same($0, target) && $0.minY > min(before.minY, target.minY) && $0.minY < max(before.minY, target.minY) }
            w36.isTrue(!between.isEmpty, found: "frames seen in 0.3 s: \(Set(seen.map { "\($0)" }).count) different, none between \(before) and \(target)",
                       expected: "one or more frames between the old and the new place (Reduce motion is off)")
        }
        report.record("W36", "choosing a layout closes the settings card and moves the bar through places between the old and the new one in 0.25 s (at once with Reduce motion)", w36)

        // W37. Value: protects=issue 14: layout.json says where the bar is for dw: name, this HUD's pid, the screen's and
        //   the bar's four numbers, primary, and top (the bar's lower edge under the screen's top, rounded up) only while
        //   the bar is in Default Layout: dragged 100 pt down, the file says so and has no top;
        //   fails_when=the file is not written, names another process, keeps a stale bar, or keeps top after the drag (dw
        //   stage would start the app under a bar that is no longer there);
        //   why_new=nothing told dw where the bar was;
        //   seam=the file as the HUD writes it on its refresh; the drag is the window's origin set;
        //   no_claim=a drag by the real pointer, a bar on a display that is not the primary one (the VM has one display,
        //   so primary is always true here), and what dw does with the file (scripts/dw-check)
        // W37. Act: the file the HUD keeps for dw, once the bar is in the layout
        reach { (self.layoutFile?["top"] as? Int) != nil }
        let file = layoutFile ?? [:]
        let screenFrame = screen?.frame ?? .zero
        // Assert
        w37.equal(file["name"] as? String, "Default Layout", "name")
        w37.equal(file["pid"] as? Int, Int(ProcessInfo.processInfo.processIdentifier), "pid (this process, which runs the HUD)")
        w37.equal((file["screen"] as? [Double]) ?? [], [screenFrame.minX, screenFrame.minY, screenFrame.width, screenFrame.height].map { Double($0) }, "screen")
        w37.equal((file["bar"] as? [Double]) ?? [], [bar.minX, bar.minY, bar.width, bar.height].map { Double($0) }, "bar")
        w37.equal(file["top"] as? Int, Int((screenFrame.maxY - bar.minY).rounded(.up)), "top (the bar's lower edge under the screen's top)")
        w37.equal(file["primary"] as? Bool, screen == NSScreen.screens.first, "primary")

        // W34, second half. Act: the card again, with the bar in the layout
        hud.toggleSettings()
        reach { self.hud.settingsCard.isOpen }
        // Assert
        w34.isTrue(layoutChoice == ("Default Layout", ["Default Layout"], [true]), found: "\(layoutChoice)",
                   expected: "Default Layout on the button and a checkmark at Default Layout, with the bar in the layout")
        w34.equal(layoutRow?.choice?.accessibilityValue() as? String, "Default Layout", "the pull-down's value for assistive tools")
        // Act: the bar dragged 100 pt down, as a drag by its grip moves the window
        hud.panel.setFrameOrigin(NSPoint(x: bar.minX, y: bar.minY - 100))
        let untopped = reach { self.layoutFile != nil && self.layoutFile?["top"] == nil }
        let reads = reach { self.layoutChoice.title == "選択…" }
        // Assert
        w37.isTrue(untopped, found: "layout.json \(layoutFile ?? [:])", expected: "no top once the bar was dragged 100 pt down")
        w37.equal((layoutFile?["bar"] as? [Double]) ?? [], [bar.minX, bar.minY - 100, bar.width, bar.height].map { Double($0) }, "bar after the drag")
        report.record("W37", "layout.json names the layout, this HUD's pid, the screen, the bar and top while the bar is in Default Layout; dragged 100 pt down, it has no top", w37)
        w34.isTrue(reads && layoutChoice == ("選択…", ["Default Layout"], [false]), found: "\(layoutChoice)",
                   expected: "選択… and no checkmark once the bar was dragged 100 pt down")
        // Act: Default Layout chosen again
        chooseLayout("Default Layout")
        let back = reachLayout()
        hud.toggleSettings()
        reach { self.hud.settingsCard.isOpen }
        // Assert
        w34.isTrue(back && layoutChoice == ("Default Layout", ["Default Layout"], [true]), found: "the bar at \(hud.panel.frame), \(layoutChoice)",
                   expected: "the bar in the layout again, Default Layout on the button with its checkmark")
        hud.toggleSettings()
        reach { !self.hud.settingsCard.isOpen }
        report.record("W34", "the settings card opens on Layout: its one row, Layout を適用, reads 選択… or Default Layout with a checkmark, as the bar is out of or in the layout", w34)
    }

    // MARK: the surfaces

    private func mirrorResetUnderTheBar() {
        // Value: protects=issue 14: with the bar in Default Layout a reset Mirror is the top half of the room under the
        //   bar: its upper edge at the bar's lower edge and its height half of what lies between that edge and the
        //   screen's lower edge (its top was a fixed 33 pt under the screen's top);
        //   fails_when=defaultMirrorFrame stops asking HUD.usableFrame: its last step (LayoutRule.cleared) still lowers
        //   the upper edge to the bar's, but the Mirror keeps the height worked out from 33 pt under the screen's top,
        //   less what lay under the bar; or its header lies under the bar;
        //   why_new=the Mirror's default frame never knew where the bar was;
        //   seam=settings.perform, as the card's リセット button calls it;
        //   no_claim=a screen with a menu bar of 38 pt (the VM's is smaller)
        report.test("W40", "with the bar in Default Layout, ミラー → 位置とサイズ → リセット puts the Mirror's upper edge at the bar's lower edge, as high as half the room under it") { expect in
            // Arrange: the bar in the layout
            let inLayout = reachLayout()
            let screen = NSScreen.main?.frame ?? .zero
            // Act
            settings.perform("mirror.reset")
            let mirror = hud.mirror.frame, bar = hud.panel.frame
            // Assert
            expect.equal(inLayout, true, "the bar in the layout")
            expect.isTrue(mirror.maxY <= bar.minY + 0.5, found: "the Mirror's upper edge at \(mirror.maxY), the bar's lower edge at \(bar.minY)",
                          expected: "the Mirror's upper edge at or under the bar's lower edge")
            expect.near(Double(mirror.maxY), Double(bar.minY), within: 0.5, "the Mirror's upper edge against the bar's lower edge (directly under it)")
            expect.near(Double(mirror.height), Double(bar.minY - screen.minY) / 2, within: 0.5,
                        "the Mirror's height against half the room between the bar's lower edge and the screen's lower edge")
        }
    }

    private func pressesAtTheEdges() {
        // Value: protects=issue 14: on a bar of 24 pt every button is 20 pt high or more and the status line
        //   13 pt or more; on one of 38 pt the buttons are 30 pt high; at both heights a press 1 pt inside the top or the
        //   bottom edge of 停止 and of the settings button presses the button and leaves the bar's height as it was,
        //   while the top edge beside them still takes the pointer for the height handle;
        //   fails_when=the controls shrink below 20 pt again, or a height handle lies over a button's edge and takes the
        //   press (the bar's height changes, the button does nothing);
        //   why_new=W21 reads the heights on a bar of 22 pt only, and nothing pressed near a button's edge;
        //   seam=the press is a mouse-down handed to the bar's window and its release posted to the queue, which the
        //   button's own tracking takes; the window's own hit test chooses the view;
        //   no_claim=the window server's delivery of a real pointer's press (the bar's window lets clicks through until
        //   the pointer rests on a control: HUD.barTakesPointer is asserted for each point); a display with a 38 pt
        //   menu bar (the VM has none: the bar is set to 38 pt here)
        var w38 = Expectation()
        // Arrange: the agent acts, so 停止 shows
        Session.busy(true)
        Session.act()
        reach { self.hud.lastActivity == .performing && !self.hud.stopButton.isHidden }
        for height in [CGFloat(24), CGFloat(38)] {
            // Act: the bar's height, as its bottom handle sets it (the top edge stays)
            let frame = hud.panel.frame
            hud.resizeBarHeight(to: NSRect(x: frame.minX, y: frame.maxY - height, width: frame.width, height: height))
            hud.box.layoutSubtreeIfNeeded()
            let buttons: [(String, NSView)] = [("解説", hud.explainButton), ("ミラー", hud.mirrorButton), ("設定", hud.settingsButton),
                                               ("停止", hud.stopButton), ("plate", hud.actingLabel), ("badge", hud.stateBadge)]
            // Assert: the heights
            w38.equal(hud.panel.frame.height, height, "bar height")
            for (name, view) in buttons {
                if height == 24 {
                    w38.isTrue(view.frame.height >= 20, found: "\(name) \(view.frame.height) pt high on a bar of 24 pt", expected: "20 pt or more")
                } else {
                    w38.equal(view.frame.height, 30, "\(name)'s height on a bar of 38 pt")
                }
            }
            w38.isTrue(hud.label.font.pointSize >= 13, found: "the status line's type \(hud.label.font.pointSize) pt on a bar of \(height) pt", expected: "13 pt or more")
            // Act and assert: a press 1 pt inside each edge of 停止 and of the settings button
            for (name, button) in [("停止", hud.stopButton as NSView), ("設定", hud.settingsButton as NSView)] {
                for edge in ["top", "bottom"] {
                    let face = hud.screenRect(of: button)
                    let point = NSPoint(x: face.midX, y: edge == "top" ? face.maxY - 1 : face.minY + 1)
                    let hit = hud.panel.contentView?.hitTest(hud.panel.convertPoint(fromScreen: point))
                    let controlLinesBefore = ((try? String(contentsOfFile: controlPath, encoding: .utf8)) ?? "").split(separator: "\n").count
                    let openBefore = hud.settingsCard.isOpen
                    w38.equal(hud.barHeightHandle(at: point) == nil, true, "no height handle 1 pt inside the \(edge) edge of \(name) on a bar of \(height) pt")
                    w38.equal(hud.barTakesPointer(at: point), true, "the bar takes the pointer 1 pt inside the \(edge) edge of \(name)")
                    w38.isTrue(hit.map { $0 === button || $0.isDescendant(of: button) } ?? false,
                               found: "the view there: \(hit.map { String(describing: type(of: $0)) } ?? "none")", expected: "\(name) 1 pt inside its \(edge) edge on a bar of \(height) pt")
                    pressBar(at: point)
                    let controlLinesAfter = ((try? String(contentsOfFile: controlPath, encoding: .utf8)) ?? "").split(separator: "\n").count
                    let pressed = name == "停止" ? controlLinesAfter > controlLinesBefore : hud.settingsCard.isOpen != openBefore
                    w38.isTrue(pressed, found: "\(name) did nothing for a press 1 pt inside its \(edge) edge on a bar of \(height) pt", expected: "the button pressed")
                    w38.equal(hud.panel.frame.height, height, "the bar's height after the press inside the \(edge) edge of \(name)")
                }
            }
            // Assert: the top edge over the status line still takes the pointer for the height handle
            let status = hud.screenRect(of: hud.label)
            w38.equal(hud.barHeightHandle(at: NSPoint(x: status.midX, y: hud.panel.frame.maxY - 1)) === hud.barTopHandle, true,
                      "the top handle 1 pt under the bar's top edge over the status line")
        }
        report.record("W38", "on a bar of 24 pt every button is 20 pt high or more, on one of 38 pt 30 pt, and a press 1 pt inside the edge of 停止 or the settings button presses it and keeps the height", w38)
        // The run's own state again: no stop, the Mirror hidden, the turn over
        if isStopOn() { Session.stop(false) }
        settings.set("mirror.visible", 0)
        Session.busy(false)
        reach { self.hud.lastActivity == .waiting }
    }

    private func cursorFollowsThePress() {
        // Value: protects=issue 14: on a thin bar the pointer keeps the arrow over the face of 停止 and of the settings
        //   button, where a press reaches the button, and shows the resize cursor over the same edge beside them: the
        //   height handle's own tracking follows the rule of the press (HUD.barHeightHandle);
        //   fails_when=the handle's tracking area sets its resize cursor wherever the pointer is in it, so the edges of
        //   the buttons on a bar as thin as the menu bar show a cursor that says a press resizes the bar;
        //   why_new=W38 asks the bar's polling rule (barHeightHandle) and the press; nothing asked the handle's own tracking;
        //   seam=a mouse-moved and a mouse-entered event built for the bar's window and handed to the handle that lies at the
        //   point, as its tracking area hands them; the cursor read back is the HUD's own NSCursor.current;
        //   no_claim=the cursor the window server shows (the HUD's own current cursor is read), the real pointer, and a point
        //   that no handle covers (on a bar of 38 pt the bottom handle ends 1 pt under the buttons' lower edge, so a point 1 pt
        //   inside it lies on no handle: there the bar's polling decides, which W38 asks)
        var w55 = Expectation()
        // Arrange: the agent acts, so 停止 shows
        Session.busy(true)
        Session.act()
        reach { self.hud.lastActivity == .performing && !self.hud.stopButton.isHidden }
        /// What the handle that lies at a point asks for when the pointer comes there and moves there; nil when no handle lies there.
        func cursors(at point: NSPoint) -> (handle: EdgeResizeHandle, entered: NSCursor, moved: NSCursor)? {
            guard let handle = ([hud.barTopHandle, hud.barBottomHandle] as [EdgeResizeHandle]).first(where: { hud.screenRect(of: $0).contains(point) }),
                  let event = NSEvent.mouseEvent(with: .mouseMoved, location: hud.panel.convertPoint(fromScreen: point), modifierFlags: [],
                                                 timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: hud.panel.windowNumber,
                                                 context: nil, eventNumber: 0, clickCount: 0, pressure: 0) else { return nil }
            NSCursor.arrow.set()
            handle.mouseEntered(with: event)
            let entered = NSCursor.current
            NSCursor.arrow.set()
            handle.mouseMoved(with: event)
            return (handle, entered, NSCursor.current)
        }
        for height in [CGFloat(24), CGFloat(38)] {
            // The points a handle answered for: on a bar of 24 pt each one lies on a handle
            var onFaces = 0, beside = 0
            // Act: the bar's height, as its bottom handle sets it
            let frame = hud.panel.frame
            hud.resizeBarHeight(to: NSRect(x: frame.minX, y: frame.maxY - height, width: frame.width, height: height))
            hud.box.layoutSubtreeIfNeeded()
            for (name, button) in [("停止", hud.stopButton as NSView), ("設定", hud.settingsButton as NSView)] {
                for edge in ["top", "bottom"] {
                    let face = hud.screenRect(of: button)
                    let point = NSPoint(x: face.midX, y: edge == "top" ? face.maxY - 1 : face.minY + 1)
                    // Assert: on the button's face the handle asks for no resize cursor
                    guard let asked = cursors(at: point) else { continue }
                    onFaces += 1
                    w55.isTrue(asked.entered !== asked.handle.hoverCursor && asked.moved !== asked.handle.hoverCursor,
                               found: "the resize cursor 1 pt inside the \(edge) edge of \(name) on a bar of \(height) pt",
                               expected: "the arrow there, where a press reaches the button")
                    // Assert: beside the buttons, on the same edge, it does
                    let status = hud.screenRect(of: hud.label)
                    if let asked = cursors(at: NSPoint(x: status.midX, y: point.y)) {
                        beside += 1
                        w55.isTrue(asked.entered === asked.handle.hoverCursor && asked.moved === asked.handle.hoverCursor,
                                   found: "no resize cursor over the status line at the height of the \(edge) edge of \(name) on a bar of \(height) pt",
                                   expected: "the resize cursor beside the buttons")
                    }
                }
            }
            // Assert: on a bar of 24 pt no point went unasked, or the case would check nothing and still pass
            if height == 24 {
                w55.equal(onFaces, 4, "the points on the edges of 停止 and the settings button a handle answered for, on a bar of 24 pt")
                w55.equal(beside, 4, "the points beside them a handle answered for, on a bar of 24 pt")
            }
        }
        NSCursor.arrow.set()
        report.record("W55", "on a bar of 24 or 38 pt the height handles keep the arrow over the edges of 停止 and the settings button, and show the resize cursor beside them", w55)
        Session.busy(false)
        reach { self.hud.lastActivity == .waiting }
    }

    private func resetPutsTheBarInTheLayout() {
        // Value: protects=issue 14: ステータスバー → 位置と幅 → リセット puts the bar in Default Layout (it
        //   went to the bottom centre) and keeps that frame in all three of the bar's files, as a chosen layout is kept,
        //   and a HUD with no saved frame at all starts there;
        //   fails_when=resetBarFrame or placeStatusBar keeps the bottom centre, or the reset leaves hud-position alone
        //   (which the next launch reads as an earlier version's place, 1240 by 60);
        //   why_new=the reset and the first place were the bottom centre;
        //   seam=settings.perform, as the card's リセット button calls it; a first launch of this program on a folder of
        //   its own (FirstLaunch.swift) for the HUD with no saved frame, its settings saying the layout was applied;
        //   no_claim=a screen other than the main one
        report.test("W39", "位置と幅 → リセット puts the bar in Default Layout, and a HUD with no saved frame starts there") { expect in
            // Arrange: the bar where the last case left it (38 pt high)
            // Act
            settings.perform("bar.reset")
            let reset = hud.panel.frame
            // Assert
            expect.isTrue(same(reset, layoutFrame), found: "the bar at \(reset) after the reset", expected: "Default Layout's frame \(layoutFrame)")
            expect.isTrue(same(savedBarFrame(in: stateDir), reset), found: "the bar's files after the reset: \(savedBarFrame(in: stateDir))",
                          expected: "hud-position, hud-width and hud-height holding the bar's frame \(reset)")
            // Act: a first launch with no saved frame
            let folder = firstLaunchFolder("no-saved-frame", appliedBefore: true, frames: [:])
            let launched = firstLaunch(in: folder)
            // Assert
            expect.isTrue(launched != nil, found: "no report from the first launch (see \(folder))", expected: "its report")
            if let launched {
                expect.isTrue(same(launched.bar, launched.layoutBar), found: "the bar at \(launched.bar)",
                              expected: "Default Layout's frame \(launched.layoutBar) on a launch with no saved frame")
            }
        }
    }

    private func resetClearsTheOtherSurfaces() {
        // Value: protects=issue 14 & issue 22: 位置と幅 → リセット clears the Explainer of the bar without
        //   creating explain-frame when the Explainer is still at its default frame (so it keeps following
        //   display/Dock changes), updates explain-frame when the Explainer already had a saved frame, and
        //   leaves a Mirror the strip does not touch and its file alone;
        //   fails_when=the reset leaves the Explainer under the bar, saves a frame for a default-frame
        //   Explainer, fails to update a saved explain-frame, or rewrites mirror-frame;
        //   why_new=W39 reads the bar alone after the reset;
        //   seam=settings.perform, as the card's リセット button calls it; explain.reset gives the Explainer its default frame
        report.test("W50", "位置と幅 → リセット clears a default-frame Explainer without saving explain-frame, updates a saved one, and leaves an untouched Mirror's file alone") { expect in
            // Arrange: bar low on the screen, Explainer at its default frame (no explain-frame), Mirror untouched
            placeBar(x: home.minX, y: home.minY, width: home.width)
            settings.perform("explain.reset")
            let explainDefaultBefore = hud.explainer.panel.frame
            let screen = NSScreen.main?.frame ?? .zero
            hud.mirror.setFrame(NSRect(x: screen.minX + 40, y: screen.minY + 120, width: 700, height: 400), display: true)
            try? "40,120,700,400".write(toFile: mirrorFramePath, atomically: true, encoding: .utf8)
            // Act (default-frame Explainer)
            settings.perform("bar.reset")
            let bar = hud.panel.frame, explainDefaultAfter = hud.explainer.panel.frame
            // Assert: window cleared, explain-frame still absent, mirror-frame untouched
            expect.isTrue(same(bar, layoutFrame), found: "the bar at \(bar) after the reset", expected: "Default Layout's frame \(layoutFrame)")
            expect.isTrue(explainDefaultAfter.maxY <= bar.minY + 0.5, found: "default Explainer upper edge \(explainDefaultAfter.maxY), bar lower edge \(bar.minY)",
                          expected: "at or under the bar's lower edge")
            expect.equal(explainDefaultAfter.minY, explainDefaultBefore.minY, "default Explainer lower edge kept")
            expect.equal(exists(explainFramePath), false, "explain-frame stays absent for a default-frame Explainer")
            expect.equal(try? String(contentsOfFile: mirrorFramePath, encoding: .utf8), "40,120,700,400", "mirror-frame, byte for byte")
            // Arrange (saved Explainer overlapping the layout strip)
            placeBar(x: home.minX, y: home.minY, width: home.width)
            hud.explainer.place(explainDefaultBefore)
            // Act
            settings.perform("bar.reset")
            let explainSavedAfter = hud.explainer.panel.frame
            let saved = (try? String(contentsOfFile: explainFramePath, encoding: .utf8))?.split(separator: ",").compactMap { Double($0) } ?? []
            // Assert: saved explain-frame updated to match cleared frame
            expect.isTrue(explainSavedAfter.maxY <= bar.minY + 0.5, found: "saved Explainer upper edge \(explainSavedAfter.maxY)",
                          expected: "at or under the bar's lower edge")
            expect.equal(saved.map { CGFloat($0) }, [explainSavedAfter.minX, explainSavedAfter.minY, explainSavedAfter.width, explainSavedAfter.height], "saved explain-frame updated after reset")
        }
    }

    private func noteLeavesTheStrip() {
        // Value: protects=issue 14: a Note that is open when Default Layout is chosen is placed again, so its header and
        //   close button are not left under the bar's strip;
        //   fails_when=the Note is placed only when its own content changes, and keeps its upper edge under the bar;
        //   why_new=no case had a Note open while the layout was chosen;
        //   seam=a note page of the check's own in the scratch folder's explain/ (it reports its height to the HUD as dw's
        //   page does, `{type: "size"}`), note.json written as `dw note` writes it; the layout chosen through the
        //   setting's action, as the Layout row chooses it;
        //   no_claim=dw's own note page and its text (the page stands in for it), a Note the user dragged (it keeps its
        //   top-left corner, under the usable frame's top), and the reset's path into the layout (the same step moves it)
        report.test("W54", "a Note open at the top of the screen when Default Layout is chosen is placed again under the bar") { expect in
            // Arrange: the bar low on the screen, and a Note beside a line near the top of the screen
            placeBar(x: home.minX, y: home.minY, width: home.width)
            try? FileManager.default.createDirectory(atPath: explainDir, withIntermediateDirectories: true)
            let page = """
            <!doctype html><meta charset="utf-8"><body style="margin:0;background:#222"><div style="height:120px"></div>
            <script>window.webkit.messageHandlers.dw.postMessage({type: 'size', id: 'layout-note', height: 120});</script>
            """
            try? page.write(toFile: notePagePath, atomically: true, encoding: .utf8)
            try? "{\"id\": \"layout-note\", \"title\": \"Note\", \"width\": 360, \"anchor\": [120, 40, 200, 20]}"
                .write(toFile: notePath, atomically: true, encoding: .utf8)
            let shown = reach(within: 10) { self.hud.notePopup.panel.isVisible }
            let before = hud.notePopup.panel.frame
            // Act: Default Layout chosen, as the Layout row chooses it
            settings.set("layout.name", 0)
            settings.perform("layout.name")
            let inLayout = reachLayout()
            spin(0.3)
            let bar = hud.panel.frame, note = hud.notePopup.panel.frame
            // Assert
            expect.equal([shown, inLayout], [true, true], "the Note shown, and the bar in the layout")
            expect.isTrue(before.maxY > bar.minY, found: "the Note's upper edge at \(before.maxY) before, the bar's lower edge at \(bar.minY)",
                          expected: "a Note whose upper edge the bar's strip covers once the layout is chosen")
            expect.isTrue(note.maxY <= bar.minY + 0.5, found: "the Note's upper edge at \(note.maxY), the bar's lower edge at \(bar.minY)",
                          expected: "at or under the bar's lower edge")
            // The Note goes, as it goes when dw note --clear removes its file
            try? FileManager.default.removeItem(atPath: notePath)
            reach { !self.hud.notePopup.panel.isVisible }
        }
    }

    private func placedCardStaysUnderTheBar() {
        // Value: protects=issue 14: a Prompt card the user placed right under the bar keeps its upper edge at or under the
        //   bar's lower edge when a longer question makes it taller (it grows down, keeping its side);
        //   fails_when=askFrame takes a saved ask-position as it is, so the taller card keeps its lower edge and grows up
        //   into the bar's strip;
        //   why_new=the cases of the layout placed cards of one height only;
        //   seam=ask.json written as `dw ask` writes it, ask-position as a drag leaves it; the HUD's own refresh places the card;
        //   no_claim=a card parked past the screen's edge (it is left there, as before), and the drag itself
        report.test("W53", "a Prompt card placed right under the bar keeps its upper edge there when a longer question makes it taller") { expect in
            // Arrange: the bar in the layout, a one-line question, and the card dragged right under the bar
            if !hud.isInDefaultLayout {
                settings.perform("layout.name")
                reachLayout()
            }
            let bar = hud.panel.frame
            try? "{\"id\": \"layout-1\", \"text\": \"短い質問\"}".write(toFile: askPath, atomically: true, encoding: .utf8)
            reach(within: 5) { self.hud.askPanel.isVisible }
            let short = hud.askPanel.frame.height
            let place = NSPoint(x: bar.minX + 200, y: bar.minY - short)
            try? "\(place.x),\(place.y)".write(toFile: askPositionPath, atomically: true, encoding: .utf8)
            let placed = reach { self.hud.askPanel.frame.origin == place }
            // Act: a question three lines long
            let long = String(repeating: "長い質問の文が三行に折り返されるまで続きます。", count: 5)
            try? "{\"id\": \"layout-2\", \"text\": \"\(long)\"}".write(toFile: askPath, atomically: true, encoding: .utf8)
            let grew = reach(within: 5) { self.hud.askPanel.frame.height > short + 20 }
            let card = hud.askPanel.frame
            // Assert
            expect.equal([placed, grew], [true, true], "the card placed under the bar, and taller for the longer question")
            expect.isTrue(card.maxY <= bar.minY + 0.5, found: "the card's upper edge at \(card.maxY), the bar's lower edge at \(bar.minY)",
                          expected: "at or under the bar's lower edge")
            expect.equal(card.minX, place.x, "the card's left edge (its side kept)")
            // The question goes, and the card follows the bar again
            try? FileManager.default.removeItem(atPath: askPath)
            try? FileManager.default.removeItem(atPath: askPositionPath)
            reach { !self.hud.askPanel.isVisible }
        }
    }

    private func placedCardStaysUnderTheBarAcrossDismissal() {
        // Value: protects=issue 22 review: removing ask.json between questions (as dw ask does after each answer)
        //   preserves askUnparkedOrigin, so a taller follow-up question at a saved ask-position right under the
        //   bar grows down under the bar with OK/キャンセル enabled instead of parking across the bar;
        //   fails_when=updateAsk clears askUnparkedOrigin when !exists(askPath);
        //   why_new=W53 overwrote ask.json in place without deleting it between questions;
        //   seam=ask.json written, removed, and written again; the HUD's own refresh places the card
        report.test("W85", "a Prompt card placed right under the bar still grows down under the bar with buttons enabled on a taller follow-up after ask.json was removed") { expect in
            // Arrange: bar in Default Layout, 1-line question placed right under the bar
            if !hud.isInDefaultLayout {
                settings.perform("layout.name")
                reachLayout()
            }
            let bar = hud.panel.frame
            try? "{\"id\": \"seq-1\", \"text\": \"短い質問\"}".write(toFile: askPath, atomically: true, encoding: .utf8)
            reach(within: 5) { self.hud.askPanel.isVisible }
            let short = hud.askPanel.frame.height
            let place = NSPoint(x: bar.minX + 200, y: bar.minY - short)
            try? "\(place.x),\(place.y)".write(toFile: askPositionPath, atomically: true, encoding: .utf8)
            let placed = reach { self.hud.askPanel.frame.origin == place }
            // Act: question 1 answered/dismissed (ask.json removed), then a 3-line follow-up arrives
            try? FileManager.default.removeItem(atPath: askPath)
            let dismissed = reach(within: 5) { !self.hud.askPanel.isVisible }
            let long = String(repeating: "長い質問の文が三行に折り返されるまで続きます。", count: 5)
            try? "{\"id\": \"seq-2\", \"text\": \"\(long)\"}".write(toFile: askPath, atomically: true, encoding: .utf8)
            let reappeared = reach(within: 5) { self.hud.askPanel.isVisible && self.hud.askPanel.frame.height > short + 20 }
            let card = hud.askPanel.frame
            // Assert: grew down under the bar, unparked, buttons enabled
            expect.equal([placed, dismissed, reappeared], [true, true, true], "placed under bar, dismissed, and taller follow-up shown")
            expect.isTrue(card.maxY <= bar.minY + 0.5, found: "card maxY \(card.maxY), bar minY \(bar.minY)",
                          expected: "follow-up upper edge at or under bar lower edge")
            expect.equal(card.minX, place.x, "follow-up keeps its left edge")
            expect.equal([hud.askOK.isEnabled, hud.askNo.isEnabled], [true, true], "OK and キャンセル stay enabled (card is not parked)")
            // Clean up
            try? FileManager.default.removeItem(atPath: askPath)
            try? FileManager.default.removeItem(atPath: askPositionPath)
            reach { !self.hud.askPanel.isVisible }
        }
    }

    private func clearSurfacesMirrorAndPromptCard() {
        // Value: protects=issue 22: applying Default Layout clears an overlapping saved Mirror (updating
        //   mirror-frame), leaves a default-frame Mirror unsaved, and clears a placed Prompt card (rewriting
        //   ask-position, updating askPlacedOrigin, and guarding updateAsk while isMovingSurfaces);
        //   fails_when=clearSurfaces skips Mirror or Prompt card, mistreats animated steps as a user drag,
        //   or creates mirror-frame for a default-frame Mirror;
        //   seam=settings.perform("layout.name") with real HUD panels and files
        report.test("W80", "applying Default Layout clears a saved Mirror and a placed Prompt card (ask-position, askPlacedOrigin, moving guard) without saving a default-frame Mirror") { expect in
            // Arrange: bar low on screen; saved Mirror overlapping layout strip; open Prompt card placed under strip
            placeBar(x: home.minX, y: home.minY, width: home.width)
            let targetBar = layoutFrame
            let mirrorBefore = NSRect(x: targetBar.minX + 100, y: targetBar.minY - 300, width: 600, height: 320)
            hud.suppressMirrorMoveSave = true
            hud.mirror.setFrame(mirrorBefore, display: true)
            hud.suppressMirrorMoveSave = false
            hud.saveMirrorFrame()
            try? "{\"id\": \"clear-ask\", \"text\": \"確認カード\"}".write(toFile: askPath, atomically: true, encoding: .utf8)
            reach(within: 5) { self.hud.askPanel.isVisible }
            let cardH = hud.askPanel.frame.height
            let cardStart = NSPoint(x: targetBar.minX + 160, y: targetBar.minY - cardH + 16)
            try? "\(cardStart.x),\(cardStart.y)".write(toFile: askPositionPath, atomically: true, encoding: .utf8)
            reach { abs(self.hud.askPanel.frame.origin.y - cardStart.y) <= 1 }
            // Act: apply Default Layout; call updateAsk during the move to exercise the isMovingSurfaces guard
            settings.perform("layout.name")
            if hud.isMovingSurfaces { hud.updateAsk() }
            let arrived = reachLayout()
            let bar = hud.panel.frame
            let mirrorAfter = hud.mirror.frame
            let cardAfter = hud.askPanel.frame
            let savedMirror = (try? String(contentsOfFile: mirrorFramePath, encoding: .utf8))?.split(separator: ",").compactMap { Double($0) } ?? []
            let savedAsk = hud.savedAskOrigin()
            // Assert: saved Mirror cleared & updated
            expect.equal(arrived, true, "bar reached Default Layout")
            expect.isTrue(mirrorAfter.maxY <= bar.minY + 0.5, found: "Mirror maxY \(mirrorAfter.maxY), bar minY \(bar.minY)",
                          expected: "Mirror upper edge at or under bar lower edge")
            expect.equal(savedMirror.map { CGFloat($0) }, [mirrorAfter.minX, mirrorAfter.minY, mirrorAfter.width, mirrorAfter.height], "mirror-frame updated")
            // Assert: Prompt card cleared, ask-position rewritten, askPlacedOrigin synced
            expect.isTrue(cardAfter.maxY <= bar.minY + 0.5, found: "Prompt card maxY \(cardAfter.maxY), bar minY \(bar.minY)",
                          expected: "Prompt card upper edge at or under bar lower edge")
            expect.isTrue(savedAsk.map { abs($0.y - cardAfter.minY) <= 1 && abs($0.x - cardStart.x) <= 1 } ?? false,
                          found: "ask-position \(String(describing: savedAsk)), card \(cardAfter)", expected: "ask-position rewritten to cleared origin")
            expect.isTrue(hud.askPlacedOrigin.map { abs($0.y - cardAfter.minY) <= 1 && abs($0.x - cardAfter.minX) <= 1 } ?? false,
                          found: "askPlacedOrigin \(String(describing: hud.askPlacedOrigin))", expected: "askPlacedOrigin matches cleared origin")
            // Arrange & Act: default-frame Mirror (no mirror-frame) must NOT have mirror-frame created when layout applies
            placeBar(x: home.minX, y: home.minY, width: home.width)
            settings.perform("mirror.reset")
            settings.perform("layout.name")
            let arrived2 = reachLayout()
            expect.equal(arrived2, true, "bar reached Default Layout a second time")
            expect.equal(exists(mirrorFramePath), false, "mirror-frame stays absent for a default-frame Mirror")
            // Clean up
            try? FileManager.default.removeItem(atPath: askPath)
            try? FileManager.default.removeItem(atPath: askPositionPath)
            reach { !self.hud.askPanel.isVisible }
        }
    }

    private func surfacesAndDragsUnderTheBar() {
        // Value: protects=issue 22: under Default Layout, Explainer reset, Explainer/Mirror resizes, KeyCast,
        //   dragged Explainer/Mirror/Note releases, dragging the bar back into Default Layout, and SettingsStore
        //   preservation of unparseable settings.json all hold their invariants;
        //   fails_when=resizes or dragged surfaces stay under the bar, bar dragged back does not clear surfaces,
        //   KeyCast overlaps the bar, or SettingsStore overwrites corrupt settings.json without keeping it aside;
        //   seam=real HUD panels, resize/drag handlers, and isolated SettingsStore scratch folder
        report.test("W81", "under Default Layout, resizes, Explainer reset, KeyCast, dragged surfaces, bar re-entry and corrupt settings.json backup hold") { expect in
            // Arrange: bar in Default Layout
            if !hud.isInDefaultLayout {
                settings.perform("layout.name")
                reachLayout()
            }
            let bar = hud.panel.frame
            // Act & Assert 1: Explainer reset under the bar (and no explain-frame saved)
            settings.perform("explain.reset")
            expect.isTrue(hud.explainer.panel.frame.maxY <= bar.minY + 0.5,
                          found: "reset Explainer maxY \(hud.explainer.panel.frame.maxY), bar minY \(bar.minY)",
                          expected: "Explainer reset at or under bar")
            expect.equal(exists(explainFramePath), false, "explain-frame absent after explain.reset")
            // Act & Assert 2: Explainer and Mirror resizes clamped under bar
            let exBefore = hud.explainer.panel.frame
            hud.explainer.resize(to: NSRect(x: exBefore.minX, y: exBefore.minY, width: exBefore.width, height: exBefore.height + 100))
            expect.isTrue(hud.explainer.panel.frame.maxY <= bar.minY + 0.5,
                          found: "resized Explainer maxY \(hud.explainer.panel.frame.maxY)", expected: "<= \(bar.minY)")
            let miBefore = hud.mirror.frame
            hud.resizeMirror(to: NSRect(x: miBefore.minX, y: miBefore.minY, width: miBefore.width, height: miBefore.height + 100))
            expect.isTrue(hud.mirror.frame.maxY <= bar.minY + 0.5,
                          found: "resized Mirror maxY \(hud.mirror.frame.maxY)", expected: "<= \(bar.minY)")
            // Act & Assert 3: Dragged Explainer and Mirror released over the bar are held under it
            hud.explainer.panel.setFrameOrigin(NSPoint(x: exBefore.minX, y: bar.minY - 200))
            expect.isTrue(hud.explainer.panel.frame.maxY <= bar.minY + 0.5,
                          found: "dragged Explainer maxY \(hud.explainer.panel.frame.maxY)", expected: "held <= \(bar.minY)")
            hud.mirror.setFrameOrigin(NSPoint(x: miBefore.minX, y: bar.minY - 120))
            expect.isTrue(hud.mirror.frame.maxY <= bar.minY + 0.5,
                          found: "dragged Mirror maxY \(hud.mirror.frame.maxY)", expected: "held <= \(bar.minY)")
            // Act & Assert 4: Dragging the bar out and back into Default Layout clears overlapping Explainer
            hud.panel.setFrameOrigin(NSPoint(x: bar.minX, y: bar.minY - 120))
            reach { !self.hud.isInDefaultLayout }
            hud.explainer.place(NSRect(x: exBefore.minX, y: exBefore.minY, width: exBefore.width, height: bar.maxY - exBefore.minY))
            hud.panel.setFrameOrigin(bar.origin)
            reach { self.hud.isInDefaultLayout }
            expect.isTrue(hud.explainer.panel.frame.maxY <= bar.minY + 0.5,
                          found: "Explainer maxY \(hud.explainer.panel.frame.maxY) after bar dragged back into layout",
                          expected: "cleared <= \(bar.minY)")
            // Act & Assert 5: KeyCast stays inside usable frame under the bar
            settings.set("keycast.show", 1)
            try? "\(Int(Date().timeIntervalSince1970))\tcmd+v\n".write(toFile: keyCastPath, atomically: true, encoding: .utf8)
            let keyShown = reach(within: 3) { self.hud.keyCast.panel.isVisible }
            expect.equal(keyShown, true, "KeyCast shown under Default Layout")
            expect.isTrue(hud.keyCast.panel.frame.maxY <= bar.minY + 0.5,
                          found: "KeyCast maxY \(hud.keyCast.panel.frame.maxY), bar minY \(bar.minY)",
                          expected: "KeyCast under the bar")
            hud.keyCast.hide()
            settings.set("keycast.show", 0)
            // Act & Assert 6: SettingsStore keeps an unparseable settings.json aside before first save
            let corruptDir = "\(scratch)/corrupt-settings-unit"
            try? FileManager.default.createDirectory(atPath: corruptDir, withIntermediateDirectories: true)
            let rawCorrupt = "{ \"mirror.zoom\": 1.8, broken"
            try? rawCorrupt.write(toFile: "\(corruptDir)/settings.json", atomically: true, encoding: .utf8)
            let corruptStore = SettingsStore(stateDir: corruptDir)
            expect.equal(corruptStore.unparseableOnLoad, true, "unparseable settings.json flagged on load")
            corruptStore.set("bar.flash", 0)
            expect.equal(try? String(contentsOfFile: "\(corruptDir)/settings.json.broken", encoding: .utf8), rawCorrupt,
                         "unparseable settings.json kept aside at settings.json.broken before first save")
            // Clean up
            try? FileManager.default.removeItem(atPath: keyCastPath)
        }
    }

    /// The frame the bar's three files hold in a state folder (`hud-position`, `hud-width`, `hud-height`);
    /// .zero when one of them is missing or holds no number.
    func savedBarFrame(in folder: String) -> NSRect {
        func numbers(_ name: String) -> [Double] {
            ((try? String(contentsOfFile: "\(folder)/\(name)", encoding: .utf8)) ?? "").split(separator: ",")
                .compactMap { Double($0.trimmingCharacters(in: .whitespacesAndNewlines)) }
        }
        let place = numbers("hud-position"), width = numbers("hud-width"), height = numbers("hud-height")
        guard place.count == 2, width.count == 1, height.count == 1 else { return .zero }
        return NSRect(x: place[0], y: place[1], width: width[0], height: height[0])
    }
}

/// Every view of a type under a view, depth first.
func views<View: NSView>(_ type: View.Type, in view: NSView?) -> [View] {
    guard let view else { return [] }
    return view.subviews.flatMap { subview in ((subview as? View).map { [$0] } ?? []) + views(type, in: subview) }
}
