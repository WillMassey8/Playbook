//  NativeFeelTests.swift — build 11 native-feel checks in the real shell.
//  Runs against a dev server of the fix/native-feel branch (?skip=1 preview bypass),
//  so no real account is needed. Screenshots → /tmp/nf11/shots/.
import XCTest

final class NativeFeelTests: XCTestCase {
    private let shots = "/tmp/nf11/shots"
    private let devURL = "http://127.0.0.1:5195/?skip=1"

    override func setUpWithError() throws {
        continueAfterFailure = true
        XCUIDevice.shared.orientation = .portrait
        try? FileManager.default.createDirectory(atPath: shots, withIntermediateDirectories: true)
    }

    private func launch(_ url: String) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchEnvironment["PB_WEB_URL"] = url
        app.launch()
        return app
    }
    private func web(_ app: XCUIApplication) -> XCUIElement { app.webViews.firstMatch }
    private func shot(_ name: String, _ app: XCUIApplication) {
        let s = XCUIScreen.main.screenshot()
        try? s.pngRepresentation.write(to: URL(fileURLWithPath: "\(shots)/\(name).png"))
        let a = XCTAttachment(screenshot: s); a.name = name; a.lifetime = .keepAlways; add(a)
    }
    private func any(_ app: XCUIApplication, _ s: String) -> XCUIElement {
        web(app).descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", s)).firstMatch
    }
    private func tap(_ el: XCUIElement) {
        if el.isHittable { el.tap() } else { el.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap() }
    }

    func test1_offlineShowsNativeScreen() throws {
        let app = launch("http://127.0.0.1:5999/")
        XCTAssertTrue(app.descendants(matching: .any)["offline-screen"].waitForExistence(timeout: 25), "no native offline screen")
        XCTAssertTrue(app.staticTexts["You're offline"].exists)
        sleep(1); shot("nf-offline-screen", app)
        app.buttons["Try Again"].firstMatch.tap()
        sleep(2)
        XCTAssertEqual(app.state, .runningForeground)
        app.terminate()
    }

    func test2_feedShareLinksAndSelection() throws {
        let app = launch(devURL)
        XCTAssertTrue(web(app).buttons["Playbook"].waitForExistence(timeout: 40), "app never loaded")
        sleep(5)
        shot("nf-feed", app)

        // Long-press on UI text: no Copy / Look Up callout
        let forYou = any(app, "For You")
        if forYou.waitForExistence(timeout: 5) {
            forYou.press(forDuration: 1.2)
            sleep(1)
            XCTAssertFalse(app.menuItems["Copy"].exists, "text selection callout on UI text")
            shot("nf-longpress-text", app)
        }

        // Share → native UIActivityViewController
        let share = web(app).buttons.matching(NSPredicate(format: "label == 'Share'")).firstMatch
        XCTAssertTrue(share.waitForExistence(timeout: 5), "no Share button")
        tap(share)
        let activity = app.otherElements["ActivityListView"]
        XCTAssertTrue(activity.waitForExistence(timeout: 8) || app.navigationBars["UIActivityContentView"].exists || app.buttons["Copy"].waitForExistence(timeout: 3), "native share sheet did not appear")
        sleep(1); shot("nf-native-share-sheet", app)
        if app.buttons["Close"].exists { app.buttons["Close"].tap() } else { app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.12)).tap() }
        sleep(1)

        // Long-press the source link: no link preview
        let link = web(app).links.matching(NSPredicate(format: "label CONTAINS 'View on X'")).firstMatch
        if link.waitForExistence(timeout: 8) {
            link.press(forDuration: 1.5)
            sleep(1)
            shot("nf-longpress-link", app)
            XCTAssertFalse(app.buttons["Open Link"].exists || app.buttons["Copy Link"].exists, "link preview menu shown")
            // a long press releases as a tap (like a native button): close the in-app Safari sheet
            if app.buttons["Done"].waitForExistence(timeout: 4) { app.buttons["Done"].tap(); sleep(1) }
        } else { XCTFail("no View on X link") }

        // Tap View on X → X app (not in sim) → in-app Safari sheet, not the Safari app
        if link.exists {
            tap(link)
            sleep(4)
            shot("nf-view-on-x", app)
            XCTAssertEqual(app.state, .runningForeground, "left the app for Safari")
            let done = app.buttons["Done"]
            if done.waitForExistence(timeout: 6) { done.tap(); sleep(1) }
        }

        // Pinch on the feed must not zoom the page
        web(app).pinch(withScale: 2.5, velocity: 2)
        sleep(1); shot("nf-after-pinch", app)
        XCTAssertTrue(web(app).buttons["Playbook"].isHittable, "tab bar moved (page zoomed)")
        app.terminate()
    }

    func test3_playbookSwipeBackKeyboardVersion() throws {
        let app = launch(devURL)
        XCTAssertTrue(web(app).buttons["Playbook"].waitForExistence(timeout: 40))
        sleep(3)
        web(app).buttons["Playbook"].tap()
        sleep(2)
        shot("nf-playbook", app)

        // open the first category card, then swipe back from the left edge
        let card = web(app).buttons.matching(NSPredicate(format: "label CONTAINS[c] 'plays' OR label CONTAINS[c] 'clip'")).element(boundBy: 0)
        if card.waitForExistence(timeout: 5) {
            tap(card)
            sleep(2)
            let back = web(app).buttons.matching(NSPredicate(format: "label BEGINSWITH 'Back'")).firstMatch
            XCTAssertTrue(back.waitForExistence(timeout: 5), "no pushed screen")
            shot("nf-category", app)
            let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.005, dy: 0.5))
            start.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: 0.5)))
            sleep(2)
            shot("nf-after-swipe-back", app)
            XCTAssertFalse(back.exists && back.isHittable, "edge swipe did not go back")
        } else { XCTFail("no category card") }

        // Search field: keyboard without the < > Done accessory bar
        let field = web(app).searchFields.firstMatch.exists ? web(app).searchFields.firstMatch : web(app).textFields.firstMatch
        if field.waitForExistence(timeout: 5) {
            tap(field)
            XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 6), "keyboard did not show")
            sleep(1)
            shot("nf-keyboard", app)
            XCTAssertFalse(app.toolbars.buttons["Done"].exists, "form accessory bar still shown")
        }
        app.terminate()

        // Profile shows the real native version
        let app2 = launch(devURL)
        XCTAssertTrue(web(app2).buttons["Profile"].waitForExistence(timeout: 40))
        web(app2).buttons["Profile"].tap()
        sleep(2)
        app2.swipeUp(); app2.swipeUp(); app2.swipeUp()
        sleep(1)
        let ver = app2.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS '1.0.1 (11)'")).firstMatch
        XCTAssertTrue(ver.waitForExistence(timeout: 5), "version label not from shell")
        shot("nf-profile-version", app2)
        app2.terminate()
    }
}
