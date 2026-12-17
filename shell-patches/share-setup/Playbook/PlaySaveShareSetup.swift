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
//
// PLA-42 (Will, Dec 17 2026): the mini phone sat on the recording's first frame (the PlaySave splash)
// while the real share sheet covered the bottom ~55 % of the screen, and steps 3–4 were buried behind
// it. Now:
//   • intro    — an animated SwiftUI guide (no video) acts out each step, synced to the 4-step list.
//   • guiding  — while the real UIActivityViewController is up, everything sits in the top ~40 %:
//                "Step N of 4", the step in big type, and the animated guide for that step.
//   • confirm  — "Is PlaySave up front now?"
//   • social   — after pinning: a play on social media → Share → PlaySave first in the row, glowing, tapped.
// Copy says "social media" (not "Instagram and TikTok").

enum PinGuideStep: Int, CaseIterable {
    case swipe, more, edit, plus
    var title: String {
        switch self {
        case .swipe: return "Swipe the app row all the way right"
        case .more: return "Tap More"
        case .edit: return "Tap Edit"
        case .plus: return "Tap the green + next to PlaySave"
        }
    }
    static let seconds: Double = 2.6
    static func at(_ date: Date, since start: Date) -> PinGuideStep {
        let i = Int(max(0, date.timeIntervalSince(start)) / seconds) % allCases.count
        return PinGuideStep(rawValue: i) ?? .swipe
    }
}

struct ShareSetupPromptView: View {
    let coachTitle: String
    let alreadyPinned: Bool
    let onTakeMeThere: (@escaping () -> Void) -> Void
    let onPinned: () -> Void
    let onClose: () -> Void

    private enum Phase { case intro, guiding, confirm, social, done }
    @State private var phase: Phase = .intro
    @State private var start = Date()

    private let ink = PlaySaveTheme.ink
    private let rust = PlaySaveTheme.rust
    private let field = Color(uiColor: PlaySaveTheme.field)

    var body: some View {
        VStack(spacing: 0) {
            if phase != .guiding {
                HStack { Spacer(); closeButton }
                    .padding(.horizontal, 20).padding(.top, 16)
            }
            switch phase {
            case .intro: intro
            case .guiding: guiding
            case .confirm: confirm
            case .social: social
            case .done: doneView
            }
        }
        .background(PlaySaveTheme.fog.ignoresSafeArea())
    }

    private var closeButton: some View {
        Button(action: onClose) {
            Image(systemName: "xmark").font(.system(size: 15, weight: .semibold))
                .foregroundStyle(ink.opacity(0.55))
                .frame(width: 32, height: 32)
                .background(Circle().fill(ink.opacity(0.06)))
        }
        .accessibilityLabel("Close")
        .accessibilityIdentifier("shareSetup.close")
    }

    private var header: some View {
        VStack(spacing: 6) {
            Text("Pin PlaySave to your share bar")
                .font(.system(size: 26, weight: .bold))
                .foregroundStyle(ink)
                .multilineTextAlignment(.center)
            Text("\(coachTitle), save plays from social media in one tap.")
                .font(.system(size: 16))
                .foregroundStyle(ink.opacity(0.65))
                .multilineTextAlignment(.center)
        }
        .padding(.horizontal, 24)
    }

    private var intro: some View {
        VStack(spacing: 18) {
            header
            TimelineView(.periodic(from: start, by: PinGuideStep.seconds)) { ctx in
                let step = PinGuideStep.at(ctx.date, since: start)
                VStack(spacing: 18) {
                    PinGuideView(step: step).frame(height: 150)
                    stepList(current: step)
                }
            }
            .padding(.horizontal, 20)
            Spacer(minLength: 0)
            VStack(spacing: 10) {
                primary("Take me there") {
                    start = Date()
                    withAnimation(.easeInOut(duration: 0.25)) { phase = .guiding }
                    onTakeMeThere { withAnimation(.easeInOut(duration: 0.25)) { phase = .confirm } }
                }
                .accessibilityIdentifier("shareSetup.takeMeThere")
                Button("I already did it") {
                    onPinned()
                    withAnimation(.easeInOut(duration: 0.25)) { phase = .social }
                }
                .font(.system(size: 16, weight: .semibold))
                .foregroundStyle(ink.opacity(0.7))
                .frame(minHeight: 44)
                .accessibilityIdentifier("shareSetup.alreadyDid")
            }
            .padding(.horizontal, 20).padding(.bottom, 12)
        }
    }

    /// Shown while the real share sheet covers the bottom of the screen: compact, top-anchored.
    private var guiding: some View {
        TimelineView(.periodic(from: start, by: PinGuideStep.seconds)) { ctx in
            let step = PinGuideStep.at(ctx.date, since: start)
            VStack(spacing: 8) {
                ZStack {
                    Text("Step \(step.rawValue + 1) of 4")
                        .font(.system(size: 13, weight: .bold))
                        .foregroundStyle(rust)
                        .padding(.horizontal, 10).padding(.vertical, 4)
                        .background(Capsule().fill(rust.opacity(0.12)))
                    HStack { Spacer(); closeButton }
                }
                Text(step.title)
                    .font(.system(size: 22, weight: .bold))
                    .foregroundStyle(ink)
                    .multilineTextAlignment(.center)
                    .lineLimit(2)
                    .minimumScaleFactor(0.8)
                    .frame(minHeight: 54)
                    .id(step)
                    .transition(.opacity)
                PinGuideView(step: step).frame(height: 132)
                HStack(spacing: 6) {
                    ForEach(PinGuideStep.allCases, id: \.rawValue) { s in
                        Capsule().fill(s == step ? rust : ink.opacity(0.18))
                            .frame(width: s == step ? 18 : 6, height: 6)
                    }
                }
                .animation(.easeInOut(duration: 0.2), value: step)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 20).padding(.top, 14)
            .animation(.easeInOut(duration: 0.2), value: step)
        }
        .accessibilityIdentifier("shareSetup.guiding")
    }

    private func stepList(current: PinGuideStep) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(PinGuideStep.allCases, id: \.rawValue) { s in
                let on = s == current
                let past = s.rawValue < current.rawValue
                HStack(alignment: .center, spacing: 10) {
                    Text(past ? "✓" : "\(s.rawValue + 1)")
                        .font(.system(size: 13, weight: .bold))
                        .foregroundStyle(on || past ? .white : ink.opacity(0.5))
                        .frame(width: 24, height: 24)
                        .background(Circle().fill(past ? field : on ? rust : ink.opacity(0.08)))
                    Text(s.title)
                        .font(.system(size: 15, weight: on ? .semibold : .regular))
                        .foregroundStyle(ink.opacity(on ? 1 : 0.55))
                        .fixedSize(horizontal: false, vertical: true)
                }
                .animation(.easeInOut(duration: 0.2), value: current)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 8)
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
                primary("Yes, it's pinned") {
                    onPinned()
                    UINotificationFeedbackGenerator().notificationOccurred(.success)
                    withAnimation(.easeInOut(duration: 0.25)) { phase = .social }
                }
                .accessibilityIdentifier("shareSetup.yesPinned")
                Button("Show me again") { start = Date(); phase = .intro }
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(ink.opacity(0.7))
                    .frame(minHeight: 44)
            }
            .padding(.horizontal, 20).padding(.bottom, 12)
        }
    }

    /// After pinning: what saving from social media looks like from now on.
    private var social: some View {
        VStack(spacing: 18) {
            VStack(spacing: 6) {
                Text("Now save plays in one tap")
                    .font(.system(size: 26, weight: .bold)).foregroundStyle(ink)
                    .multilineTextAlignment(.center)
                Text("On any play on social media, tap Share. PlaySave is right up front.")
                    .font(.system(size: 16)).foregroundStyle(ink.opacity(0.65))
                    .multilineTextAlignment(.center)
            }
            .padding(.horizontal, 24)
            SocialShareDemoView()
                .frame(maxWidth: 340)
                .frame(height: 300)
                .padding(.horizontal, 20)
            Spacer(minLength: 0)
            primary("Got it") { finish() }
                .accessibilityIdentifier("shareSetup.gotIt")
                .padding(.horizontal, 20).padding(.bottom, 12)
        }
        .accessibilityIdentifier("shareSetup.social")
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

// MARK: - PLA-42 animated pieces (pure SwiftUI, no bundled video)

private struct GuideApp: Identifiable {
    let id: String
    let symbol: String
    let colors: [Color]
    let tint: Color
    static let row: [GuideApp] = [
        GuideApp(id: "AirDrop", symbol: "antenna.radiowaves.left.and.right", colors: [Color(red: 0.35, green: 0.78, blue: 0.98), Color(red: 0.04, green: 0.52, blue: 1)], tint: .white),
        GuideApp(id: "Messages", symbol: "message.fill", colors: [Color(red: 0.36, green: 0.96, blue: 0.46), Color(red: 0.05, green: 0.74, blue: 0.16)], tint: .white),
        GuideApp(id: "Mail", symbol: "envelope.fill", colors: [Color(red: 0.31, green: 0.70, blue: 1), Color(red: 0.12, green: 0.44, blue: 0.96)], tint: .white),
        GuideApp(id: "Notes", symbol: "note.text", colors: [Color(red: 1, green: 0.88, blue: 0.42), .white], tint: Color(red: 0.79, green: 0.64, blue: 0)),
        GuideApp(id: "Reminders", symbol: "list.bullet", colors: [.white, .white], tint: Color(red: 0.04, green: 0.52, blue: 1)),
        GuideApp(id: "Freeform", symbol: "scribble", colors: [.white, Color(white: 0.9)], tint: Color(red: 0.04, green: 0.52, blue: 1)),
    ]
}

private struct AppTileView: View {
    let app: GuideApp
    var size: CGFloat = 46
    var label = true
    var body: some View {
        VStack(spacing: 4) {
            RoundedRectangle(cornerRadius: size * 0.24, style: .continuous)
                .fill(LinearGradient(colors: app.colors, startPoint: .top, endPoint: .bottom))
                .overlay(Image(systemName: app.symbol).font(.system(size: size * 0.45, weight: .semibold)).foregroundStyle(app.tint))
                .overlay(RoundedRectangle(cornerRadius: size * 0.24, style: .continuous).stroke(Color.black.opacity(0.1), lineWidth: 0.5))
                .frame(width: size, height: size)
            if label { Text(app.id).font(.system(size: 10)).foregroundStyle(Color(white: 0.24)).lineLimit(1) }
        }
        .frame(width: label ? size + 14 : size)
    }
}

struct PlaySaveGlyph: View {
    var size: CGFloat = 44
    var body: some View {
        RoundedRectangle(cornerRadius: size * 0.24, style: .continuous)
            .fill(Color(uiColor: PlaySaveTheme.field))
            .overlay(Image(systemName: "bookmark.fill").font(.system(size: size * 0.42, weight: .bold)).foregroundStyle(PlaySaveTheme.fog))
            .frame(width: size, height: size)
    }
}

/// Orange pulse ring + pointing finger: "tap here".
private struct TapIndicator: View {
    @State private var pulse = false
    @Environment(\.accessibilityReduceMotion) private var reduce
    var body: some View {
        ZStack {
            Circle().stroke(Color(red: 1, green: 0.545, blue: 0.18), lineWidth: 2.5)
                .background(Circle().fill(Color(red: 1, green: 0.545, blue: 0.18).opacity(0.18)))
                .frame(width: 44, height: 44)
                .scaleEffect(pulse ? 1.35 : 0.8)
                .opacity(pulse ? 0 : 1)
            Image(systemName: "hand.point.up.left.fill")
                .font(.system(size: 26))
                .foregroundStyle(.white)
                .shadow(color: .black.opacity(0.35), radius: 2, y: 1)
                .offset(x: 10, y: 16)
        }
        .allowsHitTesting(false)
        .onAppear {
            guard !reduce else { return }
            withAnimation(.easeOut(duration: 1.1).repeatForever(autoreverses: false)) { pulse = true }
        }
    }
}

struct PinGuideView: View {
    let step: PinGuideStep
    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: 18, style: .continuous).fill(Color(red: 0.95, green: 0.95, blue: 0.97))
            PinGuideScene(step: step).id(step)
                .transition(.opacity.combined(with: .move(edge: .bottom)))
        }
        .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
        .shadow(color: PlaySaveTheme.ink.opacity(0.14), radius: 12, y: 6)
        .frame(maxWidth: 350)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(step.title)
    }
}

private struct PinGuideScene: View {
    let step: PinGuideStep
    @State private var t: CGFloat = 0
    @Environment(\.accessibilityReduceMotion) private var reduce
    private let grey = Color(red: 0.56, green: 0.56, blue: 0.58)

    var body: some View {
        GeometryReader { geo in
            let w = geo.size.width
            ZStack(alignment: .topLeading) {
                switch step {
                case .swipe:
                    caption("SHARE SHEET · APP ROW")
                    HStack(spacing: 4) {
                        ForEach(GuideApp.row) { AppTileView(app: $0) }
                        moreTile(hot: false)
                    }
                    .offset(x: 10 - 112 * t, y: 30)
                    Image(systemName: "hand.point.up.left.fill").font(.system(size: 30)).foregroundStyle(.white)
                        .shadow(color: .black.opacity(0.35), radius: 2, y: 1)
                        .offset(x: w - 70 - 150 * t, y: 52)
                        .opacity(t > 0.95 ? 0.4 : 1)
                    footer("Swipe all the way to the end", arrow: true, y: geo.size.height - 24)
                case .more:
                    caption("END OF THE APP ROW")
                    HStack(spacing: 4) {
                        ForEach(GuideApp.row.suffix(3)) { AppTileView(app: $0) }
                        moreTile(hot: true)
                    }
                    .frame(width: w - 10, alignment: .trailing)
                    .offset(y: 30)
                    TapIndicator().offset(x: w - 62, y: 31).opacity(t > 0.2 ? 1 : 0)
                    footer("Tap More (the ••• circle)", arrow: false, y: geo.size.height - 24)
                case .edit:
                    HStack {
                        Text("Done").font(.system(size: 13)).foregroundStyle(.blue)
                        Spacer()
                        Text("Apps").font(.system(size: 14, weight: .semibold))
                        Spacer()
                        Text("Edit").font(.system(size: 13, weight: .semibold)).foregroundStyle(.blue)
                            .padding(.horizontal, 6).padding(.vertical, 3)
                            .background(RoundedRectangle(cornerRadius: 8).fill(Color.blue.opacity(t > 0.45 ? 0.16 : 0)))
                    }
                    .padding(.horizontal, 14).frame(width: w, height: 40)
                    .background(Color(red: 0.98, green: 0.98, blue: 0.98))
                    VStack(spacing: 0) {
                        ForEach(Array(GuideApp.row[1...3])) { a in
                            HStack(spacing: 10) { AppTileView(app: a, size: 24, label: false); Text(a.id).font(.system(size: 13)); Spacer() }
                                .padding(.horizontal, 10).frame(height: 30)
                        }
                    }
                    .background(RoundedRectangle(cornerRadius: 12).fill(Color.white))
                    .frame(width: w - 24).offset(x: 12, y: 48)
                    TapIndicator().offset(x: w - 50, y: -2).opacity(t > 0.2 ? 1 : 0)
                case .plus:
                    caption("FAVORITES", y: 6)
                    HStack(spacing: 10) {
                        Image(systemName: "minus.circle.fill").foregroundStyle(.red)
                        PlaySaveGlyph(size: 22); Text("PlaySave").font(.system(size: 13, weight: .semibold)); Spacer()
                        Image(systemName: "line.3.horizontal").foregroundStyle(Color(white: 0.78))
                    }
                    .padding(.horizontal, 10)
                    .frame(width: w - 24, height: 34 * max(0, min(1, (t - 0.45) * 3)))
                    .opacity(Double(max(0, min(1, (t - 0.45) * 3))))
                    .background(RoundedRectangle(cornerRadius: 12).fill(Color.white))
                    .clipped()
                    .offset(x: 12, y: 22)
                    caption("SUGGESTIONS", y: 62)
                    VStack(spacing: 0) {
                        HStack(spacing: 10) {
                            Image(systemName: "plus.circle.fill").foregroundStyle(.green).scaleEffect(t > 0.38 && t < 0.5 ? 1.3 : 1)
                            PlaySaveGlyph(size: 22); Text("PlaySave").font(.system(size: 13, weight: .semibold)); Spacer()
                        }
                        .padding(.horizontal, 10).frame(height: 30)
                        .background(Color.green.opacity(t > 0.42 ? 0.14 : 0))
                        HStack(spacing: 10) {
                            Image(systemName: "plus.circle.fill").foregroundStyle(.green)
                            AppTileView(app: GuideApp.row[4], size: 22, label: false); Text("Reminders").font(.system(size: 13)); Spacer()
                        }
                        .padding(.horizontal, 10).frame(height: 30)
                    }
                    .background(RoundedRectangle(cornerRadius: 12).fill(Color.white))
                    .clipShape(RoundedRectangle(cornerRadius: 12))
                    .frame(width: w - 24).offset(x: 12, y: 78)
                    TapIndicator().offset(x: 9, y: 71).opacity(t > 0.2 ? 1 : 0)
                }
            }
            .frame(width: w, height: geo.size.height, alignment: .topLeading)
        }
        .onAppear {
            if reduce { t = 1; return }
            t = 0
            withAnimation(.easeInOut(duration: 1.7).delay(0.15)) { t = 1 }
        }
    }

    private func caption(_ s: String, y: CGFloat = 10) -> some View {
        Text(s).font(.system(size: 11, weight: .semibold)).foregroundStyle(grey).offset(x: 14, y: y)
    }
    private func footer(_ s: String, arrow: Bool, y: CGFloat) -> some View {
        HStack(spacing: 6) {
            if arrow { Image(systemName: "arrow.left").font(.system(size: 12, weight: .bold)).foregroundStyle(PlaySaveTheme.rust) }
            Text(s).font(.system(size: 12, weight: .semibold)).foregroundStyle(PlaySaveTheme.ink.opacity(0.65))
        }
        .frame(maxWidth: .infinity).offset(y: y)
    }
    private func moreTile(hot: Bool) -> some View {
        VStack(spacing: 4) {
            Circle().fill(Color(white: 0.9)).frame(width: 46, height: 46)
                .overlay(Image(systemName: "ellipsis").font(.system(size: 18, weight: .bold)).foregroundStyle(Color(white: 0.24)))
                .overlay(Circle().stroke(Color(red: 1, green: 0.545, blue: 0.18), lineWidth: hot ? 3 : 0).padding(-5))
            Text("More").font(.system(size: 10, weight: hot ? .bold : .regular)).foregroundStyle(Color(white: 0.24))
        }
        .frame(width: 60)
    }
}

/// A play on social media → tap Share → the share sheet rises with PlaySave first (glowing) → tap → "Saved to PlaySave". 5 s loop.
struct SocialShareDemoView: View {
    @Environment(\.accessibilityReduceMotion) private var reduce
    private let orange = Color(red: 1, green: 0.545, blue: 0.18)

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 30.0, paused: reduce)) { ctx in
            let p = reduce ? 0.5 : ctx.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 5) / 5
            GeometryReader { geo in
                let h = geo.size.height, w = geo.size.width
                let sheetH: CGFloat = 132
                let up = ramp(p, 0.22, 0.32) - ramp(p, 0.86, 0.96)
                let glow = p > 0.36 && p < 0.66
                let toast = ramp(p, 0.64, 0.70) - ramp(p, 0.88, 0.94)
                ZStack(alignment: .topLeading) {
                    LinearGradient(colors: [Color(red: 0.12, green: 0.42, blue: 0.22), Color(red: 0.09, green: 0.35, blue: 0.18)], startPoint: .top, endPoint: .bottom)
                    ForEach(1..<5) { i in Rectangle().fill(Color.white.opacity(0.25)).frame(height: 1).offset(y: h * CGFloat(i) / 5) }
                    HStack(spacing: 18) { ForEach(0..<5) { _ in Circle().stroke(Color.white, lineWidth: 2.2).frame(width: 12, height: 12) } }
                        .frame(width: w).offset(y: h * 0.46)
                    VStack(alignment: .leading, spacing: 3) {
                        Text("coach.bryant").font(.system(size: 12, weight: .bold))
                        Text("Trips Right Mesh: install this week").font(.system(size: 11))
                    }
                    .foregroundStyle(.white).offset(x: 12, y: h - 48)
                    VStack(spacing: 12) {
                        Image(systemName: "heart.fill"); Image(systemName: "message.fill")
                        VStack(spacing: 2) { Image(systemName: "arrowshape.turn.up.right.fill"); Text("Share").font(.system(size: 9, weight: .bold)) }
                    }
                    .font(.system(size: 20)).foregroundStyle(.white)
                    .frame(width: 40).offset(x: w - 50, y: h - 110)
                    Image(systemName: "hand.point.up.left.fill").font(.system(size: 26)).foregroundStyle(.white)
                        .shadow(color: .black.opacity(0.35), radius: 2, y: 1)
                        .offset(x: w - 34, y: h - 46)
                        .opacity(p > 0.08 && p < 0.26 ? 1 : 0)
                    // share sheet
                    VStack(alignment: .leading, spacing: 10) {
                        Capsule().fill(Color(white: 0.78)).frame(width: 34, height: 4).frame(maxWidth: .infinity)
                        HStack(spacing: 8) {
                            RoundedRectangle(cornerRadius: 7).fill(Color(red: 0.12, green: 0.42, blue: 0.22)).frame(width: 30, height: 30)
                            VStack(alignment: .leading, spacing: 1) {
                                Text("Trips Right Mesh").font(.system(size: 11, weight: .semibold))
                                Text("Social media post").font(.system(size: 11)).foregroundStyle(.secondary)
                            }
                        }
                        HStack(spacing: 6) {
                            VStack(spacing: 4) {
                                PlaySaveGlyph(size: 44)
                                    .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(Color.white, lineWidth: glow ? 3 : 0).padding(-3))
                                    .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(orange, lineWidth: glow ? 3 : 0).padding(-6))
                                    .shadow(color: orange.opacity(glow ? 0.6 : 0), radius: 10)
                                    .overlay(alignment: .bottomTrailing) {
                                        Image(systemName: "hand.point.up.left.fill").font(.system(size: 24)).foregroundStyle(.white)
                                            .shadow(color: .black.opacity(0.35), radius: 2, y: 1)
                                            .offset(x: 14, y: 16)
                                            .opacity(p > 0.46 && p < 0.72 ? 1 : 0)
                                    }
                                Text("PlaySave").font(.system(size: 10, weight: .bold))
                            }
                            .frame(width: 58)
                            ForEach(Array(GuideApp.row[1...3])) { AppTileView(app: $0, size: 44) }
                        }
                    }
                    .padding(.horizontal, 12).padding(.top, 6)
                    .frame(width: w, height: sheetH, alignment: .topLeading)
                    .background(UnevenTopRounded(radius: 18).fill(Color(red: 0.95, green: 0.95, blue: 0.97)))
                    .offset(y: h - sheetH * up)
                    // toast
                    HStack(spacing: 6) {
                        Image(systemName: "checkmark").font(.system(size: 12, weight: .bold)).foregroundStyle(Color(uiColor: PlaySaveTheme.field))
                        Text("Saved to PlaySave").font(.system(size: 13, weight: .bold)).foregroundStyle(PlaySaveTheme.ink)
                    }
                    .padding(.horizontal, 14).padding(.vertical, 8)
                    .background(Capsule().fill(PlaySaveTheme.fog))
                    .frame(width: w).offset(y: 14 - 14 * (1 - toast))
                    .opacity(reduce ? 1 : toast)
                }
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
        .shadow(color: PlaySaveTheme.ink.opacity(0.25), radius: 16, y: 8)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("On a social media post, tap Share, then tap PlaySave at the front of the app row.")
    }

    private func ramp(_ p: Double, _ a: Double, _ b: Double) -> CGFloat {
        CGFloat(max(0, min(1, (p - a) / (b - a))))
    }
}

/// Top-only rounded rectangle (iOS 16-safe; UnevenRoundedRectangle is iOS 17+).
private struct UnevenTopRounded: Shape {
    let radius: CGFloat
    func path(in rect: CGRect) -> Path {
        Path(UIBezierPath(roundedRect: rect, byRoundingCorners: [.topLeft, .topRight],
                          cornerRadii: CGSize(width: radius, height: radius)).cgPath)
    }
}
