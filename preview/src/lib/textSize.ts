// Item 10 (ease of use): follow the iPhone's Text Size setting (Settings > Display &
// Brightness > Text Size, or Accessibility > Larger Text).
// The app styles text in fixed px, so instead of rewriting every size we scale text
// with WebKit's -webkit-text-size-adjust. Layout boxes keep their size; only text grows.
// Source of the scale, in order:
//   1. window.__pbShell.textScale (shell build 13+, from UIFontMetrics for .body) and
//      the "pb-text-size" event the shell fires when the setting changes;
//   2. otherwise, iOS WebKit's `font: -apple-system-body`, which follows Dynamic Type.
// We only ever enlarge (never shrink below the design) and cap at 135% so screens
// built for a phone still fit.
const BASE_BODY_PX = 17;
const MAX_SCALE = 1.35;

function clamp(n: number): number {
  if (!isFinite(n) || n <= 0) return 1;
  return Math.min(MAX_SCALE, Math.max(1, n));
}

function measureSystemBody(): number | null {
  if (typeof document === "undefined" || !document.body) return null;
  const probe = document.createElement("span");
  probe.style.cssText = "position:absolute;visibility:hidden;pointer-events:none;font:-apple-system-body";
  probe.textContent = "A";
  document.body.appendChild(probe);
  const px = parseFloat(getComputedStyle(probe).fontSize);
  probe.remove();
  // Off iOS the keyword is unknown and the probe inherits the body size; ignore that.
  if (!isFinite(px) || probe.style.font === "") return null;
  return px / BASE_BODY_PX;
}

export function currentTextScale(): number {
  const shell = (window as unknown as { __pbShell?: { textScale?: number } }).__pbShell;
  if (shell && typeof shell.textScale === "number") return clamp(shell.textScale);
  return clamp(measureSystemBody() ?? 1);
}

export function applyTextScale(scale: number = currentTextScale()): void {
  const pct = `${Math.round(clamp(scale) * 100)}%`;
  const s = document.documentElement.style as CSSStyleDeclaration & { webkitTextSizeAdjust?: string };
  s.setProperty("-webkit-text-size-adjust", pct);
  s.setProperty("text-size-adjust", pct);
  document.documentElement.dataset.pbTextScale = pct;
}

export function initTextSize(): void {
  if (typeof window === "undefined") return;
  applyTextScale();
  window.addEventListener("pb-text-size", (e) => {
    const d = (e as CustomEvent<{ scale?: number }>).detail;
    applyTextScale(typeof d?.scale === "number" ? d.scale : currentTextScale());
  });
  // Coming back from Settings: re-read (covers shells without the event).
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") applyTextScale();
  });
}
