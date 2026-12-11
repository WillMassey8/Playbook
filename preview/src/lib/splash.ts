/**
 * Native launch splash → first web screen hand-off (shell 1.0.2 build 19+, cap "splashHandoff").
 *
 * Shell side: the native splash overlay stays up until the web says the first real screen is
 * painted ({type:"webReady"}); then it iris-reveals the page and calls window.__pbSplashRelease(),
 * which fades the welcome content in (Cal AI hand-off: logo out ≈0.07 s, welcome content in
 * ≈0.20 s ease-out). Older shells have no cap: nothing is held, nothing is posted.
 */
import { NativeBridge, shellCan } from "./nativeBridge";

type W = Window & { __pbSplashRelease?: () => void };

export function splashHandoffSupported(): boolean {
  return typeof window !== "undefined" && NativeBridge.available && shellCan("splashHandoff");
}

/** The first real screen has painted: fonts + the welcome poster are decoded and two frames have run. */
export async function whenFirstScreenPainted(posterUrls: string[] = []): Promise<void> {
  const cap = (p: Promise<unknown>, ms: number) => Promise.race([p.catch(() => {}), new Promise(r => setTimeout(r, ms))]);
  try {
    const fonts = (document as unknown as { fonts?: { ready: Promise<unknown> } }).fonts;
    if (fonts) await cap(fonts.ready, 1200);
    await Promise.all(posterUrls.map(u => cap(new Promise<void>(res => {
      const im = new Image(); im.onload = () => { void (im.decode?.() ?? Promise.resolve()).catch(() => {}).finally(res); }; im.onerror = () => res(); im.src = u;
    }), 1200)));
  } catch { /* never block the splash on this */ }
  await new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r())));
}

let signalled = false;
/** Tell the shell the first screen is ready (once). No-op on old shells and in the browser. */
export function signalWebReady(posterUrls: string[] = []): void {
  if (signalled || !splashHandoffSupported()) return;
  signalled = true;
  void whenFirstScreenPainted(posterUrls).then(() => { NativeBridge.post({ type: "webReady" }); });
}

/** Release the welcome fade-in (also called by the shell; a timer in index.html is the safety net). */
export function releaseSplashHold(): void {
  try { document.documentElement.removeAttribute("data-pb-splash"); } catch { /* ignore */ }
}
export function installSplashRelease(): void {
  (window as W).__pbSplashRelease = releaseSplashHold;
}
