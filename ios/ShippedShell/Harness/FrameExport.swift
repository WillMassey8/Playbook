import SwiftUI
import UIKit

/// CI-only: renders PlaySaveLaunchSplash's exact drawing code (SplashRenderer) at fixed
/// 1/60 s steps with ImageRenderer, so the preview video is the real Swift output at a true
/// 60 fps (the CI simulator has no GPU and its screen recorder drops most frames).
/// Launched with `-exportFrames YES`; writes PNGs to Documents/splash-frames/ and a `done` file.
struct FrameExportView: View {
    @State private var status = "exporting…"
    var body: some View {
        Text(status).foregroundColor(.white).frame(maxWidth: .infinity, maxHeight: .infinity).background(Color.black)
            .onAppear { DispatchQueue.main.async { export() } }
    }

    @MainActor private func export() {
        let screen = UIScreen.main.bounds.size
        let window = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first?.windows.first
        let safeBottom = window?.safeAreaInsets.bottom ?? 0
        let geo = SplashGeometryBuilder.build(size: screen, safeBottom: safeBottom)
        let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        let dir = docs.appendingPathComponent("splash-frames")
        try? FileManager.default.removeItem(at: dir)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let reduce = UserDefaults.standard.bool(forKey: "exportReduceMotion")
        let fps = 60.0, duration = 2.2
        let t0 = Date()
        for k in 0..<Int(duration * fps) {
            let t = Double(k) / fps
            let view = Canvas { ctx, size in
                SplashRenderer.draw(&ctx, size: size, geo: geo, t: t,
                                    handoffAt: reduce ? SplashTiming.reducedHandoff : SplashTiming.handoff,
                                    reduceMotion: reduce)
            }.frame(width: screen.width, height: screen.height)
            let r = ImageRenderer(content: view)
            r.scale = 3
            r.isOpaque = false
            if let png = r.uiImage?.pngData() {
                try? png.write(to: dir.appendingPathComponent(String(format: "f%04d.png", k)))
            }
        }
        let info = "size=\(screen.width)x\(screen.height) safeBottom=\(safeBottom) baseline=\(geo.baseline) frames=\(Int(duration * fps)) seconds=\(Date().timeIntervalSince(t0))"
        try? info.write(to: dir.appendingPathComponent("done"), atomically: true, encoding: .utf8)
        status = "done"
    }
}
