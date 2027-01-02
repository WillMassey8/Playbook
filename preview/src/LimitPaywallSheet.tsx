/**
 * LimitPaywallSheet — shown when the free limit (5 combined saves or shares)
 * is reached.
 *
 * Standing rules:
 *  - Shows ONLY Yearly $49.99 (pre-selected, "Save 81%") and Weekly $4.99 (no trial).
 *  - NEVER shows a weekly or monthly breakdown of the annual price.
 *  - Top-left X opens the honest free-plan confirmation sheet (no discount exit offers).
 *  - Promo code redemption (Apple offer codes) reachable via footer link.
 */
import { useState, type CSSProperties } from "react";
import { useCoachName } from "./lib/coachName";
import { haptic, offerCodeRedeemUrl, openExternal, typingHaptic } from "./lib/nativeBridge";
import { track } from "./lib/analytics";

export type LimitPlan = "annual" | "weekly";

const C = {
  chalk: "#F3F8F1",
  ink: "#0B2414",
  ash: "#3E5A47",
  rust: "#B84400",
  field: "#1A7338",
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
  /** PLA-80: StoreKit prices not delivered yet → show loading and block the tap. */
  ctaLoading?: boolean;
  /** PLA-80: prices never arrived → label the button "Try again". */
  ctaRetry?: boolean;
  /** PLA-80: short message under the button after a failed purchase or a load timeout. */
  statusNote?: string | null;
  onSelectPlan?: (p: LimitPlan) => void;
  onSubscribe: (plan: LimitPlan) => void;
  onKeepBrowsing: () => void;
  onRestore: () => void;
  onTerms: () => void;
  onPrivacy: () => void;
}

function PlanRow({ id, name, price, per, tag, selected, onSelect }: {
  id: LimitPlan; name: string; price: string; per: string; tag?: string;
  selected: LimitPlan; onSelect: (p: LimitPlan) => void;
}) {
  const on = selected === id;
  return (
    <button type="button" role="radio" aria-checked={on} data-testid={`lp-plan-${id}`}
      onClick={() => { haptic("selection"); onSelect(id); }}
      style={{
        width: "100%", minHeight: 62, padding: "12px 18px", borderRadius: 14, cursor: "pointer",
        display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12,
        background: C.white, color: C.ink, fontFamily: C.sans, textAlign: "left",
        border: on ? `2px solid ${C.ink}` : `1px solid ${C.hairline}`,
      }}>
      <span style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <span aria-hidden="true" style={{
          width: 20, height: 20, borderRadius: 10, boxSizing: "border-box", flexShrink: 0,
          border: on ? `6px solid ${C.ink}` : `1.5px solid ${C.hairline}`,
        }} />
        <span style={{ fontSize: 17, fontWeight: 600 }}>{name}</span>
        {tag && (
          <span style={{
            fontSize: 13, fontWeight: 600, color: C.rust,
            background: "rgba(184,68,0,0.10)", borderRadius: 999, padding: "3px 9px",
          }}>{tag}</span>
        )}
      </span>
      <span style={{ fontSize: 17, fontWeight: 700, whiteSpace: "nowrap" }}>
        {price}<span style={{ fontWeight: 400, color: C.ash }}>/{per}</span>
      </span>
    </button>
  );
}

export default function LimitPaywallSheet({
  annualPrice = "$49.99", weeklyPrice = "$4.99", initialPlan = "annual", busy = false,
  ctaLoading = false, ctaRetry = false, statusNote = null,
  onSubscribe, onKeepBrowsing, onRestore, onTerms, onPrivacy, onSelectPlan,
}: LimitPaywallSheetProps) {
  const { label: coach } = useCoachName();
  const [plan, setPlanState] = useState<LimitPlan>(initialPlan);
  const [freeConfirm, setFreeConfirm] = useState(false);
  const [promoOpen, setPromoOpen] = useState(false);
  const [promoCode, setPromoCode] = useState("");
  const setPlan = (p: LimitPlan) => { if (p !== plan) onSelectPlan?.(p); setPlanState(p); };

  const quiet: CSSProperties = {
    minHeight: 44, minWidth: 44, padding: "0 8px", background: "none", border: "none",
    color: C.ash, fontSize: 14, fontFamily: C.sans, cursor: "pointer",
  };

  const openFreeConfirm = () => {
    haptic("selection");
    track("paywall_close_tapped", { source: "limit" });
    setFreeConfirm(true);
  };

  const redeemPromo = () => {
    const code = promoCode.trim().toUpperCase();
    if (!code) return;
    haptic("medium");
    track("promo_code_applied", { code, source: "limit_paywall" });
    openExternal(offerCodeRedeemUrl(code));
  };

  return (
    <div data-testid="limit-paywall" role="dialog" aria-modal="true" aria-labelledby="lp-title"
      style={{ position: "fixed", inset: 0, zIndex: 400, display: "flex", flexDirection: "column",
        justifyContent: "flex-end", background: "rgba(11,36,20,0.52)" }}
      onClick={openFreeConfirm}>
      <div data-testid="lp-sheet" onClick={(e) => e.stopPropagation()} style={{
        background: C.chalk, borderRadius: "28px 28px 0 0", maxHeight: "92vh", overflowY: "auto",
        padding: "10px 24px calc(12px + env(safe-area-inset-bottom))", fontFamily: C.sans, color: C.ink,
        position: "relative",
      }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 4 }}>
          <button
            type="button"
            data-testid="lp-close"
            aria-label="Close"
            onClick={openFreeConfirm}
            style={{
              width: 38, height: 38, borderRadius: 19, border: "none",
              background: "rgba(11,36,20,0.08)", color: C.ink,
              display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer",
            }}
          >
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
              <path d="M3.5 3.5L12.5 12.5M12.5 3.5L3.5 12.5" stroke={C.ink} strokeWidth="1.9" strokeLinecap="round" />
            </svg>
          </button>
          <div aria-hidden="true" style={{ width: 36, height: 5, borderRadius: 3, background: C.hairline }} />
          <div style={{ width: 38 }} />
        </div>

        <h2 id="lp-title" style={{ margin: "14px 0 0", fontFamily: C.serif, fontWeight: 500, fontSize: 26,
          lineHeight: 1.2, letterSpacing: "-0.01em", textAlign: "center" }}>
          You’ve hit your free limit
        </h2>
        <p style={{ margin: "8px auto 0", maxWidth: 300, fontSize: 16, lineHeight: 1.45, color: C.ash, textAlign: "center" }}>
          {coach}, keep watching the feed for free. Upgrade to save and share unlimited plays.
        </p>

        <div role="radiogroup" aria-label="Choose a plan" style={{ marginTop: 22, display: "flex", flexDirection: "column", gap: 10 }}>
          <PlanRow id="annual" name="Yearly" tag="Save 81%" price={annualPrice} per="year" selected={plan} onSelect={setPlan} />
          <PlanRow id="weekly" name="Weekly" price={weeklyPrice} per="week" selected={plan} onSelect={setPlan} />
        </div>

        <button type="button" data-testid="lp-subscribe" disabled={busy || ctaLoading}
          onClick={() => { if (ctaLoading) return; haptic("medium"); onSubscribe(plan); }}
          style={{
            width: "100%", height: 56, marginTop: 22, borderRadius: 28, border: "none", cursor: "pointer",
            background: C.rust, color: C.white, fontSize: 17, fontWeight: 600, fontFamily: C.sans,
            opacity: busy || ctaLoading ? 0.7 : 1 }}>
          {busy ? "Opening App Store…" : ctaLoading ? "Loading App Store…" : ctaRetry ? "Try again" : "Upgrade"}
        </button>
        {statusNote && (
          <div role="status" data-testid="lp-purchase-note" style={{ marginTop: 8, textAlign: "center", fontSize: 14, color: C.ash }}>{statusNote}</div>
        )}
        <div style={{ marginTop: 8, textAlign: "center", fontSize: 14, color: C.ash }}>
          Renews automatically. Cancel anytime.
        </div>

        {promoOpen && (
          <div data-testid="lp-promo-box" style={{ marginTop: 14, display: "flex", gap: 8 }}>
            <input
              data-testid="lp-promo-input"
              type="text"
              value={promoCode}
              maxLength={24}
              placeholder="Enter promo code"
              onChange={(e) => {
                typingHaptic();
                setPromoCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""));
              }}
              style={{
                flex: 1, height: 46, padding: "0 14px", borderRadius: 12,
                border: `1.5px solid ${C.hairline}`, background: C.white, color: C.ink,
                fontSize: 16, fontFamily: C.sans, outline: "none",
              }}
            />
            <button
              type="button"
              data-testid="lp-promo-apply"
              disabled={!promoCode.trim()}
              onClick={redeemPromo}
              style={{
                height: 46, padding: "0 16px", borderRadius: 12, border: "none",
                background: C.ink, color: C.white, fontSize: 15, fontWeight: 600,
                opacity: promoCode.trim() ? 1 : 0.4, cursor: "pointer",
              }}
            >
              Apply
            </button>
          </div>
        )}

        <div style={{ display: "flex", justifyContent: "center", flexWrap: "wrap", gap: 4, marginTop: 10 }}>
          <button type="button" onClick={() => { haptic("light"); onRestore(); }} style={quiet}>Restore</button>
          <button type="button" data-testid="lp-promo-toggle" onClick={() => { haptic("selection"); setPromoOpen(v => !v); }} style={quiet}>Promo code</button>
          <button type="button" onClick={onTerms} style={quiet}>Terms</button>
          <button type="button" onClick={onPrivacy} style={quiet}>Privacy</button>
        </div>

        {/* Honest free-plan confirmation sheet (no discount exit offers) */}
        {freeConfirm && (
          <div
            data-testid="lp-free-confirm"
            role="dialog"
            aria-modal="true"
            style={{
              position: "fixed", inset: 0, zIndex: 430,
              background: "rgba(11,36,20,0.52)",
              display: "flex", flexDirection: "column", justifyContent: "flex-end",
            }}
            onClick={() => setFreeConfirm(false)}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              style={{
                background: C.chalk, borderRadius: "24px 24px 0 0",
                padding: "24px 24px calc(18px + env(safe-area-inset-bottom))",
                textAlign: "center", color: C.ink, fontFamily: C.sans,
              }}
            >
              <h3 style={{ margin: 0, fontFamily: C.serif, fontSize: 23, fontWeight: 500 }}>
                Stay on the free plan?
              </h3>
              <p style={{ margin: "10px auto 0", maxWidth: 300, fontSize: 15, lineHeight: 1.45, color: C.ash }}>
                You can keep watching the feed for free. Upgrade anytime for unlimited saves and shares.
              </p>
              <button
                type="button"
                data-testid="lp-stay-upgrade"
                onClick={() => { haptic("medium"); setFreeConfirm(false); }}
                style={{
                  width: "100%", height: 52, marginTop: 20, borderRadius: 26, border: "none",
                  background: C.rust, color: C.white, fontSize: 16, fontWeight: 600, cursor: "pointer",
                }}
              >
                Unlock unlimited saves
              </button>
              <button
                type="button"
                data-testid="lp-continue-free"
                onClick={() => { haptic("light"); setFreeConfirm(false); onKeepBrowsing(); }}
                style={{
                  ...quiet, display: "block", width: "100%", marginTop: 8,
                  color: C.ash, fontSize: 15, fontWeight: 600,
                }}
              >
                Continue with Free
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
