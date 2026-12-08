// Phase J of the acting check (issue 28): pressing Stop opens the Mirror if closed and focuses its
// Input box (fallback AppKit field and MirrorPage web view, including the cold-load pending-focus
// race until "ready"), focuses when Mirror is already open, never force-focuses when resuming or
// concealed, and cancels pending focus if Mirror closes or Stop toggles off before "ready" (W60 to W63).
import AppKit

extension ActingCheck {
    // MARK: J, Stop opens Mirror and focuses Input box

    /// True when the fallback AppKit `MessageField` (or its active field editor) is the Mirror's first responder.
    private var isFallbackInputFocused: Bool {
        if hud.mirror.firstResponder === hud.input { return true }
        if let editor = hud.mirror.firstResponder as? NSTextView, editor.delegate === hud.input { return true }
        return false
    }

    /// True when `mirrorPage.webView` or one of its internal WebKit subviews (e.g. `WKContentView`) is first responder.
    private var isMirrorWebViewFocused: Bool {
        guard let responder = hud.mirror.firstResponder as? NSView else { return false }
        return responder === hud.mirrorPage.webView || responder.isDescendant(of: hud.mirrorPage.webView)
    }

    /// W60 to W63: Stop-triggered Mirror open and Input box focus across fallback and MirrorPage modes.
    func phaseStopMirrorFocus() {
        let savedLastOtherApp = lastOtherApp
        let savedOnFocusDispatched = hud.mirrorPage.onFocusDispatched
        defer {
            // Restore clean scratch state before phaseLayout() runs
            try? FileManager.default.removeItem(atPath: mirrorSuspendPath)
            if hudHidden { hud.toggleHidden() }
            if isStopOn() { Session.stop(false) }
            settings.set("mirror.visible", 0)
            hud.mirrorPage.cancelPendingFocus()
            hud.mirrorPage.onFocusDispatched = savedOnFocusDispatched
            try? FileManager.default.removeItem(atPath: mirrorPageDir)
            try? FileManager.default.removeItem(atPath: mirrorTranscriptPath)
            try? FileManager.default.removeItem(atPath: mirrorOwnerPath)
            hud.mirror.makeFirstResponder(nil)
            hud.mirrorPreviousApp = nil
            hud.input.previousApp = nil
            lastOtherApp = savedLastOtherApp
            hud.pendingInput = nil
            hud.pendingBar.removeFromSuperlayer()
            hud.reloadFeed(force: true)
            hud.refresh()
            reach { self.hud.lastActivity == .waiting && !self.hud.mirror.isVisible }
        }

        // W60. Fallback AppKit feed mode (no mirror/index.html yet): Stop opens closed Mirror & focuses input,
        // resuming does NOT focus input, and Stop while Mirror is already open also focuses input.
        // Value: protects=issue 28 fallback path: pressing Stop opens closed Mirror, activates it, and focuses
        //   the AppKit MessageField both when closed and when already open; resuming never force-focuses;
        //   fails_when=toggleStop skips focusMirrorInput, misses already-open Mirror, or focuses on resume;
        //   no_claim=real OS app activation (main.swift replaces hud.activateMirror so the scratch HUD never steals focus)
        report.test("W60", "fallback Mirror: Stop opens closed Mirror and focuses Input box, already-open Stop focuses too, resume does not") { expect in
            // Arrange
            if isStopOn() { Session.stop(false) }
            settings.set("mirror.visible", 0)
            hud.mirror.makeFirstResponder(nil)
            hud.mirrorPreviousApp = nil
            hud.input.previousApp = nil
            let otherApps = NSWorkspace.shared.runningApplications.filter {
                !$0.isTerminated && $0.processIdentifier != ProcessInfo.processInfo.processIdentifier
            }
            let firstApp = otherApps.first
            let secondApp = otherApps.dropFirst().first
            if let firstApp { lastOtherApp = firstApp }
            hud.reloadFeed(force: true)
            let closedBefore = !hud.mirror.isVisible
            let activationsBeforeStop = mirrorActivations

            // Act 1: press Stop while Mirror is closed
            hud.toggleStop()
            let openedVisible = hud.mirror.isVisible
            let openedSetting = settings.isOn("mirror.visible")
            let openedActivations = mirrorActivations
            let openedFocused = isFallbackInputFocused
            let openedInputPreviousApp = hud.input.previousApp
            let openedMirrorPreviousApp = hud.mirrorPreviousApp

            // Act 2: clear first responder and press Stop again (resuming)
            hud.mirror.makeFirstResponder(nil)
            let activationsBeforeResume = mirrorActivations
            hud.toggleStop()
            let resumedStopped = isStopOn()
            let resumedActivations = mirrorActivations
            let resumedFocused = isFallbackInputFocused

            // Act 3: switch apps between Stops without Esc/Enter; press Stop with Mirror already open
            if let secondApp { lastOtherApp = secondApp }
            let alreadyOpenBefore = hud.mirror.isVisible && settings.isOn("mirror.visible")
            let activationsBeforeAlreadyOpen = mirrorActivations
            hud.toggleStop()
            let alreadyOpenActivations = mirrorActivations
            let alreadyOpenFocused = isFallbackInputFocused
            let refreshedInputPreviousApp = hud.input.previousApp
            let refreshedMirrorPreviousApp = hud.mirrorPreviousApp

            // Assert
            expect.equal(closedBefore, true, "Mirror starts closed")
            expect.equal(openedSetting, true, "mirror.visible turned on when Stop opens closed Mirror")
            expect.equal(openedVisible, true, "Mirror window visible after Stop")
            expect.equal(openedActivations, activationsBeforeStop + 1, "activateMirror called once when Stop opens Mirror")
            expect.equal(openedFocused, true, "fallback MessageField focused after Stop opens Mirror")
            if let firstApp {
                expect.isTrue(openedInputPreviousApp === firstApp, found: String(describing: openedInputPreviousApp?.processIdentifier),
                              expected: "input.previousApp set from lastOtherApp (\(firstApp.processIdentifier))")
            }
            expect.isTrue(openedMirrorPreviousApp == nil, found: String(describing: openedMirrorPreviousApp?.processIdentifier),
                          expected: "mirrorPreviousApp stays nil in fallback mode")
            expect.equal(resumedStopped, false, "Stop cleared on second press")
            expect.equal(resumedActivations, activationsBeforeResume, "resuming Stop does not activate Mirror")
            expect.equal(resumedFocused, false, "resuming Stop does not force-focus MessageField")
            expect.equal(alreadyOpenBefore, true, "Mirror is already open before third Stop")
            expect.equal(alreadyOpenActivations, activationsBeforeAlreadyOpen + 1, "activateMirror called when Stop pressed with Mirror already open")
            expect.equal(alreadyOpenFocused, true, "fallback MessageField focused when Stop pressed with Mirror already open")
            if let secondApp {
                expect.isTrue(refreshedInputPreviousApp === secondApp, found: String(describing: refreshedInputPreviousApp?.processIdentifier),
                              expected: "input.previousApp refreshed to new lastOtherApp (\(secondApp.processIdentifier))")
            }
            expect.isTrue(refreshedMirrorPreviousApp == nil, found: String(describing: refreshedMirrorPreviousApp?.processIdentifier),
                          expected: "mirrorPreviousApp stays nil across fallback Stops")
        }

        // Prepare minimal MirrorPage fixtures (stub page does not auto-post "ready", so delivery is deterministic)
        try? FileManager.default.createDirectory(atPath: mirrorPageDir, withIntermediateDirectories: true)
        try? "<!doctype html><html><body></body></html>\n".write(toFile: mirrorPagePath, atomically: true, encoding: .utf8)
        try? "issue-28-session\n".write(toFile: mirrorOwnerPath, atomically: true, encoding: .utf8)
        try? "{\"sessionId\":\"issue-28-session\",\"rows\":[]}\n".write(toFile: mirrorTranscriptPath, atomically: true, encoding: .utf8)

        var focusDispatched = 0
        hud.mirrorPage.onFocusDispatched = { focusDispatched += 1 }

        // W61. MirrorPage mode: cold load queues pendingFocusInput and dispatches on "ready";
        // remembers mirrorPreviousApp from lastOtherApp; resume does not focus; already-open + ready focuses immediately.
        // Value: protects=issue 28 web view path and cold-load ready race: Stop opens closed Mirror, remembers
        //   mirrorPreviousApp, queues pendingFocusInput while !isReady, dispatches focus on "ready", ignores
        //   resume, and focuses immediately when Mirror is already open and ready;
        //   fails_when=focus is lost before "ready", mirrorPreviousApp stays nil, or already-open Stop fails to focus;
        //   no_claim=real JS textarea focus inside WKWebView (tested in packages/mirror LiveArea.spec.tsx)
        report.test("W61", "MirrorPage: Stop queues focus until ready, remembers previous app, skips resume, and focuses immediately when already open") { expect in
            // Arrange
            if isStopOn() { Session.stop(false) }
            settings.set("mirror.visible", 0)
            hud.mirror.makeFirstResponder(nil)
            hud.mirrorPreviousApp = nil
            focusDispatched = 0
            let otherApps = NSWorkspace.shared.runningApplications.filter {
                !$0.isTerminated && $0.processIdentifier != ProcessInfo.processInfo.processIdentifier
            }
            let seededApp = otherApps.first
            let secondApp = otherApps.dropFirst().first
            // Simulate a leftover fallback previousApp before transitioning to MirrorPage
            hud.input.previousApp = seededApp
            if let seededApp { lastOtherApp = seededApp }
            let activationsBeforeColdStop = mirrorActivations

            // Act 1: Stop while Mirror is closed and MirrorPage is not yet ready
            hud.toggleStop()
            let visibleAfterStop = hud.mirror.isVisible
            let webViewShown = !hud.mirrorPage.webView.isHidden
            let readyBeforeMsg = hud.mirrorPage.isReady
            let pendingBeforeMsg = hud.mirrorPage.pendingFocusInput
            let dispatchedBeforeMsg = focusDispatched
            let activationsAfterColdStop = mirrorActivations
            let rememberedApp = hud.mirrorPreviousApp
            let fallbackPreviousAfterColdStop = hud.input.previousApp

            // Act 2: MirrorPage posts "ready"
            hud.mirrorPage.handlePageMessage(["type": "ready"])
            let readyAfterMsg = hud.mirrorPage.isReady
            let pendingAfterMsg = hud.mirrorPage.pendingFocusInput
            let dispatchedAfterMsg = focusDispatched
            let webViewFocusedAfterReady = isMirrorWebViewFocused

            // Act 3: press Stop again (resuming) -> must NOT force-focus
            hud.mirror.makeFirstResponder(nil)
            let activationsBeforeResume = mirrorActivations
            hud.toggleStop()
            let dispatchedAfterResume = focusDispatched
            let activationsAfterResume = mirrorActivations
            let webViewFocusedAfterResume = isMirrorWebViewFocused

            // Act 4: switch apps between Stops without Esc/Enter; press Stop while MirrorPage is already open and ready
            if let secondApp { lastOtherApp = secondApp }
            let activationsBeforeWarmStop = mirrorActivations
            hud.toggleStop()
            let dispatchedAfterWarmStop = focusDispatched
            let pendingAfterWarmStop = hud.mirrorPage.pendingFocusInput
            let activationsAfterWarmStop = mirrorActivations
            let webViewFocusedAfterWarmStop = isMirrorWebViewFocused
            let refreshedMirrorApp = hud.mirrorPreviousApp
            let fallbackPreviousAfterWarmStop = hud.input.previousApp

            // Assert
            expect.equal(visibleAfterStop, true, "Mirror visible after Stop")
            expect.equal(webViewShown, true, "MirrorPage webView unhidden immediately on Stop")
            expect.equal(readyBeforeMsg, false, "MirrorPage not ready before ready message")
            expect.equal(pendingBeforeMsg, true, "pendingFocusInput queued while MirrorPage loads")
            expect.equal(dispatchedBeforeMsg, 0, "focus not dispatched before ready")
            expect.equal(activationsAfterColdStop, activationsBeforeColdStop + 1, "activateMirror called on cold Stop")
            if let seededApp {
                expect.isTrue(rememberedApp === seededApp, found: String(describing: rememberedApp?.processIdentifier),
                              expected: "mirrorPreviousApp set from lastOtherApp (\(seededApp.processIdentifier))")
            }
            expect.isTrue(fallbackPreviousAfterColdStop == nil, found: String(describing: fallbackPreviousAfterColdStop?.processIdentifier),
                          expected: "input.previousApp cleared when switching to MirrorPage")
            expect.equal(readyAfterMsg, true, "MirrorPage marked ready")
            expect.equal(pendingAfterMsg, false, "pendingFocusInput consumed on ready")
            expect.equal(dispatchedAfterMsg, 1, "queued focus dispatched once when ready arrived")
            expect.equal(webViewFocusedAfterReady, true, "Mirror webView became first responder on ready")
            expect.equal(dispatchedAfterResume, 1, "resuming Stop does not dispatch focus")
            expect.equal(activationsAfterResume, activationsBeforeResume, "resuming Stop does not activate Mirror")
            expect.equal(webViewFocusedAfterResume, false, "resuming Stop does not re-focus webView")
            expect.equal(dispatchedAfterWarmStop, 2, "Stop while Mirror is already open and ready dispatches focus immediately")
            expect.equal(pendingAfterWarmStop, false, "no pending flag left after immediate focus")
            expect.equal(activationsAfterWarmStop, activationsBeforeWarmStop + 1, "activateMirror called on already-open Stop")
            expect.equal(webViewFocusedAfterWarmStop, true, "Mirror webView became first responder on already-open Stop")
            if let secondApp {
                expect.isTrue(refreshedMirrorApp === secondApp, found: String(describing: refreshedMirrorApp?.processIdentifier),
                              expected: "mirrorPreviousApp refreshed to new lastOtherApp (\(secondApp.processIdentifier))")
            }
            expect.isTrue(fallbackPreviousAfterWarmStop == nil, found: String(describing: fallbackPreviousAfterWarmStop?.processIdentifier),
                          expected: "input.previousApp stays nil in MirrorPage mode")
        }

        // W62. Pending focus is cleared if Mirror is closed or Stop is toggled off before "ready" arrives.
        // Value: protects=issue 28 cancellation paths: closing Mirror or resuming before "ready" drops pendingFocusInput;
        //   fails_when=stale pendingFocusInput still fires on a later "ready" message;
        //   no_claim=real WKWebView navigation timing
        report.test("W62", "pending MirrorPage focus is cleared if Mirror closes or Stop toggles off before ready") { expect in
            // Arrange 1: bump index.html mtime so load() resets isReady = false
            if isStopOn() { Session.stop(false) }
            settings.set("mirror.visible", 0)
            focusDispatched = 0
            try? FileManager.default.setAttributes([.modificationDate: Date().addingTimeInterval(2)], ofItemAtPath: mirrorPagePath)

            // Act 1: Stop queues pending focus, then Mirror closes before "ready"
            hud.toggleStop()
            let pendingAfterFirstStop = hud.mirrorPage.pendingFocusInput
            settings.set("mirror.visible", 0)
            let pendingAfterClose = hud.mirrorPage.pendingFocusInput
            hud.mirrorPage.handlePageMessage(["type": "ready"])
            let dispatchedAfterCloseReady = focusDispatched

            // Arrange 2: bump index.html mtime again so load() resets isReady = false
            Session.stop(false)
            try? FileManager.default.setAttributes([.modificationDate: Date().addingTimeInterval(4)], ofItemAtPath: mirrorPagePath)

            // Act 2: Stop queues pending focus, then Stop toggles off (resumes) before "ready"
            hud.toggleStop()
            let pendingAfterSecondStop = hud.mirrorPage.pendingFocusInput
            hud.toggleStop()
            let pendingAfterResume = hud.mirrorPage.pendingFocusInput
            hud.mirrorPage.handlePageMessage(["type": "ready"])
            let dispatchedAfterResumeReady = focusDispatched

            // Assert
            expect.equal(pendingAfterFirstStop, true, "pendingFocusInput armed after cold Stop (case 1)")
            expect.equal(pendingAfterClose, false, "closing Mirror clears pendingFocusInput")
            expect.equal(dispatchedAfterCloseReady, 0, "ready after closing Mirror does not dispatch focus")
            expect.equal(pendingAfterSecondStop, true, "pendingFocusInput armed after cold Stop (case 2)")
            expect.equal(pendingAfterResume, false, "toggling Stop off clears pendingFocusInput")
            expect.equal(dispatchedAfterResumeReady, 0, "ready after toggling Stop off does not dispatch focus")
        }

        // W63. Concealed HUD (hudHidden or mirrorSuspendPath) never focuses or activates Mirror on Stop.
        // Value: protects=issue 28 concealment guards: Stop while HUD is hidden or Mirror is suspended never
        //   activates the HUD, never focuses the Input box, and never queues pendingFocusInput;
        //   fails_when=Stop steals focus while HUD is concealed;
        //   no_claim=real claudeInFront CGWindowList (covered by U162/U163)
        report.test("W63", "Stop never activates or focuses Mirror while HUD is hidden or Mirror is suspended") { expect in
            // Arrange 1: hide the entire HUD
            if isStopOn() { Session.stop(false) }
            settings.set("mirror.visible", 0)
            hud.mirror.makeFirstResponder(nil)
            focusDispatched = 0
            hud.toggleHidden()
            let activationsBeforeHiddenStop = mirrorActivations

            // Act 1: press Stop while hudHidden is true
            hud.toggleStop()
            let alphaWhileHidden = hud.mirror.alphaValue
            let activationsAfterHiddenStop = mirrorActivations
            let dispatchedWhileHidden = focusDispatched
            let pendingWhileHidden = hud.mirrorPage.pendingFocusInput

            // Arrange 2: unhide HUD, then create mirror-suspend
            hud.toggleStop()
            settings.set("mirror.visible", 0)
            hud.toggleHidden()
            FileManager.default.createFile(atPath: mirrorSuspendPath, contents: Data())
            let activationsBeforeSuspendStop = mirrorActivations

            // Act 2: press Stop while mirror-suspend is present
            hud.toggleStop()
            let alphaWhileSuspended = hud.mirror.alphaValue
            let activationsAfterSuspendStop = mirrorActivations
            let dispatchedWhileSuspended = focusDispatched
            let pendingWhileSuspended = hud.mirrorPage.pendingFocusInput

            // Assert
            expect.equal(alphaWhileHidden, 0, "Mirror remains concealed while hudHidden")
            expect.equal(activationsAfterHiddenStop, activationsBeforeHiddenStop, "Stop while hudHidden does not activate Mirror")
            expect.equal(dispatchedWhileHidden, 0, "Stop while hudHidden does not dispatch focus")
            expect.equal(pendingWhileHidden, false, "Stop while hudHidden does not queue pending focus")
            expect.equal(alphaWhileSuspended, 0, "Mirror remains concealed while mirror-suspend exists")
            expect.equal(activationsAfterSuspendStop, activationsBeforeSuspendStop, "Stop while mirror-suspend does not activate Mirror")
            expect.equal(dispatchedWhileSuspended, 0, "Stop while mirror-suspend does not dispatch focus")
            expect.equal(pendingWhileSuspended, false, "Stop while mirror-suspend does not queue pending focus")
        }
    }
}
