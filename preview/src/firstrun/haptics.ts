import { NativeBridge } from "../lib/nativeBridge";

/** Importance-scaled haptics through the existing shell bridge ({type:"haptic"}).
 *  The shell maps: success/warning/error → UINotificationFeedbackGenerator,
 *  light/medium → UIImpactFeedbackGenerator, anything else → selection.
 *  Shells that predate "medium" fall back to selection (harmless). */
export type HapticStyle = "selection" | "light" | "medium" | "success" | "warning";
export function tap(style: HapticStyle) {
  try { if (NativeBridge.available) NativeBridge.post({ type: "haptic", style }); } catch { /* not bridged */ }
}
