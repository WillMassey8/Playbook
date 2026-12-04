import SwiftUI

struct SplashView: View {
    let onComplete: () -> Void
    
    @State private var routeProgress: CGFloat = 0
    @State private var logoScale: CGFloat = 1.0
    @State private var logoOpacity: CGFloat = 1.0
    @State private var glowRadius: CGFloat = 0
    @State private var showContent = false
    
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    
    private let totalDuration: Double = 1.2
    
    var body: some View {
        ZStack {
            Color.pbBg.ignoresSafeArea()
            
            VStack(spacing: Spacing.md) {
                ZStack {
                    PlayRouteShape()
                        .trim(from: 0, to: routeProgress)
                        .stroke(
                            Color.pbGreen,
                            style: StrokeStyle(lineWidth: 3, lineCap: .round, lineJoin: .round)
                        )
                        .frame(width: 80, height: 80)
                        .opacity(routeProgress > 0 ? 1 : 0)
                    
                    Image(systemName: "film.stack")
                        .font(.system(size: 52, weight: .semibold))
                        .foregroundStyle(Color.pbGreen)
                        .scaleEffect(logoScale)
                        .shadow(color: Color.pbGreen.opacity(0.6), radius: glowRadius)
                }
                
                Text("PlaySave")
                    .font(.system(size: 32, weight: .regular, design: .serif))
                    .foregroundStyle(.white)
                    .opacity(logoOpacity)
            }
            .opacity(showContent ? 0 : 1)
        }
        .onAppear {
            runAnimation()
        }
    }
    
    private func runAnimation() {
        if reduceMotion {
            runReducedMotionAnimation()
            return
        }
        
        let routeDrawDuration = 0.4
        let scalePulseDuration = 0.4
        let revealDuration = 0.4
        
        withAnimation(.easeOut(duration: routeDrawDuration)) {
            routeProgress = 1.0
        }
        
        DispatchQueue.main.asyncAfter(deadline: .now() + routeDrawDuration) {
            withAnimation(.easeInOut(duration: scalePulseDuration / 2)) {
                logoScale = 1.08
                glowRadius = 12
            }
            
            DispatchQueue.main.asyncAfter(deadline: .now() + scalePulseDuration / 2) {
                withAnimation(.easeInOut(duration: scalePulseDuration / 2)) {
                    logoScale = 1.0
                    glowRadius = 4
                }
            }
        }
        
        DispatchQueue.main.asyncAfter(deadline: .now() + routeDrawDuration + scalePulseDuration) {
            triggerHaptic()
            
            withAnimation(.easeIn(duration: revealDuration)) {
                logoScale = 1.5
                logoOpacity = 0
                showContent = true
            }
            
            DispatchQueue.main.asyncAfter(deadline: .now() + revealDuration) {
                onComplete()
            }
        }
    }
    
    private func runReducedMotionAnimation() {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
            withAnimation(.easeOut(duration: 0.3)) {
                logoOpacity = 0
                showContent = true
            }
            
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
                onComplete()
            }
        }
    }
    
    private func triggerHaptic() {
        #if os(iOS)
        let generator = UIImpactFeedbackGenerator(style: .light)
        generator.impactOccurred()
        #endif
    }
}

struct PlayRouteShape: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path()
        
        let centerX = rect.midX
        let centerY = rect.midY
        let size = min(rect.width, rect.height)
        
        path.move(to: CGPoint(x: centerX - size * 0.3, y: centerY + size * 0.25))
        
        path.addLine(to: CGPoint(x: centerX - size * 0.1, y: centerY))
        
        path.addQuadCurve(
            to: CGPoint(x: centerX + size * 0.15, y: centerY - size * 0.2),
            control: CGPoint(x: centerX + size * 0.1, y: centerY + size * 0.1)
        )
        
        path.addLine(to: CGPoint(x: centerX + size * 0.35, y: centerY - size * 0.35))
        
        return path
    }
}

#Preview("Splash Animation") {
    SplashView(onComplete: {})
}

#Preview("Reduced Motion") {
    SplashView(onComplete: {})
        .environment(\.accessibilityReduceMotion, true)
}
