const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_EVIDENCE_AGE_DAYS = 30;
const MIN_COMPARABLE_SALES = 3;
const DEFAULT_HAIRCUT_BPS = 1000;

function integer(value, field, { min = 0, max = 100_000_000 } = {}) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${field} must be a safe integer from ${min} to ${max} minor units.`);
  }
  return value;
}

function httpsEvidenceUrl(value, field) {
  if (typeof value !== "string" || value.length > 2048) {
    throw new Error(`${field} must be a valid HTTPS evidence URL.`);
  }
  let url;
  try { url = new URL(value); } catch { throw new Error(`${field} must be a valid HTTPS evidence URL.`); }
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new Error(`${field} must be HTTPS and cannot contain credentials.`);
  }
  return url.toString();
}

function dateMillis(value, field) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(value)) {
    throw new Error(`${field} must be an ISO-8601 timestamp.`);
  }
  const result = Date.parse(value);
  if (!Number.isFinite(result)) throw new Error(`${field} must be a valid date.`);
  return result;
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.floor((sorted[mid - 1] + sorted[mid]) / 2);
}

/**
 * Evaluates an item as a resale investment or a documented reimbursement.
 * All monetary amounts are integer minor units in one currency.
 * This function never authorizes or executes a payment.
 */
export function evaluatePurchaseInvestment(input, options = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("A purchase investment proposal is required.");
  }
  const now = options.now ?? Date.now();
  const minReturnBps = options.minReturnBps ?? 500;
  const minProfitMinor = options.minProfitMinor ?? 500;
  const maxHoldingDays = options.maxHoldingDays ?? 90;
  const haircutBps = options.haircutBps ?? DEFAULT_HAIRCUT_BPS;
  if (!Number.isSafeInteger(now) || !Number.isSafeInteger(minReturnBps) || minReturnBps < 500 ||
      !Number.isSafeInteger(minProfitMinor) || minProfitMinor < 1 ||
      !Number.isSafeInteger(maxHoldingDays) || maxHoldingDays < 1 ||
      !Number.isSafeInteger(haircutBps) || haircutBps < 0 || haircutBps > 5000) {
    throw new Error("Investment policy options are invalid.");
  }

  const currency = typeof input.currency === "string" ? input.currency.toUpperCase() : "";
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error("currency must be a three-letter ISO code.");
  const purchasePriceMinor = integer(input.purchasePriceMinor, "purchasePriceMinor", { min: 1 });
  const costFields = [
    "platformFeeMinor", "taxMinor", "shippingMinor", "insuranceMinor",
    "dutiesMinor", "inspectionMinor", "refurbishmentMinor", "storageMinor",
    "listingFeeMinor", "processingFeeMinor", "expectedReturnCostMinor"
  ];
  const costs = {};
  for (const field of costFields) costs[field] = integer(input[field] ?? 0, field);
  const landedCostMinor = purchasePriceMinor + Object.values(costs).reduce((sum, value) => sum + value, 0);
  if (!Number.isSafeInteger(landedCostMinor)) throw new Error("Total landed cost exceeds the supported amount.");

  const purpose = input.purpose;
  let projectedProceedsMinor;
  let evidenceSummary;
  let holdingDays;

  if (purpose === "resale") {
    if (!Array.isArray(input.comparableSales) || input.comparableSales.length < MIN_COMPARABLE_SALES) {
      throw new Error(`At least ${MIN_COMPARABLE_SALES} completed comparable sales are required.`);
    }
    const itemFingerprint = typeof input.itemFingerprint === "string" ? input.itemFingerprint.trim() : "";
    if (!itemFingerprint || itemFingerprint.length > 200) {
      throw new Error("A stable itemFingerprint is required for resale evidence matching.");
    }
    const requestedIds = input.comparableSales.map((sale, index) => {
      if (!sale || typeof sale.evidenceId !== "string" || !sale.evidenceId.trim() || sale.evidenceId.length > 200) {
        throw new Error(`Comparable sale ${index + 1} must reference a server-verified evidenceId.`);
      }
      return sale.evidenceId.trim();
    });
    if (new Set(requestedIds).size < MIN_COMPARABLE_SALES) {
      throw new Error(`At least ${MIN_COMPARABLE_SALES} distinct verified comparable sales are required.`);
    }
    const verifiedSales = options.verifiedComparableSales;
    if (!Array.isArray(verifiedSales)) {
      throw new Error("Comparable sales must be loaded from server-verified evidence records.");
    }
    const verifiedById = new Map(verifiedSales.map((sale) => [sale?.evidenceId, sale]));
    const prices = requestedIds.map((evidenceId, index) => {
      const proof = verifiedById.get(evidenceId);
      if (!proof || proof.verified !== true || proof.itemFingerprint !== itemFingerprint || proof.currency !== currency) {
        throw new Error(`Comparable sale ${index + 1} requires a matching server-verified record for this item and currency.`);
      }
      if (proof.completed !== true) throw new Error(`Comparable sale ${index + 1} must be a completed sale.`);
      const soldAt = dateMillis(proof.soldAt, `verifiedComparableSales[${index}].soldAt`);
      if (soldAt > now || now - soldAt > MAX_EVIDENCE_AGE_DAYS * DAY_MS) {
        throw new Error(`Comparable sale ${index + 1} is future-dated or older than ${MAX_EVIDENCE_AGE_DAYS} days.`);
      }
      httpsEvidenceUrl(proof.evidenceUrl, `verifiedComparableSales[${index}].evidenceUrl`);
      return integer(proof.salePriceMinor, `verifiedComparableSales[${index}].salePriceMinor`, { min: 1 });
    });
    const medianSaleMinor = median(prices);
    projectedProceedsMinor = Math.floor(medianSaleMinor * (10_000 - haircutBps) / 10_000);
    holdingDays = integer(input.expectedHoldingDays, "expectedHoldingDays", { min: 1, max: 3650 });
    if (holdingDays > maxHoldingDays) {
      return { eligible: false, reason: "Holding period exceeds the configured maximum.", currency, landedCostMinor, projectedProceedsMinor, projectedNetProfitMinor: projectedProceedsMinor - landedCostMinor };
    }
    evidenceSummary = { type: "server_verified_completed_comparable_sales", count: prices.length, medianSaleMinor, haircutBps };
  } else if (purpose === "documented_reimbursement") {
    // The agent's proposal is untrusted. Verification details must be loaded by
    // trusted server code and passed separately; never trust booleans supplied
    // in the agent-controlled request body.
    const requested = input.reimbursement;
    const proof = options.verifiedReimbursement;
    if (typeof input.itemId !== "string" || !input.itemId.trim() || input.itemId.length > 200) {
      throw new Error("A stable itemId is required for reimbursement verification.");
    }
    if (!requested || typeof requested.evidenceId !== "string" || !requested.evidenceId.trim() ||
        !proof || proof.evidenceId !== requested.evidenceId || proof.itemId !== input.itemId ||
        proof.currency !== currency || proof.verified !== true || proof.enforceable !== true) {
      throw new Error("Future reimbursement requires a matching server-verified, enforceable evidence record bound to this item and currency.");
    }
    if (typeof proof.counterparty !== "string" || !proof.counterparty.trim() || proof.counterparty.length > 200) {
      throw new Error("A named reimbursement counterparty is required in the verified evidence record.");
    }
    httpsEvidenceUrl(proof.evidenceUrl, "verifiedReimbursement.evidenceUrl");
    const dueAt = dateMillis(proof.dueAt, "verifiedReimbursement.dueAt");
    if (dueAt <= now || dueAt - now > maxHoldingDays * DAY_MS) {
      throw new Error("Verified reimbursement due date must be in the future and within the holding horizon.");
    }
    projectedProceedsMinor = integer(proof.amountMinor, "verifiedReimbursement.amountMinor", { min: 1 });
    holdingDays = Math.ceil((dueAt - now) / DAY_MS);
    evidenceSummary = { type: "verified_enforceable_reimbursement", evidenceId: proof.evidenceId, counterparty: proof.counterparty.trim(), dueAt: new Date(dueAt).toISOString() };
  } else {
    throw new Error("purpose must be resale or documented_reimbursement; speculative appreciation alone is ineligible.");
  }

  const projectedNetProfitMinor = projectedProceedsMinor - landedCostMinor;
  const projectedReturnBps = Math.floor(projectedNetProfitMinor * 10_000 / landedCostMinor);
  const eligible = projectedNetProfitMinor >= minProfitMinor && projectedReturnBps >= minReturnBps;
  return {
    eligible,
    reason: eligible ? "Meets the minimum projected net profit and return tests; this is not a payment authorization." : "Projected net profit or return is below the required threshold.",
    purpose,
    currency,
    purchasePriceMinor,
    totalAdditionalCostsMinor: landedCostMinor - purchasePriceMinor,
    landedCostMinor,
    projectedProceedsMinor,
    projectedNetProfitMinor,
    projectedReturnBps,
    expectedHoldingDays: holdingDays,
    evidence: evidenceSummary,
    execution: "disabled"
  };
}
