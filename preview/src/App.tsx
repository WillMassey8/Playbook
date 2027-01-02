import { OnboardingSchoolStep } from "./firstrun/OnboardingSchoolStep";
import { PostTourSchoolOnboarding } from "./firstrun/PostTourSchoolOnboarding";
import { getSavedCoachLevel, schoolOnboardingDone, tourPending } from "./firstrun/flags";
import {
  clearPendingSchoolStaff,
  levelToSchoolFilter,
  savePendingSchoolStaff,
  SCHOOL_STAFF_READY_EVENT,
  type SchoolSearchResult,
} from "./lib/schools";
import { useState, useRef, useEffect, useLayoutEffect, useContext, createContext, useMemo, useCallback, memo } from "react";
import { createPortal } from "react-dom";
import IPhoneSimulator from "./IPhoneSimulator";
import { supabase } from "./lib/supabase";
import { ingestPlayToAccount, fetchRemotePlays, fetchRemoteCategories, fetchGlobalFeed, readCachedFeedPool, saveErrorMessage, type FeedPlayRow, updatePlayCategoryInAccount, deletePlayFromAccount } from "./lib/plays";
import { getCachedVideoUrlSync, hasCachedVideo, invalidateCachedVideo, isCachedVideoUrl, rememberTweetVideoUrl, getOfflineTweetVideoUrl, scheduleFeedPrefetch, enqueuePrefetchItem, setActiveClipBuffering, subscribeVideoCache, type PrefetchItem } from "./lib/videoCache";
import { searchPlays } from "./lib/searchPlays";
import { parsePlaySaveLink, type DeepLink } from "./lib/deepLinks";
import { installHighlightDeepLinks, peekHighlightTarget, clearHighlightTarget, clipMatches, noteFeedClipShown, noteHighlightClipMissing, noteSaveAfterHighlight, HIGHLIGHT_OPEN_EVENT, trackHighlightOptOut } from "./lib/playHighlight";
import { canonicalLikeUrl, fetchLikeCounts, fetchOwnLikedUrls, setRemoteLike } from "./lib/likesRemote";
import { canonicalizeSourceUrl } from "./lib/urls";
import { installPushBridge, refreshPushRegistration, onPushStatus, loadPrefs, savePrefs, recordHighlightConsent, DEFAULT_PREFS, type PushStatus, type NotificationPrefs } from "./lib/push";
import {
  deleteAccount,
  signOutAccount,
  syncAuthTokenToNative,
} from "./lib/account";
import {
  isExplicitSignOut,
  markHasSignedIn,
  parseStoredSession,
  readStoredSessionJson,
  rehydrateAuthStorageFromBackup,
} from "./lib/session";
import LimitPaywallSheet from "./LimitPaywallSheet";
import ShareSetupGroup from "./ShareSetupGroup";
import WelcomeAboard from "./firstrun/WelcomeAboard";
import FirstRunTour from "./firstrun/FirstRunTour";
import SaveNudge from "./firstrun/SaveNudge";
import { CategoryArt } from "./CategoryArt";
import { consumeNudgeSaveTap } from "./firstrun/saveNudgeState";
import { markTourPending, tourDone } from "./firstrun/flags";
import SignUpGateSheet, { type SignUpTrigger } from "./firstrun/SignUpGateSheet";
import FirstSaveConfirmation from "./firstrun/FirstSaveConfirmation";
import { useSaveButtonExperiment } from "./lib/saveButtonExperiment";
import {
  getSignupGateVariant, noteGuestSave, forgetGuestSave, guestSaves, guestSaveCount,
  playbookAskDone, markPlaybookAskDone, tagSignupGateVariant, trackSignupGate,
  trackSignupGateFunnel, exposeSignupGate, excludeSignedInCoach,
} from "./lib/signupGateExperiment";
import { track, trackScreen, trackClipSaved, trackClipShared, trackCategoryCreated, trackPaywallViewed, trackPlanSelected, trackLimitReached, trackSaveBlockedByLimit, trackFeedClipViewed } from "./lib/analytics";
import { FREE_ACTION_LIMIT, FREE_LIMIT_EVENT, FREE_SAVED_EVENT, FREE_USAGE_EVENT, fetchFreeUsage, syncEntitlement, type FreeUsage } from "./lib/freeLimit";
// PLA-38: recordFreeShare also signals a completed share to the review prompt.
import { recordFreeShare } from "./lib/reviewPrompt";
import ReviewPrompt from "./ReviewPrompt";
import PushPrePrompt from "./PushPrePrompt";
import { signalWebReady, installSplashRelease } from "./lib/splash";
import { cleanCoachName, coachLabel, coachDisplayName, setCoachName, getCoachName, useCoachName, pushCoachNameToAccount, adoptCoachNameFromAccount } from "./lib/coachName";
import { AuthLanding } from "./AuthLanding";
import { friendlyEmailAuthError, INITIAL_AUTH_LINK } from "./lib/emailAuth";
import { cleanClipTitle } from "./lib/clipTitle";
import { rankFeed, newSeed, type RankMeta, type FeedKind } from "./lib/feedRank";
import { clipKey, getSeen, markSeen, syncSeenFromAccount } from "./lib/feedSeen";
import {
  StaffProvider,
  useStaff,
  getSavedDestination,
  setSavedDestination,
  formatStaffCoachName,
  type SaveDestination,
  type StaffPlay,
} from "./lib/staff";
import {
  StaffSegmentControl,
  StaffLibraryBar,
  SaveDestinationBar,
  StaffPlaybookView,
  CreateStaffSheet,
  JoinStaffSheet,
  StaffMembersSheet,
} from "./StaffPlaybook";
import { useStoreProducts, purchaseFailure, purchaseFailureMessage, PRODUCTS_RETRY_MESSAGE, type PurchaseResultDetail } from "./lib/storeProducts";
import { NativeBridge, applyAppleSession, openExternal, type AppleSessionDetail, type PendingShareItem, haptic, typingHaptic, offerCodeRedeemUrl, shareNative, shellInfo, shellCan } from "./lib/nativeBridge";
import { PinGuideVisual, PinStepList, SocialShareVisual, useStepLoop, PIN_STEPS, PIN_STEP_MS } from "./firstrun/ShareGuideArt";

/** Hosted on the same Vercel origin the WebView loads — required for App Store Connect. */
/** Same-origin on Vercel preview/prod; absolute fallback for App Store / odd hosts. */
const LEGAL_ORIGIN =
  typeof window !== "undefined" &&
  (window.location.hostname.endsWith("vercel.app") ||
    window.location.hostname === "localhost" ||
    window.location.hostname === "127.0.0.1")
    ? ""
    : "https://playbook-pink.vercel.app";
const LEGAL_URLS = {
  privacy: `${LEGAL_ORIGIN}/privacy.html`,
  terms: `${LEGAL_ORIGIN}/terms.html`,
  support: `${LEGAL_ORIGIN}/support.html`,
};

// Localized App Store prices injected by the iOS shell (StoreKit displayPrice).
function nativePrice(plan: "weekly" | "annual", fallback: string): string {
  const p = typeof window !== "undefined" ? (window as any).__pbPrices?.[plan] : undefined;
  return typeof p === "string" && p ? p : fallback;
}

function readIsPro(): boolean {
  if (typeof window === "undefined") return false;
  if ((window as any).__pbPro === true) return true;
  try { return localStorage.getItem("playbook.isPro") === "1"; } catch { return false; }
}

// ─── Sign-up sheet hero: a still of the play on screen ────────────────────────
/** Fired by FeedCard whenever the clip on screen has a poster/thumbnail image. */
export const FEED_HERO_EVENT = "pb-feed-hero";
let lastFeedPoster: string | null = null;
if (typeof window !== "undefined") {
  window.addEventListener(FEED_HERO_EVENT, (e) => {
    const url = (e as CustomEvent<{ url?: string | null }>).detail?.url;
    lastFeedPoster = typeof url === "string" && url ? url : lastFeedPoster;
  });
}

/**
 * A still of the feed clip on screen, for the sign-up sheet's hero card.
 * Prefers the actual video frame (same-origin / CORS-clean streams); falls back
 * to the clip's poster/thumbnail; null → the sheet shows the PlaySave mark.
 */
function captureFeedHero(): string | null {
  try {
    const vids = Array.from(document.querySelectorAll("video")) as HTMLVideoElement[];
    const mid = window.innerHeight / 2;
    const onScreen = vids
      .filter(v => { const b = v.getBoundingClientRect(); return b.height > 120 && b.top < mid && b.bottom > mid && v.videoWidth > 0; })
      .sort((a, b) => b.getBoundingClientRect().height - a.getBoundingClientRect().height)[0];
    if (onScreen) {
      const c = document.createElement("canvas");
      const scale = Math.min(1, 480 / onScreen.videoWidth);
      c.width = Math.round(onScreen.videoWidth * scale);
      c.height = Math.round(onScreen.videoHeight * scale);
      const ctx = c.getContext("2d");
      if (ctx) {
        ctx.drawImage(onScreen, 0, 0, c.width, c.height);
        return c.toDataURL("image/jpeg", 0.82); // throws if the frame is cross-origin tainted
      }
    }
  } catch { /* tainted canvas or no frame: use the poster */ }
  return lastFeedPoster;
}

// ─── Free tier gate: 5 free actions (saves + shares), then the paywall ───────
// Counted server-side (lib/freeLimit.ts). After the limit the feed stays
// browsable; only saving is blocked (sharing, liking and watching still work).
const FREE_SAVE_LIMIT = FREE_ACTION_LIMIT;
const SaveGateCtx = createContext<{ tryConsumeSave: () => boolean; isPro?: boolean; savedCount?: number; openUpgrade?: () => void; showLimitPaywall?: () => void; authed?: boolean; requireAuth?: (trigger: SignUpTrigger, onAuthed?: () => void | Promise<void>) => boolean }>({ tryConsumeSave: () => true });
function useSaveGate() { return useContext(SaveGateCtx); }

function UpgradeSheet({ onClose }: { onClose: () => void }) {
  const [plan, setPlan] = useState<"annual" | "weekly">("annual");
  const [busy, setBusy] = useState(false);
  // PLA-80: wait for StoreKit prices, and tell the coach when a purchase fails.
  const products = useStoreProducts();
  const [failNote, setFailNote] = useState<string | null>(null);
  useEffect(() => { trackPaywallViewed("profile"); }, []);
  const { savedCount = 0 } = useSaveGate();
  useEffect(() => {
    const onResult = (e: Event) => {
      setBusy(false);
      const d = (e as CustomEvent<PurchaseResultDetail>).detail;
      if (d?.success) onClose();
      else if (d?.plan !== "restore") setFailNote(purchaseFailureMessage(purchaseFailure(d)));
    };
    window.addEventListener("pb-purchase-result", onResult as EventListener);
    return () => window.removeEventListener("pb-purchase-result", onResult as EventListener);
  }, [onClose]);
  const buy = () => {
    if (!NativeBridge.available) { onClose(); return; }
    if (!products.ready) return;
    setFailNote(null);
    setBusy(true);
    NativeBridge.purchase(plan);
  };
  const buyLabel = busy ? "Opening App Store…" : products.loading ? "Loading App Store…" : products.timedOut ? "Try again" : "Upgrade";
  const statusNote = failNote ?? (products.timedOut ? PRODUCTS_RETRY_MESSAGE : null);
  const Row = ({ id, name, price, sub }: { id: typeof plan; name: string; price: string; sub: string }) => (
    <button type="button" onClick={() => { if (plan !== id) trackPlanSelected(id, "profile"); setPlan(id); }} style={{
      width:"100%", textAlign:"left", cursor:"pointer", borderRadius:14, padding:"13px 15px",
      background: plan === id ? STEEP.apricotWash : STEEP.white,
      border:`1.5px solid ${plan === id ? STEEP.rust : "rgba(167,170,175,0.35)"}`,
      display:"flex", justifyContent:"space-between", alignItems:"center", fontFamily:STEEP.sans }}>
      <span><div style={{ fontSize:15, fontWeight:600, color:STEEP.ink }}>{name}</div>
        <div style={{ fontSize:12, color:STEEP.graphite, marginTop:2 }}>{sub}</div></span>
      <span style={{ fontSize:15, fontWeight:600, color:STEEP.ink }}>{price}</span>
    </button>
  );
  return (
    <div onClick={onClose} data-testid="upgrade-sheet" style={{ position:"fixed", inset:0, zIndex:400,
      background:"rgba(0,0,0,0.55)", display:"flex", flexDirection:"column", justifyContent:"flex-end" }}>
      <div onClick={e => e.stopPropagation()} style={{ background:STEEP.white,
        borderRadius:"24px 24px 0 0", maxHeight:"92vh", overflowY:"auto",
        padding:"22px 20px calc(22px + env(safe-area-inset-bottom))", fontFamily:STEEP.sans }}>
        <div style={{ fontFamily:STEEP.serif, fontSize:24, color:STEEP.ink, marginBottom:6 }}>
          {savedCount >= FREE_SAVE_LIMIT ? `You've used your ${FREE_SAVE_LIMIT} free saves or shares` : "Unlock unlimited saves"}
        </div>
        <div style={{ fontSize:14, color:STEEP.graphite, marginBottom:16 }}>
          Keep scrolling the feed for free. Upgrade to save unlimited plays to your playbook.
        </div>
        <div style={{ display:"flex", flexDirection:"column", gap:10 }}>
          <Row id="annual" name="Annual" price={`${nativePrice("annual", "$49.99")}/year`} sub="Unlimited saves · Best value · Save 81%" />
          <Row id="weekly" name="Weekly" price={`${nativePrice("weekly", "$4.99")}/wk`} sub="Unlimited saves · billed weekly" />
        </div>
        <button type="button" onClick={buy} disabled={busy || !products.ready} data-loading={products.loading ? "1" : undefined} style={{ width:"100%", marginTop:16,
          padding:15, borderRadius:999, border:"none", background:STEEP.ink, color:"#fff",
          fontSize:16, fontWeight:600, cursor:"pointer", opacity: products.loading ? 0.6 : 1 }}>{buyLabel}</button>
        {statusNote && <div role="status" data-testid="upgrade-purchase-note" style={{ marginTop:8, fontSize:13, color:STEEP.graphite, textAlign:"center" }}>{statusNote}</div>}
        <button type="button" onClick={onClose} style={{ width:"100%", background:"none", border:"none",
          padding:"12px 0 4px", fontSize:14, color:STEEP.graphite, cursor:"pointer" }}>Not now</button>
        <div style={{ display:"flex", justifyContent:"center", gap:8, fontSize:13 }}>
          <button type="button" onClick={() => NativeBridge.restore()} style={{ background:"none", border:"none", color:STEEP.graphite, fontSize:13, minHeight:44, padding:"0 6px", cursor:"pointer" }}>Restore purchases</button>
          <button type="button" onClick={() => openExternal(LEGAL_URLS.terms)} style={{ background:"none", border:"none", color:STEEP.graphite, fontSize:13, minHeight:44, padding:"0 6px", cursor:"pointer" }}>Terms</button>
          <button type="button" onClick={() => openExternal(LEGAL_URLS.privacy)} style={{ background:"none", border:"none", color:STEEP.graphite, fontSize:13, minHeight:44, padding:"0 6px", cursor:"pointer" }}>Privacy</button>
        </div>
        <div style={{ fontSize:10.5, color:STEEP.graphite, textAlign:"center", lineHeight:1.45, marginTop:6 }}>
          Subscriptions renew automatically at the price shown until canceled. Payment is charged
          to your Apple ID. Cancel at least 24 hours before the period ends in Settings › Apple ID › Subscriptions.
        </div>
      </div>
    </div>
  );
}

/**
 * The paywall shown when the free limit (5 saves or shares) is used up.
 * Single entry point: everything calls showLimitPaywall() from the save gate,
 * which renders this. Design: LimitPaywallSheet (approved by Will Dec 6).
 */
function LimitPaywall({ onClose }: { onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  // PLA-80: wait for StoreKit prices, and tell the coach when a purchase fails.
  const products = useStoreProducts();
  const [failNote, setFailNote] = useState<string | null>(null);
  const toast = useToast();
  useEffect(() => { trackPaywallViewed("limit"); }, []);
  useEffect(() => {
    const onResult = (e: Event) => {
      setBusy(false);
      const d = (e as CustomEvent<PurchaseResultDetail>).detail;
      if (d?.success) onClose();
      else if (d?.plan === "restore") toast("No active subscription found for this Apple ID");
      else setFailNote(purchaseFailureMessage(purchaseFailure(d)));
    };
    window.addEventListener("pb-purchase-result", onResult as EventListener);
    return () => window.removeEventListener("pb-purchase-result", onResult as EventListener);
  }, [onClose, toast]);
  return (
    <LimitPaywallSheet
      annualPrice={nativePrice("annual", "$49.99")}
      weeklyPrice={nativePrice("weekly", "$4.99")}
      busy={busy}
      ctaLoading={products.loading}
      ctaRetry={products.timedOut}
      statusNote={failNote ?? (products.timedOut ? PRODUCTS_RETRY_MESSAGE : null)}
      onSelectPlan={(p) => trackPlanSelected(p, "limit")}
      onSubscribe={(plan) => {
        if (!NativeBridge.available) { toast("Subscribe from the PlaySave iPhone app"); return; }
        if (!products.ready) return;
        setFailNote(null);
        setBusy(true);
        NativeBridge.purchase(plan);
      }}
      onKeepBrowsing={onClose}
      onRestore={() => {
        if (!NativeBridge.available) { toast("Restore purchases from the iPhone app"); return; }
        toast("Checking the App Store…");
        NativeBridge.restore();
      }}
      onTerms={() => openExternal(LEGAL_URLS.terms)}
      onPrivacy={() => openExternal(LEGAL_URLS.privacy)} />
  );
}

// ─── Theme context ────────────────────────────────────────────────────────────
type ThemeMode = "dark" | "light";
const ThemeCtx = createContext<{ isDark:boolean; toggleTheme:()=>void }>({
  isDark: true, toggleTheme: () => {}
});
function useTheme() { return useContext(ThemeCtx); }

// ─── Likes context ────────────────────────────────────────────────────────────
const LIKES_KEY = "playbook.likes.v1";
function loadLikes(): Set<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(LIKES_KEY) ?? "[]");
    return new Set(Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : []);
  } catch { return new Set(); }
}
function saveLikes(ids: Set<string>) {
  try { localStorage.setItem(LIKES_KEY, JSON.stringify([...ids])); } catch { /* storage full / private mode */ }
}
/**
 * Likes are keyed by the clip's canonical source URL, not its row id: the same
 * clip is "global-…" in the feed and "user-…"/"remote-…" once the coach saves
 * it, so id-keyed likes vanished from Liked Plays the moment a liked clip was
 * saved to the playbook.
 */
function likeKey(p: { id: string; sourceUrl?: string }): string {
  if (!p.sourceUrl || typeof p.sourceUrl !== "string") return p.id;
  let u = p.sourceUrl;
  try { u = canonicalizeSourceUrl(u); } catch { /* keep raw */ }
  return "url:" + u.toLowerCase();
}
/** Every clip a like can point at: the coach's library plus the shared feed. */
function likablePool(plays: UserPlayItem[], feed?: UserPlayItem[]): UserPlayItem[] {
  const seen = new Set<string>();
  return [...plays, ...(feed ?? [])].filter(p => {
    const k = likeKey(p);
    return seen.has(k) ? false : (seen.add(k), true);
  });
}
const LikesCtx = createContext<{
  likedIds: Set<string>;
  toggleLike: (id:string, sourceUrl?: string) => void;
  likeCount: (sourceUrl?: string) => number;
  /** PLA-62: saving a play also likes it (like and save are one action). */
  markLiked: (sourceUrl?: string) => void;
  /** PLA-62: heart tap. Liking likes; unliking a saved play asks to remove it from the playbook. */
  pressHeart: (play: { id: string; sourceUrl?: string }) => void;
}>({ likedIds: new Set(), toggleLike: () => {}, likeCount: () => 0, markLiked: () => {}, pressHeart: () => {} });

/** PLA-62: the coach's own saved copy of a clip (My Playbook, including To file), if any. */
function ownSavedCopy(sourceUrl?: string): UserPlayItem | undefined {
  if (!sourceUrl) return undefined;
  let key = sourceUrl;
  try { key = canonicalizeSourceUrl(sourceUrl); } catch { /* keep raw */ }
  return USER_PLAYS.find(p => {
    if (SAMPLE_IDS.has(p.id) || !isOwnLibraryPlay(p)) return false;
    if (p.sourceUrl === sourceUrl) return true;
    try { return canonicalizeSourceUrl(p.sourceUrl) === key; } catch { return false; }
  });
}
/** PLA-62: a clip is liked when the coach liked it or saved it. */
function clipLiked(p: { id: string; sourceUrl?: string }, likedIds: Set<string>): boolean {
  return likedIds.has(likeKey(p)) || !!ownSavedCopy(p.sourceUrl);
}
/**
 * PLA-62: every play the coach saved, newest first, plus older liked-only plays (liked before
 * saves counted as likes) so nothing they liked disappears. De-duped by clip URL; the coach's
 * own copy wins so Remove / Move work on it.
 */
function allSavedPlays(plays: UserPlayItem[], feed: UserPlayItem[] | undefined, likedIds: Set<string>): UserPlayItem[] {
  const own = plays.filter(p => !SAMPLE_IDS.has(p.id) && isOwnLibraryPlay(p));
  const seen = new Set(own.map(likeKey));
  const likedOnly = likablePool(plays, feed).filter(p => {
    const k = likeKey(p);
    if (!likedIds.has(k) || seen.has(k) || p.id.startsWith("staff-")) return false;
    seen.add(k);
    return true;
  });
  return [...own, ...likedOnly].sort((a, b) => b.addedAt.getTime() - a.addedAt.getTime());
}
function useLikes() { return useContext(LikesCtx); }

// ─── Streak context ───────────────────────────────────────────────────────────
// Research-backed: Duolingo saw 40% more 7+ day users after making "one action per day"
// the streak trigger. Loss aversion kicks in around Day 7. So every save extends the
// streak, streak freezes protect it, and we surface a celebration at 7 days.
type StreakState = {
  count: number;             // consecutive days of activity
  lastActiveDate: string;    // YYYY-MM-DD in local time
  totalSaves: number;        // lifetime saves
  freezes: number;           // saved days when they don't act (unlocked at 7)
  celebratedMilestones: number[]; // [7, 30, 100...] milestones already shown
};

const STREAK_KEY = "playbook.streak.v1";
function loadStreak(): StreakState {
  if (typeof window === "undefined") return emptyStreak();
  try {
    const raw = localStorage.getItem(STREAK_KEY);
    if (!raw) return emptyStreak();
    const parsed = JSON.parse(raw);
    return { ...emptyStreak(), ...parsed };
  } catch {
    return emptyStreak();
  }
}
function emptyStreak(): StreakState {
  return { count: 0, lastActiveDate: "", totalSaves: 0, freezes: 0, celebratedMilestones: [] };
}
function todayStr(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
}
function daysBetween(a: string, b: string): number {
  if (!a || !b) return 999;
  const da = new Date(a + "T00:00:00").getTime();
  const db = new Date(b + "T00:00:00").getTime();
  return Math.round((db - da) / 86400000);
}

// Fisher-Yates shuffle (immutable)
function shuffle<T>(arr: T[]): T[] {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const StreakCtx = createContext<{
  streak: StreakState;
  recordSave: () => { milestone: number | null };
  acknowledgeMilestone: (m:number) => void;
}>({
  streak: emptyStreak(),
  recordSave: () => ({ milestone: null }),
  acknowledgeMilestone: () => {},
});
function useStreak() { return useContext(StreakCtx); }

// ─── Affinity / Personalization context ──────────────────────────────────────
// Research-backed (Spotify): "two items are similar if they appear in the same
// user's playlist." We track implicit signals per play and per category. The
// algo weights recent actions heavier (recency-adjusted) and produces:
//   - per-play affinity score (for reranking feed & recommendations)
//   - per-category affinity (for suggesting new plays to add)
// Uses ~90% exploit / 10% explore split (multi-armed bandit).
type PlaySignals = {
  opens: number;
  replays: number;
  likes: number;
  shares: number;
  lastAt: number; // Unix ms of most recent interaction
};

type AffinityState = {
  plays: Record<string, PlaySignals>;
};

const AFFINITY_KEY = "playbook.affinity.v1";
function loadAffinity(): AffinityState {
  if (typeof window === "undefined") return { plays: {} };
  try {
    const raw = localStorage.getItem(AFFINITY_KEY);
    if (!raw) return { plays: {} };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || !parsed.plays || typeof parsed.plays !== "object") {
      return { plays: {} };
    }
    return parsed;
  } catch {
    return { plays: {} };
  }
}
function emptySignals(): PlaySignals {
  return { opens: 0, replays: 0, likes: 0, shares: 0, lastAt: 0 };
}

// Signal weights (Spotify-style: skips negative, likes strongest)
const SIGNAL_WEIGHTS = {
  open:   1,
  replay: 2,
  like:   5,
  share:  4,
};

// Recency decay: how much older signals count vs newer ones.
// Half-life of 30 days — a like 30 days ago is worth ~half of one today.
function recencyMultiplier(lastAt: number): number {
  if (!lastAt) return 1;
  const daysAgo = (Date.now() - lastAt) / 86400000;
  return Math.pow(0.5, daysAgo / 30);
}

function affinityForPlay(s: PlaySignals | undefined): number {
  if (!s || s.lastAt === 0) return 0;
  const raw =
    s.opens   * SIGNAL_WEIGHTS.open +
    s.replays * SIGNAL_WEIGHTS.replay +
    s.likes   * SIGNAL_WEIGHTS.like +
    s.shares  * SIGNAL_WEIGHTS.share;
  return raw * recencyMultiplier(s.lastAt);
}

// Aggregate affinity for a category = sum of affinities of plays in it
function affinityForCategory(catId: string, affinity: AffinityState): number {
  const signals = affinity?.plays && typeof affinity.plays === "object" ? affinity.plays : {};
  const catIds = descendantIds(catId);
  return allPlays()
    .filter(p => catIds.has(p.categoryId))
    .reduce((acc, p) => acc + affinityForPlay(signals[p.id]), 0);
}

type SignalKind = "open" | "replay" | "like" | "share";

const AffinityCtx = createContext<{
  affinity: AffinityState;
  track: (playId: string, kind: SignalKind) => void;
  rerankFeed: <T extends { id: string; categoryId: string }>(plays: T[]) => T[];
  topCategories: () => { catId: string; score: number }[];
  suggestSimilarPlays: <T extends { id: string; categoryId: string }>(
    inCategoryId: string, excludeIds: Set<string>, plays: T[]
  ) => T[];
}>({
  affinity: { plays: {} },
  track: () => {},
  rerankFeed: (p) => p,
  topCategories: () => [],
  suggestSimilarPlays: () => [],
});
function useAffinity() { return useContext(AffinityCtx); }

// ─── Toast context ────────────────────────────────────────────────────────────
type ToastAction = { label: string; onPress: () => void };
type ShowToast = (msg: string, opts?: { action?: ToastAction; duration?: number }) => void;
const ToastCtx = createContext<ShowToast>(() => {});
function useToast() { return useContext(ToastCtx); }

/** Copy text to the clipboard; falls back to execCommand for older WebViews. */
async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); return true; }
  } catch { /* fall through */ }
  try {
    const ta = document.createElement("textarea");
    ta.value = text; ta.setAttribute("readonly", "");
    ta.style.position = "fixed"; ta.style.opacity = "0";
    document.body.appendChild(ta); ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch { return false; }
}

function ToastProvider({ children }: { children: React.ReactNode }) {
  const [msg, setMsg] = useState<string | null>(null);
  const [action, setAction] = useState<ToastAction | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const onSchoolStaffReady = (e: Event) => {
      const detail = (e as CustomEvent<{ outcome?: string; staffName?: string }>).detail;
      if (!detail?.staffName) return;
      if (detail.outcome === "requested") {
        showToast(`Request sent to join ${detail.staffName}`, { duration: 4000 });
      } else if (detail.outcome === "created") {
        showToast(`${detail.staffName} is ready`, { duration: 4000 });
      }
    };
    window.addEventListener(SCHOOL_STAFF_READY_EVENT, onSchoolStaffReady);
    return () => window.removeEventListener(SCHOOL_STAFF_READY_EVENT, onSchoolStaffReady);
  }, []);

  function showToast(m: string, opts?: { action?: ToastAction; duration?: number }) {
    setMsg(m);
    setAction(opts?.action ?? null);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { setMsg(null); setAction(null); }, opts?.duration ?? (opts?.action ? 5000 : 2200));
  }

  return (
    <ToastCtx.Provider value={showToast}>
      {children}
      {msg && (
        <div role="status" aria-live="polite" data-testid="toast" style={{
          position:"fixed", bottom:"calc(max(18px, env(safe-area-inset-bottom, 0px)) + 70px)", left:"50%", transform:"translateX(-50%)",
          background:"rgba(11,36,20,0.92)", backdropFilter:"blur(12px)",
          color:"#fff", fontSize:13, fontWeight:500, letterSpacing:"-0.01em",
          padding: action ? "8px 10px 8px 18px" : "10px 18px", borderRadius:999,
          whiteSpace:"nowrap",
          boxShadow:"0 4px 20px rgba(0,0,0,0.3)",
          // The "Saved to … Undo" toast sits over the feed's Save to Playbook button for 5 s.
          // Let taps on the toast body pass through to the button underneath; only Undo takes taps.
          zIndex:9999, pointerEvents: "none", maxWidth:"calc(100% - 32px)",
          animation:"toastIn .2s cubic-bezier(0.34,1.2,0.64,1)",
          fontFamily: STEEP.sans,
          display:"flex", alignItems:"center", gap:10,
        }}>
          <span>{msg}</span>
          {action && (
            <button type="button" onClick={() => { const fn = action.onPress; setMsg(null); setAction(null); fn(); }}
              style={{ background:STEEP.rust, border:"none", color:"#fff", minHeight:44, minWidth:64,
                fontWeight:600, fontSize:14, borderRadius:999, padding:"6px 14px",
                cursor:"pointer", fontFamily: STEEP.sans, pointerEvents: "auto" }}>
              {action.label}
            </button>
          )}
          <style>{`@keyframes toastIn{from{opacity:0;transform:translateX(-50%) translateY(8px)}to{opacity:1;transform:translateX(-50%) translateY(0)}}`}</style>
        </div>
      )}
    </ToastCtx.Provider>
  );
}

// ─── Steep design tokens ─────────────────────────────────────────────────────
const STEEP = {
  // Light colorway (chalk-green page, dark turf ink, burnt-orange accent,
  // green-gray type and borders). Dark mode still uses the existing dark
  // palette in th() — this is not theme PR #8's turf-dark overhaul.
  ink:          "#0B2414",
  white:        "#ffffff",
  fog:          "#F3F8F1",
  ash:          "#3E5A47",
  graphite:     "#55705E",
  dove:         "#8FA898",
  rust:         "#B84400",
  orange:       "#FF8B2E",
  field:        "#1A7338",
  apricotWash:  "#FFEBDC",
  skyWash:      "#DDEFE1",
  // Fonts
  serif:        "'Playfair Display', 'Georgia', serif",
  sans:         "'Inter', system-ui, -apple-system, sans-serif",
  // Shadow
  cardShadow:   "rgba(11,36,20,0.06) 0px 0px 0px 1px, rgba(0,0,0,0.08) 0px 20px 25px -5px, rgba(0,0,0,0.06) 0px 8px 10px -6px",
};

// ─── Theme-aware color helper ─────────────────────────────────────────────────
function th(isDark: boolean) {
  const d = (dark: string, light: string) => isDark ? dark : light;
  return {
    bg:              d("#0d0d0f",           STEEP.fog),
    bg2:             d("#111114",           STEEP.white),
    text:            d("rgba(255,255,255,0.95)", STEEP.ink),
    textSec:         d("rgba(255,255,255,0.50)", STEEP.ash),
    textFaint:       d("rgba(255,255,255,0.28)", STEEP.graphite),
    divider:         d("rgba(255,255,255,0.07)", `rgba(143,168,152,0.30)`),
    card:            d("rgba(255,255,255,0.06)", STEEP.white),
    cardBorder:      d("rgba(255,255,255,0.10)", "transparent"),
    cardShadow:      d("none",                   STEEP.cardShadow),
    accent:          d("#33D67D",               STEEP.rust),
    accentFg:        d("#000",                  STEEP.white),
    warm:            d("rgba(253,225,200,0.12)", STEEP.apricotWash),
    cool:            d("rgba(180,210,255,0.12)", STEEP.skyWash),
    // Typography
    serif:           STEEP.serif,
    sans:            STEEP.sans,
    // Glass → flattened cards in light mode
    glassGrad:       d("linear-gradient(160deg,rgba(255,255,255,0.07)0%,rgba(255,255,255,0.02)100%)", STEEP.white),
    glassBT:         d("rgba(255,255,255,0.14)", "transparent"),
    glassBL:         d("rgba(255,255,255,0.08)", "transparent"),
    glassBR:         d("rgba(255,255,255,0.08)", "transparent"),
    glassBB:         d("rgba(255,255,255,0.05)", "transparent"),
    // Tab bar
    tabPill:         d("rgba(14,14,18,0.90)",    STEEP.white),
    tabBorder:       d("rgba(255,255,255,0.12)", `rgba(143,168,152,0.35)`),
    tabText:         d("rgba(255,255,255,0.90)", STEEP.ink),
    tabIcon:         d("rgba(255,255,255,0.30)", STEEP.graphite),
    tabActiveBg:     d("rgba(255,255,255,0.14)", STEEP.ink),
    tabActiveFg:     d("rgba(255,255,255,0.95)", STEEP.white),
    navBackText:     d("rgba(255,255,255,0.40)", STEEP.graphite),
    sectionLabel:    d("rgba(255,255,255,0.30)", STEEP.graphite),
  };
}

// ─── Design tokens ────────────────────────────────────────────────────────────
const C = {
  bg:        "#0d0d0f",
  surface:   "#1a1a1f",
  card:      "#1e1e23",
  accent:    STEEP.rust,
  accentDim: "rgba(93,42,26,0.12)",
  white:     "#FFFFFF",
  muted:     "rgba(255,255,255,0.45)",
  faint:     "rgba(255,255,255,0.15)",
  divider:   "rgba(255,255,255,0.07)",
  red:       "#c0392b",
  orange:    "#c8601a",
  blue:      "#2d6be4",
  purple:    "#7c4dab",
  teal:      "#1a7a6e",
};

// ─── Semantic color system ────────────────────────────────────────────────────
const PLAY_COLORS: Record<string, string> = {
  "pass":    "#2d6be4",  // editorial blue
  "run":     "#c8601a",  // warm amber/rust
  "rpo":     "#1a7a6e",  // forest teal
  "trick":   "#7c4dab",  // muted purple
  "defense": "#c0392b",  // brick red
  "special": "#b8962e",  // gold
};
function catColor(id: string): string {
  if      (["1","2","3","4","5","6"].includes(id))                return PLAY_COLORS.pass;
  else if (["7","8","9","10","11","12","13","14"].includes(id))   return PLAY_COLORS.run;
  else if (["15","16","17","18","19"].includes(id))               return PLAY_COLORS.rpo;
  else if (["20"].includes(id))                                   return PLAY_COLORS.trick;
  else if (["21","22","23","24","25"].includes(id))               return PLAY_COLORS.defense;
  else if (["26","27","28","29"].includes(id))                    return PLAY_COLORS.special;
  const custom = CATEGORIES.find(c => c.id === id);
  if (custom?.parentId) return catColor(custom.parentId);
  if (custom) return STEEP.graphite;
  return C.muted;
}

// ─── Mock data — pulled from NCAA Football playbook taxonomy ─────────────────
type Cat = { id: string; parentId: string | null; name: string; sort: number; custom?: boolean };
const CATEGORIES: Cat[] = [
  // Pass Plays (blue)
  { id:"1",  parentId:null, name:"Pass Plays",      sort:1 },
  { id:"2",  parentId:"1",  name:"Quick Game",       sort:1 },  // slants, hitches, quick outs
  { id:"3",  parentId:"1",  name:"Rub Routes",       sort:2 },  // mesh, cross, switch
  { id:"4",  parentId:"1",  name:"Screen Game",      sort:3 },  // RB, WR bubble, tunnel, slip
  { id:"5",  parentId:"1",  name:"Play Action",      sort:4 },  // PA Post, PA Flood, PA Deep Cross
  { id:"6",  parentId:"1",  name:"Shot Plays",       sort:5 },  // fade, post, corner, 4 verts, smash

  // Run Plays (amber)
  { id:"7",  parentId:null, name:"Run Plays",        sort:2 },
  { id:"8",  parentId:"7",  name:"Inside Zone",      sort:1 },  // IZ, IZ slice, split zone
  { id:"9",  parentId:"7",  name:"Outside Zone",     sort:2 },  // OZ, stretch, wide zone
  { id:"10", parentId:"7",  name:"Gap Schemes",      sort:3 },  // Power O, Power G, Counter GT, Counter H
  { id:"11", parentId:"7",  name:"Trap & Iso",       sort:4 },  // Trap, Iso, FB lead
  { id:"12", parentId:"7",  name:"Jet & Sweep",      sort:5 },  // Jet sweep, toss, reverse end around
  { id:"13", parentId:"7",  name:"QB Runs",          sort:6 },  // QB draw, QB sneak, QB power, zone read keep
  { id:"14", parentId:"7",  name:"Option",           sort:7 },  // Speed option, triple option, midline option

  // RPOs (green)
  { id:"15", parentId:null, name:"RPOs",             sort:3 },
  { id:"16", parentId:"15", name:"Bubble RPO",       sort:1 },
  { id:"17", parentId:"15", name:"Glance RPO",       sort:2 },
  { id:"18", parentId:"15", name:"Peek RPO",         sort:3 },  // QB peek = alert throw on LB flow
  { id:"19", parentId:"15", name:"Seam RPO",         sort:4 },  // TE/slot seam on ILB

  // Trick Plays (magenta) — flat, no subcategories
  { id:"20", parentId:null, name:"Trick Plays",      sort:4 },

  // Defense (red) — PLA-36: auto-pulled X clips and coach saves of defensive film
  { id:"21", parentId:null, name:"Defense",          sort:5 },
  { id:"22", parentId:"21", name:"Pass Coverage",    sort:1 },  // Cover 2/3/4, man, match, rotations
  { id:"23", parentId:"21", name:"Pressure & Blitz", sort:2 },  // blitzes, creepers, stunts, sim pressures
  { id:"24", parentId:"21", name:"Run Defense",      sort:3 },  // run fits, spills, force, pursuit
  { id:"25", parentId:"21", name:"Fronts & Technique", sort:4 },// odd/tite fronts, DL/LB/DB technique + drills

  // Special Teams (gold)
  { id:"26", parentId:null, name:"Special Teams",    sort:6 },
  { id:"27", parentId:"26", name:"Punt & Kick",      sort:1 },  // punt, kickoff, coverage, protection
  { id:"28", parentId:"26", name:"Returns",          sort:2 },  // punt / kick returns
  { id:"29", parentId:"26", name:"Field Goals",      sort:3 },  // FG, PAT, blocks

];

// ─── Custom categories + recents (inline create in the picker) ───────────────
// The server files plays by category *name* (ingest-shared-url matches or
// creates the row), so names stay unique across the whole tree.
const CUSTOM_CATS_KEY = "playbook.customCategories.v1";
const RECENT_CATS_KEY = "playbook.recentCats.v1";
function loadCustomCats(): Cat[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = JSON.parse(localStorage.getItem(CUSTOM_CATS_KEY) || "[]");
    return Array.isArray(raw) ? raw.filter((c: Cat) => c && typeof c.id === "string" && typeof c.name === "string")
      .map((c: Cat) => ({ id: c.id, parentId: c.parentId ?? null, name: c.name, sort: Number(c.sort) || 99, custom: true })) : [];
  } catch { return []; }
}
for (const c of loadCustomCats()) {
  if (!CATEGORIES.some(x => x.id === c.id || x.name.toLowerCase() === c.name.toLowerCase())) CATEGORIES.push(c);
}
function saveCustomCats() {
  try { localStorage.setItem(CUSTOM_CATS_KEY, JSON.stringify(CATEGORIES.filter(c => c.custom))); } catch { /* full */ }
}
function findCatByName(name: string): Cat | undefined {
  const n = name.trim().toLowerCase();
  return CATEGORIES.find(c => c.name.toLowerCase() === n);
}
function createCategory(name: string, parentId: string | null): Cat {
  const clean = name.trim().replace(/\s+/g, " ").slice(0, 40);
  const existing = findCatByName(clean);
  if (existing) return existing;
  const siblings = CATEGORIES.filter(c => c.parentId === parentId);
  const cat: Cat = {
    id: `c-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`,
    parentId: parentId && CATEGORIES.some(c => c.id === parentId) ? parentId : null,
    name: clean, sort: Math.max(0, ...siblings.map(c => c.sort)) + 1, custom: true,
  };
  CATEGORIES.push(cat);
  saveCustomCats();
  if (typeof window !== "undefined") window.dispatchEvent(new Event("pb-cats-changed"));
  return cat;
}
function loadRecentCats(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_CATS_KEY) || "[]");
    return Array.isArray(raw) ? raw.filter((x: unknown) => typeof x === "string") : [];
  } catch { return []; }
}
function pushRecentCat(id: string) {
  try {
    const next = [id, ...loadRecentCats().filter(x => x !== id)].slice(0, 6);
    localStorage.setItem(RECENT_CATS_KEY, JSON.stringify(next));
  } catch { /* ignore */ }
}

const FEED = [
  { id:"p-new1", categoryId:"12", title:"Direct Snap Sweep – Fake Reverse",  platform:"twitter", sourceUrl:"https://x.com/CoachDanCasey/status/2069447298044620972", savedAt:null, liked:false, views:30500, addedAt: new Date("2026-06-23T15:47:00"), gradient:["#2a1a0d","#0d0d0f"] },
  { id:"p-new2", categoryId:"14", title:"Freeze Option – Under Center",     platform:"twitter", sourceUrl:"https://x.com/CoachDanCasey/status/2069095673417318780", savedAt:null, liked:false, views:65200, addedAt: new Date("2026-06-22T16:30:00"), gradient:["#2a180d","#0d0d0f"] },
  { id:"p1",  categoryId:"4",  title:"Screen Pass – Bubble Concept",        platform:"twitter",   sourceUrl:"https://x.com/CoachDanCasey/status/1980441997854011558", savedAt:"Screen Game", liked:true, views:1840, addedAt: new Date("2026-06-23"), gradient:["#1a2440","#0d0d0f"] },
  { id:"p2",  categoryId:"4",  title:"Tunnel Screen to TE vs. Press",       platform:"twitter",   sourceUrl:"https://x.com/CoachSample/status/9",   savedAt:null,          liked:false, views:1550, addedAt: new Date("2026-06-14"), gradient:["#1a2440","#0d0d0f"] },
  { id:"p3",  categoryId:"6",  title:"Fade vs. Cover 2 – Back Pylon",       platform:"instagram", sourceUrl:"https://www.instagram.com/p/ghi789/",   savedAt:"Shot Plays",  liked:true,  views: 890, addedAt: new Date("2026-06-13"), gradient:["#1a2440","#0d0d0f"] },
  { id:"p4",  categoryId:"3",  title:"Speed Out Rub – Trips Bunch",         platform:"twitter",   sourceUrl:"https://x.com/CoachSample/status/11",  savedAt:null,          liked:false, views:2750, addedAt: new Date("2026-06-12"), gradient:["#1a2440","#0d0d0f"] },
  { id:"p5",  categoryId:"8",  title:"IZ Slice – H-back kicks down EMOL",   platform:"twitter",   sourceUrl:"https://x.com/CoachSample/status/12",  savedAt:null,          liked:false, views: 330, addedAt: new Date("2026-06-11"), gradient:["#2a1a0d","#0d0d0f"] },
  { id:"p6",  categoryId:"17", title:"Glance RPO vs. Cover 3 – LB conflict",platform:"twitter",   sourceUrl:"https://x.com/CoachSample/status/13",  savedAt:"Glance RPO",  liked:true,  views:1080, addedAt: new Date("2026-06-10"), gradient:["#0d2a1a","#0d0d0f"] },
  { id:"p7",  categoryId:"4",  title:"Bubble Screen – Crack & Wrap",        platform:"instagram", sourceUrl:"https://www.instagram.com/p/jkl012/",   savedAt:null,          liked:false, views: 720, addedAt: new Date("2026-06-09"), gradient:["#1a2440","#0d0d0f"] },
  { id:"p8",  categoryId:"16", title:"Bubble RPO – TE flat, slot arc",      platform:"twitter",   sourceUrl:"https://x.com/CoachSample/status/15",  savedAt:null,          liked:true,  views:1430, addedAt: new Date("2026-06-08"), gradient:["#0d2a1a","#0d0d0f"] },
  { id:"p9",  categoryId:"10", title:"Power O with TE kick – goal line",    platform:"twitter",   sourceUrl:"https://x.com/CoachSample/status/16",  savedAt:"Gap Schemes",  liked:false, views: 610, addedAt: new Date("2026-06-07"), gradient:["#2a1a0d","#0d0d0f"] },
];

const SAMPLE_IDS = new Set<string>(FEED.map(p => p.id));

// ─── User-imported plays (persisted to localStorage) ──────────────────────────
type UserPlayItem = typeof FEED[number];
const USER_PLAYS_KEY = "playbook.userPlays.v1";
function loadUserPlays(): UserPlayItem[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(USER_PLAYS_KEY);
    if (!raw) return [];
    // addedAt is serialized as an ISO string — revive it to a Date.
    return (JSON.parse(raw) as UserPlayItem[]).map(p => ({ ...p, addedAt: new Date(p.addedAt) }));
  } catch { return []; }
}
function saveUserPlays(plays: UserPlayItem[]) {
  try { localStorage.setItem(USER_PLAYS_KEY, JSON.stringify(plays)); } catch {}
}
// Module-level mirror so the FEED-derived helpers below (playsInCat, affinity)
// see imported plays synchronously, even before React re-renders.
let USER_PLAYS: UserPlayItem[] = loadUserPlays();
// Everything the app shows = imported plays (newest first) + the seeded FEED.
function allPlays(): UserPlayItem[] { return [...USER_PLAYS, ...FEED]; }

type SocialPlatform = "twitter" | "instagram" | "tiktok" | "facebook";

/** True for links on a platform PlaySave can play (X, Instagram, TikTok, Facebook). */
function isSupportedClipUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^(www|m|mobile|vm|vt)\./, "");
    return /(^|\.)(x\.com|twitter\.com|instagram\.com|tiktok\.com|facebook\.com|fb\.watch|fb\.com)$/.test(host);
  } catch { return false; }
}

function detectPlatform(url: string): SocialPlatform {
  if (/(?:twitter\.com|x\.com)/i.test(url)) return "twitter";
  if (/tiktok\.com|vm\.tiktok/i.test(url)) return "tiktok";
  if (/facebook\.com|fb\.watch|\bfb\.com\b/i.test(url)) return "facebook";
  return "instagram";
}

/** Build a play from a clip categorized in the Share Extension. */
function staffPlayToFeedPlay(sp: StaffPlay): FeedPlay {
  // File by category name so staff plays land in the same tile as the coach's own copy,
  // even when the stored id came from another coach's custom category.
  const byName = sp.category_name ? findCatByName(sp.category_name) : undefined;
  const base = makeCategorizedPlay(sp.source_url, byName?.id || sp.category_id || "offense", sp.category_name || "Offense");
  return {
    ...base,
    id: `staff-${sp.id}`,
    categoryId: byName?.id || base.categoryId,
    title: sp.title || base.title,
    platform: (sp.source_platform || base.platform) as FeedPlay["platform"],
    embedUrl: sp.embed_url || (base as FeedPlay).embedUrl,
    thumbnailUrl: sp.thumbnail_url || (base as FeedPlay).thumbnailUrl,
    addedAt: sp.created_at ? new Date(sp.created_at) : (base as UserPlayItem).addedAt,
    savedAt: `${sp.category_name} · Saved by ${formatStaffCoachName(sp.saved_by_name)}`,
  } as FeedPlay;
}

function makeCategorizedPlay(url: string, categoryId: string, categoryName?: string): UserPlayItem {
  let sourceUrl = url;
  try { sourceUrl = canonicalizeSourceUrl(url); } catch {}
  const catName = categoryName || CATEGORIES.find(c => c.id === categoryId)?.name || "Playbook";
  return {
    id: `user-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    categoryId,
    title: `${catName} clip`,
    platform: detectPlatform(sourceUrl),
    sourceUrl,
    savedAt: catName,
    liked: false,
    views: 0,
    addedAt: new Date(),
    gradient: ["#1a2440", "#0d0d0f"],
  };
}

/** A clip shared from the extension that hasn't been categorized yet. */
function makeUncategorizedPlay(url: string): UserPlayItem {
  let sourceUrl = url;
  try { sourceUrl = canonicalizeSourceUrl(url); } catch {}
  return {
    id: `user-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    categoryId: "inbox", // reserved — triggers full-screen intake, not a real category
    title: "New shared clip",
    platform: detectPlatform(sourceUrl),
    sourceUrl,
    savedAt: null,
    liked: false,
    views: 0,
    addedAt: new Date(),
    gradient: ["#1a2440", "#0d0d0f"],
  };
}

function isInboxPlay(p: { categoryId: string; savedAt: string | null }): boolean {
  return p.categoryId === "inbox" || (p.categoryId === "" && !p.savedAt);
}

const PlaysCtx = createContext<{
  plays: UserPlayItem[];
  addPlay: (p: UserPlayItem) => void;
  removePlay: (id: string) => UserPlayItem | undefined;
  movePlay: (id: string, categoryId: string, categoryName: string) => void;
  restorePlay: (p: UserPlayItem) => void;
  feed?: UserPlayItem[];
}>({
  plays: FEED, addPlay: () => {}, removePlay: () => undefined, movePlay: () => {}, restorePlay: () => {},
});
function usePlays() { return useContext(PlaysCtx); }

function topLevelCats() { return CATEGORIES.filter(c => !c.parentId).sort((a, b) => a.sort - b.sort); }
function children(pid: string) { return CATEGORIES.filter(c => c.parentId === pid).sort((a, b) => a.sort - b.sort); }
function leafCats() {
  const hasChildren = new Set(CATEGORIES.filter(c => c.parentId).map(c => c.parentId!));
  return CATEGORIES.filter(c => !hasChildren.has(c.id));
}
function parentName(catId: string) {
  const cat = CATEGORIES.find(c => c.id === catId);
  if (!cat?.parentId) return null;
  return CATEGORIES.find(c => c.id === cat.parentId)?.name ?? null;
}
function descendantIds(catId: string): Set<string> {
  const ids = new Set<string>([catId]);
  CATEGORIES.filter(c => c.parentId === catId).forEach(c => {
    descendantIds(c.id).forEach(id => ids.add(id));
  });
  return ids;
}
function playsInCat(catId: string) {
  const ids = descendantIds(catId);
  // Only the coach's own saved clips — seeded sample clips (many with
  // placeholder URLs that never play) made categories look full but empty.
  return USER_PLAYS.filter(p => ids.has(p.categoryId));
}

// ─── In-app muted autoplay (no re-hosted social files in Storage) ─────────────
function extractTweetId(url: string): string | null {
  const m = url.match(/(?:twitter\.com|x\.com)\/(?:\w+\/)?status(?:es)?\/(\d+)/i);
  return m?.[1] ?? null;
}

function extractTikTokVideoId(url: string): string | null {
  const m = url.match(/tiktok\.com\/@[^/]+\/video\/(\d+)/i)
    ?? url.match(/tiktok\.com\/embed(?:\/v2)?\/(\d+)/i);
  return m?.[1] ?? null;
}

function extractInstagramShortcode(url: string): string | null {
  const m = url.match(/instagram\.com\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/i);
  return m?.[1] ?? null;
}

type FeedPlay = typeof FEED[number] & {
  thumbnailUrl?: string;
  videoStoragePath?: string;
  embedUrl?: string;
  feedMeta?: FeedMetaInfo;
};
/** PLA-37: what the feed ranker knows about a shared-feed clip. */
type FeedMetaInfo = { kind: "share" | "auto"; account: string | null; saves: number; likes: number };

/** Local sample files for seeded X clips when CDN is blocked (dev/demo). */
const PREVIEW_LOCAL_STREAM: Record<string, string> = {
  "1980441997854011558": "/sample-play.mp4",
  "2069447298044620972": "/play-2069447298044620972.mp4",
  "2069095673417318780": "/play-2069095673417318780.mp4",
};

function syndicationToken(id: string): string {
  return ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, "");
}

/** PLA-63: 720p hard minimum. Pick the HIGHEST MP4 whose short side is >= 720
 *  (min(width, height) >= 720, so portrait 720x1280 and landscape 1280x720 both qualify).
 *  Returns null when the post has no such file, so the feed drops the clip instead of
 *  ever playing it below 720p. Files whose URL carries no dimensions are only used when
 *  no variant has known dimensions; the decoded frame size is then checked on the element. */
function mp4UrlShortSide(url: string): number {
  const dims = url.match(/\/(\d{2,5})x(\d{2,5})\//);
  return dims ? Math.min(Number(dims[1]), Number(dims[2])) : 0;
}
function pickMp4Variant(variants: Array<Record<string, unknown>>): string | null {
  const mp4s = variants
    .filter(v => typeof v.url === "string" && (v.content_type === "video/mp4" || !v.content_type))
    .map(v => {
      const url = v.url as string;
      return { url, bitrate: (v.bitrate as number) ?? 0, shortSide: mp4UrlShortSide(url) };
    });
  if (mp4s.length === 0) return null;
  // PLA-63: 720p hard minimum, pick the smallest >=720p variant first (720p over
  // 2.7K/1080p) so LTE and iOS hardware decoders start clips instantly.
  const hd = mp4s
    .filter(v => v.shortSide >= 720)
    .sort((a, b) => a.shortSide - b.shortSide || a.bitrate - b.bitrate);
  if (hd.length > 0) return hd[0].url;
  if (mp4s.every(v => v.shortSide === 0)) {
    return mp4s.sort((a, b) => b.bitrate - a.bitrate)[0].url;
  }
  return null;
}

/** Same-origin relay. Nothing is stored — the edge function streams the temporary CDN URL.
 *  Only a fallback: the page sends no Referer (see index.html), so the <video> can
 *  stream straight from video.twimg.com. */
function proxiedVideoUrl(url: string): string {
  // Vite dev middleware serves /tw-video. Production is the Vercel edge function.
  const path = import.meta.env.DEV ? "/tw-video" : "/api/tw-video";
  return `${path}?v=2&url=${encodeURIComponent(url)}`;
}

const isTwimgDirect = (u: string) => /^https:\/\/video\.twimg\.com\//.test(u);
/** Set once a direct stream is refused in this webview (a Referer-checking CDN, an old
 *  shell); from then on every clip goes through the relay first. */
let directBlocked = false;

function videoSrcFor(rawUrl: string): string {
  return directBlocked ? proxiedVideoUrl(rawUrl) : rawUrl;
}

const streamCache = new Map<string, string | null>();
const streamInFlight = new Map<string, Promise<string | null>>();

// Resolved X media is remembered on the device so a repeat visit starts without
// the lookup. X's file paths are stable (no signature), so a long TTL is fine;
// a clip that fails is dropped (forgetTwitterStream) and looked up again.
const XMEDIA_KEY = "pb.xmedia.v6."; // v6: smallest >=720p (720p first, not 2.7K)
const XMEDIA_TTL_MS = 12 * 3600e3;
function readXMedia(id: string, allowStale = false): { video: string; poster: string | null } | null {
  const offline = typeof navigator !== "undefined" && navigator.onLine === false;
  try {
    const raw = localStorage.getItem(XMEDIA_KEY + id);
    if (raw) {
      const o = JSON.parse(raw) as { t: number; video: string | null; poster: string | null };
      if (o && o.video) {
        const fresh = Date.now() - o.t <= XMEDIA_TTL_MS;
        if (fresh || allowStale || offline || hasCachedVideo(o.video)) {
          // 720p floor: a remembered file below 720 on the short side is never reused.
          const short = mp4UrlShortSide(o.video);
          if (short > 0 && short < 720) { dropXMedia(id); return null; }
          return { video: o.video, poster: o.poster ?? null };
        }
      }
    }
  } catch { /* ignore */ }
  if (allowStale || offline) {
    const fallback = getOfflineTweetVideoUrl(id);
    if (fallback && hasCachedVideo(fallback)) return { video: fallback, poster: null };
  }
  return null;
}
function writeXMedia(id: string, video: string, poster: string | null) {
  rememberTweetVideoUrl(id, video);
  try { localStorage.setItem(XMEDIA_KEY + id, JSON.stringify({ t: Date.now(), video, poster })); } catch { /* full / private mode */ }
}
function dropXMedia(id: string) { try { localStorage.removeItem(XMEDIA_KEY + id); } catch { /* ignore */ } }

/** One syndication request per tweet answers BOTH the playable stream and the
 *  poster still (they used to be two separate requests, and every card in a
 *  150-clip feed fired its own poster request at mount). The stream is the raw
 *  MP4 on video.twimg.com (PLA-34), relayed only if direct playback was refused. */
type TwitterMedia = { stream: string | null; poster: string | null; failed?: boolean };
const mediaInFlight = new Map<string, Promise<TwitterMedia>>();
function fetchTwitterMedia(id: string, mediaRetry = false): Promise<TwitterMedia> {
  const cached = readXMedia(id);
  if (cached) return Promise.resolve({ stream: videoSrcFor(cached.video), poster: cached.poster });
  const pending = mediaRetry ? undefined : mediaInFlight.get(id);
  if (pending) return pending;
  const lookup = (async (): Promise<TwitterMedia> => {
    try {
      // PLA-46: X's syndication endpoint started answering 403 for every post,
      // so the lookup goes through our own /api/x-media (same JSON shape),
      // which falls back to another public source for the same twimg MP4.
      // v=2: earlier "unavailable" answers were cached at some edges for hours;
      // a new query string skips those stale entries.
      const endpoint = `/api/x-media?id=${id}&v=3${mediaRetry ? `&r=${Date.now()}` : ""}`;
      const res = await fetch(endpoint);
      if (!res.ok) return { stream: null, poster: null, failed: true };
      if (!/\bjson\b/i.test(res.headers.get("content-type") ?? "")) return { stream: null, poster: null, failed: true };
      const payload = await res.json();
      const mediaDetails: Array<Record<string, unknown>> = payload?.mediaDetails ?? [];
      const posterMedia = mediaDetails.find(x => typeof x.media_url_https === "string");
      const poster = (posterMedia?.media_url_https as string | undefined) ?? null;
      for (const media of mediaDetails) {
        const type = media.type as string | undefined;
        if (type !== "video" && type !== "animated_gif") continue;
        const variants = (media.video_info as { variants?: Array<Record<string, unknown>> })
          ?.variants ?? [];
        const url = pickMp4Variant(variants);
        if (url) { writeXMedia(id, url, poster); return { stream: videoSrcFor(url), poster }; }
      }
      // "Unavailable" can be a stale or temporary answer: check once more with a
      // fresh lookup before the feed skips the clip.
      if (!mediaRetry) {
        await new Promise(r => setTimeout(r, 700));
        const again = await fetchTwitterMedia(id, true);
        if (again.stream || again.failed) return again;
      }
      return { stream: null, poster };
    } catch { return { stream: null, poster: null, failed: true }; /* syndication unavailable */ }
  })().then(m => { if (!mediaRetry) mediaInFlight.delete(id); return m; });
  if (!mediaRetry) mediaInFlight.set(id, lookup);
  return lookup;
}


/** Resolve up to 4 uncached X clips in a single edge round trip for instant cold opens. */
const batchInFlight = new Set<string>();
function prefetchTwitterMediaBatch(urls: string[]) {
  const ids: string[] = [];
  for (const u of urls) {
    const id = extractTweetId(u);
    if (!id || PREVIEW_LOCAL_STREAM[id] || streamCache.has(id) || readXMedia(id) || mediaInFlight.has(id) || batchInFlight.has(id)) continue;
    ids.push(id);
    if (ids.length >= 4) break;
  }
  if (ids.length < 2) return;
  for (const id of ids) batchInFlight.add(id);
  const req = fetch(`/api/x-media?ids=${ids.join(",")}&v=3`)
    .then(r => (r.ok && /\bjson\b/i.test(r.headers.get("content-type") ?? "") ? r.json() : null))
    .then((payload: { items?: Record<string, { mediaDetails?: Array<Record<string, unknown>> }> } | null) => {
      const items = payload?.items;
      if (!items || typeof items !== "object") return;
      for (const id of ids) {
        const entry = items[id];
        if (!entry || !Array.isArray(entry.mediaDetails)) continue;
        const posterMedia = entry.mediaDetails.find(x => typeof x.media_url_https === "string");
        const poster = (posterMedia?.media_url_https as string | undefined) ?? null;
        if (poster) { posterCache.set(id, poster); preloadImage(poster); }
        let foundUrl: string | null = null;
        for (const media of entry.mediaDetails) {
          const type = media.type as string | undefined;
          if (type !== "video" && type !== "animated_gif") continue;
          const variants = (media.video_info as { variants?: Array<Record<string, unknown>> })?.variants ?? [];
          const url = pickMp4Variant(variants);
          if (url) { foundUrl = url; break; }
        }
        if (foundUrl) {
          writeXMedia(id, foundUrl, poster);
          streamCache.set(id, videoSrcFor(foundUrl));
        }
      }
    })
    .catch(() => { /* individual fetchTwitterMedia will still resolve */ })
    .finally(() => { for (const id of ids) batchInFlight.delete(id); });
  // Let any concurrent single-clip fetch reuse this batch result if it resolves first.
  for (const id of ids) {
    if (!mediaInFlight.has(id)) {
      const p: Promise<TwitterMedia> = req.then(() => {
        if (mediaInFlight.get(id) === p) mediaInFlight.delete(id);
        const hit = readXMedia(id);
        if (hit) return { stream: videoSrcFor(hit.video), poster: hit.poster };
        return fetchTwitterMedia(id);
      });
      mediaInFlight.set(id, p);
      p.finally(() => { if (mediaInFlight.get(id) === p) mediaInFlight.delete(id); });
    }
  }
}

const posterCache = new Map<string, string | null>();
/** Poster image for an X video (for playbook thumbnails) — not stored. */
function resolveTwitterPoster(sourceUrl: string): Promise<string | null> {
  const id = extractTweetId(sourceUrl);
  if (!id) return Promise.resolve(null);
  if (posterCache.has(id)) return Promise.resolve(posterCache.get(id)!);
  return fetchTwitterMedia(id).then(m => {
    // A failed lookup (offline / rate limit) is not an answer: never cache it,
    // so it cannot mark a playable clip as unavailable.
    if (m.failed) return null;
    posterCache.set(id, m.poster);
    if (!streamCache.has(id)) streamCache.set(id, m.stream);
    return m.poster;
  });
}

/** Temporary X stream for muted <video> autoplay — not stored. */
function resolveTwitterStream(sourceUrl: string): Promise<string | null> {
  const id = extractTweetId(sourceUrl);
  if (!id) return Promise.resolve(null);
  if (PREVIEW_LOCAL_STREAM[id]) return Promise.resolve(PREVIEW_LOCAL_STREAM[id]);
  if (streamCache.has(id)) return Promise.resolve(streamCache.get(id)!);
  const pending = streamInFlight.get(id);
  if (pending) return pending;
  const lookup = fetchTwitterMedia(id).then(async m => {
    // One quiet retry for a transient failure before calling the clip unavailable.
    if (m.failed) {
      const stale = readXMedia(id, true);
      if (stale?.video) {
        const s = videoSrcFor(stale.video);
        streamCache.set(id, s);
        if (stale.poster && !posterCache.has(id)) posterCache.set(id, stale.poster);
        streamInFlight.delete(id);
        return s;
      }
      await new Promise(r => setTimeout(r, 700));
      m = await fetchTwitterMedia(id);
    }
    streamCache.set(id, m.stream);
    if (!posterCache.has(id)) posterCache.set(id, m.poster);
    streamInFlight.delete(id);
    return m.stream;
  }, () => {
    streamInFlight.delete(id);
    return null;
  });
  streamInFlight.set(id, lookup);
  return lookup;
}

/** Drop a cached X stream so "Try again" re-resolves a fresh (unexpired) URL. */
function forgetTwitterStream(sourceUrl: string) {
  const id = extractTweetId(sourceUrl);
  if (id) { streamCache.delete(id); streamInFlight.delete(id); dropXMedia(id); }
}

/** X stream for a card: null while resolving, "" once resolved with no
 *  playable stream (deleted / private / no video), else the URL. */
function useTwitterAutoplay(
  play: FeedPlay | null | undefined,
  isActive: boolean,
  warm = false,
  attempt = 0,
): string | null {
  const [src, setSrc] = useState<string | null>(() => {
    if (!play || play.platform !== "twitter") return null;
    if (play.videoStoragePath) return play.videoStoragePath;
    const id = extractTweetId(play.sourceUrl);
    if (id && PREVIEW_LOCAL_STREAM[id]) return PREVIEW_LOCAL_STREAM[id];
    if (id && streamCache.has(id)) return streamCache.get(id) ?? "";
    if (id) {
      const cached = readXMedia(id);
      if (cached) return videoSrcFor(cached.video);
    }
    return null;
  });
  const wanted = isActive || warm;

  useEffect(() => {
    if (!play || play.platform !== "twitter") { setSrc(null); return; }
    if (play.videoStoragePath) { setSrc(play.videoStoragePath); return; }
    if (!wanted) return;
    let cancelled = false;
    resolveTwitterStream(play.sourceUrl).then(url => {
      if (!cancelled) setSrc(url ?? "");
    });
    return () => { cancelled = true; };
  }, [wanted, play, play?.platform, play?.sourceUrl, play?.videoStoragePath, attempt]);

  return src;
}

/** Resolve an on-device cached URL for rawUrl when available (native playsave-cache://,
 *  SW /__pb_vcache/*.mp4, or WKWebView blob:). Upgrades seamlessly when a clip finishes
 *  caching if allowUpgrade is true (e.g. while buffered ahead or before first frame),
 *  never interrupting an already-playing clip on screen. */
function useCachedVideoUrl(rawUrl: string | null | undefined, allowUpgrade: boolean): string | null {
  const [localUrl, setLocalUrl] = useState<string | null>(() => getCachedVideoUrlSync(rawUrl));
  const allowRef = useRef(allowUpgrade);
  allowRef.current = allowUpgrade;

  useEffect(() => {
    const sync = getCachedVideoUrlSync(rawUrl);
    setLocalUrl(sync);
    if (!rawUrl || isCachedVideoUrl(rawUrl)) return;
    return subscribeVideoCache(rawUrl, (readyUrl) => {
      if (allowRef.current) setLocalUrl(readyUrl);
    });
  }, [rawUrl]);

  return localUrl;
}

/** TikTok's official embed player: autoplay, loop, muted, no controls/play button. */
function tiktokPlayerUrl(id: string): string {
  return `https://www.tiktok.com/player/v1/${id}?autoplay=1&loop=1&force_muted=1`
    + "&controls=0&progress_bar=0&play_button=0&volume_control=0&fullscreen_button=0"
    + "&timestamp=0&music_info=0&description=0&rel=0&native_context_menu=0&closed_caption=0";
}


// ─── Instagram direct media (PLA-39) ─────────────────────────────────────────
// Instagram embeds only play through the native shell's injected script, and in a
// 240 px preview box the embed page shows its header with the play cut off.
// /api/ig-media looks up the post's own CDN file; the app streams it straight
// from cdninstagram.com into a <video> (never stored, never re-hosted).
type IgMedia = { kind: "video" | "image" | "none"; video: string | null; poster: string | null };
const igMediaCache = new Map<string, IgMedia>();
const igMediaInflight = new Map<string, Promise<IgMedia>>();
function instagramCodeOf(play: { platform?: string; sourceUrl: string } | null | undefined): string | null {
  if (!play || !play.sourceUrl) return null;
  if (play.platform !== "instagram" && !/instagram\.com/i.test(play.sourceUrl)) return null;
  return extractInstagramShortcode(play.sourceUrl);
}
function resolveInstagramMedia(code: string): Promise<IgMedia> {
  const hit = igMediaCache.get(code);
  if (hit) return Promise.resolve(hit);
  let p = igMediaInflight.get(code);
  if (!p) {
    p = fetch(`/api/ig-media?code=${encodeURIComponent(code)}`)
      .then(r => (r.ok ? r.json() : null))
      .then((m: IgMedia | null) => {
        const out: IgMedia = m && (m.kind === "video" || m.kind === "image") ? m : { kind: "none", video: null, poster: null };
        if (out.kind !== "none") igMediaCache.set(code, out);
        return out;
      })
      .catch((): IgMedia => ({ kind: "none", video: null, poster: null }))
      .finally(() => { igMediaInflight.delete(code); });
    igMediaInflight.set(code, p);
  }
  return p;
}
/** undefined while resolving, null when the clip is not from Instagram. */
function useInstagramMedia(play: FeedPlay | null | undefined, wanted = true): IgMedia | null | undefined {
  const code = instagramCodeOf(play);
  const [media, setMedia] = useState<IgMedia | null | undefined>(() => (!code ? null : igMediaCache.get(code)));
  useEffect(() => {
    if (!code) { setMedia(null); return; }
    const hit = igMediaCache.get(code);
    if (hit) { setMedia(hit); return; }
    setMedia(undefined);
    if (!wanted) return;
    let live = true;
    void resolveInstagramMedia(code).then(m => { if (live) setMedia(m); });
    return () => { live = false; };
  }, [code, wanted]);
  return media;
}

// ─── Facebook direct media (PLA-48) ──────────────────────────────────────────
// Facebook's video plugin answers "Video Unavailable" for the share links the
// Facebook app hands out (facebook.com/share/r/..., share/v/...) and for reel
// links, so those clips fell back to "Open in Facebook". /api/fb-media looks up
// the clip's own CDN file from Facebook's public pages; the app streams it
// straight from fbcdn.net into a <video> (never stored, never re-hosted).
// Unresolvable clips (private, deleted, fb.watch) keep the plugin / "Open in
// Facebook" fallback.
type FbMedia = { kind: "video" | "none"; video: string | null; poster: string | null };
const fbMediaCache = new Map<string, FbMedia>();
const fbMediaInflight = new Map<string, Promise<FbMedia>>();
function facebookUrlOf(play: { platform?: string; sourceUrl: string } | null | undefined): string | null {
  if (!play || !play.sourceUrl) return null;
  if (play.platform !== "facebook" && !/(^|\/\/|\.)(facebook\.com|fb\.watch|fb\.com)\//i.test(play.sourceUrl)) return null;
  return play.sourceUrl;
}
function resolveFacebookMedia(url: string): Promise<FbMedia> {
  const hit = fbMediaCache.get(url);
  if (hit) return Promise.resolve(hit);
  let p = fbMediaInflight.get(url);
  if (!p) {
    p = fetch(`/api/fb-media?url=${encodeURIComponent(url)}`)
      .then(r => (r.ok ? r.json() : null))
      .then((m: FbMedia | null) => {
        const out: FbMedia = m && m.kind === "video" && m.video ? { kind: "video", video: m.video, poster: m.poster ?? null } : { kind: "none", video: null, poster: m?.poster ?? null };
        if (out.kind === "video") fbMediaCache.set(url, out);
        return out;
      })
      .catch((): FbMedia => ({ kind: "none", video: null, poster: null }))
      .finally(() => { fbMediaInflight.delete(url); });
    fbMediaInflight.set(url, p);
  }
  return p;
}
/** undefined while resolving, null when the clip is not from Facebook. */
function useFacebookMedia(play: FeedPlay | null | undefined, wanted = true): FbMedia | null | undefined {
  const url = facebookUrlOf(play);
  const [media, setMedia] = useState<FbMedia | null | undefined>(() => (!url ? null : fbMediaCache.get(url)));
  useEffect(() => {
    if (!url) { setMedia(null); return; }
    const hit = fbMediaCache.get(url);
    if (hit) { setMedia(hit); return; }
    setMedia(undefined);
    if (!wanted) return;
    let live = true;
    void resolveFacebookMedia(url).then(m => { if (live) setMedia(m); });
    return () => { live = false; };
  }, [url, wanted]);
  return media;
}

/** Official embed URL for TikTok / IG / FB. */
function officialEmbedUrl(play: FeedPlay | null | undefined): string | null {
  if (!play) return null;
  // X's embed player always needs a play tap, so X only plays via the muted
  // temporary stream (useTwitterAutoplay); unavailable posts get "Open on X".
  if (play.platform === "twitter" || extractTweetId(play.sourceUrl)) return null;

  const tiktokId = extractTikTokVideoId(play.sourceUrl)
    ?? (play.embedUrl ? extractTikTokVideoId(play.embedUrl) : null);
  if (tiktokId) return tiktokPlayerUrl(tiktokId);

  if (play.embedUrl) return play.embedUrl;

  const igCode = extractInstagramShortcode(play.sourceUrl);
  if (igCode) {
    const isReel = /instagram\.com\/(?:reel|reels)\//i.test(play.sourceUrl);
    return `https://www.instagram.com/${isReel ? "reel" : "p"}/${igCode}/embed/`;
  }

  if (play.platform === "facebook" || /facebook\.com|fb\.watch|\bfb\.com\b/i.test(play.sourceUrl)) {
    return `https://www.facebook.com/plugins/video.php?href=${encodeURIComponent(play.sourceUrl)}&show_text=false&autoplay=true&mute=1&width=320&height=560&t=0`;
  }

  return null;
}

/** `dim` once the clip itself is playing: the still behind a letterboxed clip becomes a
 *  blurred, darkened fill (TikTok / Reels style) instead of a second, different-looking
 *  frame above and below the video. */
function PlayMediaBackdrop({ play, dim = false }: { play: FeedPlay; dim?: boolean }) {
  if (play.thumbnailUrl) {
    return (
      <img src={play.thumbnailUrl} alt=""
        style={{ position:"absolute", inset:0, width:"100%", height:"100%",
          objectFit:"cover",
          ...(dim ? { filter:"blur(28px) brightness(0.5)", transform:"scale(1.15)" } : {}),
          transition:"filter .3s ease" }} />
    );
  }
  return (
    <div style={{ position:"absolute", inset:0,
      background:`linear-gradient(200deg, ${play.gradient[0]} 0%, #000 100%)` }} />
  );
}

function platformOpenLabel(platform: string): string {
  switch (platform) {
    case "twitter": return "Open on X";
    case "tiktok": return "Open in TikTok";
    case "facebook": return "Open in Facebook";
    case "instagram": return "Open in Instagram";
    default: return "Open source";
  }
}

function platformViewLabel(platform: string): string {
  switch (platform) {
    case "twitter": return "View on X";
    case "tiktok": return "View on TikTok";
    case "facebook": return "View on Facebook";
    case "instagram": return "View on IG";
    default: return "View source";
  }
}

/** Auto-generated labels like "Gap Schemes clip" / "Shared clip": nothing the coach needs over the video. */
function isGenericClipTitle(title: string | null | undefined): boolean {
  const t = (title ?? "").trim();
  return !t || /^.+\sclip$/i.test(t) || /^(new shared clip|shared clip|saved clip|instagram post|facebook video)$/i.test(t);
}

function platformOriginalLabel(platform: string): string {
  switch (platform) {
    case "twitter": return "View original on X";
    case "tiktok": return "View original on TikTok";
    case "facebook": return "View original on Facebook";
    case "instagram": return "View original on Instagram";
    default: return "View original";
  }
}

/** Official embed iframe with autoplay permission (TikTok / IG / FB). */
function OfficialEmbedPlayer({
  embedUrl,
  isActive,
  warm = false,
  onUnavailable,
}: {
  embedUrl: string;
  isActive: boolean;
  warm?: boolean;
  onUnavailable?: () => void;
}) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const unavailableRef = useRef(onUnavailable);
  unavailableRef.current = onUnavailable;
  const isTikTok = /tiktok\.com\/player\//.test(embedUrl);
  // IG / FB frames are NEVER shown until they report that their own <video>
  // is playing (the app's injected script then hides every piece of platform
  // UI and fills the frame with just the video). Until then — loading, blocked
  // by Low Power Mode, error — the card shows our own poster/loading frame,
  // never Instagram's or Facebook's interface.
  const autoplayOff = useAutoplayBlocked();
  const nativeAutoplay = !isTikTok && NativeBridge.available;
  const [embedPlaying, setEmbedPlaying] = useState(false);
  const [embedReady, setEmbedReady] = useState(false);
  useEffect(() => {
    setEmbedPlaying(false);
    setEmbedReady(false);
  }, [embedUrl]);
  useEffect(() => {
    if (isTikTok) return;
    const onMsg = (e: MessageEvent) => {
      if (e.source !== frameRef.current?.contentWindow) return;
      const st = (e.data as { pbEmbed?: string })?.pbEmbed;
      if (st === "playing") { setEmbedPlaying(true); setEmbedReady(true); }
      if (st === "unavailable") unavailableRef.current?.();
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, [embedUrl, isTikTok]);
  // An embed the owner disabled (or that never reports) must not sit on screen
  // as a dead frame. Not while autoplay is merely restricted: it is retried.
  useEffect(() => {
    if (!isActive || embedReady || embedPlaying || autoplayOff) return;
    if (!isTikTok && !NativeBridge.available) return;
    const limit = isTikTok ? 8000 : 7000;
    const t = window.setTimeout(() => unavailableRef.current?.(), limit);
    return () => window.clearTimeout(t);
  }, [isActive, embedReady, embedPlaying, embedUrl, isTikTok, autoplayOff]);
  useEffect(() => {
    if (!isActive || !isTikTok) return;
    const send = (type: string, value?: number) =>
      frameRef.current?.contentWindow?.postMessage(
        { "x-tiktok-player": true, type, value }, "*");
    const onMsg = (e: MessageEvent) => {
      if (e.source !== frameRef.current?.contentWindow) return;
      const d = e.data as { type?: string; value?: unknown } | null;
      if (!d || typeof d !== "object") return;
      if (d.type === "onPlayerReady") { setEmbedReady(true); send("mute"); send("play"); }
      if (d.type === "onStateChange" && d.value === 1) setEmbedPlaying(true);
      // loop=1 should handle this; restart defensively if the player stops.
      if (d.type === "onStateChange" && (d.value === 0 || d.value === 2)) { send("seekTo", 0); send("play"); }
      if (d.type === "onPlayerError") unavailableRef.current?.();
    };
    window.addEventListener("message", onMsg);
    // Also nudge mute+play for the first seconds in case the ready event is missed
    // (WKWebView sometimes needs an explicit play after load).
    let n = 0;
    const iv = window.setInterval(() => { send("mute"); send("play"); if (++n > 8) window.clearInterval(iv); }, 1200);
    return () => { window.removeEventListener("message", onMsg); window.clearInterval(iv); };
  }, [isActive, isTikTok, embedUrl]);
  // TikTok is not preloaded: two live TikTok players trigger its "Watch on TikTok" gate.
  if (!isActive && !(warm && nativeAutoplay)) return null;
  return (
    <iframe
      ref={frameRef}
      title="Official platform embed"
      src={embedUrl}
      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
      allowFullScreen
      referrerPolicy="strict-origin-when-cross-origin"
      onError={() => onUnavailable?.()}
      style={{
        position: "absolute",
        inset: 0,
        width: "100%",
        height: "100%",
        border: "none",
        background: "transparent",
        zIndex: 1,
        opacity: !isTikTok && !embedPlaying ? 0 : 1,
        transition: "opacity .15s",
        // TikTok autoplays via its player API and IG/FB via the app's injected
        // script, so every touch goes to our UI (hold-for-2x, pause, buttons).
        pointerEvents: "none",
      }}
    />
  );
}

/**
 * iOS refuses muted autoplay for <video> while the phone is in Low Power Mode
 * (or under heavy thermal throttling): play() rejects with NotAllowedError and
 * WKWebView's mediaTypesRequiringUserActionForPlayback = [] does not override
 * it (WebKit MediaElementSession "Video low power mode restriction"). The
 * restriction is per element and lifts when play() runs inside a user gesture.
 * There is NO "Tap to play" UI: the clip simply keeps retrying silently (every
 * second, on visibility, on scroll settle, on any touch anywhere), and the iOS
 * shell runs window.__pbKick() through evaluateJavaScript, which WebKit treats
 * as a user gesture.
 */
const gestureVideos = new Set<HTMLVideoElement>();
let autoplayBlockedSeen = false;
const AUTOPLAY_BLOCKED_EVENT = "pb-autoplay-blocked";
function noteAutoplayBlocked() {
  if (autoplayBlockedSeen) return;
  autoplayBlockedSeen = true;
  window.dispatchEvent(new Event(AUTOPLAY_BLOCKED_EVENT));
}
/** `value` turning true only counts after it stayed true for `ms`; turning false is instant. */
function useDelayedFlag(value: boolean, ms: number): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!value) { setOn(false); return; }
    const t = window.setTimeout(() => setOn(true), ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return value && on;
}
/** True once this phone has refused muted autoplay (Low Power Mode). */
function useAutoplayBlocked(): boolean {
  const [blocked, setBlocked] = useState(autoplayBlockedSeen);
  useEffect(() => {
    const on = () => setBlocked(true);
    window.addEventListener(AUTOPLAY_BLOCKED_EVENT, on);
    if (autoplayBlockedSeen) on();
    return () => window.removeEventListener(AUTOPLAY_BLOCKED_EVENT, on);
  }, []);
  return blocked;
}
/** One silent 0.2 s probe at feed start, so even an Instagram/TikTok first
 *  card (no <video> of ours) learns that autoplay is off and stays tappable. */
let autoplayProbed = false;
function probeAutoplay() {
  if (autoplayProbed || typeof document === "undefined") return;
  autoplayProbed = true;
  try {
    const v = document.createElement("video");
    v.muted = true; v.defaultMuted = true; v.playsInline = true;
    v.setAttribute("muted", ""); v.setAttribute("playsinline", "");
    v.preload = "auto";
    v.src = "/autoplay-probe.mp4";
    const p = v.play();
    p?.then(() => { v.pause(); v.removeAttribute("src"); v.load(); })
      .catch((e: unknown) => { if ((e as { name?: string })?.name === "NotAllowedError") noteAutoplayBlocked(); });
  } catch { /* no media support */ }
}
let gestureUnlockInstalled = false;
/** 3-slot recycled <video> pool for the feed (prev, current, next).
 *  Reusing the same 3 HTMLVideoElement instances across swipes preserves their
 *  iOS WebKit user-gesture playback unlock (including in Low Power Mode). */
/** PLA-63: 11 recycled <video> elements, one per feed index mod 11, so every clip from
 *  5 behind to 5 ahead of the one on screen owns its own element (no slot collisions). */
const VIDEO_POOL_SIZE = 11;
/** Neighbours within this distance play muted and loop in the background; the rest of the
 *  warm window is fully buffered with its first frame decoded, and starts on arrival. */
const FEED_PLAY_RADIUS = 1;
const videoPool: HTMLVideoElement[] = [];
/** True once the opening clip has actually advanced a frame, so +2..+5 don't compete with cold launch. */
let firstClipAdvanced = false;
const firstClipListeners = new Set<() => void>();
function markFirstClipAdvanced() {
  if (firstClipAdvanced) return;
  firstClipAdvanced = true;
  for (const fn of firstClipListeners) fn();
  firstClipListeners.clear();
}

function configureVideoAttrs(v: HTMLVideoElement) {
  v.className = "pb-clip-video";
  v.defaultMuted = true;
  v.loop = true;
  v.autoplay = true;
  v.playsInline = true;
  v.controls = false;
  v.disablePictureInPicture = true;
  (v as HTMLVideoElement & { disableRemotePlayback?: boolean }).disableRemotePlayback = true;
  v.preload = "auto";
  v.setAttribute("muted", "");
  v.setAttribute("playsinline", "");
  v.setAttribute("webkit-playsinline", "");
  v.setAttribute("autoplay", "");
  v.setAttribute("loop", "");
  v.setAttribute("referrerpolicy", "no-referrer");
}

function getPooledVideo(slot: number): HTMLVideoElement {
  const idx = ((slot % VIDEO_POOL_SIZE) + VIDEO_POOL_SIZE) % VIDEO_POOL_SIZE;
  if (!videoPool[idx]) {
    const v = document.createElement("video");
    configureVideoAttrs(v);
    v.muted = true;
    Object.assign(v.style, {
      position: "absolute",
      inset: "0",
      width: "100%",
      height: "100%",
      objectFit: "contain",
      objectPosition: "center",
      background: "transparent",
      opacity: "1",
    });
    videoPool[idx] = v;
  }
  return videoPool[idx];
}

/** Play a video, falling back to muted immediately on any rejection so iOS never
 *  leaves a clip frozen or showing a Play button. */
function playWithMutedFallback(v: HTMLVideoElement, wantUnmuted: boolean, onStillBlocked?: () => void) {
  if (v.dataset.pbPaused === "1") return;
  if (!wantUnmuted && !v.muted) v.muted = true;
  const p = v.play();
  if (!p || typeof p.catch !== "function") return;
  p.catch((e: unknown) => {
    const name = (e as { name?: string })?.name ?? "";
    if (name === "AbortError") {
      window.setTimeout(() => {
        if (v.isConnected && v.paused && v.dataset.pbPaused !== "1") {
          playWithMutedFallback(v, v.dataset.pbWant === "1" && feedSoundOn && !soundNeedsGesture && v.playbackRate === 1, onStillBlocked);
        }
      }, 80);
      return;
    }
    if (!v.muted) {
      v.muted = true;
      v.setAttribute("muted", "");
      if (!soundNeedsGesture) { soundNeedsGesture = true; emitSound(); }
      const p2 = v.play();
      p2?.catch?.((e2: unknown) => {
        if ((e2 as { name?: string })?.name === "NotAllowedError") onStillBlocked?.();
      });
      return;
    }
    if (name === "NotAllowedError") onStillBlocked?.();
  });
}

/** Plays the active clip AND all warm neighbours (prev/next, muted) right inside
 *  the user's swipe/tap gesture (and from the iOS shell's __pbKick). */
function unlockVideos() {
  const now = Date.now();
  for (const v of gestureVideos) {
    if (!v.isConnected || !v.src) continue;
    if (v.dataset.pbPaused === "1") continue;
    const isActiveWant = v.dataset.pbWant === "1";
    if (isActiveWant) {
      const wantSound = feedSoundOn && v.playbackRate === 1;
      if (wantSound && v.muted) {
        v.muted = false;
        if (soundNeedsGesture) { soundNeedsGesture = false; emitSound(); }
      } else if (!wantSound && !v.muted) {
        v.muted = true;
      }
      if (v.paused) {
        delete v.dataset.pbStuckAt;
        playWithMutedFallback(v, wantSound);
      } else if (v.readyState >= 2) {
        const lastT = Number(v.dataset.pbLastT ?? "-1");
        if (Math.abs(v.currentTime - lastT) < 0.01) {
          const since = Number(v.dataset.pbStuckAt || "0") || now;
          v.dataset.pbStuckAt = String(since);
          if (now - since >= 600) {
            v.dataset.pbStuckAt = String(now);
            try { v.pause(); v.currentTime = v.currentTime > 0.05 ? v.currentTime : 0.001; } catch { /* ignore */ }
            playWithMutedFallback(v, wantSound);
          }
        } else {
          v.dataset.pbLastT = String(v.currentTime);
          delete v.dataset.pbStuckAt;
          if (v.currentTime > 0.05) markFirstClipAdvanced();
        }
      }
    } else if (v.dataset.pbWarm === "1") {
      if (!v.muted) v.muted = true;
      if (v.paused) playWithMutedFallback(v, false);
    } else {
      // Buffer-only (±2..±5) or inactive: NEVER call play() (prevents AbortError thrashing
      // and iOS hardware decoder exhaustion). Pause any stray playing element immediately.
      if (!v.muted) v.muted = true;
      if (!v.paused) { try { v.pause(); } catch { /* ignore */ } }
    }
  }
}

/** PLA-63: start the clip a swipe is landing on, synchronously inside touchend.
 *  At touchend the snap animation has usually not finished, so the clip still on
 *  screen is the old one and is the only one marked pbWant. If the landing clip was
 *  paused (Low Power Mode can pause off-screen videos), starting it later from
 *  scrollend, a timer or a React effect is outside the gesture, and iOS can refuse
 *  that play(). So the landing clip is predicted from the finger movement and played
 *  here, while the gesture is still active. Muted until it is the active clip; the
 *  active-clip effect then applies the sound setting. */
function playFeedLandingClip(scroller: HTMLElement, landingIdx: number) {
  const kids = Array.from(scroller.children) as HTMLElement[];
  const spacer = kids.find(k => k.hasAttribute("data-feed-spacer"));
  const start = spacer ? Number(spacer.getAttribute("data-feed-spacer")) || 0 : 0;
  const cards = kids.filter(k => k.getAttribute("aria-hidden") !== "true");
  const card = cards[landingIdx - start];
  const v = card ? card.querySelector("video") : null;
  if (!v || !v.isConnected || !v.src || v.dataset.pbPaused === "1") return;
  if (!v.paused) return;
  if (v.dataset.pbWant !== "1") v.muted = true;
  const pr = v.play();
  if (pr && typeof pr.catch === "function") pr.catch(() => { /* scrollend / effect retry still runs */ });
}

function installGestureUnlock() {
  if (gestureUnlockInstalled || typeof document === "undefined") return;
  gestureUnlockInstalled = true;
  (window as unknown as { __pbKick?: () => void }).__pbKick = unlockVideos;
  // Every touch/swipe kicks all 3 pool elements inside the user gesture so
  // Low Power Mode and iOS WKWebView keep prev/active/next moving continuously.
  const unlock = () => {
    unlockVideos();
  };
  document.addEventListener("touchend", unlock, { capture: true, passive: true });
  document.addEventListener("click", unlock, { capture: true });
}

// ─── Feed sound (PLA-37) ─────────────────────────────────────────────────────
// TikTok / Reels behaviour: the clip on screen plays WITH sound, every other
// (preloaded) clip stays muted. The coach's choice is remembered across swipes and
// launches. The iOS shell sets mediaTypesRequiringUserActionForPlayback = [], so
// unmuted autoplay is allowed there. A browser that refuses sound without a tap
// falls back to muted autoplay (never a "Tap to play") and the next touch anywhere
// turns the sound on.
const FEED_SOUND_KEY = "pb.feedSound.v1";
let feedSoundOn = (() => { try { return localStorage.getItem(FEED_SOUND_KEY) !== "0"; } catch { return true; } })();
let soundNeedsGesture = false;
const FEED_SOUND_EVENT = "pb-feed-sound";
function emitSound() { window.dispatchEvent(new Event(FEED_SOUND_EVENT)); }
/** Unmute only the clip that should be playing (and only at 1x); mute the rest. */
function applyFeedSound() {
  for (const v of gestureVideos) {
    const want = v.dataset.pbWant === "1" && feedSoundOn && !soundNeedsGesture && v.playbackRate === 1;
    if (v.muted === want) v.muted = !want;
    if ((v.dataset.pbWant === "1" || v.dataset.pbWarm === "1") && v.paused && v.dataset.pbPaused !== "1") {
      playWithMutedFallback(v, want);
    }
  }
}
/** Runs inside the tap, so Safari accepts the unmute. */
function setFeedSound(on: boolean) {
  feedSoundOn = on;
  soundNeedsGesture = false;
  try { localStorage.setItem(FEED_SOUND_KEY, on ? "1" : "0"); } catch { /* private mode */ }
  applyFeedSound();
  emitSound();
}
/** Is the coach hearing sound right now (preference on and not waiting for a tap)? */
function useFeedSound(): boolean {
  const [on, setOn] = useState(feedSoundOn && !soundNeedsGesture);
  useEffect(() => {
    const f = () => setOn(feedSoundOn && !soundNeedsGesture);
    window.addEventListener(FEED_SOUND_EVENT, f);
    f();
    return () => window.removeEventListener(FEED_SOUND_EVENT, f);
  }, []);
  return on;
}
/** true / false once the browser can tell whether the file has an audio track. */
function detectAudioTrack(v: HTMLVideoElement): boolean | null {
  const x = v as HTMLVideoElement & { audioTracks?: { length: number }; mozHasAudio?: boolean; webkitAudioDecodedByteCount?: number };
  if (x.audioTracks && typeof x.audioTracks.length === "number") return x.audioTracks.length > 0;
  if (typeof x.mozHasAudio === "boolean") return x.mozHasAudio;
  if (typeof x.webkitAudioDecodedByteCount === "number" && v.currentTime > 1) return x.webkitAudioDecodedByteCount > 0;
  return null;
}

/** Coach-owned uploads and temporary X streams — never stored social files. */
function NativeClipVideo({ src, isActive, paused, videoRef, warm = false, warmRank = 0, poolSlot, onFailed, onPlaying, onBlocked, onStalled, onAudio, failAfterMs = 6000, rate = 1 }: {
  /** Whether the file has an audio track (null = this browser can't tell). */
  onAudio?: (hasAudio: boolean | null) => void;
  src: string; poster?: string | null; isActive: boolean; paused: boolean;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  warm?: boolean;
  /** Signed distance from the clip on screen (feed only). */
  warmRank?: number;
  /** Feed-only recycled pool index (i % VIDEO_POOL_SIZE). Undefined in non-feed viewers. */
  poolSlot?: number;
  /** true when the clip on screen has been waiting for data for over a second. */
  onStalled?: (stalled: boolean) => void;
  onFailed?: () => void;
  onPlaying?: () => void;
  /** true when iOS blocked autoplay and the clip is waiting for a tap. */
  onBlocked?: (blocked: boolean) => void;
  failAfterMs?: number;
  /** Playback rate while active (hold-for-2x). */
  rate?: number;
}) {
  const failedRef = useRef(onFailed);
  const playingRef = useRef(onPlaying);
  const blockedCb = useRef(onBlocked);
  const stalledCb = useRef(onStalled);
  const audioCb = useRef(onAudio);
  audioCb.current = onAudio;
  failedRef.current = onFailed;
  playingRef.current = onPlaying;
  blockedCb.current = onBlocked;
  stalledCb.current = onStalled;
  const [blocked, setBlocked] = useState(false);
  const blockedRef = useRef(false);
  const reported = useRef(false);
  const played = useRef(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [elReady, setElReady] = useState(0);

  // Non-pooled <video> cleanup when unmounted (Playbook / Saved viewers).
  const lastOwnedEl = useRef<HTMLVideoElement | null>(null);
  const setOwnedVideoEl = useCallback((el: HTMLVideoElement | null) => {
    (videoRef as React.MutableRefObject<HTMLVideoElement | null>).current = el;
    if (el) { lastOwnedEl.current = el; setElReady(n => n + 1); return; }
    const old = lastOwnedEl.current;
    lastOwnedEl.current = null;
    if (!old) return;
    gestureVideos.delete(old);
    window.setTimeout(() => { if (old.isConnected) return; try { old.pause(); old.removeAttribute("src"); old.load(); } catch { /* already gone */ } }, 0);
    delete old.dataset.pbSrc;
  }, [videoRef]);

  // Pooled <video> attachment for the 3-card feed window (prev, active, next).
  const mounted = isActive || warm;
  useLayoutEffect(() => {
    if (poolSlot === undefined || !mounted) return;
    const host = containerRef.current;
    if (!host) return;
    const v = getPooledVideo(poolSlot);
    if (v.parentNode !== host) host.appendChild(v);
    (videoRef as React.MutableRefObject<HTMLVideoElement | null>).current = v;
    setElReady(n => n + 1);
    return () => {
      if ((videoRef as React.MutableRefObject<HTMLVideoElement | null>).current === v) {
        (videoRef as React.MutableRefObject<HTMLVideoElement | null>).current = null;
      }
      // Only remove if another card hasn't already recycled this slot.
      if (v.parentNode === host) {
        v.muted = true;
        v.dataset.pbWant = "0";
        v.dataset.pbWarm = "0";
        delete v.dataset.pbPaused;
        v.removeAttribute("data-testid");
        host.removeChild(v);
        // Left the warm window: stop decoding and release the buffer (memory), unless
        // another card has already re-attached this element.
        window.setTimeout(() => {
          if (v.isConnected) return;
          try { v.pause(); v.removeAttribute("src"); v.load(); } catch { /* already gone */ }
          delete v.dataset.pbSrc;
          gestureVideos.delete(v);
        }, 0);
      }
    };
  }, [poolSlot, mounted, videoRef]);

  const markBlocked = (b: boolean) => {
    if (blockedRef.current === b) return;
    blockedRef.current = b;
    setBlocked(b);
    blockedCb.current?.(b);
  };

  useEffect(() => {
    reported.current = false;
    played.current = false;
    blockedRef.current = false;
    setBlocked(false);
    blockedCb.current?.(false);
  }, [src]);

  useEffect(() => {
    if (!isActive || blocked) return;
    const t = window.setTimeout(() => {
      if (!played.current && !reported.current && !blockedRef.current) {
        reported.current = true;
        failedRef.current?.();
      }
    }, failAfterMs);
    return () => window.clearTimeout(t);
  }, [isActive, src, failAfterMs, blocked]);

  useEffect(() => {
    const v = videoRef.current;
    if (!v || !mounted) return;
    installGestureUnlock();
    const shouldPlay = isActive && !paused;
    // Warm neighbours within ±FEED_PLAY_RADIUS play muted in the background. Further warm
    // clips (±3..±5) are buffered only: play muted just until the first frame is decoded,
    // then hold paused at that frame, so arriving there starts instantly.
    const playInBackground = !isActive && warm && Math.abs(warmRank) <= FEED_PLAY_RADIUS;
    const bufferOnly = !isActive && warm && Math.abs(warmRank) > FEED_PLAY_RADIUS;
    const shouldRun = shouldPlay || playInBackground;

    // Always set attributes BEFORE src so iOS WKWebView honors inline autoplay.
    configureVideoAttrs(v);
    // Priority preload: active + ±1 always "auto"; +2..+5 wait until the opening clip moves;
    // -2..-5 stay "metadata" (already cached from viewing) so they never steal LTE bandwidth.
    if (shouldRun || isCachedVideoUrl(src)) {
      v.preload = "auto";
    } else if (bufferOnly && warmRank > 0) {
      v.preload = firstClipAdvanced ? "auto" : "none";
    } else {
      v.preload = "metadata";
    }
    const wantUnmuted = shouldPlay && feedSoundOn && !soundNeedsGesture && v.playbackRate === 1;
    v.muted = !wantUnmuted;
    v.loop = v.playbackRate === 1;
    if (isActive) v.setAttribute("data-testid", "clip-video-active");
    else v.removeAttribute("data-testid");

    v.dataset.pbWant = shouldPlay ? "1" : "0";
    v.dataset.pbWarm = playInBackground ? "1" : "0";
    v.dataset.pbBuffer = bufferOnly ? "1" : "0";
    v.dataset.pbPaused = isActive && paused ? "1" : "0";
    gestureVideos.add(v);

    const blockedPlay = () => { noteAutoplayBlocked(); markBlocked(true); };
    const kick = () => {
      if (!shouldRun || !v.paused || v.dataset.pbPaused === "1") return;
      const unmuteNow = shouldPlay && feedSoundOn && !soundNeedsGesture && v.playbackRate === 1;
      v.muted = !unmuteNow;
      playWithMutedFallback(v, unmuteNow, isActive ? blockedPlay : undefined);
    };

    let audioKnown = false;
    const checkAudio = () => {
      if (audioKnown) return;
      const has = detectAudioTrack(v);
      if (has === null) return;
      audioKnown = true;
      audioCb.current?.(has);
    };

    let revealed = false;
    const reveal = () => {
      if (revealed || !shouldPlay) return;
      revealed = true;
      played.current = true;
      markBlocked(false);
      playingRef.current?.();
    };

    const onPlay = () => {
      if (shouldPlay) reveal();
    };
    const onTimeUpdate = () => {
      checkAudio();
      if (shouldPlay && v.currentTime > 0 && !v.paused) reveal();
    };
    const onLoadedData = () => {
      checkAudio();
      if (shouldRun && v.paused) kick();
      if (shouldPlay && !v.paused && v.readyState >= 2) reveal();
    };
    const onEnded = () => {
      if (shouldRun) { v.currentTime = 0; kick(); }
    };
    // iOS can pause inline video on its own (backgrounding, unmute interruption, scroll).
    const onPause = () => {
      if (!shouldRun || v.dataset.pbPaused === "1" || blockedRef.current) return;
      window.setTimeout(() => {
        if (!v.isConnected || !v.paused || v.dataset.pbPaused === "1") return;
        // If iOS paused an unmuted video right after swipe, retry muted immediately.
        if (!v.muted) {
          v.muted = true;
          v.setAttribute("muted", "");
          if (!soundNeedsGesture) { soundNeedsGesture = true; emitSound(); }
        }
        kick();
      }, 120);
    };
    const onVis = () => { if (document.visibilityState === "visible") kick(); };
    const onErr = () => {
      if (reported.current || !isActive) return;
      reported.current = true;
      failedRef.current?.();
    };

    let stallTimer = 0;
    const clearStall = () => {
      if (stallTimer) { window.clearTimeout(stallTimer); stallTimer = 0; }
      if (isActive) setActiveClipBuffering(false);
      stalledCb.current?.(false);
    };
    const onWaiting = () => {
      if (!isActive) return;
      if (!isCachedVideoUrl(src)) setActiveClipBuffering(true);
      if (stallTimer) return;
      stallTimer = window.setTimeout(() => { stallTimer = 0; stalledCb.current?.(true); }, 1000);
    };

    v.addEventListener("loadedmetadata", checkAudio);
    v.addEventListener("loadedmetadata", kick);
    v.addEventListener("loadeddata", onLoadedData);
    v.addEventListener("canplay", kick);
    v.addEventListener("playing", onPlay);
    v.addEventListener("playing", checkAudio);
    v.addEventListener("playing", clearStall);
    v.addEventListener("timeupdate", onTimeUpdate);
    v.addEventListener("timeupdate", clearStall);
    v.addEventListener("waiting", onWaiting);
    v.addEventListener("error", onErr);
    v.addEventListener("ended", onEnded);
    v.addEventListener("pause", onPause);
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("pageshow", kick);

    if (v.readyState >= 1) checkAudio();
    const audioTimer = window.setTimeout(checkAudio, 1200);

    // Attach listeners before assigning src so a rejected CDN response is caught.
    if (v.dataset.pbSrc !== src) {
      v.dataset.pbSrc = src;
      v.src = src;
      try { v.load(); } catch { /* ignore */ }
    }

    const onFirstClip = () => {
      if (bufferOnly && warmRank > 0 && v.isConnected && v.dataset.pbBuffer === "1") {
        v.preload = "auto";
      }
    };
    if (bufferOnly && warmRank > 0 && !firstClipAdvanced) {
      firstClipListeners.add(onFirstClip);
    }

    if (shouldRun) {
      // If this warm neighbour was ALREADY playing when swiped onto, reveal immediately!
      if (shouldPlay && !v.paused && v.readyState >= 2) {
        reveal();
      } else {
        kick();
      }
    } else {
      // Buffer-only (±2..±5) or inactive: stay paused so we never exceed 3 active decoders
      // or trigger AbortError thrashing on iOS WebKit.
      v.muted = true;
      if (!v.paused) { try { v.pause(); } catch { /* ignore */ } }
    }

    // Safety fallback: never let a poster sit forever over a playing video.
    const posterFallback = shouldPlay ? window.setTimeout(() => {
      if (!revealed && v.readyState >= 2 && !v.paused) reveal();
    }, 1500) : 0;

    // Silent retry + wedged-decoder watchdog: if iOS leaves an active clip at paused=false,
    // rs>=2, currentTime stuck (e.g. 0.0), nudge pause/play at 600ms and fail over direct
    // video.twimg.com to /api/tw-video at 2200ms instead of stalling for 6+ seconds.
    let lastWatchT = v.currentTime;
    let stuckSince = 0;
    let nudged = false;
    const retry = shouldRun ? window.setInterval(() => {
      if (v.paused && v.dataset.pbPaused !== "1") {
        stuckSince = 0;
        kick();
        return;
      }
      if (!shouldPlay) return;
      if (v.currentTime > 0.05) markFirstClipAdvanced();
      if (!revealed && v.readyState >= 2 && v.currentTime > 0) reveal();
      if (!v.paused && v.readyState >= 2) {
        if (Math.abs(v.currentTime - lastWatchT) < 0.01) {
          const now = Date.now();
          if (!stuckSince) stuckSince = now;
          const elapsed = now - stuckSince;
          if (elapsed >= 600 && !nudged) {
            nudged = true;
            try { v.pause(); v.currentTime = v.currentTime > 0.05 ? v.currentTime : 0.001; } catch { /* ignore */ }
            kick();
          } else if (elapsed >= 2200 && v.currentTime < 0.05 && isTwimgDirect(v.currentSrc || v.src) && !reported.current) {
            reported.current = true;
            failedRef.current?.();
          }
        } else {
          lastWatchT = v.currentTime;
          stuckSince = 0;
          nudged = false;
        }
      }
    }, 400) : 0;

    return () => {
      firstClipListeners.delete(onFirstClip);
      if (retry) window.clearInterval(retry);
      if (stallTimer) window.clearTimeout(stallTimer);
      if (posterFallback) window.clearTimeout(posterFallback);
      window.clearTimeout(audioTimer);
      v.removeEventListener("loadedmetadata", checkAudio);
      v.removeEventListener("loadedmetadata", kick);
      v.removeEventListener("loadeddata", onLoadedData);
      v.removeEventListener("canplay", kick);
      v.removeEventListener("playing", onPlay);
      v.removeEventListener("playing", checkAudio);
      v.removeEventListener("playing", clearStall);
      v.removeEventListener("timeupdate", onTimeUpdate);
      v.removeEventListener("timeupdate", clearStall);
      v.removeEventListener("waiting", onWaiting);
      v.removeEventListener("error", onErr);
      v.removeEventListener("ended", onEnded);
      v.removeEventListener("pause", onPause);
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("pageshow", kick);
      if (poolSlot === undefined) gestureVideos.delete(v);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isActive, paused, src, videoRef, warm, warmRank, mounted, elReady, poolSlot]);

  // Hold-for-2x. Leaving the clip always drops back to 1x.
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const r = isActive ? rate : 1;
    v.playbackRate = r;
    try { v.preservesPitch = false; } catch { /* older WebKit */ }
    if (r === 1) { v.loop = true; return; }
    v.loop = false;
    // Held 2x / 0.5x is silent so the speed change stays smooth; sound returns on release.
    v.muted = true;
    let raf = 0;
    let last = v.currentTime;
    const tick = () => {
      const dur = v.duration;
      const t = v.currentTime;
      if (dur && isFinite(dur)) {
        if (t < last - 0.4 && last < dur - 0.5 && !v.seeking) {
          v.currentTime = last;
        } else if (dur - t < 0.12 * r) {
          last = 0; v.currentTime = 0;
          if (v.paused) v.play().catch(() => {});
        } else last = t;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      v.loop = true;
      v.playbackRate = 1;
      applyFeedSound();
    };
  }, [rate, isActive, src, videoRef, elReady]);

  if (!mounted) return null;

  if (poolSlot !== undefined) {
    return (
      <div
        ref={containerRef}
        style={{ position: "absolute", inset: 0, width: "100%", height: "100%", zIndex: 0 }}
      />
    );
  }

  return (
    <video
      ref={setOwnedVideoEl}
      className="pb-clip-video"
      autoPlay={isActive}
      loop muted playsInline
      controls={false}
      disablePictureInPicture
      disableRemotePlayback
      preload="auto"
      data-testid={isActive ? "clip-video-active" : undefined}
      style={{
        position: "absolute", inset: 0, width: "100%", height: "100%",
        objectFit: "contain", objectPosition: "center", background: "transparent",
        opacity: 1, zIndex: 0,
      }}
    />
  );
}

/** Press-and-hold time before 2x kicks in (Android's long-press timeout is
 *  400 ms; iOS UILongPressGestureRecognizer defaults to 500 ms). */
const HOLD_FOR_SPEED_MS = 400;
/** Hold zone: the right side of the clip (TikTok / Reels hold either edge;
 *  the left edge is iOS's swipe-back, and the coach asked for the right). */
const HOLD_ZONE_FROM = 0.6;
/** Slow-motion zone for film study: the middle of the screen, from just below
 *  the vertical centre down to the "View original on …" line. Left of the 2x
 *  zone, and clear of the iOS swipe-back edge. */
const HOLD_SLOW_X_FROM = 0.15;
const HOLD_SLOW_Y_FROM = 0.45;
/** Fallback bottom of the slow zone for pages without a "View original" line. */
const HOLD_SLOW_Y_TO_FALLBACK = 0.74;

/** TikTok / Reels "hold for 2x" on a full-screen clip, plus a half-speed hold
 *  (middle of the screen, just above "View original") for film study. Only real
 *  <video> playback can change rate; IG/FB/TikTok embeds simply never trigger it. */
function useHoldForSpeed(videoRef: React.RefObject<HTMLVideoElement | null>, enabled: boolean) {
  const [speed, setSpeed] = useState<1 | 2 | 0.5>(1);
  const fastRef = useRef(false);
  const swallowClick = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);
  // PLA-58: every finger is tracked on its own, so lifting one of two fingers
  // hands the speed to the finger that is still down.
  type HoldFinger = { x: number; y: number; mode: 2 | 0.5; timer: number | null; active: boolean; order: number };
  const fingers = useRef(new Map<number, HoldFinger>());
  const orderSeq = useRef(0);
  // Set when the app goes to the background mid-hold: fingers still down are
  // ignored until they lift, so the speed stays 1x on return.
  const blocked = useRef(new Set<number>());

  const clearFinger = (f: HoldFinger) => {
    if (f.timer) { window.clearTimeout(f.timer); f.timer = null; }
  };
  const applySpeed = () => {
    let pick: HoldFinger | null = null;
    for (const f of fingers.current.values()) if (f.active && (!pick || f.order > pick.order)) pick = f;
    const next: 1 | 2 | 0.5 = pick ? pick.mode : 1;
    fastRef.current = next !== 1;
    setSpeed(next);
    const v = videoRef.current;
    if (v && v.playbackRate !== next) v.playbackRate = next;
  };
  const dropFinger = (id: number) => {
    blocked.current.delete(id);
    const f = fingers.current.get(id);
    if (!f) return;
    clearFinger(f);
    fingers.current.delete(id);
    applySpeed();
  };
  const release = () => {
    for (const f of fingers.current.values()) clearFinger(f);
    fingers.current.clear();
    blocked.current.clear();
    applySpeed();
  };
  const releaseRef = useRef(release);
  releaseRef.current = release;

  // While a speed hold is active the feed must not scroll (React touch listeners are passive).
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const onMove = (e: TouchEvent) => { if (fastRef.current && e.cancelable) e.preventDefault(); };
    el.addEventListener("touchmove", onMove, { passive: false });
    // A finger that lifts outside the card still ends its hold.
    const onUp = (e: PointerEvent) => { if (fingers.current.has(e.pointerId) || blocked.current.has(e.pointerId)) dropFinger(e.pointerId); };
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    // Backgrounded mid-hold (app switch, screen lock): back to 1x.
    const onHide = () => {
      if (document.visibilityState !== "hidden") return;
      for (const id of fingers.current.keys()) blocked.current.add(id);
      releaseRef.current();
    };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", () => releaseRef.current());
    return () => {
      el.removeEventListener("touchmove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      document.removeEventListener("visibilitychange", onHide);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!enabled) release();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);
  useEffect(() => () => { for (const f of fingers.current.values()) clearFinger(f); }, []);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    swallowClick.current = false;
    if (!enabled || (e.pointerType === "mouse" && e.button !== 0)) return;
    const t = e.target as HTMLElement | null;
    if (t?.closest("button, a, input, textarea, select")) return;
    const noHold = t?.closest("[data-no-hold]") as HTMLElement | null;
    const r = e.currentTarget.getBoundingClientRect();
    const relX = e.clientX - r.left, relY = e.clientY - r.top;
    let mode: 2 | 0.5 | null = null;
    if (relX >= r.width * HOLD_ZONE_FROM) {
      if (!noHold) mode = 2;
    } else if (relX >= r.width * HOLD_SLOW_X_FROM && relY >= r.height * HOLD_SLOW_Y_FROM) {
      // Down to the "View original …" line; the empty gradient above the text
      // belongs to the info panel but is still part of the slow zone.
      const anchor = e.currentTarget.querySelector("[data-hold-anchor]");
      const limit = anchor ? anchor.getBoundingClientRect().top - r.top - 8 : r.height * HOLD_SLOW_Y_TO_FALLBACK;
      if (relY < limit && (!noHold || noHold.hasAttribute("data-hold-info"))) mode = 0.5;
    }
    if (!mode) return;
    const id = e.pointerId;
    const f: HoldFinger = { x: e.clientX, y: e.clientY, mode, timer: null, active: false, order: 0 };
    fingers.current.set(id, f);
    f.timer = window.setTimeout(() => {
      f.timer = null;
      const v = videoRef.current;
      if (!v || v.paused || fingers.current.get(id) !== f || blocked.current.has(id)) return;
      f.active = true;
      f.order = ++orderSeq.current;
      swallowClick.current = true;   // the release is not a pause tap
      applySpeed();
      v.playbackRate = f.mode;
      haptic("light");
    }, HOLD_FOR_SPEED_MS);
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const f = fingers.current.get(e.pointerId);
    if (!f || f.active) return;
    if (Math.hypot(e.clientX - f.x, e.clientY - f.y) > 10) dropFinger(e.pointerId);
  };
  const onPointerEnd = (e: React.PointerEvent<HTMLDivElement>) => { dropFinger(e.pointerId); };
  const onClickCapture = (e: React.MouseEvent) => {
    if (!swallowClick.current) return;
    swallowClick.current = false;
    e.stopPropagation();
    e.preventDefault();
  };
  return {
    /** 1 normally, 2 while the 2x hold is down, 0.5 while the slow-motion hold is down. */
    speed,
    /** true while any speed hold is active (chrome fades, the feed cannot scroll). */
    fast: speed !== 1,
    rootRef,
    holdHandlers: {
      onPointerDown, onPointerMove,
      onPointerUp: onPointerEnd, onPointerCancel: onPointerEnd,
      onClickCapture,
      onContextMenu: (e: React.MouseEvent) => { if (fastRef.current || [...fingers.current.values()].some(f => f.timer)) e.preventDefault(); },
    },
  };
}

/** "2x speed ▶▶" / "0.5x speed ▶" — bottom-centre like TikTok and Reels. */
function SpeedPill({ show, speed = 2, bottom = "calc(118px + var(--pb-safe-bottom, env(safe-area-inset-bottom)))" }:
  { show: boolean; speed?: number; bottom?: string }) {
  if (!show) return null;
  return (
    <div data-testid="speed-pill" data-speed={speed} role="status" aria-live="polite"
      style={{ position:"absolute", left:"50%", bottom, transform:"translateX(-50%)",
        zIndex:6, display:"flex", alignItems:"center", gap:7, padding:"8px 14px",
        borderRadius:999, background:"rgba(0,0,0,0.55)", backdropFilter:"blur(12px)",
        WebkitBackdropFilter:"blur(12px)", border:"1px solid rgba(255,255,255,0.16)",
        color:"#fff", fontSize:14, fontWeight:600, letterSpacing:"-0.01em",
        pointerEvents:"none", fontFamily: STEEP.sans, whiteSpace:"nowrap",
        animation:"pbPillIn .16s ease-out" }}>
      {speed === 0.5 ? "0.5x speed" : "2x speed"}
      {speed === 0.5 ? (
        <svg width="9" height="12" viewBox="0 0 9 12" fill="#fff" aria-hidden="true">
          <path d="M1 1.2v9.6c0 .6.7 1 1.2.6L8 6.6c.4-.3.4-.9 0-1.2L2.2.6C1.7.2 1 .6 1 1.2z"/>
        </svg>
      ) : (
        <svg width="16" height="12" viewBox="0 0 16 12" fill="#fff" aria-hidden="true">
          <path d="M1 1.2v9.6c0 .6.7 1 1.2.6L8 6.6c.4-.3.4-.9 0-1.2L2.2.6C1.7.2 1 .6 1 1.2z"/>
          <path d="M8 1.2v9.6c0 .6.7 1 1.2.6L15 6.6c.4-.3.4-.9 0-1.2L9.2.6C8.7.2 8 .6 8 1.2z"/>
        </svg>
      )}
      <style>{`@keyframes pbPillIn { from { opacity:0; transform:translate(-50%, 6px); } to { opacity:1; transform:translate(-50%, 0); } }`}</style>
    </div>
  );
}

/** Active clip that would not load: never an endless spinner. */
function ClipLoadFailed({ onRetry, onNext, sourceUrl, platform }:
  { onRetry: () => void; onNext?: () => void; sourceUrl: string; platform: string }) {
  return (
    <div data-testid="clip-failed" data-no-hold onClick={e => e.stopPropagation()}
      style={{ position:"absolute", inset:0, zIndex:2, display:"flex", flexDirection:"column",
        alignItems:"center", justifyContent:"center", gap:12, padding:"0 32px 120px",
        background:"rgba(0,0,0,0.45)", textAlign:"center", fontFamily: STEEP.sans }}>
      <div style={{ fontSize:18, fontWeight:600, color:"#fff", letterSpacing:"-0.01em" }}>
        This clip didn’t load
      </div>
      <div style={{ fontSize:15, lineHeight:1.4, color:"rgba(255,255,255,0.75)", maxWidth:280 }}>
        Check your connection and try again{onNext ? ", or skip to the next play." : "."}
      </div>
      <div style={{ display:"flex", gap:10, marginTop:6 }}>
        <button type="button" data-testid="clip-retry" onClick={e => { e.stopPropagation(); haptic("light"); onRetry(); }}
          style={{ minHeight:46, padding:"0 22px", borderRadius:999, border:"none",
            background: STEEP.field, color:"#fff", fontSize:16, fontWeight:600, cursor:"pointer",
            fontFamily: STEEP.sans }}>Try again</button>
        {onNext && (
          <button type="button" data-testid="clip-next" onClick={e => { e.stopPropagation(); haptic("selection"); onNext(); }}
            style={{ minHeight:46, padding:"0 22px", borderRadius:999,
              border:"1px solid rgba(255,255,255,0.28)", background:"rgba(255,255,255,0.12)",
              color:"#fff", fontSize:16, fontWeight:600, cursor:"pointer", fontFamily: STEEP.sans }}>
            Next clip</button>
        )}
      </div>
      <a href={sourceUrl} target="_blank" rel="noopener noreferrer"
        onClick={e => { e.preventDefault(); e.stopPropagation(); openExternal(sourceUrl); }}
        style={{ marginTop:4, fontSize:14, fontWeight:500, color:"rgba(255,255,255,0.7)",
          textDecoration:"underline", textUnderlineOffset:3 }}>
        {platformOpenLabel(platform)}
      </a>
    </div>
  );
}

/** Grid thumbnail — stored thumbnail, else X poster, else branded tile. */
function PlaybookClipPreview({ play, contain = false }: { play: FeedPlay; contain?: boolean }) {
  const [poster, setPoster] = useState<string | null>(null);
  const igThumb = useInstagramMedia(play, !play.thumbnailUrl);
  useEffect(() => {
    if (play.thumbnailUrl || play.platform !== "twitter") return;
    let live = true;
    void resolveTwitterPoster(play.sourceUrl).then(u => { if (live) setPoster(u); });
    return () => { live = false; };
  }, [play.thumbnailUrl, play.platform, play.sourceUrl]);
  const img = play.thumbnailUrl || poster || (igThumb && igThumb.poster) || null;
  if (img) {
    return (
      <>
        {contain && (
          <img src={img} alt="" aria-hidden="true"
            style={{ position:"absolute", inset:0, width:"100%", height:"100%", objectFit:"cover",
              filter:"blur(28px) brightness(0.45)", transform:"scale(1.15)" }} />
        )}
        <img src={img} alt="" loading="lazy"
          style={{ position:"absolute", inset:0, width:"100%", height:"100%", objectFit: contain ? "contain" : "cover" }} />
      </>
    );
  }
  const brand: Record<string, string> = {
    twitter:"#1d1d1f", instagram:"#833ab4", tiktok:"#111", facebook:"#1877F2",
  };
  return (
    <div style={{ position:"absolute", inset:0,
      background:`linear-gradient(160deg, ${brand[play.platform] ?? play.gradient[0]} 0%, #0d0d0f 100%)`,
      display:"flex", alignItems:"center", justifyContent:"center" }}>
      <span style={{ color:"rgba(255,255,255,0.55)", fontSize:11, fontWeight:600,
        letterSpacing:"0.04em", textTransform:"uppercase" }}>
        {play.platform === "twitter" ? "X" : play.platform}
      </span>
    </div>
  );
}

/** Title strip over a playbook grid tile. */
function TileCaption({ play }: { play: FeedPlay }) {
  return (
    <div style={{ position:"absolute", left:0, right:0, bottom:0,
      background:"linear-gradient(transparent, rgba(0,0,0,0.85))",
      padding:"18px 6px 22px", pointerEvents:"none" }}>
      <div style={{ color:"#fff", fontSize:10, fontWeight:600, lineHeight:1.25,
        display:"-webkit-box", WebkitLineClamp:2, WebkitBoxOrient:"vertical" as any,
        overflow:"hidden" }}>{play.title}</div>
    </div>
  );
}

type Screen =
  | { id:"feed" }
  | { id:"playbook" }
  | { id:"category"; catId:string; highlightId?:string; staff?:boolean }
  | { id:"grid"; catId:string; label:string }
  | { id:"clip"; playId:string; from:Screen }
  | { id:"liked" }
  | { id:"profile" }
  | { id:"share-ext" }
  | { id:"auth" }
  | { id:"search"; query?: string };

// ─── Shared UI ────────────────────────────────────────────────────────────────
function PlatformBadge({ platform }: { platform:string }) {
  const cfg: Record<string, {label:string; color:string; icon:string}> = {
    twitter:   { label:"X / Twitter", color:"#fff",    icon:"𝕏" },
    instagram: { label:"Instagram",   color:C.orange,  icon:"◎" },
    tiktok:    { label:"TikTok",      color:"#69C9D0", icon:"♪" },
    facebook:  { label:"Facebook",    color:"#1877F2", icon:"f" },
  };
  const c = cfg[platform] ?? { label:"Link", color:C.muted, icon:"🔗" };
  return (
    <span style={{ fontSize:11, fontWeight:700, color:c.color, background:`${c.color}22`,
      borderRadius:99, padding:"3px 9px", display:"inline-flex", gap:4, alignItems:"center" }}>
      {c.icon} {c.label}
    </span>
  );
}

// ─── Add to Playbook sheet ────────────────────────────────────────────────────
// ─── Feed SVG icons ───────────────────────────────────────────────────────────
function IconHeart({ filled }: { filled:boolean }) {
  return filled ? (
    <svg width="22" height="20" viewBox="0 0 22 20" fill={C.red}>
      <path d="M11 18.5S1 12.5 1 6a5 5 0 0110 0 5 5 0 0110 0c0 6.5-10 12.5-10 12.5z"/>
    </svg>
  ) : (
    <svg width="22" height="20" viewBox="0 0 22 20" fill="none">
      <path d="M11 18.5S1 12.5 1 6a5 5 0 0110 0 5 5 0 0110 0c0 6.5-10 12.5-10 12.5z"
        stroke="rgba(255,255,255,0.85)" strokeWidth="1.6" strokeLinejoin="round"/>
    </svg>
  );
}
function IconShare() {
  return (
    <svg width="20" height="22" viewBox="0 0 20 22" fill="none">
      <path d="M10 1v14M4 7l6-6 6 6" stroke="rgba(255,255,255,0.85)"
        strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"/>
      <path d="M1 15v4a2 2 0 002 2h14a2 2 0 002-2v-4"
        stroke="rgba(255,255,255,0.85)" strokeWidth="1.6" strokeLinecap="round"/>
    </svg>
  );
}
function IconX({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="rgba(255,255,255,0.85)">
      <path d="M0.5 0L6.2 8.5 0 15.5h2L7.2 9.7l4.8 5.8H16L10 6.9 15.8 0.5h-2L9.1 5.8 4.5 0H0.5Z"/>
    </svg>
  );
}
function IconTikTok({ size = 17 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 17 17" fill="none">
      <path d="M9.6 1.5v9.2a2.6 2.6 0 11-2.6-2.6" stroke="rgba(255,255,255,0.85)" strokeWidth="1.5" strokeLinecap="round"/>
      <path d="M9.6 1.5c.4 2 1.8 3.4 3.9 3.6" stroke="rgba(255,255,255,0.85)" strokeWidth="1.5" strokeLinecap="round"/>
    </svg>
  );
}
function IconFB({ size = 17 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 17 17" fill="none">
      <circle cx="8.5" cy="8.5" r="7.25" stroke="rgba(255,255,255,0.85)" strokeWidth="1.5"/>
      <path d="M9.4 15.5V9.3h2l.3-2.2H9.4V5.8c0-.6.2-1 1.1-1h1.2V2.9a14 14 0 00-1.7-.1c-1.7 0-2.8 1-2.8 2.9v1.4H5.3v2.2h1.9v6.2" fill="rgba(255,255,255,0.85)"/>
    </svg>
  );
}
/** Source-platform glyph (X / Instagram / TikTok / Facebook). */
function PlatformIcon({ platform, size }: { platform: string; size?: number }) {
  if (platform === "twitter") return <IconX size={size} />;
  if (platform === "tiktok") return <IconTikTok size={size} />;
  if (platform === "facebook") return <IconFB size={size} />;
  return <IconIG size={size} />;
}
function IconIG({ size = 17 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 17 17" fill="none">
      <rect x="1" y="1" width="15" height="15" rx="4.5" stroke="rgba(255,255,255,0.85)" strokeWidth="1.5"/>
      <circle cx="8.5" cy="8.5" r="3" stroke="rgba(255,255,255,0.85)" strokeWidth="1.5"/>
      <circle cx="12.5" cy="4.5" r="0.9" fill="rgba(255,255,255,0.85)"/>
    </svg>
  );
}
function IconCheck() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
      <path d="M2 8l4.5 4.5L14 3" stroke={C.accent} strokeWidth="2"
        strokeLinecap="round" strokeLinejoin="round"/>
    </svg>
  );
}

// ─── Add to Playbook bottom sheet ─────────────────────────────────────────────
// ─── iOS-style share sheet for a clip ─────────────────────────────────────────
/** PLA-58: a double/triple tap on Share opens this sheet under the finger, and the
 *  next tap of the same burst landed on "Share as Card". Ignore taps that arrive
 *  in the first moments after the sheet opens. */
const SHEET_GHOST_TAP_MS = 450;
function useGhostTapGuard() {
  const openedAt = useRef(performance.now());
  return (e: React.MouseEvent) => {
    if (performance.now() - openedAt.current < SHEET_GHOST_TAP_MS) { e.preventDefault(); e.stopPropagation(); }
  };
}
function ClipShareSheet({ play, onClose }: { play: typeof FEED[0]; onClose: () => void }) {
  const swallowGhostTap = useGhostTapGuard();
  const { isDark } = useTheme();
  const T = th(isDark);
  const [copied, setCopied] = useState(false);
  const [shareCardOpen, setShareCardOpen] = useState(false);

  const toast = useToast();
  const shareUrl = play.sourceUrl;

  async function copyLink() {
    const ok = await copyText(shareUrl);
    if (!ok) { toast("Couldn't copy the link"); return; }
    void recordFreeShare(shareUrl);
    trackClipShared("copy_link");
    setCopied(true);
    setTimeout(() => { setCopied(false); onClose(); }, 1200);
  }

  // The app-icon row used to just close the sheet. Hand the link to the iOS
  // share sheet (AirDrop, Messages, Mail, Instagram, X…), else copy it.
  async function shareVia() {
    const r = await shareNative(shareUrl, play.title);
    if (r === "cancelled") return;
    if (r === "shared") { void recordFreeShare(shareUrl); trackClipShared("share_sheet"); onClose(); return; }
    if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
      try {
        await navigator.share({ title: play.title, url: shareUrl });
        void recordFreeShare(shareUrl);
        trackClipShared("share_sheet");
        onClose();
        return;
      } catch (e) {
        if ((e as DOMException)?.name === "AbortError") return; // user cancelled
      }
    }
    if (await copyText(shareUrl)) { void recordFreeShare(shareUrl); trackClipShared("copy_link"); toast("Link copied — paste it anywhere"); }
    else toast("Couldn't share this clip");
    onClose();
  }

  // Sheet always uses the app's surface color (white in light, dark in dark)
  const sheetBg     = isDark ? "#111114" : STEEP.white;
  const handleCol   = isDark ? "rgba(255,255,255,0.18)" : "rgba(0,0,0,0.13)";
  const rowBorder   = T.divider;
  const actionBg    = isDark ? "rgba(255,255,255,0.06)" : STEEP.fog;
  const actionLabel = isDark ? "rgba(255,255,255,0.88)" : STEEP.ink;
  const cancelBg    = isDark ? "rgba(255,255,255,0.08)" : STEEP.fog;

  const listActions = [
    {
      // The real iOS share sheet (AirDrop, Messages, Mail, Instagram, X…) instead
      // of a row of look-alike app icons.
      icon: (
        <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <path d="M10 2.5v10M6.5 6L10 2.5 13.5 6" stroke={isDark ? "rgba(255,255,255,0.8)" : STEEP.ink} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"/>
          <path d="M6 9H5a1.5 1.5 0 00-1.5 1.5v6A1.5 1.5 0 005 18h10a1.5 1.5 0 001.5-1.5v-6A1.5 1.5 0 0015 9h-1" stroke={isDark ? "rgba(255,255,255,0.8)" : STEEP.ink} strokeWidth="1.6" strokeLinecap="round"/>
        </svg>
      ),
      label: "Share…",
      action: () => { void shareVia(); },
    },
    {
      icon: (
        <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
          <rect x="3" y="2" width="14" height="16" rx="2.5"
            stroke={STEEP.rust} strokeWidth="1.6"/>
          <path d="M6 6h8M6 10h8M6 14h5" stroke={STEEP.rust}
            strokeWidth="1.6" strokeLinecap="round"/>
        </svg>
      ),
      label: "Share as Card",
      action: () => { setShareCardOpen(true); },
      highlight: true,
    },
    {
      icon: (
        <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
          <rect x="1" y="1" width="18" height="18" rx="4" stroke={isDark ? "rgba(255,255,255,0.5)" : STEEP.graphite} strokeWidth="1.5"/>
          <path d="M6 10h8M10 6v8" stroke={isDark ? "rgba(255,255,255,0.5)" : STEEP.graphite} strokeWidth="1.5" strokeLinecap="round"/>
        </svg>
      ),
      label: copied ? "Copied!" : "Copy Link",
      action: copyLink,
      highlight: copied,
    },
    {
      icon: (
        <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
          <path d="M6 3h8a2 2 0 012 2v10l-4-3-4 3V5a2 2 0 012-2z" stroke={isDark ? "rgba(255,255,255,0.5)" : STEEP.graphite} strokeWidth="1.5" strokeLinejoin="round"/>
        </svg>
      ),
      label: platformOpenLabel(play.platform),
      action: () => { openExternal(play.sourceUrl); onClose(); },
    },
    {
      icon: (
        <svg width="20" height="20" viewBox="0 0 20 20" fill="none">
          <path d="M10 2v10M10 15v1" stroke="#ff3b30" strokeWidth="2" strokeLinecap="round"/>
          <path d="M3 18L10 2l7 16H3z" stroke="#ff3b30" strokeWidth="1.5" strokeLinejoin="round"/>
        </svg>
      ),
      label: "Report Clip",
      // mailto: via window.open does nothing inside the iOS WebView shell, so
      // open the hosted support page (in Safari) with a prefilled report link.
      action: () => { openExternal(`${LEGAL_URLS.support}?report=${encodeURIComponent(shareUrl)}`); onClose(); },
      danger: true,
    },
  ];

  // Rendered into the sheet host (above the tab bar) — inside the feed card the
  // floating tab bar covered the Cancel button.
  const host = typeof document !== "undefined" ? document.getElementById("pb-sheet-host") : null;
  const node = (
    <div data-testid="clip-share-sheet" onClickCapture={swallowGhostTap} style={{ position:"absolute", inset:0, pointerEvents:"auto", zIndex:1 }}>
      {/* Dim overlay */}
      <div onClick={onClose} style={{ position:"absolute", inset:0,
        background: isDark ? "rgba(0,0,0,0.55)" : "rgba(23,25,28,0.35)", zIndex:10 }} />

      {/* Sheet */}
      <div style={{ position:"absolute", bottom:0, left:0, right:0, zIndex:11,
        background: sheetBg,
        borderRadius:"22px 22px 0 0",
        boxShadow: isDark
          ? "0 -4px 32px rgba(0,0,0,0.55)"
          : "0 -2px 24px rgba(23,25,28,0.10), 0 -1px 0 rgba(0,0,0,0.05)",
        fontFamily: STEEP.sans,
        paddingBottom: "calc(16px + var(--pb-safe-bottom, env(safe-area-inset-bottom)))" }}>

        {/* Drag handle */}
        <div style={{ display:"flex", justifyContent:"center", padding:"10px 0 6px" }}>
          <div style={{ width:36, height:4, borderRadius:99, background: handleCol }} />
        </div>

        {/* Clip preview */}
        <div style={{ display:"flex", alignItems:"center", gap:12,
          padding:"8px 18px 14px", borderBottom:`1px solid ${rowBorder}` }}>
          <div style={{ width:52, height:52, borderRadius:10, flexShrink:0, overflow:"hidden",
            position:"relative" }}>
            <PlayMediaBackdrop play={play as FeedPlay} />
          </div>
          <div style={{ flex:1, minWidth:0 }}>
            <div style={{ fontFamily: STEEP.serif, fontSize:15, fontWeight:500,
              color: T.text, letterSpacing:"-0.01em", marginBottom:2,
              overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap" }}>
              {play.title}
            </div>
            <div style={{ fontSize:12, color: T.textFaint }}>PlaySave</div>
          </div>
        </div>

        {/* List actions card */}
        <div style={{ margin:"12px 16px 0", background: actionBg,
          borderRadius:14, overflow:"hidden",
          boxShadow: isDark ? "none" : STEEP.cardShadow }}>
          {listActions.map((item, i) => (
            <button key={item.label} onClick={item.action}
              style={{ width:"100%", background:"none", border:"none", cursor:"pointer",
                display:"flex", alignItems:"center", gap:14, padding:"13px 18px",
                borderBottom: i < listActions.length - 1 ? `1px solid ${rowBorder}` : "none" }}>
              <div style={{ width:22, display:"flex", alignItems:"center",
                justifyContent:"center", flexShrink:0 }}>
                {item.icon}
              </div>
              <span style={{ fontSize:15, fontWeight:400, letterSpacing:"-0.01em",
                color: item.danger ? "#ff3b30"
                  : item.highlight ? STEEP.rust
                  : actionLabel }}>
                {item.label}
              </span>
            </button>
          ))}
        </div>

        {/* Cancel */}
        <div style={{ margin:"10px 16px 0" }}>
          <button onClick={onClose}
            style={{ width:"100%", background: cancelBg, border:"none",
              borderRadius:14, padding:"15px", cursor:"pointer",
              fontSize:16, fontWeight:600, letterSpacing:"-0.01em",
              color: T.text,
              boxShadow: isDark ? "none" : STEEP.cardShadow }}>
            Cancel
          </button>
        </div>
      </div>

      {/* Shareable card modal — viral loop */}
      {shareCardOpen && (
        <ShareCardModal
          play={play as ShareableCardPlay}
          onClose={() => { setShareCardOpen(false); onClose(); }}
        />
      )}
    </div>
  );
  return host ? createPortal(node, host) : node;
}

// ─── Single full-screen feed card ─────────────────────────────────────────────
/** Speaker icon for the feed sound button (iOS-style speaker, waves or a slash). */
function IconSound({ on }: { on: boolean }) {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M4 9.5h3.2L12 5.5v13l-4.8-4H4z" fill="rgba(255,255,255,0.92)"
        stroke="rgba(255,255,255,0.92)" strokeWidth="1.2" strokeLinejoin="round"/>
      {on ? (
        <>
          <path d="M15.5 9a4.2 4.2 0 0 1 0 6" stroke="rgba(255,255,255,0.92)" strokeWidth="1.8" strokeLinecap="round"/>
          <path d="M18.2 6.5a7.8 7.8 0 0 1 0 11" stroke="rgba(255,255,255,0.92)" strokeWidth="1.8" strokeLinecap="round"/>
        </>
      ) : (
        <path d="M15.5 9.5l5 5M20.5 9.5l-5 5" stroke="rgba(255,255,255,0.92)" strokeWidth="1.8" strokeLinecap="round"/>
      )}
    </svg>
  );
}

const FeedCard = memo(function FeedCard({ play, isActive, warm = false, warmRank = 1, poolSlot }:
  { play:typeof FEED[0]; isActive:boolean; warm?:boolean;
    /** Distance from the clip on screen (-1 = previous, 1 = next, 2, 3…). */
    warmRank?:number; poolSlot?:number }) {
  const [showShareSheet, setShowShareSheet] = useState(false);
  const [savedTo, setSavedTo]           = useState<string|null>(play.savedAt);
  const { openPicker }                  = usePicker();
  const toast                           = useToast();
  const { plays: libraryPlays, addPlay: addLibraryPlay, removePlay: removeLibraryPlay, movePlay: moveLibraryPlay } = usePlays();
  const { tryConsumeSave: gateSave, requireAuth, authed: useSaveGateAuthed } = useSaveGate();
  const { activeStaff, saveToStaff } = useStaff();
  const ownCopy = libraryPlays.find(p => isOwnLibraryPlay(p) && !isInboxPlay(p) && p.sourceUrl === play.sourceUrl);
  useEffect(() => { setSavedTo(ownCopy?.savedAt ?? (play.id.startsWith("user-") || play.id.startsWith("remote-") ? play.savedAt : null)); },
    [ownCopy?.savedAt, play.savedAt, play.id]);
  function openSavePicker() {
    if (ownCopy) {
      const prev = { id: ownCopy.categoryId, name: ownCopy.savedAt ?? "" };
      openPicker({ mode: "move", plays: [ownCopy], currentCatId: ownCopy.categoryId,
        onPick: async (p, cat) => {
          moveLibraryPlay(p.id, cat.id, cat.name); setSavedTo(cat.name);
          return { ok: true, undo: () => { moveLibraryPlay(p.id, prev.id, prev.name); setSavedTo(prev.name); } };
        } });
      return;
    }
    const runSavePicker = () => {
      // Over the free limit: show the limit paywall instead of the picker.
      if (!gateSave()) return;
      const pickerVariant = getSignupGateVariant();
      openPicker({ mode: "save", plays: [play as UserPlayItem],
      silent: !!requireAuth && !useSaveGateAuthed && pickerVariant !== "A",
      onPicked: (cat) => {
        if (!requireAuth || useSaveGateAuthed) return;
        const v = pickerVariant;
        if (v === "A") return;
        window.dispatchEvent(new CustomEvent("pb-guest-first-save", { detail: { folder: cat.name, variant: v } }));
      },
      onPick: async (_p, cat, dest = "personal") => {
        if (!gateSave()) return { ok: false };
        const wantPersonal = dest === "personal" || dest === "both" || !activeStaff;
        const wantStaff = (dest === "staff" || dest === "both") && !!activeStaff;
        let created: UserPlayItem | null = null;
        if (wantPersonal) {
          const remote = await ingestPlayToAccount(play.sourceUrl, null, play.title, cat.name);
          if (remote.limitReached) return { ok: false };
          if (!remote.ok && remote.error !== "Not signed in") return { ok: false, error: saveErrorMessage(remote.error) };
          created = { ...makeCategorizedPlay(play.sourceUrl, cat.id, cat.name), title: play.title };
          addLibraryPlay(created);
          setSavedTo(cat.name);
          // PLA-70 arms B/C: a logged-out save lives on this device until the coach signs in.
          if (!remote.ok && remote.error === "Not signed in" && pickerVariant !== "A") {
            noteGuestSave({ sourceUrl: play.sourceUrl, title: play.title ?? null, categoryName: cat.name });
            trackSignupGate("guest_clip_saved", { category: cat.name });
            trackSignupGateFunnel("anon_save");
          }
        }
        markLikedOnSave(play.sourceUrl);
        if (wantStaff && activeStaff) {
          const staffRes = await saveToStaff({
            staffId: activeStaff.id,
            sourceUrl: play.sourceUrl,
            title: play.title,
            categoryId: cat.id,
            categoryName: cat.name,
            sourcePlatform: play.platform,
            embedUrl: (play as { embedUrl?: string }).embedUrl ?? null,
            thumbnailUrl: (play as { thumbnailUrl?: string }).thumbnailUrl ?? null,
          });
          if (staffRes.limitReached) return { ok: false };
          if (!staffRes.ok) return { ok: false, error: saveErrorMessage(staffRes.error) };
          if (!wantPersonal) setSavedTo(`Staff · ${cat.name}`);
        }
        recordSave();
        trackClipSaved("feed", cat);
        return {
          ok: true,
          undo: created ? () => { removeLibraryPlay(created!.id); setSavedTo(null); } : undefined,
        };
      } });
    };
    const autoSaveAfterAuth = async () => {
      // EXP-03 promises "this play saves straight to your playbook" after sign-in:
      // save the pending play automatically (and like it) instead of blocking on a picker.
      if (!gateSave()) return;
      const cat = (play.categoryId ? CATEGORIES.find(c => c.id === play.categoryId) : undefined) ?? CATEGORIES[0];
      const remote = await ingestPlayToAccount(play.sourceUrl, null, play.title, cat.name);
      if (remote.limitReached) return;
      if (!remote.ok && remote.error !== "Not signed in") {
        toast(saveErrorMessage(remote.error), { duration: 3000 });
        return;
      }
      const created: UserPlayItem = { ...makeCategorizedPlay(play.sourceUrl, cat.id, cat.name), title: play.title };
      addLibraryPlay(created);
      setSavedTo(cat.name);
      markLikedOnSave(play.sourceUrl);
      pushRecentCat(cat.id);
      recordSave();
      trackClipSaved("feed", cat);
      haptic("success");
      toast(`Saved to ${cat.name}`, {
        action: { label: "Undo", onPress: () => { removeLibraryPlay(created.id); setSavedTo(null); } },
        duration: 5000,
      });
    };
    // PLA-70 arms B/C: let a logged-out coach save first.
    if (requireAuth && !useSaveGateAuthed) exposeSignupGate("save");
    const sgVariant = getSignupGateVariant();
    if (requireAuth && sgVariant !== "A" && !useSaveGateAuthed) {
      tagSignupGateVariant();
      trackSignupGate("guest_save_picker_opened");
      runSavePicker();
      return;
    }
    if (requireAuth && !requireAuth("save", autoSaveAfterAuth)) return;
    runSavePicker();
  }
  const { likedIds, toggleLike }        = useLikes();
  const { markLiked: markLikedOnSave }  = useLikes();
  const { recordSave }                  = useStreak();
  const { track: trackSignal }          = useAffinity();
  const { pressHeart }                  = useLikes();
  const liked                           = clipLiked(play, likedIds);
  const { likeCount }                   = useLikes();
  const shownLikes                      = likeCount(play.sourceUrl);
  const [paused, setPaused]             = useState(false);
  const [doubleTapHeart, setDoubleTapHeart] = useState(false);
  const videoRef    = useRef<HTMLVideoElement>(null);
  const lastTap     = useRef<number>(0);
  const tapTimer    = useRef<ReturnType<typeof setTimeout> | null>(null);

  const togglePause = () => setPaused(p => !p);
  // PLA-59: every swipe onto a clip must autoplay immediately — never inherit a stale paused state.
  useEffect(() => { setPaused(false); }, [isActive, play.id]);

  // ── Sound (PLA-37) ──
  const soundOn = useFeedSound();
  const [hasAudio, setHasAudio] = useState<boolean | null>(null);
  const [noSoundTip, setNoSoundTip] = useState(false);
  const soundAtPress = useRef(soundOn);
  useEffect(() => { setHasAudio(null); setNoSoundTip(false); }, [play.id]);
  useEffect(() => {
    if (!noSoundTip) return;
    const t = window.setTimeout(() => setNoSoundTip(false), 1600);
    return () => window.clearTimeout(t);
  }, [noSoundTip]);
  // EXP-04: feed Save button appearance A/B (new coaches only).
  const exp04SaveButton = useSaveButtonExperiment(isActive, !savedTo);

  // ── Seen (PLA-37): 1.5 s on screen counts as watched, so the next open leads with new plays.
  useEffect(() => {
    if (!isActive) return;
    const start = Date.now();
    const t = window.setTimeout(() => markSeen(clipKey(play.sourceUrl), Date.now() - start), 1500);
    return () => window.clearTimeout(t);
  }, [isActive, play.sourceUrl]);

  // Track "open" signal for personalization when card becomes active for 1+ seconds
  useEffect(() => {
    if (!isActive) return;
    const t = setTimeout(() => trackSignal(play.id, "open"), 1000);
    return () => clearTimeout(t);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isActive, play.id]);
  // Analytics: feed_clip_viewed after 1.5s on screen (throttled, no clip URL).
  useEffect(() => (isActive ? trackFeedClipViewed(play.platform) : undefined), [isActive, play.platform]);

  // Double-tap → like + floating heart; single-tap → pause (delayed to distinguish)
  function handleTap(e: React.MouseEvent) {
    const now = Date.now();
    const gap = now - lastTap.current;
    lastTap.current = now;

    if (gap < 300) {
      if (tapTimer.current) {
        clearTimeout(tapTimer.current);
        tapTimer.current = null;
      }
      if (!liked) {
        toggleLike(likeKey(play));
        recordSave();
        trackSignal(play.id, "like");
      }
      setDoubleTapHeart(true);
      setTimeout(() => setDoubleTapHeart(false), 900);
    } else {
      // If the video is still loading or paused, tapping starts playback immediately
      // instead of toggling paused=true (prevents rage-click trap).
      const v = videoRef.current;
      if (!videoReady || paused || (v && v.paused)) {
        setPaused(false);
        unlockVideos();
        if (v && v.paused) v.play().catch(() => { v.muted = true; v.play().catch(() => {}); });
        return;
      }
      tapTimer.current = setTimeout(() => {
        tapTimer.current = null;
        togglePause();
      }, 300);
    }
  }

  const userVideo = (play as FeedPlay).videoStoragePath;
  const [attempt, setAttempt] = useState(0);
  const streamSrc = useTwitterAutoplay(play as FeedPlay, isActive, warm, attempt);
  const [playbackSrc, setPlaybackSrc] = useState<string | null>(null);
  const [videoReady, setVideoReady] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [tapToPlay, setTapToPlay] = useState(false);
  const [stalled, setStalled] = useState(false);
  const isActiveRef = useRef(isActive);
  isActiveRef.current = isActive;
  // PLA-39: Instagram plays as a direct <video> from Instagram's CDN.
  const [igFailed, setIgFailed] = useState(false);
  const ig = useInstagramMedia(play as FeedPlay, isActive || warm);
  const igPending = ig === undefined;
  const igVideo = ig && ig.kind === "video" && !igFailed ? ig.video : null;
  const igImage = ig && ig.kind === "image" ? ig.poster : null;
  // PLA-48: Facebook plays as a direct <video> from Facebook's CDN.
  const [fbFailed, setFbFailed] = useState(false);
  const fb = useFacebookMedia(play as FeedPlay, isActive || warm);
  const fbPending = fb === undefined;
  const fbVideo = fb && fb.kind === "video" && !fbFailed ? fb.video : null;
  const baseSrc = userVideo || streamSrc || igVideo || fbVideo;
  // Upgrade to on-device cache immediately when not yet playing on screen, or when buffered ahead.
  const canUpgradeToCache = !videoReady || (!isActive && Math.abs(warmRank) > FEED_PLAY_RADIUS);
  const cachedSrc = useCachedVideoUrl(baseSrc, canUpgradeToCache);
  const autoplaySrc = playbackSrc || cachedSrc || baseSrc;
  const embedUrl = !autoplaySrc && !igPending && !fbPending && !igImage ? officialEmbedUrl(play as FeedPlay) : null;
  const [embedFailed, setEmbedFailed] = useState(false);
  const initialPoster = () => {
    const t = (play as FeedPlay).thumbnailUrl;
    if (t) return t;
    if (play.platform === "twitter") {
      const id = extractTweetId(play.sourceUrl);
      if (id) return posterCache.get(id) ?? readXMedia(id)?.poster ?? null;
    }
    return null;
  };
  const [poster, setPoster] = useState<string | null>(initialPoster);
  const heroPoster = poster || (fb && fb.poster) || (ig && ig.poster) || null;
  const sharpPosterSrc = heroPoster;
  const showSharpPoster = Boolean(sharpPosterSrc && !videoReady && !loadFailed && !(!autoplaySrc && igImage));
  useEffect(() => {
    if (isActive && heroPoster) window.dispatchEvent(new CustomEvent(FEED_HERO_EVENT, { detail: { url: heroPoster } }));
  }, [isActive, heroPoster]);
  const hasEmbed = Boolean(embedUrl) && !embedFailed;
  const skipped = useRef(false);

  useEffect(() => {
    skipped.current = false;
    setPlaybackSrc(null);
    setVideoReady(false);
    setEmbedFailed(false);
    setLoadFailed(false);
    setTapToPlay(false);
    setPoster(initialPoster());
  }, [play.id]);

  // Only clips on or next to the screen look the poster up themselves; FeedScreen
  // prefetches the ones further ahead into the same cache.
  useEffect(() => {
    if ((play as FeedPlay).thumbnailUrl || play.platform !== "twitter") return;
    if (!isActive && !warm && !posterCache.has(extractTweetId(play.sourceUrl) ?? "")) return;
    let live = true;
    void resolveTwitterPoster(play.sourceUrl).then(u => { if (live && u) setPoster(u); });
    return () => { live = false; };
  }, [play.id, play.platform, play.sourceUrl, isActive, warm]);

  const skipClip = () => {
    if (skipped.current) return;
    skipped.current = true;
    window.dispatchEvent(new CustomEvent("pb-feed-unavailable", { detail: play.id }));
  };

  const handleVideoFailed = () => {
    const current = playbackSrc || cachedSrc || baseSrc || "";
    // Evicted/corrupt local cache entry: drop it and fall back cleanly to network.
    if (isCachedVideoUrl(current) && baseSrc && !isCachedVideoUrl(baseSrc)) {
      invalidateCachedVideo(baseSrc);
      setVideoReady(false);
      setPlaybackSrc(baseSrc);
      return;
    }
    // Direct X stream refused or broken: one try through the relay, and every
    // later clip in this session goes through the relay first.
    if (isTwimgDirect(current)) {
      directBlocked = true;
      setVideoReady(false);
      setPlaybackSrc(proxiedVideoUrl(current));
      return;
    }
    // PLA-39: Instagram CDN link expired or refused: fall back to the official embed.
    if (igVideo && current === igVideo) { setVideoReady(false); setIgFailed(true); return; }
    // PLA-48: Facebook CDN link expired or refused: fall back to the official embed.
    if (fbVideo && current === fbVideo) { setVideoReady(false); setFbFailed(true); return; }
    // On screen: say so and offer Try again / Next. Not yet reached: drop it.
    if (isActiveRef.current) setLoadFailed(true);
    else skipClip();
  };
  const retryClip = () => {
    forgetTwitterStream(play.sourceUrl);
    setPlaybackSrc(null);
    setVideoReady(false);
    setLoadFailed(false);
    setAttempt(a => a + 1);
  };
  const nextClip = () => window.dispatchEvent(new CustomEvent("pb-feed-next", { detail: play.id }));
  const hold = useHoldForSpeed(videoRef, isActive && !!autoplaySrc && videoReady && !paused && !loadFailed);

  // PLA-63 720p hard minimum: once the decoded frame size is known, a clip whose
  // short side is below 720 (e.g. a Facebook/Instagram file, or an X file without
  // dimensions in its URL) is dropped from the feed instead of being shown.
  useEffect(() => {
    if (!autoplaySrc || (!isActive && !warm)) return;
    let stopped = false;
    let tries = 0;
    let timer = 0;
    const expected = autoplaySrc;
    const check = () => {
      if (stopped) return;
      const v = videoRef.current;
      if (v && v.dataset.pbSrc === expected && v.videoWidth > 0 && v.videoHeight > 0) {
        if (Math.min(v.videoWidth, v.videoHeight) < 720) {
          skipClip();
        }
        return;
      }
      if (++tries < 80) timer = window.setTimeout(check, 150);
    };
    check();
    return () => { stopped = true; if (timer) window.clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoplaySrc, isActive, warm, play.id, attempt]);

  // X said there is no playable video (deleted / private / no >=720p MP4): drop it now
  // instead of spinning first. Warm neighbours are dropped before the coach swipes to them,
  // so a swipe never lands on a clip that then has to be skipped.
  useEffect(() => {
    if ((isActive || warm) && streamSrc === "" && !userVideo && !hasEmbed) skipClip();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isActive, streamSrc, userVideo, hasEmbed]);

  useEffect(() => {
    if (!isActive || autoplaySrc || hasEmbed) return;
    const t = window.setTimeout(skipClip, 7000);
    return () => window.clearTimeout(t);
    // skipClip is stable for this card; play.id resets the skipped flag.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isActive, autoplaySrc, hasEmbed, play.id]);

  // Spinner only while a real <video> is unresolved, or while an IG/FB embed
  // is held invisible in the iOS app. TikTok's player is visible on its own.
  const autoplayOff = useAutoplayBlocked();
  const coverEmbed = hasEmbed && NativeBridge.available && play.platform !== "tiktok" && !autoplayOff;
  const waiting = isActive && !videoReady && !loadFailed && !tapToPlay && (!hasEmbed || coverEmbed);
  // PLA-63: Never show a spinner over a sharp poster during startup. Only show
  // if playback stalls mid-clip, if a covered embed is loading, or if there is
  // no sharp poster at all and startup has waited > 1.8s.
  const waitingNoPoster = useDelayedFlag(waiting && !showSharpPoster && !coverEmbed, 1800);
  const waitingEmbed = useDelayedFlag(waiting && coverEmbed, 1000);
  const showWait = waitingNoPoster || waitingEmbed || (isActive && stalled && videoReady && !loadFailed);
  const chromeStyle: React.CSSProperties = { opacity: hold.fast ? 0 : 1, transition:"opacity .15s",
    pointerEvents: hold.fast ? "none" : undefined };

  return (
    <div ref={hold.rootRef} data-testid={isActive ? "feed-card-active" : undefined}
      data-play-id={play.id} data-source-url={play.sourceUrl}
      style={{ width:"100%", height:"100%", position:"relative",
      overflow:"hidden", background:"#0d0d0f",
      WebkitTouchCallout:"none", WebkitUserSelect:"none", userSelect:"none" }}
      {...hold.holdHandlers}
      onClick={autoplaySrc ? handleTap : undefined}>

      {/* Sharp poster shown above <video> only until playback starts */}
      {showSharpPoster && sharpPosterSrc && (
        <img
          src={sharpPosterSrc}
          alt=""
          data-testid={isActive ? "clip-sharp-poster" : undefined}
          draggable={false}
          referrerPolicy="no-referrer"
          style={{
            position:"absolute", inset:0, width:"100%", height:"100%",
            objectFit:"contain", objectPosition:"center",
            background:"#0d0d0f", pointerEvents:"none", zIndex:1,
          }}
        />
      )}
      {!autoplaySrc && igImage && (
        <img src={igImage} alt="" data-testid="ig-photo" draggable={false}
          style={{ position:"absolute", inset:0, width:"100%", height:"100%",
            objectFit:"contain", objectPosition:"center", background:"#000", zIndex:1 }} />
      )}

      {/* Background-playing recycled <video> pool — X stream or coach-owned upload */}
      {autoplaySrc && (
        <NativeClipVideo
          key={attempt}
          src={autoplaySrc}
          isActive={isActive}
          paused={paused}
          videoRef={videoRef}
          warm={warm}
          warmRank={warmRank}
          poolSlot={poolSlot}
          rate={hold.speed}
          onPlaying={() => setVideoReady(true)}
          onBlocked={setTapToPlay}
          onStalled={setStalled}
          onAudio={setHasAudio}
          onFailed={handleVideoFailed}
        />
      )}

      {isActive && loadFailed && (
        <ClipLoadFailed onRetry={retryClip} onNext={nextClip}
          sourceUrl={play.sourceUrl} platform={play.platform} />
      )}

      <SpeedPill show={hold.fast} speed={hold.speed} />

      {/* TikTok / IG / FB — official embed. Dead embeds are removed, not left black. */}
      {!autoplaySrc && embedUrl && !embedFailed && (
        <OfficialEmbedPlayer
          embedUrl={embedUrl}
          isActive={isActive}
          warm={warm && warmRank <= 2}
          onUnavailable={() => {
            setEmbedFailed(true);
            skipClip();
          }}
        />
      )}

      {showWait && (
        <div style={{ position:"absolute", inset:0, display:"flex",
          alignItems:"center", justifyContent:"center", pointerEvents:"none", zIndex: 2,
          animation:"pbOpacityIn .3s ease-out" }}>
          <div data-testid="clip-spinner" style={{ width:22, height:22, borderRadius:"50%",
            border:"2px solid rgba(255,255,255,0.12)",
            borderTopColor:"rgba(255,255,255,0.6)",
            animation:"spin 0.7s linear infinite" }} />
        </div>
      )}

      {/* Double-tap floating heart animation */}
      {doubleTapHeart && (
        <div style={{ position:"absolute", inset:0, display:"flex",
          alignItems:"center", justifyContent:"center",
          pointerEvents:"none", zIndex:20 }}>
          <svg width="90" height="90" viewBox="0 0 90 90" fill="none"
            style={{ animation:"heartPop 0.9s ease forwards" }}>
            <path d="M45 75 C45 75 10 55 10 30 C10 18 19 10 30 10 C37 10 43 14 45 18 C47 14 53 10 60 10 C71 10 80 18 80 30 C80 55 45 75 45 75Z"
              fill={C.red} opacity="0.95"/>
          </svg>
          <style>{`
            @keyframes heartPop {
              0%   { transform: scale(0.3); opacity: 0; }
              30%  { transform: scale(1.25); opacity: 1; }
              55%  { transform: scale(0.95); opacity: 1; }
              75%  { transform: scale(1.08); opacity: 0.9; }
              100% { transform: scale(1); opacity: 0; }
            }
          `}</style>
        </div>
      )}

      {noSoundTip && isActive && (
        <div data-testid="feed-no-sound-tip" style={{ position:"absolute", left:0, right:0, top:"42%", zIndex:6,
          display:"flex", justifyContent:"center", pointerEvents:"none", animation:"pbOpacityIn .2s ease-out" }}>
          <div style={{ padding:"10px 16px", borderRadius:999, background:"rgba(0,0,0,0.7)",
            backdropFilter:"blur(12px)", color:"#F3F8F1", fontSize:15, fontWeight:600 }}>
            This clip has no sound
          </div>
        </div>
      )}

      {/* Right-side action stack */}
      <div style={{ position:"absolute", right:14, bottom:210, display:"flex",
        flexDirection:"column", alignItems:"center", gap:22, zIndex:4, ...chromeStyle }}>

        {/* Sound (PLA-37): on by default like TikTok / Reels; remembered across clips. */}
        {autoplaySrc && (
          <button type="button" data-testid="feed-sound" data-haptic="none"
            aria-label={hasAudio === false ? "This clip has no sound" : soundOn ? "Mute" : "Turn sound on"}
            aria-pressed={soundOn && hasAudio !== false}
            onPointerDown={() => { soundAtPress.current = soundOn; }}
            onClick={e => {
              e.stopPropagation();
              if (hasAudio === false) { haptic("selection"); setNoSoundTip(true); return; }
              haptic("light");
              setFeedSound(!soundAtPress.current);
              soundAtPress.current = !soundAtPress.current;
            }}
            style={{ background:"none", border:"none", cursor:"pointer",
              display:"flex", flexDirection:"column", alignItems:"center", gap:5 }}>
            <div style={{ width:48, height:48, borderRadius:"50%",
              background:"rgba(0,0,0,0.35)", backdropFilter:"blur(12px)",
              border:"1px solid rgba(255,255,255,0.12)",
              display:"flex", alignItems:"center", justifyContent:"center",
              opacity: hasAudio === false ? 0.55 : 1 }}>
              <IconSound on={soundOn && hasAudio !== false} />
            </div>
            <span data-testid="feed-sound-label" style={{ fontSize:13, fontWeight:600, color:"rgba(255,255,255,0.85)",
              letterSpacing:"-0.01em", textShadow:"0 1px 4px rgba(0,0,0,0.6)" }}>
              {hasAudio === false ? "No sound" : soundOn ? "Sound" : "Muted"}
            </span>
          </button>
        )}

        {/* Like */}
        <button data-testid="feed-like" onClick={e => { e.stopPropagation(); const run = () => { if (!liked) { recordSave(); trackSignal(play.id, "like"); } pressHeart(play); }; if (requireAuth && !requireAuth("like", run)) return; run(); }}
          aria-label={liked ? "Unlike" : "Like"}
          style={{ background:"none", border:"none",
            cursor:"pointer", display:"flex", flexDirection:"column", alignItems:"center", gap:5 }}>
          <div style={{ width:48, height:48, borderRadius:"50%",
            background:"rgba(0,0,0,0.35)", backdropFilter:"blur(12px)",
            border:`1px solid ${liked ? "rgba(192,57,43,0.4)" : "rgba(255,255,255,0.12)"}`,
            display:"flex", alignItems:"center", justifyContent:"center",
            transition:"border-color .2s" }}>
            <IconHeart filled={liked} />
          </div>
          <span style={{ fontSize:13, fontWeight:600,
            color: liked ? C.red : "rgba(255,255,255,0.85)",
            letterSpacing:"-0.01em", textShadow:"0 1px 4px rgba(0,0,0,0.6)" }}>{shownLikes > 0 ? shownLikes : "Like"}</span>
        </button>

        {/* Share */}
        <button data-testid="feed-share" onClick={e => { e.stopPropagation(); haptic("light"); const run = () => { trackSignal(play.id, "share"); setShowShareSheet(true); }; if (requireAuth && !requireAuth("share", run)) return; run(); }}
          style={{ background:"none", border:"none", cursor:"pointer",
            display:"flex", flexDirection:"column", alignItems:"center", gap:5 }}>
          <div style={{ width:48, height:48, borderRadius:"50%",
            background:"rgba(0,0,0,0.35)", backdropFilter:"blur(12px)",
            border:"1px solid rgba(255,255,255,0.12)",
            display:"flex", alignItems:"center", justifyContent:"center" }}>
            <IconShare />
          </div>
          <span style={{ fontSize:13, fontWeight:600, color:"rgba(255,255,255,0.85)", textShadow:"0 1px 4px rgba(0,0,0,0.6)",
            letterSpacing:"-0.01em" }}>Share</span>
        </button>
      </div>

      {/* Bottom gradient + info */}
      <div onClick={e => e.stopPropagation()} data-no-hold data-hold-info
        style={{ ...chromeStyle, position:"absolute", bottom:0, left:0, right:0,
        background:"linear-gradient(transparent, rgba(0,0,0,0.75) 40%, rgba(0,0,0,0.95) 100%)",
        padding:"60px 16px 96px", zIndex: 3 }}>

        {/* Source attribution — required by platform ToS */}
        <a href={play.sourceUrl} target="_blank" rel="noopener noreferrer" data-hold-anchor
          onClick={e => { e.preventDefault(); e.stopPropagation(); openExternal(play.sourceUrl); }}
          style={{ display:"inline-flex", alignItems:"center", gap:5,
            marginBottom:8, textDecoration:"none" }}>
          <span style={{ opacity:0.45, display:"flex", alignItems:"center" }}>
            <PlatformIcon platform={play.platform} size={11} />
          </span>
          <span style={{ fontSize:13, color:"rgba(255,255,255,0.7)",
            fontWeight:500, letterSpacing:"0.01em" }}>
            {platformOriginalLabel(play.platform)}
          </span>
        </a>

        {/* Title. Not on X clips: the coach wants the clip and nothing written over it
            (the play name is still on the save sheet and in the Playbook). */}
        {play.platform !== "twitter" && !isGenericClipTitle(play.title) && (
          <div style={{ fontSize:16, fontWeight:700, color:"rgba(255,255,255,0.95)",
            lineHeight:1.35, marginBottom:14, letterSpacing:"-0.01em",
            textShadow:"0 1px 8px rgba(0,0,0,0.6)" }}>{play.title}</div>
        )}

        {/* Save to Playbook (one picker for every save path). Saved clips show a
            compact check pill — tap to change the category (Spotify's green check). */}
        {savedTo ? (
          <button type="button" onClick={openSavePicker} data-testid="feed-saved-pill"
            aria-label={`Saved to ${savedTo}. Change category`}
            style={{ display:"inline-flex", alignItems:"center", gap:8, minHeight:44,
              background:"rgba(255,255,255,0.12)", border:"1px solid rgba(255,255,255,0.18)",
              borderRadius:999, padding:"0 16px 0 10px", backdropFilter:"blur(12px)", cursor:"pointer",
              fontFamily: STEEP.sans }}>
            <span style={{ width:24, height:24, borderRadius:12, background:STEEP.field,
              display:"flex", alignItems:"center", justifyContent:"center" }}>
              <svg width="12" height="10" viewBox="0 0 13 11" fill="none" aria-hidden="true">
                <path d="M1 5.5l4 4L12 1" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"/>
              </svg>
            </span>
            <span style={{ fontSize:14, fontWeight:600, color:"rgba(255,255,255,0.95)", letterSpacing:"-0.01em" }}>
              Saved · {savedTo}
            </span>
          </button>
        ) : (
          <button type="button" onClick={openSavePicker} data-testid="feed-save" data-save-style={exp04SaveButton ?? undefined}
            style={{ width:"100%", border:"none", borderRadius:exp04SaveButton === "accent" ? 999 : 14, minHeight:50,
              padding:"14px 16px", cursor:"pointer",
              background: exp04SaveButton === "accent" ? "#B84400" : STEEP.white,
              boxShadow:"0 4px 24px rgba(0,0,0,0.3)",
              display:"flex", alignItems:"center", justifyContent:"center", gap:8,
              fontFamily: STEEP.sans }}>
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M8 1v10M4 7l4 4 4-4" stroke={exp04SaveButton === "accent" ? "#F3F8F1" : STEEP.ink} strokeWidth="1.6"
                strokeLinecap="round" strokeLinejoin="round"/>
              <path d="M2 13h12" stroke={exp04SaveButton === "accent" ? "#F3F8F1" : STEEP.ink} strokeWidth="1.6"
                strokeLinecap="round"/>
            </svg>
            <span style={{ fontSize:15, fontWeight:600, color: exp04SaveButton === "accent" ? "#F3F8F1" : STEEP.ink,
              letterSpacing:"-0.01em" }}>Save to Playbook</span>
          </button>
        )}
      </div>

      {showShareSheet && (
        <ClipShareSheet play={play} onClose={() => setShowShareSheet(false)} />
      )}
    </div>
  );
});

// ─── FEED SCREEN (TikTok-style) ───────────────────────────────────────────────
/** Clips kept mounted + buffered with their first frame decoded: 1 back, 3 ahead.
 *  Anything further is unmounted (decoder and buffer released). */
const FEED_WARM_BEHIND = 5;
const FEED_WARM_AHEAD = 5;
/** Clips further ahead get their stream address, poster, and full MP4 cached on device:
 *  next 10 ahead + 3 behind so weak LTE swipes stay instant and cached clips play offline. */
const FEED_PREFETCH_AHEAD = 10;
const FEED_PREFETCH_BEHIND = 3;

function knownRawVideoUrl(p: FeedPlay): string | null {
  if (p.videoStoragePath) return p.videoStoragePath;
  if (p.platform === "twitter") {
    const id = extractTweetId(p.sourceUrl);
    if (!id) return null;
    return streamCache.get(id) ?? readXMedia(id)?.video ?? null;
  }
  return null;
}

function isClipCachedOnDevice(p: FeedPlay): boolean {
  if (p.videoStoragePath) return true;
  const raw = knownRawVideoUrl(p);
  return !!raw && hasCachedVideo(raw);
}

const preloadedImages = new Map<string, HTMLImageElement>();
/** Download + decode a poster so it paints the frame the card arrives. */
function preloadImage(url: string | null | undefined) {
  if (!url || typeof Image === "undefined" || preloadedImages.has(url)) return;
  const img = new Image();
  img.decoding = "async";
  img.src = url;
  img.decode?.().catch(() => {});
  preloadedImages.set(url, img);
  if (preloadedImages.size > 40) preloadedImages.delete(preloadedImages.keys().next().value as string);
}
/** Resolve everything a clip needs before the coach gets there. */
function prefetchClipAssets(p: FeedPlay) {
  preloadImage(p.thumbnailUrl);
  if (p.platform !== "twitter" || p.videoStoragePath) return;
  void resolveTwitterStream(p.sourceUrl);
  void resolveTwitterPoster(p.sourceUrl).then(preloadImage);
}

/** PLA-37: one feed session per app launch. Switching tabs keeps your place;
 *  a cold open, a pull-to-refresh, a Feed-tab tap, or coming back after a while
 *  starts a new session (new seed, unseen plays first). */
const feedSession = { seed: newSeed(), ids: [] as string[], idx: 0, leftAt: 0 };
const FEED_STALE_MS = 20 * 60e3;
const FEED_FRESH_OWN_MS = 30 * 60e3;
function feedAccount(p: FeedPlay): string | null {
  if (p.feedMeta?.account) return p.feedMeta.account.toLowerCase();
  const x = p.sourceUrl.match(/(?:x|twitter)\.com\/(\w+)\/status/i);
  if (x && x[1].toLowerCase() !== "i") return x[1].toLowerCase();
  const t = p.sourceUrl.match(/tiktok\.com\/@([^/?#]+)/i);
  if (t) return "tt:" + t[1].toLowerCase();
  return null;
}
function feedRankMeta(p: FeedPlay, now: number): RankMeta {
  const created = p.addedAt instanceof Date ? p.addedAt.getTime() : (Date.parse(String(p.addedAt)) || 0);
  const global = p.id.startsWith("global-");
  let kind: FeedKind = global ? (p.feedMeta?.kind === "auto" ? "auto" : "share")
    : SAMPLE_IDS.has(p.id) ? "starter" : "share";
  if (!global && kind === "share" && now - created < FEED_FRESH_OWN_MS) kind = "fresh";
  return {
    key: clipKey(p.sourceUrl) || p.id,
    account: feedAccount(p),
    category: p.categoryId ?? "",
    kind,
    createdAt: created,
    saves: p.feedMeta?.saves ?? 0,
    likes: p.feedMeta?.likes ?? 0,
  };
}

function FeedScreen() {
  // Decided once per mount: resume the session, or start a fresh one.
  const [restore] = useState(() => {
    const ok = feedSession.ids.length > 0 && feedSession.leftAt > 0 && Date.now() - feedSession.leftAt < FEED_STALE_MS;
    if (!ok) {
      if (feedSession.leftAt) feedSession.seed = newSeed();
      feedSession.ids = []; feedSession.idx = 0;
    }
    return ok;
  });
  const [activeIdx, setActiveIdx] = useState(restore ? feedSession.idx : 0);
  const [refreshing, setRefreshing] = useState(false);
  const [pullY, setPullY] = useState(0);        // 0–1 pull progress
  const scrollRef  = useRef<HTMLDivElement>(null);
  const touchStart = useRef<number>(0);
  const pulling    = useRef(false);
  const pullRef    = useRef(0);
  const hiddenIds  = useRef(new Set<string>());

  const { topCategories } = useAffinity();
  const { plays: libraryPlays, feed } = usePlays();
  useEffect(() => { probeAutoplay(); }, []);
  // Shared feed = my clips + every coach's shared clips + auto-pulled X plays + starters.
  const plays = (feed ?? libraryPlays) as unknown as FeedPlay[];
  const playsRef = useRef(plays);
  playsRef.current = plays;
  const topCatsRef = useRef(topCategories);
  topCatsRef.current = topCategories;
  /** Rank the whole pool for this session (see lib/feedRank.ts). */
  const rankAll = (seed: number, exclude?: Set<string>): FeedPlay[] => {
    const now = Date.now();
    let boost: (c: string) => number = () => 0;
    try {
      const top = topCatsRef.current();
      const max = Math.max(0, ...top.map(t => t.score));
      if (max > 0) { const m = new Map(top.map(t => [t.catId, t.score / max])); boost = c => m.get(c) ?? 0; }
    } catch { /* no affinity yet */ }
    const src = (playsRef.current ?? []).filter(p => p?.id && !hiddenIds.current.has(p.id) && !exclude?.has(p.id));
    try {
      const ranked = rankFeed(src, p => feedRankMeta(p, now), getSeen(), { seed, now, categoryBoost: boost });
      // PLA-63 offline mode: put on-device cached clips first so offline opens play immediately.
      if (!exclude && typeof navigator !== "undefined" && navigator.onLine === false) {
        const offlineReady: FeedPlay[] = [];
        const offlineRest: FeedPlay[] = [];
        for (const p of ranked) {
          if (isClipCachedOnDevice(p)) offlineReady.push(p);
          else offlineRest.push(p);
        }
        if (offlineReady.length) return [...offlineReady, ...offlineRest];
      }
      // PLA-59 + PLA-63: on return opens, promote up to 2 already-cached/resolved unseen clips
      // to the top so clip 0 & clip 1 start with 0ms API/network wait while keeping every open fresh.
      if (!exclude && ranked.length > 2) {
        const seen = getSeen();
        const diskHot: FeedPlay[] = [];
        const metaHot: FeedPlay[] = [];
        const rest: FeedPlay[] = [];
        for (const p of ranked) {
          const unseen = !seen.has(clipKey(p.sourceUrl));
          if (diskHot.length < 2 && unseen && isClipCachedOnDevice(p)) { diskHot.push(p); continue; }
          const id = p.platform === "twitter" ? extractTweetId(p.sourceUrl) : null;
          const resolved = id ? (streamCache.has(id) || !!readXMedia(id)) : false;
          if (diskHot.length + metaHot.length < 2 && unseen && resolved) metaHot.push(p);
          else rest.push(p);
        }
        const hot = [...diskHot, ...metaHot].slice(0, 2);
        if (hot.length) return [...hot, ...rest];
      }
      return ranked;
    }
    catch { return src; }
  };
  const buildInitial = (): FeedPlay[] => {
    if (!restore) return rankAll(feedSession.seed);
    const byId = new Map((playsRef.current ?? []).map(p => [p.id, p]));
    const kept = feedSession.ids.map(id => byId.get(id)).filter((p): p is FeedPlay => Boolean(p));
    const keptIds = new Set(kept.map(p => p.id));
    return [...kept, ...rankAll(feedSession.seed, keptIds)];
  };
  const [feedOrder, setFeedOrder] = useState<FeedPlay[]>(buildInitial);
  const orderRef = useRef(feedOrder);
  orderRef.current = feedOrder;
  // Drop the card on screen (and anything not yet reached) when playback
  // fails, so a black or dead embed never stays in the reel.
  const activeIdxRef = useRef(activeIdx);
  useEffect(() => { activeIdxRef.current = activeIdx; }, [activeIdx]);
  /** New data (pool loaded, seen history synced, a save): never move the clip on
   *  screen or the ones already buffered; re-rank everything after them. */
  const rerankRest = () => {
    const cur = orderRef.current;
    const idx = activeIdxRef.current;
    const hadPool = cur.some(p => p.id.startsWith("global-"));
    if (cur.length === 0 || (idx === 0 && !hadPool)) { setFeedOrder(rankAll(feedSession.seed)); return; }
    const byId = new Map((playsRef.current ?? []).map(p => [p.id, p]));
    const keep = cur.slice(0, idx + FEED_WARM_AHEAD + 1).map(p => byId.get(p.id) ?? p);
    setFeedOrder([...keep, ...rankAll(feedSession.seed, new Set(keep.map(p => p.id)))]);
  };
  const rerankRef = useRef(rerankRest);
  rerankRef.current = rerankRest;
  const firstRun = useRef(true);
  useEffect(() => {
    if (firstRun.current) { firstRun.current = false; return; }
    rerankRef.current();
  }, [plays]);
  // Seen history from the coach's account (other phone, reinstall).
  useEffect(() => {
    let live = true;
    void syncSeenFromAccount().then(ok => { if (ok && live) rerankRef.current(); });
    return () => { live = false; };
  }, []);
  // Remember the session so a tab switch comes back to the same clip.
  useEffect(() => { feedSession.ids = feedOrder.map(p => p.id); feedSession.idx = activeIdx; }, [feedOrder, activeIdx]);
  useEffect(() => () => { feedSession.leftAt = Date.now(); }, []);
  // Endless reel: near the end, append another pass (least recently seen first).
  useEffect(() => {
    if (feedOrder.length < 6 || activeIdx < feedOrder.length - 5) return;
    const recent = new Set(feedOrder.slice(-Math.min(20, Math.floor(feedOrder.length / 2))).map(p => p.id));
    const more = rankAll(newSeed(), recent);
    if (more.length) setFeedOrder(o => [...o, ...more]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeIdx, feedOrder.length]);
  // Look ahead: batch-resolve upcoming uncached X clips (+10 / -3) and prefetch MP4s onto device.
  useEffect(() => {
    let cancelled = false;
    const batchUrls: string[] = [];
    for (let d = 0; d <= FEED_PREFETCH_AHEAD; d++) {
      const p = feedOrder[activeIdx + d];
      if (p && p.platform === "twitter" && !p.videoStoragePath) batchUrls.push(p.sourceUrl);
    }
    for (let d = 1; d <= FEED_PREFETCH_BEHIND; d++) {
      const p = feedOrder[activeIdx - d];
      if (p && p.platform === "twitter" && !p.videoStoragePath) batchUrls.push(p.sourceUrl);
    }
    if (batchUrls.length >= 2) prefetchTwitterMediaBatch(batchUrls);
    for (let d = -FEED_PREFETCH_BEHIND; d <= FEED_PREFETCH_AHEAD; d++) {
      const p = feedOrder[activeIdx + d];
      if (p) prefetchClipAssets(p);
    }

    const pushToDeviceCache = () => {
      if (cancelled) return;
      // Priority order: +1, +2, 0 (active clip once playing), +3..+10, -1..-3, then saved plays.
      const slots: Array<{ play: FeedPlay; priority: number; pinned?: boolean }> = [];
      const addOffset = (d: number, priority: number) => {
        const p = feedOrder[activeIdx + d];
        if (p) slots.push({ play: p, priority });
      };
      addOffset(1, 1);
      addOffset(2, 2);
      addOffset(0, 3);
      for (let d = 3; d <= FEED_PREFETCH_AHEAD; d++) addOffset(d, d + 1);
      for (let d = 1; d <= FEED_PREFETCH_BEHIND; d++) addOffset(-d, FEED_PREFETCH_AHEAD + 1 + d);
      // Also pin the coach's saved plays (up to 15) at lower priority so saved plays work offline.
      const saved = (libraryPlays as unknown as FeedPlay[]).filter(p => p?.savedAt).slice(0, 15);
      saved.forEach((p, idx) => slots.push({ play: p, priority: 25 + idx, pinned: true }));

      const opts = { proxyFor: proxiedVideoUrl, isDirectTwimg: isTwimgDirect };
      const immediate: PrefetchItem[] = [];
      for (const s of slots) {
        if (s.play.videoStoragePath) continue;
        const known = knownRawVideoUrl(s.play);
        if (known) {
          immediate.push({ url: known, priority: s.priority, pinned: s.pinned });
        } else if (s.play.platform === "twitter") {
          void resolveTwitterStream(s.play.sourceUrl).then((u) => {
            if (!cancelled && u) enqueuePrefetchItem({ url: u, priority: s.priority, pinned: s.pinned }, opts);
          });
        }
      }
      if (immediate.length) scheduleFeedPrefetch(immediate, opts);
    };

    // Never compete with the opening clip's first frame; start caching the instant clip 0 advances
    // (or right away if clip 0 is already cached on device).
    const activePlay = feedOrder[activeIdx];
    if (firstClipAdvanced || (activePlay && isClipCachedOnDevice(activePlay))) {
      pushToDeviceCache();
      return () => { cancelled = true; };
    }
    firstClipListeners.add(pushToDeviceCache);
    return () => {
      cancelled = true;
      firstClipListeners.delete(pushToDeviceCache);
    };
  }, [activeIdx, feedOrder, libraryPlays]);
  // PLA-67: a play highlight push opens the feed on its exact clip. Put that clip where the
  // coach is looking (replacing the clip on screen), keep the rest of the order, and scroll there.
  useEffect(() => {
    let missingTimer = 0;
    const apply = () => {
      const t = peekHighlightTarget();
      if (!t) return;
      const order = orderRef.current;
      const pool = (playsRef.current ?? []) as unknown as FeedPlay[];
      let next = order;
      let idx = order.findIndex(p => clipMatches(t, p));
      if (idx < 0) {
        const hit = pool.find(p => clipMatches(t, p));
        if (!hit) {
          // Feed pool may still be loading; give up (and record it) after 12 s.
          if (!missingTimer) missingTimer = window.setTimeout(() => { missingTimer = 0; const tt = peekHighlightTarget(); if (tt === t) { clearHighlightTarget(); noteHighlightClipMissing(tt); } }, 12000);
          return;
        }
        const cur = activeIdxRef.current;
        next = order.length ? [...order.slice(0, cur), hit, ...order.slice(cur).filter(p => p.id !== hit.id)] : [hit];
        idx = Math.min(cur, next.length - 1);
        orderRef.current = next;
        setFeedOrder(next);
      }
      if (missingTimer) { window.clearTimeout(missingTimer); missingTimer = 0; }
      clearHighlightTarget();
      const target = idx;
      const land = () => {
        const el = scrollRef.current;
        if (el && el.clientHeight) el.scrollTop = target * el.clientHeight;
        activeIdxRef.current = target;
        setActiveIdx(target);
        noteFeedClipShown(orderRef.current[target]);
      };
      window.requestAnimationFrame(() => { land(); window.setTimeout(land, 120); });
    };
    apply();
    window.addEventListener(HIGHLIGHT_OPEN_EVENT, apply);
    window.addEventListener("pb-feed-loaded", apply);
    return () => {
      window.removeEventListener(HIGHLIGHT_OPEN_EVENT, apply);
      window.removeEventListener("pb-feed-loaded", apply);
      if (missingTimer) window.clearTimeout(missingTimer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plays]);
  // Report the clip on screen so a push open that lands on its clip is counted.
  useEffect(() => { noteFeedClipShown(feedOrder[activeIdx]); }, [activeIdx, feedOrder]);
  // Nudge playback immediately whenever the active index advances on swipe.
  useEffect(() => {
    const t = window.setTimeout(() => unlockVideos(), 30);
    return () => window.clearTimeout(t);
  }, [activeIdx]);
  // Keep a fresh session on the first clip. Overflow anchoring otherwise
  // holds the placeholder card when the signed-in library is prepended.
  const firstId = feedOrder[0]?.id;
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || activeIdxRef.current !== 0) return;
    el.scrollTop = 0;
  }, [firstId]);
  // Coming back from Playbook / Profile: land on the clip you left.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && restore && feedSession.idx > 0 && el.clientHeight) el.scrollTop = feedSession.idx * el.clientHeight;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    const onDead = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      if (!id) return;
      hiddenIds.current.add(id);
      setFeedOrder(order => {
        const a = activeIdxRef.current;
        const activeId = order[a]?.id;
        if (activeId === id) {
          // The clip on screen is unavailable: drop it (and later repeats); the next clip takes its place.
          const i = order.findIndex((p, j) => j >= a && p.id === id);
          if (i < 0) return order;
          return order.filter((p, j) => j < a || p.id !== id);
        }
        // A neighbour (e.g. below-720p clip playing in the background) is dropped from the
        // whole order, keeping the clip on screen and the scroll position where they are.
        if (!order.some(p => p.id === id)) return order;
        const before = order.slice(0, a).filter(p => p.id !== id).length;
        const next = order.filter(p => p.id !== id);
        if (before !== a) {
          activeIdxRef.current = before;
          setActiveIdx(before);
          const el = scrollRef.current;
          if (el && el.clientHeight) el.scrollTop = before * el.clientHeight;
        }
        return next;
      });
    };
    window.addEventListener("pb-feed-unavailable", onDead);
    const onNext = () => {
      const el = scrollRef.current;
      if (!el || !el.clientHeight) return;
      el.scrollTo({ top: (activeIdxRef.current + 1) * el.clientHeight, behavior: "smooth" });
    };
    window.addEventListener("pb-feed-next", onNext);
    return () => {
      window.removeEventListener("pb-feed-unavailable", onDead);
      window.removeEventListener("pb-feed-next", onNext);
    };
  }, []);

  const THRESHOLD = 64; // px to trigger refresh

  /** Pull-to-refresh and Feed-tab tap (TikTok / Reels): new session, unseen plays first. */
  const refreshFeed = (source: "pull" | "tab") => {
    setPullY(0);
    pullRef.current = 0;
    haptic(source === "pull" ? "medium" : "light");
    setRefreshing(true);
    feedSession.seed = newSeed();
    window.dispatchEvent(new Event("pb-feed-refresh"));
    void syncSeenFromAccount();
    try {
      const next = rankAll(feedSession.seed);
      activeIdxRef.current = 0;
      setActiveIdx(0);
      setFeedOrder(next);
    } catch { /* ranking must not trap the spinner */ }
    const el = scrollRef.current;
    if (el) el.scrollTo({ top: 0, behavior: source === "tab" && el.scrollTop > 0 ? "smooth" : "auto" });
  };
  const refreshRef = useRef(refreshFeed);
  refreshRef.current = refreshFeed;
  useEffect(() => {
    const onReselect = () => refreshRef.current("tab");
    window.addEventListener("pb-feed-reselect", onReselect);
    // Back in the app after a long break: start fresh, like Reels.
    let hiddenAt = 0;
    const onVis = () => {
      if (document.visibilityState === "hidden") { hiddenAt = Date.now(); return; }
      if (hiddenAt && Date.now() - hiddenAt > FEED_STALE_MS) refreshRef.current("tab");
      hiddenAt = 0;
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.removeEventListener("pb-feed-reselect", onReselect);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, []);

  // The header spinner ends when the new batch has loaded (or after 2.5 s regardless).
  useEffect(() => {
    if (!refreshing) return;
    const started = Date.now();
    let t2 = 0;
    const done = () => { t2 = window.setTimeout(() => setRefreshing(false), Math.max(0, 600 - (Date.now() - started))); };
    window.addEventListener("pb-feed-loaded", done);
    const t = window.setTimeout(() => setRefreshing(false), 2500);
    return () => { window.clearTimeout(t); window.clearTimeout(t2); window.removeEventListener("pb-feed-loaded", done); };
  }, [refreshing]);

  // ── Scroll tracking for active card ──────────────────────────────────────
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let width = el.clientWidth;
    let height = el.clientHeight;
    let rotating = false;
    let rotTimer = 0;
    let settleTimer = 0;
    const syncIdx = () => {
      if (!el.clientHeight || rotating) return;
      const raw = Math.round(el.scrollTop / el.clientHeight);
      const clamped = Math.max(0, Math.min(Math.max(0, orderRef.current.length - 1), raw));
      setActiveIdx(prev => (prev === clamped ? prev : clamped));
    };
    const onScroll = () => {
      syncIdx();
      if (settleTimer) window.clearTimeout(settleTimer);
      settleTimer = window.setTimeout(syncIdx, 120);
    };
    let swipeY0 = 0;
    let swipeScroll0 = 0;
    let swipeIdx0 = 0;
    let swipeTracking = false;
    const onSwipeStart = (e: TouchEvent) => {
      const t = e.touches[0];
      if (!t) return;
      swipeY0 = t.clientY;
      swipeScroll0 = el.scrollTop;
      swipeIdx0 = activeIdxRef.current;
      swipeTracking = true;
    };
    const onTouchEnd = (e: TouchEvent) => {
      // Predict the landing clip and play it now, inside this touchend.
      if (swipeTracking && el.clientHeight) {
        const t = e.changedTouches && e.changedTouches[0];
        const dy = t ? swipeY0 - t.clientY : 0;          // > 0: finger moved up, next clip
        const ds = el.scrollTop - swipeScroll0;          // > 0: scrolled toward the next clip
        const h = el.clientHeight;
        let landing = swipeIdx0;
        if (dy > 24 || ds > h * 0.15) landing = swipeIdx0 + 1;
        else if (dy < -24 || ds < -h * 0.15) landing = swipeIdx0 - 1;
        else landing = Math.round(el.scrollTop / h);
        landing = Math.max(0, Math.min(Math.max(0, orderRef.current.length - 1), landing));
        playFeedLandingClip(el, landing);
      }
      swipeTracking = false;
      syncIdx();
      unlockVideos();
      window.setTimeout(() => { syncIdx(); unlockVideos(); }, 80);
      window.setTimeout(() => { syncIdx(); unlockVideos(); }, 260);
    };
    // Only re-snap on real orientation/width changes (never drop scroll on small iOS bar height shifts).
    const ro = new ResizeObserver(() => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (!h) return;
      if (w !== width) {
        width = w;
        height = h;
        rotating = true;
        el.scrollTop = activeIdxRef.current * height;
        if (rotTimer) window.clearTimeout(rotTimer);
        rotTimer = window.setTimeout(() => { rotating = false; }, 180);
      } else {
        height = h;
      }
    });
    ro.observe(el);
    el.addEventListener("scroll", onScroll, { passive: true });
    const onScrollEnd = () => { syncIdx(); unlockVideos(); };
    el.addEventListener("scrollend", onScrollEnd, { passive: true });
    el.addEventListener("touchstart", onSwipeStart, { passive: true });
    el.addEventListener("touchend", onTouchEnd, { passive: true });
    return () => {
      if (rotTimer) window.clearTimeout(rotTimer);
      if (settleTimer) window.clearTimeout(settleTimer);
      el.removeEventListener("scroll", onScroll);
      el.removeEventListener("scrollend", onScrollEnd);
      el.removeEventListener("touchstart", onSwipeStart);
      el.removeEventListener("touchend", onTouchEnd);
      ro.disconnect();
    };
  }, [feedOrder.length]);

  // ── Pull-to-refresh touch handlers ───────────────────────────────────────
  function onTouchStart(e: React.TouchEvent) {
    const el = scrollRef.current;
    if (!el || el.scrollTop > 0) return;       // only when at top
    touchStart.current = e.touches[0].clientY;
    pulling.current = true;
  }

  function onTouchMove(e: React.TouchEvent) {
    if (!pulling.current || refreshing) return;
    if (e.nativeEvent.defaultPrevented) { pulling.current = false; return; } // 2x hold
    const el = scrollRef.current;
    if (!el || el.scrollTop > 0) { pulling.current = false; return; }
    const dy = e.touches[0].clientY - touchStart.current;
    if (dy <= 0) return;
    // Rubber-band: slow down pull the further you go
    const amount = Math.min(dy / THRESHOLD, 1);
    if (amount >= 1 && pullRef.current < 1) haptic("selection"); // armed: release to refresh
    pullRef.current = amount;
    setPullY(amount);
  }

  function onTouchEnd() {
    if (!pulling.current) return;
    pulling.current = false;
    const pulled = pullRef.current;
    pullRef.current = 0;
    if (pulled >= 1) refreshFeed("pull");
    else setPullY(0);
  }

  function onTouchCancel() {
    pulling.current = false;
    pullRef.current = 0;
    setPullY(0);
  }

  // Pull indicator: translate + opacity
  const pullOffset = refreshing ? THRESHOLD : pullY * THRESHOLD;
  const spinDeg    = pullY * 270;

  return (
    <div style={{ position:"relative", width:"100%", height:"100%", overflow:"hidden",
      background:"#000", display:"flex", justifyContent:"center" }}>
    <div style={{ position:"relative", width:"100%", maxWidth:720, height:"100%", overflow:"hidden" }}>

      {/* Pull-to-refresh indicator */}
      <div style={{
        position:"absolute", top:0, left:0, right:0, zIndex:20,
        display:"flex", justifyContent:"center",
        pointerEvents:"none",
        transform:`translateY(${Math.min(pullOffset - 48, 16)}px)`,
        transition: pulling.current ? "none" : "transform .3s cubic-bezier(.25,.46,.45,.94)",
        opacity: refreshing ? 1 : pullY,
      }}>
        <div style={{
          width:36, height:36, borderRadius:"50%",
          background:"rgba(0,0,0,0.55)", backdropFilter:"blur(12px)",
          border:"1px solid rgba(255,255,255,0.14)",
          display:"flex", alignItems:"center", justifyContent:"center",
        }}>
          {refreshing ? (
            // Spinning loader while refreshing
            <div style={{ width:18, height:18, borderRadius:"50%",
              border:"2px solid rgba(255,255,255,0.2)",
              borderTop:"2px solid rgba(255,255,255,0.9)",
              animation:"spin 0.7s linear infinite" }} />
          ) : (
            // Arrow that rotates as you pull — flips at threshold
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none"
              style={{ transform:`rotate(${pullY >= 1 ? 180 : spinDeg}deg)`,
                transition:"transform .15s ease" }}>
              <path d="M8 3v8M5 8l3 3 3-3" stroke="rgba(255,255,255,0.85)"
                strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"/>
            </svg>
          )}
        </div>
      </div>

      {/* Header */}
      <div style={{ position:"absolute", top:0, left:0, right:0, zIndex:5,
        display:"flex", justifyContent:"center", alignItems:"center",
        paddingTop:"calc(12px + var(--pb-safe-top, env(safe-area-inset-top)))", paddingBottom:8,
        background:"linear-gradient(rgba(0,0,0,0.5), transparent)" }}>
        <button type="button" aria-label="Search your plays"
          onClick={() => window.dispatchEvent(new CustomEvent("pb-open-search"))}
          style={{ position:"absolute", left:14, background:"rgba(0,0,0,0.35)",
            border:"1px solid rgba(255,255,255,0.14)", borderRadius:999, width:44, height:44,
            display:"flex", alignItems:"center", justifyContent:"center", cursor:"pointer" }}>
          <svg width="18" height="18" viewBox="0 0 16 16" fill="none">
            <circle cx="7" cy="7" r="5" stroke="rgba(255,255,255,0.9)" strokeWidth="1.5"/>
            <path d="M11 11l3 3" stroke="rgba(255,255,255,0.9)" strokeWidth="1.5" strokeLinecap="round"/>
          </svg>
        </button>
        <span style={{ fontSize:15, fontWeight:600, color:"rgba(255,255,255,0.9)",
            letterSpacing:"-0.01em", userSelect:"none" }}>
          {refreshing ? "Refreshing…" : "Feed"}
        </span>
      </div>

      {/* Streak badge — top right corner */}
      <StreakBadge />

      {/* Snap scroll */}
      <div
        ref={scrollRef}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        onTouchCancel={onTouchCancel}
        style={{ height:"100%", overflowY:"scroll", overflowAnchor:"none",
          scrollSnapType:"y mandatory", WebkitOverflowScrolling:"touch" as any,
          scrollbarWidth:"none", msOverflowStyle:"none" as any,
          transform: pullY > 0 && !refreshing
            ? `translateY(${pullY * THRESHOLD * 0.4}px)` : "none",
          transition: pulling.current ? "none" : "transform .3s cubic-bezier(.25,.46,.45,.94)",
        }}
        className="hide-scrollbar">
        {feedOrder.length === 0 ? (
          <div style={{ height:"100%", display:"flex", flexDirection:"column",
            alignItems:"center", justifyContent:"center", textAlign:"center",
            padding:"32px 28px 120px", gap:12 }}>
            <div style={{ fontSize:22, fontWeight:600, color:"rgba(255,255,255,0.95)",
              letterSpacing:"-0.02em" }}>No plays in the feed yet</div>
            <div style={{ fontSize:15, lineHeight:1.45, color:"rgba(255,255,255,0.68)",
              maxWidth:340 }}>
              {coachLabel()}, save a football clip from X, TikTok, Instagram, or Facebook.
              Share it to PlaySave, pick a category, and it shows up here to install with your team.
            </div>
          </div>
        ) : (() => {
          // PLA-58: keep only a window of cards mounted. Earlier cards stay as one
          // spacer of the same height, so long sessions don't pile up DOM nodes.
          const end = Math.max(activeIdx + 15, 25);
          const start = Math.max(0, Math.min(activeIdx - 6, end));
          const occ = new Map<string, number>();
          const keys = feedOrder.map(p => { const n = occ.get(p.id) ?? 0; occ.set(p.id, n + 1); return p.id + "#" + n; });
          return (<>
          {start > 0 && <div aria-hidden="true" data-feed-spacer={start} style={{ height: `${start * 100}%`, flexShrink: 0 }} />}
          {feedOrder.slice(start, end).map((play, j) => { const i = start + j; return (
          <div key={keys[i]} style={{ height:"100%", scrollSnapAlign:"start",
            scrollSnapStop:"always", flexShrink:0 }}>
            <FeedCard play={play} isActive={activeIdx === i}
              warm={i >= activeIdx - FEED_WARM_BEHIND && i <= activeIdx + FEED_WARM_AHEAD && i !== activeIdx}
              warmRank={i - activeIdx}
              poolSlot={i % VIDEO_POOL_SIZE} />
          </div>
        ); })}
          </>);
        })()}
      </div>
    </div>
    </div>
  );
}

// ─── Pressable row — proper React state, works on touch + mouse ───────────────
function PressRow({ onClick, children, indent = 0, ariaLabel }:
  { onClick:()=>void; children:React.ReactNode; indent?:number; ariaLabel?:string }) {
  const [pressed, setPressed] = useState(false);
  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={ariaLabel}
      onClick={onClick}
      onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onClick(); } }}
      onMouseDown={() => setPressed(true)}
      onMouseUp={() => setPressed(false)}
      onMouseLeave={() => setPressed(false)}
      onTouchStart={() => setPressed(true)}
      onTouchEnd={() => setPressed(false)}
      style={{ cursor:"pointer", paddingLeft:indent,
        background: pressed ? "rgba(255,255,255,0.04)" : "transparent",
        transition:"background .1s" }}>
      {children}
    </div>
  );
}


type MenuAnchor = { left: number; top: number; width: number; height: number };
type OpenActions = (p: UserPlayItem, anchor?: MenuAnchor) => void;

function LibraryTile({ play, from, navigate, onActions, children, ariaLabel, selected }: {
  play: UserPlayItem; from: Screen; navigate: (s: Screen) => void;
  onActions?: OpenActions;
  children: React.ReactNode;
  ariaLabel?: string;
  /** Defined while the grid is in Select mode. */
  selected?: boolean;
}) {
  const hold = useRef<number | null>(null);
  const fired = useRef(false);
  const start = useRef<{ x: number; y: number } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const clear = () => { if (hold.current != null) { window.clearTimeout(hold.current); hold.current = null; } };
  const anchor = (): MenuAnchor | undefined => {
    const r = rootRef.current?.getBoundingClientRect();
    return r ? { left: r.left, top: r.top, width: r.width, height: r.height } : undefined;
  };
  // Touch and hold (iOS context-menu gesture, ~500 ms). Moving the finger means a scroll, so cancel.
  const onPointerDown = (e: React.PointerEvent) => {
    if (!onActions || e.pointerType === "mouse" && e.button !== 0) return;
    fired.current = false;
    start.current = { x: e.clientX, y: e.clientY };
    clear();
    hold.current = window.setTimeout(() => {
      hold.current = null;
      fired.current = true;
      haptic("medium");
      onActions(play, anchor());
    }, 480);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const s0 = start.current;
    if (s0 && Math.hypot(e.clientX - s0.x, e.clientY - s0.y) > 10) clear();
  };
  return (
    <div ref={rootRef} role="button" tabIndex={0} data-testid="pb-clip-tile" data-play-id={play.id} aria-label={ariaLabel ?? "Play " + play.title}
      aria-pressed={selected === undefined ? undefined : selected}
      onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); navigate({ id:"clip", playId: play.id, from }); } }}
      onClick={() => { if (fired.current) { fired.current = false; return; } navigate({ id:"clip", playId: play.id, from }); }}
      onContextMenu={onActions ? (e) => { e.preventDefault(); if (fired.current) return; fired.current = true; window.setTimeout(() => { fired.current = false; }, 700); haptic("medium"); onActions(play, anchor()); } : undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={clear}
      onPointerLeave={clear}
      onPointerCancel={clear}
      style={{ aspectRatio:"3/4",
        background:"linear-gradient(160deg, " + play.gradient[0] + " 0%, #111114 100%)",
        cursor:"pointer", position:"relative", overflow:"hidden",
        WebkitTouchCallout:"none", WebkitUserSelect:"none", userSelect:"none" }}
    >
      {children}
      {selected !== undefined && (
        <div aria-hidden="true" style={{ position:"absolute", inset:0, zIndex:3,
          background: selected ? "rgba(255,255,255,0.22)" : "transparent",
          boxShadow: selected ? "inset 0 0 0 3px #fff" : "none", transition:"background .15s ease" }}>
          <span style={{ position:"absolute", right:6, bottom:6, width:24, height:24, borderRadius:12,
            border:"2px solid #fff", background: selected ? STEEP.ink : "rgba(0,0,0,0.25)",
            display:"flex", alignItems:"center", justifyContent:"center", boxShadow:"0 1px 4px rgba(0,0,0,0.3)" }}>
            {selected && <svg width="12" height="10" viewBox="0 0 13 11"><path d="M1 5.5l4 4L12 1" stroke="#fff" strokeWidth="2.2" fill="none" strokeLinecap="round" strokeLinejoin="round"/></svg>}
          </span>
        </div>
      )}
      {onActions && (
        <button type="button" aria-label="Clip actions" data-testid="clip-actions"
          onPointerDown={e => e.stopPropagation()}
          onClick={e => { e.stopPropagation(); haptic("light"); onActions(play, anchor()); }}
          style={{ position:"absolute", top:0, right:0, zIndex:4, width:44, height:44,
            border:"none", background:"none", padding:0, cursor:"pointer",
            display:"flex", alignItems:"flex-start", justifyContent:"flex-end" }}>
          <span style={{ margin:6, width:24, height:24, borderRadius:12, background:"rgba(0,0,0,0.45)", color:"#fff",
            fontSize:12, letterSpacing:1, lineHeight:"24px", textAlign:"center" }}>···</span>
        </button>
      )}
    </div>
  );
}

function isOwnLibraryPlay(p: { id: string }): boolean {
  return p.id.startsWith("user-") || p.id.startsWith("remote-");
}

function platformSearchLabel(platform: string): string {
  if (platform === "twitter") return "X";
  if (platform === "instagram") return "Instagram";
  if (platform === "tiktok") return "TikTok";
  if (platform === "facebook") return "Facebook";
  return platform;
}

type ClipMenuTarget = { play: UserPlayItem; from: Screen; anchor?: MenuAnchor; staff?: boolean };

/**
 * PLA-60: iOS-style context menu (Apple HIG "Context menus"): touch and hold lifts the play,
 * the rest of the screen dims, and a short menu appears beside it. The destructive item
 * ("Remove from Playbook") is last and red. Removing happens at once and an Undo toast
 * stays up for 5 s, so a mistaken remove is one tap to fix.
 */
function ClipActionsSheet({ target, onClose, onDeleted, onSelect, onRemoved }: {
  target: ClipMenuTarget; onClose: () => void; onDeleted?: () => void;
  /** Shown as "Select" when the grid can enter Select mode. */
  onSelect?: (p: UserPlayItem) => void;
  /** Viewer: called with the Undo function instead of leaving the viewer. */
  onRemoved?: (undo: () => void) => void;
}) {
  const { isDark } = useTheme();
  const toast = useToast();
  const { removePlay, restorePlay } = usePlays();
  const { openPicker } = usePicker();
  const { movePlay } = usePlays();
  const { staffPlays, removeStaffPlay, restoreStaffPlays } = useStaff();
  const play = target.play;
  const staff = !!target.staff || play.id.startsWith("staff-");
  const [lift, setLift] = useState<string | null>(null);
  // The finger that opened the menu is still down; its release must not count as a tap on the backdrop.
  const openedAt = useRef(Date.now());
  const released = useRef(false);
  useEffect(() => {
    const up = () => { window.setTimeout(() => { released.current = true; }, 60); };
    window.addEventListener("pointerup", up, true);
    window.addEventListener("touchend", up, true);
    const t = window.setTimeout(() => { released.current = true; }, 1500);
    return () => { window.removeEventListener("pointerup", up, true); window.removeEventListener("touchend", up, true); window.clearTimeout(t); };
  }, []);
  const backdropClose = () => {
    if (!released.current || Date.now() - openedAt.current < 250) return;
    onClose();
  };
  const menuRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const host = document.getElementById("pb-sheet-host");
    const hr = host?.getBoundingClientRect();
    if (!hr) return;
    let a = target.anchor;
    if (!a) {
      const el = document.querySelector('[data-play-id="' + CSS.escape(play.id) + '"]');
      const r = el?.getBoundingClientRect();
      if (r) a = { left: r.left, top: r.top, width: r.width, height: r.height };
    }
    if (!a) {
      // Viewer / search row: anchor under the ··· button at the top right.
      a = { left: hr.right - 64, top: hr.top + 58, width: 40, height: 0 };
    }
    const left = a.left - hr.left, top = a.top - hr.top;
    setLift(JSON.stringify({ left, top, width: a.width, height: a.height, hw: hr.width, hh: hr.height }));
  }, [target, play.id]);

  function doRemove() {
    haptic("warning");
    onClose();
    if (staff) {
      const raw = staffPlays.find(sp => "staff-" + sp.id === play.id);
      void removeStaffPlay(play.id.replace(/^staff-/, "")).then(r => {
        if (!r.ok) { toast("Couldn't remove this play. Try again."); return; }
        const undo = () => { haptic("light"); void restoreStaffPlays(raw ? [raw] : []).then(ok => { if (!ok) toast("Couldn't undo. Try again."); else window.dispatchEvent(new CustomEvent("pb-viewer-undo", { detail: { id: play.id } })); }); };
        if (onRemoved) onRemoved(undo); else onDeleted?.();
        toast("Removed from Staff Playbook", {
          duration: 5000,
          action: raw ? { label: "Undo", onPress: undo } : undefined,
        });
      });
      return;
    }
    const snapshot = removePlay(play.id);
    const undo = () => { haptic("light"); if (snapshot) restorePlay(snapshot); window.dispatchEvent(new CustomEvent("pb-viewer-undo", { detail: { id: play.id } })); };
    if (onRemoved) onRemoved(undo); else onDeleted?.();
    toast("Removed from Playbook", {
      duration: 5000,
      action: snapshot ? { label: "Undo", onPress: undo } : undefined,
    });
  }

  function doMove() {
    const prev = { id: play.categoryId, name: play.savedAt ?? "" };
    onClose();
    openPicker({ mode: "move", plays: [play], currentCatId: play.categoryId,
      onPick: async (p, cat) => {
        movePlay(p.id, cat.id, cat.name);
        return { ok: true, undo: () => movePlay(p.id, prev.id, prev.name || (CATEGORIES.find(c => c.id === prev.id)?.name ?? "Playbook")) };
      } });
  }

  const host = typeof document !== "undefined" ? document.getElementById("pb-sheet-host") : null;
  if (!lift) {
    // First paint: measure only.
    const probe = <div style={{ display: "none" }} />;
    return host ? createPortal(probe, host) : probe;
  }
  const L = JSON.parse(lift) as { left: number; top: number; width: number; height: number; hw: number; hh: number };
  const MENU_W = 272;
  const rows = 1 + (!staff && isOwnLibraryPlay(play) ? 1 : 0) + (onSelect ? 1 : 0);
  const MENU_H = rows * 46 + 2;
  const safeTop = 54, safeBottom = 96;
  const hasTile = L.width > 60 && L.height > 60;
  let menuTop: number;
  if (!hasTile) menuTop = L.top + 8;
  else if (L.top + L.height + 12 + MENU_H < L.hh - safeBottom) menuTop = L.top + L.height + 12;
  else if (L.top - 12 - MENU_H > safeTop) menuTop = L.top - 12 - MENU_H;
  else menuTop = Math.max(safeTop, L.hh - safeBottom - MENU_H);
  let menuLeft = L.left + L.width / 2 - MENU_W / 2;
  menuLeft = Math.max(12, Math.min(menuLeft, L.hw - MENU_W - 12));
  // Keep the lifted tile on screen.
  let tileTop = L.top;
  if (hasTile && menuTop > L.top) tileTop = Math.max(safeTop, Math.min(L.top, menuTop - 12 - L.height));
  if (hasTile && menuTop < L.top) tileTop = Math.min(L.hh - safeBottom - L.height, Math.max(L.top, menuTop + MENU_H + 12));

  const rowStyle: React.CSSProperties = {
    width: "100%", height: 46, background: "none", border: "none", cursor: "pointer",
    padding: "0 16px", display: "flex", alignItems: "center", justifyContent: "space-between",
    fontFamily: STEEP.sans, fontSize: 17, letterSpacing: "-0.02em", textAlign: "left",
  };
  const sep = isDark ? "rgba(255,255,255,0.14)" : "rgba(11,36,20,0.12)";
  const text = isDark ? "#fff" : STEEP.ink;
  const RED = "#D70015";

  const node = (
    <div data-testid="clip-menu" role="dialog" aria-label="Play options" style={{ position: "absolute", inset: 0, pointerEvents: "auto" }}>
      <div data-testid="clip-menu-backdrop" onClick={backdropClose}
        style={{ position: "absolute", inset: 0, background: isDark ? "rgba(0,0,0,0.45)" : "rgba(11,36,20,0.22)",
          backdropFilter: "blur(14px) saturate(140%)", WebkitBackdropFilter: "blur(14px) saturate(140%)",
          animation: "pbMenuFade .18s ease-out" }} />
      {hasTile && (
        <div aria-hidden="true" data-testid="clip-menu-preview" style={{ position: "absolute", left: Math.max(6, Math.min(L.left, L.hw - L.width - 6)), top: tileTop, width: L.width, height: L.height,
          borderRadius: 12, overflow: "hidden", boxShadow: "0 18px 44px rgba(0,0,0,0.38)", transform: "scale(1.04)",
          background: "#111114", animation: "pbMenuLift .22s cubic-bezier(.2,.9,.3,1.2)", pointerEvents: "none" }}>
          <PlaybookClipPreview play={play as FeedPlay} />
          <TileCaption play={play as FeedPlay} />
        </div>
      )}
      <div ref={menuRef} role="menu" data-testid="clip-menu-list" style={{ position: "absolute", left: menuLeft, top: menuTop, width: MENU_W,
        borderRadius: 14, overflow: "hidden",
        background: isDark ? "rgba(44,44,48,0.86)" : "rgba(248,250,247,0.9)",
        backdropFilter: "blur(30px) saturate(180%)", WebkitBackdropFilter: "blur(30px) saturate(180%)",
        boxShadow: "0 12px 40px rgba(0,0,0,0.24)",
        animation: "pbMenuPop .2s cubic-bezier(.2,.9,.3,1.15)", transformOrigin: menuTop > L.top ? "top center" : "bottom center" }}>
        {!staff && isOwnLibraryPlay(play) && (
          <button type="button" role="menuitem" data-testid="clip-menu-move" onClick={() => { haptic("light"); doMove(); }}
            style={{ ...rowStyle, color: text }}>
            <span>Move to another category</span>
            <svg width="19" height="19" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M3 6h11M11 3l3 3-3 3M17 14H6M9 11l-3 3 3 3" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
          </button>
        )}
        {onSelect && (
          <button type="button" role="menuitem" data-testid="clip-menu-select" onClick={() => { haptic("selection"); onClose(); onSelect(play); }}
            style={{ ...rowStyle, color: text, borderTop: !staff && isOwnLibraryPlay(play) ? "0.5px solid " + sep : "none" }}>
            <span>Select</span>
            <svg width="19" height="19" viewBox="0 0 20 20" fill="none" aria-hidden="true"><circle cx="10" cy="10" r="7.5" stroke="currentColor" strokeWidth="1.6" /><path d="M6.5 10.2l2.4 2.4 4.6-4.8" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" /></svg>
          </button>
        )}
        <button type="button" role="menuitem" data-testid="clip-menu-remove" onClick={doRemove}
          style={{ ...rowStyle, color: RED, borderTop: rows > 1 ? "0.5px solid " + sep : "none" }}>
          <span>Remove from Playbook</span>
          <svg width="19" height="19" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M3.5 5.5h13M8 5.5V3.8c0-.4.3-.8.8-.8h2.4c.5 0 .8.4.8.8v1.7M5 5.5l.8 10.2c0 .7.6 1.3 1.3 1.3h5.8c.7 0 1.3-.6 1.3-1.3L15 5.5M8.3 8.8v5M11.7 8.8v5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>
      </div>
      <style>{
        "@keyframes pbMenuFade{from{opacity:0}to{opacity:1}}" +
        "@keyframes pbMenuPop{from{opacity:0;transform:scale(.86)}to{opacity:1;transform:scale(1)}}" +
        "@keyframes pbMenuLift{from{transform:scale(1)}to{transform:scale(1.04)}}"
      }</style>
    </div>
  );
  return host ? createPortal(node, host) : node;
}

function SearchField({ value, onChange, placeholder, autoFocus }: {
  value: string; onChange: (v: string) => void; placeholder?: string; autoFocus?: boolean;
}) {
  const { isDark } = useTheme();
  const T = th(isDark);
  return (
    <div style={{ position: "relative" }}>
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none"
        style={{ position: "absolute", left: 14, top: "50%", transform: "translateY(-50%)",
          pointerEvents: "none" }}>
        <circle cx="7" cy="7" r="5" stroke={T.textFaint} strokeWidth="1.5" />
        <path d="M11 11l3 3" stroke={T.textFaint} strokeWidth="1.5" strokeLinecap="round" />
      </svg>
      <input
        type="search"
        autoCorrect="off" autoCapitalize="none" spellCheck={false} enterKeyHint="search"
        aria-label={placeholder ?? "Search your plays"}
        placeholder={placeholder ?? "Search your plays"}
        value={value}
        autoFocus={autoFocus}
        onChange={e => onChange(e.target.value)}
        style={{ width: "100%", boxSizing: "border-box", padding: "12px 40px 12px 40px",
          borderRadius: 14, border: `1px solid ${T.divider}`,
          background: isDark ? "rgba(255,255,255,0.06)" : STEEP.white,
          color: T.text, fontSize: 16, fontFamily: STEEP.sans, outline: "none",
          letterSpacing: "-0.009em" }}
      />
      {value && (
        <button type="button" aria-label="Clear search" onClick={() => onChange("")}
          style={{ position: "absolute", right: 10, top: "50%", transform: "translateY(-50%)",
            background: "none", border: "none", color: T.textFaint, cursor: "pointer",
            fontSize: 18, lineHeight: 1, padding: 4 }}>×</button>
      )}
    </div>
  );
}

function SearchResults({ query, onOpen, onActions, plays: playsOverride }: {
  query: string;
  onOpen: (play: UserPlayItem) => void;
  onActions: (play: UserPlayItem) => void;
  /** Staff space: search the shared staff plays instead of the coach's own. */
  plays?: UserPlayItem[];
}) {
  const { isDark } = useTheme();
  const T = th(isDark);
  const { plays } = usePlays();
  const own = playsOverride ?? plays.filter(p => isOwnLibraryPlay(p) && !isInboxPlay(p));
  const hits = searchPlays(own, query, CATEGORIES);
  if (!query.trim()) return null;
  if (hits.length === 0) {
    return (
      <div style={{ padding: "36px 16px", textAlign: "center" }}>
        <div style={{ fontSize: 15, color: T.text, marginBottom: 6 }}>
          No plays match “{query.trim()}”
        </div>
        <div style={{ fontSize: 13, color: T.textFaint, lineHeight: 1.45 }}>
          Try a title, note, category, or platform (X, Instagram, TikTok, Facebook).
        </div>
      </div>
    );
  }
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ fontSize: 12, color: T.textFaint, padding: "0 4px 4px" }}>
        {hits.length} result{hits.length !== 1 ? "s" : ""}
      </div>
      {hits.map(p => {
        const cat = CATEGORIES.find(c => c.id === p.categoryId);
        const parent = cat?.parentId ? CATEGORIES.find(c => c.id === cat.parentId) : undefined;
        return (
          <div key={p.id} style={{
            background: T.card, borderRadius: 16, border: `1px solid ${T.cardBorder}`,
            boxShadow: T.cardShadow, display: "flex", alignItems: "center",
            overflow: "hidden",
          }}>
            <button onClick={() => onOpen(p)}
              style={{ flex: 1, minWidth: 0, background: "none", border: "none",
                cursor: "pointer", textAlign: "left", padding: "12px 14px",
                fontFamily: STEEP.sans }}>
              <div style={{ fontSize: 15, fontWeight: 500, color: T.text,
                letterSpacing: "-0.009em", marginBottom: 4 }}>{p.title}</div>
              <div style={{ fontSize: 12, color: T.textFaint }}>
                {[parent?.name, p.savedAt || cat?.name, platformSearchLabel(p.platform)]
                  .filter(Boolean).join(" · ")}
              </div>
            </button>
            {isOwnLibraryPlay(p) && (
              <button aria-label="Clip actions" onClick={() => onActions(p)}
                style={{ background: "none", border: "none", cursor: "pointer",
                  padding: "12px 14px", color: T.textSec, fontSize: 18 }}>···</button>
            )}
          </div>
        );
      })}
    </div>
  );
}

function SearchScreen({ navigate, initialQuery = "" }: { navigate: (s: Screen) => void; initialQuery?: string }) {
  const { isDark } = useTheme();
  const T = th(isDark);
  const [query, setQuery] = useState(initialQuery);
  const [menu, setMenu] = useState<ClipMenuTarget | null>(null);
  const from: Screen = { id: "search", query };
  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", background: T.bg }}>
      <div style={{ padding: "calc(14px + var(--pb-safe-top, env(safe-area-inset-top))) 16px 12px",
        flexShrink: 0, borderBottom: `1px solid ${T.divider}` }}>
        <button onClick={() => navigate({ id: "playbook" })} aria-label="Back"
          style={{ background: "none", border: "none", cursor: "pointer",
            padding: "4px 0 12px", display: "flex", alignItems: "center",
            gap: 6, color: T.navBackText, fontSize: 13 }}>
          <svg width="6" height="10" viewBox="0 0 6 10" fill="none">
            <path d="M5 1L1 5l4 4" stroke="currentColor" strokeWidth="1.5"
              strokeLinecap="round" strokeLinejoin="round"/>
          </svg>
          Playbook
        </button>
        <div style={{ fontSize: 22, fontWeight: 400, color: T.text, fontFamily: STEEP.serif,
          letterSpacing: "-0.025em", marginBottom: 12 }}>Search</div>
        <SearchField value={query} onChange={setQuery} autoFocus />
      </div>
      <div style={{ flex: 1, overflowY: "auto", padding: "14px 16px 100px" }} className="hide-scrollbar">
        {!query.trim() ? (
          <div style={{ padding: "28px 8px", fontSize: 13, color: T.textFaint, textAlign: "center" }}>
            Search your saved clips by title, notes, category, or platform.
          </div>
        ) : (
          <SearchResults
            query={query}
            onOpen={p => navigate({ id: "clip", playId: p.id, from })}
            onActions={p => setMenu({ play: p, from })}
          />
        )}
      </div>
      {menu && <ClipActionsSheet target={menu} onClose={() => setMenu(null)} />}
    </div>
  );
}


// ─── Motion, haptics, sheets (researched: HIG sheets + Vaul iOS curve) ─────────
// See /workspace/category-picker-research/research.md for sources.
const IOS_EASE = "cubic-bezier(0.32, 0.72, 0, 1)";
const SHEET_MS = 500;

function useReducedMotion(): boolean {
  const q = "(prefers-reduced-motion: reduce)";
  const [reduced, setReduced] = useState<boolean>(() =>
    typeof window !== "undefined" && !!window.matchMedia && window.matchMedia(q).matches);
  useEffect(() => {
    if (!window.matchMedia) return;
    const m = window.matchMedia(q);
    const on = () => setReduced(m.matches);
    m.addEventListener?.("change", on);
    return () => m.removeEventListener?.("change", on);
  }, []);
  return reduced;
}


const wait = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

type SheetApi = { close: () => void; expand: () => void; detent: "medium" | "large" | "auto" | "compact" };

/**
 * iOS-style bottom sheet: medium/large detents, grabber (a real button for
 * VoiceOver), drag-to-dismiss past 25% or a 0.4 px/ms flick, 40% wash,
 * Escape to close. Rendered into the phone-level sheet host so it always sits
 * above the floating tab bar.
 */
function BottomSheet({ label, onClose, detent: initialDetent = "medium", dismissible = true,
  testId, header, clearBackdrop = false, surface, children }: {
  label: string;
  /** PLA-40: fixed sheet surface (the picker is always forest ink, like the video it sits on). */
  surface?: string;
  onClose: () => void;
  detent?: "medium" | "large" | "auto" | "compact";
  /** PLA-39: light scrim so the clip behind the sheet stays clearly visible. */
  clearBackdrop?: boolean;
  dismissible?: boolean;
  testId?: string;
  header?: (api: SheetApi) => React.ReactNode;
  children: (api: SheetApi) => React.ReactNode;
}) {
  const { isDark } = useTheme();
  const reduced = useReducedMotion();
  const [detent, setDetent] = useState(initialDetent);
  const [phase, setPhase] = useState<"enter" | "open" | "exit">("enter");
  const [dragY, setDragY] = useState(0);
  const [dragging, setDragging] = useState(false);
  const sheetRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ y0: number; lastY: number; lastT: number; v: number; id: number; active: boolean } | null>(null);
  const closedRef = useRef(false);

  useEffect(() => {
    let a = 0, b = 0;
    a = requestAnimationFrame(() => { b = requestAnimationFrame(() => setPhase("open")); });
    sheetRef.current?.focus({ preventScroll: true });
    return () => { cancelAnimationFrame(a); cancelAnimationFrame(b); };
  }, []);

  const close = () => {
    if (closedRef.current) return;
    closedRef.current = true;
    setPhase("exit");
    setDragY(0);
    window.setTimeout(onClose, reduced ? 0 : SHEET_MS - 160);
  };
  const expand = () => setDetent(d => (d === "medium" ? "large" : d));
  const api: SheetApi = { close, expand, detent };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && dismissible) close(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dismissible]);

  // Drag-to-dismiss (Vaul-style thresholds: 25% of height or 0.4 px/ms).
  // Window listeners instead of pointer capture, so taps on header buttons still click.
  const detentRef = useRef(detent);
  useEffect(() => { detentRef.current = detent; }, [detent]);
  function onPointerDown(e: React.PointerEvent) {
    if ((e.target as HTMLElement).closest("input,textarea,[data-nodrag]")) return;
    if (e.button !== undefined && e.button !== 0) return;
    const id = e.pointerId;
    drag.current = { y0: e.clientY, lastY: e.clientY, lastT: performance.now(), v: 0, id, active: false };
    const move = (ev: PointerEvent) => {
      const d = drag.current; if (!d || d.id !== ev.pointerId) return;
      if (!d.active) {
        if (Math.abs(ev.clientY - d.y0) < 6) return;
        d.active = true;
        setDragging(true);
      }
      const now = performance.now();
      const dt = Math.max(1, now - d.lastT);
      d.v = (ev.clientY - d.lastY) / dt;
      d.lastY = ev.clientY; d.lastT = now;
      const dy = ev.clientY - d.y0;
      // Rubber-band upward drags; follow the finger downward.
      setDragY(dy < 0 ? -Math.pow(-dy, 0.7) : dy);
    };
    const up = (ev: PointerEvent) => {
      const d = drag.current; if (!d || d.id !== ev.pointerId) return;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      drag.current = null;
      if (!d.active) return;
      // Swallow the click that follows a drag so the grabber doesn't toggle.
      const stop = (ce: Event) => { ce.stopPropagation(); ce.preventDefault(); };
      window.addEventListener("click", stop, { capture: true, once: true });
      window.setTimeout(() => window.removeEventListener("click", stop, { capture: true }), 50);
      setDragging(false);
      const dy = ev.clientY - d.y0;
      const h = sheetRef.current?.getBoundingClientRect().height ?? 600;
      const cur = detentRef.current;
      if (dismissible && (dy > h * 0.25 || d.v > 0.4)) {
        if (cur === "large" && initialDetent === "medium" && dy < h * 0.45 && d.v < 1.2) { setDetent("medium"); setDragY(0); }
        else close();
        return;
      }
      if (dy < -40 || d.v < -0.4) { if (cur === "medium") setDetent("large"); }
      setDragY(0);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  }

  const heightCss = detent === "large" ? "92%" : detent === "medium" ? "64%" : detent === "compact" ? "46%" : "auto";
  const shown = phase === "open";
  const dur = reduced ? 0 : SHEET_MS;
  const transform = shown ? `translate3d(0, ${Math.max(dragY, -24)}px, 0)` : "translate3d(0, 105%, 0)";
  const host = typeof document !== "undefined" ? document.getElementById("pb-sheet-host") : null;

  const node = (
    <div style={{ position: "absolute", inset: 0, pointerEvents: "auto", zIndex: 1 }} data-testid={testId ? `${testId}-layer` : undefined}>
      <div aria-hidden="true" onClick={dismissible ? close : undefined}
        style={{ position: "absolute", inset: 0, background: clearBackdrop ? "rgba(0,0,0,0.06)" : "rgba(0,0,0,0.40)",
          opacity: shown ? Math.max(0, 1 - Math.max(0, dragY) / 600) : 0,
          transition: dragging ? "none" : `opacity ${reduced ? 0 : 320}ms ease` }} />
      <div ref={sheetRef} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1}
        data-testid={testId} data-detent={detent} data-phase={phase}
        style={{ position: "absolute", left: 0, right: 0, bottom: 0,
          height: heightCss, maxHeight: "92%",
          background: surface ?? (isDark ? "#151518" : STEEP.white),
          borderRadius: "24px 24px 0 0",
          boxShadow: surface ? "0 -10px 40px rgba(0,0,0,0.35), inset 0 1px 0 rgba(243,248,241,0.08)" : "0 -8px 40px rgba(0,0,0,0.18)",
          overflow: "hidden",
          display: "flex", flexDirection: "column", fontFamily: STEEP.sans, outline: "none",
          transform, willChange: "transform",
          transition: dragging ? "none" : `transform ${dur}ms ${IOS_EASE}, height ${dur}ms ${IOS_EASE}`,
          paddingBottom: "var(--pb-safe-bottom, env(safe-area-inset-bottom))",
        }}>
        <div onPointerDown={onPointerDown}
          style={{ touchAction: "none", flexShrink: 0, cursor: dragging ? "grabbing" : "grab" }}>
          <div style={{ display: "flex", justifyContent: "center" }}>
            <button type="button" data-testid={testId ? `${testId}-grabber` : undefined}
              aria-label={detent === "large" ? "Shrink sheet" : "Expand sheet"}
              onClick={() => setDetent(d => d === "large" ? (initialDetent === "auto" ? "auto" : "medium") : "large")}
              style={{ width: 88, height: 44, margin: "0 0 -18px", border: "none", background: "none", padding: 0,
                display: "flex", alignItems: "center", justifyContent: "center", cursor: "inherit" }}>
              <span style={{ width: 36, height: 5, borderRadius: 3,
                background: surface || isDark ? "rgba(255,255,255,0.24)" : STEEP.dove }} />
            </button>
          </div>
          {header?.(api)}
        </div>
        <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
          {children(api)}
        </div>
      </div>
    </div>
  );
  return host ? createPortal(node, host) : node;
}

// ─── Category covers (Pinterest board collage / Photos album cover) ───────────
function CoverTile({ play, catId, radius = 0, glyph = true }: { play?: UserPlayItem; catId: string; radius?: number; glyph?: boolean }) {
  const col = catColor(catId);
  // Empty cover slot: this category's own play diagram, same on My Playbook and Staff.
  if (!play && glyph) {
    const parentId = CATEGORIES.find(c => c.id === catId)?.parentId ?? null;
    return (
      <div style={{ position: "relative", overflow: "hidden", borderRadius: radius, width: "100%", height: "100%" }}>
        <CategoryArt catId={catId} parentId={parentId} radius={radius} />
      </div>
    );
  }
  return (
    <div style={{ position: "relative", overflow: "hidden", borderRadius: radius, width: "100%", height: "100%",
      background: play ? "#111" : `linear-gradient(150deg, ${col}38 0%, ${col}14 100%)` }}>
      {play ? <PlaybookClipPreview play={play as FeedPlay} /> : glyph ? (
        <svg viewBox="0 0 40 40" width="46%" height="46%" aria-hidden="true"
          style={{ position: "absolute", left: "27%", top: "27%", opacity: 0.55 }}>
          <path d="M6 8l8 8M14 8l-8 8" stroke={col} strokeWidth="2.6" strokeLinecap="round" />
          <circle cx="29" cy="28" r="5.5" stroke={col} strokeWidth="2.6" fill="none" />
          <path d="M14 22c4 8 9 10 15 6" stroke={col} strokeWidth="2" strokeLinecap="round" fill="none" strokeDasharray="2 3" />
        </svg>
      ) : null}
    </div>
  );
}

function recentPlaysIn(catId: string, n: number): UserPlayItem[] {
  return playsInCat(catId).filter(p => !isInboxPlay(p))
    .sort((a, b) => b.addedAt.getTime() - a.addedAt.getTime()).slice(0, n);
}

/** One large tile + two stacked (Pinterest board cover). */
function CategoryCollage({ catId, plays, radius = 16 }: { catId: string; plays?: UserPlayItem[]; radius?: number }) {
  const ps = plays ?? recentPlaysIn(catId, 3);
  const parentId = CATEGORIES.find(c => c.id === catId)?.parentId ?? null;
  // MaxPreps-style covers (chosen by Will): an empty category gets its own play diagram;
  // a category with clips keeps the clip collage.
  if (!ps.length) {
    return (
      <div style={{ position: "relative", width: "100%", height: "100%", borderRadius: radius, overflow: "hidden" }}>
        <CategoryArt catId={catId} parentId={parentId} radius={radius} />
      </div>
    );
  }
  return (
    <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr", gridTemplateRows: "1fr 1fr", gap: 2,
      width: "100%", height: "100%", borderRadius: radius, overflow: "hidden" }}>
      <div style={{ gridRow: "1 / span 2" }}><CoverTile play={ps[0]} catId={catId} /></div>
      <div><CoverTile play={ps[1]} catId={catId} glyph={false} /></div>
      <div><CoverTile play={ps[2]} catId={catId} glyph={false} /></div>
    </div>
  );
}

function plural(n: number, one: string, many = one + "s") { return `${n} ${n === 1 ? one : many}`; }

function catMeta(catId: string): string {
  const n = playsInCat(catId).filter(p => !isInboxPlay(p)).length;
  const k = children(catId).length;
  return k ? `${plural(n, "play")} · ${plural(k, "subcategory", "subcategories")}` : plural(n, "play");
}

// ─── The picker ───────────────────────────────────────────────────────────────
type PickResult = { ok: boolean; error?: string; undo?: () => void };
type PickerRequest = {
  mode: "save" | "move" | "intake";
  plays: UserPlayItem[];
  currentCatId?: string;
  title?: string;
  subtitle?: string;
  onPick: (play: UserPlayItem, cat: Cat, destination?: SaveDestination) => Promise<PickResult>;
  /** Intake only: drop this clip from the queue (filed or skipped). */
  onAdvance?: (play: UserPlayItem) => void;
  onClosed?: () => void;
  /** PLA-42 (onboarding demo): compact sheet over the clip that keeps playing above it, no second preview video. */
  inline?: boolean;
  /** PLA-42: no "Saved to X" toast (the next screen confirms it). */
  silent?: boolean;
  /** PLA-42: fires the moment the save lands, as the sheet starts closing (move on without a jump back). */
  onPicked?: (cat: Cat) => void;
};
const PickerCtx = createContext<{ openPicker: (r: PickerRequest) => void }>({ openPicker: () => {} });
function usePicker() { return useContext(PickerCtx); }

function platformName(p: string) {
  return p === "twitter" ? "X" : p === "instagram" ? "Instagram" : p === "tiktok" ? "TikTok" : p === "facebook" ? "Facebook" : p;
}

function ChevronRight({ color }: { color: string }) {
  return (
    <svg width="7" height="12" viewBox="0 0 7 12" fill="none" aria-hidden="true">
      <path d="M1 1l5 5-5 5" stroke={color} strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Playing preview of the clip being filed, so the coach knows what they saved. */
function PickerClipPreview({ play }: { play: FeedPlay }) {
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => { setFailed(false); setAttempt(0); }, [play.id]);
  const rawStream = useTwitterAutoplay(play, true, false, attempt);
  const [relay, setRelay] = useState<string | null>(null);
  useEffect(() => { setRelay(null); }, [play.id, attempt]);
  const [igFailed, setIgFailed] = useState(false);
  const ig = useInstagramMedia(play, true);
  const igPending = ig === undefined;
  const igVideo = ig && ig.kind === "video" && !igFailed ? ig.video : null;
  const igImage = ig && ig.kind === "image" ? ig.poster : null;
  // PLA-48: Facebook plays as a direct <video> from Facebook's CDN.
  const [fbFailed, setFbFailed] = useState(false);
  const fb = useFacebookMedia(play, true);
  const fbPending = fb === undefined;
  const fbVideo = fb && fb.kind === "video" && !fbFailed ? fb.video : null;
  const streamSrc = relay || rawStream || igVideo || fbVideo;
  const embedUrl = !streamSrc && !igPending && !fbPending && !igImage ? officialEmbedUrl(play) : null;
  const videoRef = useRef<HTMLVideoElement>(null);
  const noVideo = streamSrc === "" && !embedUrl && !igImage;
  return (
    <div data-testid="picker-preview" style={{ margin: "0 20px 4px", flexShrink: 1, minHeight: 0 }}>
      {/* PLA-39: tall enough for a vertical reel; the clip is always shown whole
          (object-fit: contain), never cropped to the top of the post. */}
      <div data-testid="picker-preview-box" style={{ position: "relative", width: "100%", height: "min(44dvh, 400px)", borderRadius: 18,
        overflow: "hidden", background: "#000" }}>
        <PlaybookClipPreview play={ig && ig.poster ? { ...play, thumbnailUrl: ig.poster } : fb && fb.poster && !play.thumbnailUrl ? { ...play, thumbnailUrl: fb.poster } : play} contain />
        {igImage && (
          <img src={igImage} alt="" data-testid="picker-ig-photo" draggable={false}
            style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "contain", zIndex: 1 }} />
        )}
        {streamSrc && !failed && (
          <NativeClipVideo key={streamSrc + attempt} src={streamSrc} isActive={true} paused={false}
            videoRef={videoRef} onFailed={() => {
            if (!relay && rawStream && isTwimgDirect(rawStream)) { directBlocked = true; setRelay(proxiedVideoUrl(rawStream)); }
            else if (igVideo && streamSrc === igVideo) setIgFailed(true);
            else if (fbVideo && streamSrc === fbVideo) setFbFailed(true);
            else setFailed(true);
          }} />
        )}
        {!streamSrc && embedUrl && (
          <OfficialEmbedPlayer embedUrl={embedUrl} isActive={true} onUnavailable={() => setFailed(true)} />
        )}
        {(failed || noVideo) && !(ig && ig.poster) && (
          <div style={{ position: "absolute", inset: 0, zIndex: 3, display: "flex", flexDirection: "column",
            alignItems: "center", justifyContent: "center", gap: 8, background: "rgba(0,0,0,0.45)" }}>
            {failed && streamSrc && (
              <button type="button" onClick={() => { forgetTwitterStream(play.sourceUrl); setFailed(false); setAttempt(a => a + 1); }}
                style={{ minHeight: 44, padding: "0 18px", borderRadius: 999, border: "none", background: STEEP.field,
                  color: "#fff", fontSize: 15, fontWeight: 600, cursor: "pointer", fontFamily: STEEP.sans }}>Try again</button>
            )}
            <button type="button" onClick={() => openExternal(play.sourceUrl)}
              style={{ minHeight: 44, padding: "0 18px", borderRadius: 999, border: "1px solid rgba(255,255,255,0.3)",
                background: "rgba(255,255,255,0.12)", color: "#fff", fontSize: 15, fontWeight: 600, cursor: "pointer",
                fontFamily: STEEP.sans }}>{platformOpenLabel(play.platform)}</button>
          </div>
        )}
      </div>
    </div>
  );
}

function FilePlaySheet({ req, onClose }: { req: PickerRequest; onClose: () => void }) {
  const { isDark } = useTheme();
  const T = th(isDark);
  const toast = useToast();
  const { activeStaff } = useStaff();
  const [destination, setDestination] = useState<SaveDestination>(() => (activeStaff ? getSavedDestination() : "personal"));
  const showDestBar = req.mode === "save" && !!activeStaff && !req.inline;
  const reduced = useReducedMotion();
  const [level, setLevel] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (listRef.current) listRef.current.scrollTop = 0; }, [level]);
  const [dir, setDir] = useState<"push" | "pop">("push");
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [flashId, setFlashId] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [filed, setFiled] = useState(0);
  const [, bump] = useState(0);
  const play = req.plays[0];
  const total = filed + req.plays.length;
  const index = filed + 1;
  const apiRef = useRef<SheetApi | null>(null);

  useEffect(() => {
    const on = () => bump(n => n + 1);
    window.addEventListener("pb-cats-changed", on);
    return () => window.removeEventListener("pb-cats-changed", on);
  }, []);

  if (!play) return null;
  const verb = req.mode === "move" ? "Moved to" : "Saved to";
  const title = req.title ?? (req.mode === "move" ? "Move to…" : req.mode === "intake" ? "File this play" : "Save to Playbook");
  // PLA-39: auto labels like "Gap Schemes clip" are not shown in the save sheet header either.
  const clipTitle = req.subtitle ?? (play.title && !isGenericClipTitle(play.title) ? play.title : `Shared from ${platformName(play.platform)}`);

  const recent = loadRecentCats().map(id => CATEGORIES.find(c => c.id === id)).filter((c): c is Cat => !!c)
    .filter(c => c.id !== req.currentCatId).slice(0, 3);
  const suggested = recent.length ? [] : CATEGORIES
    .map(c => ({ c, n: playsInCat(c.id).filter(p => !isInboxPlay(p)).length }))
    .filter(x => x.n > 0 && children(x.c.id).length === 0 && x.c.id !== req.currentCatId)
    .sort((a, b) => b.n - a.n).slice(0, 3).map(x => x.c);
  const quick = recent.length ? recent : suggested;
  const showSearch = false;
  const q = query.trim().toLowerCase();
  const hits = q ? CATEGORIES.filter(c => c.name.toLowerCase().includes(q) ||
    (parentName(c.id) ?? "").toLowerCase().includes(q)) : [];
  const exact = q ? CATEGORIES.some(c => c.name.toLowerCase() === q) : true;
  const levelCat = level ? CATEGORIES.find(c => c.id === level) : null;

  async function pick(cat: Cat) {
    if (busyId) return;
    if (cat.id === req.currentCatId) return;
    setBusyId(cat.id); setErr(null);
    let res: PickResult;
    const effDest: SaveDestination = showDestBar ? destination : "personal";
    try { res = await req.onPick(play, cat, effDest); }
    catch { res = { ok: false, error: "Couldn't save — try again." }; }
    if (!res.ok) { setBusyId(null); if (res.error) setErr(res.error); return; }
    pushRecentCat(cat.id);
    haptic("success");
    setFlashId(cat.id);
    const toastMsg = effDest === "staff"
      ? `Saved to Staff · ${cat.name}`
      : effDest === "both"
      ? `Saved to My Playbook & Staff`
      : `${verb} ${cat.name}`;
    if (!req.silent) toast(toastMsg, res.undo ? { action: { label: "Undo", onPress: res.undo }, duration: 5000 } : { duration: 2600 });
    await wait(reduced ? 0 : 280);
    setBusyId(null); setFlashId(null); setCreating(false); setNewName(""); setQuery("");
    if (req.mode === "intake" && req.plays.length > 1) {
      setFiled(f => f + 1); setDir("push"); setLevel(null);
      req.onAdvance?.(play);
    } else {
      req.onPicked?.(cat);
      apiRef.current?.close();
    }
  }

  function drill(id: string | null) {
    haptic("selection");
    setDir(id ? "push" : "pop");
    setLevel(id); setCreating(false); setNewName(""); setErr(null);
  }

  function createAndPick(name: string) {
    const clean = name.trim();
    if (!clean) return;
    const n0 = CATEGORIES.length;
    const cat = createCategory(clean, q ? null : level);
    if (CATEGORIES.length > n0) trackCategoryCreated(!!cat.parentId);
    void pick(cat);
  }

  // PLA-40: dark, visual tile picker (Instagram "Save to" tiles / TikTok collections / Pinterest boards),
  // forest ink like the PLA-38 review sheet so it blends with the dark video above it.
  const P = PICK;

  function tileState(cat: Cat) {
    return { isCurrent: cat.id === req.currentCatId, busy: busyId === cat.id, flash: flashId === cat.id };
  }

  function tileEnd(cat: Cat, drillable: boolean) {
    const { busy, flash } = tileState(cat);
    if (flash) return (
      <svg width="22" height="22" viewBox="0 0 20 20" aria-hidden="true" data-testid="picker-check">
        <circle cx="10" cy="10" r="10" fill={STEEP.field} />
        <path d="M5.5 10.2l3 3 6-6.4" stroke="#fff" strokeWidth="2" fill="none" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
    if (busy) return <span className="pb-spinner pb-spinner-light" aria-hidden="true" />;
    if (drillable) return <ChevronRight color={P.faint} />;
    return null;
  }

  function onTilePress(cat: Cat, drillable: boolean) {
    if (drillable) drill(cat.id); else void pick(cat);
  }

  /** Grid tile (2 columns). */
  function renderRow(cat: Cat, crumb?: string | null, allLabel?: string, key?: string) {
    const kids = children(cat.id);
    const drillable = !allLabel && kids.length > 0 && !q;
    const { isCurrent, flash } = tileState(cat);
    const name = allLabel ?? cat.name;
    const n = playsInCat(cat.id).filter(p => !isInboxPlay(p)).length;
    const meta = isCurrent ? "Current" : allLabel ? "Save here" : drillable ? plural(kids.length, "type") : crumb ? crumb : plural(n, "play");
    const wide = !!allLabel;
    return (
      <button key={key ?? cat.id} type="button" data-testid="picker-row" data-cat={cat.id} className="pb-tile"
        aria-label={drillable ? cat.name + ", " + plural(kids.length, "subcategory", "subcategories") + ". Open" :
          isCurrent ? name + ", current category" : (req.mode === "move" ? "Move to" : "Save to") + " " + name}
        aria-disabled={isCurrent || undefined}
        onClick={() => onTilePress(cat, drillable)}
        style={{ gridColumn: wide ? "1 / -1" : undefined, minHeight: 60, minWidth: 0, display: "flex", alignItems: "center", gap: 10,
          padding: "8px 10px", borderRadius: 16, textAlign: "left", cursor: "pointer", fontFamily: STEEP.sans,
          color: P.text, opacity: isCurrent ? 0.45 : 1,
          background: flash ? "rgba(26,115,56,0.38)" : wide ? "rgba(26,115,56,0.16)" : P.card,
          border: "1px solid " + (flash ? "rgba(51,214,125,0.65)" : wide ? "rgba(51,214,125,0.28)" : P.border) }}>
        <CatGlyph catId={cat.id} size={32} />
        <span style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}>
          <span style={{ fontSize: 15, fontWeight: 650, letterSpacing: "-0.015em", lineHeight: "18px",
            display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden", overflowWrap: "anywhere" }}>{name}</span>
          <span style={{ fontSize: 12, color: P.faint, lineHeight: "15px", whiteSpace: "nowrap", overflow: "hidden",
            textOverflow: "ellipsis", display: "flex", alignItems: "center", gap: 4 }}>{meta}{drillable && !flashId && busyId !== cat.id &&
              <svg width="6" height="10" viewBox="0 0 6 10" aria-hidden="true" style={{ flexShrink: 0 }}><path d="M1 1l4 4-4 4" stroke={P.faint} strokeWidth="1.6" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg>}</span>
        </span>
        {(flash || busyId === cat.id) && <span style={{ width: 22, display: "flex", justifyContent: "flex-end", flexShrink: 0 }}>{tileEnd(cat, false)}</span>}
      </button>
    );
  }

  /** Recent pill (one tap files the play). */
  function renderRecent(cat: Cat) {
    const { flash } = tileState(cat);
    return (
      <button key={"q" + cat.id} type="button" data-testid="picker-row" data-cat={cat.id} data-recent="1" className="pb-tile"
        aria-label={(req.mode === "move" ? "Move to" : "Save to") + " " + cat.name}
        onClick={() => void pick(cat)}
        style={{ flexShrink: 0, height: 44, minWidth: 44, display: "flex", alignItems: "center", gap: 8, padding: "0 14px 0 6px",
          borderRadius: 22, cursor: "pointer", fontFamily: STEEP.sans, color: P.text, scrollSnapAlign: "start",
          background: flash ? "rgba(26,115,56,0.38)" : P.cardHi,
          border: "1px solid " + (flash ? "rgba(51,214,125,0.65)" : P.border) }}>
        {flash ? <span style={{ width: 32, height: 32, display: "flex", alignItems: "center", justifyContent: "center" }}>{tileEnd(cat, false)}</span>
          : <CatGlyph catId={cat.id} size={32} round />}
        <span style={{ fontSize: 14, fontWeight: 650, whiteSpace: "nowrap", maxWidth: 150, overflow: "hidden", textOverflow: "ellipsis" }}>{cat.name}</span>
      </button>
    );
  }

  function sectionLabel(c: React.ReactNode, right?: React.ReactNode) {
    return <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", fontSize: 12, fontWeight: 700,
      color: P.faint, letterSpacing: "0.08em", textTransform: "uppercase", padding: "10px 20px 8px" }}>
      <span>{c}</span>{right && <span style={{ textTransform: "none", letterSpacing: 0, fontWeight: 500 }}>{right}</span>}</div>;
  }

  function renderCreate(parent: string | null) {
    const label = parent ? "New subcategory" : "New category";
    if (!creating) {
      return (
        <button type="button" data-testid="picker-create" className="pb-tile"
          onClick={() => { haptic("light"); setCreating(true); setNewName(""); }}
          aria-label={parent ? "New subcategory in " + (CATEGORIES.find(c => c.id === parent)?.name ?? "") : "New category"}
          style={{ minHeight: 60, minWidth: 0, display: "flex", alignItems: "center", gap: 10, padding: "8px 10px", borderRadius: 16,
            background: "transparent", border: "1.5px dashed rgba(243,248,241,0.22)", color: P.text, cursor: "pointer",
            fontFamily: STEEP.sans, textAlign: "left" }}>
          <span style={{ width: 32, height: 32, borderRadius: 10, flexShrink: 0, background: "rgba(184,68,0,0.22)",
            display: "flex", alignItems: "center", justifyContent: "center" }}>
            <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2v12M2 8h12" stroke="#FF9A52" strokeWidth="2.2" strokeLinecap="round" /></svg>
          </span>
          <span style={{ fontSize: 15, fontWeight: 650, color: P.text, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{parent ? "New" : "New category"}</span>
        </button>
      );
    }
    return (
      <form onSubmit={e => { e.preventDefault(); createAndPick(newName); }}
        style={{ gridColumn: "1 / -1", display: "flex", alignItems: "center", gap: 8, padding: 6, borderRadius: 16,
          background: P.card, border: "1px solid " + P.border }}>
        <input autoFocus value={newName} onChange={e => setNewName(e.target.value.slice(0, 40))} className="pb-dark-input"
          aria-label={label + " name"} placeholder={parent ? "e.g. Mesh" : "e.g. Red Zone"}
          enterKeyHint="done"
          style={{ flex: 1, minWidth: 0, height: 44, borderRadius: 12, padding: "0 12px",
            border: "none", background: "rgba(243,248,241,0.07)",
            color: P.text, fontSize: 16, fontFamily: STEEP.sans, outline: "none" }} />
        <button type="submit" disabled={!newName.trim()} data-testid="picker-create-submit"
          style={{ height: 44, minWidth: 76, borderRadius: 12, border: "none", padding: "0 14px",
            background: newName.trim() ? STEEP.field : "rgba(243,248,241,0.08)",
            color: newName.trim() ? "#fff" : P.faint, fontWeight: 700, fontSize: 15, cursor: "pointer",
            fontFamily: STEEP.sans }}>Create</button>
        <button type="button" onClick={() => setCreating(false)} aria-label="Cancel new category"
          style={{ height: 44, width: 44, border: "none", background: "none", color: P.sec, fontSize: 15, cursor: "pointer" }}>✕</button>
      </form>
    );
  }

  const grid = (nodes: React.ReactNode) => (
    <div data-testid="picker-grid" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, padding: "0 16px" }}>{nodes}</div>
  );

  const listAnim = reduced ? undefined : (dir === "push" ? "pbSheetPush" : "pbSheetPop") + " " + (SHEET_MS - 120) + "ms " + IOS_EASE;

  return (
    <BottomSheet label={title} onClose={() => { req.onClosed?.(); onClose(); }} testId="picker"
      dismissible={req.mode !== "intake"}
      detent={req.mode === "intake" && !req.inline ? "large" : "compact"}
      clearBackdrop={req.mode !== "intake" || !!req.inline}
      surface={P.sheet}
      header={(api) => { apiRef.current = api; return (
        <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "4px 12px 10px 18px" }}>
          {req.mode !== "intake" && <div key={play.id} style={{ width: 38, height: 50, borderRadius: 9, overflow: "hidden", position: "relative",
            flexShrink: 0, background: "#000", boxShadow: "0 0 0 1px rgba(243,248,241,0.14)", animation: reduced ? undefined : "pbFadeIn 260ms ease" }}
            data-testid="picker-thumb">
            <PlaybookClipPreview play={play as FeedPlay} />
          </div>}
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <div style={{ fontFamily: STEEP.serif, fontSize: 21, color: P.text, letterSpacing: "-0.02em",
                whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{title}</div>
              {total > 1 && (
                <span data-testid="picker-queue" style={{ fontSize: 12, fontWeight: 700, color: P.text,
                  background: "rgba(243,248,241,0.10)", borderRadius: 999, padding: "3px 8px",
                  whiteSpace: "nowrap" }}>{index} of {total}</span>
              )}
            </div>
            <div data-testid="picker-clip-title" style={{ fontSize: 13, color: P.faint, marginTop: 2,
              whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{clipTitle}</div>
          </div>
          {req.mode !== "intake" && <button type="button" aria-label="Close" data-testid="picker-close"
            onClick={() => { haptic("light"); api.close(); }}
            style={{ width: 44, height: 44, borderRadius: 22, border: "none", flexShrink: 0, cursor: "pointer",
              background: "none", display: "flex", alignItems: "center", justifyContent: "center" }}>
            <span style={{ width: 30, height: 30, borderRadius: 15, background: "rgba(243,248,241,0.10)",
              display: "flex", alignItems: "center", justifyContent: "center" }}>
              <svg width="11" height="11" viewBox="0 0 11 11" aria-hidden="true"><path d="M1 1l9 9M10 1l-9 9" stroke={P.sec} strokeWidth="1.8" strokeLinecap="round" /></svg>
            </span>
          </button>}
        </div>
      ); }}>
      {() => (
        <>
          {req.mode === "intake" && !req.inline && <PickerClipPreview key={play.id} play={play as FeedPlay} />}
          {showDestBar && activeStaff && (
            <SaveDestinationBar
              value={destination}
              staffName={activeStaff.name}
              onChange={d => { setDestination(d); setSavedDestination(d); }}
            />
          )}
          {level && !q && (
            <div style={{ padding: "2px 12px 6px", display: "flex", alignItems: "center", flexShrink: 0 }}>
              <button type="button" onClick={() => drill(null)} aria-label="Back to all categories" data-testid="picker-back" className="pb-tile"
                style={{ height: 44, minWidth: 44, border: "none", background: "rgba(243,248,241,0.08)", borderRadius: 22, cursor: "pointer",
                  display: "flex", alignItems: "center", gap: 8, color: P.text, fontSize: 15, fontWeight: 650,
                  padding: "0 14px 0 12px", fontFamily: STEEP.sans }}>
                <svg width="8" height="14" viewBox="0 0 8 14" aria-hidden="true"><path d="M7 1L1 7l6 6" stroke="currentColor" strokeWidth="2" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg>
                <span style={{ maxWidth: 180, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{levelCat?.name}</span>
              </button>
              <span style={{ marginLeft: "auto", paddingRight: 8, fontSize: 12, color: P.faint }}>Pick a type</span>
            </div>
          )}
          {err && <div role="alert" style={{ color: "#FF8A7A", fontSize: 13, padding: "4px 20px 6px" }}>{err}</div>}
          <div ref={listRef} className="hide-scrollbar" data-testid="picker-list" style={{ flex: 1, overflowY: "auto", overflowX: "hidden",
            paddingBottom: "calc(28px + var(--pb-safe-bottom, env(safe-area-inset-bottom)))",
            WebkitOverflowScrolling: "touch", overscrollBehavior: "contain" }}>
            <div key={q ? "search" : level ?? "root"} style={{ animation: q ? undefined : listAnim }}>
              {q ? (
                grid(<>
                  {hits.map(c => renderRow(c, parentName(c.id)))}
                  {!exact && (
                    <button type="button" data-testid="picker-create-from-search" onClick={() => createAndPick(query)} className="pb-tile"
                      style={{ gridColumn: "1 / -1", minHeight: 52, borderRadius: 16, border: "1.5px dashed rgba(243,248,241,0.22)",
                        background: "transparent", color: P.text, fontSize: 15, fontWeight: 650, cursor: "pointer", fontFamily: STEEP.sans }}
                      aria-label={"Create category " + query.trim() + " and save"}>Create “{query.trim()}”</button>
                  )}
                </>)
              ) : level && levelCat ? (
                grid(<>
                  {renderRow(levelCat, null, "All " + levelCat.name, "all")}
                  {children(level).map(c => renderRow(c))}
                  {renderCreate(level)}
                </>)
              ) : (
                <>
                  {quick.length > 0 && sectionLabel(recent.length ? "Recent" : "Suggested", "1 tap to save")}
                  {quick.length > 0 && (
                    <div className="hide-scrollbar" data-testid="picker-recents" style={{ display: "flex", gap: 8, overflowX: "auto",
                      overscrollBehaviorX: "contain", scrollSnapType: "x proximity", padding: "0 16px 4px", scrollPaddingLeft: 16 }}>
                      {quick.map(c => renderRecent(c))}
                    </div>
                  )}
                  {sectionLabel("All categories")}
                  {grid(<>
                    {topLevelCats().map(c => renderRow(c))}
                    {renderCreate(null)}
                  </>)}
                </>
              )}
            </div>
          </div>
        </>
      )}
    </BottomSheet>
  );
}

/** PLA-40 picker palette: forest ink sheet (PLA-38), elevated slate cards, chalk type. */
const PICK = {
  sheet: "#0B2414",
  card: "#133420",
  cardHi: "#1A4029",
  border: "rgba(243,248,241,0.08)",
  text: "#F3F8F1",
  sec: "rgba(243,248,241,0.66)",
  faint: "rgba(243,248,241,0.50)",
};

/** Brighter family colors for the dark picker (same hues as PLAY_COLORS). */
const PICK_FAMILY: Record<string, { col: string; glyph: string }> = {
  "1":  { col: "#5B9BFF", glyph: "pass" },
  "7":  { col: "#F0883E", glyph: "run" },
  "15": { col: "#3FC1A8", glyph: "rpo" },
  "20": { col: "#B784F0", glyph: "trick" },
  "21": { col: "#F0605A", glyph: "defense" },
  "26": { col: "#E3C25A", glyph: "special" },
};
function rootCatId(id: string): string {
  let c = CATEGORIES.find(x => x.id === id);
  let guard = 0;
  while (c && c.parentId && guard++ < 8) c = CATEGORIES.find(x => x.id === c!.parentId);
  return c?.id ?? id;
}

/** Tinted family icon (Instagram collection tile / Pinterest board cover, without the photo). */
function CatGlyph({ catId, size = 36, round = false }: { catId: string; size?: number; round?: boolean }) {
  const fam = PICK_FAMILY[rootCatId(catId)] ?? { col: "#9FC2AA", glyph: "custom" };
  const c = fam.col;
  const s = Math.round(size * 0.5);
  const sw = 2;
  const paths: Record<string, React.ReactNode> = {
    pass: <><path d="M4 18c3-7 7-11 14-13" stroke={c} strokeWidth={sw} fill="none" strokeLinecap="round" /><path d="M13 4.5l5 .5-1.5 4.6" stroke={c} strokeWidth={sw} fill="none" strokeLinecap="round" strokeLinejoin="round" /></>,
    run: <><path d="M4 12h14" stroke={c} strokeWidth={sw} strokeLinecap="round" /><path d="M14 7l5 5-5 5" stroke={c} strokeWidth={sw} fill="none" strokeLinecap="round" strokeLinejoin="round" /></>,
    rpo: <><path d="M4 16h7l7-9M11 16h7" stroke={c} strokeWidth={sw} fill="none" strokeLinecap="round" strokeLinejoin="round" /><circle cx="4" cy="16" r="1.8" fill={c} /></>,
    trick: <path d="M11 3l2.2 5.3L19 9l-4.4 3.8L16 19l-5-3.1L6 19l1.4-6.2L3 9l5.8-.7z" stroke={c} strokeWidth={1.8} fill="none" strokeLinejoin="round" />,
    defense: <path d="M11 3l7 3v5c0 4.2-3 7-7 8-4-1-7-3.8-7-8V6z" stroke={c} strokeWidth={sw} fill="none" strokeLinejoin="round" />,
    special: <><path d="M6 3v7h10V3M11 10v9" stroke={c} strokeWidth={sw} fill="none" strokeLinecap="round" strokeLinejoin="round" /></>,
    custom: <><path d="M3 7a2 2 0 012-2h4l2 2h6a2 2 0 012 2v7a2 2 0 01-2 2H5a2 2 0 01-2-2z" stroke={c} strokeWidth={1.8} fill="none" strokeLinejoin="round" /></>,
  };
  return (
    <span aria-hidden="true" style={{ width: size, height: size, borderRadius: round ? size / 2 : Math.round(size * 0.3), flexShrink: 0,
      background: c + "2E", boxShadow: "inset 0 0 0 1px " + c + "40", display: "flex", alignItems: "center", justifyContent: "center" }}>
      <svg width={s} height={s} viewBox="0 0 22 22">{paths[fam.glyph]}</svg>
    </span>
  );
}

/** Small sheet with one text field — "New category" / "New subcategory". */
function NewCategorySheet({ parentId, onClose, onCreated }: { parentId: string | null; onClose: () => void; onCreated?: (c: Cat) => void }) {
  const { isDark } = useTheme();
  const T = th(isDark);
  const [name, setName] = useState("");
  const parent = parentId ? CATEGORIES.find(c => c.id === parentId) : null;
  const label = parent ? `New subcategory in ${parent.name}` : "New category";
  return (
    <BottomSheet label={label} onClose={onClose} detent="auto" testId="newcat">
      {(api) => (
        <form onSubmit={e => { e.preventDefault(); if (!name.trim()) return; const n0 = CATEGORIES.length; const c = createCategory(name, parentId); if (CATEGORIES.length > n0) trackCategoryCreated(!!c.parentId); haptic("success"); onCreated?.(c); api.close(); }}
          style={{ padding: "4px 20px 24px" }}>
          <div style={{ fontFamily: STEEP.serif, fontSize: 22, color: T.text, letterSpacing: "-0.02em", marginBottom: 14 }}>{label}</div>
          <input autoFocus value={name} onChange={e => setName(e.target.value.slice(0, 40))}
            aria-label="Name" placeholder={parent ? "e.g. Mesh" : "e.g. Red Zone"} data-testid="newcat-input"
            style={{ width: "100%", boxSizing: "border-box", height: 48, borderRadius: 12, padding: "0 14px",
              border: `1px solid ${T.divider}`, background: isDark ? "rgba(255,255,255,0.06)" : STEEP.fog,
              color: T.text, fontSize: 16, fontFamily: STEEP.sans, outline: "none", marginBottom: 12 }} />
          <button type="submit" disabled={!name.trim()} data-testid="newcat-submit"
            style={{ width: "100%", height: 50, borderRadius: 14, border: "none",
              background: name.trim() ? STEEP.ink : (isDark ? "rgba(255,255,255,0.08)" : STEEP.fog),
              color: name.trim() ? "#fff" : T.textFaint, fontWeight: 600, fontSize: 16, cursor: "pointer", fontFamily: STEEP.sans }}>
            Create
          </button>
        </form>
      )}
    </BottomSheet>
  );
}

/** iOS-style push/pop between Playbook screens; no motion when reduced. */
/**
 * Things a native iOS app does that a web page doesn't:
 *  - tells the shell which status-bar style the current screen needs
 *  - paints html/body in the page colour (no flash behind sheets / on bounce)
 *  - an offline pill instead of silent failures
 *  - left-edge swipe-back on pushed screens (UINavigationController behaviour)
 *  - dragging anywhere dismisses the keyboard (keyboardDismissMode = .onDrag)
 */
function useNativeFeel({ lightStatusBar, isDark }: { lightStatusBar: boolean; isDark: boolean }) {
  const [offline, setOffline] = useState(() => typeof navigator !== "undefined" && navigator.onLine === false);
  useEffect(() => {
    if (NativeBridge.available) NativeBridge.post({ type: "statusBar", style: lightStatusBar ? "light" : "dark" });
  }, [lightStatusBar]);
  useEffect(() => {
    const phone = NativeBridge.available || window.matchMedia?.("(max-width: 500px)").matches;
    if (!phone) return;
    const c = isDark ? "#0d0d0f" : STEEP.fog;
    document.documentElement.style.backgroundColor = c;
    document.body.style.backgroundColor = c;
    if (NativeBridge.available) NativeBridge.post({ type: "theme", background: c, dark: isDark });
  }, [isDark]);
  useEffect(() => {
    const on = () => setOffline(false);
    const off = () => { setOffline(true); haptic("warning"); };
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => { window.removeEventListener("online", on); window.removeEventListener("offline", off); };
  }, []);
  useEffect(() => {
    const EDGE = 24;
    let tracking = false, decided = false, sx = 0, sy = 0, dx = 0;
    let el: HTMLElement | null = null;
    const backButton = (): HTMLElement | null => {
      if (document.querySelector('[role="dialog"]')) return null;
      const screens = document.querySelectorAll<HTMLElement>('[data-testid="screen"]');
      const screen = screens[screens.length - 1];
      if (!screen) return null;
      return screen.querySelector<HTMLElement>('button[aria-label="Back"], [data-testid="nav-back"], [data-pb-back]');
    };
    const reset = (target: HTMLElement | null, animate: boolean) => {
      if (!target) return;
      target.style.transition = animate ? "transform .25s cubic-bezier(.32,.72,0,1), box-shadow .25s" : "";
      target.style.transform = "";
      target.style.boxShadow = "";
      if (animate) window.setTimeout(() => { target.style.transition = ""; }, 260);
    };
    const start = (e: TouchEvent) => {
      tracking = false; decided = false; dx = 0;
      if (e.touches.length !== 1) return;
      const t = e.touches[0];
      if (t.clientX > EDGE || !backButton()) return;
      tracking = true; sx = t.clientX; sy = t.clientY;
      const screens = document.querySelectorAll<HTMLElement>('[data-testid="screen"]');
      el = screens[screens.length - 1] ?? null;
    };
    const move = (e: TouchEvent) => {
      if (!tracking) return;
      const t = e.touches[0];
      dx = t.clientX - sx;
      const dy = t.clientY - sy;
      if (!decided) {
        if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
        decided = true;
        if (Math.abs(dy) > Math.abs(dx) || dx < 0) { tracking = false; return; }
      }
      if (e.cancelable) e.preventDefault();
      if (el) {
        el.style.transition = "none";
        el.style.transform = `translate3d(${Math.max(0, dx)}px,0,0)`;
        el.style.boxShadow = "-10px 0 28px rgba(11,36,20,0.14)";
      }
    };
    const end = () => {
      if (!tracking) return;
      tracking = false;
      const target = el; el = null;
      const w = window.innerWidth || 390;
      if (decided && dx > Math.min(120, w * 0.33)) {
        const btn = backButton();
        if (target) {
          target.style.transition = "transform .2s cubic-bezier(.32,.72,0,1)";
          target.style.transform = `translate3d(${w}px,0,0)`;
        }
        window.setTimeout(() => { if (btn) btn.click(); else reset(target, true); }, 190);
      } else reset(target, true);
    };
    // Drag to dismiss the keyboard, like UIScrollView.keyboardDismissMode = .onDrag.
    let ky = 0;
    const kStart = (e: TouchEvent) => { ky = e.touches[0]?.clientY ?? 0; };
    const kMove = (e: TouchEvent) => {
      const a = document.activeElement as HTMLElement | null;
      if (!a || !/^(INPUT|TEXTAREA)$/.test(a.tagName)) return;
      if (e.target instanceof Node && a.contains(e.target)) return;
      if (Math.abs((e.touches[0]?.clientY ?? 0) - ky) > 24) a.blur();
    };
    document.addEventListener("touchstart", start, { passive: true });
    document.addEventListener("touchmove", move, { passive: false });
    document.addEventListener("touchend", end, { passive: true });
    document.addEventListener("touchcancel", end, { passive: true });
    document.addEventListener("touchstart", kStart, { passive: true });
    document.addEventListener("touchmove", kMove, { passive: true });
    return () => {
      document.removeEventListener("touchstart", start);
      document.removeEventListener("touchmove", move);
      document.removeEventListener("touchend", end);
      document.removeEventListener("touchcancel", end);
      document.removeEventListener("touchstart", kStart);
      document.removeEventListener("touchmove", kMove);
    };
  }, []);
  return offline;
}

function ScreenStack({ screenKey, depth, children: content }: { screenKey: string; depth: number; children: React.ReactNode }) {
  const reduced = useReducedMotion();
  // Derived from the previous screen during render (React's "store info from previous renders" pattern),
  // so a re-render mid-slide keeps the same animation.
  const [st, setSt] = useState<{ key: string; depth: number; anim?: string }>({ key: screenKey, depth });
  if (st.key !== screenKey) {
    const anim = reduced || (depth === 0 && st.depth === 0) ? undefined
      : `${depth >= st.depth ? "pbPush" : "pbPop"} ${SHEET_MS - 80}ms ${IOS_EASE}`;
    setSt({ key: screenKey, depth, anim });
  }
  const anim = st.key === screenKey ? st.anim : undefined;
  return (
    <div key={screenKey} data-testid="screen" data-screen={screenKey}
      style={{ position: "absolute", inset: 0, animation: anim, willChange: anim ? "transform" : undefined }}>
      {content}
    </div>
  );
}

// ─── PLAYBOOK SCREEN (Instagram collections / Pinterest boards / Photos albums) ─
function PressCard({ onClick, ariaLabel, testId, children: c, style }: {
  onClick: () => void; ariaLabel: string; testId?: string; children: React.ReactNode; style?: React.CSSProperties }) {
  const reduced = useReducedMotion();
  const [down, setDown] = useState(false);
  return (
    <button type="button" onClick={onClick} aria-label={ariaLabel} data-testid={testId}
      onPointerDown={() => setDown(true)} onPointerUp={() => setDown(false)} onPointerLeave={() => setDown(false)}
      style={{ background: "none", border: "none", padding: 0, textAlign: "left", cursor: "pointer",
        fontFamily: STEEP.sans, transform: down && !reduced ? "scale(0.97)" : "none",
        transition: reduced ? "none" : `transform 240ms ${IOS_EASE}`, minWidth: 0, ...style }}>
      {c}
    </button>
  );
}

function openImportSheet() { window.dispatchEvent(new CustomEvent("pb-open-import")); }

function EmptyState({ title, body, action }: { title: string; body: string; action?: { label: string; onPress: () => void } }) {
  const { isDark } = useTheme();
  const T = th(isDark);
  return (
    <div data-testid="empty-state" style={{ padding: "40px 32px 24px", textAlign: "center", display: "flex", flexDirection: "column", alignItems: "center" }}>
      <svg width="72" height="56" viewBox="0 0 72 56" aria-hidden="true" style={{ marginBottom: 14, opacity: 0.7 }}>
        <path d="M10 12l10 10M20 12L10 22" stroke={T.textFaint} strokeWidth="2.6" strokeLinecap="round" />
        <circle cx="56" cy="40" r="7" stroke={T.textFaint} strokeWidth="2.6" fill="none" />
        <path d="M22 30c8 14 18 18 28 12" stroke={T.textFaint} strokeWidth="2" strokeLinecap="round" fill="none" strokeDasharray="3 4" />
      </svg>
      <div style={{ fontFamily: STEEP.serif, fontSize: 20, color: T.text, letterSpacing: "-0.02em", marginBottom: 6 }}>{title}</div>
      <div style={{ fontSize: 14, color: T.textSec, lineHeight: 1.45, maxWidth: 280 }}>{body}</div>
      {action && (
        <button type="button" onClick={action.onPress}
          style={{ marginTop: 18, height: 44, padding: "0 20px", borderRadius: 999, border: "none",
            background: STEEP.ink, color: "#fff", fontWeight: 600, fontSize: 15, cursor: "pointer", fontFamily: STEEP.sans }}>
          {action.label}
        </button>
      )}
    </div>
  );
}

function greetingFor(d: Date): string {
  const h = d.getHours();
  return h < 5 ? "Late night" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}

let playbookSpaceMemory: "personal" | "staff" = "personal";

function PlaybookScreen({ navigate, initialSpace, onSpaceConsumed }: { navigate:(s:Screen)=>void; initialSpace?: "personal" | "staff"; onSpaceConsumed?: () => void }) {
  const { isDark } = useTheme();
  const { likedIds } = useLikes();
  const { plays, feed } = usePlays();
  const { staffPlays, activeStaff, staffs: staffsList, members: staffMembers, pendingJoinRequests, setActiveStaffId, isOwner: staffIsOwner } = useStaff();
  const staffLibraryPlays = useMemo(() => staffPlays.map(staffPlayToFeedPlay) as UserPlayItem[], [staffPlays]);
  const staffInCat = (catId: string) => { const ids = descendantIds(catId); return staffLibraryPlays.filter(p => ids.has(p.categoryId)); };
  const staffRecentIn = (catId: string, n: number) => staffInCat(catId)
    .sort((a, b) => b.addedAt.getTime() - a.addedAt.getTime()).slice(0, n);
  const staffCatMeta = (catId: string) => {
    const n = staffInCat(catId).length;
    const k = children(catId).length;
    return k ? `${plural(n, "play")} · ${plural(k, "subcategory", "subcategories")}` : plural(n, "play");
  };
  const toast = useToast();
  const T = th(isDark);
  const [space, setSpaceState] = useState<"personal" | "staff">(initialSpace ?? playbookSpaceMemory);
  const setSpace = (next: "personal" | "staff") => { playbookSpaceMemory = next; setSpaceState(next); };
  const [showCreateStaff, setShowCreateStaff] = useState(false);
  const [showJoinStaff, setShowJoinStaff] = useState(false);
  const [showStaffMembers, setShowStaffMembers] = useState(false);
  const [query, setQuery] = useState("");
  const [menu, setMenu] = useState<ClipMenuTarget | null>(null);
  const [newCat, setNewCat] = useState(false);
  useEffect(() => {
    if (initialSpace) {
      playbookSpaceMemory = initialSpace;
      setSpaceState(initialSpace);
      onSpaceConsumed?.();
    }
  }, [initialSpace, onSpaceConsumed]);
  const ownPlays = plays.filter(p => !SAMPLE_IDS.has(p.id));
  const inbox = ownPlays.filter(isInboxPlay);
  const totalSaved = ownPlays.filter(p => !isInboxPlay(p)).length;
  const liked = allSavedPlays(plays, feed, likedIds);
  const tops = topLevelCats();
  const { label: coachL } = useCoachName();

  return (
    <div style={{ display:"flex", flexDirection:"column", height:"100%", background:T.bg }}>
      <div style={{ padding:"calc(24px + var(--pb-safe-top, env(safe-area-inset-top))) 20px 12px", flexShrink:0 }}>
        <div data-testid="playbook-greeting" style={{ fontSize:13, color:T.textSec, marginBottom:4, letterSpacing:"-0.009em" }}>
          {greetingFor(new Date())}, {coachL}
        </div>
        <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between" }}>
          <h1 style={{ margin:0, fontSize:32, fontWeight:400, color:T.text, fontFamily:STEEP.serif,
            letterSpacing:"-0.03em", lineHeight:1.1 }}>Playbook</h1>
          <div style={{ display:"flex", alignItems:"center", gap:4 }}>
          <button type="button" data-testid="playbook-add-clip" onClick={() => { haptic("light"); openImportSheet(); }}
            style={{ minHeight:44, padding:"0 16px", borderRadius:999, border:"none", cursor:"pointer",
              background: isDark ? "rgba(255,255,255,0.1)" : STEEP.ink, color: isDark ? T.text : "#fff",
              fontSize:15, fontWeight:600, fontFamily:STEEP.sans, letterSpacing:"-0.01em" }}>
            Paste a link
          </button>
          <button type="button" aria-label="New category" data-testid="playbook-new-category" onClick={() => setNewCat(true)}
            style={{ width:44, height:44, borderRadius:22, border:"none", cursor:"pointer", background:"none",
              display:"flex", alignItems:"center", justifyContent:"center" }}>
            <span style={{ width:34, height:34, borderRadius:17, background: isDark ? "rgba(255,255,255,0.08)" : STEEP.white,
              boxShadow: isDark ? "none" : "0 1px 3px rgba(0,0,0,0.08)", display:"flex", alignItems:"center", justifyContent:"center" }}>
              <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2v12M2 8h12" stroke={T.text} strokeWidth="1.9" strokeLinecap="round" /></svg>
            </span>
          </button>
          </div>
        </div>
        <div style={{ fontSize:13, color:T.textFaint, margin:"4px 0 10px", fontVariantNumeric:"tabular-nums" }}>
          {space === "staff" && activeStaff ? (
            <>
              <span style={{ color: T.accent }}>{plural(staffPlays.length, "play")}</span>
              <span style={{ margin:"0 6px", opacity:0.4 }}>·</span>
              {plural(tops.length, "category", "categories")}
            </>
          ) : space === "staff" ? (
            <span style={{ color: T.accent }}>Shared staff playbook</span>
          ) : (
            <>
              <span style={{ color: T.accent }}>{plural(totalSaved, "play")}</span>
              <span style={{ margin:"0 6px", opacity:0.4 }}>·</span>
              {plural(tops.length, "category", "categories")}
            </>
          )}
        </div>
        <StaffSegmentControl value={space} onChange={setSpace} isDark={isDark} staffCount={staffPlays.length} pendingRequestCount={staffIsOwner ? pendingJoinRequests.length : 0} />
        <SearchField value={query} onChange={setQuery} />
      </div>

      <div style={{ flex:1, overflowY:"auto", padding:"4px 16px 110px" }} className="hide-scrollbar">
        {space === "staff" && !activeStaff ? (
          <StaffPlaybookView
            isDark={isDark}
            query={query}
            onOpenPlay={sp => navigate({ id: "clip", playId: `staff-${sp.id}`, from: { id: "playbook" } })}
            renderThumb={sp => <PlaybookClipPreview play={staffPlayToFeedPlay(sp)} />}
            onToast={msg => toast(msg)}
            onCreateClick={() => setShowCreateStaff(true)}
            onJoinClick={() => setShowJoinStaff(true)}
            onMembersClick={() => setShowStaffMembers(true)}
          />
        ) : space === "staff" && activeStaff && query.trim() ? (
          <SearchResults query={query} plays={staffLibraryPlays}
            onOpen={p => navigate({ id:"clip", playId:p.id, from:{ id:"playbook" } })}
            onActions={p => { if (staffIsOwner && p.id.startsWith("staff-")) setMenu({ play:p, from:{ id:"playbook" }, staff:true }); }} />
        ) : space === "staff" && activeStaff ? (
          <div data-testid="staff-playbook-view">
          <StaffLibraryBar isDark={isDark} staffs={staffsList} activeStaff={activeStaff} membersCount={staffMembers.length}
            onPickStaff={setActiveStaffId} onMembersClick={() => setShowStaffMembers(true)} onToast={msg => toast(msg)} />
          <StreakCard />

          <div data-testid="category-grid" style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:"18px 12px", marginTop:16 }}>
            <PressCard testId="category-card" ariaLabel={`All saved plays, ${plural(liked.length, "play")}`} onClick={() => { haptic("light"); if (liked.length) navigate({ id:"clip", playId: liked[0].id, from: { id:"liked" } }); else navigate({ id:"liked" }); }}>
              <div style={{ aspectRatio:"1 / 1", width:"100%", borderRadius:16, overflow:"hidden",
                background: isDark ? "rgba(255,77,77,0.14)" : "#fde8e8", position:"relative" }}>
                {liked.length ? (
                  <div style={{ display:"grid", gridTemplateColumns:"2fr 1fr", gridTemplateRows:"1fr 1fr", gap:2, height:"100%" }}>
                    {[0,1,2].map(i => (
                      <div key={i} style={{ gridRow: i === 0 ? "1 / span 2" : undefined, position:"relative", background:"#2a1214", overflow:"hidden" }}>
                        {liked[i] && <PlaybookClipPreview play={liked[i] as FeedPlay} />}
                      </div>
                    ))}
                  </div>
                ) : (
                  <svg width="40" height="36" viewBox="0 0 20 18" aria-hidden="true" style={{ position:"absolute", left:"50%", top:"50%", transform:"translate(-50%,-50%)" }}>
                    <path d="M10 16.5S1 11 1 5.5a4.5 4.5 0 018.54-1.97L10 4l.46-.47A4.5 4.5 0 0119 5.5C19 11 10 16.5 10 16.5z" fill="#c0392b" />
                  </svg>
                )}
              </div>
              <div style={{ fontSize:15, fontWeight:600, color:T.text, marginTop:8, letterSpacing:"-0.01em" }}>All saved plays</div>
              <div style={{ fontSize:12.5, color:T.textFaint, marginTop:1 }}>{plural(liked.length, "play")}</div>
            </PressCard>

            {tops.map(cat => (
              <PressCard key={cat.id} testId="category-card" ariaLabel={`${cat.name}, ${staffCatMeta(cat.id)}`}
                onClick={() => navigate({ id:"category", catId:cat.id, staff:true })}>
                <div style={{ aspectRatio:"1 / 1", width:"100%" }}><CategoryCollage catId={cat.id} plays={staffRecentIn(cat.id, 3)} /></div>
                <div style={{ display:"flex", alignItems:"center", gap:7, marginTop:8, minWidth:0 }}>
                  <span style={{ width:8, height:8, borderRadius:"50%", flexShrink:0, background:catColor(cat.id) }} />
                  <span style={{ fontSize:15, fontWeight:600, color:T.text, letterSpacing:"-0.01em",
                    whiteSpace:"nowrap", overflow:"hidden", textOverflow:"ellipsis" }}>{cat.name}</span>
                </div>
                <div style={{ fontSize:15, color:T.textSec, marginTop:2 }}>{staffCatMeta(cat.id)}</div>
              </PressCard>
            ))}

            <PressCard testId="category-card-new" ariaLabel="New category" onClick={() => setNewCat(true)}>
              <div style={{ aspectRatio:"1 / 1", width:"100%", borderRadius:16, boxSizing:"border-box",
                border:`1.5px dashed ${isDark ? "rgba(255,255,255,0.22)" : STEEP.dove}`,
                display:"flex", alignItems:"center", justifyContent:"center" }}>
                <svg width="22" height="22" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2v12M2 8h12" stroke={T.textSec} strokeWidth="1.6" strokeLinecap="round" /></svg>
              </div>
              <div style={{ fontSize:15, fontWeight:600, color:T.textSec, marginTop:8 }}>New category</div>
            </PressCard>
          </div>
          </div>
        ) : query.trim() ? (
          <SearchResults query={query}
            onOpen={p => navigate({ id:"clip", playId:p.id, from:{ id:"playbook" } })}
            onActions={p => setMenu({ play:p, from:{ id:"playbook" } })} />
        ) : <>
          <StreakCard />

          {inbox.length > 0 && (
            <PressCard testId="to-file-tray" ariaLabel={`To file, ${plural(inbox.length, "play")} waiting. File now`}
              onClick={() => window.dispatchEvent(new CustomEvent("pb-open-intake"))}
              style={{ display:"block", width:"100%", marginTop:10 }}>
              <div style={{ display:"flex", alignItems:"center", gap:12, padding:"10px 12px", borderRadius:18,
                background: isDark ? T.card : T.warm, boxShadow: T.cardShadow, border:`1px solid ${isDark ? T.cardBorder : "transparent"}` }}>
                <div style={{ display:"flex" }}>
                  {inbox.slice(0, 3).map((p, i) => (
                    <div key={p.id} style={{ width:30, height:40, borderRadius:6, overflow:"hidden", position:"relative",
                      marginLeft: i ? -10 : 0, border:`2px solid ${isDark ? "#151518" : "#fff"}`, background:"#111" }}>
                      <PlaybookClipPreview play={p as FeedPlay} />
                    </div>
                  ))}
                </div>
                <div style={{ flex:1, minWidth:0 }}>
                  <div style={{ fontSize:15, fontWeight:600, color:T.text }}>To file</div>
                  <div style={{ fontSize:12.5, color:T.textFaint }}>{plural(inbox.length, "shared play")} waiting for a category</div>
                </div>
                <span style={{ fontSize:14, fontWeight:600, color:T.accent, padding:"0 4px" }}>File now</span>
              </div>
            </PressCard>
          )}

          <div data-testid="category-grid" style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:"18px 12px", marginTop:16 }}>
            <PressCard testId="category-card" ariaLabel={`All saved plays, ${plural(liked.length, "play")}`} onClick={() => { haptic("light"); if (liked.length) navigate({ id:"clip", playId: liked[0].id, from: { id:"liked" } }); else navigate({ id:"liked" }); }}>
              <div style={{ aspectRatio:"1 / 1", width:"100%", borderRadius:16, overflow:"hidden",
                background: isDark ? "rgba(255,77,77,0.14)" : "#fde8e8", position:"relative" }}>
                {liked.length ? (
                  <div style={{ display:"grid", gridTemplateColumns:"2fr 1fr", gridTemplateRows:"1fr 1fr", gap:2, height:"100%" }}>
                    {[0,1,2].map(i => (
                      <div key={i} style={{ gridRow: i === 0 ? "1 / span 2" : undefined, position:"relative", background:"#2a1214", overflow:"hidden" }}>
                        {liked[i] && <PlaybookClipPreview play={liked[i] as FeedPlay} />}
                      </div>
                    ))}
                  </div>
                ) : (
                  <svg width="40" height="36" viewBox="0 0 20 18" aria-hidden="true" style={{ position:"absolute", left:"50%", top:"50%", transform:"translate(-50%,-50%)" }}>
                    <path d="M10 16.5S1 11 1 5.5a4.5 4.5 0 018.54-1.97L10 4l.46-.47A4.5 4.5 0 0119 5.5C19 11 10 16.5 10 16.5z" fill="#c0392b" />
                  </svg>
                )}
              </div>
              <div style={{ fontSize:15, fontWeight:600, color:T.text, marginTop:8, letterSpacing:"-0.01em" }}>All saved plays</div>
              <div style={{ fontSize:12.5, color:T.textFaint, marginTop:1 }}>{plural(liked.length, "play")}</div>
            </PressCard>

            {tops.map(cat => (
              <PressCard key={cat.id} testId="category-card" ariaLabel={`${cat.name}, ${catMeta(cat.id)}`}
                onClick={() => navigate({ id:"category", catId:cat.id })}>
                <div style={{ aspectRatio:"1 / 1", width:"100%" }}><CategoryCollage catId={cat.id} /></div>
                <div style={{ display:"flex", alignItems:"center", gap:7, marginTop:8, minWidth:0 }}>
                  <span style={{ width:8, height:8, borderRadius:"50%", flexShrink:0, background:catColor(cat.id) }} />
                  <span style={{ fontSize:15, fontWeight:600, color:T.text, letterSpacing:"-0.01em",
                    whiteSpace:"nowrap", overflow:"hidden", textOverflow:"ellipsis" }}>{cat.name}</span>
                </div>
                <div style={{ fontSize:15, color:T.textSec, marginTop:2 }}>{catMeta(cat.id)}</div>
              </PressCard>
            ))}

            <PressCard testId="category-card-new" ariaLabel="New category" onClick={() => setNewCat(true)}>
              <div style={{ aspectRatio:"1 / 1", width:"100%", borderRadius:16, boxSizing:"border-box",
                border:`1.5px dashed ${isDark ? "rgba(255,255,255,0.22)" : STEEP.dove}`,
                display:"flex", alignItems:"center", justifyContent:"center" }}>
                <svg width="22" height="22" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2v12M2 8h12" stroke={T.textSec} strokeWidth="1.6" strokeLinecap="round" /></svg>
              </div>
              <div style={{ fontSize:15, fontWeight:600, color:T.textSec, marginTop:8 }}>New category</div>
            </PressCard>
          </div>
        </>}
      </div>
      {menu && <ClipActionsSheet target={menu} onClose={() => setMenu(null)} />}
      {newCat && <NewCategorySheet parentId={null} onClose={() => setNewCat(false)}
        onCreated={c => window.setTimeout(() => navigate({ id:"category", catId:c.id }), 380)} />}
      {showCreateStaff && (
        <CreateStaffSheet
          isDark={isDark}
          onClose={() => setShowCreateStaff(false)}
          onCreated={name => { toast(`Created ${name}`); setSpace("staff"); }}
        />
      )}
      {showJoinStaff && (
        <JoinStaffSheet
          isDark={isDark}
          onClose={() => setShowJoinStaff(false)}
          onJoined={name => { toast(`Joined ${name}`); setSpace("staff"); }}
        />
      )}
      {showStaffMembers && (
        <StaffMembersSheet
          isDark={isDark}
          onClose={() => setShowStaffMembers(false)}
          onToast={msg => toast(msg)}
        />
      )}
    </div>
  );
}

// ─── CATEGORY SCREEN (Pinterest board: sections row, then all plays) ─────────
function CategoryScreen({ catId, navigate, highlightId, staff = false }: { catId:string; navigate:(s:Screen)=>void; from?:Screen; highlightId?:string; staff?:boolean }) {
  const highlightRef = useRef<HTMLDivElement>(null);
  const { isDark } = useTheme();
  const T = th(isDark);
  const toast = useToast();
  const { openPicker } = usePicker();
  const { plays, removePlay, restorePlay, movePlay } = usePlays();
  const { staffPlays, isOwner: isStaffOwner, removeStaffPlay, restoreStaffPlays } = useStaff();
  const staffLibraryPlays = useMemo(() => staffPlays.map(staffPlayToFeedPlay) as UserPlayItem[], [staffPlays]);
  // PLA-60: My Playbook plays can be removed by their coach; staff plays only by the Head Coach.
  const canManage = staff ? isStaffOwner : true;
  const [query, setQuery] = useState("");
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [menu, setMenu] = useState<ClipMenuTarget | null>(null);
  const [newSub, setNewSub] = useState(false);
  useEffect(() => {
    if (highlightId) highlightRef.current?.scrollIntoView({ behavior:"smooth", block:"center" });
  }, [highlightId]);
  const cat = CATEGORIES.find(c => c.id === catId);
  if (!cat) {
    return <EmptyState title="Category not found" body="It may have been removed." action={{ label:"Back to Playbook", onPress:() => navigate({ id:"playbook" }) }} />;
  }
  const parent = cat.parentId ? CATEGORIES.find(c => c.id === cat.parentId) : null;
  const kids = children(cat.id);
  void plays; // re-render when the library changes
  const staffIds = descendantIds(cat.id);
  const all = (staff ? staffLibraryPlays.filter(p => staffIds.has(p.categoryId)) : playsInCat(cat.id).filter(p => !isInboxPlay(p)))
    .sort((a, b) => b.addedAt.getTime() - a.addedAt.getTime());
  const q = query.trim();
  const shown = q ? searchPlays(all, q, CATEGORIES) : all;
  const thisScreen: Screen = { id:"category", catId, staff };
  const catLink = (id: string): Screen => ({ id:"category", catId: id, staff });
  const staffCountIn = (id: string) => { const ids = descendantIds(id); return staffLibraryPlays.filter(p => ids.has(p.categoryId)).length; };
  const staffRecent = (id: string, n: number) => staffLibraryPlays.filter(p => descendantIds(id).has(p.categoryId))
    .sort((a, b) => b.addedAt.getTime() - a.addedAt.getTime()).slice(0, n);
  const metaText = staff
    ? (children(cat.id).length ? `${plural(all.length, "play")} · ${plural(children(cat.id).length, "subcategory", "subcategories")}` : plural(all.length, "play"))
    : catMeta(cat.id);

  function toggle(id: string) {
    setSelected(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
    haptic("selection");
  }
  function endSelect() { setSelecting(false); setSelected(new Set()); }

  function moveSelected() {
    const items = all.filter(p => selected.has(p.id));
    if (!items.length) return;
    const before = items.map(p => ({ id: p.id, catId: p.categoryId, name: p.savedAt ?? "" }));
    openPicker({
      mode: "move", plays: [items[0]], currentCatId: items.length === 1 ? items[0].categoryId : undefined,
      title: items.length === 1 ? "Move to…" : `Move ${items.length} plays`,
      subtitle: items.length === 1 ? undefined : `From ${cat!.name}`,
      onPick: async (_p, dest) => {
        items.forEach(p => movePlay(p.id, dest.id, dest.name));
        return { ok: true, undo: () => before.forEach(b => movePlay(b.id, b.catId, b.name || (CATEGORIES.find(c => c.id === b.catId)?.name ?? "Playbook"))) };
      },
    });
    endSelect();
  }
  function removeSelected() {
    const ids = [...selected];
    haptic("warning");
    if (staff) {
      const raws = ids.map(id => staffPlays.find(sp => "staff-" + sp.id === id)).filter((x): x is StaffPlay => !!x);
      endSelect();
      void Promise.all(raws.map(sp => removeStaffPlay(sp.id))).then(rs => {
        const done = raws.filter((_, i) => rs[i]?.ok);
        if (!done.length) { toast("Couldn't remove. Try again."); return; }
        toast(done.length === 1 ? "Removed 1 play" : `Removed ${done.length} plays`, {
          duration: 5000, action: { label: "Undo", onPress: () => { haptic("light"); void restoreStaffPlays(done); } },
        });
      });
      return;
    }
    const snaps = ids.map(id => removePlay(id)).filter((p): p is UserPlayItem => !!p);
    endSelect();
    toast(snaps.length === 1 ? "Removed 1 play" : `Removed ${snaps.length} plays`, {
      duration: 5000, action: snaps.length ? { label: "Undo", onPress: () => { haptic("light"); snaps.forEach(s => restorePlay(s)); } } : undefined,
    });
  }

  const backLabel = parent ? parent.name : "Playbook";
  return (
    <div style={{ display:"flex", flexDirection:"column", height:"100%", background:T.bg }}>
      <div style={{ padding:"calc(6px + var(--pb-safe-top, env(safe-area-inset-top))) 8px 0", flexShrink:0,
        display:"flex", alignItems:"center", justifyContent:"space-between" }}>
        <button type="button" data-testid="nav-back" aria-label={`Back to ${backLabel}`}
          onClick={() => navigate(parent ? catLink(parent.id) : { id:"playbook" })}
          style={{ height:44, minWidth:44, padding:"0 8px", border:"none", background:"none", cursor:"pointer",
            display:"flex", alignItems:"center", gap:6, color:T.text, fontSize:16, fontFamily:STEEP.sans }}>
          <svg width="9" height="16" viewBox="0 0 8 14" aria-hidden="true"><path d="M7 1L1 7l6 6" stroke="currentColor" strokeWidth="1.8" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg>
          {backLabel}
        </button>
        {all.length > 0 && canManage && (
          <button type="button" data-testid="select-toggle" onClick={() => selecting ? endSelect() : setSelecting(true)}
            style={{ height:44, padding:"0 12px", border:"none", background:"none", cursor:"pointer",
              color:T.text, fontSize:16, fontWeight:600, fontFamily:STEEP.sans }}>
            {selecting ? "Cancel" : "Select"}
          </button>
        )}
      </div>

      <div className="hide-scrollbar" style={{ flex:1, overflowY:"auto", paddingBottom: selecting ? 170 : 110 }}>
        <div style={{ padding:"2px 20px 12px" }}>
          <h1 style={{ margin:0, fontSize:30, fontWeight:400, color:T.text, fontFamily:STEEP.serif,
            letterSpacing:"-0.03em", lineHeight:1.1 }}>{cat.name}</h1>
          <div style={{ fontSize:13, color:T.textFaint, marginTop:4 }}>
            {selecting ? (selected.size ? `${selected.size} selected` : "Tap plays to select") : metaText}
          </div>
        </div>

        {!cat.parentId && (
          <div style={{ marginBottom:14 }}>
            <div style={{ fontSize:12, fontWeight:600, color:T.textFaint, padding:"0 20px 8px", letterSpacing:"0.02em" }}>Subcategories</div>
            <div className="hide-scrollbar" data-testid="subcategory-row"
              style={{ display:"flex", gap:10, overflowX:"auto", padding:"0 20px 4px", scrollSnapType:"x proximity" }}>
              {kids.map(k => {
                const n = staff ? staffCountIn(k.id) : playsInCat(k.id).filter(p => !isInboxPlay(p)).length;
                return (
                  <PressCard key={k.id} testId="subcategory-card" ariaLabel={`${k.name}, ${plural(n, "play")}`}
                    onClick={() => navigate(catLink(k.id))}
                    style={{ width:120, flexShrink:0, scrollSnapAlign:"start" }}>
                    <div style={{ width:120, aspectRatio:"3 / 4", opacity: n ? 1 : 0.85 }}><CategoryCollage catId={k.id} radius={14} plays={staff ? staffRecent(k.id, 3) : undefined} /></div>
                    <div style={{ display:"flex", alignItems:"center", gap:6, marginTop:6, minWidth:0 }}>
                      <span style={{ width:7, height:7, borderRadius:"50%", flexShrink:0, background:catColor(k.id) }} />
                      <span style={{ fontSize:14, fontWeight:600, color:T.text, whiteSpace:"nowrap", overflow:"hidden", textOverflow:"ellipsis" }}>{k.name}</span>
                    </div>
                    <div style={{ fontSize:12, color:T.textFaint }}>{plural(n, "play")}</div>
                  </PressCard>
                );
              })}
              {!staff && <PressCard testId="subcategory-new" ariaLabel={`New subcategory in ${cat.name}`} onClick={() => setNewSub(true)}
                style={{ width:120, flexShrink:0 }}>
                <div style={{ width:120, aspectRatio:"3 / 4", borderRadius:14, boxSizing:"border-box",
                  border:`1.5px dashed ${isDark ? "rgba(255,255,255,0.22)" : STEEP.dove}`,
                  display:"flex", alignItems:"center", justifyContent:"center" }}>
                  <svg width="20" height="20" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2v12M2 8h12" stroke={T.textSec} strokeWidth="1.6" strokeLinecap="round" /></svg>
                </div>
                <div style={{ fontSize:14, fontWeight:600, color:T.textSec, marginTop:6 }}>New</div>
              </PressCard>}
            </div>
          </div>
        )}

        {all.length > 0 && (
          <div style={{ padding:"0 16px 10px" }}>
            <SearchField value={query} onChange={setQuery} placeholder={`Search ${cat.name}`} />
          </div>
        )}
        {all.length > 0 && (
          <div style={{ display:"flex", justifyContent:"space-between", padding:"0 20px 8px", fontSize:12, color:T.textFaint }}>
            <span>{q ? plural(shown.length, "result") : kids.length ? "All plays" : "Plays"}</span>
            <span>Newest first</span>
          </div>
        )}

        {all.length === 0 ? (
          <EmptyState title={`No plays in ${cat.name} yet`}
            body={kids.length ? `${coachLabel()}, file a play here or in one of its subcategories when you save it.` : `${coachLabel()}, share a clip from X, Instagram, TikTok or Facebook to PlaySave and file it here.`}
            action={{ label:"Import a link", onPress: openImportSheet }} />
        ) : shown.length === 0 ? (
          <div style={{ padding:"30px 20px", textAlign:"center", color:T.textSec, fontSize:14 }}>No plays match “{q}”</div>
        ) : (
          <div data-testid="clip-grid" style={{ display:"grid", gridTemplateColumns:"repeat(3, 1fr)", gap:2 }}>
            {shown.map(p => {
              const sub = p.categoryId !== cat.id ? CATEGORIES.find(c => c.id === p.categoryId)?.name : null;
              const isSel = selected.has(p.id);
              return (
                <div key={p.id} ref={p.id === highlightId ? highlightRef : undefined}
                  className={p.id === highlightId ? "pb-just-saved" : undefined} style={{ position:"relative" }}>
                  <LibraryTile play={p} from={thisScreen}
                    navigate={selecting ? () => toggle(p.id) : navigate}
                    onActions={!selecting && canManage && (staff ? p.id.startsWith("staff-") : isOwnLibraryPlay(p)) ? ((play, anchor) => setMenu({ play, from: thisScreen, anchor, staff })) : undefined}
                    ariaLabel={selecting ? `${isSel ? "Deselect" : "Select"} ${p.title}` : `Play ${p.title}`}
                    selected={selecting ? isSel : undefined}>
                    <PlaybookClipPreview play={p as FeedPlay} />
                    <TileCaption play={p as FeedPlay} />
                    {staff && p.id.startsWith("staff-") && (
                      <div data-testid="staff-play-attribution" style={{ position:"absolute", left:6, right:6, bottom:5, fontSize:9.5, fontWeight:600,
                        color:"rgba(255,255,255,0.92)", whiteSpace:"nowrap", overflow:"hidden", textOverflow:"ellipsis", pointerEvents:"none",
                        textShadow:"0 1px 2px rgba(0,0,0,0.6)" }}>
                        {(p.savedAt ?? "").split(" · ").slice(1).join(" · ")}
                      </div>
                    )}
                    {sub && !selecting && (
                      <div style={{ position:"absolute", top:6, left:6, maxWidth:"70%", fontSize:9.5, fontWeight:600,
                        color:"#fff", background:"rgba(0,0,0,0.5)", backdropFilter:"blur(6px)", borderRadius:999,
                        padding:"2px 7px", whiteSpace:"nowrap", overflow:"hidden", textOverflow:"ellipsis", pointerEvents:"none" }}>{sub}</div>
                    )}
                  </LibraryTile>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {selecting && (
        <div data-testid="select-toolbar" style={{ position:"absolute", left:12, right:12,
          bottom:"calc(max(18px, env(safe-area-inset-bottom, 0px)) + 62px)", zIndex:25,
          display:"flex", gap:8, padding:6, borderRadius:20,
          background: isDark ? "rgba(30,30,34,0.92)" : "rgba(255,255,255,0.96)", backdropFilter:"blur(20px)",
          boxShadow:"0 8px 30px rgba(0,0,0,0.18)", border:`1px solid ${T.divider}` }}>
          {!staff && <button type="button" disabled={!selected.size} onClick={moveSelected} data-testid="select-move"
            style={{ flex:1, height:48, borderRadius:14, border:"none", cursor:"pointer", fontFamily:STEEP.sans,
              background: selected.size ? STEEP.ink : (isDark ? "rgba(255,255,255,0.08)" : STEEP.fog),
              color: selected.size ? STEEP.white : T.textFaint, fontSize:15, fontWeight:600 }}>Move{selected.size ? ` (${selected.size})` : ""}</button>}
          <button type="button" disabled={!selected.size} onClick={removeSelected} data-testid="select-remove"
            style={{ flex:1, height:48, borderRadius:14, border:"none", cursor:"pointer", fontFamily:STEEP.sans,
              background: "rgba(192,57,43,0.10)", color:C.red, fontSize:15, fontWeight:600,
              opacity: selected.size ? 1 : 0.4 }}>Remove{selected.size ? ` (${selected.size})` : ""}</button>
        </div>
      )}
      {menu && <ClipActionsSheet target={menu} onClose={() => setMenu(null)}
        onSelect={canManage ? (p => { setSelecting(true); setSelected(new Set([p.id])); }) : undefined} />}
      {newSub && <NewCategorySheet parentId={cat.id} onClose={() => setNewSub(false)} />}
    </div>
  );
}

// ─── SIMILAR PLAYS RECOMMENDATION CARD ────────────────────────────────────────
// Spotify-style "Add plays like these" prompt. Shown at the bottom of a category
// when there are recommendations the user hasn't added yet. Powered by the
// AffinityCtx.suggestSimilarPlays algo.
function SimilarPlaysCard({ inCategoryId, navigate }:
  { inCategoryId: string; navigate: (s:Screen)=>void }) {
  const { isDark } = useTheme();
  const T = th(isDark);
  const { likedIds } = useLikes();
  const { suggestSimilarPlays } = useAffinity();

  // In real app, this would query the wider Playbook library (not just saved plays).
  // For now, use FEED as the candidate pool and exclude anything already liked.
  const excludeIds = new Set(likedIds);
  const suggestions = suggestSimilarPlays(inCategoryId, excludeIds, FEED as unknown as FeedPlay[]);
  if (suggestions.length === 0) return null;

  return (
    <div style={{ padding:"0 16px 24px" }}>
      <div style={{
        background: T.card,
        border: `1px solid ${T.cardBorder}`,
        borderRadius: 20,
        padding: "18px 18px 16px",
        boxShadow: T.cardShadow,
      }}>
        <div style={{ display:"flex", alignItems:"center", gap:8,
          marginBottom:4 }}>
          <div style={{ width:22, height:22, borderRadius:"50%",
            background:isDark ? "rgba(255,214,150,0.15)" : STEEP.apricotWash,
            display:"flex", alignItems:"center", justifyContent:"center", flexShrink:0 }}>
            <svg width="11" height="11" viewBox="0 0 11 11" fill="none">
              <path d="M5.5 1v9M1 5.5h9" stroke={isDark ? "#ffbb7d" : STEEP.rust}
                strokeWidth="1.8" strokeLinecap="round"/>
            </svg>
          </div>
          <div style={{ fontSize:11, fontWeight:600,
            color: isDark ? "#ffbb7d" : STEEP.rust,
            letterSpacing:"0.06em", textTransform:"uppercase" }}>
            Recommended
          </div>
        </div>
        <div style={{ fontFamily: STEEP.serif, fontSize:20, fontWeight:400,
          color: T.text, letterSpacing:"-0.02em", lineHeight:1.25,
          marginBottom:6 }}>
          Add more plays like these
        </div>
        <div style={{ fontSize:12.5, color: T.textFaint,
          letterSpacing:"-0.005em", lineHeight:1.4, marginBottom:14 }}>
          Coaches with plays in this category also saved these.
        </div>

        <div style={{ display:"flex", flexDirection:"column", gap:8 }}>
          {suggestions.slice(0, 3).map(play => (
            <PressRow key={play.id}
              onClick={() => navigate({ id:"clip", playId:play.id, from:{ id:"playbook" } })}>
              <div style={{
                display:"flex", alignItems:"center", gap:12,
                padding:"10px 12px", borderRadius:12,
                background: isDark ? "rgba(255,255,255,0.03)" : STEEP.fog,
                border: `1px solid ${T.divider}`,
              }}>
                <div style={{ width:44, height:44, borderRadius:8, flexShrink:0,
                  overflow:"hidden", position:"relative",
                  background: `linear-gradient(135deg, ${play.gradient?.[0] || "#1a2440"}, ${play.gradient?.[1] || "#0d0d0f"})`,
                }}>
                  <div style={{ position:"absolute", inset:0,
                    display:"flex", alignItems:"center", justifyContent:"center" }}>
                    <svg width="14" height="14" viewBox="0 0 14 14" fill="white" opacity="0.7">
                      <path d="M3 2l8 5-8 5V2z"/>
                    </svg>
                  </div>
                </div>
                <div style={{ flex:1, minWidth:0 }}>
                  <div style={{ fontSize:13.5, fontWeight:500, color: T.text,
                    letterSpacing:"-0.009em", overflow:"hidden",
                    textOverflow:"ellipsis", whiteSpace:"nowrap" }}>
                    {play.title}
                  </div>
                  <div style={{ fontSize:11, color: T.textFaint,
                    letterSpacing:"-0.005em", marginTop:2 }}>
                    {play.platform === "twitter" ? "X / Twitter"
                      : play.platform === "tiktok" ? "TikTok"
                      : play.platform === "facebook" ? "Facebook"
                      : "Instagram"}
                    <span style={{ margin:"0 5px", opacity:0.5 }}>·</span>
                    {play.views?.toLocaleString() || "0"} views
                  </div>
                </div>
                <div style={{ width:26, height:26, borderRadius:"50%",
                  background: isDark ? "rgba(255,255,255,0.06)" : "rgba(93,42,26,0.08)",
                  display:"flex", alignItems:"center", justifyContent:"center", flexShrink:0 }}>
                  <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
                    <path d="M5 1v8M1 5h8" stroke={isDark ? "rgba(255,255,255,0.6)" : STEEP.rust}
                      strokeWidth="1.6" strokeLinecap="round"/>
                  </svg>
                </div>
              </div>
            </PressRow>
          ))}
        </div>
      </div>
    </div>
  );
}


// ─── ALL CLIPS GRID SCREEN ────────────────────────────────────────────────────
type GridFilter = "recent" | "most-viewed" | "saved";

// ─── SINGLE CLIP PLAYER SCREEN ────────────────────────────────────────────────
/** One full-screen page of the clip pager. */
function ClipPage({ play, isActive, warm = false, paused, onTogglePause }: {
  play: FeedPlay; isActive: boolean; warm?: boolean;
  paused: boolean; onTogglePause: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [embedFailed, setEmbedFailed] = useState(false);
  const [videoFailed, setVideoFailed] = useState(false);
  const [playbackSrc, setPlaybackSrc] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [videoReady, setVideoReady] = useState(false);
  const streamSrc = useTwitterAutoplay(play, isActive, warm, attempt);
  // PLA-39: Instagram plays as a direct <video> from Instagram's CDN.
  const [igFailed, setIgFailed] = useState(false);
  const ig = useInstagramMedia(play, isActive || warm);
  const igPending = ig === undefined;
  const igVideo = ig && ig.kind === "video" && !igFailed ? ig.video : null;
  const igImage = ig && ig.kind === "image" ? ig.poster : null;
  // PLA-48: Facebook plays as a direct <video> from Facebook's CDN.
  const [fbFailed, setFbFailed] = useState(false);
  const fb = useFacebookMedia(play, isActive || warm);
  const fbPending = fb === undefined;
  const fbVideo = fb && fb.kind === "video" && !fbFailed ? fb.video : null;
  const baseSrc = play.videoStoragePath || streamSrc || igVideo || fbVideo;
  const autoplaySrc = !videoFailed ? (playbackSrc || baseSrc) : null;
  const hold = useHoldForSpeed(videoRef, isActive && !!autoplaySrc && videoReady && !paused);
  const retryClip = () => {
    forgetTwitterStream(play.sourceUrl);
    setPlaybackSrc(null);
    setVideoReady(false);
    setVideoFailed(false);
    setAttempt(a => a + 1);
  };
  const embedUrl = !autoplaySrc && !igPending && !fbPending && !igImage ? officialEmbedUrl(play) : null;
  const hasEmbed = Boolean(embedUrl) && !embedFailed;
  const handleVideoFailed = () => {
    const current = playbackSrc || baseSrc || "";
    if (isTwimgDirect(current)) {
      directBlocked = true;
      setVideoReady(false);
      setPlaybackSrc(proxiedVideoUrl(current));
      return;
    }
    // PLA-39: Instagram CDN link expired or refused: fall back to the official embed.
    if (igVideo && current === igVideo) { setVideoReady(false); setIgFailed(true); return; }
    // PLA-48: Facebook CDN link expired or refused: fall back to the official embed.
    if (fbVideo && current === fbVideo) { setVideoReady(false); setFbFailed(true); return; }
    setVideoFailed(true);
  };

  const cat    = CATEGORIES.find(c => c.id === play.categoryId);
  const parent = cat?.parentId ? CATEGORIES.find(c => c.id === cat.parentId) : null;

  return (
    <div ref={hold.rootRef} style={{ position:"relative", width:"100%", height:"100%",
      background:"#000", overflow:"hidden",
      WebkitTouchCallout:"none", WebkitUserSelect:"none", userSelect:"none" }}
      {...hold.holdHandlers}
      onClick={() => { if (autoplaySrc) onTogglePause(); }}>

      <PlayMediaBackdrop play={play} />
      {!autoplaySrc && igImage && (
        <img src={igImage} alt="" data-testid="ig-photo" draggable={false}
          style={{ position:"absolute", inset:0, width:"100%", height:"100%",
            objectFit:"contain", objectPosition:"center", background:"#000", zIndex:1 }} />
      )}
      {autoplaySrc && (
        <NativeClipVideo key={attempt} src={autoplaySrc} isActive={isActive}
          paused={paused} videoRef={videoRef} warm={warm}
          rate={hold.speed}
          onPlaying={() => setVideoReady(true)}
          onFailed={handleVideoFailed} />
      )}
      <SpeedPill show={hold.fast} speed={hold.speed} bottom="calc(118px + var(--pb-safe-bottom, env(safe-area-inset-bottom)))" />
      {!autoplaySrc && embedUrl && !embedFailed && (
        <OfficialEmbedPlayer
          embedUrl={embedUrl}
          isActive={isActive}
          onUnavailable={() => setEmbedFailed(true)}
        />
      )}
      {isActive && videoFailed && (
        <ClipLoadFailed onRetry={retryClip} sourceUrl={play.sourceUrl} platform={play.platform} />
      )}
      {isActive && !videoFailed && !autoplaySrc && !hasEmbed && !(play.platform === "twitter" && streamSrc === null) && (
        <div style={{ position:"absolute", inset:0, display:"flex",
          flexDirection:"column", gap:12, alignItems:"center", justifyContent:"center",
          zIndex: 2, padding: 24 }}>
          <div style={{ fontSize:14, fontWeight:600, color:"rgba(255,255,255,0.85)",
            textAlign:"center" }}>
            {play.platform === "facebook"
              ? "This Facebook post can't play inside PlaySave."
              : "This clip is private, deleted, or unavailable in-app."}
          </div>
          <a href={play.sourceUrl} target="_blank" rel="noopener noreferrer"
            onClick={e => { e.preventDefault(); e.stopPropagation(); openExternal(play.sourceUrl); }}
            style={{ fontSize:13, fontWeight:600, textDecoration:"none",
              color: play.platform === "facebook" ? "#fff" : C.accent,
              ...(play.platform === "facebook" ? { background:"#1877F2", borderRadius:999, padding:"9px 18px" } : {}) }}>
            {play.platform === "facebook" ? "Watch on Facebook" : platformOpenLabel(play.platform)}
          </a>
        </div>
      )}

      {/* Bottom info overlay */}
      <div style={{ position:"absolute", bottom:0, left:0, right:0,
        background:"linear-gradient(transparent, rgba(0,0,0,0.85))",
        padding:"48px 16px calc(24px + var(--pb-safe-bottom, env(safe-area-inset-bottom)))",
        pointerEvents:"none", zIndex: 3 }}>
        {(parent || cat) && (
          <div style={{ fontSize:11, fontWeight:500, color:"rgba(255,255,255,0.5)",
            letterSpacing:"0.06em", textTransform:"uppercase", marginBottom:6 }}>
            {parent ? `${parent.name}  ›  ${cat?.name}` : cat?.name}
          </div>
        )}
        <div style={{ fontSize:17, fontWeight:600, color:"#fff",
          letterSpacing:"-0.02em", marginBottom:8 }}>{play.title}</div>
        <div style={{ display:"flex", alignItems:"center", gap:10 }}>
          {/* Looked like a link but did nothing; now opens the original post. */}
          {play.sourceUrl ? (
            <button type="button" data-testid="clip-source" aria-label={platformOpenLabel(play.platform)}
              onClick={() => { haptic("selection"); openExternal(play.sourceUrl); }}
              style={{ pointerEvents:"auto", border:"none", background:"none", padding:"10px 6px 10px 0", margin:"-10px 0",
                cursor:"pointer", display:"flex", alignItems:"center" }}>
              <PlatformBadge platform={play.platform} />
            </button>
          ) : <PlatformBadge platform={play.platform} />}
          <span style={{ fontSize:11, color:"rgba(255,255,255,0.4)" }}>
            {play.views.toLocaleString()} views
          </span>
        </div>
      </div>
    </div>
  );
}

/** Set when the viewer closed because its last play was removed; Undo reopens that play. */
let viewerReturn: { from: Screen; playId: string } | null = null;

function ClipPlayerScreen({ playId, from, navigate }:
  { playId:string; from:Screen; navigate:(s:Screen)=>void }) {
  const { isDark } = useTheme();
  const T = th(isDark);
  // Imported plays live alongside the seeded ones, so look through both.
  const { plays: libraryPlays, feed } = usePlays();
  const { staffPlays, isOwner: isStaffOwner } = useStaff();
  const staffFeedPlays = useMemo(() => staffPlays.map(staffPlayToFeedPlay), [staffPlays]);
  const plays = useMemo(() => [...staffFeedPlays, ...likablePool(libraryPlays, feed)], [staffFeedPlays, libraryPlays, feed]);
  const { likedIds } = useLikes();

  // Opening a clip enters the whole set it came from, so a coach can keep
  // swiping through the rest of the category instead of backing out each time.
  // Keep the list the viewer opened with, so removing the play that was opened doesn't empty it.
  // Removed plays drop out of this list; Undo puts them back in the same slot.
  const orderRef = useRef<FeedPlay[] | null>(null);

  const liveReel = useMemo<FeedPlay[]>(() => {
    const catId = (from as { catId?:string } | undefined)?.catId;
    const staffFrom = !!(from as { staff?: boolean } | undefined)?.staff;
    const source: FeedPlay[] =
      from?.id === "liked"
        ? (allSavedPlays(libraryPlays, feed, likedIds) as FeedPlay[])
        : catId && staffFrom
        ? (staffFeedPlays.filter(p => descendantIds(catId).has(p.categoryId)) as FeedPlay[])
        : catId
        ? (playsInCat(catId) as FeedPlay[])
        : (plays as FeedPlay[]);
    if (source.some(p => p.id === playId)) return source;
    // The opened play was removed: keep the rest of its list so the viewer can move on.
    if (orderRef.current !== null && source.length > 0) return source;
    return plays.filter(p => p.id === playId) as FeedPlay[];
    // likedIds is only read to seed the list; re-ordering mid-swipe would be jarring.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from, plays, playId]);

  if (orderRef.current === null && liveReel.length > 0) orderRef.current = liveReel;
  const reel = useMemo<FeedPlay[]>(() => {
    const order = orderRef.current;
    if (!order) return liveReel;
    const byId = new Map(liveReel.map(p => [p.id, p] as const));
    const byUrl = new Map(liveReel.map(p => [p.sourceUrl, p] as const));
    const staff = order.some(p => p.id.startsWith("staff-"));
    const out: FeedPlay[] = [];
    const used = new Set<string>();
    for (const o of order) {
      const hit = byId.get(o.id) ?? (staff === o.id.startsWith("staff-") ? byUrl.get(o.sourceUrl) : undefined);
      if (hit && !used.has(hit.id)) { out.push(hit); used.add(hit.id); }
    }
    // Plays saved while the viewer is open go on the end.
    for (const p of liveReel) if (!used.has(p.id) && !order.some(o => o.id === p.id)) out.push(p);
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveReel]);
  const reelRef = useRef<FeedPlay[]>(reel);
  reelRef.current = reel;

  const startIdx = Math.max(0, reel.findIndex(p => p.id === playId));
  const [activeIdx, setActiveIdx] = useState(startIdx);
  const [paused, setPaused]       = useState(false);
  const [menu, setMenu]           = useState<ClipMenuTarget | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const activeIdxRef = useRef(startIdx);
  activeIdxRef.current = activeIdx;
  const pendingUndo = useRef<{ id: string; undo: () => void } | null>(null);
  const leftForEmpty = useRef(false);

  const scrollToIdx = (idx: number) => {
    const el = scrollRef.current;
    if (el) el.scrollTop = idx * el.clientHeight;
    setActiveIdx(idx);
    setPaused(false);
  };

  // Photos-style: after a delete, the next item slides in (the previous one if it was the last).
  const onViewerRemoved = (id: string, undo: () => void) => {
    const list = reelRef.current;
    const idx = list.findIndex(p => p.id === id);
    if (idx < 0) return;
    pendingUndo.current = { id, undo };
    const cur = activeIdxRef.current;
    if (list.length <= 1) return; // the empty check below goes back to the list
    if (idx < cur) { activeIdxRef.current = cur - 1; setActiveIdx(cur - 1); }
    else if (idx === cur && cur === list.length - 1) { activeIdxRef.current = cur - 1; setActiveIdx(cur - 1); }
  };
  const onViewerRemovedRef = useRef(onViewerRemoved);
  onViewerRemovedRef.current = onViewerRemoved;

  useEffect(() => {
    const onRemoved = (e: Event) => {
      const d = (e as CustomEvent<{ id: string; undo: () => void }>).detail;
      if (d) onViewerRemovedRef.current(d.id, d.undo);
    };
    const onUndo = (e: Event) => {
      const d = (e as CustomEvent<{ id: string }>).detail;
      if (!d) return;
      window.setTimeout(() => {
        const idx = reelRef.current.findIndex(p => p.id === d.id);
        if (idx >= 0) scrollToIdx(idx);
      }, 60);
    };
    window.addEventListener("pb-viewer-removed", onRemoved);
    window.addEventListener("pb-viewer-undo", onUndo);
    return () => { window.removeEventListener("pb-viewer-removed", onRemoved); window.removeEventListener("pb-viewer-undo", onUndo); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // After the list changes, line the scroll up with the play that should be showing.
  useLayoutEffect(() => {
    if (reel.length === 0) {
      if (leftForEmpty.current || orderRef.current === null) return;
      leftForEmpty.current = true;
      // Nothing left in this list: go back to the playbook list. Undo reopens this play.
      if (pendingUndo.current) viewerReturn = { from, playId: pendingUndo.current.id };
      navigate(from ?? { id:"playbook" });
      return;
    }
    const el = scrollRef.current;
    if (!el) return;
    const want = Math.min(activeIdxRef.current, reel.length - 1);
    if (want !== activeIdxRef.current) { activeIdxRef.current = want; setActiveIdx(want); }
    const target = want * el.clientHeight;
    if (Math.abs(el.scrollTop - target) > 2) el.scrollTop = target;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reel]);

  // Open on the clip that was tapped rather than the top of the category.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || startIdx === 0) return;
    el.scrollTop = startIdx * el.clientHeight;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onScroll = () => {
      const idx = Math.round(el.scrollTop / el.clientHeight);
      setActiveIdx(prev => {
        if (prev === idx) return prev;
        setPaused(false);   // a new clip always starts playing
        return idx;
      });
    };
    el.addEventListener("scroll", onScroll, { passive:true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [reel.length]);

  if (reel.length === 0 && leftForEmpty.current) {
    // Removed the last play in this list (or it is gone): never show the empty "no longer in your playbook" screen.
    return <div style={{ width:"100%", height:"100%", background:"#000" }} data-testid="viewer-leaving" />;
  }
  if (reel.length === 0) {
    return (
      <div style={{ width:"100%", height:"100%", background:T.bg,
        display:"flex", flexDirection:"column", alignItems:"center",
        justifyContent:"center", gap:14, padding:24 }}>
        <div style={{ fontSize:14, color:T.textSec, textAlign:"center" }}>
          This clip is no longer in your playbook.
        </div>
        <button onClick={() => navigate(from ?? { id:"playbook" })}
          style={{ border:"none", borderRadius:12, padding:"11px 22px",
            background:STEEP.ink, color:STEEP.white, fontSize:14,
            fontWeight:600, cursor:"pointer", fontFamily:STEEP.sans }}>
          Back to Playbook
        </button>
      </div>
    );
  }

  return (
    <div style={{ position:"relative", width:"100%", height:"100%",
      background:"#000", overflow:"hidden" }}>

      <div
        ref={scrollRef}
        className="hide-scrollbar"
        style={{ height:"100%", overflowY:"scroll",
          scrollSnapType:"y mandatory", WebkitOverflowScrolling:"touch" as any,
          scrollbarWidth:"none", msOverflowStyle:"none" as any }}>
        {reel.map((p, i) => (
          <div key={p.id} style={{ height:"100%", scrollSnapAlign:"start",
            scrollSnapStop:"always", flexShrink:0 }}>
            <ClipPage
              play={p}
              isActive={i === activeIdx}
              warm={i > activeIdx && i <= activeIdx + 2}
              paused={paused}
              onTogglePause={() => setPaused(v => !v)}
            />
          </div>
        ))}
      </div>

      {/* PLA-62: heart mirrors the feed. Saved plays show it filled; tapping it asks to remove the play. */}
      {reel[activeIdx] && !reel[activeIdx].id.startsWith("staff-") && (
        <ViewerHeart play={reel[activeIdx]} />
      )}

      {/* Back button */}
      <button onClick={e => { e.stopPropagation(); navigate(from); }} aria-label="Back"
        style={{ position:"absolute", top:"calc(14px + var(--pb-safe-top, env(safe-area-inset-top)))", left:14, zIndex:10,
          background:"rgba(0,0,0,0.45)", backdropFilter:"blur(12px)",
          border:"1px solid rgba(255,255,255,0.15)", borderRadius:999,
          padding:"8px 14px 8px 10px",
          display:"flex", alignItems:"center", gap:6,
          color:"#fff", fontSize:13, fontWeight:500, cursor:"pointer" }}>
        <svg width="6" height="10" viewBox="0 0 6 10" fill="none">
          <path d="M5 1L1 5l4 4" stroke="white" strokeWidth="1.5"
            strokeLinecap="round" strokeLinejoin="round"/>
        </svg>
        Back
      </button>

      <div style={{ position:"absolute",
        top:"calc(14px + var(--pb-safe-top, env(safe-area-inset-top)))", right:14, zIndex:10,
        display:"flex", alignItems:"center", gap:8 }}>
        {reel.length > 1 && (
          <div style={{
            background:"rgba(0,0,0,0.45)", backdropFilter:"blur(12px)",
            border:"1px solid rgba(255,255,255,0.15)", borderRadius:999,
            padding:"6px 11px", color:"rgba(255,255,255,0.85)",
            fontSize:12, fontWeight:500, fontVariantNumeric:"tabular-nums",
            pointerEvents:"none" }}>
            {activeIdx + 1} / {reel.length}
          </div>
        )}
        {reel[activeIdx] && (isOwnLibraryPlay(reel[activeIdx]) || (reel[activeIdx].id.startsWith("staff-") && isStaffOwner)) && (
          <button type="button" aria-label="Clip actions" data-testid="viewer-actions"
            onClick={e => { e.stopPropagation(); haptic("light"); const b = e.currentTarget.getBoundingClientRect(); setMenu({ play: reel[activeIdx] as UserPlayItem, from, staff: reel[activeIdx].id.startsWith("staff-"), anchor: { left: b.left, top: b.top, width: b.width, height: b.height } }); }}
            style={{ background:"rgba(0,0,0,0.45)", backdropFilter:"blur(12px)",
              border:"1px solid rgba(255,255,255,0.15)", borderRadius:999,
              width:36, height:36, color:"#fff", fontSize:16, letterSpacing:1,
              cursor:"pointer" }}>···</button>
        )}
      </div>
      {menu && (
        <ClipActionsSheet
          target={menu}
          onClose={() => setMenu(null)}
          onRemoved={(undo) => onViewerRemoved(menu.play.id, undo)}
        />
      )}
    </div>
  );
}

/** PLA-62: the feed-style heart in the play viewer (category reels and All saved plays). */
function ViewerHeart({ play }: { play: FeedPlay }) {
  const { likedIds, pressHeart } = useLikes();
  const { requireAuth } = useSaveGate();
  const liked = clipLiked(play, likedIds);
  return (
    <button type="button" data-testid="viewer-like" aria-label={liked ? "Unlike" : "Like"}
      onClick={e => { e.stopPropagation(); const run = () => pressHeart(play); if (requireAuth && !requireAuth("like", run)) return; run(); }}
      style={{ position:"absolute", right:12, top:"50%", transform:"translateY(-50%)", zIndex:10,
        background:"none", border:"none", cursor:"pointer", display:"flex", flexDirection:"column",
        alignItems:"center", gap:5, padding:4 }}>
      <div style={{ width:48, height:48, borderRadius:"50%",
        background:"rgba(0,0,0,0.35)", backdropFilter:"blur(12px)",
        border:`1px solid ${liked ? "rgba(192,57,43,0.4)" : "rgba(255,255,255,0.12)"}`,
        display:"flex", alignItems:"center", justifyContent:"center", transition:"border-color .2s" }}>
        <IconHeart filled={liked} />
      </div>
      <span style={{ fontSize:13, fontWeight:600, color: liked ? C.red : "rgba(255,255,255,0.85)",
        letterSpacing:"-0.01em", textShadow:"0 1px 4px rgba(0,0,0,0.6)" }}>{liked ? "Liked" : "Like"}</span>
    </button>
  );
}

/** PLA-62: iOS action sheet shown when a coach taps the filled heart on a saved play. */
function UnlikeSavedSheet({ play, onClose }: { play: UserPlayItem; onClose: () => void }) {
  const toast = useToast();
  const { removePlay, restorePlay } = usePlays();
  const host = typeof document !== "undefined" ? document.getElementById("pb-sheet-host") : null;
  const node = (
    <div data-testid="unlike-sheet" role="dialog" aria-label="Remove from Playbook?" style={{ position:"absolute", inset:0, pointerEvents:"auto",
      display:"flex", flexDirection:"column", justifyContent:"flex-end", padding:"0 8px calc(8px + var(--pb-safe-bottom, env(safe-area-inset-bottom)))" }}>
      <div data-testid="unlike-sheet-backdrop" onClick={onClose}
        style={{ position:"absolute", inset:0, background:"rgba(0,0,0,0.4)", animation:"pbMenuFade .18s ease-out" }} />
      <div style={{ position:"relative", display:"flex", flexDirection:"column", gap:8, fontFamily:STEEP.sans }}>
        <div style={{ borderRadius:14, overflow:"hidden", background:"rgba(248,250,247,0.94)",
          backdropFilter:"blur(30px) saturate(180%)", WebkitBackdropFilter:"blur(30px) saturate(180%)" }}>
          <div style={{ padding:"14px 16px 12px", textAlign:"center", borderBottom:"0.5px solid rgba(11,36,20,0.16)" }}>
            <div style={{ fontSize:13, fontWeight:600, color:"rgba(11,36,20,0.6)" }}>Remove from Playbook?</div>
            <div style={{ fontSize:13, color:"rgba(11,36,20,0.6)", marginTop:3, lineHeight:1.35 }}>
              Saved plays are liked too. Unliking this play removes it from your playbook. You can undo for 5 seconds.
            </div>
          </div>
          <button type="button" data-testid="unlike-remove" onClick={() => {
            haptic("warning");
            onClose();
            const snapshot = removePlay(play.id);
            const undo = () => { haptic("light"); if (snapshot) restorePlay(snapshot); window.dispatchEvent(new CustomEvent("pb-viewer-undo", { detail: { id: play.id } })); };
            window.dispatchEvent(new CustomEvent("pb-viewer-removed", { detail: { id: play.id, undo } }));
            toast("Removed from Playbook", {
              duration: 5000,
              action: snapshot ? { label: "Undo", onPress: undo } : undefined,
            });
          }}
            style={{ width:"100%", height:56, border:"none", background:"none", cursor:"pointer",
              fontFamily:STEEP.sans, fontSize:20, color:"#D70015" }}>
            Remove from Playbook
          </button>
        </div>
        <button type="button" data-testid="unlike-cancel" onClick={() => { haptic("selection"); onClose(); }}
          style={{ width:"100%", height:56, border:"none", borderRadius:14, cursor:"pointer", background:"#fff",
            fontFamily:STEEP.sans, fontSize:20, fontWeight:600, color:"#0B2414" }}>
          Cancel
        </button>
      </div>
    </div>
  );
  return host ? createPortal(node, host) : node;
}

// ─── HOW IT WORKS ─────────────────────────────────────────────────────────────
// Explains Share → PlaySave → file it (Profile → How It Works).


const PARENT_CATS = CATEGORIES.filter(c => c.parentId === null);

// "How It Works" (Profile). Used to be a fake demo of the old categorize popup
// whose X dumped you on the Feed; now a real explainer with a way back.
function HowItWorksScreen({ navigate }: { navigate:(s:Screen)=>void }) {
  const { isDark } = useTheme();
  const T = th(isDark);
  const { addPlay } = usePlays();
  const [importOpen, setImportOpen] = useState(false);
  const steps: { title: string; body: string }[] = [
    { title: "Find a play", body: "Open a play on social media." },
    { title: "Tap Share, then PlaySave", body: "Don't see PlaySave? Scroll the app row to More and turn PlaySave on — it stays there after that." },
    { title: "File it", body: "Pick a category (or make one). The clip lands in your Playbook. Skip it and it waits in To file." },
    { title: "Find it on game day", body: "Search your plays or open a category. Clips play right in PlaySave." },
  ];
  return (
    <div data-testid="how-it-works" style={{ display:"flex", flexDirection:"column", height:"100%", background:T.bg, fontFamily:STEEP.sans }}>
      <div style={{ padding:"calc(6px + var(--pb-safe-top, env(safe-area-inset-top))) 8px 0", flexShrink:0 }}>
        <button type="button" data-testid="nav-back" aria-label="Back to Profile"
          onClick={() => navigate({ id:"profile" })}
          style={{ height:44, minWidth:44, padding:"0 8px", border:"none", background:"none", cursor:"pointer",
            display:"flex", alignItems:"center", gap:6, color:T.text, fontSize:16, fontFamily:STEEP.sans }}>
          <svg width="9" height="16" viewBox="0 0 8 14" aria-hidden="true"><path d="M7 1L1 7l6 6" stroke="currentColor" strokeWidth="1.8" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg>
          Profile
        </button>
      </div>
      <div className="hide-scrollbar" style={{ flex:1, overflowY:"auto", padding:"2px 20px 48px" }}>
        <h1 style={{ margin:"0 0 6px", fontSize:30, fontWeight:400, color:T.text, fontFamily:STEEP.serif,
          letterSpacing:"-0.03em", lineHeight:1.1 }}>How It Works</h1>
        <p style={{ margin:"0 0 18px", fontSize:15, lineHeight:1.45, color:T.textSec }}>
          Save plays from social media into PlaySave in two taps.
        </p>
        <HowItWorksVisuals />
        <ol style={{ listStyle:"none", margin:0, padding:0, background:T.card, borderRadius:16,
          boxShadow:T.cardShadow, border:`1px solid ${T.cardBorder}` }}>
          {steps.map((s, i) => (
            <li key={s.title} style={{ display:"flex", gap:14, padding:"14px 16px",
              borderBottom: i < steps.length - 1 ? `1px solid ${T.divider}` : "none" }}>
              <div aria-hidden="true" style={{ width:28, height:28, borderRadius:14, flexShrink:0, background:T.accent,
                color:T.accentFg, display:"flex", alignItems:"center", justifyContent:"center", fontSize:14, fontWeight:700 }}>{i + 1}</div>
              <div style={{ minWidth:0 }}>
                <div style={{ fontSize:16, fontWeight:600, color:T.text, marginBottom:3 }}>{s.title}</div>
                <div style={{ fontSize:14, lineHeight:1.45, color:T.textSec }}>{s.body}</div>
              </div>
            </li>
          ))}
        </ol>
        <button type="button" data-testid="hiw-paste" onClick={() => setImportOpen(true)}
          style={{ width:"100%", marginTop:20, height:50, borderRadius:14, border:"none", cursor:"pointer",
            background:T.accent, color:T.accentFg, fontSize:16, fontWeight:600, fontFamily:STEEP.sans }}>
          Paste a link instead
        </button>
        <button type="button" data-testid="hiw-playbook" onClick={() => navigate({ id:"playbook" })}
          style={{ width:"100%", marginTop:10, height:50, borderRadius:14, border:`1px solid ${T.divider}`, cursor:"pointer",
            background:"none", color:T.text, fontSize:16, fontWeight:600, fontFamily:STEEP.sans }}>
          Open my Playbook
        </button>
      </div>
      {importOpen && (
        <ImportLinkSheet onClose={() => setImportOpen(false)} onImported={(p) => { addPlay(p); setImportOpen(false); }} />
      )}
    </div>
  );
}

/** PLA-42 web mirror of the native share-bar guide: pin PlaySave once, then save from social media in one tap. */
function HowItWorksVisuals() {
  const step = useStepLoop(PIN_STEPS.length, PIN_STEP_MS);
  return (
    <div data-testid="hiw-visuals" style={{ display: "flex", flexDirection: "column", gap: 14, marginBottom: 20 }}>
      <div style={{ background: "#fff", borderRadius: 18, padding: 16, boxShadow: "0 1px 0 rgba(11,36,20,0.04), inset 0 0 0 1px rgba(11,36,20,0.08)" }}>
        <div style={{ fontSize: 13, fontWeight: 700, color: "#B84400", letterSpacing: "0.04em", textTransform: "uppercase" }}>Once: pin PlaySave up front</div>
        <div style={{ marginTop: 10 }}><PinGuideVisual step={step} width={320} height={150} /></div>
        <div style={{ marginTop: 14 }}><PinStepList step={step} compact /></div>
      </div>
      <div style={{ background: "#fff", borderRadius: 18, padding: 16, boxShadow: "0 1px 0 rgba(11,36,20,0.04), inset 0 0 0 1px rgba(11,36,20,0.08)" }}>
        <div style={{ fontSize: 13, fontWeight: 700, color: "#B84400", letterSpacing: "0.04em", textTransform: "uppercase" }}>Every time: share, tap PlaySave</div>
        <div style={{ marginTop: 10 }}><SocialShareVisual width={320} height={220} /></div>
        <div style={{ marginTop: 10, fontSize: 15, lineHeight: 1.4, color: "#0B2414" }}>On any play on social media, tap <b>Share</b>, then <b>PlaySave</b>. It sits right up front.</div>
      </div>
    </div>
  );
}

// ─── LIKED PLAYS SCREEN ───────────────────────────────────────────────────────
function LikedScreen({ navigate }: { navigate:(s:Screen)=>void }) {
  const { isDark } = useTheme();
  const { likedIds } = useLikes();
  const { plays, feed } = usePlays();
  const T = th(isDark);
  const [menu, setMenu] = useState<ClipMenuTarget | null>(null);
  const liked = allSavedPlays(plays, feed, likedIds);
  const thisScreen: Screen = { id:"liked" };
  const [filter, setFilter] = useState<GridFilter>("recent");

  const sorted = [...liked].sort((a, b) => {
    if (filter === "most-viewed") return b.views - a.views;
    return b.addedAt.getTime() - a.addedAt.getTime();
  });

  const filters: { id: GridFilter; label: string }[] = [
    { id:"recent",      label:"Recent"     },
    { id:"most-viewed", label:"Most Viewed" },
  ];

  function fmtViews(n: number) {
    return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : `${n}`;
  }

  return (
    <div style={{ display:"flex", flexDirection:"column", height:"100%", background:T.bg }}>
      <div style={{ padding:"calc(14px + var(--pb-safe-top, env(safe-area-inset-top))) 20px 0", flexShrink:0 }}>
        <button onClick={() => navigate({ id:"playbook" })} aria-label="Back"
          style={{ background:"none", border:"none", cursor:"pointer",
            padding:"4px 0 12px", display:"flex", alignItems:"center",
            gap:6, color:T.navBackText, fontSize:13 }}>
          <svg width="6" height="10" viewBox="0 0 6 10" fill="none">
            <path d="M5 1L1 5l4 4" stroke="currentColor" strokeWidth="1.5"
              strokeLinecap="round" strokeLinejoin="round"/>
          </svg>
          Playbook
        </button>
        <div style={{ display:"flex", alignItems:"flex-end",
          justifyContent:"space-between", paddingBottom:14 }}>
          <div>
            <div style={{ display:"flex", alignItems:"center", gap:8, marginBottom:3 }}>
              <svg width="18" height="16" viewBox="0 0 20 18" fill="none">
                <path d="M10 16.5S1 11 1 5.5a4.5 4.5 0 018.54-1.97L10 4l.46-.47A4.5 4.5 0 0119 5.5C19 11 10 16.5 10 16.5z"
                  fill="#FF4D4D" strokeLinejoin="round"/>
              </svg>
              <div style={{ fontSize:22, fontWeight:700, color:T.text,
                letterSpacing:"-0.025em" }}>All saved plays</div>
            </div>
            <div style={{ fontSize:12, color:T.textSec }}>
              {liked.length} clip{liked.length !== 1 ? "s" : ""}
            </div>
          </div>
          <div style={{ fontSize:11, color:T.textFaint, paddingBottom:2 }}>
            {filter === "recent" ? "Newest first" : "By views"}
          </div>
        </div>
      </div>

      <div style={{ flexShrink:0, borderTop:`0.5px solid ${T.divider}`,
        borderBottom:`0.5px solid ${T.divider}`,
        padding:"10px 16px", display:"flex", gap:8,
        background: isDark ? "rgba(0,0,0,0.6)" : "rgba(242,242,247,0.85)",
        backdropFilter:"blur(12px)" }}>
        {filters.map(f => {
          const active = filter === f.id;
          return (
            <button key={f.id} onClick={() => setFilter(f.id)}
              style={{
                border: active ? `1px solid ${T.glassBT}` : `1px solid ${T.divider}`,
                borderRadius:999, padding:"6px 14px",
                background: active ? T.glassGrad : "transparent",
                color: active ? T.text : T.textSec,
                fontSize:13, fontWeight: active ? 500 : 400,
                cursor:"pointer", transition:"all .18s ease", whiteSpace:"nowrap",
              }}>
              {f.label}
            </button>
          );
        })}
      </div>

      <div style={{ flex:1, overflowY:"auto" }} className="hide-scrollbar">
        <div style={{ display:"grid", gridTemplateColumns:"repeat(3,1fr)", gap:2 }}>
          {sorted.map(p => (
            <LibraryTile key={p.id} play={p} from={thisScreen} navigate={navigate}
              onActions={isOwnLibraryPlay(p) ? (play => setMenu({ play, from: thisScreen })) : undefined}>
              <PlaybookClipPreview play={p as FeedPlay} />
              <div style={{ position:"absolute", top:6, right:7 }}>
                <svg width="10" height="11" viewBox="0 0 10 11" fill="white" opacity={0.8}>
                  <path d="M1 1.5l8 4-8 4V1.5z"/>
                </svg>
              </div>
              {/* Heart badge — bottom-left so it does not cover the actions button */}
              <div style={{ position:"absolute", bottom:5, left:5 }}>
                <svg width="10" height="9" viewBox="0 0 20 18" fill="#FF4D4D">
                  <path d="M10 16.5S1 11 1 5.5a4.5 4.5 0 018.54-1.97L10 4l.46-.47A4.5 4.5 0 0119 5.5C19 11 10 16.5 10 16.5z"/>
                </svg>
              </div>
              {filter === "most-viewed" && (
                <div style={{ position:"absolute", bottom:0, left:0, right:0,
                  background:"linear-gradient(transparent, rgba(0,0,0,0.7))",
                  padding:"10px 5px 5px", display:"flex", alignItems:"center", gap:3 }}>
                  <span style={{ fontSize:9, fontWeight:500,
                    color:"rgba(255,255,255,0.75)",
                    fontVariantNumeric:"tabular-nums" }}>
                    {fmtViews(p.views)}
                  </span>
                </div>
              )}
            </LibraryTile>
          ))}
        </div>
      </div>
      {menu && <ClipActionsSheet target={menu} onClose={() => setMenu(null)} />}
    </div>
  );
}

// ─── Settings row ─────────────────────────────────────────────────────────────
function SettingsRow({ iconBg, iconEl, label, value, last = false, onPress }:
  { iconBg:string; iconEl:React.ReactNode; label:string; value?:string;
    last?:boolean; onPress?:()=>void }) {
  const { isDark } = useTheme();
  const T = th(isDark);
  return (
    <>
      <PressRow onClick={onPress ?? (() => {})} ariaLabel={value ? `${label}, ${value}` : label}>
        <div style={{ display:"flex", alignItems:"center", gap:12,
          padding:"11px 16px", minHeight:44 }}>
          <div style={{ width:30, height:30, borderRadius:8, background:iconBg,
            border:`1px solid ${T.glassBT}`,
            display:"flex", alignItems:"center", justifyContent:"center", flexShrink:0 }}>
            {iconEl}
          </div>
          <span style={{ flex:1, fontSize:15, color:T.text }}>{label}</span>
          {value && (
            <span style={{ fontSize:15, color:T.textSec, marginRight:6 }}>{value}</span>
          )}
          <svg width="6" height="10" viewBox="0 0 6 10" fill="none">
            <path d="M1 1l4 4-4 4" stroke={T.textFaint}
              strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"/>
          </svg>
        </div>
      </PressRow>
      {!last && (
        <div style={{ height:0.5, background:T.divider, marginLeft:58 }} />
      )}
    </>
  );
}

/** Settings → Your name: what PlaySave calls the coach ("Coach Will"). */
function CoachNameGroup() {
  const { isDark } = useTheme();
  const T = th(isDark);
  const toast = useToast();
  const { name, label } = useCoachName();
  const [draft, setDraft] = useState(name);
  useEffect(() => { setDraft(name); }, [name]);
  const save = () => {
    const before = getCoachName();
    const n = setCoachName(draft);
    setDraft(n);
    if (n !== before) { void pushCoachNameToAccount(); toast(n ? `We'll call you ${coachLabel(n)}` : "We'll call you Coach"); }
  };
  return (
    <SettingsGroup label="Your name">
      <div style={{ display:"flex", alignItems:"center", gap:12, padding:"8px 16px", minHeight:48 }}>
        <span style={{ fontSize:15, color:T.text, flexShrink:0 }}>Coach</span>
        <input data-testid="coach-name-input" value={draft} maxLength={24} placeholder="Your first name"
          autoCapitalize="words" autoCorrect="off" enterKeyHint="done" aria-label="Your name"
          onChange={e => setDraft(e.target.value)} onBlur={save}
          onKeyDown={e => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
          style={{ flex:1, minWidth:0, height:36, border:"none", outline:"none", background:"transparent", textAlign:"right",
            fontSize: 16, color:T.textSec, fontFamily:STEEP.sans }} />
      </div>
      <div style={{ padding:"0 16px 10px", fontSize:12, color:T.textFaint }}>PlaySave will call you {label}.</div>
    </SettingsGroup>
  );
}

function NotificationsGroup() {
  const toast = useToast();
  const { label: coachL } = useCoachName();
  const [status, setStatus] = useState<PushStatus>("unavailable");
  const [prefs, setPrefs] = useState<NotificationPrefs>(DEFAULT_PREFS);
  useEffect(() => onPushStatus(setStatus), []);
  useEffect(() => { void loadPrefs().then(setPrefs).catch(() => {}); }, []);
  if (status === "unavailable") return null;
  const enabled = status === "authorized" || status === "provisional";
  const flip = (k: keyof NotificationPrefs) => {
    const cur = k === "highlights" ? prefs.highlights !== false : !!prefs[k];
    const next = { ...prefs, [k]: !cur };
    if (k === "highlights" && cur) { try { trackHighlightOptOut("toggle_off"); } catch { /* ignore */ } }
    setPrefs(next);
    void savePrefs(next, k).catch(() => toast("Couldn't save. Try again."));
  };
  const bell = (c: string) => (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
      <path d="M3 10V6.5a4 4 0 018 0V10l1 1.5H2L3 10z" stroke={c} strokeWidth="1.4" strokeLinejoin="round"/>
      <path d="M5.5 12.5a1.5 1.5 0 003 0" stroke={c} strokeWidth="1.4" strokeLinecap="round"/>
    </svg>
  );
  return (
    <SettingsGroup label="Notifications">
      {!enabled ? (
        <SettingsRow iconBg="rgba(255,154,60,0.18)" iconEl={bell("#ff9a3c")} last
          label="Push Notifications" value={status === "denied" ? "Off in Settings" : "Turn on"}
          onPress={() => { if (status === "denied") NativeBridge.openSettings(); else { void recordHighlightConsent().then(() => loadPrefs()).then(setPrefs).catch(() => {}); NativeBridge.requestPush(); } }} />
      ) : (
        <>
          <SettingsRow iconBg="rgba(76,217,100,0.18)" iconEl={bell("#4cd964")}
            label="Saved clips" value={prefs.saves ? "On" : "Off"} onPress={() => flip("saves")} />
          <SettingsRow iconBg="rgba(92,156,255,0.18)" iconEl={bell("#5c9cff")}
            label="New plays in feed" value={prefs.feed ? "On" : "Off"} onPress={() => flip("feed")} />
          <SettingsRow iconBg="rgba(181,107,255,0.18)" iconEl={bell("#b56bff")}
            label="PlaySave updates" value={prefs.updates ? "On" : "Off"} onPress={() => flip("updates")} />
          <SettingsRow iconBg="rgba(255,154,60,0.18)" iconEl={bell("#ff9a3c")} last
            label="Play highlights" value={prefs.highlights !== false ? "On" : "Off"} onPress={() => flip("highlights")} />
        </>
      )}
      <div style={{ padding:"2px 16px 10px", fontSize:12, color:"rgba(128,128,128,0.9)" }}>
        {coachL}, we'll tell you when a play is saved and when your staff adds a play. {enabled ? (prefs.highlights ? 'Play highlights is on: PlaySave sends' : 'If you turn on Play highlights, PlaySave also sends') : 'By turning on Push Notifications, you agree that PlaySave can also send you'} up to 3 play highlights a day: featured plays from the feed. Turn any of these off here anytime.
      </div>
    </SettingsGroup>
  );
}

function SettingsGroup({ label, children }:
  { label?:string; children:React.ReactNode }) {
  const { isDark } = useTheme();
  const T = th(isDark);
  return (
    <div style={{ marginBottom:20 }}>
      {label && (
        <div style={{ fontSize:11, fontWeight:500,
          color:T.sectionLabel,
          letterSpacing:"0.06em", textTransform:"uppercase",
          padding:"0 4px 7px" }}>{label}</div>
      )}
      <div style={{
        background: T.card,
        border:`1px solid ${T.cardBorder}`,
        boxShadow: T.cardShadow,
        borderRadius:20, overflow:"hidden"
      }}>
        {children}
      </div>
    </div>
  );
}

// ─── PROFILE SCREEN ───────────────────────────────────────────────────────────

/** Selectable pill, matching the category chips in the share extension. */
function Chip({ label, color, active, onClick }: {
  label: string; color: string; active: boolean; onClick: () => void;
}) {
  const { isDark } = useTheme();
  const T = th(isDark);
  return (
    <button onClick={onClick}
      style={{
        background: active ? color : (isDark ? "rgba(255,255,255,0.06)" : STEEP.fog),
        border: `1px solid ${active ? color : (isDark ? "rgba(255,255,255,0.10)" : "rgba(0,0,0,0.07)")}`,
        borderRadius: 999,
        padding: "8px 15px",
        cursor: "pointer",
        fontSize: 14,
        fontWeight: active ? 600 : 400,
        color: active ? STEEP.white : T.textSec,
        letterSpacing: "-0.008em",
        fontFamily: STEEP.sans,
        transition: "all .15s ease",
        boxShadow: active ? STEEP.cardShadow : "none",
      }}>
      {label}
    </button>
  );
}

// ─── Import a link → categorize → add to feed & playbook ──────────────────────
// Small video preview of the clip being imported, so the user can see exactly
// which play they're categorizing (falls back to a gradient if it can't stream).
function ImportClipPreview({ url, platformLabel, shortUrl }:
  { url: string; platformLabel: string; shortUrl: string }) {
  const { isDark } = useTheme();
  const T = th(isDark);
  const platform = detectPlatform(url);
  const play = useMemo(() => ({
    id: "import-preview",
    categoryId: "",
    title: "",
    platform,
    sourceUrl: url,
    savedAt: null as string | null,
    liked: false,
    views: 0,
    addedAt: new Date(),
    gradient: ["#1a2440", "#0d0d0f"] as string[],
  }), [url, platform]);
  const rawStream = useTwitterAutoplay(play as unknown as FeedPlay, true);
  const [relay, setRelay] = useState<string | null>(null);
  useEffect(() => { setRelay(null); }, [url]);
  const streamSrc = relay || rawStream;
  const embedUrl = !streamSrc ? officialEmbedUrl(play as unknown as FeedPlay) : null;
  const videoRef = useRef<HTMLVideoElement>(null);

  return (
    <div style={{ margin:"14px 20px 0" }}>
      <div style={{ position:"relative", width:"100%", height:190, borderRadius:14,
        overflow:"hidden", background:"#000",
        border:`1px solid ${isDark ? "rgba(255,255,255,0.10)" : "rgba(0,0,0,0.08)"}` }}>
        <PlayMediaBackdrop play={play as unknown as FeedPlay} />
        {streamSrc && (
          <NativeClipVideo src={streamSrc} isActive={true} paused={false} videoRef={videoRef}
            onFailed={() => { if (!relay && rawStream && isTwimgDirect(rawStream)) { directBlocked = true; setRelay(proxiedVideoUrl(rawStream)); } }} />
        )}
        {!streamSrc && embedUrl && (
          <OfficialEmbedPlayer embedUrl={embedUrl} isActive={true} />
        )}
        {/* Platform badge overlay */}
        <div style={{ position:"absolute", top:8, left:8, display:"flex", alignItems:"center",
          gap:6, padding:"4px 9px", borderRadius:99, zIndex: 2,
          background:"rgba(0,0,0,0.55)", backdropFilter:"blur(6px)" }}>
          <div style={{ width:14, height:14, borderRadius:"50%", background:"#2fae6a",
            display:"flex", alignItems:"center", justifyContent:"center" }}>
            <svg width="8" height="6" viewBox="0 0 13 11" fill="none">
              <path d="M1 5.5l3.5 3.5L12 1.5" stroke="#fff" strokeWidth="2.6"
                strokeLinecap="round" strokeLinejoin="round"/>
            </svg>
          </div>
          <span style={{ fontSize:11, fontWeight:600, color:"#fff" }}>{platformLabel}</span>
        </div>
      </div>
      <div style={{ fontSize:11, color: T.textFaint, marginTop:6, paddingLeft:2,
        overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap" }}>
        {shortUrl}
      </div>
    </div>
  );
}

function ImportLinkSheet({ onClose, onImported, initialUrl, prefillUrl, mandatory }:
  { onClose: () => void; onImported: (p: UserPlayItem) => void;
    initialUrl?: string; prefillUrl?: string; mandatory?: boolean }) {
  const { markLiked } = useLikes();
  const { isDark } = useTheme();
  const T = th(isDark);
  // When a link is shared in (initialUrl), skip straight to the questions step.
  const [step, setStep]         = useState<"paste" | "questions" | "done">(initialUrl ? "questions" : "paste");
  const [url, setUrl]           = useState(initialUrl || prefillUrl || "");
  const [title, setTitle]       = useState("");
  const [parentId, setParentId] = useState<string>("");
  const [subId, setSubId]       = useState<string>("");
  const [saving, setSaving]     = useState(false);
  const [importErr, setImportErr] = useState<string | null>(null);

  const parents    = CATEGORIES.filter(c => c.parentId === null);
  const subs       = parentId ? CATEGORIES.filter(c => c.parentId === parentId) : [];
  const selectedId = subId !== "" ? subId : parentId;
  const { tryConsumeSave } = useSaveGate();
  const { plays: library } = usePlays();
  const { activeStaff, saveToStaff } = useStaff();
  const toast = useToast();
  const { openPicker } = usePicker();
  const handedOff = useRef(false);
  // Categorizing happens in the one shared picker (same as share + feed save).
  useEffect(() => {
    if (step !== "questions" || handedOff.current) return;
    handedOff.current = true;
    let sourceUrl = url.trim();
    try { sourceUrl = canonicalizeSourceUrl(sourceUrl); } catch { /* keep raw */ }
    if (library.some(p => !SAMPLE_IDS.has(p.id) && p.sourceUrl === sourceUrl && !isInboxPlay(p))) {
      toast("That clip is already in your playbook");
      onClose();
      return;
    }
    const preview = { ...makeUncategorizedPlay(sourceUrl), title: title.trim() || "New shared clip" };
    openPicker({ mode: "save", plays: [preview],
      onPick: async (_p, cat, dest = "personal") => {
        if (!tryConsumeSave()) return { ok: false };
        const wantPersonal = dest === "personal" || dest === "both" || !activeStaff;
        const wantStaff = (dest === "staff" || dest === "both") && !!activeStaff;
        const play: UserPlayItem = { ...makeCategorizedPlay(sourceUrl, cat.id, cat.name),
          title: (title.trim() || `${cat.name} clip`).slice(0, 120) };
        if (wantPersonal) {
          const remote = await ingestPlayToAccount(sourceUrl, null, play.title, cat.name);
          if (remote.limitReached) return { ok: false };
          if (!remote.ok && remote.error !== "Not signed in") return { ok: false, error: saveErrorMessage(remote.error) };
          onImported(play);
        }
        if (wantStaff && activeStaff) {
          const staffRes = await saveToStaff({
            staffId: activeStaff.id,
            sourceUrl,
            title: play.title,
            categoryId: cat.id,
            categoryName: cat.name,
            sourcePlatform: play.platform,
          });
          if (staffRes.limitReached) return { ok: false };
          if (!staffRes.ok) return { ok: false, error: saveErrorMessage(staffRes.error) };
        }
        markLiked(sourceUrl); // PLA-62
        trackClipSaved("paste_link", cat);
        return { ok: true, undo: wantPersonal ? () => window.dispatchEvent(new CustomEvent("pb-remove-play", { detail: { id: play.id } })) : undefined };
      } });
    onClose();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);
  const looksLikeUrl = /^https?:\/\/.+\..+/i.test(url.trim());
  // Only links PlaySave can actually play — any other URL used to be accepted
  // and filed as an "Instagram" clip that could never load.
  const urlOk      = looksLikeUrl && isSupportedClipUrl(url.trim());
  // Sub-category is optional — a play with only a top-level pick files under it.
  const canSave    = parentId !== "";
  const platform   = detectPlatform(url.trim());
  const platformLabel = platform === "twitter" ? "X / Twitter"
    : platform === "tiktok" ? "TikTok"
    : platform === "facebook" ? "Facebook"
    : "Instagram";
  const prettyUrl  = url.trim().replace(/^https?:\/\//i, "").replace(/\/$/, "");
  const shortUrl   = prettyUrl.length > 40 ? prettyUrl.slice(0, 40) + "…" : prettyUrl;
  const OK         = "#2fae6a";

  const sheetBg   = isDark ? "#111114" : STEEP.white;
  const handleCol = isDark ? "rgba(255,255,255,0.18)" : "rgba(0,0,0,0.13)";
  const inputBg   = isDark ? "rgba(255,255,255,0.06)" : STEEP.fog;
  const inputBdr  = isDark ? "rgba(255,255,255,0.10)" : "rgba(0,0,0,0.08)";

  const fieldStyle: React.CSSProperties = {
    width:"100%", padding:"13px 16px", borderRadius:12,
    background: inputBg, border:`1px solid ${inputBdr}`,
    color: T.text, fontSize:15, fontFamily: STEEP.sans, outline:"none",
  };
  const selectStyle: React.CSSProperties = {
    ...fieldStyle, cursor:"pointer", appearance:"none", WebkitAppearance:"none",
    backgroundImage:`url("data:image/svg+xml,%3Csvg width='12' height='8' viewBox='0 0 12 8' fill='none' xmlns='http://www.w3.org/2000/svg'%3E%3Cpath d='M1 1l5 5 5-5' stroke='${isDark ? "%23ffffff66" : "%2377808666"}' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E")`,
    backgroundRepeat:"no-repeat", backgroundPosition:"right 14px center",
  };
  const labelStyle: React.CSSProperties = {
    fontSize:11, fontWeight:600, color: T.textFaint,
    letterSpacing:"0.07em", marginBottom:7,
  };
  const primaryBtn = (label: string, onClick: () => void, enabled: boolean) => (
    <button onClick={onClick} disabled={!enabled}
      style={{ width:"100%", border:"none", borderRadius:14, padding:"15px",
        background: enabled ? STEEP.ink : (isDark ? "rgba(255,255,255,0.07)" : STEEP.fog),
        color: enabled ? STEEP.white : T.textFaint,
        fontWeight:600, fontSize:15, cursor: enabled ? "pointer" : "default",
        fontFamily: STEEP.sans }}>
      {label}
    </button>
  );

  function handleParentChange(val: string) { setParentId(val); setSubId(""); }

  async function pasteFromClipboard() {
    try {
      const text = await navigator.clipboard.readText();
      if (text) setUrl(text.trim());
    } catch { /* clipboard blocked — user can paste manually into the field */ }
  }

  async function save() {
    if (!canSave || step !== "questions" || saving) return;
    let sourceUrl = url.trim();
    try { sourceUrl = canonicalizeSourceUrl(sourceUrl); } catch { /* keep raw */ }
    if (library.some(p => !SAMPLE_IDS.has(p.id) && p.sourceUrl === sourceUrl && !isInboxPlay(p))) {
      toast("That clip is already in your playbook");
      onClose();
      return;
    }
    // Same 5-free-saves gate as every other save path (import used to skip it).
    if (!tryConsumeSave()) { onClose(); return; }
    const catName = CATEGORIES.find(c => c.id === selectedId)?.name ?? "Playbook";
    const play: UserPlayItem = {
      id: `user-${Date.now()}`,
      categoryId: selectedId,
      title: (title.trim() || `${catName} clip`).slice(0, 120),
      platform,
      sourceUrl,
      savedAt: catName,
      liked: false,
      views: 0,
      addedAt: new Date(),
      gradient: ["#1a2440", "#0d0d0f"],
    };
    setSaving(true);
    setImportErr(null);
    try {
      const remote = await ingestPlayToAccount(sourceUrl, null, play.title, catName);
      if (remote.limitReached) { onClose(); return; }
      if (!remote.ok && remote.error !== "Not signed in") {
        setImportErr(saveErrorMessage(remote.error));
        return;
      }
      onImported(play);
      markLiked(sourceUrl);
      trackClipSaved("paste_link", CATEGORIES.find(c => c.id === selectedId));
      setStep("done");
      setTimeout(onClose, 1100);
    } catch {
      setImportErr("Couldn't save — try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <div onClick={mandatory ? undefined : onClose} style={{ position:"absolute", inset:0,
        background: isDark ? "rgba(0,0,0,0.55)" : "rgba(23,25,28,0.35)",
        backdropFilter:"blur(4px)", zIndex:60 }} />

      <div style={{ position:"absolute", bottom:0, left:0, right:0, zIndex:61,
        background: sheetBg, borderRadius:"22px 22px 0 0",
        boxShadow: isDark ? "0 -4px 32px rgba(0,0,0,0.55)" : "0 -2px 24px rgba(23,25,28,0.10)",
        maxHeight:"calc(100dvh - 24px)",
        display:"flex", flexDirection:"column", fontFamily: STEEP.sans,
        animation:"slideUp .26s cubic-bezier(0.34,1.1,0.64,1)" }}>
        <style>{`@keyframes slideUp{from{transform:translateY(100%);opacity:0}to{transform:translateY(0);opacity:1}}`}</style>

        {/* Handle */}
        <div style={{ display:"flex", justifyContent:"center", padding:"10px 0 6px" }}>
          <div style={{ width:32, height:4, borderRadius:99, background: handleCol }} />
        </div>

        {/* Explicit close — hidden for mandatory (share) sheets */}
        {step !== "done" && !mandatory && (
          <button onClick={onClose} aria-label="Close"
            style={{ position:"absolute", top:14, right:16, width:30, height:30,
              borderRadius:"50%", border:"none", cursor:"pointer", zIndex:2,
              background: isDark ? "rgba(255,255,255,0.08)" : STEEP.fog,
              display:"flex", alignItems:"center", justifyContent:"center" }}>
            <svg width="11" height="11" viewBox="0 0 11 11" fill="none">
              <path d="M1 1l9 9M10 1l-9 9" stroke={T.textSec}
                strokeWidth="1.6" strokeLinecap="round"/>
            </svg>
          </button>
        )}

        {/* Scrollable body so the sheet always fits the screen */}
        <div style={{ overflowY:"auto",
          WebkitOverflowScrolling:"touch" as any,
          paddingBottom:"calc(28px + var(--pb-safe-bottom, env(safe-area-inset-bottom)))" }}>

        {/* ── Step: paste the link ─────────────────────────────────────── */}
        {step === "paste" && (
          <>
            <div style={{ padding:"6px 20px 16px", borderBottom:`1px solid ${T.divider}` }}>
              <div style={{ fontFamily: STEEP.serif, fontSize:18, fontWeight:500,
                color: T.text, letterSpacing:"-0.01em" }}>Import a link</div>
              <div style={{ fontSize:13, color: T.textFaint, marginTop:3 }}>
                Paste an X, Instagram, TikTok or Facebook link to a football clip.
              </div>
            </div>

            <div style={{ padding:"18px 20px 4px", display:"flex",
              flexDirection:"column", gap:12 }}>
              <div>
                <div style={labelStyle}>LINK</div>
                <div style={{ display:"flex", gap:8 }}>
                  <input value={url} onChange={e => setUrl(e.target.value)}
                    placeholder="https://x.com/…" autoCapitalize="none" autoCorrect="off"
                    spellCheck={false} inputMode="url" enterKeyHint="go"
                    style={{ ...fieldStyle, flex:1, minWidth:0 }} />
                  <button onClick={pasteFromClipboard}
                    style={{ padding:"0 16px", borderRadius:12, flexShrink:0,
                      border:"none", background: STEEP.ink, color: STEEP.white,
                      fontSize:13, fontWeight:600, cursor:"pointer", fontFamily: STEEP.sans }}>
                    Paste
                  </button>
                </div>
              </div>

              {/* Visual confirmation once a valid link is present */}
              {urlOk && (
                <div style={{ display:"flex", alignItems:"center", gap:12,
                  padding:"12px 14px", borderRadius:12,
                  background: isDark ? "rgba(47,174,106,0.12)" : "rgba(47,174,106,0.10)",
                  border:`1px solid ${isDark ? "rgba(47,174,106,0.35)" : "rgba(47,174,106,0.30)"}`,
                  animation:"toastIn .2s ease" }}>
                  <div style={{ width:26, height:26, borderRadius:"50%", flexShrink:0,
                    background: OK, display:"flex", alignItems:"center", justifyContent:"center" }}>
                    <svg width="13" height="11" viewBox="0 0 13 11" fill="none">
                      <path d="M1 5.5l3.5 3.5L12 1.5" stroke="#fff" strokeWidth="2"
                        strokeLinecap="round" strokeLinejoin="round"/>
                    </svg>
                  </div>
                  <div style={{ minWidth:0 }}>
                    <div style={{ fontSize:14, fontWeight:600, color: T.text }}>
                      Link captured
                    </div>
                    <div style={{ fontSize:12, color: T.textSec,
                      overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap" }}>
                      {platformLabel} · {shortUrl}
                    </div>
                  </div>
                </div>
              )}
            </div>

            {looksLikeUrl && !urlOk && (
              <div style={{ padding:"10px 20px 0", fontSize:12, color: T.textFaint }}>
                PlaySave can import links from X, Instagram, TikTok and Facebook.
              </div>
            )}
            <div style={{ padding:"16px 20px 0" }}>
              {primaryBtn("Continue", () => setStep("questions"), urlOk)}
            </div>
          </>
        )}

        {/* ── Step: categorize (the 3 questions) ───────────────────────── */}
        {/* ── Step: success ────────────────────────────────────────────── */}
        {step === "done" && (
          <div style={{ display:"flex", flexDirection:"column", alignItems:"center",
            gap:12, padding:"28px 24px 20px" }}>
            <div style={{ width:52, height:52, borderRadius:"50%",
              background:"rgba(47,174,106,0.16)",
              display:"flex", alignItems:"center", justifyContent:"center" }}>
              <svg width="22" height="18" viewBox="0 0 24 20" fill="none">
                <path d="M2 10l7 7L22 2" stroke={OK} strokeWidth="2.5"
                  strokeLinecap="round" strokeLinejoin="round"/>
              </svg>
            </div>
            <div style={{ fontFamily: STEEP.serif, fontSize:18, fontWeight:500, color: T.text }}>
              Added to your feed
            </div>
          </div>
        )}
        </div>
      </div>
    </>
  );
}

function ProfileScreen({ onSignOut, onDeleteAccount, onHowItWorks }: {
  onSignOut:()=>void;
  onDeleteAccount:()=>Promise<void> | void;
  onHowItWorks:()=>void;
}) {
  const { isDark, toggleTheme } = useTheme();
  const { addPlay } = usePlays();
  const [importOpen, setImportOpen] = useState(false);
  const toast = useToast();
  const T = th(isDark);
  const { isPro = false, savedCount = 0, openUpgrade, authed = false, requireAuth } = useSaveGate();
  const [promoOpen, setPromoOpen] = useState(false);
  const [promoCode, setPromoCode] = useState("");
  const [accountEmail, setAccountEmail] = useState<string>("");
  const { label: coachL } = useCoachName();
  useEffect(() => {
    void supabase.auth.getUser().then(({ data }) => {
      const e = data.user?.email ?? "";
      setAccountEmail(/privaterelay\.appleid\.com$/i.test(e) ? "Signed in with Apple" : e);
    });
  }, []);
  // Show the outcome of "Restore Purchases" (native posts pb-purchase-result).
  useEffect(() => {
    const onResult = (e: Event) => {
      const d = (e as CustomEvent<{ success?: boolean; plan?: string }>).detail;
      if (d?.plan !== "restore") return;
      toast(d.success ? "Subscription restored ✓" : "No active subscription found for this Apple ID");
    };
    window.addEventListener("pb-purchase-result", onResult as EventListener);
    return () => window.removeEventListener("pb-purchase-result", onResult as EventListener);
  }, [toast]);
  const [titleCollapsed, setTitleCollapsed]   = useState(false);
  const [signOutConfirm, setSignOutConfirm]   = useState(false);
  const [deleteStep, setDeleteStep]           = useState<0|1|2>(0); // 0=hidden 1=confirm 2=typed
  const [deleting, setDeleting]               = useState(false);
  const [deleteError, setDeleteError]         = useState<string | null>(null);

  const planColor = C.accent;

  function chevron() {
    return (
      <svg width="6" height="10" viewBox="0 0 6 10" fill="none">
        <path d="M1 1l4 4-4 4" stroke={T.textFaint} strokeWidth="1.6"
          strokeLinecap="round" strokeLinejoin="round"/>
      </svg>
    );
  }

  return (
    <div data-testid="profile-screen" style={{ display:"flex", flexDirection:"column", height:"100%",
      background:T.bg2, overflow:"hidden",
      // Native, not web: no text selection / callouts, no pinch or double-tap zoom.
      WebkitUserSelect:"none", userSelect:"none", WebkitTouchCallout:"none", touchAction:"pan-y",
      // Lift the whole screen above the floating tab bar (zIndex 20) while the
      // import sheet is open, so the sheet sits on top and taps reach it.
      position:"relative", zIndex: importOpen ? 50 : undefined }}>
      {/* Compact nav bar (UINavigationBar): fades in once the large title has scrolled away. */}
      <div data-testid="profile-compact-title" aria-hidden="true"
        style={{ position:"absolute", top:0, left:0, right:0, zIndex:3,
          paddingTop:"var(--pb-safe-top, env(safe-area-inset-top))", height:"calc(44px + var(--pb-safe-top, env(safe-area-inset-top)))",
          boxSizing:"border-box", display:"flex", alignItems:"center", justifyContent:"center",
          background: isDark ? "rgba(18,19,22,0.94)" : "rgba(243,248,241,0.94)",
          backdropFilter:"saturate(180%) blur(20px)", WebkitBackdropFilter:"saturate(180%) blur(20px)",
          borderBottom:`0.5px solid ${T.divider}`,
          opacity: titleCollapsed ? 1 : 0, transition:"opacity .18s ease", pointerEvents:"none" }}>
        <span style={{ fontSize:17, fontWeight:600, letterSpacing:"-0.02em", color:T.text }}>Profile</span>
      </div>
      <div data-testid="profile-scroll" className="hide-scrollbar"
        onScroll={e => setTitleCollapsed(e.currentTarget.scrollTop > 40)}
        style={{ flex:1, overflowY:"auto", paddingBottom:100,
          // The list may rubber-band like any iOS list, but never drags the page
          // (or the screen behind it) with it.
          overscrollBehaviorY:"contain", WebkitOverflowScrolling:"touch" }}>

        {/* ── Large title (UINavigationBar prefersLargeTitles) ──────────── */}
        <div style={{ padding:"calc(var(--pb-safe-top, env(safe-area-inset-top)) + 6px) 20px 0" }}>
          <h1 data-testid="profile-large-title"
            style={{ margin:0, fontSize:34, lineHeight:"41px", fontWeight:700,
              letterSpacing:"-0.02em", color:T.text, fontFamily:STEEP.sans }}>Profile</h1>
        </div>

        {/* ── Avatar + identity ─────────────────────────────────────────── */}
        <div style={{ display:"flex", flexDirection:"column", alignItems:"center",
          padding:"14px 20px 24px", gap:10,
          borderBottom:`1px solid ${T.divider}` }}>
          <div data-testid="profile-avatar" style={{ width:80, height:80, borderRadius:"50%",
            background: isDark
              ? "linear-gradient(145deg, rgba(255,255,255,0.10), rgba(255,255,255,0.04))"
              : STEEP.skyWash,
            border:`1px solid ${isDark ? "rgba(255,255,255,0.12)" : "rgba(93,130,200,0.20)"}`,
            display:"flex", alignItems:"center", justifyContent:"center",
            marginBottom:4,
            boxShadow: isDark ? "0 4px 24px rgba(0,0,0,0.5)" : STEEP.cardShadow }}>
            <svg width="36" height="36" viewBox="0 0 36 36" fill="none">
              <circle cx="18" cy="13" r="7" fill={isDark ? "rgba(255,255,255,0.55)" : STEEP.graphite}/>
              <path d="M4 34c0-7.732 6.268-14 14-14s14 6.268 14 14"
                fill={isDark ? "rgba(255,255,255,0.55)" : STEEP.graphite}/>
            </svg>
          </div>
          <div style={{ fontSize:20, fontWeight:400, color:T.text,
            fontFamily:STEEP.serif, letterSpacing:"-0.02em" }} className="ph-mask" data-testid="profile-coach-name">{coachL}</div>
          <div className="ph-mask" style={{ fontSize:13, color:T.textFaint, letterSpacing:"-0.009em" }}>{accountEmail}</div>
        </div>

        <div style={{ padding:"0 16px" }}>

          {!authed && (
            <div style={{ marginBottom: 18 }}>
              <button
                type="button"
                data-testid="profile-signin-btn"
                onClick={() => { haptic("medium"); requireAuth?.("profile"); }}
                style={{
                  width: "100%", height: 50, borderRadius: 14, border: "none",
                  background: STEEP.orange, color: "#fff", fontSize: 16, fontWeight: 600,
                  fontFamily: STEEP.sans, cursor: "pointer",
                }}
              >
                Sign up or log in
              </button>
            </div>
          )}

          <CoachNameGroup />

          {/* ── Plan ──────────────────────────────────────────────────────── */}
          <SettingsGroup label="Plan">
            <PressRow onClick={() => {
              // Pro: Apple's own subscription management (change plan / cancel).
              if (isPro) {
                if (NativeBridge.available) NativeBridge.manageSubscriptions();
                else openExternal("https://apps.apple.com/account/subscriptions");
              }
              else openUpgrade?.();
            }}>
              <div style={{ display:"flex", alignItems:"center", gap:12,
                padding:"11px 16px", minHeight:44 }}>
                <div style={{ width:30, height:30, borderRadius:8,
                  background: isDark ? `${planColor}22` : `${planColor}15`,
                  border:`1px solid ${T.divider}`,
                  display:"flex", alignItems:"center", justifyContent:"center", flexShrink:0 }}>
                  <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
                    <path d="M2 11L5 2l3 6 2-3 2 6" stroke={planColor} strokeWidth="1.5"
                      strokeLinecap="round" strokeLinejoin="round"/>
                  </svg>
                </div>
                <div style={{ flex:1, minWidth:0 }}>
                  <div style={{ fontSize:15, color:T.text }}>{isPro ? "Unlimited" : "Free"}</div>
                  <div style={{ fontSize:11, color:T.textSec, marginTop:2 }}>
                    {isPro ? "Unlimited playbook saves"
                      : `${Math.min(savedCount, FREE_SAVE_LIMIT)} of ${FREE_SAVE_LIMIT} free saves or shares used`}
                  </div>
                </div>
                {isPro ? (
                  <span style={{ fontSize:13, color:planColor, fontWeight:500 }}>Manage</span>
                ) : (
                  <div style={{ background:STEEP.ink, borderRadius:999, padding:"5px 12px" }}>
                    <span style={{ fontSize:12, fontWeight:500, color:"#fff" }}>Upgrade</span>
                  </div>
                )}
              </div>
            </PressRow>
            <SettingsRow
              onPress={() => { haptic("selection"); setPromoOpen(v => !v); }}
              iconBg="rgba(184,68,0,0.14)"
              label="Redeem promo code"
              last={!promoOpen}
              iconEl={<svg width="14" height="14" viewBox="0 0 14 14" fill="none">
                <path d="M2 5.5A1.5 1.5 0 013.5 4h7A1.5 1.5 0 0112 5.5v3A1.5 1.5 0 0110.5 10h-7A1.5 1.5 0 012 8.5v-3z" stroke={STEEP.orange} strokeWidth="1.4" />
                <path d="M5 7h4" stroke={STEEP.orange} strokeWidth="1.4" strokeLinecap="round" />
              </svg>}
            />
            {promoOpen && (
              <div data-testid="profile-promo-box" style={{ padding: "8px 16px 14px", display: "flex", gap: 8 }}>
                <input
                  data-testid="profile-promo-input"
                  type="text"
                  value={promoCode}
                  maxLength={24}
                  placeholder="Enter code"
                  onChange={(e) => { typingHaptic(); setPromoCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "")); }}
                  style={{
                    flex: 1, height: 44, padding: "0 12px", borderRadius: 10,
                    border: `1px solid ${T.divider}`, background: T.bg, color: T.text,
                    fontSize: 16, fontFamily: STEEP.sans, outline: "none",
                  }}
                />
                <button
                  type="button"
                  data-testid="profile-promo-apply"
                  disabled={!promoCode.trim()}
                  onClick={() => {
                    const c = promoCode.trim().toUpperCase();
                    if (!c) return;
                    haptic("medium");
                    track("promo_code_applied", { code: c, source: "profile" });
                    openExternal(offerCodeRedeemUrl(c));
                  }}
                  style={{
                    height: 44, padding: "0 14px", borderRadius: 10, border: "none",
                    background: STEEP.ink, color: "#fff", fontSize: 15, fontWeight: 600,
                    opacity: promoCode.trim() ? 1 : 0.4, cursor: "pointer",
                  }}
                >
                  Apply
                </button>
              </div>
            )}
          </SettingsGroup>

          {/* ── Library ───────────────────────────────────────────────────── */}
          <ShareSetupGroup Group={SettingsGroup} Row={SettingsRow} onHowItWorks={onHowItWorks} />

          <SettingsGroup label="Library">
            <SettingsRow onPress={onHowItWorks}
              iconBg="rgba(92,156,255,0.18)" label="How to save clips"
              iconEl={<svg width="14" height="14" viewBox="0 0 14 14" fill="none">
                <circle cx="7" cy="7" r="6" stroke="#5c9cff" strokeWidth="1.4"/>
                <path d="M7 9.5V7M7 4.5v.5" stroke="#5c9cff" strokeWidth="1.6" strokeLinecap="round"/>
              </svg>}
            />
            <SettingsRow onPress={() => setImportOpen(true)}
              iconBg="rgba(76,217,100,0.18)" label="Sharing & Import"
              iconEl={<svg width="15" height="15" viewBox="0 0 15 15" fill="none">
                <path d="M7.5 1v9M3 5l4.5-4L12 5" stroke="#4cd964" strokeWidth="1.6"
                  strokeLinecap="round" strokeLinejoin="round"/>
                <path d="M1 11v2a1 1 0 001 1h11a1 1 0 001-1v-2"
                  stroke="#4cd964" strokeWidth="1.6" strokeLinecap="round"/>
              </svg>}
            />

          </SettingsGroup>

          <NotificationsGroup />

          {/* ── Appearance ────────────────────────────────────────────────── */}
          <SettingsGroup label="Appearance">
            <SettingsRow
              iconBg="rgba(181,107,255,0.18)"
              label="Theme"
              value={isDark ? "Dark" : "Light"}
              last
              onPress={toggleTheme}
              iconEl={isDark
                ? <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
                    <path d="M12.5 9A6 6 0 015 1.5a6 6 0 100 11 6 6 0 007.5-3.5z"
                      stroke="#b56bff" strokeWidth="1.5" strokeLinejoin="round"/>
                  </svg>
                : <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
                    <circle cx="7" cy="7" r="3" stroke="#b56bff" strokeWidth="1.5"/>
                    <path d="M7 1v1M7 12v1M1 7h1M12 7h1M2.9 2.9l.7.7M10.4 10.4l.7.7M2.9 11.1l.7-.7M10.4 3.6l.7-.7"
                      stroke="#b56bff" strokeWidth="1.5" strokeLinecap="round"/>
                  </svg>
              }
            />
          </SettingsGroup>

          {/* ── Legal ─────────────────────────────────────────────────────── */}
          <SettingsGroup label="Legal">
            <SettingsRow onPress={() => openExternal(LEGAL_URLS.privacy)}
              iconBg="rgba(255,255,255,0.08)" label="Privacy Policy"
              iconEl={<svg width="13" height="14" viewBox="0 0 13 14" fill="none">
                <path d="M6.5 1L1 3.5v4C1 10.5 3.5 13 6.5 13S12 10.5 12 7.5v-4L6.5 1z"
                  stroke={T.textSec} strokeWidth="1.4" strokeLinejoin="round"/>
                <path d="M4.5 7l1.5 1.5 2.5-2.5"
                  stroke={T.textSec} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"/>
              </svg>}
            />
            <SettingsRow onPress={() => openExternal(LEGAL_URLS.terms)}
              iconBg="rgba(255,255,255,0.08)" label="Terms of Service" last
              iconEl={<svg width="13" height="14" viewBox="0 0 13 14" fill="none">
                <rect x="2" y="1" width="9" height="12" rx="1.5"
                  stroke={T.textSec} strokeWidth="1.4"/>
                <path d="M4.5 5h4M4.5 7.5h4M4.5 10h2.5"
                  stroke={T.textSec} strokeWidth="1.4" strokeLinecap="round"/>
              </svg>}
            />
          </SettingsGroup>

          {/* ── Support ───────────────────────────────────────────────────── */}
          <SettingsGroup label="Support">
            <SettingsRow onPress={onHowItWorks}
              iconBg="rgba(92,156,255,0.18)" label="How It Works"
              iconEl={<svg width="14" height="14" viewBox="0 0 14 14" fill="none">
                <circle cx="7" cy="7" r="6" stroke="#5c9cff" strokeWidth="1.4"/>
                <path d="M7 9.5V7M7 4.5v.5" stroke="#5c9cff" strokeWidth="1.6"
                  strokeLinecap="round"/>
              </svg>}
            />
            <SettingsRow onPress={() => openExternal(LEGAL_URLS.support)}
              iconBg="rgba(255,154,60,0.18)" label="Help & Support"
              iconEl={<svg width="14" height="14" viewBox="0 0 14 14" fill="none">
                <path d="M1 1h12v9H8l-4 3V10H1V1z"
                  stroke="#ff9a3c" strokeWidth="1.5" strokeLinejoin="round"/>
              </svg>}
            />
            <SettingsRow onPress={() => {
                if (NativeBridge.available) { NativeBridge.restore(); toast("Checking the App Store…"); }
                else toast("Restore purchases from the iPhone app");
              }}
              iconBg="rgba(92,156,255,0.18)" label="Restore Purchases" last
              iconEl={<svg width="14" height="14" viewBox="0 0 14 14" fill="none">
                <path d="M7 1l1.8 3.6L13 5.3l-3 2.9.7 4.1L7 10.4 3.3 12.3l.7-4.1-3-2.9 4.2-.7z"
                  stroke="#5c9cff" strokeWidth="1.5" strokeLinejoin="round"/>
              </svg>}
            />
          </SettingsGroup>

          {/* ── Sign Out ──────────────────────────────────────────────────── */}
          {!signOutConfirm ? (
            <div style={{
              background:"linear-gradient(160deg, rgba(255,77,77,0.08) 0%, rgba(255,77,77,0.03) 100%)",
              borderTop:"1px solid rgba(255,77,77,0.18)", borderLeft:"1px solid rgba(255,77,77,0.09)",
              borderRight:"1px solid rgba(255,77,77,0.05)", borderBottom:"1px solid rgba(255,77,77,0.03)",
              borderRadius:14, overflow:"hidden", marginBottom:12
            }}>
              <PressRow onClick={() => setSignOutConfirm(true)}>
                <div style={{ padding:"13px 16px", textAlign:"center" }}>
                  <span style={{ fontSize:15, color:C.red }}>Sign Out</span>
                </div>
              </PressRow>
            </div>
          ) : (
            <div style={{
              background:"linear-gradient(160deg, rgba(255,77,77,0.1) 0%, rgba(255,77,77,0.04) 100%)",
              borderTop:"1px solid rgba(255,77,77,0.22)", borderLeft:"1px solid rgba(255,77,77,0.10)",
              borderRight:"1px solid rgba(255,77,77,0.06)", borderBottom:"1px solid rgba(255,77,77,0.03)",
              borderRadius:14, overflow:"hidden", marginBottom:12
            }}>
              <div style={{ padding:"14px 16px 6px", textAlign:"center" }}>
                <div style={{ fontSize:13, color:T.textSec, marginBottom:10 }}>
                  Sign out of PlaySave?
                </div>
                <button onClick={onSignOut} style={{ width:"100%", background:"none",
                  border:"none", padding:"9px", cursor:"pointer",
                  borderTop:`0.5px solid ${T.divider}`,
                  color:C.red, fontSize:16, fontWeight:600 }}>
                  Sign Out
                </button>
              </div>
              <div style={{ height:0.5, background:T.divider }} />
              <PressRow onClick={() => setSignOutConfirm(false)}>
                <div style={{ padding:"12px 16px", textAlign:"center" }}>
                  <span style={{ fontSize:15, color:T.text }}>Cancel</span>
                </div>
              </PressRow>
            </div>
          )}

          {/* ── Delete Account (Apple required — hard App Store rule) ──────── */}
          {deleteStep === 0 && (
            <div style={{
              background: T.glassGrad,
              borderTop:`1px solid ${T.glassBT}`, borderLeft:`1px solid ${T.glassBL}`,
              borderRight:`1px solid ${T.glassBR}`, borderBottom:`1px solid ${T.glassBB}`,
              borderRadius:14, overflow:"hidden"
            }}>
              <PressRow onClick={() => setDeleteStep(1)}>
                <div style={{ padding:"13px 16px", textAlign:"center" }}>
                  <span style={{ fontSize:15, color:C.red, opacity:0.7 }}>
                    Delete Account
                  </span>
                </div>
              </PressRow>
            </div>
          )}

          {deleteStep === 1 && (
            <div style={{
              background:"linear-gradient(160deg, rgba(255,77,77,0.08) 0%, rgba(255,77,77,0.03) 100%)",
              borderTop:"1px solid rgba(255,77,77,0.2)", borderLeft:"1px solid rgba(255,77,77,0.10)",
              borderRight:"1px solid rgba(255,77,77,0.06)", borderBottom:"1px solid rgba(255,77,77,0.03)",
              borderRadius:14, padding:"16px", overflow:"hidden"
            }}>
              <div style={{ textAlign:"center", marginBottom:14 }}>
                <div style={{ fontSize:14, fontWeight:600, color:C.red,
                  marginBottom:6 }}>Delete Account?</div>
                <div style={{ fontSize:12, color:T.textSec, lineHeight:1.5 }}>
                  This permanently deletes your account, all saved clips, and playbook data. This cannot be undone.
                </div>
              </div>
              <button onClick={() => setDeleteStep(2)}
                style={{ width:"100%", background:"rgba(255,77,77,0.15)",
                  border:"1px solid rgba(255,77,77,0.3)", borderRadius:10, padding:"11px",
                  cursor:"pointer", color:C.red, fontSize:14, fontWeight:600,
                  marginBottom:8 }}>
                Yes, Delete My Account
              </button>
              <PressRow onClick={() => setDeleteStep(0)}>
                <div style={{ textAlign:"center", padding:"8px" }}>
                  <span style={{ fontSize:14, color:T.textSec }}>Cancel</span>
                </div>
              </PressRow>
            </div>
          )}

          {deleteStep === 2 && (
            <div style={{
              background:"linear-gradient(160deg, rgba(255,77,77,0.12) 0%, rgba(255,77,77,0.05) 100%)",
              borderTop:"1px solid rgba(255,77,77,0.25)", borderLeft:"1px solid rgba(255,77,77,0.12)",
              borderRight:"1px solid rgba(255,77,77,0.07)", borderBottom:"1px solid rgba(255,77,77,0.04)",
              borderRadius:14, padding:"16px", overflow:"hidden"
            }}>
              <div style={{ textAlign:"center", marginBottom:12 }}>
                <div style={{ fontSize:14, fontWeight:600, color:C.red, marginBottom:6 }}>
                  Final confirmation
                </div>
                <div style={{ fontSize:12, color:T.textSec, lineHeight:1.5 }}>
                  Type <span style={{ color:C.red, fontWeight:600 }}>DELETE</span> to confirm
                </div>
              </div>
              <DeleteConfirmInput
                busy={deleting}
                onConfirmed={async () => {
                  setDeleting(true);
                  setDeleteError(null);
                  try {
                    await onDeleteAccount();
                    setDeleteStep(0);
                  } catch (err) {
                    haptic("warning");
                    setDeleteError(err instanceof Error ? err.message : "Could not delete account. Try again.");
                  } finally {
                    setDeleting(false);
                  }
                }}
                onCancel={() => { setDeleteError(null); setDeleteStep(0); }}
              />
              {deleteError && (
                <div role="alert" data-testid="delete-error"
                  style={{ marginTop:10, fontSize:13, color:C.red, lineHeight:1.4 }}>{deleteError}</div>
              )}
            </div>
          )}

          <div style={{ textAlign:"center", padding:"28px 0 8px" }}>
            <div style={{ fontSize:12, color:T.textFaint }}>PlaySave {shellInfo()?.version ?? "1.0.1"}{shellInfo()?.build ? ` (${shellInfo()?.build})` : ""}</div>
          </div>

        </div>
      </div>

      {importOpen && (
        <ImportLinkSheet onClose={() => setImportOpen(false)} onImported={addPlay} />
      )}
    </div>
  );
}

// Separate component so it has its own state ─────────────────────────────────
function DeleteConfirmInput({ onConfirmed, onCancel, busy }:
  { onConfirmed:()=>void | Promise<void>; onCancel:()=>void; busy?: boolean }) {
  const { isDark } = useTheme();
  const T = th(isDark);
  const [val, setVal] = useState("");
  const ready = val.trim().toUpperCase() === "DELETE" && !busy;
  return (
    <div style={{ display:"flex", flexDirection:"column", gap:8 }}>
      <input
        value={val}
        onChange={e => setVal(e.target.value)}
        placeholder="Type DELETE"
        autoCapitalize="characters" autoCorrect="off" spellCheck={false}
        disabled={busy}
        style={{ background: isDark ? "rgba(255,255,255,0.06)" : "rgba(0,0,0,0.06)",
          border:`1px solid ${ready ? "rgba(255,77,77,0.5)" : T.glassBT}`,
          borderRadius:10, padding:"10px 14px", color:T.text,
          fontSize: 16, outline:"none", textAlign:"center",
          letterSpacing:"0.06em" }}
      />
      <button onClick={() => { void onConfirmed(); }} disabled={!ready}
        style={{ background: ready ? C.red : "rgba(255,77,77,0.2)",
          border:"none", borderRadius:10, padding:"11px",
          cursor: ready ? "pointer" : "default",
          color: ready ? "#fff" : "rgba(255,255,255,0.3)",
          fontSize:14, fontWeight:600, transition:"all .2s" }}>
        {busy ? "Deleting…" : "Permanently Delete Account"}
      </button>
      <PressRow onClick={onCancel}>
        <div style={{ textAlign:"center", padding:"8px" }}>
          <span style={{ fontSize:14, color:T.textSec }}>Cancel</span>
        </div>
      </PressRow>
    </div>
  );
}

// ─── XS & OS ANIMATION ───────────────────────────────────────────────────────
function XsAndOsAnimation() {
  const DUR      = "5s";
  // WR & CB movement keyTimes (6 frames)
  const KT6      = "0;0.14;0.30;0.50;0.80;1";
  const KS5      = "0 0 1 1;0.4 0 0.2 1;0.4 0 0.2 1;0 0 1 1;1 0 1 1";
  // DL rush keyTimes (5 frames)
  const DL_KT    = "0;0.14;0.30;0.80;1";
  const DL_KS    = "0 0 1 1;0.4 0 0.2 1;0 0 1 1;1 0 1 1";
  // post-route path length ≈ 98.4  →  dasharray 103
  const DASH_LEN = 103;
  // Colors
  const X_COLOR  = "#FFFFFF";   // offense — white
  const O_COLOR  = "#5BAAFF";   // defense — blue

  // Static offensive X player
  const XPlayer = ({ x, y, size = 5 }: { x:number; y:number; size?:number }) => (
    <g transform={`translate(${x},${y})`}>
      <line x1={-size} y1={-size} x2={size} y2={size}
        stroke={X_COLOR} strokeWidth="2" strokeLinecap="round"/>
      <line x1={size} y1={-size} x2={-size} y2={size}
        stroke={X_COLOR} strokeWidth="2" strokeLinecap="round"/>
    </g>
  );

  return (
    <div style={{
      width:200, height:240, borderRadius:0,
      overflow:"hidden", position:"relative",
      background:"transparent",
    }}>
      <svg viewBox="0 0 200 240" width="200" height="240">

        {/* Transparent field — inherits auth screen background */}
        <rect width="200" height="240" fill="transparent" />

        {/* Hash marks */}
        {[38,62,86,110,132,156,180].filter(y => y < 240).map(y => (
          <g key={y}>
            <line x1="18" y1={y} x2="26" y2={y}
              stroke="rgba(255,255,255,0.07)" strokeWidth="0.5"/>
            <line x1="174" y1={y} x2="182" y2={y}
              stroke="rgba(255,255,255,0.07)" strokeWidth="0.5"/>
          </g>
        ))}

        {/* Scrimmage line */}
        <line x1="12" y1="105" x2="188" y2="105"
          stroke="rgba(255,200,60,0.55)" strokeWidth="1" strokeDasharray="5 4"/>
        <text x="14" y="101" fontSize="5.5" fill="rgba(255,200,60,0.55)"
          fontFamily="Inter,sans-serif" fontWeight="500">LOS</text>

        {/* ── Post route (draws 0.7s–2.5s, holds, resets) ── */}
        <path d="M 174 107 L 174 56 L 124 22"
          fill="none" stroke="#33D67D" strokeWidth="1.8"
          strokeLinecap="round" strokeLinejoin="round"
          strokeDasharray={DASH_LEN} strokeDashoffset={DASH_LEN}>
          <animate attributeName="stroke-dashoffset"
            values={`${DASH_LEN};${DASH_LEN};0;0;${DASH_LEN}`}
            keyTimes="0;0.14;0.50;0.80;1"
            dur={DUR} repeatCount="indefinite" calcMode="linear"/>
        </path>

        {/* Endpoint glow ring */}
        <circle cx={124} cy={22} r={10}
          fill="none" stroke="#33D67D" strokeWidth="0.9" opacity="0">
          <animate attributeName="opacity"
            values="0;0;0;0.50;0.50;0"
            keyTimes="0;0.14;0.50;0.56;0.80;1"
            dur={DUR} repeatCount="indefinite"/>
          <animate attributeName="r"
            values="10;10;10;13;10;10"
            keyTimes="0;0.14;0.50;0.70;0.80;1"
            dur={DUR} repeatCount="indefinite" calcMode="spline"
            keySplines="0 0 1 1;0 0 1 1;0.4 0 0.2 1;0.4 0 0.2 1;0 0 1 1"/>
        </circle>

        {/* "POST" label */}
        <text x="124" y="13" textAnchor="middle" fontSize="7"
          fill="#33D67D" fontFamily="Inter,sans-serif" fontWeight="700"
          letterSpacing="0.07em" opacity="0">
          {"POST"}
          <animate attributeName="opacity"
            values="0;0;0;0.90;0.90;0"
            keyTimes="0;0.14;0.50;0.56;0.80;1"
            dur={DUR} repeatCount="indefinite"/>
        </text>

        {/* ── DEFENSE (O's — blue) ─────────────────────────────── */}
        {/* DL1 — rushes into blockers at snap */}
        <circle r={8} fill="#070709" stroke={O_COLOR} strokeWidth="2">
          <animate attributeName="cx" values="68;68;68;68;68"
            keyTimes={DL_KT} dur={DUR} repeatCount="indefinite"/>
          <animate attributeName="cy" values="78;78;97;97;78"
            keyTimes={DL_KT} dur={DUR} repeatCount="indefinite"
            calcMode="spline" keySplines={DL_KS}/>
        </circle>
        {/* DL2 — rushes into blockers */}
        <circle r={8} fill="#070709" stroke={O_COLOR} strokeWidth="2">
          <animate attributeName="cx" values="98;98;98;98;98"
            keyTimes={DL_KT} dur={DUR} repeatCount="indefinite"/>
          <animate attributeName="cy" values="76;76;97;97;76"
            keyTimes={DL_KT} dur={DUR} repeatCount="indefinite"
            calcMode="spline" keySplines={DL_KS}/>
        </circle>
        {/* DL3 — rushes into blockers */}
        <circle r={8} fill="#070709" stroke={O_COLOR} strokeWidth="2">
          <animate attributeName="cx" values="128;128;128;128;128"
            keyTimes={DL_KT} dur={DUR} repeatCount="indefinite"/>
          <animate attributeName="cy" values="78;78;97;97;78"
            keyTimes={DL_KT} dur={DUR} repeatCount="indefinite"
            calcMode="spline" keySplines={DL_KS}/>
        </circle>

        {/* CB — tracks WR but gets beaten */}
        <g>
          <animateTransform attributeName="transform" type="translate"
            values="174,78; 174,78; 173,52; 160,36; 160,36; 174,78"
            keyTimes={KT6} dur={DUR} repeatCount="indefinite"
            calcMode="spline" keySplines={KS5}/>
          <circle r={8} fill="#070709" stroke={O_COLOR} strokeWidth="2"/>
        </g>

        {/* ── OFFENSE (X's — white) ─────────────────────────── */}
        {/* Offensive line (4 blockers) */}
        <XPlayer x={62}  y={108}/>
        <XPlayer x={80}  y={108}/>
        <XPlayer x={98}  y={108}/>
        <XPlayer x={116} y={108}/>

        {/* QB — shotgun depth */}
        <XPlayer x={88} y={132} size={6}/>
        <text x="88" y="145" textAnchor="middle" fontSize="5.5"
          fill="rgba(255,255,255,0.45)" fontFamily="Inter,sans-serif" fontWeight="500">
          QB
        </text>

        {/* WR — animates along post route */}
        <g>
          <animateTransform attributeName="transform" type="translate"
            values="174,107; 174,107; 174,56; 124,22; 124,22; 174,107"
            keyTimes={KT6} dur={DUR} repeatCount="indefinite"
            calcMode="spline" keySplines={KS5}/>
          <line x1="-5.5" y1="-5.5" x2="5.5" y2="5.5"
            stroke={X_COLOR} strokeWidth="2.2" strokeLinecap="round"/>
          <line x1="5.5" y1="-5.5" x2="-5.5" y2="5.5"
            stroke={X_COLOR} strokeWidth="2.2" strokeLinecap="round"/>
        </g>

      </svg>
    </div>
  );
}

// ─── STREAK COMPONENTS ────────────────────────────────────────────────────────
// Subtle badge for the top of the feed. Only appears when streak > 0.
function StreakBadge() {
  const { streak } = useStreak();
  if (streak.count === 0) return null;
  return (
    <div style={{
      position:"absolute", top:"calc(16px + var(--pb-safe-top, env(safe-area-inset-top)))", right:16, zIndex:6,
      display:"flex", alignItems:"center", gap:5,
      padding:"6px 10px", borderRadius:99,
      background:"rgba(0,0,0,0.35)",
      backdropFilter:"blur(10px)",
      WebkitBackdropFilter:"blur(10px)",
      border:"1px solid rgba(255,255,255,0.12)",
    }}>
      <FlameIcon size={13} />
      <span style={{ fontSize:12.5, fontWeight:600, color:"#fff",
        letterSpacing:"-0.005em", fontVariantNumeric:"tabular-nums" }}>
        {streak.count}
      </span>
    </div>
  );
}

// Larger streak card for the Playbook screen — self-mastery reward
function StreakCard() {
  const { streak } = useStreak();
  const { isDark } = useTheme();
  const T = th(isDark);
  const hasStreak = streak.count > 0;
  if (!hasStreak) return null;
  const nextMilestone = streak.count < 7 ? 7 : streak.count < 30 ? 30 : streak.count < 100 ? 100 : 365;
  const daysToNext = nextMilestone - streak.count;

  return (
    <div style={{
      background: T.card,
      border:`1px solid ${T.cardBorder}`,
      borderRadius:18, padding:"14px 16px",
      display:"flex", alignItems:"center", gap:12,
      boxShadow: T.cardShadow,
    }}>
      <div style={{
        width:44, height:44, borderRadius:"50%",
        background: hasStreak ? T.warm : (isDark ? "rgba(255,255,255,0.06)" : STEEP.fog),
        display:"flex", alignItems:"center", justifyContent:"center",
        flexShrink:0,
      }}>
        <FlameIcon size={22} color={hasStreak ? (isDark ? "#ff9366" : STEEP.rust) : T.textFaint} />
      </div>
      <div style={{ flex:1, minWidth:0 }}>
        <div style={{ display:"flex", alignItems:"baseline", gap:6 }}>
          <span style={{ fontFamily:STEEP.serif, fontSize:22, fontWeight:400,
            color:T.text, letterSpacing:"-0.02em", lineHeight:1,
            fontVariantNumeric:"tabular-nums" }}>
            {streak.count}
          </span>
          <span style={{ fontSize:13, color:T.textSec, letterSpacing:"-0.009em" }}>
            day streak
          </span>
        </div>
        <div style={{ fontSize:12, color:T.textFaint, marginTop:2,
          letterSpacing:"-0.005em" }}>
          {hasStreak
            ? `${daysToNext} day${daysToNext === 1 ? "" : "s"} to ${nextMilestone}-day badge`
            : "Save a play today to start your streak"}
        </div>
      </div>
      {streak.freezes > 0 && (
        <div style={{ display:"flex", alignItems:"center", gap:4,
          padding:"5px 9px", borderRadius:99,
          background: isDark ? "rgba(180,210,255,0.15)" : "#e8f0f5",
          border: isDark ? "1px solid rgba(180,210,255,0.2)" : "1px solid #d1dde6",
          flexShrink:0 }}>
          <span style={{ fontSize:11 }}>❄️</span>
          <span style={{ fontSize:11, fontWeight:600,
            color: isDark ? "#a8c9de" : "#4a6b7c",
            letterSpacing:"-0.005em", fontVariantNumeric:"tabular-nums" }}>
            {streak.freezes}
          </span>
        </div>
      )}
    </div>
  );
}

function FlameIcon({ size = 16, color = "#ff6a3d" }: { size?:number; color?:string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <path d="M12 2c1 3.5 4 5 4 8.5a4 4 0 01-8 0c0-1 .3-2 .8-3-.8.5-1.8 2-1.8 4a5.2 5.2 0 0010.4 0c0-4.5-3.5-6.5-5.4-9.5z"
        fill={color}/>
      <path d="M12 12c.5 1.5 2 2.2 2 4a2 2 0 01-4 0c0-1.5 1-2.5 2-4z"
        fill="#ffd44d"/>
    </svg>
  );
}

// Milestone celebration modal — shown when user hits 7, 30, 100, 365 day streak
function MilestoneModal({ count, onClose }: { count:number; onClose:()=>void }) {
  const { label: coachL } = useCoachName();
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setVisible(true), 10);
    return () => clearTimeout(t);
  }, []);

  const title = (count === 7 ? "One week strong"
    : count === 30 ? "A month in the books"
    : count === 100 ? "Triple digits"
    : "365 days") + `, ${coachL}`;
  const subtitle = count === 7 ? "You just hit a 7-day streak. This is where it gets easier."
    : count === 30 ? "A month of building your playbook. The habit is real now."
    : count === 100 ? "100 days. Most coaches never make it here."
    : "A full year of PlaySave. You're in rare company.";

  function close() {
    setVisible(false);
    setTimeout(onClose, 280);
  }

  return (
    <div style={{
      position:"fixed", inset:0, zIndex:100,
      background:`rgba(0,0,0,${visible ? 0.6 : 0})`,
      transition:"background .3s ease",
      display:"flex", alignItems:"center", justifyContent:"center",
      padding:24,
    }} onClick={close}>
      <div onClick={e => e.stopPropagation()}
        style={{
          background: STEEP.white,
          borderRadius:24, padding:"32px 28px 24px",
          maxWidth:340, width:"100%",
          transform:`scale(${visible ? 1 : 0.9})`,
          opacity: visible ? 1 : 0,
          transition:"transform .32s cubic-bezier(0.32,0.72,0,1), opacity .28s",
          textAlign:"center", position:"relative", overflow:"hidden",
        }}>
        <div style={{ position:"absolute", top:-30, right:-30, width:150, height:150,
          borderRadius:"50%", pointerEvents:"none",
          background:`radial-gradient(circle, ${STEEP.apricotWash} 0%, transparent 70%)`,
          opacity:0.9 }} />
        <div style={{ position:"absolute", bottom:-40, left:-30, width:130, height:130,
          borderRadius:"50%", pointerEvents:"none",
          background:`radial-gradient(circle, ${STEEP.apricotWash} 0%, transparent 70%)`,
          opacity:0.6 }} />

        <div style={{ position:"relative" }}>
          <div style={{
            width:80, height:80, borderRadius:"50%", margin:"0 auto 20px",
            background:STEEP.apricotWash, display:"flex",
            alignItems:"center", justifyContent:"center",
          }}>
            <FlameIcon size={42} />
          </div>
          <div style={{ fontFamily:STEEP.serif, fontSize:56, fontWeight:400,
            color:STEEP.rust, letterSpacing:"-0.03em", lineHeight:1,
            marginBottom:8, fontVariantNumeric:"tabular-nums" }}>
            {count}
          </div>
          <h2 style={{ fontFamily:STEEP.serif, fontSize:26, fontWeight:400,
            color:STEEP.ink, letterSpacing:"-0.025em", lineHeight:1.2,
            margin:0, marginBottom:10 }}>
            {title}
          </h2>
          <p style={{ fontSize:14.5, color:STEEP.graphite, letterSpacing:"-0.005em",
            lineHeight:1.5, margin:0, marginBottom:20, padding:"0 8px" }}>
            {subtitle}
          </p>

          {count === 7 && (
            <div style={{
              background:"#f6f0e8", borderRadius:12, padding:"10px 14px",
              display:"flex", alignItems:"center", gap:8, marginBottom:20,
              border:"1px solid rgba(93,42,26,0.1)",
            }}>
              <span style={{ fontSize:16 }}>❄️</span>
              <span style={{ fontSize:12.5, color:STEEP.ink,
                letterSpacing:"-0.005em", flex:1, textAlign:"left", lineHeight:1.4 }}>
                <b>You earned a Streak Freeze.</b> Miss a day, keep your streak.
              </span>
            </div>
          )}

          <div onClick={close}
            style={{
              background:STEEP.ink, borderRadius:999, padding:"14px 0",
              textAlign:"center", cursor:"pointer",
              boxShadow:STEEP.cardShadow,
            }}>
            <span style={{ fontSize:15, fontWeight:500, color:"#fff",
              letterSpacing:"-0.009em" }}>Keep building</span>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── SHAREABLE CLIP CARD ─────────────────────────────────────────────────────
// Generates a branded image card for a saved play. Every share becomes a
// marketing asset — the viral loop for acquisition. Uses html2canvas-lite
// approach: build the card as SVG, convert to PNG via canvas, then use
// navigator.share() on mobile or download on desktop.

type ShareableCardPlay = {
  id: string;
  title: string;
  platform: "twitter" | "instagram" | string;
  categoryId?: string;
  thumbnail?: string;
  views?: number;
  sourceUrl?: string;
};

function ShareCardModal({ play, onClose }: {
  play: ShareableCardPlay;
  onClose: () => void;
}) {
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const t = setTimeout(() => setVisible(true), 10);
    return () => clearTimeout(t);
  }, []);

  function close() {
    setVisible(false);
    setTimeout(onClose, 260);
  }

  const cat = CATEGORIES.find(c => c.id === play.categoryId);
  const parent = cat?.parentId ? CATEGORIES.find(c => c.id === cat!.parentId) : null;
  const catLabel = parent ? `${parent.name} · ${cat?.name}` : cat?.name || "Playbook";

  // Render card to PNG using canvas
  async function renderCardToBlob(): Promise<Blob | null> {
    const width = 1080;
    const height = 1350; // Instagram-ideal 4:5 portrait

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;

    // Cream background (matches app's light theme)
    ctx.fillStyle = STEEP.fog;
    ctx.fillRect(0, 0, width, height);

    // Apricot wash blob (top-right)
    const grad = ctx.createRadialGradient(
      width * 0.85, height * 0.15, 0,
      width * 0.85, height * 0.15, width * 0.6
    );
    grad.addColorStop(0, STEEP.apricotWash);
    grad.addColorStop(1, "rgba(251,225,209,0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);

    // Second apricot wash (bottom-left)
    const grad2 = ctx.createRadialGradient(
      width * 0.1, height * 0.9, 0,
      width * 0.1, height * 0.9, width * 0.5
    );
    grad2.addColorStop(0, "rgba(251,225,209,0.6)");
    grad2.addColorStop(1, "rgba(251,225,209,0)");
    ctx.fillStyle = grad2;
    ctx.fillRect(0, 0, width, height);

    // Top bar: category eyebrow
    ctx.fillStyle = STEEP.rust;
    ctx.font = "600 28px 'Inter', system-ui, sans-serif";
    ctx.textBaseline = "top";
    ctx.textAlign = "left";
    const eyebrow = catLabel.toUpperCase();
    ctx.fillText(eyebrow, 80, 100, width - 160);

    // Small line under eyebrow
    ctx.strokeStyle = STEEP.rust;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(80, 145);
    ctx.lineTo(140, 145);
    ctx.stroke();

    // Main title — Playfair serif, big
    ctx.fillStyle = STEEP.ink;
    const title = play.title || "Untitled Play";
    // Approximate serif with a large weight (browser will fall back if Playfair unavailable)
    // Word wrap the title
    ctx.font = "400 76px 'Playfair Display', 'Georgia', serif";
    wrapText(ctx, title, 80, 220, width - 160, 92, 5);

    // Attribution block near bottom
    const attrY = height - 340;

    // Playbook logo mark — flame + wordmark
    // Flame circle
    ctx.beginPath();
    ctx.arc(80 + 44, attrY + 44, 44, 0, Math.PI * 2);
    ctx.fillStyle = STEEP.apricotWash;
    ctx.fill();

    // Flame shape (simplified triangle)
    ctx.fillStyle = STEEP.rust;
    ctx.beginPath();
    ctx.moveTo(80 + 44, attrY + 18);
    ctx.bezierCurveTo(
      80 + 68, attrY + 42,
      80 + 68, attrY + 66,
      80 + 44, attrY + 74
    );
    ctx.bezierCurveTo(
      80 + 20, attrY + 66,
      80 + 20, attrY + 42,
      80 + 44, attrY + 18
    );
    ctx.fill();

    // Wordmark
    ctx.fillStyle = STEEP.ink;
    ctx.font = "500 34px 'Inter', system-ui, sans-serif";
    ctx.textBaseline = "top";
    ctx.fillText("PlaySave", 80 + 108, attrY + 22);
    ctx.fillStyle = STEEP.graphite;
    ctx.font = "400 22px 'Inter', system-ui, sans-serif";
    ctx.fillText("Save it. Find it. Share it.", 80 + 108, attrY + 62);

    // Bottom border stripe
    ctx.fillStyle = STEEP.ink;
    ctx.fillRect(0, height - 100, width, 100);
    ctx.fillStyle = STEEP.fog;
    ctx.font = "600 28px 'Inter', system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("Saved with PlaySave", width / 2, height - 50);

    return new Promise(resolve => canvas.toBlob(b => resolve(b), "image/png", 0.95));
  }

  // Helper: word-wrap text on canvas
  function wrapText(
    ctx: CanvasRenderingContext2D, text: string, x: number, y: number,
    maxWidth: number, lineHeight: number, maxLines: number,
  ) {
    const words = text.split(" ");
    let line = "";
    let currentY = y;
    let linesWritten = 0;

    for (let n = 0; n < words.length; n++) {
      const testLine = line ? `${line} ${words[n]}` : words[n];
      const width = ctx.measureText(testLine).width;
      if (width > maxWidth && line) {
        if (linesWritten === maxLines - 1) {
          // Truncate with ellipsis
          let truncated = line;
          while (ctx.measureText(truncated + "…").width > maxWidth && truncated.length > 0) {
            truncated = truncated.slice(0, -1);
          }
          ctx.fillText(truncated + "…", x, currentY);
          return;
        }
        ctx.fillText(line, x, currentY);
        line = words[n];
        currentY += lineHeight;
        linesWritten++;
      } else {
        line = testLine;
      }
    }
    if (linesWritten < maxLines) ctx.fillText(line, x, currentY);
  }

  async function handleShare() {
    setBusy(true);
    setFeedback(null);
    try {
      const blob = await renderCardToBlob();
      if (!blob) throw new Error("Failed to render card");

      const filename = `playbook-${play.id}.png`;
      const file = new File([blob], filename, { type: "image/png" });

      // Prefer native share on mobile (creates the viral loop we want)
      const nav: any = navigator;
      if (nav.canShare && nav.canShare({ files: [file] })) {
        await nav.share({
          files: [file],
          title: "PlaySave",
          text: `${play.title} — via PlaySave`,
        });
        void recordFreeShare(play.sourceUrl ?? "");
        trackClipShared("card");
        setFeedback("Shared!");
        setTimeout(close, 900);
      } else {
        // Desktop / unsupported — download
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        void recordFreeShare(play.sourceUrl ?? "");
        trackClipShared("card");
        setFeedback("Saved to downloads");
        setTimeout(close, 1400);
      }
    } catch (e: any) {
      // User cancellation of native share throws AbortError — silent
      if (e?.name !== "AbortError") {
        setFeedback("Couldn't create card");
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleCopy() {
    setBusy(true);
    setFeedback(null);
    try {
      const blob = await renderCardToBlob();
      if (!blob) throw new Error("Failed to render");
      const nav: any = navigator;
      if (nav.clipboard && nav.clipboard.write) {
        await nav.clipboard.write([
          new ClipboardItem({ "image/png": blob }),
        ]);
        void recordFreeShare(play.sourceUrl ?? "");
        trackClipShared("card");
        setFeedback("Copied!");
        setTimeout(close, 900);
      } else {
        setFeedback("Copy not supported");
      }
    } catch {
      setFeedback("Couldn't copy");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      onClick={close}
      style={{
        position:"fixed", inset:0, zIndex:80,
        background:`rgba(0,0,0,${visible ? 0.65 : 0})`,
        transition:"background .3s ease",
        display:"flex", alignItems:"flex-end", justifyContent:"center",
      }}>
      <div
        onClick={e => e.stopPropagation()}
        style={{
          width:"100%", maxWidth:520,
          background: STEEP.white,
          borderRadius:"24px 24px 0 0",
          padding:"12px 20px 28px",
          transform:`translateY(${visible ? 0 : 100}%)`,
          transition:"transform .32s cubic-bezier(0.32,0.72,0,1)",
          position:"relative",
        }}>
        <button type="button" aria-label="Close" data-testid="share-card-close" onClick={close}
          style={{ position:"absolute", top:6, right:8, width:44, height:44, border:"none", background:"none",
            cursor:"pointer", display:"flex", alignItems:"center", justifyContent:"center", zIndex:2 }}>
          <svg width="26" height="26" viewBox="0 0 22 22" fill="none" aria-hidden="true">
            <circle cx="11" cy="11" r="10" fill="rgba(0,0,0,0.06)"/>
            <path d="M7.5 7.5l7 7M14.5 7.5l-7 7" stroke={STEEP.graphite} strokeWidth="1.6" strokeLinecap="round"/>
          </svg>
        </button>

        {/* Drag handle */}
        <div style={{ display:"flex", justifyContent:"center", paddingBottom:14 }}>
          <div style={{ width:36, height:4, borderRadius:99, background:STEEP.dove }} />
        </div>

        {/* Preview card (visual only — real render is on canvas) */}
        <div ref={cardRef} style={{
          aspectRatio:"4/5", width:"100%", maxHeight:420,
          background: STEEP.fog,
          borderRadius:18, overflow:"hidden", position:"relative",
          border:`1px solid rgba(167,170,175,0.25)`,
          marginBottom:16,
        }}>
          {/* Apricot washes */}
          <div style={{ position:"absolute", top:"-15%", right:"-15%",
            width:"70%", aspectRatio:"1",
            background:`radial-gradient(circle, ${STEEP.apricotWash} 0%, transparent 70%)`,
            pointerEvents:"none" }} />
          <div style={{ position:"absolute", bottom:"-15%", left:"-15%",
            width:"55%", aspectRatio:"1",
            background:`radial-gradient(circle, ${STEEP.apricotWash} 0%, transparent 70%)`,
            opacity:0.6, pointerEvents:"none" }} />

          {/* Content */}
          <div style={{ position:"relative", padding:"22px 24px 0",
            display:"flex", flexDirection:"column", height:"100%" }}>
            <div style={{ fontSize:10, color:STEEP.rust, fontWeight:600,
              letterSpacing:"0.12em", textTransform:"uppercase", marginBottom:8 }}>
              {catLabel}
            </div>
            <div style={{ width:34, height:2.5, background:STEEP.rust,
              borderRadius:1, marginBottom:14 }} />
            <div style={{ fontFamily:STEEP.serif, fontSize:26, fontWeight:400,
              color:STEEP.ink, letterSpacing:"-0.025em", lineHeight:1.15,
              flex:1, overflow:"hidden" }}>
              {play.title}
            </div>

            {/* Attribution */}
            <div style={{ display:"flex", alignItems:"center", gap:10,
              padding:"12px 0" }}>
              <div style={{ width:32, height:32, borderRadius:"50%",
                background:STEEP.apricotWash, display:"flex",
                alignItems:"center", justifyContent:"center", flexShrink:0 }}>
                <FlameIcon size={17} />
              </div>
              <div style={{ minWidth:0 }}>
                <div style={{ fontSize:13, fontWeight:500, color:STEEP.ink,
                  letterSpacing:"-0.005em", lineHeight:1.1 }}>PlaySave</div>
                <div style={{ fontSize:10, color:STEEP.graphite,
                  letterSpacing:"-0.005em" }}>Save it. Find it. Share it.</div>
              </div>
            </div>
          </div>

          {/* Bottom stripe */}
          <div style={{ position:"absolute", bottom:0, left:0, right:0,
            height:26, background:STEEP.ink,
            display:"flex", alignItems:"center", justifyContent:"center" }}>
            <span style={{ fontSize:10, fontWeight:600, color:STEEP.fog,
              letterSpacing:"0.02em" }}>Saved with PlaySave</span>
          </div>
        </div>

        {/* Title of the sheet */}
        <div style={{ textAlign:"center", marginBottom:14 }}>
          <div style={{ fontFamily:STEEP.serif, fontSize:20, fontWeight:400,
            color:STEEP.ink, letterSpacing:"-0.02em", marginBottom:4 }}>
            Share this play
          </div>
          <div style={{ fontSize:12.5, color:STEEP.graphite,
            letterSpacing:"-0.005em" }}>
            Post it, text it, drop it in the group chat.
          </div>
        </div>

        {/* Actions */}
        <div style={{ display:"flex", gap:10 }}>
          <button
            onClick={handleShare}
            disabled={busy}
            style={{
              flex:1, background:STEEP.ink, borderRadius:14,
              padding:"14px 0", border:"none",
              cursor: busy ? "default" : "pointer",
              boxShadow: STEEP.cardShadow, opacity: busy ? 0.5 : 1,
            }}>
            <span style={{ fontSize:15, fontWeight:500, color:"#fff",
              letterSpacing:"-0.009em" }}>
              {busy ? "Working…" : "Share"}
            </span>
          </button>
          <button
            onClick={handleCopy}
            disabled={busy}
            aria-label="Copy image"
            style={{
              width:52, background:STEEP.fog, borderRadius:14,
              padding:"14px 0", border:`1px solid rgba(167,170,175,0.35)`,
              cursor: busy ? "default" : "pointer", opacity: busy ? 0.5 : 1,
              display:"flex", alignItems:"center", justifyContent:"center",
            }}>
            <svg width="18" height="18" viewBox="0 0 20 20" fill="none">
              <rect x="6" y="6" width="12" height="12" rx="2"
                stroke={STEEP.ink} strokeWidth="1.6"/>
              <path d="M14 6V4a2 2 0 00-2-2H4a2 2 0 00-2 2v8a2 2 0 002 2h2"
                stroke={STEEP.ink} strokeWidth="1.6"/>
            </svg>
          </button>
        </div>

        {feedback && (
          <div style={{ textAlign:"center", marginTop:12,
            fontSize:13, color:STEEP.rust, fontWeight:500,
            letterSpacing:"-0.005em" }}>
            {feedback}
          </div>
        )}
      </div>
    </div>
  );
}


// ─── Password reset (email link → set a new password) ────────────────────────
let pendingPasswordRecovery = false; // reset links are handled by <AuthLanding/>
function PasswordResetSheet() {
  const [open, setOpen] = useState(pendingPasswordRecovery);
  const [pw, setPw] = useState("");
  const [show, setShow] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const on = () => setOpen(true);
    window.addEventListener("pb-password-recovery", on);
    return () => window.removeEventListener("pb-password-recovery", on);
  }, []);
  if (!open) return null;
  async function save() {
    if (pw.length < 6) { setMsg("Use at least 6 characters."); return; }
    setBusy(true);
    const { error } = await supabase.auth.updateUser({ password: pw });
    setBusy(false);
    if (error) { setMsg(friendlyAuthError(error.message)); return; }
    pendingPasswordRecovery = false;
    setOpen(false);
  }
  return (
    <div data-testid="password-reset" style={{ position:"absolute", inset:0, zIndex:90, background:"rgba(0,0,0,0.55)",
      display:"flex", alignItems:"flex-end" }}>
      <div style={{ width:"100%", background:STEEP.white, borderRadius:"24px 24px 0 0",
        padding:"24px 24px calc(28px + var(--pb-safe-bottom, env(safe-area-inset-bottom)))", boxSizing:"border-box" }}>
        <div style={{ fontSize:24, fontFamily:STEEP.serif, color:STEEP.ink, marginBottom:6 }}>Set a new password</div>
        <div style={{ fontSize:15, color:STEEP.graphite, marginBottom:16 }}>You're signed in. Choose a new password for next time.</div>
        <div style={{ position:"relative", marginBottom:12 }}>
          <input aria-label="New password" type={show ? "text" : "password"} value={pw} autoComplete="new-password"
            onChange={e => setPw(e.target.value)} placeholder="New password (at least 6 characters)"
            style={{ width:"100%", boxSizing:"border-box", background:STEEP.fog, border:`1px solid ${STEEP.dove}`, borderRadius:16,
              padding:"15px 76px 15px 16px", fontSize: 16, color:STEEP.ink, outline:"none" }} />
          <button type="button" onClick={() => setShow(v => !v)} aria-label={show ? "Hide password" : "Show password"}
            style={{ position:"absolute", right:6, top:"50%", transform:"translateY(-50%)", minHeight:44, minWidth:60,
              background:"none", border:"none", color:STEEP.ink, fontSize:14, fontWeight:600, cursor:"pointer" }}>{show ? "Hide" : "Show"}</button>
        </div>
        {msg && <div style={{ fontSize:14, color:"#c0392b", marginBottom:12 }}>{msg}</div>}
        <GlowButton label={busy ? "…" : "Save password"} disabled={busy} onPress={() => { void save(); }} />
        <button type="button" onClick={() => { pendingPasswordRecovery = false; setOpen(false); }}
          style={{ width:"100%", minHeight:48, marginTop:8, background:"none", border:"none", color:STEEP.graphite,
            fontSize:15, cursor:"pointer" }}>Not now</button>
      </div>
    </div>
  );
}

function GlowButton({ label, onPress, accent = false, disabled = false }:
  { label:string; onPress:()=>void; accent?:boolean; disabled?:boolean }) {
  return (
    <div
      role="button"
      aria-label={label}
      aria-disabled={disabled || undefined}
      tabIndex={disabled ? -1 : 0}
      onClick={disabled ? undefined : onPress}
      onKeyDown={e => { if (!disabled && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); onPress(); } }}
      style={{
        background: disabled ? STEEP.dove : STEEP.ink,
        borderRadius:999,
        padding:"15px 0",
        textAlign:"center",
        cursor: disabled ? "default" : "pointer",
        boxShadow: disabled ? "none" : STEEP.cardShadow,
        opacity: disabled ? 0.55 : 1,
      }}>
      <span style={{ fontSize:16, fontWeight:500, color:"#fff",
        letterSpacing:"-0.009em" }}>{label}</span>
    </div>
  );
}

// ─── ONBOARDING (Quick start, Cal AI–style) ──────────────────────────────────
// Layout, spacing, cards, inputs, progress bar and loader are measured from
// Cal AI's onboarding (refs in /home/box/onb-build/calai-refs, 828x1792 px =
// 414x896 pt @2x). Colors are PlaySave's app palette (STEEP light colorway):
// Cal AI white page → chalk #F3F8F1, Cal AI black → ink #0B2414, Cal AI tan
// accent → burnt orange #B84400, checks → field green #1A7338.
const QS = {
  bg: "#F3F8F1", ink: "#0B2414", field: "#1A7338", cta: "#0B2414", accent: "#B84400", accent2: "#FF8B2E",
  sub: "#55705E", faint: "#8FA898", card: "#FFFFFF", line: "rgba(11,36,20,0.12)",
  track: "rgba(11,36,20,0.10)", chip: "rgba(11,36,20,0.07)", disabled: "rgba(11,36,20,0.28)",
  iconWash: "#F3F8F1", fieldWash: "#E4F1E7",
  sans: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Inter', system-ui, sans-serif",
  ease: "cubic-bezier(0.32, 0.72, 0, 1)",
};
const QS_KEY = "playbook.onboarding.v2";
type QsStep = "welcome" | "name" | "role" | "level" | "school" | "side" | "sources" | "habit" | "goals" | "compare"
  | "thanks" | "building" | "results" | "label" | "celebrate" | "promo" | "signin" | "paywall";
// PLA-42: "promo" (Apple offer code) takes the slot right after the first save; "Save your progress" moves one step later.
const QS_STEPS: QsStep[] = ["welcome", "name", "role", "level", "school", "side", "sources", "habit", "goals", "compare",
  "thanks", "building", "results", "label", "celebrate", "promo", "signin", "paywall"];
type QsState = {
  step: QsStep; name: string; role: string | null; level: string | null; side: string | null;
  sources: string[]; habit: string | null; goals: string[]; label: string; labelCat: string | null; promo: string;
};
const QS_EMPTY: QsState = { step: "welcome", name: "", role: null, level: null, side: null, sources: [], habit: null, goals: [], label: "", labelCat: null, promo: "" };
const QS_ROLES = ["Head coach", "Offensive coordinator", "Defensive coordinator", "Position coach", "Analyst or other"];
const QS_LEVELS = ["Youth", "Middle school", "High school", "College", "Pro or semi-pro"];
const QS_SIDES = ["Offense", "Defense", "Special teams", "All of it"];
const QS_SOURCES = ["Instagram", "TikTok", "X", "YouTube", "Facebook", "Hudl or other"];
const QS_HABITS = ["Screen recordings", "Group chat", "Notebook or whiteboard", "Bookmarks", "No system yet"];
const QS_SUBS: Record<string, string> = {
  "Offense": "Schemes, concepts and routes", "Defense": "Fronts, coverages and blitzes",
  "Special teams": "Kicking, punting and returns", "All of it": "Every phase of the game",
  "Screen recordings": "They pile up in my camera roll", "Group chat": "I send clips to my staff chat",
  "Notebook or whiteboard": "I write plays down by hand", "Bookmarks": "Saved posts and links",
  "No system yet": "I scroll back to find them",
};
const QS_GOALS = ["Save plays I find", "Organize my playbook", "Prep for game week", "Share with my staff", "Teach my players"];
// The demo clip on "Label your first play": the app's own seeded feed clip
// (an X post the app already ships as /sample-play.mp4 — not IG/FB).
const QS_DEMO_CLIP = { src: "/sample-play.mp4", title: "Screen Pass – Bubble Concept", folder: "Screen Game" };
const QS_DEMO_URL = "https://x.com/i/status/1980441997854011558"; // the seeded X post that ships as /sample-play.mp4

function readQs(): QsState | null {
  try {
    const raw = JSON.parse(localStorage.getItem(QS_KEY) || "null");
    if (!raw || !QS_STEPS.includes(raw.step)) return null;
    const str = (v: unknown) => (typeof v === "string" ? v : null);
    const arr = (v: unknown) => (Array.isArray(v) ? v.filter((x: unknown) => typeof x === "string") : []);
    return {
      step: raw.step, name: str(raw.name) ?? "", role: str(raw.role), level: str(raw.level), side: str(raw.side),
      sources: arr(raw.sources), habit: str(raw.habit), goals: arr(raw.goals), label: str(raw.label) ?? "", labelCat: str(raw.labelCat), promo: str(raw.promo) ?? "",
    };
  } catch { return null; }
}
function writeQs(s: QsState) { try { localStorage.setItem(QS_KEY, JSON.stringify(s)); } catch { /* full */ } }
function clearQs() { try { localStorage.removeItem(QS_KEY); } catch { /* ignore */ } }
/** True while a coach is mid-onboarding (past the welcome screen). */
function onboardingInProgress(): boolean { return readQs() != null; }

/**
 * Apple's spring (WWDC23 "Animate with springs": SwiftUI .snappy = duration
 * 0.5 s, bounce 0.15; .bouncy = bounce 0.3) sampled into CSS linear().
 * Played over 1.2 × duration so the tail settles.
 */
function qsSpring(duration: number, bounce: number): string {
  const zeta = 1 - bounce, w = (2 * Math.PI) / duration, pts: string[] = [];
  for (let i = 0; i <= 40; i++) {
    const t = (i / 40) * duration * 1.2;
    let x: number;
    if (zeta < 1) { const wd = w * Math.sqrt(1 - zeta * zeta); x = 1 - Math.exp(-zeta * w * t) * (Math.cos(wd * t) + (zeta * w / wd) * Math.sin(wd * t)); }
    else x = 1 - Math.exp(-w * t) * (1 + w * t);
    pts.push((i === 40 ? 1 : x).toFixed(4));
  }
  return `linear(${pts.join(", ")})`;
}
const QS_SNAPPY = qsSpring(0.5, 0.15);
const QS_BOUNCY = qsSpring(0.5, 0.3);

const QS_CSS = `
:root { --qs-snappy: ${QS.ease}; --qs-bouncy: cubic-bezier(0.34, 1.56, 0.64, 1); }
@supports (transition-timing-function: linear(0, 1)) { :root { --qs-snappy: ${QS_SNAPPY}; --qs-bouncy: ${QS_BOUNCY}; } }
@keyframes qsFade { from { opacity: 0 } to { opacity: 1 } }
@keyframes qsSheetUp { from { transform: translateY(100%) } to { transform: none } }
@keyframes qsRise { from { transform: translateY(18px); opacity: 0 } to { transform: none; opacity: 1 } }
@keyframes qsPop { 0% { transform: scale(.6); opacity: 0 } 100% { transform: scale(1); opacity: 1 } }
@keyframes qsBump { 0% { transform: scale(1) } 40% { transform: scale(1.045) } 100% { transform: scale(1) } }
@keyframes qsDrawC { from { stroke-dashoffset: 290 } to { stroke-dashoffset: 0 } }
@keyframes qsDrawK { from { stroke-dashoffset: 80 } to { stroke-dashoffset: 0 } }
@keyframes qsConfetti {
  0% { transform: translate(0,0) rotate(0deg) scale(.6); opacity: 1 }
  55% { transform: translate(var(--dx), var(--dy)) rotate(var(--r)) scale(1); opacity: 1 }
  100% { transform: translate(calc(var(--dx) * 1.15), calc(var(--dy) + 160px)) rotate(calc(var(--r) * 1.6)) scale(1); opacity: 0 }
}
@keyframes qsSpin { to { transform: rotate(360deg) } }
@keyframes qsLine { from { stroke-dashoffset: 1 } to { stroke-dashoffset: 0 } }
@keyframes qsRipple { from { transform: scale(.8); opacity: .8 } to { transform: scale(2.3); opacity: 0 } }
[data-testid="onboarding"] { -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; -webkit-tap-highlight-color: transparent; touch-action: manipulation; }
[data-testid="onboarding"] input { -webkit-user-select: text; user-select: text; -webkit-touch-callout: default; }
[data-testid="onboarding"] button { -webkit-appearance: none; appearance: none; outline: none; -webkit-tap-highlight-color: transparent; }
[data-testid="onboarding"] button:focus-visible { outline: 2px solid #0B2414; outline-offset: 2px; }
.qs-press { transition: transform .22s var(--qs-snappy), opacity .22s ease; will-change: transform; }
.qs-press:active { transform: scale(0.975); opacity: .8; transition-duration: .06s; }
.qs-cta:active { transform: scale(0.985); opacity: .88; }
.qs-press:disabled:active { transform: none; opacity: 1; }
.qs-clip::-webkit-media-controls-start-playback-button { display: none !important; -webkit-appearance: none; }
.qs-clip::-webkit-media-controls { display: none !important; }
.qs-in { animation: qsRise .6s var(--qs-snappy) both; }
@media (max-height: 640px) {
  .qs-short-hide { display: none !important; }
}
@media (prefers-reduced-motion: reduce) {
  .qs-anim, .qs-anim *, .qs-in { animation-duration: 1ms !important; animation-iteration-count: 1 !important; transition: none !important; }
}`;

/**
 * Cal AI sizing, reverse-engineered as ratios (414 x 896 pt reference, refs
 * 03/04/06/12/17/19). Horizontal sizes and type scale with screen WIDTH
 * (--qs-sw = width / 414); vertical sizes scale with screen HEIGHT
 * (--qs-sh = height / 896). Each has a floor so 44 pt targets and legible
 * type survive on a 320 pt iPhone SE.
 */
const qsW = (n: number, min = 0) => `max(${min}px, calc(${n}px * var(--qs-sw, 1)))`;
const qsH = (n: number, min = 0) => `max(${min}px, calc(${n}px * var(--qs-sh, 1)))`;
const qsF = (n: number, min: number) => `clamp(${min}px, calc(${n}px * var(--qs-sw, 1)), ${(n * 1.08).toFixed(1)}px)`;
/** Card sub-label gray (Cal AI #7F7F80 on white), tuned to stay ≥4:1 on white. */
const QS_SUB_CARD = "#6A7F71";

/** Cal AI pinned CTA: 57.5 pt tall (6.4 % of height) full pill, 16.5 pt (4 % of width) side insets. */
function QsPrimary({ label, onPress, disabled = false, testId, light = false }: {
  label: string; onPress: () => void; disabled?: boolean; testId?: string; light?: boolean;
}) {
  return (
    <button type="button" className="qs-press qs-cta" data-testid={testId} disabled={disabled}
      onClick={() => { if (disabled) return; haptic("medium"); onPress(); }}
      style={{ width: "100%", height: `clamp(52px, ${qsH(57.5)}, 60px)`, borderRadius: 999, border: "none", fontFamily: QS.sans,
        background: disabled ? QS.disabled : light ? "#fff" : QS.cta, color: light ? QS.ink : "#fff",
        fontSize: qsF(17, 16), fontWeight: 600, letterSpacing: "-0.01em", cursor: disabled ? "default" : "pointer",
        transition: "background .18s ease, transform .22s var(--qs-snappy), opacity .22s ease" }}>
      {label}
    </button>
  );
}

function QsQuiet({ label, onPress, testId }: { label: React.ReactNode; onPress: () => void; testId?: string }) {
  return (
    <button type="button" className="qs-press" data-testid={testId} onClick={() => { haptic("light"); onPress(); }}
      style={{ width: "100%", minHeight: 44, marginTop: 2, background: "none", border: "none",
        color: QS.ink, fontSize: qsF(15, 14), fontWeight: 500, fontFamily: QS.sans, cursor: "pointer" }}>
      {label}
    </button>
  );
}

const QS_APPLE_GLYPH = (
  <svg width="16" height="19" viewBox="0 0 17 20" fill="currentColor" aria-hidden="true">
    <path d="M14.04 10.57c-.02-2.15 1.75-3.18 1.83-3.23-1-1.46-2.55-1.66-3.1-1.68-1.32-.14-2.58.78-3.25.78-.67 0-1.7-.76-2.8-.74C5.1 5.72 3.6 6.67 2.77 8.12 1.08 11.06 2.33 15.41 4 17.6c.83 1.18 1.82 2.5 3.12 2.45 1.25-.05 1.72-.8 3.23-.8 1.5 0 1.93.8 3.24.78 1.35-.02 2.2-1.2 3.02-2.39a10.8 10.8 0 001.38-2.75c-.03-.01-2.67-1.02-2.69-4.05-.02.13 0 .13 0 .13z"/>
    <path d="M11.72 3.44c.68-.83 1.14-1.98 1.01-3.13-1 .04-2.2.67-2.9 1.49-.63.72-1.19 1.88-1.04 2.99 1.11.08 2.25-.56 2.93-1.35z"/>
  </svg>
);

/** Cal AI ref 29: 62 pt pills (6.9 % of height). Apple stays black (Apple HIG), email is outlined. */
function QsAuthButton({ kind, onPress, testId }: { kind: "apple" | "email"; onPress: () => void; testId: string }) {
  const apple = kind === "apple";
  return (
    <button type="button" className="qs-press" data-testid={testId} onClick={() => { haptic("medium"); onPress(); }}
      style={{ width: "100%", height: `clamp(52px, ${qsH(62)}, 64px)`, borderRadius: 999, cursor: "pointer",
        border: apple ? "none" : `1px solid ${QS.line}`, background: apple ? "#000" : QS.card, color: apple ? "#fff" : QS.ink,
        display: "flex", alignItems: "center", justifyContent: "center", gap: 10,
        fontFamily: QS.sans, fontSize: qsF(17, 16), fontWeight: 600, letterSpacing: "-0.01em" }}>
      {apple ? QS_APPLE_GLYPH : (
        <svg width="20" height="16" viewBox="0 0 20 16" fill="none" aria-hidden="true"><rect x="1" y="1" width="18" height="14" rx="3" stroke="currentColor" strokeWidth="1.8"/><path d="m2 3 8 6 8-6" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round"/></svg>
      )}
      {apple ? "Sign in with Apple" : "Continue with email"}
    </button>
  );
}

/** Cal AI header: 39 pt circle (44 pt hit area) at x 18.5 pt, 3 pt bar 28 pt to its right. */
function QsTopBar({ index, total, onBack }: { index: number; total: number; onBack?: () => void }) {
  const pct = Math.max(0, Math.min(1, index / total));
  return (
    <div style={{ display: "flex", alignItems: "center", gap: qsW(28, 18), minHeight: 39,
      padding: `calc(${qsH(10, 6)} + var(--pb-safe-top, env(safe-area-inset-top))) ${qsW(32, 22)} 0 ${qsW(18.5, 16)}` }}>
      {onBack ? (
        <button type="button" aria-label="Back" data-pb-back data-testid="qs-back" onClick={() => { haptic("selection"); onBack(); }}
          className="qs-press"
          style={{ width: 39, height: 39, flex: "none", borderRadius: 20, display: "flex", alignItems: "center", justifyContent: "center",
            background: QS.chip, border: "none", cursor: "pointer", color: QS.ink, position: "relative" }}>
          <span aria-hidden="true" style={{ position: "absolute", inset: -3 }} />
          <svg width="17" height="14" viewBox="0 0 17 14" fill="none" aria-hidden="true">
            <path d="M16 7H1.8M7 1.5 1.5 7 7 12.5" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"/>
          </svg>
        </button>
      ) : <div style={{ width: 39, height: 39, flex: "none" }} />}
      <div role="progressbar" aria-label="Setup progress" aria-valuemin={0} aria-valuemax={total} aria-valuenow={index}
        data-testid="qs-progress"
        style={{ flex: 1, height: 3, borderRadius: 2, background: QS.track, overflow: "hidden" }}>
        <div style={{ height: "100%", width: `${pct * 100}%`, background: QS.ink, borderRadius: 2,
          transition: "width .6s var(--qs-snappy)" }} />
      </div>
    </div>
  );
}

/** Cal AI title: 30 pt bold / 39 pt pitch (7.25 % of width), 24 pt inset; 16 pt gray subtitle on a 20 pt pitch. */
function QsTitle({ title, sub, center = false }: { title: React.ReactNode; sub?: React.ReactNode; center?: boolean }) {
  return (
    <div className="qs-in" style={{ padding: `${qsH(14, 8)} ${qsW(24, 20)} 0`, textAlign: center ? "center" : "left" }}>
      <h1 style={{ margin: 0, fontFamily: QS.sans, fontSize: qsF(30, 25), lineHeight: 1.3, fontWeight: 700,
        letterSpacing: "-0.022em", color: QS.ink }}>{title}</h1>
      {sub && <p style={{ margin: `${qsH(10, 6)} 0 0`, fontSize: qsF(16, 15), lineHeight: 1.25, color: QS.sub, fontWeight: 400 }}>{sub}</p>}
    </div>
  );
}

/**
 * Cal AI option card (refs 03/04/06/12/17/19), as ratios of the 414 x 896 pt screen:
 * 63 pt tall (7.0 % of height; 86 pt = 9.6 % with a sub line), 24 pt side margins
 * (5.8 % of width), 12 pt radius, 40 pt icon circle 16 pt in (9.7 % of width), label
 * 12.5 pt after the circle, 17 pt / 500 label (#1E1A24) over a 14 pt / 400 gray sub line,
 * 23 pt radio 18 pt from the right. Selected: 2 pt ink ring + filled radio.
 */
function QsChoice({ label, sub, icon, selected, onPress, multi = false, index = 0, testId }: {
  label: string; sub?: string; icon?: React.ReactNode; selected: boolean; onPress: () => void;
  multi?: boolean; index?: number; testId?: string;
}) {
  const circle = qsW(40, 36);
  return (
    <button type="button" className="qs-press qs-card" role={multi ? "checkbox" : "radio"} aria-checked={selected} data-testid={testId}
      onClick={onPress}
      style={{ width: "100%", minHeight: sub ? qsH(86, 66) : qsH(63, 54),
        display: "flex", alignItems: "center", gap: qsW(12.5, 11), padding: `6px ${qsW(18, 14)} 6px ${qsW(16, 12)}`,
        borderRadius: qsW(12, 10), cursor: "pointer",
        textAlign: "left", fontFamily: QS.sans, background: QS.card, boxSizing: "border-box", border: "none",
        boxShadow: selected ? `inset 0 0 0 2px ${QS.ink}, 0 1px 2px rgba(11,36,20,0.04)` : `inset 0 0 0 1px ${QS.line}, 0 1px 2px rgba(11,36,20,0.03)`,
        transition: "box-shadow .15s ease, transform .22s var(--qs-snappy), opacity .22s ease",
        animation: `qsRise .6s var(--qs-snappy) backwards`, animationDelay: `${80 + index * 40}ms` }}>
      {icon && (
        <span aria-hidden="true" style={{ width: circle, height: circle, borderRadius: "50%", flex: "none", background: QS.iconWash,
          display: "flex", alignItems: "center", justifyContent: "center", color: QS.ink }}>{icon}</span>
      )}
      <span style={{ flex: 1, minWidth: 0 }}>
        <span style={{ display: "block", fontSize: qsF(17, 15), lineHeight: 1.2, fontWeight: 500, color: QS.ink, letterSpacing: "-0.012em" }}>{label}</span>
        {sub && <span style={{ display: "block", marginTop: 3, fontSize: qsF(14, 12.5), lineHeight: 1.25, fontWeight: 400, color: QS_SUB_CARD }}>{sub}</span>}
      </span>
      <span aria-hidden="true" style={{ width: qsW(24, 22), height: qsW(24, 22), borderRadius: "50%", flex: "none", boxSizing: "border-box",
        display: "flex", alignItems: "center", justifyContent: "center",
        background: selected ? QS.ink : "transparent", border: selected ? "none" : `1px solid rgba(11,36,20,0.2)`,
        transition: "background .15s ease" }}>
        {selected && (multi
          ? <svg width="12" height="10" viewBox="0 0 12 10" fill="none" style={{ animation: `qsPop .3s var(--qs-bouncy)` }}><path d="M1.5 5.2 4.5 8.2 10.5 1.8" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/></svg>
          : <span style={{ width: "34%", height: "34%", borderRadius: "50%", background: "#fff", animation: `qsPop .3s var(--qs-bouncy)` }} />)}
      </span>
    </button>
  );
}

/** Cal AI centers a short stack in the space between the title block and the pinned CTA (region ends at 84 % of height). */
function QsList({ children, label }: { children: React.ReactNode; label?: string }) {
  return (
    <div role={label ? "radiogroup" : undefined} aria-label={label}
      style={{ display: "flex", flexDirection: "column", gap: qsH(11, 8), padding: `${qsH(14, 10)} ${qsW(24, 18)} ${qsH(16, 12)}`, margin: "auto 0" }}>
      {children}
    </div>
  );
}

/** Cal AI pinned footer: CTA 16 pt from the edges and 16 pt above the home-indicator inset, soft fade above. */
function QsFooter({ children, fade = true }: { children: React.ReactNode; fade?: boolean }) {
  return (
    <div style={{ position: "relative", flex: "none", padding: `${qsH(16, 12)} ${qsW(16.5, 16)} calc(${qsH(16, 12)} + var(--pb-safe-bottom, env(safe-area-inset-bottom)))`,
      background: QS.bg, boxShadow: "0 -0.5px 0 rgba(11,36,20,0.07)" }}>
      {fade && <div aria-hidden="true" style={{ position: "absolute", left: 0, right: 0, top: -44, height: 44, pointerEvents: "none",
        background: `linear-gradient(to bottom, rgba(243,248,241,0), ${QS.bg})` }} />}
      {children}
    </div>
  );
}

// Simple line icons (no play diagrams).
const qi = (d: React.ReactNode) => <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">{d}</svg>;
const QS_ICONS: Record<string, React.ReactNode> = {
  "Head coach": qi(<><path d="M9 3h6v4H9z"/><path d="M6 5H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1h-1"/><path d="M8 12h8M8 16h5"/></>),
  "Offensive coordinator": qi(<><path d="M5 19 19 5"/><path d="M11 5h8v8"/></>),
  "Defensive coordinator": qi(<path d="M12 3 5 6v5c0 5 3.5 8.5 7 10 3.5-1.5 7-5 7-10V6z"/>),
  "Position coach": qi(<><circle cx="12" cy="8" r="4"/><path d="M5 21c0-4 3-6 7-6s7 2 7 6"/></>),
  "Analyst or other": qi(<><path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/></>),
  "Youth": qi(<><circle cx="12" cy="12" r="3"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2"/></>),
  "Middle school": qi(<><path d="M3 10 12 5l9 5-9 5z"/><path d="M7 12v4c3 2 7 2 10 0v-4"/></>),
  "High school": qi(<><path d="M4 21V9l8-5 8 5v12"/><path d="M9 21v-6h6v6"/></>),
  "College": qi(<><path d="M2 9 12 4l10 5-10 5z"/><path d="M6 11v5c4 3 8 3 12 0v-5M22 9v6"/></>),
  "Pro or semi-pro": qi(<><path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0z"/><path d="M7 6H4a3 3 0 0 0 3 4M17 6h3a3 3 0 0 1-3 4"/></>),
  "Offense": qi(<><path d="M5 12h14"/><path d="m13 6 6 6-6 6"/></>),
  "Defense": qi(<path d="M12 3 5 6v5c0 5 3.5 8.5 7 10 3.5-1.5 7-5 7-10V6z"/>),
  "Special teams": qi(<><path d="M12 2v20M5 7h14"/></>),
  "All of it": qi(<><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></>),
  "Screen recordings": qi(<><rect x="6" y="2" width="12" height="20" rx="2.5"/><circle cx="12" cy="12" r="3"/><circle cx="12" cy="12" r=".6" fill="currentColor"/></>),
  "Group chat": qi(<><path d="M20 12a8 8 0 0 1-11.6 7.1L4 20l1-4A8 8 0 1 1 20 12z"/><path d="M8.5 11.5h.01M12 11.5h.01M15.5 11.5h.01"/></>),
  "Notebook or whiteboard": qi(<><rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 3v18M12 8h4M12 12h4"/></>),
  "Bookmarks": qi(<path d="M6 3h12v18l-6-4-6 4z"/>),
  "No system yet": qi(<><circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.6 2.6 0 1 1 3.6 2.4c-.7.4-1.1.9-1.1 1.6M12 16.6h.01"/></>),
  "Save plays I find": qi(<><path d="M12 20.5s-8-4.6-8-10.2A4.3 4.3 0 0 1 12 8a4.3 4.3 0 0 1 8 2.3c0 5.6-8 10.2-8 10.2z"/></>),
  "Organize my playbook": qi(<><path d="M4 4h12a3 3 0 0 1 3 3v13H7a3 3 0 0 1-3-3z"/><path d="M4 17a3 3 0 0 1 3-3h12"/></>),
  "Prep for game week": qi(<><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></>),
  "Share with my staff": qi(<><circle cx="8" cy="9" r="3"/><circle cx="17" cy="10" r="2.5"/><path d="M2 20c0-3.5 2.7-5.5 6-5.5s6 2 6 5.5M15 15c3 0 6 1.5 6 4.5"/></>),
  "Teach my players": qi(<><path d="M3 5h18v11H3z"/><path d="M8 21h8M12 16v5"/></>),
};
// Simplified brand marks for the source cards (Cal AI ref 06 uses brand logos).
const QS_BRANDS: Record<string, React.ReactNode> = {
  Instagram: <span style={{ width: 22, height: 22, borderRadius: 6, background: "linear-gradient(45deg,#F58529,#DD2A7B 50%,#8134AF)", display: "flex", alignItems: "center", justifyContent: "center" }}><svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="#fff" strokeWidth="1.5"><rect x="1.5" y="1.5" width="11" height="11" rx="3.2"/><circle cx="7" cy="7" r="2.6"/><circle cx="10.4" cy="3.6" r=".5" fill="#fff"/></svg></span>,
  TikTok: <span style={{ width: 22, height: 22, borderRadius: 6, background: "#000", display: "flex", alignItems: "center", justifyContent: "center" }}><svg width="12" height="14" viewBox="0 0 12 14" fill="#fff"><path d="M8.6 0c.3 1.7 1.3 2.8 3.1 2.9v2.3c-1.1 0-2.1-.3-3-.9v4.3C8.7 11.5 6.9 14 4.4 14 2 14 0 12.2 0 9.8s2-4.3 4.6-4.1v2.4c-1.1-.3-2.2.5-2.2 1.7 0 1 .8 1.8 1.9 1.8 1.2 0 2-.9 2-2.2V0z"/></svg></span>,
  X: <span style={{ width: 22, height: 22, borderRadius: 6, background: "#000", display: "flex", alignItems: "center", justifyContent: "center" }}><svg width="12" height="12" viewBox="0 0 24 24" fill="#fff"><path d="M18.2 2h3.4l-7.4 8.5L23 22h-6.8l-5.3-7-6.1 7H1.4l7.9-9L1 2h7l4.8 6.4zm-1.2 18h1.9L7.1 3.9H5.1z"/></svg></span>,
  YouTube: <span style={{ width: 22, height: 22, borderRadius: 6, background: "#FF0000", display: "flex", alignItems: "center", justifyContent: "center" }}><svg width="10" height="10" viewBox="0 0 10 10" fill="#fff"><path d="M2 1v8l7-4z"/></svg></span>,
  Facebook: <span style={{ width: 22, height: 22, borderRadius: 11, background: "#1877F2", display: "flex", alignItems: "flex-end", justifyContent: "center", overflow: "hidden" }}><svg width="10" height="17" viewBox="0 0 10 17" fill="#fff"><path d="M6.5 17V9.6h2.4l.4-2.8H6.5V5c0-.8.3-1.4 1.4-1.4h1.5V1.1C9.1 1 8.2 1 7.3 1 5.2 1 3.7 2.3 3.7 4.6v2.2H1.3v2.8h2.4V17z"/></svg></span>,
  "Hudl or other": <span style={{ width: 22, height: 22, borderRadius: 6, background: QS.accent, display: "flex", alignItems: "center", justifyContent: "center", color: "#fff", fontSize: 13, fontWeight: 800 }}>+</span>,
};

const QS_FOLDER_SVG = (fill: string, w = 30) => (
  <svg width={w} height={w * 0.8} viewBox="0 0 34 28" aria-hidden="true">
    <path d="M2 6a3 3 0 0 1 3-3h8l3 3h13a3 3 0 0 1 3 3v14a3 3 0 0 1-3 3H5a3 3 0 0 1-3-3z" fill={fill} />
  </svg>
);

/**
 * Real football footage used as "the clip" in the onboarding demos.
 * Source: Pexels video 34396408 by Jesus Rivera (Pexels License, free for
 * commercial use) — trimmed to 7.5 s, 640x360, H.264, no audio (~0.5 MB).
 * Muted + playsInline + autoplay so iOS plays it inline with no play button.
 */
const QS_CLIP = {
  src: "/onboarding/football-play.mp4",
  poster: "/onboarding/football-play-poster.jpg",
  still: "/onboarding/football-play-thumb.jpg",
};
function QsClip({ onTime, testId }: { onTime?: (t: number) => void; testId?: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  const reduced = useReducedMotion();
  const onTimeRef = useRef(onTime);
  onTimeRef.current = onTime;
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    v.muted = true; v.defaultMuted = true; v.playsInline = true;
    v.setAttribute("webkit-playsinline", "");
    if (reduced) { v.pause(); return; }
    const go = () => { const r = v.play(); if (r) r.catch(() => {}); };
    // Loop by hand: restart on "ended" (more reliable than the loop attribute in some WebKit builds).
    const again = () => { try { v.currentTime = 0; } catch { /* ignore */ } go(); };
    let raf = 0;
    const tick = () => { onTimeRef.current?.(v.currentTime); raf = requestAnimationFrame(tick); };
    if (onTimeRef.current) raf = requestAnimationFrame(tick);
    go();
    v.addEventListener("canplay", go);
    v.addEventListener("ended", again);
    return () => { cancelAnimationFrame(raf); v.removeEventListener("canplay", go); v.removeEventListener("ended", again); };
  }, [reduced]);
  return (
    <video ref={ref} className="qs-clip" data-testid={testId} src={QS_CLIP.src} poster={QS_CLIP.poster}
      autoPlay={!reduced} muted playsInline preload="auto" disablePictureInPicture disableRemotePlayback
      controls={false} aria-hidden="true" tabIndex={-1}
      style={{ width: "100%", height: "100%", objectFit: "cover", display: "block", pointerEvents: "none", background: "#1A7338" }} />
  );
}

/**
 * Screen 1 hero — Cal AI ref 01 puts a real phone on the welcome screen. Ours
 * shows exactly what PlaySave does, on a loop (~9 s): a feed post plays a real
 * football clip → a finger taps Share → taps PlaySave in the share sheet →
 * "Saved to PlaySave" → the play lands in a PlaySave folder.
 *
 * Touch indicator: modelled on iOS "Show Touches" / App Store app-preview taps
 * — a translucent gray disc with a white rim that glides to its target on a
 * spring (700 ms .snappy), dips to 78 % on touch-down (80 ms), and emits one
 * ripple ring (500 ms ease-out) on press, then lifts. Entrances use the same
 * WWDC23 spring curves as the rest of onboarding (.snappy / .bouncy).
 * The post is a generic feed layout (no real brand marks).
 */
const QS_PHONE_W = 250, QS_PHONE_H = 512;
/** [ms from loop start, phase] — the loop is QS_PHONE_LOOP ms long. */
const QS_PHONE_TL: [number, number][] = [[0, 0], [600, 1], [900, 2], [1650, 3], [1900, 4], [2500, 5], [3300, 6], [3550, 7], [5000, 8], [5700, 9], [6400, 10]];
const QS_PHONE_LOOP = 9000;
/**
 * Where the touch indicator rests per phase, in screen points (the screen div is 236 x 498 inside the
 * 250 x 512 phone). Phases 2-4 sit on the Share icon, 5-7 on the PlaySave tile. These are only the
 * first-paint fallback: QsPhoneDemo measures the real icons (offset chain, so it is exact at any
 * size) and replaces them. Share icon centre = feed row (12, 280) + svg (64, 1) + half of 22 = (87, 292);
 * PlaySave tile = sheet (bottom 0, h 232) + handle/header/padding → icon box 44 tall, 3rd of 4 in the row = (144, 372.5).
 */
const QS_FINGER: Record<number, [number, number]> = {
  0: [196, 452], 1: [196, 436], 2: [87, 292], 3: [87, 292], 4: [87, 292], 5: [144, 372.5], 6: [144, 372.5], 7: [144, 372.5],
};
/** Centre of `el` in `root` coordinates, from layout offsets (ignores transforms like the sheet's slide-in). */
function qsCenterIn(el: HTMLElement, root: HTMLElement): [number, number] {
  let x = 0, y = 0, n: HTMLElement | null = el;
  while (n && n !== root) { x += n.offsetLeft; y += n.offsetTop; n = n.offsetParent as HTMLElement | null; }
  return [x + el.offsetWidth / 2, y + el.offsetHeight / 2];
}

function QsPhoneDemo() {
  const reduced = useReducedMotion();
  const [ph, setPh] = useState(reduced ? 10 : 0);
  useEffect(() => {
    if (reduced) return;
    let timers: number[] = [];
    const run = () => {
      timers = QS_PHONE_TL.map(([ms, p]) => window.setTimeout(() => setPh(p), ms));
      timers.push(window.setTimeout(run, QS_PHONE_LOOP));
      timers.push(window.setTimeout(() => setPh(11), QS_PHONE_LOOP - 450)); // fade out before the loop restarts
    };
    run();
    return () => timers.forEach(t => window.clearTimeout(t));
  }, [reduced]);

  // Scale the whole phone to the space it is given (≈60 % of width like Cal AI, never taller than its slot).
  const slot = useRef<HTMLDivElement | null>(null);
  const [k, setK] = useState(0.8);
  useLayoutEffect(() => {
    const el = slot.current;
    if (!el) return;
    const fit = () => {
      const w = el.clientWidth, h = el.clientHeight;
      if (!w || !h) return;
      setK(Math.max(0.4, Math.min((w * 0.6) / QS_PHONE_W, (h - 6) / QS_PHONE_H, 1.25)));
    };
    fit();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(fit) : null;
    ro?.observe(el);
    window.addEventListener("resize", fit);
    return () => { ro?.disconnect(); window.removeEventListener("resize", fit); };
  }, []);

  const feed = ph < 8 || ph === 11;
  const sheet = ph >= 4 && ph <= 6;
  const confirm = ph === 7;
  const app = ph >= 8 && ph <= 10;
  const out = ph === 11;
  const fingerOn = ph >= 1 && ph <= 6;
  const screenRef = useRef<HTMLDivElement | null>(null);
  const [tap, setTap] = useState<{ share: [number, number]; save: [number, number] }>({ share: QS_FINGER[2], save: QS_FINGER[5] });
  useLayoutEffect(() => {
    const root = screenRef.current;
    if (!root) return;
    const sh = root.querySelector<HTMLElement>('[data-testid="qs-phone-share"]');
    const sv = root.querySelector<HTMLElement>('[data-testid="qs-phone-save-icon"]');
    // The share glyph is an <svg> (no offset*): measure its wrapper's box via the parent row + its own left/top.
    const shC: [number, number] | null = sh ? (() => { const r = sh.parentElement as HTMLElement; const [rx, ry] = qsCenterIn(r, root); const left = parseFloat(sh.style.left) || 0, top = parseFloat(sh.style.top) || 0, w = parseFloat(sh.getAttribute("width") || "22"), h = parseFloat(sh.getAttribute("height") || "22"); return [rx - r.offsetWidth / 2 + left + w / 2, ry - r.offsetHeight / 2 + top + h / 2]; })() : null;
    const svC = sv ? qsCenterIn(sv, root) : null;
    setTap(t => ({ share: shC ?? t.share, save: svC ?? t.save }));
  }, []);
  const [fx, fy] = ph <= 1 || ph >= 8 ? (QS_FINGER[Math.min(ph, 7)] ?? QS_FINGER[7]) : ph <= 4 ? tap.share : tap.save;
  const pressing = ph === 3 || ph === 6;
  const spring = "var(--qs-snappy)", bounce = "var(--qs-bouncy)";
  const ico = { fill: "none", stroke: "#111", strokeWidth: 1.8, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  const appIcon = (bg: string, glyph: React.ReactNode, label: string, hot = false) => (
    <div style={{ width: 52, textAlign: "center" }}>
      <div data-testid={hot ? "qs-phone-save-icon" : undefined} style={{ width: 44, height: 44, margin: "0 auto", borderRadius: 11, background: bg, display: "flex", alignItems: "center", justifyContent: "center",
        transform: hot && ph === 6 ? "scale(.92)" : "none", transition: `transform .15s ${spring}` }}>{glyph}</div>
      <div style={{ marginTop: 4, fontSize: 9, color: "#222", fontWeight: 500 }}>{label}</div>
    </div>
  );
  const row = (w: number) => <div style={{ height: 7, width: w, borderRadius: 4, background: "#E3E3E8" }} />;

  return (
    <div ref={slot} style={{ flex: 1, minHeight: 0, display: "flex", justifyContent: "center", alignItems: "center" }}>
      <div data-testid="qs-welcome-demo" data-stage={ph} role="img" aria-label="A feed post with a football play: tap Share, tap PlaySave, and the play is saved into a folder"
        className="qs-anim qs-in" style={{ width: QS_PHONE_W * k, height: QS_PHONE_H * k, flex: "none", position: "relative", animationDelay: "40ms" }}>
        <div style={{ position: "absolute", left: 0, top: 0, width: QS_PHONE_W, height: QS_PHONE_H, transform: `scale(${k})`, transformOrigin: "0 0" }}>
          {/* side buttons */}
          {[[92, 24], [132, 40], [182, 40]].map(([t, h], i) => <span key={i} aria-hidden="true" style={{ position: "absolute", left: -3, top: t, width: 4, height: h, borderRadius: 2, background: "#1b1e1c" }} />)}
          <span aria-hidden="true" style={{ position: "absolute", right: -3, top: 150, width: 4, height: 62, borderRadius: 2, background: "#1b1e1c" }} />
          {/* bezel */}
          <div style={{ position: "absolute", inset: 0, borderRadius: 42, background: "linear-gradient(160deg,#2b302d,#0a0c0b 60%)",
            boxShadow: "inset 0 0 0 1.5px #454b47, 0 24px 48px rgba(11,36,20,.30), 0 6px 14px rgba(11,36,20,.18)" }} />
          {/* screen */}
          <div ref={screenRef} data-testid="qs-phone-screen" style={{ position: "absolute", left: 7, top: 7, right: 7, bottom: 7, borderRadius: 35, overflow: "hidden", background: "#fff", isolation: "isolate" }}>
            {/* FEED */}
            <div style={{ position: "absolute", inset: 0, opacity: feed && !out ? 1 : 0, transition: "opacity .3s ease", background: "#fff" }}>
              <div style={{ position: "absolute", left: 14, right: 12, top: 46, height: 30, display: "flex", alignItems: "center", gap: 8 }}>
                <span style={{ width: 28, height: 28, borderRadius: 14, background: "conic-gradient(#FF8B2E,#B84400,#1A7338,#FF8B2E)", padding: 2, boxSizing: "border-box" }}>
                  <span style={{ display: "block", width: "100%", height: "100%", borderRadius: "50%", background: "#fff", border: "2px solid #fff", boxSizing: "border-box", backgroundImage: `url(${QS_CLIP.still})`, backgroundSize: "cover" }} />
                </span>
                <span style={{ fontSize: 11, fontWeight: 700, color: "#111", flex: 1 }}>fridaynightfilm</span>
                <span style={{ fontSize: 16, color: "#111", letterSpacing: 1, lineHeight: 1 }}>···</span>
              </div>
              <div style={{ position: "absolute", left: 0, right: 0, top: 82, height: 190, background: "#1A7338" }}>
                <QsClip testId="qs-phone-clip" />
              </div>
              <div style={{ position: "absolute", left: 12, right: 12, top: 280, height: 24 }}>
                <svg width="22" height="22" viewBox="0 0 24 24" style={{ position: "absolute", left: 0, top: 1 }} {...ico}><path d="M12 20.5s-8-4.6-8-10.2A4.3 4.3 0 0 1 12 8a4.3 4.3 0 0 1 8 2.3c0 5.6-8 10.2-8 10.2z"/></svg>
                <svg width="22" height="22" viewBox="0 0 24 24" style={{ position: "absolute", left: 32, top: 1 }} {...ico}><path d="M20.5 12a8.5 8.5 0 0 1-12.4 7.5L3.5 20.5l1.1-4.4A8.5 8.5 0 1 1 20.5 12z"/></svg>
                <svg width="22" height="22" viewBox="0 0 24 24" data-testid="qs-phone-share" style={{ position: "absolute", left: 64, top: 1 }} {...ico}><path d="M21 3 10.5 13.5M21 3l-6.5 18-4-7.5L3 9.5z"/></svg>
                <svg width="20" height="22" viewBox="0 0 24 24" style={{ position: "absolute", right: 0, top: 1 }} {...ico}><path d="M6 3.5h12v17l-6-4.5-6 4.5z"/></svg>
              </div>
              <div style={{ position: "absolute", left: 14, top: 312, fontSize: 10.5, fontWeight: 700, color: "#111" }}>1,284 likes</div>
              <div style={{ position: "absolute", left: 14, right: 14, top: 328, fontSize: 10.5, lineHeight: 1.35, color: "#222" }}>
                <b>fridaynightfilm</b> Trips Right Mesh. Run it Friday.
              </div>
              <div style={{ position: "absolute", left: 14, top: 362 }}>{row(150)}</div>
              <div style={{ position: "absolute", left: 14, right: 12, top: 392, display: "flex", alignItems: "center", gap: 8 }}>
                <span style={{ width: 24, height: 24, borderRadius: 12, background: "#E3E3E8" }} />{row(90)}
              </div>
              <div style={{ position: "absolute", left: 0, right: 0, top: 424, height: 70, background: "#F2F2F5" }} />
            </div>

            {/* SHARE SHEET */}
            <div aria-hidden="true" style={{ position: "absolute", inset: 0, background: "rgba(0,0,0,.38)", opacity: sheet ? 1 : 0, transition: "opacity .3s ease" }} />
            <div aria-hidden="true" style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: 232, background: "#F2F2F7", borderRadius: "20px 20px 0 0",
              transform: sheet ? "none" : "translateY(104%)", transition: `transform ${sheet ? ".55s" : ".35s"} ${spring}` }}>
              <div style={{ width: 34, height: 4, borderRadius: 2, background: "#C7C7CC", margin: "7px auto 0" }} />
              <div style={{ display: "flex", alignItems: "center", gap: 9, margin: "11px 14px 0", paddingBottom: 10, borderBottom: "0.5px solid #D8D8DD" }}>
                <img src={QS_CLIP.still} alt="" style={{ width: 38, height: 38, borderRadius: 8, objectFit: "cover" }} />
                <div><div style={{ fontSize: 11, fontWeight: 600, color: "#111" }}>Trips Right Mesh</div><div style={{ fontSize: 9.5, color: "#8E8E93" }}>Video · Share</div></div>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", padding: "14px 14px 0" }}>
                {appIcon("#34C759", <svg width="22" height="22" viewBox="0 0 24 24" fill="#fff"><path d="M12 4c5 0 9 3.2 9 7.2S17 18.4 12 18.4c-1 0-1.9-.1-2.800-.4L5 20l1.200-3.400C4.200 15.300 3 13.400 3 11.200 3 7.200 7 4 12 4z"/></svg>, "Messages")}
                {appIcon("#0A84FF", <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="1.8" strokeLinejoin="round"><rect x="3" y="6" width="18" height="12" rx="2"/><path d="m3.5 7.5 8.500 6 8.500-6"/></svg>, "Mail")}
                {appIcon(QS.ink, QS_FOLDER_SVG(QS.accent2, 26), "PlaySave", true)}
                {appIcon("#FFD60A", <svg width="20" height="22" viewBox="0 0 24 24" fill="none" stroke="#6b5200" strokeWidth="1.8" strokeLinecap="round"><path d="M6 4h12v16H6zM9 9h6M9 13h6"/></svg>, "Notes")}
              </div>
              <div style={{ margin: "16px 14px 0", borderRadius: 11, background: "#fff", padding: "11px 12px", display: "flex", flexDirection: "column", gap: 13 }}>
                {row(92)}{row(120)}
              </div>
            </div>

            {/* CONFIRMATION (share extension) */}
            <div aria-hidden="true" style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", pointerEvents: "none", opacity: confirm ? 1 : 0, transition: "opacity .2s" }}>
              <div style={{ width: 150, padding: "18px 12px 16px", borderRadius: 18, background: "rgba(255,255,255,.96)", textAlign: "center",
                boxShadow: "0 12px 34px rgba(0,0,0,.28)", transform: confirm ? "scale(1)" : "scale(.7)", transition: `transform .5s ${bounce}` }}>
                <div style={{ width: 40, height: 40, borderRadius: 20, background: QS.field, margin: "0 auto", display: "flex", alignItems: "center", justifyContent: "center" }}>
                  <svg width="20" height="16" viewBox="0 0 12 10" fill="none"><path d="M1.5 5.2 4.5 8.2 10.5 1.8" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/></svg>
                </div>
                <div style={{ marginTop: 9, fontSize: 13, fontWeight: 700, color: QS.ink }}>Saved to PlaySave</div>
                <div style={{ marginTop: 2, fontSize: 10, color: QS.sub }}>Trips Right Mesh</div>
              </div>
            </div>

            {/* PLAYSAVE: the play lands in a folder */}
            <div style={{ position: "absolute", inset: 0, background: QS.bg, opacity: app ? 1 : 0, transition: "opacity .3s ease" }}>
              <div style={{ position: "absolute", left: 16, top: 52, fontSize: 21, fontWeight: 700, color: QS.ink, letterSpacing: "-0.02em" }}>Playbook</div>
              {["Quick Game", "Play Action", "Screen Game", "Inside Zone"].map((n, i) => {
                const hit = n === "Play Action", landed = hit && ph === 10;
                return (
                  <div key={n} style={{ position: "absolute", left: 12, right: 12, top: 92 + i * 62, height: 52, borderRadius: 13, background: "#fff", display: "flex", alignItems: "center", gap: 10, padding: "0 12px", boxSizing: "border-box",
                    boxShadow: landed ? `inset 0 0 0 2px ${QS.ink}` : `inset 0 0 0 1px ${QS.line}`, transform: landed ? "scale(1.03)" : "none", transition: `transform .45s ${bounce}, box-shadow .2s` }}>
                    <span style={{ width: 36, height: 26, display: "flex", alignItems: "center" }}>
                      {landed ? <img src={QS_CLIP.still} alt="" style={{ width: 36, height: 26, borderRadius: 6, objectFit: "cover" }} /> : QS_FOLDER_SVG(i % 2 ? QS.accent : QS.field, 28)}
                    </span>
                    <span style={{ flex: 1, fontSize: 13, fontWeight: 600, color: QS.ink }}>{n}</span>
                    <span style={{ fontSize: 12, fontWeight: 600, color: landed ? QS.accent : QS.faint }}>{landed ? "1 play" : "0 plays"}</span>
                  </div>
                );
              })}
              <img src={QS_CLIP.still} alt="" aria-hidden="true" style={{ position: "absolute", objectFit: "cover", pointerEvents: "none",
                left: ph >= 9 ? 24 : 61, top: ph >= 9 ? 155 : 190, width: ph >= 9 ? 36 : 112, height: ph >= 9 ? 26 : 66, borderRadius: ph >= 9 ? 6 : 10,
                opacity: ph === 8 || ph === 9 ? 1 : 0, boxShadow: "0 8px 22px rgba(11,36,20,.3)",
                transform: ph === 8 ? "scale(.7)" : "none",
                transition: ph === 8 ? "none" : `left .6s ${bounce}, top .6s ${spring}, width .6s ${bounce}, height .6s ${bounce}, border-radius .6s, opacity .15s ${ph === 10 ? "0s" : ".5s"}` }} />
            </div>

            {/* status bar + island */}
            <div aria-hidden="true" style={{ position: "absolute", left: 0, right: 0, top: 0, height: 40, color: "#111" }}>
              <span style={{ position: "absolute", left: 24, top: 15, fontSize: 11.5, fontWeight: 700 }}>9:41</span>
              <span style={{ position: "absolute", right: 20, top: 17, width: 20, height: 9, borderRadius: 3, border: "1.2px solid #111", boxSizing: "border-box", padding: 1 }}><span style={{ display: "block", height: "100%", width: "80%", background: "#111", borderRadius: 1 }} /></span>
              <span style={{ position: "absolute", left: "50%", top: 9, width: 72, height: 21, marginLeft: -36, borderRadius: 11, background: "#000" }} />
            </div>
            <div aria-hidden="true" style={{ position: "absolute", left: "50%", bottom: 6, width: 78, height: 3.500, marginLeft: -39, borderRadius: 2, background: "#111" }} />

            {/* touch indicator */}
            <div aria-hidden="true" data-testid="qs-phone-finger" style={{ position: "absolute", left: 0, top: 0, width: 38, height: 38, marginLeft: -19, marginTop: -19, pointerEvents: "none",
              transform: `translate(${fx}px, ${fy}px)`, opacity: fingerOn ? 1 : 0,
              transition: ph === 0 ? "none" : `transform .7s ${spring}, opacity .25s ease` }}>
              <span style={{ display: "block", width: "100%", height: "100%", borderRadius: "50%", boxSizing: "border-box",
                background: pressing ? "rgba(90,90,98,.72)" : "rgba(120,120,128,.5)", border: "2px solid rgba(255,255,255,.92)",
                boxShadow: "0 3px 12px rgba(0,0,0,.35)", transform: pressing ? "scale(.78)" : "scale(1)", transition: `transform ${pressing ? ".08s" : ".18s"} ease-out, background .1s` }} />
              {pressing && <span key={ph} style={{ position: "absolute", inset: 0, borderRadius: "50%", border: "2px solid rgba(255,255,255,.9)", animation: "qsRipple .5s ease-out both" }} />}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Screen 9 — Cal AI "Cal AI creates long-term results" (ScreensDesign still, 2160 x 4670, plus the
 * Exposing-Cal-AI walkthrough recording). Layout copied from it: light card with a regular-weight
 * chart title at the top-left, two dotted guide lines, a black curve that starts on a hollow ring at
 * the left and finishes on a hollow ring at the right over a soft grey area, a coloured competitor
 * curve that goes the wrong way, a black baseline, a legend (brand mark + name + dark pill) at the
 * bottom-left, "Month 1 / Month 6" axis labels and one line of caption under the card.
 * Ours mirrors it for "better coach": PlaySave rises (organised plays add up), "Without" rises then
 * falls back (plays lost in screenshots). Purely qualitative: no numbers, no percentages.
 * Motion: Cal AI's "great potential" chart draws left to right over ~2 s in the recording; same here
 * (ink 1.6 s, orange 1.4 s, ease-out), then the end ring pops and the labels fade in.
 */
const QS_GROWTH_INK = "M8,132 C84,132 112,122 150,92 C196,58 232,30 292,30";
const QS_GROWTH_OUT = "M8,132 C40,132 64,92 104,88 C150,84 190,140 292,146";
function QsGrowth() {
  useEffect(() => { const t = window.setTimeout(() => haptic("soft"), 1750); return () => window.clearTimeout(t); }, []);
  const ease = "cubic-bezier(.3,.6,.2,1)";
  return (
    <div className="qs-in" data-testid="qs-growth" style={{ margin: "auto 24px", padding: "18px 18px 16px", borderRadius: 22, background: QS.card,
      boxShadow: "0 4px 20px rgba(11,36,20,0.07)", animationDelay: "80ms" }}>
      <div style={{ fontSize: 20, fontWeight: 400, color: QS.ink, letterSpacing: "-0.01em" }}>Your coaching</div>
      <div style={{ marginTop: 8, display: "flex", alignItems: "center", gap: 6, fontSize: 14, fontWeight: 700, color: QS.ink, animation: `qsFade .5s ease-out .5s both` }}>
        {QS_FOLDER_SVG(QS.ink, 18)}PlaySave
        <span style={{ padding: "2px 9px", borderRadius: 999, background: QS.ink, color: "#fff", fontSize: 11, fontWeight: 500 }}>Playbook</span>
      </div>
      <svg viewBox="0 0 300 170" width="100%" role="img" aria-label="Line chart: with PlaySave your coaching keeps climbing; without it the early gains fade" style={{ display: "block", marginTop: 6, overflow: "visible" }}>
        <defs>
          <linearGradient id="qsGrowthArea" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="rgba(11,36,20,0.10)" /><stop offset="1" stopColor="rgba(11,36,20,0.02)" />
          </linearGradient>
        </defs>
        <line x1="8" x2="292" y1="44" y2="44" stroke="rgba(11,36,20,0.22)" strokeWidth="1" strokeDasharray="2 4" />
        <line x1="8" x2="292" y1="96" y2="96" stroke="rgba(11,36,20,0.22)" strokeWidth="1" strokeDasharray="2 4" />
        <path d={`${QS_GROWTH_INK} L292,150 L8,150 Z`} fill="url(#qsGrowthArea)" style={{ animation: `qsFade .7s ease-out 1.1s both` }} />
        <path d={QS_GROWTH_OUT} pathLength={1} fill="none" stroke={QS.accent} strokeWidth="3" strokeLinecap="round"
          style={{ strokeDasharray: 1, animation: `qsLine 1.4s ${ease} .3s both` }} />
        <path d={QS_GROWTH_INK} pathLength={1} fill="none" stroke={QS.ink} strokeWidth="3" strokeLinecap="round"
          style={{ strokeDasharray: 1, animation: `qsLine 1.6s ${ease} .25s both` }} />
        <line x1="8" x2="292" y1="150" y2="150" stroke={QS.ink} strokeWidth="1.6" />
        <circle cx="8" cy="132" r="6" fill="#fff" stroke={QS.ink} strokeWidth="2.5" />
        <circle cx="292" cy="30" r="6" fill="#fff" stroke={QS.ink} strokeWidth="2.5" style={{ transformBox: "fill-box", transformOrigin: "center", animation: `qsPop .45s var(--qs-bouncy) 1.75s both` }} />
        <text x="292" y="116" textAnchor="end" fontSize="12.5" fill={QS.accent} fontWeight="500" style={{ animation: `qsFade .5s ease-out 1.5s both` }}>Without PlaySave</text>
      </svg>
      <div style={{ display: "flex", justifyContent: "space-between", marginTop: 6, fontSize: 15, color: QS.ink }}>
        <span>Today</span><span>Game day</span>
      </div>
      <div style={{ marginTop: 14, fontSize: 14, lineHeight: 1.3, color: QS.sub, textAlign: "center" }}>Save once. Find it on game day.</div>
    </div>
  );
}

/**
 * Confetti burst, the same piece model as the celebrate screen (Duolingo lesson-complete confetti:
 * ~30 pieces, two shapes, five palette colours, fan out 110-200 pt and fall with gravity over ~1.3 s,
 * stagger 0-72 ms). Pieces originate at the centre of the nearest `position: relative` box.
 */
function QsBurst({ count = 30, delay = 250, reduced = false }: { count?: number; delay?: number; reduced?: boolean }) {
  if (reduced) return null;
  const colors = [QS.accent, QS.field, QS.ink, QS.accent2, "#FFFFFF"];
  return (
    <span aria-hidden="true" data-testid="qs-burst" style={{ position: "absolute", left: "50%", top: "50%", width: 0, height: 0, pointerEvents: "none", zIndex: 2 }}>
      {Array.from({ length: count }, (_, i) => {
        const a = (i / count) * Math.PI * 2 + (i % 3) * 0.2;
        const r = 110 + ((i * 37) % 90);
        const w = i % 2 ? 8 : 6, h = i % 2 ? 12 : 6;
        return (
          <span key={i} style={{ position: "absolute", left: -w / 2, top: -h / 2, width: w, height: h, borderRadius: w === h ? 3 : 2,
            background: colors[i % colors.length], boxShadow: colors[i % colors.length] === "#FFFFFF" ? "0 0 0 1px rgba(11,36,20,.15)" : undefined,
            ["--dx" as string]: `${Math.cos(a) * r}px`, ["--dy" as string]: `${Math.sin(a) * r - 40}px`, ["--r" as string]: `${((i * 53) % 360) - 180}deg`,
            animation: `qsConfetti 1.3s cubic-bezier(.2,.7,.3,1) ${delay + (i % 5) * 18}ms both` } as React.CSSProperties} />
        );
      })}
    </span>
  );
}

/** Screens 10 and 14 header art — Cal AI ref 21/26: soft gradient ring around a line icon. */
function QsRing({ children }: { children: React.ReactNode }) {
  return (
    <div className="qs-in" style={{ width: "clamp(150px, 26vh, 220px)", aspectRatio: "1", borderRadius: "50%", margin: "0 auto",
      background: `conic-gradient(from 200deg, ${QS.accent2}55, ${QS.field}44, ${QS.accent}55, ${QS.accent2}55)`,
      display: "flex", alignItems: "center", justifyContent: "center" }}>
      <div style={{ width: "82%", aspectRatio: "1", borderRadius: "50%", background: QS.bg, display: "flex", alignItems: "center", justifyContent: "center", color: QS.ink }}>
        {children}
      </div>
    </div>
  );
}
const QS_WHISTLE = (
  <svg width="64" height="64" viewBox="0 0 64 64" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="26" cy="38" r="14"/><path d="M36 28 54 22v10l-14 4"/><circle cx="26" cy="38" r="4"/><path d="M12 30 6 22"/><path d="M8 20a3 3 0 1 1 4 4"/>
  </svg>
);

/**
 * Screen 11 — Cal AI ref 27: big %, warm gradient bar, status line, and a
 * white checklist card. ~4 s, then it moves on by itself (Cal AI has no CTA here).
 */
function QsBuilding({ name, onReady }: { name: string; onReady: () => void }) {
  const DURATION = 4000;
  const items = ["Your folders", "Your sources", "Your playbook"];
  const lines = ["Making your folders…", "Adding your sources…", "Building your playbook…"];
  const [t, setT] = useState(0);
  const done = t >= 1;
  useEffect(() => {
    const start = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / DURATION);
      setT(p);
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);
  useEffect(() => {
    if (!done) return;
    haptic("success");
    const k = window.setTimeout(onReady, 700);
    return () => window.clearTimeout(k);
  }, [done]); // eslint-disable-line react-hooks/exhaustive-deps
  // Cal AI's counter eases out (fast start, slow finish).
  const pct = Math.round((1 - Math.pow(1 - t, 2.2)) * 100);
  const stepNow = Math.min(2, Math.floor(t * 3));
  return (
    <div style={{ flex: 1, display: "flex", flexDirection: "column", justifyContent: "center", padding: "calc(12px + var(--pb-safe-top, env(safe-area-inset-top))) 24px 24px" }}>
      <div className="qs-in" style={{ textAlign: "center" }}>
        <div data-testid="qs-building-pct" style={{ fontSize: "clamp(52px, 7.6vh, 68px)", fontWeight: 700, letterSpacing: "-0.03em", color: QS.ink, fontVariantNumeric: "tabular-nums" }}>{pct}%</div>
        <h1 style={{ margin: "6px 0 0", fontSize: qsF(30, 25), lineHeight: 1.3, fontWeight: 700, letterSpacing: "-0.02em", color: QS.ink }}>
          {`${name}, we're setting up your playbook`}
        </h1>
      </div>
      <div style={{ marginTop: "clamp(20px, 3.5vh, 32px)", height: 10, borderRadius: 5, background: QS.track, overflow: "hidden" }}>
        <div style={{ height: "100%", width: `${pct}%`, borderRadius: 5, background: `linear-gradient(90deg, ${QS.accent}, ${QS.accent2})` }} />
      </div>
      <div data-testid="qs-building-status" aria-live="polite"
        style={{ marginTop: 16, fontSize: 16, color: done ? QS.field : QS.ink, fontWeight: done ? 600 : 400, textAlign: "center" }}>
        {done ? "Your playbook is ready" : lines[stepNow]}
      </div>
      <div className="qs-in" style={{ marginTop: "clamp(24px, 5vh, 48px)", padding: "18px 20px", borderRadius: 20, background: QS.card,
        boxShadow: "0 4px 20px rgba(11,36,20,0.07)", animationDelay: "120ms" }}>
        <div style={{ fontSize: 16, fontWeight: 600, color: QS.ink, marginBottom: 4 }}>Setting up for you</div>
        {items.map((it, k) => {
          const on = t >= (k + 1) / 3 - 0.001;
          return (
            <div key={it} style={{ display: "flex", alignItems: "center", minHeight: 34, fontSize: 16, color: QS.ink }}>
              <span style={{ flex: 1 }}>·&nbsp; {it}</span>
              <span aria-hidden="true" style={{ width: 22, height: 22, borderRadius: 11, display: "flex", alignItems: "center", justifyContent: "center",
                background: on ? QS.ink : "transparent", transition: "background .15s" }}>
                {on && <svg width="11" height="9" viewBox="0 0 12 10" fill="none" style={{ animation: `qsPop .35s var(--qs-bouncy)` }}><path d="M1.5 5.2 4.5 8.2 10.5 1.8" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"/></svg>}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Screen 12 — Cal AI ref 28: check, "{Name}, here's your …", big title, and editable cards. */
function QsResults({ s }: { s: QsState }) {
  const folders = CATEGORIES.filter(c => c.parentId === null && !c.custom).sort((a, b) => a.sort - b.sort);
  const level = s.level && s.level !== "Pro or semi-pro" ? s.level.toLowerCase() + " " : "";
  const side = s.side && s.side !== "All of it" ? s.side.toLowerCase() + " " : "";
  return (
    <div style={{ padding: "0 24px 16px" }}>
      <div className="qs-in" style={{ textAlign: "center", paddingTop: 6 }}>
        <div style={{ width: 28, height: 28, borderRadius: 14, background: QS.ink, margin: "0 auto", display: "flex", alignItems: "center", justifyContent: "center", animation: `qsPop .45s var(--qs-bouncy) both` }}>
          <svg width="13" height="10" viewBox="0 0 12 10" fill="none"><path d="M1.5 5.2 4.5 8.2 10.5 1.8" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"/></svg>
        </div>
        <div data-testid="qs-results-greeting" style={{ marginTop: 10, fontSize: qsF(16, 15), color: QS.sub }}>{`${coachLabel(s.name)}, here's your playbook`}</div>
        <h1 data-testid="qs-results-title" style={{ margin: "4px 0 0", fontSize: qsF(28, 24), lineHeight: 1.25, fontWeight: 700, letterSpacing: "-0.02em", color: QS.ink }}>
          Your {level}{side}playbook is ready
        </h1>
      </div>
      <div className="qs-in" style={{ marginTop: "clamp(14px, 2.6vh, 24px)", padding: 16, borderRadius: 20, background: QS.card, boxShadow: "0 4px 20px rgba(11,36,20,0.06)", animationDelay: "80ms" }}>
        <div style={{ fontSize: 16, fontWeight: 600, color: QS.ink }}>Your folders</div>
        <div style={{ fontSize: 13, color: QS.sub, marginTop: 2 }}>You can edit these anytime</div>
        <div style={{ marginTop: 12, display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
          {folders.map((f, k) => {
            const kids = CATEGORIES.filter(c => c.parentId === f.id && !c.custom).length;
            return (
              <div key={f.id} style={{ padding: "12px 12px", borderRadius: 14, background: QS.bg, animation: `qsPop .45s var(--qs-bouncy) both`, animationDelay: `${200 + k * 70}ms` }}>
                {QS_FOLDER_SVG(k % 2 ? QS.accent : QS.field, 26)}
                <div style={{ marginTop: 6, fontSize: 15, fontWeight: 600, color: QS.ink }}>{f.name}</div>
                <div style={{ fontSize: 12, color: QS.sub }}>{kids ? `${kids} folders inside` : "Ready for plays"}</div>
              </div>
            );
          })}
        </div>
      </div>
      {s.sources.length > 0 && (
        <div className="qs-in qs-short-hide" style={{ marginTop: 12, padding: 16, borderRadius: 20, background: QS.card, boxShadow: "0 4px 20px rgba(11,36,20,0.06)", animationDelay: "160ms" }}>
          <div style={{ fontSize: 16, fontWeight: 600, color: QS.ink }}>Saving from</div>
          <div style={{ marginTop: 10, display: "flex", flexWrap: "wrap", gap: 8 }}>
            {s.sources.map(src => (
              <span key={src} style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "7px 12px 7px 7px", minHeight: 40, boxSizing: "border-box", borderRadius: 999, background: QS.bg, fontSize: 15, color: QS.ink }}>
                {QS_BRANDS[src]}{src}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Screen 13 — file a real play. The folder choice is the app's own save flow: the same FilePlaySheet
 * (category list → tap a category → its subcategories slide in → tap one) that opens when a coach
 * shares a clip from Instagram / X / TikTok into PlaySave. It opens over this screen on its own.
 * Demo only: nothing is written to the account and no free action is spent.
 */
function QsLabel() {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  return (
    <div style={{ padding: "clamp(10px, 2vh, 18px) 24px 16px" }}>
      <div className="qs-in" style={{ position: "relative", width: "100%", aspectRatio: "16 / 9", maxHeight: "30vh", borderRadius: 16, overflow: "hidden",
        background: "#000", boxShadow: "0 8px 24px rgba(11,36,20,0.15)", animationDelay: "60ms" }} data-testid="qs-label-clip">
        <NativeClipVideo src={QS_DEMO_CLIP.src} isActive paused={false} videoRef={videoRef} warm />
      </div>
      <div className="qs-in" style={{ marginTop: 14, animationDelay: "120ms", fontSize: 17, fontWeight: 600, color: QS.ink }}>{QS_DEMO_CLIP.title}</div>
      <div className="qs-in" style={{ marginTop: 4, animationDelay: "160ms", fontSize: 15, color: QS.sub }}>Shared from X</div>
    </div>
  );
}

/**
 * Screen 14 — full-screen success. Check motion follows Apple Pay's "Done"
 * check (ring draws, then the tick, on a spring scale); the burst follows
 * Duolingo's lesson-complete confetti, in PlaySave colors. Auto-advances in 2.2 s.
 */
function QsCelebrate({ label, folder, coach, onNext }: { label: string; folder: string; coach: string; onNext: () => void }) {
  const reduced = useReducedMotion();
  useEffect(() => {
    haptic("success");
    const t = window.setTimeout(onNext, 2200);
    return () => window.clearTimeout(t);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const colors = [QS.accent, QS.field, QS.ink, QS.accent2, "#FFFFFF"];
  const bits = reduced ? [] : Array.from({ length: 30 }, (_, i) => {
    const a = (i / 30) * Math.PI * 2 + (i % 3) * 0.2;
    const r = 110 + ((i * 37) % 90);
    return { dx: Math.cos(a) * r, dy: Math.sin(a) * r - 40, rot: ((i * 53) % 360) - 180, c: colors[i % colors.length], w: i % 2 ? 8 : 6, h: i % 2 ? 12 : 6, d: (i % 5) * 18 };
  });
  return (
    <div data-testid="qs-celebrate" style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center",
      background: QS.ink, color: "#fff", padding: "calc(24px + var(--pb-safe-top, env(safe-area-inset-top))) 28px 24px", position: "relative", overflow: "hidden" }}>
      <div style={{ position: "relative", width: 112, height: 112, animation: `qsPop .6s var(--qs-bouncy) both` }}>
        {bits.map((b, i) => (
          <span key={i} aria-hidden="true" style={{ position: "absolute", left: 56 - b.w / 2, top: 56 - b.h / 2, width: b.w, height: b.h, borderRadius: b.w === b.h ? 3 : 2,
            background: b.c, ["--dx" as string]: `${b.dx}px`, ["--dy" as string]: `${b.dy}px`, ["--r" as string]: `${b.rot}deg`,
            animation: `qsConfetti 1.3s cubic-bezier(.2,.7,.3,1) ${250 + b.d}ms both` } as React.CSSProperties} />
        ))}
        <svg width="112" height="112" viewBox="0 0 100 100" aria-hidden="true" style={{ position: "relative" }}>
          <circle cx="50" cy="50" r="45" fill={QS.field} />
          <circle cx="50" cy="50" r="45" fill="none" stroke="#fff" strokeOpacity=".35" strokeWidth="3" strokeDasharray="290"
            style={{ animation: `qsDrawC .45s ease-out both`, transform: "rotate(-90deg)", transformOrigin: "50% 50%" }} />
          <path d="M30 51 44 64 71 36" fill="none" stroke="#fff" strokeWidth="8" strokeLinecap="round" strokeLinejoin="round" strokeDasharray="80"
            style={{ animation: `qsDrawK .32s ease-out .32s both` }} />
        </svg>
      </div>
      <h1 className="qs-in" style={{ margin: "28px 0 0", fontSize: "clamp(28px, 4vh, 34px)", fontWeight: 700, letterSpacing: "-0.02em", textAlign: "center", animationDelay: "250ms" }}>
        It's in your playbook!
      </h1>
      <p data-testid="qs-celebrate-coach" className="qs-in" style={{ margin: "8px 0 0", fontSize: qsF(16, 15), color: "rgba(255,255,255,0.7)", animationDelay: "290ms" }}>Nice work, {coach}.</p>
      <div className="qs-in" style={{ marginTop: 12, textAlign: "center", animationDelay: "330ms" }}>
        <div data-testid="qs-celebrate-label" style={{ fontSize: 18, fontWeight: 600 }}>{label}</div>
        <div style={{ marginTop: 8, display: "inline-flex", alignItems: "center", gap: 6, padding: "6px 12px", borderRadius: 999, background: "rgba(255,255,255,0.12)", fontSize: 15 }}>
          {QS_FOLDER_SVG(QS.accent2, 18)}{folder}
        </div>
      </div>
      <div style={{ position: "absolute", left: qsW(16.5, 16), right: qsW(16.5, 16), bottom: `calc(${qsH(16, 12)} + var(--pb-safe-bottom, env(safe-area-inset-bottom)))` }}>
        <QsPrimary light label="Continue" testId="qs-celebrate-continue" onPress={onNext} />
      </div>
    </div>
  );
}

/**
 * Screen 16 — paywall in Cal AI's plan-picker language: close at top-left in
 * the header circle, centered bold title, a 3-step timeline with accent rail,
 * side-by-side plan cards (selected = 2 pt ink ring + filled check, badge on
 * the top edge), a check line, the dark pill CTA and small legal links.
 */
function QsPlanCard({ id, name, price, per, badge, selected, onSelect }: {
  id: "annual" | "weekly"; name: string; price: string; per: string; badge?: string;
  selected: boolean; onSelect: (p: "annual" | "weekly") => void;
}) {
  return (
    <button type="button" className="qs-press" role="radio" aria-checked={selected} data-plan={id}
      aria-label={`${name}, ${price} per ${per}${badge ? `, ${badge}` : ""}`}
      onClick={() => onSelect(id)}
      style={{ position: "relative", flex: 1, minWidth: 0, minHeight: "clamp(68px, 9vh, 80px)", display: "flex", alignItems: "center", gap: 8,
        padding: "10px 10px 10px 12px", borderRadius: 14, border: "none", background: QS.card, cursor: "pointer",
        textAlign: "left", fontFamily: QS.sans, boxSizing: "border-box",
        boxShadow: selected ? `inset 0 0 0 2px ${QS.ink}` : `inset 0 0 0 1px ${QS.line}`, transition: "box-shadow .15s" }}>
      {badge && (
        <span style={{ position: "absolute", top: -11, left: "50%", transform: "translateX(-50%)", whiteSpace: "nowrap",
          background: QS.ink, color: "#fff", fontSize: 12, fontWeight: 700, letterSpacing: "0.02em", padding: "4px 10px", borderRadius: 999 }}>{badge}</span>
      )}
      <span style={{ flex: 1, minWidth: 0 }}>
        <span style={{ display: "block", fontSize: 15, color: QS.ink }}>{name}</span>
        <span style={{ display: "block", marginTop: 2, fontSize: "clamp(15px, 4.6vw, 17px)", fontWeight: 700, color: QS.ink, lineHeight: 1.2 }}>
          <span style={{ whiteSpace: "nowrap" }}>{price}</span> <span style={{ display: "inline-block", fontSize: 13, fontWeight: 500, whiteSpace: "nowrap" }}>/{per}</span>
        </span>
      </span>
      <span aria-hidden="true" style={{ width: 24, height: 24, borderRadius: 12, flex: "none", boxSizing: "border-box", display: "flex", alignItems: "center", justifyContent: "center",
        background: selected ? QS.ink : "transparent", border: selected ? "none" : `1px solid ${QS.line}` }}>
        {selected && <svg width="12" height="10" viewBox="0 0 12 10" fill="none"><path d="M1.5 5.2 4.5 8.2 10.5 1.8" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/></svg>}
      </span>
    </button>
  );
}

function QsPlanRow({ id, name, price, detail, badge, selected, onSelect }: {
  id: "annual" | "weekly"; name: string; price: string; detail: string; badge?: string;
  selected: boolean; onSelect: (p: "annual" | "weekly") => void;
}) {
  return (
    <button type="button" className="qs-press" role="radio" aria-checked={selected} data-plan={id} data-testid={"qs-plan-" + id}
      aria-label={name + ", " + price + " " + detail + (badge ? ", " + badge : "")}
      onClick={() => onSelect(id)}
      style={{ position: "relative", width: "100%", minHeight: 60, display: "flex", alignItems: "center", gap: 12,
        padding: "9px 14px", borderRadius: 16, border: "none", background: selected ? "#fff" : "rgba(255,255,255,0.62)", cursor: "pointer",
        textAlign: "left", fontFamily: QS.sans, boxSizing: "border-box",
        boxShadow: selected ? "inset 0 0 0 2px " + QS.ink + ", 0 6px 18px rgba(11,36,20,0.08)" : "inset 0 0 0 1px " + QS.line,
        transition: "box-shadow .15s, background .15s" }}>
      <span aria-hidden="true" style={{ width: 24, height: 24, borderRadius: 12, flex: "none", boxSizing: "border-box", display: "flex", alignItems: "center", justifyContent: "center",
        background: selected ? QS.ink : "transparent", border: selected ? "none" : "1.5px solid rgba(11,36,20,0.22)" }}>
        {selected && <svg width="12" height="10" viewBox="0 0 12 10" fill="none"><path d="M1.5 5.2 4.5 8.2 10.5 1.8" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/></svg>}
      </span>
      <span style={{ flex: 1, minWidth: 0 }}>
        <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span style={{ fontSize: 17, fontWeight: 600, color: QS.ink }}>{name}</span>
          {badge && <span style={{ background: QS.field, color: "#fff", fontSize: 11, fontWeight: 700, letterSpacing: "0.02em", padding: "3px 8px", borderRadius: 999 }}>{badge}</span>}
        </span>
        <span style={{ display: "block", marginTop: 1, fontSize: 13, color: QS.sub }}>{detail}</span>
      </span>
      <span style={{ flex: "none", fontSize: 17, fontWeight: 700, color: QS.ink, whiteSpace: "nowrap" }}>{price}</span>
    </button>
  );
}

function QsPaywall({ onDone, coach }: { onDone: (how: "purchased" | "free") => void; coach: string }) {
  const [plan, setPlanState] = useState<"annual" | "weekly">("annual");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  // PLA-80: wait for StoreKit prices before the buy button can start a purchase.
  const products = useStoreProducts();
  // PLA-43: the top X no longer leaves straight away. It opens a free-plan confirmation
  // sheet (Superwall/RevenueCat "exit drawer" container + Duolingo quit-confirm button order).
  const [freeAsk, setFreeAsk] = useState(false);
  const setPlan = (p: "annual" | "weekly") => {
    if (p !== plan) { haptic("selection"); trackPlanSelected(p, "onboarding"); }
    setPlanState(p);
  };
  useEffect(() => {
    const onResult = (e: Event) => {
      setBusy(false);
      const d = (e as CustomEvent).detail as PurchaseResultDetail | undefined;
      if (d?.success) { haptic("success"); onDone("purchased"); return; }
      // PLA-80: a failed purchase used to fail silently. Say so, unless the coach cancelled.
      if (d?.plan !== "restore") setNote(purchaseFailureMessage(purchaseFailure(d)));
    };
    window.addEventListener("pb-purchase-result", onResult as EventListener);
    return () => window.removeEventListener("pb-purchase-result", onResult as EventListener);
  }, [onDone]);
  // The phone's Apple ID may already hold an active PlaySave subscription
  // (re-created account, new phone). Then the primary button restores it
  // instead of starting a second purchase (what Cal AI / Duolingo do).
  const [deviceSubscribed, setDeviceSubscribed] = useState(readIsPro);
  useEffect(() => {
    const on = (e: Event) => setDeviceSubscribed(!!(e as CustomEvent).detail?.isPro);
    window.addEventListener("pb-entitlement", on);
    return () => window.removeEventListener("pb-entitlement", on);
  }, []);
  const buy = () => {
    if (busy) return;
    if (!NativeBridge.available) { setNote("Subscribe from the PlaySave iPhone app."); return; }
    if (!products.ready && !deviceSubscribed) return;
    setNote(null);
    setBusy(true);
    if (deviceSubscribed) { haptic("light"); NativeBridge.restore(); return; }
    NativeBridge.purchase(plan);
  };
  const yearly = nativePrice("annual", "$49.99"), weekly = nativePrice("weekly", "$4.99");
  const steps = [
    { t: "Today", d: "Unlock unlimited saves and shares.", icon: qi(<><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 7.5-2"/></>) },
    { t: "Every week", d: "New plays land in your playbook folders.", icon: qi(<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>) },
    { t: "Anytime", d: "Cancel in your App Store settings.", icon: qi(<><circle cx="12" cy="12" r="9"/><path d="M8.5 12.5l2.3 2.3 4.7-5"/></>) },
  ];
  const link: React.CSSProperties = { minHeight: 44, padding: "0 6px", background: "none", border: "none", color: QS.sub, fontSize: 13, fontFamily: QS.sans, cursor: "pointer" };
  const waitingForProducts = products.loading && !deviceSubscribed;
  const cta = busy ? "Opening App Store…" : deviceSubscribed ? "Restore my subscription" : waitingForProducts ? "Loading App Store…" : products.timedOut ? "Try again" : "Continue";
  return (
    <div data-testid="qs-paywall" data-plan={plan} style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0, position: "relative" }}>
      <div style={{ padding: "calc(6px + var(--pb-safe-top, env(safe-area-inset-top))) 18px 0" }}>
        <button type="button" aria-label="Close" data-testid="qs-paywall-close" className="qs-press" onClick={() => { haptic("selection"); track("onboarding_paywall_close_tapped", {}); setFreeAsk(true); }}
          style={{ width: 36, height: 36, borderRadius: 18, border: "none", background: QS.chip, display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", color: QS.ink, position: "relative" }}>
          <span aria-hidden="true" style={{ position: "absolute", inset: -4 }} />
          <svg width="13" height="13" viewBox="0 0 14 14" fill="none"><path d="M2 2l10 10M12 2 2 12" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/></svg>
        </button>
      </div>
      {/* Title + value props sit together; the plan list follows right below (no empty middle band). */}
      <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "0 20px", display: "flex", flexDirection: "column" }}>
        <div style={{ flex: 1, minHeight: 8 }} />
        <h1 data-testid="qs-paywall-title" className="qs-in" style={{ margin: 0, textAlign: "center", fontSize: qsF(28, 24), lineHeight: 1.2,
          fontWeight: 700, letterSpacing: "-0.02em", color: QS.ink }}>{coach}, unlock your full playbook</h1>
        <div className="qs-in" style={{ marginTop: "clamp(14px, 2.4vh, 22px)", padding: "0 8px", animationDelay: "80ms" }}>
          {steps.map((st, k) => (
            <div key={st.t} style={{ display: "flex", gap: 14, position: "relative", paddingBottom: k < 2 ? "clamp(10px, 1.6vh, 14px)" : 0 }}>
              {k < 2 && <span aria-hidden="true" style={{ position: "absolute", left: 15, top: 30, bottom: -2, width: 4, borderRadius: 2, background: "rgba(184,68,0,0.28)" }} />}
              <span aria-hidden="true" style={{ width: 34, height: 34, borderRadius: 17, flex: "none", background: k < 2 ? QS.accent : QS.ink, color: "#fff",
                display: "flex", alignItems: "center", justifyContent: "center", position: "relative" }}>{st.icon}</span>
              <span style={{ paddingTop: 5 }}>
                <span style={{ display: "block", fontSize: 16, fontWeight: 600, color: QS.ink }}>{st.t}</span>
                <span style={{ display: "block", marginTop: 1, fontSize: 14, lineHeight: 1.3, color: QS.sub }}>{st.d}</span>
              </span>
            </div>
          ))}
        </div>
        <div style={{ flex: 1, minHeight: 12 }} />
        <div role="radiogroup" aria-label="Choose a plan" className="qs-in" data-testid="qs-plans" style={{ display: "flex", flexDirection: "column", gap: 8, animationDelay: "140ms" }}>
          <QsPlanRow id="annual" name="Yearly" price={yearly} detail="per year" badge="Save 81%" selected={plan === "annual"} onSelect={setPlan} />
          <QsPlanRow id="weekly" name="Weekly" price={weekly} detail="per week" selected={plan === "weekly"} onSelect={setPlan} />
        </div>
        <div style={{ flex: 0.6, minHeight: 12 }} />
      </div>
      <div style={{ padding: "0 20px calc(2px + var(--pb-safe-bottom, env(safe-area-inset-bottom)))" }}>
        {deviceSubscribed && (
          <div data-testid="qs-already-subscribed" style={{ marginBottom: 8, textAlign: "center", fontSize: 13, lineHeight: 1.35, color: QS.sub }}>
            Your Apple ID already has PlaySave Pro. Restore it to this account.
          </div>
        )}
        <QsPrimary label={cta} onPress={buy} disabled={busy || waitingForProducts} testId="qs-subscribe" />
        {(note ?? (products.timedOut && !deviceSubscribed ? PRODUCTS_RETRY_MESSAGE : null)) && <div role="status" data-testid="qs-purchase-note" style={{ marginTop: 6, fontSize: 14, color: QS.sub, textAlign: "center" }}>{note ?? PRODUCTS_RETRY_MESSAGE}</div>}
        <div data-testid="qs-paywall-disclosure" style={{ marginTop: 8, minHeight: 17, fontSize: 12, lineHeight: 1.4, color: QS.sub, textAlign: "center" }}>
          {(plan === "annual" ? yearly + " per year. Billed yearly." : weekly + " per week. Billed weekly.") + " Renews until you cancel in the App Store."}
        </div>
        <div style={{ display: "flex", justifyContent: "center", alignItems: "center" }}>
          <button type="button" style={link} onClick={() => openExternal(LEGAL_URLS.terms)}>Terms</button><span aria-hidden="true" style={{ color: QS.faint }}>·</span>
          <button type="button" style={link} onClick={() => openExternal(LEGAL_URLS.privacy)}>Privacy</button><span aria-hidden="true" style={{ color: QS.faint }}>·</span>
          <button type="button" style={link} data-testid="qs-restore" onClick={() => NativeBridge.restore()}>Restore</button>
        </div>
      </div>
      {freeAsk && (
        <QsFreePlanSheet
          coach={coach}
          onKeepPro={() => { track("onboarding_free_sheet_kept_pro", {}); setFreeAsk(false); setPlanState("annual"); }}
          onContinueFree={() => { track("onboarding_free_selected", { from: "paywall_x" }); setFreeAsk(false); onDone("free"); }}
        />
      )}
    </div>
  );
}

/**
 * PLA-43 — free-plan confirmation shown when the coach taps X on the onboarding paywall.
 * Container: the "exit drawer" pattern (Superwall Exit Offers / RevenueCat Exit Offers):
 * the X opens a bottom sheet over the dimmed paywall instead of closing it. Content is an
 * honest free-plan confirmation, NOT a discount exit offer (discount exit offers have drawn
 * App Review rejections under Guideline 5.6; Bend's "$40 OFF FOREVER" follow-up is the kind
 * we avoid). Free vs Pro limits in words come from Hevy Pro's "Need to compare?" Free / Pro
 * table. Button order follows Duolingo's quit confirmation: the keep action ("See Pro plans")
 * is the prominent pill, the leave action ("Continue with Free") is the quiet text button.
 */
function QsFreePlanSheet({ coach, onKeepPro, onContinueFree }: { coach: string; onKeepPro: () => void; onContinueFree: () => void }) {
  const rows: { label: string; free: string; pro: string }[] = [
    { label: "Saves and shares", free: FREE_ACTION_LIMIT + " total", pro: "Unlimited" },
    { label: "Feed and play folders", free: "Free", pro: "Free" },
  ];
  const cell: React.CSSProperties = { fontSize: 14, fontWeight: 600, textAlign: "center", lineHeight: 1.25 };
  return (
    <div data-testid="qs-free-sheet-backdrop" role="presentation"
      onClick={() => { haptic("selection"); onKeepPro(); }}
      style={{ position: "absolute", inset: 0, zIndex: 40, background: "rgba(11,36,20,0.38)", display: "flex", alignItems: "flex-end",
        animation: "qsFade .22s ease both" }}>
      <div role="dialog" aria-modal="true" aria-labelledby="qs-free-sheet-title" data-testid="qs-free-sheet"
        onClick={e => e.stopPropagation()}
        style={{ width: "100%", background: QS.bg, borderRadius: "24px 24px 0 0", boxShadow: "0 -12px 40px rgba(11,36,20,0.18)",
          padding: "10px 20px calc(14px + var(--pb-safe-bottom, env(safe-area-inset-bottom)))", boxSizing: "border-box",
          fontFamily: QS.sans, color: QS.ink, animation: "qsSheetUp .38s " + QS.ease + " both" }}>
        <div aria-hidden="true" style={{ width: 36, height: 5, borderRadius: 3, background: "rgba(11,36,20,0.18)", margin: "0 auto 16px" }} />
        <div aria-hidden="true" style={{ width: 52, height: 52, borderRadius: 26, margin: "0 auto 12px", background: QS.fieldWash,
          display: "flex", alignItems: "center", justifyContent: "center" }}>
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none"><path d="M5 4.5A1.5 1.5 0 0 1 6.5 3h11A1.5 1.5 0 0 1 19 4.5V21l-7-4.2L5 21z" stroke={QS.field} strokeWidth="2" strokeLinejoin="round"/></svg>
        </div>
        <h2 id="qs-free-sheet-title" data-testid="qs-free-sheet-title" style={{ margin: 0, textAlign: "center", fontSize: 22, lineHeight: 1.2,
          fontWeight: 700, letterSpacing: "-0.02em" }}>{coach}, you're continuing on the free plan</h2>
        <p data-testid="qs-free-sheet-body" style={{ margin: "8px 6px 0", textAlign: "center", fontSize: 15, lineHeight: 1.35, color: QS.sub }}>
          The free plan gives you {FREE_ACTION_LIMIT} saves or shares. PlaySave Pro gives you unlimited saves and shares.
        </p>
        <div data-testid="qs-free-sheet-compare" style={{ marginTop: 16, background: "#fff", borderRadius: 16, padding: "10px 14px 6px",
          boxShadow: "inset 0 0 0 1px " + QS.line }}>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 92px 84px", alignItems: "end", paddingBottom: 6, borderBottom: "1px solid " + QS.line }}>
            <span />
            <span style={{ ...cell, fontSize: 13, color: QS.sub }}>Free plan</span>
            <span style={{ ...cell, fontSize: 13, color: QS.field, fontWeight: 700 }}>Pro</span>
          </div>
          {rows.map((r, k) => (
            <div key={r.label} style={{ display: "grid", gridTemplateColumns: "1fr 92px 84px", alignItems: "center", minHeight: 38,
              borderBottom: k < rows.length - 1 ? "1px solid " + QS.line : "none" }}>
              <span style={{ fontSize: 14, color: QS.ink }}>{r.label}</span>
              <span style={{ ...cell, color: QS.sub, fontWeight: 500 }}>{r.free}</span>
              <span style={{ ...cell, color: QS.ink }}>{r.pro}</span>
            </div>
          ))}
        </div>
        <div style={{ marginTop: 16 }}>
          <QsPrimary label="See Pro plans" testId="qs-free-sheet-pro" onPress={onKeepPro} />
        </div>
        <button type="button" className="qs-press" data-testid="qs-free-sheet-continue"
          onClick={() => { haptic("medium"); onContinueFree(); }}
          style={{ display: "block", width: "100%", minHeight: 48, marginTop: 4, background: "none", border: "none", cursor: "pointer",
            fontFamily: QS.sans, fontSize: 16, fontWeight: 600, color: QS.sub }}>
          Continue with Free
        </button>
      </div>
    </div>
  );
}

/**
 * The 16-step Quick start (Cal AI style). Answers persist in localStorage so a
 * coach who relaunches picks up where they left off. Sign-in comes after the
 * labeling demo (nothing before it touches the account).
 */
function QuickStartOnboarding({ authed, onActivate, onFinish }: {
  authed: boolean;
  onActivate: () => void;
  onFinish: (dest: Screen) => void;
  onSampleSaved?: (p: UserPlayItem) => void;
}) {
  const reduced = useReducedMotion();
  const [s, setS] = useState<QsState>(() => readQs() ?? { ...QS_EMPTY });
  const [email, setEmail] = useState<null | "signup" | "existing">(null);
  const [sheet, setSheet] = useState(false);
  const [haveAccount, setHaveAccount] = useState(false);
  const [authErr, setAuthErr] = useState<string | null>(null);
  const [agree, setAgree] = useState(true);
  const stepIdx = QS_STEPS.indexOf(s.step);
  const { openPicker } = usePicker();
  const labelPicked = useRef(false);
  const stillRef = useStillOnFocus<HTMLDivElement>();
  // Cal AI proportions: sizes are ratios of this screen's width/height (see qsW/qsH).
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [vp, setVp] = useState({ w: typeof window === "undefined" ? 414 : window.innerWidth, h: typeof window === "undefined" ? 896 : window.innerHeight });
  useLayoutEffect(() => {
    const el = rootRef.current;
    const measure = () => { const w = el?.clientWidth || window.innerWidth, h = el?.clientHeight || window.innerHeight; setVp(v => (v.w === w && v.h === h ? v : { w, h })); };
    measure();
    window.addEventListener("resize", measure);
    const ro = typeof ResizeObserver !== "undefined" && el ? new ResizeObserver(measure) : null;
    if (el && ro) ro.observe(el);
    return () => { window.removeEventListener("resize", measure); ro?.disconnect(); };
  }, [email]);
  // iOS only paints :active (the press state) when something listens for touchstart.
  useEffect(() => { const noop = () => {}; document.addEventListener("touchstart", noop, { passive: true }); return () => document.removeEventListener("touchstart", noop); }, []);

  useEffect(() => { trackScreen(`onboarding_${s.step}`); if (s.step === "paywall") trackPaywallViewed("onboarding"); }, [s.step]);
  // "Thank you, Coach": the confetti burst fires 180 ms in; the haptic burst (rigid hit, then a fading run of taps, then
  // a success notification) is timed to the same moment inside the shell.
  useEffect(() => { if (s.step !== "thanks") return; const t = window.setTimeout(() => haptic("celebrate"), 180); return () => window.clearTimeout(t); }, [s.step]);
  useEffect(() => { if (s.step !== "welcome") writeQs(s); }, [s]);

  const [pickedSchool, setPickedSchool] = useState<SchoolSearchResult | null>(null);
  const [schoolConfirmOpen, setSchoolConfirmOpen] = useState(false);

  const go = (step: QsStep, patch: Partial<QsState> = {}) => setS(prev => ({ ...prev, ...patch, step }));
  const back = () => {
    if (s.step === "name") { clearQs(); go("welcome"); return; }
    if (s.step === "side" && !levelToSchoolFilter(s.level)) { go("level"); return; }
    const prev = QS_STEPS[Math.max(0, stepIdx - 1)];
    go(prev === "building" ? "thanks" : prev === "celebrate" ? "label" : prev);
  };
  const answer = (question: string, value: string) => track("onboarding_answer", { question, answer: value });
  // The real save flow (FilePlaySheet, intake mode = the share-sheet intake) over the demo clip.
  const openLabelPicker = () => {
    labelPicked.current = false;
    const demo = { ...makeUncategorizedPlay(QS_DEMO_URL), title: QS_DEMO_CLIP.title };
    // PLA-42: compact sheet (the demo clip keeps playing above it, no second video in the sheet), no toast,
    // and the celebration screen comes in while the sheet slides away, so there is no jump back to this screen.
    openPicker({ mode: "intake", inline: true, silent: true, plays: [demo], title: "Choose a folder", subtitle: QS_DEMO_CLIP.title,
      onPick: async (_p, cat) => { labelPicked.current = true; setS(p => ({ ...p, labelCat: cat.name })); return { ok: true }; },
      onPicked: () => { track("onboarding_demo_labeled", { picker: "file_play_sheet" }); go("celebrate"); } });
  };
  const openLabelRef = useRef(openLabelPicker);
  useEffect(() => { openLabelRef.current = openLabelPicker; });
  useEffect(() => {
    if (s.step !== "label") return;
    const t = window.setTimeout(() => openLabelRef.current(), 650);
    return () => window.clearTimeout(t);
  }, [s.step]);

  // Returning coach (Pro or already has plays) → straight to the app.
  const afterSignIn = async () => {
    haptic("success"); // signed in / account created: a confirmation tick on the "Save your progress" screen
    setEmail(null); setSheet(false);
    if (haveAccount) { clearQs(); onFinish({ id: "feed" }); return; }
    // "Returning" = this ACCOUNT already has saved plays. The device's StoreKit
    // flag (readIsPro) belongs to the Apple ID, not the account: a coach who
    // deleted their account and signed up again still has an active
    // subscription on the phone, and must still see onboarding + the paywall
    // (where it becomes "Restore my subscription").
    let returning = false;
    try { returning = (await fetchRemotePlays()).length > 0; } catch { /* treat as new */ }
    if (returning) { clearQs(); onFinish({ id: "feed" }); return; }
    void pushCoachNameToAccount();
    go(s.step === "welcome" ? "name" : "paywall");
  };
  const afterSignInRef = useRef(afterSignIn);
  useEffect(() => { afterSignInRef.current = afterSignIn; });

  // PLA-42 promo code: Apple's own offer-code redemption (App Store sheet), never a typed unlock.
  // StoreKit's Transaction.updates in the shell then pushes pb-entitlement when the coach comes back.
  const [proNow, setProNow] = useState(readIsPro);
  const [promoSent, setPromoSent] = useState(false);
  const [promoBack, setPromoBack] = useState(false);
  useEffect(() => {
    const on = (e: Event) => { const v = !!(e as CustomEvent).detail?.isPro; setProNow(v); if (v && s.step === "promo") haptic("success"); };
    window.addEventListener("pb-entitlement", on);
    return () => window.removeEventListener("pb-entitlement", on);
  }, [s.step]);
  useEffect(() => {
    if (!promoSent) return;
    const onVis = () => { if (document.visibilityState === "visible") { setPromoBack(true); setProNow(readIsPro()); } };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, [promoSent]);
  const promoCode = s.promo.trim().toUpperCase();
  const applyPromo = () => {
    if (!promoCode) return;
    track("promo_code_applied", { code: promoCode });
    setPromoSent(true); setPromoBack(false);
    openExternal(offerCodeRedeemUrl(promoCode));
  };
  const afterPromo = (how: "skipped" | "applied") => {
    track("onboarding_answer", { question: "promo", answer: how });
    if (authed && (proNow || readIsPro())) { finish("purchased"); return; }
    go(authed ? "paywall" : "signin");
  };
  // Native Apple sign-in / OAuth return land as a session change; a coach
  // who is already signed in skips "Save your progress".
  useEffect(() => {
    if (authed && (s.step === "signin" || s.step === "welcome") && !email) void afterSignInRef.current();
  }, [authed, s.step]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (email) return;
    const onApple = async (e: Event) => {
      const detail = (e as CustomEvent).detail as AppleSessionDetail | undefined;
      if (!detail) { setAuthErr("Apple Sign In returned nothing from native."); return; }
      const result = await applyAppleSession(detail);
      if (!result.ok) {
        const msg = friendlyAuthError(result.error);
        setAuthErr(msg);
        window.dispatchEvent(new CustomEvent("pb-auth-error", { detail: msg }));
      }
    };
    const onRequest = () => { void signInWithAppleFlow(() => {}, setAuthErr); };
    window.addEventListener("pb-apple-session", onApple as EventListener);
    window.addEventListener("pb-request-apple-signin", onRequest);
    return () => {
      window.removeEventListener("pb-apple-session", onApple as EventListener);
      window.removeEventListener("pb-request-apple-signin", onRequest);
    };
  }, [email]);

  const metaCompletedRef = useRef(false);
  const finish = (how: "purchased" | "free") => {
    setCoachName(s.name); void pushCoachNameToAccount();
    track("onboarding_completed", { plan: how, role: s.role, level: s.level, side: s.side, sources: s.sources.join(","),
      habit: s.habit, goals: s.goals.join(","), named: !!s.name.trim(), labeled_demo: !!s.labelCat || !!s.label.trim() });
    if (!metaCompletedRef.current) {
      metaCompletedRef.current = true;
      NativeBridge.metaEvent("CompletedRegistration", { method: how });
    }
    clearQs();
    markTourPending(); // PLA-32: first-run tour on the feed for a coach who just onboarded
    onFinish({ id: "playbook" });
  };

  const toggle = (key: "sources" | "goals", v: string) => {
    const cur = s[key];
    if (cur.includes(v)) { haptic("selection"); setS(p => ({ ...p, [key]: cur.filter(x => x !== v) })); return; }
    if (cur.length >= 3) { haptic("warning"); return; }
    haptic("selection");
    setS(p => ({ ...p, [key]: [...cur, v] }));
  };
  const pick = (key: "role" | "level" | "side" | "habit", v: string) => { haptic("selection"); setS(p => ({ ...p, [key]: v })); };

  if (email) {
    return <AuthScreen onDone={() => { void afterSignIn(); }} onExitEmail={() => setEmail(null)} />;
  }

  const name = cleanCoachName(s.name);
  const lbl = coachLabel(name);
  const noBar: QsStep[] = ["welcome", "building", "celebrate", "paywall"];
  const showBar = !noBar.includes(s.step);
  const canBack = showBar;
  let body: React.ReactNode = null;
  let footer: React.ReactNode = null;
  const cont = (enabled: boolean, next: () => void, label = "Continue") =>
    <QsFooter><QsPrimary label={label} testId="qs-continue" disabled={!enabled} onPress={next} /></QsFooter>;
  const single = (key: "role" | "level" | "side" | "habit", opts: string[], title: string, sub: string | undefined, next: QsStep) => {
    body = (
      <>
        <QsTitle title={title} sub={sub} />
        <QsList label={title}>
          {opts.map((v, k) => <QsChoice key={v} label={v} sub={QS_SUBS[v]} icon={QS_ICONS[v]} index={k} selected={s[key] === v} onPress={() => pick(key, v)} />)}
        </QsList>
      </>
    );
    footer = cont(!!s[key], () => { answer(key, s[key]!); go(next); });
  };

  switch (s.step) {
    case "welcome":
      body = (
        <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column",
          paddingTop: `calc(${qsH(18, 10)} + var(--pb-safe-top, env(safe-area-inset-top)))` }}>
          <QsPhoneDemo />
          <div style={{ padding: `${qsH(22, 12)} ${qsW(28, 20)} ${qsH(8, 4)}`, textAlign: "center", flex: "none" }}>
            <h1 className="qs-in" style={{ margin: 0, fontSize: qsF(34, 27), fontWeight: 700, letterSpacing: "-0.03em", color: QS.ink, lineHeight: 1.15, animationDelay: "160ms" }}>
              Every play.<br />One playbook.
            </h1>
          </div>
        </div>
      );
      footer = (
        <QsFooter fade={false}>
          <div className="qs-in" style={{ animationDelay: "280ms" }}>
            <QsPrimary label="Get Started" testId="qs-get-started" onPress={() => { onActivate(); go("name"); }} />
            <QsQuiet testId="qs-have-account" onPress={() => { setHaveAccount(true); setSheet(true); }}
              label={<span style={{ color: QS.sub, fontWeight: 400 }}>Already have an account? <b style={{ color: QS.ink, fontWeight: 600 }}>Sign In</b></span>} />
          </div>
        </QsFooter>
      );
      break;
    case "name":
      body = (
        <>
          <QsTitle title="What's your name, Coach?" sub={name ? `We'll call you ${lbl}.` : "Just your first name is fine."} />
          <div className="qs-in" style={{ padding: `${qsH(26, 16)} ${qsW(24, 20)} 0`, animationDelay: "80ms" }}>
            <label style={{ display: "block", borderRadius: qsW(14, 12), background: QS.card, padding: "10px 18px 12px", minHeight: qsH(78, 72), boxSizing: "border-box",
              boxShadow: `inset 0 0 0 1.5px ${QS.ink}` }}>
              <span style={{ display: "block", fontSize: 13, fontWeight: 500, color: QS.sub }}>Name</span>
              {/* Cal AI's field text is 16-17 pt semibold (referral-code field, measured 15-16 pt); ours is larger on purpose,
                  semibold 600 in the system UI face, and never under 16 px so iOS never zooms. */}
              <input data-testid="qs-name" autoFocus value={s.name} maxLength={40} autoComplete="given-name" autoCapitalize="words" autoCorrect="off" enterKeyHint="next"
                onChange={e => { const v = e.target.value; typingHaptic(); setS(p => ({ ...p, name: v })); }}
                onKeyDown={e => { if (e.key === "Enter" && name) { setCoachName(s.name); go("role"); } }}
                style={{ width: "100%", border: "none", outline: "none", background: "transparent", padding: "3px 0 0", fontSize: 24, fontWeight: 600,
                  letterSpacing: "-0.02em", lineHeight: 1.2, color: QS.ink, fontFamily: QS.sans, caretColor: QS.accent }} />
            </label>
          </div>
          <div style={{ flex: 1 }} />
        </>
      );
      footer = (
        <QsFooter>
          <QsPrimary label="Continue" testId="qs-continue" disabled={!name} onPress={() => { setCoachName(s.name); track("onboarding_answer", { question: "name", answer: "given" }); go("role"); }} />
        </QsFooter>
      );
      break;
    case "role": single("role", QS_ROLES, "What's your role?", "This helps us set up your folders.", "level"); break;
    case "level":
      body = (
        <>
          <QsTitle title="What level do you coach?" />
          <QsList>
            {QS_LEVELS.map((v, k) => (
              <QsChoice key={v} index={k} label={v} icon={QS_ICONS[v]} selected={s.level === v}
                onPress={() => {
                  setS(p => ({ ...p, level: v }));
                }} />
            ))}
          </QsList>
        </>
      );
      footer = cont(!!s.level, () => {
        if (!s.level) return;
        answer("level", s.level);
        if (levelToSchoolFilter(s.level)) {
          go("school");
        } else {
          setPickedSchool(null);
          clearPendingSchoolStaff();
          go("side");
        }
      });
      break;
    case "school":
      body = (
        <OnboardingSchoolStep
          level={levelToSchoolFilter(s.level) ?? "high"}
          initialSchool={pickedSchool}
          onConfirmOpenChange={setSchoolConfirmOpen}
          onConfirm={school => {
            setPickedSchool(school);
            savePendingSchoolStaff(school);
            answer("school", school.id);
            go("side");
          }}
          onSkip={() => {
            setPickedSchool(null);
            clearPendingSchoolStaff();
            answer("school", "skipped");
            go("side");
          }}
        />
      );
      break;
    case "side": single("side", QS_SIDES, "Which side of the ball?", undefined, "sources"); break;
    case "sources":
      body = (
        <>
          <QsTitle title="Where do you find plays?" sub="Pick up to 3." />
          <QsList>
            {QS_SOURCES.map((v, k) => <QsChoice key={v} multi index={k} label={v} icon={QS_BRANDS[v]} selected={s.sources.includes(v)} onPress={() => toggle("sources", v)} />)}
          </QsList>
        </>
      );
      footer = cont(!!s.sources.length, () => { answer("sources", s.sources.join(",")); go("habit"); });
      break;
    case "habit": single("habit", QS_HABITS, "How do you save plays today?", undefined, "goals"); break;
    case "goals":
      body = (
        <>
          <QsTitle title="How can PlaySave help you?" sub="Pick up to 3." />
          <QsList>
            {QS_GOALS.map((v, k) => <QsChoice key={v} multi index={k} label={v} icon={QS_ICONS[v]} selected={s.goals.includes(v)} onPress={() => toggle("goals", v)} />)}
          </QsList>
        </>
      );
      footer = cont(!!s.goals.length, () => { answer("goals", s.goals.join(",")); go("compare"); });
      break;
    case "compare":
      body = (
        <>
          <QsTitle title="PlaySave makes you a better coach" sub="Plays you save stay organized. Plays left in a camera roll get lost." />
          <div style={{ flex: 1, display: "flex", flexDirection: "column", padding: "16px 0" }}><QsGrowth /></div>
        </>
      );
      footer = cont(true, () => go("thanks"));
      break;
    case "thanks":
      body = (
        <div style={{ flex: 1, display: "flex", flexDirection: "column", justifyContent: "center", padding: "0 24px", textAlign: "center" }}>
          <div style={{ position: "relative" }}><QsRing>{QS_WHISTLE}</QsRing><QsBurst reduced={reduced} delay={180} /></div>
          <h1 className="qs-in" style={{ margin: "clamp(18px, 3.5vh, 32px) 0 0", fontSize: qsF(30, 25), lineHeight: 1.25, fontWeight: 700, letterSpacing: "-0.02em", color: QS.ink, animationDelay: "120ms" }}>
            {`Thank you, ${lbl}!`}
          </h1>
          <p className="qs-in" style={{ margin: "8px 0 0", fontSize: 16, color: QS.sub, animationDelay: "180ms" }}>Now let's set up your playbook.</p>
          <div className="qs-in" style={{ margin: "clamp(16px, 3vh, 28px) auto 0", maxWidth: 300, padding: "12px 16px", borderRadius: 16, background: "rgba(11,36,20,0.05)", animationDelay: "240ms" }}>
            <div style={{ fontSize: 14, fontWeight: 600, color: QS.ink }}>Built from your answers</div>
            <div style={{ marginTop: 2, fontSize: 13, color: QS.sub, lineHeight: 1.35 }}>We use them to set up your folders. You can change them anytime.</div>
          </div>
        </div>
      );
      footer = cont(true, () => go("building"));
      break;
    case "building":
      body = <QsBuilding name={lbl} onReady={() => go("results")} />;
      break;
    case "results":
      body = <QsResults s={s} />;
      footer = cont(true, () => go("label"), "Label your first play");
      break;
    case "label":
      body = (
        <>
          <QsTitle title="Label your first play" sub="Pick a folder for it, the same way you will when you share a play from social media." />
          <QsLabel />
        </>
      );
      footer = cont(true, openLabelPicker, s.labelCat ? "Choose a different folder" : "Choose a folder");
      break;
    case "celebrate":
      body = <QsCelebrate coach={lbl} label={QS_DEMO_CLIP.title} folder={s.labelCat ?? QS_DEMO_CLIP.folder}
        onNext={() => go("promo")} />;
      break;
    case "promo": {
      const done = proNow;
      body = (
        <>
          <QsTitle title="Have a promo code?" sub={`${lbl}, if your staff or league gave you a code, enter it here.`} />
          <div className="qs-in" style={{ padding: `${qsH(22, 14)} ${qsW(24, 20)} 0`, animationDelay: "80ms" }}>
            <label style={{ display: "block", borderRadius: qsW(14, 12), background: QS.card, padding: "10px 18px 12px", minHeight: qsH(78, 72), boxSizing: "border-box",
              boxShadow: `inset 0 0 0 1.5px ${done ? QS.field : QS.ink}` }}>
              <span style={{ display: "block", fontSize: 13, fontWeight: 500, color: QS.sub }}>Promo code</span>
              <input data-testid="qs-promo" value={s.promo} maxLength={24} placeholder="Enter code"
                autoComplete="off" autoCapitalize="characters" autoCorrect="off" spellCheck={false} enterKeyHint="go" inputMode="text"
                onChange={e => { const v = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""); typingHaptic(); setPromoSent(false); setS(p => ({ ...p, promo: v })); }}
                onKeyDown={e => { if (e.key === "Enter" && promoCode) { (e.target as HTMLInputElement).blur(); haptic("medium"); applyPromo(); } }}
                style={{ width: "100%", border: "none", outline: "none", background: "transparent", padding: "3px 0 0", fontSize: 24, fontWeight: 700,
                  letterSpacing: "0.08em", lineHeight: 1.2, color: QS.ink, fontFamily: QS.sans, caretColor: QS.accent, textTransform: "uppercase" }} />
            </label>
            {!done && (
              <div style={{ marginTop: 12 }}>
                <QsPrimary label={promoSent ? "Open the App Store again" : "Apply code"} testId="qs-promo-apply" disabled={!promoCode} onPress={applyPromo} />
              </div>
            )}
            {done ? (
              <div data-testid="qs-promo-active" role="status" style={{ marginTop: 14, display: "flex", alignItems: "center", gap: 12, padding: "14px 16px", borderRadius: 16, background: QS.fieldWash, color: QS.ink }}>
                <span aria-hidden="true" style={{ width: 30, height: 30, borderRadius: 15, background: QS.field, display: "flex", alignItems: "center", justifyContent: "center", flex: "none" }}>
                  <svg width="14" height="11" viewBox="0 0 12 10" fill="none"><path d="M1.5 5.2 4.5 8.2 10.5 1.8" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"/></svg>
                </span>
                <span style={{ fontSize: 15, lineHeight: 1.35 }}><b>PlaySave Pro is on.</b> Your code worked, {lbl}.</span>
              </div>
            ) : promoSent ? (
              <div data-testid="qs-promo-pending" role="status" style={{ marginTop: 12, padding: "12px 16px", borderRadius: 16, background: "rgba(11,36,20,0.05)", fontSize: 14, lineHeight: 1.4, color: QS.ink }}>
                {promoBack ? <>Redeemed <b>{promoCode}</b> in the App Store? Tap <b>Continue</b>.</> : <>Finish redeeming <b>{promoCode}</b> in the App Store, then come back here.</>}
              </div>
            ) : (
              <div style={{ marginTop: 10, display: "flex", alignItems: "center", justifyContent: "center", gap: 6, fontSize: 13, color: QS.sub }}>
                <svg width="12" height="14" viewBox="0 0 12 14" fill="none" aria-hidden="true"><rect x="1" y="6" width="10" height="7" rx="2" stroke="currentColor" strokeWidth="1.5"/><path d="M3.5 6V4.5a2.5 2.5 0 0 1 5 0V6" stroke="currentColor" strokeWidth="1.5"/></svg>
                Redeemed securely through the App Store
              </div>
            )}
          </div>
          <div style={{ flex: 1 }} />
        </>
      );
      footer = (
        <QsFooter>
          {(done || promoSent) && <QsPrimary label="Continue" testId="qs-promo-continue" onPress={() => afterPromo("applied")} />}
          {!done && <QsQuiet testId="qs-promo-skip" onPress={() => afterPromo("skipped")}
            label={<span style={{ color: QS.sub, fontWeight: 500 }}>{promoSent ? "Skip for now" : "I don't have a code"}</span>} />}
        </QsFooter>
      );
      break;
    }
    case "signin":
      body = (
        <>
          <QsTitle title="Save your progress" sub="Create your free account so your playbook is saved on every device." />
          <div style={{ flex: 1, display: "flex", flexDirection: "column", justifyContent: "center", gap: 14, padding: "20px 24px" }}>
            <div className="qs-in" style={{ animationDelay: "80ms" }}>
              <QsAuthButton kind="apple" testId="qs-apple" onPress={() => { if (!agree) return; setAuthErr(null); void signInWithAppleFlow(() => {}, setAuthErr); }} />
            </div>
            <div className="qs-in" style={{ animationDelay: "140ms" }}>
              <QsAuthButton kind="email" testId="qs-other-options" onPress={() => { if (!agree) return; setAuthErr(null); setEmail("signup"); }} />
            </div>
            {authErr && <div role="alert" style={{ fontSize: 14, color: "#B3261E", textAlign: "center" }}>{authErr}</div>}
            <label className="qs-in" style={{ display: "flex", alignItems: "flex-start", gap: 10, marginTop: 6, fontSize: 13, color: QS.sub, lineHeight: 1.45, animationDelay: "200ms" }}>
              <input type="checkbox" data-testid="qs-agree" checked={agree} onChange={e => setAgree(e.target.checked)}
                style={{ width: 18, height: 18, marginTop: 1, accentColor: QS.ink, flex: "none" }} />
              <span>I agree to PlaySave's{" "}
                <button type="button" onClick={() => openExternal(LEGAL_URLS.terms)} style={{ background: "none", border: "none", padding: 0, color: QS.ink, textDecoration: "underline", fontSize: 13, cursor: "pointer" }}>Terms</button>
                {" "}and{" "}
                <button type="button" onClick={() => openExternal(LEGAL_URLS.privacy)} style={{ background: "none", border: "none", padding: 0, color: QS.ink, textDecoration: "underline", fontSize: 13, cursor: "pointer" }}>Privacy Policy</button>.
              </span>
            </label>
          </div>
        </>
      );
      break;
    case "paywall":
      body = <QsPaywall coach={lbl} onDone={finish} />;
      break;
  }

  const progressTotal = QS_STEPS.length - 2;
  return (
    <div ref={el => { rootRef.current = el; stillRef.current = el; }} data-testid="onboarding" data-step={s.step}
      style={{ ["--qs-sw" as string]: (vp.w / 414).toFixed(4), ["--qs-sh" as string]: (vp.h / 896).toFixed(4),
      height: "100%", display: "flex", flexDirection: "column",
      background: s.step === "celebrate" ? QS.ink : QS.bg, fontFamily: QS.sans, color: QS.ink, position: "relative", overflow: "hidden" }}>
      <style>{QS_CSS}</style>
      {showBar && !schoolConfirmOpen && <QsTopBar index={stepIdx} total={progressTotal} onBack={canBack ? back : undefined} />}
      {/* Cal AI crossfades between questions (≈0.2 s) rather than sliding. */}
      <div key={s.step} className="qs-anim" style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column",
        overflowY: "auto", animation: reduced ? undefined : "qsFade .22s ease-out both" }}>
        {body}
      </div>
      {footer && <div key={`f-${s.step}`}>{footer}</div>}
      {sheet && (
        <AuthSheet title="Sign In" onClose={() => { setSheet(false); setHaveAccount(false); }}
          onEmailPress={() => { setSheet(false); setEmail("existing"); }}
          onDone={() => { void afterSignIn(); }} />
      )}
      <PasswordResetSheet />
    </div>
  );
}

// ─── AUTH SCREEN ──────────────────────────────────────────────────────────────
/**
 * PLA-42: keep a form screen perfectly still when a field is focused. WKWebView / Safari scroll the
 * page (or the nearest scroller) to "reveal" the field as the keyboard rises, which reads as the
 * page jumping or zooming. Our fields sit in the top half, so any such scroll is undone at once.
 */
function useStillOnFocus<T extends HTMLElement>() {
  const ref = useRef<T | null>(null);
  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    const settle = () => {
      if (window.scrollX || window.scrollY) window.scrollTo(0, 0);
      const se = document.scrollingElement as HTMLElement | null;
      if (se && se.scrollTop) se.scrollTop = 0;
      let n: HTMLElement | null = root;
      while (n) { if (n.scrollTop && getComputedStyle(n).overflowY === "hidden") n.scrollTop = 0; n = n.parentElement; }
    };
    const onFocus = (e: FocusEvent) => {
      if (!(e.target as Element | null)?.matches?.("input, textarea")) return;
      settle(); requestAnimationFrame(settle); window.setTimeout(settle, 60); window.setTimeout(settle, 320);
    };
    const vv = window.visualViewport;
    root.addEventListener("focusin", onFocus);
    window.addEventListener("scroll", settle, { passive: true });
    vv?.addEventListener("resize", settle);
    return () => { root.removeEventListener("focusin", onFocus); window.removeEventListener("scroll", settle); vv?.removeEventListener("resize", settle); };
  }, []);
  return ref;
}

// ─── AUTH BOTTOM SHEET ───────────────────────────────────────────────────────
function AuthSheet({ title, onEmailPress, onClose, onDone }:
  { title:string; onEmailPress:()=>void; onClose:()=>void; onDone:()=>void }) {
  const [visible, setVisible] = useState(false);
  const [sheetErr, setSheetErr] = useState<string | null>(null);
  useEffect(() => {
    const onApple = (e: Event) => {
      const d = (e as CustomEvent).detail as { error?: string } | undefined;
      if (d?.error) setSheetErr(friendlyAuthError(d.error));
    };
    window.addEventListener("pb-apple-session", onApple);
    window.addEventListener("pb-auth-error", ((e: CustomEvent) => setSheetErr(e.detail)) as EventListener);
    return () => window.removeEventListener("pb-apple-session", onApple);
  }, []);

  // Trigger slide-up on mount
  useEffect(() => {
    const t = setTimeout(() => setVisible(true), 10);
    return () => clearTimeout(t);
  }, []);

  function close() {
    setVisible(false);
    setTimeout(onClose, 300);
  }

  return (
    // Backdrop
    <div
      onClick={close}
      style={{
        position:"absolute", inset:0, zIndex:50,
        background:`rgba(0,0,0,${visible ? 0.55 : 0})`,
        transition:"background .3s ease",
        display:"flex", flexDirection:"column", justifyContent:"flex-end",
      }}>
      {/* Sheet */}
      <div
        onClick={e => e.stopPropagation()}
        style={{
          background: STEEP.white,
          borderRadius:"24px 24px 0 0",
          padding:"0 20px 36px",
          transform:`translateY(${visible ? 0 : 100}%)`,
          transition:"transform .32s cubic-bezier(0.32,0.72,0,1)",
          boxShadow:"0 -4px 40px rgba(0,0,0,0.12)",
        }}>

        {/* Drag handle */}
        <div style={{ display:"flex", justifyContent:"center", padding:"10px 0 4px" }}>
          <div style={{ width:36, height:4, borderRadius:99,
            background:STEEP.dove }} />
        </div>

        {/* Header row */}
        <div style={{ display:"flex", alignItems:"center",
          justifyContent:"space-between", padding:"10px 0 24px" }}>
          <div style={{ width:32 }} />
          <span style={{ fontSize:17, fontWeight:400, color:STEEP.ink,
            fontFamily:STEEP.serif, letterSpacing:"-0.015em" }}>{title}</span>
          <button type="button" aria-label="Close" onClick={close}
            style={{ width:32, height:32, borderRadius:"50%",
              background:STEEP.fog, border:`1px solid ${STEEP.dove}`,
              cursor:"pointer", display:"flex", alignItems:"center",
              justifyContent:"center" }}>
            <svg width="11" height="11" viewBox="0 0 11 11" fill="none">
              <path d="M1 1l9 9M10 1l-9 9" stroke={STEEP.graphite}
                strokeWidth="1.6" strokeLinecap="round"/>
            </svg>
          </button>
        </div>

        {/* Sign in with Apple */}
        <button
          onClick={() => { /* sheet uses parent AuthScreen handler via custom event */ 
            window.dispatchEvent(new CustomEvent("pb-request-apple-signin"));
          }}
          style={{
            width:"100%", display:"flex", alignItems:"center", justifyContent:"center",
            gap:10, background:STEEP.ink, border:"none", borderRadius:999,
            padding:"15px", cursor:"pointer", marginBottom:20,
          }}>
          <svg width="17" height="20" viewBox="0 0 17 20" fill="#fff">
            <path d="M14.04 10.57c-.02-2.15 1.75-3.18 1.83-3.23-1-1.46-2.55-1.66-3.1-1.68-1.32-.14-2.58.78-3.25.78-.67 0-1.7-.76-2.8-.74C5.1 5.72 3.6 6.67 2.77 8.12 1.08 11.06 2.33 15.41 4 17.6c.83 1.18 1.82 2.5 3.12 2.45 1.25-.05 1.72-.8 3.23-.8 1.5 0 1.93.8 3.24.78 1.35-.02 2.2-1.2 3.02-2.39a10.8 10.8 0 001.38-2.75c-.03-.01-2.67-1.02-2.69-4.05-.02.13 0 .13 0 .13z"/>
            <path d="M11.72 3.44c.68-.83 1.14-1.98 1.01-3.13-1 .04-2.2.67-2.9 1.49-.63.72-1.19 1.88-1.04 2.99 1.11.08 2.25-.56 2.93-1.35z"/>
          </svg>
          <span style={{ fontSize:16, fontWeight:500, color:"#fff",
            letterSpacing:"-0.009em" }}>Continue with Apple</span>
        </button>

        <button type="button" onClick={onEmailPress}
          style={{ display:"block", width:"100%", marginBottom:16, background:STEEP.white, border:`1.5px solid ${STEEP.ink}`, borderRadius:999,
                padding:"14px", minHeight:52, color:STEEP.ink, fontSize:16, fontWeight:500, cursor:"pointer",
                letterSpacing:"-0.009em", fontFamily:STEEP.sans }}>
          Sign in with email
        </button>

        {sheetErr && (
          <div style={{ fontSize:12, color:"#c0392b", textAlign:"center", marginTop:-8 }}>{sheetErr}</div>
        )}
        <div style={{ marginBottom:24 }} />

        {/* Legal */}
        <div style={{ textAlign:"center", fontSize:11,
          color:STEEP.dove, lineHeight:1.6, letterSpacing:"-0.009em" }}>
          By continuing you agree to PlaySave's{" "}
          <span onClick={() => openExternal(LEGAL_URLS.terms)}
            style={{ color:STEEP.graphite, textDecoration:"underline", cursor:"pointer" }}>
            Terms of Service
          </span>{" "}and{" "}
          <span onClick={() => openExternal(LEGAL_URLS.privacy)}
            style={{ color:STEEP.graphite, textDecoration:"underline", cursor:"pointer" }}>
            Privacy Policy
          </span>
        </div>
      </div>
    </div>
  );
}

/** Full-screen first screen after sharing: video + categorize into playbook. */
function friendlyAuthError(msg: string): string | null {
  // Native Sign in with Apple errors arrive as raw NSError text, e.g.
  // "The operation couldn't be completed. (com.apple.AuthenticationServices.AuthorizationError error 1000.)"
  if (/AuthorizationError error 1001|cancel+ed/i.test(msg)) return null; // the user closed the Apple sheet
  if (/AuthorizationError error 1000/i.test(msg))
    return "Sign in with Apple isn't available on this device. Make sure you're signed in to your Apple Account in Settings, or sign in with email.";
  if (/com\.apple\.AuthenticationServices|AuthorizationError/i.test(msg))
    return "Sign in with Apple didn't finish. Try again, or sign in with email.";
  if (/provider is not enabled|unsupported provider/i.test(msg))
    return "Sign in with Apple isn't available right now. Please try again shortly.";
  if (!msg) return null;
  return friendlyEmailAuthError(msg);
}

async function signInWithAppleFlow(onDone: () => void, setErr: (m: string | null) => void) {
  setErr(null);
  // WebView shell: native runs ASAuthorizationAppleID → pb-apple-session → signInWithIdToken.
  if (NativeBridge.available) {
    NativeBridge.signInWithApple();
    return;
  }
  // Browser fallback (dev only) — needs Apple provider enabled in Supabase.
  const { error } = await supabase.auth.signInWithOAuth({
    provider: "apple",
    options: { redirectTo: window.location.origin },
  });
  if (error) setErr(friendlyAuthError(error.message));
  else onDone();
}

/**
 * The email sign-in / sign-up form. It is only ever opened from the onboarding welcome
 * ("Already have an account? Sign In") or its "Continue with email" button. (The old
 * "Welcome back, Coach" landing was removed: signed-out users always see the welcome.)
 */
function AuthScreen({ onDone, onExitEmail }: {
  onDone:()=>void; onExitEmail?: () => void;
}) {
  const phase = "email" as const;
  const [checkEmail, setCheckEmail] = useState(false);
  // Set when a new account is waiting for its confirmation email. The password
  // stays in memory only, so "I've confirmed" can sign in without retyping.
  const [pending, setPending] = useState<{ email: string; pass: string } | null>(null);
  const [resendIn, setResendIn] = useState(0);
  const [info, setInfo] = useState<string | null>(null);
  useEffect(() => { trackScreen(`auth_${phase}`); }, [phase]);
  const [sheet, setSheet]     = useState<"none"|"open">("none");
  const [email, setEmail]     = useState("");
  const [pass, setPass]       = useState("");
  const [showPass, setShowPass] = useState(false);
  const [loading, setLoading] = useState(false);
  const [authErr, setAuthErr] = useState<string | null>(null);
  const stillRef = useStillOnFocus<HTMLDivElement>();

  useEffect(() => {
    const onApple = async (e: Event) => {
      const detail = (e as CustomEvent).detail as AppleSessionDetail | undefined;
      if (!detail) {
        setAuthErr("Apple Sign In returned nothing from native.");
        return;
      }
      const result = await applyAppleSession(detail);
      if (!result.ok) {
        setAuthErr(friendlyAuthError(result.error));
        window.dispatchEvent(new CustomEvent("pb-auth-error", { detail: friendlyAuthError(result.error) }));
      }
      else onDone();
    };
    const onRequest = () => { void signInWithAppleFlow(onDone, setAuthErr); };
    window.addEventListener("pb-apple-session", onApple as EventListener);
    window.addEventListener("pb-request-apple-signin", onRequest);
    return () => {
      window.removeEventListener("pb-apple-session", onApple as EventListener);
      window.removeEventListener("pb-request-apple-signin", onRequest);
    };
  }, [onDone]);

  async function submitEmail() {
    if (loading) return; // ignore repeat taps while a request is in flight
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) { setAuthErr("Enter a valid email address."); return; }
    if (pass.length < 6) { setAuthErr("Password needs at least 6 characters."); return; }
    setLoading(true);
    setAuthErr(null);
    // Try to sign in; if the account doesn't exist yet, create it.
    const addr = email.trim();
    const signIn = await supabase.auth.signInWithPassword({ email: addr, password: pass });
    if (!signIn.error && signIn.data.session) {
      setLoading(false);
      onDone();
      return;
    }
    if (signIn.error && /email not confirmed/i.test(signIn.error.message)) {
      // Right password, email not confirmed yet: send them to the "Check your email" screen.
      setLoading(false);
      openCheck(addr, pass, false);
      return;
    }
    // The coach's display name (last name when they gave 2+ words) rides along so the confirmation email can say "Hi Coach Massey".
    const first = coachDisplayName(getCoachName());
    const signUp = await supabase.auth.signUp({
      email: addr, password: pass,
      options: { emailRedirectTo: "https://playbook-pink.vercel.app", ...(first ? { data: { coach_name: getCoachName(), coach_first_name: first } } : {}) },
    });
    setLoading(false);
    if (signUp.error) {
      // Sign-up failed. If it's the email limit or a network problem, say that
      // (not "wrong password"); if the account already exists, the sign-in
      // error (wrong password) is the useful message.
      const su = signUp.error.message;
      const useSignUp = /rate limit|too many|for security purposes|failed to fetch|load failed|network|database error|unexpected|5\d\d/i.test(su) || !signIn.error;
      setAuthErr(friendlyAuthError(useSignUp ? su : signIn.error!.message));
      return;
    }
    // Supabase answers sign-up for an existing email with an obfuscated user
    // that has no identities. That means the password was simply wrong — not
    // a new account waiting for confirmation.
    if (!signUp.data.session && signUp.data.user && (signUp.data.user.identities?.length ?? 0) === 0) {
      setAuthErr(friendlyAuthError(signIn.error?.message ?? "Invalid login credentials"));
      return;
    }
    if (signUp.data.session) {
      onDone();
    } else {
      // Email confirmation is on — no session until the link is tapped.
      track("sign_up_completed", { method: "email", confirmation_pending: true });
      openCheck(addr, pass);
    }
  }

  function openCheck(addr: string, pw: string, justSent = true) {
    setPending({ email: addr, pass: pw });
    setAuthErr(null); setInfo(null); setResendIn(justSent ? 30 : 0);
    setCheckEmail(true);
    haptic("success");
  }

  // Counts down the "Resend" button.
  useEffect(() => {
    if (!checkEmail || resendIn <= 0) return;
    const t = window.setTimeout(() => setResendIn(n => Math.max(0, n - 1)), 1000);
    return () => window.clearTimeout(t);
  }, [checkEmail, resendIn]);

  const checkingRef = useRef(false);
  /** Try to sign in with the credentials just entered. `quiet` = automatic retry when the coach returns from Mail. */
  async function tryConfirmedSignIn(quiet: boolean) {
    if (!pending || checkingRef.current) return;
    checkingRef.current = true;
    if (!quiet) { setLoading(true); setAuthErr(null); setInfo(null); }
    const r = await supabase.auth.signInWithPassword({ email: pending.email, password: pending.pass });
    checkingRef.current = false;
    if (!quiet) setLoading(false);
    if (!r.error && r.data.session) { haptic("success"); onDone(); return; }
    if (quiet) return;
    haptic("warning");
    if (r.error && /email not confirmed/i.test(r.error.message))
      setAuthErr("Not confirmed yet. Open the email we sent, tap the link, then tap here again.");
    else setAuthErr(friendlyAuthError(r.error?.message ?? ""));
  }
  // Coming back from Mail / Safari: check automatically.
  useEffect(() => {
    if (!checkEmail) return;
    const onVis = () => { if (document.visibilityState === "visible") void tryConfirmedSignIn(true); };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("focus", onVis);
    return () => { document.removeEventListener("visibilitychange", onVis); window.removeEventListener("focus", onVis); };
  }); // eslint-disable-line react-hooks/exhaustive-deps

  async function resendConfirmation() {
    if (!pending || resendIn > 0 || loading) return;
    setLoading(true); setAuthErr(null); setInfo(null);
    const { error } = await supabase.auth.resend({ type: "signup", email: pending.email, options: { emailRedirectTo: "https://playbook-pink.vercel.app" } });
    setLoading(false);
    if (error) { setAuthErr(friendlyAuthError(error.message)); return; }
    haptic("light");
    setResendIn(30);
    setInfo(`Sent again to ${pending.email}.`);
  }

  async function sendPasswordReset() {
    const addr = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr)) {
      setAuthErr("Type your email address above, then tap Forgot password.");
      return;
    }
    setLoading(true); setInfo(null); setAuthErr(null);
    const { error } = await supabase.auth.resetPasswordForEmail(addr, { redirectTo: "https://playbook-pink.vercel.app" });
    setLoading(false);
    if (error) { haptic("warning"); setAuthErr(friendlyAuthError(error.message)); return; }
    haptic("success");
    setInfo(`If ${addr} has a PlaySave account, we just emailed it a link to set a new password. Check your spam folder if you don't see it.`);
  }

  // ── Check your email (new account waiting for its confirmation link) ──────
  if (checkEmail && pending) {
    const quiet: React.CSSProperties = { background:"none", border:"none", cursor:"pointer", minHeight:44, padding:"0 8px",
      color:STEEP.ink, fontSize:15, fontWeight:500, textDecoration:"underline", textUnderlineOffset:3, fontFamily:STEEP.sans };
    return (
      <div data-testid="check-email" style={{ height:"100%", display:"flex", flexDirection:"column", background: STEEP.fog }}>
        <button onClick={() => { setAuthErr(null); setInfo(null); setCheckEmail(false); }}
          style={{ background:"none", border:"none", cursor:"pointer",
            padding:"calc(18px + var(--pb-safe-top, env(safe-area-inset-top))) 20px 8px", display:"flex", alignItems:"center",
            gap:6, color:STEEP.graphite, fontSize:13, alignSelf:"flex-start" }}>
          <svg width="6" height="10" viewBox="0 0 6 10" fill="none">
            <path d="M5 1L1 5l4 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
          </svg>
          Back
        </button>
        <div style={{ flex:1, display:"flex", flexDirection:"column", justifyContent:"center", padding:"0 28px 40px" }}>
          <div style={{ marginBottom:28 }}>
            <div style={{ fontSize:26, fontWeight:400, color:STEEP.ink, fontFamily:STEEP.serif, letterSpacing:"-0.025em", marginBottom:10 }}>
              Check your email
            </div>
            <div style={{ fontSize:15, color:STEEP.graphite, letterSpacing:"-0.009em", lineHeight:1.45 }}>
              We sent a link to <b style={{ color:STEEP.ink, fontWeight:600, wordBreak:"break-all" }}>{pending.email}</b>.
              Tap it, then come back here. Don't see it? Check your spam folder.
            </div>
          </div>
          {authErr && (
            <div role="alert" style={{ fontSize:13, color:"#c0392b", lineHeight:1.4, marginBottom:14 }}>{authErr}</div>
          )}
          {info && (
            <div role="status" style={{ fontSize:13, color:STEEP.field, lineHeight:1.4, marginBottom:14 }}>{info}</div>
          )}
          <GlowButton accent label={loading ? "…" : "I've confirmed my email"} disabled={loading}
            onPress={() => { void tryConfirmedSignIn(false); }} />
          <div style={{ display:"flex", flexDirection:"column", alignItems:"center", marginTop:10 }}>
            <button type="button" data-testid="resend-confirmation" disabled={resendIn > 0 || loading}
              onClick={() => { void resendConfirmation(); }}
              style={{ ...quiet, opacity: resendIn > 0 ? 0.5 : 1, cursor: resendIn > 0 ? "default" : "pointer" }}>
              {resendIn > 0 ? `Resend email (${resendIn}s)` : "Resend email"}
            </button>
            <button type="button" style={{ ...quiet, color:STEEP.graphite, fontWeight:400 }}
              onClick={() => { setPending(null); setPass(""); setAuthErr(null); setInfo(null); setCheckEmail(false); }}>
              Use a different email
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ── Email form (PLA-42: native iOS form, anchored at the top so the keyboard never moves it) ──
  if (phase === "email") {
    const row: React.CSSProperties = { display: "flex", alignItems: "center", minHeight: 56, padding: "0 16px", gap: 12 };
    const lab: React.CSSProperties = { width: 78, flex: "none", fontSize: 17, color: QS.ink, fontWeight: 500 };
    const field: React.CSSProperties = { flex: 1, minWidth: 0, height: 54, border: "none", outline: "none", background: "transparent", padding: 0,
      fontSize: 17, lineHeight: "22px", color: QS.ink, fontFamily: QS.sans, caretColor: QS.accent, letterSpacing: "-0.01em",
      WebkitAppearance: "none", appearance: "none", borderRadius: 0 };
    return (
      <div ref={stillRef} data-testid="auth-email" style={{ height: "100%", display: "flex", flexDirection: "column", background: QS.bg, fontFamily: QS.sans,
        overflow: "hidden", position: "relative", overscrollBehavior: "none" }}>
        <style>{".pb-auth-in::placeholder { color: rgba(11,36,20,0.38); opacity: 1; font-size: 17px; }"}</style>
        <div style={{ flex: "none", padding: "calc(6px + var(--pb-safe-top, env(safe-area-inset-top))) 8px 0" }}>
          <button type="button" aria-label="Back" data-testid="auth-back" onClick={() => { setAuthErr(null); onExitEmail?.(); }}
            style={{ width: 44, height: 44, border: "none", background: "none", display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", color: QS.ink }}>
            <svg width="11" height="19" viewBox="0 0 11 19" fill="none" aria-hidden="true"><path d="M9.5 1.5 2 9.5l7.5 8" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"/></svg>
          </button>
        </div>
        <div style={{ flex: "none", padding: "6px 20px 0" }}>
          <h1 style={{ margin: 0, fontSize: 30, lineHeight: 1.2, fontWeight: 700, letterSpacing: "-0.02em", color: QS.ink }}>Continue with email</h1>
          <p style={{ margin: "6px 0 0", fontSize: 16, lineHeight: 1.4, color: QS.sub }}>Have an account? We'll sign you in. New here? We'll create one.</p>
          <form onSubmit={e => { e.preventDefault(); void submitEmail(); }} noValidate
            style={{ marginTop: 20, background: QS.card, borderRadius: 16, boxShadow: "inset 0 0 0 1px " + QS.line, overflow: "hidden" }}>
            <label style={row}>
              <span style={lab}>Email</span>
              <input className="pb-auth-in" data-testid="auth-email-input" placeholder="coach@school.org" value={email} type="email" name="email"
                autoComplete="username email" autoCapitalize="none" autoCorrect="off" inputMode="email" spellCheck={false} enterKeyHint="next"
                onChange={e => { typingHaptic(); setEmail(e.target.value); }} style={field} />
            </label>
            <div aria-hidden="true" style={{ height: 0.5, marginLeft: 16, background: QS.line }} />
            <label style={row}>
              <span style={lab}>Password</span>
              <input className="pb-auth-in" data-testid="auth-password-input" placeholder="6+ characters" type={showPass ? "text" : "password"} value={pass} name="password"
                aria-label="Password" autoComplete="current-password" autoCapitalize="none" autoCorrect="off" spellCheck={false} enterKeyHint="go"
                onChange={e => { typingHaptic(); setPass(e.target.value); }} style={field} />
              <button type="button" data-testid="toggle-password" onClick={() => setShowPass(v => !v)} aria-label={showPass ? "Hide password" : "Show password"}
                style={{ flex: "none", minHeight: 44, minWidth: 52, marginRight: -8, background: "none", border: "none", color: QS.field, fontSize: 15, fontWeight: 600, cursor: "pointer", fontFamily: QS.sans }}>
                {showPass ? "Hide" : "Show"}
              </button>
            </label>
            <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
          </form>
          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <button type="button" data-testid="forgot-password" onClick={() => { void sendPasswordReset(); }}
              style={{ minHeight: 44, background: "none", border: "none", padding: "0 4px", color: QS.ink, fontSize: 15, fontWeight: 500, cursor: "pointer", fontFamily: QS.sans }}>
              Forgot password?
            </button>
          </div>
          {authErr && <div role="alert" style={{ fontSize: 14, color: "#B3261E", lineHeight: 1.4, marginBottom: 10 }}>{authErr}</div>}
          {info && <div role="status" data-testid="auth-info" style={{ fontSize: 14, color: QS.field, lineHeight: 1.4, marginBottom: 10 }}>{info}</div>}
          <QsPrimary label={loading ? "One moment…" : "Continue"} disabled={loading} testId="auth-continue" onPress={() => { void submitEmail(); }} />
        </div>
      </div>
    );
  }

  return null;
}

// ─── TAB ICONS (SVG) ─────────────────────────────────────────────────────────
function IconFeed({ active, color }: { active:boolean; color?:string }) {
  const { isDark } = useTheme();
  const c = color ?? (active ? th(isDark).tabText : th(isDark).tabIcon);
  return (
    <svg width="20" height="20" viewBox="0 0 22 22" fill="none">
      {active
        ? <path d="M3 3h7v7H3V3zm9 0h7v7h-7V3zM3 12h7v7H3v-7zm9 0h7v7h-7v-7z" fill={c}/>
        : <path d="M3 3h7v7H3V3zm9 0h7v7h-7V3zM3 12h7v7H3v-7zm9 0h7v7h-7v-7z"
            stroke={c} strokeWidth="1.5" strokeLinejoin="round"/>
      }
    </svg>
  );
}
function IconPlaybook({ active, color }: { active:boolean; color?:string }) {
  const { isDark } = useTheme();
  const c = color ?? (active ? th(isDark).tabText : th(isDark).tabIcon);
  return (
    <svg width="20" height="20" viewBox="0 0 22 22" fill="none">
      {active ? (
        <>
          <rect x="3" y="2" width="10" height="18" rx="2" fill={c}/>
          <path d="M15 5h2a2 2 0 012 2v11a2 2 0 01-2 2h-2" stroke={c} strokeWidth="1.5" strokeLinecap="round"/>
          <path d="M6 7h4M6 11h4M6 15h2" stroke={color ? "rgba(255,255,255,0.4)" : "rgba(0,0,0,0.3)"} strokeWidth="1.5" strokeLinecap="round"/>
        </>
      ) : (
        <>
          <rect x="3" y="2" width="10" height="18" rx="2" stroke={c} strokeWidth="1.5"/>
          <path d="M15 5h2a2 2 0 012 2v11a2 2 0 01-2 2h-2" stroke={c} strokeWidth="1.5" strokeLinecap="round"/>
          <path d="M6 7h4M6 11h4M6 15h2" stroke={c} strokeWidth="1.5" strokeLinecap="round"/>
        </>
      )}
    </svg>
  );
}
function IconProfile({ active, color }: { active:boolean; color?:string }) {
  const { isDark } = useTheme();
  const c = color ?? (active ? th(isDark).tabText : th(isDark).tabIcon);
  return (
    <svg width="20" height="20" viewBox="0 0 22 22" fill="none">
      {active ? (
        <>
          <circle cx="11" cy="7.5" r="3.5" fill={c}/>
          <path d="M3.5 19c0-4.142 3.358-7.5 7.5-7.5s7.5 3.358 7.5 7.5" fill={c}/>
        </>
      ) : (
        <>
          <circle cx="11" cy="7.5" r="3.5" stroke={c} strokeWidth="1.5"/>
          <path d="M3.5 19c0-4.142 3.358-7.5 7.5-7.5s7.5 3.358 7.5 7.5" stroke={c} strokeWidth="1.5" strokeLinecap="round"/>
        </>
      )}
    </svg>
  );
}

// ─── FLOATING PILL TAB BAR ───────────────────────────────────────────────────
function TabBar({ active, onTab }: { active:string; onTab:(t:string)=>void }) {
  const { isDark } = useTheme();
  const T = th(isDark);
  const tabs = [
    { id:"feed",     Icon:IconFeed,     label:"Feed" },
    { id:"playbook", Icon:IconPlaybook, label:"Playbook" },
    { id:"profile",  Icon:IconProfile,  label:"Profile" },
  ];
  return (
    // Outer wrapper — full width, positions the floating pill
    <div style={{ position:"absolute", left:0, right:0,
      bottom:"max(18px, env(safe-area-inset-bottom, 0px))",
      display:"flex", justifyContent:"center", pointerEvents:"none", zIndex:20 }}>

      {/* The pill itself */}
      <div style={{
        display:"flex", alignItems:"center", gap:3,
        padding:4,
        background: T.tabPill,
        backdropFilter:"blur(20px)",
        WebkitBackdropFilter:"blur(20px)" as any,
        borderRadius:999,
        border:`1px solid ${T.tabBorder}`,
        boxShadow: isDark
          ? "0 8px 40px rgba(0,0,0,0.7)"
          : STEEP.cardShadow,
        pointerEvents:"all",
      }}>
        {tabs.map(({ id, Icon, label }) => {
          const isActive = active === id;
          return (
            <button key={id} onClick={() => onTab(id)}
              aria-label={label} aria-current={isActive ? "page" : undefined}
              style={{
                display:"flex", alignItems:"center",
                gap:6, minHeight:44,
                padding: isActive ? "8px 16px" : "8px 12px",
                background: isActive ? T.tabActiveBg : "transparent",
                border:"none",
                borderRadius:999,
                cursor:"pointer",
                transition:"all .2s cubic-bezier(0.34,1.1,0.64,1)",
              }}>
              <Icon active={isActive} color={isActive ? T.tabActiveFg : T.tabIcon} />
              <span style={{
                fontSize:14, fontWeight: isActive ? 600 : 500,
                color: isActive ? T.tabActiveFg : T.tabIcon,
                letterSpacing:"-0.01em", whiteSpace:"nowrap",
              }}>
                {label}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ─── PHONE FRAME ─────────────────────────────────────────────────────────────
// Renders inside the Xcode-style iPhone simulator screen bounds.
function PhoneFrame({ children }: { children:React.ReactNode }) {
  const { isDark } = useTheme();
  const appBg = isDark ? C.bg : "#f2f2f7";
  return (
    <div style={{ width:"100%", height:"100%", overflow:"hidden",
      display:"flex", flexDirection:"column", background:appBg,
      position:"relative" }}>
      {children}
      {/* Sheets portal here so they always sit above the floating tab bar. */}
      <div id="pb-sheet-host" style={{ position:"absolute", inset:0, zIndex:400, pointerEvents:"none" }} />
    </div>
  );
}

// Neutral hold screen shown while we restore a cached session. Must not
// resemble the first-run landing (no "Get Started" / "Sign In").
function SessionRestoreScreen() {
  // Dev-only (qaLogin) now: production decides synchronously and never shows this.
  return (
    <div role="status" aria-label="Restoring your session"
      style={{
        height:"100%", display:"flex", flexDirection:"column",
        alignItems:"center", justifyContent:"center",
        background: STEEP.fog, color: STEEP.ink,
      }}>
      <div style={{
        fontSize:32, fontWeight:400, fontFamily:STEEP.serif,
        letterSpacing:"-0.66px",
      }}>PlaySave</div>
    </div>
  );
}

// ─── ROOT ─────────────────────────────────────────────────────────────────────
const FIRST_OPEN_KEY = "playbook.firstOpenFeed.v1";
/**
 * First open with no chips screen: a brand-new coach (no saved session, never signed in on
 * this device, and never finished the old first-open screens or tour) lands on the Feed and
 * gets the original first-run tour once. Runs once per device, before the first paint.
 * Existing coaches (signed in, signed in before, or already through the old first open)
 * are left alone, so they never see the tour again.
 */
function armFirstTourForNewCoach(skipAuth: boolean): void {
  if (skipAuth) return;
  try {
    if (localStorage.getItem(FIRST_OPEN_KEY) === "1") return;
    localStorage.setItem(FIRST_OPEN_KEY, "1");
    const existing =
      !!parseStoredSession(readStoredSessionJson()) ||
      localStorage.getItem("playbook.hasSignedIn.v1") === "1" ||
      localStorage.getItem("playbook.tiktok_onboarded.v1") === "1" ||
      localStorage.getItem("playbook.onboarding.v2") != null ||
      tourDone();
    if (!existing) markTourPending();
  } catch { /* private mode: no tour, Feed still works */ }
}


function PostTourSchoolGate({
  armedAfterTour,
  canShow,
  authed,
  onDone,
}: {
  armedAfterTour: boolean;
  canShow: boolean;
  authed: boolean;
  onDone: () => void;
}) {
  const { staffs, myPendingRequests, loading, loadedOnce, currentUserCreatedAt } = useStaff();
  const [dismissed, setDismissed] = useState(false);
  // Capture whether the coach was already signed in when the app opened (true existing user on next open),
  // rather than signing in mid-session during a save flow.
  const openedSignedInRef = useRef<boolean | null>(null);
  if (openedSignedInRef.current === null) openedSignedInRef.current = authed;

  if (dismissed || !canShow || schoolOnboardingDone()) return null;

  // 1. New user who just finished the original tutorial
  const showForNew = armedAfterTour;
  // 2. Existing signed-in user on next open who already finished the tutorial, has no staff, and no saved level (once)
  const accountAgeMs = currentUserCreatedAt ? Date.now() - Date.parse(currentUserCreatedAt) : 0;
  const isExistingAccount = accountAgeMs > 30 * 60 * 1000;
  const showForExisting =
    !armedAfterTour &&
    openedSignedInRef.current === true &&
    isExistingAccount &&
    authed &&
    loadedOnce &&
    !loading &&
    staffs.length === 0 &&
    myPendingRequests.length === 0 &&
    tourDone() &&
    !tourPending() &&
    !getSavedCoachLevel();

  if (!showForNew && !showForExisting) return null;

  return (
    <PostTourSchoolOnboarding
      inviteEligible={armedAfterTour}
      onDone={() => {
        setDismissed(true);
        onDone();
      }}
    />
  );
}

export default function App() {
  // ?skip=1 in the URL bypasses the auth screen for quick preview
  const skipAuth = import.meta.env.DEV && new URLSearchParams(window.location.search).get("skip") === "1";
  // Decide synchronously from the stored session, so the very first React paint is the
  // real first screen (welcome, or the app) and the native splash can hand off straight to
  // it. A cached session means signed in; none means the round 4 welcome. The async
  // getSession() below still refines this (and keeps the "never show a flash of Get Started
  // to a signed-in coach" rule, because a cached session is already treated as signed in).
  const bootSignedIn = (() => {
    if (skipAuth) return true;
    try { rehydrateAuthStorageFromBackup(); } catch { /* ignore */ }
    return !!parseStoredSession(readStoredSessionJson());
  })();
  const bootWaitingForQa = import.meta.env.DEV && !!new URLSearchParams(window.location.search).get("qaLogin");
  const [authed, setAuthed]       = useState(bootSignedIn);
  // A coach who signs in before receiving an assignment is not enrolled.
  useEffect(() => {
    if (authed && !skipAuth) excludeSignedInCoach();
  }, [authed, skipAuth]);
  const [authReady, setAuthReady] = useState(skipAuth || (!bootWaitingForQa));
  // Native splash hand-off: tell the shell once the first real screen has painted.
  useEffect(() => {
    installSplashRelease();
    if (authReady) signalWebReady([QS_CLIP.poster]);
  }, [authReady]);
  const [authLink, setAuthLink] = useState(INITIAL_AUTH_LINK); // confirm-email / reset-password link return

  // Real Supabase session gates the app. Do not render the landing page until
  // getSession() (and any silent refresh) has settled — otherwise a returning
  // coach sees a flash of Get Started on every cold start.
  // Dev-only QA login (stripped from production builds): ?qaLogin=email:password
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const qa = new URLSearchParams(window.location.search).get("qaLogin");
    if (!qa) return;
    const [email, password] = qa.split(":");
    void supabase.auth.signInWithPassword({ email, password }).finally(() => {
      setAuthReady(true);
    });
  }, []);
  useEffect(() => {
    installPushBridge();
    if (skipAuth) return;
    let cancelled = false;
    const waitingForQa = import.meta.env.DEV &&
      !!new URLSearchParams(window.location.search).get("qaLogin");

    const finish = (signedIn: boolean) => {
      if (cancelled) return;
      setAuthed(signedIn);
      if (signedIn) markHasSignedIn();
      if (!waitingForQa) setAuthReady(true);
    };

    void (async () => {
      rehydrateAuthStorageFromBackup();
      // If a session is already on disk, show the app immediately. Waiting for
      // getSession() would hang the restore screen when a refresh is offline
      // or failing — and would flash the landing page on a slow refresh.
      const cachedAtStart = parseStoredSession(readStoredSessionJson());
      if (cachedAtStart) {
        finish(true);
        void syncAuthTokenToNative();
      }
      try {
        const { data } = await supabase.auth.getSession();
        if (cancelled) return;
        if (data.session) {
          finish(true);
          void syncAuthTokenToNative();
          return;
        }
        const cached = parseStoredSession(readStoredSessionJson());
        if (cached) {
          // Refresh failed but tokens are still here: stay signed in.
          finish(true);
          return;
        }
        if (!cachedAtStart && !waitingForQa) finish(false);
      } catch {
        const cached = parseStoredSession(readStoredSessionJson());
        if (cached || cachedAtStart) finish(true);
        else if (!waitingForQa) finish(false);
      }
    })();

    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "PASSWORD_RECOVERY") {
        pendingPasswordRecovery = true;
        window.dispatchEvent(new CustomEvent("pb-password-recovery"));
      }
      if (session) {
        markHasSignedIn();
        adoptCoachNameFromAccount(session.user?.user_metadata);
        void pushCoachNameToAccount();
        setAuthed(true);
        setAuthReady(true);
        NativeBridge.syncAuthToken(session.access_token);
        refreshPushRegistration();
        return;
      }
      // INITIAL_SESSION with no session is handled by the restore path above.
      if (event !== "SIGNED_OUT") return;
      if (isExplicitSignOut()) {
        setAuthed(false);
        setAuthReady(true);
        NativeBridge.syncAuthToken(null);
        return;
      }
      // Implicit sign-out (failed refresh, network error): keep the cached
      // session and do not return the coach to Get Started.
      const cached = parseStoredSession(readStoredSessionJson());
      if (cached) {
        setAuthed(true);
        setAuthReady(true);
        return;
      }
      setAuthed(false);
      setAuthReady(true);
    });
    return () => { cancelled = true; sub.subscription.unsubscribe(); };
  }, [skipAuth]);
  const [screen, setScreen]   = useState<Screen>({ id:"feed" });
  const [postTourSchoolArmed, setPostTourSchoolArmed] = useState(false);
  const [showQuickStart, setShowQuickStart] = useState<boolean>(() => {
    try { return new URLSearchParams(window.location.search).get("onboarding") === "1"; } catch { return false; }
  });
  // PLA-52: no first-open screens. A new coach lands straight on the Feed (works signed out),
  // gets the original FirstRunTour once, and signs in on the first Save/Share.
  useState(() => { armFirstTourForNewCoach(skipAuth); return true; });
    const [authGate, setAuthGate] = useState<{ trigger: SignUpTrigger; onAuthed?: () => void | Promise<void>; hero: string | null; playSaved?: boolean } | null>(null);
  const [postAuthBusy, setPostAuthBusy] = useState(false);
  // PLA-70 arms B/C: confirmation after a logged-out first save.
  const [firstSaveConfirm, setFirstSaveConfirm] = useState<{ folder: string; variant: "B" | "C" } | null>(null);
  const guestSyncDone = useRef(false);
  const requireAuth = useCallback((trigger: SignUpTrigger, onAuthed?: () => void | Promise<void>) => {
    if (authed || skipAuth) return true;
    exposeSignupGate(trigger);
    track("signin_sheet_opened", { source: trigger === "save" && consumeNudgeSaveTap() ? "nudge" : trigger });
    setAuthGate({ trigger, onAuthed, hero: captureFeedHero() });
    return false;
  }, [authed, skipAuth]);
  // PLA-70: a logged-out save in arm B/C finished → show the playbook confirmation.
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent).detail as { folder?: string; variant?: "B" | "C" } | undefined;
      if (!d || (d.variant !== "B" && d.variant !== "C")) return;
      trackSignupGate("first_save_confirmation_shown", { folder: d.folder ?? null });
      setFirstSaveConfirm({ folder: d.folder || "Playbook", variant: d.variant });
    };
    window.addEventListener("pb-guest-first-save", on);
    return () => window.removeEventListener("pb-guest-first-save", on);
  }, []);

  // PLA-70 arm C: the sign-up sheet waits until the coach opens the Playbook (once per session).
  useEffect(() => {
    if (screen.id !== "playbook" || authed || skipAuth) return;
    if (getSignupGateVariant() !== "C" || guestSaveCount() === 0 || playbookAskDone() || authGate) return;
    markPlaybookAskDone();
    tagSignupGateVariant();
    trackSignupGate("signup_gate_deferred_shown", { place: "playbook" });
    track("signin_sheet_opened", { source: "playbook" });
    setAuthGate({ trigger: "playbook", hero: null, playSaved: true });
  }, [screen.id, authed, skipAuth, authGate]);

  // PLA-70: once the coach signs in, upload plays saved on this device while logged out.
  useEffect(() => {
    if (!authed || guestSyncDone.current) return;
    const pending = guestSaves();
    if (!pending.length) return;
    guestSyncDone.current = true;
    void (async () => {
      let synced = 0;
      for (const g of pending) {
        const res = await ingestPlayToAccount(g.sourceUrl, null, g.title, g.categoryName);
        if (res.ok || res.error === "duplicate") { forgetGuestSave(g.sourceUrl); synced++; }
        if (res.limitReached) break;
      }
      trackSignupGate("guest_saves_synced", { synced, pending: pending.length });
      if (synced > 0) trackSignupGateFunnel("anon_saves_migrated", { count: synced, pending: pending.length - synced });
    })();
  }, [authed]);

  // Analytics: $pageview + screen_name per in-app screen (no ids, no clip data).
  useEffect(() => {
    if (authed || skipAuth) trackScreen(screen.id === "share-ext" ? "how_it_works" : screen.id);
  }, [screen.id, authed, skipAuth]);
  const [pickerReq, setPickerReq] = useState<PickerRequest | null>(null);
  const [deepImportUrl, setDeepImportUrl] = useState<string | null>(null);
  // Home Screen quick action "Paste a link": sheet opens on the paste step with the clipboard link filled in.
  const [deepPrefill, setDeepPrefill] = useState<string>("");
  const [, setCatsVersion] = useState(0);
  useEffect(() => {
    const on = () => setCatsVersion(v => v + 1);
    window.addEventListener("pb-cats-changed", on);
    return () => window.removeEventListener("pb-cats-changed", on);
  }, []);
  const [theme, setTheme]     = useState<ThemeMode>(() => {
    try {
      const v = localStorage.getItem("playbook.theme.v1");
      if (v === "dark" || v === "light") return v;
    } catch { /* private mode */ }
    return "light";
  });
  const isDark                = theme === "dark";
  const toggleTheme           = () => setTheme(t => t === "dark" ? "light" : "dark");
  useEffect(() => {
    try { localStorage.setItem("playbook.theme.v1", theme); } catch { /* ignore */ }
  }, [theme]);

  // Likes start empty for every coach (no seeded sample likes) and survive
  // relaunches; they're cleared on sign-out / account deletion.
  const [likedIds, setLikedIds] = useState<Set<string>>(loadLikes);
  const [likeCounts, setLikeCounts] = useState<Map<string, number>>(() => new Map());
  useEffect(() => { saveLikes(likedIds); }, [likedIds]);
  const likeCount = (sourceUrl?: string) => {
    if (!sourceUrl) return 0;
    return likeCounts.get(canonicalLikeUrl(sourceUrl)) ?? 0;
  };
  const [unlikeAsk, setUnlikeAsk] = useState<UserPlayItem | null>(null);
  const markLiked = (sourceUrl?: string) => {
    if (!sourceUrl) return;
    const key = likeKey({ id: sourceUrl, sourceUrl });
    // Always make sure the server has the like (upsert), even if this device already shows it.
    if (likedIds.has(key)) { void setRemoteLike(sourceUrl, true); return; }
    setLikedIds(prev => { if (prev.has(key)) return prev; const next = new Set(prev); next.add(key); return next; });
    const url = canonicalLikeUrl(sourceUrl);
    setLikeCounts(prev => { const next = new Map(prev); next.set(url, (next.get(url) ?? 0) + 1); return next; });
    void setRemoteLike(sourceUrl, true);
  };
  const unlikeKey = (p: { id: string; sourceUrl?: string }) => {
    const key = likeKey(p);
    setLikedIds(prev => { if (!prev.has(key)) return prev; const next = new Set(prev); next.delete(key); return next; });
    if (p.sourceUrl) {
      const url = canonicalLikeUrl(p.sourceUrl);
      setLikeCounts(prev => {
        const next = new Map(prev);
        const n = Math.max(0, (next.get(url) ?? 0) - 1);
        if (n === 0) next.delete(url); else next.set(url, n);
        return next;
      });
      void setRemoteLike(p.sourceUrl, false);
    }
  };
  const pressHeart = (play: { id: string; sourceUrl?: string }) => {
    const saved = ownSavedCopy(play.sourceUrl);
    if (saved && clipLiked(play, likedIds)) {
      // Like and save are one action: unliking a saved play asks to remove it from the playbook (with Undo).
      haptic("selection");
      setUnlikeAsk(saved);
      return;
    }
    toggleLike(likeKey(play), play.sourceUrl);
  };
  const toggleLike = (id: string, sourceUrl?: string) => {
    const nowLiked = !likedIds.has(id);
    haptic(nowLiked ? "light" : "selection");
    if (nowLiked) track("clip_liked");
    setLikedIds(prev => {
      const next = new Set(prev);
      if (nowLiked) next.add(id); else next.delete(id);
      return next;
    });
    if (sourceUrl) {
      const url = canonicalLikeUrl(sourceUrl);
      setLikeCounts(prev => {
        const next = new Map(prev);
        const cur = next.get(url) ?? 0;
        const n = Math.max(0, cur + (nowLiked ? 1 : -1));
        if (n === 0) next.delete(url); else next.set(url, n);
        return next;
      });
      void setRemoteLike(sourceUrl, nowLiked);
    }
  };

  useEffect(() => {
    if (!authed) return;
    let cancelled = false;
    void (async () => {
      const owned = await fetchOwnLikedUrls();
      if (cancelled || !owned.length) return;
      setLikedIds(prev => {
        const next = new Set(prev);
        for (const url of owned) next.add("url:" + url.toLowerCase());
        return next;
      });
    })();
    return () => { cancelled = true; };
  }, [authed]);

  // ── User-imported plays (persisted to localStorage) ───────────────────────
  const [userPlays, setUserPlays] = useState<UserPlayItem[]>(loadUserPlays);
  // USER_PLAYS is the source of truth (every writer updates it synchronously);
  // persisting it here avoids a stale render overwriting a play added mid-flight
  // (several shares ingested back to back lost clips).
  useEffect(() => { saveUserPlays(USER_PLAYS); }, [userPlays]);

  // PLA-62: saves count as likes. Once the coach's saved plays are loaded, make sure each one
  // is liked on this device and on the server (covers plays saved before this change, and a like
  // write that didn't reach the server). Liked-only plays are left as they are.
  const likesBackfilled = useRef(false);
  useEffect(() => {
    if (!authed || likesBackfilled.current) return;
    const own = userPlays.filter(p => !SAMPLE_IDS.has(p.id) && isOwnLibraryPlay(p) && p.sourceUrl);
    if (!own.length) return;
    likesBackfilled.current = true;
    let stored: string[] = [];
    try { stored = JSON.parse(localStorage.getItem("playbook.likesSavedSync.v1") ?? "[]"); } catch { stored = []; }
    const done = new Set(Array.isArray(stored) ? stored : []);
    const missing = own.filter(p => !done.has(likeKey(p)));
    if (!missing.length) return;
    setLikedIds(prev => {
      const next = new Set(prev);
      for (const p of own) next.add(likeKey(p));
      return next.size === prev.size ? prev : next;
    });
    void (async () => {
      for (const p of missing) {
        // Removed meanwhile (Undo window or later): don't like it again.
        if (!USER_PLAYS.some(x => x.id === p.id)) continue;
        const r = await setRemoteLike(p.sourceUrl, true);
        if (r.ok) done.add(likeKey(p));
      }
      try { localStorage.setItem("playbook.likesSavedSync.v1", JSON.stringify([...done])); } catch { /* ignore */ }
    })();
  }, [authed, userPlays]);

  // Merge durable Supabase plays into local library after sign-in.
  useEffect(() => {
    if (!authed || skipAuth) return;
    let cancelled = false;
    void (async () => {
      const [rows, cats] = await Promise.all([fetchRemotePlays(), fetchRemoteCategories()]);
      if (cancelled || !rows.length) return;
      const nameById = new Map(cats.map(c => [c.id, c.name]));
      const localIdByName = new Map(CATEGORIES.map(c => [c.name.toLowerCase(), c.id]));
      setUserPlays(() => {
        const prevRaw = USER_PLAYS;
        // Backfill server thumbnails onto clips already in the local library.
        const thumbByUrl = new Map(rows.filter(r => r.source_url && r.thumbnail_url)
          .map(r => [r.source_url, r.thumbnail_url as string]));
        const prev = prevRaw.map(p => (!(p as FeedPlay).thumbnailUrl && thumbByUrl.has(p.sourceUrl))
          ? ({ ...p, thumbnailUrl: thumbByUrl.get(p.sourceUrl) } as unknown as UserPlayItem) : p);
        const byUrl = new Set(prev.map(p => p.sourceUrl));
        const extras: UserPlayItem[] = [];
        for (const row of rows) {
          if (!row.source_url || byUrl.has(row.source_url)) continue;
          byUrl.add(row.source_url);
          const platform = (row.source_platform === "twitter" || row.source_platform === "instagram"
            || row.source_platform === "tiktok" || row.source_platform === "facebook")
            ? row.source_platform
            : detectPlatform(row.source_url);
          if (isPendingRemoval({ id: "remote-" + row.id, sourceUrl: row.source_url })) continue; // removed, Undo window still open
          const remoteName = row.category_id ? nameById.get(row.category_id) : undefined;
          const localCatId = remoteName
            ? (localIdByName.get(remoteName.toLowerCase()) || createCategory(remoteName, null).id)
            : "inbox";
          extras.push({
            id: `remote-${row.id}`,
            categoryId: localCatId,
            title: cleanClipTitle(row.title) || "Saved clip",
            platform,
            sourceUrl: row.source_url,
            savedAt: remoteName || null,
            liked: false,
            views: 0,
            addedAt: new Date(row.created_at),
            gradient: ["#1a2440", "#0d0d0f"],
            ...(row.thumbnail_url ? { thumbnailUrl: row.thumbnail_url } : {}),
          } as UserPlayItem);
        }
        const next = extras.length ? [...extras, ...prev] : prev;
        USER_PLAYS = next;
        return next;
      });
    })();
    return () => { cancelled = true; };
  }, [authed, skipAuth]);
  // ── Free-tier save gate ───────────────────────────────────────────────────
  const [isPro, setIsPro] = useState<boolean>(readIsPro);
  const [showUpgrade, setShowUpgrade] = useState(false);
  useEffect(() => {
    const onEnt = (e: Event) => {
      const pro = !!(e as CustomEvent).detail?.isPro;
      setIsPro(pro);
      // Start the server sync right away (not after re-render) so a save made a
      // moment after Restore/purchase already waits for it.
      if (NativeBridge.available) void syncEntitlement(pro);
    };
    window.addEventListener("pb-entitlement", onEnt as EventListener);
    return () => window.removeEventListener("pb-entitlement", onEnt as EventListener);
  }, []);
  // Server-side usage (saves + shares). Local playbook size is a floor so the
  // gate still works offline / before the first fetch.
  const [freeUsage, setFreeUsage] = useState<FreeUsage | null>(null);
  const [showLimit, setShowLimit] = useState(false);
  const localSaved = userPlays.filter(p => !isInboxPlay(p)).length;
  const usage = authed || skipAuth ? freeUsage : null;
  const savedCount = Math.max(usage?.used ?? 0, localSaved);
  // In the iOS app StoreKit decides; on the plain website trust the mirrored flag.
  const effectivePro = isPro || (!NativeBridge.available && !!usage?.is_pro);
  const effectiveProRef = useRef(effectivePro);
  useEffect(() => { effectiveProRef.current = effectivePro; }, [effectivePro]);
  const limitNagged = useRef<Set<string>>(new Set());
  const showLimitPaywall = () => {
    if (effectiveProRef.current) return;
    setShowLimit(true);
  };
  const tryConsumeSave = () => {
    if (effectivePro || savedCount < FREE_SAVE_LIMIT) return true;
    trackSaveBlockedByLimit("gate");
    showLimitPaywall();
    return false;
  };
  useEffect(() => {
    // (?skip=1 is the dev-only preview bypass; QA uses it with a stubbed server.)
    if (!authed && !skipAuth) return;
    void fetchFreeUsage();
  }, [authed, skipAuth]);
  // Mirror StoreKit (iOS shell) to the server; Restore → is_pro → saves unblock.
  // Not while onboarding is up: a re-created account must not be handed the
  // phone's subscription behind the coach's back. It is claimed when they tap
  // Restore on the paywall, or once onboarding finishes.
  useEffect(() => {
    if ((!authed && !skipAuth) || !NativeBridge.available) return;
    void syncEntitlement(isPro);
  }, [authed, skipAuth, isPro]);
  // Tell the iOS shell (build 12+) so the Share Extension can say "open
  // PlaySave to upgrade" instead of "Saved" once the free limit is used up.
  const limitBlocked = (authed || skipAuth) && !effectivePro && savedCount >= FREE_SAVE_LIMIT;
  useEffect(() => {
    if (!shellCan("freeLimit")) return;
    NativeBridge.post({ type: "freeLimit", blocked: limitBlocked, used: savedCount, limit: FREE_SAVE_LIMIT });
  }, [limitBlocked, savedCount]);
  useEffect(() => {
    const onUsage = (e: Event) => {
      const next = (e as CustomEvent<FreeUsage>).detail;
      if (!next) return;
      setFreeUsage(prev => {
        // The action that used up the last free one → show the paywall once.
        const crossed = prev && prev.used < next.limit && next.used >= next.limit;
        if (crossed && !(effectiveProRef.current || next.is_pro)) { trackLimitReached(next.used, next.limit); window.setTimeout(showLimitPaywall, 1300); }
        return next;
      });
    };
    const onSaved = () => { void fetchFreeUsage(); };
    const onLimit = (e: Event) => {
      const d = (e as CustomEvent<{ source?: string; url?: string }>).detail;
      // Queued share-extension clips retry on every foreground: show the
      // paywall once per clip per session, not every time the app comes back.
      if (d?.source === "pending-share" && d.url) {
        if (limitNagged.current.has(d.url)) return;
        limitNagged.current.add(d.url);
      }
      trackSaveBlockedByLimit(d?.source ?? "save");
      showLimitPaywall();
      void fetchFreeUsage();
    };
    window.addEventListener(FREE_USAGE_EVENT, onUsage as EventListener);
    window.addEventListener(FREE_SAVED_EVENT, onSaved);
    window.addEventListener(FREE_LIMIT_EVENT, onLimit as EventListener);
    return () => {
      window.removeEventListener(FREE_USAGE_EVENT, onUsage as EventListener);
      window.removeEventListener(FREE_SAVED_EVENT, onSaved);
      window.removeEventListener(FREE_LIMIT_EVENT, onLimit as EventListener);
    };
  }, []);

  // PLA-58: a malformed feed row (null row, non-text link or title, a link that is
  // not a real http(s) address) must never blank the Feed or put a dead card in it.
  // Drop what can't be a play and coerce the text fields.
  const sanitizeFeedRows = (rows: unknown): FeedPlayRow[] => {
    if (!Array.isArray(rows)) return [];
    const out: FeedPlayRow[] = [];
    for (const raw of rows) {
      if (!raw || typeof raw !== "object") continue;
      const r = raw as Record<string, unknown>;
      const url = typeof r.source_url === "string" ? r.source_url.trim() : "";
      if (!/^https?:\/\/(?:[a-z0-9-]+\.)*(?:x\.com|twitter\.com|instagram\.com|tiktok\.com|facebook\.com|fb\.watch|fb\.com)(?:[\/:?#]|$)/i.test(url)) continue;
      const str = (v: unknown) => (typeof v === "string" ? v : null);
      const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
      out.push({
        ...(r as unknown as FeedPlayRow),
        id: typeof r.id === "string" || typeof r.id === "number" ? String(r.id) : url,
        source_url: url,
        title: typeof r.title === "number" ? String(r.title) : str(r.title),
        source_platform: str(r.source_platform),
        thumbnail_url: str(r.thumbnail_url),
        embed_url: str(r.embed_url),
        category_name: str(r.category_name),
        created_at: typeof r.created_at === "string" ? r.created_at : "",
        account_handle: str(r.account_handle),
        saves: num(r.saves),
        likes: num(r.likes),
      });
    }
    return out;
  };

  // ── Shared feed: clips every coach has saved (feed_plays RPC) ──────────────
  const mapFeedRows = (rows: FeedPlayRow[]): UserPlayItem[] => {
    const idByName = new Map(CATEGORIES.map(c => [c.name.toLowerCase(), c.id]));
    return rows.filter(r => r.source_url).map(r => ({
      id: `global-${r.id}`,
      // Auto-pulled X clips with no matching category show as General (no category), not Pass Plays.
      categoryId: (r.category_name && idByName.get(r.category_name.toLowerCase())) || (r.source_kind === "x_auto" ? "" : "1"),
      title: cleanClipTitle(r.title) && r.title !== "New shared clip" ? cleanClipTitle(r.title) : (r.category_name ? `${r.category_name} clip` : "Shared clip"),
      platform: (["twitter","instagram","tiktok","facebook"].includes(r.source_platform ?? "")
        ? r.source_platform : detectPlatform(r.source_url)) as SocialPlatform,
      sourceUrl: r.source_url,
      savedAt: null,
      liked: false,
      views: 0,
      addedAt: new Date(r.created_at),
      gradient: ["#1a2440", "#0d0d0f"],
      ...(r.thumbnail_url ? { thumbnailUrl: r.thumbnail_url } : {}),
      feedMeta: {
        kind: r.source_kind === "x_auto" ? "auto" : "share",
        account: r.account_handle ?? null,
        saves: r.saves ?? 0,
        likes: r.likes ?? 0,
      } satisfies FeedMetaInfo,
    } as UserPlayItem));
  };
  const [globalFeed, setGlobalFeed] = useState<UserPlayItem[]>(() => {
    const cached = sanitizeFeedRows(readCachedFeedPool());
    return cached.length ? mapFeedRows(cached) : [];
  });
  // PLA-58 / PLA-59: hydrate immediately from local cache when available so return opens
  // start playing at t=0ms; on a first-ever cold open, still wait for feed_pool.
  const [feedSettled, setFeedSettled] = useState(() => readCachedFeedPool().length > 0);
  const loadFeed = async () => {
    let rows: FeedPlayRow[] = [];
    try { rows = sanitizeFeedRows(await fetchGlobalFeed(1000)); }
    catch { rows = []; }
    setFeedSettled(true);
    if (rows.length) setGlobalFeed(mapFeedRows(rows));
    window.dispatchEvent(new Event("pb-feed-loaded"));
  };
  useEffect(() => {
    // PLA-52: load the public football play feed immediately (even when logged out) so
    // the Feed is warm and ready the instant the coach swipes up into it.
    void loadFeed();
    const onRefresh = () => { void loadFeed(); };
    window.addEventListener("pb-feed-refresh", onRefresh);
    return () => window.removeEventListener("pb-feed-refresh", onRefresh);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authed, skipAuth]);
  const addPlay = (p: UserPlayItem) => {
    USER_PLAYS = [p, ...USER_PLAYS.filter(x => x.id !== p.id && x.sourceUrl !== p.sourceUrl)];
    setUserPlays(USER_PLAYS);
  };
  // PLA-60: plays removed from My Playbook. The server delete goes out right away (next tick), so a
  // reload can't bring the play back; the entry stays listed while its Undo toast is up so a
  // library refresh in that window doesn't re-add it. Undo re-saves the clip without counting a save.
  const pendingRemovals = useRef(new Map<string, { play: UserPlayItem; timer: number; committed: boolean }>());
  const removedIndex = useRef(new Map<string, number>());
  const commitRemoval = (id: string) => {
    const item = pendingRemovals.current.get(id);
    if (!item) return;
    window.clearTimeout(item.timer);
    item.committed = true;
    void deletePlayFromAccount(item.play.sourceUrl);
    item.timer = window.setTimeout(() => { pendingRemovals.current.delete(id); }, 8000);
  };
  const commitAllRemovals = () => { for (const id of [...pendingRemovals.current.keys()]) commitRemoval(id); };
  useEffect(() => {
    window.addEventListener("pagehide", commitAllRemovals);
    return () => window.removeEventListener("pagehide", commitAllRemovals);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const isPendingRemoval = (p: { id: string; sourceUrl: string }) =>
    [...pendingRemovals.current.values()].some(x => x.play.id === p.id || x.play.sourceUrl === p.sourceUrl);
  const removePlay = (id: string) => {
    const removed = USER_PLAYS.find(p => p.id === id);
    if (!removed) return undefined;
    removedIndex.current.set(id, USER_PLAYS.findIndex(p => p.id === id));
    unlikeKey(removed); // PLA-62: removing a play from the playbook also unlikes it
    USER_PLAYS = USER_PLAYS.filter(p => p.id !== id);
    setUserPlays(USER_PLAYS);
    const prev = pendingRemovals.current.get(id);
    if (prev) window.clearTimeout(prev.timer);
    const timer = window.setTimeout(() => commitRemoval(id), 0);
    pendingRemovals.current.set(id, { play: removed, timer, committed: false });
    return removed;
  };
  const movePlay = (id: string, categoryId: string, categoryName: string) => {
    USER_PLAYS = USER_PLAYS.map(p => p.id === id ? { ...p, categoryId, savedAt: categoryName } : p);
    setUserPlays(USER_PLAYS);
    const moved = USER_PLAYS.find(p => p.id === id);
    if (moved) void updatePlayCategoryInAccount(moved.sourceUrl, categoryName);
  };
  // Restore a just-deleted clip without consuming a free save (undo, not a new save).
  const restorePlay = (p: UserPlayItem) => {
    // Put it back where it was in the library, so Undo returns it to the same spot in its category.
    const at = removedIndex.current.get(p.id);
    if (at === undefined) addPlay(p);
    else {
      removedIndex.current.delete(p.id);
      const rest = USER_PLAYS.filter(x => x.id !== p.id && x.sourceUrl !== p.sourceUrl);
      rest.splice(Math.min(at, rest.length), 0, p);
      USER_PLAYS = rest;
      setUserPlays(USER_PLAYS);
    }
    markLiked(p.sourceUrl); // PLA-62: Undo puts the like back too
    const pend = pendingRemovals.current.get(p.id);
    if (pend && !pend.committed) {
      window.clearTimeout(pend.timer);
      pendingRemovals.current.delete(p.id);
      return;
    }
    if (pend) pendingRemovals.current.delete(p.id);
    // The delete already reached the server: save it again. The clip was already counted,
    // so consume_free_save lets it through without using another free save.
    void ingestPlayToAccount(p.sourceUrl, null, p.title, p.savedAt);
  };
  // Merged, stable list = imports (newest first) + seeded FEED.
  const allPlaysList = useMemo(() => [...userPlays, ...FEED], [userPlays]);
  const feedList = useMemo(() => {
    const seen = new Set<string>();
    // Only real, playable starter clips — placeholder sample URLs never play.
    const starter = feedSettled ? FEED.filter(p => !/CoachSample|\/p\/(ghi789|jkl012)/.test(p.sourceUrl)) : [];
    return [...userPlays, ...globalFeed, ...starter].filter(p => {
      if (seen.has(p.sourceUrl)) return false;
      seen.add(p.sourceUrl);
      return true;
    });
  }, [userPlays, globalFeed, feedSettled]);

  useEffect(() => {
    if (!authed) return;
    const urls = feedList.map(p => p.sourceUrl).filter(Boolean);
    let cancelled = false;
    void fetchLikeCounts(urls).then(map => { if (!cancelled && map.size) setLikeCounts(prev => {
      const next = new Map(prev);
      for (const [k, v] of map) next.set(k, v);
      return next;
    }); });
    return () => { cancelled = true; };
  }, [authed, feedList]);

  // ── Clips from Share Extension via native bridge contract ─────────────────
  // Native → web: pb-add-categorized + window.__pbPendingCategorized
  // Bare URLs (no categoryId) → inbox → full-screen SharedClipIntakeOverlay.
  const ingestedShares = useRef<Set<string>>(new Set());
  const [intakeQueue, setIntakeQueue] = useState<UserPlayItem[]>([]);

  useEffect(() => {
    const ingest = async (items: unknown) => {
      if (!Array.isArray(items)) return;
      // Not signed in yet: leave shares in the App Group; re-pulled after login.
      const { data: sess } = await supabase.auth.getSession();
      if (!sess.session) return;
      const done: string[] = [];
      const fresh: UserPlayItem[] = [];
      for (const raw of items as PendingShareItem[]) {
        if (!raw || typeof raw.url !== "string" || ingestedShares.current.has(raw.url)) continue;
        ingestedShares.current.add(raw.url);
        // Share extension tag (PLA-29) → that folder (created if new).
        const tagCat = !raw.categoryId && typeof raw.tag === "string" && raw.tag.trim() ? createCategory(raw.tag, null) : null;
        const it: PendingShareItem = tagCat ? { ...raw, categoryId: tagCat.id, categoryName: tagCat.name } : raw;
        const categorized = typeof it.categoryId === "string" && it.categoryId && it.categoryId !== "inbox";
        // Save to the coach's account right away (shows in shared feed);
        // categorization below updates the same row.
        const res = await ingestPlayToAccount(it.url, null,
          categorized ? null : "New shared clip", categorized ? it.categoryName ?? null : null,
          { source: "pending-share" });
        if (!res.ok) {
          // Over the free limit: leave it queued in the App Group so it lands
          // after they upgrade; the limit paywall was already requested.
          ingestedShares.current.delete(it.url);
          if (res.limitReached) break;
          continue;
        }
        markLiked(it.url); // PLA-62
        if (categorized) {
          addPlay(makeCategorizedPlay(it.url, it.categoryId!, it.categoryName));
          trackClipSaved("share_extension", findCatByName(it.categoryName ?? "") ?? it.categoryName);
        } else {
          const play = makeUncategorizedPlay(it.url);
          addPlay(play);
          fresh.push(play);
        }
        done.push(it.url);
        window.dispatchEvent(new CustomEvent("pb-play-ingested", {
          detail: { url: it.url, categoryName: categorized ? it.categoryName ?? null : null } }));
      }
      if (fresh.length) setIntakeQueue(q => [...q, ...fresh]);
      if (done.length) { NativeBridge.categorizedIngested(done); void loadFeed(); }
    };
    void ingest(window.__pbPendingCategorized);
    const onCategorized = (e: Event) =>
      void ingest((e as CustomEvent<{ items?: PendingShareItem[] }>).detail?.items);
    const pullPending = () => NativeBridge.requestPendingShares();
    window.addEventListener("pb-add-categorized", onCategorized as EventListener);
    // Share while backgrounded: re-pull when the WebView becomes visible again.
    document.addEventListener("visibilitychange", pullPending);
    window.addEventListener("pageshow", pullPending);
    window.addEventListener("focus", pullPending);
    pullPending();
    const t = window.setTimeout(pullPending, 800);
    return () => {
      window.removeEventListener("pb-add-categorized", onCategorized as EventListener);
      document.removeEventListener("visibilitychange", pullPending);
      window.removeEventListener("pageshow", pullPending);
      window.removeEventListener("focus", pullPending);
      window.clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // After sign-in, ask native for shares that arrived while logged out.
  useEffect(() => {
    if (authed && !skipAuth) NativeBridge.requestPendingShares();
  }, [authed, skipAuth]);

  // Also surface any inbox plays already in local storage (survived a prior share).
  useEffect(() => {
    if (!authed) return;
    const pending = userPlays.filter(isInboxPlay);
    if (pending.length && intakeQueue.length === 0) {
      setIntakeQueue(pending);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authed]);

  // Dev/QA only: ?shareTest=1 simulates a shared X clip → full-screen intake.
  // This must not run in production — it would let anyone inject a URL into a
  // signed-in coach's library via a query string.
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    if (!authed) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("shareTest") !== "1") return;
    const url = params.get("url")
      || "https://x.com/CoachDanCasey/status/1980441997854011558";
    if (ingestedShares.current.has(url)) return;
    ingestedShares.current.add(url);
    const play = makeUncategorizedPlay(url);
    addPlay(play);
    setIntakeQueue(q => [play, ...q]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authed]);

  // Shares that arrive mid-onboarding wait until the coach reaches the app.
  const activeIntake = authed ? intakeQueue[0] : null;

  // ── Streak state (persisted to localStorage) ──────────────────────────────
  const [streak, setStreak] = useState<StreakState>(loadStreak);
  const [pendingMilestone, setPendingMilestone] = useState<number | null>(null);

  useEffect(() => {
    try { localStorage.setItem(STREAK_KEY, JSON.stringify(streak)); } catch {}
  }, [streak]);

  // ── Affinity / personalization state ──────────────────────────────────────
  const [affinity, setAffinity] = useState<AffinityState>(loadAffinity);
  useEffect(() => {
    try { localStorage.setItem(AFFINITY_KEY, JSON.stringify(affinity)); } catch {}
  }, [affinity]);

  const trackSignal = (playId: string, kind: SignalKind) => {
    setAffinity(prev => {
      const cur = prev.plays[playId] || emptySignals();
      const now = Date.now();
      const updated: PlaySignals = {
        opens:   cur.opens   + (kind === "open"   ? 1 : 0),
        replays: cur.replays + (kind === "replay" ? 1 : 0),
        likes:   cur.likes   + (kind === "like"   ? 1 : 0),
        shares:  cur.shares  + (kind === "share"  ? 1 : 0),
        lastAt:  now,
      };
      return { ...prev, plays: { ...prev.plays, [playId]: updated } };
    });
  };

  // Reranker: 80% exploit (by affinity), 10% freshness, 10% explore
  const rerankFeed = <T extends { id: string; categoryId: string }>(plays: T[]): T[] => {
    if (plays.length === 0) return plays;
    // Cold-start: no signals yet → return original order
    const signalMap = affinity?.plays && typeof affinity.plays === "object" ? affinity.plays : {};
    const hasAnyData = Object.keys(signalMap).length > 0;
    if (!hasAnyData) return plays;

    // Score each play: affinity of the play itself + affinity of its category (weight 0.3)
    const scored = plays.map(p => {
      const playScore = affinityForPlay(signalMap[p.id]);
      const catScore = affinityForCategory(p.categoryId, affinity) * 0.3;
      return { play: p, score: playScore + catScore };
    });

    // Split into exploit (80%), explore (10%), fresh (10%)
    const total = scored.length;
    const exploitN = Math.floor(total * 0.8);
    const freshN = Math.max(1, Math.floor(total * 0.1));
    const exploreN = total - exploitN - freshN;

    // Exploit: top by score
    const byScore = [...scored].sort((a, b) => b.score - a.score);
    const exploit = byScore.slice(0, exploitN).map(x => x.play);
    const exploitIds = new Set(exploit.map(p => p.id));

    // Fresh: most recent by original order (assuming order is recency)
    const fresh = plays.filter(p => !exploitIds.has(p.id)).slice(0, freshN);
    const freshIds = new Set(fresh.map(p => p.id));

    // Explore: random from what's left
    const remaining = plays.filter(p => !exploitIds.has(p.id) && !freshIds.has(p.id));
    const explore = shuffle(remaining).slice(0, exploreN);

    // Interleave: sprinkle fresh and explore among exploit
    const result: T[] = [];
    const step = Math.max(1, Math.floor(exploitN / (freshN + exploreN + 1)));
    const surprises = [...fresh, ...explore];
    let surpriseIdx = 0;
    exploit.forEach((p, i) => {
      result.push(p);
      if ((i + 1) % step === 0 && surpriseIdx < surprises.length) {
        result.push(surprises[surpriseIdx++]);
      }
    });
    // Append leftovers
    while (surpriseIdx < surprises.length) result.push(surprises[surpriseIdx++]);
    return result;
  };

  const topCategories = () => {
    const cats = new Set(FEED.map(p => p.categoryId));
    const scored = [...cats].map(catId => ({
      catId, score: affinityForCategory(catId, affinity),
    }));
    return scored.sort((a, b) => b.score - a.score);
  };

  // Given a category the user is looking at, suggest similar plays from the
  // wider FEED that aren't already in their library.
  // Similarity = plays in categories the user has high affinity for + plays
  // in categories that co-occur with this one (via parent grouping).
  const suggestSimilarPlays = <T extends { id: string; categoryId: string }>(
    inCategoryId: string,
    excludeIds: Set<string>,
    plays: T[],
  ): T[] => {
    if (plays.length === 0) return [];

    const cat = CATEGORIES.find(c => c.id === inCategoryId);
    const parentId = cat?.parentId || inCategoryId;
    const siblingIds = new Set(
      CATEGORIES.filter(c => c.parentId === parentId).map(c => c.id)
    );

    const candidates = plays.filter(p => !excludeIds.has(p.id));

    const scored = candidates.map(p => {
      let score = 0;
      // Sibling boost: plays in the same top-level group get +2
      if (siblingIds.has(p.categoryId)) score += 2;
      // Same category exact match: +3
      if (p.categoryId === inCategoryId) score += 3;
      // User affinity for that category: up to +1.5
      score += affinityForCategory(p.categoryId, affinity) * 0.05;
      return { play: p, score };
    });

    return scored
      .sort((a, b) => b.score - a.score)
      .slice(0, 6)
      .map(x => x.play);
  };

  // Handle day rollover — if user missed a day, reset streak (unless they have freezes).
  // Runs once on mount.
  useEffect(() => {
    const today = todayStr();
    if (!streak.lastActiveDate) return;
    const gap = daysBetween(streak.lastActiveDate, today);
    if (gap <= 0) return; // same day or in future — no action
    if (gap === 1) return; // consecutive — will be handled on next save
    // gap >= 2: streak broke unless they have freezes
    if (streak.freezes >= gap - 1) {
      // Use freezes to cover missed days
      setStreak(s => ({
        ...s,
        freezes: s.freezes - (gap - 1),
        // lastActiveDate stays — they still need to act today to keep counting
      }));
    } else {
      // Reset streak
      setStreak(s => ({ ...s, count: 0 }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const recordSave = (): { milestone: number | null } => {
    const today = todayStr();
    let milestoneHit: number | null = null;

    setStreak(prev => {
      const gap = prev.lastActiveDate ? daysBetween(prev.lastActiveDate, today) : 999;
      let newCount = prev.count;
      let newFreezes = prev.freezes;

      if (prev.lastActiveDate === today) {
        // Already counted today — just bump saves
      } else if (gap === 1) {
        newCount = prev.count + 1;
      } else if (gap >= 2 && prev.freezes >= gap - 1) {
        newCount = prev.count + 1;
        newFreezes = prev.freezes - (gap - 1);
      } else {
        // Streak broke or first ever save
        newCount = 1;
      }

      // Milestone detection — 7, 30, 100, 365
      const milestones = [7, 30, 100, 365];
      const hit = milestones.find(m =>
        newCount === m && !prev.celebratedMilestones.includes(m)
      );
      if (hit) milestoneHit = hit;

      // Award a freeze at every 7-day streak (max 3 stored)
      if (newCount > 0 && newCount % 7 === 0 && newCount !== prev.count) {
        newFreezes = Math.min(3, newFreezes + 1);
      }

      return {
        count: newCount,
        lastActiveDate: today,
        totalSaves: prev.totalSaves + 1,
        freezes: newFreezes,
        celebratedMilestones: hit
          ? [...prev.celebratedMilestones, hit]
          : prev.celebratedMilestones,
      };
    });

    if (milestoneHit) setPendingMilestone(milestoneHit);
    return { milestone: milestoneHit };
  };

  const acknowledgeMilestone = (_m: number) => setPendingMilestone(null);

  function navigate(s: Screen) { setScreen(s); }

  // Undo after the last play in a list was removed reopens the viewer on that play.
  useEffect(() => {
    const onUndo = (e: Event) => {
      const d = (e as CustomEvent<{ id: string }>).detail;
      const back = viewerReturn;
      if (!d || !back || back.playId !== d.id) return;
      viewerReturn = null;
      window.setTimeout(() => setScreen({ id: "clip", playId: d.id, from: back.from }), 40);
    };
    window.addEventListener("pb-viewer-undo", onUndo);
    return () => window.removeEventListener("pb-viewer-undo", onUndo);
  }, []);

  // One sheet at a time (HIG): the paywall replaces the picker.
  useEffect(() => { if (showUpgrade || showLimit) setPickerReq(null); }, [showUpgrade, showLimit]);
  useEffect(() => {
    const openIntake = () => setIntakeQueue(USER_PLAYS.filter(isInboxPlay));
    const openImport = () => setDeepImportUrl("");
    const onRemove = (e: Event) => { const id = (e as CustomEvent<{ id?: string }>).detail?.id; if (id) removePlay(id); };
    window.addEventListener("pb-open-intake", openIntake);
    window.addEventListener("pb-open-import", openImport);
    window.addEventListener("pb-remove-play", onRemove as EventListener);
    return () => {
      window.removeEventListener("pb-open-intake", openIntake);
      window.removeEventListener("pb-open-import", openImport);
      window.removeEventListener("pb-remove-play", onRemove as EventListener);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const fileIntake = async (p: UserPlayItem, cat: Cat): Promise<PickResult> => {
    if (!tryConsumeSave()) { setIntakeQueue([]); return { ok: false }; }
    const remote = await ingestPlayToAccount(p.sourceUrl, null, `${cat.name} clip`, cat.name);
    if (remote.limitReached) { setIntakeQueue([]); return { ok: false }; }
    if (!remote.ok && remote.error !== "Not signed in") return { ok: false, error: saveErrorMessage(remote.error) };
    USER_PLAYS = USER_PLAYS.map(x => x.id === p.id
      ? { ...x, categoryId: cat.id, savedAt: cat.name, title: `${cat.name} clip` } : x);
    setUserPlays(USER_PLAYS);
    recordSave();
    trackClipSaved("share_extension", cat);
    void loadFeed();
    return { ok: true, undo: () => {
      USER_PLAYS = USER_PLAYS.map(x => x.id === p.id
        ? { ...x, categoryId: "inbox", savedAt: null, title: "New shared clip" } : x);
      setUserPlays(USER_PLAYS);
      void updatePlayCategoryInAccount(p.sourceUrl, "");
      const back = USER_PLAYS.find(x => x.id === p.id);
      if (back) setIntakeQueue(q => [back, ...q.filter(x => x.id !== p.id)]);
    } };
  };
  const screenCatId = "catId" in screen ? screen.catId : undefined;
  const screenKey = screen.id + (screenCatId ? ":" + screenCatId : "") + (screen.id === "clip" ? ":" + screen.playId : "");
  const screenDepth = screen.id === "feed" || screen.id === "playbook" || screen.id === "profile" ? 0
    : screen.id === "category" || screen.id === "grid"
      ? (CATEGORIES.find(c => c.id === screenCatId)?.parentId ? 2 : 1)
      : screen.id === "clip" ? 3 : 1;

  useEffect(() => {
    const openSearch = () => navigate({ id: "search" });
    window.addEventListener("pb-open-search", openSearch);
    return () => window.removeEventListener("pb-open-search", openSearch);
  }, []);

  const [pendingJoinToken, setPendingJoinToken] = useState<string | null>(null);
  const [playbookInitialSpace, setPlaybookInitialSpace] = useState<"personal" | "staff" | undefined>(undefined);
  const appliedDeepLink = useRef<string | null>(null);

  // Detect ?join=<token> even before sign-in so an invite link prompts sign-in and then joins.
  // The token is kept in localStorage because sign-in can leave the page (Apple/Google redirect
  // back to the bare origin, email confirmation links) and the ?join= is stripped from the URL.
  useEffect(() => {
    if (!authReady) return;
    const parsed = parsePlaySaveLink(window.location.href) ?? (window.location.hash ? parsePlaySaveLink(window.location.hash) : null);
    let stored: string | null = null;
    try {
      const raw = localStorage.getItem("playbook.pendingJoin.v1");
      if (raw) {
        const j = JSON.parse(raw) as { token?: string; at?: number };
        if (j?.token && Date.now() - (j.at ?? 0) < 24 * 3600 * 1000) stored = j.token;
        else localStorage.removeItem("playbook.pendingJoin.v1");
      }
    } catch { /* ignore */ }
    if (parsed?.kind === "join" && parsed.token) {
      const tok = parsed.token;
      try { localStorage.setItem("playbook.pendingJoin.v1", JSON.stringify({ token: tok, at: Date.now() })); } catch { /* ignore */ }
      if (!authed) {
        requireAuth("save", () => setPendingJoinToken(tok));
      } else {
        setPendingJoinToken(tok);
      }
      try {
        const u = new URL(window.location.href);
        if (u.searchParams.has("join")) {
          u.searchParams.delete("join");
          window.history.replaceState({}, "", u.pathname + u.search + u.hash);
        }
      } catch { /* ignore */ }
    } else if (stored && authed) {
      // Came back from sign-in without the invite in the URL: finish the join.
      setPendingJoinToken(stored);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authReady, authed]);
  useEffect(() => {
    if (!authReady || !authed) return;

    const apply = (link: DeepLink | null, token: string) => {
      if (!link) return;
      if (appliedDeepLink.current === token) return;
      appliedDeepLink.current = token;
      if (link.kind === "feed") navigate({ id: "feed" });
      else if (link.kind === "playbook") navigate({ id: "playbook" });
      else if (link.kind === "liked") navigate({ id: "liked" });
      else if (link.kind === "profile") navigate({ id: "profile" });
      else if (link.kind === "search") navigate({ id: "search", query: link.query });
      else if (link.kind === "category") navigate({ id: "category", catId: link.catId });
      else if (link.kind === "join") { setPendingJoinToken(link.token); }
      else if (link.kind === "import") { setDeepPrefill(""); setDeepImportUrl(link.url); }
      else if (link.kind === "paste") { setDeepPrefill(link.url); setDeepImportUrl(""); }
      else if (link.kind === "clip") {
        const pool = likablePool(USER_PLAYS, feedList);
        const hit = pool.find(p => p.id === link.playId || p.id === `remote-${link.playId}` || p.id === `user-${link.playId}` || p.sourceUrl === link.playId);
        if (hit) navigate({ id: "clip", playId: hit.id, from: { id: "playbook" } });
        else {
          // Clip may still be loading from the server — allow one retry.
          appliedDeepLink.current = null;
          navigate({ id: "playbook" });
        }
      }
    };

    const readFromLocation = () => {
      const pending = (window as unknown as { __pbPendingDeepLink?: string }).__pbPendingDeepLink;
      if (pending) {
        delete (window as unknown as { __pbPendingDeepLink?: string }).__pbPendingDeepLink;
        apply(parsePlaySaveLink(pending), pending);
        return;
      }
      const hash = window.location.hash;
      const href = window.location.href;
      const parsed = parsePlaySaveLink(href) ?? (hash ? parsePlaySaveLink(hash) : null);
      if (parsed) apply(parsed, hash || href);
    };

    readFromLocation();
    const onDeep = (e: Event) => {
      const href = (e as CustomEvent<{ href?: string }>).detail?.href;
      if (href) apply(parsePlaySaveLink(href), href);
    };
    window.addEventListener("pb-deep-link", onDeep as EventListener);
    window.addEventListener("hashchange", readFromLocation);
    return () => {
      window.removeEventListener("pb-deep-link", onDeep as EventListener);
      window.removeEventListener("hashchange", readFromLocation);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authReady, authed]);

  // PLA-67: highlight push opens -> show the feed; FeedScreen then lands on the exact clip.
  useEffect(() => {
    installHighlightDeepLinks();
    const go = () => { if (peekHighlightTarget()) setScreen({ id: "feed" }); };
    go();
    window.addEventListener(HIGHLIGHT_OPEN_EVENT, go);
    const onSave = () => noteSaveAfterHighlight();
    window.addEventListener("pb-free-saved", onSave);
    return () => { window.removeEventListener(HIGHLIGHT_OPEN_EVENT, go); window.removeEventListener("pb-free-saved", onSave); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const tabId = ["feed","playbook","profile"].includes(screen.id) ? screen.id : screen.id === "search" ? "playbook" : null;
  // Sign-in / welcome / session-restore screens are always light (chalk), so
  // they need dark status-bar text even though `screen` defaults to the feed.
  // Quick start (incl. the chalk paywall) is light, so it needs dark status-bar text even when the
  // coach already signed in and screen still defaults to the feed.
  const lightStatusBar =
    authGate || showLimit || showUpgrade
      ? false
      : authReady && (isDark || screen.id === "feed" || screen.id === "clip");
  const offline = useNativeFeel({ lightStatusBar, isDark });

  return (
    <LikesCtx.Provider value={{ likedIds, toggleLike, likeCount, markLiked, pressHeart }}>
    <ThemeCtx.Provider value={{ isDark, toggleTheme }}>
    <StreakCtx.Provider value={{ streak, recordSave, acknowledgeMilestone }}>
    <AffinityCtx.Provider value={{
      affinity, track: trackSignal, rerankFeed, topCategories, suggestSimilarPlays
    }}>
    <PlaysCtx.Provider value={{ plays: allPlaysList, addPlay, removePlay, movePlay, restorePlay, feed: feedList }}>
    <StaffProvider authed={authed}>
    <SaveGateCtx.Provider value={{ tryConsumeSave, isPro: effectivePro, savedCount, openUpgrade: () => setShowUpgrade(true), showLimitPaywall, authed, requireAuth }}>
    <PickerCtx.Provider value={{ openPicker: (r: PickerRequest) => setPickerReq(r) }}>
    <ToastProvider>
    <IPhoneSimulator lightStatusBar={lightStatusBar}>
      <PhoneFrame>
        {/* Status-bar backdrop: content scrolling up never shows through the
            clock / battery (native nav bars blur what's under them). Not on the
            full-bleed black feed / clip player. */}
        {authed && screen.id !== "feed" && screen.id !== "clip" && (
          <div aria-hidden="true" data-testid="status-scrim"
            style={{ position:"absolute", top:0, left:0, right:0, height:"env(safe-area-inset-top, 0px)",
              zIndex:80, pointerEvents:"none",
              background: isDark ? "rgba(13,13,15,0.82)" : "rgba(243,248,241,0.86)",
              backdropFilter:"saturate(180%) blur(14px)", WebkitBackdropFilter:"saturate(180%) blur(14px)" }} />
        )}
        {offline && (
          <div role="status" data-testid="offline-pill"
            style={{ position:"absolute", top:"calc(env(safe-area-inset-top, 0px) + 8px)", left:"50%",
              transform:"translate3d(-50%,0,0)", zIndex:90, display:"flex", alignItems:"center", gap:8,
              padding:"8px 14px", borderRadius:999, background: STEEP.ink, color: STEEP.white,
              fontSize:13, fontWeight:600, fontFamily: STEEP.sans, boxShadow:"0 6px 20px rgba(0,0,0,0.18)",
              animation:"pbOfflineIn .28s cubic-bezier(.32,.72,0,1)", pointerEvents:"none" }}>
            <span style={{ width:7, height:7, borderRadius:4, background: STEEP.orange }} />
            No internet connection
          </div>
        )}
        <div style={{
          flex:1, overflow:"hidden", display:"flex", flexDirection:"column",
          fontFamily: STEEP.sans, WebkitFontSmoothing:"antialiased",
          color: isDark ? "#fff" : STEEP.ink,
        }}>
          {authLink
            ? <AuthLanding link={authLink} onDone={() => setAuthLink(null)} />
            : !authReady
            ? <SessionRestoreScreen />
            : showQuickStart
            ? <QuickStartOnboarding
                authed={authed}
                onActivate={() => {}}
                onFinish={(dest) => {
                  setShowQuickStart(false);
                  setScreen(dest);
                  try {
                    const u = new URL(window.location.href);
                    if (u.searchParams.has("onboarding")) {
                      u.searchParams.delete("onboarding");
                      window.history.replaceState({}, "", u.pathname + u.search + u.hash);
                    }
                  } catch { /* ignore */ }
                }}
              />
            : <div style={{ flex:1, overflow:"hidden", position:"relative" }}>
                  <ScreenStack screenKey={screenKey} depth={screenDepth}>
                  {screen.id === "feed"
                    ? <FeedScreen />
                    : screen.id === "playbook"
                    ? <PlaybookScreen navigate={navigate} initialSpace={playbookInitialSpace} onSpaceConsumed={() => setPlaybookInitialSpace(undefined)} />
                    : screen.id === "category"
                    ? <CategoryScreen catId={(screen as any).catId} highlightId={(screen as any).highlightId} staff={!!(screen as any).staff} navigate={navigate} from={{ id:"category", catId:(screen as any).catId }} />
                    : screen.id === "grid"
                    ? <CategoryScreen catId={screenCatId ?? ""} navigate={navigate} />
                    : screen.id === "clip"
                    ? <ClipPlayerScreen playId={(screen as any).playId} from={(screen as any).from} navigate={navigate} />
                    : screen.id === "liked"
                    ? <LikedScreen navigate={navigate} />
                    : screen.id === "profile"
                    ? <ProfileScreen
                        onHowItWorks={() => navigate({ id: "share-ext" })}
                        onSignOut={() => {
                          void signOutAccount();
                          USER_PLAYS = []; setUserPlays([]);
                          setLikedIds(new Set());
                          clearQs(); setScreen({ id:"feed" });
                          setAuthed(false);
                        }}
                        onDeleteAccount={async () => {
                          const result = await deleteAccount();
                          if (!result.ok) {
                            throw new Error(result.error ?? "Could not delete account. Try again.");
                          }
                          USER_PLAYS = []; setUserPlays([]);
                          setLikedIds(new Set());
                          clearQs(); setScreen({ id:"feed" });
                          setAuthed(false);
                        }}
                      />
                    : screen.id === "share-ext"
                    ? <HowItWorksScreen navigate={navigate} />
                    : screen.id === "search"
                    ? <SearchScreen navigate={navigate} initialQuery={(screen as any).query ?? ""} />
                    : null
                  }
                  </ScreenStack>
                  <PasswordResetSheet />
                  {tabId && !activeIntake && (
                    <TabBar active={tabId} onTab={id => {
                      // Feed tab while already on Feed: back to the top with a fresh batch (TikTok / Reels).
                      if (id === "feed" && tabId === "feed" && screen.id === "feed") { window.dispatchEvent(new Event("pb-feed-reselect")); return; }
                      if (id !== tabId) haptic("selection"); navigate({ id } as Screen); }} />
                  )}
                  <FirstRunTour
                    active={screen.id === "feed" && !authGate && !postAuthBusy && !activeIntake && !pickerReq && !showUpgrade && !showLimit && !pendingMilestone && deepImportUrl == null}
                    onShareSetup={() => { if (NativeBridge.available && shellCan("shareSetup")) NativeBridge.post({ type: "shareSetup", action: "open" }); else navigate({ id: "share-ext" }); }}
                    onFinished={(outcome) => { if (outcome === "completed" && !schoolOnboardingDone()) setPostTourSchoolArmed(true); }} />
                  <PostTourSchoolGate
                    armedAfterTour={postTourSchoolArmed}
                    canShow={screen.id === "feed" && !showQuickStart && !authGate && !postAuthBusy && !activeIntake && !pickerReq && !showUpgrade && !showLimit && !pendingMilestone && deepImportUrl == null}
                    authed={authed}
                    onDone={() => setPostTourSchoolArmed(false)} />
                  <SaveNudge
                    active={screen.id === "feed" && !authGate && !postAuthBusy && !activeIntake && !pickerReq && !showUpgrade && !showLimit && !pendingMilestone && deepImportUrl == null} />
                  {deepImportUrl != null && (
                    <ImportLinkSheet
                      initialUrl={deepImportUrl}
                      prefillUrl={deepPrefill}
                      onClose={() => { setDeepImportUrl(null); setDeepPrefill(""); }}
                      onImported={addPlay}
                    />
                  )}
                </div>
          }
        </div>
        <WelcomeAboard onContinue={() => { if (authed) setScreen({ id: "feed" }); }} />
      {/* PLA-38: day-1 "Enjoying PlaySave?" after a save or share. */}
      <ReviewPrompt authed={authed} />
      {/* PLA-66: push pre-permission screen (A/B), never over tour, paywall, sign-in or school step. */}
      <PushPrePrompt authed={authed} />
      </PhoneFrame>
      {activeIntake && !showUpgrade && !(showLimit && !effectivePro) && (
        <FilePlaySheet
          req={{
            mode: "intake",
            plays: intakeQueue,
            onPick: fileIntake,
            onAdvance: (p) => setIntakeQueue(q => q.filter(x => x.id !== p.id)),
            onClosed: () => setIntakeQueue([]),
          }}
          onClose={() => {}}
        />
      )}
      {pickerReq && !showUpgrade && !(showLimit && !effectivePro) && (
        <FilePlaySheet req={pickerReq} onClose={() => setPickerReq(null)} />
      )}
    </IPhoneSimulator>
    {/* Streak milestone celebration modal (shown when 7/30/100/365 hit) */}
    {pendingMilestone && (
      <MilestoneModal
        count={pendingMilestone}
        onClose={() => acknowledgeMilestone(pendingMilestone)}
      />
    )}

    {firstSaveConfirm && (
      <FirstSaveConfirmation
        folder={firstSaveConfirm.folder}
        onContinue={() => {
          const v = firstSaveConfirm.variant;
          trackSignupGate("first_save_confirmation_continue");
          setFirstSaveConfirm(null);
          if (v === "B" && !authed) {
            trackSignupGate("signup_gate_after_save_shown");
            track("signin_sheet_opened", { source: "save" });
            setAuthGate({ trigger: "save", hero: captureFeedHero(), playSaved: true });
          }
        }}
        onShowInPlaybook={() => {
          const v = firstSaveConfirm.variant;
          trackSignupGate("first_save_confirmation_show_playbook");
          setFirstSaveConfirm(null);
          navigate({ id: "playbook" });
          if (v === "B" && !authed) {
            trackSignupGate("signup_gate_after_save_shown", { via: "show_in_playbook" });
            track("signin_sheet_opened", { source: "save" });
            setAuthGate({ trigger: "save", hero: null, playSaved: true });
          }
        }}
      />
    )}
    {authGate && (
      <SignUpGateSheet
        trigger={authGate.trigger}
        playSaved={!!authGate.playSaved || (getSignupGateVariant() !== "A" && guestSaveCount() > 0)}
        hero={authGate.hero}
        termsUrl={LEGAL_URLS.terms}
        privacyUrl={LEGAL_URLS.privacy}
        onClose={() => setAuthGate(null)}
        onAuthed={() => {
          const cb = authGate.onAuthed;
          setAuthed(true);
          setAuthGate(null);
          if (cb) {
            setPostAuthBusy(true);
            Promise.resolve().then(() => cb()).finally(() => setPostAuthBusy(false));
          }
        }}
      />
    )}
    {pendingJoinToken && authed && (
      <JoinStaffSheet
        initialToken={pendingJoinToken}
        isDark={isDark}
        onClose={() => { try { localStorage.removeItem("playbook.pendingJoin.v1"); } catch { /* ignore */ } setPendingJoinToken(null); }}
        onJoined={() => {
          try { localStorage.removeItem("playbook.pendingJoin.v1"); } catch { /* ignore */ }
          setPendingJoinToken(null);
          setPlaybookInitialSpace("staff");
          navigate({ id: "playbook" });
        }}
      />
    )}
    {showUpgrade && !showLimit && <UpgradeSheet onClose={() => setShowUpgrade(false)} />}
    {showLimit && !effectivePro && <LimitPaywall onClose={() => setShowLimit(false)} />}
    {unlikeAsk && <UnlikeSavedSheet play={unlikeAsk} onClose={() => setUnlikeAsk(null)} />}
    </ToastProvider>
    </PickerCtx.Provider>
    </SaveGateCtx.Provider>
    </StaffProvider>
    </PlaysCtx.Provider>
    </AffinityCtx.Provider>
    </StreakCtx.Provider>
    </ThemeCtx.Provider>
    </LikesCtx.Provider>
  );
}
