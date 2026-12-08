// Status bar of the HUD: building, placing and resizing it, click-through, colours and the change
// effect; the trailing slot with the acting label, the preparing label, the stop button and the state
// badge, and who has the Mac (applyActivity). Methods of the HUD class; its stored views and the timers that call these
// are in HUD.swift.
import AppKit
import QuartzCore

/// Right edge of the bar: drag it to change the bar's width.
/// It draws nothing; the pointer turns into the right-edge resize cursor over it.
final class ResizeHandle: HoverCursorView {
    private let resizeCursor = frameResizeCursor(for: [.right])
    override var hoverCursor: NSCursor { resizeCursor }
    var onResize: ((CGFloat) -> Void)?
    private var startX: CGFloat = 0
    private var startWidth: CGFloat = 0
    override func mouseDown(with event: NSEvent) {
        startX = NSEvent.mouseLocation.x
        startWidth = window?.frame.width ?? 0
    }
    override func mouseDragged(with event: NSEvent) {
        resizeCursor.set()
        onResize?(startWidth + NSEvent.mouseLocation.x - startX)
    }
}

/// The status line of the bar: text that fills the bar's height line by line and leaves a hole empty.
///
/// Why it exists: on a MacBook the bar can be dragged up beside the display notch, and text drawn
/// under the camera housing cannot be read; and a taller bar should show more of a long status than
/// one truncated line. Each row is filled span by span (beside the hole there are two), and the
/// last span ends in an ellipsis when text is left over.
/// Built by {@link HUD.buildStatusBar}; {@link HUD.refresh} keeps `hole` in step with where the bar is.
final class StatusLabel: NSView {
    var stringValue = "" {
        didSet {
            guard oldValue != stringValue else { return }
            needsDisplay = true
            // The text is drawn by hand, so assistive tools are told when it changes
            NSAccessibility.post(element: self, notification: .valueChanged)
        }
    }
    var font = NSFont.systemFont(ofSize: 17, weight: .bold) { didSet { needsDisplay = true } }
    /// Part of the view that must stay empty, in this view's coordinates (nil = none).
    var hole: NSRect? { didSet { if oldValue != hole { needsDisplay = true } } }

    override var isFlipped: Bool { true }

    override func draw(_ dirtyRect: NSRect) {
        // One paragraph: a status that carries a command on further lines flows on like prose
        let flat = stringValue.replacingOccurrences(of: "\n", with: "  ")
        guard !flat.isEmpty else { return }
        // The material under the bar carries the contrast; the shadow only lifts the glyph edges
        let shadow = NSShadow()
        shadow.shadowColor = NSColor.black.withAlphaComponent(0.5)
        shadow.shadowBlurRadius = 2
        let style = NSMutableParagraphStyle()
        style.lineBreakMode = .byTruncatingTail
        let text = NSAttributedString(string: flat, attributes: [
            .font: font, .foregroundColor: NSColor.labelColor, .shadow: shadow, .paragraphStyle: style,
        ])
        let lineHeight = ceil(font.ascender - font.descender + font.leading) + 2
        let maxRows = max(1, Int((bounds.height - 4) / lineHeight))
        let typesetter = CTTypesetterCreateWithAttributedString(text)

        /// One piece of the text and where it goes.
        struct Piece { let range: NSRange; let rect: NSRect }
        // Lay the text out in `rows` rows, centred vertically; nil when it needs more rows than that
        func layout(rows: Int, mustFit: Bool) -> [Piece]? {
            let top = (bounds.height - CGFloat(rows) * lineHeight) / 2
            var pieces: [Piece] = []
            var start = 0
            for row in 0..<rows {
                let y = top + CGFloat(row) * lineHeight
                // Where this row may hold text: all of it, or the parts beside the hole
                var spans: [(from: CGFloat, to: CGFloat)] = [(0, bounds.width)]
                if let hole, hole.minY < y + lineHeight, hole.maxY > y, hole.minX < bounds.width, hole.maxX > 0 {
                    let candidates: [(from: CGFloat, to: CGFloat)] = [(0, max(0, hole.minX)), (min(bounds.width, hole.maxX), bounds.width)]
                    spans = candidates.filter { $0.to - $0.from > 24 }
                    // If the notch leaves both sides <= 24 pt on this row, keep the wider side (> 8 pt)
                    // instead of dropping the status line completely
                    if spans.isEmpty, let best = candidates.max(by: { ($0.to - $0.from) < ($1.to - $1.from) }), best.to - best.from > 8 {
                        spans = [best]
                    }
                }
                for (index, span) in spans.enumerated() where start < text.length {
                    let isLast = row == rows - 1 && index == spans.count - 1
                    let width = span.to - span.from
                    let fits = min(max(CTTypesetterSuggestLineBreak(typesetter, start, Double(width)), 0), text.length - start)
                    // The last span takes all that is left and ends in an ellipsis when it does not fit
                    let count = isLast ? text.length - start : fits
                    guard count > 0 else { continue }
                    if isLast, mustFit, fits < count { return nil }
                    pieces.append(Piece(range: NSRange(location: start, length: count),
                                        rect: NSRect(x: span.from, y: y, width: width + (isLast ? 0 : 6), height: lineHeight)))
                    start += count
                }
            }
            return pieces
        }
        // As few rows as hold the whole text, so a short status sits in the middle of a tall bar
        var pieces: [Piece] = []
        for rows in 1...maxRows {
            if let fitted = layout(rows: rows, mustFit: rows < maxRows) { pieces = fitted; break }
        }
        for piece in pieces {
            text.attributedSubstring(from: piece.range)
                .draw(with: piece.rect, options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine])
        }
    }

    // A custom view is invisible to VoiceOver unless it says what it is: the bar's main content
    override func isAccessibilityElement() -> Bool { true }
    override func accessibilityRole() -> NSAccessibility.Role? { .staticText }
    override func accessibilityLabel() -> String? { "ステータス" }
    override func accessibilityValue() -> Any? { stringValue }
}

extension HUD {
    // MARK: status bar

    /// The display notch of one screen, in screen points; nil on a display without one.
    private static func notchRect(on screen: NSScreen) -> NSRect? {
        guard screen.safeAreaInsets.top > 0,
              let left = screen.auxiliaryTopLeftArea, let right = screen.auxiliaryTopRightArea else { return nil }
        let notch = NSRect(x: left.maxX, y: screen.frame.maxY - screen.safeAreaInsets.top,
                           width: right.minX - left.maxX, height: screen.safeAreaInsets.top)
        return notch.width > 0 ? notch : nil
    }

    /// Display notches of every screen the bar currently touches, in screen points.
    ///
    /// Why it exists: a bar spanning two displays can have its plate or controls under the second
    /// display's notch even when `panel.screen` has none. Read by {@link HUD.notchHole},
    /// {@link HUD.layoutBarForHeight}, {@link HUD.updateActingLabelVisibility} and
    /// {@link HUD.updatePreparingLabelVisibility}.
    func notchRects() -> [NSRect] {
        let frame = panel.frame
        let screens = frame.isEmpty ? (panel.screen.map { [$0] } ?? []) : NSScreen.screens.filter { $0.frame.intersects(frame) }
        return screens.compactMap { Self.notchRect(on: $0) }
    }

    /// The display notch of the bar's screen, in screen points; nil on a display without one.
    ///
    /// Kept for callers (such as W17 in hud-tests/acting) asking for the bar's primary screen notch.
    func notchRect() -> NSRect? {
        panel.screen.flatMap { Self.notchRect(on: $0) } ?? notchRects().first
    }

    /// Part of the status text that a display notch would hide (in the label's coordinates, origin
    /// at its top left), when the bar sits beside a notch; nil on displays without one or with the bar elsewhere.
    func notchHole() -> NSRect? {
        let text = screenRect(of: label)
        guard let notch = notchRects().first(where: { text.intersects($0) }) else { return nil }
        let margin = CGFloat(ActingRule.notchMargin)
        return NSRect(x: notch.minX - margin - text.minX, y: text.maxY - notch.maxY, width: notch.width + margin * 2, height: notch.height)
    }

    func buildStatusBar() {
        // Not .screenSaver: windows at screen-saver level make macOS refuse Space switching (3-finger swipe)
        panel.level = .statusBar
        panel.collectionBehavior = hudCollectionBehavior
        panel.appearance = hudDarkAppearance
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.becomesKeyOnlyIfNeeded = true
        panel.ignoresMouseEvents = true
        panel.delegate = self

        // The box is the bar's tint over the material: its colour darkens what the material blurred
        box.wantsLayer = true
        box.layer?.masksToBounds = true
        applyBarColor()

        label.font = NSFont.systemFont(ofSize: 17, weight: .bold)
        label.wantsLayer = true
        label.layerContentsRedrawPolicy = .onSetNeedsDisplay

        resizeHandle.onResize = { [weak self] w in self?.resizeBar(to: w) }
        // Top and bottom edges: drag either to change the bar's height
        for handle in [barTopHandle, barBottomHandle] {
            handle.onResize = { [weak self] frame in self?.resizeBarHeight(to: frame) }
            handle.toolTip = "ドラッグでバーの高さを変更"
            // A press on a button's face reaches the button, though the handle lies over the button's edge
            handle.yieldsTo = { [unowned self] in self.shownBarButtons }
        }
        gripLabel.font = NSFont.systemFont(ofSize: 22, weight: .bold)
        gripLabel.textColor = NSColor.white.withAlphaComponent(0.8)
        gripLabel.translatesAutoresizingMaskIntoConstraints = false
        grip.addSubview(gripLabel)
        grip.toolTip = "ドラッグでバーを移動"
        grip.onDragEnd = { [weak self] in self?.handleBarMoved() }
        resizeHandle.toolTip = "ドラッグでバーの幅を変更"
        // A hairline keeps the stop button visually apart from the everyday controls
        divider.wantsLayer = true
        divider.layer?.backgroundColor = NSColor.white.withAlphaComponent(0.35).cgColor

        // Each toggle wears the colour of the surface it stands for and is lit while that surface is
        // before the user; the hand, orange like its card, also gets an orange plate
        explainButton.activeSymbol = "book.fill"
        explainButton.activeTint = explainDarkAccent
        mirrorButton.activeSymbol = "bubble.left.and.text.bubble.right.fill"
        mirrorButton.activeTint = accent
        askButton.activeSymbol = "hand.raised.fill"
        askButton.activeTint = .systemOrange
        askButton.activeFill = NSColor.systemOrange.withAlphaComponent(0.35)
        askButton.isHidden = true
        // Each button is as high as the bar's rule makes it (barControlHeight), its symbol's alignment
        // insets left out: on a bar as thin as the menu bar they made a button's fill reach past the
        // bar's edges, and each symbol a button of another height
        for button in [askButton, explainButton, mirrorButton, settingsButton] { button.hasExactFrame = true }
        statusIcon.imageScaling = .scaleNone
        // The two labels read the HUD's clock and follow its settings; the acting label shows only while
        // the agent has the Mac, the preparing label only between two stretches of a walkthrough
        for plate in [actingLabel, preparingLabel] {
            plate.now = { [unowned self] in self.actingClock() }
            plate.isHidden = true
        }
        compactActingMark.isHidden = true
        applyActingLabelLook()
        for v in [grip, statusIcon, label, askButton, explainButton, mirrorButton, settingsButton, divider, actingLabel, preparingLabel, compactActingMark, stopButton, stateBadge, resizeHandle] as [NSView] {
            v.translatesAutoresizingMaskIntoConstraints = false
            box.addSubview(v)
        }
        // The trailing slot keeps one width in every state, so the divider and the buttons left of it
        // never move when the state changes ({@link TrailingSlot}; layoutBarForHeight sets the width):
        //
        //             |<------------------ slot: 241 ------------------>|
        // acting:    … [settings] | [ Claude using Mac... ] 8 [■ 停止   ]
        // preparing: … [settings] | [ Claude preparing... ]       99 empty
        // stopped:   … [settings] |          153 empty        [↩ 解除   ]
        // otherwise: … [settings] |     109 empty     [⏸ 待機中         ]
        //                         ^ the divider does not move
        box.addLayoutGuide(trailingSlot)
        let slot = trailingSlot.widthAnchor.constraint(equalToConstant: StateBadge.width)
        slotWidth = slot
        let trailingGap = trailingSlot.trailingAnchor.constraint(equalTo: resizeHandle.leadingAnchor, constant: -6)
        slotTrailingGap = trailingGap
        let controlsGap = settingsButton.trailingAnchor.constraint(equalTo: divider.leadingAnchor, constant: -12)
        controlsDividerGap = controlsGap
        // No width and no gap while it is hidden: the status line keeps that room
        let askSlot = askButton.widthAnchor.constraint(equalToConstant: 0)
        let askGap = askButton.trailingAnchor.constraint(equalTo: explainButton.leadingAnchor, constant: 0)
        askButtonWidth = askSlot
        askButtonGap = askGap
        // The leading symbol takes room only while a line has one
        let iconSlot = statusIcon.widthAnchor.constraint(equalToConstant: 0)
        let iconGap = label.leadingAnchor.constraint(equalTo: statusIcon.trailingAnchor, constant: 0)
        statusIconWidth = iconSlot
        statusIconGap = iconGap
        NSLayoutConstraint.activate([
            grip.leadingAnchor.constraint(equalTo: box.leadingAnchor),
            grip.topAnchor.constraint(equalTo: box.topAnchor),
            grip.bottomAnchor.constraint(equalTo: box.bottomAnchor),
            grip.widthAnchor.constraint(equalToConstant: 34),
            gripLabel.centerXAnchor.constraint(equalTo: grip.centerXAnchor),
            gripLabel.centerYAnchor.constraint(equalTo: grip.centerYAnchor),
            statusIcon.leadingAnchor.constraint(equalTo: grip.trailingAnchor, constant: 4),
            statusIcon.centerYAnchor.constraint(equalTo: box.centerYAnchor),
            iconSlot,
            iconGap,
            label.trailingAnchor.constraint(equalTo: askButton.leadingAnchor, constant: -12),
            askSlot,
            askGap,
            askButton.centerYAnchor.constraint(equalTo: box.centerYAnchor),
            askButton.heightAnchor.constraint(equalToConstant: 36),
            label.topAnchor.constraint(equalTo: box.topAnchor),
            label.bottomAnchor.constraint(equalTo: box.bottomAnchor),
            explainButton.trailingAnchor.constraint(equalTo: mirrorButton.leadingAnchor, constant: -6),
            explainButton.centerYAnchor.constraint(equalTo: box.centerYAnchor),
            explainButton.widthAnchor.constraint(equalToConstant: 38),
            explainButton.heightAnchor.constraint(equalToConstant: 36),
            mirrorButton.trailingAnchor.constraint(equalTo: settingsButton.leadingAnchor, constant: -6),
            mirrorButton.centerYAnchor.constraint(equalTo: box.centerYAnchor),
            mirrorButton.widthAnchor.constraint(equalToConstant: 38),
            mirrorButton.heightAnchor.constraint(equalToConstant: 36),
            controlsGap,
            settingsButton.centerYAnchor.constraint(equalTo: box.centerYAnchor),
            settingsButton.widthAnchor.constraint(equalToConstant: 38),
            settingsButton.heightAnchor.constraint(equalToConstant: 36),
            divider.trailingAnchor.constraint(equalTo: trailingSlot.leadingAnchor, constant: -12),
            divider.centerYAnchor.constraint(equalTo: box.centerYAnchor),
            divider.widthAnchor.constraint(equalToConstant: 1),
            divider.heightAnchor.constraint(equalToConstant: 26),
            trailingGap,
            slot,
            stopButton.trailingAnchor.constraint(equalTo: trailingSlot.trailingAnchor),
            stopButton.centerYAnchor.constraint(equalTo: box.centerYAnchor),
            stopButton.widthAnchor.constraint(equalToConstant: CGFloat(TrailingSlot.stopWidth)),
            stopButton.heightAnchor.constraint(equalToConstant: 36),
            // The badge takes the stop button's place at the slot's trailing end
            stateBadge.trailingAnchor.constraint(equalTo: trailingSlot.trailingAnchor),
            stateBadge.centerYAnchor.constraint(equalTo: box.centerYAnchor),
            stateBadge.widthAnchor.constraint(equalToConstant: StateBadge.width),
            stateBadge.heightAnchor.constraint(equalToConstant: 36),
            // The plate is as high as the stop button and ends a gap before it. It is pinned to the
            // stop button alone: hidden on a bar too narrow for it, it never constrains the slot
            actingLabel.trailingAnchor.constraint(equalTo: stopButton.leadingAnchor, constant: -CGFloat(TrailingSlot.gap)),
            actingLabel.centerYAnchor.constraint(equalTo: box.centerYAnchor),
            actingLabel.widthAnchor.constraint(equalToConstant: actingLabel.plateWidth),
            actingLabel.heightAnchor.constraint(equalTo: stopButton.heightAnchor),
            // Compact ownership pill shown in the 132 pt slot's spare space when the full plate is hidden
            compactActingMark.trailingAnchor.constraint(equalTo: stopButton.leadingAnchor, constant: -CGFloat(TrailingSlot.gap)),
            compactActingMark.centerYAnchor.constraint(equalTo: box.centerYAnchor),
            compactActingMark.widthAnchor.constraint(equalToConstant: CompactOwnershipMark.width),
            compactActingMark.heightAnchor.constraint(equalTo: stopButton.heightAnchor),
            // The preparing plate starts where the acting plate starts on a bar with room for both
            // (the slot is then the acting plate, the gap and the stop button): "Claude" stays in place
            // from acting to preparing, and only the words after it and the stop button change
            preparingLabel.leadingAnchor.constraint(equalTo: trailingSlot.leadingAnchor),
            preparingLabel.centerYAnchor.constraint(equalTo: box.centerYAnchor),
            preparingLabel.widthAnchor.constraint(equalToConstant: preparingLabel.plateWidth),
            preparingLabel.heightAnchor.constraint(equalTo: stopButton.heightAnchor),
            resizeHandle.trailingAnchor.constraint(equalTo: box.trailingAnchor),
            resizeHandle.topAnchor.constraint(equalTo: box.topAnchor),
            resizeHandle.bottomAnchor.constraint(equalTo: box.bottomAnchor),
            resizeHandle.widthAnchor.constraint(equalToConstant: 12),
        ])
        // The controls shrink with a thin bar: their heights are set by layoutBarForHeight()
        barControlHeights = [askButton, explainButton, mirrorButton, settingsButton, stopButton, stateBadge, divider].map { view in
            box.constraints.first { $0.firstItem === view && $0.firstAttribute == .height }
                ?? view.constraints.first { $0.firstAttribute == .height }!
        }
        // Edge handles go on last, above everything, as thin strips along the top and the bottom
        for (handle, edge) in [(barTopHandle, box.topAnchor), (barBottomHandle, box.bottomAnchor)] {
            handle.translatesAutoresizingMaskIntoConstraints = false
            box.addSubview(handle)
            NSLayoutConstraint.activate([
                handle.leadingAnchor.constraint(equalTo: box.leadingAnchor, constant: 14),
                handle.trailingAnchor.constraint(equalTo: box.trailingAnchor, constant: -14),
                handle.heightAnchor.constraint(equalToConstant: 5),
                handle === barTopHandle ? handle.topAnchor.constraint(equalTo: edge) : handle.bottomAnchor.constraint(equalTo: edge),
            ])
        }
        // The backdrop lies under the box (standard NSVisualEffectView, or optional Liquid Glass on macOS 26+)
        panel.contentView = barContent
        applyBarMaterial()
        placeStatusBar()
        panel.orderFrontRegardless()
    }

    /// Capsule corner radius matching the bar's current height (or 14 pt before layout).
    var barCornerRadius: CGFloat {
        CGFloat(LiquidGlassRule.barCornerRadius(height: Double(panel.frame.height)))
    }

    /// Switch the bar's backdrop between standard `NSVisualEffectView` and optional Liquid Glass
    /// (`NSGlassEffectView` on macOS 26+). Falls back to standard material under Reduce transparency
    /// or on earlier macOS versions ({@link LiquidGlassRule.usesGlass}).
    func applyBarMaterial() {
        let wantGlass = LiquidGlassRule.usesGlass(
            settingOn: settings.isOn("bar.liquidGlass"),
            macOS26OrLater: isLiquidGlassRuntimeAvailable,
            reduceTransparency: DisplayOptions.reduceTransparency
        )
        let radius = barCornerRadius
        let tint = barGlassTintColor(stopped: isStopOn())

        if wantGlass == barUsesGlass, !barContent.subviews.isEmpty {
            if let glass = barGlass, barUsesGlass {
                updateBarGlassView(glass, cornerRadius: radius, tintColor: tint)
            }
            applyBarColor()
            return
        }

        // Detach existing backdrop cleanly before remounting `box`
        if let oldGlass = barGlass {
            if oldGlass.responds(to: Selector(("setContentView:"))) {
                oldGlass.setValue(nil, forKey: "contentView")
            }
            oldGlass.removeFromSuperview()
            barGlass = nil
        }
        barMaterial.removeFromSuperview()
        box.removeFromSuperview()

        box.translatesAutoresizingMaskIntoConstraints = true
        box.autoresizingMask = [.width, .height]
        box.frame = barContent.bounds

        if wantGlass, let glass = makeBarGlassView(cornerRadius: radius, tintColor: tint, contentView: box) {
            glass.frame = barContent.bounds
            barContent.addSubview(glass)
            barGlass = glass
            barUsesGlass = true
        } else {
            for layer in [barMaterial, box] as [NSView] {
                layer.frame = barContent.bounds
                layer.autoresizingMask = [.width, .height]
                barContent.addSubview(layer)
            }
            barUsesGlass = false
        }
        applyBarColor()
    }

    /// Tint colour applied to `NSGlassEffectView` for running vs stopped states.
    func barGlassTintColor(stopped: Bool) -> NSColor {
        NSColor(rgba: LiquidGlassRule.tintRGBA(stopped: stopped))
    }

    /// Fit the bar's contents to its height: control heights, corner radii, text sizes.
    /// Called whenever the bar's frame is set.
    func layoutBarForHeight() {
        let h = panel.frame.height
        // One height for every control, the stop button, the state badge and the acting label (which
        // takes the stop button's height) included: 20 points or more on any bar the handles allow,
        // never more than 2 under the bar's height ({@link barControlHeight})
        let controlHeight = CGFloat(barControlHeight(Double(h)))
        for (index, constraint) in barControlHeights.enumerated() {
            // The divider (last) is a hairline 10 points shorter than the buttons
            constraint.constant = index == barControlHeights.count - 1 ? min(26, max(8, h - 18)) : controlHeight
        }
        // A capsule while the bar is one line high, like the system's own bars; the controls in it
        // are capsules too, so their corners follow the bar's
        let radius = barCornerRadius
        box.layer?.cornerRadius = radius
        barMaterial.maskImage = roundedMask(radius: radius)
        if let glass = barGlass, barUsesGlass {
            updateBarGlassView(glass, cornerRadius: radius, tintColor: barGlassTintColor(stopped: isStopOn()))
        }
        for control in [askButton, explainButton, mirrorButton, settingsButton, stopButton, stateBadge] as [NSView] {
            control.layer?.cornerRadius = controlHeight / 2
        }
        // Never under 13 points, the system's size for a line of text on the Mac
        label.font = NSFont.systemFont(ofSize: min(17, max(13, (h - 8) * 0.42 + 2)), weight: .bold)
        gripLabel.font = NSFont.systemFont(ofSize: min(22, max(12, h * 0.42)), weight: .bold)
        statusIcon.symbolConfiguration = .init(pointSize: label.font.pointSize, weight: .semibold)
        // Measure the wider of the two plates so neither acting nor preparing ever overflows the slot,
        // and keep the stop button, icon buttons and status line clear of any display notch
        let plate = Double(max(actingLabel.plateWidth, preparingLabel.plateWidth))
        let notchPlan = TrailingSlot.plan(barFrame: panel.frame, plateWidth: plate,
                                          hasAskButton: !askButton.isHidden, notches: notchRects())
        actingLabelFits = notchPlan.useFullSlot
        slotWidth?.constant = CGFloat(TrailingSlot.width(plateWidth: plate, labelFits: actingLabelFits))
        slotTrailingGap?.constant = -CGFloat(6.0 + notchPlan.slotTrailingInset)
        controlsDividerGap?.constant = -CGFloat(12.0 + notchPlan.controlsExtraGap)
        // At once, not on the next tick: a plate left showing would lie over the buttons of a bar made narrower
        updateActingLabelVisibility()
        updatePreparingLabelVisibility()
    }

    /// The bar's tint over its material: as dark as the user chose (opaque while "Reduce
    /// transparency" is on), or red while stopped. Under Liquid Glass, applies a calibrated dark
    /// dimming scrim so white text stays legible over bright windows or wallpapers.
    func barColor(stopped: Bool) -> NSColor {
        if barUsesGlass {
            let alpha = CGFloat(LiquidGlassRule.dimmingAlpha(
                barOpacity: settings.value("bar.opacity"),
                stopped: stopped,
                increaseContrast: DisplayOptions.increaseContrast
            ))
            return stopped
                ? NSColor(calibratedRed: 0.70, green: 0.08, blue: 0.10, alpha: alpha)
                : NSColor(calibratedRed: 0.03, green: 0.04, blue: 0.08, alpha: alpha)
        }
        let alpha = surfaceAlpha(CGFloat(settings.value("bar.opacity")))
        return stopped
            ? NSColor(calibratedRed: 0.70, green: 0.08, blue: 0.10, alpha: max(0.66, alpha))
            : NSColor(calibratedRed: 0.03, green: 0.04, blue: 0.08, alpha: alpha)
    }

    /// Tint and outline of the bar. The outline carries no colour: on the bar colour is kept for
    /// the stop button. With "Increase contrast" it is a full line.
    func applyBarColor() {
        let contrast = DisplayOptions.increaseContrast
        let stopped = isStopOn()
        box.layer?.backgroundColor = barColor(stopped: stopped).cgColor
        box.layer?.borderWidth = surfaceBorderWidth
        box.layer?.borderColor = NSColor.white.withAlphaComponent(contrast ? 1 : 0.14).cgColor
        divider.layer?.backgroundColor = NSColor.white.withAlphaComponent(contrast ? 1 : 0.35).cgColor
        explainButton.activeTint = explainDarkAccent
        if let glass = barGlass, barUsesGlass {
            updateBarGlassView(glass, cornerRadius: barCornerRadius, tintColor: barGlassTintColor(stopped: stopped))
        }
    }

    /// Show a symbol before the status line, or none (the agent's own narration has none).
    func setStatusIcon(_ symbol: String?, tint: NSColor) {
        statusIcon.image = symbol.flatMap { NSImage(systemSymbolName: $0, accessibilityDescription: nil) }
        statusIcon.contentTintColor = tint
        statusIconWidth?.constant = symbol == nil ? 0 : ceil(label.font.pointSize * 1.45)
        statusIconGap?.constant = symbol == nil ? 0 : 5
    }

    /// Set the bar's frame without triggering `windowDidMove` persistence.
    func setBarFrameSilently(_ frame: NSRect) {
        let previous = suppressBarMoveSave
        suppressBarMoveSave = true
        panel.setFrame(frame, display: true)
        suppressBarMoveSave = previous
    }

    /// Read the bar frame recorded in `hud-layout` when Default Layout last placed the bar, or nil.
    func savedBarLayoutFrame() -> CGRect? {
        guard let text = try? String(contentsOfFile: barLayoutPath, encoding: .utf8) else { return nil }
        let parts = text.split(separator: ",").compactMap { Double($0.trimmingCharacters(in: .whitespacesAndNewlines)) }
        guard parts.count == 4 else { return nil }
        return CGRect(x: parts[0], y: parts[1], width: parts[2], height: parts[3])
    }

    /// Record `hud-layout` when the bar is in Default Layout, or remove it when the bar left it.
    func syncBarLayoutMarker() {
        if isInDefaultLayout {
            let f = panel.frame
            try? "\(f.minX),\(f.minY),\(f.width),\(f.height)".write(toFile: barLayoutPath, atomically: true, encoding: .utf8)
        } else {
            try? FileManager.default.removeItem(atPath: barLayoutPath)
        }
    }

    /// Finish a user move of the Status bar: persist its new place (all three files if it was shown in
    /// Default Layout for an off-screen saved frame), update `hud-layout`, and clear overlapping surfaces
    /// if the user dragged the bar back into Default Layout.
    func handleBarMoved() {
        let wasInLayout = barInDefaultLayout
        let nowInLayout = isInDefaultLayout
        barInDefaultLayout = nowInLayout
        // The first drag of a bar shown in Default Layout for a frame off every screen keeps all three files:
        // hud-position alone would go with the width and height of the display that is gone
        if barShownForSavedFrameOffScreen {
            saveBarFrame()
        } else {
            let o = panel.frame.origin
            try? "\(o.x),\(o.y)".write(toFile: positionPath, atomically: true, encoding: .utf8)
            syncBarLayoutMarker()
        }
        if !wasInLayout && nowInLayout {
            clearSurfaces(of: panel.frame, movingBar: false, animated: false) { _ in }
        }
        writeLayoutFile()
    }

    /// Put the bar where its saved files say (`hud-position`, `hud-width`, `hud-height`, as a drag or
    /// a resize left them): a bar previously saved in Default Layout (`hud-layout`) recomputes Default
    /// Layout for the screen it starts on so a narrower display never clips 停止 past the right edge;
    /// a saved place alone restores as a version before layouts placed it; no saved place starts in
    /// Default Layout ({@link LayoutRule.resolveLaunch}); and a saved frame off every connected screen
    /// shows in Default Layout while leaving its files untouched.
    ///
    /// Called once at launch by {@link HUD.buildStatusBar}, and by {@link HUD.resetBarFrame} after
    /// it removed the files: a bar with no saved frame starts in Default Layout.
    func placeStatusBar() {
        // The screen the bar is on; at launch, before it has a frame, the main screen
        guard !positioned, let fallback = (panel.frame.isEmpty ? nil : panel.screen) ?? NSScreen.main else { return }
        positioned = true
        /// A number a saved file holds, nil when the file is missing or holds none.
        func number(_ path: String) -> Double? {
            (try? String(contentsOfFile: path, encoding: .utf8)).flatMap { Double($0.trimmingCharacters(in: .whitespacesAndNewlines)) }
        }
        let parts = ((try? String(contentsOfFile: positionPath, encoding: .utf8)) ?? "").split(separator: ",")
            .compactMap { Double($0.trimmingCharacters(in: .whitespacesAndNewlines)) }
        let place = parts.count == 2 ? CGPoint(x: parts[0], y: parts[1]) : nil
        let width = number(widthPath)
        let height = number(heightPath)
        // Prefer the connected screen that actually holds the saved bar (e.g. Default Layout on a second display)
        let screen: NSScreen
        if place != nil {
            let tentative = LayoutRule.launchFrame(screen: fallback.frame, layout: defaultBarFrame(on: fallback),
                                                   place: place, width: width, height: height)
            screen = NSScreen.screens.first { LayoutRule.isOnScreen(tentative, screens: [$0.frame]) } ?? fallback
        } else {
            screen = fallback
        }
        let placement = LayoutRule.resolveLaunch(screen: screen.frame, layout: defaultBarFrame(on: screen),
                                                 screens: NSScreen.screens.map(\.frame),
                                                 place: place, width: width, height: height,
                                                 recordedLayoutFrame: savedBarLayoutFrame())
        switch placement {
        case .saved(let frame):
            setBarFrameSilently(frame)
            barInDefaultLayout = isInDefaultLayout
        case .inLayout(let frame):
            setBarFrameSilently(frame)
            barInDefaultLayout = isInDefaultLayout
            // Keep all three files (and `hud-layout` when in Default Layout) unless copies are still owed
            if !framesOwed { saveBarFrame() }
        case .offScreenFallback(let frame):
            // Not the user's move: keep the saved files untouched for when that display is back
            setBarFrameSilently(frame)
            barShownForSavedFrameOffScreen = true
            barInDefaultLayout = true
        }
        layoutBarForHeight()
    }

    /// Keep the bar's frame in its three files: `hud-position`, `hud-width` and `hud-height`, plus
    /// `hud-layout` while in Default Layout so a later launch on a differently sized display recomputes
    /// Default Layout cleanly.
    ///
    /// @returns True when every required file write succeeded.
    @discardableResult
    func saveBarFrame() -> Bool {
        let frame = panel.frame
        do {
            try "\(frame.origin.x),\(frame.origin.y)".write(toFile: positionPath, atomically: true, encoding: .utf8)
            try "\(frame.width)".write(toFile: widthPath, atomically: true, encoding: .utf8)
            try "\(frame.height)".write(toFile: heightPath, atomically: true, encoding: .utf8)
            if isInDefaultLayout {
                try "\(frame.minX),\(frame.minY),\(frame.width),\(frame.height)".write(toFile: barLayoutPath, atomically: true, encoding: .utf8)
            } else {
                try? FileManager.default.removeItem(atPath: barLayoutPath)
            }
            barShownForSavedFrameOffScreen = false
            return true
        } catch {
            return false
        }
    }

    /// Change the bar's height from its top or bottom edge (the opposite edge stays put) and remember it.
    func resizeBarHeight(to proposed: NSRect) {
        let wasInLayout = barInDefaultLayout
        var frame = panel.frame
        let height = min(max(22, proposed.height), 400)
        // Dragging the bottom edge moves the origin; dragging the top edge leaves it
        if proposed.minY != frame.minY { frame.origin.y = frame.maxY - height }
        frame.size.height = height
        setBarFrameSilently(frame)
        layoutBarForHeight()
        let nowInLayout = isInDefaultLayout
        barInDefaultLayout = nowInLayout
        // A bar shown in Default Layout for a frame off every screen keeps its whole frame: a height alone would go
        // with the width of the display that is gone
        if barShownForSavedFrameOffScreen {
            saveBarFrame()
        } else {
            try? "\(height)".write(toFile: heightPath, atomically: true, encoding: .utf8)
            try? "\(frame.origin.x),\(frame.origin.y)".write(toFile: positionPath, atomically: true, encoding: .utf8)
            syncBarLayoutMarker()
        }
        if !wasInLayout && nowInLayout {
            clearSurfaces(of: panel.frame, movingBar: false, animated: false) { _ in }
        }
    }

    /// Change the bar's width from the right-edge handle and remember it.
    func resizeBar(to width: CGFloat) {
        guard let screen = panel.screen ?? NSScreen.main else { return }
        let wasInLayout = barInDefaultLayout
        var frame = panel.frame
        frame.size.width = min(max(480, width), screen.frame.maxX - frame.minX)
        setBarFrameSilently(frame)
        layoutBarForHeight()
        let nowInLayout = isInDefaultLayout
        barInDefaultLayout = nowInLayout
        // A width alone would go with the place and the height of a display that is gone
        if barShownForSavedFrameOffScreen {
            saveBarFrame()
        } else {
            try? "\(frame.width)".write(toFile: widthPath, atomically: true, encoding: .utf8)
            syncBarLayoutMarker()
        }
        if !wasInLayout && nowInLayout {
            clearSurfaces(of: panel.frame, movingBar: false, animated: false) { _ in }
        }
    }

    /// Settings → ステータスバー → 位置と幅 → リセット: back to Default Layout, under the menu bar of the
    /// screen the bar is on, kept in the bar's three files as a chosen layout is, and the Explainer, the
    /// Mirror and a placed Prompt card out from under it ({@link HUD.clearSurfaces}).
    func resetBarFrame() {
        try? FileManager.default.removeItem(atPath: positionPath)
        try? FileManager.default.removeItem(atPath: widthPath)
        try? FileManager.default.removeItem(atPath: heightPath)
        try? FileManager.default.removeItem(atPath: barLayoutPath)
        positioned = false
        placeStatusBar()
        // The other surfaces leave the bar's strip as when the layout is chosen; the settings card, whose row
        // this is, stays open, and nothing moves in steps
        clearSurfaces(of: panel.frame, movingBar: false, animated: false) { _ in }
    }

    func screenRect(of view: NSView) -> NSRect { panel.convertToScreen(view.convert(view.bounds, to: nil)) }

    /// Show the prompt's button on the bar while a question is open, and take it away afterwards.
    /// Called by {@link HUD.updateAsk} on every refresh tick.
    func setAskButton(shown: Bool) {
        guard askButton.isHidden == shown else { return }
        askButton.isHidden = !shown
        askButtonWidth?.constant = shown ? 38 : 0
        askButtonGap?.constant = shown ? -6 : 0
        if !shown {
            askButton.isActive = false
            askButton.badgeColor = nil
        }
        // Showing or hiding the prompt button changes the icon cluster's width near the display notch
        if !notchRects().isEmpty { layoutBarForHeight() }
    }

    /// True when the bar takes the pointer at a point on screen: over a control or a handle.
    ///
    /// Why it exists: the bar lets every click through to the app underneath except over its
    /// controls, and what counts as "over a control" is this one rule. The state badge and the
    /// acting label's plate are labels and are not in it. Called by {@link HUD.updateClickThrough}
    /// on pointer moves and the fast timer; the acting check asks it at the plate's centre and at
    /// the stop button's.
    ///
    /// @param point - A point in screen coordinates.
    /// @returns True over a button that shows, the grip, the resize handle or a height handle.
    func barTakesPointer(at point: NSPoint) -> Bool {
        guard BarPointerRule.isNearBar(point, barFrame: panel.frame) else { return false }
        // The stop button takes the pointer only while it shows; the state badge and the acting label let clicks through
        let shownButtons = shownBarButtons.map { screenRect(of: $0) }
        let controls = shownButtons + [screenRect(of: resizeHandle), screenRect(of: grip)]
        let heightHandles = [screenRect(of: barTopHandle), screenRect(of: barBottomHandle)]
        return BarPointerRule.takesPointer(at: point, controls: controls, shownButtons: shownButtons, heightHandles: heightHandles)
    }

    /// The bar's buttons that show: a height handle leaves the pointer to them.
    var shownBarButtons: [NSView] {
        [askButton, explainButton, mirrorButton, settingsButton, stopButton].filter { !$0.isHidden }
    }

    /// The height handle that takes the pointer at a point on screen.
    ///
    /// Why it exists: the handles are thin strips along the top and the bottom edge, and on a bar as
    /// thin as the menu bar the buttons reach into them; a press 1 point inside a button's edge
    /// changed the bar's height instead of pressing the button. A press on a button's face reaches
    /// the button, at every height of the bar (issue 14). Called by {@link HUD.barTakesPointer} and
    /// {@link HUD.updateClickThrough}; the handles' own hit test and the cursor their tracking asks for
    /// ({@link EdgeResizeHandle.cursor}) follow the same rule: no resize over a shown button's face.
    ///
    /// @param point - A point in screen coordinates.
    /// @returns The top or the bottom handle within a few points of its edge, outside the frames of the
    ///   buttons that show; nil elsewhere.
    func barHeightHandle(at point: NSPoint) -> EdgeResizeHandle? {
        guard BarPointerRule.isNearBar(point, barFrame: panel.frame) else { return nil }
        let shownButtons = shownBarButtons.map { screenRect(of: $0) }
        let heightHandles = [screenRect(of: barTopHandle), screenRect(of: barBottomHandle)]
        guard let index = BarPointerRule.heightHandleIndex(at: point, shownButtons: shownButtons, heightHandles: heightHandles) else {
            return nil
        }
        return index == 0 ? barTopHandle : barBottomHandle
    }

    /// True while the Status bar holds pointer state that must clear when the pointer leaves
    /// (accepting mouse events, hovering a button or holding a resize/grip cursor).
    private var barHasPointerState: Bool {
        !panel.ignoresMouseEvents || barEdgeHovered
            || askButton.isHovered || explainButton.isHovered || mirrorButton.isHovered
            || settingsButton.isHovered || stopButton.isHovered
    }

    /// Start watching pointer moves so clicks arriving within 0.03 s of pointer arrival reach the
    /// bar's controls instead of falling through to the app beneath (issue 8).
    ///
    /// Called once during {@link HUD.init}; stopped on quit, `deinit` and in isolated preview tests.
    func startBarPointerMonitor() {
        pointerMoveWatcher.start(
            onMove: { [weak self] in self?.updateClickThrough() },
            onLeftMouseUp: { [weak self] in self?.handleBarLeftMouseUp() }
        )
    }

    /// Re-sync bar click-through on the next run-loop turn after a left-button release when the
    /// pointer is near the bar or the bar had active pointer state.
    ///
    /// Why it exists: releasing a bar resize outside the bar must restore click-through and the arrow
    /// cursor immediately, and releasing another app's drag over a bar button must immediately arm
    /// that button for a follow-up click; deferring one turn lets `mouseUp` finish dispatching first.
    private func handleBarLeftMouseUp() {
        guard !hudHidden else { return }
        guard BarPointerRule.needsUpdate(pointer: NSEvent.mouseLocation, barFrame: panel.frame,
                                         barIsActive: barHasPointerState, leftButtonDown: false) else { return }
        DispatchQueue.main.async { [weak self] in self?.updateClickThrough() }
    }

    /// Accept mouse events only over the controls and the handles; everything else clicks through.
    ///
    /// Called synchronously on `.mouseMoved` / `.leftMouseDragged` (via {@link HUD.pointerMoveWatcher})
    /// and every 0.03 s by the fast timer for non-pointer changes (bar moves, resizes, visibility shifts).
    func updateClickThrough() {
        // Hidden by the user's shortcut: the bar is concealed and lets every click through
        guard !hudHidden else { return }
        let mouse = NSEvent.mouseLocation
        let leftButtonDown = NSEvent.pressedMouseButtons & 1 == 1
        // Fast path: off-bar moves with no active bar state do a single O(1) rect check
        guard BarPointerRule.needsUpdate(pointer: mouse, barFrame: panel.frame,
                                         barIsActive: barHasPointerState, leftButtonDown: leftButtonDown) else { return }
        let askRect = askButton.isHidden ? nil : screenRect(of: askButton)
        let explainRect = screenRect(of: explainButton)
        let mirrorRect = screenRect(of: mirrorButton)
        let settingsRect = screenRect(of: settingsButton)
        let stopRect = stopButton.isHidden ? nil : screenRect(of: stopButton)
        let resizeRect = screenRect(of: resizeHandle)
        let gripRect = screenRect(of: grip)
        askButton.isHovered = askRect?.contains(mouse) ?? false
        explainButton.isHovered = explainRect.contains(mouse)
        mirrorButton.isHovered = mirrorRect.contains(mouse)
        settingsButton.isHovered = settingsRect.contains(mouse)
        stopButton.isHovered = stopRect?.contains(mouse) ?? false
        let shownButtons = [askRect, explainRect, mirrorRect, settingsRect, stopRect].compactMap { $0 }
        let controls = shownButtons + [resizeRect, gripRect]
        let heightHandles = [screenRect(of: barTopHandle), screenRect(of: barBottomHandle)]
        let heightHandle = BarPointerRule.heightHandleIndex(at: mouse, shownButtons: shownButtons, heightHandles: heightHandles)
            .map { $0 == 0 ? barTopHandle : barBottomHandle }
        let takesPointer = controls.contains { $0.insetBy(dx: -BarPointerRule.controlMargin, dy: -BarPointerRule.controlMargin).contains(mouse) }
            || heightHandle != nil
        let dragging = leftButtonDown && !panel.ignoresMouseEvents
        let ignores = !(takesPointer || dragging)
        if panel.ignoresMouseEvents != ignores {
            panel.ignoresMouseEvents = ignores
        }
        // The bar ignores the pointer until it rests on a control, so a tracking area misses a pointer
        // that arrived meanwhile: this also shows the cursor of the grip and of the three edges.
        // Leave the cursor alone while a drag on the bar is in progress.
        if !dragging {
            let edge: HoverCursorView? = resizeRect.contains(mouse) ? resizeHandle
                : gripRect.contains(mouse) ? grip
                : heightHandle
            if let edge, panel.isVisible {
                edge.hoverCursor.set()
                barEdgeHovered = true
            } else if barEdgeHovered {
                barEdgeHovered = false
                NSCursor.arrow.set()
            }
        }
    }

    /// What the session is doing right now, held steady: between two performed steps the agent often
    /// reads or checks something for a second or two, and a stop button and a screen border that
    /// blink off and on would say "you may use the Mac" when the next key press is a moment away.
    /// So "acting" lasts a few seconds past its last sign, unless the agent has started to wait. Other
    /// work after that, until a wait or a stop, is the agent preparing its next stretch.
    ///
    /// @returns The state for the bar's trailing end and the screen border (see {@link Activity}).
    /// Parsed contents of `bridge/tool-running` while a new Bridge is running one or more tools.
    private func readToolRunning() -> (className: String, startedAt: Date?)? {
        guard exists(toolRunningPath) else { return nil }
        let fallbackDate = mtime(toolRunningPath)
        guard let data = FileManager.default.contents(atPath: toolRunningPath),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            return ("", fallbackDate)
        }
        let className = (obj["class"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let startedAt: Date? = {
            if let ms = obj["startedAt"] as? Double, ms > 0 {
                return Date(timeIntervalSince1970: ms / 1000.0)
            }
            if let ms = obj["startedAt"] as? Int, ms > 0 {
                return Date(timeIntervalSince1970: Double(ms) / 1000.0)
            }
            return fallbackDate
        }()
        return (className, startedAt ?? fallbackDate)
    }

    func currentActivity() -> Activity {
        let now = Date()
        let runningInfo = modReportsTools ? readToolRunning() : nil
        let toolRunning: Bool? = modReportsTools ? (runningInfo != nil) : nil
        lastToolRunning = toolRunning
        let actedAt = [mtime(actionStampPath), mtime(narrationStampPath)].compactMap { $0 }.max()
        let raw = rawActivity(toolRunning: toolRunning, runningInfo: runningInfo, now: now)
        // A queued turn starting within one refresh of the previous turn's end carries a new turnId
        // even though no refresh tick saw busy == false: end the previous turn's acting hold cleanly
        let turnChanged = lastActivityTurnId != nil && modTurnId != nil && lastActivityTurnId != modTurnId
        if let modTurnId { lastActivityTurnId = modTurnId } else if modBusy == nil { lastActivityTurnId = nil }
        let step = ActivityRule.step(raw: raw, lastPerformingAt: lastPerformingAt, actedAt: actedAt,
                                     lastEndedAt: lastActivityEndedAt, now: now, bridge: modBusy != nil,
                                     turnChanged: turnChanged, turnStartedAt: modTurnStartedAt)
        lastPerformingAt = step.lastPerformingAt
        lastActivityEndedAt = step.lastEndedAt
        let settled = ActivityRule.settle(raw: step.shown, shown: lastActivity, differsSince: activityDiffersSince, now: now)
        activityDiffersSince = settled.differsSince
        return settled.shown
    }

    /// The state as the files say it this instant, from the bridge's turn state, whether a tool call
    /// is running, the class of its newest tool call and the times `dw` last acted or narrated.
    private func rawActivity(toolRunning: Bool?, runningInfo: (className: String, startedAt: Date?)?, now: Date) -> Activity {
        // When a new Bridge reports a running tool, its own class and startedAt outrank stale
        // `tool-class` values (quiet tools do not rewrite `tool-class`, and overlapping calls revert).
        let tool = runningInfo?.startedAt ?? mtime(toolClassPath)
        let action = mtime(actionStampPath), narration = mtime(narrationStampPath)
        /// True when `dw` did that since the newest tool call began (without a tool class from the
        /// bridge: within the last seconds).
        func since(_ stamp: Date?) -> Bool {
            guard let stamp else { return false }
            return tool.map { stamp >= $0 } ?? (now.timeIntervalSince(stamp) < 15)
        }
        let recentWithoutBridge = [action, narration].compactMap { $0 }.max().map { now.timeIntervalSince($0) < 15 } ?? false
        let fallbackClass = ((try? String(contentsOfFile: toolClassPath, encoding: .utf8)) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let toolClass = (runningInfo?.className.isEmpty == false ? runningInfo?.className : nil) ?? fallbackClass
        return ActivityRule.raw(
            stopped: isStopOn(),
            busy: modBusy,
            toolRunning: toolRunning,
            toolClass: toolClass,
            actedSinceTool: since(action),
            narratedSinceTool: since(narration),
            recentWithoutBridge: recentWithoutBridge,
            askOpen: exists(askPath)
        )
    }

    /// Show who has the Mac: the border and the acting label while the agent has it, the stop button
    /// while the walkthrough acts (or was stopped), the preparing label between two stretches of a
    /// walkthrough, the state badge otherwise; and say a change of hands to VoiceOver.
    ///
    /// Called by {@link HUD.refresh} on every tick. The border and the label are worked out again
    /// each time, because the mode, the bar's width and the notch change what shows while the state
    /// stays the same; only the stop button and the badge follow the state alone.
    ///
    /// @param activity - The session's state ({@link HUD.currentActivity}).
    /// @param modeLine - The status line of a mode that changed in this refresh (stopped, typing,
    ///   running again); nil when the mode did not change.
    func applyActivity(_ activity: Activity, modeLine: String?) {
        let changed = activity != lastActivity
        lastActivity = activity
        // Every tick: a screen that was connected or rearranged gets its border too
        updatePerformingBorder()
        updateActingLabelVisibility()
        // One line for VoiceOver per refresh: silent while the HUD is hidden (never cuts off
        // "HUD を隠しました"), and a standalone give-back is held briefly so an arriving question
        // ("確認：…") replaces it cleanly instead of cutting it off mid-speech.
        let handoff = ActingRule.handoff(performing: activity == .performing, typing: lastMode == "typing")
        if hudHidden {
            pendingGiveBack = nil
        } else if ActingRule.isGiveBack(before: lastHandoff, after: handoff, modeLine: modeLine, hudHidden: false) {
            pendingGiveBack = (ActingRule.givesBackLine(for: agentIdentity.label), actingClock() + ActingRule.giveBackDelay)
        } else if let line = ActingRule.spokenLine(before: lastHandoff, after: handoff, modeLine: modeLine,
                                                   agent: agentIdentity.label, hudHidden: false) {
            // A takeover or mode change supersedes any delayed give-back still waiting
            pendingGiveBack = nil
            announce(line)
        }
        lastHandoff = handoff
        flushPendingGiveBack()
        let rawBadge = ActivityRule.badgeActivity(for: activity, toolRunning: lastToolRunning)
        let button = activity == .performing || activity == .stopped
        if button {
            if changed {
                stopButton.isHidden = false
                stateBadge.isHidden = true
            }
            lastBadgeActivity = nil
            badgeDiffersSince = nil
        } else {
            // Settle narrow-bar badge transitions between .thinking and .other for 2 s just like main activity
            let settledBadge = ActivityRule.settle(raw: rawBadge, shown: lastBadgeActivity, differsSince: badgeDiffersSince, now: Date())
            badgeDiffersSince = settledBadge.differsSince
            if changed {
                stopButton.isHidden = true
                stateBadge.isHidden = false
            }
            if changed || settledBadge.shown != lastBadgeActivity {
                stateBadge.show(settledBadge.shown)
                lastBadgeActivity = settledBadge.shown
            }
        }
        // Every tick, after the switches above: the preparing plate and the badge share a place, and
        // the bar's width and the notch, not the state alone, decide between them
        updatePreparingLabelVisibility()
        menuBarItem.update(activity: activity, stopped: isStopOn(), hudHidden: hudHidden)
    }

    /// Speak a delayed give-back line once its hold window has passed without a question arriving.
    /// Called on the fast timer and on every refresh tick.
    func flushPendingGiveBack() {
        guard let pending = pendingGiveBack else { return }
        guard !hudHidden else {
            pendingGiveBack = nil
            return
        }
        guard actingClock() >= pending.deadline else { return }
        pendingGiveBack = nil
        announce(pending.line)
    }

    /// Show the preparing plate while the agent prepares the next stretch of a walkthrough and the
    /// plate has room in a place that can be read; the state badge (その他作業中) stands in otherwise.
    ///
    /// Called by {@link HUD.applyActivity} on every refresh tick and by {@link HUD.layoutBarForHeight}
    /// when the bar's frame changes. {@link ActingRule.showsPreparingLabel} decides.
    func updatePreparingLabelVisibility() {
        let plate = screenRect(of: preparingLabel)
        let underNotch = ActingRule.underAnyNotch(rect: plate, notches: notchRects(), margin: ActingRule.notchMargin)
        let preparing = lastActivity == .preparing
        let shows = ActingRule.showsPreparingLabel(preparing: preparing, fits: actingLabelFits,
                                                   underNotch: underNotch, hudHidden: hudHidden)
        // Set only on a change: the label's light starts over each time it appears (including HUD re-show)
        if preparingLabel.isHidden == shows { preparingLabel.isHidden = !shows }
        // While preparing the badge takes the place of a plate without room; in every other state
        // applyActivity has set it
        if preparing, !hudHidden, stateBadge.isHidden != shows { stateBadge.isHidden = shows }
    }

    /// Show the acting label's plate while the agent has the Mac and the plate has room in a place
    /// that can be read; show the compact ownership mark when the full plate cannot fit; hide both
    /// otherwise (including while the HUD is hidden so the label's clock restarts on re-show).
    ///
    /// Called by {@link HUD.applyActivity} on every refresh tick and by {@link HUD.layoutBarForHeight}
    /// when the bar's frame changes. {@link ActingRule.showsLabel} and
    /// {@link ActingRule.showsCompactMark} decide.
    func updateActingLabelVisibility() {
        let notches = notchRects()
        let plate = screenRect(of: actingLabel)
        let underNotch = ActingRule.underAnyNotch(rect: plate, notches: notches, margin: ActingRule.notchMargin)
        let performing = lastActivity == .performing
        let typing = lastMode == "typing"
        let shows = ActingRule.showsLabel(performing: performing, typing: typing,
                                          fits: actingLabelFits, underNotch: underNotch, hudHidden: hudHidden)
        // Set only on a change: the label's light starts over each time it appears (including HUD re-show)
        if actingLabel.isHidden == shows { actingLabel.isHidden = !shows }
        let markUnderNotch = ActingRule.underAnyNotch(rect: screenRect(of: compactActingMark), notches: notches, margin: ActingRule.notchMargin)
        let showsMark = ActingRule.showsCompactMark(performing: performing, typing: typing, labelShown: shows,
                                                    markUnderNotch: markUnderNotch, hudHidden: hudHidden)
        if compactActingMark.isHidden == showsMark { compactActingMark.isHidden = !showsMark }
    }

    /// Ask the acting label and the preparing label for their next frame. Called by the fast timer;
    /// a hidden label asks for none.
    func updateActingLabel() {
        // Hidden with the HUD's shortcut: nothing is drawn again while nobody can see it
        guard !hudHidden else { return }
        actingLabel.advance()
        preparingLabel.advance()
    }

    /// Give the acting label and the preparing label their form: whether their light and dots run
    /// (the setting `bar.shimmer`, "Reduce motion"), and "Increase contrast".
    ///
    /// Called when the bar is built, when the setting changes ({@link HUD.applySetting}) and when a
    /// display setting changes ({@link HUD.applyDisplayOptions}).
    func applyActingLabelLook() {
        let animates = ActingTiming.animates(settingOn: settings.isOn("bar.shimmer"), reduceMotion: DisplayOptions.reduceMotion)
        for plate in [actingLabel, preparingLabel] {
            plate.animates = animates
            plate.increaseContrast = DisplayOptions.increaseContrast
        }
        compactActingMark.increaseContrast = DisplayOptions.increaseContrast
    }

    /// The chat button: bring the mirror here when it is open on another desktop, otherwise show or hide it.
    @objc func toggleMirror() {
        if settings.isOn("mirror.visible"), mirror.isOnAnotherSpace {
            mirror.orderFrontOnActiveSpace()
        } else {
            settings.toggle("mirror.visible")
        }
    }

    /// The book button: bring the explainer forward when it is open on another desktop or another
    /// window covers it (the button is then not lit, see {@link Explainer.isInSight}), otherwise show or hide it.
    @objc func toggleExplainer() {
        if settings.isOn("explain.visible"), explainer.isOnAnotherSpace || explainer.isCovered {
            explainer.bringToFront()
        } else {
            settings.toggle("explain.visible")
        }
    }

    /// Show that the status line changed.
    ///
    /// The line changes many times a minute at the edge of the user's vision, all day, so a new line
    /// only fades in. The bar flashes once when the mode itself changes (stopped, the user typing),
    /// and not at all while "Reduce motion" is on.
    ///
    /// @param modeChanged - True when the mode changed, not only the text.
    /// @param flashColor - Colour of the flash for the new mode.
    /// @param base - The bar's tint after the change.
    func playChangeEffect(modeChanged: Bool, flashColor: NSColor, base: NSColor) {
        guard let layer = box.layer else { return }
        let fade = CATransition()
        fade.type = .fade
        fade.duration = DisplayOptions.reduceMotion ? 0.15 : 0.2
        fade.timingFunction = CAMediaTimingFunction(name: .easeOut)
        label.layer?.add(fade, forKey: "change")
        statusIcon.layer?.add(fade, forKey: "change")
        layer.backgroundColor = base.cgColor
        if let glass = barGlass, barUsesGlass {
            updateBarGlassView(glass, cornerRadius: barCornerRadius, tintColor: barGlassTintColor(stopped: isStopOn()))
        }
        guard modeChanged, settings.isOn("bar.flash"), !DisplayOptions.reduceMotion else { return }
        let flash = CABasicAnimation(keyPath: "backgroundColor")
        flash.fromValue = flashColor.withAlphaComponent(0.45).resolvedCG(for: hudDarkAppearance)
        flash.toValue = base.cgColor
        flash.duration = 0.3
        flash.timingFunction = CAMediaTimingFunction(name: .easeOut)
        layer.add(flash, forKey: "flash")
    }

    /// Say a change of the bar's state to VoiceOver. Used for the changes that matter (stopped, the
    /// agent waits for the user, a question arrived, control of the Mac changing hands), not for
    /// every line. The line goes through {@link HUD.speak}.
    func announce(_ text: String) {
        speak(text)
    }
}
