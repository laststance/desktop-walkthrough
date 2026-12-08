// Settings model of the HUD: one registry of options that the settings UI is generated from.
import AppKit

/// One user-adjustable option of the HUD.
///
/// Why it exists: the settings UI is generated from these
/// descriptions, so a new option is one entry in {@link SettingsStore.registry} instead of UI code.
/// Read by the settings card and by the shared row views in Controls.swift.
struct Setting {
    enum Kind {
        /// On/off, stored as 1 or 0.
        case toggle
        /// A continuous value snapped to `step`, shown as a percentage, or with the setting's `unit` when it has one.
        case slider(min: Double, max: Double, step: Double)
        /// A one-shot command; `button` is the verb on its control.
        case action(button: String, destructive: Bool)
        /// A keyboard shortcut the user records, stored as one number ({@link Shortcut.packed}; 0 is none).
        case shortcut
        /// One of named options, stored as its index. The row's pull-down button names the option in
        /// effect ({@link SettingsStore.current}); choosing one, the one in effect too, stores its
        /// index and runs the setting's action.
        case choice(options: [String])
    }
    let id: String
    /// Id of the {@link SettingSection} it is listed under.
    let section: String
    let title: String
    /// SF Symbol name used wherever the option is shown with an icon.
    let symbol: String
    let kind: Kind
    var defaultValue: Double = 0
    /// Short label for tiles and other tight spots (falls back to `title`).
    var short: String? = nil
    /// True when the bar or the mirror header already carries a dedicated control for it.
    var hasDirectControl = false
    /// Unit written after a slider's value, e.g. "pt" (nil: the value is shown as a percentage).
    var unit: String? = nil
}

/// A group of settings with a heading.
struct SettingSection {
    let id: String
    let title: String
    let symbol: String
}

/// Values of every setting, persisted as one JSON file in the state folder.
///
/// Why it exists: options used to be scattered flag files, each with its own read/write code.
/// Created once at launch; the HUD applies values when {@link SettingsStore.changed} fires, and
/// controls call `set`, `toggle` and `perform`.
final class SettingsStore {
    /// Posted after a value changed; `userInfo["id"]` is the setting id.
    static let changed = Notification.Name("dw.settings.changed")

    static let sections: [SettingSection] = [
        // First: where every surface goes. `Layout` is the owner's word, shown as written
        SettingSection(id: "layout", title: "Layout", symbol: "rectangle.3.group"),
        SettingSection(id: "explain", title: "解説パネル", symbol: "book"),
        SettingSection(id: "reading", title: "読んだ印と効果音", symbol: "checkmark.circle"),
        SettingSection(id: "mirror", title: "ミラー", symbol: "bubble.left.and.text.bubble.right"),
        SettingSection(id: "bar", title: "ステータスバー", symbol: "rectangle.bottomthird.inset.filled"),
        SettingSection(id: "ask", title: "確認", symbol: "questionmark.bubble"),
        SettingSection(id: "general", title: "全般", symbol: "gearshape"),
    ]

    /// Every option, in display order. Adding a line here adds it to the settings card.
    static let registry: [Setting] = [
        Setting(id: "layout.name", section: "layout", title: "Layout を適用", symbol: "rectangle.topthird.inset.filled",
                kind: .choice(options: LayoutRule.names), defaultValue: 0, short: "Layout"),
        Setting(id: "explain.visible", section: "explain", title: "解説を表示", symbol: "book",
                kind: .toggle, defaultValue: 1, short: "解説", hasDirectControl: true),
        Setting(id: "explain.floating", section: "explain", title: "常にほかのウィンドウの手前に表示", symbol: "pin",
                kind: .toggle, defaultValue: 0, short: "常に手前"),
        Setting(id: "explain.zoom", section: "explain", title: "文字サイズ", symbol: "textformat.size",
                kind: .slider(min: 0.6, max: 2.5, step: 0.1), defaultValue: 1, hasDirectControl: true),
        Setting(id: "explain.codePreview", section: "explain", title: "コードリンクにポインターを置くとコードを表示",
                symbol: "chevron.left.forwardslash.chevron.right", kind: .toggle, defaultValue: 1, short: "コード表示"),
        Setting(id: "explain.reset", section: "explain", title: "位置とサイズ", symbol: "arrow.counterclockwise",
                kind: .action(button: "リセット", destructive: false), short: "解説を初期位置へ"),
        Setting(id: "reading.marks", section: "reading", title: "読んだ印と、読んでいる場所の枠", symbol: "checkmark.circle",
                kind: .toggle, defaultValue: 1, short: "読んだ印"),
        Setting(id: "reading.dim", section: "reading", title: "これから読むところを薄くする", symbol: "circle.lefthalf.filled",
                kind: .toggle, defaultValue: 1, short: "先を薄く"),
        Setting(id: "feedback.effects", section: "reading", title: "達成の演出（クリアの帯、実績）", symbol: "sparkles",
                kind: .toggle, defaultValue: 1, short: "達成の演出"),
        Setting(id: "feedback.sound", section: "reading", title: "効果音", symbol: "speaker.wave.2",
                kind: .toggle, defaultValue: 1, short: "効果音"),
        Setting(id: "feedback.volume", section: "reading", title: "効果音の音量", symbol: "speaker.wave.3",
                kind: .slider(min: 0, max: 1, step: 0.05), defaultValue: 0.7),
        Setting(id: "mirror.visible", section: "mirror", title: "ミラーを表示", symbol: "bubble.left.and.text.bubble.right",
                kind: .toggle, defaultValue: 1, short: "ミラー", hasDirectControl: true),
        Setting(id: "mirror.fold", section: "mirror", title: "長いコマンドを折りたたむ", symbol: "list.bullet.indent",
                kind: .toggle, defaultValue: 1, short: "折りたたみ"),
        Setting(id: "mirror.zoom", section: "mirror", title: "文字サイズ", symbol: "textformat.size",
                kind: .slider(min: 0.6, max: 2.5, step: 0.1), defaultValue: 1, hasDirectControl: true),
        Setting(id: "mirror.opacity", section: "mirror", title: "背景の不透明度", symbol: "circle.lefthalf.filled",
                kind: .slider(min: 0.3, max: 1, step: 0.05), defaultValue: 0.95, short: "ミラーの不透明度"),
        Setting(id: "mirror.reset", section: "mirror", title: "位置とサイズ", symbol: "arrow.counterclockwise",
                kind: .action(button: "リセット", destructive: false), short: "ミラーを初期位置へ"),
        Setting(id: "bar.flash", section: "bar", title: "状態が変わったときのフラッシュ", symbol: "sparkles",
                kind: .toggle, defaultValue: 1, short: "フラッシュ"),
        Setting(id: "bar.opacity", section: "bar", title: "背景の不透明度", symbol: "circle.lefthalf.filled",
                kind: .slider(min: 0.2, max: 1, step: 0.05), defaultValue: 0.42, short: "バーの不透明度"),
        Setting(id: "bar.shimmer", section: "bar", title: "実演中のラベルを動かす（光とドット）", symbol: "wand.and.stars",
                kind: .toggle, defaultValue: 1, short: "ラベルの動き"),
        Setting(id: "border.performing", section: "bar", title: "実演中は画面の端を青く光る枠で囲む", symbol: "rectangle.dashed",
                kind: .toggle, defaultValue: 1, short: "実演中の枠"),
        Setting(id: "border.width", section: "bar", title: "枠の線の太さ", symbol: "lineweight",
                kind: .slider(min: 0.5, max: BorderGlow.widestLine, step: 0.5), defaultValue: 2, short: "枠の太さ", unit: "pt"),
        Setting(id: "bar.menuBarItem", section: "bar", title: "メニューバーに状態アイコンを表示", symbol: "menubar.rectangle",
                kind: .toggle, defaultValue: 0, short: "メニューバー"),
        Setting(id: "bar.liquidGlass", section: "bar", title: "ステータスバーに Liquid Glass を使う（macOS 26 以降）", symbol: "sparkles.rectangle.stack",
                kind: .toggle, defaultValue: 0, short: "Liquid Glass"),
        Setting(id: "bar.reset", section: "bar", title: "位置と幅", symbol: "arrow.counterclockwise",
                kind: .action(button: "リセット", destructive: false), short: "バーを初期位置へ"),
        Setting(id: "ask.sound", section: "ask", title: "確認時にサウンドを鳴らす", symbol: "speaker.wave.2",
                kind: .toggle, defaultValue: 1, short: "サウンド"),
        Setting(id: "ask.notify", section: "ask", title: "見えない確認を通知で届ける", symbol: "bell.badge",
                kind: .toggle, defaultValue: 1, short: "確認の通知"),
        Setting(id: "ask.reset", section: "ask", title: "位置（ドラッグで移動できます）", symbol: "arrow.counterclockwise",
                kind: .action(button: "リセット", destructive: false), short: "確認を初期位置へ"),
        Setting(id: "stop.hotkey", section: "general", title: "停止のショートカット \(ShortcutConflictRule.stopDisplay)", symbol: "keyboard",
                kind: .toggle, defaultValue: 1, short: "停止キー"),
        Setting(id: "keycast.show", section: "general", title: "エージェントが送ったキーを画面の左下に大きく表示", symbol: "command",
                kind: .toggle, defaultValue: 1, short: "キー表示"),
        Setting(id: "hud.toggleKey", section: "general", title: "HUD の表示／非表示", symbol: "eye.slash",
                kind: .shortcut, defaultValue: Shortcut.toggleDefault.packed, short: "表示／非表示キー"),
        Setting(id: "mirror.summonKey", section: "general", title: "ミラーを呼び出して入力", symbol: "bubble.left.and.text.bubble.right",
                kind: .shortcut, defaultValue: Shortcut.summonMirrorDefault.packed, short: "ミラー呼出キー"),
        Setting(id: "hud.quit", section: "general", title: "HUD", symbol: "power",
                kind: .action(button: "終了", destructive: true), short: "HUDを終了"),
    ]

    static func setting(_ id: String) -> Setting? { registry.first { $0.id == id } }

    private let path: String
    private var values: [String: Double] = [:]
    /// True when `settings.json` existed at load time but did not parse as a JSON object: kept aside
    /// before the first save so the user's values are never silently overwritten with `{"layout.applied": 1}`.
    private(set) var unparseableOnLoad = false
    /// Handlers of `.action` settings and of `.choice` settings (run when an option is chosen),
    /// registered by the HUD at launch.
    var actions: [String: () -> Void] = [:]
    /// Which option of a `.choice` setting is in effect now, by setting id; nil when none is.
    ///
    /// Why it exists: the option in effect can change without the setting changing (the Status bar
    /// dragged out of Default Layout), and its row must say what is true, not what was chosen last.
    /// Registered by the HUD at launch; read by the row ({@link SettingRow.sync}). A `.choice` setting
    /// without one shows its stored value.
    var current: [String: () -> Int?] = [:]

    /// - Parameter stateDir: Folder shared with `dw`; `settings.json` lives directly in it.
    init(stateDir: String) {
        path = "\(stateDir)/settings.json"
        if FileManager.default.fileExists(atPath: path) {
            loadExisting()
        } else {
            // First launch with this format: carry over what the flag files said
            migrateLegacyFlags(in: stateDir)
        }
    }

    /// Re-read `settings.json` from disk if it exists. Called under the first-launch lock so a second
    /// HUD starting concurrently sees the `layout.applied` written by the first HUD.
    func reload() {
        guard FileManager.default.fileExists(atPath: path) else { return }
        values = [:]
        unparseableOnLoad = false
        loadExisting()
    }

    /// Parse an existing `settings.json`, marking `unparseableOnLoad` instead of dropping its contents.
    private func loadExisting() {
        if let data = FileManager.default.contents(atPath: path),
           let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            for (key, value) in object {
                guard let number = value as? NSNumber else { continue }
                let raw = number.doubleValue
                guard raw.isFinite else { continue }
                values[key] = Self.clampLoaded(key, raw)
            }
        } else {
            unparseableOnLoad = true
        }
    }

    /// Clamp a loaded slider setting to its declared range so hand-edited out-of-range values
    /// (including huge numbers like 9.2e18) never leak into the UI or draw paths.
    private static func clampLoaded(_ id: String, _ raw: Double) -> Double {
        guard let setting = setting(id), case let .slider(min, max, _) = setting.kind else { return raw }
        return SettingsValueRule.clampSlider(raw, min: min, max: max, defaultValue: setting.defaultValue)
    }

    /// Current value, or the registry default when it was never changed.
    func value(_ id: String) -> Double { values[id] ?? (Self.setting(id)?.defaultValue ?? 0) }

    func isOn(_ id: String) -> Bool { value(id) >= 0.5 }

    /// Store a value (sliders are clamped and snapped to their step) and tell observers.
    func set(_ id: String, _ raw: Double) {
        guard raw.isFinite else { return }
        var next = raw
        if let setting = Self.setting(id), case let .slider(min, max, step) = setting.kind {
            next = Swift.min(max, Swift.max(min, (raw / step).rounded() * step))
        }
        next = (next * 1000).rounded() / 1000
        guard next.isFinite, abs(value(id) - next) > 0.0001 else { return }
        values[id] = next
        save()
        NotificationCenter.default.post(name: Self.changed, object: self, userInfo: ["id": id])
    }

    func toggle(_ id: String) { set(id, isOn(id) ? 0 : 1) }

    /// Run the command behind an `.action` setting, or behind a `.choice` setting once an option was chosen.
    func perform(_ id: String) { actions[id]?() }

    /// Write the values as small, stable JSON (sorted keys, at most three decimals).
    private func save() {
        // Keep an unparseable settings.json aside before the first save overwrites it
        if unparseableOnLoad, FileManager.default.fileExists(atPath: path) {
            let base = "\(path).broken"
            let backup = FileManager.default.fileExists(atPath: base)
                ? "\(base).\(Int(Date().timeIntervalSince1970))-\(ProcessInfo.processInfo.processIdentifier)"
                : base
            do {
                try FileManager.default.copyItem(atPath: path, toPath: backup)
                unparseableOnLoad = false
            } catch {
                // Never overwrite the unparseable file if we could not keep a copy aside
                FileHandle.standardError.write("desktop-walkthrough HUD: could not keep unparseable \(path) aside (\(error.localizedDescription)); leaving it untouched\n".data(using: .utf8)!)
                return
            }
        }
        let lines = values.sorted { $0.key < $1.key }.compactMap { key, value -> String? in
            // Avoid Int(value) trapping on huge hand-edited values like 1e20 or 9.2e18
            guard let text = SettingsValueRule.formatJSONNumber(value) else { return nil }
            return "  \"\(key)\": \(text)"
        }
        let json = "{\n" + lines.joined(separator: ",\n") + "\n}\n"
        try? json.write(toFile: path, atomically: true, encoding: .utf8)
    }

    /// One-time import of the flag files earlier versions used, so nobody loses their choices.
    private func migrateLegacyFlags(in dir: String) {
        let fm = FileManager.default
        func number(_ name: String) -> Double? {
            (try? String(contentsOfFile: "\(dir)/\(name)", encoding: .utf8))
                .flatMap { Double($0.trimmingCharacters(in: .whitespacesAndNewlines)) }
                .flatMap { $0.isFinite ? $0 : nil }
        }
        if fm.fileExists(atPath: "\(dir)/mirror-off") { values["mirror.visible"] = 0 }
        if fm.fileExists(atPath: "\(dir)/mirror-fold-off") { values["mirror.fold"] = 0 }
        if fm.fileExists(atPath: "\(dir)/hud-flash-off") { values["bar.flash"] = 0 }
        if let opacity = number("mirror-opacity") { values["mirror.opacity"] = Self.clampLoaded("mirror.opacity", opacity) }
        if let zoom = number("mirror-zoom") { values["mirror.zoom"] = Self.clampLoaded("mirror.zoom", zoom) }
        if !values.isEmpty { save() }
        // The flag files are superseded by settings.json
        for name in ["mirror-off", "mirror-fold-off", "hud-flash-off", "mirror-opacity", "mirror-zoom"] {
            try? fm.removeItem(atPath: "\(dir)/\(name)")
        }
    }
}
