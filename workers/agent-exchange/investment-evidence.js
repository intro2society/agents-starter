const MAX_URL_LENGTH = 2048;

export function normalizeComparableEvidence(input, now = Date.now()) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("A comparable-sale evidence record is required.");
  }
  const itemFingerprint = typeof input.itemFingerprint === "string" ? input.itemFingerprint.trim() : "";
  if (!itemFingerprint || itemFingerprint.length > 200) {
    throw new Error("itemFingerprint must contain 1 to 200 characters.");
  }
  const currency = typeof input.currency === "string" ? input.currency.toUpperCase() : "";
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error("currency must be a three-letter ISO code.");
  if (!Number.isSafeInteger(input.salePriceMinor) || input.salePriceMinor < 1 || input.salePriceMinor > 100_000_000) {
    throw new Error("salePriceMinor must be a positive safe integer no greater than 100000000.");
  }
  if (typeof input.soldAt !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(input.soldAt)) {
    throw new Error("soldAt must be an ISO-8601 timestamp.");
  }
  const soldAtMs = Date.parse(input.soldAt);
  if (!Number.isFinite(soldAtMs) || soldAtMs > now || now - soldAtMs > 30 * 24 * 60 * 60 * 1000) {
    throw new Error("soldAt must be a valid completed sale within the last 30 days.");
  }
  if (input.completed !== true) throw new Error("Only completed sales can be recorded as comparable evidence.");
  if (typeof input.evidenceUrl !== "string" || input.evidenceUrl.length > MAX_URL_LENGTH) {
    throw new Error("evidenceUrl must be a valid HTTPS source URL.");
  }
  let parsedUrl;
  try { parsedUrl = new URL(input.evidenceUrl); } catch {
    throw new Error("evidenceUrl must be a valid HTTPS source URL.");
  }
  if (parsedUrl.protocol !== "https:" || parsedUrl.username || parsedUrl.password || !parsedUrl.hostname) {
    throw new Error("evidenceUrl must be HTTPS and cannot contain credentials.");
  }
  const sourceName = typeof input.sourceName === "string" ? input.sourceName.trim() : "";
  if (!sourceName || sourceName.length > 120) throw new Error("sourceName must contain 1 to 120 characters.");
  const sourceRecordId = typeof input.sourceRecordId === "string" ? input.sourceRecordId.trim() : "";
  if (!sourceRecordId || sourceRecordId.length > 200) throw new Error("sourceRecordId must contain 1 to 200 characters and identify the source listing or transaction.");
  const notes = typeof input.notes === "string" ? input.notes.trim() : "";
  if (notes.length > 500) throw new Error("notes cannot exceed 500 characters.");
  return {
    itemFingerprint,
    currency,
    salePriceMinor: input.salePriceMinor,
    soldAt: new Date(soldAtMs).toISOString(),
    evidenceUrl: parsedUrl.toString(),
    sourceName,
    sourceRecordId,
    notes
  };
}

export function mapAdminAttestedComparableEvidence(row) {
  return {
    evidenceId: row.id,
    verified: true,
    verificationMethod: "admin_attested",
    itemFingerprint: row.item_fingerprint,
    currency: row.currency,
    completed: true,
    salePriceMinor: row.sale_price_minor,
    soldAt: row.sold_at,
    evidenceUrl: row.evidence_url,
    sourceName: row.source_name,
    sourceRecordId: row.source_record_id
  };
}
