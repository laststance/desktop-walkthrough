// Rules for opening and focusing the Mirror's Input box when Stop is pressed, and for queuing
// focus while the Mirror's web page is still loading.
// Foundation only: scripts/hud-unit compiles this file without the rest of the HUD (hud-tests/unit).
import Foundation

/// What pressing Stop (Status bar button, global shortcut, or Mirror interrupt) should do to the Mirror.
///
/// Why it exists: Stop has two opposite directions (stopping vs resuming) and three concealment
/// guards (`hudHidden`, `mirror-suspend`, and the real chat window in front). Modeling the outcome
/// as one value prevents scattered conditionals across `HUD.swift` and `Mirror.swift`.
struct StopMirrorPlan: Equatable {
    /// True when `mirror.visible` should be switched on.
    let openMirror: Bool
    /// True when the HUD should activate the Mirror and focus its Input box.
    let focusInput: Bool
    /// True when any queued `MirrorPage` focus request should be cleared.
    let cancelPendingFocus: Bool
}

/// Pure decision rules for Mirror concealment and Stop-triggered Input box focus.
///
/// Why it exists: `HUD.toggleStop`, `HUD.updateMirrorVisibility`, and `HUD.canFocusMirror` must
/// agree on when the Mirror is concealed and when Stop should open or focus it. Keeping these rules
/// Foundation-only lets `scripts/hud-unit` test every branch without launching AppKit or WebKit.
enum MirrorFocusRule {
    /// True when the Mirror is concealed and must never take keyboard focus.
    ///
    /// Triggered by `HUD.updateMirrorVisibility`, `HUD.canFocusMirror`, and `MirrorFocusRule.stopPlan`.
    ///
    /// @param hudHidden - True while the user hid the entire HUD via its shortcut.
    /// @param mirrorSuspended - True while `mirror-suspend` hides the Mirror for a screen click.
    /// @param claudeInFront - True while the terminal window hosting the chat is frontmost.
    /// @returns True if any concealment condition holds.
    static func isConcealed(hudHidden: Bool, mirrorSuspended: Bool, claudeInFront: Bool) -> Bool {
        hudHidden || mirrorSuspended || claudeInFront
    }

    /// True when the Mirror is visible and allowed to take keyboard focus.
    ///
    /// Called by `HUD.canFocusMirror` before immediate focus and when a pending focus fires on `"ready"`.
    ///
    /// @param mirrorVisible - Value of the `mirror.visible` setting.
    /// @param hudHidden - True while the user hid the entire HUD.
    /// @param mirrorSuspended - True while `mirror-suspend` is present.
    /// @param claudeInFront - True while the chat terminal window is frontmost.
    /// @returns True only when the Mirror is switched on and not concealed.
    static func canFocus(mirrorVisible: Bool, hudHidden: Bool, mirrorSuspended: Bool, claudeInFront: Bool) -> Bool {
        mirrorVisible && !isConcealed(hudHidden: hudHidden, mirrorSuspended: mirrorSuspended, claudeInFront: claudeInFront)
    }

    /// Decide whether a Stop toggle opens the Mirror, focuses its Input box, or cancels pending focus.
    ///
    /// Triggered by {@link MirrorFocusRule.stopPlan(for:hudHidden:mirrorSuspended:claudeInFront:)} and unit tests.
    ///
    /// @param wasStopped - True when Stop was already on (meaning this toggle resumes instead of stopping).
    /// @param hudHidden - True while the entire HUD is hidden.
    /// @param mirrorSuspended - True while `mirror-suspend` is present.
    /// @param claudeInFront - True while the chat terminal window is frontmost.
    /// @returns The {@link StopMirrorPlan} describing every Mirror side effect for this toggle.
    static func stopPlan(wasStopped: Bool, hudHidden: Bool, mirrorSuspended: Bool, claudeInFront: Bool) -> StopMirrorPlan {
        // Resuming from Stop never opens or force-focuses the Mirror and drops any stale pending focus
        if wasStopped {
            return StopMirrorPlan(openMirror: false, focusInput: false, cancelPendingFocus: true)
        }
        // Stopping opens the Mirror, but only activates and focuses it when it is not concealed
        let concealed = isConcealed(hudHidden: hudHidden, mirrorSuspended: mirrorSuspended, claudeInFront: claudeInFront)
        return StopMirrorPlan(openMirror: true, focusInput: !concealed, cancelPendingFocus: concealed)
    }

    /// Decide what a {@link StopAction} should do to the Mirror: `.stop` and `.resendStop` open and
    /// focus the Mirror unless concealed, `.resume` cancels pending focus without opening or focusing,
    /// and `.ignore` performs no Mirror action at all.
    ///
    /// Triggered by `HUD.performStop` on every Stop button press, global Stop shortcut, or Mirror Esc interrupt.
    ///
    /// @param action - Decision from {@link StopControlRule.action}.
    /// @param hudHidden - True while the entire HUD is hidden.
    /// @param mirrorSuspended - True while `mirror-suspend` is present.
    /// @param claudeInFront - True while the chat terminal window is frontmost.
    /// @returns The {@link StopMirrorPlan} to apply, or `nil` when `action` is `.ignore`.
    static func stopPlan(for action: StopAction, hudHidden: Bool, mirrorSuspended: Bool, claudeInFront: Bool) -> StopMirrorPlan? {
        switch action {
        case .stop, .resendStop:
            return stopPlan(wasStopped: false, hudHidden: hudHidden, mirrorSuspended: mirrorSuspended, claudeInFront: claudeInFront)
        case .resume:
            return stopPlan(wasStopped: true, hudHidden: hudHidden, mirrorSuspended: mirrorSuspended, claudeInFront: claudeInFront)
        case .ignore:
            return nil
        }
    }
}

/// Readiness and queued-focus state machine for `MirrorPage`.
///
/// Why it exists: when Stop opens a closed Mirror whose WKWebView page has not posted `"ready"` yet,
/// `focusInput()` cannot focus the textarea immediately. This value type tracks `isReady` and
/// `pendingFocusInput` across load, focus request, ready arrival, and cancellation (Mirror closed,
/// HUD concealed, or Stop toggled off). Owned by {@link MirrorPage}.
struct MirrorPageFocusState: Equatable {
    /// True once the loaded page has posted `"ready"`.
    private(set) var isReady = false
    /// True when `focusInput()` was requested while `!isReady` and has not been consumed or cancelled.
    private(set) var pendingFocusInput = false

    /// Record that `MirrorPage.load()` started loading a fresh or updated page.
    ///
    /// Keeps `pendingFocusInput` intact so a focus requested right before or during load still fires on `"ready"`.
    mutating func pageDidBeginLoad() {
        isReady = false
    }

    /// Request Input box focus now, or queue it until the page posts `"ready"`.
    ///
    /// Called by `MirrorPage.focusInput()`.
    ///
    /// @returns True when the page is already ready and focus should dispatch immediately; false when queued.
    mutating func requestFocus() -> Bool {
        if isReady {
            pendingFocusInput = false
            return true
        }
        // Page is still loading: consume once `"ready"` arrives
        pendingFocusInput = true
        return false
    }

    /// Record that the page posted `"ready"` and consume any queued focus request.
    ///
    /// Called by `MirrorPage.handlePageMessage` on `"ready"`.
    ///
    /// @param canFocus - True when the Mirror is still visible and unconcealed at the moment `"ready"` arrives.
    /// @returns True when a pending focus was queued and `canFocus` holds, so the caller should dispatch focus now.
    mutating func pageDidReportReady(canFocus: Bool) -> Bool {
        isReady = true
        let shouldFocus = pendingFocusInput && canFocus
        // Always consume pendingFocusInput on ready so a suppressed request never lingers
        pendingFocusInput = false
        return shouldFocus
    }

    /// Clear any queued focus request without changing readiness.
    ///
    /// Triggered when the Mirror closes, becomes concealed, or Stop is toggled off before `"ready"` arrives.
    mutating func cancelPendingFocus() {
        pendingFocusInput = false
    }
}
