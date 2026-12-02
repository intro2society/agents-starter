import assert from "node:assert/strict";
import test from "node:test";
import { createGrowthAdminPage } from "./admin-page.js";

test("growth console is noindex and calls only owner-protected APIs", () => {
  const html = createGrowthAdminPage();
  assert.match(html, /noindex,nofollow/);
  assert.match(html, /\/growth\/admin\/summary/);
  assert.match(html, /\/growth\/admin\/products/);
  assert.match(html, /rightsVerified/);
  assert.match(html, /securityScanPassed/);
});
