//
//  PlaybookApp.swift
//  Playbook
//
//  Created by Jolie Taylor on 6/26/26.
//

import SwiftUI

@main
struct PlaybookApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            ContentView()
                // Opened via the Share Extension deep link (playsave://import).
                .onOpenURL { url in
                    if url.scheme == "playsave" {
                        ShareInbox.shared.refresh()
                        if url.host == "share-setup" {
                            ShareSetupCenter.shared.present(source: "deeplink")
                            return
                        }
                    }
                    PlaySaveDeepLinkBus.shared.forward(url)
                }
                // Also re-check whenever the app comes to the foreground.
                .onChange(of: scenePhase) { phase in
                    if phase == .active {
                        ShareInbox.shared.refresh()
                        // PLA-29: first share from a social app → "Pin PlaySave" prompt.
                        ShareSetupCenter.shared.checkOnForeground()
                    }
                }
        }
    }
}
