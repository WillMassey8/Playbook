//
//  PlaySaveShareSetup.swift
//  PLA-29: "Pin PlaySave to your share bar" prompt + Share Setup checklist state.
//
//  Pattern (reverse-engineered, see PLA-29 evidence):
//   • Keyboard-extension apps (Grammarly, Gboard) show the steps inside their own
//     app first, then send you to the system screen with one button.
//   • Pocket's help article: Share › swipe the app row to the right › More › Edit ›
//     green + › drag to the top › Done. Same 6 steps here.
//  iOS has no URL for share-sheet Favorites, so "Take me there" opens a real
//  share sheet from PlaySave (More › Edit lives at the end of its app row).
//
//  Trigger: the share extension sets promptPending on the coach's first share
//  from a social app; this shows the prompt on the app's next foreground.
//

import SwiftUI
import Combine
import AVKit
import UIKit
import WebKit

@MainActor
final class ShareSetupCenter: ObservableObject {
    static let shared = ShareSetupCenter()

    @Published private(set) var state = ShareSetupState.load()
    weak var webView: WKWebView?
    private weak var presented: UIViewController?

    #if DEBUG
    /// Simulator QA only: PB_QA_SHARE_TEXT="…" opens a share sheet with plain text.
    func qaShareTextIfRequested() {
        guard let text = ProcessInfo.processInfo.environment["PB_QA_SHARE_TEXT"],
              let top = PlaySavePresenter.top(from: webView) else { return }
        top.present(UIActivityViewController(activityItems: [text], applicationActivities: nil), animated: true)
    }
    #endif

    /// Call on launch and every foreground.
    func checkOnForeground() {
        #if DEBUG
        if ProcessInfo.processInfo.environment["PB_QA_SHARE_TEXT"] != nil {
            Task { try? await Task.sleep(nanoseconds: 3_000_000_000); qaShareTextIfRequested() }
        }
        #endif
        state = ShareSetupState.load()
        injectState()
        guard state.promptPending, state.pinnedAt == nil, presented == nil else { return }
        // Let the splash finish and any playsave://import land first.
        Task {
            try? await Task.sleep(nanoseconds: 1_200_000_000)
            guard ShareSetupState.load().promptPending else { return }
            present(source: "first_share")
        }
    }

    func setCoachName(_ name: String?) {
        let clean = name?.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let clean, !clean.isEmpty, clean != state.coachFirstName else { return }
        state = ShareSetupState.mutate { $0.coachFirstName = clean }
    }

    func present(source: String) {
        guard presented == nil, let top = PlaySavePresenter.top(from: webView) else { return }
        state = ShareSetupState.mutate { s in
            s.promptPending = false
            if s.promptShownAt == nil { s.promptShownAt = Date() }
        }
        injectState()
        let host = UIHostingController(rootView: ShareSetupPromptView(
            coachTitle: state.coachTitle,
            alreadyPinned: state.pinnedAt != nil,
            onTakeMeThere: { [weak self] done in self?.openRealShareSheet(done: done) },
            onPinned: { [weak self] in self?.markPinned() },
            onClose: { [weak self] in self?.presented?.dismiss(animated: true) }
        ))
        host.view.backgroundColor = UIColor(PlaySaveTheme.fog)
        host.modalPresentationStyle = .pageSheet
        if let sheet = host.sheetPresentationController {
            sheet.detents = [.large()]
            sheet.prefersGrabberVisible = true
            sheet.preferredCornerRadius = 28
        }
        host.view.accessibilityIdentifier = "shareSetup.prompt.\(source)"
        presented = host
        top.present(host, animated: true)
    }

    func markPinned() {
        state = ShareSetupState.mutate { s in
            s.pinnedAt = s.pinnedAt ?? Date()
            s.promptPending = false
        }
        injectState()
    }

    /// The real iOS share sheet, opened from PlaySave, so the coach can do
    /// More › Edit › + right away. (Sharing PlaySave's own page: harmless if sent.)
    private func openRealShareSheet(done: @escaping () -> Void) {
        guard let top = PlaySavePresenter.top(from: webView) else { done(); return }
        let url = URL(string: "https://playbook-pink.vercel.app")!
        let vc = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        if let pop = vc.popoverPresentationController {
            pop.sourceView = top.view
            pop.sourceRect = CGRect(x: top.view.bounds.midX, y: top.view.bounds.maxY - 80, width: 1, height: 1)
        }
        vc.completionWithItemsHandler = { _, _, _, _ in done() }
        top.present(vc, animated: true)
    }

    /// window.__pbShareSetup + "pb-share-setup" for the web checklist.
    func injectState() {
        guard let webView else { return }
        let s = state
        let obj: [String: Any] = [
            "pinned": s.pinnedAt != nil,
            "firstShare": s.firstShareAt != nil,
            "shareCount": s.shareCount,
            "promptShown": s.promptShownAt != nil,
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: obj),
              let json = String(data: data, encoding: .utf8) else { return }
        webView.evaluateJavaScript(
            "window.__pbShareSetup = \(json); window.dispatchEvent(new CustomEvent('pb-share-setup', { detail: \(json) }));",
            completionHandler: nil)
    }
}

// MARK: - Walkthrough video (real simulator recording, bundled)

/// Start time (seconds) of each of the 6 steps in ShareSetupWalkthrough.mp4,
/// measured from the recording (ShareSetupWalkthrough.json).
struct WalkthroughTimings: Decodable {
    let steps: [Double]
    static func load() -> [Double] {
        guard let url = Bundle.main.url(forResource: "ShareSetupWalkthrough", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let t = try? JSONDecoder().decode(WalkthroughTimings.self, from: data),
              t.steps.count == 6 else { return [0, 2, 4, 6, 8, 10] }
        return t.steps
    }
}

final class LoopingPlayerModel: ObservableObject {
    let player: AVQueuePlayer?
    private var looper: AVPlayerLooper?
    private var observer: Any?
    @Published var step = 0

    init() {
        guard let url = Bundle.main.url(forResource: "ShareSetupWalkthrough", withExtension: "mp4") else {
            player = nil; return
        }
        let item = AVPlayerItem(url: url)
        let p = AVQueuePlayer()
        p.isMuted = true
        p.preventsDisplaySleepDuringVideoPlayback = false
        looper = AVPlayerLooper(player: p, templateItem: item)
        player = p
        let times = WalkthroughTimings.load()
        observer = p.addPeriodicTimeObserver(forInterval: CMTime(value: 1, timescale: 10), queue: .main) { [weak self] t in
            let s = t.seconds
            let idx = (times.lastIndex { s + 0.05 >= $0 }) ?? 0
            if self?.step != idx { self?.step = idx }
        }
        // Never interrupt the coach's music.
        try? AVAudioSession.sharedInstance().setCategory(.ambient, options: [.mixWithOthers])
    }

    func play() { player?.play() }
    func pause() { player?.pause() }
    deinit { if let observer { player?.removeTimeObserver(observer) } }
}

struct LoopingVideo: UIViewRepresentable {
    let player: AVPlayer
    func makeUIView(context: Context) -> PlayerView {
        let v = PlayerView()
        v.playerLayer.player = player
        v.playerLayer.videoGravity = .resizeAspectFill
        v.isUserInteractionEnabled = false
        return v
    }
    func updateUIView(_ uiView: PlayerView, context: Context) {}
    final class PlayerView: UIView {
        override class var layerClass: AnyClass { AVPlayerLayer.self }
        var playerLayer: AVPlayerLayer { layer as! AVPlayerLayer }
    }
}

// MARK: - Prompt

struct ShareSetupPromptView: View {
    let coachTitle: String
    let alreadyPinned: Bool
    let onTakeMeThere: (@escaping () -> Void) -> Void
    let onPinned: () -> Void
    let onClose: () -> Void

    private enum Phase { case intro, confirm, done }
    @State private var phase: Phase = .intro
    @StateObject private var video = LoopingPlayerModel()

    static let steps = [
        "Open any share sheet",
        "Swipe the app row all the way right",
        "Tap More",
        "Tap Edit",
        "Tap the green + next to PlaySave",
        "Drag it to the top",
    ]

    private let ink = PlaySaveTheme.ink
    private let rust = PlaySaveTheme.rust
    private let field = Color(uiColor: PlaySaveTheme.field)

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Spacer()
                Button(action: onClose) {
                    Image(systemName: "xmark").font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(ink.opacity(0.55))
                        .frame(width: 32, height: 32)
                        .background(Circle().fill(ink.opacity(0.06)))
                }
                .accessibilityLabel("Close")
                .accessibilityIdentifier("shareSetup.close")
            }
            .padding(.horizontal, 20).padding(.top, 16)

            switch phase {
            case .intro: intro
            case .confirm: confirm
            case .done: doneView
            }
        }
        .background(PlaySaveTheme.fog.ignoresSafeArea())
        .onAppear { video.play() }
        .onDisappear { video.pause() }
    }

    private var header: some View {
        VStack(spacing: 6) {
            Text("Pin PlaySave to your share bar")
                .font(.system(size: 26, weight: .bold))
                .foregroundStyle(ink)
                .multilineTextAlignment(.center)
            Text("\(coachTitle), save plays from Instagram and TikTok in one tap.")
                .font(.system(size: 16))
                .foregroundStyle(ink.opacity(0.65))
                .multilineTextAlignment(.center)
        }
        .padding(.horizontal, 24)
    }

    private var intro: some View {
        VStack(spacing: 18) {
            header
            HStack(alignment: .center, spacing: 16) {
                phone
                stepList
            }
            .padding(.horizontal, 20)
            Spacer(minLength: 0)
            VStack(spacing: 10) {
                primary("Take me there") {
                    video.pause()
                    onTakeMeThere { phase = .confirm }
                }
                .accessibilityIdentifier("shareSetup.takeMeThere")
                Button("I already did it") { onPinned(); finish() }
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(ink.opacity(0.7))
                    .frame(minHeight: 44)
                    .accessibilityIdentifier("shareSetup.alreadyDid")
            }
            .padding(.horizontal, 20).padding(.bottom, 12)
        }
    }

    private var phone: some View {
        ZStack {
            RoundedRectangle(cornerRadius: 26, style: .continuous).fill(ink)
            if let p = video.player {
                LoopingVideo(player: p)
                    .clipShape(RoundedRectangle(cornerRadius: 21, style: .continuous))
                    .padding(5)
            } else {
                Image(systemName: "square.and.arrow.up").font(.system(size: 34)).foregroundStyle(.white)
            }
        }
        .frame(width: 150, height: 326)
        .shadow(color: ink.opacity(0.18), radius: 14, y: 6)
        .accessibilityHidden(true)
    }

    private var stepList: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(Array(Self.steps.enumerated()), id: \.offset) { i, s in
                let on = video.player == nil || i == video.step
                HStack(alignment: .top, spacing: 10) {
                    Text("\(i + 1)")
                        .font(.system(size: 13, weight: .bold))
                        .foregroundStyle(on ? .white : ink.opacity(0.5))
                        .frame(width: 24, height: 24)
                        .background(Circle().fill(on ? rust : ink.opacity(0.08)))
                    Text(s)
                        .font(.system(size: 15, weight: on ? .semibold : .regular))
                        .foregroundStyle(ink.opacity(on ? 1 : 0.55))
                        .fixedSize(horizontal: false, vertical: true)
                }
                .animation(.easeInOut(duration: 0.2), value: video.step)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var confirm: some View {
        VStack(spacing: 18) {
            Spacer()
            Image(systemName: "square.and.arrow.up.circle.fill")
                .font(.system(size: 64)).foregroundStyle(field)
            Text("Is PlaySave up front now?")
                .font(.system(size: 26, weight: .bold)).foregroundStyle(ink)
                .multilineTextAlignment(.center)
            Text("It should be first in the row of apps when you share.")
                .font(.system(size: 16)).foregroundStyle(ink.opacity(0.65))
                .multilineTextAlignment(.center).padding(.horizontal, 24)
            Spacer()
            VStack(spacing: 10) {
                primary("Yes, it's pinned") { onPinned(); finish() }
                    .accessibilityIdentifier("shareSetup.yesPinned")
                Button("Show me again") { phase = .intro; video.play() }
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(ink.opacity(0.7))
                    .frame(minHeight: 44)
            }
            .padding(.horizontal, 20).padding(.bottom, 12)
        }
    }

    private var doneView: some View {
        VStack(spacing: 14) {
            Spacer()
            Image(systemName: "checkmark.circle.fill").font(.system(size: 72)).foregroundStyle(field)
            Text("You're set, \(coachTitle)").font(.system(size: 26, weight: .bold)).foregroundStyle(ink)
            Text("Tap Share on any play, then PlaySave.").font(.system(size: 16)).foregroundStyle(ink.opacity(0.65))
            Spacer()
        }
        .accessibilityIdentifier("shareSetup.done")
    }

    private func finish() {
        UINotificationFeedbackGenerator().notificationOccurred(.success)
        withAnimation(.easeInOut(duration: 0.25)) { phase = .done }
        Task {
            try? await Task.sleep(nanoseconds: 1_400_000_000)
            onClose()
        }
    }

    private func primary(_ title: String, action: @escaping () -> Void) -> some View {
        Button {
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            action()
        } label: {
            Text(title)
                .font(.system(size: 17, weight: .semibold))
                .foregroundStyle(.white)
                .frame(maxWidth: .infinity, minHeight: 54)
                .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(field))
        }
    }
}
