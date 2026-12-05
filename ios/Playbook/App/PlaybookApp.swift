import SwiftUI

@main
struct PlaybookApp: App {
    @StateObject private var supabase = SupabaseService.shared
    @State private var pendingSharedURLs: [URL] = []
    @State private var showAddClip = false
    @State private var showSplash = !DebugPreview.skipSplash
    
    @AppStorage("hasLaunchedBefore") private var hasLaunchedBefore = false

    var body: some Scene {
        WindowGroup {
            ZStack {
                RootView(
                    pendingSharedURLs: $pendingSharedURLs,
                    showAddClip: $showAddClip
                )
                .environmentObject(supabase)
                .preferredColorScheme(.dark)
                .onOpenURL { url in
                    if url.scheme == "playbook", url.host == "share" {
                        let pending = SharedURLStore.consumePendingURLs()
                        if !pending.isEmpty {
                            pendingSharedURLs = pending
                        }
                    }
                    // Supabase Apple OAuth callback (if using ASWebAuthenticationSession).
                    if url.scheme == "playbook" {
                        Task { try? await supabase.client.auth.session(from: url) }
                    }
                }
                .onAppear {
                    let pending = SharedURLStore.consumePendingURLs()
                    if !pending.isEmpty {
                        pendingSharedURLs = pending
                    }
                }
                
                if showSplash {
                    SplashView(onComplete: {
                        withAnimation(.easeOut(duration: 0.2)) {
                            showSplash = false
                        }
                        hasLaunchedBefore = true
                    })
                    .transition(.opacity)
                    .zIndex(100)
                }
            }
        }
    }
}

// MARK: - Root

struct RootView: View {
    @Binding var pendingSharedURLs: [URL]
    @Binding var showAddClip: Bool
    @EnvironmentObject private var supabase: SupabaseService

    private var activeIntakeURL: URL? { pendingSharedURLs.first }

    var body: some View {
        ZStack {
            Group {
                if supabase.session == nil && !DebugPreview.mainTabs {
                    AuthLandingView()
                } else {
                    MainTabView(showAddClip: $showAddClip)
                }
            }

            // After share + login: full-screen video + categorize — first thing you see.
            if supabase.session != nil, let url = activeIntakeURL {
                SharedClipIntakeView(
                    sourceURL: url,
                    onDone: { advanceIntake() },
                    onSkip: { advanceIntake() }
                )
                .transition(.opacity)
                .zIndex(50)
            }
        }
        .animation(.easeInOut(duration: 0.3), value: supabase.session == nil)
        .animation(.easeInOut(duration: 0.25), value: pendingSharedURLs.count)
    }

    private func advanceIntake() {
        if !pendingSharedURLs.isEmpty {
            pendingSharedURLs.removeFirst()
        }
    }
}

// MARK: - Main tab view

/// Launch-argument hooks used only by CI screenshot runs (compiled out of Release builds).
enum DebugPreview {
    #if DEBUG
    static var mainTabs: Bool { UserDefaults.standard.bool(forKey: "previewMainTabs") }
    static var tab: Int { UserDefaults.standard.integer(forKey: "previewTab") }
    static var phase: String? { UserDefaults.standard.string(forKey: "previewPhase") }
    static var skipSplash: Bool { UserDefaults.standard.bool(forKey: "previewSkipSplash") }
    #else
    static var mainTabs: Bool { false }
    static var tab: Int { 0 }
    static var phase: String? { nil }
    static var skipSplash: Bool { false }
    #endif
}

struct MainTabView: View {
    @Binding var showAddClip: Bool
    @State private var selection = DebugPreview.tab

    var body: some View {
        TabView(selection: $selection) {
            HomeView(showAdd: $showAddClip)
                .tabItem {
                    Label("Home", systemImage: "house.fill")
                }
                .tag(0)

            PlaybookView()
                .tabItem {
                    Label("Playbook", systemImage: "book.pages.fill")
                }
                .tag(1)

            ProfileView()
                .tabItem {
                    Label("Profile", systemImage: "person.fill")
                }
                .tag(2)
        }
        .tint(Color.pbAccent)
        .sheet(isPresented: $showAddClip) {
            AddClipView(prefillURL: nil) {
                showAddClip = false
            }
        }
    }
}
