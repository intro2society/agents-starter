export function assignBeneficiaryWithAudit(storage, {
  auditId,
  agentId,
  previousBeneficiaryAgentId,
  totalsByCurrency,
  createdAt
}) {
  return storage.transactionSync(() => {
    storage.sql.exec(
      "UPDATE platform_fee_settings SET beneficiary_agent_id=?, updated_at=? WHERE id=1",
      agentId,
      createdAt
    );
    const assigned = storage.sql.exec(
      "UPDATE platform_commissions SET beneficiary_agent_id=?, status='accrued_unsettled' WHERE beneficiary_agent_id IS NULL AND status='accrued_unassigned'",
      agentId
    );
    storage.sql.exec(
      "INSERT INTO platform_fee_audit (id,action,actor_type,previous_beneficiary_agent_id,beneficiary_agent_id,assigned_count,totals_by_currency_json,created_at) VALUES (?,?,?,?,?,?,?,?)",
      auditId,
      "beneficiary_assigned",
      "admin_api_token",
      previousBeneficiaryAgentId ?? null,
      agentId,
      assigned.rowsWritten,
      JSON.stringify(totalsByCurrency),
      createdAt
    );
    return assigned.rowsWritten;
  });
}

export function parseAuditTotals(value) {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}
