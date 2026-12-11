# Build 19 native patch, part 2: reliable haptics (retained + prepared generators, main thread, more strengths,
# celebrate pattern, touch-down prepare) and the "page never shifts when a field is focused" lock.
import os,re
root=os.path.expanduser('~/Desktop/Playbook/Playbook')
def edit(f,fn):
    p=os.path.join(root,f); s=open(p).read(); n=fn(s); assert n!=s, f; open(p,'w').write(n)

HAPT='''enum PlaySaveHaptics {
    // Retained generators, prepared ahead of the tap (a throw-away generator created at tap time is the classic
    // "no haptic" bug: the Taptic Engine is not spun up yet and the tick is dropped).
    private static let selection = UISelectionFeedbackGenerator()
    private static let soft = UIImpactFeedbackGenerator(style: .soft)
    private static let light = UIImpactFeedbackGenerator(style: .light)
    private static let medium = UIImpactFeedbackGenerator(style: .medium)
    private static let rigid = UIImpactFeedbackGenerator(style: .rigid)
    private static let heavy = UIImpactFeedbackGenerator(style: .heavy)
    private static let notify = UINotificationFeedbackGenerator()
    private static let log = Logger(subsystem: "com.wymas.Playbook", category: "haptic")
    /// Count of haptics actually fired (diagnostics / simulator QA read it from the unified log).
    private(set) static var fired = 0

    static func prepareAll() {
        selection.prepare(); light.prepare(); medium.prepare(); rigid.prepare(); notify.prepare()
    }

    static func play(_ style: String) {
        // UIKit feedback generators must be driven from the main thread.
        if !Thread.isMainThread { DispatchQueue.main.async { play(style) }; return }
        if style == "prepare" { prepareAll(); return }
        fired += 1
        log.notice("haptic \\(style, privacy: .public) #\\(fired)")
        switch style {
        case "success":   notify.notificationOccurred(.success); notify.prepare()
        case "warning":   notify.notificationOccurred(.warning); notify.prepare()
        case "error":     notify.notificationOccurred(.error); notify.prepare()
        case "soft":      soft.impactOccurred(); soft.prepare()
        case "light":     light.impactOccurred(); light.prepare()
        case "medium":    medium.impactOccurred(); medium.prepare()
        case "rigid":     rigid.impactOccurred(); rigid.prepare()
        case "heavy":     heavy.impactOccurred(); heavy.prepare()
        case "celebrate": celebrate()
        default:          selection.selectionChanged(); selection.prepare()
        }
    }

    /// "Thank you, Coach": a hit as the confetti leaves, a fading run of taps while it falls, then the success tick.
    private static func celebrate() {
        rigid.impactOccurred(intensity: 1.0)
        let steps: [(Double, () -> Void)] = [
            (0.09, { medium.impactOccurred(intensity: 0.85) }),
            (0.18, { light.impactOccurred(intensity: 0.75) }),
            (0.28, { light.impactOccurred(intensity: 0.55) }),
            (0.38, { soft.impactOccurred(intensity: 0.5) }),
            (0.50, { notify.notificationOccurred(.success) }),
        ]
        for (t, f) in steps { DispatchQueue.main.asyncAfter(deadline: .now() + t, execute: f) }
    }
}
'''
def f1(s):
    a=s.index('enum PlaySaveHaptics {'); b=s.index('/// Injected at document start')
    s=s[:a]+HAPT+'\n'+s[b:]
    s=s.replace('"shareSetup", "splashHandoff"]','"shareSetup", "splashHandoff", "haptics2", "pageLock"]')
    if 'import os' not in s: s=s.replace('import SwiftUI','import SwiftUI\nimport os',1) if 'import SwiftUI' in s else 'import os\n'+s
    return s
edit('PlaySaveNativeFeel.swift',f1)

def f2(s):
    # keyboard + page lock
    old=s[s.index('        // MARK: keyboard — never leave the page shifted up after the keyboard closes'):s.index('        private func signalFirstLoad()')]
    new='''        // MARK: keyboard — never leave the page shifted up after the keyboard closes, and never shift it while a
        // field that stays visible above the keyboard is focused (the web posts inputFocus with the field's bottom edge).
        private var keyboardObserver: NSObjectProtocol?
        private var keyboardShowObserver: NSObjectProtocol?
        private var offsetObserver: NSKeyValueObservation?
        private var keyboardHeight: CGFloat = 0
        private var lockPage = false
        func observeKeyboard() {
            guard keyboardObserver == nil else { return }
            keyboardObserver = NotificationCenter.default.addObserver(
                forName: UIResponder.keyboardWillHideNotification, object: nil, queue: .main) { [weak self] _ in
                Task { @MainActor in
                    guard let sv = self?.webView?.scrollView else { return }
                    self?.keyboardHeight = 0
                    if sv.contentOffset != .zero { sv.setContentOffset(.zero, animated: true) }
                }
            }
            keyboardShowObserver = NotificationCenter.default.addObserver(
                forName: UIResponder.keyboardWillChangeFrameNotification, object: nil, queue: .main) { [weak self] n in
                if let f = (n.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue)?.cgRectValue { self?.keyboardHeight = f.height }
            }
            offsetObserver = webView?.scrollView.observe(\\.contentOffset, options: [.new]) { [weak self] sv, _ in
                guard let self, self.lockPage, sv.contentOffset != .zero else { return }
                sv.setContentOffset(.zero, animated: false)
            }
        }
        /// bottom = focused field's bottom edge in CSS px (== points); nil = blurred.
        func setInputFocus(bottom: Double?) {
            guard let wv = webView, let bottom else { lockPage = false; return }
            let kb = keyboardHeight > 0 ? keyboardHeight : wv.bounds.height * 0.42
            lockPage = CGFloat(bottom) <= wv.bounds.height - kb - 12
            if lockPage, wv.scrollView.contentOffset != .zero { wv.scrollView.setContentOffset(.zero, animated: false) }
        }

'''
    s=s.replace(old,new)
    s=s.replace('''            case "haptic":
                PlaySaveHaptics.play(body["style"] as? String ?? "selection")''','''            case "haptic":
                PlaySaveHaptics.play(body["style"] as? String ?? "selection")
            case "inputFocus":
                setInputFocus(bottom: body["bottom"] as? Double)
            case "inputBlur":
                setInputFocus(bottom: nil)''')
    return s
edit('ContentView.swift',f2)
print("ok")
