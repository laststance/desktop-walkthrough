// Menu bar extra (NSStatusItem) of the HUD: compact session state as a monochrome SF Symbol in the
// macOS menu bar, opening a standard NSMenu (never a popover) with stop, summon Mirror, settings,
// hide/show HUD, and quit. Strictly opt-in via the `bar.menuBarItem` setting (HIG: The menu bar).
import AppKit

/// Owns the optional `NSStatusItem` and builds its dynamic pull-down menu.
///
/// Why it exists: the floating bar can overlap the front app's menu titles or be hidden while the
/// session keeps running; a user-enabled menu bar item gives a compact OS-level state indicator and
/// command menu without forcing a popover. Created and owned by {@link HUD}; updated on every state
/// change and when `bar.menuBarItem` toggles.
final class MenuBarItemController: NSObject, NSMenuDelegate {
    private weak var hud: HUD?
    private var statusItem: NSStatusItem?
    private let menu = NSMenu()
    private var lastPresentation: MenuBarStatePresentation?

    /// Connect to the owning HUD and apply the stored `bar.menuBarItem` preference.
    func attach(to hud: HUD) {
        self.hud = hud
        menu.delegate = self
        menu.autoenablesItems = false
        syncVisibility()
    }

    /// Create or remove the `NSStatusItem` to match the `bar.menuBarItem` toggle.
    func syncVisibility() {
        let enabled = settings.isOn("bar.menuBarItem")
        if enabled, statusItem == nil {
            let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
            item.menu = menu
            statusItem = item
            lastPresentation = nil
            if let hud {
                update(activity: hud.lastActivity ?? .waiting, stopped: isStopOn(), hudHidden: hudHidden)
            }
        } else if !enabled, let item = statusItem {
            NSStatusBar.system.removeStatusItem(item)
            statusItem = nil
            lastPresentation = nil
        }
    }

    /// Update the status bar button's SF Symbol and tooltip when state changes.
    func update(activity: Activity, stopped: Bool, hudHidden: Bool) {
        guard let item = statusItem, let button = item.button else { return }
        let agent = hud?.agentIdentity.label ?? AgentIdentity.defaultLabel
        let presentation = MenuBarStateRule.presentation(activity: activity, stopped: stopped, hudHidden: hudHidden, agentLabel: agent)
        guard presentation != lastPresentation else { return }
        lastPresentation = presentation
        let image = NSImage(systemSymbolName: presentation.symbol, accessibilityDescription: presentation.accessibilityDescription)?
            .withSymbolConfiguration(.init(pointSize: 14, weight: .medium))
        image?.isTemplate = true
        button.image = image
        button.toolTip = presentation.statusTitle
    }

    /// Remove the status item cleanly on HUD shutdown.
    func remove() {
        if let item = statusItem {
            NSStatusBar.system.removeStatusItem(item)
            statusItem = nil
        }
        lastPresentation = nil
    }

    // MARK: NSMenuDelegate

    /// Populate fresh state-dependent menu items each time the user opens the menu (HIG: Dynamic Menu Updates).
    func menuNeedsUpdate(_ menu: NSMenu) {
        menu.removeAllItems()
        guard let hud else { return }
        let stopped = isStopOn()
        let presentation = MenuBarStateRule.presentation(
            activity: hud.lastActivity ?? .waiting,
            stopped: stopped,
            hudHidden: hudHidden,
            agentLabel: hud.agentIdentity.label
        )

        // Compact read-only status header
        let statusRow = NSMenuItem(title: presentation.statusTitle, action: nil, keyEquivalent: "")
        statusRow.isEnabled = false
        menu.addItem(statusRow)
        menu.addItem(.separator())

        // Stop / resume action
        let stopHint = settings.isOn("stop.hotkey") ? "（\(ShortcutConflictRule.stopDisplay)）" : ""
        let stopItem = NSMenuItem(title: "\(presentation.stopTitle)\(stopHint)", action: #selector(stopTapped), keyEquivalent: "")
        stopItem.target = self
        stopItem.isEnabled = presentation.stopEnabled
        menu.addItem(stopItem)

        // Summon conversation (Mirror) with message box focused
        let summonDisplay = Shortcut(packed: settings.value("mirror.summonKey"))?.display
        let mirrorHint = summonDisplay.map { "（\($0)）" } ?? ""
        let mirrorItem = NSMenuItem(title: "会話（ミラー）を開く\(mirrorHint)", action: #selector(openMirrorTapped), keyEquivalent: "")
        mirrorItem.target = self
        menu.addItem(mirrorItem)

        // Open settings card
        let settingsItem = NSMenuItem(title: "設定…", action: #selector(openSettingsTapped), keyEquivalent: "")
        settingsItem.target = self
        menu.addItem(settingsItem)

        // Show / hide all HUD surfaces
        let hideItem = NSMenuItem(title: hudHidden ? "HUD を表示" : "HUD を隠す", action: #selector(toggleHiddenTapped), keyEquivalent: "")
        hideItem.target = self
        menu.addItem(hideItem)

        menu.addItem(.separator())

        let quitItem = NSMenuItem(title: "HUD を終了", action: #selector(quitTapped), keyEquivalent: "")
        quitItem.target = self
        menu.addItem(quitItem)
    }

    @objc private func stopTapped() { hud?.toggleStop() }
    @objc private func openMirrorTapped() { hud?.summonMirror() }
    @objc private func toggleHiddenTapped() { hud?.toggleHidden() }
    @objc private func quitTapped() { hud?.quitByUser() }

    @objc private func openSettingsTapped() {
        guard let hud else { return }
        // If HUD surfaces are hidden, bring them back first so the settings card is visible
        if hudHidden { hud.toggleHidden() }
        if !hud.settingsCard.isOpen { hud.toggleSettings() }
    }
}
