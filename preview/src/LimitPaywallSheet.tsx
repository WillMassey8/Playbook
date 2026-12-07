/**
 * LimitPaywallSheet (v2, "sleek") — the sheet a free coach sees after 5
 * combined free actions (saves into the playbook + shares). DESIGN ONLY: not
 * wired into App.tsx. Wire it on the trigger branch with:
 *
 *   <LimitPaywallSheet
 *     annualPrice={nativePrice("annual", "$49.99")}
 *     weeklyPrice={nativePrice("weekly", "$4.99")}
 *     busy={busy}
 *     onSubscribe={(plan) => NativeBridge.purchase(plan)}
 *     onKeepBrowsing={close}
 *     onRestore={() => NativeBridge.restore()}
 *     onTerms={() => openExternal(LEGAL_URLS.terms)}
 *     onPrivacy={() => openExternal(LEGAL_URLS.privacy)} />
 *
 * v2 is sized from measured references (see design-notes/limit-paywall-research-v2.md):
 * Asana / Headspace / Evernote / Todoist / Linear / Superlist. 6 groups,
 * 24pt between groups, 26/16 headline-to-body, 56pt pill CTA, ~half-height
 * sheet, one accent (burnt orange) used only on the CTA and the save tag.
 * v3: the Yearly row also shows its monthly equivalent ("Just $4.17/month"),
 * derived from the StoreKit yearly price (Headspace "($5.83/mo)", Todoist
 * "That's $5 / mo"). $49.99 / year stays the billed price.
 * Rules: every tap target >= 44pt, every text >= 15px, never a per-week
 * breakdown of the yearly price.
 */
import { useState, type CSSProperties } from "react";
import { monthlyFromYearly } from "./lib/price";

export type LimitPlan = "annual" | "weekly";

const C = {
  chalk: "#F3F8F1",
  ink: "#0B2414",
  ash: "#3E5A47",
  rust: "#B84400",
  white: "#FFFFFF",
  hairline: "rgba(11,36,20,0.14)",
  serif: "'Playfair Display', Georgia, serif",
  sans: "'Inter', system-ui, -apple-system, sans-serif",
};

export interface LimitPaywallSheetProps {
  annualPrice?: string;
  weeklyPrice?: string;
  initialPlan?: LimitPlan;
  busy?: boolean;
  onSubscribe: (plan: LimitPlan) => void;
  onKeepBrowsing: () => void;
  onRestore: () => void;
  onTerms: () => void;
  onPrivacy: () => void;
}

function PlanRow({ id, name, price, per, tag, sub, selected, onSelect }: {
  id: LimitPlan; name: string; price: string; per: string; tag?: string; sub?: string;
  selected: LimitPlan; onSelect: (p: LimitPlan) => void;
}) {
  const on = selected === id;
  return (
    <button type="button" role="radio" aria-checked={on} data-plan={id} onClick={() => onSelect(id)}
      style={{
        width: "100%", height: 64, display: "flex", alignItems: "center", gap: 12,
        padding: "0 16px", borderRadius: 14, cursor: "pointer", textAlign: "left",
        background: C.white, fontFamily: C.sans, boxSizing: "border-box",
        border: on ? `2px solid ${C.ink}` : `1px solid ${C.hairline}`,
        margin: on ? 0 : "1px 0",
      }}>
      <span aria-hidden="true" style={{
        width: 20, height: 20, borderRadius: 10, flex: "none", boxSizing: "border-box",
        border: on ? `6px solid ${C.ink}` : `1.5px solid ${C.hairline}`,
      }} />
      <span style={{ fontSize: 17, fontWeight: 600, color: C.ink }}>{name}</span>
      {tag && (
        <span style={{ fontSize: 15, fontWeight: 600, color: C.rust }}>{tag}</span>
      )}
      <span style={{ marginLeft: "auto", textAlign: "right", whiteSpace: "nowrap" }}>
        <span style={{ display: "block", fontSize: 17, fontWeight: 600, color: C.ink }}>
          {price}<span style={{ fontWeight: 400, color: C.ash }}> / {per}</span>
        </span>
        {sub && <span data-testid={`lp-${id}-sub`} style={{ display: "block", marginTop: 2, fontSize: 15, color: C.ash }}>{sub}</span>}
      </span>
    </button>
  );
}

export default function LimitPaywallSheet({
  annualPrice = "$49.99", weeklyPrice = "$4.99", initialPlan = "annual", busy = false,
  onSubscribe, onKeepBrowsing, onRestore, onTerms, onPrivacy,
}: LimitPaywallSheetProps) {
  const [plan, setPlan] = useState<LimitPlan>(initialPlan);

  const quiet: CSSProperties = {
    minHeight: 44, minWidth: 44, padding: "0 8px", background: "none", border: "none",
    color: C.ash, fontSize: 15, fontFamily: C.sans, cursor: "pointer",
  };

  return (
    <div data-testid="limit-paywall" role="dialog" aria-modal="true" aria-labelledby="lp-title"
      style={{ position: "fixed", inset: 0, zIndex: 400, display: "flex", flexDirection: "column",
        justifyContent: "flex-end", background: "rgba(11,36,20,0.5)" }}
      onClick={onKeepBrowsing}>
      <div data-testid="lp-sheet" onClick={(e) => e.stopPropagation()} style={{
        background: C.chalk, borderRadius: "28px 28px 0 0", maxHeight: "92vh", overflowY: "auto",
        padding: "8px 24px calc(8px + env(safe-area-inset-bottom))", fontFamily: C.sans, color: C.ink,
      }}>
        <div aria-hidden="true" style={{ width: 36, height: 5, borderRadius: 3, background: C.hairline, margin: "0 auto" }} />

        <h2 id="lp-title" style={{ margin: "28px 0 0", fontFamily: C.serif, fontWeight: 500, fontSize: 26,
          lineHeight: 1.2, letterSpacing: "-0.01em", textAlign: "center" }}>
          You’ve hit your free limit
        </h2>
        <p style={{ margin: "8px auto 0", maxWidth: 300, fontSize: 16, lineHeight: 1.45, color: C.ash, textAlign: "center" }}>
          Keep watching the feed for free. Upgrade to save more plays.
        </p>

        <div role="radiogroup" aria-label="Choose a plan" style={{ marginTop: 24, display: "flex", flexDirection: "column", gap: 10 }}>
          <PlanRow id="annual" name="Yearly" tag="Save 81%" price={annualPrice} per="year"
            sub={`Just ${monthlyFromYearly(annualPrice)}/month`} selected={plan} onSelect={setPlan} />
          <PlanRow id="weekly" name="Weekly" price={weeklyPrice} per="week" selected={plan} onSelect={setPlan} />
        </div>

        <button type="button" data-testid="lp-subscribe" disabled={busy} onClick={() => onSubscribe(plan)} style={{
          width: "100%", height: 56, marginTop: 24, borderRadius: 28, border: "none", cursor: "pointer",
          background: C.rust, color: C.white, fontSize: 17, fontWeight: 600, fontFamily: C.sans,
          opacity: busy ? 0.7 : 1 }}>
          {busy ? "Opening App Store…" : "Upgrade"}
        </button>
        <div style={{ marginTop: 8, textAlign: "center", fontSize: 15, color: C.ash }}>
          Renews automatically. Cancel anytime.
        </div>

        <button type="button" data-testid="lp-keep-browsing" onClick={onKeepBrowsing}
          style={{ ...quiet, display: "block", width: "100%", marginTop: 8, color: C.ink, fontSize: 16, fontWeight: 600 }}>
          Keep browsing
        </button>

        <div style={{ display: "flex", justifyContent: "center", gap: 4 }}>
          <button type="button" onClick={onRestore} style={quiet}>Restore</button>
          <button type="button" onClick={onTerms} style={quiet}>Terms</button>
          <button type="button" onClick={onPrivacy} style={quiet}>Privacy</button>
        </div>
      </div>
    </div>
  );
}
