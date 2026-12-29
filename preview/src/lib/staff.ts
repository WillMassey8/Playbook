import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import { supabase } from "./supabase";
import { canonicalizeSourceUrl } from "./urls";
import { coachLabel, getCoachName } from "./coachName";
import { awaitEntitlementSync, announceFreeLimit, FREE_SAVED_EVENT } from "./freeLimit";
import {
  clearPendingSchoolStaff,
  getPendingSchoolStaff,
  PENDING_SCHOOL_SAVED_EVENT,
  SCHOOL_STAFF_READY_EVENT,
  type SchoolSearchResult,
} from "./schools";

export type Staff = {
  id: string;
  name: string;
  owner_id: string;
  invite_token: string;
  created_at: string;
  /** Optional team branding: logo image (path or URL), colors, and a school line under the name. */
  logo_url?: string | null;
  primary_color?: string | null;
  secondary_color?: string | null;
  subtitle?: string | null;
  school_id?: string | null;
  school_name?: string | null;
  school_city?: string | null;
  school_state?: string | null;
  school_level?: string | null;
  school_mascot?: string | null;
};

export type StaffJoinRequest = {
  id: string;
  staff_id: string;
  user_id: string;
  coach_name: string;
  status: "pending" | "approved" | "declined";
  created_at: string;
};

export type MyPendingJoinRequest = {
  id: string;
  staff_id: string;
  staff_name?: string;
  status: "pending" | "approved" | "declined";
  created_at: string;
};

export type SchoolStaffOutcome =
  | { ok: true; outcome: "created" | "already_member"; staff: Staff }
  | { ok: true; outcome: "requested"; staffId: string; staffName: string; requestId: string }
  | { ok: false; error: string };

export type StaffMember = {
  staff_id: string;
  user_id: string;
  role: "owner" | "coach";
  coach_name: string;
  joined_at: string;
};

export type StaffPlay = {
  id: string;
  staff_id: string;
  saved_by: string;
  saved_by_name: string;
  source_url: string;
  title: string | null;
  category_id: string | null;
  category_name: string;
  source_platform: string | null;
  embed_url: string | null;
  thumbnail_url: string | null;
  created_at: string;
};

export type StaffInvitePreview = {
  found: boolean;
  id?: string;
  name?: string;
  owner_name?: string;
  member_count?: number;
  already_member?: boolean;
};

export type SaveDestination = "personal" | "staff" | "both";

const ACTIVE_STAFF_KEY = "playbook.activeStaffId.v1";
const LAST_DEST_KEY = "playbook.saveDestination.v1";

export function formatStaffCoachName(raw?: string | null): string {
  const s = (raw ?? "").trim();
  if (!s) return "Coach";
  if (/^coach\b/i.test(s)) return coachLabel(s.replace(/^coach\s+/i, ""));
  return coachLabel(s);
}

export function currentCoachDisplayName(): string {
  return coachLabel(getCoachName());
}

export function buildStaffInviteUrl(token: string): string {
  const origin =
    typeof window !== "undefined" && window.location?.origin && !window.location.origin.startsWith("file:")
      ? window.location.origin
      : "https://playbook-pink.vercel.app";
  return `${origin}/?join=${encodeURIComponent(token)}`;
}

export function extractJoinToken(raw: string): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return "";
  try {
    if (/^(https?|playsave|playbook):/i.test(trimmed)) {
      const u = new URL(trimmed);
      const q = u.searchParams.get("join") || u.searchParams.get("token");
      if (q) return q.trim();
      const parts = [u.hostname, ...u.pathname.split("/")].filter(Boolean);
      const idx = parts.findIndex(p => p.toLowerCase() === "join");
      if (idx >= 0 && parts[idx + 1]) return decodeURIComponent(parts[idx + 1]).trim();
      const hash = u.hash.replace(/^#/, "");
      if (hash) return extractJoinToken(hash);
    }
    const m = trimmed.match(/(?:join[=/])([a-zA-Z0-9_-]{8,128})/i);
    if (m?.[1]) return m[1];
  } catch {
    // fall through
  }
  if (/^[a-zA-Z0-9_-]{8,128}$/.test(trimmed)) return trimmed;
  return "";
}

export function getSavedDestination(): SaveDestination {
  try {
    const v = localStorage.getItem(LAST_DEST_KEY);
    if (v === "personal" || v === "staff" || v === "both") return v;
  } catch { /* ignore */ }
  return "personal";
}

export function setSavedDestination(dest: SaveDestination): void {
  try { localStorage.setItem(LAST_DEST_KEY, dest); } catch { /* ignore */ }
}

export async function previewStaffInvite(token: string): Promise<StaffInvitePreview> {
  const clean = extractJoinToken(token);
  if (!clean) return { found: false };
  const { data, error } = await supabase.rpc("preview_staff_invite", { p_token: clean });
  if (error || !data || typeof data !== "object") return { found: false };
  return data as StaffInvitePreview;
}

export type SaveStaffPlayInput = {
  staffId: string;
  sourceUrl: string;
  title?: string | null;
  categoryId?: string | null;
  categoryName: string;
  sourcePlatform?: string | null;
  embedUrl?: string | null;
  thumbnailUrl?: string | null;
};

export type SaveStaffPlayResult = {
  ok: boolean;
  limitReached?: boolean;
  error?: string;
  play?: StaffPlay;
};

export type StaffMembership = Pick<StaffMember, "staff_id" | "user_id">;

/** True only when the signed-in coach and at least one other coach belong to the same staff. */
export function hasStaffWithOthers(uid: string | null | undefined, staffs: Pick<Staff, "id">[], members: StaffMembership[]): boolean {
  if (!uid) return false;
  return staffs.some(s => {
    const rows = members.filter(m => m.staff_id === s.id);
    return rows.some(m => m.user_id === uid) && rows.some(m => !!m.user_id && m.user_id !== uid);
  });
}

type StaffContextValue = {
  /** Known staff memberships across the coach's staffs; empty while unknown. */
  allStaffMemberships?: StaffMembership[];
  staffs: Staff[];
  activeStaff: Staff | null;
  setActiveStaffId: (id: string) => void;
  members: StaffMember[];
  staffPlays: StaffPlay[];
  pendingJoinRequests: StaffJoinRequest[];
  myPendingRequests: MyPendingJoinRequest[];
  loading: boolean;
  loadedOnce: boolean;
  currentUserId: string | null;
  currentUserCreatedAt: string | null;
  isOwner: boolean;
  refresh: () => Promise<void>;
  createNewStaff: (name: string) => Promise<{ ok: boolean; staff?: Staff; error?: string }>;
  createOrRequestSchoolStaff: (school: SchoolSearchResult) => Promise<SchoolStaffOutcome>;
  respondJoinRequest: (requestId: string, approve: boolean) => Promise<{ ok: boolean; error?: string }>;
  joinByToken: (token: string) => Promise<{ ok: boolean; staff?: Staff; error?: string }>;
  removeMember: (staffId: string, targetUserId: string) => Promise<{ ok: boolean; error?: string }>;
  resetInviteLink: (staffId: string) => Promise<{ ok: boolean; token?: string; error?: string }>;
  saveToStaff: (input: SaveStaffPlayInput) => Promise<SaveStaffPlayResult>;
  removeStaffPlay: (playId: string) => Promise<{ ok: boolean; error?: string }>;
  /** Put back staff plays removed in the last few seconds (Undo). Resolves false if any could not be restored. */
  restoreStaffPlays: (plays: StaffPlay[]) => Promise<boolean>;
};

const StaffCtx = createContext<StaffContextValue>({
  staffs: [],
  activeStaff: null,
  setActiveStaffId: () => {},
  members: [],
  staffPlays: [],
  pendingJoinRequests: [],
  myPendingRequests: [],
  loading: false,
  loadedOnce: false,
  currentUserId: null,
  currentUserCreatedAt: null,
  isOwner: false,
  refresh: async () => {},
  createNewStaff: async () => ({ ok: false, error: "Not ready" }),
  createOrRequestSchoolStaff: async () => ({ ok: false, error: "Not ready" }),
  respondJoinRequest: async () => ({ ok: false, error: "Not ready" }),
  joinByToken: async () => ({ ok: false, error: "Not ready" }),
  removeMember: async () => ({ ok: false, error: "Not ready" }),
  resetInviteLink: async () => ({ ok: false, error: "Not ready" }),
  saveToStaff: async () => ({ ok: false, error: "Not ready" }),
  removeStaffPlay: async () => ({ ok: false, error: "Not ready" }),
  restoreStaffPlays: async () => false,
});

export function useStaff(): StaffContextValue {
  return useContext(StaffCtx);
}

export function StaffProvider({ authed, children }: { authed: boolean; children: React.ReactNode }) {
  const [staffs, setStaffs] = useState<Staff[]>([]);
  const [activeId, setActiveId] = useState<string>(() => {
    try { return localStorage.getItem(ACTIVE_STAFF_KEY) || ""; } catch { return ""; }
  });
  const [members, setMembers] = useState<StaffMember[]>([]);
  const [memberships, setMemberships] = useState<{ uid: string; rows: StaffMembership[] } | null>(null);
  const membershipRequest = React.useRef(0);
  const [staffPlays, setStaffPlays] = useState<StaffPlay[]>([]);
  const [pendingJoinRequests, setPendingJoinRequests] = useState<StaffJoinRequest[]>([]);
  const [myPendingRequests, setMyPendingRequests] = useState<MyPendingJoinRequest[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const fulfillingPendingRef = React.useRef(false);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [currentUserCreatedAt, setCurrentUserCreatedAt] = useState<string | null>(null);

  const activeStaff = staffs.find(s => s.id === activeId) ?? staffs[0] ?? null;
  const isOwner = !!(activeStaff && currentUserId && activeStaff.owner_id === currentUserId);

  const setActiveStaffId = useCallback((id: string) => {
    setActiveId(id);
    try { localStorage.setItem(ACTIVE_STAFF_KEY, id); } catch { /* ignore */ }
  }, []);

  const loadDetails = useCallback(async (staffId: string | null) => {
    const request = ++membershipRequest.current;
    if (!staffId) {
      setMemberships(null);
      setMembers([]);
      setStaffPlays([]);
      setPendingJoinRequests([]);
      return;
    }
    const [mRes, pRes, rRes] = await Promise.all([
      supabase
        .from("staff_members")
        .select("staff_id, user_id, role, coach_name, joined_at")
        // RLS returns only members of staffs the signed-in coach belongs to.
        // The same single query serves the active Staff page and notification copy.
        .order("joined_at", { ascending: true }),
      supabase
        .from("staff_plays")
        .select("id, staff_id, saved_by, saved_by_name, source_url, title, category_id, category_name, source_platform, embed_url, thumbnail_url, created_at")
        .eq("staff_id", staffId)
        .order("created_at", { ascending: false }),
      supabase
        .from("staff_join_requests")
        .select("id, staff_id, user_id, coach_name, status, created_at")
        .eq("staff_id", staffId)
        .eq("status", "pending")
        .order("created_at", { ascending: true }),
    ]);
    if (!mRes.error && mRes.data) {
      // Count each coach once, even if a membership row were ever repeated.
      const seen = new Set<string>();
      const rows = mRes.data as StaffMember[];
      const unique = rows.filter(m => {
        if (m.staff_id !== staffId) return false;
        if (seen.has(m.user_id)) return false;
        seen.add(m.user_id);
        return true;
      });
      setMembers(unique);
      const { data: sessionData } = await supabase.auth.getSession();
      const uid = sessionData.session?.user?.id ?? null;
      if (request === membershipRequest.current) setMemberships(uid ? { uid, rows } : null);
    } else if (request === membershipRequest.current) {
      setMemberships(null);
    }
    if (!pRes.error && pRes.data) setStaffPlays(pRes.data as StaffPlay[]);
    if (!rRes.error && rRes.data) setPendingJoinRequests(rRes.data as StaffJoinRequest[]);
    else setPendingJoinRequests([]);
  }, []);

  const refresh = useCallback(async () => {
    const { data: sessionData } = await supabase.auth.getSession();
    const uid = sessionData.session?.user?.id ?? null;
    setMemberships(prev => prev && prev.uid !== uid ? null : prev);
    setCurrentUserId(uid);
    setCurrentUserCreatedAt(sessionData.session?.user?.created_at ?? null);
    if (!uid) {
      setStaffs([]);
      setMembers([]);
      setStaffPlays([]);
      setPendingJoinRequests([]);
      setMyPendingRequests([]);
      return;
    }
    setLoading(true);
    try {
      const [{ data, error }, myReqRes] = await Promise.all([
        supabase
          .from("staffs")
          .select("id, name, owner_id, invite_token, created_at, logo_url, primary_color, secondary_color, subtitle, school_id, school_name, school_city, school_state, school_level, school_mascot")
          .order("created_at", { ascending: true }),
        supabase
          .from("staff_join_requests")
          .select("id, staff_id, status, created_at")
          .eq("user_id", uid)
          .eq("status", "pending")
          .order("created_at", { ascending: false }),
      ]);
      if (!myReqRes.error && myReqRes.data) {
        const fetched = myReqRes.data as MyPendingJoinRequest[];
        setMyPendingRequests(prev => {
          if (fetched.length > 0) {
            return fetched.map(r => {
              const old = prev.find(p => p.id === r.id || p.staff_id === r.staff_id);
              return old?.staff_name ? { ...r, staff_name: old.staff_name } : r;
            });
          }
          // Preserve freshly-created optimistic request if refresh raced ahead of insert
          const recent = prev.filter(p => Date.now() - Date.parse(p.created_at) < 10_000);
          return recent.length > 0 ? recent : [];
        });
      }
      if (error || !data) {
        ++membershipRequest.current;
        setMemberships(null);
        setStaffs([]);
        setMembers([]);
        setStaffPlays([]);
        return;
      }
      const list = data as Staff[];
      setStaffs(list);
      const chosen = list.find(s => s.id === activeId)?.id ?? list[0]?.id ?? null;
      if (chosen && chosen !== activeId) {
        setActiveId(chosen);
        try { localStorage.setItem(ACTIVE_STAFF_KEY, chosen); } catch { /* ignore */ }
      }
      await loadDetails(chosen);
    } finally {
      setLoading(false);
      setLoadedOnce(true);
    }
  }, [activeId, loadDetails]);

  useEffect(() => {
    if (!authed) {
      setCurrentUserId(null);
      setCurrentUserCreatedAt(null);
      ++membershipRequest.current;
      setMemberships(null);
      setStaffs([]);
      setMembers([]);
      setStaffPlays([]);
      setPendingJoinRequests([]);
      setMyPendingRequests([]);
      setLoadedOnce(false);
      return;
    }
    void refresh();
  }, [authed, refresh]);

  useEffect(() => {
    if (authed && activeStaff?.id) {
      void loadDetails(activeStaff.id);
    }
  }, [authed, activeStaff?.id, loadDetails]);

  const createNewStaff = useCallback(async (name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return { ok: false, error: "Enter a staff name." };
    const { data, error } = await supabase.rpc("create_staff", {
      p_name: trimmed,
      p_coach_name: currentCoachDisplayName(),
    });
    if (error || !data) return { ok: false, error: error?.message || "Couldn't create staff." };
    const staff = data as Staff;
    setStaffs(prev => [...prev.filter(s => s.id !== staff.id), staff]);
    setActiveStaffId(staff.id);
    await loadDetails(staff.id);
    return { ok: true, staff };
  }, [loadDetails, setActiveStaffId]);

  const createOrRequestSchoolStaff = useCallback(async (school: SchoolSearchResult): Promise<SchoolStaffOutcome> => {
    const { data, error } = await supabase.rpc("create_or_request_school_staff", {
      p_school_id: school.id,
      p_coach_name: currentCoachDisplayName(),
      p_mascot: school.mascot ?? null,
      p_logo_url: school.logo_url ?? null,
      p_primary_color: school.primary_color ?? null,
      p_secondary_color: school.secondary_color ?? null,
    });
    if (error || !data || typeof data !== "object") {
      return { ok: false, error: error?.message || "Couldn't set up your staff." };
    }
    const res = data as {
      outcome?: string;
      staff?: Staff;
      staff_id?: string;
      staff_name?: string;
      request_id?: string;
    };
    if ((res.outcome === "created" || res.outcome === "already_member") && res.staff) {
      const staff = res.staff;
      setStaffs(prev => [...prev.filter(s => s.id !== staff.id), staff]);
      setActiveStaffId(staff.id);
      await loadDetails(staff.id);
      return { ok: true, outcome: res.outcome, staff };
    }
    if (res.outcome === "requested" && res.staff_id) {
      setMyPendingRequests(prev => [
        { id: res.request_id || res.staff_id!, staff_id: res.staff_id!, staff_name: res.staff_name, status: "pending", created_at: new Date().toISOString() },
        ...prev.filter(r => r.staff_id !== res.staff_id),
      ]);
      return {
        ok: true,
        outcome: "requested",
        staffId: res.staff_id,
        staffName: res.staff_name || school.existing_staff_name || "Staff",
        requestId: res.request_id || "",
      };
    }
    return { ok: false, error: "Unexpected response setting up staff." };
  }, [loadDetails, setActiveStaffId]);

  const respondJoinRequest = useCallback(async (requestId: string, approve: boolean) => {
    const { error } = await supabase.rpc("respond_staff_join_request", {
      p_request_id: requestId,
      p_approve: approve,
    });
    if (error) return { ok: false, error: error.message || "Couldn't update request." };
    setPendingJoinRequests(prev => prev.filter(r => r.id !== requestId));
    if (approve && activeStaff?.id) {
      await loadDetails(activeStaff.id);
    }
    return { ok: true };
  }, [activeStaff?.id, loadDetails]);

  // Deferred (or immediate if already signed in) school staff fulfillment.
  const fulfillPendingSchool = useCallback(() => {
    if (!authed || !currentUserId) return;
    const pending = getPendingSchoolStaff();
    if (!pending || fulfillingPendingRef.current) return;
    fulfillingPendingRef.current = true;
    void (async () => {
      try {
        const res = await createOrRequestSchoolStaff(pending);
        if (res.ok) {
          clearPendingSchoolStaff();
          if (typeof window !== "undefined") {
            const detail = res.outcome === "requested"
              ? { outcome: "requested", staffName: res.staffName }
              : { outcome: res.outcome, staffName: res.staff.name };
            window.dispatchEvent(new CustomEvent(SCHOOL_STAFF_READY_EVENT, { detail }));
          }
        }
      } finally {
        fulfillingPendingRef.current = false;
      }
    })();
  }, [authed, currentUserId, createOrRequestSchoolStaff]);

  useEffect(() => {
    fulfillPendingSchool();
  }, [fulfillPendingSchool]);

  useEffect(() => {
    const onSaved = () => fulfillPendingSchool();
    window.addEventListener(PENDING_SCHOOL_SAVED_EVENT, onSaved);
    return () => window.removeEventListener(PENDING_SCHOOL_SAVED_EVENT, onSaved);
  }, [fulfillPendingSchool]);

  const joinByToken = useCallback(async (token: string) => {
    const clean = extractJoinToken(token);
    if (!clean) return { ok: false, error: "That invite link doesn't look right." };
    const { data, error } = await supabase.rpc("join_staff_by_token", {
      p_token: clean,
      p_coach_name: currentCoachDisplayName(),
    });
    if (error || !data) return { ok: false, error: error?.message || "Invite link is invalid or expired." };
    const staff = data as Staff;
    setStaffs(prev => [...prev.filter(s => s.id !== staff.id), staff]);
    setActiveStaffId(staff.id);
    await loadDetails(staff.id);
    return { ok: true, staff };
  }, [loadDetails, setActiveStaffId]);

  const removeMember = useCallback(async (staffId: string, targetUserId: string) => {
    const { error } = await supabase.rpc("remove_staff_member", {
      p_staff_id: staffId,
      p_target_user_id: targetUserId,
    });
    if (error) return { ok: false, error: error.message || "Couldn't remove coach." };
    if (targetUserId === currentUserId) {
      await refresh();
    } else {
      setMembers(prev => prev.filter(m => m.user_id !== targetUserId));
      setMemberships(prev => prev ? { ...prev, rows: prev.rows.filter(m => !(m.staff_id === staffId && m.user_id === targetUserId)) } : null);
    }
    return { ok: true };
  }, [currentUserId, refresh]);

  const resetInviteLink = useCallback(async (staffId: string) => {
    const { data, error } = await supabase.rpc("regenerate_staff_invite", { p_staff_id: staffId });
    if (error || typeof data !== "string") return { ok: false, error: error?.message || "Couldn't reset link." };
    setStaffs(prev => prev.map(s => (s.id === staffId ? { ...s, invite_token: data } : s)));
    return { ok: true, token: data };
  }, []);

  const saveToStaff = useCallback(async (input: SaveStaffPlayInput): Promise<SaveStaffPlayResult> => {
    let normalized = input.sourceUrl;
    try { normalized = canonicalizeSourceUrl(input.sourceUrl); } catch { /* keep raw */ }

    await awaitEntitlementSync();
    const { data, error } = await supabase.rpc("save_staff_play", {
      p_staff_id: input.staffId,
      p_source_url: normalized,
      p_title: input.title ?? null,
      p_category_id: input.categoryId ?? null,
      p_category_name: input.categoryName || "Offense",
      p_source_platform: input.sourcePlatform ?? null,
      p_embed_url: input.embedUrl ?? null,
      p_thumbnail_url: input.thumbnailUrl ?? null,
      p_saved_by_name: currentCoachDisplayName(),
    });

    if (error) return { ok: false, error: error.message || "Couldn't save to staff." };
    const res = (data ?? {}) as { ok?: boolean; code?: string; play?: StaffPlay };
    if (res.code === "free_limit_reached" || res.ok === false) {
      announceFreeLimit("save", normalized);
      return { ok: false, limitReached: true, error: "free_limit_reached" };
    }
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(FREE_SAVED_EVENT));
    if (res.play) {
      setStaffPlays(prev => [res.play!, ...prev.filter(p => p.id !== res.play!.id)]);
    }
    return { ok: true, play: res.play };
  }, []);

  // PLA-60: remove a staff play (Head Coach only, enforced by RLS). Undo re-inserts the same row,
  // keeping its id, "Saved by" credit and date, and never counts a save.
  const removeStaffPlay = useCallback(async (playId: string) => {
    const { data, error } = await supabase.from("staff_plays").delete().eq("id", playId).select("id");
    if (error) return { ok: false, error: error.message || "Couldn't remove play." };
    // RLS filters rows the coach may not delete: nothing deleted means not allowed.
    if (!data || data.length === 0) return { ok: false, error: "Only the Head Coach can remove staff plays." };
    setStaffPlays(prev => prev.filter(p => p.id !== playId));
    return { ok: true };
  }, []);

  const restoreStaffPlays = useCallback(async (plays: StaffPlay[]) => {
    let allOk = true;
    for (const play of plays) {
      const { error } = await supabase.from("staff_plays").insert({
        id: play.id, staff_id: play.staff_id, saved_by: play.saved_by, saved_by_name: play.saved_by_name,
        source_url: play.source_url, title: play.title, category_id: play.category_id, category_name: play.category_name,
        source_platform: play.source_platform, embed_url: play.embed_url, thumbnail_url: play.thumbnail_url, created_at: play.created_at,
      });
      if (error && (error as { code?: string }).code !== "23505") { allOk = false; continue; }
      setStaffPlays(prev => prev.some(p => p.id === play.id) ? prev : [...prev, play].sort((a, b) => b.created_at.localeCompare(a.created_at)));
    }
    return allOk;
  }, []);

  return React.createElement(
    StaffCtx.Provider,
    {
      value: {
        staffs,
        activeStaff,
        setActiveStaffId,
        members,
        allStaffMemberships: authed && currentUserId && memberships?.uid === currentUserId ? memberships.rows : [],
        staffPlays,
        pendingJoinRequests,
        myPendingRequests,
        loading,
        loadedOnce,
        currentUserId,
        currentUserCreatedAt,
        isOwner,
        refresh,
        createNewStaff,
        createOrRequestSchoolStaff,
        respondJoinRequest,
        joinByToken,
        removeMember,
        resetInviteLink,
        saveToStaff,
        removeStaffPlay,
        restoreStaffPlays,
      },
    },
    children,
  );
}
