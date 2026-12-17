// PLA-29 simulator QA (temporary; not shipped). Screenshots + step timeline go to
// /Users/jolietaylor/pla29/out on the Mac (simulator processes can write host paths).
import XCTest

final class PlaySaveShareSetupQA: XCTestCase {
    let out = "/Users/jolietaylor/pla29/out"
    let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")

    override func setUp() { continueAfterFailure = true }

    func shot(_ name: String) {
        let png = XCUIScreen.main.screenshot().pngRepresentation
        try? png.write(to: URL(fileURLWithPath: "\(out)/\(name).png"))
    }
    func mark(_ s: String) {
        let line = "\(Date().timeIntervalSince1970) \(s)\n"
        let url = URL(fileURLWithPath: "\(out)/steps.txt")
        if let h = try? FileHandle(forWritingTo: url) { h.seekToEndOfFile(); h.write(line.data(using: .utf8)!); h.closeFile() }
        else { try? line.write(to: url, atomically: true, encoding: .utf8) }
    }
    func dump(_ name: String, _ app: XCUIApplication) {
        try? app.debugDescription.write(toFile: "\(out)/\(name).txt", atomically: true, encoding: .utf8)
    }
    @discardableResult func tapIf(_ e: XCUIElement, _ t: TimeInterval = 5) -> Bool {
        guard e.waitForExistence(timeout: t) else { return false }
        e.tap(); return true
    }

    // The runner opens the URL with `simctl openurl` before each test.
    func openInSafari(_ url: String) {
        safari.activate()
        sleep(4)
    }
    func tapShare() -> Bool {
        // iOS 26 Safari: "…" (MoreMenuButton) › Share
        if tapIf(safari.buttons["MoreMenuButton"].firstMatch, 4) {
            usleep(800_000)
            return tapIf(safari.buttons["ShareButton"].firstMatch, 3)
        }
        return tapIf(safari.buttons["ShareButton"].firstMatch, 3)
    }
    func playSaveInRow() -> XCUIElement {
        let q = safari.descendants(matching: .any).matching(NSPredicate(format: "label == 'PlaySave'"))
        return q.firstMatch
    }

    // 1) Real share-sheet walkthrough, recorded with `simctl io recordVideo`.
    func test1_Walkthrough() throws {
        openInSafari("https://playbook-pink.vercel.app")
        mark("start")
        mark("step1 open share sheet")
        XCTAssertTrue(tapShare(), "no share button"); sleep(2)
        shot("walk-1-sheet"); dump("walk-1-sheet", safari)
        mark("step2 swipe row")
        // swipe the app row (find an app icon in the row)
        let anchor = ["Messages", "Mail", "Notes", "Reminders", "Freeform"].lazy
            .map { self.safari.cells[$0].firstMatch }.first { $0.exists }
            ?? safari.collectionViews.cells.element(boundBy: 2)
        for _ in 0..<4 { anchor.exists ? anchor.swipeLeft(velocity: .slow) : safari.swipeLeft(); usleep(600_000) }
        sleep(1); shot("walk-2-row-end"); dump("walk-2-row-end", safari)
        mark("step3 tap More")
        let moreQ = safari.descendants(matching: .any).matching(NSPredicate(format: "label == 'More' AND identifier != 'MoreMenuButton'"))
        XCTAssertTrue(tapIf(moreQ.firstMatch, 3), "no More"); sleep(2)
        shot("walk-3-more"); dump("walk-3-more", safari)
        mark("step4 tap Edit")
        XCTAssertTrue(tapIf(safari.buttons["Edit"].firstMatch, 3), "no Edit"); sleep(2)
        shot("walk-4-edit"); dump("walk-4-edit", safari)
        mark("step5 tap plus")
        let plus = safari.buttons.matching(NSPredicate(format: "label CONTAINS[c] 'PlaySave' AND (label CONTAINS[c] 'Insert' OR label CONTAINS[c] 'Add' OR label CONTAINS[c] 'Favorite')")).firstMatch
        if !plus.waitForExistence(timeout: 3) { safari.swipeUp(); sleep(1) }
        XCTAssertTrue(tapIf(plus, 3), "no + for PlaySave"); sleep(2)
        shot("walk-5-plus"); dump("walk-5-plus", safari)
        mark("step6 drag to top")
        let handles = safari.buttons.matching(NSPredicate(format: "label CONTAINS[c] 'Reorder'"))
        let handle = safari.buttons.matching(NSPredicate(format: "label CONTAINS[c] 'Reorder' AND label CONTAINS[c] 'PlaySave'")).firstMatch
        if handle.exists, handles.count > 1 {
            handle.press(forDuration: 0.6, thenDragTo: handles.element(boundBy: 0), withVelocity: .slow, thenHoldForDuration: 0.4)
        } else {
            // drag by the row's right edge (the reorder grip) onto the first favorite
            let ps = safari.staticTexts.matching(NSPredicate(format: "label == 'PlaySave'")).allElementsBoundByIndex.filter { $0.frame.minY > 120 }.first
            let news = safari.staticTexts.matching(NSPredicate(format: "label == 'News'")).allElementsBoundByIndex.filter { $0.frame.minY > 120 }.sorted { $0.frame.minY < $1.frame.minY }.first
            if let ps, let news, news.frame.minY < ps.frame.minY {
                let win = safari.windows.firstMatch
                let w = win.frame.width
                let from = win.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: w - 40, dy: ps.frame.midY))
                let to = win.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: w - 40, dy: news.frame.midY - 14))
                from.press(forDuration: 0.8, thenDragTo: to, withVelocity: .slow, thenHoldForDuration: 0.5)
            }
        }
        sleep(2); shot("walk-6-dragged"); dump("walk-6-dragged", safari)
        mark("done")
        _ = tapIf(safari.buttons["Done"].firstMatch, 3); sleep(1)
        _ = tapIf(safari.buttons["Done"].firstMatch, 2) || tapIf(safari.buttons["Close"].firstMatch, 2); sleep(2)
        shot("walk-7-pinned"); dump("walk-7-pinned", safari)
        mark("end")
    }

    // 0) Prep (not recorded): Favorites = [News] so the drag-to-top step is visible.
    func test0_Setup() throws {
        openInSafari("")
        XCTAssertTrue(tapShare()); sleep(2)
        let moreQ = safari.descendants(matching: .any).matching(NSPredicate(format: "label == 'More' AND identifier != 'MoreMenuButton'"))
        XCTAssertTrue(tapIf(moreQ.firstMatch, 3)); sleep(2)
        XCTAssertTrue(tapIf(safari.buttons["Edit"].firstMatch, 3)); sleep(2)
        if tapIf(safari.buttons["Remove PlaySave"].firstMatch, 2) {
            sleep(1)
            _ = tapIf(safari.buttons.matching(NSPredicate(format: "label == 'Remove' OR label == 'Delete'")).firstMatch, 2)
            sleep(1)
        }
        _ = tapIf(safari.buttons["Insert News"].firstMatch, 2); sleep(1)
        shot("setup-edit"); dump("setup-edit", safari)
        _ = tapIf(safari.buttons["Done"].firstMatch, 3); sleep(1)
        _ = tapIf(safari.buttons["Done"].firstMatch, 2) || tapIf(safari.buttons["Close"].firstMatch, 2); sleep(1)
        shot("setup-done")
    }

    // 2) Extension: share a link from Safari → PlaySave sheet.
    func shareToPlaySave(_ url: String, name: String) -> Bool {
        openInSafari(url)
        guard tapShare() else { return false }
        sleep(2)
        var ps = playSaveInRow()
        if !ps.waitForExistence(timeout: 3) {
            for _ in 0..<4 { safari.swipeLeft(); usleep(500_000) }
            _ = tapIf(safari.cells["More"].firstMatch, 2)
            sleep(1)
            ps = playSaveInRow()
        }
        guard tapIf(ps, 3) else { dump("\(name)-noPS", safari); return false }
        sleep(4)
        return true
    }

    func test2_ExtensionNormalThenSaved() throws {
        XCTAssertTrue(shareToPlaySave("https://www.instagram.com/reel/DPLAYSAVEQA1/", name: "ext-normal"))
        shot("ext-1-compose"); dump("ext-1-compose", safari)
        let tag = safari.textFields["share.tag"].firstMatch
        if tapIf(tag, 3) { tag.typeText("Red Zone"); sleep(1); shot("ext-2-tag") }
        XCTAssertTrue(tapIf(safari.buttons["share.save"].firstMatch, 3), "no Save")
        usleep(400_000); shot("ext-3-saved")
        sleep(3)
    }

    func test3_ExtensionDuplicate() throws {
        XCTAssertTrue(shareToPlaySave("https://www.instagram.com/reel/DPLAYSAVEQA1/?igsh=abc", name: "ext-dup"))
        shot("ext-4-duplicate")
        _ = tapIf(safari.buttons["share.cancel"].firstMatch, 2); sleep(1)
    }

    func test4_ExtensionCurrentState() throws {
        // state prepared by the runner (signed-out / offline / limit) — name from env file
        let name = (try? String(contentsOfFile: "\(out)/state.txt", encoding: .utf8))?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "state"
        XCTAssertTrue(shareToPlaySave("https://www.tiktok.com/@coach/video/7400000000000\(Int.random(in: 10000...99999))", name: "ext-\(name)"))
        shot("ext-\(name)")
        if name == "limit" || name == "signedout" || name == "offline" {
            _ = tapIf(safari.buttons["share.save"].firstMatch, 2); usleep(500_000); shot("ext-\(name)-after")
        }
        sleep(3)
        _ = tapIf(safari.buttons["share.cancel"].firstMatch, 1)
    }

    func qaApp(_ extra: [String: String] = [:]) -> XCUIApplication {
        let app = XCUIApplication()
        var env = ["PB_QA_SHARED_SESSION": "1"]
        if let web = try? String(contentsOfFile: "\(out)/web.txt", encoding: .utf8) { env["PB_WEB_URL"] = web.trimmingCharacters(in: .whitespacesAndNewlines) }
        if let sess = try? String(contentsOfFile: "\(out)/session.json", encoding: .utf8) { env["PB_QA_WEB_SESSION"] = sess.trimmingCharacters(in: .whitespacesAndNewlines) }
        for (k, v) in extra { env[k] = v }
        app.launchEnvironment = env
        return app
    }

    // 5) Moment of need: after the first social share, opening PlaySave shows the prompt.
    func test5_Prompt() throws {
        let app = qaApp()
        app.launch()
        let take = app.buttons["shareSetup.takeMeThere"]
        XCTAssertTrue(take.waitForExistence(timeout: 20), "prompt did not appear")
        sleep(2); shot("prompt-1"); usleep(2_500_000); shot("prompt-2"); usleep(3_000_000); shot("prompt-3")
        dump("prompt", app)
        take.tap(); sleep(3); shot("prompt-4-real-share-sheet")
        // PLA-42: with the share sheet up, the guide above it walks the current step.
        usleep(2_700_000); shot("prompt-4b-guide-step2"); usleep(2_700_000); shot("prompt-4c-guide-step3")
        // close the share sheet (swipe down / Close)
        if !tapIf(app.buttons["Close"].firstMatch, 2) { app.swipeDown(velocity: .fast) }
        sleep(2); shot("prompt-5-confirm")
        XCTAssertTrue(tapIf(app.buttons["shareSetup.yesPinned"], 5), "no confirm step")
        // PLA-42: after pinning, the "save plays from social media in one tap" visual, then Got it.
        sleep(3); shot("prompt-6-social-share")
        XCTAssertTrue(tapIf(app.buttons["shareSetup.gotIt"], 5), "no social share step")
        usleep(300_000); shot("prompt-7-done")
        sleep(3)
    }

    // 6) Unsupported: plain text without a link, shared from a sheet opened in PlaySave (DEBUG hook).
    func test6_Unsupported() throws {
        let app = qaApp(["PB_QA_SHARE_TEXT": "Great blitz pickup by the right guard"])
        app.launch()
        sleep(8); shot("unsup-0-sheet"); dump("unsup-0-sheet", app)
        let cands = app.descendants(matching: .any).matching(NSPredicate(format: "label == 'PlaySave'")).allElementsBoundByIndex
            .filter { $0.frame.minY > 500 && $0.frame.height > 40 }
        XCTAssertFalse(cands.isEmpty, "PlaySave not offered for text")
        cands.first?.tap()
        sleep(2); shot("ext-unsupported-a"); sleep(5); shot("ext-unsupported"); dump("ext-unsupported", app)
        let sb = XCUIApplication(bundleIdentifier: "com.apple.springboard"); dump("ext-unsupported-sb", sb)
    }

    // 7) Checklist in Profile (web preview + QA session).
    func test7_Checklist() throws {
        let app = qaApp()
        app.launch()
        sleep(12)
        _ = tapIf(app.buttons["Profile"].firstMatch, 10)
        sleep(4); shot("checklist"); dump("checklist", app)
        let row = app.staticTexts["Pin to your share bar"].firstMatch
        if tapIf(row, 5) { sleep(3); shot("checklist-opens-prompt") }
    }
}
