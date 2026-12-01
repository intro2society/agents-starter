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


test("admin console previews beneficiary identity and historical amounts before typed confirmation", () => {
  const html = createAdminPage();
  assert.match(html, /beneficiary-preview\?agentId=/);
  assert.match(html, /PREVIEW ONLY/);
  assert.match(html, /Amounts by currency/);
  assert.match(html, /Verify the agent identity/);
  assert.match(html, /ASSIGN 5% COMMISSION/);
});

test("admin console displays the beneficiary assignment audit history", () => {
  const html = createAdminPage();
  assert.match(html, /\/api\/admin\/platform-fee\/audit/);
  assert.match(html, /Beneficiary assignment audit/);
  assert.match(html, /does not represent a payment/);
});

test("admin console binds the beneficiary audit response before rendering it", () => {
  const html = createAdminPage();
  assert.match(
    html,
    /const \\[agents,approvals,fee,active,commissions,reconciliation,audit\\]=await Promise\\.all\\(\\[/
  );
  assert.match(html, /api\\("\\/api\\/admin\\/platform-fee\\/audit\\?limit=20&offset=0"\\)/);
});
