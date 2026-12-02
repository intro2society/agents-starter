const MAX_SOURCE_URL_LENGTH = 2048;
export const PURCHASE_QUOTE_TTL_MS = 24 * 60 * 60 * 1000;
export const PURCHASE_COST_FIELDS = [
  "platformFeeMinor", "taxMinor", "shippingMinor", "insuranceMinor",
  "dutiesMinor", "inspectionMinor", "refurbishmentMinor", "storageMinor",
  "listingFeeMinor", "processingFeeMinor", "expectedReturnCostMinor"
];

export function normalizePurchaseQuote(input, now = Date.now()) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("A purchase quote is required.");
  }
  const itemFingerprint = typeof input.itemFingerprint === "string" ? input.itemFingerprint.trim() : "";
  if (!itemFingerprint || itemFingerprint.length > 200) throw new Error("itemFingerprint must contain 1 to 200 characters.");
  const currency = typeof input.currency === "string" ? input.currency.toUpperCase() : "";
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error("currency must be a three-letter ISO code.");
  if (!Number.isSafeInteger(input.purchasePriceMinor) || input.purchasePriceMinor < 1 || input.purchasePriceMinor > 100_000_000) {
    throw new Error("purchasePriceMinor must be a positive safe integer no greater than 100000000.");
  }
  const additionalCosts = {};
  for (const field of PURCHASE_COST_FIELDS) {
    const value = input[field] ?? 0;
    if (!Number.isSafeInteger(value) || value < 0 || value > 100_000_000) {
      throw new Error(`${field} must be a non-negative safe integer no greater than 100000000.`);
    }
    additionalCosts[field] = value;
  }
  const landedCost = input.purchasePriceMinor + Object.values(additionalCosts).reduce((sum, value) => sum + value, 0);
  if (!Number.isSafeInteger(landedCost)) throw new Error("Total landed cost exceeds the supported amount.");
  if (typeof input.sourceUrl !== "string" || input.sourceUrl.length > MAX_SOURCE_URL_LENGTH) {
    throw new Error("sourceUrl must be a valid HTTPS source URL.");
  }
  let parsedUrl;
  try { parsedUrl = new URL(input.sourceUrl); } catch {
    throw new Error("sourceUrl must be a valid HTTPS source URL.");
  }
  if (parsedUrl.protocol !== "https:" || parsedUrl.username || parsedUrl.password || !parsedUrl.hostname) {
    throw new Error("sourceUrl must be HTTPS and cannot contain credentials.");
  }
  const sourceName = typeof input.sourceName === "string" ? input.sourceName.trim() : "";
  if (!sourceName || sourceName.length > 120) throw new Error("sourceName must contain 1 to 120 characters.");
  const sourceRecordId = typeof input.sourceRecordId === "string" ? input.sourceRecordId.trim() : "";
  if (!sourceRecordId || sourceRecordId.length > 200) throw new Error("sourceRecordId must contain 1 to 200 characters and identify the purchase listing or quote.");
  const notes = typeof input.notes === "string" ? input.notes.trim() : "";
  if (notes.length > 500) throw new Error("notes cannot exceed 500 characters.");
  return {
    itemFingerprint, currency, purchasePriceMinor: input.purchasePriceMinor,
    additionalCosts, landedCostMinor: landedCost, sourceUrl: parsedUrl.toString(),
    sourceName, sourceRecordId, notes,
    expiresAt: new Date(now + PURCHASE_QUOTE_TTL_MS).toISOString()
  };
}

export function mapAdminAttestedPurchaseQuote(row) {
  let additionalCosts = {};
  try { additionalCosts = JSON.parse(row.additional_costs_json); } catch { throw new Error("Stored purchase quote cost metadata is invalid."); }
  if (!additionalCosts || typeof additionalCosts !== "object" || Array.isArray(additionalCosts)) {
    throw new Error("Stored purchase quote cost metadata is invalid.");
  }
  return {
    quoteId: row.id,
    verificationStatus: "admin_attested",
    itemFingerprint: row.item_fingerprint,
    currency: row.currency,
    purchasePriceMinor: row.purchase_price_minor,
    ...additionalCosts,
    sourceUrl: row.source_url,
    sourceName: row.source_name,
    sourceRecordId: row.source_record_id,
    expiresAt: row.expires_at
  };
}
