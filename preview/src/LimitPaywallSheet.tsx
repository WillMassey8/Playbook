/**
 * LimitPaywallSheet — the pop-up a free coach sees after 5 combined free
 * actions (saves into the playbook + shares). DESIGN ONLY: not wired into
 * App.tsx yet. The trigger/counting lives on its own branch; wire it with:
 *
 *   <LimitPaywallSheet used={count} limit={5}
 *     annualPrice={nativePrice("annual", "$49.99")}
 *     weeklyPrice={nativePrice("weekly", "$4.99")}
 *     busy={busy}
 *     onSubscribe={(plan) => NativeBridge.purchase(plan)}
 *     onKeepBrowsing={close} onClose={close}
 *     onRestore={() => NativeBridge.restore()}
 *     onTerms={() => openExternal(LEGAL_URLS.terms)}
 *     onPrivacy={() => openExternal(LEGAL_URLS.privacy)} />
 *
 * Pattern sources (see /workspace/limit-paywall/RESEARCH.md):
 *  - bottom sheet over the dimmed screen they were on: Headspace, Asana, Target
 *  - name the limit + show the count: Evernote "LIMIT REACHED", Linear 265/250
 *    meter, Superlist "5 free lists", Relume "0 projects left"
 *  - say what still works: Taskade "Your work is saved", Patreon preview,
 *    Tinder / ChatGPT (other features keep working)
 *  - two plans, annual pre-selected with a savings pill: Todoist, Headspace,
 *    Evernote, Notion
 *  - a worded way out under the CTA: Asana / Target "Maybe later",
 *    Evernote "Exit and don't create notebook", Linear "Dismiss"
 *  - Restore + Terms + Privacy in the footer: Notion, Apple HIG
 *
 * Rules: chalk/ink/burnt-orange/field-green colorway, every tap target
 * >= 44pt, every text >= 15px, never a per-week breakdown of the yearly price.
 */
import { useState, type CSSProperties } from "react";

export type LimitPlan = "annual" | "weekly";

const C = {
  chalk: "#F3F8F1",
  ink: "#0B2414",
  ash: "#3E5A47",
  graphite: "#55705E",
  rust: "#B84400",
  field: "#1A7338",
  apricot: "#FFEBDC",
  turfWash: "#DDEFE1",
  white: "#FFFFFF",
  line: "rgba(143,168,152,0.45)",
  serif: "'Playfair Display', Georgia, serif",
  sans: "'Inter', system-ui, -apple-system, sans-serif",
};

export interface LimitPaywallSheetProps {
  used: number;
  limit?: number;
  annualPrice?: string;
  weeklyPrice?: string;
  initialPlan?: LimitPlan;
  busy?: boolean;
  onSubscribe: (plan: LimitPlan) => void;
  onKeepBrowsing: () => void;
  onClose?: () => void;
  onRestore: () => void;
  onTerms: () => void;
  onPrivacy: () => void;
}

const Check = () => (
  <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true" style={{ flex: "none" }}>
    <circle cx="11" cy="11" r="11" fill={C.field} />
    <path d="M6.5 11.3l3 3 6-6.3" stroke="#fff" strokeWidth="2.2" fill="none" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const Lock = ({ color = C.rust }: { color?: string }) => (
  <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true" style={{ flex: "none" }}>
    <rect x="2.5" y="7" width="11" height="8" rx="2" fill={color} />
    <path d="M5 7V5a3 3 0 016 0v2" stroke={color} strokeWidth="1.8" fill="none" />
  </svg>
);

const FeedIcon = () => (
  <svg width="26" height="26" viewBox="0 0 26 26" aria-hidden="true" style={{ flex: "none" }}>
    <rect x="3" y="3" width="20" height="20" rx="6" fill={C.field} />
    <path d="M11 9l6 4-6 4z" fill="#fff" />
  </svg>
);

function PlanRow({ id, name, price, per, badge, selected, onSelect }: { id: LimitPlan; name: string; price: string; per: string; badge?: string; selected: LimitPlan; onSelect: (p: LimitPlan) => void }) {
    const on = selected === id;
    return (
      <button type="button" role="radio" aria-checked={on} data-plan={id} onClick={() => onSelect(id)}
        style={{
          width: "100%", minHeight: 60, display: "flex", alignItems: "center", gap: 12,
          padding: "10px 16px", borderRadius: 16, cursor: "pointer", textAlign: "left",
          background: on ? C.apricot : C.white, fontFamily: C.sans,
          border: `2px solid ${on ? C.rust : C.line}`, position: "relative",
        }}>
        <span aria-hidden="true" style={{
          width: 22, height: 22, borderRadius: 11, flex: "none", boxSizing: "border-box",
          border: `2px solid ${on ? C.rust : C.graphite}`, display: "grid", placeItems: "center",
        }}>{on && <span style={{ width: 11, height: 11, borderRadius: 6, background: C.rust }} />}</span>
        <span style={{ flex: 1, fontSize: 17, fontWeight: 600, color: C.ink }}>{name}</span>
        {badge && (
          <span style={{ fontSize: 15, fontWeight: 700, color: C.white, background: C.rust,
            borderRadius: 999, padding: "3px 10px", whiteSpace: "nowrap" }}>{badge}</span>
        )}
        <span style={{ fontSize: 17, fontWeight: 700, color: C.ink, whiteSpace: "nowrap" }}>
          {price}<span style={{ fontWeight: 500, color: C.ash }}> / {per}</span>
        </span>
      </button>
    );
  }

export default function LimitPaywallSheet({
  used, limit = 5, annualPrice = "$49.99", weeklyPrice = "$4.99",
  initialPlan = "annual", busy = false,
  onSubscribe, onKeepBrowsing, onClose, onRestore, onTerms, onPrivacy,
}: LimitPaywallSheetProps) {
  const [plan, setPlan] = useState<LimitPlan>(initialPlan);
  const shown = Math.min(used, limit);
  const billed = plan === "annual" ? `${annualPrice} billed once a year` : `${weeklyPrice} billed every week`;

  const linkBtn: CSSProperties = {
    minHeight: 44, minWidth: 44, padding: "0 6px", background: "none", border: "none",
    color: C.ash, fontSize: 15, fontFamily: C.sans, cursor: "pointer", textDecoration: "underline",
    textUnderlineOffset: 3,
  };

  return (
    <div data-testid="limit-paywall" role="dialog" aria-modal="true" aria-labelledby="lp-title"
      style={{ position: "fixed", inset: 0, zIndex: 400, display: "flex", flexDirection: "column",
        justifyContent: "flex-end", background: "rgba(11,36,20,0.55)" }}
      onClick={onKeepBrowsing}>
      <div onClick={(e) => e.stopPropagation()} style={{
        background: C.chalk, borderRadius: "28px 28px 0 0", maxHeight: "94vh", overflowY: "auto",
        padding: "8px 20px calc(10px + env(safe-area-inset-bottom))", fontFamily: C.sans, color: C.ink,
        boxShadow: "0 -12px 40px rgba(11,36,20,0.25)", position: "relative",
      }}>
        <div aria-hidden="true" style={{ width: 40, height: 5, borderRadius: 3, background: "rgba(11,36,20,0.18)", margin: "0 auto 6px" }} />
        <button type="button" aria-label="Close" onClick={onClose ?? onKeepBrowsing} style={{
          position: "absolute", top: 10, right: 12, width: 44, height: 44, borderRadius: 22, border: "none",
          background: "rgba(11,36,20,0.07)", cursor: "pointer", display: "grid", placeItems: "center" }}>
          <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M2 2l10 10M12 2L2 12" stroke={C.ink} strokeWidth="2.2" strokeLinecap="round" /></svg>
        </button>

        <div style={{ display: "inline-flex", alignItems: "center", gap: 6, marginTop: 6, padding: "4px 12px",
          borderRadius: 999, background: C.apricot, color: C.rust, fontSize: 15, fontWeight: 700 }}>
          <Lock /> Free limit reached
        </div>

        <h2 id="lp-title" style={{ margin: "10px 52px 0 0", fontFamily: C.serif, fontWeight: 500, fontSize: 28,
          lineHeight: 1.15, letterSpacing: "-0.01em" }}>
          You’ve used your {limit} free saves & shares
        </h2>

        <div style={{ marginTop: 14 }} aria-label={`${shown} of ${limit} free saves and shares used`}>
          <div style={{ display: "flex", gap: 6 }}>
            {Array.from({ length: limit }, (_, i) => (
              <span key={i} style={{ flex: 1, height: 8, borderRadius: 4, background: i < shown ? C.rust : "rgba(11,36,20,0.12)" }} />
            ))}
          </div>
          <div style={{ marginTop: 6, fontSize: 15, color: C.ash }}>
            <b style={{ color: C.ink }}>{shown} of {limit}</b> free saves and shares used
          </div>
        </div>

        <div style={{ marginTop: 14, display: "flex", gap: 12, alignItems: "flex-start", background: C.turfWash,
          borderRadius: 16, padding: "12px 14px" }}>
          <FeedIcon />
          <div style={{ fontSize: 15, lineHeight: 1.4, color: C.ash }}>
            <div style={{ fontSize: 16, fontWeight: 700, color: C.ink }}>The feed stays free</div>
            Keep watching and liking plays. Saving to your playbook is locked until you upgrade.
          </div>
        </div>

        <div style={{ marginTop: 14, display: "flex", flexDirection: "column", gap: 9 }}>
          {["Save every play you find, no limit", "Send plays to your staff anytime", "Keep your whole playbook in folders"].map((t) => (
            <div key={t} style={{ display: "flex", gap: 10, alignItems: "center", fontSize: 16, fontWeight: 500 }}>
              <Check /> {t}
            </div>
          ))}
        </div>

        <div role="radiogroup" aria-label="Choose a plan" style={{ marginTop: 16, display: "flex", flexDirection: "column", gap: 10 }}>
          <PlanRow id="annual" name="Yearly" price={annualPrice} per="year" badge="Save 81%" selected={plan} onSelect={setPlan} />
          <PlanRow id="weekly" name="Weekly" price={weeklyPrice} per="week" selected={plan} onSelect={setPlan} />
        </div>

        <button type="button" data-testid="lp-subscribe" disabled={busy} onClick={() => onSubscribe(plan)} style={{
          width: "100%", height: 56, marginTop: 14, borderRadius: 16, border: "none", cursor: "pointer",
          background: C.rust, color: C.white, fontSize: 18, fontWeight: 700, fontFamily: C.sans,
          boxShadow: "0 6px 16px rgba(184,68,0,0.28)", opacity: busy ? 0.7 : 1 }}>
          {busy ? "Opening App Store…" : "Unlock unlimited saves"}
        </button>
        <div style={{ marginTop: 6, textAlign: "center", fontSize: 15, color: C.ash }}>
          {billed}. Cancel anytime.
        </div>

        <button type="button" data-testid="lp-keep-browsing" onClick={onKeepBrowsing} style={{
          width: "100%", minHeight: 52, marginTop: 8, borderRadius: 16, cursor: "pointer",
          background: "transparent", border: `2px solid ${C.ink}`, color: C.ink, fontFamily: C.sans,
          display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 2,
          padding: "8px 12px", fontSize: 16, fontWeight: 700 }}>
          Keep browsing the feed
          <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 15, fontWeight: 500, color: C.ash }}>
            <Lock color={C.ash} /> Saving stays locked
          </span>
        </button>

        <div style={{ display: "flex", justifyContent: "center", alignItems: "center", gap: 4, marginTop: 2 }}>
          <button type="button" onClick={onRestore} style={linkBtn}>Restore Purchases</button>
          <span aria-hidden="true" style={{ color: C.graphite }}>·</span>
          <button type="button" onClick={onTerms} style={linkBtn}>Terms</button>
          <span aria-hidden="true" style={{ color: C.graphite }}>·</span>
          <button type="button" onClick={onPrivacy} style={linkBtn}>Privacy</button>
        </div>
      </div>
    </div>
  );
}
