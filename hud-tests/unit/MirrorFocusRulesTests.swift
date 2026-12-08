// Unit tests of hud/MirrorFocusRules.swift (issue 28): Stop-triggered Mirror open/focus decisions
// (U160 to U163) and MirrorPage pending-focus state transitions across load, ready, and cancel
// (U164 to U166).
// Each test is named by observable behavior and compares with hard-coded values.
import Foundation

/// U160 to U163: Stop plan and Mirror concealment / focus eligibility rules.
func mirrorFocusRuleTests(_ report: TestReport) {
    // Value: protects=issue 28: pressing Stop when unconcealed opens the Mirror and focuses the Input box;
    //   fails_when=stopPlan leaves openMirror or focusInput false, or drops pending focus prematurely;
    //   no_claim=AppKit window ordering (covered by W60 to W63 in hud-acting-check)
    report.test("U160", "pressing Stop when unconcealed opens the Mirror and requests Input box focus") { expect in
        // Arrange
        let wasStopped = false
        // Act
        let plan = MirrorFocusRule.stopPlan(wasStopped: wasStopped, hudHidden: false, mirrorSuspended: false, claudeInFront: false)
        // Assert
        expect.equal(plan, StopMirrorPlan(openMirror: true, focusInput: true, cancelPendingFocus: false),
                     "stop plan when stopping while HUD and Mirror are unconcealed")
    }

    // Value: protects=issue 28: pressing Stop again (resuming) never force-focuses the Mirror and clears pending focus;
    //   fails_when=resuming opens or steals focus to the Mirror or leaves a queued focus armed;
    //   no_claim=AppKit firstResponder (covered by W60 in hud-acting-check)
    report.test("U161", "pressing Stop again to resume does not open or focus the Mirror and cancels pending focus") { expect in
        // Arrange
        let wasStopped = true
        // Act
        let unconcealed = MirrorFocusRule.stopPlan(wasStopped: wasStopped, hudHidden: false, mirrorSuspended: false, claudeInFront: false)
        let hidden = MirrorFocusRule.stopPlan(wasStopped: wasStopped, hudHidden: true, mirrorSuspended: false, claudeInFront: false)
        // Assert
        expect.equal(unconcealed, StopMirrorPlan(openMirror: false, focusInput: false, cancelPendingFocus: true),
                     "stop plan when resuming while unconcealed")
        expect.equal(hidden, StopMirrorPlan(openMirror: false, focusInput: false, cancelPendingFocus: true),
                     "stop plan when resuming while HUD is hidden")
    }

    // Value: protects=issue 28: pressing Stop while HUD is hidden, Mirror is suspended, or chat window is in front never focuses the Mirror;
    //   fails_when=any of the three concealment guards still requests focus or leaves pending focus armed;
    //   no_claim=CGWindowList querying (covered by HUD.isClaudeInFront)
    report.test("U162", "pressing Stop while concealed never focuses the Mirror and cancels pending focus") { expect in
        // Arrange & Act
        let whenHudHidden = MirrorFocusRule.stopPlan(wasStopped: false, hudHidden: true, mirrorSuspended: false, claudeInFront: false)
        let whenSuspended = MirrorFocusRule.stopPlan(wasStopped: false, hudHidden: false, mirrorSuspended: true, claudeInFront: false)
        let whenClaudeInFront = MirrorFocusRule.stopPlan(wasStopped: false, hudHidden: false, mirrorSuspended: false, claudeInFront: true)
        let expected = StopMirrorPlan(openMirror: true, focusInput: false, cancelPendingFocus: true)
        // Assert
        expect.equal(whenHudHidden, expected, "stop plan when hudHidden is true")
        expect.equal(whenSuspended, expected, "stop plan when mirror-suspend exists")
        expect.equal(whenClaudeInFront, expected, "stop plan when real chat window is in front")
    }

    // Value: protects=issue 28: focus is allowed only when mirror.visible is on and no concealment guard holds;
    //   fails_when=a closed or concealed Mirror passes canFocus;
    //   no_claim=AppKit window alpha state
    report.test("U163", "MirrorFocusRule.canFocus allows focus only when Mirror is visible and unconcealed") { expect in
        // Arrange & Act
        let visibleClear = MirrorFocusRule.canFocus(mirrorVisible: true, hudHidden: false, mirrorSuspended: false, claudeInFront: false)
        let closed = MirrorFocusRule.canFocus(mirrorVisible: false, hudHidden: false, mirrorSuspended: false, claudeInFront: false)
        let hudHidden = MirrorFocusRule.canFocus(mirrorVisible: true, hudHidden: true, mirrorSuspended: false, claudeInFront: false)
        let suspended = MirrorFocusRule.canFocus(mirrorVisible: true, hudHidden: false, mirrorSuspended: true, claudeInFront: false)
        let claudeFront = MirrorFocusRule.canFocus(mirrorVisible: true, hudHidden: false, mirrorSuspended: false, claudeInFront: true)
        // Assert
        expect.equal([visibleClear, closed, hudHidden, suspended, claudeFront],
                     [true, false, false, false, false],
                     "canFocus for visible+clear, closed, hudHidden, mirror-suspend, claudeInFront")
    }
}

/// U164 to U166: MirrorPage pending-focus state machine across load, ready, and cancellation.
func mirrorPageFocusStateTests(_ report: TestReport) {
    // Value: protects=issue 28: Stop opening a cold MirrorPage queues pendingFocusInput and fires once on "ready";
    //   fails_when=focus is dropped while !isReady, fires immediately before ready, or fires twice on a second ready;
    //   no_claim=WKWebView JavaScript evaluation
    report.test("U164", "MirrorPageFocusState queues focus before ready and fires exactly once when ready arrives") { expect in
        // Arrange
        var state = MirrorPageFocusState()
        state.pageDidBeginLoad()
        // Act
        let immediate = state.requestFocus()
        let pendingBeforeReady = state.pendingFocusInput
        let firedOnReady = state.pageDidReportReady(canFocus: true)
        let pendingAfterReady = state.pendingFocusInput
        let firedOnSecondReady = state.pageDidReportReady(canFocus: true)
        // Assert
        expect.equal(immediate, false, "focus does not dispatch before page is ready")
        expect.equal(pendingBeforeReady, true, "pendingFocusInput queued while loading")
        expect.equal(firedOnReady, true, "queued focus dispatches when ready arrives")
        expect.equal(pendingAfterReady, false, "pendingFocusInput cleared after firing")
        expect.equal(state.isReady, true, "page marked ready")
        expect.equal(firedOnSecondReady, false, "second ready without a new request does not re-focus")
    }

    // Value: protects=issue 28: Stop when MirrorPage is already open/ready focuses immediately, and reloads re-queue cleanly;
    //   fails_when=ready state still defers focus or page reload leaves isReady stuck true;
    //   no_claim=WKWebView JavaScript evaluation
    report.test("U165", "MirrorPageFocusState focuses immediately when already ready and re-queues across a page reload") { expect in
        // Arrange
        var state = MirrorPageFocusState()
        _ = state.pageDidReportReady(canFocus: true)
        // Act: already ready -> immediate dispatch
        let immediateWhileReady = state.requestFocus()
        let pendingWhileReady = state.pendingFocusInput
        // Act: page begins reloading -> focus queues until next ready
        state.pageDidBeginLoad()
        let immediateDuringReload = state.requestFocus()
        let firedAfterReload = state.pageDidReportReady(canFocus: true)
        // Assert
        expect.equal(immediateWhileReady, true, "focus dispatches immediately when already ready")
        expect.equal(pendingWhileReady, false, "no pending flag left when focused immediately")
        expect.equal(immediateDuringReload, false, "focus queues again while page reloads")
        expect.equal(firedAfterReload, true, "queued focus dispatches when reloaded page reports ready")
    }

    // Value: protects=issue 28: closing Mirror, toggling Stop off, or concealing HUD before "ready" cancels queued focus;
    //   fails_when=queued focus still fires on "ready" after cancellation or while concealed;
    //   no_claim=AppKit visibility observation
    report.test("U166", "MirrorPageFocusState suppresses queued focus when cancelled or concealed before ready") { expect in
        // Arrange: cancel before ready (Mirror closed or Stop toggled off)
        var cancelled = MirrorPageFocusState()
        cancelled.pageDidBeginLoad()
        _ = cancelled.requestFocus()
        // Act
        cancelled.cancelPendingFocus()
        let pendingAfterCancel = cancelled.pendingFocusInput
        let firedAfterCancel = cancelled.pageDidReportReady(canFocus: true)

        // Arrange: concealed right when ready arrives (canFocus == false)
        var concealedAtReady = MirrorPageFocusState()
        concealedAtReady.pageDidBeginLoad()
        _ = concealedAtReady.requestFocus()
        // Act
        let firedWhileConcealed = concealedAtReady.pageDidReportReady(canFocus: false)
        let pendingAfterSuppressedReady = concealedAtReady.pendingFocusInput
        // Assert
        expect.equal(pendingAfterCancel, false, "pendingFocusInput cleared by cancelPendingFocus")
        expect.equal(firedAfterCancel, false, "ready after cancel does not focus")
        expect.equal(firedWhileConcealed, false, "ready while concealed does not focus")
        expect.equal(pendingAfterSuppressedReady, false, "suppressed pendingFocusInput does not linger after ready")
        expect.equal(concealedAtReady.isReady, true, "page still transitions to ready even when focus was suppressed")
    }
}
