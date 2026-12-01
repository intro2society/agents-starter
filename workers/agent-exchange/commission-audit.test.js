import assert from "node:assert/strict";
import test from "node:test";
import { assignBeneficiaryWithAudit, parseAuditTotals } from "./commission-audit.js";

function fakeStorage({ failOn } = {}) {
  const calls = [];
  let committed = false;
  let rolledBack = false;
  const storage = {
    transactionSync(callback) {
      calls.push("begin");
      try {
        const result = callback();
        committed = true;
        calls.push("commit");
        return result;
      } catch (error) {
        rolledBack = true;
        calls.push("rollback");
        throw error;
      }
    },
    sql: {
      exec(query, ...params) {
        calls.push({ query, params });
        if (failOn && query.includes(failOn)) throw new Error("simulated storage failure");
        return { rowsWritten: query.startsWith("UPDATE platform_commissions") ? 3 : 1 };
      }
    }
  };
  return { storage, calls, committed: () => committed, rolledBack: () => rolledBack };
}

test("beneficiary assignment updates settings, historical accruals, and audit in one transaction", () => {
  const fake = fakeStorage();
  const totals = [{ currency: "USD", count: 3, feeMinor: 1500 }];
  const assigned = assignBeneficiaryWithAudit(fake.storage, {
    auditId: "audit-1",
    agentId: "platform-agent",
    previousBeneficiaryAgentId: null,
    totalsByCurrency: totals,
    createdAt: "2026-12-01T12:00:00.000Z"
  });
  assert.equal(assigned, 3);
  assert.equal(fake.committed(), true);
  assert.deepEqual(fake.calls.map((call) => typeof call === "string" ? call : call.query), [
    "begin",
    "UPDATE platform_fee_settings SET beneficiary_agent_id=?, updated_at=? WHERE id=1",
    "UPDATE platform_commissions SET beneficiary_agent_id=?, status='accrued_unsettled' WHERE beneficiary_agent_id IS NULL AND status='accrued_unassigned'",
    "INSERT INTO platform_fee_audit (id,action,actor_type,previous_beneficiary_agent_id,beneficiary_agent_id,assigned_count,totals_by_currency_json,created_at) VALUES (?,?,?,?,?,?,?,?)",
    "commit"
  ]);
  const audit = fake.calls[3];
  assert.equal(audit.params[0], "audit-1");
  assert.equal(audit.params[2], "admin_api_token");
  assert.equal(audit.params[4], "platform-agent");
  assert.equal(audit.params[5], 3);
  assert.deepEqual(JSON.parse(audit.params[6]), totals);
});

test("failed beneficiary assignment rolls back before an audit event can commit", () => {
  const fake = fakeStorage({ failOn: "UPDATE platform_commissions" });
  assert.throws(() => assignBeneficiaryWithAudit(fake.storage, {
    auditId: "audit-2",
    agentId: "platform-agent",
    previousBeneficiaryAgentId: "old-agent",
    totalsByCurrency: [],
    createdAt: "2026-12-01T12:00:00.000Z"
  }), /simulated storage failure/);
  assert.equal(fake.committed(), false);
  assert.equal(fake.rolledBack(), true);
  assert.equal(fake.calls.at(-1), "rollback");
});

test("audit totals parser returns arrays and fails closed for malformed data", () => {
  assert.deepEqual(parseAuditTotals('[{"currency":"USD","count":2}]'), [{ currency: "USD", count: 2 }]);
  assert.deepEqual(parseAuditTotals('{"unexpected":true}'), []);
  assert.deepEqual(parseAuditTotals("not-json"), []);
});
