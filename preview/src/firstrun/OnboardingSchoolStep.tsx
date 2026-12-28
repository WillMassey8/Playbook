import React, { useEffect, useRef, useState } from "react";
import { haptic, typingHaptic } from "../lib/nativeBridge";
import {
  resolveSchoolBrand,
  schoolColors,
  schoolDisplayName,
  schoolInitials,
  schoolTeamTitle,
  searchUsSchools,
  type SchoolLevel,
  type SchoolSearchResult,
} from "../lib/schools";

const C = {
  chalk: "#F3F8F1",
  ink: "#0B2414",
  sub: "#55705E",
  orange: "#B84400",
  field: "#1A7338",
  white: "#FFFFFF",
  border: "rgba(11,36,20,0.12)",
  sans: "'Inter', system-ui, -apple-system, sans-serif",
  serif: "'Playfair Display', Georgia, serif",
};

function highlightMatch(text: string, query: string): React.ReactNode {
  const q = query.trim();
  if (!q) return text;
  const idx = text.toLowerCase().indexOf(q.toLowerCase());
  if (idx < 0) return text;
  return (
    <>
      {text.slice(0, idx)}
      <strong style={{ fontWeight: 700, color: C.ink }}>{text.slice(idx, idx + q.length)}</strong>
      {text.slice(idx + q.length)}
    </>
  );
}

function SchoolBadge({
  school,
  size,
  ring,
}: {
  school: SchoolSearchResult;
  size: number;
  ring?: boolean;
}) {
  const [imgFailed, setImgFailed] = useState(false);
  useEffect(() => { setImgFailed(false); }, [school.logo_url, school.id]);

  const { primary, secondary } = schoolColors(school);
  const initials = schoolInitials(schoolDisplayName(school));
  const showLogo = !!school.logo_url && !imgFailed;

  return (
    <div
      data-testid={size >= 100 ? "school-confirm-logo-wrap" : undefined}
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        background: showLogo ? C.white : primary,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
        overflow: "hidden",
        boxShadow: ring
          ? `0 0 0 5px #FFFFFF, 0 18px 40px -10px rgba(11,36,20,0.32)`
          : "0 1px 3px rgba(11,36,20,0.14)",
        border: showLogo && !ring ? "1px solid rgba(11,36,20,0.08)" : undefined,
      }}
    >
      {showLogo ? (
        <img
          data-testid={size >= 100 ? "school-confirm-logo" : undefined}
          src={school.logo_url!}
          alt={`${schoolDisplayName(school)} logo`}
          onError={() => setImgFailed(true)}
          style={{
            width: Math.round(size * 0.74),
            height: Math.round(size * 0.74),
            objectFit: "contain",
            display: "block",
          }}
        />
      ) : (
        <span
          data-testid={size >= 100 ? "school-confirm-monogram" : undefined}
          style={{
            fontFamily: C.serif,
            fontWeight: 700,
            fontSize: Math.round(size * 0.36),
            letterSpacing: "-0.02em",
            color: C.white,
            textShadow: `0 2px 0 ${secondary}55`,
            lineHeight: 1,
          }}
        >
          {initials}
        </span>
      )}
    </div>
  );
}

/**
 * Onboarding School Search + Full-Screen "Is this your team?" confirmation.
 * Reverse-engineered from:
 * - Astra AI (screen 323493) & Course Hero (283275): instant Google-style type-ahead school search
 * - Apple Sports (screen 102007): circular team badge + bold name + muted location + chevron rows
 * - NFL Collect by Topps (screen 359127): full-screen centered circular emblem + team name + bottom CTA
 */
export function OnboardingSchoolStep({
  level,
  initialSchool,
  onConfirm,
  onSkip,
  onConfirmOpenChange,
}: {
  level: SchoolLevel;
  initialSchool?: SchoolSearchResult | null;
  onConfirm: (school: SchoolSearchResult) => void;
  onSkip: () => void;
  onConfirmOpenChange?: (open: boolean) => void;
}) {
  const [query, setQuery] = useState(initialSchool ? schoolDisplayName(initialSchool) : "");
  const [results, setResults] = useState<SchoolSearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [picked, setPicked] = useState<SchoolSearchResult | null>(null);
  const [resolvingBrand, setResolvingBrand] = useState(false);
  const reqSeq = useRef(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    onConfirmOpenChange?.(!!picked);
    return () => onConfirmOpenChange?.(false);
  }, [picked, onConfirmOpenChange]);

  // Debounced type-ahead search against Supabase us_schools (pg_trgm + prefix)
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setResults([]);
      setSearching(false);
      setHasSearched(false);
      return;
    }
    const seq = ++reqSeq.current;
    setSearching(true);
    const timer = window.setTimeout(async () => {
      const rows = await searchUsSchools(q, level, 12);
      if (reqSeq.current !== seq) return;
      setResults(rows);
      setSearching(false);
      setHasSearched(true);
    }, 90);
    return () => window.clearTimeout(timer);
  }, [query, level]);

  const handlePick = (school: SchoolSearchResult) => {
    haptic("selection");
    setPicked(school);
    if (!school.logo_url || !school.mascot) {
      setResolvingBrand(true);
      void resolveSchoolBrand(school).then(brand => {
        setResolvingBrand(false);
        if (!brand.found) return;
        setPicked(curr => {
          if (!curr || curr.id !== school.id) return curr;
          return {
            ...curr,
            mascot: curr.mascot || brand.mascot || null,
            logo_url: curr.logo_url || brand.logo_url || null,
            primary_color: curr.primary_color || brand.primary_color || null,
            secondary_color: curr.secondary_color || brand.secondary_color || null,
          };
        });
      });
    }
  };

  // ── Full-screen "Is this your team?" confirmation (NFL Collect 359127 pattern) ──
  if (picked) {
    const { primary, secondary } = schoolColors(picked);
    const displayName = schoolDisplayName(picked);
    const teamTitle = schoolTeamTitle(picked);
    const locationLine = picked.city ? `${picked.city}, ${picked.state}` : picked.state;
    const showFullSchoolLine = teamTitle.toLowerCase() !== displayName.toLowerCase();

    return (
      <div
        data-testid="school-confirm-screen"
        style={{
          position: "absolute",
          inset: 0,
          zIndex: 40,
          display: "flex",
          flexDirection: "column",
          background: `radial-gradient(110% 55% at 50% 24%, ${primary}22 0%, ${C.chalk} 68%)`,
          fontFamily: C.sans,
          color: C.ink,
          paddingTop: "max(14px, env(safe-area-inset-top))",
          paddingBottom: "max(20px, env(safe-area-inset-bottom))",
          animation: "qsFade .2s ease-out both",
        }}
      >
        {/* Top-left circular back button (NFL Collect pattern) */}
        <div style={{ padding: "4px 18px 0", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <button
            type="button"
            data-testid="school-confirm-back"
            aria-label="Back to school search"
            onClick={() => { haptic("light"); setPicked(null); }}
            style={{
              width: 44,
              height: 44,
              borderRadius: 22,
              border: "none",
              background: "rgba(11,36,20,0.08)",
              color: C.ink,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
            }}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
              <path d="M15 18l-6-6 6-6" />
            </svg>
          </button>
          <div style={{ width: 44 }} />
        </div>

        {/* Centered team emblem + title */}
        <div
          style={{
            flex: 1,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            padding: "16px 28px 24px",
            textAlign: "center",
          }}
        >
          <div
            style={{
              fontSize: 12,
              fontWeight: 700,
              letterSpacing: "0.1em",
              textTransform: "uppercase",
              color: C.sub,
              marginBottom: 24,
            }}
          >
            Is this your team?
          </div>

          <div style={{ position: "relative", marginBottom: 28 }}>
            <SchoolBadge school={picked} size={172} ring />
            {resolvingBrand && !picked.logo_url && (
              <div
                style={{
                  position: "absolute",
                  bottom: -10,
                  left: "50%",
                  transform: "translateX(-50%)",
                  padding: "3px 10px",
                  borderRadius: 999,
                  background: C.white,
                  boxShadow: "0 2px 8px rgba(11,36,20,0.14)",
                  fontSize: 11,
                  fontWeight: 600,
                  color: C.sub,
                  whiteSpace: "nowrap",
                }}
              >
                Checking team logo…
              </div>
            )}
          </div>

          <h1
            data-testid="school-confirm-name"
            style={{
              margin: 0,
              fontFamily: C.serif,
              fontSize: "clamp(26px, 7.2vw, 34px)",
              lineHeight: 1.15,
              fontWeight: 700,
              letterSpacing: "-0.02em",
              color: C.ink,
              maxWidth: 330,
            }}
          >
            {teamTitle}
          </h1>

          <p
            data-testid="school-confirm-location"
            style={{
              margin: "10px 0 0",
              fontSize: 15,
              fontWeight: 500,
              color: C.sub,
              lineHeight: 1.35,
            }}
          >
            {showFullSchoolLine ? `${displayName} · ${locationLine}` : locationLine}
          </p>

          {picked.has_staff ? (
            <div
              data-testid="school-confirm-existing-notice"
              style={{
                marginTop: 20,
                padding: "10px 14px",
                borderRadius: 14,
                background: "rgba(184,68,0,0.09)",
                border: "1px solid rgba(184,68,0,0.22)",
                color: C.ink,
                fontSize: 13.5,
                lineHeight: 1.4,
                maxWidth: 320,
              }}
            >
              <strong style={{ color: C.orange }}>{picked.existing_staff_name || "A staff"}</strong> is already set up here. Tapping Yes will send a request to join.
            </div>
          ) : (
            <div
              style={{
                marginTop: 18,
                padding: "8px 14px",
                borderRadius: 999,
                background: "rgba(26,115,56,0.10)",
                color: C.field,
                fontSize: 13,
                fontWeight: 600,
              }}
            >
              We'll set up your staff playbook automatically
            </div>
          )}
        </div>

        {/* Bottom pinned CTA */}
        <div style={{ padding: "8px 24px 0", display: "flex", flexDirection: "column", gap: 10 }}>
          <button
            type="button"
            data-testid="school-confirm-yes"
            onClick={() => {
              haptic("medium");
              onConfirm(picked);
            }}
            style={{
              width: "100%",
              minHeight: 54,
              borderRadius: 999,
              border: "none",
              background: C.ink,
              color: C.white,
              fontSize: 16,
              fontWeight: 700,
              fontFamily: C.sans,
              cursor: "pointer",
              boxShadow: `0 10px 24px -8px ${primary}88`,
              borderBottom: `3px solid ${secondary}`,
            }}
          >
            {picked.has_staff ? "Yes, request to join" : "Yes, that's my team"}
          </button>
          <button
            type="button"
            data-testid="school-confirm-change"
            onClick={() => { haptic("light"); setPicked(null); }}
            style={{
              width: "100%",
              minHeight: 44,
              borderRadius: 999,
              border: "none",
              background: "transparent",
              color: C.sub,
              fontSize: 15,
              fontWeight: 600,
              fontFamily: C.sans,
              cursor: "pointer",
            }}
          >
            Not my team — search again
          </button>
        </div>
      </div>
    );
  }

  // ── Search screen ("What school do you coach at?") ──
  const placeholder =
    level === "college"
      ? "Search college or university…"
      : level === "middle"
      ? "Search middle school…"
      : "Search high school…";

  return (
    <div
      data-testid="school-search-screen"
      style={{
        flex: 1,
        display: "flex",
        flexDirection: "column",
        padding: "0 20px 16px",
        fontFamily: C.sans,
        minHeight: 0,
      }}
    >
      <div style={{ padding: "4px 4px 0" }}>
        <h1
          style={{
            margin: 0,
            fontSize: "clamp(24px, 6.8vw, 31px)",
            lineHeight: 1.18,
            fontWeight: 700,
            letterSpacing: "-0.02em",
            color: C.ink,
          }}
        >
          What school do you coach at?
        </h1>
        <p style={{ margin: "8px 0 0", fontSize: 15, lineHeight: 1.4, color: C.sub }}>
          Start typing your school name and pick your team.
        </p>
      </div>

      {/* Google-style type-ahead search input (16px+ for iOS no-zoom) */}
      <div
        style={{
          marginTop: 18,
          position: "relative",
          display: "flex",
          alignItems: "center",
          background: C.white,
          borderRadius: 16,
          border: `1.5px solid ${query ? C.ink : C.border}`,
          boxShadow: "0 4px 14px -6px rgba(11,36,20,0.12)",
          padding: "0 12px 0 14px",
          minHeight: 52,
        }}
      >
        <svg
          width="19"
          height="19"
          viewBox="0 0 24 24"
          fill="none"
          stroke={C.sub}
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          style={{ flexShrink: 0, marginRight: 10 }}
        >
          <circle cx="11" cy="11" r="7" />
          <path d="M20 20l-3.5-3.5" />
        </svg>
        <input
          ref={inputRef}
          type="text" inputMode="search"
          data-testid="school-search-input"
          value={query}
          onChange={e => {
            typingHaptic();
            setQuery(e.target.value);
          }}
          placeholder={placeholder}
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="search"
          style={{
            flex: 1,
            border: "none",
            outline: "none",
            background: "transparent",
            fontSize: 16,
            lineHeight: 1.3,
            color: C.ink,
            fontFamily: C.sans,
            padding: "12px 0",
            WebkitAppearance: "none",
          }}
        />
        {query && (
          <button
            type="button"
            data-testid="school-search-clear"
            aria-label="Clear search"
            onClick={() => {
              haptic("light");
              setQuery("");
              setResults([]);
              setHasSearched(false);
              inputRef.current?.focus();
            }}
            style={{
              width: 28,
              height: 28,
              borderRadius: 14,
              border: "none",
              background: "rgba(11,36,20,0.09)",
              color: C.ink,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
              flexShrink: 0,
              fontSize: 14,
              fontWeight: 700,
            }}
          >
            ✕
          </button>
        )}
      </div>

      {/* Autocomplete dropdown card (Astra AI + Apple Sports row pattern) */}
      <div
        data-testid="school-search-results"
        style={{
          marginTop: 10,
          flex: 1,
          minHeight: 0,
          overflowY: "auto",
          WebkitOverflowScrolling: "touch",
        }}
      >
        {searching && results.length === 0 && (
          <div style={{ padding: "18px 8px", fontSize: 14, color: C.sub, textAlign: "center" }}>
            Searching US schools…
          </div>
        )}

        {results.length > 0 && (
          <div
            style={{
              background: C.white,
              borderRadius: 18,
              border: `1px solid ${C.border}`,
              boxShadow: "0 10px 24px -10px rgba(11,36,20,0.14)",
              overflow: "hidden",
            }}
          >
            {results.map((school, idx) => {
              const name = schoolDisplayName(school);
              const loc = school.city ? `${school.city}, ${school.state}` : school.state;
              const sub = school.mascot ? `${school.mascot} · ${loc}` : loc;
              return (
                <button
                  key={school.id}
                  type="button"
                  data-testid="school-search-item"
                  data-school-id={school.id}
                  onClick={() => handlePick(school)}
                  style={{
                    width: "100%",
                    display: "flex",
                    alignItems: "center",
                    gap: 12,
                    padding: "12px 14px",
                    minHeight: 58,
                    border: "none",
                    borderTop: idx > 0 ? "1px solid rgba(11,36,20,0.07)" : "none",
                    background: C.white,
                    textAlign: "left",
                    cursor: "pointer",
                    fontFamily: C.sans,
                  }}
                >
                  <SchoolBadge school={school} size={38} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div
                      style={{
                        fontSize: 15.5,
                        fontWeight: 500,
                        color: C.ink,
                        lineHeight: 1.25,
                        whiteSpace: "nowrap",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                      }}
                    >
                      {highlightMatch(name, query)}
                    </div>
                    <div
                      style={{
                        marginTop: 2,
                        fontSize: 13,
                        color: C.sub,
                        display: "flex",
                        alignItems: "center",
                        gap: 6,
                        whiteSpace: "nowrap",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                      }}
                    >
                      <span>{sub}</span>
                      {school.has_staff && (
                        <span
                          style={{
                            fontSize: 11,
                            fontWeight: 700,
                            color: C.field,
                            background: "rgba(26,115,56,0.12)",
                            padding: "1px 7px",
                            borderRadius: 999,
                            flexShrink: 0,
                          }}
                        >
                          Staff active
                        </span>
                      )}
                    </div>
                  </div>
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="rgba(11,36,20,0.34)"
                    strokeWidth="2.3"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                    style={{ flexShrink: 0 }}
                  >
                    <path d="M9 6l6 6-6 6" />
                  </svg>
                </button>
              );
            })}
          </div>
        )}

        {hasSearched && !searching && results.length === 0 && (
          <div
            data-testid="school-search-empty"
            style={{
              padding: "24px 16px",
              textAlign: "center",
              color: C.sub,
              fontSize: 14,
              lineHeight: 1.45,
            }}
          >
            No school matched "{query.trim()}". Try your school's full name or city, or skip for now.
          </div>
        )}
      </div>

      {/* Bottom skip option */}
      <div style={{ paddingTop: 10, paddingBottom: "max(6px, env(safe-area-inset-bottom))", textAlign: "center" }}>
        <button
          type="button"
          data-testid="school-search-skip"
          onClick={() => {
            haptic("light");
            onSkip();
          }}
          style={{
            border: "none",
            background: "transparent",
            color: C.sub,
            fontSize: 15,
            fontWeight: 600,
            padding: "10px 18px",
            minHeight: 44,
            cursor: "pointer",
            fontFamily: C.sans,
          }}
        >
          Skip for now
        </button>
      </div>
    </div>
  );
}
