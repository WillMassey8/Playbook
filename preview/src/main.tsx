import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import "./simulator.css";
import App from "./App";
import { supabase } from "./lib/supabase";
import { initAnalytics } from "./lib/analytics";

// PostHog: skipped on dev / preview / automated runs (see lib/analytics.ts).
initAnalytics(supabase);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
