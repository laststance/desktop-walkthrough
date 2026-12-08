// Status HUD for desktop walkthroughs: shows what the agent is doing while it operates the Mac.
//
// - Status bar: translucent and click-through; drag the grip to move it, the right edge to change its
//   width, the top or bottom edge to change its height (a taller bar shows more lines of the status).
//   Beside the display notch the text leaves the notch's span empty.
//   Always-visible controls: mirror on/off, settings, and a one-click stop at the trailing end.
// - Screen border and acting label: while the agent has the Mac, a glowing blue border around every
//   screen and "Claude using Mac" beside the stop button; "Claude preparing" on the same plate,
//   without the border and the button, between two stretches of a walkthrough; a state badge in
//   their place otherwise.
// - Mirror: the conversation of the agent session with a message box; close button in its header,
//   drag the header to move, any edge to resize.
// - Settings: one registry (Settings.swift) shown as a card above the bar (SettingsCard.swift).
// - Stop: the red button on the bar, or Control-Option-Command-S from anywhere.
// - Summon Mirror: Control-Option-Command-M (configurable in settings) shows the mirror on the
//   current desktop with its message box focused; Esc gives focus back to the previous app.
// - Hide: right Command with right Option, pressed together and let go (the user can record other
//   keys in the settings), takes every surface off the screen and brings it back; the HUD keeps
//   running meanwhile.
// - Menu bar item: optional NSStatusItem (off by default, settings → ステータスバー) showing the
//   session state as a compact SF Symbol with a standard menu.
//
// The status bar never takes focus. Clicking the mirror makes the HUD the frontmost app so dictation
// tools can reach its message box; Enter or Esc gives focus back to the app that had it.
// Everything is driven by small files under <state-dir>, shared with `scripts/dw` and the mod.
//
// Files: this one holds the paths shared with `scripts/dw` and the mod, and the HUD class with its
// stored views, launch, settings, stop and lifecycle. Each surface adds its methods in a file of
// its own: Bar.swift (status bar), Mirror.swift (conversation and message box), AskPrompt.swift
// (one-click answers), SettingsCard.swift (settings UI over Settings.swift), Controls.swift
// (shared controls and the stop shortcut). Reading.swift holds the reading feedback (what was read,
// achievements, the cleared page), with Sound.swift and Effects.swift for what answers it.
// KeyCast.swift draws the keys the walkthrough sends. Border.swift shows the screen border and
// ActingLabel.swift the acting label, both while the agent has the Mac; their rules are the plain
// functions of BorderGlow.swift and ActingRules.swift. The `Layout` menu's Default Layout is applied
// here (applyLayout), by the rules of LayoutRules.swift.
import AppKit
import Carbon.HIToolbox
import QuartzCore

/// State folder shared with the `dw` script and the hud-bridge mod: argument 1, else the default.
let stateDir: String = CommandLine.arguments.count > 1 && !CommandLine.arguments[1].hasPrefix("--")
    ? CommandLine.arguments[1]
    : "\(NSHomeDirectory())/.local/state/desktop-walkthrough"
let bridgeDir = "\(stateDir)/bridge"
let statusPath = "\(stateDir)/status.txt"
/// Present while `dw click-xy` needs the mirror out of the way.
let mirrorSuspendPath = "\(stateDir)/mirror-suspend"
/// `dw stage` asks for frames here: `{"bar": [x, y, width], "explain": [x, y, width, height], "mirror": [x, y, width, height]}`
/// in screen points from the bottom-left corner. Applied once, then the file is removed.
let placeRequestPath = "\(stateDir)/place.json"
let positionPath = "\(stateDir)/hud-position"
let widthPath = "\(stateDir)/hud-width"
/// Bar height chosen by dragging its top or bottom edge (points).
let heightPath = "\(stateDir)/hud-height"
/// Frame the Status bar had when Default Layout last placed it ("x,y,width,height" in screen points):
/// a launch whose saved bar files still match this frame recomputes Default Layout for the screen it
/// starts on (so a narrower display never leaves 停止 past the right edge). Removed when dragged away.
let barLayoutPath = "\(stateDir)/hud-layout"
/// Advisory lock held across the first-launch `.kept` check, frame copies and `.applied` mark so two
/// HUDs starting at once on one state folder never race to copy frames the first already moved.
let layoutLockPath = "\(stateDir)/.layout-lock"
/// Mirror frame chosen by dragging ("x,y,width,height" in screen points).
let mirrorFramePath = "\(stateDir)/mirror-frame"
/// Where the Status bar is, for `dw stage` and `dw layout`, written by the HUD after it restored the
/// bar's frame and before its first heartbeat, then at every change of the bar's frame:
/// `{"name": "Default Layout", "pid": <the HUD's process id>, "screen": [x, y, width, height],
/// "bar": [x, y, width, height], "top": N, "primary": true}` in screen points from the bottom-left
/// corner. `top` (the bar's lower edge under the screen's top, rounded up) is there only while the
/// bar is in Default Layout; `primary` says whether its screen is the primary display.
let layoutPath = "\(stateDir)/layout.json"
/// Copies of the saved frames as they were before the first launch of a HUD with layouts applied
/// Default Layout (`hud-position`, `hud-width`, `hud-height`, `explain-frame`, `mirror-frame`,
/// `ask-position`, those that existed). They are the frames from before the first try, and once the
/// set is whole nothing writes them again. README.md says how to put them back.
let layoutBeforeDir = "\(stateDir)/layout-before"
/// Present in `layout-before/` once every copy there succeeded: a later launch keeps that set.
let layoutKeptMark = "\(layoutBeforeDir)/.kept"
/// Present in `layout-before/` once Default Layout was applied by itself: a later launch applies
/// nothing, whatever `settings.json` says (a file deleted or broken starts without `layout.applied`).
let layoutAppliedMark = "\(layoutBeforeDir)/.applied"
/// `dw ask` / `dw wait-user` write {"id","text"[,"ok","no","icon"]} here; the answer goes to askAnswerPath ("<id> ok|no").
let askPath = "\(stateDir)/ask.json"
let askAnswerPath = "\(stateDir)/ask-answer"
/// Where the user dragged the prompt ("x,y" in screen points); absent = it follows the status bar.
let askPositionPath = "\(stateDir)/ask-position"
/// Pid of the `dw` process currently waiting for the answer (absent or dead = nobody waiting).
let askWaiterPath = "\(stateDir)/ask-waiter"
let feedPath = "\(bridgeDir)/feed.jsonl"
let statePath = "\(bridgeDir)/state.json"
let inboxPath = "\(bridgeDir)/inbox.jsonl"
let controlPath = "\(bridgeDir)/control.jsonl"
/// Stop switch shared with the hud-bridge mod and the agent's shell helpers: "on" / "off"
let stopSwitchPath = "\(bridgeDir)/stop"
/// What the newest tool call of the running turn is, by the bridge mod: "skill", "waiting" or "other".
let toolClassPath = "\(bridgeDir)/tool-class"
/// Present while one or more tool calls of the owning session are executing (`{ count, class, startedAt }`).
let toolRunningPath = "\(bridgeDir)/tool-running"
/// Touched by `dw` whenever it acts on the screen (keys, clicks, windows, terminal commands)…
let actionStampPath = "\(stateDir)/activity-action"
/// …and whenever it narrates (say, step, explain, note). Their times against the tool call's tell
/// whether the walkthrough itself is what is running.
let narrationStampPath = "\(stateDir)/activity-narration"
/// Present while the person is typing in the HUD's message box: the agent's GUI steps wait
let typingPath = "\(stateDir)/typing"

func isStopOn() -> Bool {
    ((try? String(contentsOfFile: stopSwitchPath, encoding: .utf8)) ?? "").trimmingCharacters(in: .whitespacesAndNewlines) == "on"
}

func setStop(_ on: Bool) {
    try? FileManager.default.createDirectory(atPath: bridgeDir, withIntermediateDirectories: true)
    try? (on ? "on" : "off").write(toFile: stopSwitchPath, atomically: true, encoding: .utf8)
}

/// CGWindowID of the terminal window hosting the agent's chat (0 = unknown): the mirror hides while it is in front.
let claudeWindowID = CGWindowID(ProcessInfo.processInfo.environment["DW_CLAUDE_WINDOW"] ?? "") ?? 0
/// PID of the agent process at launch (0 = none). The agent CLI can restart under the same session
/// (model or effort change, update), so `dw` rewrites the current pid to `owner.pid` on every call.
let launchOwnerPID = pid_t(ProcessInfo.processInfo.environment["DW_OWNER_PID"] ?? "") ?? 0
let ownerPidPath = "\(stateDir)/owner.pid"
/// Seconds the owner may be gone before the HUD quits: long enough for a restarted agent to call `dw` again.
let ownerGraceSeconds: TimeInterval = 600
/// Written only when the user quits from the settings, so `dw` does not reopen a HUD the user closed.
let closedByUserPath = "\(stateDir)/hud-closed-by-user"
/// `dw end` creates this file to ask the HUD to quit through the same path as the settings item.
let quitRequestPath = "\(stateDir)/quit"
/// `dw start` writes the id of the walkthrough's agent-desktop session here; that session draws the cursor overlay.
let adSessionPath = "\(stateDir)/ad_session"
/// Rewritten every second: the mod and `dw` ignore the typing flag once this heartbeat is stale.
let alivePath = "\(stateDir)/hud.alive"
let pidPath = "\(stateDir)/hud.pid"
/// Present while the user has hidden the HUD with its shortcut ({@link HUD.toggleHidden}); it holds
/// the keys that bring the HUD back ("右⌥右⌘"). Read by `dw`, which tells the agent that what it
/// shows is out of sight.
let hiddenPath = "\(stateDir)/hud-hidden"

/// Option values, shared by the HUD and the settings card.
let settings = SettingsStore(stateDir: stateDir)

func exists(_ path: String) -> Bool { FileManager.default.fileExists(atPath: path) }
func mtime(_ path: String) -> Date? { (try? FileManager.default.attributesOfItem(atPath: path))?[.modificationDate] as? Date }

/// Holds the folder of the walkthrough being recorded (written by `dw start` / `dw record`).
let recordDirPath = "\(stateDir)/record_dir"

/// Add a line to the journal of the walkthrough being recorded, for events only the HUD sees
/// (a feedback button, an answer nobody was waiting for). `dw` writes the other lines.
func appendJournal(_ text: String) {
    guard let dir = (try? String(contentsOfFile: recordDirPath, encoding: .utf8))?.trimmingCharacters(in: .whitespacesAndNewlines),
          !dir.isEmpty, let handle = FileHandle(forWritingAtPath: "\(dir)/journal.md") else { return }
    let formatter = DateFormatter()
    formatter.dateFormat = "HH:mm:ss"
    handle.seekToEndOfFile()
    handle.write("- \(formatter.string(from: Date())) \(text)\n".data(using: .utf8)!)
    handle.closeFile()
}

/// Append one JSON object as a line to a bridge file the mod polls.
func appendLine(_ path: String, _ object: [String: String]) {
    try? FileManager.default.createDirectory(atPath: bridgeDir, withIntermediateDirectories: true)
    guard let data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]),
          var line = String(data: data, encoding: .utf8) else { return }
    line += "\n"
    if !exists(path) { FileManager.default.createFile(atPath: path, contents: nil) }
    if let handle = FileHandle(forWritingAtPath: path) {
        handle.seekToEndOfFile()
        handle.write(line.data(using: .utf8)!)
        handle.closeFile()
    }
}

/// Drag handle: dragging it moves the window it sits in (the grip of the bar and of each panel),
/// and the pointer shows an open hand over it.
final class DragHandle: HoverCursorView {
    override var hoverCursor: NSCursor { .openHand }
    /// Called once `performDrag` returns (the user released the mouse button).
    var onDragEnd: (() -> Void)?
    override func mouseDown(with event: NSEvent) {
        window?.performDrag(with: event)
        onDragEnd?()
    }
}

/// Prepare the app the HUD lives in and create the HUD.
///
/// Why it exists: the launch has one order (the accessory policy, the appearance, the cursor, the
/// edit menu, the activation observer, then the HUD), and two programs start a HUD: hud/main.swift,
/// and the acting check, which runs the real HUD inside its own process (hud-tests/acting). Both
/// call this, so a check never tests a HUD started another way.
///
/// @returns The HUD. The caller keeps it for as long as the app runs: the HUD's timers hold it
///   weakly, and a HUD nobody keeps shows its bar once and never refreshes.
///
/// @example
/// ```swift
/// let hud = startHUD()
/// NSApplication.shared.run()
/// ```
func startHUD() -> HUD {
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    // Follow the system's Light and Dark appearance (HIG: Dark Mode); surfaces that need to stay
    // dark (the status bar, dark TUI Mirror, Code preview) set hudDarkAppearance on their own panel.
    app.appearance = nil
    allowCursorInBackground()
    installEditMenu()
    startActivationObserver()
    return HUD()
}

/// The HUD: status bar, conversation mirror and approval prompt.
///
/// Why it exists: it is the user's window into what the agent is doing, and their controls over it.
/// Created once at launch by {@link startHUD}; timers poll the state files.
final class HUD: NSObject, NSWindowDelegate, NSTextViewDelegate {
    let agentIdentity = AgentIdentity.current
    let settingsCard = SettingsCard()
    /// Optional menu bar extra (`NSStatusItem`), enabled via the `bar.menuBarItem` toggle.
    let menuBarItem = MenuBarItemController()
    /// Delivers a system notification when a prompt card is out of sight or unanswered for a while.
    let askNotifier = AskNotifier()
    /// Seam for notification delivery (tests may override this without touching Notification Center).
    lazy var deliverAskNotification: (AskNotificationPayload) -> Void = { [unowned self] payload in
        self.askNotifier.deliver(payload)
    }
    /// Observes system Light/Dark appearance changes on `NSApp.effectiveAppearance`.
    var appearanceObserver: NSKeyValueObservation?

    // Status bar
    let panel = NSPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    let box = NSView()
    let label = StatusLabel()
    lazy var explainButton = IconButton(symbol: "book", label: "解説パネルを表示／隠す", target: self, action: #selector(toggleExplainer))
    lazy var mirrorButton = IconButton(symbol: "bubble.left.and.text.bubble.right", label: "ミラーを表示／隠す", target: self, action: #selector(toggleMirror))
    lazy var settingsButton = IconButton(symbol: "slider.horizontal.3", label: "設定", target: self, action: #selector(toggleSettings))
    /// Shown only while a question is open: shows or hides the prompt card (see {@link HUD.showAsk}).
    lazy var askButton = IconButton(symbol: "hand.raised", label: "確認の枠を表示／隠す", target: self, action: #selector(showAsk))
    /// Width of {@link HUD.askButton} and its gap to the next button: both zero while no question is open.
    var askButtonWidth: NSLayoutConstraint?
    var askButtonGap: NSLayoutConstraint?
    lazy var stopButton = StopButton(target: self, action: #selector(toggleStop))
    /// Shown in the stop button's place while the walkthrough is not acting (see {@link Activity}).
    let stateBadge = StateBadge()
    /// `"<Agent> using Mac"` on its plate, left of the stop button while the agent has the Mac (see ActingLabel.swift).
    let actingLabel = ActingLabel.acting(agentLabel: AgentIdentity.current.label)
    /// `"<Agent> preparing"` on the same plate, at the acting plate's left edge, while the agent prepares
    /// the next stretch of a walkthrough and the Mac is the user's (see {@link Activity.preparing}).
    let preparingLabel = ActingLabel.preparing(agentLabel: AgentIdentity.current.label)
    /// Compact blue ownership pill shown beside the stop button when the agent has the Mac but the
    /// full acting plate cannot show (narrow bar < ~734 pt or plate under display notch).
    let compactActingMark = CompactOwnershipMark(agentLabel: AgentIdentity.current.label)
    /// The trailing end of the bar: the plate with the stop button, or the state badge. It has one
    /// width in every state, so nothing left of it moves when the state changes (see {@link TrailingSlot}).
    let trailingSlot = NSLayoutGuide()
    /// Width of {@link HUD.trailingSlot}: set by {@link HUD.layoutBarForHeight} from the bar's width.
    var slotWidth: NSLayoutConstraint?
    /// Trailing gap from `trailingSlot` to `resizeHandle` (`-6` normally; wider to keep stop clear of a notch).
    var slotTrailingGap: NSLayoutConstraint?
    /// Gap from `settingsButton` to `divider` (`-12` normally; wider to bridge icon buttons clear of a notch).
    var controlsDividerGap: NSLayoutConstraint?
    /// True while the bar is wide enough for the acting label ({@link TrailingSlot.labelFits}).
    var actingLabelFits = false
    /// Whether the user was told that the agent has the Mac at the last refresh: a change is said to VoiceOver.
    var lastHandoff = false
    /// Pending standalone VoiceOver give-back line held briefly ({@link ActingRule.giveBackDelay}) so
    /// an incoming question (`確認：…`) replaces it instead of cutting it off mid-speech.
    var pendingGiveBack: (line: String, deadline: TimeInterval)?
    var lastActivity: Activity?
    /// `busy` of the bridge's state file: true while a turn runs, nil without a bridge.
    var modBusy: Bool?
    /// `turnId` of the running turn in `bridge/state.json` (nil when idle, absent, blank, or without a bridge):
    /// attached to stop records in `control.jsonl` and used to detect a queued turn starting within one refresh.
    var modTurnId: String?
    /// Timestamp (`at`) of the current `modTurnId` in `bridge/state.json`.
    var modTurnStartedAt: Date?
    /// Last `turnId` observed by {@link HUD.currentActivity}.
    var lastActivityTurnId: String?
    /// True when `bridge/state.json` advertises `tools: true` (Bridge writes `bridge/tool-running`).
    var modReportsTools = false
    /// When `.waiting` or `.stopped` last ended a walkthrough stretch (initialized to launch time so
    /// stale `activity-action` / `activity-narration` files from earlier runs never trigger preparing).
    var lastActivityEndedAt: Date? = Date()
    /// When `ActivityRule.step`'s output first diverged from `lastActivity` across `.thinking`/`.other`.
    var activityDiffersSince: Date?
    /// Latest observed `toolRunning` value (`nil` for older Bridge without `tools: true`).
    var lastToolRunning: Bool?
    /// Latest activity shown on `stateBadge`, so narrow-bar `.preparing` updates when tool-running changes.
    var lastBadgeActivity: Activity?
    /// When the narrow-bar `.preparing` badge's raw state first diverged from `lastBadgeActivity` across `.thinking`/`.other`.
    var badgeDiffersSince: Date?
    /// One border window per screen, shown while the agent has the Mac (see Border.swift).
    var performingBorders: [NSPanel] = []
    /// What each border window's image was built for, by the window's index; nil before its first image.
    var performingBorderImages: [BorderImageKey?] = []
    /// Opacity the border is wanted at: 1 while it shows, 0 otherwise (set by {@link HUD.updatePerformingBorder}).
    var borderTarget = 0.0
    /// Opacity the border has now; {@link HUD.stepBorderFade} moves it toward the target.
    var borderOpacity = 0.0
    /// Value of {@link HUD.actingClock} at the fade's previous step.
    var borderFadeTick: TimeInterval?
    /// Whether the HUD was hidden at the border's previous update: hiding and showing skip the fade.
    var borderHudHidden = false
    /// The clock of the acting UI, in seconds: the border's fade and the acting label read it.
    ///
    /// Why it is a property: the acting check (hud-tests/acting) replaces it and steps it by exact
    /// amounts, so a fade and a rhythm are compared exactly instead of timed on a busy machine.
    var actingClock: () -> TimeInterval = { ProcessInfo.processInfo.systemUptime }
    /// Where {@link HUD.announce} sends a line: to VoiceOver, through AppKit.
    ///
    /// Why it is a property: the acting check replaces it, so that a scratch HUD made to "act" tells
    /// nobody that Claude has their Mac, and reads what would have been said.
    lazy var speak: (String) -> Void = { [unowned self] text in
        NSAccessibility.post(element: self.panel, notification: .announcementRequested,
                             userInfo: [.announcement: text, .priority: NSAccessibilityPriorityLevel.high.rawValue])
    }
    /// Bring the Mirror forward on the active Space, activate the HUD app, and make the Mirror key.
    ///
    /// Why it is a property: the acting check replaces it so a scratch HUD never steals focus from the
    /// user's frontmost app during Stop tests, while still recording activation requests.
    lazy var activateMirror: () -> Void = { [unowned self] in
        // Move to the active desktop if open on another Space, then activate the HUD and make Mirror key
        self.mirror.orderFrontOnActiveSpace()
        NSApp.activate(ignoringOtherApps: true)
        self.mirror.makeKeyAndOrderFront(nil)
    }
    /// When the walkthrough was last seen acting, since the last wait or stop: the state holds for a
    /// moment after that, and other work after the hold is preparing (see {@link ActivityRule.step}).
    var lastPerformingAt: Date?
    /// The input the user gave last, until the agent has reacted to it (see Pending.swift).
    var pendingInput: PendingInput?
    /// Thin progress line along the bottom of the bar while an input is on its way.
    let pendingBar = CALayer()
    let divider = NSView()
    let resizeHandle = ResizeHandle()
    let barTopHandle = EdgeResizeHandle([.top])
    let barBottomHandle = EdgeResizeHandle([.bottom])
    /// True while the pointer shows a resize cursor set by the bar's polling (see updateClickThrough).
    var barEdgeHovered = false
    /// Height constraints of the bar's controls (buttons, then the divider), adjusted to the bar's height.
    var barControlHeights: [NSLayoutConstraint] = []
    let grip = DragHandle()
    let gripLabel = NSTextField(labelWithString: "⠿")
    /// Container of the bar's backdrop (`barMaterial` or `barGlass`) and `box`.
    let barContent = NSView()
    /// Material under the bar's tint: it blurs what the bar covers (see {@link makeHUDMaterial}).
    let barMaterial = makeHUDMaterial(cornerRadius: 14)
    /// Optional Liquid Glass view (`NSGlassEffectView` on macOS 26+) when `bar.liquidGlass` is on.
    var barGlass: NSView?
    /// True while the bar is currently backed by `barGlass` rather than `barMaterial`.
    var barUsesGlass = false
    /// Symbol before the status line (stopped, typing, a press on its way); empty for the agent's narration.
    let statusIcon = NSImageView()
    var statusIconWidth: NSLayoutConstraint?
    var statusIconGap: NSLayoutConstraint?
    var lastText = ""
    var lastMode = ""
    var positioned = false
    /// True while the bar is shown in Default Layout because its saved frame is off every screen
    /// (`placeStatusBar`) and nothing has saved it since: its files still hold that frame.
    var barShownForSavedFrameOffScreen = false
    /// True while the bar is tracking Default Layout (placed by Default Layout, reset, or dragged into it):
    /// a change of screens (`didChangeScreenParametersNotification`) recomputes Default Layout for the new
    /// display instead of leaving the bar at its old frame.
    var barInDefaultLayout = false
    /// Suppresses `windowDidMove` writes while the HUD itself repositions the bar or the mirror.
    var suppressBarMoveSave = false
    var suppressMirrorMoveSave = false
    /// True at a launch whose copies into `layout-before/` failed: placing the bar then writes none of its
    /// files, so the copies the next launch makes are the frames an earlier version saved.
    var framesOwed = false
    /// What the last `layout.json` said, with whether the bar was in the layout then: a difference
    /// means the file is written again ({@link HUD.writeLayoutFile}).
    var layoutWritten: LayoutRecord?
    /// When the status line began to say that Default Layout was applied at this first launch, on the
    /// HUD's clock, and the time `status.txt` was last written then: a narration written after it
    /// takes the line back sooner ({@link HUD.layoutNoticeLine}).
    var layoutNotice: (since: TimeInterval, statusStamp: Date?)?
    /// Active surface-move animation count: > 0 while a chosen layout moves the surfaces so the prompt
    /// card's own placing waits and `windowDidMove` does not mistake a step of the move for a drag.
    private var movingSurfacesCount = 0
    var isMovingSurfaces: Bool { movingSurfacesCount > 0 }

    // Mirror
    // Not .nonactivatingPanel: clicking the mirror must make the HUD the frontmost app, or dictation tools
    // (which insert into the frontmost app's focused element) cannot reach the message box
    let mirror = KeyablePanel(contentRect: .zero, styleMask: [.borderless], backing: .buffered, defer: false)
    let mirrorTitle = NSTextField(labelWithString: "⠿ \(AgentIdentity.current.app)")
    let mirrorRoot = NSView()
    /// Material under the conversation and the mirror's colour over it (see {@link HUD.applyMirrorOpacity}).
    let mirrorMaterial = makeHUDMaterial(cornerRadius: surfaceCornerRadius)
    let mirrorTint = NSView()
    let mirrorGrip = DragHandle()
    lazy var closeButton = IconButton(symbol: "xmark", label: "ミラーを閉じる", pointSize: 12, target: self, action: #selector(closeMirror))
    let mirrorHandles: [EdgeResizeHandle] = [
        EdgeResizeHandle([.left]), EdgeResizeHandle([.right]), EdgeResizeHandle([.top]), EdgeResizeHandle([.bottom]),
        EdgeResizeHandle([.left, .top]), EdgeResizeHandle([.right, .top]), EdgeResizeHandle([.left, .bottom]), EdgeResizeHandle([.right, .bottom]),
    ]
    let busyLabel = NSTextField(labelWithString: "")
    let scroll = NSScrollView()
    let textView = FeedTextView()
    let input = MessageField()
    let sendButton = NSButton(title: "送信", target: nil, action: nil)
    lazy var zoomIn = IconButton(symbol: "plus", label: "文字を大きく", pointSize: 12, target: self, action: #selector(zoomInTapped))
    lazy var zoomOut = IconButton(symbol: "minus", label: "文字を小さく", pointSize: 12, target: self, action: #selector(zoomOutTapped))
    let zoomLabel = NSTextField(labelWithString: "")
    var feedStamp: Date?
    /// The Mirror's page: the conversation drawn the way Claude Code's terminal draws it, with its
    /// Input box (see MirrorPage.swift). It takes the place of the feed and the message box whenever
    /// the page and the Bridge's Transcript are both there.
    let mirrorPage = MirrorPage()
    /// The app the user came from when the page's Input box took the keyboard: it gets the keyboard back.
    var mirrorPreviousApp: NSRunningApplication?
    /// Keys of long tool entries the user expanded (like an open <details>), kept while the HUD runs.
    var expandedEntries = Set<String>()
    var zoom: CGFloat { CGFloat(settings.value("mirror.zoom")) }

    // Explainer (dw explain): long-form pages, see Explainer.swift
    let explainer = Explainer()
    // Note popup (dw note): a short explanation beside what it explains, see Note.swift
    let notePopup = NotePopup()
    // Code previews: the code a link on an explainer page points at, beside the explainer, see CodePreview.swift
    let codePreviews = CodePreviews()
    // Reading feedback, see Reading.swift: what was read, the sounds that answer it, the layer that celebrates it
    let reading = ReadingStore()
    let sounds = SoundPlayer()
    let effects = Effects()
    // Key display (dw press, dw keycast): the keys the walkthrough sends, see KeyCast.swift
    let keyCast = KeyCast()

    // Approval prompt (dw ask)
    let askPanel = AskPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    let askLabel = NSTextField(wrappingLabelWithString: "")
    /// Symbol before the question (a question mark, a raised hand); hidden when `dw` gave another icon.
    let askIcon = NSImageView()
    /// The question as the session is told about it: its icon as text, then the words.
    var askQuestion = ""
    let askOK = CapsuleButton(style: .primary)
    let askNo = CapsuleButton(style: .secondary)
    /// Feedback buttons of the current question (`--button`): a press sends its label to the agent and leaves the question open.
    let askExtras = NSStackView()
    var askExtraLabels: [String] = []
    /// The card's background: dragging moves the prompt; clicking a parked strip opens it in full.
    let askGrip = AskGrip()
    let askGripMark = NSTextField(labelWithString: "⠿")
    /// Size the card needs for the current question (see `layoutAsk`).
    var askSize = NSSize(width: 420, height: 58)
    var askID = ""
    /// The icon `dw` gave the open question: "🙋" for a hand-over (read this, do this), "❓" for an approval.
    var askIconText = "❓"
    var askStamp: Date?
    /// Origin the HUD last gave the prompt: a different origin later means the user dragged it.
    var askPlacedOrigin: NSPoint?
    /// Last saved `ask-position` that resolved to an unparked card on screen: if a taller question arrives
    /// for that same saved origin and pushes its top edge above the screen, it grows downward under the
    /// usable top instead of suddenly parking at the top edge.
    var askUnparkedOrigin: NSPoint?
    /// True while the saved prompt position is parked partly off-screen at an edge.
    var askParked = false
    /// True while a prompt parked off-screen is shown in full because the pointer is on it.
    var askRevealed = false
    /// True while a parked prompt was explicitly opened (strip click or bar hand button) and stays open.
    var askPinnedOpen = false
    /// False from the moment the user drags the prompt until the pointer has left it once.
    var askRevealArmed = true
    /// True while the card is behind the explainer because the user clicked the explainer (see {@link HUD.tuckAsk}).
    var askTucked = false
    /// True while the card is on a desktop the user called it to with the hand button, away from the
    /// page it asks about (see {@link HUD.showAsk}).
    var askSummoned = false
    /// True while the user has put the card away with the hand button: it stays off every desktop
    /// until the button is pressed again or another question arrives (see {@link HUD.showAsk}).
    var askPutAway = false
    /// When the current question arrived (for unanswered notification timing).
    var askArrivedAt: Date?
    /// When the current question was first observed continuously out of sight (nil while in sight).
    var askOutOfSightSince: Date?
    /// Id of the question for which a system notification was already delivered (at most one per question).
    var askNotifiedID: String?

    /// Control-Option-Command-S stops the agent: while the agent moves the pointer, aiming at a
    /// button is hard; a key works wherever the pointer is. Moved off `⌃⌥⌘.` (HIG Increase screen contrast).
    let stopHotKey = HotKey(id: 1, keyCode: Shortcut.stop.keyCode, modifiers: Shortcut.stop.modifiers)
    /// Command-C over the explainer, the note or a code preview, registered only while it would copy something there
    /// (see {@link HUD.updateCopyHotKey}).
    let copyHotKey = HotKey(id: 2, keyCode: kVK_ANSI_C, modifiers: cmdKey)
    /// Sees clicks in other apps: a selection left behind in a page is no longer what Command-C means.
    let copyClickWatcher = OutsideClickWatcher()
    /// Sees another app coming to the front: Command-C there is that app's, whatever a release outside a
    /// code preview gave its selection (see {@link HUD.anotherAppActivated}).
    let copyActivationWatcher = AppActivationWatcher()
    /// Sees pointer moves across the screen so the Status bar drops click-through on arrival (issue 8).
    let pointerMoveWatcher = PointerMoveWatcher()
    /// Hide and show the whole HUD with the keys of the "hud.toggleKey" setting: the chord while the
    /// setting is modifier keys alone, the hot key while it is a key with modifiers (see {@link HUD.applyToggleKey}).
    let toggleChord = ModifierChord()
    let toggleHotKey = HotKey(id: 3, keyCode: kVK_ANSI_H, modifiers: controlKey | optionKey | cmdKey)
    /// Summon the Mirror on the active Space with its message box focused (`mirror.summonKey`, default `⌃⌥⌘M`).
    let summonMirrorChord = ModifierChord()
    let summonMirrorHotKey = HotKey(id: 4, keyCode: Shortcut.summonMirrorDefault.keyCode, modifiers: Shortcut.summonMirrorDefault.modifiers)

    /// When the owning agent process was first seen missing (nil while it is alive).
    var ownerGoneSince: Date?

    var mode: String { isStopOn() ? "stopped" : (exists(typingPath) ? "typing" : "running") }

    override init() {
        super.init()
        // Hold an exclusive lock on the state folder from the `.kept` check through the `.applied` mark
        // so two HUDs starting at once cannot both pass `.kept` and overwrite the original frames
        var layoutLockFD = settings.value("layout.applied") < 0.5 ? acquireLayoutLock() : nil
        defer { releaseLayoutLock(layoutLockFD) }
        // Re-read settings.json under the lock in case a concurrent HUD finished first launch while we waited
        if layoutLockFD != nil { settings.reload() }
        let needsFirstLaunch = settings.value("layout.applied") < 0.5
        // Before anything is placed (placing the bar may write its files): the first launch of a HUD with
        // layouts keeps the frames an earlier version saved, as that version left them
        let framesKept: Bool
        if !needsFirstLaunch {
            framesKept = false
        } else if layoutLockFD == nil {
            FileHandle.standardError.write("desktop-walkthrough HUD: Default Layout was not applied: \(layoutLockPath) could not be locked; the next launch tries again\n".data(using: .utf8)!)
            framesKept = false
        } else {
            framesKept = keepFramesBeforeLayout()
        }
        // While the copies are owed (they failed), the launch writes no frame: the next try copies the earlier ones
        framesOwed = needsFirstLaunch && !framesKept
        buildStatusBar()
        buildMirror()
        buildAskPanel()
        // Every surface is placed and clamped inside the usable frame: in Default Layout, under the bar
        explainer.usableFrame = { [unowned self] in self.usableFrame(of: $0) }
        explainer.barFrame = { [unowned self] in self.panel.frame }
        explainer.barInLayout = { [unowned self] in self.isInDefaultLayout }
        notePopup.usableFrame = { [unowned self] in self.usableFrame(of: $0) }
        notePopup.barFrame = { [unowned self] in self.panel.frame }
        notePopup.barInLayout = { [unowned self] in self.isInDefaultLayout }
        codePreviews.usableFrame = { [unowned self] in self.usableFrame(of: $0) }
        keyCast.usableFrame = { [unowned self] in self.usableFrame(of: $0) }
        explainer.attach()
        // A click in the explainer puts it over the prompt card too
        explainer.panel.onMouseDown = { [weak self] in self?.tuckAsk() }
        notePopup.attach()
        codePreviews.attach(to: explainer)
        // What a copy button of a code preview did is said the way the bar says its changes
        codePreviews.announce = { [weak self] in self?.announce($0) }
        effects.attach()
        startReading()
        settings.actions["explain.reset"] = { [weak self] in self?.explainer.resetFrame() }
        settings.actions["ask.reset"] = { [weak self] in self?.resetAskPosition() }
        settings.actions["mirror.reset"] = { [weak self] in self?.resetMirrorFrame() }
        settings.actions["bar.reset"] = { [weak self] in self?.resetBarFrame() }
        settings.actions["hud.quit"] = { [weak self] in self?.quitByUser() }
        // The `Layout` menu: choosing Default Layout applies it, and the row names it while the bar is in it
        settings.actions["layout.name"] = { [weak self] in self?.applyLayout() }
        settings.current["layout.name"] = { [weak self] in self?.isInDefaultLayout == true ? 0 : nil }
        NotificationCenter.default.addObserver(forName: SettingsStore.changed, object: settings, queue: .main) { [weak self] note in
            if let id = note.userInfo?["id"] as? String { self?.applySetting(id) }
        }
        // The shortcut only ever stops (or re-sends an unacknowledged stop): pressing it again must not clear a stop by accident
        stopHotKey.onPress = { [weak self] in
            self?.requestStop()
        }
        stopHotKey.setEnabled(settings.isOn("stop.hotkey"))
        startCopyShortcut()
        // A HUD starts in sight, whatever the last one was; drop any stale `place.json` left for an earlier HUD
        try? FileManager.default.removeItem(atPath: hiddenPath)
        try? FileManager.default.removeItem(atPath: placeRequestPath)
        toggleHotKey.onPress = { [weak self] in self?.toggleHidden() }
        toggleChord.onPress = { [weak self] in self?.toggleHidden() }
        applyToggleKey()
        summonMirrorHotKey.onPress = { [weak self] in self?.summonMirror() }
        summonMirrorChord.onPress = { [weak self] in self?.summonMirror() }
        applySummonMirrorKey()
        askNotifier.onAnswer = { [weak self] id, answer in
            guard let self, self.askID == id else { return }
            self.answerAsk(answer)
        }
        askNotifier.onReveal = { [weak self] id in
            guard let self, self.askID == id else { return }
            self.revealAskOnActiveSpace()
        }
        // While the user records new keys the current ones must reach the recorder, not act
        NotificationCenter.default.addObserver(forName: ShortcutRecorder.recordingChanged, object: nil, queue: .main) { [weak self] note in
            guard let self else { return }
            if (note.userInfo?["recording"] as? Bool) == true {
                self.toggleHotKey.setEnabled(false)
                self.toggleChord.setEnabled(false)
                self.summonMirrorHotKey.setEnabled(false)
                self.summonMirrorChord.setEnabled(false)
            } else {
                self.applyToggleKey()
                self.applySummonMirrorKey()
            }
        }
        settingsCard.attach(to: self)
        menuBarItem.attach(to: self)
        // Contrast, transparency, motion, and system Light/Dark mode: follow them as they change
        NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification,
                                                          object: nil, queue: .main) { [weak self] _ in self?.applyDisplayOptions() }
        // Follow display connect/disconnect, arrangement and scaling changes while the HUD runs
        NotificationCenter.default.addObserver(forName: NSApplication.didChangeScreenParametersNotification,
                                               object: nil, queue: .main) { [weak self] _ in self?.screenParametersChanged() }
        appearanceObserver = NSApp.observe(\.effectiveAppearance, options: [.new]) { [weak self] _, _ in
            DispatchQueue.main.async { self?.applyDisplayOptions() }
        }
        Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in self?.refresh() }
        Timer.scheduledTimer(withTimeInterval: 0.03, repeats: true) { [weak self] _ in
            self?.updateClickThrough()
            self?.updatePending()
            self?.updateCopyHotKey()
            self?.updateKeyCast()
            self?.stepBorderFade()
            self?.updateActingLabel()
            self?.flushPendingGiveBack()
            self?.codePreviews.tick()
        }
        // Update Status bar click-through on every pointer move as well; the 0.03 s timer stays for
        // non-pointer changes (bar moves, resizes, buttons showing or hiding under a still pointer)
        startBarPointerMonitor()
        Timer.scheduledTimer(withTimeInterval: 0.4, repeats: true) { [weak self] _ in self?.reloadFeed(force: false) }
        Timer.scheduledTimer(withTimeInterval: 0.2, repeats: true) { [weak self] _ in self?.updateTypingFlag() }
        // Every surface is built: the first launch of a HUD with layouts puts them in Default Layout once
        let firstLaunchApplied = applyLayoutAtFirstLaunch(framesKept: framesKept)
        releaseLayoutLock(layoutLockFD)
        layoutLockFD = nil
        // A bar shown in Default Layout at launch (e.g. its saved frame is off every screen, or it was saved
        // in Default Layout on another display) also clears other surfaces out from under it
        if isInDefaultLayout && !firstLaunchApplied {
            clearSurfaces(of: panel.frame, movingBar: false, animated: false,
                          persist: !barShownForSavedFrameOffScreen && !framesOwed) { _ in }
        }
        try? FileManager.default.createDirectory(atPath: bridgeDir, withIntermediateDirectories: true)
        try? "\(ProcessInfo.processInfo.processIdentifier)".write(toFile: pidPath, atomically: true, encoding: .utf8)
        // Before the first heartbeat, which `dw start` waits for: a `dw stage` right after it reads this HUD's file
        writeLayoutFile()
        Timer.scheduledTimer(withTimeInterval: 1.0, repeats: true) { [weak self] _ in self?.housekeeping() }
        housekeeping()
        refresh()
        reloadFeed(force: true)
    }

    // MARK: settings

    /// React to a changed option; called for every change, whichever control made it.
    func applySetting(_ id: String) {
        switch id {
        case "explain.visible": explainer.updateVisibility()
        case "explain.floating": explainer.applyLevel()
        case "border.performing", "border.width": updatePerformingBorder()
        case "bar.shimmer": applyActingLabelLook()
        case "explain.zoom":
            explainer.applyZoom()
            codePreviews.applyZoom()
        case "explain.codePreview": codePreviews.settingChanged()
        case "mirror.visible": updateMirrorVisibility()
        case "mirror.fold": reloadFeed(force: true, keepScroll: true)
        case "mirror.zoom":
            updateZoomLabel()
            reloadFeed(force: true, keepScroll: true)
        case "mirror.opacity": applyMirrorOpacity()
        case "bar.opacity": applyBarColor()
        case "bar.menuBarItem": menuBarItem.syncVisibility()
        case "bar.liquidGlass": applyBarMaterial()
        case "ask.notify": if !settings.isOn(id), !askID.isEmpty { askNotifier.cancel(askID: askID) }
        case "stop.hotkey": stopHotKey.setEnabled(settings.isOn(id))
        case "hud.toggleKey": applyToggleKey()
        case "mirror.summonKey": applySummonMirrorKey()
        case "reading.marks", "reading.dim": applyReadingOptions()
        case "keycast.show": if !settings.isOn(id) { keyCast.hide() }
        default: break
        }
    }

    /// Redraw every surface for system Light/Dark mode and accessibility display settings ({@link DisplayOptions}).
    /// Called whenever the user changes system appearance or an accessibility display option.
    func applyDisplayOptions() {
        // Follow system Light/Dark appearance globally; the Status bar stays dark over every app
        NSApp.appearance = nil
        panel.appearance = hudDarkAppearance
        applyBarMaterial()
        applyBarColor()
        applyMirrorOpacity()
        applyAskLook()
        explainer.applyLook()
        notePopup.applyLook()
        codePreviews.applyLook()
        settingsCard.applyLook()
        updatePerformingBorder()
        applyActingLabelLook()
    }

    /// Hand the key display what `dw` wrote since the last tick, with the bar's place so that its
    /// lines never cover the status line. Called by the fast timer.
    func updateKeyCast() {
        keyCast.poll(avoiding: panel.isVisible && panel.alphaValue > 0 ? panel.frame : nil)
    }

    @objc func toggleSettings() {
        settingsCard.toggle()
        settingsButton.isActive = settingsCard.isOpen
    }

    // MARK: hide and show

    /// Put the shortcut that hides and shows the HUD to work with the keys of the "hud.toggleKey"
    /// setting: modifier keys alone are watched as a chord, a key with modifiers is a hot key, and
    /// "なし" (no shortcut) is neither. Called at launch, when the setting changes and when a
    /// recording of new keys ends.
    func applyToggleKey() {
        let shortcut = Shortcut(packed: settings.value("hud.toggleKey"))
        let chord = shortcut.flatMap { $0.isModifiersOnly ? $0 : nil }
        let key = shortcut.flatMap { $0.isModifiersOnly ? nil : $0 }
        toggleChord.setKeys(chord?.modifiers ?? 0)
        toggleChord.setEnabled(chord != nil)
        if let key { toggleHotKey.setKeys(keyCode: key.keyCode, modifiers: key.modifiers) }
        toggleHotKey.setEnabled(key != nil)
        // Keys the system refuses are not kept: the setting then says what is true, no shortcut
        if key != nil, !toggleHotKey.isEnabled { settings.set("hud.toggleKey", 0) }
    }

    /// Put the shortcut that summons the Mirror and focuses its message box (`mirror.summonKey`)
    /// to work as a modifier chord or a Carbon hot key, or neither when cleared.
    func applySummonMirrorKey() {
        let shortcut = Shortcut(packed: settings.value("mirror.summonKey"))
        let chord = shortcut.flatMap { $0.isModifiersOnly ? $0 : nil }
        let key = shortcut.flatMap { $0.isModifiersOnly ? nil : $0 }
        summonMirrorChord.setKeys(chord?.modifiers ?? 0)
        summonMirrorChord.setEnabled(chord != nil)
        if let key { summonMirrorHotKey.setKeys(keyCode: key.keyCode, modifiers: key.modifiers) }
        summonMirrorHotKey.setEnabled(key != nil)
        // Keys the system refuses are not kept: the setting then says what is true, no shortcut
        if key != nil, !summonMirrorHotKey.isEnabled { settings.set("mirror.summonKey", 0) }
    }

    /// Hide every surface of the HUD, or bring them back as they were.
    ///
    /// Why it exists: the HUD lies over whatever the user works on, all day. For a screenshot, a call
    /// or a quiet moment they take it off the screen without quitting it. The surfaces are concealed,
    /// not closed ({@link NSWindow.setConcealed}): each keeps its desktop, its place and what it
    /// showed, the agent's commands keep working and the stop shortcut still stops. Only the same
    /// keys bring a hidden HUD back; `dw` tells the agent that it is hidden ({@link hiddenPath}).
    /// Called by {@link HUD.toggleChord} and {@link HUD.toggleHotKey}.
    func toggleHidden() {
        hudHidden.toggle()
        if hudHidden {
            pendingGiveBack = nil
            let keys = Shortcut(packed: settings.value("hud.toggleKey"))?.display ?? ""
            try? keys.write(toFile: hiddenPath, atomically: true, encoding: .utf8)
            settingsCard.dismiss()
            effects.hide()
            keyCast.hide()
            // A message box left focused would take the user's typing unseen
            if mirror.isKeyWindow {
                // Whichever input had the keyboard gives it back: the message box, or the page's Input box
                if mirrorPage.webView.isHidden { input.returnFocus() } else { returnMirrorFocus() }
            }
            // Clear typing flag synchronously before refresh() so mode updates cleanly while hidden
            updateTypingFlag()
            // The bar's polling no longer runs: a resize cursor it had set would stay
            if barEdgeHovered {
                barEdgeHovered = false
                NSCursor.arrow.set()
            }
        } else {
            try? FileManager.default.removeItem(atPath: hiddenPath)
        }
        // Every surface conceals or shows itself in its own refresh
        refresh()
        announce(hudHidden ? "HUD を隠しました" : "HUD を表示しました")
    }

    // MARK: stop and lifecycle

    /// Stop: the mod aborts the running turn; the flag file also stops the agent's shell helpers,
    /// opens the Mirror if closed, and focuses its Input box unless concealed.
    /// Pressed again while the turn still runs and nothing acknowledged the first stop, it re-sends
    /// the stop line and applies the same Mirror open/focus plan; once the turn is idle or the stop
    /// was acknowledged, it clears the red state without force-focusing the Mirror (sending a message
    /// clears it too).
    @objc func toggleStop() {
        performStop(trigger: .button)
    }

    /// Stop-only trigger for the global shortcut and Mirror Esc: stops the running turn or re-sends
    /// an unacknowledged stop while the turn still runs, and never clears a stop.
    func requestStop() {
        performStop(trigger: .stopOnly)
    }

    /// Execute a stop, stop re-send, or resume based on fresh bridge state and delivery progress.
    ///
    /// @param trigger - Whether the request came from the Stop/解除 button or a stop-only shortcut.
    private func performStop(trigger: StopTrigger) {
        // Refresh bridge state and delivery progress first so a just-finished turn or just-arrived
        // ack is seen before deciding between re-sending stop and resuming.
        syncModState()
        updatePending()
        let stopAcknowledged = pendingInput?.route == .stop && pendingInput?.delivered != nil
        let action = StopControlRule.action(trigger: trigger, stopOn: isStopOn(), modBusy: modBusy, stopAcknowledged: stopAcknowledged)
        switch action {
        case .stop, .resendStop:
            // Append control record before flipping bridge/stop so PreInvocation sees the fresh stop
            // rather than mistaking the flag for a stale stop from an earlier turn; capture sentAt first
            // so an immediate control ack is never rejected as stale. When re-sending an unacknowledged
            // stop while the turn still runs, re-append with the current turnId and restart delivery tracking.
            let sentAt = Date()
            appendLine(controlPath, StopControlRule.stopRecord(turnId: modTurnId))
            setStop(true)
            notePending("停止", route: .stop, at: sentAt)
        case .resume:
            appendLine(controlPath, ["cmd": "resume"])
            setStop(false)
            clearPendingStop()
        case .ignore:
            return
        }
        // The next thing the person does after Stop (or an unacknowledged re-send) is tell the agent
        // what to do instead; resuming never opens or force-focuses the Mirror and cancels any queued focus.
        guard let plan = MirrorFocusRule.stopPlan(
            for: action,
            hudHidden: hudHidden,
            mirrorSuspended: exists(mirrorSuspendPath),
            claudeInFront: isClaudeInFront()
        ) else { return }
        if plan.openMirror {
            settings.set("mirror.visible", 1)
        }
        if plan.cancelPendingFocus {
            mirrorPage.cancelPendingFocus()
        }
        refresh()
        if plan.focusInput {
            focusMirrorInput()
        }
    }

    func windowDidMove(_ notification: Notification) {
        if (notification.object as? NSPanel) === mirror {
            guard !suppressMirrorMoveSave && !isMovingSurfaces else { return }
            // Wait for drag release before clamping under the bar so we never fight the user's drag
            if NSEvent.pressedMouseButtons & 1 == 1 { return }
            handleMirrorDragged()
            return
        }
        guard (notification.object as? NSPanel) === panel else { return }
        guard !suppressBarMoveSave && !isMovingSurfaces else { return }
        // Recalculate notch clearance for the controls and plate whenever the bar is dragged
        layoutBarForHeight()
        if NSEvent.pressedMouseButtons & 1 == 1 {
            // Mid-drag: update position without triggering layout-clear until release
            if !barShownForSavedFrameOffScreen {
                let o = panel.frame.origin
                try? "\(o.x),\(o.y)".write(toFile: positionPath, atomically: true, encoding: .utf8)
            }
            return
        }
        handleBarMoved()
    }

    func windowDidBecomeKey(_ notification: Notification) {
        if (notification.object as? NSPanel) === mirror { updateTypingFlag() }
    }

    func windowDidResignKey(_ notification: Notification) {
        if (notification.object as? NSPanel) === mirror { updateTypingFlag() }
    }

    /// The bar's height changes while a chosen layout moves it: its controls follow at each step.
    func windowDidResize(_ notification: Notification) {
        guard (notification.object as? NSPanel) === panel, isMovingSurfaces else { return }
        layoutBarForHeight()
    }

    /// Heartbeat for the mod and `dw`, plus the two ways to quit without the settings:
    /// a quit request file (`dw end`) and the owning agent session having exited.
    func housekeeping() {
        // Include our PID so `dw`'s launch_hud never accepts another HUD's heartbeat as ours
        try? "\(Date().timeIntervalSince1970) \(ProcessInfo.processInfo.processIdentifier)".write(toFile: alivePath, atomically: true, encoding: .utf8)
        if exists(quitRequestPath) { quitHUD() }
        // Quit only after the owner has been gone for the whole grace period
        if ownerIsGone() {
            if ownerGoneSince == nil { ownerGoneSince = Date() }
            if let since = ownerGoneSince, Date().timeIntervalSince(since) > ownerGraceSeconds { quitHUD() }
        } else {
            ownerGoneSince = nil
        }
    }

    /// True when the latest known owner pid (from `owner.pid`, else the launch pid) no longer exists.
    func ownerIsGone() -> Bool {
        let text = ((try? String(contentsOfFile: ownerPidPath, encoding: .utf8)) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let pid = pid_t(text) ?? launchOwnerPID
        guard pid > 0 else { return false }
        return kill(pid, 0) != 0 && errno == ESRCH
    }

    /// Settings → quit: the user's own decision to close the HUD, remembered so `dw` does not reopen it.
    @objc func quitByUser() {
        FileManager.default.createFile(atPath: closedByUserPath, contents: Data())
        hideCursorOverlay()
        quitHUD()
    }

    /// Take the agent's cursor overlay off the screen along with the HUD.
    ///
    /// Why it exists: the overlay (an arrow with a label) is drawn by a process of the agent-desktop
    /// session, which outlives the HUD: after the user quit the HUD it stayed on screen until the
    /// next `dw end`. The session itself stays open, so a `dw ad` that follows still works. Called by
    /// {@link HUD.quitByUser}; `dw start` and `dw end` end the session.
    func hideCursorOverlay() {
        let session = ((try? String(contentsOfFile: adSessionPath, encoding: .utf8)) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !session.isEmpty else { return }
        let task = Process()
        // Found through PATH, as `dw` finds it: the HUD inherits the environment of the shell that ran `dw`
        task.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        task.arguments = ["agent-desktop", "cursor-overlay", "disable"]
        var environment = ProcessInfo.processInfo.environment
        environment["AGENT_DESKTOP_SESSION"] = session
        task.environment = environment
        task.standardOutput = FileHandle.nullDevice
        task.standardError = FileHandle.nullDevice
        try? task.run()
    }

    /// Quit the HUD. Removes every flag that could keep the agent waiting (typing, mirror suspend)
    /// so automation never blocks on a HUD that is no longer there.
    @objc func quitHUD() {
        pointerMoveWatcher.stop()
        menuBarItem.remove()
        if !askID.isEmpty { askNotifier.cancel(askID: askID) }
        for path in [typingPath, mirrorSuspendPath, quitRequestPath, pidPath, alivePath, hiddenPath, placeRequestPath] {
            try? FileManager.default.removeItem(atPath: path)
        }
        NSApp.terminate(nil)
    }

    deinit {
        pointerMoveWatcher.stop()
    }

    /// Move HUD surfaces where `dw stage` asked: the explainer beside the app, the bar under it.
    /// Called on every refresh tick; a request is applied once and removed, and the new frames are
    /// remembered like a drag.
    func applyPlaceRequest() {
        guard let data = FileManager.default.contents(atPath: placeRequestPath) else { return }
        try? FileManager.default.removeItem(atPath: placeRequestPath)
        guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return }
        // Ignore a request tagged for another HUD process
        if let pidNum = object["pid"] as? NSNumber, pid_t(pidNum.intValue) != ProcessInfo.processInfo.processIdentifier { return }
        func numbers(_ key: String, _ count: Int) -> [CGFloat]? {
            guard let list = object[key] as? [NSNumber], list.count == count else { return nil }
            return list.map { CGFloat($0.doubleValue) }
        }
        if let v = numbers("bar", 3) {
            let wasInLayout = barInDefaultLayout
            setBarFrameSilently(NSRect(x: v[0], y: v[1], width: max(480, v[2]), height: panel.frame.height))
            layoutBarForHeight()
            barInDefaultLayout = isInDefaultLayout
            // A width alone would go with the place and the height of a display that is gone
            if barShownForSavedFrameOffScreen {
                saveBarFrame()
            } else {
                try? "\(panel.frame.origin.x),\(panel.frame.origin.y)".write(toFile: positionPath, atomically: true, encoding: .utf8)
                try? "\(panel.frame.width)".write(toFile: widthPath, atomically: true, encoding: .utf8)
                syncBarLayoutMarker()
            }
            if !wasInLayout && barInDefaultLayout {
                clearSurfaces(of: panel.frame, movingBar: false, animated: false) { _ in }
            }
        }
        if let v = numbers("explain", 4) { explainer.place(NSRect(x: v[0], y: v[1], width: v[2], height: v[3])) }
        if let v = numbers("mirror", 4) {
            suppressMirrorMoveSave = true
            mirror.setFrame(NSRect(x: v[0], y: v[1], width: v[2], height: v[3]), display: true)
            suppressMirrorMoveSave = false
            saveMirrorFrame()
        }
    }

    func refresh() {
        applyPlaceRequest()
        syncModState()
        let raw = (try? String(contentsOfFile: statusPath, encoding: .utf8))?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let m = mode
        // The symbol before the line says what kind of line it is; the agent's own narration has none
        let status: (symbol: String?, tint: NSColor, text: String)
        switch m {
        case "stopped": status = ("stop.circle.fill", .labelColor, "停止しました。ミラーの入力欄からメッセージを送ると再開します")
        case "typing": status = ("keyboard", .labelColor, "入力中のため、エージェントの画面操作は待機しています")
        // An input on its way to the session is said first; the agent's next line takes over when it reacts.
        // At the first launch with layouts, the line says for a moment that Default Layout was applied
        default: status = pendingStatus() ?? layoutNoticeLine().map { (nil, .labelColor, $0) } ?? (nil, .labelColor, raw)
        }
        let line = (status.symbol ?? "") + "\u{1F}" + status.text
        // The first line after launch is not a change of mode
        let modeChanged = !lastMode.isEmpty && m != lastMode
        if line != lastText || m != lastMode {
            lastText = line
            lastMode = m
            stopButton.setStopped(m == "stopped")
            setStatusIcon(status.symbol, tint: status.tint)
            label.stringValue = status.text
            playChangeEffect(modeChanged: modeChanged, flashColor: m == "stopped" ? .systemRed : .systemOrange,
                             base: barColor(stopped: m == "stopped"))
        }
        label.hole = notchHole()
        settingsButton.isActive = settingsCard.isOpen
        explainer.refresh()
        notePopup.refresh()
        codePreviews.refresh()
        // A changed mode's line is spoken there, in one sentence with a change of hands
        applyActivity(currentActivity(), modeLine: modeChanged ? status.text : nil)
        updateMirrorVisibility()
        // Lit while the surface is before the user on this desktop. One that is switched on but lies
        // behind another app's window, or is open on another desktop, is not lit: a press brings it forward
        explainButton.isActive = explainer.isInSight
        mirrorButton.isActive = settings.isOn("mirror.visible") && !mirror.isOnAnotherSpace
        updateAsk()
        settingsCard.follow()
        // A bar dragged, resized or moved by a layout: dw's file and the Layout row say where it is now
        writeLayoutFile()
        panel.orderFrontRegardless()
        // Out of sight while the user has hidden the HUD
        panel.setConcealed(false)
    }
}

extension HUD {
    // MARK: layout

    /// The area of a screen where a surface may be placed or clamped: the screen's visible frame, cut
    /// at the Status bar's lower edge while the bar is in Default Layout on that screen.
    ///
    /// Why it exists: in Default Layout the bar lies directly under the menu bar, where every surface
    /// placed in the visible frame had its top edge; a Code preview's header (path, copy, pin, close)
    /// ended under the bar. Every placing and clamping of a surface goes through here (the Code
    /// preview, the Note, the Prompt card, the settings card, the resizes and the default frames of
    /// the Explainer and the Mirror, the key display), and this is the one place under hud/ that
    /// reads a screen's visible frame: scripts/check fails on any other.
    ///
    /// @param screen - The screen the surface is on.
    /// @param ignoringBar - True for the visible frame as the system gives it, whatever the bar does:
    ///   what the layout's own rule measures the menu bar by ({@link HUD.defaultBarFrame}).
    /// @returns The area, in screen points.
    func usableFrame(of screen: NSScreen, ignoringBar: Bool = false) -> NSRect {
        let visible = screen.visibleFrame
        // The menu bar's strip is measured on the frame as the system gives it
        guard !ignoringBar else { return visible }
        return LayoutRule.usable(visible: visible, bar: panel.frame, inLayout: LayoutRule.isIn(panel.frame, layout: defaultBarFrame(on: screen)))
    }

    /// The Status bar's frame in Default Layout on a screen ({@link LayoutRule.defaultBarFrame}).
    ///
    /// Called when the layout is applied, when the bar is placed without a saved frame, and wherever
    /// the HUD asks whether the bar is in the layout.
    func defaultBarFrame(on screen: NSScreen) -> NSRect {
        LayoutRule.defaultBarFrame(frame: screen.frame, visible: usableFrame(of: screen, ignoringBar: true),
                                   safeTop: Double(screen.safeAreaInsets.top), statusThickness: Double(NSStatusBar.system.thickness))
    }

    /// True while the Status bar is in Default Layout on the screen it is on.
    ///
    /// Read by the `Layout` row (its title and checkmark), `layout.json` (`top`) and
    /// {@link HUD.usableFrame}: one test, so the three never disagree.
    var isInDefaultLayout: Bool {
        guard let screen = panel.screen ?? NSScreen.main else { return false }
        return LayoutRule.isIn(panel.frame, layout: defaultBarFrame(on: screen))
    }

    /// Acquire an exclusive advisory lock on `layoutLockPath` so two HUDs starting simultaneously on
    /// one state folder serialize their first-launch backup and apply steps.
    private func acquireLayoutLock() -> Int32? {
        try? FileManager.default.createDirectory(atPath: stateDir, withIntermediateDirectories: true)
        let fd = open(layoutLockPath, O_CREAT | O_RDWR | O_NOFOLLOW, 0o600)
        guard fd >= 0 else { return nil }
        while flock(fd, LOCK_EX) != 0 {
            if errno == EINTR { continue }
            close(fd)
            return nil
        }
        return fd
    }

    /// Release an advisory lock previously acquired by {@link HUD.acquireLayoutLock}.
    private func releaseLayoutLock(_ fd: Int32?) {
        guard let fd else { return }
        _ = flock(fd, LOCK_UN)
        close(fd)
    }

    /// React to display connect/disconnect, arrangement, or scaling changes while the HUD runs.
    ///
    /// Why it exists: without observing `didChangeScreenParametersNotification`, a bar in Default
    /// Layout kept its previous display's frame after a display or scaling change and read as out of
    /// the layout until the next launch.
    func screenParametersChanged() {
        guard positioned, let screen = panel.screen ?? NSScreen.main ?? NSScreen.screens.first else { return }
        if barInDefaultLayout {
            let target = defaultBarFrame(on: screen)
            if !LayoutRule.isIn(panel.frame, layout: target) {
                setBarFrameSilently(target)
                layoutBarForHeight()
                if !barShownForSavedFrameOffScreen && !framesOwed {
                    saveBarFrame()
                }
                clearSurfaces(of: target, movingBar: false, animated: false,
                              persist: !barShownForSavedFrameOffScreen && !framesOwed) { _ in }
            }
        } else if !LayoutRule.isOnScreen(panel.frame, screens: NSScreen.screens.map(\.frame)) {
            // A custom-placed bar's display went away: show it in Default Layout without touching its saved files
            let target = defaultBarFrame(on: screen)
            setBarFrameSilently(target)
            barShownForSavedFrameOffScreen = true
            barInDefaultLayout = true
            layoutBarForHeight()
            clearSurfaces(of: target, movingBar: false, animated: false, persist: false) { _ in }
        }
        // Surfaces still at their default frames follow the changed display / Dock
        if !exists(explainFramePath) { explainer.reapplyDefaultFrame() }
        if !exists(mirrorFramePath) { reapplyDefaultMirrorFrame() }
        notePopup.placeAgain()
        writeLayoutFile()
    }

    /// Put the surfaces in Default Layout on the screen the Status bar is on.
    ///
    /// Why it exists: the owner keeps the bar directly under the menu bar, across the whole screen and
    /// about as high as the menu bar, and asked for that place as a named layout in a `Layout` menu
    /// (issue 14). The bar takes {@link LayoutRule.defaultBarFrame}; the Explainer (240 pt at least),
    /// the Mirror (220) and a Prompt card the user placed (its own height) are moved out from under
    /// its strip ({@link LayoutRule.cleared}); surfaces that already have saved frames update them,
    /// while surfaces at their default frames keep following their defaults. The settings card closes
    /// first: it hangs on the bar and would jump under the pointer. Called when `Default Layout` is
    /// chosen in the `Layout` menu, and once at the first launch ({@link HUD.applyLayoutAtFirstLaunch}).
    ///
    /// @param animated - True: the surfaces move in 0.25 s, ease-out, and are at their new places at
    ///   once with Reduce motion. False at launch: they are there at once.
    /// @returns True when the screen existed and every required frame write succeeded (meaningful for
    ///   synchronous `animated: false` launches).
    @discardableResult
    func applyLayout(animated: Bool = true) -> Bool {
        guard let screen = panel.screen ?? NSScreen.main else { return false }
        settingsCard.dismiss()
        let bar = defaultBarFrame(on: screen)
        var succeeded = false
        clearSurfaces(of: bar, movingBar: true, animated: animated, persist: true) { [weak self] surfacesSaved in
            guard let self else { return }
            self.barInDefaultLayout = true
            // Kept like a drag and a resize together: the next launch reads these
            let barSaved = self.saveBarFrame()
            self.layoutBarForHeight()
            self.writeLayoutFile()
            succeeded = surfacesSaved && barSaved
        }
        return succeeded
    }

    /// Move the Explainer, the Mirror and a Prompt card the user placed out from under a bar's strip
    /// ({@link LayoutRule.cleared}: the Explainer keeps 240 pt at least, the Mirror 220, the card its
    /// own height), and update saved frame files for surfaces that already have one (leaving default-
    /// frame surfaces without a file so they continue to follow display/Dock changes). A surface the
    /// strip does not touch is neither moved nor saved again; an open Note is placed again once they
    /// have moved ({@link NotePopup.placeAgain}).
    ///
    /// @param bar - The bar's frame the surfaces keep clear of: where it goes, or where it is.
    /// @param movingBar - True: the bar's own window goes to `bar` in the same move.
    /// @param animated - True: in {@link LayoutRule.moveDuration}; false: at once.
    /// @param persist - True to write updated saved frames to disk; false when preserving off-screen files.
    /// @param done - Called once every window is at its frame; receives whether every required write succeeded.
    func clearSurfaces(of bar: NSRect, movingBar: Bool, animated: Bool, persist: Bool = true, then done: @escaping (Bool) -> Void) {
        var moves: [(window: NSWindow, frame: NSRect)] = movingBar ? [(panel, bar)] : []
        let explainHadSaved = exists(explainFramePath)
        let mirrorHadSaved = exists(mirrorFramePath)
        let explainTarget = LayoutRule.cleared(explainer.panel.frame, of: bar, minHeight: 240, inLayout: true)
        let explainMoves = explainTarget != explainer.panel.frame
        if explainMoves { moves.append((explainer.panel, explainTarget)) }
        let mirrorTarget = LayoutRule.cleared(mirror.frame, of: bar, minHeight: 220, inLayout: true)
        let mirrorMoves = mirrorTarget != mirror.frame
        if mirrorMoves { moves.append((mirror, mirrorTarget)) }
        // A Prompt card the user placed keeps its place unless the strip covers it; one that follows
        // the bar follows it there by itself
        var writesOK = true
        let cardSize = NSSize(width: ceil(askSize.width), height: ceil(askSize.height))
        if let placed = savedAskOrigin() {
            let card = NSRect(origin: placed, size: cardSize)
            let target = LayoutRule.cleared(card, of: bar, minHeight: Double(cardSize.height), inLayout: true)
            if target != card {
                if persist {
                    do {
                        try "\(target.minX),\(target.minY)".write(toFile: askPositionPath, atomically: true, encoding: .utf8)
                    } catch {
                        writesOK = false
                    }
                }
                // Its new place is the HUD's, not a drag by the user
                askPlacedOrigin = target.origin
                if persist { askUnparkedOrigin = target.origin }
                if askPanel.isVisible { moves.append((askPanel, target)) }
            }
        }
        moveSurfaces(moves, animated: animated) { [weak self] in
            guard let self else { return }
            // Only update saved frames for surfaces that already had one; default-frame surfaces keep following defaults
            if persist, explainMoves, explainHadSaved, !self.explainer.saveFrame() { writesOK = false }
            if persist, mirrorMoves, mirrorHadSaved, !self.saveMirrorFrame() { writesOK = false }
            // A Note open meanwhile is placed again, in the area now under the bar
            self.notePopup.placeAgain()
            done(writesOK)
        }
    }

    /// Move windows to new frames: in {@link LayoutRule.moveDuration} with an ease-out, or at once.
    ///
    /// @param moves - Each window and the frame it goes to.
    /// @param animated - False: at once, whatever Reduce motion says.
    /// @param done - Called once every window is at its frame.
    func moveSurfaces(_ moves: [(window: NSWindow, frame: NSRect)], animated: Bool, then done: @escaping () -> Void) {
        let duration = LayoutRule.moveDuration(reduceMotion: DisplayOptions.reduceMotion)
        // At once: at launch, with Reduce motion, or when nothing moves
        guard !moves.isEmpty, animated, duration > 0 else {
            explainer.suppressMoveSave = true
            suppressMirrorMoveSave = true
            suppressBarMoveSave = true
            for move in moves { move.window.setFrame(move.frame, display: true) }
            explainer.suppressMoveSave = false
            suppressMirrorMoveSave = false
            suppressBarMoveSave = false
            done()
            return
        }
        movingSurfacesCount += 1
        explainer.suppressMoveSave = true
        suppressMirrorMoveSave = true
        suppressBarMoveSave = true
        NSAnimationContext.runAnimationGroup({ context in
            context.duration = duration
            context.timingFunction = CAMediaTimingFunction(name: .easeOut)
            for move in moves { move.window.animator().setFrame(move.frame, display: true) }
        }, completionHandler: { [weak self] in
            // Exactly at the frames, whatever the animation's last step left
            for move in moves where move.window.frame != move.frame { move.window.setFrame(move.frame, display: true) }
            if let self {
                self.movingSurfacesCount = max(0, self.movingSurfacesCount - 1)
                if self.movingSurfacesCount == 0 {
                    self.explainer.suppressMoveSave = false
                    self.suppressMirrorMoveSave = false
                    self.suppressBarMoveSave = false
                }
            }
            done()
        })
    }

    /// Where the user dragged the Prompt card (`ask-position`), nil while it follows the bar.
    func savedAskOrigin() -> NSPoint? {
        guard let saved = try? String(contentsOfFile: askPositionPath, encoding: .utf8) else { return nil }
        let parts = saved.split(separator: ",").compactMap { Double($0.trimmingCharacters(in: .whitespacesAndNewlines)) }
        return parts.count == 2 ? NSPoint(x: parts[0], y: parts[1]) : nil
    }

    /// Apply Default Layout once, at the first launch of a HUD with layouts, and say so.
    ///
    /// Why it exists: the owner's running setup moves to the layout at the first start of this version
    /// without a press, and a bar dragged away afterwards stays where it was put. What was there is
    /// kept first: the init copies the saved frames into `layout-before/` before it places anything
    /// ({@link HUD.keepFramesBeforeLayout}), and nothing is applied, nor `layout.applied` stored, when a
    /// copy failed (the next launch tries again). Marks are written only when `applyLayout` actually
    /// succeeded (a screen existed and frame writes worked). When `settings.json` did not parse at
    /// launch, `.applied` is trusted and `settings.json` is left untouched so its values are not lost.
    ///
    /// @param framesKept - True when `layout-before/` holds a whole set of copies.
    /// @returns True when Default Layout was applied by this launch.
    @discardableResult
    func applyLayoutAtFirstLaunch(framesKept: Bool) -> Bool {
        // Applied once: a settings.json that says so was written by a HUD that applied it
        guard settings.value("layout.applied") < 0.5, framesKept else { return false }
        // Applied by an earlier launch, whose settings.json was lost or broken since: nothing moves
        if exists(layoutAppliedMark) {
            if !settings.unparseableOnLoad { settings.set("layout.applied", 1) }
            return false
        }
        guard applyLayout(animated: false) else {
            FileHandle.standardError.write("desktop-walkthrough HUD: Default Layout was not applied: the screen or frame files could not be updated; the next launch tries again\n".data(using: .utf8)!)
            return false
        }
        // After the frames were moved and saved: a launch cut off before this line applies again, on the same copies
        if !FileManager.default.createFile(atPath: layoutAppliedMark, contents: Data()) {
            FileHandle.standardError.write("desktop-walkthrough HUD: \(layoutAppliedMark) could not be written\n".data(using: .utf8)!)
        }
        // Trust `.applied` without clobbering an unparseable settings.json
        if !settings.unparseableOnLoad { settings.set("layout.applied", 1) }
        showLayoutNotice()
        // Said once the app runs: VoiceOver hears nothing of an app that has not started yet
        DispatchQueue.main.async { [weak self] in self?.announce("Default Layout を適用しました") }
        return true
    }

    /// Copy the saved frames that exist into `layout-before/`, byte for byte, before the first
    /// launch's Default Layout overwrites them; once.
    ///
    /// The copies are the frames from before the first try: once every copy succeeded the folder is
    /// marked ({@link layoutKeptMark}), and no later launch writes it again, also when `settings.json`
    /// lost `layout.applied` or a launch was cut off before it stored it. A set that was never finished
    /// (a copy failed) is made again from scratch: a copy left by that try is replaced, and the copy of
    /// a file that is gone is removed. Called by the HUD's init, first of all, when `settings.json` has
    /// no `layout.applied`.
    ///
    /// @returns True when the folder holds a whole set; false when a copy failed: a line says why on
    ///   standard error (`hud.log`).
    func keepFramesBeforeLayout() -> Bool {
        let manager = FileManager.default
        // A whole set from an earlier try stays: it holds the frames from before the first one
        if manager.fileExists(atPath: layoutKeptMark) { return true }
        do {
            try manager.createDirectory(atPath: layoutBeforeDir, withIntermediateDirectories: true)
            for path in [positionPath, widthPath, heightPath, explainFramePath, mirrorFramePath, askPositionPath] {
                let copy = "\(layoutBeforeDir)/\((path as NSString).lastPathComponent)"
                // A copy of a try that did not finish goes: the set is made again from scratch
                if manager.fileExists(atPath: copy) { try manager.removeItem(atPath: copy) }
                if manager.fileExists(atPath: path) { try manager.copyItem(atPath: path, toPath: copy) }
            }
            // The set is whole: no later launch writes it again
            try Data().write(to: URL(fileURLWithPath: layoutKeptMark))
            return true
        } catch {
            let line = "desktop-walkthrough HUD: Default Layout was not applied: the saved frames could not be copied into \(layoutBeforeDir) "
                + "(\(error.localizedDescription)); the next launch tries again\n"
            FileHandle.standardError.write(line.data(using: .utf8)!)
            return false
        }
    }

    /// Have the status line say that Default Layout was applied, from now on the HUD's clock.
    ///
    /// Called by {@link HUD.applyLayoutAtFirstLaunch}; the acting check calls it to step the 4 s on
    /// its own clock.
    func showLayoutNotice() {
        layoutNotice = (actingClock(), mtime(statusPath))
    }

    /// The status line's text while it says that Default Layout was applied at this first launch.
    ///
    /// Called by {@link HUD.refresh} for the line of the running mode.
    ///
    /// @returns `Default Layout を適用しました（設定 → Layout）` for 4 s on the HUD's clock; nil after
    ///   that, once a narration rewrote `status.txt`, and on every other launch.
    func layoutNoticeLine() -> String? {
        guard let notice = layoutNotice else { return nil }
        // A narration replaces it sooner; the time is up otherwise
        guard mtime(statusPath) == notice.statusStamp, actingClock() - notice.since < LayoutRule.noticeSeconds else {
            layoutNotice = nil
            return nil
        }
        return "Default Layout を適用しました（設定 → Layout）"
    }

    /// Write `layout.json` ({@link layoutPath}) when what it says changed since it was last written (the
    /// bar's frame, its screen, which display is the primary one, or whether the bar is in Default
    /// Layout, which a change of the layout's own frame decides too), and show the change in the
    /// `Layout` row.
    ///
    /// Why it exists: `dw stage` and `dw layout` start the app windows under the bar while it is in
    /// Default Layout, and only the HUD knows where the bar is. Called by the HUD's init after the
    /// bar's frame was restored and before the first heartbeat, then on every refresh tick and once a
    /// chosen layout has moved the surfaces.
    func writeLayoutFile() {
        guard let screen = panel.screen ?? NSScreen.main else { return }
        let bar = panel.frame, frame = screen.frame
        // The primary display is the first screen, the one with the menu bar at the origin
        let primary = NSScreen.screens.first == screen
        let record = LayoutRule.record(name: LayoutRule.name(for: settings.value("layout.name")),
                                       pid: Int(ProcessInfo.processInfo.processIdentifier), screen: frame, bar: bar, primary: primary,
                                       layout: defaultBarFrame(on: screen))
        // Nothing it says changed: the file and the row are right
        if record == layoutWritten { return }
        var object: [String: Any] = [
            "name": record.name,
            "pid": record.pid,
            "screen": [frame.minX, frame.minY, frame.width, frame.height].map { Double($0) },
            "bar": [bar.minX, bar.minY, bar.width, bar.height].map { Double($0) },
            "primary": primary,
        ]
        // `top` only while the bar is in the layout: dw then starts the app windows under it
        if let top = record.top { object["top"] = top }
        // Remembered only once the file holds it: a write that failed is tried again at the next refresh
        if let data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]),
           (try? data.write(to: URL(fileURLWithPath: layoutPath), options: .atomic)) != nil {
            layoutWritten = record
        }
        // The row names the layout the bar is in, or 選択…
        settingsCard.syncRows()
    }
}
