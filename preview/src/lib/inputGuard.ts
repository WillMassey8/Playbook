/**
 * iOS zooms the page when a focused input's font is under 16 px (and then leaves it zoomed / shifted).
 * Every input, textarea and select is kept at ≥ 16 px: a MutationObserver lifts any smaller one,
 * so a future field can't reintroduce the website-style zoom. Also pins the viewport against focus zoom.
 */
import { NativeBridge, shellCan } from "./nativeBridge";

const SEL = "input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=hidden]), textarea, select";

function lift(el: Element) {
  const h = el as HTMLElement;
  const px = parseFloat(getComputedStyle(h).fontSize);
  if (px && px < 16) h.style.setProperty("font-size", "16px", "important");
}
function scan(root: ParentNode) { root.querySelectorAll(SEL).forEach(lift); }

export function installInputGuard(): void {
  if (typeof document === "undefined") return;
  const meta = document.querySelector('meta[name="viewport"]');
  if (meta && !/maximum-scale/.test(meta.getAttribute("content") ?? "")) meta.setAttribute("content", (meta.getAttribute("content") ?? "") + ", maximum-scale=1");
  const run = () => scan(document);
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", run); else run();
  new MutationObserver(muts => {
    for (const m of muts) m.addedNodes.forEach(n => {
      if (!(n instanceof Element)) return;
      if (n.matches(SEL)) lift(n);
      scan(n);
    });
  }).observe(document.documentElement, { childList: true, subtree: true });
  // Focus is the last chance (a field restyled after mount).
  document.addEventListener("focusin", e => {
    const t = e.target as Element | null;
    if (!t?.matches?.(SEL)) return;
    lift(t);
    // Tell the shell where the field sits so it can keep the page still while the keyboard rises (shell build 19+, cap "pageLock").
    if (NativeBridge.available && shellCan("pageLock")) NativeBridge.post({ type: "inputFocus", bottom: t.getBoundingClientRect().bottom });
  }, true);
  document.addEventListener("focusout", e => {
    if ((e.target as Element | null)?.matches?.(SEL) && NativeBridge.available && shellCan("pageLock")) NativeBridge.post({ type: "inputBlur" });
  }, true);
}
