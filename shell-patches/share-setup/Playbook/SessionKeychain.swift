import Foundation
import Security
import WebKit

/// Keychain backup of the supabase-js session JSON for the shipped WKWebView shell.
///
/// localStorage inside WKWebsiteDataStore.default() usually survives launches,
/// but iOS can evict website data under storage pressure. The refresh token is
/// mirrored here (not in the App Group) and written back to localStorage at
/// document start, before the web app's Supabase client reads storage.
enum PlaySaveSessionKeychain {
    private static let service = "com.wymas.Playbook.supabase-session"
    private static let sessionAccount = "supabase-session-json"
    private static let signedInAccount = "has-signed-in"

    private static let authStorageKey = "sb-riwjijzjqfdsfocnzria-auth-token"
    private static let backupStorageKey = "playbook.sessionBackup.v1"
    private static let hasSignedInKey = "playbook.hasSignedIn.v1"

    static func save(session: String?, hasSignedIn: Bool) {
        if let session, !session.isEmpty {
            set(account: sessionAccount, value: session)
        } else {
            delete(account: sessionAccount)
        }
        if hasSignedIn {
            set(account: signedInAccount, value: "1")
        } else {
            delete(account: signedInAccount)
        }
        mirrorToShared()
    }

    /// PLA-29: copy the session into the shared keychain group so the share
    /// extension can tell signed-in from signed-out. Called on save and launch.
    static func mirrorToShared() {
        #if DEBUG
        // Simulator QA only: pretend a coach is signed in (extension signed-in state).
        if ProcessInfo.processInfo.environment["PB_QA_SHARED_SESSION"] == "1" {
            PlaySaveSharedKeychain.set(account: PlaySaveSharedKeychain.sessionAccount, value: "qa")
            PlaySaveSharedKeychain.set(account: "mirrored", value: "1")
            return
        }
        #endif
        PlaySaveSharedKeychain.set(account: PlaySaveSharedKeychain.sessionAccount, value: sessionJSON())
        PlaySaveSharedKeychain.set(account: "mirrored", value: "1")
    }

    static func sessionJSON() -> String? {
        #if DEBUG
        // Simulator QA only: a fake supabase-js session so the web shows signed-in screens.
        if let qa = ProcessInfo.processInfo.environment["PB_QA_WEB_SESSION"] { return qa }
        #endif
        return get(account: sessionAccount)
    }

    static func hasSignedIn() -> Bool { get(account: signedInAccount) == "1" }

    /// Must be added to the WKUserContentController before the first load.
    static func startupUserScript() -> WKUserScript {
        mirrorToShared()
        let sessionLiteral = jsStringLiteral(sessionJSON() ?? "")
        let signedIn = hasSignedIn() ? "true" : "false"
        let source = """
        (function () {
          try {
            var key = "\(authStorageKey)";
            var backupKey = "\(backupStorageKey)";
            var hasKey = "\(hasSignedInKey)";
            var session = \(sessionLiteral);
            var hasSignedIn = \(signedIn);
            if (session && !localStorage.getItem(key)) {
              localStorage.setItem(key, session);
              localStorage.setItem(backupKey, session);
            }
            if (hasSignedIn && !localStorage.getItem(hasKey)) {
              localStorage.setItem(hasKey, "1");
            }
          } catch (e) {}
        })();
        """
        return WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true)
    }

    // MARK: - Keychain

    private static func set(account: String, value: String) {
        let data = Data(value.utf8)
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        SecItemDelete(query as CFDictionary)
        var add = query
        add[kSecValueData as String] = data
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(add as CFDictionary, nil)
    }

    private static func get(account: String) -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var out: AnyObject?
        let status = SecItemCopyMatching(query as CFDictionary, &out)
        guard status == errSecSuccess, let data = out as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    private static func delete(account: String) {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        SecItemDelete(query as CFDictionary)
    }

    /// A JS string literal, correctly escaped (including a session JSON blob).
    private static func jsStringLiteral(_ value: String) -> String {
        let data = try? JSONSerialization.data(withJSONObject: [value], options: [])
        guard let data, var wrapped = String(data: data, encoding: .utf8),
              wrapped.count >= 2 else { return "\"\"" }
        wrapped.removeFirst()
        wrapped.removeLast()
        return wrapped
    }
}
