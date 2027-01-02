import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import "./simulator.css";
import App from "./App";
import ShareSetupMirror from "./ShareSetupMirror";
import { supabase } from "./lib/supabase";
import { warmFeedPool } from "./lib/plays";
import { initAnalytics } from "./lib/analytics";
import { initSignupGateExperiment } from "./lib/signupGateExperiment";
import { initStaffInviteExperiment } from "./lib/staffInviteExperiment";
import { initTextSize } from "./lib/textSize";
import { installGlobalHaptics } from "./lib/haptics";
import { installInputGuard } from "./lib/inputGuard";

// PostHog: skipped on dev / preview / automated runs (see lib/analytics.ts).
// Start fetching the public play feed immediately in parallel with React boot.
warmFeedPool(1000);
initAnalytics(supabase);
const signupGateReady = initSignupGateExperiment();
// PLA-79 (staged): fetch the staff invite step flag early; missing flag = control.
initStaffInviteExperiment();
// Follow the iPhone Text Size setting (ease-of-use item 10).
initTextSize();
// A haptic on every tap, app-wide (scaled by what was tapped), and no input ever small enough to make iOS zoom.
installGlobalHaptics();
installInputGuard();

// PLA-42: /?preview=share-setup renders the web mirror of the native share-bar setup sheet (review / QA only).
const mirror = typeof window !== "undefined" && new URLSearchParams(window.location.search).get("preview") === "share-setup";
void signupGateReady.then(() => {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      {mirror ? <ShareSetupMirror /> : <App />}
    </StrictMode>
  );
});

// PLA-58: offline fallback page only (see public/sw.js). Page loads stay network-first.
if (typeof window !== "undefined" && "serviceWorker" in navigator
    && (window.location.protocol === "https:" || /^(localhost|127\.0\.0\.1)$/.test(window.location.hostname))) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => { /* offline fallback is optional */ });
  });
}
