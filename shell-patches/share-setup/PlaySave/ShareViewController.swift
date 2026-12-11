//
//  ShareViewController.swift
//  PlaySave (share extension)
//
//  PLA-29: small compose-style sheet modelled on Apple's own share template
//  (SLComposeServiceViewController: small card, Cancel / Post in a navigation
//  bar, preview of the shared item): preview at the top, optional tag, Cancel
//  and Save in the bar. Save queues the clip in the App Group (the app ingests
//  it into the coach's account), shows a short "Saved" and closes.
//
//  States: signed out, offline, unsupported, duplicate, free limit reached.
//

import UIKit
import SwiftUI
import Combine
import Network
import ImageIO
import LinkPresentation
import UniformTypeIdentifiers

class ShareViewController: UIViewController {

    required init?(coder: NSCoder) {
        super.init(coder: coder)
        configurePresentation()
    }

    override init(nibName nibNameOrNil: String?, bundle nibBundleOrNil: Bundle?) {
        super.init(nibName: nibNameOrNil, bundle: nibBundleOrNil)
        configurePresentation()
    }

    // Over full screen + our own card: no big white page sheet that resizes.
    private func configurePresentation() {
        modalPresentationStyle = .overFullScreen
        modalTransitionStyle = .crossDissolve
        isModalInPresentation = true
    }

    private lazy var model = ShareSheetModel(context: extensionContext)

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .clear
        view.isOpaque = false
        model.close = { [weak self] in
            self?.extensionContext?.completeRequest(returningItems: [], completionHandler: nil)
        }
        model.openApp = { [weak self] link in self?.openMainApp(sharedURL: link) }
        let host = UIHostingController(rootView: ShareSheetView(model: model))
        host.view.backgroundColor = .clear
        host.view.isOpaque = false
        addChild(host)
        host.view.frame = view.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(host.view)
        host.didMove(toParent: self)
    }

    // MARK: Open the main app (playsave://import?url=…)

    private func openMainApp(sharedURL: String?) {
        var comps = URLComponents()
        comps.scheme = "playsave"
        comps.host = "import"
        if let sharedURL { comps.queryItems = [URLQueryItem(name: "url", value: sharedURL)] }
        guard let deepLink = comps.url else { return }
        // Extensions can't call UIApplication.shared; walk the responder chain.
        var responder: UIResponder? = self
        while let r = responder {
            if let app = r as? UIApplication {
                app.open(deepLink, options: [:]) { [weak self] _ in
                    self?.extensionContext?.completeRequest(returningItems: [], completionHandler: nil)
                }
                return
            }
            responder = r.next
        }
        extensionContext?.open(deepLink) { [weak self] _ in
            self?.extensionContext?.completeRequest(returningItems: [], completionHandler: nil)
        }
    }
}

// MARK: - Queue (App Group)

enum ShareQueue {
    static let fileName = "pendingCategorized.json"

    static func pending() -> [[String: String]] {
        guard let data = PlaySaveAppGroup.read(fileName),
              let arr = (try? JSONSerialization.jsonObject(with: data)) as? [[String: String]] else { return [] }
        return arr
    }

    static func contains(_ link: String) -> Bool {
        let k = PlaySaveLinks.key(link)
        return pending().contains { PlaySaveLinks.key($0["url"] ?? "") == k }
    }

    @discardableResult
    static func add(_ item: [String: String]) -> Bool {
        guard let link = item["url"], !link.isEmpty, PlaySaveAppGroup.container != nil else { return false }
        var ok = false
        PlaySaveAppGroup.update(fileName) { data in
            var arr = data.flatMap { (try? JSONSerialization.jsonObject(with: $0)) as? [[String: String]] } ?? []
            if !arr.contains(where: { $0["url"] == link }) { arr.append(item) }
            if let out = try? JSONSerialization.data(withJSONObject: arr) { data = out; ok = true }
        }
        return ok
    }

    /// Free limit (5 saves or shares), mirrored by the app into freeLimit.json.
    static func freeLimitBlocked() -> Bool {
        guard let data = PlaySaveAppGroup.read("freeLimit.json"),
              let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return false }
        return obj["blocked"] as? Bool ?? false
    }
}

// MARK: - Images: saved as files (full ≤1600 px + 320 px thumbnail), never held decoded

enum ShareMedia {
    /// Downsample straight from the file/data with ImageIO so a 48 MP photo never
    /// gets decoded in full inside the extension's small memory budget.
    static func downsample(_ source: CGImageSource, maxPixel: Int) -> CGImage? {
        let opts: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: maxPixel,
        ]
        return CGImageSourceCreateThumbnailAtIndex(source, 0, opts as CFDictionary)
    }

    static func writeJPEG(_ image: CGImage, to url: URL, quality: CGFloat) -> Bool {
        guard let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else { return false }
        CGImageDestinationAddImage(dest, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
        return CGImageDestinationFinalize(dest)
    }

    /// Returns (fullFileName, thumbFileName, thumbImage) inside App Group/ShareMedia.
    static func store(_ source: CGImageSource) -> (full: String, thumb: String, image: UIImage)? {
        guard let dir = PlaySaveAppGroup.mediaDir,
              let thumb = downsample(source, maxPixel: 320) else { return nil }
        let id = UUID().uuidString
        let fullName = "\(id).jpg", thumbName = "\(id)-thumb.jpg"
        let full = downsample(source, maxPixel: 1600) ?? thumb
        guard writeJPEG(full, to: dir.appendingPathComponent(fullName), quality: 0.8),
              writeJPEG(thumb, to: dir.appendingPathComponent(thumbName), quality: 0.75) else { return nil }
        return (fullName, thumbName, UIImage(cgImage: thumb))
    }
}

// MARK: - Model

@MainActor
final class ShareSheetModel: ObservableObject {
    enum Phase: Equatable { case loading, ready, saving, saved, limit, failed }
    enum Issue: Equatable { case none, signedOut, offline, unsupported, duplicate }

    @Published var phase: Phase = .loading
    @Published var issue: Issue = .none
    @Published var link: String?
    @Published var hostLabel = ""
    @Published var thumbnail: UIImage?
    @Published var tag = ""
    @Published var firstShareTip = false
    @Published var offline = false

    var close: () -> Void = {}
    var openApp: (String?) -> Void = { _ in }

    private let context: NSExtensionContext?
    private var media: (full: String, thumb: String)?
    let coachTitle = ShareSetupState.load().coachTitle

    init(context: NSExtensionContext?) { self.context = context }

    var canSave: Bool {
        phase == .ready && link != nil && issue != .unsupported && issue != .duplicate
    }

    func load() async {
        let online = await Self.isOnline()
        offline = !online
        let items = context?.inputItems as? [NSExtensionItem] ?? []
        let found = await Self.extractURL(from: items)
        guard let found, let scheme = URL(string: found)?.scheme?.lowercased(), scheme == "http" || scheme == "https" else {
            issue = .unsupported
            phase = .ready
            return
        }
        link = found
        hostLabel = Self.label(for: found)
        if PlaySaveSavedHistory.contains(found) || ShareQueue.contains(found) {
            issue = .duplicate
        } else if PlaySaveSharedKeychain.isSignedIn() == false {
            issue = .signedOut
        } else if !online {
            issue = .offline
        }
        phase = .ready
        // Preview: an image the host app attached, else the link's own preview (online only).
        var src = await Self.imageSource(from: items)
        if src == nil && online { src = await Self.linkPreviewSource(found) }
        if let src, let stored = ShareMedia.store(src) {
            media = (stored.full, stored.thumb)
            thumbnail = stored.image
        }
    }

    func save() {
        guard canSave, let link else { return }
        phase = .saving
        var item: [String: String] = ["url": link, "sharedAt": ISO8601DateFormatter().string(from: Date())]
        let cleanTag = tag.trimmingCharacters(in: .whitespacesAndNewlines)
        if !cleanTag.isEmpty { item["tag"] = String(cleanTag.prefix(40)) }
        if let media { item["image"] = media.full; item["thumb"] = media.thumb }
        guard ShareQueue.add(item) else {
            phase = .failed
            ShareHaptics.error()
            return
        }
        PlaySaveSavedHistory.add([link])
        let social = PlaySaveLinks.isSocial(link)
        let setup = ShareSetupState.mutate { s in
            s.shareCount += 1
            if s.firstShareAt == nil { s.firstShareAt = Date(); s.firstShareHost = PlaySaveLinks.host(link) }
            // Moment of need: first share from a social app → the app shows the
            // "Pin PlaySave" prompt on its next foreground.
            if social && s.pinnedAt == nil && s.promptShownAt == nil { s.promptPending = true }
        }
        firstShareTip = setup.shareCount == 1 && setup.pinnedAt == nil
        if ShareQueue.freeLimitBlocked() {
            phase = .limit
            ShareHaptics.warning()
            return
        }
        phase = .saved
        ShareHaptics.success()
        // Close quickly; a little longer the first time so the tip can be read.
        let hold: UInt64 = (firstShareTip || issue == .signedOut) ? 2_400_000_000 : 900_000_000
        Task {
            try? await Task.sleep(nanoseconds: hold)
            if phase == .saved { close() }
        }
    }

    // MARK: helpers

    static func label(for link: String) -> String {
        let h = PlaySaveLinks.host(link) ?? ""
        let names = ["instagram.com": "Instagram", "tiktok.com": "TikTok", "facebook.com": "Facebook",
                     "fb.watch": "Facebook", "x.com": "X", "twitter.com": "X", "youtube.com": "YouTube",
                     "youtu.be": "YouTube", "threads.net": "Threads", "hudl.com": "Hudl"]
        return names.first { h == $0.key || h.hasSuffix("." + $0.key) }?.value ?? h
    }

    static func isOnline() async -> Bool {
        #if DEBUG
        // Simulator QA only: the simulator shares the Mac's network, so force offline with a flag file.
        if let f = PlaySaveAppGroup.file("qaForceOffline"), FileManager.default.fileExists(atPath: f.path) { return false }
        #endif
        return await withCheckedContinuation { cont in
            let monitor = NWPathMonitor()
            var done = false
            let q = DispatchQueue(label: "playsave.share.path")
            monitor.pathUpdateHandler = { path in
                guard !done else { return }
                done = true
                monitor.cancel()
                cont.resume(returning: path.status == .satisfied)
            }
            monitor.start(queue: q)
            q.asyncAfter(deadline: .now() + 1.0) {
                guard !done else { return }
                done = true
                monitor.cancel()
                cont.resume(returning: true)   // unknown → don't block the coach
            }
        }
    }

    static func extractURL(from items: [NSExtensionItem]) async -> String? {
        let urlType = UTType.url.identifier
        let textType = UTType.plainText.identifier
        for item in items {
            for provider in item.attachments ?? [] where provider.hasItemConformingToTypeIdentifier(urlType) {
                if let s = await loadString(provider, urlType) { return firstURL(in: s) ?? s }
            }
        }
        for item in items {
            for provider in item.attachments ?? [] where provider.hasItemConformingToTypeIdentifier(textType) {
                if let s = await loadString(provider, textType), let l = firstURL(in: s) { return l }
            }
            // Some apps put the link only in the item's text.
            if let t = item.attributedContentText?.string, let l = firstURL(in: t) { return l }
        }
        return nil
    }

    private static func loadString(_ provider: NSItemProvider, _ type: String) async -> String? {
        await withCheckedContinuation { cont in
            provider.loadItem(forTypeIdentifier: type, options: nil) { data, _ in
                if let u = data as? URL { cont.resume(returning: u.absoluteString) }
                else if let s = data as? String { cont.resume(returning: s) }
                else if let d = data as? Data, let s = String(data: d, encoding: .utf8) { cont.resume(returning: s) }
                else { cont.resume(returning: nil) }
            }
        }
    }

    private static func firstURL(in text: String) -> String? {
        let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue)
        let range = NSRange(text.startIndex..., in: text)
        guard let m = detector?.firstMatch(in: text, options: [], range: range),
              let r = Range(m.range, in: text) else { return nil }
        return String(text[r])
    }

    /// An image the host app attached next to the link (file → no full decode).
    static func imageSource(from items: [NSExtensionItem]) async -> CGImageSource? {
        let imageType = UTType.image.identifier
        for item in items {
            for provider in item.attachments ?? [] where provider.hasItemConformingToTypeIdentifier(imageType) {
                let src: CGImageSource? = await withCheckedContinuation { cont in
                    provider.loadFileRepresentation(forTypeIdentifier: imageType) { url, _ in
                        // The file is deleted when this block returns: open it now.
                        if let url, let s = CGImageSourceCreateWithURL(url as CFURL, nil),
                           let copy = ShareMedia.downsample(s, maxPixel: 1600),
                           let data = UIImage(cgImage: copy).jpegData(compressionQuality: 0.85) {
                            cont.resume(returning: CGImageSourceCreateWithData(data as CFData, nil))
                        } else {
                            cont.resume(returning: nil)
                        }
                    }
                }
                if let src { return src }
            }
        }
        return nil
    }

    /// The link's own preview image (LinkPresentation), capped at 3 s.
    static func linkPreviewSource(_ link: String) async -> CGImageSource? {
        guard let url = URL(string: link) else { return nil }
        let provider = LPMetadataProvider()
        provider.timeout = 3
        let meta: LPLinkMetadata? = await withCheckedContinuation { cont in
            provider.startFetchingMetadata(for: url) { m, _ in cont.resume(returning: m) }
        }
        guard let ip = meta?.imageProvider ?? meta?.iconProvider else { return nil }
        let data: Data? = await withCheckedContinuation { cont in
            ip.loadDataRepresentation(forTypeIdentifier: UTType.image.identifier) { d, _ in cont.resume(returning: d) }
        }
        return data.flatMap { CGImageSourceCreateWithData($0 as CFData, nil) }
    }
}

// MARK: - Haptics

enum ShareHaptics {
    private static let notify = UINotificationFeedbackGenerator()
    private static let tap = UIImpactFeedbackGenerator(style: .light)
    static func prepare() { notify.prepare(); tap.prepare() }
    static func success() { notify.notificationOccurred(.success) }
    static func warning() { notify.notificationOccurred(.warning) }
    static func error()   { notify.notificationOccurred(.error) }
    static func light()   { tap.impactOccurred() }
}

// MARK: - UI

private enum Brand {
    static let chalk = Color(red: 0xF3 / 255, green: 0xF8 / 255, blue: 0xF1 / 255)
    static let ink = Color(red: 0x0B / 255, green: 0x24 / 255, blue: 0x14 / 255)
    static let rust = Color(red: 0xB8 / 255, green: 0x44 / 255, blue: 0x00 / 255)
    static let field = Color(red: 0x1A / 255, green: 0x73 / 255, blue: 0x38 / 255)
}

struct ShareSheetView: View {
    @ObservedObject var model: ShareSheetModel
    @State private var shown = false
    @FocusState private var tagFocused: Bool

    var body: some View {
        ZStack(alignment: .bottom) {
            Color.black.opacity(shown ? 0.35 : 0)
                .ignoresSafeArea()
                .onTapGesture { tagFocused = false }
            card
                .offset(y: shown ? 0 : 420)
                .opacity(shown ? 1 : 0)
        }
        .environment(\.colorScheme, .light)
        .task {
            ShareHaptics.prepare()
            withAnimation(.spring(response: 0.38, dampingFraction: 0.88)) { shown = true }
            await model.load()
        }
        .onChange(of: model.phase) { p in
            if p == .failed {
                Task {
                    try? await Task.sleep(nanoseconds: 1_800_000_000)
                    dismiss(thenOpen: false)
                }
            }
        }
    }

    private var card: some View {
        VStack(spacing: 0) {
            if !isResult {
                navBar
                Divider().overlay(Brand.ink.opacity(0.08))
            }
            Group {
                switch model.phase {
                case .saved, .limit, .failed: resultView
                default: composeView
                }
            }
            .padding(16)
            .animation(.easeInOut(duration: 0.2), value: model.phase)
        }
        .background(
            RoundedRectangle(cornerRadius: 22, style: .continuous).fill(Brand.chalk)
        )
        .overlay(RoundedRectangle(cornerRadius: 22, style: .continuous).stroke(Brand.ink.opacity(0.06), lineWidth: 1))
        .padding(.horizontal, 10)
        .padding(.bottom, 10)
        .shadow(color: .black.opacity(0.25), radius: 24, y: 8)
    }

    private var isResult: Bool { [.saved, .limit, .failed].contains(model.phase) }

    // Cancel | PlaySave | Save — the compose-sheet bar.
    private var navBar: some View {
        HStack {
            Button("Cancel") { ShareHaptics.light(); dismiss(thenOpen: false) }
                .font(.body)
                .foregroundStyle(Brand.ink.opacity(0.75))
                .accessibilityIdentifier("share.cancel")
            Spacer()
            Text("PlaySave").font(.headline).foregroundStyle(Brand.ink)
            Spacer()
            Button {
                ShareHaptics.light(); tagFocused = false; model.save()
            } label: {
                if model.phase == .saving { ProgressView().tint(Brand.field) }
                else { Text("Save").font(.body.weight(.semibold)) }
            }
            .foregroundStyle(model.canSave ? Brand.field : Brand.ink.opacity(0.25))
            .disabled(!model.canSave)
            .accessibilityIdentifier("share.save")
        }
        .padding(.horizontal, 16)
        .frame(height: 52)
    }

    private var composeView: some View {
        VStack(alignment: .leading, spacing: 12) {
            preview
            if model.issue == .unsupported {
                notice(icon: "link.badge.plus", tint: Brand.rust,
                       title: "PlaySave saves links to plays",
                       body: "In Instagram or TikTok, tap Share on the post, then PlaySave.")
            } else if model.issue == .duplicate {
                notice(icon: "checkmark.circle.fill", tint: Brand.field,
                       title: "Already in your playbook",
                       body: "You saved this play before.")
                wideButton("Open PlaySave", filled: true) { dismiss(thenOpen: true) }
            } else {
                tagField
                if model.issue == .signedOut {
                    notice(icon: "person.crop.circle.badge.exclamationmark", tint: Brand.rust,
                           title: "You're signed out",
                           body: "Save it now. It'll be waiting when you sign in to PlaySave.")
                } else if model.issue == .offline {
                    notice(icon: "wifi.slash", tint: Brand.rust,
                           title: "No internet",
                           body: "Save it now. It'll go to your playbook when you're back online.")
                }
            }
        }
    }

    private var preview: some View {
        HStack(spacing: 12) {
            ZStack {
                RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Brand.ink)
                if let img = model.thumbnail {
                    Image(uiImage: img).resizable().scaledToFill()
                } else if model.phase == .loading {
                    ProgressView().tint(.white)
                } else {
                    Image(systemName: "football.fill").font(.system(size: 22)).foregroundStyle(Brand.chalk)
                }
            }
            .frame(width: 64, height: 64)
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            VStack(alignment: .leading, spacing: 3) {
                Text(model.link == nil ? (model.phase == .loading ? "Getting the play…" : "No link found")
                                       : (model.hostLabel.isEmpty ? "Play" : "\(model.hostLabel) play"))
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Brand.ink)
                if let link = model.link {
                    Text(link).font(.caption).foregroundStyle(Brand.ink.opacity(0.55)).lineLimit(2)
                }
            }
            Spacer(minLength: 0)
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("share.preview")
    }

    private var tagField: some View {
        TextField("Add a tag (optional)", text: $model.tag)
            .focused($tagFocused)
            .submitLabel(.done)
            .onSubmit { tagFocused = false }
            .textInputAutocapitalization(.words)
            .font(.body)
            .foregroundStyle(Brand.ink)
            .padding(.horizontal, 14)
            .frame(height: 46)
            .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Color.white))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(Brand.ink.opacity(0.10), lineWidth: 1))
            .accessibilityIdentifier("share.tag")
    }

    private func notice(icon: String, tint: Color, title: String, body: String) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: icon).font(.system(size: 18)).foregroundStyle(tint).frame(width: 22)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(Brand.ink)
                Text(body).font(.footnote).foregroundStyle(Brand.ink.opacity(0.65))
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
        }
        .padding(12)
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(tint.opacity(0.08)))
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("share.notice")
    }

    @ViewBuilder
    private var resultView: some View {
        VStack(spacing: 10) {
            switch model.phase {
            case .limit:
                Image(systemName: "lock.circle.fill").font(.system(size: 44)).foregroundStyle(Brand.rust)
                Text("Free saves used up").font(.title3.weight(.bold)).foregroundStyle(Brand.ink)
                Text("You've used your 5 free saves or shares. Open PlaySave to upgrade. This play will be waiting.")
                    .font(.footnote).foregroundStyle(Brand.ink.opacity(0.65)).multilineTextAlignment(.center)
                wideButton("Open PlaySave to Upgrade", filled: true) { dismiss(thenOpen: true) }
                wideButton("Done", filled: false) { dismiss(thenOpen: false) }
            case .failed:
                Image(systemName: "exclamationmark.triangle.fill").font(.system(size: 40)).foregroundStyle(Brand.rust)
                Text("Couldn't save. Try again.").font(.title3.weight(.bold)).foregroundStyle(Brand.ink)
            default:
                Image(systemName: "checkmark.circle.fill").font(.system(size: 48)).foregroundStyle(Brand.field)
                    .transition(.scale.combined(with: .opacity))
                Text("Saved, \(model.coachTitle)").font(.title3.weight(.bold)).foregroundStyle(Brand.ink)
                    .accessibilityIdentifier("share.saved")
                if model.issue == .signedOut {
                    Text("Sign in to PlaySave to see it.").font(.footnote).foregroundStyle(Brand.ink.opacity(0.65))
                } else if model.firstShareTip {
                    Text("Next time, find PlaySave up front. Open PlaySave and we'll show you how to pin it.")
                        .font(.footnote).foregroundStyle(Brand.ink.opacity(0.65)).multilineTextAlignment(.center)
                }
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 8)
    }

    private func wideButton(_ title: String, filled: Bool, action: @escaping () -> Void) -> some View {
        Button { ShareHaptics.light(); action() } label: {
            Text(title).font(.headline)
                .foregroundStyle(filled ? Color.white : Brand.ink)
                .frame(maxWidth: .infinity, minHeight: 48)
                .background(RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .fill(filled ? Brand.field : Brand.ink.opacity(0.06)))
        }
    }

    private func dismiss(thenOpen: Bool) {
        withAnimation(.easeIn(duration: 0.22)) { shown = false }
        Task {
            try? await Task.sleep(nanoseconds: 240_000_000)
            if thenOpen { model.openApp(model.link) } else { model.close() }
        }
    }
}
