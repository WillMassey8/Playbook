import SwiftUI
import UIKit

/// Coach's-diagram splash for PlaySave (~1.85s).
///
///  0.00–0.45s  X's and O's pop into formation on a green field with white yard lines
///  0.45–0.85s  An orange route arrow draws from an O
///  0.85–1.05s  The diagram clears and the PlaySave logo appears
///  1.05–1.25s  Logo squishes 1.0 → 0.8 (anticipation)
///  1.25–1.85s  Logo zooms 0.8 → 50 as a mask hole, revealing the app (haptic on release)
///
/// Reduce Motion: a short fade (logo on field, then fade out). See docs/splash-research.md.
struct SplashView: View {
    let onComplete: () -> Void

    // Diagram state
    @State private var popped = false
    @State private var routeProgress: CGFloat = 0
    @State private var arrowVisible = false
    @State private var diagramOpacity: Double = 1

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
        .onAppear { reduceMotion ? runReducedMotion() : runDiagramSequence() }
    }

    // MARK: Layers

    private func cover(in size: CGSize) -> some View {
        ZStack {
            LinearGradient(colors: [fieldTop, fieldBottom], startPoint: .top, endPoint: .bottom)
            if !reduceMotion {
                yardLines(in: size).opacity(diagramOpacity)
                formation(in: size).opacity(diagramOpacity)
                route(in: size).opacity(diagramOpacity)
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
        func add(_ isX: Bool, _ x: CGFloat, _ y: CGFloat) { list.append(Player(id: list.count, isX: isX, x: x, y: y)) }
        // Offense (O) — line, QB, RB, TE, receivers
        for i in -2...2 { add(false, 0.5 + CGFloat(i) * 0.105, 0.60) }
        add(false, 0.50, 0.68)   // QB
        add(false, 0.50, 0.75)   // RB
        add(false, 0.815, 0.62)  // TE
        add(false, 0.07, 0.60)   // WR
        add(false, 0.93, 0.60)   // WR (route starts here)
        add(false, 0.24, 0.64)   // slot
        // Defense (X)
        for x in [0.35, 0.45, 0.55, 0.65] { add(true, CGFloat(x), 0.50) }
        for x in [0.34, 0.50, 0.66] { add(true, CGFloat(x), 0.42) }
        add(true, 0.07, 0.49)
        add(true, 0.93, 0.49)
        add(true, 0.30, 0.31)
        add(true, 0.70, 0.31)
        return list
    }

    private let routeStart = CGPoint(x: 0.93, y: 0.60)

    private func routePoints(in size: CGSize) -> [CGPoint] {
        [CGPoint(x: 0.93, y: 0.575), CGPoint(x: 0.93, y: 0.40), CGPoint(x: 0.60, y: 0.22)]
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
                        .spring(response: 0.28, dampingFraction: 0.55)
                            .delay(Double(p.id) * 0.02),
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
        // 0.00: players pop in
        popped = true

        // 0.45: route draws
        withAnimation(.easeInOut(duration: 0.4).delay(0.45)) { routeProgress = 1 }
        withAnimation(.spring(response: 0.2, dampingFraction: 0.6).delay(0.82)) { arrowVisible = true }

        // 0.85: diagram clears, logo appears
        after(0.85) {
            var t = Transaction(animation: nil)
            t.disablesAnimations = true
            withTransaction(t) { logoStarted = true; logoScale = 0.6; logoOpacity = 0 }
            withAnimation(.easeOut(duration: 0.2)) { diagramOpacity = 0 }
            withAnimation(.spring(response: 0.25, dampingFraction: 0.65)) { logoScale = 1.0; logoOpacity = 1 }
        }

        // 1.05: squish
        after(1.05) {
            withAnimation(.linear(duration: 0.2)) { logoScale = 0.8 }
        }

        // 1.25: zoom through the logo
        after(1.25) {
            haptic()
            withAnimation(.easeIn(duration: 0.6)) { logoScale = 50 }
            withAnimation(.easeOut(duration: 0.12)) { logoOpacity = 0; wordmarkOpacity = 0 }
        }

        after(1.87) { finish() }
    }

    private func runReducedMotion() {
        logoStarted = true
        logoScale = 1.0
        after(0.35) {
            withAnimation(.easeOut(duration: 0.3)) { fadeOut = true }
        }
        after(0.7) { finish() }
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

#Preview("Splash Animation") {
    SplashView(onComplete: {})
}
