import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import "./simulator.css";
import App from "./App";
import { supabase } from "./lib/supabase";
import { initAnalytics } from "./lib/analytics";
import { initTextSize } from "./lib/textSize";
import { installGlobalHaptics } from "./lib/haptics";
import { installInputGuard } from "./lib/inputGuard";

// PostHog: skipped on dev / preview / automated runs (see lib/analytics.ts).
initAnalytics(supabase);
// Follow the iPhone Text Size setting (ease-of-use item 10).
initTextSize();
// A haptic on every tap, app-wide (scaled by what was tapped), and no input ever small enough to make iOS zoom.
installGlobalHaptics();
installInputGuard();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
