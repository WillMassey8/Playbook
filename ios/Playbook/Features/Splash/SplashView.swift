import SwiftUI

/// Twitter/X-style mask-zoom splash animation for PlaySave.
///
/// Animation sequence (1000ms total):
/// 1. 0-250ms: Logo squishes 1.0 → 0.8 (anticipation)
/// 2. 250ms-1000ms: Logo explodes 0.8 → 50 as mask, revealing app beneath
/// 3. Simultaneously: App fades in and scales 1.1 → 1.0
///
/// Based on the Twitter/X animation - the gold standard for iOS splash screens.
/// See docs/splash-research.md for detailed breakdown.
struct SplashView: View {
    let onComplete: () -> Void
    
    @State private var maskScale: CGFloat = 1.0
    @State private var appOpacity: CGFloat = 0.0
    @State private var appScale: CGFloat = 1.1
    @State private var logoGlow: CGFloat = 0
    @State private var animationPhase: AnimationPhase = .ready
    
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    
    private enum AnimationPhase {
        case ready
        case squish
        case explode
        case complete
    }
    
    var body: some View {
        GeometryReader { geometry in
            ZStack {
                Color.pbBg.ignoresSafeArea()
                
                Color.white.opacity(appOpacity * 0.02)
                    .ignoresSafeArea()
                
                contentLayer
                    .opacity(appOpacity)
                    .scaleEffect(appScale)
                
                logoMaskLayer(in: geometry)
            }
        }
        .ignoresSafeArea()
        .onAppear {
            if reduceMotion {
                runReducedMotionAnimation()
            } else {
                runTwitterAnimation()
            }
        }
    }
    
    private var contentLayer: some View {
        Color.pbBg.ignoresSafeArea()
    }
    
    @ViewBuilder
    private func logoMaskLayer(in geometry: GeometryProxy) -> some View {
        let logoSize: CGFloat = 60
        
        ZStack {
            Color.pbBg
            
            VStack(spacing: 16) {
                ZStack {
                    Image(systemName: "film.stack")
                        .font(.system(size: 52, weight: .semibold))
                        .foregroundStyle(Color.pbGreen)
                        .shadow(color: Color.pbGreen.opacity(0.5), radius: logoGlow)
                }
                
                if animationPhase == .ready || animationPhase == .squish {
                    Text("PlaySave")
                        .font(.system(size: 28, weight: .regular, design: .serif))
                        .foregroundStyle(.white)
                        .opacity(1 - appOpacity)
                }
            }
            .scaleEffect(maskScale)
        }
        .opacity(animationPhase == .complete ? 0 : 1)
    }
    
    private func runTwitterAnimation() {
        animationPhase = .squish
        
        withAnimation(.easeOut(duration: 0.08)) {
            logoGlow = 8
        }
        
        withAnimation(.linear(duration: 0.25)) {
            maskScale = 0.8
        }
        
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) {
            animationPhase = .explode
            
            triggerHaptic()
            
            withAnimation(.easeIn(duration: 0.75)) {
                maskScale = 50
            }
            
            withAnimation(.easeOut(duration: 0.5).delay(0.15)) {
                appOpacity = 1.0
            }
            
            withAnimation(.easeOut(duration: 0.6).delay(0.1)) {
                appScale = 1.0
            }
            
            withAnimation(.easeIn(duration: 0.3)) {
                logoGlow = 0
            }
        }
        
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.0) {
            animationPhase = .complete
            onComplete()
        }
    }
    
    private func runReducedMotionAnimation() {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) {
            withAnimation(.easeOut(duration: 0.3)) {
                appOpacity = 1.0
                appScale = 1.0
            }
            
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
                animationPhase = .complete
                onComplete()
            }
        }
    }
    
    private func triggerHaptic() {
        #if os(iOS)
        let generator = UIImpactFeedbackGenerator(style: .medium)
        generator.impactOccurred()
        #endif
    }
}

#Preview("Splash Animation") {
    SplashView(onComplete: {})
}

#Preview("Reduced Motion") {
    SplashView(onComplete: {})
        .environment(\.accessibilityReduceMotion, true)
}
