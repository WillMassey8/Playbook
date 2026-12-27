import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import "./simulator.css";
import App from "./App";
import ShareSetupMirror from "./ShareSetupMirror";
import { supabase } from "./lib/supabase";
import { warmFeedPool } from "./lib/plays";
import { hydrateNextOpenMedia } from "./lib/feedPreload";
import { initAnalytics } from "./lib/analytics";
import { initTextSize } from "./lib/textSize";
import { installGlobalHaptics } from "./lib/haptics";
import { installInputGuard } from "./lib/inputGuard";

// PostHog: skipped on dev / preview / automated runs (see lib/analytics.ts).
// Start fetching the public play feed immediately in parallel with React boot.
warmFeedPool(1000);
initAnalytics(supabase);
// Follow the iPhone Text Size setting (ease-of-use item 10).
initTextSize();
// A haptic on every tap, app-wide (scaled by what was tapped), and no input ever small enough to make iOS zoom.
installGlobalHaptics();
installInputGuard();

// PLA-63: Hydrate persisted next-open poster + 720p video blobs from Cache API
// before the first paint (0ms on cold open; ~5-15ms on reopen, capped at 60ms).
const nextOpenHydration = hydrateNextOpenMedia();

// PLA-42: /?preview=share-setup renders the web mirror of the native share-bar setup sheet (review / QA only).
const mirror = typeof window !== "undefined" && new URLSearchParams(window.location.search).get("preview") === "share-setup";
const mountApp = () => {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      {mirror ? <ShareSetupMirror /> : <App />}
    </StrictMode>
  );
};
void Promise.race([nextOpenHydration, new Promise<void>(r => setTimeout(r, 60))]).then(mountApp);

// PLA-58: offline fallback page only (see public/sw.js). Page loads stay network-first.
if (typeof window !== "undefined" && "serviceWorker" in navigator
    && (window.location.protocol === "https:" || /^(localhost|127\.0\.0\.1)$/.test(window.location.hostname))) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => { /* offline fallback is optional */ });
  });
}
