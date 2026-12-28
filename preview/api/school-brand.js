/**
 * On-demand school branding lookup (mascot, logo URL, primary & secondary colors).
 * - Colleges: ESPN public College Football teams API (cached in memory + CDN).
 * - High schools / middle schools: MaxPreps state football directory + team page JSON.
 * Never invents data: returns { found: false } if no official page is matched.
 *
 * GET /api/school-brand?name=<school>&city=<city>&state=<ST>&level=<high|middle|college>
 */

export const config = { runtime: "edge" };

const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

let espnCache = null;
let espnFetchedAt = 0;
const stateLinksCache = new Map();

function norm(s) {
  return String(s || "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
}

function slug(s) {
  return String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function cleanSchoolTokens(name) {
  const stop = new Set(["high", "school", "middle", "junior", "senior", "hs", "ms", "jhs", "prep", "preparatory", "academy", "charter", "public", "magnet", "the", "of", "at", "a", "crawford"]);
  return norm(name).split(" ").filter(t => t.length > 1 && !stop.has(t));
}

async function fetchText(url, ms = 6000) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), ms);
  try {
    const r = await fetch(url, { headers: { "User-Agent": UA }, signal: ac.signal });
    if (!r.ok) return null;
    return await r.text();
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

async function lookupCollege(name) {
  const now = Date.now();
  if (!espnCache || now - espnFetchedAt > 6 * 3600 * 1000) {
    const txt = await fetchText("https://site.api.espn.com/apis/site/v2/sports/football/college-football/teams?limit=600", 7000);
    if (txt) {
      try {
        const j = JSON.parse(txt);
        const list = j?.sports?.[0]?.leagues?.[0]?.teams ?? [];
        const map = new Map();
        for (const item of list) {
          const team = item?.team;
          if (!team) continue;
          const rec = {
            found: true,
            source: "espn",
            mascot: team.name || null,
            logo_url: team.logos?.[0]?.href || null,
            primary_color: team.color && /^[0-9a-f]{6}$/i.test(team.color) ? "#" + team.color : null,
            secondary_color: team.alternateColor && /^[0-9a-f]{6}$/i.test(team.alternateColor) ? "#" + team.alternateColor : null,
          };
          if (team.location) map.set(norm(team.location), rec);
          if (team.displayName) map.set(norm(team.displayName), rec);
        }
        espnCache = map;
        espnFetchedAt = now;
      } catch { /* ignore */ }
    }
  }
  if (!espnCache) return { found: false };
  const n = norm(name);
  const tries = [
    n,
    n.replace(/^university of /, ""),
    n.replace(/ university$/, ""),
    n.replace(/ main campus$/, ""),
    n.split(" university ")[0],
  ];
  for (const k of tries) {
    if (k && espnCache.has(k)) return espnCache.get(k);
  }
  return { found: false };
}

async function getStateLinks(st) {
  const hit = stateLinksCache.get(st);
  if (hit && Date.now() - hit.at < 6 * 3600 * 1000) return hit.links;
  const html = await fetchText(`https://www.maxpreps.com/${st}/football/schools/`, 6500);
  if (!html) return [];
  const re = new RegExp(`/${st}/[a-z0-9-]+/[a-z0-9-]+/football/`, "g");
  const links = [...new Set(html.match(re) || [])];
  stateLinksCache.set(st, { at: Date.now(), links });
  return links;
}

function parseMaxPrepsPage(html) {
  if (!html) return null;
  const get = (key) => {
    const m = html.match(new RegExp(`\\\\?"${key}\\\\?"\\s*:\\s*\\\\?"((?:[^"\\\\]|\\\\u[0-9a-fA-F]{4})+)\\\\?"`));
    return m ? m[1].replace(/\\u0026/g, "&") : null;
  };
  const mascot = get("schoolMascot");
  const logoUrl = get("schoolMascotUrl");
  const c1 = get("schoolColor1");
  const c2 = get("schoolColor2");
  if (!mascot && !logoUrl) return null;
  const hex = (c) => (c && /^[0-9a-f]{6}$/i.test(c) ? "#" + c.toUpperCase() : null);
  return {
    found: true,
    source: "maxpreps",
    mascot: mascot || null,
    logo_url: logoUrl || null,
    primary_color: hex(c1),
    secondary_color: hex(c2),
  };
}

async function lookupMaxPreps(name, city, state) {
  const st = String(state || "").trim().toLowerCase();
  if (!/^[a-z]{2}$/.test(st)) return { found: false };
  const links = await getStateLinks(st);
  if (!links.length) return { found: false };

  const citySlug = slug(city);
  const tokens = cleanSchoolTokens(name);
  if (!tokens.length) return { found: false };

  let bestLink = null;
  let bestScore = 0;
  for (const link of links) {
    const parts = link.split("/").filter(Boolean); // [st, city, school-mascot, football]
    const lCity = parts[1] || "";
    const lSchool = parts[2] || "";
    let score = 0;
    if (citySlug && lCity === citySlug) score += 50;
    else if (citySlug && (lCity.includes(citySlug) || citySlug.includes(lCity))) score += 20;

    let tokenHits = 0;
    for (const tok of tokens) {
      if (lSchool === tok || lSchool.startsWith(tok + "-")) { score += 35; tokenHits++; }
      else if (lSchool.includes(tok)) { score += 18; tokenHits++; }
    }
    if (tokenHits === 0) continue;
    if (score > bestScore) {
      bestScore = score;
      bestLink = link;
    }
  }

  if (!bestLink || bestScore < 50) return { found: false };
  const html = await fetchText(`https://www.maxpreps.com${bestLink}`, 6500);
  return parseMaxPrepsPage(html) || { found: false };
}

export default async function handler(request) {
  const url = new URL(request.url, "https://playbook.local");
  const name = (url.searchParams.get("name") || "").trim();
  const city = (url.searchParams.get("city") || "").trim();
  const state = (url.searchParams.get("state") || "").trim();
  const level = (url.searchParams.get("level") || "").trim().toLowerCase();

  const send = (status, body, cacheable = true) => new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "access-control-allow-origin": "*",
      "cache-control": cacheable ? "public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800" : "no-store",
    },
  });

  if (!name || name.length < 2) return send(400, { found: false, error: "missing name" }, false);

  try {
    const result = level === "college"
      ? await lookupCollege(name)
      : await lookupMaxPreps(name, city, state);
    return send(200, result, true);
  } catch {
    return send(200, { found: false }, false);
  }
}
