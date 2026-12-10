import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import "./simulator.css";
import App from "./App";
import { supabase } from "./lib/supabase";
import { initAnalytics } from "./lib/analytics";
import { initTextSize } from "./lib/textSize";

// PostHog: skipped on dev / preview / automated runs (see lib/analytics.ts).
initAnalytics(supabase);
// Follow the iPhone Text Size setting (ease-of-use item 10).
initTextSize();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
