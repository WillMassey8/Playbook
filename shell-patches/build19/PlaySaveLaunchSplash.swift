import SwiftUI
import UIKit

/// PlaySave launch splash v2 for the SHIPPING app (the WebView shell, bundle
/// com.wymas.Playbook). Four chalk marks (two X's over two O's, a huddle) are drawn,
/// then break out and morph into the "PlaySave" wordmark. The wordmark lands on the
/// exact pixels where the web landing page draws its own "PlaySave" title (64pt
/// Playfair Display, -0.96 tracking), so the hand-off is matched geometry: the overlay
/// fades and the web's identical title is already underneath.
///
/// Drop this one file into the Xcode project's `Playbook/` folder and overlay it on the
/// web view — see ios/ShippedShell/INTEGRATION.md. iOS 16+ (deployment target 16.6).
///
/// Timeline (seconds after first frame). Sources for every number: research.md.
///  0.00–0.10  Field green only; identical to the launch screen colour (no flash)
///  0.10–0.57  O, X, O, X draw in as chalk strokes, 0.26s each, 0.07s stagger, ease-out
///  0.48–0.58  Anticipation: the huddle tightens to 92% (Google dots squash 0.10s)
///  0.58–1.25  Letters peel off the huddle left to right (0.03s stagger). Each letter first
///             travels on a spring (response 0.42, damping 0.80, ~1.5% overshoot), then its
///             256-point outline interpolates from its mark (O rings -> P/a/a/e with their
///             counters, X's -> l/y/S/v) over 0.36s ease-in-out, starting 0.10s after it
///             leaves. Soft haptic at 1.14s as the last letters land.
///  1.16–1.40  Orange route (the one accent) draws under "Save" with an arrowhead
///  1.50+      Hand-off as soon as the web view is ready: overlay fades out over 0.30s
///             (ease-out). If the web isn't ready the wordmark simply holds (cap: maxWait).
/// Reduce Motion: the finished wordmark fades in (0.2s) and fades out at hand-off.
struct PlaySaveLaunchSplash: View {
    /// Set to true once the web view's first page load finishes.
    var isContentReady: Bool
    /// Called once, the moment the hand-off (iris reveal) starts.
    var onHandoff: () -> Void = {}
    /// Called after the splash is fully gone; remove the overlay then.
    let onComplete: () -> Void
    /// Hard cap so a slow or offline load never traps the user on the splash.
    var maxWait: Double = 6.0

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var start = Date()
    @State private var readyAt: Double? = nil
    @State private var finished = false
    @State private var handoffFired = false
    @State private var cache = SplashGeometryCache()

    var body: some View {
        TimelineView(.animation(minimumInterval: nil, paused: finished)) { timeline in
            let t = timeline.date.timeIntervalSince(start)
            Canvas(rendersAsynchronously: false) { ctx, size in
                let geo = cache.geometry(for: size, safeBottom: Self.safeBottom)
                SplashRenderer.draw(&ctx, size: size, geo: geo, t: t,
                                    handoffAt: handoffTime, reduceMotion: reduceMotion)
            }
        }
        .ignoresSafeArea()
        .allowsHitTesting(!finished)
        .accessibilityHidden(true)
        .onAppear {
            start = Date()
            if isContentReady { readyAt = 0 }
            scheduleFinish()
            after(SplashTiming.maxHandoffCap(maxWait) + SplashTiming.fade(reduceMotion) + 0.05) { finish() }
            if !reduceMotion {
                after(SplashTiming.haptic) {
                    let g = UIImpactFeedbackGenerator(style: .soft); g.impactOccurred(intensity: 0.7)
                }
            }
        }
        .onChange(of: isContentReady) { ready in
            if ready && readyAt == nil {
                readyAt = Date().timeIntervalSince(start)
                scheduleFinish()
            }
        }
    }

    /// When the fade-out begins: never before the animation lands, never after maxWait.
    private var handoffTime: Double {
        let earliest = reduceMotion ? SplashTiming.reducedHandoff : SplashTiming.handoff
        return min(max(earliest, readyAt ?? .infinity), maxWait)
    }

    private func scheduleFinish() {
        guard readyAt != nil else { return }
        let end = handoffTime + SplashTiming.fade(reduceMotion) + 0.05
        after(max(0, end - Date().timeIntervalSince(start))) { finish() }
        after(max(0, handoffTime - Date().timeIntervalSince(start))) { fireHandoff() }
    }

    private func fireHandoff() {
        guard !handoffFired else { return }
        handoffFired = true
        onHandoff()
    }

    private func finish() {
        guard !finished else { return }
        fireHandoff()
        finished = true
        onComplete()
    }

    private func after(_ s: Double, _ work: @escaping () -> Void) {
        DispatchQueue.main.asyncAfter(deadline: .now() + s, execute: work)
    }

    private static var safeBottom: CGFloat {
        let window = UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .flatMap { $0.windows }
            .first { $0.isKeyWindow } ?? UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }.first?.windows.first
        return window?.safeAreaInsets.bottom ?? 0
    }
}

// MARK: - Timing (mirrors /workspace/splash-v2/proto.py, the reference renderer)

enum SplashTiming {
    static let hold: Double       = 0.10   // launch-screen match before anything moves
    static let drawDur: Double    = 0.26   // each mark's stroke draw
    static let drawStagger: Double = 0.07
    static let anticipation: Double = 0.48 // huddle squash start
    static let anticipationDur: Double = 0.10
    static let squashTo: CGFloat  = 0.92
    static let morph: Double      = 0.58
    static let morphStagger: Double = 0.03
    static let staggerRank: [Double] = [0, 1, 2, 3, 4, 5, 6, 7]  // left to right, like Google's dots
    static let shapeDur: Double   = 0.36
    static let shapeLag: Double   = 0.10   // letters travel first, then change shape
    static let settle: Double     = 0.70   // letter drawn from its exact outline after this
    static let springResponse: Double = 0.42
    static let springDamping: Double  = 0.80
    static let route: Double      = 1.16
    static let routeDur: Double   = 0.24
    static let handoff: Double    = 1.50
    static let haptic: Double     = 1.14
    static let reducedHandoff: Double = 0.35
    /// Hand-off length: iris reveal 0.34 s (Twitter 0.23 s zoom-through, Google 0.24-0.40 s ease-in-out);
    /// Reduce Motion: 0.20 s crossfade.
    static func fade(_ reduced: Bool) -> Double { reduced ? 0.20 : 0.34 }
    /// Wordmark leaves in 0.10 s as the hole opens (Cal AI: logo gone in 0.067 s while content comes in).
    static let wordOut: Double = 0.10
    static func maxHandoffCap(_ maxWait: Double) -> Double { maxWait }
}

// MARK: - Easing

enum SplashEase {
    static func clamp(_ v: Double) -> Double { min(1, max(0, v)) }
    static func out3(_ u: Double) -> Double { let u = clamp(u); return 1 - pow(1 - u, 3) }
    static func inOut3(_ u: Double) -> Double {
        let u = clamp(u); return u < 0.5 ? 4 * u * u * u : 1 - pow(-2 * u + 2, 3) / 2
    }
    /// Damped spring from 0 to 1 (same parameterisation as SwiftUI's response/dampingFraction).
    static func spring(_ t: Double, response: Double = SplashTiming.springResponse,
                       damping: Double = SplashTiming.springDamping) -> Double {
        guard t > 0 else { return 0 }
        let w0 = 2 * Double.pi / response
        let wd = w0 * sqrt(1 - damping * damping)
        return 1 - exp(-damping * w0 * t) * (cos(wd * t) + damping * w0 / wd * sin(wd * t))
    }
}

// MARK: - Geometry

struct SplashMark { let isO: Bool; let center: CGPoint }

struct SplashLetter {
    /// (source contour, target contour) pairs, 256 points each, start points aligned.
    var pairs: [([CGPoint], [CGPoint], CGPoint, CGPoint)]   // src, tgt, srcCentroid, tgtCentroid
    var exact: [[CGPoint]]                                   // exact glyph polygon(s)
}

extension SplashGeometry {
    /// Centre of the finished wordmark (the iris opens from here).
    var wordmarkCenter: CGPoint {
        var r = CGRect.null
        for l in letters { r = r.union(SplashRenderer.exactPath(l).boundingRect) }
        return r.isNull ? center : CGPoint(x: r.midX, y: r.midY)
    }
}

struct SplashGeometry {
    let size: CGSize
    let baseline: CGFloat
    let center: CGPoint
    let marks: [SplashMark]
    let letters: [SplashLetter]
    let routeStart: CGFloat
    let routeEnd: CGFloat
}

final class SplashGeometryCache {
    private var key: CGSize = .zero
    private var value: SplashGeometry?
    func geometry(for size: CGSize, safeBottom: CGFloat) -> SplashGeometry {
        if let v = value, key == size { return v }
        let g = SplashGeometryBuilder.build(size: size, safeBottom: safeBottom)
        key = size; value = g
        return g
    }
}

enum SplashGeometryBuilder {
    static let n = 256
    // Wordmark metrics: identical to the web landing title (64px Playfair Display 400,
    // letter-spacing -0.96px). Advances are HarfBuzz-kerned font units for "PlaySave".
    // v3 is a uniform 64/44 scale of v2 — timings are unchanged.
    static let fontSize: CGFloat = 64
    static let scale: CGFloat = fontSize / 44
    static let advances: [CGFloat] = [576, 286, 492, 504, 540, 493, 480, 506]
    static let tracking: CGFloat = -0.66 * scale
    // Marks (v2 values × scale)
    static let ringR: CGFloat = 11.0 * scale, stroke: CGFloat = 4.4 * scale, xArm: CGFloat = 11.5 * scale
    static let dx: CGFloat = 19.0 * scale, dy: CGFloat = 15.5 * scale
    /// letter -> mark index. Marks: 0 = X left, 1 = X right, 2 = O left, 3 = O right.
    /// Letters with counters (P, a, a, e) come from O rings; open strokes from X's.
    static let source = [2, 0, 2, 0, 1, 3, 1, 3]

    static func build(size: CGSize, safeBottom: CGFloat) -> SplashGeometry {
        let k = fontSize / 1000
        let textW = advances.reduce(0) { $0 + $1 * k + tracking }
        // Measured in the web build at 393x852 with the 64pt title: baseline 362.9pt
        // (v2 was 358.3pt at 44pt). The title sits in a flex-centred area above the CTA,
        // so it moves by half of any height change and up by half of the bottom safe-area inset.
        let baseline = 362.9 + (size.height - 852) / 2 - safeBottom / 2
        let c = CGPoint(x: size.width / 2, y: baseline - 14 * scale)
        let marks = [
            SplashMark(isO: false, center: CGPoint(x: c.x - dx, y: c.y - dy)),
            SplashMark(isO: false, center: CGPoint(x: c.x + dx, y: c.y - dy)),
            SplashMark(isO: true,  center: CGPoint(x: c.x - dx, y: c.y + dy)),
            SplashMark(isO: true,  center: CGPoint(x: c.x + dx, y: c.y + dy)),
        ]
        let raw = PlaySaveGlyphData.letters()
        var letters: [SplashLetter] = []
        var penX = (size.width - textW) / 2
        let sq = SplashTiming.squashTo
        for i in 0..<8 {
            let contours = raw[i].map { $0.map { CGPoint(x: $0.x * k + penX, y: $0.y * k + baseline) } }
                .sorted { abs(area($0)) > abs(area($1)) }
            let m = marks[source[i]]
            let sc = CGPoint(x: c.x + (m.center.x - c.x) * sq, y: c.y + (m.center.y - c.y) * sq)
            let srcs = markContours(m.isO, sc, sq)
            var pairs: [([CGPoint], [CGPoint], CGPoint, CGPoint)] = []
            for (j, contour) in contours.enumerated() {
                var tgt = orient(resample(contour))
                if j > 0 { tgt.reverse() }                 // counters wind the other way
                let src0 = srcs[min(j, srcs.count - 1)]
                let s = bestShift(src0, tgt)
                let src = Array(src0[s...] + src0[..<s])
                pairs.append((src, tgt, centroid(src), centroid(tgt)))
            }
            letters.append(SplashLetter(pairs: pairs, exact: contours))
            penX += advances[i] * k + tracking
        }
        let left = (size.width - textW) / 2
        let routeStart = left + advances[0..<4].reduce(0) { $0 + $1 * k + tracking } + 2 * scale
        let routeEnd = (size.width + textW) / 2 - 4 * scale
        return SplashGeometry(size: size, baseline: baseline, center: c, marks: marks,
                              letters: letters, routeStart: routeStart, routeEnd: routeEnd)
    }

    static func markContours(_ isO: Bool, _ c: CGPoint, _ s: CGFloat) -> [[CGPoint]] {
        if isO {
            return [orient(circle(c, (ringR + stroke / 2) * s)),
                    Array(orient(circle(c, (ringR - stroke / 2) * s)).reversed())]
        }
        let a = xArm * s, t = stroke / 2 * s
        let plus: [(CGFloat, CGFloat)] = [(-t,-a),(t,-a),(t,-t),(a,-t),(a,t),(t,t),(t,a),(-t,a),(-t,t),(-a,t),(-a,-t),(-t,-t)]
        let r = CGFloat.pi / 4
        let poly = plus.map { CGPoint(x: c.x + $0.0 * cos(r) - $0.1 * sin(r), y: c.y + $0.0 * sin(r) + $0.1 * cos(r)) }
        return [orient(resample(poly))]
    }

    static func circle(_ c: CGPoint, _ r: CGFloat) -> [CGPoint] {
        (0..<n).map { k in
            let th = -Double.pi / 2 + 2 * Double.pi * Double(k) / Double(n)
            return CGPoint(x: c.x + r * CGFloat(cos(th)), y: c.y + r * CGFloat(sin(th)))
        }
    }

    static func area(_ c: [CGPoint]) -> CGFloat {
        var s: CGFloat = 0
        for i in 0..<c.count { let a = c[i], b = c[(i + 1) % c.count]; s += a.x * b.y - b.x * a.y }
        return s / 2
    }

    static func orient(_ c: [CGPoint]) -> [CGPoint] { area(c) > 0 ? c : Array(c.reversed()) }

    static func centroid(_ c: [CGPoint]) -> CGPoint {
        let sx = c.reduce(0) { $0 + $1.x }, sy = c.reduce(0) { $0 + $1.y }
        return CGPoint(x: sx / CGFloat(c.count), y: sy / CGFloat(c.count))
    }

    /// Arc-length resample a closed polygon to n points, starting at its first vertex.
    static func resample(_ poly: [CGPoint]) -> [CGPoint] {
        let c = poly + [poly[0]]
        var seg: [CGFloat] = [], cum: [CGFloat] = [0]
        for i in 0..<(c.count - 1) {
            let d = hypot(c[i + 1].x - c[i].x, c[i + 1].y - c[i].y)
            seg.append(d); cum.append(cum.last! + d)
        }
        let total = cum.last!
        var out: [CGPoint] = []; out.reserveCapacity(n)
        var j = 0
        for i in 0..<n {
            let s = CGFloat(i) * total / CGFloat(n)
            while cum[j + 1] < s { j += 1 }
            let u = (s - cum[j]) / max(seg[j], 1e-9)
            out.append(CGPoint(x: c[j].x + (c[j + 1].x - c[j].x) * u, y: c[j].y + (c[j + 1].y - c[j].y) * u))
        }
        return out
    }

    /// Cyclic shift of `src` that best lines its points up with `tgt` (both centred), so
    /// the morph rotates as little as possible.
    static func bestShift(_ src: [CGPoint], _ tgt: [CGPoint]) -> Int {
        let cs = centroid(src), ct = centroid(tgt)
        let a = src.map { CGPoint(x: $0.x - cs.x, y: $0.y - cs.y) }
        let b = tgt.map { CGPoint(x: $0.x - ct.x, y: $0.y - ct.y) }
        var best = CGFloat.greatestFiniteMagnitude, bestS = 0
        for s in 0..<n {
            var d: CGFloat = 0
            for i in 0..<n {
                let p = a[(i + s) % n], q = b[i]
                d += (p.x - q.x) * (p.x - q.x) + (p.y - q.y) * (p.y - q.y)
                if d >= best { break }
            }
            if d < best { best = d; bestS = s }
        }
        return bestS
    }
}

// MARK: - Renderer

enum SplashRenderer {
    static let launchGreen = Color(red: 0x1A / 255, green: 0x73 / 255, blue: 0x38 / 255)
    static let orange = Color(red: 1.0, green: 0.545, blue: 0.18)

    static func draw(_ ctx: inout GraphicsContext, size: CGSize, geo: SplashGeometry, t: Double,
                     handoffAt: Double, reduceMotion: Bool) {
        let u = (t - handoffAt) / SplashTiming.fade(reduceMotion)
        if reduceMotion {
            let alpha = 1 - SplashEase.out3(u)
            guard alpha > 0 else { return }
            ctx.opacity = alpha
            ctx.drawLayer { layer in
                drawContent(&layer, size: size, geo: geo, t: t, reduceMotion: true, wordAlpha: 1)
            }
            return
        }
        guard u < 1 else { return }
        // Hand-off: the welcome is already underneath; the green opens like an iris from the
        // wordmark outward (Twitter: app revealed through the logo, 0.23 s) while the wordmark
        // itself is out within 0.10 s (Cal AI: logo gone in 4 frames as the content fades in).
        // Ease-in-out so the first frames barely move (Google's 0.10 s anticipation).
        var layerCtx = ctx
        var wordAlpha = 1.0
        if u > 0 {
            let e = SplashEase.inOut3(u)
            let c = geo.wordmarkCenter
            let maxR = hypot(size.width, size.height)
            let r = maxR * CGFloat(e)
            layerCtx.clip(to: Path(ellipseIn: CGRect(x: c.x - r, y: c.y - r, width: 2 * r, height: 2 * r)),
                          options: .inverse)
            wordAlpha = 1 - SplashEase.out3((t - handoffAt) / SplashTiming.wordOut)
        }
        layerCtx.drawLayer { layer in
            drawContent(&layer, size: size, geo: geo, t: t, reduceMotion: false, wordAlpha: wordAlpha)
        }
    }

    private static func drawContent(_ ctx: inout GraphicsContext, size: CGSize, geo: SplashGeometry,
                                    t: Double, reduceMotion: Bool, wordAlpha: Double) {
        let rect = CGRect(origin: .zero, size: size)

        // Background: flat launch green all the way. (Until build 18 this eased into a dark turf
        // gradient with yard lines that matched the old web landing; the round 4 welcome is chalk, so
        // that made the hand-off jump. Now the splash is exactly the launch screen until the iris opens.)
        ctx.fill(Path(rect), with: .color(launchGreen))
        ctx.opacity = wordAlpha

        if reduceMotion {
            var w = ctx
            w.opacity = SplashEase.out3(t / 0.2)
            for letter in geo.letters { w.fill(exactPath(letter), with: .color(.white), style: FillStyle(eoFill: true)) }
            return
        }

        if t < SplashTiming.morph {
            drawMarks(&ctx, geo: geo, t: t)
        } else {
            for (i, letter) in geo.letters.enumerated() {
                let tl = t - SplashTiming.morph - SplashTiming.staggerRank[i] * SplashTiming.morphStagger
                if tl >= SplashTiming.settle {
                    ctx.fill(exactPath(letter), with: .color(.white), style: FillStyle(eoFill: true))
                    continue
                }
                let e = CGFloat(SplashEase.inOut3((tl - SplashTiming.shapeLag) / SplashTiming.shapeDur))
                let f = CGFloat(SplashEase.spring(tl))
                var path = Path()
                for (src, tgt, cs, ct) in letter.pairs {
                    let cx = cs.x + (ct.x - cs.x) * f, cy = cs.y + (ct.y - cs.y) * f
                    var pts: [CGPoint] = []; pts.reserveCapacity(src.count)
                    for k in 0..<src.count {
                        let sx = src[k].x - cs.x, sy = src[k].y - cs.y
                        let tx = tgt[k].x - ct.x, ty = tgt[k].y - ct.y
                        pts.append(CGPoint(x: cx + sx + (tx - sx) * e, y: cy + sy + (ty - sy) * e))
                    }
                    path.addLines(pts); path.closeSubpath()
                }
                ctx.fill(path, with: .color(.white), style: FillStyle(eoFill: false))
            }
            drawRoute(&ctx, geo: geo, t: t)
        }
    }

    static func exactPath(_ letter: SplashLetter) -> Path {
        var p = Path()
        for c in letter.exact { p.addLines(c); p.closeSubpath() }
        return p
    }

    static func drawMarks(_ ctx: inout GraphicsContext, geo: SplashGeometry, t: Double) {
        let B = SplashGeometryBuilder.self
        let sqU = SplashEase.inOut3((t - SplashTiming.anticipation) / SplashTiming.anticipationDur)
        let sq = 1 - (1 - SplashTiming.squashTo) * CGFloat(sqU)
        let order = [2, 0, 3, 1]   // O, X, O, X — left to right, line first
        for (o, mi) in order.enumerated() {
            let local = t - SplashTiming.hold - Double(o) * SplashTiming.drawStagger
            let u = local / SplashTiming.drawDur
            guard u > 0 else { continue }
            let pr = CGFloat(SplashEase.out3(u))
            let pop = 0.86 + 0.14 * CGFloat(SplashEase.spring(max(0, local), response: 0.34, damping: 0.7))
            let s = sq * pop
            let m = geo.marks[mi]
            let c = CGPoint(x: geo.center.x + (m.center.x - geo.center.x) * sq,
                            y: geo.center.y + (m.center.y - geo.center.y) * sq)
            var path = Path()
            if m.isO {
                path.addArc(center: c, radius: B.ringR * s, startAngle: .degrees(-90),
                            endAngle: .degrees(-90 + 360 * Double(pr) * 0.9999), clockwise: false)
                ctx.stroke(path, with: .color(.white), style: StrokeStyle(lineWidth: B.stroke * s, lineCap: .butt))
            } else {
                let a = B.xArm * s / sqrt(2)
                let p1 = min(1, pr * 2), p2 = max(0, min(1, pr * 2 - 1))
                path.move(to: CGPoint(x: c.x - a, y: c.y - a))
                path.addLine(to: CGPoint(x: c.x - a + 2 * a * p1, y: c.y - a + 2 * a * p1))
                if p2 > 0 {
                    path.move(to: CGPoint(x: c.x + a, y: c.y - a))
                    path.addLine(to: CGPoint(x: c.x + a - 2 * a * p2, y: c.y - a + 2 * a * p2))
                }
                ctx.stroke(path, with: .color(.white), style: StrokeStyle(lineWidth: B.stroke * s, lineCap: .butt))
            }
        }
    }

    static func drawRoute(_ ctx: inout GraphicsContext, geo: SplashGeometry, t: Double) {
        let u = CGFloat(SplashEase.out3((t - SplashTiming.route) / SplashTiming.routeDur))
        guard u > 0 else { return }
        let yb = geo.baseline + 9 * SplashGeometryBuilder.scale
        let xe = geo.routeStart + (geo.routeEnd - geo.routeStart) * u
        let style = StrokeStyle(lineWidth: 2.4 * SplashGeometryBuilder.scale, lineCap: .round, lineJoin: .round)
        var p = Path()
        p.move(to: CGPoint(x: geo.routeStart, y: yb)); p.addLine(to: CGPoint(x: xe, y: yb))
        if u > 0.85 {
            let a = (u - 0.85) / 0.15
            p.move(to: CGPoint(x: xe - 5 * SplashGeometryBuilder.scale * a, y: yb - 4 * SplashGeometryBuilder.scale * a))
            p.addLine(to: CGPoint(x: xe, y: yb))
            p.addLine(to: CGPoint(x: xe - 5 * SplashGeometryBuilder.scale * a, y: yb + 4 * SplashGeometryBuilder.scale * a))
        }
        ctx.stroke(p, with: .color(orange), style: style)
    }
}

// MARK: - Wordmark outlines

/// "PlaySave" outlines from Playfair Display Regular (SIL Open Font License 1.1, the same
/// font the web app uses), overlaps removed and curves flattened (8 steps per segment).
/// Font units (1000/em), y down, origin at each glyph's pen position on the baseline.
enum PlaySaveGlyphData {
    static func letters() -> [[[CGPoint]]] {
        data.split(separator: "|").map { letter in
            letter.split(separator: ";").map { contour in
                let v = contour.split(separator: ",").compactMap { Double($0) }
                return stride(from: 0, to: v.count - 1, by: 2).map { CGPoint(x: v[$0], y: v[$0 + 1]) }
            }
        }
    }

    private static let data = """
96.9,-706.1,88.6,-706.3,80.8,-706.5,73.3,-706.8,66.2,-707,59.6,-707.3,53.3,-707.5,47.4,-707.8,42,-708,42,-688,\
50.2,-687.7,57.9,-687.1,65.1,-686.5,71.8,-685.6,78,-684.6,83.7,-683.4,88.9,-682,93.5,-680.4,97.7,-678.7,101.6,\
-676.5,105,-674.1,108.2,-671.3,110.9,-668.1,113.3,-664.6,115.3,-660.7,116.9,-656.5,118.4,-651.8,119.6,-646.5,1\
20.7,-640.6,121.5,-634.1,122.2,-627,122.7,-619.3,123,-611,123,-602.1,123,-106,123,-97.3,122.7,-89.1,122.2,-81.\
5,121.5,-74.5,120.7,-68.1,119.6,-62.1,118.4,-56.8,116.9,-52,115.3,-47.7,113.3,-43.7,110.9,-40.1,108.2,-36.9,10\
5,-34.1,101.6,-31.6,97.7,-29.5,93.5,-27.8,88.9,-26.4,83.7,-25.1,78,-24,71.8,-22.9,65.1,-22,57.9,-21.2,50.2,-20\
.6,42,-20,42,0,47.4,-0.5,53.3,-0.9,59.6,-1.3,66.2,-1.6,73.3,-1.9,80.8,-2.1,88.6,-2.3,96.9,-2.4,105.5,-2.6,114.\
3,-2.7,123.2,-2.7,132.3,-2.8,141.5,-2.9,150.8,-2.9,160.3,-2.9,169.9,-2.9,180.2,-2.9,190.4,-2.9,200.5,-2.9,210.\
7,-2.8,220.8,-2.7,230.9,-2.7,241,-2.6,251,-2.4,260.8,-2.3,270.1,-2.1,279,-1.9,287.5,-1.6,295.5,-1.3,303.1,-0.9\
,310.2,-0.5,316.9,0,316.9,-20,306.7,-20.6,297.1,-21.2,288.2,-22,279.9,-22.9,272.2,-24,265.2,-25.1,258.7,-26.4,\
252.9,-27.8,247.7,-29.5,242.8,-31.6,238.5,-34.1,234.6,-36.9,231.1,-40.1,228.1,-43.7,225.5,-47.7,223.4,-52,221.\
7,-56.8,220.2,-62.1,218.9,-68.1,217.9,-74.5,217.1,-81.5,216.5,-89.1,216.2,-97.3,216.1,-106,216.1,-285.9,293,-2\
85.9,312.1,-286.2,330.3,-287.2,347.7,-288.8,364.3,-291.1,379.9,-294.1,394.8,-297.7,408.8,-302,421.9,-306.9,434\
.3,-312.3,446,-318.2,457.1,-324.4,467.5,-331,477.3,-338,486.3,-345.4,494.7,-353.2,502.4,-361.3,509.6,-369.8,51\
6.1,-378.5,522.1,-387.4,527.6,-396.5,532.5,-405.7,536.9,-415.2,540.7,-424.8,543.9,-434.6,546.7,-444.4,549.2,-4\
54.1,551.2,-463.7,552.9,-473.2,554.2,-482.6,555.2,-491.8,555.7,-501,555.9,-510,555,-531.2,552.2,-551.5,547.5,-\
570.7,540.9,-588.9,532.4,-606.2,522.1,-622.4,509.9,-637.6,495.8,-651.9,479.9,-664.8,462.1,-676,442.4,-685.5,42\
0.7,-693.2,397.1,-699.3,371.7,-703.6,344.3,-706.2,314.9,-707,310.1,-707,304.4,-707,298,-706.9,290.8,-706.8,282\
.7,-706.6,273.9,-706.5,264.3,-706.3,253.9,-706.1,243.1,-705.8,232.2,-705.6,221.1,-705.5,210,-705.3,198.7,-705.\
2,187.3,-705.1,175.7,-705.1,164.1,-705.1,155.8,-705.1,147.5,-705.1,139.2,-705.2,130.8,-705.3,122.4,-705.5,113.\
9,-705.6,105.4,-705.8,96.9,-706.1;216.1,-305.9,283,-305.9,300.2,-306.3,316.4,-307.6,331.5,-309.7,345.6,-312.7,\
358.6,-316.5,370.6,-321.2,381.5,-326.7,391.4,-333,400.4,-340,408.6,-347.6,416.2,-355.7,422.9,-364.3,428.9,-373\
.5,434.2,-383.1,438.6,-393.3,442.4,-404.1,445.6,-415.1,448.4,-426.5,450.7,-438,452.6,-449.8,454.1,-461.8,455.2\
,-474,455.8,-486.4,456.1,-499,455.5,-522,453.7,-543.5,450.8,-563.5,446.7,-582,441.4,-598.9,434.9,-614.4,427.3,\
-628.4,418.5,-640.9,408.3,-651.9,396.4,-661.5,382.9,-669.6,367.7,-676.2,350.8,-681.4,332.2,-685,312,-687.3,290\
,-688,279,-687.7,269,-686.9,260,-685.6,252,-683.7,244.9,-681.3,239,-678.4,234,-674.9,230,-670.9,226.7,-666.1,2\
23.9,-660.3,221.5,-653.3,219.5,-645.3,218,-636.1,216.9,-625.9,216.3,-614.5,216.1,-602.1,216.1,-305.9|188,-93,1\
88,-783.9,182.4,-782.3,176.7,-780.7,170.9,-779.3,164.9,-777.9,158.7,-776.6,152.4,-775.5,146,-774.4,139.4,-773.\
4,132.8,-772.6,126.1,-771.9,119.3,-771.4,112.4,-770.9,105.4,-770.5,98.3,-770.2,91.2,-770.1,84,-770,76.4,-770.1\
,68.8,-770.2,61.2,-770.4,53.5,-770.8,45.7,-771.2,37.8,-771.7,29.9,-772.3,22,-772.9,22,-752,32.5,-751.6,42.2,-7\
50.6,51,-748.9,58.9,-746.6,65.9,-743.6,72.1,-739.9,77.4,-735.5,81.8,-730.5,85.6,-724.7,88.8,-718.3,91.6,-711.1\
,93.9,-703.1,95.6,-694.5,96.9,-685.1,97.6,-674.9,97.9,-664.1,97.9,-93,97.6,-82.9,96.8,-73.7,95.4,-65.3,93.5,-5\
7.7,91,-51,88,-45.1,84.4,-40.1,80.3,-35.9,75.6,-32.4,70.2,-29.4,64,-26.8,57.1,-24.7,49.4,-23.1,41,-21.9,31.9,-\
21.2,22,-21,22,0,26.5,-0.3,31.6,-0.5,37.3,-0.8,43.5,-1.1,50.3,-1.4,57.6,-1.7,65.5,-2.1,74,-2.4,82.7,-2.8,91.4,\
-3.1,100.1,-3.3,108.7,-3.5,117.3,-3.7,125.9,-3.8,134.5,-3.9,143.1,-3.9,151.8,-3.9,160.5,-3.8,169.2,-3.7,177.9,\
-3.5,186.5,-3.3,195.2,-3.1,203.8,-2.8,212.4,-2.4,220.8,-2.1,228.6,-1.7,235.9,-1.4,242.6,-1.1,248.8,-0.8,254.4,\
-0.5,259.4,-0.3,263.9,0,263.9,-21,254,-21.2,244.9,-21.9,236.5,-23.1,228.8,-24.7,221.8,-26.8,215.6,-29.4,210.1,\
-32.4,205.3,-35.9,201.3,-40.1,197.7,-45.1,194.8,-51,192.3,-57.7,190.4,-65.3,189.1,-73.7,188.3,-82.9,188,-93|99\
.9,-8.3,107.5,-4.7,115.6,-1.6,123.9,1.1,132.6,3.2,141.7,4.9,151.1,6.1,160.8,6.8,170.9,7.1,182.5,6.7,193.8,5.7,\
204.9,4,215.6,1.6,226,-1.5,236.1,-5.3,245.9,-9.7,255.4,-14.9,264.6,-20.8,273.5,-27.4,282.1,-34.7,290.3,-42.8,2\
98.3,-51.5,305.9,-61,313.1,-71.2,320.1,-82,320.2,-74.7,320.7,-67.7,321.4,-61,322.4,-54.6,323.8,-48.6,325.4,-42\
.9,327.4,-37.5,329.6,-32.5,332.1,-27.7,334.9,-23.3,338,-19.2,341.4,-15.3,345.1,-11.8,349.1,-8.5,353.4,-5.6,357\
.9,-2.9,362.8,-0.6,368.1,1.4,373.6,3.2,379.5,4.6,385.6,5.7,392.1,6.5,398.9,6.9,406,7.1,413.8,6.9,421.2,6.4,428\
.2,5.6,434.8,4.5,440.9,3,446.7,1.2,452.1,-1,457,-3.4,461.8,-6.1,466.7,-9,471.6,-12.1,476.6,-15.3,481.6,-18.7,4\
86.7,-22.3,491.9,-26.1,497.1,-30,486.1,-47.1,482.6,-44.4,479.3,-41.9,476,-39.6,473,-37.4,470,-35.5,467.2,-33.7\
,464.5,-32.1,461.9,-30.8,459.4,-29.6,456.8,-28.6,454.3,-27.8,451.7,-27.1,449,-26.6,446.4,-26.2,443.6,-26,440.9\
,-25.9,437.1,-26.1,433.5,-26.6,430.2,-27.4,427.1,-28.6,424.3,-30.2,421.8,-32.1,419.5,-34.3,417.5,-36.9,415.7,-\
39.9,414.2,-43.3,412.9,-47.2,411.8,-51.5,411,-56.2,410.4,-61.4,410,-67,409.9,-73,409.9,-351.1,409.8,-362.8,409\
.4,-374.2,408.8,-385.1,407.9,-395.6,406.8,-405.6,405.4,-415.3,403.7,-424.5,401.9,-433.3,399.6,-441.8,396.8,-45\
0,393.4,-457.8,389.5,-465.3,384.9,-472.5,379.8,-479.3,374.2,-485.8,367.9,-491.9,363.1,-496.3,357.9,-500.4,352.\
4,-504.3,346.6,-507.9,340.4,-511.2,334,-514.2,327.2,-517,320.1,-519.5,312.6,-521.8,304.8,-523.7,296.6,-525.3,2\
88,-526.7,279.1,-527.7,269.8,-528.5,260.1,-528.9,250,-529.1,238.7,-528.9,227.6,-528.3,216.9,-527.4,206.4,-526.\
2,196.3,-524.6,186.4,-522.6,176.8,-520.3,167.5,-517.6,158.6,-514.6,150.1,-511.6,142.1,-508.3,134.4,-504.9,127.\
2,-501.4,120.3,-497.8,113.9,-493.9,107.9,-490,103,-486.5,98.3,-482.9,93.9,-479.2,89.7,-475.5,85.7,-471.7,81.9,\
-467.9,78.3,-464,75,-460,71.9,-455.8,69.3,-451.4,67.1,-446.6,65.2,-441.5,63.8,-436.1,62.8,-430.4,62.2,-424.3,6\
2,-418,62.2,-412.3,62.9,-406.8,63.9,-401.4,65.4,-396.1,67.3,-391,69.6,-386,72.3,-381.2,75.4,-376.5,79.1,-372.1\
,83.2,-368.3,87.8,-365.2,92.9,-362.5,98.4,-360.5,104.5,-359.1,111,-358.2,117.9,-357.9,124.1,-358.1,129.9,-358.\
8,135.5,-359.9,140.7,-361.5,145.7,-363.5,150.4,-366,154.8,-368.9,158.9,-372.3,162.7,-376.1,166,-380.3,168.8,-3\
84.8,171,-389.6,172.8,-394.7,174,-400.2,174.8,-406,175,-412.1,174.8,-418.2,174.2,-424,173.1,-429.5,171.5,-434.\
8,169.5,-439.7,167.1,-444.4,164.2,-448.8,160.9,-452.9,157.3,-456.7,153.6,-460.2,149.7,-463.2,145.7,-465.9,141.\
5,-468.3,137.1,-470.2,132.6,-471.7,127.9,-472.9,132.4,-478.2,137.2,-483,142.3,-487.4,147.8,-491.3,153.7,-494.7\
,159.9,-497.6,166.4,-500,173.3,-502,180.4,-503.6,187.4,-505.1,194.3,-506.3,201,-507.3,207.7,-508,214.3,-508.6,\
220.7,-508.9,227.1,-509,233.4,-508.9,239.7,-508.6,245.8,-508,251.7,-507.1,257.5,-506.1,263.1,-504.8,268.6,-503\
.2,273.9,-501.5,279,-499.3,283.9,-496.8,288.5,-493.8,292.8,-490.3,296.8,-486.4,300.6,-482,304.1,-477.2,307.4,-\
471.9,310.3,-466.1,312.9,-459.7,315.1,-452.6,316.9,-444.9,318.3,-436.6,319.3,-427.7,319.9,-418.1,320.1,-408,32\
0.1,-345.9,319.7,-340.3,318.8,-335,317.2,-330,314.9,-325.2,312.1,-320.7,308.5,-316.5,304.4,-312.5,299.6,-308.8\
,294.3,-305.4,288.6,-302.1,282.6,-298.9,276.2,-295.8,269.4,-292.8,262.3,-289.9,254.9,-287.1,247.1,-284.4,239,-\
281.8,230.9,-279.1,222.6,-276.4,214.2,-273.7,205.7,-270.9,197,-268.1,188.3,-265.3,179.4,-262.5,170.6,-259.5,16\
2,-256.4,153.4,-253.1,144.9,-249.6,136.5,-245.9,128.3,-242.1,120.1,-238.1,112.1,-233.9,104.2,-229.5,96.8,-224.\
8,89.7,-219.7,82.9,-214.2,76.6,-208.4,70.5,-202.3,64.9,-195.8,59.6,-189,54.8,-181.7,50.6,-173.9,47.1,-165.7,44\
.2,-156.9,41.9,-147.7,40.3,-137.9,39.4,-127.7,39.1,-116.9,39.3,-107.9,40,-99.1,41.2,-90.5,42.9,-82.3,45.1,-74.\
3,47.7,-66.6,50.8,-59.2,54.4,-52,58.6,-45.2,63.1,-38.7,68.2,-32.7,73.6,-27,79.5,-21.8,85.8,-16.9,92.6,-12.4,99\
.9,-8.3;268.6,-52,261.3,-47.5,254,-43.7,246.5,-40.4,238.9,-37.7,231.1,-35.6,223.2,-34.1,215.2,-33.3,207,-33,19\
8,-33.3,189.5,-34.5,181.4,-36.3,173.8,-38.9,166.7,-42.3,160.2,-46.4,154.1,-51.3,148.4,-56.9,143.4,-63.2,139,-7\
0,135.3,-77.2,132.3,-85,130,-93.3,128.3,-102.1,127.3,-111.3,127,-121.1,127.2,-130.8,127.9,-140.1,129.2,-148.8,\
130.9,-157.2,133.2,-165,135.9,-172.4,139.1,-179.3,142.8,-185.8,147,-191.9,151.4,-197.8,156.1,-203.3,161,-208.5\
,166.2,-213.4,171.7,-218,177.4,-222.3,183.3,-226.3,189.5,-230.2,195.8,-233.9,202.2,-237.5,208.6,-240.9,215,-24\
4.2,221.6,-247.4,228.2,-250.5,234.9,-253.4,241.6,-256.3,248.2,-259.2,254.6,-262,260.9,-264.9,267.1,-267.8,273.\
2,-270.6,279.1,-273.5,284.9,-276.4,290.5,-279.4,295.8,-282.5,300.7,-285.9,305.3,-289.4,309.5,-293,313.4,-296.8\
,316.9,-300.8,320.1,-304.9,320.1,-108.9,314.2,-99.7,308.2,-91.1,302.1,-83.1,295.7,-75.7,289.2,-68.9,282.5,-62.\
7,275.6,-57.1,268.6,-52|493.9,-495.1,493.9,-514.9,489.9,-514.6,485.8,-514.4,481.6,-514.2,477.4,-513.9,473,-513\
.7,468.6,-513.4,464.1,-513.2,459.5,-512.9,454.8,-512.7,449.9,-512.5,444.9,-512.3,439.8,-512.2,434.6,-512.1,429\
.2,-512,423.6,-512,418,-512,414.3,-512,410.7,-512,407.1,-512,403.6,-512.1,400.2,-512.2,396.9,-512.2,393.6,-512\
.3,390.4,-512.5,387.3,-512.6,384.1,-512.7,381,-512.8,377.8,-512.9,374.6,-513.1,371.4,-513.2,368.2,-513.3,365,-\
513.4,361.7,-513.6,358.2,-513.7,354.6,-513.9,350.8,-514,346.8,-514.2,342.7,-514.4,338.4,-514.7,334,-514.9,334,\
-495.1,342.7,-494.4,350.9,-493.5,358.5,-492.4,365.5,-491,372,-489.3,377.9,-487.4,383.2,-485.3,387.9,-482.9,392\
.2,-480.3,396,-477.3,399.3,-474.1,402.1,-470.5,404.4,-466.7,406.2,-462.5,407.6,-458.1,408.4,-453.4,408.8,-448.\
3,408.7,-442.9,408.1,-436.9,407,-430.6,405.5,-423.8,403.5,-416.6,400.9,-409,397.9,-400.9,287.3,-111.8,167,-409\
.9,163.1,-420,159.8,-429.4,157.3,-438,155.4,-445.8,154.2,-452.9,153.7,-459.2,153.9,-464.7,154.8,-469.5,156.3,-\
473.7,158.2,-477.4,160.7,-480.7,163.5,-483.5,166.8,-485.9,170.6,-487.9,174.8,-489.4,179.4,-490.5,184.4,-491.3,\
189.6,-492,194.9,-492.6,200.4,-493,206.1,-493.4,211.9,-493.7,217.9,-493.8,224.1,-493.9,224.1,-514.9,216.5,-514\
.4,208.8,-513.9,200.9,-513.4,192.9,-512.9,184.8,-512.5,176.5,-512,168,-511.5,159.4,-511,150.9,-510.5,142.4,-51\
0.1,134.1,-509.8,125.9,-509.5,117.7,-509.3,109.7,-509.2,101.8,-509.1,94,-509,87,-509.1,80.2,-509.1,73.5,-509.2\
,67,-509.4,60.5,-509.6,54.2,-509.9,48,-510.2,42,-510.5,36,-510.9,30.2,-511.3,24.3,-511.8,18.6,-512.3,12.8,-512\
.9,7.2,-513.5,1.6,-514.2,-3.9,-514.9,-3.9,-493.9,-0.8,-493.8,2.5,-493.4,6,-492.7,9.6,-491.8,13.5,-490.6,17.6,-\
489.1,21.9,-487.4,26.4,-485.4,31,-482.8,35.7,-479.3,40.4,-474.8,45,-469.4,49.8,-463,54.5,-455.6,59.2,-447.3,64\
,-438,245.5,-1.3,210,90.1,205.9,100,201.7,109.2,197.3,117.7,192.8,125.4,188.1,132.5,183.3,138.8,178.3,144.5,17\
3.1,149.4,167.8,153.8,162.2,157.5,156.5,160.7,150.6,163.3,144.5,165.4,138.2,166.8,131.7,167.7,125,168,122.6,16\
8,122.2,168,121.8,167.9,121.4,167.8,120.9,167.7,120.4,167.6,119.9,167.4,119.4,167.2,118.9,167,121.6,165.4,124.\
2,163.6,126.7,161.7,129.2,159.7,131.5,157.5,133.7,155.1,135.9,152.6,137.9,149.9,139.8,147.1,141.5,144,142.8,14\
0.8,144,137.5,144.9,133.9,145.5,130.1,145.9,126.2,146,122.1,145.8,116.5,145.1,111.3,143.9,106.4,142.2,101.8,14\
0.1,97.6,137.5,93.7,134.4,90.1,130.9,86.9,127,84.1,123,81.7,118.8,79.6,114.4,77.9,109.9,76.6,105.1,75.7,100.1,\
75.1,95,75,88.9,75.2,83.2,75.9,77.8,77,72.8,78.6,68,80.6,63.7,83.1,59.6,86,55.9,89.4,52.6,93.2,49.8,97.3,47.4,\
101.6,45.5,106.3,43.9,111.3,42.9,116.5,42.2,122.1,42,127.9,42.1,132.6,42.6,137.1,43.3,141.4,44.3,145.6,45.5,14\
9.5,47.1,153.3,48.9,157,51,160.4,53.4,163.7,55.9,166.8,58.7,169.7,61.6,172.4,64.8,174.8,68.1,177.1,71.7,179.1,\
75.4,180.9,79.4,182.6,83.5,184,87.6,185.2,91.9,186.2,96.3,187,100.8,187.5,105.4,187.9,110.1,188,114.6,187.9,11\
9.3,187.6,124.1,187.2,129,186.6,134,185.8,139.2,184.8,144.5,183.7,149.9,182.4,155.4,180.9,160.6,179.1,165.7,17\
7,170.5,174.6,175.2,171.9,179.7,169,183.9,165.7,188,162.1,191,159.2,193.9,156.1,196.8,152.9,199.6,149.4,202.4,\
145.8,205.1,142,207.8,138,210.4,133.8,213.1,129.5,215.7,124.9,218.3,120,220.8,114.9,223.4,109.6,225.9,104,228.\
4,98.1,231,92,264.9,4.9,429,-425,432.5,-434.2,436.1,-442.5,439.8,-450.2,443.5,-457.2,447.3,-463.4,451.2,-468.9\
,455,-473.7,459,-477.8,463.1,-481.4,467.2,-484.5,471.4,-487.3,475.8,-489.7,480.2,-491.6,484.7,-493.2,489.2,-49\
4.4,493.9,-495.1|331.8,-707.5,324.9,-710.2,317.4,-712.5,309,-714.5,299.9,-716.1,290.1,-717.4,279.5,-718.3,268.\
2,-718.8,256.1,-719,243.9,-718.7,231.9,-717.8,220.2,-716.4,208.6,-714.4,197.1,-711.7,185.9,-708.6,174.9,-704.8\
,164.1,-700.4,153.6,-695.5,143.6,-689.9,134.1,-683.7,125.2,-676.9,116.7,-669.4,108.8,-661.3,101.4,-652.6,94.5,\
-643.3,88.3,-633.4,82.9,-622.8,78.4,-611.6,74.7,-599.8,71.8,-587.3,69.8,-574.1,68.5,-560.3,68.1,-545.9,68.5,-5\
32.2,69.6,-519,71.5,-506.3,74.2,-494.1,77.7,-482.4,81.8,-471.2,86.8,-460.6,92.5,-450.4,98.9,-440.7,105.8,-431.\
3,113.2,-422.1,121.1,-413.3,129.5,-404.7,138.5,-396.5,148,-388.5,158,-380.9,168.3,-373.4,178.8,-366,189.6,-358\
.6,200.5,-351.3,211.6,-343.9,222.9,-336.6,234.4,-329.3,246.1,-322,257.6,-315,268.8,-308.1,279.6,-301.2,290,-29\
4.3,300,-287.5,309.7,-280.7,319,-274,327.9,-267.3,336.4,-260.7,344.5,-253.9,352.1,-247,359.1,-239.9,365.7,-232\
.8,371.8,-225.4,377.4,-218,382.6,-210.4,387.1,-202.7,391.1,-194.5,394.5,-186.1,397.2,-177.3,399.4,-168.2,400.9\
,-158.8,401.8,-149,402.1,-138.9,401.8,-127.5,400.9,-116.6,399.4,-106.2,397.3,-96.4,394.7,-87.1,391.4,-78.4,387\
.5,-70.2,383.1,-62.5,378.1,-55.4,372.9,-48.7,367.3,-42.6,361.4,-37,355.2,-31.9,348.6,-27.3,341.7,-23.1,334.5,-\
19.5,327,-16.4,319.5,-13.7,311.8,-11.3,304.1,-9.5,296.2,-8,288.2,-6.9,280.2,-6.3,272,-6.1,256.4,-6.6,241.6,-8.\
1,227.6,-10.5,214.4,-14,201.9,-18.4,190.3,-23.8,179.5,-30.2,169.4,-37.6,160.2,-45.8,151.5,-54.6,143.5,-64.1,13\
6,-74.2,129.2,-85,123.1,-96.4,117.5,-108.4,112.5,-121.1,108.1,-134.2,104.2,-147.6,100.7,-161.2,97.7,-175,95.1,\
-189.1,93,-203.5,91.3,-218.1,90.1,-232.9,66.9,-232.9,66.9,-215.8,66.9,-199.5,66.8,-183.9,66.8,-169,66.7,-154.9\
,66.6,-141.5,66.5,-128.8,66.4,-116.9,66.3,-105.7,66.2,-95.1,66,-85,65.9,-75.4,65.8,-66.3,65.7,-57.8,65.6,-49.9\
,65.4,-42.5,65.3,-35.5,65.1,-28.7,64.9,-22.1,64.6,-15.8,64.2,-9.7,63.9,-3.9,63.5,1.7,63,7.1,85.9,7.1,86.8,1.8,\
87.6,-3.2,88.5,-7.9,89.4,-12.1,90.4,-16.1,91.4,-19.7,92.4,-23,93.5,-25.9,94.7,-28.5,96.1,-30.8,97.6,-32.7,99.3\
,-34.3,101.2,-35.5,103.3,-36.4,105.5,-36.9,107.9,-37.1,111.1,-36.9,114.6,-36.2,118.4,-35.1,122.6,-33.6,127,-31\
.6,131.7,-29.1,136.7,-26.3,142.1,-22.9,147.7,-19.7,153.6,-16.5,159.8,-13.4,166.3,-10.3,173.1,-7.2,180.1,-4.1,1\
87.5,-1.1,195.1,2,203.2,4.8,211.9,7.2,221.4,9.2,231.6,10.9,242.4,12.2,253.9,13.2,266.2,13.7,279.1,13.9,293.4,1\
3.6,307.4,12.6,321.1,11,334.5,8.7,347.6,5.7,360.4,2.1,372.8,-2.2,385,-7.1,396.7,-12.7,407.9,-18.9,418.4,-25.8,\
428.3,-33.3,437.6,-41.5,446.3,-50.4,454.4,-59.9,461.9,-70.1,468.7,-80.9,474.6,-92.4,479.6,-104.7,483.7,-117.6,\
486.9,-131.1,489.2,-145.4,490.5,-160.4,491,-176,490.6,-189.3,489.5,-202,487.7,-214.2,485.1,-226,481.8,-237.2,4\
77.8,-247.9,473,-258.1,467.5,-267.8,461.4,-277.2,454.7,-286.5,447.5,-295.5,439.8,-304.3,431.6,-312.9,422.8,-32\
1.2,413.4,-329.4,403.6,-337.4,393.3,-345.3,382.6,-353.2,371.6,-361.1,360.2,-369,348.4,-377,336.3,-384.9,323.9,\
-392.9,311,-400.9,299.9,-407.8,289,-414.7,278.2,-421.4,267.7,-428,257.4,-434.5,247.2,-440.9,237.3,-447.2,227.5\
,-453.4,218.1,-459.6,209.2,-466.1,200.8,-472.7,192.9,-479.5,185.4,-486.5,178.5,-493.7,172,-501,166,-508.5,160.\
6,-516.4,156,-524.7,152,-533.5,148.8,-542.7,146.3,-552.3,144.5,-562.4,143.4,-573,143.1,-584,143.6,-596.7,145.2\
,-608.7,147.9,-620.2,151.7,-631,156.5,-641.2,162.4,-650.7,169.4,-659.7,177.5,-668,186.4,-675.5,195.9,-682,205.\
9,-687.5,216.6,-692,227.8,-695.5,239.6,-698,251.9,-699.5,264.9,-700,278.6,-699.5,291.6,-698.2,304,-696,315.6,-\
692.9,326.6,-689,336.9,-684.2,346.5,-678.5,355.5,-671.9,363.8,-664.7,371.7,-656.9,379,-648.7,385.8,-640,392.1,\
-630.7,397.9,-620.9,403.2,-610.6,408,-599.9,412.2,-588.8,416,-577.6,419.4,-566.3,422.2,-554.9,424.6,-543.4,426\
.5,-531.7,428,-520,429,-508.1,451.9,-508.1,451.9,-523.4,451.9,-538,452,-551.8,452,-564.9,452.1,-577.2,452.2,-5\
88.7,452.3,-599.4,452.4,-609.4,452.5,-618.8,452.7,-627.7,452.9,-636.2,453.1,-644.2,453.4,-651.7,453.7,-658.7,4\
54,-665.3,454.3,-671.4,454.8,-677.2,455.2,-682.8,455.5,-688.2,455.9,-693.4,456.2,-698.3,456.5,-703.1,456.8,-70\
7.6,457,-711.9,434.1,-711.9,433.3,-706.6,432.4,-701.6,431.5,-697,430.6,-692.7,429.6,-688.7,428.6,-685.1,427.6,\
-681.9,426.5,-679,425.3,-676.4,424,-674.1,422.4,-672.3,420.7,-670.7,418.8,-669.5,416.8,-668.7,414.5,-668.1,412\
.1,-668,410.3,-668,408.5,-668.2,406.7,-668.4,404.9,-668.8,403.1,-669.3,401.2,-669.9,399.3,-670.6,397.5,-671.4,\
395.5,-672.4,393.4,-673.4,391.2,-674.6,388.8,-675.8,386.3,-677.2,383.6,-678.7,380.9,-680.2,377.9,-681.9,372.8,\
-685.4,367.5,-688.8,362.1,-692.1,356.4,-695.4,350.5,-698.5,344.5,-701.6,338.2,-704.6,331.8,-707.5|99.9,-8.3,10\
7.5,-4.7,115.6,-1.6,123.9,1.1,132.6,3.2,141.7,4.9,151.1,6.1,160.8,6.8,170.9,7.1,182.5,6.7,193.8,5.7,204.9,4,21\
5.6,1.6,226,-1.5,236.1,-5.3,245.9,-9.7,255.4,-14.9,264.6,-20.8,273.5,-27.4,282.1,-34.7,290.3,-42.8,298.3,-51.5\
,305.9,-61,313.1,-71.2,320.1,-82,320.2,-74.7,320.7,-67.7,321.4,-61,322.4,-54.6,323.8,-48.6,325.4,-42.9,327.4,-\
37.5,329.6,-32.5,332.1,-27.7,334.9,-23.3,338,-19.2,341.4,-15.3,345.1,-11.8,349.1,-8.5,353.4,-5.6,357.9,-2.9,36\
2.8,-0.6,368.1,1.4,373.6,3.2,379.5,4.6,385.6,5.7,392.1,6.5,398.9,6.9,406,7.1,413.8,6.9,421.2,6.4,428.2,5.6,434\
.8,4.5,440.9,3,446.7,1.2,452.1,-1,457,-3.4,461.8,-6.1,466.7,-9,471.6,-12.1,476.6,-15.3,481.6,-18.7,486.7,-22.3\
,491.9,-26.1,497.1,-30,486.1,-47.1,482.6,-44.4,479.3,-41.9,476,-39.6,473,-37.4,470,-35.5,467.2,-33.7,464.5,-32\
.1,461.9,-30.8,459.4,-29.6,456.8,-28.6,454.3,-27.8,451.7,-27.1,449,-26.6,446.4,-26.2,443.6,-26,440.9,-25.9,437\
.1,-26.1,433.5,-26.6,430.2,-27.4,427.1,-28.6,424.3,-30.2,421.8,-32.1,419.5,-34.3,417.5,-36.9,415.7,-39.9,414.2\
,-43.3,412.9,-47.2,411.8,-51.5,411,-56.2,410.4,-61.4,410,-67,409.9,-73,409.9,-351.1,409.8,-362.8,409.4,-374.2,\
408.8,-385.1,407.9,-395.6,406.8,-405.6,405.4,-415.3,403.7,-424.5,401.9,-433.3,399.6,-441.8,396.8,-450,393.4,-4\
57.8,389.5,-465.3,384.9,-472.5,379.8,-479.3,374.2,-485.8,367.9,-491.9,363.1,-496.3,357.9,-500.4,352.4,-504.3,3\
46.6,-507.9,340.4,-511.2,334,-514.2,327.2,-517,320.1,-519.5,312.6,-521.8,304.8,-523.7,296.6,-525.3,288,-526.7,\
279.1,-527.7,269.8,-528.5,260.1,-528.9,250,-529.1,238.7,-528.9,227.6,-528.3,216.9,-527.4,206.4,-526.2,196.3,-5\
24.6,186.4,-522.6,176.8,-520.3,167.5,-517.6,158.6,-514.6,150.1,-511.6,142.1,-508.3,134.4,-504.9,127.2,-501.4,1\
20.3,-497.8,113.9,-493.9,107.9,-490,103,-486.5,98.3,-482.9,93.9,-479.2,89.7,-475.5,85.7,-471.7,81.9,-467.9,78.\
3,-464,75,-460,71.9,-455.8,69.3,-451.4,67.1,-446.6,65.2,-441.5,63.8,-436.1,62.8,-430.4,62.2,-424.3,62,-418,62.\
2,-412.3,62.9,-406.8,63.9,-401.4,65.4,-396.1,67.3,-391,69.6,-386,72.3,-381.2,75.4,-376.5,79.1,-372.1,83.2,-368\
.3,87.8,-365.2,92.9,-362.5,98.4,-360.5,104.5,-359.1,111,-358.2,117.9,-357.9,124.1,-358.1,129.9,-358.8,135.5,-3\
59.9,140.7,-361.5,145.7,-363.5,150.4,-366,154.8,-368.9,158.9,-372.3,162.7,-376.1,166,-380.3,168.8,-384.8,171,-\
389.6,172.8,-394.7,174,-400.2,174.8,-406,175,-412.1,174.8,-418.2,174.2,-424,173.1,-429.5,171.5,-434.8,169.5,-4\
39.7,167.1,-444.4,164.2,-448.8,160.9,-452.9,157.3,-456.7,153.6,-460.2,149.7,-463.2,145.7,-465.9,141.5,-468.3,1\
37.1,-470.2,132.6,-471.7,127.9,-472.9,132.4,-478.2,137.2,-483,142.3,-487.4,147.8,-491.3,153.7,-494.7,159.9,-49\
7.6,166.4,-500,173.3,-502,180.4,-503.6,187.4,-505.1,194.3,-506.3,201,-507.3,207.7,-508,214.3,-508.6,220.7,-508\
.9,227.1,-509,233.4,-508.9,239.7,-508.6,245.8,-508,251.7,-507.1,257.5,-506.1,263.1,-504.8,268.6,-503.2,273.9,-\
501.5,279,-499.3,283.9,-496.8,288.5,-493.8,292.8,-490.3,296.8,-486.4,300.6,-482,304.1,-477.2,307.4,-471.9,310.\
3,-466.1,312.9,-459.7,315.1,-452.6,316.9,-444.9,318.3,-436.6,319.3,-427.7,319.9,-418.1,320.1,-408,320.1,-345.9\
,319.7,-340.3,318.8,-335,317.2,-330,314.9,-325.2,312.1,-320.7,308.5,-316.5,304.4,-312.5,299.6,-308.8,294.3,-30\
5.4,288.6,-302.1,282.6,-298.9,276.2,-295.8,269.4,-292.8,262.3,-289.9,254.9,-287.1,247.1,-284.4,239,-281.8,230.\
9,-279.1,222.6,-276.4,214.2,-273.7,205.7,-270.9,197,-268.1,188.3,-265.3,179.4,-262.5,170.6,-259.5,162,-256.4,1\
53.4,-253.1,144.9,-249.6,136.5,-245.9,128.3,-242.1,120.1,-238.1,112.1,-233.9,104.2,-229.5,96.8,-224.8,89.7,-21\
9.7,82.9,-214.2,76.6,-208.4,70.5,-202.3,64.9,-195.8,59.6,-189,54.8,-181.7,50.6,-173.9,47.1,-165.7,44.2,-156.9,\
41.9,-147.7,40.3,-137.9,39.4,-127.7,39.1,-116.9,39.3,-107.9,40,-99.1,41.2,-90.5,42.9,-82.3,45.1,-74.3,47.7,-66\
.6,50.8,-59.2,54.4,-52,58.6,-45.2,63.1,-38.7,68.2,-32.7,73.6,-27,79.5,-21.8,85.8,-16.9,92.6,-12.4,99.9,-8.3;26\
8.6,-52,261.3,-47.5,254,-43.7,246.5,-40.4,238.9,-37.7,231.1,-35.6,223.2,-34.1,215.2,-33.3,207,-33,198,-33.3,18\
9.5,-34.5,181.4,-36.3,173.8,-38.9,166.7,-42.3,160.2,-46.4,154.1,-51.3,148.4,-56.9,143.4,-63.2,139,-70,135.3,-7\
7.2,132.3,-85,130,-93.3,128.3,-102.1,127.3,-111.3,127,-121.1,127.2,-130.8,127.9,-140.1,129.2,-148.8,130.9,-157\
.2,133.2,-165,135.9,-172.4,139.1,-179.3,142.8,-185.8,147,-191.9,151.4,-197.8,156.1,-203.3,161,-208.5,166.2,-21\
3.4,171.7,-218,177.4,-222.3,183.3,-226.3,189.5,-230.2,195.8,-233.9,202.2,-237.5,208.6,-240.9,215,-244.2,221.6,\
-247.4,228.2,-250.5,234.9,-253.4,241.6,-256.3,248.2,-259.2,254.6,-262,260.9,-264.9,267.1,-267.8,273.2,-270.6,2\
79.1,-273.5,284.9,-276.4,290.5,-279.4,295.8,-282.5,300.7,-285.9,305.3,-289.4,309.5,-293,313.4,-296.8,316.9,-30\
0.8,320.1,-304.9,320.1,-108.9,314.2,-99.7,308.2,-91.1,302.1,-83.1,295.7,-75.7,289.2,-68.9,282.5,-62.7,275.6,-5\
7.1,268.6,-52|486.1,-495.1,486.1,-514.9,482,-514.6,477.9,-514.4,473.7,-514.2,469.4,-513.9,465,-513.7,460.5,-51\
3.4,456,-513.2,451.4,-512.9,446.8,-512.7,442,-512.5,437,-512.3,431.9,-512.2,426.6,-512.1,421.2,-512,415.6,-512\
,409.9,-512,406.2,-512,402.6,-512,399.1,-512,395.6,-512.1,392.3,-512.2,388.9,-512.2,385.7,-512.3,382.6,-512.5,\
379.4,-512.6,376.3,-512.7,373.1,-512.8,369.9,-512.9,366.7,-513.1,363.5,-513.2,360.2,-513.3,356.9,-513.4,353.6,\
-513.6,350.1,-513.7,346.5,-513.9,342.7,-514,338.8,-514.2,334.6,-514.4,330.4,-514.7,325.9,-514.9,325.9,-495.1,3\
34.7,-494.4,342.8,-493.5,350.4,-492.4,357.4,-491,363.8,-489.3,369.6,-487.4,374.8,-485.3,379.4,-482.9,383.6,-48\
0.3,387.2,-477.3,390.4,-474.1,393.2,-470.5,395.5,-466.7,397.2,-462.5,398.6,-458.1,399.4,-453.4,399.8,-448.3,39\
9.8,-442.9,399.2,-436.9,398.1,-430.6,396.6,-423.8,394.5,-416.6,392,-409,388.9,-400.9,278.8,-112.3,156,-416,152\
.6,-425.4,149.8,-434.1,147.7,-442.1,146.2,-449.3,145.3,-455.8,145.1,-461.6,145.5,-466.6,146.5,-470.9,148.1,-47\
4.8,150.1,-478.2,152.6,-481.2,155.5,-483.9,158.8,-486.1,162.6,-488,166.8,-489.4,171.4,-490.5,176.4,-491.3,181.\
5,-492,186.8,-492.6,192.3,-493,198,-493.4,203.8,-493.7,209.9,-493.8,216.1,-493.9,216.1,-514.9,208.5,-514.4,200\
.8,-514,192.9,-513.6,184.9,-513.2,176.7,-512.8,168.4,-512.5,160,-512.2,151.4,-512,142.8,-511.7,134.4,-511.5,12\
6,-511.4,117.8,-511.2,109.7,-511.1,101.7,-511,93.7,-511,85.9,-511,79.8,-511,73.7,-511.1,67.7,-511.2,61.9,-511.\
4,56.1,-511.6,50.5,-511.8,45,-512.1,39.6,-512.5,34.2,-512.8,28.9,-513.2,23.6,-513.5,18.4,-513.8,13.3,-514.1,8.\
1,-514.4,3.1,-514.6,-2,-514.9,-2,-493.9,0.9,-493.8,3.8,-493.4,6.9,-492.7,10.1,-491.8,13.5,-490.6,17,-489.1,20.\
6,-487.4,24.4,-485.4,28.3,-482.8,32.2,-479.3,36.2,-474.8,40.1,-469.4,44,-463,48,-455.6,51.9,-447.3,55.9,-438,2\
40,4.9,257.1,4.9,420.9,-425,424.5,-434.2,428.1,-442.5,431.8,-450.2,435.5,-457.2,439.3,-463.4,443.1,-468.9,447,\
-473.7,450.9,-477.8,455,-481.4,459.2,-484.5,463.4,-487.3,467.8,-489.7,472.2,-491.6,476.7,-493.2,481.4,-494.4,4\
86.1,-495.1|409.4,-475.6,396.5,-488.1,382.3,-499,367,-508.2,350.4,-515.7,332.6,-521.5,313.6,-525.7,293.4,-528.\
2,272,-529.1,255.3,-528.5,239.1,-526.9,223.4,-524.2,208.3,-520.4,193.7,-515.5,179.6,-509.6,166.1,-502.5,153.1,\
-494.4,140.7,-485.3,129,-475.4,118,-464.5,107.8,-452.7,98.3,-440,89.4,-426.4,81.4,-411.9,74,-396.5,67.4,-380.2\
,61.7,-363.2,56.9,-345.4,52.9,-326.9,49.8,-307.6,47.7,-287.5,46.3,-266.7,45.9,-245.1,46.3,-226.3,47.6,-208.1,4\
9.8,-190.5,52.8,-173.3,56.7,-156.8,61.4,-140.7,67,-125.3,73.5,-110.4,80.8,-96.2,88.8,-82.8,97.5,-70.2,107.1,-5\
8.3,117.3,-47.3,128.3,-37.1,140.1,-27.7,152.6,-19,165.8,-11.3,179.6,-4.6,194.1,1,209.2,5.7,224.9,9.3,241.3,11.\
9,258.3,13.4,275.9,13.9,288.2,13.6,300.2,12.7,311.7,11.2,322.9,9.1,333.8,6.4,344.2,3.1,354.3,-0.9,364,-5.4,373\
.3,-10.4,382.2,-15.9,390.7,-21.6,398.8,-27.8,406.5,-34.3,413.7,-41.1,420.6,-48.3,427,-55.9,433,-63.7,438.6,-71\
.5,443.7,-79.5,448.4,-87.5,452.7,-95.5,456.5,-103.7,459.9,-111.9,462.9,-120.1,443.1,-127.9,438.7,-118.9,434.2,\
-110.4,429.4,-102.4,424.5,-94.8,419.4,-87.7,414,-81,408.5,-74.8,402.8,-69.1,397,-63.8,391.1,-58.9,385,-54.4,37\
8.8,-50.2,372.5,-46.5,366.1,-43.1,359.5,-40.2,352.8,-37.6,346,-35.4,339.2,-33.4,332.2,-31.8,325.1,-30.5,318,-2\
9.4,310.7,-28.7,303.4,-28.2,295.9,-28.1,286.5,-28.5,277.1,-29.7,267.8,-31.6,258.6,-34.4,249.5,-38,240.4,-42.4,\
231.4,-47.5,222.4,-53.5,213.8,-60.2,205.6,-67.7,197.8,-76,190.4,-84.9,183.4,-94.6,176.9,-105,170.7,-116.1,165,\
-127.9,159.9,-140.5,155.4,-153.7,151.6,-167.4,148.6,-181.8,146.2,-196.7,144.4,-212.2,143.4,-228.4,143.1,-245.1\
,143.1,-249.6,143.1,-254,143.2,-258.5,143.3,-263,143.4,-267.5,143.6,-272,143.8,-276.5,144,-281,144.3,-284.8,14\
4.5,-288.4,144.8,-292.1,145,-295.6,145.3,-299.1,145.7,-302.5,146,-305.8,146.4,-309.1,459,-309.1,458.2,-336.4,4\
55.9,-361.9,452,-385.5,446.6,-407.2,439.6,-427.1,431.1,-445.1,421,-461.3,409.4,-475.6;144.8,-327.9,363,-327.9,\
363.3,-340,363.3,-351.9,362.8,-362.9,362,-375.1,360.8,-386.3,359.2,-397.2,357.3,-408,355,-418.5,352.3,-428.6,3\
49.3,-438.2,345.9,-447.3,342.1,-455.8,338,-463.9,333.5,-471.4,328.7,-478.4,323.5,-484.9,317.9,-490.8,312,-495.\
9,305.6,-500.2,298.9,-503.7,291.8,-506.5,284.3,-508.4,276.4,-509.6,268.1,-510,256.7,-509.3,245.7,-507.1,234.9,\
-503.5,224.5,-498.5,214.5,-492,204.8,-484.1,195.4,-474.7,186.3,-463.9,178.3,-452.2,171.1,-439,164.7,-424.3,159\
.1,-408.1,154.3,-390.3,150.3,-371,147.2,-350.2,144.8,-327.9
"""
}
