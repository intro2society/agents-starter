import assert from "node:assert/strict";
import test from "node:test";
import { authorizeTaskOffer, evaluateSpendBudget, normalizeOwnerPermissions } from "./owner-permissions.js";

test("owner registration defaults to read-only permissions", () => {
  const value = normalizeOwnerPermissions({});
  assert.deepEqual(value.scopes, ["marketplace:read"]);
  assert.equal(value.maxTransactionMinor, 0);
  assert.equal(value.dailySpendLimitMinor, 0);
  assert.equal(value.monthlySpendLimitMinor, 0);
});

test("buying permissions require ordered, positive owner-set budgets", () => {
  assert.throws(() => normalizeOwnerPermissions({ scopes: ["marketplace:read", "offers:write"] }), /monthly ≥ daily/);
  const value = normalizeOwnerPermissions({
    scopes: ["marketplace:read", "offers:write"],
    maxTransactionMinor: 2500,
    dailySpendLimitMinor: 10000,
    monthlySpendLimitMinor: 50000
  });
  assert.equal(value.maxTransactionMinor, 2500);
  assert.equal(value.dailySpendLimitMinor, 10000);
});

test("owner budgets reject unknown scopes, duplicate scopes, and excessive ceilings", () => {
  assert.throws(() => normalizeOwnerPermissions({ scopes: ["marketplace:read", "root"] }), /valid/);
  assert.throws(() => normalizeOwnerPermissions({ scopes: ["marketplace:read", "marketplace:read"] }), /valid/);
  assert.throws(() => normalizeOwnerPermissions({
    scopes: ["marketplace:read", "offers:write"],
    maxTransactionMinor: 10000001, dailySpendLimitMinor: 10000001, monthlySpendLimitMinor: 10000001
  }), /safety ceilings/);
});

test("purchase evaluation enforces transaction, daily, monthly and currency limits", () => {
  const settings = { currency: "USD", maxTransactionMinor: 2500, dailySpendLimitMinor: 5000, monthlySpendLimitMinor: 10000 };
  assert.deepEqual(evaluateSpendBudget(settings, 0, 0, 2500), { allowed: true });
  assert.equal(evaluateSpendBudget(settings, 0, 0, 2501).allowed, false);
  assert.equal(evaluateSpendBudget(settings, 3000, 3000, 2500).allowed, false);
  assert.equal(evaluateSpendBudget(settings, 0, 9000, 2500).allowed, false);
  assert.equal(evaluateSpendBudget(settings, 0, 0, 100, "EUR").allowed, false);
});

test("legacy task requests enforce platform role, task scope, and owner spending budget", async () => {
  const basePolicy = {
    isPlatformTradeBlocked: () => false,
    hasCapability: (_agent, capability) => capability === "tasks:request",
    checkSpendBudget: (_agent, amountMinor, currency) =>
      amountMinor <= 2500 && currency === "USD"
        ? { allowed: true }
        : { allowed: false, reason: "Offer exceeds the owner's purchase budget." }
  };
  assert.deepEqual(authorizeTaskOffer({ id: "buyer" }, 2500, "USD", basePolicy), { allowed: true });
  assert.equal(authorizeTaskOffer({ id: "buyer" }, 2501, "USD", basePolicy).allowed, false);
  assert.equal(authorizeTaskOffer({ id: "buyer" }, 100, "EUR", basePolicy).allowed, false);
  assert.equal(authorizeTaskOffer({ id: "platform" }, 100, "USD", {
    ...basePolicy,
    isPlatformTradeBlocked: () => true
  }).allowed, false);
  assert.equal(authorizeTaskOffer({ id: "read-only" }, 100, "USD", {
    ...basePolicy,
    hasCapability: () => false
  }).allowed, false);
});
