import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import test from "node:test";
import { verifyAccessIdentity } from "./owner-auth.js";

const b64 = (value) => Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url");

test("Cloudflare Access identity requires a valid signed JWT, issuer, audience and time window", async () => {
  const pair = await webcrypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  );
  const jwk = await webcrypto.subtle.exportKey("jwk", pair.publicKey);
  jwk.kid = "test-key";
  jwk.use = "sig";
  const issuer = "https://intro2society.cloudflareaccess.com";
  const header = b64({ alg: "RS256", kid: "test-key", typ: "JWT" });
  const claims = b64({ iss: issuer, aud: ["test-audience"], sub: "owner-subject", email: "owner@example.com", name: "Owner", exp: Math.floor(Date.now()/1000)+300, iat: Math.floor(Date.now()/1000) });
  const signingInput = `${header}.${claims}`;
  const signature = await webcrypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(signingInput));
  const token = `${signingInput}.${Buffer.from(signature).toString("base64url")}`;
  const request = new Request("https://theintro2society.org/exchange/owner", { headers: { "cf-access-jwt-assertion": token } });
  const fetcher = async () => new Response(JSON.stringify({ keys: [jwk] }), { headers: { "content-type": "application/json" } });
  const identity = await verifyAccessIdentity(request, { ACCESS_ISSUER: issuer, ACCESS_AUD: "test-audience" }, fetcher);
  assert.deepEqual(identity, { subject: "owner-subject", email: "owner@example.com", name: "Owner" });
  assert.equal(await verifyAccessIdentity(request, { ACCESS_ISSUER: issuer, ACCESS_AUD: "wrong-audience" }, fetcher), null);
  assert.equal(await verifyAccessIdentity(new Request("https://theintro2society.org/exchange/owner"), { ACCESS_ISSUER: issuer, ACCESS_AUD: "test-audience" }, fetcher), null);
});

test("Cloudflare Access verification fails closed if issuer or audience is not configured", async () => {
  const request = new Request("https://theintro2society.org/exchange/owner");
  assert.equal(await verifyAccessIdentity(request, {}, async () => { throw new Error("must not fetch"); }), null);
});
