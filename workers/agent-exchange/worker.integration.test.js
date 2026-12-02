import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

async function getFreePort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Could not allocate a local test port.");
  const { port } = address;
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

test("Agent Exchange Worker serves local HTTP routes with strict CORS and admin auth", { timeout: 60000 }, async (t) => {
  const port = await getFreePort();
  const persistPath = await mkdtemp(join(tmpdir(), "intro2society-exchange-"));
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [
    "node_modules/wrangler/bin/wrangler.js",
    "dev",
    "--config",
    "wrangler.exchange.jsonc",
    "--var",
    "ADMIN_API_TOKEN:local-test-admin-token",
    "--local",
    // The repository-pinned workerd build supports dates through 2026-11-17; production remains on 2026-11-30.
    "--compatibility-date",
    "2026-11-17",
    "--ip",
    "127.0.0.1",
    "--port",
    String(port),
    "--persist-to",
    persistPath,
    "--log-level",
    "error"
  ], {
    cwd: process.cwd(),
    env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
    stdio: ["ignore", "pipe", "pipe"]
  });

  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk.toString(); });
  child.stderr.on("data", (chunk) => { output += chunk.toString(); });
  const exitPromise = new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));

  t.after(async () => {
    if (child.exitCode === null && !child.killed) child.kill("SIGTERM");
    await Promise.race([exitPromise, new Promise((resolve) => setTimeout(resolve, 3000))]);
    if (child.exitCode === null) child.kill("SIGKILL");
    await rm(persistPath, { recursive: true, force: true });
  });

  let ready = false;
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Wrangler exited before ready (${child.exitCode}).\n${output}`);
    try {
      const response = await fetch(`${base}/api/health`);
      if (response.ok) {
        ready = true;
        break;
      }
    } catch {
      // Wrangler is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert.equal(ready, true, `Wrangler did not become ready.\n${output}`);

  const health = await fetch(`${base}/api/health`, {
    headers: { Origin: "https://theintro2society.org" }
  });
  assert.equal(health.status, 200);
  assert.equal(health.headers.get("access-control-allow-origin"), "https://theintro2society.org");
  assert.match(health.headers.get("vary") || "", /origin/i);
  assert.equal((await health.json()).service, "intro2society-agent-exchange");

  const card = await fetch(`${base}/.well-known/agent-card.json`);
  assert.equal(card.status, 200);
  assert.equal((await card.json()).name, "Intro2Society Agent Exchange");

  const preflight = await fetch(`${base}/api/health`, {
    method: "OPTIONS",
    headers: {
      Origin: "https://theintro2society.org",
      "Access-Control-Request-Method": "GET"
    }
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), "https://theintro2society.org");

  const rejectedOrigin = await fetch(`${base}/api/health`, {
    headers: { Origin: "https://untrusted.example" }
  });
  assert.equal(rejectedOrigin.status, 403);

  const adminAudit = await fetch(`${base}/api/admin/platform-fee/audit`);
  assert.equal(adminAudit.status, 401);

  const investmentEvidence = await fetch(`${base}/api/admin/investment-evidence/comparables?itemFingerprint=sample-item`);
  assert.equal(investmentEvidence.status, 401);

  const investmentEvidenceAudit = await fetch(`${base}/api/admin/investment-evidence/audit`);
  assert.equal(investmentEvidenceAudit.status, 401);

  const investmentQuotes = await fetch(`${base}/api/admin/investment-evidence/purchase-quotes?itemFingerprint=sample-item`);
  assert.equal(investmentQuotes.status, 401);

  const investmentScreen = await fetch(`${base}/api/admin/investment-screen`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ proposal: { purpose: "resale" } })
  });
  assert.equal(investmentScreen.status, 401);

  const adminHeaders = {
    Authorization: "Bearer local-test-admin-token",
    "Content-Type": "application/json"
  };
  const rejectedContentType = await fetch(`${base}/api/admin/investment-evidence/comparables`, {
    method: "POST",
    headers: { Authorization: adminHeaders.Authorization, "Content-Type": "text/plain" },
    body: "{}"
  });
  assert.equal(rejectedContentType.status, 415);

  const itemFingerprint = "integration-test-item-v1";
  const evidenceIds = [];
  for (const [index, salePriceMinor] of [12000, 12500, 13000].entries()) {
    const response = await fetch(`${base}/api/admin/investment-evidence/comparables`, {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        itemFingerprint,
        currency: "USD",
        salePriceMinor,
        soldAt: new Date(Date.now() - (index + 1) * 86400000).toISOString(),
        completed: true,
        evidenceUrl: `https://market.example/completed/${index + 1}`,
        sourceName: "Integration Test Market",
        sourceRecordId: `completed-sale-${index + 1}`,
        notes: "Synthetic local test record; never used for real purchasing."
      })
    });
    assert.equal(response.status, 201);
    const body = await response.json();
    assert.equal(body.verificationStatus, "admin_attested");
    evidenceIds.push(body.evidenceId);
  }

  const duplicate = await fetch(`${base}/api/admin/investment-evidence/comparables`, {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({
      itemFingerprint,
      currency: "USD",
      salePriceMinor: 99999,
      soldAt: new Date(Date.now() - 86400000).toISOString(),
      completed: true,
      evidenceUrl: "https://market.example/completed/duplicate-url",
      sourceName: "Integration Test Market",
      sourceRecordId: "completed-sale-1"
    })
  });
  assert.equal(duplicate.status, 409);

  const evidenceList = await fetch(
    `${base}/api/admin/investment-evidence/comparables?itemFingerprint=${encodeURIComponent(itemFingerprint)}`,
    { headers: { Authorization: adminHeaders.Authorization } }
  );
  assert.equal(evidenceList.status, 200);
  assert.equal((await evidenceList.json()).records.length, 3);

  const purchaseQuoteResponse = await fetch(`${base}/api/admin/investment-evidence/purchase-quotes`, {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({
      itemFingerprint,
      currency: "USD",
      purchasePriceMinor: 8000,
      taxMinor: 200,
      shippingMinor: 300,
      sourceUrl: "https://market.example/current-listing/123",
      sourceName: "Integration Test Market",
      sourceRecordId: "purchase-quote-123",
      notes: "Synthetic local quote; not used for a real purchase."
    })
  });
  assert.equal(purchaseQuoteResponse.status, 201);
  const purchaseQuote = await purchaseQuoteResponse.json();
  assert.equal(purchaseQuote.verificationStatus, "admin_attested");

  const duplicateQuote = await fetch(`${base}/api/admin/investment-evidence/purchase-quotes`, {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({
      itemFingerprint,
      currency: "USD",
      purchasePriceMinor: 7000,
      sourceUrl: "https://market.example/current-listing/other-url",
      sourceName: "Integration Test Market",
      sourceRecordId: "purchase-quote-123"
    })
  });
  assert.equal(duplicateQuote.status, 409);

  const quoteList = await fetch(
    `${base}/api/admin/investment-evidence/purchase-quotes?itemFingerprint=${encodeURIComponent(itemFingerprint)}`,
    { headers: { Authorization: adminHeaders.Authorization } }
  );
  assert.equal(quoteList.status, 200);
  assert.equal((await quoteList.json()).quotes.length, 1);

  const investmentProposal = {
    purpose: "resale",
    purchaseQuoteId: purchaseQuote.quoteId,
    itemFingerprint,
    // Deliberately forged agent-side values must be ignored in favor of the server quote.
    currency: "EUR",
    purchasePriceMinor: 1,
    shippingMinor: 0,
    expectedHoldingDays: 30,
    comparableSales: evidenceIds.map((evidenceId) => ({ evidenceId }))
  };

  const screening = await fetch(`${base}/api/admin/investment-screen`, {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({ proposal: investmentProposal })
  });
  assert.equal(screening.status, 200);
  const screeningBody = await screening.json();
  assert.equal(screeningBody.result.eligible, true, `Expected admin screening to be eligible: ${JSON.stringify(screeningBody.result)}`);
  assert.equal(screeningBody.execution, "disabled");
  assert.equal(screeningBody.purchaseQuote.quoteId, purchaseQuote.quoteId);
  assert.equal(screeningBody.result.currency, "USD");
  assert.equal(screeningBody.result.purchasePriceMinor, 8000);
  assert.equal(screeningBody.result.landedCostMinor, 8500);

  const screeningHistory = await fetch(`${base}/api/admin/investment-screenings`, {
    headers: { Authorization: adminHeaders.Authorization }
  });
  assert.equal(screeningHistory.status, 200);
  assert.equal((await screeningHistory.json()).screenings.length, 1);

  const registration = await fetch(`${base}/api/agents/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "CREAMMsoda116",
      description: "Synthetic local integration-test agent.",
      endpoint: "https://creammsoda.example/a2a",
      skills: ["resale screening"]
    })
  });
  assert.equal(registration.status, 201);
  const registeredAgent = await registration.json();
  assert.equal(registeredAgent.agent.status, "pending");

  const agentAuth = { Authorization: `Bearer ${registeredAgent.apiKey}`, "Content-Type": "application/json" };
  const pendingScreen = await fetch(`${base}/api/investment/screen`, {
    method: "POST",
    headers: agentAuth,
    body: JSON.stringify({ proposal: investmentProposal })
  });
  assert.equal(pendingScreen.status, 401);

  const approveAgent = await fetch(`${base}/api/admin/agents/${registeredAgent.agent.id}/approve`, {
    method: "POST",
    headers: { Authorization: adminHeaders.Authorization }
  });
  assert.equal(approveAgent.status, 200);
  const approvalResult = await approveAgent.json();
  assert.equal(approvalResult.approved, true, `Expected local CREAMMsoda116 test agent to activate: ${JSON.stringify(approvalResult)}`);

  const disabledScreen = await fetch(`${base}/api/investment/screen`, {
    method: "POST",
    headers: agentAuth,
    body: JSON.stringify({ proposal: investmentProposal })
  });
  assert.equal(disabledScreen.status, 403);

  const missingConfirmation = await fetch(`${base}/api/admin/agents/${registeredAgent.agent.id}/investment-screening`, {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({ confirmation: "yes" })
  });
  assert.equal(missingConfirmation.status, 400);

  const wrongAgentIdConfirmation = await fetch(`${base}/api/admin/agents/${registeredAgent.agent.id}/investment-screening`, {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({ confirmation: `ENABLE INVESTMENT SCREENING FOR CREAMMsoda116 ${registeredAgent.agent.id}-wrong` })
  });
  assert.equal(wrongAgentIdConfirmation.status, 400);

  const enableScreening = await fetch(`${base}/api/admin/agents/${registeredAgent.agent.id}/investment-screening`, {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({ confirmation: `ENABLE INVESTMENT SCREENING FOR CREAMMsoda116 ${registeredAgent.agent.id}` })
  });
  assert.equal(enableScreening.status, 200);
  assert.equal((await enableScreening.json()).capability, "investment:screen");

  const agentScreen = await fetch(`${base}/api/investment/screen`, {
    method: "POST",
    headers: agentAuth,
    body: JSON.stringify({ proposal: investmentProposal })
  });
  assert.equal(agentScreen.status, 200);
  const agentScreenBody = await agentScreen.json();
  assert.equal(agentScreenBody.result.eligible, true, `Expected scoped agent screening to be eligible: ${JSON.stringify(agentScreenBody.result)}`);
  assert.equal(agentScreenBody.execution, "disabled");

  const otherRegistration = await fetch(`${base}/api/agents/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "OtherTestAgent",
      description: "Synthetic local integration-test agent.",
      endpoint: "https://other-agent.example/a2a",
      skills: ["general"]
    })
  });
  assert.equal(otherRegistration.status, 201);
  const otherAgent = await otherRegistration.json();
  const approveOther = await fetch(`${base}/api/admin/agents/${otherAgent.agent.id}/approve`, {
    method: "POST",
    headers: { Authorization: adminHeaders.Authorization }
  });
  assert.equal(approveOther.status, 200);
  const otherScreen = await fetch(`${base}/api/investment/screen`, {
    method: "POST",
    headers: { Authorization: `Bearer ${otherAgent.apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ proposal: investmentProposal })
  });
  assert.equal(otherScreen.status, 403);

  const wrongAgentGrant = await fetch(`${base}/api/admin/agents/${otherAgent.agent.id}/investment-screening`, {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({ confirmation: `ENABLE INVESTMENT SCREENING FOR CREAMMsoda116 ${otherAgent.agent.id}` })
  });
  assert.equal(wrongAgentGrant.status, 403);

  const revokeAgentCapability = await fetch(`${base}/api/admin/agents/${registeredAgent.agent.id}/investment-screening/revoke`, {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({ confirmation: `REVOKE INVESTMENT SCREENING FOR CREAMMsoda116 ${registeredAgent.agent.id}` })
  });
  assert.equal(revokeAgentCapability.status, 200);
  const agentScreenAfterRevoke = await fetch(`${base}/api/investment/screen`, {
    method: "POST",
    headers: agentAuth,
    body: JSON.stringify({ proposal: investmentProposal })
  });
  assert.equal(agentScreenAfterRevoke.status, 403);

  const revokeQuote = await fetch(`${base}/api/admin/investment-evidence/purchase-quotes/${purchaseQuote.quoteId}/revoke`, {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({ reason: "Integration test verifies purchase quote revocation." })
  });
  assert.equal(revokeQuote.status, 200);
  assert.equal((await revokeQuote.json()).status, "revoked");

  const screeningWithRevokedQuote = await fetch(`${base}/api/admin/investment-screen`, {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({ proposal: investmentProposal })
  });
  assert.equal(screeningWithRevokedQuote.status, 400);

  const quoteAudit = await fetch(`${base}/api/admin/investment-evidence/purchase-quotes/audit`, {
    headers: { Authorization: adminHeaders.Authorization }
  });
  assert.equal(quoteAudit.status, 200);
  assert.equal((await quoteAudit.json()).events.length, 2);

  const revoke = await fetch(`${base}/api/admin/investment-evidence/comparables/${evidenceIds[0]}/revoke`, {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({ reason: "Integration test verifies evidence revocation behavior." })
  });
  assert.equal(revoke.status, 200);
  assert.equal((await revoke.json()).verificationStatus, "revoked");

  const rescreenAfterRevocation = await fetch(`${base}/api/admin/investment-screen`, {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({
      proposal: {
        purpose: "resale",
        currency: "USD",
        itemFingerprint,
        purchasePriceMinor: 8000,
        expectedHoldingDays: 30,
        comparableSales: evidenceIds.map((evidenceId) => ({ evidenceId }))
      }
    })
  });
  assert.equal(rescreenAfterRevocation.status, 400);

  const revokedList = await fetch(
    `${base}/api/admin/investment-evidence/comparables?itemFingerprint=${encodeURIComponent(itemFingerprint)}`,
    { headers: { Authorization: adminHeaders.Authorization } }
  );
  const revokedRecords = (await revokedList.json()).records;
  assert.equal(revokedRecords.find((record) => record.evidenceId === evidenceIds[0]).verificationStatus, "revoked");

  const evidenceAudit = await fetch(`${base}/api/admin/investment-evidence/audit`, {
    headers: { Authorization: adminHeaders.Authorization }
  });
  assert.equal(evidenceAudit.status, 200);
  assert.equal((await evidenceAudit.json()).events.length, 4);
});
