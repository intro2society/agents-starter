import test from "node:test";
import assert from "node:assert/strict";
import { normalizeComparableEvidence, mapAdminAttestedComparableEvidence } from "./investment-evidence.js";

const now = Date.parse("2026-12-02T12:00:00.000Z");
const valid = {
  itemFingerprint: "maker-model-condition-good",
  currency: "usd",
  salePriceMinor: 12500,
  soldAt: "2026-11-29T12:00:00.000Z",
  completed: true,
  evidenceUrl: "https://market.example/sales/123",
  sourceName: "Marketplace",
  sourceRecordId: "listing-123",
  notes: "Sold listing reviewed by administrator."
};

test("normalizes a reviewed completed sale for immutable evidence storage", () => {
  assert.deepEqual(normalizeComparableEvidence(valid, now), {
    itemFingerprint: valid.itemFingerprint,
    currency: "USD",
    salePriceMinor: 12500,
    soldAt: "2026-11-29T12:00:00.000Z",
    evidenceUrl: valid.evidenceUrl,
    sourceName: valid.sourceName,
    sourceRecordId: valid.sourceRecordId,
    notes: valid.notes
  });
});

test("rejects uncompleted, stale, and future-dated sales", () => {
  assert.throws(() => normalizeComparableEvidence({ ...valid, completed: false }, now), /completed sales/);
  assert.throws(() => normalizeComparableEvidence({ ...valid, soldAt: "2026-10-01T12:00:00.000Z" }, now), /last 30 days/);
  assert.throws(() => normalizeComparableEvidence({ ...valid, soldAt: "2026-12-03T12:00:00.000Z" }, now), /last 30 days/);
});

test("rejects non-HTTPS evidence URLs and embedded credentials", () => {
  assert.throws(() => normalizeComparableEvidence({ ...valid, evidenceUrl: "http://market.example/sale" }, now), /HTTPS/);
  assert.throws(() => normalizeComparableEvidence({ ...valid, evidenceUrl: "https://user:pass@market.example/sale" }, now), /credentials/);
});

test("rejects invalid amounts, currencies, fingerprints, and oversized metadata", () => {
  assert.throws(() => normalizeComparableEvidence({ ...valid, salePriceMinor: 1.5 }, now), /safe integer/);
  assert.throws(() => normalizeComparableEvidence({ ...valid, currency: "US" }, now), /three-letter/);
  assert.throws(() => normalizeComparableEvidence({ ...valid, itemFingerprint: " " }, now), /itemFingerprint/);
  assert.throws(() => normalizeComparableEvidence({ ...valid, notes: "x".repeat(501) }, now), /500 characters/);
  assert.throws(() => normalizeComparableEvidence({ ...valid, sourceRecordId: "" }, now), /sourceRecordId/);
});

test("maps only persisted administrator-attested records into trusted policy evidence", () => {
  const record = mapAdminAttestedComparableEvidence({
    id: "evidence-1", item_fingerprint: valid.itemFingerprint, currency: "USD",
    sale_price_minor: 12500, sold_at: valid.soldAt, evidence_url: valid.evidenceUrl,
    source_name: valid.sourceName, source_record_id: valid.sourceRecordId
  });
  assert.equal(record.verified, true);
  assert.equal(record.verificationMethod, "admin_attested");
  assert.equal(record.evidenceId, "evidence-1");
});
