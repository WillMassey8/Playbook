import SwiftUI
import os
import Combine
import UIKit
import WebKit
import SafariServices

// MARK: - Native feel for the WKWebView shell (build 11)
//
// Everything here removes a "this is a web page" tell:
//  • haptics bridge  • native share sheet  • in-app Safari / native app for links
//  • native offline screen instead of a blank page  • status-bar style per screen
//  • no keyboard "< > Done" accessory bar  • page never left shifted after the keyboard

/// Shared UI state between the WKWebView coordinator and SwiftUI.
@MainActor
final class PlaySaveShellState: ObservableObject {
    static let shared = PlaySaveShellState()
    /// true → light status-bar text (dark screens: feed, clip player, dark theme)
    @Published var lightStatusBar = false
    @Published var loadFailed = false
    @Published var pageColor = PlaySaveTheme.fog
    weak var webView: WKWebView?

    func retry() {
        loadFailed = false
        guard let webView else { return }
        if webView.url == nil || webView.url?.absoluteString == "about:blank" {
            webView.load(URLRequest(url: ContentView.webAppURL))
        } else {
            webView.reload()
        }
    }
}

enum PlaySaveTheme {
    static let fog = Color(red: 0xF3 / 255, green: 0xF8 / 255, blue: 0xF1 / 255)      // chalk-green page
    static let fogUI = UIColor(red: 0xF3 / 255, green: 0xF8 / 255, blue: 0xF1 / 255, alpha: 1)
    static let ink = Color(red: 0x0B / 255, green: 0x24 / 255, blue: 0x14 / 255)      // dark turf ink
    static let field = UIColor(red: 0x1A / 255, green: 0x73 / 255, blue: 0x38 / 255, alpha: 1)
    static let rust = Color(red: 0xB8 / 255, green: 0x44 / 255, blue: 0x00 / 255)

    static func uiColor(hex: String) -> UIColor? {
        var s = hex.trimmingCharacters(in: .whitespaces)
        if s.hasPrefix("#") { s.removeFirst() }
        guard s.count == 6, let v = UInt32(s, radix: 16) else { return nil }
        return UIColor(red: CGFloat((v >> 16) & 0xFF) / 255, green: CGFloat((v >> 8) & 0xFF) / 255,
                       blue: CGFloat(v & 0xFF) / 255, alpha: 1)
    }
}

enum PlaySaveHaptics {
    // Retained generators, prepared ahead of the tap (a throw-away generator created at tap time is the classic
    // "no haptic" bug: the Taptic Engine is not spun up yet and the tick is dropped).
    private static let selection = UISelectionFeedbackGenerator()
    private static let soft = UIImpactFeedbackGenerator(style: .soft)
    private static let light = UIImpactFeedbackGenerator(style: .light)
    private static let medium = UIImpactFeedbackGenerator(style: .medium)
    private static let rigid = UIImpactFeedbackGenerator(style: .rigid)
    private static let heavy = UIImpactFeedbackGenerator(style: .heavy)
    private static let notify = UINotificationFeedbackGenerator()
    private static let log = Logger(subsystem: "com.wymas.Playbook", category: "haptic")
    /// Count of haptics actually fired (diagnostics / simulator QA read it from the unified log).
    private(set) static var fired = 0

    static func prepareAll() {
        selection.prepare(); light.prepare(); medium.prepare(); rigid.prepare(); notify.prepare()
    }

    static func play(_ style: String) {
        // UIKit feedback generators must be driven from the main thread.
        if !Thread.isMainThread { DispatchQueue.main.async { play(style) }; return }
        if style == "prepare" { prepareAll(); return }
        fired += 1
        log.notice("haptic \(style, privacy: .public) #\(fired)")
        switch style {
        case "success":   notify.notificationOccurred(.success); notify.prepare()
        case "warning":   notify.notificationOccurred(.warning); notify.prepare()
        case "error":     notify.notificationOccurred(.error); notify.prepare()
        case "soft":      soft.impactOccurred(); soft.prepare()
        case "light":     light.impactOccurred(); light.prepare()
        case "medium":    medium.impactOccurred(); medium.prepare()
        case "rigid":     rigid.impactOccurred(); rigid.prepare()
        case "heavy":     heavy.impactOccurred(); heavy.prepare()
        case "celebrate": celebrate()
        default:          selection.selectionChanged(); selection.prepare()
        }
    }

    /// "Thank you, Coach": a hit as the confetti leaves, a fading run of taps while it falls, then the success tick.
    private static func celebrate() {
        rigid.impactOccurred(intensity: 1.0)
        let steps: [(Double, () -> Void)] = [
            (0.09, { medium.impactOccurred(intensity: 0.85) }),
            (0.18, { light.impactOccurred(intensity: 0.75) }),
            (0.28, { light.impactOccurred(intensity: 0.55) }),
            (0.38, { soft.impactOccurred(intensity: 0.5) }),
            (0.50, { notify.notificationOccurred(.success) }),
        ]
        for (t, f) in steps { DispatchQueue.main.asyncAfter(deadline: .now() + t, execute: f) }
    }
}

/// Injected at document start so the web app knows which native features this
/// build has (older builds have no __pbShell and the web keeps its fallbacks).
enum PlaySaveShellInfo {
    static let caps = ["haptic", "share", "statusBar", "theme", "openURL", "offline", "confirm", "freeLimit", "analyticsEnv", "textSize", "autoplayKick", "shareSetup", "splashHandoff", "haptics2", "pageLock"]

    /// Where this binary is running, so the web app's analytics can flag internal
    /// traffic (is_internal / environment=test) without guessing (PR #25):
    ///   "simulator"  – iOS Simulator
    ///   "debug"      – Xcode debug build on a device
    ///   "testflight" – TestFlight build (receipt is sandboxReceipt)
    ///   "appstore"   – App Store release
    static var runtimeEnv: String {
        #if targetEnvironment(simulator)
        return "simulator"
        #elseif DEBUG
        return "debug"
        #else
        if Bundle.main.appStoreReceiptURL?.lastPathComponent == "sandboxReceipt" { return "testflight" }
        return "appstore"
        #endif
    }
    static var userScript: WKUserScript {
        let v = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
        let b = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? ""
        let capsJSON = "[" + caps.map { "\"\($0)\"" }.joined(separator: ",") + "]"
        let js = "window.__pbShell = { version: \"\(v)\", build: \"\(b)\", env: \"\(runtimeEnv)\", textScale: \(PlaySaveTextSize.scale), caps: \(capsJSON) };"
        return WKUserScript(source: js, injectionTime: .atDocumentStart, forMainFrameOnly: true)
    }
}

@MainActor
enum PlaySavePresenter {
    static func top(from webView: WKWebView?) -> UIViewController? {
        var vc = webView?.window?.rootViewController
            ?? UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first?.rootViewController
        while let p = vc?.presentedViewController, !p.isBeingDismissed { vc = p }
        return vc
    }

    /// Hosts that have a native app: try the app via its universal link first.
    private static let appHosts: Set<String> = [
        "x.com", "twitter.com", "mobile.twitter.com", "www.x.com",
        "instagram.com", "www.instagram.com",
        "tiktok.com", "www.tiktok.com", "vm.tiktok.com", "m.tiktok.com",
        "facebook.com", "www.facebook.com", "m.facebook.com", "fb.watch",
        "youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be",
    ]

    /// Links never leave for the Safari app: social links open their native app
    /// (or an in-app Safari sheet if it isn't installed); everything else
    /// (terms, privacy, support) opens in an in-app Safari sheet.
    static func open(_ url: URL, from webView: WKWebView?) {
        let scheme = url.scheme?.lowercased() ?? ""
        guard scheme == "http" || scheme == "https" else {
            UIApplication.shared.open(url)   // mailto:, tel:, itms-apps:, settings
            return
        }
        let host = url.host?.lowercased() ?? ""
        if host == "apps.apple.com" || host == "itunes.apple.com" {
            UIApplication.shared.open(url); return
        }
        if appHosts.contains(host) {
            UIApplication.shared.open(url, options: [.universalLinksOnly: true]) { opened in
                if !opened { Task { @MainActor in presentSafari(url, from: webView) } }
            }
        } else {
            presentSafari(url, from: webView)
        }
    }

    static func presentSafari(_ url: URL, from webView: WKWebView?) {
        guard let top = top(from: webView) else { UIApplication.shared.open(url); return }
        let cfg = SFSafariViewController.Configuration()
        cfg.barCollapsingEnabled = true
        let sf = SFSafariViewController(url: url, configuration: cfg)
        sf.preferredControlTintColor = PlaySaveTheme.field
        sf.dismissButtonStyle = .done
        sf.modalPresentationStyle = .pageSheet
        top.present(sf, animated: true)
    }

    static func share(url: URL, title: String?, from webView: WKWebView?, done: @escaping (Bool) -> Void) {
        guard let top = top(from: webView) else { done(false); return }
        let vc = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        if let pop = vc.popoverPresentationController, let v = webView {
            pop.sourceView = v
            pop.sourceRect = CGRect(x: v.bounds.midX, y: v.bounds.maxY - 120, width: 1, height: 1)
        }
        vc.completionWithItemsHandler = { _, completed, _, _ in done(completed) }
        top.present(vc, animated: true)
    }
}

extension WKWebView {
    /// Removes the "< > Done" form accessory bar above the keyboard (a classic
    /// web-view tell). Same technique Cordova/Capacitor use (HideKeyboardFormAccessoryBar).
    func playsaveHideInputAccessoryBar() {
        guard let content = scrollView.subviews.first(where: { String(describing: type(of: $0)).hasPrefix("WKContent") }),
              let base: AnyClass = object_getClass(content) else { return }
        let name = "\(NSStringFromClass(base))_PlaySaveNoAccessory"
        var cls: AnyClass? = NSClassFromString(name)
        if cls == nil, let made = objc_allocateClassPair(base, name, 0) {
            let block: @convention(block) (AnyObject) -> AnyObject? = { _ in nil }
            let imp = imp_implementationWithBlock(block)
            class_addMethod(made, #selector(getter: UIResponder.inputAccessoryView), imp, "@@:")
            objc_registerClassPair(made)
            cls = made
        }
        if let cls { object_setClass(content, cls) }
    }
}

/// Shown instead of a blank page when the web app can't load.
struct PlaySaveOfflineView: View {
    var onRetry: () -> Void
    @State private var busy = false
    var body: some View {
        ZStack {
            PlaySaveTheme.fog.ignoresSafeArea()
            VStack(spacing: 14) {
                Image(systemName: "wifi.slash")
                    .font(.system(size: 34, weight: .semibold))
                    .foregroundStyle(PlaySaveTheme.rust)
                    .padding(.bottom, 4)
                Text("You're offline")
                    .font(.custom("Georgia", size: 26))
                    .foregroundStyle(PlaySaveTheme.ink)
                Text("PlaySave needs a connection to load your playbook. Check Wi-Fi or cellular and try again.")
                    .font(.system(size: 15))
                    .foregroundStyle(PlaySaveTheme.ink.opacity(0.7))
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 36)
                Button {
                    UIImpactFeedbackGenerator(style: .light).impactOccurred()
                    busy = true
                    onRetry()
                    DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { busy = false }
                } label: {
                    HStack(spacing: 8) {
                        if busy { ProgressView().tint(.white) }
                        Text("Try Again").font(.system(size: 16, weight: .semibold))
                    }
                    .foregroundStyle(.white)
                    .frame(maxWidth: 240, minHeight: 50)
                    .background(PlaySaveTheme.ink, in: Capsule())
                }
                .padding(.top, 10)
                .accessibilityIdentifier("offline-retry")
            }
        }
        .accessibilityIdentifier("offline-screen")
    }
}
