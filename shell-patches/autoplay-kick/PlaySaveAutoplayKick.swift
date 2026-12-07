import UIKit
import WebKit

/// Guarantees clips start on their own when iOS would otherwise hold a muted
/// <video> back (Low Power Mode, aggressive thermal mitigation).
///
/// WebKit gives every <video> a per-element "needs a user gesture" restriction
/// while the phone is in Low Power Mode (HTMLMediaElement::initializeMediaSession
/// → RequireUserGestureForVideoDueToLowPowerMode; MediaElementSession::
/// playbackStateChangeAllowed rejects play() unless
/// document->processingUserGestureForMedia()). mediaTypesRequiringUserActionForPlayback = []
/// does not change that. But WKWebView.evaluateJavaScript(...) runs its script
/// with forceUserGesture:YES (WKWebView.mm), so a play() issued from here is a
/// user gesture to WebKit and lifts the restriction for that element.
///
/// This only drives the players the page already has (our own <video> via
/// window.__pbKick, and the Instagram/Facebook embed's own <video> via
/// window.__pbKickEmbed from EmbedAutoplay). It never downloads, stores or
/// re-hosts any video.
@MainActor
final class PlaySaveAutoplayKick {
    static let shared = PlaySaveAutoplayKick()

    private weak var webView: WKWebView?
    private var frames: [WKFrameInfo] = []
    private var timer: Timer?

    func attach(_ webView: WKWebView) {
        self.webView = webView
        let nc = NotificationCenter.default
        nc.addObserver(self, selector: #selector(refresh), name: .NSProcessInfoPowerStateDidChange, object: nil)
        nc.addObserver(self, selector: #selector(refresh), name: ProcessInfo.thermalStateDidChangeNotification, object: nil)
        nc.addObserver(self, selector: #selector(refresh), name: UIApplication.didBecomeActiveNotification, object: nil)
        refresh()
    }

    /// Called for every message from the injected embed script (one per frame load).
    func note(_ frame: WKFrameInfo) {
        guard !frame.isMainFrame else { return }
        frames.removeAll { $0.request.url == frame.request.url }
        frames.append(frame)
        if frames.count > 12 { frames.removeFirst(frames.count - 12) }
    }

    private var restricted: Bool {
        let p = ProcessInfo.processInfo
        return p.isLowPowerModeEnabled || p.thermalState == .serious || p.thermalState == .critical
    }

    @objc private func refresh() {
        timer?.invalidate()
        timer = nil
        guard restricted else { return }
        kick()
        timer = Timer.scheduledTimer(withTimeInterval: 1.0, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.kick() }
        }
    }

    private func kick() {
        guard let webView, UIApplication.shared.applicationState == .active else { return }
        webView.evaluateJavaScript("window.__pbKick && window.__pbKick()", completionHandler: nil)
        for frame in frames {
            webView.evaluateJavaScript("window.__pbKickEmbed && window.__pbKickEmbed()",
                                       in: frame, in: .page) { _ in }
        }
    }
}
