import test from "node:test";
import assert from "node:assert/strict";
import { analyzeCommissionEntry } from "./reconciliation.js";

const valid = {
  offerId: "offer-1",
  offerGrossMinor: 2500,
  offerCurrency: "USD",
  ledgerGrossMinor: 2500,
  ledgerCurrency: "USD",
  feeMinor: 125,
  commissionGrossMinor: 2500,
  commissionCurrency: "USD",
  feeRateBps: 500,
  sellerNetMinor: 2375,
  beneficiaryAgentId: "platform-agent",
  beneficiaryAgentStatus: "active",
  commissionStatus: "accrued_unsettled"
};

test("reconciliation accepts a matching completed offer and keeps payment state disabled", () => {
  const result = analyzeCommissionEntry(valid);
  assert.deepEqual(result.issues, []);
  assert.equal(result.accrualState, "accrued_unsettled");
  assert.equal(result.settlementState, "not_settled");
  assert.equal(result.paymentState, "not_paid");
});

test("reconciliation identifies missing gross ledger and commission rows", () => {
  const result = analyzeCommissionEntry({
    ...valid,
    ledgerGrossMinor: null,
    ledgerCurrency: null,
    feeMinor: null,
    commissionGrossMinor: null,
    commissionCurrency: null,
    commissionStatus: null
  });
  assert.deepEqual(result.issues, ["missing_ledger", "missing_commission"]);
  assert.equal(result.accrualState, "missing");
});

test("reconciliation detects ledger and commission amount or currency mismatches", () => {
  const result = analyzeCommissionEntry({
    ...valid,
    ledgerGrossMinor: 2499,
    commissionCurrency: "EUR",
    feeMinor: 124
  });
  assert.deepEqual(result.issues, ["ledger_mismatch", "commission_mismatch"]);
});

test("reconciliation flags an unassigned beneficiary without implying payment", () => {
  const result = analyzeCommissionEntry({
    ...valid,
    beneficiaryAgentId: null,
    commissionStatus: "accrued_unassigned"
  });
  assert.deepEqual(result.issues, ["beneficiary_unassigned"]);
  assert.equal(result.paymentState, "not_paid");
});

test("reconciliation validates half-up rounding and the 95 percent seller net", () => {
  assert.deepEqual(analyzeCommissionEntry({
    ...valid,
    offerGrossMinor: 1999,
    ledgerGrossMinor: 1999,
    commissionGrossMinor: 1999,
    feeMinor: 100,
    sellerNetMinor: 1899
  }).issues, []);
  assert.ok(analyzeCommissionEntry({
    ...valid,
    sellerNetMinor: 2374
  }).issues.includes("commission_mismatch"));
});

test("reconciliation flags a beneficiary that is no longer an active agent", () => {
  const result = analyzeCommissionEntry({
    ...valid,
    beneficiaryAgentStatus: "suspended"
  });
  assert.deepEqual(result.issues, ["beneficiary_inactive"]);
});
