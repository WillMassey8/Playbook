/**
 * App-wide tap haptics. Every tap on something tappable gets feedback; screens that
 * already call haptic() themselves (Continue, success moments…) win, everything else
 * falls through to a default scaled by what was tapped:
 *   chips / rows / toggles / tabs / checkboxes  → selection
 *   icon + secondary buttons                    → light
 *   big full-width buttons (primary CTAs)       → medium
 * Any element can override with data-haptic="selection|light|soft|medium|rigid|heavy|success|none".
 */
import { haptic, hapticPrepare, lastHaptic, type HapticStyle } from "./nativeBridge";

const TAPPABLE = 'button, a[href], [role="button"], [role="radio"], [role="checkbox"], [role="switch"], [role="tab"], [role="menuitem"], [role="option"], input[type="checkbox"], input[type="radio"], summary, label[for], [data-tap]';

function styleFor(el: HTMLElement): HapticStyle | null {
  const forced = el.closest<HTMLElement>("[data-haptic]")?.dataset.haptic;
  if (forced === "none") return null;
  if (forced) return forced as HapticStyle;
  const role = el.getAttribute("role");
  if (role === "radio" || role === "checkbox" || role === "switch" || role === "tab" || role === "option" || role === "menuitem") return "selection";
  if (el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio")) return "selection";
  const r = el.getBoundingClientRect();
  if (r.width >= 240 && r.height >= 48) return "medium"; // full-width primary button
  if (r.width >= 120 && r.height >= 44) return "light";
  return "selection";
}

let installed = false;
export function installGlobalHaptics(): void {
  if (installed || typeof document === "undefined") return;
  installed = true;
  const target = (e: Event): HTMLElement | null => {
    const t = e.target as Element | null;
    const el = t?.closest?.(TAPPABLE) as HTMLElement | null;
    if (!el || (el as HTMLButtonElement).disabled || el.getAttribute("aria-disabled") === "true") return null;
    return el;
  };
  // Touch-down warms the engine (no first-tap latency or dropped tick).
  document.addEventListener("pointerdown", e => { if (target(e)) hapticPrepare(); }, { capture: true, passive: true });
  // Click handlers run synchronously inside dispatch; after them (timeout 0) we know whether the screen already fired its own haptic.
  document.addEventListener("click", e => {
    const el = target(e);
    if (!el) return;
    const t0 = Date.now();
    window.setTimeout(() => {
      if (lastHaptic() >= t0 - 4) return; // the tap handler already played one
      const s = styleFor(el);
      if (s) haptic(s);
    }, 0);
  }, { capture: true, passive: true });
}
