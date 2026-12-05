import SwiftUI
import UIKit

/// Coach's-diagram launch splash for the SHIPPING PlaySave app (the WebView shell,
/// bundle com.wymas.Playbook). Drop this one file into the Xcode project's
/// `Playbook/` folder (it is a synchronized folder, so no project edits are needed)
/// and overlay it on the web view — see ios/ShippedShell/INTEGRATION.md.
///
/// It plays the diagram, then HOLDS on the logo until `isContentReady` is true
/// (web view finished its first load), then zooms through the logo to reveal the
/// web app. It never blocks longer than `maxWait` even if the network is slow.
/// iOS 16+ compatible (the shell's deployment target is 16.6).
///
///  0.00–0.50s  X's and O's pop in left-to-right: I-formation vs a 4-3
///  0.50–0.90s  An orange post route draws from the right WR, then the arrowhead
///  0.90–1.15s  Diagram fades, leaving clean turf (yard lines stay)
///  1.18–1.38s  PlaySave logo appears on the empty field
///  1.38–1.58s  Logo squishes 1.0 → 0.8 (anticipation)
///  1.58–2.05s  Logo zooms 0.8 → 50 as a mask hole, revealing the app (haptic on release)
///
/// Reduce Motion: a short fade (logo on field, then fade out). See docs/splash-research.md.
struct PlaySaveLaunchSplash: View {
    /// Set to true once the web view's first page load finishes.
    var isContentReady: Bool
    /// Called after the splash is fully gone; remove the overlay then.
    let onComplete: () -> Void
    /// Hard cap so a slow or offline load never traps the user on the splash.
    var maxWait: Double = 6.0

    @State private var logoHolding = false   // logo is up and waiting for content
    @State private var revealed = false

    // Diagram state
    @State private var popped = false
    @State private var routeProgress: CGFloat = 0
    @State private var arrowVisible = false
    @State private var playOpacity: Double = 1

    // Logo / mask state
    @State private var logoStarted = false
    @State private var logoScale: CGFloat = 0.6
    @State private var logoOpacity: Double = 1
    @State private var wordmarkOpacity: Double = 1
    @State private var finished = false

    // Reduce motion
    @State private var fadeOut = false

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    // Palette
    private let fieldTop    = Color(red: 0.10, green: 0.45, blue: 0.22)
    private let fieldBottom = Color(red: 0.07, green: 0.34, blue: 0.16)
    private let routeOrange = Color(red: 1.0, green: 0.545, blue: 0.18)

    var body: some View {
        GeometryReader { geo in
            let size = geo.size
            ZStack {
                cover(in: size)
                    .mask(holeMask)
                    .opacity(fadeOut ? 0 : 1)

                if logoStarted {
                    logoLayer
                        .scaleEffect(logoScale)
                        .opacity(logoOpacity)
                        .opacity(fadeOut ? 0 : 1)
                }
            }
            .frame(width: size.width, height: size.height)
        }
        .ignoresSafeArea()
        .allowsHitTesting(!finished)
        .onAppear {
            reduceMotion ? runReducedMotion() : runDiagramSequence()
            after(maxWait) { reveal() }   // safety net
        }
        .onChange(of: isContentReady) { ready in
            if ready && logoHolding { reveal() }
        }
    }

    // MARK: Layers

    private func cover(in size: CGSize) -> some View {
        ZStack {
            LinearGradient(colors: [fieldTop, fieldBottom], startPoint: .top, endPoint: .bottom)
            if !reduceMotion {
                yardLines(in: size)
                formation(in: size).opacity(playOpacity)
                route(in: size).opacity(playOpacity)
            }
        }
        .frame(width: size.width, height: size.height)
    }

    /// Reverse mask: opaque everywhere except the zooming logo glyph.
    private var holeMask: some View {
        ZStack {
            Rectangle()
            if logoStarted {
                Image(systemName: "film.stack")
                    .font(.system(size: 64, weight: .semibold))
                    .scaleEffect(logoScale)
                    .blendMode(.destinationOut)
            }
        }
        .compositingGroup()
    }

    private var logoLayer: some View {
        VStack(spacing: 14) {
            Image(systemName: "film.stack")
                .font(.system(size: 64, weight: .semibold))
                .foregroundStyle(.white)
            Text("PlaySave")
                .font(.system(size: 28, weight: .regular, design: .serif))
                .foregroundStyle(.white)
                .opacity(wordmarkOpacity)
        }
    }

    // MARK: Diagram

    private struct Player: Identifiable {
        let id: Int
        let isX: Bool
        let x: CGFloat   // fraction of width
        let y: CGFloat   // fraction of height
    }

    private var players: [Player] {
        var list: [Player] = []
        func add(_ isX: Bool, _ x: CGFloat, _ y: CGFloat) {
            list.append(Player(id: list.count, isX: isX, x: x, y: y))
        }

        // I-formation vs a 4-3, 11 on 11, centered on a midfield LOS.
        let los: CGFloat = 0.50
        let olY = los + 0.055

        // Offense (O), below the LOS: 5 OL packed as a unit, TE clearly off the RT,
        // 2 split WRs, QB, FB, RB — 11 players, not a 7-man line blob.
        for x in [0.38, 0.44, 0.50, 0.56, 0.62] { add(false, x, olY) } // LT LG C RG RT
        add(false, 0.16, olY)            // WR (X), left
        add(false, 0.84, olY)            // WR (Z), right — route starts here
        add(false, 0.73, olY)            // TE, gap off the right tackle
        add(false, 0.50, los + 0.13)     // QB
        add(false, 0.50, los + 0.205)    // FB
        add(false, 0.50, los + 0.28)     // RB

        // Defense (X), above the LOS: 4-3 front, 2 CBs, 2 safeties
        let dlY = los - 0.05
        add(true, 0.30, dlY)             // LDE
        add(true, 0.42, dlY)             // LDT
        add(true, 0.58, dlY)             // RDT
        add(true, 0.70, dlY)             // RDE
        let lbY = los - 0.13
        add(true, 0.34, lbY)             // WILL
        add(true, 0.50, lbY)             // MIKE
        add(true, 0.66, lbY)             // SAM
        add(true, 0.16, los - 0.11)      // LCB, over the left WR (deeper than the DL)
        add(true, 0.84, los - 0.11)      // RCB, over the right WR
        add(true, 0.38, los - 0.22)      // FS
        add(true, 0.62, los - 0.22)      // SS
        return list
    }

    private func routePoints(in size: CGSize) -> [CGPoint] {
        // Post from the right WR: stem up the sideline, then break inside.
        [CGPoint(x: 0.84, y: 0.525), CGPoint(x: 0.84, y: 0.36), CGPoint(x: 0.64, y: 0.20)]
            .map { CGPoint(x: $0.x * size.width, y: $0.y * size.height) }
    }

    private func formation(in size: CGSize) -> some View {
        ZStack {
            ForEach(players) { p in
                marker(isX: p.isX)
                    .scaleEffect(popped ? 1 : 0.001)
                    .opacity(popped ? 1 : 0)
                    .position(x: p.x * size.width, y: p.y * size.height)
                    .animation(
                        .spring(response: 0.28, dampingFraction: 0.62)
                            .delay(Double((p.x - 0.16) / 0.68) * 0.36),
                        value: popped
                    )
            }
        }
    }

    @ViewBuilder
    private func marker(isX: Bool) -> some View {
        if isX {
            ZStack {
                Capsule().frame(width: 30, height: 5).rotationEffect(.degrees(45))
                Capsule().frame(width: 30, height: 5).rotationEffect(.degrees(-45))
            }
            .foregroundStyle(.white)
            .frame(width: 30, height: 30)
        } else {
            Circle()
                .strokeBorder(.white, lineWidth: 5)
                .frame(width: 26, height: 26)
        }
    }

    private func yardLines(in size: CGSize) -> some View {
        ZStack {
            ForEach(1..<10, id: \.self) { i in
                Rectangle()
                    .fill(Color.white.opacity(i % 5 == 0 ? 0.55 : 0.28))
                    .frame(height: i % 5 == 0 ? 3 : 2)
                    .position(x: size.width / 2, y: size.height * CGFloat(i) / 10)
                    .frame(width: size.width)
            }
            // Hash marks
            ForEach(0..<40, id: \.self) { i in
                let y = size.height * CGFloat(i) / 40
                Group {
                    Rectangle().fill(Color.white.opacity(0.28)).frame(width: 10, height: 2)
                        .position(x: size.width * 0.38, y: y)
                    Rectangle().fill(Color.white.opacity(0.28)).frame(width: 10, height: 2)
                        .position(x: size.width * 0.62, y: y)
                }
            }
        }
    }

    private func route(in size: CGSize) -> some View {
        let pts = routePoints(in: size)
        let path = Path { p in
            p.move(to: pts[0])
            p.addLine(to: pts[1])
            p.addLine(to: pts[2])
        }
        // Arrowhead at the end, aligned with the last segment
        let dx = pts[2].x - pts[1].x, dy = pts[2].y - pts[1].y
        let angle = Angle(radians: Double(atan2(dy, dx)))
        return ZStack {
            path
                .trim(from: 0, to: routeProgress)
                .stroke(routeOrange, style: StrokeStyle(lineWidth: 6, lineCap: .round, lineJoin: .round))
                .shadow(color: routeOrange.opacity(0.6), radius: 6)
            ArrowHead()
                .fill(routeOrange)
                .frame(width: 26, height: 30)
                .rotationEffect(angle)
                .scaleEffect(arrowVisible ? 1 : 0.001, anchor: .center)
                .opacity(arrowVisible ? 1 : 0)
                .position(x: pts[2].x, y: pts[2].y)
        }
    }

    /// Triangle pointing right (+x), so rotation by the segment angle aims it along the route.
    private struct ArrowHead: Shape {
        func path(in rect: CGRect) -> Path {
            var p = Path()
            p.move(to: CGPoint(x: rect.maxX, y: rect.midY))
            p.addLine(to: CGPoint(x: rect.minX, y: rect.minY))
            p.addLine(to: CGPoint(x: rect.minX, y: rect.maxY))
            p.closeSubpath()
            return p
        }
    }

    // MARK: Sequences

    private func runDiagramSequence() {
        // 0.00: players pop in, left to right
        popped = true

        // 0.50: post route draws from the right WR
        withAnimation(.easeInOut(duration: 0.38).delay(0.50)) { routeProgress = 1 }
        withAnimation(.spring(response: 0.22, dampingFraction: 0.65).delay(0.86)) { arrowVisible = true }

        // 0.95: clear X's, O's and the route first; yard lines stay
        after(0.95) {
            withAnimation(.easeOut(duration: 0.22)) { playOpacity = 0 }
        }

        // 1.18: logo appears only after the diagram is gone
        after(1.18) {
            var t = Transaction(animation: nil)
            t.disablesAnimations = true
            withTransaction(t) { logoStarted = true; logoScale = 0.6; logoOpacity = 0 }
            withAnimation(.spring(response: 0.28, dampingFraction: 0.7)) { logoScale = 1.0; logoOpacity = 1 }
        }

        // 1.48: logo has settled; reveal now if the web view is ready, else hold
        after(1.48) {
            logoHolding = true
            if isContentReady { reveal() }
        }
    }

    /// Squish (0.20s) → zoom through the logo (0.50s) → fade the field → done.
    private func reveal() {
        guard !revealed else { return }
        revealed = true
        if reduceMotion {
            withAnimation(.easeOut(duration: 0.3)) { fadeOut = true }
            after(0.35) { finish() }
            return
        }
        if !logoStarted {               // safety net fired before the logo appeared
            logoStarted = true
            logoScale = 1.0
            logoOpacity = 1
        }
        withAnimation(.easeOut(duration: 0.15)) { playOpacity = 0 }
        withAnimation(.linear(duration: 0.20)) { logoScale = 0.8 }
        after(0.20) {
            haptic()
            withAnimation(.easeIn(duration: 0.50)) { logoScale = 50 }
            withAnimation(.easeOut(duration: 0.12)) { logoOpacity = 0; wordmarkOpacity = 0 }
        }
        after(0.67) {
            withAnimation(.easeOut(duration: 0.18)) { fadeOut = true }
        }
        after(0.90) { finish() }
    }

    private func runReducedMotion() {
        logoStarted = true
        logoScale = 1.0
        after(0.35) {
            logoHolding = true
            if isContentReady { reveal() }
        }
    }

    private func finish() {
        guard !finished else { return }
        finished = true
        onComplete()
    }

    private func after(_ seconds: Double, _ block: @escaping () -> Void) {
        DispatchQueue.main.asyncAfter(deadline: .now() + seconds, execute: block)
    }

    private func haptic() {
        let generator = UIImpactFeedbackGenerator(style: .medium)
        generator.impactOccurred()
    }
}
