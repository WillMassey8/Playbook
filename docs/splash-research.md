# Animated Splash Screen Research

This document analyzes how well-known iOS apps implement animated launch/splash screens, with recommendations for PlaySave.

## Background: iOS Launch Screen Architecture

iOS apps have two distinct phases:
1. **Static Launch Screen** — OS-rendered from `LaunchScreen.storyboard` or Info.plist configuration while the app binary loads. Cannot contain code or animations.
2. **In-App Animated View** — SwiftUI/UIKit view shown immediately after launch, overlaying the first real screen. This is where animation happens.

The key challenge is ensuring a **seamless handoff**: the static launch screen and animated view must be pixel-identical at the moment of transition, so users perceive one continuous experience.

---

## App Analysis

### 1. Twitter/X — Logo Zoom Reveal

**Animation:** The Twitter bird logo starts centered, then scales up dramatically (5-8×) while fading out, revealing the feed beneath it.

**Technical Implementation:**
- **Static Launch Screen:** White background with centered bird logo at 1× scale
- **In-App View:** Identical layout. On appear, the logo scales up with `.spring()` timing while opacity fades to 0
- **Technique:** Pure SwiftUI/Core Animation — `.scaleEffect()` + `.opacity()` with `withAnimation`
- **Duration:** ~0.6-0.8 seconds
- **Mask Reveal:** The logo acts as an expanding mask, creating a "zoom through" effect where content appears to emerge from behind it
- **Haptics:** None during animation

**Code Pattern:**
```swift
Image("TwitterBird")
    .scaleEffect(animating ? 20 : 1)
    .opacity(animating ? 0 : 1)
    .animation(.spring(duration: 0.6), value: animating)
```

**Key Insight:** The zoom is intentionally oversized — logo scales far beyond screen bounds, creating an immersive "diving in" sensation.

---

### 2. Duolingo — Character Animation with Lottie

**Animation:** Duo the owl performs a brief celebratory animation (wave, bounce, or themed motion), then screen transitions to home.

**Technical Implementation:**
- **Static Launch Screen:** Green background with Duo at neutral pose
- **In-App View:** Same background/position, but Duo is now a Lottie animation
- **Technique:** Lottie (After Effects → JSON animation). Falls back to static image if Lottie fails to load.
- **Duration:** ~1.5-2 seconds (longer than most, but entertaining)
- **Transition:** Crossfade to main UI

**Why Lottie:**
- Complex character animations (skeletal rigs, squash/stretch) are impractical in Core Animation
- Asset designers work in After Effects; Lottie is their native export
- Small file size (~30-100KB for a 2-second animation)

**Haptics:** Light tap when animation completes

**Key Insight:** Duolingo's animation reinforces brand personality. The owl is a mascot — movement brings it to life.

---

### 3. Airbnb — Logo Morph with Mask Reveal

**Animation:** The Airbnb "Bélo" logo draws in (like a pen stroke), expands as a mask to reveal a full-bleed image, then transitions to search.

**Technical Implementation:**
- **Static Launch Screen:** Coral/pink background with completed logo
- **In-App View:** 
  1. Logo path animates using `.trim(from:to:)` on a `Path` (stroke animation)
  2. Logo shape expands as a `.mask()` over a background image
  3. Final scale-out transition
- **Technique:** Pure Core Animation / SwiftUI `Path` animation
- **Duration:** ~1.2 seconds total
- **Complexity:** Moderate — requires the logo as vector paths, not raster image

**Code Pattern:**
```swift
Path { ... }  // Bélo shape
    .trim(from: 0, to: trimEnd)
    .stroke(style: StrokeStyle(lineWidth: 3, lineCap: .round))
    .animation(.easeInOut(duration: 0.5), value: trimEnd)
```

**Key Insight:** Path drawing animations feel premium and intentional. They work best for logos with continuous, drawable strokes.

---

### 4. Netflix — Simple Zoom with Sound

**Animation:** "N" ribbon logo scales up slightly with a subtle glow/pulse, accompanied by the iconic "ta-dum" sound.

**Technical Implementation:**
- **Static Launch Screen:** Black background with red "N" logo
- **In-App View:** Logo pulses (scale 1.0 → 1.05 → 1.0) with glow animation
- **Technique:** Native SwiftUI — `.scaleEffect()` + `.shadow()` radius animation
- **Duration:** ~0.8 seconds (feels instant)
- **Sound:** Critical to the experience — the audio cue is the actual "event"

**Key Insight:** Netflix prioritizes speed over spectacle. The animation exists to cover loading time, not to entertain. Sound carries the brand moment.

**Haptics:** Medium impact haptic synchronized with the "ta-dum"

---

## Technique Comparison

| App | Animation Technique | Duration | Complexity | Dependencies |
|-----|-------------------|----------|------------|--------------|
| Twitter/X | SwiftUI scale + opacity | 0.6-0.8s | Low | None |
| Duolingo | Lottie (JSON) | 1.5-2s | Medium | lottie-ios (~2MB) |
| Airbnb | SwiftUI Path trim + mask | 1.2s | Medium-High | None |
| Netflix | SwiftUI scale + shadow | 0.8s | Low | None |

---

## Recommendation for PlaySave

### Preferred Approach: Native SwiftUI with Path Animation

**Rationale:**
1. **No new dependencies** — PlaySave already uses pure SwiftUI; adding Lottie (2MB) for a 1-second animation is overkill
2. **Football/playbook theme opportunity** — A play route being drawn (like a coach's whiteboard) is unique and on-brand
3. **Performance** — Native animations are hardware-accelerated and never stutter
4. **Accessibility** — Easy to respect Reduce Motion preferences

### Proposed Animation Concept: "Play Route Draw"

1. **Static Launch Screen:** Dark background (`pbBackground`) with a stylized "play diagram" logo at center — could be the film stack icon or a custom football play symbol
2. **Animated Sequence (1-1.2s total):**
   - 0-0.4s: A route line draws from center outward (like X's and O's on a whiteboard)
   - 0.4-0.8s: Logo scales up slightly (1.0 → 1.1) with a subtle glow in `pbGreen`
   - 0.8-1.0s: Logo mask expands to reveal the underlying view
3. **Fallback:** If `accessibilityReduceMotion` is true, skip to immediate crossfade

### Technical Requirements

1. **Create a LaunchScreen configuration** in Info.plist (or storyboard) with matching background color
2. **SplashView.swift** — Overlay view that runs animation then removes itself
3. **Logo as Path** — Convert the film stack / playbook icon to a drawable `SwiftUI.Path` for stroke animation
4. **State management** — Track `hasShownSplash` in `AppStorage` to skip/shorten on warm launches

### Code Architecture

```swift
// PlaybookApp.swift
@main
struct PlaybookApp: App {
    @State private var showSplash = true
    
    var body: some Scene {
        WindowGroup {
            ZStack {
                RootView(...)
                if showSplash {
                    SplashView(onComplete: { showSplash = false })
                }
            }
        }
    }
}
```

---

## Accessibility Considerations

All analyzed apps handle Reduce Motion:

| App | Reduce Motion Behavior |
|-----|----------------------|
| Twitter | Instant crossfade, no scale |
| Duolingo | Static owl, quick fade |
| Airbnb | Logo appears complete, fade to content |
| Netflix | Logo appears, no pulse, quick transition |

**PlaySave should:** Check `UIAccessibility.isReduceMotionEnabled` and show a simple 0.3s opacity fade when true.

---

## References

- [Apple HIG: Launch Screens](https://developer.apple.com/design/human-interface-guidelines/launching)
- [lottie-ios](https://github.com/airbnb/lottie-ios) — Airbnb's animation library
- [SwiftUI Path Animations](https://developer.apple.com/documentation/swiftui/path)
- WWDC 2019: "What's New in iOS Design" (launch screen best practices)
