//
//  ShareViewController.swift
//  PlaySave
//
//  Frictionless save with clear feedback: grab the shared URL, stash it in the
//  App Group, show "Saved to PlaySave ✓" (or an error) briefly, then dismiss.
//  No category questions — the app handles categorization later.
//

import UIKit
import SwiftUI
import UniformTypeIdentifiers

class ShareViewController: UIViewController {

    private static let appGroupID = "group.com.wymas.Playbook"

    // The system presents share extensions as a white page sheet by default
    // (the "big white screen"), which then resizes when content loads (the
    // glitch). Present over full screen so only our own card is visible.
    required init?(coder: NSCoder) {
        super.init(coder: coder)
        configurePresentation()
    }

    override init(nibName nibNameOrNil: String?, bundle nibBundleOrNil: Bundle?) {
        super.init(nibName: nibNameOrNil, bundle: nibBundleOrNil)
        configurePresentation()
    }

    private func configurePresentation() {
        modalPresentationStyle = .overFullScreen
        modalTransitionStyle = .crossDissolve
        isModalInPresentation = true
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .clear
        view.isOpaque = false

        let root = ShareStatusView(
            extract: { await Self.extractURL(from: self.extensionContext) },
            save: { url in Self.save(url: url) },
            limitBlocked: { Self.freeLimitBlocked() },
            done: { [weak self] in
                self?.extensionContext?.completeRequest(returningItems: [], completionHandler: nil)
            },
            openApp: { [weak self] url in self?.openMainApp(sharedURL: url) }
        )
        let host = UIHostingController(rootView: root)
        host.view.backgroundColor = .clear
        host.view.isOpaque = false
        if #available(iOS 16.4, *) { host.safeAreaRegions = .container }
        addChild(host)
        host.view.frame = view.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(host.view)
        host.didMove(toParent: self)
    }

    // MARK: Open the main app (categorize sheet for the pending clip)

    private func openMainApp(sharedURL: String?) {
        var comps = URLComponents()
        comps.scheme = "playsave"
        comps.host = "import"
        if let sharedURL { comps.queryItems = [URLQueryItem(name: "url", value: sharedURL)] }
        guard let deepLink = comps.url else { return }

        // Extensions can't call UIApplication.shared directly; walk the
        // responder chain to reach the UIApplication instance.
        var responder: UIResponder? = self
        while let r = responder {
            if let app = r as? UIApplication {
                app.open(deepLink, options: [:]) { [weak self] ok in
                    self?.extensionContext?.completeRequest(returningItems: [], completionHandler: nil)
                }
                return
            }
            responder = r.next
        }
        extensionContext?.open(deepLink) { [weak self] ok in
            self?.extensionContext?.completeRequest(returningItems: [], completionHandler: nil)
        }
    }

    // MARK: Save to App Group inbox (de-duplicated). Returns success.

    @discardableResult
    static func save(url: String) -> Bool {
        guard !url.isEmpty, let fileURL = sharedFileURL() else { return false }
        var arr: [[String: String]] = []
        if let data = try? Data(contentsOf: fileURL),
           let existing = (try? JSONSerialization.jsonObject(with: data)) as? [[String: String]] {
            arr = existing
        }
        if !arr.contains(where: { $0["url"] == url }) {
            arr.append(["url": url])
        }
        guard let data = try? JSONSerialization.data(withJSONObject: arr) else { return false }
        do {
            try data.write(to: fileURL, options: .atomic)
            return true
        } catch {
            return false
        }
    }

    static func sharedFileURL() -> URL? {
        FileManager.default
            .containerURL(forSecurityApplicationGroupIdentifier: appGroupID)?
            .appendingPathComponent("pendingCategorized.json")
    }

    // MARK: Free limit (5 saves or shares) — written by the app (build 12+)

    /// True when the signed-in coach has used the free saves/shares and isn't
    /// subscribed. The clip is still queued so it lands after they upgrade.
    static func freeLimitBlocked() -> Bool {
        guard let url = FileManager.default
                .containerURL(forSecurityApplicationGroupIdentifier: appGroupID)?
                .appendingPathComponent("freeLimit.json"),
              let data = try? Data(contentsOf: url),
              let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return false }
        return obj["blocked"] as? Bool ?? false
    }

    // MARK: URL extraction (async)

    static func extractURL(from context: NSExtensionContext?) async -> String? {
        guard let items = context?.inputItems as? [NSExtensionItem] else { return nil }
        let urlType = UTType.url.identifier
        let textType = UTType.plainText.identifier

        for item in items {
            for provider in item.attachments ?? [] {
                if provider.hasItemConformingToTypeIdentifier(urlType),
                   let s = await loadString(provider, urlType) {
                    return firstURL(in: s) ?? s
                }
            }
        }
        // Fall back to any text attachment that contains a link.
        for item in items {
            for provider in item.attachments ?? [] {
                if provider.hasItemConformingToTypeIdentifier(textType),
                   let s = await loadString(provider, textType),
                   let link = firstURL(in: s) {
                    return link
                }
            }
        }
        return nil
    }

    private static func loadString(_ provider: NSItemProvider, _ type: String) async -> String? {
        await withCheckedContinuation { cont in
            provider.loadItem(forTypeIdentifier: type, options: nil) { data, _ in
                if let u = data as? URL { cont.resume(returning: u.absoluteString) }
                else if let s = data as? String { cont.resume(returning: s) }
                else if let d = data as? Data, let s = String(data: d, encoding: .utf8) {
                    cont.resume(returning: s)
                } else { cont.resume(returning: nil) }
            }
        }
    }

    private static func firstURL(in text: String) -> String? {
        let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue)
        let range = NSRange(text.startIndex..., in: text)
        guard let match = detector?.firstMatch(in: text, options: [], range: range),
              let r = Range(match.range, in: text) else { return nil }
        return String(text[r])
    }
}

// MARK: - Status UI

private enum ShareStatus { case saving, saved, failed, limit }

struct ShareStatusView: View {
    let extract: () async -> String?
    let save: (String) -> Bool
    let limitBlocked: () -> Bool
    let done: () -> Void
    let openApp: (String?) -> Void

    @State private var status: ShareStatus = .saving
    @State private var savedURL: String?
    @State private var shown = false

    private let cardBG = Color(red: 0.09, green: 0.10, blue: 0.13)
    private let accent = Color(red: 0.20, green: 0.83, blue: 0.45)

    var body: some View {
        ZStack(alignment: .bottom) {
            Color.black.opacity(shown ? 0.45 : 0)
                .ignoresSafeArea()

            card
                .offset(y: shown ? 0 : 320)
                .opacity(shown ? 1 : 0)
        }
        .environment(\.colorScheme, .dark)
        .task { await run() }
    }

    private var card: some View {
        VStack(spacing: 14) {
            Capsule().fill(Color.white.opacity(0.18)).frame(width: 36, height: 5)
            HStack(spacing: 8) {
                Image(systemName: "football.fill").foregroundStyle(accent)
                Text("PlaySave").font(.subheadline.weight(.semibold)).foregroundStyle(.white.opacity(0.7))
            }
            ZStack {
                icon
            }
            .frame(width: 56, height: 56)
            Text(message)
                .font(.title3.weight(.bold))
                .foregroundStyle(.white)
                .multilineTextAlignment(.center)
                .id(message)
                .transition(.opacity)
            Text(subtitle)
                .font(.footnote)
                .foregroundStyle(.white.opacity(0.55))
                .multilineTextAlignment(.center)
            buttons
        }
        .frame(maxWidth: .infinity)
        .frame(height: 340)   // fixed height: no layout jump between states
        .padding(.horizontal, 24)
        .background(
            RoundedRectangle(cornerRadius: 28, style: .continuous)
                .fill(cardBG)
                .overlay(RoundedRectangle(cornerRadius: 28, style: .continuous)
                    .stroke(Color.white.opacity(0.08), lineWidth: 1))
        )
        .padding(.horizontal, 12)
        .padding(.bottom, 12)
        .shadow(color: .black.opacity(0.4), radius: 24, y: 10)
    }

    private var buttons: some View {
        VStack(spacing: 10) {
            Button { dismiss(thenOpen: true) } label: {
                Text(status == .limit ? "Open PlaySave to Upgrade" : "Open PlaySave")
                    .font(.headline)
                    .foregroundStyle(.black)
                    .frame(maxWidth: .infinity, minHeight: 50)
                    .background(accent, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            }
            Button { dismiss(thenOpen: false) } label: {
                Text("Done")
                    .font(.headline)
                    .foregroundStyle(.white)
                    .frame(maxWidth: .infinity, minHeight: 50)
                    .background(Color.white.opacity(0.10), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            }
        }
        .padding(.top, 6)
        // Always occupy space so the card never changes height.
        .opacity(status == .saved || status == .limit ? 1 : 0)
        .allowsHitTesting(status == .saved || status == .limit)
    }

    private func dismiss(thenOpen: Bool) {
        withAnimation(.easeIn(duration: 0.25)) { shown = false }
        Task {
            try? await Task.sleep(nanoseconds: 260_000_000)
            if thenOpen { openApp(savedURL) } else { done() }
        }
    }

    @ViewBuilder
    private var icon: some View {
        switch status {
        case .saving:
            ProgressView().tint(.white).scaleEffect(1.4)
        case .saved:
            Image(systemName: "checkmark.circle.fill")
                .font(.system(size: 52))
                .foregroundStyle(accent)
                .transition(.scale.combined(with: .opacity))
        case .failed:
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.system(size: 44))
                .foregroundStyle(.orange)
                .transition(.scale.combined(with: .opacity))
        case .limit:
            Image(systemName: "lock.circle.fill")
                .font(.system(size: 52))
                .foregroundStyle(.orange)
                .transition(.scale.combined(with: .opacity))
        }
    }

    private var message: String {
        switch status {
        case .saving: return "Saving…"
        case .saved:  return "Saved to PlaySave ✓"
        case .failed: return "Couldn't save — try again"
        case .limit:  return "Free saves used up"
        }
    }

    private var subtitle: String {
        switch status {
        case .saving: return "Grabbing your clip"
        case .saved:  return "Categorize it now?"
        case .failed: return "Make sure you shared a link."
        case .limit:  return "You've used your 5 free saves or shares. Open PlaySave to upgrade — this clip will be waiting."
        }
    }

    private func run() async {
        withAnimation(.spring(response: 0.42, dampingFraction: 0.86)) { shown = true }
        let url = await extract()
        let ok = url.map { save($0) } ?? false
        savedURL = url
        try? await Task.sleep(nanoseconds: 350_000_000)
        let blocked = ok && limitBlocked()
        withAnimation(.spring(response: 0.35, dampingFraction: 0.7)) {
            status = blocked ? .limit : (ok ? .saved : .failed)
        }
        // Once saved, wait for the user: Open PlaySave or Done.
        guard !ok else { return }
        try? await Task.sleep(nanoseconds: 1_700_000_000)
        withAnimation(.easeIn(duration: 0.28)) { shown = false }
        try? await Task.sleep(nanoseconds: 300_000_000)
        done()
    }
}
