import test from "node:test";
import assert from "node:assert/strict";
import { normalizePurchaseQuote, mapAdminAttestedPurchaseQuote, PURCHASE_QUOTE_TTL_MS } from "./investment-purchase-quote.js";

const now = Date.parse("2026-12-02T12:00:00.000Z");
const valid = {
  itemFingerprint: "maker-model-condition-good",
  currency: "usd",
  purchasePriceMinor: 8000,
  taxMinor: 300,
  shippingMinor: 500,
  sourceUrl: "https://market.example/listing/123",
  sourceName: "Marketplace",
  sourceRecordId: "listing-123",
  notes: "Administrator reviewed the current asking price and delivery costs."
};

test("normalizes an administrator-attested quote and fixes its expiry to 24 hours", () => {
  const quote = normalizePurchaseQuote(valid, now);
  assert.equal(quote.currency, "USD");
  assert.equal(quote.landedCostMinor, 8800);
  assert.equal(quote.expiresAt, new Date(now + PURCHASE_QUOTE_TTL_MS).toISOString());
  assert.equal(quote.additionalCosts.taxMinor, 300);
  assert.equal(quote.additionalCosts.shippingMinor, 500);
});

test("rejects invalid prices, costs, currencies, and item fingerprints", () => {
  assert.throws(() => normalizePurchaseQuote({ ...valid, purchasePriceMinor: 0 }, now), /purchasePriceMinor/);
  assert.throws(() => normalizePurchaseQuote({ ...valid, shippingMinor: -1 }, now), /shippingMinor/);
  assert.throws(() => normalizePurchaseQuote({ ...valid, currency: "US" }, now), /three-letter/);
  assert.throws(() => normalizePurchaseQuote({ ...valid, itemFingerprint: "" }, now), /itemFingerprint/);
});

test("rejects unsafe source URLs and missing source transaction IDs", () => {
  assert.throws(() => normalizePurchaseQuote({ ...valid, sourceUrl: "http://market.example/item" }, now), /HTTPS/);
  assert.throws(() => normalizePurchaseQuote({ ...valid, sourceUrl: "https://user:pass@market.example/item" }, now), /credentials/);
  assert.throws(() => normalizePurchaseQuote({ ...valid, sourceRecordId: "" }, now), /sourceRecordId/);
});

test("maps only persisted administrator-attested quotes into trusted purchase inputs", () => {
  const quote = mapAdminAttestedPurchaseQuote({
    id: "quote-1",
    item_fingerprint: valid.itemFingerprint,
    currency: "USD",
    purchase_price_minor: 8000,
    additional_costs_json: JSON.stringify({ taxMinor: 300, shippingMinor: 500 }),
    source_url: valid.sourceUrl,
    source_name: valid.sourceName,
    source_record_id: valid.sourceRecordId,
    expires_at: new Date(now + PURCHASE_QUOTE_TTL_MS).toISOString()
  });
  assert.equal(quote.quoteId, "quote-1");
  assert.equal(quote.verificationStatus, "admin_attested");
  assert.equal(quote.taxMinor, 300);
  assert.equal(quote.shippingMinor, 500);
});
