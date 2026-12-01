import test from "node:test";
import assert from "node:assert/strict";
import { handleChiefOfStaffApiRequest } from "../src/chiefOfStaffApi.ts";

const issuer = "https://intro2society.cloudflareaccess.com";
const audience = "audience";
const keys = await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: Uint8Array.from([1, 0, 1]), hash: "SHA-256" },
  true,
  ["sign", "verify"]
);
const jwk = await crypto.subtle.exportKey("jwk", keys.publicKey);
(jwk as JsonWebKey & { kid: string }).kid = "test-key";
const originalFetch = globalThis.fetch;
globalThis.fetch = (async () => Response.json({ keys: [jwk] })) as typeof fetch;

function encode(value: unknown): string {
  return btoa(JSON.stringify(value)).replaceAll("=", "").replaceAll("+", "-").replaceAll("/", "_");
}
async function accessToken(email: string, overrides: Record<string, unknown> = {}): Promise<string> {
  const header = encode({ alg: "RS256", kid: "test-key", typ: "JWT" });
  const now = Math.floor(Date.now() / 1000);
  const payload = encode({ iss: issuer, aud: [audience], exp: now + 300, nbf: now - 5, email, ...overrides });
  const signingInput = header + "." + payload;
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", keys.privateKey, new TextEncoder().encode(signingInput));
  const bytes = new Uint8Array(signature);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return signingInput + "." + btoa(binary).replaceAll("=", "").replaceAll("+", "-").replaceAll("/", "_");
}
function makeEnv() {
  return {
    ChiefOfStaffStore: {
      idFromName: () => "singleton",
      get: () => ({ fetch: async (request: Request) => Response.json({ ok: true, actor: request.headers.get("X-Organization-Actor") }) })
    },
    CHIEF_OF_STAFF_ACCESS_AUD: audience,
    CHIEF_OF_STAFF_ACCESS_ISSUER: issuer,
    CHIEF_OF_STAFF_ADMIN_EMAILS: "admin@example.org",
    CHIEF_OF_STAFF_OPERATOR_EMAILS: "operator@example.org",
    CHIEF_OF_STAFF_VIEWER_EMAILS: "viewer@example.org"
  } as unknown as Env;
}

test("Chief of Staff API does not handle unrelated routes", async () => {
  assert.equal(await handleChiefOfStaffApiRequest(new Request("https://example.org/api/health"), makeEnv()), null);
});

test("Chief of Staff API fails closed when Access audience is missing", async () => {
  const response = await handleChiefOfStaffApiRequest(
    new Request("https://example.org/api/chief-of-staff/tasks"),
    { ...makeEnv(), CHIEF_OF_STAFF_ACCESS_AUD: undefined } as unknown as Env
  );
  assert.equal(response?.status, 503);
});

test("Chief of Staff API rejects requests without a signed Access assertion", async () => {
  const response = await handleChiefOfStaffApiRequest(
    new Request("https://example.org/api/chief-of-staff/tasks"),
    makeEnv()
  );
  assert.equal(response?.status, 401);
});

test("viewer can read shared tasks", async () => {
  const token = await accessToken("viewer@example.org");
  const response = await handleChiefOfStaffApiRequest(
    new Request("https://example.org/api/chief-of-staff/tasks", {
      headers: {
        "Cf-Access-Jwt-Assertion": token,
        "X-Organization-Actor": "attacker@example.org"
      }
    }),
    makeEnv()
  );
  assert.equal(response?.status, 200);
  assert.equal((await response?.json() as { actor: string }).actor, "viewer@example.org");
});

test("viewer cannot create tasks", async () => {
  const token = await accessToken("viewer@example.org");
  const response = await handleChiefOfStaffApiRequest(
    new Request("https://example.org/api/chief-of-staff/tasks", { method: "POST", headers: { "Cf-Access-Jwt-Assertion": token, "Content-Type": "application/json" }, body: "{}" }),
    makeEnv()
  );
  assert.equal(response?.status, 403);
});

test("verified session endpoint returns the server-derived role", async () => {
  const token = await accessToken("admin@example.org");
  const response = await handleChiefOfStaffApiRequest(
    new Request("https://example.org/api/chief-of-staff/session", { headers: { "Cf-Access-Jwt-Assertion": token } }),
    makeEnv()
  );
  assert.equal(response?.status, 200);
  assert.deepEqual(await response?.json(), { role: "admin" });
});

test("viewer can read service health without receiving write access", async () => {
  let checkedUrl = "";
  let checkedSignal: AbortSignal | null = null;
  const env = makeEnv() as unknown as {
    INTRO2SOCIETY_HUB: { fetch: (input: RequestInfo | URL) => Promise<Response> };
  };
  env.INTRO2SOCIETY_HUB = {
    fetch: async (input) => {
      checkedUrl = input instanceof Request ? input.url : String(input);
      checkedSignal = input instanceof Request ? input.signal : null;
      return Response.json({
        ok: false,
        services: {
          agentStarter: { ok: true, status: 200 },
          probatePortal: { ok: false, status: 503 }
        }
      }, { status: 503 });
    }
  };
  const token = await accessToken("viewer@example.org");
  const response = await handleChiefOfStaffApiRequest(
    new Request("https://example.org/api/chief-of-staff/services", {
      headers: { "Cf-Access-Jwt-Assertion": token }
    }),
    env as unknown as Env
  );
  assert.equal(response?.status, 200);
  const payload = await response?.json() as { ok: boolean; services: Record<string, { ok: boolean; status: number }>; checkedAt: string };
  assert.equal(payload.ok, false);
  assert.equal(payload.services.probatePortal.status, 503);
  assert.ok(Number.isFinite(Date.parse(payload.checkedAt)));
  assert.equal(checkedUrl, "https://internal.invalid/__hub/check");
  assert.ok(checkedSignal instanceof AbortSignal, "health probe must carry a cancellation deadline");
});

test("service health endpoint fails closed when the hub binding is missing", async () => {
  const token = await accessToken("admin@example.org");
  const response = await handleChiefOfStaffApiRequest(
    new Request("https://example.org/api/chief-of-staff/services", {
      headers: { "Cf-Access-Jwt-Assertion": token }
    }),
    makeEnv()
  );
  assert.equal(response?.status, 503);
});

test("admin may submit an approval decision to the protected store", async () => {
  const token = await accessToken("admin@example.org");
  let forwarded = false;
  const env = makeEnv() as unknown as { ChiefOfStaffStore: { idFromName: () => string; get: () => { fetch: (request: Request) => Promise<Response> } } };
  env.ChiefOfStaffStore.get = () => ({ fetch: async (request: Request) => {
    forwarded = request.url.endsWith("/approvals/request-1/decision");
    return Response.json({ updated: true, executed: false });
  } });
  const response = await handleChiefOfStaffApiRequest(
    new Request("https://example.org/api/chief-of-staff/approvals/request-1/decision", { method: "POST", headers: { "Cf-Access-Jwt-Assertion": token, "Content-Type": "application/json" }, body: JSON.stringify({ decision: "approved", userConfirmation: "I CONFIRM THIS DECISION" }) }),
    env as unknown as Env
  );
  assert.equal(response?.status, 200);
  assert.equal(forwarded, true);
});

test("viewer can read the activity history without gaining write access", async () => {
  let forwardedPath = "";
  const env = makeEnv() as unknown as { ChiefOfStaffStore: { idFromName: () => string; get: () => { fetch: (request: Request) => Promise<Response> } } };
  env.ChiefOfStaffStore.get = () => ({ fetch: async (request: Request) => {
    forwardedPath = new URL(request.url).pathname;
    return Response.json({ activity: [] });
  } });
  const token = await accessToken("viewer@example.org");
  const response = await handleChiefOfStaffApiRequest(
    new Request("https://example.org/api/chief-of-staff/activity", { headers: { "Cf-Access-Jwt-Assertion": token } }),
    env as unknown as Env
  );
  assert.equal(response?.status, 200);
  assert.deepEqual(await response?.json(), { activity: [] });
  assert.equal(forwardedPath, "/activity");
});

test("operator cannot resolve approval decisions", async () => {
  const token = await accessToken("operator@example.org");
  const response = await handleChiefOfStaffApiRequest(
    new Request("https://example.org/api/chief-of-staff/approvals/request-1/decision", { method: "POST", headers: { "Cf-Access-Jwt-Assertion": token, "Content-Type": "application/json" }, body: "{}" }),
    makeEnv()
  );
  assert.equal(response?.status, 403);
});

test("unlisted identities are rejected", async () => {
  const token = await accessToken("outside@example.org");
  const response = await handleChiefOfStaffApiRequest(
    new Request("https://example.org/api/chief-of-staff/tasks", { headers: { "Cf-Access-Jwt-Assertion": token } }),
    makeEnv()
  );
  assert.equal(response?.status, 401);
});

test("unsupported methods are rejected", async () => {
  const response = await handleChiefOfStaffApiRequest(
    new Request("https://example.org/api/chief-of-staff/tasks", { method: "DELETE" }),
    makeEnv()
  );
  assert.equal(response?.status, 405);
});


test("Chief of Staff API enforces the body limit when Content-Length is absent", async () => {
  const token = await accessToken("operator@example.org");
  const response = await handleChiefOfStaffApiRequest(
    new Request("https://example.org/api/chief-of-staff/tasks", {
      method: "POST",
      headers: { "Cf-Access-Jwt-Assertion": token, "Content-Type": "application/json" },
      body: JSON.stringify({ title: "A".repeat(17_000), objective: "A valid objective", ownerRole: "research" })
    }),
    makeEnv()
  );
  assert.equal(response?.status, 413);
});

test("Chief of Staff API requires JSON for write requests", async () => {
  const token = await accessToken("operator@example.org");
  const response = await handleChiefOfStaffApiRequest(
    new Request("https://example.org/api/chief-of-staff/tasks", {
      method: "POST",
      headers: { "Cf-Access-Jwt-Assertion": token, "Content-Type": "text/plain" },
      body: "{}"
    }),
    makeEnv()
  );
  assert.equal(response?.status, 415);
});


test("Chief of Staff API rejects JSONP content types", async () => {
  const token = await accessToken("operator@example.org");
  const response = await handleChiefOfStaffApiRequest(
    new Request("https://example.org/api/chief-of-staff/tasks", {
      method: "POST",
      headers: { "Cf-Access-Jwt-Assertion": token, "Content-Type": "application/jsonp" },
      body: "{}"
    }),
    makeEnv()
  );
  assert.equal(response?.status, 415);
});

test("Chief of Staff API rejects non-decimal Content-Length values", async () => {
  const response = await handleChiefOfStaffApiRequest(
    new Request("https://example.org/api/chief-of-staff/tasks", {
      headers: { "Content-Length": "1e3" }
    }),
    makeEnv()
  );
  assert.equal(response?.status, 400);
});


test("Chief of Staff API rejects a validly signed token from the wrong issuer", async () => {
  const token = await accessToken("operator@example.org", { iss: "https://attacker.example" });
  const response = await handleChiefOfStaffApiRequest(
    new Request("https://example.org/api/chief-of-staff/tasks", { headers: { "Cf-Access-Jwt-Assertion": token } }),
    makeEnv()
  );
  assert.equal(response?.status, 401);
});

test("Chief of Staff API rejects a validly signed token for the wrong audience", async () => {
  const token = await accessToken("operator@example.org", { aud: ["another-application"] });
  const response = await handleChiefOfStaffApiRequest(
    new Request("https://example.org/api/chief-of-staff/tasks", { headers: { "Cf-Access-Jwt-Assertion": token } }),
    makeEnv()
  );
  assert.equal(response?.status, 401);
});

test("Chief of Staff API rejects a token with a tampered signature", async () => {
  const token = await accessToken("operator@example.org");
  const [header, payload, signature] = token.split(".");
  const replacement = signature[0] === "A" ? "B" : "A";
  const tamperedToken = [header, payload, replacement + signature.slice(1)].join(".");
  const response = await handleChiefOfStaffApiRequest(
    new Request("https://example.org/api/chief-of-staff/tasks", { headers: { "Cf-Access-Jwt-Assertion": tamperedToken } }),
    makeEnv()
  );
  assert.equal(response?.status, 401);
});

test.after(() => { globalThis.fetch = originalFetch; });
