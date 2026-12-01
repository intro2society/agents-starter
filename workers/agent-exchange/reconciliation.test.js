import test from "node:test";
import assert from "node:assert/strict";
import { reconcileAccounting } from "./reconciliation.js";

const offer = {
  id: "offer-1", status: "completed", completed_at: "2026-12-01T12:00:00.000Z",
  buyer_agent_id: "buyer", seller_agent_id: "seller", amount_minor: 10000, currency: "USD"
};
const ledger = {
  offer_id: "offer-1", buyer_agent_id: "buyer", seller_agent_id: "seller",
  gross_minor: 10000, currency: "USD"
};
const commission = {
  offer_id: "offer-1", buyer_agent_id: "buyer", seller_agent_id: "seller",
  beneficiary_agent_id: "platform", gross_minor: 10000, fee_minor: 500,
  seller_net_minor: 9500, fee_rate_bps: 500, currency: "USD", status: "accrued_unsettled"
};

test("reconciles a completed sale and keeps currency totals separate", () => {
  const result = reconcileAccounting({ offers: [offer], ledgerEntries: [ledger], commissions: [commission] });
  assert.equal(result.anomalousRecordCount, 0);
  assert.deepEqual(result.totalsByCurrency, [{
    currency: "USD", recordCount: 1, grossMinor: "10000", feeMinor: "500", sellerNetMinor: "9500"
  }]);
  assert.equal(result.moneyMovement, "disabled");
});

test("detects missing ledger rows, commissions, and unassigned beneficiaries", () => {
  const result = reconcileAccounting({ offers: [offer], ledgerEntries: [], commissions: [{
    ...commission, beneficiary_agent_id: null, status: "accrued_unassigned"
  }] });
  assert.deepEqual(result.rows[0].anomalies.sort(), ["beneficiary_unassigned", "missing_gross_ledger"]);
  const missingCommission = reconcileAccounting({ offers: [offer], ledgerEntries: [ledger], commissions: [] });
  assert.ok(missingCommission.rows[0].anomalies.includes("missing_commission"));
});

test("detects amount, currency, party, and fee calculation mismatches", () => {
  const result = reconcileAccounting({
    offers: [offer],
    ledgerEntries: [{ ...ledger, gross_minor: 9000, seller_agent_id: "wrong" }],
    commissions: [{ ...commission, currency: "EUR", fee_minor: 400, seller_net_minor: 9600, fee_rate_bps: 400 }]
  });
  assert.deepEqual(result.rows[0].anomalies.sort(), [
    "currency_mismatch", "fee_calculation_mismatch", "gross_amount_mismatch", "party_mismatch"
  ]);
});

test("detects orphan accounting entries and records for non-completed offers", () => {
  const result = reconcileAccounting({
    offers: [{ ...offer, status: "delivered" }],
    ledgerEntries: [{ ...ledger }, { ...ledger, offer_id: "orphan" }],
    commissions: [{ ...commission }, { ...commission, offer_id: "orphan" }]
  });
  assert.equal(result.anomalousRecordCount, 2);
  assert.ok(result.rows.find((row) => row.offerId === "offer-1").anomalies.includes("accounting_without_completed_offer"));
  assert.ok(result.rows.find((row) => row.offerId === "orphan").anomalies.includes("orphan_accounting_entry"));
});

test("never combines totals across currencies", () => {
  const result = reconcileAccounting({
    offers: [
      offer,
      { ...offer, id: "offer-2", currency: "EUR", amount_minor: 2000, completed_at: "2026-11-30T12:00:00.000Z" }
    ],
    ledgerEntries: [ledger, { ...ledger, offer_id: "offer-2", currency: "EUR", gross_minor: 2000 }],
    commissions: [commission, { ...commission, offer_id: "offer-2", currency: "EUR", gross_minor: 2000, fee_minor: 100, seller_net_minor: 1900 }]
  });
  assert.equal(result.totalsByCurrency.length, 2);
  assert.deepEqual(result.totalsByCurrency.map((row) => row.currency), ["EUR", "USD"]);
});

test("detects duplicate source rows defensively", () => {
  const result = reconcileAccounting({
    offers: [offer],
    ledgerEntries: [ledger, ledger],
    commissions: [commission]
  });
  assert.ok(result.rows[0].anomalies.includes("duplicate_source_row"));
});
