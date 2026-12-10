// deno test -A supabase/functions/verify-subscription/apple_jws_test.ts
import * as x509 from "npm:@peculiar/x509@1.12.3";
import { assert, assertEquals, assertRejects, assertThrows } from "jsr:@std/assert@1";
import { APPLE_ROOT_CA_G3_B64, JwsError, toSubscriptionTx, verifyAppleJws } from "./apple_jws.ts";

x509.cryptoProvider.set(crypto);
const alg = { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" } as const;
const NULL = new Uint8Array([5, 0]);
const day = 86_400_000;
const nb = new Date(Date.now() - 365 * day), na = new Date(Date.now() + 365 * day);

async function chain(opts: { leafOid?: boolean; interOid?: boolean } = {}) {
  const rootKeys = await crypto.subtle.generateKey(alg, true, ["sign", "verify"]);
  const root = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: "01", name: "CN=Test Root", notBefore: nb, notAfter: na, keys: rootKeys, signingAlgorithm: alg,
    extensions: [new x509.BasicConstraintsExtension(true, undefined, true)],
  });
  const interKeys = await crypto.subtle.generateKey(alg, true, ["sign", "verify"]);
  const inter = await x509.X509CertificateGenerator.create({
    serialNumber: "02", subject: "CN=Test WWDR", issuer: root.subject, notBefore: nb, notAfter: na,
    publicKey: interKeys.publicKey, signingKey: rootKeys.privateKey, signingAlgorithm: alg,
    extensions: [new x509.BasicConstraintsExtension(true, 0, true),
      ...(opts.interOid === false ? [] : [new x509.Extension("1.2.840.113635.100.6.2.1", false, NULL)])],
  });
  const leafKeys = await crypto.subtle.generateKey(alg, true, ["sign", "verify"]);
  const leaf = await x509.X509CertificateGenerator.create({
    serialNumber: "03", subject: "CN=Test Signer", issuer: inter.subject, notBefore: nb, notAfter: na,
    publicKey: leafKeys.publicKey, signingKey: interKeys.privateKey, signingAlgorithm: alg,
    extensions: opts.leafOid === false ? [] : [new x509.Extension("1.2.840.113635.100.6.11.1", false, NULL)],
  });
  return { root, inter, leaf, leafKeys, interKeys, rootKeys };
}

const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const der = (c: x509.X509Certificate) => btoa(String.fromCharCode(...new Uint8Array(c.rawData)));

async function sign(payload: unknown, c: Awaited<ReturnType<typeof chain>>, x5c = [c.leaf, c.inter, c.root], key = c.leafKeys.privateKey) {
  const enc = new TextEncoder();
  const h = b64u(enc.encode(JSON.stringify({ alg: "ES256", x5c: x5c.map(der) })));
  const p = b64u(enc.encode(JSON.stringify(payload)));
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(h + "." + p)));
  return `${h}.${p}.${b64u(sig)}`;
}

const tx = (o: Record<string, unknown> = {}) => ({
  transactionId: "2000000111", originalTransactionId: "2000000100", bundleId: "com.wymas.Playbook",
  productId: "com.wymas.Playbook.sub.individual.annual", purchaseDate: Date.now() - day,
  expiresDate: Date.now() + 364 * day, type: "Auto-Renewable Subscription", environment: "Production",
  signedDate: Date.now(), ...o,
});
const rootsOf = (c: Awaited<ReturnType<typeof chain>>) => ({ rootsDer: [new Uint8Array(c.root.rawData)] });

Deno.test("valid chain + signature verifies and maps to a subscription", async () => {
  const c = await chain();
  const p = await verifyAppleJws(await sign(tx(), c), rootsOf(c));
  const s = toSubscriptionTx(p);
  assertEquals(s.originalTransactionId, "2000000100");
  assertEquals(s.revokedAt, null);
});

Deno.test("default trust is Apple Root CA - G3 only (test chain rejected)", async () => {
  const c = await chain();
  const jws = await sign(tx(), c);
  await assertRejects(() => verifyAppleJws(jws), JwsError, "untrusted root");
});

Deno.test("pinned Apple root has the published SHA-256 fingerprint", async () => {
  const bytes = Uint8Array.from(atob(APPLE_ROOT_CA_G3_B64), (ch) => ch.charCodeAt(0));
  const h = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))).map((b) => b.toString(16).padStart(2, "0")).join("");
  assertEquals(h, "63343abfb89a6a03ebb57e9b3f5fa7be7c4f5c756f3017b3a8c488c3653e9179");
  assert(new x509.X509Certificate(bytes).subject.includes("Apple Root CA - G3"));
});

Deno.test("tampered payload fails", async () => {
  const c = await chain();
  const [h, , s] = (await sign(tx(), c)).split(".");
  const forged = b64u(new TextEncoder().encode(JSON.stringify(tx({ expiresDate: Date.now() + 9e12 }))));
  await assertRejects(() => verifyAppleJws(`${h}.${forged}.${s}`, rootsOf(c)), JwsError, "JWS signature invalid");
});

Deno.test("self-made signer presenting the pinned root fails the chain check", async () => {
  const real = await chain(), fake = await chain();
  // Attacker's own leaf+intermediate, but the trusted root bytes in x5c[2].
  const jws = await sign(tx(), fake, [fake.leaf, fake.inter, real.root]);
  await assertRejects(() => verifyAppleJws(jws, rootsOf(real)), JwsError, "chain");
});

Deno.test("signature by a key other than the leaf fails", async () => {
  const c = await chain();
  const jws = await sign(tx(), c, undefined, c.interKeys.privateKey);
  await assertRejects(() => verifyAppleJws(jws, rootsOf(c)), JwsError, "JWS signature invalid");
});

Deno.test("missing Apple marker OIDs fail", async () => {
  const a = await chain({ leafOid: false });
  await assertRejects(async () => verifyAppleJws(await sign(tx(), a), rootsOf(a)), JwsError, "leaf");
  const b = await chain({ interOid: false });
  await assertRejects(async () => verifyAppleJws(await sign(tx(), b), rootsOf(b)), JwsError, "intermediate");
});

Deno.test("signedDate outside certificate validity fails", async () => {
  const c = await chain();
  await assertRejects(async () => verifyAppleJws(await sign(tx({ signedDate: Date.now() + 2 * 365 * day }), c), rootsOf(c)), JwsError, "not valid");
});

Deno.test("garbage and alg:none are rejected", async () => {
  await assertRejects(() => verifyAppleJws("a.b"), JwsError);
  const none = b64u(new TextEncoder().encode(JSON.stringify({ alg: "none" })));
  await assertRejects(() => verifyAppleJws(`${none}.${none}.${none}`), JwsError, "alg");
});

Deno.test("transaction checks: bundle, product, environment, subscription", () => {
  assertThrows(() => toSubscriptionTx(tx({ bundleId: "com.other.app" })), JwsError, "bundleId");
  assertThrows(() => toSubscriptionTx(tx({ productId: "com.wymas.Playbook.coins" })), JwsError, "productId");
  assertThrows(() => toSubscriptionTx(tx({ environment: "Xcode" })), JwsError, "environment");
  assertThrows(() => toSubscriptionTx(tx({ expiresDate: undefined })), JwsError, "subscription");
  assertEquals(toSubscriptionTx(tx({ environment: "Sandbox", revocationDate: 1 })).revokedAt, new Date(1).toISOString());
});

Deno.test("both function folders ship the identical verifier", async () => {
  const a = await Deno.readTextFile(new URL("./apple_jws.ts", import.meta.url));
  const b = await Deno.readTextFile(new URL("../app-store-notifications/apple_jws.ts", import.meta.url));
  assertEquals(a, b);
});
