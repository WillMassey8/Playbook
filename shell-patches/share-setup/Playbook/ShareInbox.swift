import Foundation
import Combine

/// Clips that were shared in and already categorized inside the Share Extension.
/// Handed off via a JSON file in the shared App Group container (files read
/// fresh from disk cross-process, unlike UserDefaults which caches per-process).
@MainActor
final class ShareInbox: ObservableObject {
    static let shared = ShareInbox()

    static let appGroupID = "group.com.wymas.Playbook"

    /// Each item: ["url": ..., "categoryId": ..., "categoryName": ...]
    @Published private(set) var pending: [[String: String]] = []

    private static func fileURL() -> URL? {
        FileManager.default
            .containerURL(forSecurityApplicationGroupIdentifier: appGroupID)?
            .appendingPathComponent("pendingCategorized.json")
    }

    init() { refresh() }

    /// Read the shared file fresh — call on launch and foreground.
    func refresh() {
        pending = Self.readFile()
    }

    /// Remove items the web app confirmed it added.
    func markIngested(_ urls: [String]) {
        // PLA-29: remember saved links (duplicate check in the extension) and
        // delete preview image files that are no longer needed. Coordinated
        // write: the share extension may be adding to the same file.
        PlaySaveSavedHistory.add(urls)
        var remaining: [[String: String]] = []
        PlaySaveAppGroup.update("pendingCategorized.json") { data in
            var arr = data.flatMap { (try? JSONSerialization.jsonObject(with: $0)) as? [[String: String]] } ?? []
            for item in arr where urls.contains(item["url"] ?? "") {
                for key in ["image", "thumb"] {
                    if let name = item[key], let dir = PlaySaveAppGroup.mediaDir {
                        try? FileManager.default.removeItem(at: dir.appendingPathComponent((name as NSString).lastPathComponent))
                    }
                }
            }
            arr.removeAll { urls.contains($0["url"] ?? "") }
            remaining = arr
            data = try? JSONSerialization.data(withJSONObject: arr)
        }
        pending = remaining
    }

    private static func readFile() -> [[String: String]] {
        guard let url = fileURL(),
              let data = try? Data(contentsOf: url),
              let arr = (try? JSONSerialization.jsonObject(with: data)) as? [[String: String]] else {
            return []
        }
        return arr
    }
}
