import { calculatePlatformFee } from "./domain.js";

function indexByOffer(rows) {
  const map = new Map();
  const duplicates = new Set();
  for (const row of rows) {
    const offerId = row?.offer_id ?? row?.id;
    if (typeof offerId !== "string") continue;
    if (map.has(offerId)) duplicates.add(offerId);
    else map.set(offerId, row);
  }
  return { map, duplicates };
}

export function reconcileAccounting({ offers = [], ledgerEntries = [], commissions = [] } = {}) {
  const ledger = indexByOffer(ledgerEntries);
  const commission = indexByOffer(commissions);
  const offerIndex = indexByOffer(offers);
  const ids = new Set([...offerIndex.map.keys(), ...ledger.map.keys(), ...commission.map.keys()]);
  const rows = [];
  const totals = new Map();
  const anomalyCounts = {};

  for (const offerId of ids) {
    const offer = offerIndex.map.get(offerId) ?? null;
    const gross = ledger.map.get(offerId) ?? null;
    const fee = commission.map.get(offerId) ?? null;
    const anomalies = [];
    if (offerIndex.duplicates.has(offerId) || ledger.duplicates.has(offerId) || commission.duplicates.has(offerId)) {
      anomalies.push("duplicate_source_row");
    }
    if (!offer) anomalies.push("orphan_accounting_entry");
    else if (offer.status !== "completed") {
      if (gross || fee) anomalies.push("accounting_without_completed_offer");
    } else {
      if (!gross) anomalies.push("missing_gross_ledger");
      if (!fee) anomalies.push("missing_commission");
    }

    if (offer && offer.status === "completed" && gross && fee) {
      const expected = calculatePlatformFee(offer.amount_minor, 500);
      if (gross.gross_minor !== offer.amount_minor || fee.gross_minor !== offer.amount_minor) anomalies.push("gross_amount_mismatch");
      if (gross.currency !== offer.currency || fee.currency !== offer.currency) anomalies.push("currency_mismatch");
      if (gross.buyer_agent_id !== offer.buyer_agent_id || fee.buyer_agent_id !== offer.buyer_agent_id ||
          gross.seller_agent_id !== offer.seller_agent_id || fee.seller_agent_id !== offer.seller_agent_id) {
        anomalies.push("party_mismatch");
      }
      if (fee.fee_rate_bps !== 500 || fee.fee_minor !== expected.feeMinor ||
          fee.seller_net_minor !== expected.sellerNetMinor) anomalies.push("fee_calculation_mismatch");
    }

    if (fee && !fee.beneficiary_agent_id) anomalies.push("beneficiary_unassigned");
    for (const code of anomalies) anomalyCounts[code] = (anomalyCounts[code] ?? 0) + 1;

    const currency = fee?.currency ?? gross?.currency ?? offer?.currency ?? "UNKNOWN";
    const amountGross = fee?.gross_minor ?? gross?.gross_minor ?? offer?.amount_minor ?? 0;
    const amountFee = fee?.fee_minor ?? 0;
    const amountNet = fee?.seller_net_minor ?? (gross ? gross.gross_minor : 0);
    const total = totals.get(currency) ?? { currency, recordCount: 0, grossMinor: 0n, feeMinor: 0n, sellerNetMinor: 0n };
    total.recordCount += 1;
    total.grossMinor += BigInt(amountGross);
    total.feeMinor += BigInt(amountFee);
    total.sellerNetMinor += BigInt(amountNet);
    totals.set(currency, total);

    rows.push({
      offerId,
      offerStatus: offer?.status ?? "missing",
      completedAt: offer?.completed_at ?? null,
      buyerAgentId: offer?.buyer_agent_id ?? gross?.buyer_agent_id ?? fee?.buyer_agent_id ?? null,
      sellerAgentId: offer?.seller_agent_id ?? gross?.seller_agent_id ?? fee?.seller_agent_id ?? null,
      grossMinor: amountGross,
      feeMinor: amountFee,
      sellerNetMinor: amountNet,
      currency,
      beneficiaryAgentId: fee?.beneficiary_agent_id ?? null,
      commissionStatus: fee?.status ?? "missing",
      anomalies
    });
  }

  rows.sort((a, b) => String(b.completedAt ?? "").localeCompare(String(a.completedAt ?? "")));
  return {
    rows,
    totalsByCurrency: [...totals.values()].map((total) => ({ ...total, grossMinor: total.grossMinor.toString(), feeMinor: total.feeMinor.toString(), sellerNetMinor: total.sellerNetMinor.toString() })).sort((a, b) => a.currency.localeCompare(b.currency)),
    anomalyCounts,
    recordCount: rows.length,
    anomalousRecordCount: rows.filter((row) => row.anomalies.length > 0).length,
    moneyMovement: "disabled",
    settlementStatus: "not_implemented"
  };
}
