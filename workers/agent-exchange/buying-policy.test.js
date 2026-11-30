import test from "node:test";
import assert from "node:assert/strict";
import { evaluatePurchaseInvestment } from "./buying-policy.js";

const now = Date.parse("2026-11-30T12:00:00.000Z");
const comparableSales = [12000, 12500, 13000].map((salePriceMinor, i) => ({
  completed: true,
  salePriceMinor,
  soldAt: `2026-11-${String(20 + i).padStart(2, "0")}T12:00:00.000Z`,
  evidenceUrl: `https://market.example/sales/${i + 1}`
}));

test("resale case includes all acquisition costs and applies a conservative haircut", () => {
  const result = evaluatePurchaseInvestment({
    purpose: "resale",
    currency: "USD",
    purchasePriceMinor: 8000,
    platformFeeMinor: 200,
    shippingMinor: 500,
    taxMinor: 400,
    expectedHoldingDays: 30,
    comparableSales
  }, { now });
  assert.equal(result.landedCostMinor, 9100);
  assert.equal(result.projectedProceedsMinor, 11250);
  assert.equal(result.projectedNetProfitMinor, 2150);
  assert.equal(result.eligible, true);
  assert.equal(result.execution, "disabled");
});

test("rejects asking prices or incomplete sales as market evidence", () => {
  assert.throws(() => evaluatePurchaseInvestment({
    purpose: "resale", currency: "USD", purchasePriceMinor: 1000,
    expectedHoldingDays: 10,
    comparableSales: comparableSales.map((sale, i) => ({ ...sale, completed: i !== 0 }))
  }, { now }), /completed sale/);
});

test("rejects stale or non-HTTPS comparable evidence", () => {
  const stale = comparableSales.map((sale) => ({ ...sale, soldAt: "2026-09-01T00:00:00.000Z" }));
  assert.throws(() => evaluatePurchaseInvestment({
    purpose: "resale", currency: "USD", purchasePriceMinor: 1000,
    expectedHoldingDays: 10, comparableSales: stale
  }, { now }), /older than 30 days/);
  const unsafe = comparableSales.map((sale) => ({ ...sale, evidenceUrl: "http://market.example/sale" }));
  assert.throws(() => evaluatePurchaseInvestment({
    purpose: "resale", currency: "USD", purchasePriceMinor: 1000,
    expectedHoldingDays: 10, comparableSales: unsafe
  }, { now }), /HTTPS/);
});

test("rejects agent-supplied reimbursement verification flags", () => {
  assert.throws(() => evaluatePurchaseInvestment({
    purpose: "documented_reimbursement", currency: "USD", purchasePriceMinor: 1000,
    itemId: "item-123",
    reimbursement: {
      evidenceId: "claim-1", verified: true, enforceable: true,
      counterparty: "Someone", amountMinor: 2000,
      dueAt: "2026-12-20T00:00:00.000Z",
      evidenceUrl: "https://example.com/terms"
    }
  }, { now }), /server-verified/);
});

test("accepts reimbursement only from a matching server-verified record and clears both thresholds", () => {
  const result = evaluatePurchaseInvestment({
    purpose: "documented_reimbursement",
    currency: "USD",
    purchasePriceMinor: 10000,
    shippingMinor: 500,
    itemId: "item-123",
    reimbursement: { evidenceId: "verified-claim-123" }
  }, {
    now,
    verifiedReimbursement: {
      evidenceId: "verified-claim-123",
      itemId: "item-123",
      currency: "USD",
      verified: true,
      enforceable: true,
      counterparty: "Verified Buyback Co.",
      amountMinor: 12000,
      dueAt: "2026-12-20T00:00:00.000Z",
      evidenceUrl: "https://contracts.example/agreement/123"
    }
  });
  assert.equal(result.eligible, true);
  assert.equal(result.projectedNetProfitMinor, 1500);
  assert.equal(result.projectedReturnBps, 1428);
});

test("rejects a verified reimbursement record bound to a different item", () => {
  assert.throws(() => evaluatePurchaseInvestment({
    purpose: "documented_reimbursement",
    currency: "USD",
    purchasePriceMinor: 10000,
    itemId: "item-requested",
    reimbursement: { evidenceId: "verified-claim-123" }
  }, {
    now,
    verifiedReimbursement: {
      evidenceId: "verified-claim-123",
      itemId: "different-item",
      currency: "USD",
      verified: true,
      enforceable: true,
      counterparty: "Verified Buyback Co.",
      amountMinor: 12000,
      dueAt: "2026-12-20T00:00:00.000Z",
      evidenceUrl: "https://contracts.example/agreement/123"
    }
  }), /bound to this item and currency/);
});

test("fails closed when projected return is too small or holding period too long", () => {
  const weak = evaluatePurchaseInvestment({
    purpose: "resale", currency: "USD", purchasePriceMinor: 11000,
    expectedHoldingDays: 30, comparableSales
  }, { now });
  assert.equal(weak.eligible, false);
  const longHold = evaluatePurchaseInvestment({
    purpose: "resale", currency: "USD", purchasePriceMinor: 8000,
    expectedHoldingDays: 120, comparableSales
  }, { now });
  assert.equal(longHold.eligible, false);
});

test("rejects fractional or invalid monetary values", () => {
  assert.throws(() => evaluatePurchaseInvestment({
    purpose: "resale", currency: "USD", purchasePriceMinor: 12.5,
    expectedHoldingDays: 10, comparableSales
  }, { now }), /safe integer/);
});
