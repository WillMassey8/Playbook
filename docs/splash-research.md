# Animated Splash Screen Research

This document analyzes the best iOS app splash screen animations, with detailed technical breakdowns and a recommendation for PlaySave.

## Background: iOS Launch Screen Architecture

iOS apps have two distinct phases:
1. **Static Launch Screen** — OS-rendered from `LaunchScreen.storyboard` or `UILaunchScreen` in Info.plist while the app binary loads. Cannot contain code or animations.
2. **In-App Animated View** — SwiftUI/UIKit view shown immediately after launch, overlaying the first real screen. This is where animation happens.

The key challenge is ensuring a **seamless handoff**: the static launch screen and animated view must be pixel-identical at the moment of transition, so users perceive one continuous experience.

**Apple's official guidance** (Human Interface Guidelines):
- The launch screen should be nearly identical to the first screen of the app
- It is not a splash screen and not an opportunity for branding
- Avoid text on it
- If you want a branded intro, show it at the start of onboarding or after launch has finished

---

## Top 4 Splash Screen Implementations (Deep Dive)

### 1. Twitter/X — Mask Zoom Reveal ⭐ BEST IN CLASS

**Animation:** The X/bird logo starts centered, shrinks slightly, then scales up dramatically as a mask, revealing the feed beneath it.

**Technical Implementation (Core Animation / CAKeyframeAnimation):**

```swift
// Three-keyframe scale animation with mask
let animation = CAKeyframeAnimation(keyPath: "transform.scale")
animation.values = [
    NSValue(caTransform3D: CATransform3DIdentity),           // 1.0 - start
    NSValue(caTransform3D: CATransform3DMakeScale(0.7, 0.7, 1)),  // 0.7 - squish
    NSValue(caTransform3D: CATransform3DMakeScale(70, 70, 1))    // 70 - explode
]
animation.keyTimes = [0, 0.3, 1.0]  // Squish at 30%, then explode
animation.timingFunctions = [
    CAMediaTimingFunction(name: .linear),
    CAMediaTimingFunction(name: .easeIn)  // Accelerate into explosion
]
animation.duration = 1.0
maskLayer.add(animation, forKey: "scale")
```

**Layer structure (back to front):**
1. Brand color background (blue for Twitter)
2. Solid white layer
3. App content layer
4. Logo as `CALayer.mask` over layers 2 & 3

**Precise timing:**
- 0-300ms: Logo scales 1.0 → 0.7 (squish) with linear timing
- 300ms-1000ms: Logo scales 0.7 → 70 (explode) with ease-in timing
- Simultaneously: App layer fades 0 → 1 opacity (starts at 15%, full at 30% of animation)
- Simultaneously: App layer scales 1.1 → 1.0 (subtle zoom-out for depth)
- **Total duration:** ~1000ms

**Why it works:**
- The "squish before explode" creates anticipation (animation principle: squash & stretch)
- Final scale of 70× ensures the mask fully reveals on all screen sizes
- Ease-in on the explosion makes it feel like it's accelerating toward you
- No haptics needed — the motion itself is the feedback

**Sources:**
- [React Native implementation with detailed breakdown](https://reactnative.dev/blog/2018/01/18/implementing-twitters-app-loading-animation-in-react-native)
- [iOS CAKeyframeAnimation implementation](https://github.com/edwinbosire/SplashScreen)
- [Detailed Qiita tutorial (Japanese)](https://qiita.com/8yabusa/items/d8daf09df28ffb5fe3fb)

---

### 2. Cash App — Spring Scale Pop

**Animation:** The Cash App "$" logo pops in with a spring bounce, overshooting its final size before settling.

**Technical Implementation (SwiftUI spring):**

```swift
@State private var scale: CGFloat = 0.8
@State private var opacity: Double = 0

Image("CashLogo")
    .scaleEffect(scale)
    .opacity(opacity)
    .onAppear {
        withAnimation(.spring(duration: 0.6, bounce: 0.25)) {
            scale = 1.0
            opacity = 1.0
        }
    }
```

**Precise timing:**
- Initial state: scale 0.8, opacity 0
- Animation: Spring with duration 0.6s, bounce 0.25 (single controlled overshoot)
- Peak overshoot: ~1.08× at approximately 400ms
- Settles to 1.0× by 600ms
- **Total duration:** ~600ms

**Spring parameters explained:**
- `bounce: 0.25` — Creates a single overshoot to ~108% then settle (higher values = more oscillation)
- `bounce: 0` — Critically damped, no overshoot
- `bounce: 0.5` — Multiple bounces, too playful for most apps

**Why it works:**
- Spring physics feel natural and responsive
- The overshoot creates energy without feeling frantic
- Very short duration (600ms) respects user time

**Sources:**
- [Apple spring() documentation](https://developer.apple.com/documentation/swiftui/animation/spring(duration:bounce:blendduration:))
- [Cash App Mobbin screen capture](https://mobbin.com/explore/screens/450fda65-6456-4d82-ac49-932badb575a7)
- [Cash App motion system blog post](https://code.cash.app/improving-animations-on-ios-with-stagehand)

---

### 3. Calm — Breathing Pulse

**Animation:** A slow, meditative pulse that invites the user to breathe before entering the app.

**Technical Implementation:**

```swift
@State private var scale: CGFloat = 1.0

Circle()
    .fill(Color.calmBlue)
    .scaleEffect(scale)
    .onAppear {
        withAnimation(
            .easeInOut(duration: 2.5)
            .repeatForever(autoreverses: true)
        ) {
            scale = 1.15
        }
    }
```

**Precise timing:**
- Scale oscillates 1.0 → 1.15 → 1.0
- Easing: ease-in-out (smooth acceleration/deceleration)
- Single cycle: 5000ms (2500ms in, 2500ms out)
- Loops until user taps or app ready
- **Total duration:** 5+ seconds (intentionally long — this IS the product)

**Why it works:**
- Calm's brand IS calmness — the animation demonstrates the product
- Slower than typical breath rhythm to induce relaxation
- Text "Take a deep breath" appears with the animation

**Key insight:** This only works for meditation/wellness apps. For a productivity app, this would feel like it's wasting the user's time.

**Sources:**
- [Calm UX case study](https://usabilitygeek.com/ux-case-study-calm-mobile-app/)
- [Calm onboarding teardown](https://appwinners.eu/guides/calm-headspace-onboarding-teardown)

---

### 4. Uber — Complex Multi-Layer Animation

**Animation:** The "U" logo draws itself with a rotating line, while a grid of tiles animate in the background.

**Technical Implementation (CAShapeLayer + CAKeyframeAnimation):**

```swift
// Circle stroke animation
let strokeAnimation = CAKeyframeAnimation(keyPath: "strokeEnd")
strokeAnimation.values = [0.0, 1.0]
strokeAnimation.keyTimes = [0.0, 1.0]
strokeAnimation.duration = 0.7
strokeAnimation.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)

// Simultaneous transform (rotate + scale)
let transformAnimation = CABasicAnimation(keyPath: "transform")
transformAnimation.fromValue = NSValue(caTransform3D: 
    CATransform3DScale(CATransform3DMakeRotation(-CGFloat.pi/4, 0, 0, 1), 0.25, 0.25, 1))
transformAnimation.toValue = NSValue(caTransform3D: CATransform3DIdentity)
transformAnimation.duration = 0.7

// Group animations
let group = CAAnimationGroup()
group.animations = [strokeAnimation, transformAnimation]
group.duration = 0.7
group.repeatCount = .infinity
circleLayer.add(group, forKey: "looping")
```

**Layer structure:**
- `circleLayer` — White circle background
- `lineLayer` — Rotating line from center to edge
- `squareLayer` — Center square
- `maskLayer` — Controls reveal

**Precise timing:**
- Logo draws/rotates: 700ms, ease-in-out
- Loops until API handshake complete
- Exit: Mask scales up to reveal app
- **Total duration:** Variable (waits for app ready)

**Why it's complex:**
- Multiple synchronized CAShapeLayers
- Background tile grid with staggered animations
- Designed to loop indefinitely during long loads

**Sources:**
- [Kodeco (Ray Wenderlich) Uber splash tutorial](https://forums.kodeco.com/t/how-to-create-an-uber-splash-screen/18016)
- [Detailed Chinese breakdown](https://www.harries.blog/archives/417354.html)

---

## Comparison Table

| App | Technique | Duration | Easing | Scale Values | Complexity | Dependencies |
|-----|-----------|----------|--------|--------------|------------|--------------|
| **Twitter/X** | CAKeyframeAnimation mask | 1000ms | linear → easeIn | 1.0 → 0.7 → 70 | Medium | None |
| **Cash App** | SwiftUI spring | 600ms | spring(bounce: 0.25) | 0.8 → 1.08 → 1.0 | Low | None |
| **Calm** | SwiftUI repeating | 5000ms+ | easeInOut | 1.0 ↔ 1.15 | Low | None |
| **Uber** | CAShapeLayer group | Variable | easeInOut | Multiple | High | None |
| Duolingo | Lottie | 1500-2000ms | Custom | Various | Medium | lottie-ios |
| Robinhood | Lottie | 1000ms | Custom | Various | Medium | lottie-ios |
| Netflix | SwiftUI pulse | 800ms | easeInOut | 1.0 → 1.05 → 1.0 | Low | Audio |

---

## Recommendation for PlaySave: Twitter/X Mask-Zoom

**Why Twitter/X is the best fit:**

1. **Iconic and proven** — Universally recognized as the gold standard for splash animations
2. **Fast** — 1 second total, respects user time
3. **Dramatic but purposeful** — The zoom creates a sense of "entering" the app
4. **No dependencies** — Pure Core Animation / SwiftUI
5. **Football metaphor** — The explosive zoom evokes a snap or kickoff
6. **Works with any logo** — Doesn't require character animation or complex paths

**Adaptation for PlaySave:**

We will faithfully replicate Twitter/X's motion choreography:
- **Squish:** 1.0 → 0.8 scale (slightly less than Twitter's 0.7 for a subtler feel)
- **Explode:** 0.8 → 50 scale (adjusted for our logo size)
- **Timing:** 0-250ms squish, 250ms-1000ms explode
- **Easing:** linear for squish, ease-in for explode
- **App reveal:** Fade in 0 → 1 starting at 20% of animation, complete by 40%
- **App scale:** 1.1 → 1.0 (subtle zoom-out for depth)

**PlaySave-specific additions:**
- Use `pbBackground` (dark) instead of Twitter blue
- Use `pbGreen` accent for logo glow during squish phase
- Light haptic feedback at the moment of explosion (optional)

---

## Accessibility

All top apps handle Reduce Motion:

| App | Reduce Motion Behavior |
|-----|----------------------|
| Twitter/X | Instant crossfade, no scale animation |
| Cash App | Instant appear, no spring |
| Calm | Static logo, quick fade |
| Uber | Static logo, fade to content |

**PlaySave implementation:**
```swift
if UIAccessibility.isReduceMotionEnabled {
    // Simple 300ms opacity fade
    withAnimation(.easeOut(duration: 0.3)) {
        showSplash = false
    }
}
```

---

## Technical Notes

### No LaunchScreen.storyboard Conflict

PlaySave uses `UILaunchScreen` in Info.plist (not a storyboard). This is the modern approach:
- `UILaunchScreen.UIColorName` specifies the background color from asset catalog
- No storyboard file needed
- The in-app SplashView matches this color exactly for seamless handoff

### References

- [Apple HIG: Motion](https://developer.apple.com/design/human-interface-guidelines/motion)
- [Apple HIG: Launching](https://developer.apple.com/design/human-interface-guidelines/launching)
- [Charmotion: Splash Screen Animation Guide](https://charmotion.app/guides/app-launch-splash-animation)
- [60fps.design: Splash patterns collection](https://60fps.design/shots/filter/splash)
- [Mobbin: Launch screen glossary](https://mobbin.com/glossary/launch-screen)
- [React Native blog: Twitter animation](https://reactnative.dev/blog/2018/01/18/implementing-twitters-app-loading-animation-in-react-native)
