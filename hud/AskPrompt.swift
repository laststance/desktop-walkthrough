// Approval prompt of the HUD: a compact card for one-click answers (`dw ask`, `dw wait-user`),
// with optional feedback buttons that tell the agent something without answering.
// It appears by the bar, never on the explainer, and can be dragged anywhere; the place is remembered.
// It stays above every window, except that a click in the explainer sends it behind the explainer.
// It shows on the desktop of the note or page it asks about; the hand button on the bar, lit while the
// card is before the user, calls it elsewhere and puts it away.
// Methods of the HUD class; its stored views are in HUD.swift.
import AppKit

/// Panel of the prompt card: reports a click anywhere on it, and turns a click on a collapsed
/// 44 pt parked strip into an open-in-full action (while still allowing a 3 pt+ drag to move it).
///
/// Why it exists: a card that went behind the explainer ({@link HUD.tuckAsk}) comes back when the
/// part of it that still shows is clicked, and a card parked at the left edge exposes only its
/// disabled button area; intercepting the strip click at the panel catches both left- and right-edge
/// strips without accidentally triggering an answer button.
final class AskPanel: NSPanel {
    /// Called on every click in the card, before the control under the pointer gets it.
    var onMouseDown: (() -> Void)?
    /// True while the card is parked at a screen edge and collapsed to its 44 pt strip.
    var isCollapsedParkedStrip: () -> Bool = { false }
    /// Called when the user clicks (without dragging) the collapsed 44 pt strip.
    var onStripClick: (() -> Void)?

    private var stripPress: NSEvent?

    override func sendEvent(_ event: NSEvent) {
        if event.type == .leftMouseDown {
            onMouseDown?()
            if isCollapsedParkedStrip() {
                stripPress = event
                return
            }
        }
        if let down = stripPress {
            switch event.type {
            case .leftMouseDragged:
                let dx = event.locationInWindow.x - down.locationInWindow.x
                let dy = event.locationInWindow.y - down.locationInWindow.y
                if hypot(dx, dy) >= 3 {
                    stripPress = nil
                    performDrag(with: down)
                }
                return
            case .leftMouseUp:
                stripPress = nil
                if contentView?.bounds.contains(event.locationInWindow) == true {
                    onStripClick?()
                }
                return
            default:
                break
            }
        }
        super.sendEvent(event)
    }
}

/// Drag handle of the Prompt card: drags the card on movement, and pins a parked card open on a
/// stationary click (showing a pointing-hand cursor over a parked strip).
final class AskGrip: HoverCursorView {
    /// True while the card is parked and not yet pinned open.
    var canPinParked: () -> Bool = { false }
    /// Called on a click (< 3 pt movement) while `canPinParked()` is true.
    var onPinClick: (() -> Void)?
    private var pressed: NSEvent?

    override var hoverCursor: NSCursor { canPinParked() ? .pointingHand : .openHand }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func mouseDown(with event: NSEvent) {
        if canPinParked() {
            pressed = event
        } else {
            window?.performDrag(with: event)
        }
    }

    override func mouseDragged(with event: NSEvent) {
        guard let down = pressed else { return }
        let dx = event.locationInWindow.x - down.locationInWindow.x
        let dy = event.locationInWindow.y - down.locationInWindow.y
        if hypot(dx, dy) >= 3 {
            pressed = nil
            window?.performDrag(with: down)
        }
    }

    override func mouseUp(with event: NSEvent) {
        guard pressed != nil else { return }
        pressed = nil
        if bounds.contains(convert(event.locationInWindow, from: nil)) {
            onPinClick?()
        }
    }
}

extension HUD {
    // MARK: approval prompt

    /// Widest the card gets: past this the question wraps and the buttons take a row of their own.
    static let askMaxWidth: CGFloat = 620

    /// Build the card. Frames are set by {@link HUD.layoutAsk} because the card has two shapes.
    func buildAskPanel() {
        askPanel.level = .statusBar
        askPanel.collectionBehavior = stageCollectionBehavior
        askPanel.isOpaque = false
        askPanel.backgroundColor = .clear
        askPanel.hasShadow = true
        askPanel.becomesKeyOnlyIfNeeded = true
        askPanel.onMouseDown = { [weak self] in
            if self?.askTucked == true { self?.raiseAsk() }
        }
        askPanel.isCollapsedParkedStrip = { [weak self] in
            guard let self else { return false }
            return self.askParked && !ParkedPromptRule.isShownInFull(parked: self.askParked, hoverRevealed: self.askRevealed, pinnedOpen: self.askPinnedOpen)
        }
        askPanel.onStripClick = { [weak self] in self?.revealParkedAsk() }
        let root = NSView()
        root.wantsLayer = true
        root.layer?.cornerRadius = surfaceCornerRadius
        askPanel.contentView = root
        applyAskLook()
        askLabel.font = NSFont.systemFont(ofSize: 15, weight: .semibold)
        askLabel.textColor = .labelColor
        askLabel.maximumNumberOfLines = 4
        askIcon.imageScaling = .scaleNone
        askIcon.symbolConfiguration = .init(pointSize: 15, weight: .semibold)
        askIcon.contentTintColor = .systemOrange
        // Both answers and the feedback buttons are the same control (see CapsuleButton)
        askNo.target = self
        askNo.action = #selector(askNoTapped)
        askOK.target = self
        askOK.action = #selector(askOKTapped)
        // The whole card is a drag handle under the buttons: it can be moved off whatever it covers,
        // and clicking the parked strip (or grip of a hover-revealed parked card) pins it open in full
        askGrip.toolTip = "ドラッグで移動（端に寄っているときはクリックで開く）"
        askGrip.canPinParked = { [weak self] in
            guard let self else { return false }
            return self.askParked && !self.askPinnedOpen
        }
        askGrip.onPinClick = { [weak self] in self?.revealParkedAsk() }
        askGripMark.font = NSFont.systemFont(ofSize: 17, weight: .bold)
        askGripMark.textColor = .secondaryLabelColor
        askExtras.orientation = .horizontal
        askExtras.spacing = 6
        for v in [askGrip, askExtras, askNo, askOK] as [NSView] { root.addSubview(v) }
        for v in [askGripMark, askIcon, askLabel] as [NSView] { askGrip.addSubview(v) }
    }

    /// Background and outline of the card: follows system Light/Dark appearance, opaque while
    /// "Reduce transparency" is on, a stronger outline with "Increase contrast".
    func applyAskLook() {
        guard let layer = askPanel.contentView?.layer else { return }
        let bg = AppearanceRule.askBackground(isDark: isDarkAppearance, reduceTransparency: DisplayOptions.reduceTransparency)
        layer.backgroundColor = NSColor(rgba: bg).cgColor
        layer.borderColor = NSColor.systemOrange.hudCG
        layer.borderWidth = surfaceBorderWidth
    }

    /// The symbol for the icon `dw` gave a question (it writes an emoji): a question mark for a
    /// plain question, a raised hand when the agent hands the Mac over. Nil for any other icon,
    /// which is then shown as the text it is.
    private func askSymbol(for icon: String) -> String? {
        switch icon {
        case "❓", "": return "questionmark.circle.fill"
        case "🙋": return "hand.raised.fill"
        default: return nil
        }
    }

    /// The surface an open question is about: the note beside what it explains, else the explainer's
    /// page. Nil while neither is open: the question then stands alone.
    ///
    /// Why it exists: the card belongs with what the user is asked to read. Shown on whichever
    /// desktop was active when `dw` asked, it ended up over another app (the user's chat) while its
    /// page was on a different desktop. Read by {@link HUD.updateAsk} and {@link HUD.showAsk}.
    var askStage: NSWindow? {
        if notePopup.panel.isVisible { return notePopup.panel }
        if explainer.panel.isVisible { return explainer.panel }
        return nil
    }

    /// Show the pending question (if any); hide it once answered or withdrawn.
    func updateAsk() {
        guard exists(askPath) else {
            let oldID = askID
            if !oldID.isEmpty { askNotifier.cancel(askID: oldID) }
            if askPanel.isVisible { askPanel.orderOut(nil) }
            askID = ""; askStamp = nil
            askSummoned = false
            askPutAway = false
            // Keep askUnparkedOrigin across question dismissal (dw removes ask.json after each answer) so a
            // taller follow-up question at the same saved ask-position grows downward under the bar instead of
            // parking. Cleared only on user drag, reset, or when ask-position is absent / moved to a parked spot.
            askParked = false
            askPinnedOpen = false
            askRevealed = false
            askArrivedAt = nil
            askOutOfSightSince = nil
            askNotifiedID = nil
            raiseAsk()
            setAskButton(shown: false)
            return
        }
        let stamp = mtime(askPath)
        if stamp != askStamp {
            askStamp = stamp
            guard let data = FileManager.default.contents(atPath: askPath),
                  let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let id = obj["id"] as? String, let text = obj["text"] as? String else { return }
            // A new question is on top again, whatever the last one was sent behind or put away, and
            // no longer on the desktop the last one was called to
            if id != askID {
                if !askID.isEmpty { askNotifier.cancel(askID: askID) }
                raiseAsk()
                askPutAway = false
                askPinnedOpen = false
                askArrivedAt = Date()
                askOutOfSightSince = nil
                if askSummoned {
                    askSummoned = false
                    if askPanel.isVisible { askPanel.orderOut(nil) }
                }
            }
            askID = id
            // A question that stands alone appears where the user is looking; a card still open on
            // another desktop comes along. One with a page goes where the page is (see below)
            if askStage == nil, askPanel.isOnAnotherSpace { askPanel.orderOut(nil) }
            // dw ask defaults to a verb for the outcome ("続ける" / "キャンセル", never bare "OK")
            askOK.label = AskNotificationRule.resolvedLabel(obj["ok"] as? String, fallback: AskNotificationRule.defaultOKLabel)
            askNo.label = AskNotificationRule.resolvedLabel(obj["no"] as? String, fallback: AskNotificationRule.defaultNoLabel)
            let icon = (obj["icon"] as? String) ?? "❓"
            askIconText = icon
            // What the session is told about this question keeps the icon as text
            askQuestion = icon + " " + text
            if let symbol = askSymbol(for: icon) {
                askIcon.image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)
                askIcon.isHidden = false
                askLabel.stringValue = text
            } else {
                askIcon.isHidden = true
                askLabel.stringValue = askQuestion
            }
            rebuildAskExtras((obj["buttons"] as? [String]) ?? [])
            askSize = layoutAsk()
            if settings.isOn("ask.sound") { NSSound(named: "Glass")?.play() }
            // Drop any held give-back line so the question announcement (which already signals waiting)
            // never cuts the give-back short for VoiceOver
            pendingGiveBack = nil
            // A question is one of the few changes worth saying aloud
            if !hudHidden { announce("確認：" + text) }
        }
        guard !askID.isEmpty else { return }
        // Never move the prompt while a mouse button is down: that would fight the user's drag
        if askPanel.isVisible, NSEvent.pressedMouseButtons & 1 == 1 { return }
        // Nor while a chosen layout moves it: a step of that move is no drag
        if isMovingSurfaces { return }
        // It is not where it was last placed: the user dragged it, so it stays there for later questions too
        if askPanel.isVisible, let placed = askPlacedOrigin,
           abs(askPanel.frame.origin.x - placed.x) > 1 || abs(askPanel.frame.origin.y - placed.y) > 1 {
            let o = askPanel.frame.origin
            try? "\(o.x),\(o.y)".write(toFile: askPositionPath, atomically: true, encoding: .utf8)
            askPinnedOpen = false
            askRevealed = false
            askRevealArmed = false
            askUnparkedOrigin = nil
        }
        let frame = askFrame()
        askPlacedOrigin = frame.origin
        if askPanel.frame != frame { askPanel.setFrame(frame, display: true) }
        // The card stays with what it asks about (see askStage)
        let stage = askStage
        if let stage, stage.isOnActiveSpace {
            // The user is at the page: a card called to another desktop, or left on one, comes along
            askSummoned = false
            if askPanel.isOnAnotherSpace { askPanel.orderOut(nil) }
        }
        // The page is open on another desktop: the card waits there with it and this desktop stays
        // clear of the walkthrough, unless the user called the card here
        let waitsWithStage = !askSummoned && (stage?.isOnAnotherSpace ?? false)
        // Out of sight while the user has hidden the HUD (the question stays open): concealed before
        // the card is ordered in, so one that arrives meanwhile never shows
        askPanel.setConcealed(false)
        if askPutAway {
            // Put away with the hand button: off every desktop until it is pressed again
            if askPanel.isVisible { askPanel.orderOut(nil) }
        } else if waitsWithStage {
            if askPanel.isVisible, askPanel.isOnActiveSpace { askPanel.orderOut(nil) }
        } else if !askPanel.isVisible {
            askPanel.orderFrontRegardless()
        }
        // Behind the explainer only while the explainer is what the user reads: it closed, moved off
        // the card, or an app's window came in front of it, so the card is on top again
        if askTucked, !explainer.panel.isVisible || explainer.isOnAnotherSpace || explainer.isCovered
            || !askPanel.frame.intersects(explainer.panel.frame) { raiseAsk() }
        setAskButton(shown: true)
        // Lit while the card is before the user in full, like the book and chat buttons. A dot
        // instead while the question waits out of sight: put away, behind the explainer, collapsed
        // to its parked strip, or on another desktop
        askButton.isActive = askInSight
        askButton.badgeColor = askInSight ? nil : .systemOrange
        updateAskNotification()
        updateAskBreathing()
    }

    /// Deliver at most one system notification when the open question sits out of sight (another
    /// desktop, behind the Explainer, HUD hidden) or stays unanswered for 30 s.
    private func updateAskNotification() {
        let now = Date()
        let outOfSight = !askPutAway && (!askPanel.isVisible || !askPanel.isOnActiveSpace || askTucked || hudHidden)
        if outOfSight {
            if askOutOfSightSince == nil { askOutOfSightSince = now }
        } else {
            askOutOfSightSince = nil
        }
        let outOfSightFor = askOutOfSightSince.map { now.timeIntervalSince($0) } ?? 0
        let unansweredFor = askArrivedAt.map { now.timeIntervalSince($0) } ?? 0
        guard AskNotificationRule.shouldNotify(
            askID: askID,
            alreadyNotifiedID: askNotifiedID,
            settingOn: settings.isOn("ask.notify"),
            outOfSightFor: outOfSightFor,
            unansweredFor: unansweredFor
        ) else { return }
        askNotifiedID = askID
        let payload = AskNotificationPayload(
            askID: askID,
            title: "\(agentIdentity.label) からの確認",
            question: askLabel.stringValue,
            okLabel: askOK.label,
            noLabel: askNo.label,
            urgency: AskNotificationRule.urgency(waiterAlive: askWaiterAlive()),
            sound: settings.isOn("ask.sound")
        )
        deliverAskNotification(payload)
    }

    /// True while the card of the open question is before the user in full: visible on the active
    /// desktop, not hidden with the HUD, above the explainer, and not collapsed to its parked strip.
    ///
    /// Why it exists: the hand button was lit while the card was out of sight or collapsed to a
    /// strip, the opposite of the book and chat buttons beside it. Read by {@link HUD.updateAsk}
    /// for the button's look and by {@link HUD.showAsk} for what a press does.
    var askInSight: Bool {
        !askID.isEmpty
            && !hudHidden
            && askPanel.isVisible
            && askPanel.isOnActiveSpace
            && !askTucked
            && ParkedPromptRule.isShownInFull(parked: askParked, hoverRevealed: askRevealed, pinnedOpen: askPinnedOpen)
    }

    /// Send the card behind the explainer, the way a click on a window puts it over its neighbours.
    ///
    /// Why it exists: the card stays above every window so that a question is never lost, which also
    /// kept it over the page the user was reading; the page had no room beside it for the card to
    /// step aside to. Called by the explainer's panel on every click in it; {@link HUD.raiseAsk}
    /// undoes it.
    func tuckAsk() {
        guard !askID.isEmpty, askPanel.isVisible, !askTucked, explainer.panel.isVisible,
              askPanel.frame.intersects(explainer.panel.frame) else { return }
        askTucked = true
        // Same level as the explainer, then right under it: above the app the explainer lies over
        askPanel.level = explainer.panel.level
        askPanel.order(.below, relativeTo: explainer.panel.windowNumber)
    }

    /// Put the card back above every window. Called when the card or its button on the bar is
    /// clicked, when a new question arrives, and when the explainer no longer covers the card.
    func raiseAsk() {
        guard askTucked else { return }
        askTucked = false
        askPanel.level = .statusBar
        if askPanel.isVisible { askPanel.orderFrontRegardless() }
    }

    /// Open a parked Prompt card in full and keep it open until collapsed, dismissed, dragged, or answered.
    func revealParkedAsk() {
        guard !askID.isEmpty else { return }
        askPutAway = false
        askPinnedOpen = true
        askRevealed = true
        askRevealArmed = true
        raiseAsk()
        updateAsk()
    }

    /// Bring the open Prompt card onto the user's current desktop (e.g. when clicking a system notification).
    func revealAskOnActiveSpace() {
        guard !askID.isEmpty else { return }
        if hudHidden { toggleHidden() }
        askPutAway = false
        let stageElsewhere = askStage?.isOnAnotherSpace ?? false
        askSummoned = stageElsewhere
        if askParked {
            askPinnedOpen = true
            askRevealed = true
            askRevealArmed = true
        }
        raiseAsk()
        askPanel.orderFrontOnActiveSpace()
        updateAsk()
    }

    /// The hand button on the bar, a toggle like the book and chat buttons. Not lit (the question
    /// waits out of sight: put away, behind the explainer, collapsed to a parked strip, or with its
    /// page on another desktop), a press opens the card in full on the active desktop. Lit, a press
    /// collapses a parked card back to its strip, returns a summoned card to its page, or puts it away.
    @objc func showAsk() {
        guard !askID.isEmpty else { return }
        let stageElsewhere = askStage?.isOnAnotherSpace ?? false
        let shownInFull = ParkedPromptRule.isShownInFull(parked: askParked, hoverRevealed: askRevealed, pinnedOpen: askPinnedOpen)
        let action = ParkedPromptRule.handButtonAction(
            visibleOnActiveSpace: askPanel.isVisible && askPanel.isOnActiveSpace,
            tucked: askTucked,
            parked: askParked,
            shownInFull: shownInFull,
            summoned: askSummoned,
            stageElsewhere: stageElsewhere
        )
        switch action {
        case let .show(summon, pinOpen):
            askPutAway = false
            askSummoned = summon
            if pinOpen {
                askPinnedOpen = true
                askRevealed = true
                askRevealArmed = true
            }
            raiseAsk()
            askPanel.orderFrontOnActiveSpace()
        case .revealParked:
            askPinnedOpen = true
            askRevealed = true
            askRevealArmed = true
            raiseAsk()
        case .collapseParked:
            askPinnedOpen = false
            askRevealed = false
            askRevealArmed = false
        case .returnToStage:
            askSummoned = false
            askPinnedOpen = false
        case .putAway:
            askPutAway = true
            askPinnedOpen = false
        }
        updateAsk()
    }

    /// Lay the card out for the current question: one row when everything fits in
    /// {@link HUD.askMaxWidth}, else the question (wrapped) above a row of buttons.
    ///
    /// @returns The size the card needs.
    func layoutAsk() -> NSSize {
        // The question starts after the grip mark, and after its symbol when it has one
        let pad: CGFloat = 14, gap: CGFloat = 8, iconX: CGFloat = 34
        let textX: CGFloat = askIcon.isHidden ? iconX : iconX + 24
        let font = askLabel.font ?? NSFont.systemFont(ofSize: 15, weight: .bold)
        let text = askLabel.stringValue as NSString
        let lineHeight = ceil(font.ascender - font.descender + font.leading) + 2
        let lineWidth = ceil(text.size(withAttributes: [.font: font]).width) + 8
        // The answers differ by style, not by size: one height for every button of the card
        let buttonHeight = CapsuleButton.height
        let noWidth = max(askNo.intrinsicContentSize.width, 96)
        let okWidth = max(askOK.intrinsicContentSize.width, 84)
        let extras = askExtras.arrangedSubviews.isEmpty ? NSSize.zero : askExtras.fittingSize
        let buttonsWidth = (extras.width > 0 ? extras.width + gap + 4 : 0) + noWidth + gap + okWidth

        let size: NSSize
        let textFrame: NSRect
        let buttonsY: CGFloat
        let oneRow = textX + lineWidth + 12 + buttonsWidth + pad
        if oneRow <= Self.askMaxWidth {
            size = NSSize(width: max(oneRow, 340), height: 58)
            textFrame = NSRect(x: textX, y: (58 - lineHeight) / 2, width: lineWidth, height: lineHeight)
            buttonsY = (58 - buttonHeight) / 2
        } else {
            // As wide as the text or the button row needs, up to the limit; the text wraps in what is left
            let width = max(min(Self.askMaxWidth, textX + lineWidth + pad), textX + buttonsWidth + pad, 420)
            let textWidth = width - textX - pad
            let wrapped = text.boundingRect(with: NSSize(width: textWidth, height: 400),
                                            options: [.usesLineFragmentOrigin, .usesFontLeading], attributes: [.font: font])
            let textHeight = min(ceil(wrapped.height) + 4, lineHeight * 4)
            size = NSSize(width: width, height: pad + textHeight + 10 + buttonHeight + pad - 2)
            textFrame = NSRect(x: textX, y: size.height - pad - textHeight, width: textWidth, height: textHeight)
            buttonsY = pad - 2
        }
        askGrip.frame = NSRect(origin: .zero, size: size)
        askLabel.frame = textFrame
        askGripMark.sizeToFit()
        askGripMark.frame.origin = NSPoint(x: 10, y: textFrame.maxY - lineHeight + (lineHeight - askGripMark.frame.height) / 2)
        askIcon.frame = NSRect(x: iconX, y: textFrame.maxY - lineHeight, width: 20, height: lineHeight)
        // Buttons from the right: the main answer, the other answer, then the feedback buttons
        var x = size.width - pad - okWidth
        askOK.frame = NSRect(x: x, y: buttonsY, width: okWidth, height: buttonHeight)
        x -= gap + noWidth
        askNo.frame = NSRect(x: x, y: buttonsY, width: noWidth, height: buttonHeight)
        if extras.width > 0 {
            x -= gap + 4 + extras.width
            askExtras.frame = NSRect(x: x, y: buttonsY + (buttonHeight - extras.height) / 2, width: extras.width, height: extras.height)
        } else {
            askExtras.frame = .zero
        }
        return size
    }

    /// Where the card goes: at the place the user dragged it to, else by the status bar (above it, or
    /// below when there is no room).
    ///
    /// The user may park it mostly off-screen, out of the way: a strip stays visible, and the card
    /// slides back in while the pointer is on it. A card by the bar (never dragged) steps aside when
    /// it would cover the explainer; a card the user dropped stays where they put it, over the
    /// explainer too (a click in the page sends it behind: {@link HUD.tuckAsk}).
    func askFrame() -> NSRect {
        let bar = panel.frame
        let w = ceil(askSize.width), h = ceil(askSize.height)
        var origin = NSPoint(x: bar.midX - w / 2, y: bar.maxY + 8)
        guard let display = panel.screen ?? NSScreen.main else { return NSRect(x: origin.x.rounded(), y: origin.y.rounded(), width: w, height: h) }
        // The card keeps to the usable frame: in Default Layout it hangs under the Status bar, not over it
        let screen = display.frame, visible = usableFrame(of: display)
        if origin.y + h > visible.maxY { origin.y = bar.minY - h - 8 }
        // True when the place is the user's own: they dragged the card there
        var userPlaced = false
        if let saved = try? String(contentsOfFile: askPositionPath, encoding: .utf8) {
            let parts = saved.split(separator: ",").compactMap { Double($0.trimmingCharacters(in: .whitespacesAndNewlines)) }
            if parts.count == 2 {
                origin = NSPoint(x: parts[0], y: parts[1])
                userPlaced = true
            }
        }
        // However far it was pushed out, this much of the card stays on screen to bring it back
        let strip: CGFloat = 44
        var frame: NSRect
        let parked: Bool
        let inside: NSRect
        if userPlaced {
            let grewFromUnparked = askUnparkedOrigin.map { abs($0.x - origin.x) <= 1 && abs($0.y - origin.y) <= 1 } ?? false
            let placement = LayoutRule.askPlacement(origin: origin, size: CGSize(width: w, height: h),
                                                    screen: screen, visible: visible,
                                                    strip: Double(strip), grewFromUnparked: grewFromUnparked)
            frame = placement.resting
            parked = placement.parked
            inside = placement.revealed
            if !parked {
                askUnparkedOrigin = origin
            } else if !grewFromUnparked {
                // Only drop unparked memory when this saved origin wasn't already established as unparked
                // (so an unparked card that grew wider off-edge stays stable across ticks until moved/reset)
                askUnparkedOrigin = nil
            }
        } else {
            frame = NSRect(x: min(max(screen.minX - w + strip, origin.x), screen.maxX - strip),
                           y: min(max(screen.minY - h + strip, origin.y), screen.maxY - strip), width: w, height: h)
            parked = !screen.contains(frame)
            inside = NSRect(x: min(max(visible.minX, frame.minX), visible.maxX - w),
                            y: min(max(visible.minY, frame.minY), visible.maxY - h), width: w, height: h)
            askUnparkedOrigin = nil
        }
        askParked = parked
        if parked {
            // Parked: show the whole card while pinned open (strip click / hand button) or while the
            // pointer hovers its strip or expanded card (including the bridge from strip down under the bar)
            let mouse = NSEvent.mouseLocation
            let stripRect = frame.intersection(screen)
            let onStrip = !stripRect.isNull && stripRect.insetBy(dx: -4, dy: -4).contains(mouse)
            // Keep revealed across the bridge from the parked strip down to the revealed card (e.g. under the bar)
            let hoverArea = (stripRect.isNull ? inside : inside.union(stripRect)).insetBy(dx: -14, dy: -14)
            let onCard = hoverArea.contains(mouse)
            let next = ParkedPromptRule.nextHoverState(
                parked: true,
                pinnedOpen: askPinnedOpen,
                hoverRevealed: askRevealed,
                revealArmed: askRevealArmed,
                onStrip: onStrip,
                onExpandedCard: onCard
            )
            askRevealed = next.hoverRevealed
            askRevealArmed = next.revealArmed
            if ParkedPromptRule.isShownInFull(parked: true, hoverRevealed: askRevealed, pinnedOpen: askPinnedOpen) {
                frame = inside
            }
        } else {
            askRevealed = false
            askPinnedOpen = false
            // The user reads in the explainer: step aside to the nearest side that has room. Only a
            // card that follows the bar does: moving one the user just dropped would undo their drag
            let reading = explainer.panel.frame
            if !userPlaced, explainer.panel.isVisible, frame.intersects(reading) {
                if reading.minX - w - 8 >= visible.minX { frame.origin.x = reading.minX - w - 8 }
                else if reading.maxX + 8 + w <= visible.maxX { frame.origin.x = reading.maxX + 8 }
                else if reading.minY - h - 8 >= visible.minY { frame.origin.y = reading.minY - h - 8 }
                else if reading.maxY + 8 + h <= visible.maxY { frame.origin.y = reading.maxY + 8 }
            }
        }
        // A strip must not answer by accident: the buttons work only when the whole card is shown
        let usable = ParkedPromptRule.isShownInFull(parked: parked, hoverRevealed: askRevealed, pinnedOpen: askPinnedOpen)
        for button in [askOK, askNo] + askExtras.arrangedSubviews.compactMap({ $0 as? NSButton }) where button.isEnabled != usable {
            // A feedback button that was just pressed stays disabled until its own timer re-enables it
            if usable, button.title.hasPrefix("✓ ") { continue }
            button.isEnabled = usable
        }
        // Whole points: a frame the window server would round could be mistaken for a drag
        return NSRect(x: frame.origin.x.rounded(), y: frame.origin.y.rounded(), width: w, height: h)
    }

    /// Settings → prompt → reset: follow the status bar again.
    func resetAskPosition() {
        try? FileManager.default.removeItem(atPath: askPositionPath)
        askPlacedOrigin = nil
        askUnparkedOrigin = nil
    }

    /// Replace the feedback buttons with those of the current question (`"buttons"` of ask.json).
    func rebuildAskExtras(_ labels: [String]) {
        for view in askExtras.arrangedSubviews {
            askExtras.removeArrangedSubview(view)
            view.removeFromSuperview()
        }
        askExtraLabels = labels
        for (index, label) in labels.enumerated() {
            let button = CapsuleButton(style: .secondary)
            button.target = self
            button.action = #selector(askExtraTapped(_:))
            button.label = "✓ " + label
            button.tag = index
            button.toolTip = "押すとエージェントに伝わります（確認は開いたままです）"
            // Sized for the pressed title ("✓ …"), so pressing it does not shift its neighbours
            button.widthAnchor.constraint(equalToConstant: button.intrinsicContentSize.width).isActive = true
            button.heightAnchor.constraint(equalToConstant: CapsuleButton.height).isActive = true
            button.label = label
            askExtras.addArrangedSubview(button)
        }
    }

    /// A feedback button: tells the agent what the user is doing without answering the question.
    ///
    /// Why it exists: the user watches the app, not the agent's terminal, and a wait gives the agent no
    /// sign of whether they are reading, stuck or away. The label goes to the session as a message (the
    /// path the mirror's message box uses); the question stays open for its real answer.
    @objc func askExtraTapped(_ sender: NSButton) {
        guard !askID.isEmpty, askExtraLabels.indices.contains(sender.tag) else { return }
        let label = askExtraLabels[sender.tag]
        // Capture send time before publishing so an immediate ack is not rejected as stale
        let sentAt = Date()
        appendLine(inboxPath, ["text": "[HUD] フィードバック「\(label)」（確認「\(askQuestion)」は開いたままです）"])
        appendJournal("💬 フィードバック「\(label)」")
        notePending(label, route: .message, at: sentAt)
        feedbackPressed(sender)
        // Show that it was sent, then let it be pressed again later ("still reading")
        (sender as? CapsuleButton)?.label = "✓ " + label
        sender.isEnabled = false
        DispatchQueue.main.asyncAfter(deadline: .now() + 4) { [weak self, weak sender] in
            guard let self, let sender, self.askExtraLabels.indices.contains(sender.tag),
                  self.askExtraLabels[sender.tag] == label else { return }
            (sender as? CapsuleButton)?.label = label
            sender.isEnabled = true
        }
    }

    func answerAsk(_ answer: String) {
        guard !askID.isEmpty else { return }
        // While the card and what it was about are still on screen
        if answer == "ok" { celebrateClear() }
        askOK.isBreathing = false
        let waiterAlive = askWaiterAlive()
        // One click gets strictly one delivery route: ask-answer when a shell waiter is polling,
        // or inbox.jsonl as a chat message when no waiter exists (never both).
        if waiterAlive {
            try? "\(askID) \(answer)".write(toFile: askAnswerPath, atomically: true, encoding: .utf8)
        }
        // Until the agent reacts, the bar shows that the press is on its way and when it arrived
        notePending(answer == "ok" ? askOK.attributedTitle.string : askNo.title, route: waiterAlive ? .answer : .message)
        // Nobody is waiting (the agent's bounded wait ended and its turn is over): deliver the answer
        // as a message, the same way the mirror's message box does, so the click is never lost.
        // Leave bridge/stop intact so the Bridge clears it only after accepting the message.
        if !waiterAlive {
            let label = answer == "ok" ? askOK.attributedTitle.string : askNo.title
            let question = askQuestion
            appendLine(inboxPath, ["text": "[HUD] \(question) → 「\(label)」を押しました"])
            appendJournal("  → 「\(label)」（待ち受けが無かったので、メッセージで届けた）")
        }
        try? FileManager.default.removeItem(atPath: askPath)
        askNotifier.cancel(askID: askID)
        askPanel.orderOut(nil)
        askID = ""
        askParked = false
        askPinnedOpen = false
        askRevealed = false
        askArrivedAt = nil
        askOutOfSightSince = nil
        askNotifiedID = nil
        raiseAsk()
        setAskButton(shown: false)
    }

    /// True while a `dw ask` / `dw wait-user` process is polling for the answer (its pid is in ask-waiter).
    func askWaiterAlive() -> Bool {
        let text = ((try? String(contentsOfFile: askWaiterPath, encoding: .utf8)) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard let pid = pid_t(text), pid > 0 else { return false }
        return kill(pid, 0) == 0
    }

    @objc func askOKTapped() { answerAsk("ok") }
    @objc func askNoTapped() { answerAsk("no") }
}
