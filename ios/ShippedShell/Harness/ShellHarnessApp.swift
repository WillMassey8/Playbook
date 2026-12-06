import SwiftUI
import WebKit

/// CI-only stand-in for the shipping shell (~/Desktop/Playbook on Will's Mac,
/// not in git). Same shape as its ContentView: a full-bleed WKWebView on
/// playbook-pink.vercel.app, with PlaySaveLaunchSplash overlaid exactly as
/// INTEGRATION.md describes. Not shipped; used to build and record the splash.
@main
struct ShellHarnessApp: App {
    var body: some Scene {
        WindowGroup {
            if UserDefaults.standard.bool(forKey: "exportFrames") { FrameExportView() } else { HarnessContentView() }
        }
    }
}

struct HarnessContentView: View {
    static var webAppURL: URL {
        if let s = UserDefaults.standard.string(forKey: "webURL"), let u = URL(string: s) { return u }
        return URL(string: "https://playbook-pink.vercel.app")!
    }

    @State private var webReady = false
    @State private var showSplash = true

    var body: some View {
        ZStack {
            HarnessWebView(url: Self.webAppURL, onFirstLoad: { webReady = true })
                .ignoresSafeArea()
            if showSplash {
                PlaySaveLaunchSplash(isContentReady: webReady) { showSplash = false }
                    .transition(.opacity)
                    .zIndex(1)
            }
        }
    }
}

struct HarnessWebView: UIViewRepresentable {
    let url: URL
    let onFirstLoad: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(onFirstLoad: onFirstLoad) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.websiteDataStore = .default()
        let webView = WKWebView(frame: .zero, configuration: config)
        webView.isOpaque = false
        webView.backgroundColor = UIColor(red: 0.043, green: 0.141, blue: 0.078, alpha: 1)
        webView.scrollView.bounces = false
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.navigationDelegate = context.coordinator
        webView.load(URLRequest(url: url))
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKNavigationDelegate {
        let onFirstLoad: () -> Void
        private var fired = false
        init(onFirstLoad: @escaping () -> Void) { self.onFirstLoad = onFirstLoad }
        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { fire() }
        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { fire() }
        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { fire() }
        private func fire() {
            guard !fired else { return }
            fired = true
            DispatchQueue.main.async { self.onFirstLoad() }
        }
    }
}
