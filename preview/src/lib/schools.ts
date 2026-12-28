import { supabase } from "./supabase";

export type SchoolLevel = "middle" | "high" | "college";

export type SchoolSearchResult = {
  id: string;
  name: string;
  short_name: string | null;
  level: SchoolLevel;
  city: string;
  state: string;
  mascot: string | null;
  logo_url: string | null;
  primary_color: string | null;
  secondary_color: string | null;
  has_staff: boolean;
  existing_staff_name: string | null;
};

export type SchoolBrandResult = {
  found: boolean;
  source?: string;
  mascot?: string | null;
  logo_url?: string | null;
  primary_color?: string | null;
  secondary_color?: string | null;
};

export type PendingSchoolStaff = {
  id: string;
  name: string;
  short_name: string | null;
  level: SchoolLevel;
  city: string;
  state: string;
  mascot: string | null;
  logo_url: string | null;
  primary_color: string | null;
  secondary_color: string | null;
  has_staff: boolean;
  existing_staff_name: string | null;
  selectedAt: number;
};

const PENDING_SCHOOL_KEY = "playbook.pendingSchoolStaff.v1";

export const SCHOOL_STAFF_READY_EVENT = "playsave:school-staff-ready";
export const PENDING_SCHOOL_SAVED_EVENT = "playsave:pending-school-saved";

export function levelToSchoolFilter(qsLevel: string | null | undefined): SchoolLevel | null {
  if (!qsLevel) return null;
  const low = qsLevel.trim().toLowerCase();
  if (low === "middle school" || low === "middle") return "middle";
  if (low === "high school" || low === "high") return "high";
  if (low === "college") return "college";
  return null;
}

export function schoolDisplayName(s: Pick<SchoolSearchResult, "name" | "short_name">): string {
  return (s.short_name && s.short_name.trim()) || s.name;
}

export function schoolTeamTitle(s: Pick<SchoolSearchResult, "name" | "short_name" | "mascot">): string {
  const base = schoolDisplayName(s)
    .replace(/\s+(High School|Middle School|Junior High School|Senior High School|Senior High|Junior High|High|Middle|School)$/i, "")
    .trim();
  if (s.mascot && !base.toLowerCase().includes(s.mascot.toLowerCase())) {
    return `${base} ${s.mascot}`;
  }
  return schoolDisplayName(s);
}

export function schoolInitials(name: string): string {
  const stop = new Set(["high", "school", "middle", "junior", "senior", "the", "of", "at", "and", "a"]);
  const words = name
    .replace(/[^a-zA-Z0-9 ]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const meaningful = words.filter(w => !stop.has(w.toLowerCase()));
  const pick = meaningful.length ? meaningful : words;
  if (pick.length >= 2) return (pick[0][0] + pick[1][0]).toUpperCase();
  if (pick.length === 1) return pick[0].slice(0, 2).toUpperCase();
  return "PS";
}

const FALLBACK_PALETTES: [string, string][] = [
  ["#0B2414", "#B84400"],
  ["#1A7338", "#0B2414"],
  ["#143359", "#C2410C"],
  ["#4A1D24", "#C89B3C"],
  ["#1F2937", "#1A7338"],
  ["#2D1B4E", "#D97706"],
];

export function schoolColors(s: Pick<SchoolSearchResult, "id" | "primary_color" | "secondary_color">): { primary: string; secondary: string } {
  if (s.primary_color && /^#[0-9a-f]{6}$/i.test(s.primary_color)) {
    const sec = s.secondary_color && /^#[0-9a-f]{6}$/i.test(s.secondary_color) ? s.secondary_color : "#B84400";
    return { primary: s.primary_color, secondary: sec };
  }
  let h = 0;
  for (let i = 0; i < s.id.length; i++) h = (h * 31 + s.id.charCodeAt(i)) >>> 0;
  const pair = FALLBACK_PALETTES[h % FALLBACK_PALETTES.length];
  return { primary: pair[0], secondary: pair[1] };
}

export async function searchUsSchools(
  query: string,
  level: SchoolLevel | null,
  limit = 12,
): Promise<SchoolSearchResult[]> {
  const q = query.trim();
  if (q.length < 2) return [];
  const { data, error } = await supabase.rpc("search_us_schools", {
    p_query: q,
    p_level: level,
    p_limit: limit,
  });
  if (error || !Array.isArray(data)) return [];
  return data as SchoolSearchResult[];
}

export async function resolveSchoolBrand(school: SchoolSearchResult): Promise<SchoolBrandResult> {
  if (school.logo_url && school.mascot && school.primary_color) {
    return {
      found: true,
      mascot: school.mascot,
      logo_url: school.logo_url,
      primary_color: school.primary_color,
      secondary_color: school.secondary_color,
    };
  }
  try {
    const params = new URLSearchParams({
      name: schoolDisplayName(school),
      city: school.city || "",
      state: school.state || "",
      level: school.level,
    });
    const ac = new AbortController();
    const timer = window.setTimeout(() => ac.abort(), 5000);
    const res = await fetch(`/api/school-brand?${params.toString()}`, { signal: ac.signal });
    window.clearTimeout(timer);
    if (!res.ok) return { found: false };
    const json = (await res.json()) as SchoolBrandResult;
    return json && typeof json === "object" ? json : { found: false };
  } catch {
    return { found: false };
  }
}

export function getPendingSchoolStaff(): PendingSchoolStaff | null {
  try {
    const raw = localStorage.getItem(PENDING_SCHOOL_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PendingSchoolStaff;
    if (!parsed || typeof parsed.id !== "string" || typeof parsed.name !== "string") return null;
    return parsed;
  } catch {
    return null;
  }
}

export function savePendingSchoolStaff(school: SchoolSearchResult): void {
  try {
    const payload: PendingSchoolStaff = { ...school, selectedAt: Date.now() };
    localStorage.setItem(PENDING_SCHOOL_KEY, JSON.stringify(payload));
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent(PENDING_SCHOOL_SAVED_EVENT, { detail: payload }));
    }
  } catch { /* ignore */ }
}

export function clearPendingSchoolStaff(): void {
  try { localStorage.removeItem(PENDING_SCHOOL_KEY); } catch { /* ignore */ }
}
