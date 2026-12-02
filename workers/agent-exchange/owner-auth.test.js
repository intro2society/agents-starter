import test from "node:test";
import assert from "node:assert/strict";
import { verifyOwnerIdentity } from "./owner-auth.js";

test("owner identity fails closed when Access configuration is missing", async () => {
  const request = new Request("https://example.test/api/owner/agents");
  assert.equal(await verifyOwnerIdentity(request, {}), null);
});

test("owner identity fails closed without a signed Access assertion", async () => {
  const request = new Request("https://example.test/api/owner/agents");
  assert.equal(await verifyOwnerIdentity(request, {
    CF_ACCESS_TEAM_DOMAIN: "intro2society.cloudflareaccess.com",
    CF_ACCESS_AUD: "configured-audience",
    OWNER_EMAILS: "owner@example.com"
  }), null);
});
