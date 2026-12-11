// Build 18 simulator QA (temporary; not shipped). Screenshots go to ~/pla18/out on the Mac.
import XCTest

final class PlaySaveB18QA: XCTestCase {
    let out = "/Users/jolietaylor/pla18/out"
    let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
    let app = XCUIApplication()

    override func setUp() { continueAfterFailure = true }

    func shot(_ name: String) {
        try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: "\(out)/\(name).png"))
    }
    func note(_ s: String) {
        let line = "\(Date().timeIntervalSince1970) \(name) \(s)\n"
        let url = URL(fileURLWithPath: "\(out)/notes.txt")
        if let h = try? FileHandle(forWritingTo: url) { h.seekToEndOfFile(); h.write(line.data(using: .utf8)!); h.closeFile() }
        else { try? line.write(to: url, atomically: true, encoding: .utf8) }
    }
    func dump(_ n: String, _ a: XCUIApplication) {
        try? a.debugDescription.write(toFile: "\(out)/\(n).txt", atomically: true, encoding: .utf8)
    }
    func el(_ a: XCUIApplication, _ label: String) -> XCUIElement {
        a.descendants(matching: .any).matching(NSPredicate(format: "label == %@", label)).firstMatch
    }
    func has(_ a: XCUIApplication, contains s: String) -> Bool {
        a.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", s, s)).firstMatch.exists
    }
    @discardableResult func tapIf(_ e: XCUIElement, _ t: TimeInterval = 5) -> Bool {
        guard e.waitForExistence(timeout: t) else { return false }
        if e.isHittable { e.tap() } else { e.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap() }
        return true
    }
    func lastHittable(_ a: XCUIApplication, _ label: String) -> XCUIElement? {
        a.descendants(matching: .any).matching(NSPredicate(format: "label == %@", label)).allElementsBoundByIndex.last { $0.exists && $0.isHittable }
    }

    // ── 1) Fresh install → onboarding r4 → sign up → paywall → home → Profile ──
    func test01_Onboarding() throws {
        app.launch()
        XCTAssertTrue(el(app, "Get Started").waitForExistence(timeout: 30), "no welcome")
        for i in 0..<5 { shot("01-welcome-\(i)"); usleep(1_800_000) }
        dump("01-welcome", app)
        tapIf(el(app, "Get Started")); sleep(2)
        let nameField = app.webViews.textFields.firstMatch
        XCTAssertTrue(nameField.waitForExistence(timeout: 8), "no name field")
        nameField.tap(); nameField.typeText("dan"); sleep(1)
        shot("02-name"); dump("02-name", app)
        tapIf(lastHittable(app, "Continue") ?? el(app, "Continue")); sleep(2)
        let opts = ["Head coach", "High school", "Offense", "X", "Screenshots", "Build my playbook"]
        var tapped = Set<String>()
        var sawCoach = false
        for i in 0..<24 {
            if has(app, contains: "Save 81%") { break }
            if has(app, contains: "Coach Dan") { sawCoach = true }
            if el(app, "Continue with email").exists {
                shot("03-step\(i)-signin"); dump("03-signin", app)
                tapIf(el(app, "Continue with email")); sleep(2)
                let email = app.webViews.textFields.firstMatch
                XCTAssertTrue(email.waitForExistence(timeout: 6), "no email field")
                email.tap(); email.typeText(ProcessInfo.processInfo.environment["QA_EMAIL"] ?? (try? String(contentsOfFile: "\(out)/email.txt", encoding: .utf8))?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "")
                let pw = app.webViews.secureTextFields.firstMatch
                XCTAssertTrue(pw.waitForExistence(timeout: 4), "no password field")
                pw.tap(); pw.typeText("PlaySaveQA-1211!")
                shot("03-signup-form")
                tapIf(lastHittable(app, "Continue") ?? el(app, "Continue")); sleep(6)
                continue
            }
            shot(String(format: "03-step%02d", i))
            if i < 14 { dump(String(format: "03-step%02d", i), app) }
            for o in opts where !tapped.contains(o) {
                let e = el(app, o)
                if e.exists && e.isHittable { e.tap(); tapped.insert(o); usleep(400_000); break }
            }
            let next = ["Continue", "Label your first play", "Save to playbook"].compactMap { lastHittable(app, $0) }.first
            if let next { next.tap() }
            sleep(3)
        }
        note("sawCoachDanDuringOnboarding=\(sawCoach)")
        XCTAssertTrue(has(app, contains: "Save 81%"), "paywall not reached")
        sleep(2); shot("04-paywall"); dump("04-paywall", app)
        XCTAssertTrue(has(app, contains: "$49.99"), "no $49.99")
        XCTAssertTrue(has(app, contains: "$4.99"), "no $4.99")
        XCTAssertFalse(has(app, contains: "$0.96"), "per-week equivalent shown")
        XCTAssertFalse(has(app, contains: "trial"), "trial mentioned")
        tapIf(el(app, "Close")); sleep(6)
        shot("05-home"); dump("05-home", app)
        tapIf(el(app, "Profile"), 10); sleep(3)
        shot("06-profile"); dump("06-profile", app)
        XCTAssertTrue(has(app, contains: "Coach Dan"), "Profile lacks Coach Dan")
        tapIf(el(app, "Feed"), 3); sleep(2)
    }

    // ── 3) Feed autoplay + loop + 2x hold (runner records video) ──
    func test02_Feed() throws {
        app.launch(); sleep(14)
        if !el(app, "Save to Playbook").exists { tapIf(el(app, "Feed"), 3); sleep(4) }
        for i in 0..<4 { shot("07-feed-\(i)"); sleep(2) }
        dump("07-feed", app)
        XCTAssertFalse(has(app, contains: "Tap to play"), "Tap to play shown")
        let c = app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.42))
        note("hold-start")
        c.press(forDuration: 4.0)
        note("hold-end")
        sleep(1); shot("07-feed-after-hold")
    }
    func test02b_FeedHoldShot() throws {
        app.launch(); sleep(14)
        // screenshot mid-hold from a second thread isn't possible in XCUITest; capture the 2x badge via a long hold + the video.
        let c = app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.42))
        c.press(forDuration: 1.2, thenDragTo: app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.43)), withVelocity: .slow, thenHoldForDuration: 2.5)
    }

    // ── 4) Share extension from Safari ──
    func openSafari() { safari.activate(); sleep(4) }
    func tapShare() -> Bool {
        if tapIf(safari.buttons["MoreMenuButton"].firstMatch, 4) { usleep(800_000); return tapIf(safari.buttons["ShareButton"].firstMatch, 3) }
        return tapIf(safari.buttons["ShareButton"].firstMatch, 3)
    }
    func shareToPlaySave(_ tag: String) -> Bool {
        openSafari()
        guard tapShare() else { dump("\(tag)-noshare", safari); return false }
        sleep(2)
        var ps = safari.descendants(matching: .any).matching(NSPredicate(format: "label == 'PlaySave'")).firstMatch
        if !ps.waitForExistence(timeout: 3) {
            for _ in 0..<4 { safari.swipeLeft(); usleep(500_000) }
            _ = tapIf(safari.cells["More"].firstMatch, 2); sleep(1)
            ps = safari.descendants(matching: .any).matching(NSPredicate(format: "label == 'PlaySave'")).firstMatch
        }
        guard tapIf(ps, 3) else { dump("\(tag)-noPS", safari); return false }
        sleep(4); return true
    }
    func test03_ExtSaveWithTag() throws {
        XCTAssertTrue(shareToPlaySave("ext-normal"))
        shot("10-ext-compose"); dump("10-ext-compose", safari)
        let tag = safari.textFields["share.tag"].firstMatch
        if tapIf(tag, 3) { tag.typeText("Red Zone"); sleep(1); shot("11-ext-tag") }
        XCTAssertTrue(tapIf(safari.buttons["share.save"].firstMatch, 3), "no Save")
        usleep(400_000); shot("12-ext-saved"); dump("12-ext-saved", safari)
        sleep(3)
    }
    func test04_ExtDuplicate() throws {
        XCTAssertTrue(shareToPlaySave("ext-dup"))
        shot("13-ext-duplicate"); dump("13-ext-duplicate", safari)
        _ = tapIf(safari.buttons["share.cancel"].firstMatch, 2); sleep(1)
    }
    func test05_ExtState() throws {
        let n = (try? String(contentsOfFile: "\(out)/state.txt", encoding: .utf8))?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "state"
        XCTAssertTrue(shareToPlaySave("ext-\(n)"))
        shot("ext-\(n)"); dump("ext-\(n)", safari)
        _ = tapIf(safari.buttons["share.save"].firstMatch, 2); usleep(600_000); shot("ext-\(n)-after"); dump("ext-\(n)-after", safari)
        sleep(3)
        _ = tapIf(safari.buttons["share.cancel"].firstMatch, 1)
    }

    // ── 5) First-share prompt on next open → Take me there → confirm → checklist ──
    func test06_Prompt() throws {
        app.launch()
        let take = app.buttons["shareSetup.takeMeThere"]
        XCTAssertTrue(take.waitForExistence(timeout: 25), "prompt did not appear")
        sleep(1); shot("20-prompt-a"); usleep(3_000_000); shot("20-prompt-b"); usleep(3_000_000); shot("20-prompt-c")
        dump("20-prompt", app)
        note("promptHasCoachDan=\(has(app, contains: "Coach Dan"))")
        take.tap(); sleep(4); shot("21-take-me-there")
        let sb = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        dump("21-take-me-there", app); dump("21-take-me-there-sb", sb)
        if !tapIf(app.buttons["Close"].firstMatch, 2) { app.swipeDown(velocity: .fast) }
        sleep(2); shot("22-confirm")
        XCTAssertTrue(tapIf(app.buttons["shareSetup.yesPinned"], 6), "no confirm step")
        usleep(300_000); shot("23-done"); sleep(3)
        _ = tapIf(app.buttons["Done"].firstMatch, 2) || tapIf(app.buttons["Close"].firstMatch, 2)
        sleep(2)
        tapIf(el(app, "Profile"), 8); sleep(3)
        let gs = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Pin to your share bar'")).firstMatch
        if gs.exists && !gs.isHittable { app.swipeUp(); sleep(1) }
        shot("24-checklist"); dump("24-checklist", app)
    }

    // ── 6) Saves count to the free limit (5 combined), then the paywall ──
    func test07_FreeLimit() throws {
        app.launch(); sleep(14)
        tapIf(el(app, "Feed"), 4); sleep(3)
        var saves = 0
        for i in 0..<8 {
            if has(app, contains: "free limit") { break }
            let btn = el(app, "Save to Playbook")
            if !btn.waitForExistence(timeout: 6) { app.swipeUp(); sleep(3); continue }
            btn.tap(); sleep(2)
            if has(app, contains: "free limit") { shot(String(format: "30-limit-at-%02d", i)); break }
            let row = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Save to ' AND label != 'Save to Playbook'")).firstMatch
            if tapIf(row, 5) { saves += 1; sleep(3) }
            shot(String(format: "30-save-%02d", i))
            if has(app, contains: "free limit") { break }
            app.swipeUp(); sleep(3)
        }
        note("feedSavesBeforeLimit=\(saves)")
        XCTAssertTrue(has(app, contains: "free limit"), "limit paywall never appeared")
        sleep(1); shot("31-limit-paywall"); dump("31-limit-paywall", app)
        XCTAssertTrue(has(app, contains: "$49.99") && has(app, contains: "Save 81%"), "limit paywall pricing")
        XCTAssertFalse(has(app, contains: "$0.96"), "per-week equivalent")
    }

    // ── Sign out (for the signed-out extension case) ──
    func test08_SignOut() throws {
        app.launch(); sleep(14)
        tapIf(el(app, "Close"), 2); sleep(1)
        tapIf(el(app, "Profile"), 8); sleep(3)
        for _ in 0..<4 { if el(app, "Sign Out").isHittable || el(app, "Sign out").isHittable { break }; app.swipeUp(); sleep(1) }
        XCTAssertTrue(tapIf(el(app, "Sign Out").exists ? el(app, "Sign Out") : el(app, "Sign out"), 4), "no Sign Out")
        sleep(2); dump("40-signout", app)
        let confirm = app.descendants(matching: .any).matching(NSPredicate(format: "label ==[c] 'Sign Out' OR label ==[c] 'Sign out'")).allElementsBoundByIndex.last { $0.isHittable }
        confirm?.tap(); sleep(5); shot("40-signed-out")
    }

    // ── Unsupported: plain text (DEBUG hook opens a share sheet with text) ──
    func test09_Unsupported() throws {
        app.launchEnvironment = ["PB_QA_SHARE_TEXT": "Great blitz pickup by the right guard"]
        app.launch()
        sleep(9); shot("50-unsup-sheet"); dump("50-unsup-sheet", app)
        let cands = app.descendants(matching: .any).matching(NSPredicate(format: "label == 'PlaySave'")).allElementsBoundByIndex.filter { $0.frame.minY > 500 && $0.frame.height > 40 }
        XCTAssertFalse(cands.isEmpty, "PlaySave not offered for text")
        cands.first?.tap(); sleep(5); shot("51-ext-unsupported"); dump("51-ext-unsupported", app)
    }
}
