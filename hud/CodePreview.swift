// Code preview of the HUD: the code a link on an explainer page points at, in a panel of its own
// beside the explainer. It shows while the pointer rests on the link and stays once it is pinned.
// Which link, when, which rows, how large and where are plain functions in CodePreviewRules.swift;
// the panels here hold none of those rules.
import AppKit
import WebKit

/// The preview's page (from `explainer/code.html`), beside the explainer's `vendor/` libraries.
let codePagePath = "\(explainDir)/code.html"
/// What `dw explain` kept of the files its pages link to:
/// `{"v": 1, "files": {"<owner>/<repo>@<ref>:<path>": {"status": "ok", "file": "0007.txt", …}}}`.
let codeIndexPath = "\(explainDir)/code/index.json"
/// The kept files themselves, `NNNN.txt`.
let codeFilesDir = "\(explainDir)/code/files"
/// The largest file `dw explain` keeps, in bytes. A larger file under one of its names is not its work.
private let codeFileLimit = 1_048_576

/// What one preview shows: a file opened at its linked lines, or two rows that say why there is no code.
///
/// Why it exists: the panel's size and place follow from the rows it shows, and both are decided
/// before the page has drawn anything. Made by {@link CodePreviews.content} from the code index,
/// handed to {@link CodePreviewPanel.present}.
struct CodePreviewContent {
    let link: CodeLink
    /// Where the link was on screen when the preview was asked for: the preview sits level with it.
    let anchor: CGRect
    /// The file's text; empty for a notice.
    let text: String
    /// The rows in view when the preview opens.
    let open: ClosedRange<Int>
    /// The rows marked as linked; nil when none is.
    let marked: ClosedRange<Int>?
    /// The two rows shown in place of the code, when there is no code to show.
    let notice: [String]?
    /// One row over the code that stays in place: past-end warning or values source label.
    let note: String?
    /// True when `note` is the values source label (`値：…`), false for a past-end warning or none.
    let isValuesNote: Bool
    /// Debugger-style values within the file's lines (empty for a notice or when linked lines are past end).
    let values: [Int: String]
    /// Where `values` came from; nil when `values` is empty.
    let valueSource: CodeValueSource?
    /// True for a notice whose code may still arrive in the index.
    let mayArrive: Bool

    /// Rows the panel is tall enough for.
    var rows: Int { codePreviewTotalRows(open: open, isNotice: notice != nil, hasNote: note != nil) }
    /// The fewest rows the panel is tall enough for.
    var minRows: Int { notice == nil ? CodePreviewLayout.minRows : 2 }
    /// Rows of the page above the first linked row when the preview opens: that row sits level with the link.
    var rowsAboveLinked: Int { (note == nil ? 0 : 1) + (marked.map { $0.lowerBound - open.lowerBound } ?? 0) }
}

/// A text in a preview's header that acts when it is clicked and moves the window when it is dragged.
///
/// Why it exists: the header is the preview's drag handle from edge to edge, and the path and the
/// lines in it are controls too. A view takes a mouse-down either as a drag ({@link DragHandle}) or
/// as a press, so this one waits: a pointer that moves 3 pt with the button down drags the window,
/// one that is released in place presses. Used by {@link CodePreviewPanel} for the path (opens the
/// link) and for the lines (returns to them).
final class CodeHeaderControl: HoverCursorView {
    /// Points the pointer moves with the button down before a press becomes a drag of the window.
    private static let dragDistance: CGFloat = 3

    /// Called for a press: a click, or VoiceOver's press.
    var onPress: (() -> Void)?
    /// False when there is nothing to act on (e.g. header lines for a notice): acts as a plain label and drag handle.
    var isInteractive = true {
        didSet {
            if oldValue != isInteractive {
                isHovered = false
                isPressed = false
                render()
            }
        }
    }
    /// What the control reads.
    var text = "" { didSet { if oldValue != text { render() } } }
    var colour: NSColor { didSet { render() } }
    /// What VoiceOver says the press does, after the text.
    var help = ""
    private let label = NSTextField(labelWithString: "")
    private let font: NSFont
    private let breakMode: NSLineBreakMode
    /// The mouse-down a press or a drag may come of; nil once it became a drag or the button was released.
    private var pressed: NSEvent?
    /// The text is underlined while the pointer is on it: it is a control, not a title.
    private var isHovered = false { didSet { if oldValue != isHovered { render() } } }
    /// True while the mouse button is held down on an interactive control, dimming its text as pressed feedback.
    private(set) var isPressed = false { didSet { if oldValue != isPressed { render() } } }

    /// - Parameters:
    ///   - breakMode: How a text too long for its room is cut.
    ///   - yields: True when the control gives way to its neighbours and is cut; false when it keeps its width.
    init(font: NSFont, colour: NSColor, breakMode: NSLineBreakMode, yields: Bool) {
        self.font = font
        self.colour = colour
        self.breakMode = breakMode
        super.init(frame: .zero)
        translatesAutoresizingMaskIntoConstraints = false
        label.translatesAutoresizingMaskIntoConstraints = false
        label.lineBreakMode = breakMode
        // As wide as its text and no wider: the header beside it is the drag handle
        label.setContentHuggingPriority(.required, for: .horizontal)
        label.setContentCompressionResistancePriority(yields ? .defaultLow : .required, for: .horizontal)
        addSubview(label)
        NSLayoutConstraint.activate([
            label.leadingAnchor.constraint(equalTo: leadingAnchor),
            label.trailingAnchor.constraint(equalTo: trailingAnchor),
            label.centerYAnchor.constraint(equalTo: centerYAnchor),
        ])
        render()
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    override var hoverCursor: NSCursor { isInteractive ? .pointingHand : .arrow }
    /// One click must act even though the panel is never the key window.
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    /// The whole control takes the mouse, its label included.
    override func hitTest(_ point: NSPoint) -> NSView? { super.hitTest(point) == nil ? nil : self }

    override func mouseEntered(with event: NSEvent) {
        super.mouseEntered(with: event)
        if isInteractive { isHovered = true }
    }

    override func mouseExited(with event: NSEvent) {
        super.mouseExited(with: event)
        isHovered = false
        if pressed == nil { isPressed = false }
    }

    override func mouseDown(with event: NSEvent) {
        guard isInteractive else {
            window?.performDrag(with: event)
            return
        }
        pressed = event
        isPressed = true
    }

    override func mouseDragged(with event: NSEvent) {
        guard let down = pressed else { return }
        let moved = hypot(event.locationInWindow.x - down.locationInWindow.x, event.locationInWindow.y - down.locationInWindow.y)
        guard moved >= Self.dragDistance else { return }
        // A drag: the window follows the pointer from here, and the release presses nothing
        pressed = nil
        isPressed = false
        window?.performDrag(with: down)
    }

    override func mouseUp(with event: NSEvent) {
        super.mouseUp(with: event)
        isPressed = false
        guard pressed != nil else { return }
        pressed = nil
        if isInteractive, bounds.contains(convert(event.locationInWindow, from: nil)) { onPress?() }
    }

    override func isAccessibilityElement() -> Bool { !text.isEmpty }
    override func accessibilityRole() -> NSAccessibility.Role? { isInteractive ? .button : .staticText }
    override func accessibilityLabel() -> String? { (isInteractive && !help.isEmpty) ? "\(text)、\(help)" : text }
    override func accessibilityPerformPress() -> Bool {
        guard isInteractive else { return false }
        onPress?()
        return true
    }

    private func render() {
        let paragraph = NSMutableParagraphStyle()
        paragraph.lineBreakMode = breakMode
        let foreground = isPressed ? colour.withAlphaComponent(0.65) : colour
        var attributes: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: foreground, .paragraphStyle: paragraph]
        if isInteractive && isHovered { attributes[.underlineStyle] = NSUnderlineStyle.single.rawValue }
        label.attributedStringValue = NSAttributedString(string: text, attributes: attributes)
    }
}

/// A release that ended a selection drag in a preview's page, as the page's end message says it.
///
/// Why it exists: the HUD decides from the release itself, not from the pointer and the selection
/// report when the message arrives (issue 12, decision from the review of the pull request). Made by
/// {@link CodePreviewPanel} from the message; read by {@link CodePreviews}.
struct CodePreviewRelease {
    /// True when text was selected at the release.
    let selected: Bool
    /// Where the button was let go, on screen; nil when the message held no place a page can hold.
    let place: NSPoint?
    /// The text the release left selected; nil when the message held no text.
    let text: String?
}

/// One code preview: a file's code in a small panel, opened at the lines its link names.
///
/// Why it exists: a page of the explainer names code by a link to its lines, and reading those lines
/// meant leaving the page for the browser. The panel shows them beside the page while the pointer
/// rests on the link. It is built like the note ({@link NotePopup}): a panel that never takes the
/// keyboard, a header to drag it by, a page in a web view. Created, placed and closed by
/// {@link CodePreviews}; it decides nothing about when or where it shows.
final class CodePreviewPanel: NSObject, WKNavigationDelegate, WKScriptMessageHandler, NSWindowDelegate {
    private static let pinLabel = "コードをピン留め"
    private static let unpinLabel = "ピン留めを外す"
    /// Side of the pin and close buttons' squares, in the 32 pt header.
    private static let buttonSide: CGFloat = 26
    /// Seconds a page is given to paint before its rows are shown anyway (its window is covered, the display sleeps).
    private static let paintWait = 0.25
    /// Seconds a page is given to post `{type: "shown"}` before the panel treats the load as failed.
    private static let shownWait = 5.0

    private enum PageState { case none, loading, ready }

    let panel = ReadingPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    private let root = NSView()
    private let strip = NSView()
    private let rule = NSView()
    /// The header is a drag handle wherever it is not a control: left of the path, and right of the lines.
    private let leadGrip = DragHandle()
    private let grip = DragHandle()
    /// Displays `owner/repo@ref` quietly inside `grip`, yielding gracefully on narrow headers.
    private let repoRefLabel = NSTextField(labelWithString: "")
    private let icon = NSImageView()
    private let pathControl = CodeHeaderControl(font: .monospacedSystemFont(ofSize: 12, weight: .regular), colour: CodePreviewPalette.path,
                                                breakMode: .byTruncatingMiddle, yields: true)
    private let linesControl = CodeHeaderControl(font: .monospacedSystemFont(ofSize: 12, weight: .semibold), colour: explainDarkAccent,
                                                 breakMode: .byClipping, yields: false)
    private lazy var pinButton = IconButton(symbol: "pin", label: Self.pinLabel, pointSize: 12, target: self, action: #selector(pinTapped))
    private lazy var closeButton = IconButton(symbol: "xmark", label: "コードを閉じる", pointSize: 12, target: self, action: #selector(closeTapped))
    /// Copies the code the link points at ({@link copyText}); hidden while there is none to copy. Its
    /// label says what it copies ({@link copyLabel}); `present` sets it. Read by the preview check.
    private(set) lazy var copyButton = IconButton(symbol: "doc.on.doc", label: "", pointSize: 12, target: self, action: #selector(copyTapped))
    /// The grip ends at the copy button, or at the pin while the copy button is hidden: a hidden button leaves no gap.
    private lazy var gripToCopy = grip.trailingAnchor.constraint(equalTo: copyButton.leadingAnchor, constant: -2)
    private lazy var gripToPin = grip.trailingAnchor.constraint(equalTo: pinButton.leadingAnchor, constant: -2)
    private let webView: ReadingWebView
    /// The code's selection, for Command-C (see {@link PageSelection}).
    private(set) lazy var selection = PageSelection(panel: panel, webView: webView)

    /// What the panel shows; nil while it is spare.
    private(set) var content: CodePreviewContent?
    /// What the copy button puts on the clipboard; nil while there is none to copy.
    private var copyable: String?
    /// Base label of the copy button for the current file (e.g. "L289–307 をコピー").
    private var copyBaseLabel = ""
    /// True once its page has drawn {@link CodePreviewPanel.content}: until then the panel shows its header over an empty page.
    private(set) var isDrawn = false
    private(set) var isPinned = false
    /// True from the page's `{type: "drag", active: true}` (a primary press on a row, right of its number) to its end.
    /// {@link CodePreviews.tick} reads it with the mouse buttons, so a lost end cannot hold a preview open,
    /// and ends it in the page once the button has been up 0.3 s ({@link CodePreviewPanel.endLostDrag}).
    private(set) var isDragging = false
    /// When the primary button was first seen up while this drag stayed open, on {@link CodePreviews.clock};
    /// nil while the button has stayed down since the drag began, or when no drag is running.
    private var dragButtonUpSince: TimeInterval?
    /// True while this panel has an active drag whose button has not yet been seen up: a lost drag cannot
    /// be re-held by a second press elsewhere inside 0.3 s.
    var isDragHeld: Bool { isDragging && dragButtonUpSince == nil }
    private var page = PageState.none
    /// Number of the content sent to the page last: the page answers with it, and an answer for an older one is dropped.
    private var requestID = 0
    /// Number of web-process terminations seen while displaying the current request.
    private var terminationsForRequest = 0
    /// Cancels a wedged load when `{type: "shown"}` never arrives.
    private var shownWatchdog: DispatchWorkItem?
    /// The call that draws the content. Kept: a page that loads again (a reload, a new web process) draws it again.
    private var request: String?
    /// Origin the HUD last gave the panel: a different origin later means the reader dragged it.
    private var placedOrigin: NSPoint?

    /// The pin was pressed.
    var onPin: ((CodePreviewPanel) -> Void)?
    /// ✕ was pressed, or the page could not be loaded.
    var onClose: ((CodePreviewPanel) -> Void)?
    /// The reader dragged the panel.
    var onDragged: ((CodePreviewPanel) -> Void)?
    /// The path was pressed: the link to open.
    var onOpen: ((CodeLink) -> Void)?
    /// A selection drag in the code ended with the release of the button: what the page says of it.
    var onRelease: ((CodePreviewPanel, CodePreviewRelease) -> Void)?
    /// The copy button was pressed: puts the text on the clipboard and says whether that worked.
    var onCopy: ((String) -> Bool)?
    /// Says a line to VoiceOver.
    var onAnnounce: ((String) -> Void)?

    var link: CodeLink? { content?.link }
    /// The header's texts, as the reader sees them.
    var pathText: String { pathControl.text }
    var linesText: String { linesControl.text }

    override init() {
        let config = WKWebViewConfiguration()
        // The page is a local file that is handed its text: nothing is kept between launches
        config.websiteDataStore = .nonPersistent()
        webView = ReadingWebView(frame: .zero, configuration: config)
        super.init()
        build()
    }

    private func build() {
        panel.delegate = self
        // Like the note: above the app it lies beside, on that app's desktop only.
        // Pinned dark to match explainer/code.html's fixed dark GitHub code theme.
        panel.level = .floating
        panel.collectionBehavior = stageCollectionBehavior
        panel.appearance = hudDarkAppearance
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.hidesOnDeactivate = false

        root.wantsLayer = true
        root.layer?.cornerRadius = surfaceCornerRadius
        root.layer?.masksToBounds = true
        // The colour the page paints: while the page draws, the panel already looks as it will
        root.layer?.backgroundColor = CodePreviewPalette.page.cgColor
        strip.wantsLayer = true
        strip.layer?.backgroundColor = CodePreviewPalette.header.cgColor
        rule.wantsLayer = true
        rule.layer?.backgroundColor = CodePreviewPalette.rule.hudCG

        webView.navigationDelegate = self
        webView.configuration.userContentController.add(self, name: "dw")
        // Before the page loads: its script goes into the page loaded after this
        _ = selection
        // The page paints its own dark background; without this the view flashes white while loading
        if webView.responds(to: Selector(("_setDrawsBackground:"))) { webView.setValue(false, forKey: "drawsBackground") }
        webView.pageZoom = CGFloat(settings.value("explain.zoom"))

        icon.image = NSImage(systemSymbolName: "chevron.left.forwardslash.chevron.right", accessibilityDescription: nil)
        icon.symbolConfiguration = .init(pointSize: 12, weight: .semibold)
        repoRefLabel.font = .monospacedSystemFont(ofSize: 11, weight: .regular)
        repoRefLabel.textColor = CodePreviewPalette.muted
        repoRefLabel.lineBreakMode = .byTruncatingTail
        repoRefLabel.setContentHuggingPriority(.defaultLow, for: .horizontal)
        repoRefLabel.setContentCompressionResistancePriority(.init(1), for: .horizontal)
        leadGrip.toolTip = "ドラッグでコードを移動"
        grip.toolTip = "ドラッグでコードを移動"
        pathControl.help = "GitHub で開く"
        pathControl.onPress = { [weak self] in
            guard let self, let link = self.content?.link else { return }
            self.onOpen?(link)
        }
        linesControl.help = "リンクの行に戻る"
        linesControl.toolTip = "リンクの行に戻る"
        linesControl.onPress = { [weak self] in self?.evaluate("window.dwToLines && dwToLines()") }
        pinButton.activeSymbol = "pin.fill"
        // The three squares are the size their constraints say, whatever their symbol
        pinButton.hasExactFrame = true
        closeButton.hasExactFrame = true
        copyButton.hasExactFrame = true
        // Hidden until a file with code to copy is shown
        copyButton.isHidden = true
        copyButton.setAccessibilityElement(false)

        for view in [strip, leadGrip, grip, pathControl, linesControl, webView, copyButton, pinButton, closeButton] as [NSView] {
            view.translatesAutoresizingMaskIntoConstraints = false
            root.addSubview(view)
        }
        rule.translatesAutoresizingMaskIntoConstraints = false
        strip.addSubview(rule)
        // The symbol sits inside the grip, so a drag that starts on it moves the panel too
        icon.translatesAutoresizingMaskIntoConstraints = false
        leadGrip.addSubview(icon)
        repoRefLabel.translatesAutoresizingMaskIntoConstraints = false
        grip.addSubview(repoRefLabel)
        let header = CodePreviewLayout.header
        NSLayoutConstraint.activate([
            strip.topAnchor.constraint(equalTo: root.topAnchor),
            strip.leadingAnchor.constraint(equalTo: root.leadingAnchor),
            strip.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            strip.heightAnchor.constraint(equalToConstant: header),
            rule.leadingAnchor.constraint(equalTo: strip.leadingAnchor),
            rule.trailingAnchor.constraint(equalTo: strip.trailingAnchor),
            rule.bottomAnchor.constraint(equalTo: strip.bottomAnchor),
            rule.heightAnchor.constraint(equalToConstant: 1),

            leadGrip.topAnchor.constraint(equalTo: root.topAnchor),
            leadGrip.leadingAnchor.constraint(equalTo: root.leadingAnchor),
            leadGrip.heightAnchor.constraint(equalToConstant: header),
            icon.centerYAnchor.constraint(equalTo: leadGrip.centerYAnchor),
            icon.leadingAnchor.constraint(equalTo: leadGrip.leadingAnchor, constant: 12),
            icon.trailingAnchor.constraint(equalTo: leadGrip.trailingAnchor, constant: -7),

            pathControl.topAnchor.constraint(equalTo: root.topAnchor),
            pathControl.heightAnchor.constraint(equalToConstant: header),
            pathControl.leadingAnchor.constraint(equalTo: leadGrip.trailingAnchor),
            linesControl.topAnchor.constraint(equalTo: root.topAnchor),
            linesControl.heightAnchor.constraint(equalToConstant: header),
            linesControl.leadingAnchor.constraint(equalTo: pathControl.trailingAnchor, constant: 8),

            grip.topAnchor.constraint(equalTo: root.topAnchor),
            grip.heightAnchor.constraint(equalToConstant: header),
            grip.leadingAnchor.constraint(equalTo: linesControl.trailingAnchor),
            gripToPin,
            // Never so narrow that a long path leaves nothing to drag the panel by
            grip.widthAnchor.constraint(greaterThanOrEqualToConstant: 12),
            repoRefLabel.leadingAnchor.constraint(equalTo: grip.leadingAnchor, constant: 6),
            repoRefLabel.trailingAnchor.constraint(lessThanOrEqualTo: grip.trailingAnchor, constant: -4),
            repoRefLabel.centerYAnchor.constraint(equalTo: grip.centerYAnchor),

            // 26 pt squares, 3 pt inside the header's top and bottom and 4 pt inside the panel's
            // edge: clear of the outline, of its rounded corner and of the rule under the header
            copyButton.centerYAnchor.constraint(equalTo: strip.centerYAnchor),
            copyButton.trailingAnchor.constraint(equalTo: pinButton.leadingAnchor, constant: -2),
            copyButton.widthAnchor.constraint(equalToConstant: Self.buttonSide),
            copyButton.heightAnchor.constraint(equalToConstant: Self.buttonSide),
            pinButton.centerYAnchor.constraint(equalTo: strip.centerYAnchor),
            pinButton.trailingAnchor.constraint(equalTo: closeButton.leadingAnchor, constant: -2),
            pinButton.widthAnchor.constraint(equalToConstant: Self.buttonSide),
            pinButton.heightAnchor.constraint(equalToConstant: Self.buttonSide),
            closeButton.centerYAnchor.constraint(equalTo: strip.centerYAnchor),
            closeButton.trailingAnchor.constraint(equalTo: root.trailingAnchor, constant: -4),
            closeButton.widthAnchor.constraint(equalToConstant: Self.buttonSide),
            closeButton.heightAnchor.constraint(equalToConstant: Self.buttonSide),

            // Edge to edge under the header: the rules count the page's height from there to the panel's bottom
            webView.topAnchor.constraint(equalTo: strip.bottomAnchor),
            webView.leadingAnchor.constraint(equalTo: root.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            webView.bottomAnchor.constraint(equalTo: root.bottomAnchor),
        ])
        panel.contentView = root
        applyLook()
    }

    /// Outline and accents of the panel: the explainer's dark green (to stay legible over `#161b22`),
    /// stronger with "Increase contrast". Called when the panel is made and when a display setting changes.
    func applyLook() {
        panel.appearance = hudDarkAppearance
        let accentColour = explainDarkAccent
        root.layer?.borderColor = accentColour.resolvedCG(for: hudDarkAppearance)
        root.layer?.borderWidth = surfaceBorderWidth
        rule.layer?.backgroundColor = CodePreviewPalette.rule.resolvedCG(for: hudDarkAppearance)
        repoRefLabel.textColor = CodePreviewPalette.muted
        icon.contentTintColor = accentColour
        linesControl.colour = accentColour
        pinButton.activeTint = accentColour
    }

    // MARK: showing

    /// Show `content` at `frame`: the header at once, the code as soon as the page has drawn it.
    ///
    /// The panel is on screen before its page has drawn: a page that is out of sight is not painted
    /// by WebKit and has no size to scroll in, so a panel that waited for its page would show the
    /// rows of the file it showed before for a moment. Until the page has painted, the code's place
    /// is the empty dark background the page paints itself.
    ///
    /// @param content - What to show.
    /// @param frame - Where, on screen.
    /// @param forward - True to come in front on the desktop the reader is looking at (a preview
    ///   that follows a link); false to stay where it is among the windows (a notice whose code arrived).
    func present(_ content: CodePreviewContent, at frame: NSRect, forward: Bool) {
        self.content = content
        // A drag in the file shown before ends with it (the page says so too, for the redraw)
        isDragging = false
        dragButtonUpSince = nil
        selection.reset()
        terminationsForRequest = 0
        shownWatchdog?.cancel()
        shownWatchdog = nil
        panel.title = content.link.path
        panel.setAccessibilityTitle(content.link.path)
        pathControl.text = content.link.path
        pathControl.toolTip = "\(content.link.path) — GitHub で開く（\(content.link.owner)/\(content.link.repo) @ \(content.link.ref.prefix(12))）"
        repoRefLabel.stringValue = "\(content.link.owner)/\(content.link.repo)@\(content.link.ref.prefix(7))"
        let hasCode = content.notice == nil
        linesControl.text = codeLinesLabel(content.link.lines)
        linesControl.isHidden = content.link.lines == nil
        linesControl.isInteractive = hasCode
        linesControl.help = hasCode ? "リンクの行に戻る" : ""
        linesControl.toolTip = hasCode ? "リンクの行に戻る" : nil
        // The copy button: no feedback of the file shown before, what this one copies, and what it says it copies
        copyButton.endFlash()
        copyable = copyText(text: content.text, lines: content.link.lines, isNotice: content.notice != nil)
        let copyName = copyLabel(lines: content.link.lines, fileLines: codeLineCount(content.text))
        copyBaseLabel = copyName
        copyButton.toolTip = copyToolTip(baseLabel: copyName, hasSelection: false)
        copyButton.setAccessibilityLabel(copyName)
        showCopyButton(copyable != nil)
        isDrawn = false
        webView.alphaValue = 0
        place(frame)

        requestID += 1
        let lines: Any = content.marked.map { [$0.lowerBound, $0.upperBound] } ?? NSNull()
        let valuesPayload: Any = content.values.isEmpty
            ? NSNull()
            : content.values.keys.sorted().map { [$0, content.values[$0] ?? ""] as [Any] }
        let noticeValue: Any = content.notice ?? NSNull()
        let noteValue: Any = (content.isValuesNote ? nil : content.note) ?? NSNull()
        let sourceValue: Any = content.valueSource?.rawValue ?? NSNull()
        let object: [String: Any] = [
            "id": requestID, "path": content.link.path, "text": content.text, "lines": lines,
            "open": [content.open.lowerBound, content.open.upperBound],
            "notice": noticeValue,
            "note": noteValue,
            "values": valuesPayload,
            "source": sourceValue,
        ]
        request = JSONSerialization.isValidJSONObject(object)
            ? (try? JSONSerialization.data(withJSONObject: object)).flatMap { String(data: $0, encoding: .utf8) }
                .map { "window.dwCode && dwCode(\($0))" }
            : nil

        // Concealed before it is ordered in: a preview that opens while the HUD is hidden never shows
        panel.setConcealed(exists(mirrorSuspendPath))
        if forward || !panel.isVisible { panel.orderFrontOnActiveSpace() }
        send()
    }

    /// Show the copy button, or hide it and let the grip reach the pin.
    ///
    /// @param shown - False when there is nothing to copy: the button is then neither on screen nor in
    ///   the accessibility tree.
    private func showCopyButton(_ shown: Bool) {
        copyButton.isHidden = !shown
        copyButton.setAccessibilityElement(shown)
        // The constraint that goes is let go first: the two together cannot both hold
        NSLayoutConstraint.deactivate(shown ? [gripToPin] : [gripToCopy])
        NSLayoutConstraint.activate(shown ? [gripToCopy] : [gripToPin])
    }

    /// Move or resize the panel without that counting as a drag by the reader.
    func place(_ frame: NSRect) {
        guard isValidPanelFrame(frame) else { return }
        placedOrigin = frame.origin
        panel.setFrame(frame, display: true)
        panel.invalidateShadow()
    }

    /// Hand the content to the page, loading the page first when it is not there.
    private func send() {
        guard let request else { return }
        armShownWatchdog(for: requestID)
        switch page {
        case .ready:
            webView.evaluateJavaScript(request)
        case .loading:
            // Sent when the page has loaded
            break
        case .none:
            page = .loading
            // Read access to the whole folder: the page loads highlight.js from `vendor/`
            webView.loadFileURL(URL(fileURLWithPath: codePagePath), allowingReadAccessTo: URL(fileURLWithPath: explainDir, isDirectory: true))
        }
    }

    /// Close a wedged load if `{type: "shown"}` never arrives within {@link shownWait}.
    private func armShownWatchdog(for id: Int) {
        shownWatchdog?.cancel()
        let item = DispatchWorkItem { [weak self] in
            guard let self, id == self.requestID, self.content != nil, !self.isDrawn else { return }
            self.pageFailed()
        }
        shownWatchdog = item
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.shownWait, execute: item)
    }

    /// The page has the content in its document: show the code once the page has painted it.
    private func reveal(_ id: Int) {
        shownWatchdog?.cancel()
        shownWatchdog = nil
        let lift = { [weak self] in
            guard let self, id == self.requestID, self.content != nil, !self.isDrawn else { return }
            self.isDrawn = true
            self.webView.alphaValue = 1
        }
        // Two animation frames of the page: the first paints the new rows, by the second they are on screen
        webView.callAsyncJavaScript("await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))",
                                    arguments: [:], in: nil, in: .page) { _ in lift() }
        // A page that paints nothing now (its window is covered, the display sleeps) is not waited for
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.paintWait) { lift() }
    }

    /// Take the panel off the screen and empty it; it is spare from here.
    func dismiss() {
        content = nil
        copyable = nil
        copyBaseLabel = ""
        terminationsForRequest = 0
        shownWatchdog?.cancel()
        shownWatchdog = nil
        panel.title = ""
        panel.setAccessibilityTitle("")
        repoRefLabel.stringValue = ""
        // No timer of the copy button outlives what the panel showed
        copyButton.endFlash()
        request = nil
        // An answer of the page that is still on its way belongs to nothing now
        requestID += 1
        isDrawn = false
        isDragging = false
        dragButtonUpSince = nil
        setPinned(false)
        selection.reset()
        panel.orderOut(nil)
        // The page lets go of the file: a spare panel holds no megabyte of text
        if page == .ready {
            webView.evaluateJavaScript("window.dwCode && dwCode({ id: 0, path: '', text: '', lines: null, open: [1, 1], notice: ['', ''], note: null, values: null, source: null })")
        }
    }

    func setPinned(_ pinned: Bool) {
        isPinned = pinned
        pinButton.isActive = pinned
        pinButton.state = pinned ? .on : .off
        let label = pinned ? Self.unpinLabel : Self.pinLabel
        pinButton.toolTip = label
        pinButton.setAccessibilityLabel(label)
        pinButton.setAccessibilityValue(NSNumber(value: pinned))
    }

    /// Out of the way while `dw click-xy` clicks, and while the reader has hidden the HUD. Called on every refresh tick.
    func refresh() {
        guard content != nil else { return }
        panel.setConcealed(exists(mirrorSuspendPath))
    }

    func applyZoom(_ zoom: CGFloat) { webView.pageZoom = zoom }

    /// Run a script in the preview's page.
    ///
    /// @param completion - Called with the script's value (nil when it failed).
    func evaluate(_ script: String, completion: ((Any?) -> Void)? = nil) {
        webView.evaluateJavaScript(script) { value, _ in completion?(value) }
    }

    /// End the selection drag the page reports, whose release never reached the page: the page stops
    /// its drag loop (`dwEndDrag('nobutton')`) and says so, the panel forgets the drag at once, and the
    /// web view is handed a release at the pointer's place. WebKit still holds the reader's press, whose
    /// release it never got either: that release ends it as the reader's own would have. Its selection
    /// drag ends and the selection stays as dragged (in the VM on 2026-12-08 the selection had the same
    /// length at the release, right after it and 0.4 s later), and its selection autoscroll ends, which
    /// runs while the pointer is outside the view, and over the scroll bars' strips when they show
    /// always (a Mac with a mouse only, or the setting), and would scroll on until the next mouse event.
    /// Pins nothing: only a release the page hears while the panel still has the drag does. Called by
    /// {@link CodePreviews} once the primary button has been up 0.3 s ({@link dragReleaseLost}).
    ///
    /// @param point - Where the pointer is on screen ({@link CodePreviews.pointer}).
    /// Advance this drag's lost-release clock and say whether 0.3 s have passed since the primary button
    /// was first seen up. Called by {@link CodePreviews.endLostDrags} on every tick while dragging.
    func isDragLost(buttonDown: Bool, now: TimeInterval) -> Bool {
        guard isDragging else {
            dragButtonUpSince = nil
            return false
        }
        let wasButtonUp = dragButtonUpSince != nil
        let lost = stepLostDrag(buttonUpSince: &dragButtonUpSince, buttonDown: buttonDown, now: now)
        if !wasButtonUp && dragButtonUpSince != nil {
            // Stop scrolling on first sight of button-up while keeping the 0.3 s window for a real release
            pauseDragScroll()
        }
        return lost
    }

    func endLostDrag(at point: NSPoint) {
        guard isDragging else { return }
        // Forgotten before the page can answer: the end it reports for the release below ('up') finds no drag here, and pins nothing
        isDragging = false
        dragButtonUpSince = nil
        evaluate("window.dwEndDrag && dwEndDrag('nobutton')")
        // It ends the press WebKit still holds, as the reader's release would have; a click WebKit may send for it
        // does nothing, because the page listens for none, and the page's mouseup finds no drag of its own
        guard let release = NSEvent.mouseEvent(with: .leftMouseUp, location: panel.convertPoint(fromScreen: point), modifierFlags: [],
                                               timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: panel.windowNumber,
                                               context: nil, eventNumber: 0, clickCount: 1, pressure: 0) else { return }
        webView.mouseUp(with: release)
    }

    /// Stop the page's drag scroll loop immediately when the HUD first sees the primary button up.
    func pauseDragScroll() {
        guard isDragging else { return }
        evaluate("window.dwStopDragScroll && dwStopDragScroll()")
    }

    @objc private func pinTapped() { onPin?(self) }
    @objc private func closeTapped() { onClose?(self) }

    /// The copy button was pressed: the code goes on the clipboard, and for 1.2 s the button shows, and
    /// its tooltip says, whether it went there ({@link CopyFeedback}). A failure keeps its tooltip until
    /// the next press or another file so looking back later still shows it failed. Its accessibility label
    /// still names what a press copies, and VoiceOver is told the result once.
    @objc private func copyTapped() {
        guard let copyable else { return }
        let feedback = CopyFeedback(wrote: onCopy?(copyable) ?? false)
        // The checkmark in the explainer's dark accent; the triangle of a failure in the system's yellow
        copyButton.flash(symbol: feedback.symbol, tint: feedback == .copied ? explainDarkAccent : .systemYellow, toolTip: feedback.label,
                         seconds: CopyFeedback.seconds, keepToolTip: feedback == .failed)
        onAnnounce?(feedback.label)
    }

    // MARK: window and page

    /// A move the HUD did not make is the reader's drag: the preview stays where they put it.
    func windowDidMove(_ notification: Notification) {
        guard content != nil, let placed = placedOrigin else { return }
        guard abs(panel.frame.minX - placed.x) > 1 || abs(panel.frame.minY - placed.y) > 1 else { return }
        placedOrigin = panel.frame.origin
        onDragged?(self)
    }

    /// The preview's page is `code.html` alone: never navigate to another local page or remote URL.
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else { decisionHandler(.cancel); return }
        decisionHandler(isAllowedCodePreviewURL(url, codePagePath: codePagePath) ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        page = .ready
        send()
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { pageFailed() }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { pageFailed() }

    /// The page's process ended: reload up to the per-request cap, then close so a crashing file cannot loop forever.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        page = .none
        // The page that reported the drag and selection is gone and will never report their end
        isDragging = false
        dragButtonUpSince = nil
        selection.reset()
        shownWatchdog?.cancel()
        shownWatchdog = nil
        guard content != nil else { return }
        terminationsForRequest += 1
        if shouldReloadAfterTermination(count: terminationsForRequest) {
            send()
        } else {
            pageFailed()
        }
    }

    /// Without its page a preview has nothing to show: it closes, and the link opens GitHub as before.
    private func pageFailed() {
        shownWatchdog?.cancel()
        shownWatchdog = nil
        page = .none
        if content != nil { onClose?(self) }
    }

    /// The page reports that it has drawn a file (`{type: "shown", id}`), what is selected in it, and
    /// when a selection drag in its code starts and ends (`{type: "drag", active, …}`).
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
        switch type {
        case "selection":
            let reported = body["text"] as? String ?? ""
            selection.update(text: reported)
            if copyable != nil, !copyButton.hasFlashToolTip {
                copyButton.toolTip = copyToolTip(baseLabel: copyBaseLabel, hasSelection: !reported.isEmpty)
            }
        case "drag":
            // Drop any press or release still queued from a file drawn before the current one
            guard content != nil, codePreviewMessageID(body["id"]) == requestID else { return }
            // What the page says is data: anything but a true `active` ends the drag
            let wasDragging = isDragging
            isDragging = (body["active"] as? Bool) == true
            dragButtonUpSince = nil
            // A drag begins: an activation or a click elsewhere from now on keeps Command-C from its release
            if isDragging { selection.dragBegan() }
            // Only a release ends a drag the way a reader lets go of a selection; a redraw or a lost release does not
            guard wasDragging, !isDragging, body["reason"] as? String == "up" else { return }
            // Where the button was let go, on screen; a place no page can hold is none (the HUD then reads the pointer)
            let place = codePreviewReleasePlace(x: body["x"], y: body["y"])
                .flatMap { webView.screenRect(ofPage: NSRect(origin: $0, size: .zero))?.origin }
            onRelease?(self, CodePreviewRelease(selected: (body["selected"] as? Bool) == true, place: place, text: body["text"] as? String))
        case "shown":
            guard content != nil, codePreviewMessageID(body["id"]) == requestID else { return }
            reveal(requestID)
        default:
            break
        }
    }
}

/// The code previews of the HUD: at most one that follows the pointer and four that are pinned.
///
/// Why it exists: one place decides which panel shows which link. The rules are
/// {@link CodePreviewHover} (when) and {@link codePreviewFrame} (where); this class feeds them what
/// the explainer's page says about the pointer and applies their answers to the panels. Created and
/// owned by {@link HUD}, which calls {@link CodePreviews.tick} on its fast timer and
/// {@link CodePreviews.refresh} on every refresh tick.
final class CodePreviews {
    /// Where the pointer is on screen.
    ///
    /// Why it is a property: the preview check (hud-tests/preview) replaces it and {@link CodePreviews.clock},
    /// as the acting check replaces {@link HUD.actingClock}, so a rest of 0.3 s is stepped exactly
    /// instead of timed on a busy machine, and the user's own pointer plays no part.
    var pointer: () -> NSPoint = { NSEvent.mouseLocation }
    /// The clock of the previews, in seconds.
    var clock: () -> TimeInterval = { ProcessInfo.processInfo.systemUptime }
    /// The mouse buttons held down now, as `NSEvent.pressedMouseButtons` counts them (1 is the primary).
    ///
    /// Why it is a property: the preview check replaces it, as it replaces {@link CodePreviews.pointer},
    /// so that a selection drag it hands the web view holds the button without the user's mouse.
    /// Read by {@link CodePreviews.tick} beside the page's own report of a drag.
    var buttons: () -> Int = { NSEvent.pressedMouseButtons }
    /// Opens a link in the browser. A property so that a check opens nothing.
    var open: (URL) -> Void = { NSWorkspace.shared.open($0) }
    /// The pasteboard the copy buttons write to: the system's clipboard.
    ///
    /// Why it is a property: the preview check passes a pasteboard of its own
    /// (`NSPasteboard.withUniqueName()`), so its copy cases never write the user's clipboard. Written
    /// by {@link CodePreviews.copyToClipboard} as the HUD ships it.
    var pasteboard: NSPasteboard = .general
    /// Puts a text on {@link CodePreviews.pasteboard} as plain text, and says whether it took it. Used by
    /// the copy button of every preview.
    ///
    /// Why it is a property: the preview check passes one that fails, to see what a refused write shows.
    lazy var copyToClipboard: (String) -> Bool = { [weak self] text in
        guard let board = self?.pasteboard else { return false }
        return replaceClipboard(
            prepare: {
                let item = NSPasteboardItem()
                return item.setString(text, forType: .string) ? [item] : nil
            },
            snapshot: {
                let items: [NSPasteboardItem] = (board.pasteboardItems ?? []).compactMap { existing in
                    let copy = NSPasteboardItem()
                    var kept = false
                    for type in existing.types {
                        // Skip file-promise flavors so copying code never triggers another app's file export
                        guard !type.rawValue.hasPrefix("com.apple.pasteboard.promised-"),
                              type.rawValue != "NSFilesPromisePboardType",
                              type.rawValue != "Apple files promise pasteboard type",
                              let data = existing.data(forType: type) else { continue }
                        copy.setData(data, forType: type)
                        kept = true
                    }
                    return kept ? copy : nil
                }
                return items.isEmpty ? nil : items
            },
            clear: { board.clearContents() },
            write: { board.writeObjects($0) }
        )
    }
    /// Says a line to VoiceOver (what a press of a copy button did). Set by the HUD to its own
    /// {@link HUD.announce}; says nothing until then.
    var announce: (String) -> Void = { _ in }
    /// False in the preview check, which presses the button itself ({@link CodePreviews.mouseDown}):
    /// a click the user makes in another app while the check runs then closes nothing.
    var hearsClicks = true
    /// A preview's selection changed what Command-C may copy (see {@link HUD.updateCopyHotKey}).
    var onSelectionChange: (() -> Void)?
    /// Topmost window number at a screen point: a point inside a covered preview does not count as on it.
    var topWindowAt: (NSPoint) -> Int = { NSWindow.windowNumber(at: $0, belowWindowWithWindowNumber: 0) }
    /// The area of a screen a preview may take: {@link HUD.usableFrame}, handed over by the HUD at
    /// launch. The whole screen until then.
    var usableFrame: (NSScreen) -> NSRect = { $0.frame }

    private weak var explainer: Explainer?
    /// Every panel made so far, in use or spare: five at most.
    private(set) var panels: [CodePreviewPanel] = []
    /// The preview that follows the pointer.
    private(set) var unpinned: CodePreviewPanel?
    /// The pinned previews, the one pinned first at the front.
    private(set) var pinned: [CodePreviewPanel] = []
    /// The code link the explainer's page last said is under the pointer, with its place on screen.
    private(set) var link: (CodeLink, CGRect)?
    private var hover = CodePreviewHover()
    /// Hears a mouse-down in any app while there is a preview that such a click closes.
    private let clickWatcher = OutsideClickWatcher()
    /// True while every surface is out of sight (`dw click-xy` clicks, or the reader hid the HUD).
    private var isConcealed = false
    /// The explainer's page and whether its panel was wanted, at the last change it reported.
    private var lastPage = 0
    private var wasWanted = false

    /// The selections of the previews, for Command-C.
    var selections: [PageSelection] { panels.map(\.selection) }

    /// Listen to the explainer: which link its page has under the pointer, and when its page or its panel changes.
    func attach(to explainer: Explainer) {
        self.explainer = explainer
        explainer.onCodeLink = { [weak self] href, rect, values, source in
            self?.linkChanged(href: href, rect: rect, values: values, source: source)
        }
        explainer.onChange = { [weak self] pageLoaded in self?.explainerChanged(pageLoaded: pageLoaded) }
        explainer.onCleared = { [weak self] in self?.closeAll() }
    }

    /// The explainer's page said which link is under the pointer.
    ///
    /// What the page says is data: the `href` is read by {@link parseCodeLink}, which refuses
    /// everything but a file on github.com, and any optional `values` / `source` are validated by
    /// {@link parseCodeLinkValues} before they reach a preview.
    ///
    /// @param href - The link's `href` as the page wrote it; nil when the pointer is on no link.
    /// @param rect - The link's box on screen.
    /// @param values - Optional `[[row, text], ...]` debugger-style values from the page.
    /// @param source - Optional `"run" | "test" | "example"` provenance string from the page.
    func linkChanged(href: String?, rect: CGRect, values: Any? = nil, source: Any? = nil) {
        guard settings.isOn("explain.codePreview"), let href, let parsed = parseCodeLink(href) else {
            link = nil
            return
        }
        let validated = parseCodeLinkValues(values: values, source: source)
        link = (parsed.withValues(validated.values, source: validated.source), rect)
    }

    /// One step of the fast timer: show the code of the link the pointer rests on, close the preview it
    /// left, end a selection drag whose release never reached its page, and end a selection's
    /// ownership of Command-C 10 s after the release that gave it.
    func tick() {
        // A selection let go outside its preview owns Command-C for 10 s: the HUD hears when they are over
        for panel in panels { panel.selection.expireCopyAfterRelease() }
        endLostDrags()
        keepHeadersInSight()
        guard settings.isOn("explain.codePreview") else { return }
        // While the surfaces are out of sight nothing shows and nothing closes; the waits start over afterwards
        guard !isConcealed else {
            _ = hover.step(now: clock(), point: pointer(), link: nil, unpinned: nil, pinned: [])
            return
        }
        let pt = pointer()
        let following = unpinned.flatMap { panel in panel.link.map { (panel.panel.frame, $0) } }
        let isCovered = unpinned.map { panel in
            panel.panel.frame.contains(pt) && topWindowAt(pt) != panel.panel.windowNumber
        } ?? false
        // A selection drag in any preview (unpinned or pinned), as its page reported it, while the primary
        // button has stayed down: a drag out of a pinned preview holds hover off, and a lost end cannot hold it
        let held = panels.contains(where: \.isDragHeld) && buttons() & 1 == 1
        switch hover.step(now: clock(), point: pt, link: link, unpinned: following, pinned: pinned.compactMap(\.link),
                          held: held, isCovered: isCovered) {
        case .none: break
        case let .show(link, anchor): show(link, anchor: anchor)
        case .closeUnpinned: closeUnpinned()
        }
    }

    /// Move a pinned preview whose header lies above the top of the HUD's usable frame down to it.
    ///
    /// Why it exists: in Default Layout the Status bar lies under the menu bar, and a pinned preview
    /// dragged up, or pinned there before the layout was chosen, had its header (path, copy, pin,
    /// close) under the bar. Only the top edge moves, and only while no button is held: a drag the
    /// reader still holds is theirs, and the preview drops under the bar when it is let go. Called on
    /// every tick.
    private func keepHeadersInSight() {
        // A held button is a drag (or a selection) still going on
        guard buttons() & 1 == 0 else { return }
        for panel in pinned {
            let frame = panel.panel.frame
            guard let screen = panel.panel.screen ?? NSScreen.main else { continue }
            let top = usableFrame(screen).maxY
            // Only a header above the usable frame's top is moved: one inside it stays where the reader put it
            guard frame.maxY > top + CGFloat(LayoutRule.tolerance) else { continue }
            panel.place(NSRect(x: frame.minX, y: top - frame.height, width: frame.width, height: frame.height))
        }
    }

    /// End the selection drags whose release never reached their page: the primary button has been up
    /// 0.3 s ({@link dragReleaseLost}) while a page still reports a drag, which would scroll on toward
    /// the edge the pointer was last near, the page's loop and WebKit's own autoscroll both. Each panel
    /// ends its page's drag and hands its web view a release at the pointer's place
    /// ({@link CodePreviewPanel.endLostDrag}). Called on every tick.
    private func endLostDrags() {
        let dragging = panels.filter(\.isDragging)
        guard !dragging.isEmpty else { return }
        let down = buttons() & 1 == 1
        let now = clock()
        for panel in dragging where panel.isDragLost(buttonDown: down, now: now) {
            panel.endLostDrag(at: pointer())
        }
    }

    /// Conceal the previews with the other surfaces, and give a notice its code once `dw` has read it.
    /// Called on every refresh tick.
    func refresh() {
        isConcealed = hudHidden || exists(mirrorSuspendPath)
        for panel in panels {
            guard let content = panel.content else { continue }
            panel.refresh()
            // `dw` may still have been reading when the reader came to the link: the index is read again
            guard content.mayArrive else { continue }
            let next = Self.content(for: content.link, anchor: content.anchor)
            if next.notice != content.notice { panel.present(next, at: frame(for: next, in: panel), forward: false) }
        }
    }

    /// The explainer loaded a page, or its panel was shown or put away.
    ///
    /// @param pageLoaded - True when a page was loaded (another one, or the same one written again).
    func explainerChanged(pageLoaded: Bool) {
        guard let explainer else { return }
        let page = explainer.shown
        let wanted = page > 0 && settings.isOn("explain.visible")
        if page == 0 {
            // The pages were cleared: nothing of them stays
            if lastPage != 0 { closeAll() }
            link = nil
        } else if pageLoaded || (wasWanted && !wanted) {
            // The link the pointer was on is gone with its page; what the reader pinned stays
            link = nil
            closeUnpinned()
        }
        lastPage = page
        wasWanted = wanted
    }

    /// The "explain.codePreview" setting changed: switched off, every preview closes; switched on, recheck the link under the pointer.
    func settingChanged() {
        if settings.isOn("explain.codePreview") {
            explainer?.evaluate("window.dwRecheckCodeLink && dwRecheckCodeLink()")
            return
        }
        link = nil
        closeAll()
    }

    /// The zoom of the reading surfaces changed: pinned previews keep their top-left corner; an unpinned
    /// preview is re-placed so zooming never covers the link it follows.
    func applyZoom() {
        let zoom = CGFloat(settings.value("explain.zoom"))
        for panel in panels {
            panel.applyZoom(zoom)
            guard let content = panel.content else { continue }
            if panel.isPinned {
                let visible = (panel.panel.screen ?? NSScreen.main).map(usableFrame) ?? panel.panel.frame
                let size = codePreviewSize(rows: content.rows, zoom: zoom, visible: visible, room: panel.panel.frame.width, minRows: content.minRows)
                panel.place(codePreviewResized(panel.panel.frame, to: size, visible: visible))
            } else {
                panel.place(frame(for: content, in: panel))
            }
        }
    }

    func applyLook() { for panel in panels { panel.applyLook() } }

    /// A mouse button went down somewhere, in any app: outside the preview that follows the pointer, that closes it.
    /// Concealed previews (`dw click-xy`, hidden HUD) are never closed by clicks performed while out of sight.
    func mouseDown() {
        guard !isConcealed, !hudHidden, !exists(mirrorSuspendPath),
              let panel = unpinned, !panel.panel.frame.contains(pointer()) else { return }
        close(panel)
    }

    func closeUnpinned() {
        if let panel = unpinned { close(panel) }
    }

    func closeAll() {
        for panel in panels where panel.content != nil { close(panel) }
    }

    // MARK: showing and pinning

    /// Read what a link's preview shows from what `dw explain` kept: the file, or why there is none.
    ///
    /// The index and the file are read anew each time, both small. The file's name comes from the
    /// index and is taken only in the form `dw` gives it ({@link codeEntry}), so nothing outside
    /// `explain/code/files/` is read.
    ///
    /// @param link - The link the pointer rests on.
    /// @param anchor - Its box on screen.
    /// @returns The file opened at its linked lines, or the notice for its status.
    static func content(for link: CodeLink, anchor: CGRect) -> CodePreviewContent {
        func notice(_ status: String?) -> CodePreviewContent {
            CodePreviewContent(link: link, anchor: anchor, text: "", open: 1...2, marked: nil,
                               notice: [CodePreviewNotice.first(status: status), CodePreviewNotice.second], note: nil,
                               isValuesNote: false, values: [:], valueSource: nil,
                               mayArrive: CodePreviewNotice.mayArrive(status: status))
        }
        switch codeEntry(key: link.key, index: readPlainFile(atPath: codeIndexPath, maxBytes: 4_194_304)) {
        case .absent:
            return notice(nil)
        case let .unreadable(status):
            return notice(status)
        case let .ok(file):
            // The index says the file was kept: one that is gone, non-regular, too large or no text reads as not read
            guard let data = readPlainFile(atPath: "\(codeFilesDir)/\(file)", maxBytes: codeFileLimit), !data.isEmpty,
                  let raw = String(data: data, encoding: .utf8) else { return notice("unread") }
            let fileLines = codeLineCount(raw)
            if fileLines > CodePreviewLayout.maxRows {
                return CodePreviewContent(link: link, anchor: anchor, text: "", open: 1...2, marked: nil,
                                          notice: [CodePreviewNotice.tooManyRows(fileLines: fileLines), CodePreviewNotice.second],
                                          note: nil, isValuesNote: false, values: [:], valueSource: nil, mayArrive: false)
            }
            let text = maskCodeSecrets(raw)
            let noteInfo = codePreviewNote(lines: link.lines, fileLines: fileLines, values: link.values, source: link.valueSource)
            let activeValues = (noteInfo?.isValues == true) ? link.values.filter { $0.key >= 1 && $0.key <= fileLines } : [:]
            let activeSource = activeValues.isEmpty ? nil : (link.valueSource ?? .example)
            return CodePreviewContent(link: link, anchor: anchor, text: text,
                                      open: codePreviewRows(lines: link.lines, fileLines: fileLines),
                                      marked: codePreviewMarked(lines: link.lines, fileLines: fileLines), notice: nil,
                                      note: noteInfo?.text, isValuesNote: noteInfo?.isValues ?? false,
                                      values: activeValues, valueSource: activeSource, mayArrive: false)
        }
    }

    /// Show a link's code in the preview that follows the pointer, in place of what it showed.
    private func show(_ link: CodeLink, anchor: CGRect) {
        // A state folder written by an older `dw` has no page for the preview: the link opens GitHub as before
        guard exists(codePagePath) else { return }
        let content = Self.content(for: link, anchor: anchor)
        let panel = unpinned ?? sparePanel()
        unpinned = panel
        panel.present(content, at: frame(for: content, in: panel), forward: true)
        hearClicks()
    }

    /// Hear every mouse-down from here on, in any app: one outside the preview that follows the pointer closes it.
    private func hearClicks() {
        guard hearsClicks else { return }
        clickWatcher.start(isInside: { _ in false }, onOutside: { [weak self] in self?.mouseDown() })
    }

    /// Where a preview goes: beside the explainer when it follows a link, where the reader has it when it is pinned.
    private func frame(for content: CodePreviewContent, in panel: CodePreviewPanel) -> NSRect {
        let zoom = CGFloat(settings.value("explain.zoom"))
        let current = panel.panel.frame
        guard !panel.isPinned, let explainer, let visible = (explainer.panel.screen ?? NSScreen.main).map(usableFrame) else {
            let visible = (panel.panel.screen ?? NSScreen.main).map(usableFrame) ?? current
            let size = codePreviewSize(rows: content.rows, zoom: zoom, visible: visible, room: current.width, minRows: content.minRows)
            return codePreviewResized(current, to: size, visible: visible)
        }
        let beside = explainer.panel.frame
        let size = codePreviewSize(rows: content.rows, zoom: zoom, visible: visible,
                                   room: codePreviewRoom(explainer: beside, visible: visible).room, minRows: content.minRows)
        return codePreviewFrame(size: size, link: content.anchor,
                                firstLinkedRowOffset: codePreviewRowOffset(rowsAbove: content.rowsAboveLinked, zoom: zoom),
                                explainer: beside, visible: visible, taken: pinned.map(\.panel.frame),
                                minHeight: codePreviewHeight(rows: content.minRows, zoom: zoom))
    }

    /// A panel that shows nothing: one made before, or a new one.
    private func sparePanel() -> CodePreviewPanel {
        if let spare = panels.first(where: { $0.content == nil }) { return spare }
        let panel = CodePreviewPanel()
        panel.onPin = { [weak self] in self?.pinPressed($0) }
        panel.onClose = { [weak self] in self?.close($0) }
        panel.onDragged = { [weak self] in self?.pin($0) }
        panel.onOpen = { [weak self] link in
            // Rebuilt from the link's parts: never the text the page handed over
            if let url = URL(string: link.url) { self?.open(url) }
        }
        panel.onRelease = { [weak self] panel, release in self?.released(panel, release) }
        panel.onCopy = { [weak self] text in self?.copyToClipboard(text) ?? false }
        panel.onAnnounce = { [weak self] line in self?.announce(line) }
        panel.selection.onChange = { [weak self] in self?.onSelectionChange?() }
        // A selection's ownership of Command-C after a release is timed on the previews' clock, which the check holds
        panel.selection.clock = { [weak self] in self?.clock() ?? ProcessInfo.processInfo.systemUptime }
        panel.selection.pasteboard = { [weak self] in self?.pasteboard ?? .general }
        panels.append(panel)
        return panel
    }

    /// The pin of a preview was pressed: an unpinned one stays, a pinned one follows the pointer again.
    private func pinPressed(_ panel: CodePreviewPanel) {
        guard panel.isPinned else { pin(panel); return }
        // The preview that followed the pointer goes: there is one such preview at most
        closeUnpinned()
        pinned.removeAll { $0 === panel }
        panel.setPinned(false)
        unpinned = panel
        hearClicks()
    }

    /// A selection drag in a preview ended with the release of the button: let go outside the preview
    /// with text selected ({@link pinsOnRelease}), the preview that follows the pointer is pinned, and
    /// the selection owns Command-C for 10 s with the pointer where it is, in a pinned preview too
    /// ({@link PageSelection.ownCopyAfterRelease}). A release inside, or with nothing selected, changes nothing.
    /// Inside or outside is where the button was let go, as the page says, and the text the release
    /// left is the selection's at once, before the page's own report of it 60 ms later.
    ///
    /// @param release - What the page's end message says of the release.
    private func released(_ panel: CodePreviewPanel, _ release: CodePreviewRelease) {
        // Where the button was let go; the pointer only when the page gave no place it can hold
        let place = release.place ?? pointer()
        guard pinsOnRelease(inside: panel.panel.frame.contains(place), selectionEmpty: !release.selected) else { return }
        // The preview that follows the pointer is kept without evicting explicitly pinned previews
        if unpinned === panel { pin(panel, fromRelease: true) }
        // The text the release left: Command-C can copy it before the page's own report of the selection
        if let text = release.text, !text.isEmpty { panel.selection.update(text: text) }
        // Copying is why the selection is kept: Command-C reaches it before the pointer is back on the preview
        panel.selection.ownCopyAfterRelease()
    }

    /// Keep the preview that follows the pointer: it stays until its ✕ is pressed.
    private func pin(_ panel: CodePreviewPanel, fromRelease: Bool = false) {
        guard unpinned === panel else { return }
        unpinned = nil
        clickWatcher.stop()
        panel.setPinned(true)
        pinned.append(panel)
        // One more than the limit: the one pinned first goes (never evicted by a selection release)
        while shouldEvictOldestPin(pinnedCount: pinned.count, fromRelease: fromRelease) { close(pinned[0]) }
    }

    private func close(_ panel: CodePreviewPanel) {
        if unpinned === panel {
            unpinned = nil
            clickWatcher.stop()
        }
        pinned.removeAll { $0 === panel }
        panel.dismiss()
    }
}
