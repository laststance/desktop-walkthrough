// System notification delivery for an out-of-sight or long-unanswered Prompt card (issue #2).
// Uses UNUserNotificationCenter with actionable buttons when running inside a proper `.app` bundle,
// and falls back safely to `/usr/bin/osascript` when running as a standalone unsigned `StatusHUD`
// binary (calling `UNUserNotificationCenter.current()` without a bundle ID throws an uncaught
// Objective-C NSInternalInconsistencyException and crashes the process).
import AppKit
import UserNotifications

/// Data needed to deliver one system notification for an open Prompt card.
struct AskNotificationPayload: Equatable {
    let askID: String
    let title: String
    let question: String
    let okLabel: String
    let noLabel: String
    let urgency: AskNotificationRule.Urgency
    let sound: Bool
}

/// Delivers at most one system notification per question and routes action clicks back to the HUD.
///
/// Why it exists: when the user is on another Space, in a full-screen app, or behind the Explainer,
/// a prompt card waits silently. Owned by {@link HUD}; called from {@link HUD.updateAsk} through
/// `HUD.deliverAskNotification` so tests can intercept deliveries without hitting Notification Center.
final class AskNotifier: NSObject, UNUserNotificationCenterDelegate {
    private static let okActionID = "dw.ask.ok"
    private static let noActionID = "dw.ask.no"

    /// Called on the main queue when the user picks an answer button on a notification ("ok" / "no").
    var onAnswer: ((_ askID: String, _ answer: String) -> Void)?
    /// Called on the main queue when the user clicks the notification body itself.
    var onReveal: ((_ askID: String) -> Void)?

    private let backend: AskNotificationRule.DeliveryBackend
    private var authorized = false

    override init() {
        backend = AskNotificationRule.backend(
            bundleIdentifier: Bundle.main.bundleIdentifier,
            bundlePathExtension: Bundle.main.bundleURL.pathExtension
        )
        super.init()
        if backend == .userNotifications {
            UNUserNotificationCenter.current().delegate = self
        }
    }

    /// Send one notification for `payload` using the safe backend for this executable.
    func deliver(_ payload: AskNotificationPayload) {
        switch backend {
        case .userNotifications:
            deliverViaUserNotifications(payload)
        case .osascriptFallback:
            deliverViaOsascript(payload)
        }
    }

    /// Withdraw any pending or delivered notification for `askID` once the question closes.
    func cancel(askID: String) {
        guard !askID.isEmpty, backend == .userNotifications else { return }
        let identifier = Self.identifier(for: askID)
        let center = UNUserNotificationCenter.current()
        center.removePendingNotificationRequests(withIdentifiers: [identifier])
        center.removeDeliveredNotifications(withIdentifiers: [identifier])
    }

    private static func identifier(for askID: String) -> String { "dw.ask.\(askID)" }

    // MARK: UNUserNotificationCenter (only when packaged in a `.app` bundle)

    private func deliverViaUserNotifications(_ payload: AskNotificationPayload) {
        let center = UNUserNotificationCenter.current()
        let schedule = {
            let categoryID = Self.identifier(for: payload.askID)
            let okAction = UNNotificationAction(identifier: Self.okActionID, title: payload.okLabel, options: [])
            let noAction = UNNotificationAction(identifier: Self.noActionID, title: payload.noLabel, options: [.destructive])
            let category = UNNotificationCategory(identifier: categoryID, actions: [okAction, noAction], intentIdentifiers: [], options: [])
            center.setNotificationCategories([category])

            let content = UNMutableNotificationContent()
            content.title = payload.title
            content.body = payload.question
            content.categoryIdentifier = categoryID
            content.userInfo = ["askID": payload.askID]
            if payload.sound { content.sound = .default }
            if #available(macOS 12.0, *) {
                content.interruptionLevel = payload.urgency == .timeSensitive ? .timeSensitive : .active
            }
            let request = UNNotificationRequest(identifier: categoryID, content: content, trigger: nil)
            center.add(request) { _ in }
        }
        if authorized {
            schedule()
        } else {
            center.requestAuthorization(options: [.alert, .sound]) { [weak self] granted, _ in
                // Hop back to the main queue: UNUserNotificationCenter invokes this handler off-main
                DispatchQueue.main.async {
                    guard granted, let self else { return }
                    self.authorized = true
                    schedule()
                }
            }
        }
    }

    // MARK: Safe fallback for standalone unsigned binary (no `.app` bundle)

    /// Post a macOS notification via `/usr/bin/osascript` using argv parameters (never string interpolation).
    private func deliverViaOsascript(_ payload: AskNotificationPayload) {
        let subtitle = "「\(payload.okLabel)」／「\(payload.noLabel)」"
        let script = """
        on run argv
            display notification (item 1 of argv) with title (item 2 of argv) subtitle (item 3 of argv)
        end run
        """
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")
        // "--" stops osascript option parsing so a leading "-" in payload.question is never treated as a flag
        process.arguments = AskNotificationRule.osascriptArguments(
            script: script,
            question: payload.question,
            title: payload.title,
            subtitle: subtitle
        )
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        // Launch asynchronously so Notification Center never blocks the HUD main run loop
        try? process.run()
    }

    // MARK: UNUserNotificationCenterDelegate

    func userNotificationCenter(_ center: UNUserNotificationCenter,
                                willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        if #available(macOS 11.0, *) {
            completionHandler([.banner, .sound])
        } else {
            completionHandler([.alert, .sound])
        }
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter,
                                didReceive response: UNNotificationResponse,
                                withCompletionHandler completionHandler: @escaping () -> Void) {
        let askID = (response.notification.request.content.userInfo["askID"] as? String) ?? ""
        DispatchQueue.main.async { [weak self] in
            switch response.actionIdentifier {
            case Self.okActionID:
                self?.onAnswer?(askID, "ok")
            case Self.noActionID:
                self?.onAnswer?(askID, "no")
            case UNNotificationDefaultActionIdentifier:
                self?.onReveal?(askID)
            default:
                break
            }
        }
        completionHandler()
    }
}
