// Build 19 simulator QA (temporary; not shipped). Screenshots to ~/pla19/out.
import XCTest

final class PlaySaveB19QA: XCTestCase {
    let out = "/Users/jolietaylor/pla19/out"
    let app = XCUIApplication()
    override func setUp() { continueAfterFailure = true; app.launchEnvironment["PB_WEB_URL"] = "http://127.0.0.1:8100/" }

    func shot(_ n: String) { try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: "\(out)/\(n).png")) }
    func note(_ s: String) {
        let line = "\(Date().timeIntervalSince1970) \(name) \(s)\n"
        let url = URL(fileURLWithPath: "\(out)/notes19.txt")
        if let h = try? FileHandle(forWritingTo: url) { h.seekToEndOfFile(); h.write(line.data(using: .utf8)!); h.closeFile() }
        else { try? line.write(to: url, atomically: true, encoding: .utf8) }
    }
    func el(_ label: String) -> XCUIElement { app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", label)).firstMatch }
    func has(_ s: String) -> Bool { app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", s, s)).firstMatch.exists }
    func last(_ label: String) -> XCUIElement? { app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", label)).allElementsBoundByIndex.last { $0.exists && $0.isHittable } }
    @discardableResult func tapIf(_ e: XCUIElement?, _ t: TimeInterval = 5) -> Bool {
        guard let e, e.waitForExistence(timeout: t) else { return false }
        if e.isHittable { e.tap() } else { e.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap() }
        return true
    }
    var email: String { (try? String(contentsOfFile: "\(out)/email.txt", encoding: .utf8))?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "" }
    let pass = "PlaySaveQA-1211!"

    func welcomeUp() -> Bool { el("Get Started").waitForExistence(timeout: 30) && has("Already have an account") }

    // Fresh install → onboarding → sign up with the throwaway user → paywall → close → feed.
    func test1_SignUp() throws {
        app.launch()
        XCTAssertTrue(welcomeUp(), "no welcome")
        shot("f1-welcome")
        tapIf(el("Get Started")); sleep(2)
        let nf = app.webViews.textFields.firstMatch
        XCTAssertTrue(nf.waitForExistence(timeout: 8)); nf.tap(); nf.typeText("dan"); sleep(1)
        tapIf(last("Continue")); sleep(2)
        let opts = ["Head coach", "High school", "Offense", "X", "Screen recordings", "Organize my playbook"]
        var tapped = Set<String>()
        for i in 0..<24 {
            if has("Save 81%") { break }
            if el("Continue with email").exists {
                tapIf(el("Continue with email")); sleep(2)
                let em = app.webViews.textFields.firstMatch
                XCTAssertTrue(em.waitForExistence(timeout: 6)); em.tap(); em.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 60)); em.typeText(email)
                let pw = app.webViews.secureTextFields.firstMatch
                XCTAssertTrue(pw.waitForExistence(timeout: 4)); pw.tap(); pw.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 40)); pw.typeText(pass)
                tapIf(last("Continue")); sleep(10); shot("f1d-after-email"); continue
            }
            if has("File this play") {
                // The real save sheet: tap a category with subcategories, then a subcategory.
                let open = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Open'")).allElementsBoundByIndex.first { $0.isHittable }
                shot("f1b-save-sheet"); open?.tap(); sleep(2); shot("f1c-save-sheet-sub")
                let subs = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Save to '")).allElementsBoundByIndex.filter { $0.isHittable }
                (subs.count > 1 ? subs[1] : subs.first)?.tap(); sleep(4); continue
            }
            for o in opts where !tapped.contains(o) { let e = o == "X" ? el(o) : app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", o)).firstMatch; if e.exists && e.isHittable { e.tap(); tapped.insert(o); usleep(400_000); break } }
            if let n = ["Continue", "Label your first play", "Choose a folder", "Start my playbook"].compactMap({ last($0) }).first { n.tap() }
            sleep(3); _ = i
        }
        XCTAssertTrue(has("Save 81%"), "paywall not reached")
        shot("f2-paywall")
        tapIf(el("Close")); sleep(6)
        shot("f3-home")
        tapIf(el("Profile"), 10); sleep(3)
        XCTAssertTrue(has("Coach Dan"), "no Coach Dan on Profile")
    }

    func openProfile() { tapIf(el("Profile"), 12); sleep(3) }
    func scrollTo(_ label: String) {
        for _ in 0..<6 { if let e = last(label), e.isHittable { return }; app.swipeUp(); sleep(1) }
    }

    // Log out → onboarding welcome (never "Welcome back"), and again after relaunch.
    func test2_Logout() throws {
        app.launch(); sleep(10)
        tapIf(el("Close"), 2); sleep(1)
        openProfile(); scrollTo("Sign Out")
        shot("g1-profile-bottom")
        XCTAssertTrue(tapIf(last("Sign Out"), 4), "no Sign Out"); sleep(2)
        shot("g2-signout-confirm")
        let confirm = app.descendants(matching: .any).matching(NSPredicate(format: "label ==[c] 'Sign Out'")).allElementsBoundByIndex.last { $0.isHittable }
        confirm?.tap(); sleep(5)
        shot("g3-after-logout")
        XCTAssertTrue(welcomeUp(), "logout did not land on the onboarding welcome")
        XCTAssertFalse(has("Welcome back"), "Welcome back shown after logout")
        note("logout→welcome OK")
        app.terminate(); sleep(1); app.launch(); sleep(8)
        shot("g4-relaunch-after-logout")
        XCTAssertTrue(welcomeUp(), "relaunch after logout not on welcome")
        XCTAssertFalse(has("Welcome back"), "Welcome back after relaunch")
        note("relaunch→welcome OK")
    }

    // Sign back in from the welcome link.
    func test3_SignInFromWelcome() throws {
        app.launch()
        XCTAssertTrue(welcomeUp(), "no welcome")
        tapIf(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Already have an account'")).firstMatch); sleep(2)
        shot("h1-signin-sheet")
        if !tapIf(el("Sign in with email"), 3) { tapIf(el("Continue with email")) }; sleep(1)
        let em = app.webViews.textFields.firstMatch
        XCTAssertTrue(em.waitForExistence(timeout: 8)); em.tap(); em.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 60)); em.typeText(email)
        let pw = app.webViews.secureTextFields.firstMatch
        XCTAssertTrue(pw.waitForExistence(timeout: 4)); pw.tap(); pw.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 40)); pw.typeText(pass)
        shot("h2-signin-form")
        tapIf(last("Continue")); sleep(8)
        tapIf(el("Close"), 2)
        shot("h3-signed-in")
        XCTAssertTrue(el("Profile").waitForExistence(timeout: 15), "not in the app after sign-in")
    }

    // Delete the account → onboarding welcome.
    func test4_DeleteAccount() throws {
        app.launch(); sleep(10)
        tapIf(el("Close"), 2); sleep(1)
        openProfile(); scrollTo("Delete Account")
        XCTAssertTrue(tapIf(last("Delete Account"), 4), "no Delete Account"); sleep(2)
        shot("i1-delete-confirm1")
        app.swipeUp(); sleep(1)
        let yes = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Yes, Delete My Account'")).firstMatch
        XCTAssertTrue(tapIf(yes, 4), "no Yes, Delete My Account"); sleep(2); app.swipeUp(); sleep(1)
        let tf = app.webViews.textFields.matching(NSPredicate(format: "placeholderValue == 'Type DELETE' OR label == 'Type DELETE'")).firstMatch
        XCTAssertTrue(tf.waitForExistence(timeout: 6)); tf.tap(); tf.typeText("DELETE"); sleep(1)
        shot("i2-delete-typed")
        let del = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Permanently Delete Account'")).firstMatch
        XCTAssertTrue(tapIf(del, 4), "no final delete"); sleep(8)
        shot("i3-after-delete")
        XCTAssertTrue(welcomeUp(), "delete did not land on the onboarding welcome")
        XCTAssertFalse(has("Welcome back"), "Welcome back after delete")
        note("delete→welcome OK")
        app.terminate(); sleep(1); app.launch(); sleep(8)
        shot("i4-relaunch-after-delete")
        XCTAssertTrue(welcomeUp(), "relaunch after delete not on welcome")
    }
}
