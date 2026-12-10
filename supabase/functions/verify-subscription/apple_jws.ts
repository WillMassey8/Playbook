/**
 * Verify Apple-signed StoreKit 2 / App Store Server Notification JWS.
 *
 * Every JWS Apple issues (Transaction.jwsRepresentation, signedTransactionInfo,
 * signedRenewalInfo, signedPayload) is ES256-signed by a leaf certificate in
 * header.x5c, chained leaf -> "Apple Worldwide Developer Relations" intermediate
 * -> Apple Root CA - G3. We pin the root (bytes below, SHA-256
 * 63:34:3A:BF:B8:9A:6A:03:EB:B5:7E:9B:3F:5F:A7:BE:7C:4F:5C:75:6F:30:17:B3:A8:C4:88:C3:65:3E:91:79),
 * check both signatures in the chain, Apple's marker OIDs on the leaf and the
 * intermediate, validity at the JWS signedDate, then the JWS signature itself.
 * No App Store Connect key or other secret is needed.
 *
 * NOTE: this file is duplicated byte-for-byte in app-store-notifications/
 * (the Supabase MCP deploy uploads one function folder at a time);
 * verify-subscription/apple_jws_test.ts checks the copies match.
 */
import * as x509 from "npm:@peculiar/x509@1.12.3";

x509.cryptoProvider.set(crypto);

export const APPLE_ROOT_CA_G3_B64 =
  "MIICQzCCAcmgAwIBAgIILcX8iNLFS5UwCgYIKoZIzj0EAwMwZzEbMBkGA1UEAwwSQXBwbGUgUm9vdCBDQSAtIEczMSYwJAYDVQQLDB1BcHBsZSBDZXJ0aWZpY2F0aW9uIEF1dGhvcml0eTETMBEGA1UECgwKQXBwbGUgSW5jLjELMAkGA1UEBhMCVVMwHhcNMTQwNDMwMTgxOTA2WhcNMzkwNDMwMTgxOTA2WjBnMRswGQYDVQQDDBJBcHBsZSBSb290IENBIC0gRzMxJjAkBgNVBAsMHUFwcGxlIENlcnRpZmljYXRpb24gQXV0aG9yaXR5MRMwEQYDVQQKDApBcHBsZSBJbmMuMQswCQYDVQQGEwJVUzB2MBAGByqGSM49AgEGBSuBBAAiA2IABJjpLz1AcqTtkyJygRMc3RCV8cWjTnHcFBbZDuWmBSp3ZHtfTjjTuxxEtX/1H7YyYl3J6YRbTzBPEVoA/VhYDKX1DyxNB0cTddqXl5dvMVztK517IDvYuVTZXpmkOlEKMaNCMEAwHQYDVR0OBBYEFLuw3qFYM4iapIqZ3r6966/ayySrMA8GA1UdEwEB/wQFMAMBAf8wDgYDVR0PAQH/BAQDAgEGMAoGCCqGSM49BAMDA2gAMGUCMQCD6cHEFl4aXTQY2e3v9GwOAEZLuN+yRhHFD/3meoyhpmvOwgPUnPWTxnS4at+qIxUCMG1mihDK1A3UT82NQz60imOlM27jbdoXt2QfyFMm+YhidDkLF1vLUagM6BgD56KyKA==";

export const BUNDLE_ID = "com.wymas.Playbook";
export const PRODUCT_IDS = [
  "com.wymas.Playbook.sub.individual.weekly",
  "com.wymas.Playbook.sub.individual.annual",
];
/** Production = App Store; Sandbox = TestFlight and App Review. */
export const ALLOWED_ENVIRONMENTS = ["Production", "Sandbox"];

const LEAF_OID = "1.2.840.113635.100.6.11.1";
const INTERMEDIATE_OID = "1.2.840.113635.100.6.2.1";

export class JwsError extends Error {}

function b64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const s = b64.replace(/-/g, "+").replace(/_/g, "/");
  const padded = s + "=".repeat((4 - (s.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function parseJsonSegment(seg: string): Record<string, unknown> {
  try {
    const v = JSON.parse(new TextDecoder().decode(b64ToBytes(seg)));
    if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error();
    return v as Record<string, unknown>;
  } catch {
    throw new JwsError("malformed JWS segment");
  }
}

export type VerifyOptions = {
  /** DER bytes of trusted roots. Defaults to Apple Root CA - G3. Tests only. */
  rootsDer?: Uint8Array[];
};

const DEFAULT_ROOTS = [b64ToBytes(APPLE_ROOT_CA_G3_B64)];

/** Returns the verified payload, or throws JwsError. */
export async function verifyAppleJws(jws: string, opts: VerifyOptions = {}): Promise<Record<string, unknown>> {
  if (typeof jws !== "string" || jws.length > 64_000) throw new JwsError("bad JWS");
  const parts = jws.split(".");
  if (parts.length !== 3 || parts.some((p) => !p || !/^[A-Za-z0-9_-]+$/.test(p))) throw new JwsError("bad JWS");
  const header = parseJsonSegment(parts[0]);
  if (header.alg !== "ES256") throw new JwsError("unexpected alg");
  const x5c = header.x5c;
  if (!Array.isArray(x5c) || x5c.length !== 3 || !x5c.every((c) => typeof c === "string")) {
    throw new JwsError("x5c must hold 3 certificates");
  }
  const payload = parseJsonSegment(parts[1]);

  let leaf: x509.X509Certificate, inter: x509.X509Certificate, root: x509.X509Certificate;
  const ders = (x5c as string[]).map(b64ToBytes);
  try {
    [leaf, inter, root] = ders.map((d) => new x509.X509Certificate(d));
  } catch {
    throw new JwsError("unparseable certificate");
  }
  const roots = opts.rootsDer ?? DEFAULT_ROOTS;
  if (!roots.some((r) => sameBytes(r, ders[2]))) throw new JwsError("untrusted root");

  // Validity at the time Apple signed this JWS (what Apple's own libraries do offline).
  const signedMs = typeof payload.signedDate === "number" ? payload.signedDate : Date.now();
  const at = new Date(signedMs);
  for (const c of [leaf, inter, root]) {
    if (at < c.notBefore || at > c.notAfter) throw new JwsError("certificate not valid at signedDate");
  }
  if (!leaf.getExtension(LEAF_OID)) throw new JwsError("leaf is not an App Store receipt signer");
  if (!inter.getExtension(INTERMEDIATE_OID)) throw new JwsError("intermediate is not Apple WWDR");
  const bc = inter.getExtension(x509.BasicConstraintsExtension);
  if (!bc || !bc.ca) throw new JwsError("intermediate is not a CA");

  const chainOk =
    (await leaf.verify({ publicKey: inter.publicKey, signatureOnly: true })) &&
    (await inter.verify({ publicKey: root.publicKey, signatureOnly: true }));
  if (!chainOk) throw new JwsError("certificate chain signature invalid");

  const key = await crypto.subtle.importKey(
    "spki",
    leaf.publicKey.rawData,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"],
  );
  const sig = b64ToBytes(parts[2]);
  if (sig.length !== 64) throw new JwsError("bad signature length");
  const ok = await crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    sig,
    new TextEncoder().encode(parts[0] + "." + parts[1]),
  );
  if (!ok) throw new JwsError("JWS signature invalid");
  return payload;
}

export type SubscriptionTx = {
  originalTransactionId: string;
  transactionId: string;
  productId: string;
  environment: string;
  purchasedAt: string | null;
  expiresAt: string;
  revokedAt: string | null;
};

/** Checks a verified JWSTransactionDecodedPayload belongs to this app's subscriptions. */
export function toSubscriptionTx(p: Record<string, unknown>): SubscriptionTx {
  if (p.bundleId !== BUNDLE_ID) throw new JwsError("wrong bundleId");
  if (typeof p.productId !== "string" || !PRODUCT_IDS.includes(p.productId)) throw new JwsError("unknown productId");
  if (typeof p.environment !== "string" || !ALLOWED_ENVIRONMENTS.includes(p.environment)) {
    throw new JwsError("environment not allowed");
  }
  if (typeof p.originalTransactionId !== "string" || !p.originalTransactionId) throw new JwsError("no originalTransactionId");
  if (typeof p.transactionId !== "string" || !p.transactionId) throw new JwsError("no transactionId");
  if (typeof p.expiresDate !== "number") throw new JwsError("not a subscription transaction");
  const iso = (v: unknown) => (typeof v === "number" ? new Date(v).toISOString() : null);
  return {
    originalTransactionId: p.originalTransactionId,
    transactionId: p.transactionId,
    productId: p.productId,
    environment: p.environment,
    purchasedAt: iso(p.purchaseDate),
    expiresAt: new Date(p.expiresDate).toISOString(),
    revokedAt: iso(p.revocationDate),
  };
}
