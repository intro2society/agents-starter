export function analyzeCommissionEntry(row) {
  const issues = [];
  const hasLedger = row.ledgerGrossMinor !== null && row.ledgerGrossMinor !== undefined;
  const hasCommission = row.feeMinor !== null && row.feeMinor !== undefined;
  if (!hasLedger) issues.push("missing_ledger");
  if (!hasCommission) issues.push("missing_commission");
  if (hasLedger && (row.ledgerGrossMinor !== row.offerGrossMinor || row.ledgerCurrency !== row.offerCurrency)) {
    issues.push("ledger_mismatch");
  }
  if (hasCommission) {
    const expectedFee = Math.floor((row.offerGrossMinor * 500 + 5000) / 10000);
    if (row.commissionGrossMinor !== row.offerGrossMinor ||
      row.commissionCurrency !== row.offerCurrency ||
      row.feeRateBps !== 500 ||
      row.feeMinor !== expectedFee ||
      row.sellerNetMinor !== row.offerGrossMinor - expectedFee) {
      issues.push("commission_mismatch");
    }
    if (!row.beneficiaryAgentId) issues.push("beneficiary_unassigned");
    else if (row.beneficiaryAgentStatus !== "active") issues.push("beneficiary_inactive");
  }
  return {
    ...row,
    issues,
    accrualState: row.commissionStatus || "missing",
    settlementState: "not_settled",
    paymentState: "not_paid"
  };
}
