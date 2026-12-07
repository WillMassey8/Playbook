// Design preview harness for LimitPaywallSheet. Not part of the production
// build (vite builds index.html only). Open /design-limit-paywall.html
// (?plan=weekly for the weekly-selected state).
import { createRoot } from "react-dom/client";
import LimitPaywallSheet from "../LimitPaywallSheet";
import feedBg from "./feed-bg.jpg";

const plan = new URLSearchParams(location.search).get("plan") === "weekly" ? "weekly" : "annual";
const noop = () => {};

createRoot(document.getElementById("root")!).render(
  <div style={{ position: "fixed", inset: 0, background: "#0B2414" }}>
    <img src={feedBg} alt="" style={{ width: "100%", height: "100%", objectFit: "cover", objectPosition: "top" }} />
    <LimitPaywallSheet used={5} limit={5} initialPlan={plan}
      onSubscribe={noop} onKeepBrowsing={noop} onRestore={noop} onTerms={noop} onPrivacy={noop} />
  </div>,
);
