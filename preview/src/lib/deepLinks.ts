/** Parse playsave:// (and legacy playbook://) links, plus web hashes and ?pb=. */

export type DeepLink =
  | { kind: "clip"; playId: string }
  | { kind: "playbook" }
  | { kind: "liked" }
  | { kind: "profile" }
  | { kind: "feed" }
  | { kind: "import"; url: string }
  | { kind: "paste"; url: string }   // Home Screen quick action: open Paste a link, field prefilled
  | { kind: "category"; catId: string }
  | { kind: "search"; query: string }
  | { kind: "join"; token: string };

const SCHEMES = new Set(["playsave", "playbook"]);

function firstParam(params: URLSearchParams, keys: string[]): string {
  for (const k of keys) {
    const v = params.get(k);
    if (v) return v;
  }
  return "";
}

function fromPath(path: string, params: URLSearchParams): DeepLink | null {
  const parts = path.replace(/^\/+/, "").split("/").filter(Boolean);
  const head = (parts[0] || "").toLowerCase();
  if (!head || head === "playbook" || head === "library") {
    const q = firstParam(params, ["q", "query", "search"]);
    return q ? { kind: "search", query: q } : { kind: "playbook" };
  }
  if (head === "clip" || head === "play") {
    const id = decodeURIComponent(parts[1] || firstParam(params, ["id", "playId"]));
    return id ? { kind: "clip", playId: id } : { kind: "playbook" };
  }
  if (head === "import" || head === "share") {
    const url = firstParam(params, ["url", "u", "link"]);
    return { kind: "import", url };
  }
  if (head === "paste" || head === "paste-link") {
    return { kind: "paste", url: firstParam(params, ["url", "u", "link"]) };
  }
  if (head === "liked" || head === "likes") return { kind: "liked" };
  if (head === "profile" || head === "settings") return { kind: "profile" };
  if (head === "feed" || head === "foryou") return { kind: "feed" };
  if (head === "category" || head === "cat") {
    const catId = decodeURIComponent(parts[1] || firstParam(params, ["id", "catId"]));
    return catId ? { kind: "category", catId } : { kind: "playbook" };
  }
  if (head === "search") {
    return { kind: "search", query: firstParam(params, ["q", "query"]) };
  }
  if (head === "join" || head === "staff-invite") {
    const token = decodeURIComponent(parts[1] || firstParam(params, ["token", "join", "code"]));
    return token ? { kind: "join", token } : { kind: "playbook" };
  }
  return null;
}

/** Accepts playsave://clip/id, playbook://import?url=, #/clip/id, ?pb=clip/id, or a path. */
export function parsePlaySaveLink(raw: string | null | undefined): DeepLink | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  try {
    if (/^(playsave|playbook):/i.test(trimmed)) {
      const u = new URL(trimmed);
      if (!SCHEMES.has((u.protocol.replace(":", "")).toLowerCase())) return null;
      const path = [u.hostname, u.pathname.replace(/^\/+/, "")].filter(Boolean).join("/");
      return fromPath(path, u.searchParams);
    }

    if (/^https?:/i.test(trimmed)) {
      const u = new URL(trimmed);
      const joinTok = u.searchParams.get("join");
      if (joinTok) return { kind: "join", token: joinTok.trim() };
      const pb = u.searchParams.get("pb") || u.searchParams.get("deep");
      if (pb) return parsePlaySaveLink(pb.startsWith("playsave:") || pb.startsWith("playbook:") ? pb : `playsave://${pb.replace(/^\/+/, "")}`);
      const hash = u.hash.replace(/^#/, "");
      if (hash) return parsePlaySaveLink(hash.startsWith("/") ? hash : `/${hash}`);
      return null;
    }

    if (trimmed.startsWith("#")) {
      const inner = trimmed.slice(1);
      return parsePlaySaveLink(inner.startsWith("/") ? inner : `/${inner}`);
    }

    if (trimmed.startsWith("?")) {
      const params = new URLSearchParams(trimmed.slice(1));
      const joinTok = params.get("join");
      if (joinTok) return { kind: "join", token: joinTok.trim() };
      const pb = params.get("pb") || params.get("deep");
      if (pb) return parsePlaySaveLink(pb);
      return null;
    }

    if (trimmed.startsWith("/")) {
      const [path, query] = trimmed.split("?");
      return fromPath(path, new URLSearchParams(query || ""));
    }
  } catch {
    return null;
  }
  return null;
}

/** Hash the web app should use when the shell forwards a deep link without JS. */
export function webHashForDeepLink(link: DeepLink): string {
  switch (link.kind) {
    case "clip": return `#/clip/${encodeURIComponent(link.playId)}`;
    case "playbook": return "#/playbook";
    case "liked": return "#/liked";
    case "profile": return "#/profile";
    case "feed": return "#/feed";
    case "import": {
      const q = link.url ? `?url=${encodeURIComponent(link.url)}` : "";
      return `#/import${q}`;
    }
    case "paste": {
      const q = link.url ? `?url=${encodeURIComponent(link.url)}` : "";
      return `#/paste${q}`;
    }
    case "category": return `#/category/${encodeURIComponent(link.catId)}`;
    case "join": return `#/join/${encodeURIComponent(link.token)}`;
    case "search": {
      const q = link.query ? `?q=${encodeURIComponent(link.query)}` : "";
      return `#/search${q}`;
    }
  }
}
