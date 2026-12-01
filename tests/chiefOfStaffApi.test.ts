import test from "node:test";
import assert from "node:assert/strict";
import { handleChiefOfStaffApiRequest } from "../src/chiefOfStaffApi.ts";

const env = {
  ChiefOfStaffStore: { idFromName: () => "singleton", get: () => ({ fetch: async () => Response.json({ ok: true }) }) },
  CHIEF_OF_STAFF_ACCESS_AUD: "audience",
  CHIEF_OF_STAFF_ADMIN_EMAILS: "admin@example.org",
  CHIEF_OF_STAFF_ACCESS_ISSUER: "https://intro2society.cloudflareaccess.com"
} as unknown as Env;

test("Chief of Staff API does not handle unrelated routes", async () => {
  assert.equal(await handleChiefOfStaffApiRequest(new Request("https://example.org/api/health"), env), null);
});

test("Chief of Staff API fails closed when Access audience is missing", async () => {
  const response = await handleChiefOfStaffApiRequest(
    new Request("https://example.org/api/chief-of-staff/tasks"),
    { ...env, CHIEF_OF_STAFF_ACCESS_AUD: undefined } as unknown as Env
  );
  assert.equal(response?.status, 503);
});

test("Chief of Staff API rejects requests without a signed Access assertion", async () => {
  const response = await handleChiefOfStaffApiRequest(
    new Request("https://example.org/api/chief-of-staff/tasks"),
    env
  );
  assert.equal(response?.status, 401);
});

test("Chief of Staff API rejects unsupported methods", async () => {
  const response = await handleChiefOfStaffApiRequest(
    new Request("https://example.org/api/chief-of-staff/tasks", { method: "DELETE" }),
    env
  );
  assert.equal(response?.status, 405);
});
