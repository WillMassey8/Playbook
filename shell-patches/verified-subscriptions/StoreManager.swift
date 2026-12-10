import Foundation
import Combine
import StoreKit
import UIKit

/// Handles Apple In-App Purchase (StoreKit 2) for Playbook's subscriptions and
/// exposes a single `isPro` entitlement the web app can read via the bridge.
@MainActor
final class StoreManager: ObservableObject {

    // MARK: Product identifiers (must match App Store Connect / Products.storekit)
    static let weeklyID  = "com.wymas.Playbook.sub.individual.weekly"
    static let annualID  = "com.wymas.Playbook.sub.individual.annual"

    static let productIDs: [String] = [weeklyID, annualID]

    /// Maps a web-side plan key ("annual", "weekly") to a product id.
    static func productID(forPlan plan: String) -> String? {
        switch plan {
        case "weekly":  return weeklyID
        case "annual":  return annualID
        default:        return nil
        }
    }

    @Published private(set) var products: [Product] = []
    @Published private(set) var isPro: Bool = false
    /// Apple-signed JWS (`VerificationResult.jwsRepresentation`) of each current
    /// subscription entitlement. The web app sends these to the
    /// verify-subscription edge function, which checks Apple's signature
    /// server-side. nil until the first entitlement check finishes.
    @Published private(set) var entitlementJWS: [String]? = nil

    private var updatesTask: Task<Void, Never>?

    init() {
        // Listen for transactions that happen outside a direct purchase call
        // (renewals, purchases made on another device, Ask to Buy approvals…).
        updatesTask = Task(priority: .background) { [weak self] in
            for await update in Transaction.updates {
                if case .verified(let transaction) = update {
                    await transaction.finish()
                    await self?.refreshEntitlements()
                }
            }
        }
        Task {
            await loadProducts()
            await refreshEntitlements()
        }
    }

    deinit { updatesTask?.cancel() }

    func loadProducts() async {
        do {
            products = try await Product.products(for: Self.productIDs)
        } catch {
            print("StoreManager: failed to load products — \(error)")
        }
    }

    /// Purchase the product for a web plan key. Returns true on a verified purchase.
    @discardableResult
    func purchase(plan: String) async -> Bool {
        // Products can fail to load at launch (offline, App Store hiccup) — retry once.
        if products.isEmpty { await loadProducts() }
        guard let id = Self.productID(forPlan: plan),
              let product = products.first(where: { $0.id == id }) else {
            print("StoreManager: no product for plan \(plan)")
            return false
        }
        do {
            let result: Product.PurchaseResult
            if #available(iOS 18.2, *),
               let scene = UIApplication.shared.connectedScenes
                .compactMap({ $0 as? UIWindowScene })
                .first(where: { $0.activationState == .foregroundActive })
                ?? UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first {
                // Anchor the App Store purchase sheet to our window scene.
                result = try await product.purchase(confirmIn: scene)
            } else {
                result = try await product.purchase()
            }
            switch result {
            case .success(let verification):
                if case .verified(let transaction) = verification {
                    // Only finish after we've verified the JWS signature.
                    await transaction.finish()
                    await refreshEntitlements()
                    return true
                }
                return false
            case .userCancelled, .pending:
                return false
            @unknown default:
                return false
            }
        } catch {
            print("StoreManager: purchase failed — \(error)")
            return false
        }
    }

    /// Localized App Store prices keyed by web plan ("weekly"/"annual"), e.g. "$4.99".
    var displayPrices: [String: String] {
        var out: [String: String] = [:]
        for p in products {
            if p.id == Self.weeklyID { out["weekly"] = p.displayPrice }
            if p.id == Self.annualID { out["annual"] = p.displayPrice }
        }
        return out
    }

    /// Restore purchases (syncs with the App Store, then re-checks entitlements).
    func restore() async {
        try? await AppStore.sync()
        await refreshEntitlements()
    }

    /// Pro is active if any of our subscription products is a current, non-revoked entitlement.
    func refreshEntitlements() async {
        var active = false
        var jws: [String] = []
        for await result in Transaction.currentEntitlements {
            if case .verified(let transaction) = result,
               Self.productIDs.contains(transaction.productID),
               transaction.revocationDate == nil {
                active = true
                jws.append(result.jwsRepresentation)
            }
        }
        entitlementJWS = jws
        isPro = active
    }
}
