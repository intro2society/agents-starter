import test from "node:test";
import assert from "node:assert/strict";
import { createAdminPage } from "./admin.js";

test("admin console supports pending agents, approvals, and fee beneficiary", () => {
  const html = createAdminPage();
  assert.match(html, /\/api\/admin\/agents\/pending/);
  assert.match(html, /\/api\/admin\/approvals/);
  assert.match(html, /\/api\/admin\/platform-fee\/beneficiary/);
  assert.match(html, /\/api\/admin\/commissions/);
});

test("admin token is memory-only and never persisted in browser storage", () => {
  const html = createAdminPage();
  assert.match(html, /let adminToken=""/);
  assert.match(html, /adminToken=""/);
  assert.doesNotMatch(html, /localStorage|sessionStorage|document\.cookie/);
  assert.match(html, /Token remains in memory only/);
});

test("admin console renders untrusted values using textContent", () => {
  const html = createAdminPage();
  assert.match(html, /textContent/);
  assert.doesNotMatch(html, /innerHTML/);
});

test("admin console requires typed confirmation before assigning the commission beneficiary", () => {
  const html = createAdminPage();
  assert.match(html, /ASSIGN 5% COMMISSION/);
  assert.match(html, /ALL currently unassigned historical 5% commission accruals/);
  assert.match(html, /previouslyUnassignedCommissionsAssigned/);
});
