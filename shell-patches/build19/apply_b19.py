import re,sys,os
root=os.path.expanduser('~/Desktop/Playbook')
def rw(path,fn):
    p=os.path.join(root,path); s=open(p).read(); n=fn(s); assert n!=s,path; open(p,'w').write(n)

# ---- caps
rw('Playbook/PlaySaveNativeFeel.swift', lambda s: s.replace('"autoplayKick", "shareSetup"]','"autoplayKick", "shareSetup", "splashHandoff"]',1))

# ---- ContentView
def cv(s):
    s=s.replace('''    @State private var webReady = false
    @State private var showSplash = true
''','''    @State private var webReady = false
    @State private var showSplash = true
    @State private var handoffStarted = false
''',1)
    s=s.replace('''                    onFirstLoad: { webReady = true })''','''                    // didFinish only means "page loaded"; the web posts {type:"webReady"} once its
                    // first screen has painted. The timer is the fallback for a page that never does.
                    onFirstLoad: {
                        DispatchQueue.main.asyncAfter(deadline: .now() + 3.0) { webReady = true }
                    },
                    onWebReady: { webReady = true })''',1)
    s=s.replace('''                PlaySaveLaunchSplash(isContentReady: webReady) { showSplash = false }''','''                PlaySaveLaunchSplash(isContentReady: webReady, onHandoff: {
                    // The iris starts opening: flip the status bar for the chalk page and let the web
                    // fade its welcome content in (hidden until now, see preview/src/lib/splash.ts).
                    handoffStarted = true
                    PlaySaveShellState.shared.webView?.evaluateJavaScript(
                        "window.__pbSplashRelease && window.__pbSplashRelease();", completionHandler: nil)
                }) { showSplash = false }''',1)
    s=s.replace('''        .animation(.easeInOut(duration: 0.2), value: shell.loadFailed)''','''        .animation(.easeInOut(duration: 0.2), value: shell.loadFailed)
        // Offline / failed first load: never hold the splash for a page that is not coming.
        .onChange(of: shell.loadFailed) { failed in if failed { webReady = true } }''',1)
    s=s.replace('.preferredColorScheme(showSplash || shell.lightStatusBar ? .dark : .light)','.preferredColorScheme((showSplash && !handoffStarted) || shell.lightStatusBar ? .dark : .light)',1)
    s=s.replace('''    var onFirstLoad: () -> Void = {}

    func makeCoordinator() -> Coordinator { Coordinator(store: store, onFirstLoad: onFirstLoad) }''','''    var onFirstLoad: () -> Void = {}
    var onWebReady: () -> Void = {}

    func makeCoordinator() -> Coordinator { Coordinator(store: store, onFirstLoad: onFirstLoad, onWebReady: onWebReady) }''',1)
    s=s.replace('''        let onFirstLoad: () -> Void
        weak var webView: WKWebView?''','''        let onFirstLoad: () -> Void
        let onWebReady: () -> Void
        weak var webView: WKWebView?''',1)
    s=s.replace('''        init(store: StoreManager, onFirstLoad: @escaping () -> Void) {
            self.store = store
            self.onFirstLoad = onFirstLoad
        }''','''        init(store: StoreManager, onFirstLoad: @escaping () -> Void, onWebReady: @escaping () -> Void) {
            self.store = store
            self.onFirstLoad = onFirstLoad
            self.onWebReady = onWebReady
        }''',1)
    s=s.replace('''            case "coachName":''','''            case "webReady":
                // The web's first real screen (welcome or app) has painted: the splash may hand off.
                onWebReady()
            case "coachName":''',1)
    return s
rw('Playbook/ContentView.swift',cv)

# ---- Splash
def sp(s):
    s=s.replace('''    /// Called after the splash is fully gone; remove the overlay then.
    let onComplete: () -> Void''','''    /// Called once, the moment the hand-off (iris reveal) starts.
    var onHandoff: () -> Void = {}
    /// Called after the splash is fully gone; remove the overlay then.
    let onComplete: () -> Void''',1)
    s=s.replace('''    @State private var finished = false
    @State private var cache''','''    @State private var finished = false
    @State private var handoffFired = false
    @State private var cache''',1)
    s=s.replace('''    private func scheduleFinish() {
        guard readyAt != nil else { return }
        let end = handoffTime + SplashTiming.fade(reduceMotion) + 0.05
        after(max(0, end - Date().timeIntervalSince(start))) { finish() }
    }''','''    private func scheduleFinish() {
        guard readyAt != nil else { return }
        let end = handoffTime + SplashTiming.fade(reduceMotion) + 0.05
        after(max(0, end - Date().timeIntervalSince(start))) { finish() }
        after(max(0, handoffTime - Date().timeIntervalSince(start))) { fireHandoff() }
    }

    private func fireHandoff() {
        guard !handoffFired else { return }
        handoffFired = true
        onHandoff()
    }''',1)
    s=s.replace('''    private func finish() {
        guard !finished else { return }
        finished = true''','''    private func finish() {
        guard !finished else { return }
        fireHandoff()
        finished = true''',1)
    # timing
    s=s.replace('''    static func fade(_ reduced: Bool) -> Double { reduced ? 0.20 : 0.30 }''','''    /// Hand-off length: iris reveal 0.34 s (Twitter 0.23 s zoom-through, Google 0.24-0.40 s ease-in-out);
    /// Reduce Motion: 0.20 s crossfade.
    static func fade(_ reduced: Bool) -> Double { reduced ? 0.20 : 0.34 }
    /// Wordmark leaves in 0.10 s as the hole opens (Cal AI: logo gone in 0.067 s while content comes in).
    static let wordOut: Double = 0.10''',1)
    # draw()
    a=s.index('    static func draw(_ ctx: inout GraphicsContext')
    b=s.index('    private static func drawContent')
    new_draw='''    static func draw(_ ctx: inout GraphicsContext, size: CGSize, geo: SplashGeometry, t: Double,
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

'''
    s=s[:a]+new_draw+s[b:]
    s=s.replace('''                                    t: Double, reduceMotion: Bool) {
        let rect = CGRect(origin: .zero, size: size)''','''                                    t: Double, reduceMotion: Bool, wordAlpha: Double) {
        let rect = CGRect(origin: .zero, size: size)''',1)
    # flat launch-green background (old turf gradient matched a landing page that no longer exists)
    a=s.index('        // Background: launch colour -> the web landing')
    b=s.index('        if reduceMotion {\n            var w = ctx')
    s=s[:a]+'''        // Background: flat launch green all the way. (Until build 18 this eased into a dark turf
        // gradient with yard lines that matched the old web landing; the round 4 welcome is chalk, so
        // that made the hand-off jump. Now the splash is exactly the launch screen until the iris opens.)
        ctx.fill(Path(rect), with: .color(launchGreen))
        ctx.opacity = wordAlpha

'''+s[b:]
    # geometry: wordmark centre
    s=s.replace('''struct SplashGeometry {''','''extension SplashGeometry {
    /// Centre of the finished wordmark (the iris opens from here).
    var wordmarkCenter: CGPoint {
        var r = CGRect.null
        for l in letters { r = r.union(SplashRenderer.exactPath(l).boundingRect) }
        return r.isNull ? center : CGPoint(x: r.midX, y: r.midY)
    }
}

struct SplashGeometry {''',1)
    return s
rw('Playbook/PlaySaveLaunchSplash.swift',sp)

# ---- build 19
rw('Playbook.xcodeproj/project.pbxproj', lambda s: s.replace('CURRENT_PROJECT_VERSION = 18;','CURRENT_PROJECT_VERSION = 19;'))
print('ok')
