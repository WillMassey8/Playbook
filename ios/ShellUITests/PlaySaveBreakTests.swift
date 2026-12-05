//
//  PlaySaveBreakTests.swift
//  PlaybookUITests (WebView shell, com.wymas.Playbook)
//
//  "Try to break it" UI tests for the shipping WebView shell. They drive the
//  web app inside the WKWebView through accessibility, so they need a Debug
//  build pointed at a dev server (production builds ignore PB_WEB_URL):
//
//    cd preview && npx vite --host 127.0.0.1 --port 5199
//    TEST_RUNNER_PB_WEB_URL=http://127.0.0.1:5199/ \
//    TEST_RUNNER_PB_QA_LOGIN='email:password'   # a throwaway Supabase user
//    xcodebuild test -scheme Playbook -destination 'platform=iOS Simulator,name=PlaySave QA' \
//      -parallel-testing-enabled NO -only-testing:PlaybookUITests/PlaySaveBreakTests
//
//  Drop this file into the Xcode project's PlaybookUITests folder (it uses a
//  synchronized group, so no project edits are needed).
//

import XCTest

final class PlaySaveBreakTests: XCTestCase {

    private var webURL: String { ProcessInfo.processInfo.environment["PB_WEB_URL"] ?? "http://127.0.0.1:5199/" }
    private var qaLogin: String? { ProcessInfo.processInfo.environment["PB_QA_LOGIN"] }

    override func setUpWithError() throws {
        continueAfterFailure = true
        XCUIDevice.shared.orientation = .portrait
    }

    // MARK: helpers

    @discardableResult
    private func launch(signedIn: Bool, extraQuery: String = "") -> XCUIApplication {
        let app = XCUIApplication()
        var url = webURL
        var query: [String] = []
        if signedIn, let qa = qaLogin { query.append("qaLogin=\(qa.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? qa)") }
        if !extraQuery.isEmpty { query.append(extraQuery) }
        if !query.isEmpty { url += (url.contains("?") ? "&" : "?") + query.joined(separator: "&") }
        app.launchEnvironment["PB_WEB_URL"] = url
        app.launch()
        return app
    }

    private func web(_ app: XCUIApplication) -> XCUIElement { app.webViews.firstMatch }

    private func button(_ app: XCUIApplication, _ label: String) -> XCUIElement {
        web(app).buttons[label].firstMatch
    }

    /// Onboarding options carry a subtitle in their label, so match by prefix.
    private func option(_ app: XCUIApplication, _ prefix: String) -> XCUIElement {
        web(app).buttons.matching(NSPredicate(format: "label BEGINSWITH %@", prefix)).firstMatch
    }

    private func text(_ app: XCUIApplication, containing s: String) -> XCUIElement {
        web(app).descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", s)).firstMatch
    }

    private func tapIfExists(_ el: XCUIElement, timeout: TimeInterval = 8, file: StaticString = #filePath, line: UInt = #line) -> Bool {
        guard el.waitForExistence(timeout: timeout) else {
            XCTFail("Missing element: \(el)", file: file, line: line)
            return false
        }
        if el.isHittable { el.tap() } else { el.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap() }
        return true
    }

    private func shot(_ name: String, _ app: XCUIApplication) {
        let a = XCTAttachment(screenshot: app.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }

    private func assertAlive(_ app: XCUIApplication, _ context: String, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertEqual(app.state, .runningForeground, "App not in foreground after \(context) (crash?)", file: file, line: line)
    }

    private func signedInHome(_ app: XCUIApplication) {
        XCTAssertTrue(button(app, "Playbook").waitForExistence(timeout: 30), "Signed-in tab bar never appeared")
    }

    // MARK: 1 — onboarding, signed out (fresh install)

    func test01_OnboardingToPaywallAndBack() throws {
        let app = launch(signedIn: false)
        XCTAssertTrue(web(app).waitForExistence(timeout: 30))
        // A previous run may have left a session — sign out first if so.
        if button(app, "Profile").waitForExistence(timeout: 6) {
            button(app, "Profile").tap()
            let signOut = web(app).buttons["Sign Out"].firstMatch
            if signOut.waitForExistence(timeout: 5) { signOut.tap() }
            let confirm = web(app).buttons.matching(NSPredicate(format: "label BEGINSWITH 'Sign Out' OR label == 'Yes, sign out'")).element(boundBy: 1)
            if confirm.waitForExistence(timeout: 3) { confirm.tap() }
        }
        XCTAssertTrue(tapIfExists(button(app, "Get Started"), timeout: 20))
        shot("onboarding-first", app)
        XCTAssertTrue(text(app, containing: "1/7").waitForExistence(timeout: 8), "Step counter should read 1/7 on the first screen")
        for answer in ["I'm a coach", "High school", "No — just me", "I know I saved it", "A few — under 5"] {
            XCTAssertTrue(tapIfExists(option(app, answer)))
            XCTAssertTrue(tapIfExists(button(app, "Continue")))
        }
        XCTAssertTrue(tapIfExists(button(app, "See your plan"), timeout: 20))
        XCTAssertTrue(button(app, "Get Unlimited").waitForExistence(timeout: 8))
        shot("paywall", app)
        // Abuse: rotate on the paywall, then back out step by step rapidly.
        XCUIDevice.shared.orientation = .landscapeLeft
        sleep(1); shot("paywall-landscape", app); assertAlive(app, "rotate paywall")
        XCUIDevice.shared.orientation = .portrait
        for _ in 0..<8 { if button(app, "Back").exists { button(app, "Back").tap() } }
        XCTAssertTrue(button(app, "Get Started").waitForExistence(timeout: 8), "Rapid Back should land on the landing screen")
        assertAlive(app, "rapid back")
        // Kill mid-onboarding and relaunch: must come back cleanly.
        XCTAssertTrue(tapIfExists(button(app, "Get Started")))
        app.terminate()
        let again = launch(signedIn: false)
        XCTAssertTrue(button(again, "Get Started").waitForExistence(timeout: 30), "Relaunch after kill should show landing")
    }

    // MARK: 2 — email sign-in with a wrong password

    func test02_WrongPasswordMessage() throws {
        let app = launch(signedIn: false)
        XCTAssertTrue(web(app).waitForExistence(timeout: 30))
        guard button(app, "Get Started").waitForExistence(timeout: 20) else { throw XCTSkip("Already signed in") }
        let signIn = web(app).staticTexts["Sign In"].firstMatch
        XCTAssertTrue(tapIfExists(signIn))
        XCTAssertTrue(tapIfExists(button(app, "Sign in with email")))
        let email = web(app).textFields.firstMatch
        XCTAssertTrue(tapIfExists(email))
        email.typeText(qaLogin?.components(separatedBy: ":").first ?? "nobody@example.com")
        let pass = web(app).secureTextFields.firstMatch
        XCTAssertTrue(tapIfExists(pass))
        pass.typeText("definitely-wrong-1")
        let cont = button(app, "Continue")
        XCTAssertTrue(tapIfExists(cont))
        cont.tap() // double tap while in flight
        let msg = web(app).staticTexts["That email and password don't match. Try again."]
        XCTAssertTrue(msg.waitForExistence(timeout: 15), "Wrong password should say the password doesn't match")
        XCTAssertFalse(web(app).staticTexts.matching(NSPredicate(format: "label CONTAINS 'Account created'")).firstMatch.exists)
        shot("wrong-password", app)
    }

    // MARK: 3 — signed-in crawl: tabs, every hittable button, rotation

    func test03_CrawlEveryTab() throws {
        guard qaLogin != nil else { throw XCTSkip("PB_QA_LOGIN not set") }
        let app = launch(signedIn: true)
        signedInHome(app)
        for tab in ["Feed", "Playbook", "Profile"] {
            XCTAssertTrue(tapIfExists(button(app, tab)))
            sleep(3)
            shot("tab-\(tab)", app)
            let buttons = web(app).buttons.allElementsBoundByIndex.filter { $0.isHittable }
            let labels = buttons.map { $0.label }
            print("CRAWL \(tab): \(labels)")
            for label in labels where !label.isEmpty && !["Sign Out", "Delete Account", "Upgrade", "Restore Purchases", "Restore purchases", "Feed", "Playbook", "Profile"].contains(label) {
                let el = web(app).buttons[label].firstMatch
                guard el.exists, el.isHittable else { continue }
                el.tap()
                sleep(1)
                assertAlive(app, "tapping \(tab) › \(label)")
                // Recover: back to the app (Safari opens for external links) and the tab.
                if app.state != .runningForeground { app.activate() }
                for close in ["Close", "Cancel", "Not now", "Back"] where web(app).buttons[close].firstMatch.exists && web(app).buttons[close].firstMatch.isHittable {
                    web(app).buttons[close].firstMatch.tap(); sleep(1)
                }
                if button(app, tab).exists { button(app, tab).tap() }
            }
            XCUIDevice.shared.orientation = .landscapeRight
            sleep(1); shot("tab-\(tab)-landscape", app); assertAlive(app, "rotate \(tab)")
            XCUIDevice.shared.orientation = .portrait
            sleep(1)
        }
        // Rapid tab switching.
        for i in 0..<30 { button(app, ["Feed", "Playbook", "Profile"][i % 3]).tap() }
        assertAlive(app, "rapid tab switching")
    }

    // MARK: 4 — share sheet: Copy Link really copies

    func test04_CopyLinkWritesClipboard() throws {
        guard qaLogin != nil else { throw XCTSkip("PB_QA_LOGIN not set") }
        let app = launch(signedIn: true)
        signedInHome(app)
        XCTAssertTrue(tapIfExists(button(app, "Feed")))
        XCTAssertTrue(tapIfExists(button(app, "Share")))
        XCTAssertTrue(tapIfExists(button(app, "Copy Link")))
        // "Copied!" only shows once navigator.clipboard.writeText resolved.
        // (Reading UIPasteboard from the runner triggers a paste prompt, so we don't.)
        XCTAssertTrue(button(app, "Copied!").waitForExistence(timeout: 3), "Copy Link should confirm a real clipboard write")
        sleep(2)
        // Share targets should open the iOS share sheet (or copy as fallback).
        XCTAssertTrue(tapIfExists(button(app, "Share")))
        XCTAssertTrue(tapIfExists(button(app, "Share via Messages")))
        sleep(2)
        shot("share-via", app)
        let sheet = app.otherElements["ActivityListView"].firstMatch
        if sheet.waitForExistence(timeout: 4) {
            let close = app.buttons["Close"].firstMatch
            if close.exists { close.tap() } else { app.swipeDown() }
        }
        assertAlive(app, "share via")
    }

    // MARK: 5 — import a link: junk input, very long input, unsupported host

    func test05_ImportLinkAbuse() throws {
        guard qaLogin != nil else { throw XCTSkip("PB_QA_LOGIN not set") }
        let app = launch(signedIn: true)
        signedInHome(app)
        XCTAssertTrue(tapIfExists(button(app, "Profile")))
        XCTAssertTrue(tapIfExists(button(app, "Sharing & Import")))
        let field = web(app).textFields.firstMatch
        XCTAssertTrue(tapIfExists(field))
        field.typeText(String(repeating: "x", count: 600))
        XCTAssertFalse(button(app, "Continue").isEnabled, "Junk text must not enable Continue")
        // clear
        field.tap()
        field.press(forDuration: 1.2)
        if app.menuItems["Select All"].waitForExistence(timeout: 2) { app.menuItems["Select All"].tap(); field.typeText(XCUIKeyboardKey.delete.rawValue) }
        field.typeText("https://www.google.com/search?q=football")
        sleep(1)
        XCTAssertTrue(text(app, containing: "can import links from X").waitForExistence(timeout: 4),
                      "Unsupported link should show the supported-platform hint")
        shot("import-unsupported", app)
        XCTAssertTrue(tapIfExists(button(app, "Close")))
        assertAlive(app, "import abuse")
    }
}
