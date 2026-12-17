//
//  MetaAnalytics.swift
//  Playbook
//
//  Facebook iOS SDK (FBSDKCoreKit) + SKAdNetwork + App Tracking Transparency
//  integration for PlaySave (com.wymas.Playbook).
//

import Foundation
import UIKit
import AppTrackingTransparency
import FBSDKCoreKit

@MainActor
enum MetaAnalytics {

    /// True only when real (non-placeholder) Meta App ID & Client Token are configured in Info.plist.
    static var isConfigured: Bool {
        guard let appID = Bundle.main.object(forInfoDictionaryKey: "FacebookAppID") as? String,
              let token = Bundle.main.object(forInfoDictionaryKey: "FacebookClientToken") as? String else {
            return false
        }
        let trimmedID = appID.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedToken = token.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmedID.isEmpty || trimmedToken.isEmpty { return false }
        if trimmedID.contains("$(") || trimmedToken.contains("$(") { return false }
        if trimmedID.hasPrefix("000000") || trimmedToken.hasPrefix("PLACEHOLDER") { return false }
        return true
    }

    private static var hasRequestedATTThisSession = false

    /// Call from AppDelegate application(_:didFinishLaunchingWithOptions:).
    /// Enables automatic fb_mobile_activate_app logging and syncs ATT state.
    static func configure(
        application: UIApplication,
        launchOptions: [UIApplication.LaunchOptionsKey: Any]?
    ) {
        Settings.shared.isAutoLogAppEventsEnabled = true
        syncTrackingSettings()
        guard isConfigured else { return }
        ApplicationDelegate.shared.application(
            application,
            didFinishLaunchingWithOptions: launchOptions
        )
    }

    /// Call from SwiftUI .onOpenURL so fb<META_APP_ID> deep links reach FBSDKCoreKit.
    @discardableResult
    static func handleOpenURL(_ url: URL) -> Bool {
        guard isConfigured else { return false }
        return ApplicationDelegate.shared.application(
            UIApplication.shared,
            open: url,
            sourceApplication: nil,
            annotation: UIApplication.OpenURLOptionsKey.annotation
        )
    }

    /// Call from UIApplicationDelegate application(_:open:options:).
    @discardableResult
    static func handleOpenURL(
        _ app: UIApplication,
        url: URL,
        options: [UIApplication.OpenURLOptionsKey: Any] = [:]
    ) -> Bool {
        guard isConfigured else { return false }
        return ApplicationDelegate.shared.application(app, open: url, options: options)
    }

    /// Syncs FBSDKCoreKit advertiser tracking flags with the current iOS ATT status.
    static func syncTrackingSettings() {
        let authorized = ATTrackingManager.trackingAuthorizationStatus == .authorized
        Settings.shared.isAdvertiserTrackingEnabled = authorized
        Settings.shared.isAdvertiserIDCollectionEnabled = authorized
    }

    /// Politely requests iOS App Tracking Transparency AFTER onboarding completes
    /// (never on cold splash). No-ops if already determined.
    static func requestTrackingIfNeeded() {
        guard !hasRequestedATTThisSession else { return }
        guard ATTrackingManager.trackingAuthorizationStatus == .notDetermined else {
            syncTrackingSettings()
            return
        }
        hasRequestedATTThisSession = true
        Task { @MainActor in
            // Let the coach settle onto Feed before presenting the system ATT sheet.
            try? await Task.sleep(nanoseconds: 1_200_000_000)
            guard UIApplication.shared.applicationState == .active else {
                hasRequestedATTThisSession = false
                return
            }
            let status = await ATTrackingManager.requestTrackingAuthorization()
            let authorized = (status == .authorized)
            Settings.shared.isAdvertiserTrackingEnabled = authorized
            Settings.shared.isAdvertiserIDCollectionEnabled = authorized
        }
    }

    /// Handles web-to-native bridge messages: { type: "metaEvent", event, ... }
    static func handleWebEvent(_ body: [String: Any]) {
        guard let event = body["event"] as? String else { return }
        switch event {
        case "CompletedRegistration":
            let method = (body["method"] as? String) ?? "onboarding"
            if isConfigured {
                AppEvents.shared.logEvent(
                    .completedRegistration,
                    parameters: [
                        .registrationMethod: method
                    ]
                )
            }
            // Politely ask for ATT once onboarding has finished.
            requestTrackingIfNeeded()

        case "InitiatedCheckout":
            let value = (body["value"] as? Double)
                ?? (body["value"] as? NSNumber)?.doubleValue
                ?? 0
            guard value > 0 else { return }
            let currency = (body["currency"] as? String) ?? "USD"
            let plan = (body["plan"] as? String) ?? ""
            guard isConfigured else { return }
            AppEvents.shared.logEvent(
                .initiatedCheckout,
                valueToSum: value,
                parameters: [
                    .currency: currency,
                    .contentID: plan,
                    .contentType: "subscription",
                    .numItems: 1
                ]
            )

        default:
            break
        }
    }

    /// Called directly from StoreManager.purchase(plan:) ONLY on a verified
    /// StoreKit 2 purchase confirmation (never on restore or unverified transactions).
    static func logSubscribe(plan: String, productID: String) {
        guard isConfigured else { return }
        let amount: Double
        if plan == "weekly" || productID == StoreManager.weeklyID {
            amount = 4.99
        } else if plan == "annual" || productID == StoreManager.annualID {
            amount = 49.99
        } else {
            return
        }
        AppEvents.shared.logEvent(
            .subscribe,
            valueToSum: amount,
            parameters: [
                .currency: "USD",
                .contentID: productID,
                .contentType: "subscription"
            ]
        )
    }
}
