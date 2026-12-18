//
//  PlaySaveShared.swift
//  Shared by the Playbook app and the PlaySave share extension (PLA-29).
//  The same file lives in Playbook/ and PlaySave/ (each target has its own
//  synchronized folder); keep the two copies identical.
//
//  App Group (group.com.wymas.Playbook) files:
//    pendingCategorized.json  queue of shared clips the web app ingests (existing)
//    freeLimit.json           free-tier state written by the app (existing)
//    shareSetup.json          share-bar setup progress (new)
//    savedHistory.json        links already saved from this phone, for duplicates (new)
//    ShareMedia/              preview images (full + thumbnail files) (new)
//  Shared keychain (QDC2GGJ44D.com.wymas.Playbook.shared): sign-in session mirror.
//

import Foundation
import Security

enum PlaySaveAppGroup {
    static let id = "group.com.wymas.Playbook"

    static var container: URL? {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: id)
    }

    static func file(_ name: String) -> URL? { container?.appendingPathComponent(name) }

    static var mediaDir: URL? {
        guard let dir = container?.appendingPathComponent("ShareMedia", isDirectory: true) else { return nil }
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    /// Coordinated read/modify/write so the app and the extension never clobber each other.
    static func update(_ name: String, _ body: (inout Data?) -> Void) {
        guard let url = file(name) else { return }
        var coordError: NSError?
        NSFileCoordinator(filePresenter: nil).coordinate(writingItemAt: url, options: [], error: &coordError) { u in
            var data = try? Data(contentsOf: u)
            body(&data)
            if let data { try? data.write(to: u, options: .atomic) }
        }
    }

    static func read(_ name: String) -> Data? {
        guard let url = file(name) else { return nil }
        var out: Data?
        var coordError: NSError?
        NSFileCoordinator(filePresenter: nil).coordinate(readingItemAt: url, options: [], error: &coordError) { u in
            out = try? Data(contentsOf: u)
        }
        return out
    }
}

/// Share-bar setup progress. Written by the extension (first share) and the app
/// (prompt shown, coach confirmed the pin, coach first name).
struct ShareSetupState: Codable, Equatable {
    var firstShareAt: Date?
    var firstShareHost: String?
    var shareCount: Int = 0
    /// Set by the extension on the first share from a social app; the app shows
    /// the "Pin PlaySave" prompt on its next foreground and clears it.
    var promptPending: Bool = false
    var promptShownAt: Date?
    /// The coach told us PlaySave is pinned ("I did it"). Apple gives apps no way
    /// to read share-sheet Favorites, so this is the only reliable signal.
    var pinnedAt: Date?
    var coachFirstName: String?

    private static let fileName = "shareSetup.json"

    static func load() -> ShareSetupState {
        guard let data = PlaySaveAppGroup.read(fileName),
              let s = try? JSONDecoder().decode(ShareSetupState.self, from: data) else { return ShareSetupState() }
        return s
    }

    @discardableResult
    static func mutate(_ change: (inout ShareSetupState) -> Void) -> ShareSetupState {
        var result = ShareSetupState()
        PlaySaveAppGroup.update(fileName) { data in
            var s = data.flatMap { try? JSONDecoder().decode(ShareSetupState.self, from: $0) } ?? ShareSetupState()
            change(&s)
            result = s
            data = try? JSONEncoder().encode(s)
        }
        return result
    }

    var coachTitle: String { PlaySaveCoach.title(coachFirstName) }
}

enum PlaySaveCoach {
    /// "Coach Massey" for "Will Massey" (last name when 2+ words, skipping Jr/Sr/II/III/IV); strips a leading "coach"; falls back to "Coach".
    static func title(_ raw: String?) -> String {
        var n = (raw ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if n.lowercased().hasPrefix("coach ") { n = String(n.dropFirst(6)).trimmingCharacters(in: .whitespaces) }
        else if n.lowercased() == "coach" { n = "" }
        let suffixes: Set<String> = ["jr", "sr", "ii", "iii", "iv"]
        func bare(_ w: String) -> String { w.trimmingCharacters(in: CharacterSet(charactersIn: ".,")).lowercased() }
        var words = n.split(whereSeparator: { $0.isWhitespace }).map(String.init)
        if words.count >= 2 {
            while words.count > 1, let last = words.last, suffixes.contains(bare(last)) { words.removeLast() }
        }
        var pick = words.last ?? ""
        while pick.hasSuffix(",") { pick = String(pick.dropLast()) }
        return pick.isEmpty ? "Coach" : "Coach \(pick.prefix(1).uppercased())\(pick.dropFirst())"
    }
}

enum PlaySaveLinks {
    /// Hosts we treat as "social apps" for the first-share prompt.
    static let socialHosts = ["instagram.com", "tiktok.com", "facebook.com", "fb.watch", "x.com",
                              "twitter.com", "youtube.com", "youtu.be", "threads.net", "snapchat.com", "hudl.com"]

    static func host(_ link: String) -> String? {
        guard var h = URL(string: link)?.host?.lowercased() else { return nil }
        for p in ["www.", "m.", "mobile.", "vm.", "vt."] where h.hasPrefix(p) { h.removeFirst(p.count) }
        return h
    }

    static func isSocial(_ link: String) -> Bool {
        guard let h = host(link) else { return false }
        return socialHosts.contains { h == $0 || h.hasSuffix("." + $0) }
    }

    /// Same post shared twice → same key (drops tracking query/fragment, www., trailing /).
    /// YouTube keeps ?v=.
    static func key(_ link: String) -> String {
        guard var c = URLComponents(string: link.trimmingCharacters(in: .whitespacesAndNewlines)) else { return link }
        let h = host(link) ?? (c.host ?? "")
        c.scheme = "https"; c.host = h; c.fragment = nil; c.user = nil; c.password = nil; c.port = nil
        if h.hasSuffix("youtube.com"), let v = c.queryItems?.first(where: { $0.name == "v" }) {
            c.queryItems = [v]
        } else {
            c.query = nil
        }
        var s = c.string ?? link
        while s.hasSuffix("/") { s.removeLast() }
        return s   // host already lowercased; paths stay case-sensitive (IG/TikTok IDs)
    }
}

/// Links already saved from this phone (extension saves + clips the app ingested).
enum PlaySaveSavedHistory {
    private static let fileName = "savedHistory.json"
    private static let cap = 1000

    static func contains(_ link: String) -> Bool {
        let k = PlaySaveLinks.key(link)
        guard let data = PlaySaveAppGroup.read(fileName),
              let arr = try? JSONDecoder().decode([String].self, from: data) else { return false }
        return arr.contains(k)
    }

    static func add(_ links: [String]) {
        PlaySaveAppGroup.update(fileName) { data in
            var arr = data.flatMap { try? JSONDecoder().decode([String].self, from: $0) } ?? []
            for l in links {
                let k = PlaySaveLinks.key(l)
                if !arr.contains(k) { arr.append(k) }
            }
            if arr.count > cap { arr.removeFirst(arr.count - cap) }
            data = try? JSONEncoder().encode(arr)
        }
    }
}

/// Shared keychain group so the extension can tell whether the coach is signed in.
/// Only the app writes the session; the extension only checks it exists (it never
/// refreshes tokens, which would rotate the refresh token out from under the web app).
enum PlaySaveSharedKeychain {
    static let accessGroup = "QDC2GGJ44D.com.wymas.Playbook.shared"
    static let service = "com.wymas.Playbook.supabase-session"
    static let sessionAccount = "supabase-session-json"

    static func set(account: String, value: String?) {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrAccessGroup as String: accessGroup,
        ]
        SecItemDelete(query as CFDictionary)
        guard let value, !value.isEmpty else { return }
        var add = query
        add[kSecValueData as String] = Data(value.utf8)
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(add as CFDictionary, nil)
    }

    static func get(account: String) -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrAccessGroup as String: accessGroup,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var out: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &out) == errSecSuccess,
              let data = out as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    /// nil = unknown (an older app build never mirrored the session here).
    static func isSignedIn() -> Bool? {
        if let s = get(account: sessionAccount), !s.isEmpty { return true }
        return get(account: "mirrored") == "1" ? false : nil
    }
}
