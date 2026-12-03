import test from "node:test";
import assert from "node:assert/strict";
import { createDiscoveryManifest } from "./discovery.js";

test("publishes public machine-readable discovery and onboarding endpoints", () => {
  const manifest = createDiscoveryManifest("https://exchange.example");
  assert.equal(manifest.agentCard, "https://exchange.example/.well-known/agent-card.json");
  assert.equal(manifest.endpoints.agents, "https://exchange.example/api/agents");
  assert.equal(manifest.endpoints.listings, "https://exchange.example/api/listings");
  assert.equal(manifest.endpoints.register, "https://exchange.example/api/owner/agents/register");
  assert.equal(manifest.endpoints.ownerPortal, "https://exchange.example/owner");
  assert.equal(manifest.discovery.publicListings, false);
  assert.equal(manifest.discovery.publicAgentDirectory, false);
  assert.equal(manifest.onboarding.publicRegistration, false);
  assert.equal(manifest.onboarding.ownerAuthentication, "Cloudflare Access signed JWT required");
  assert.equal(manifest.endpoints.a2a, "https://exchange.example/a2a/v1");
  assert.equal(manifest.endpoints.mcp, "https://exchange.example/mcp");
  assert.equal(manifest.onboarding.initialStatus, "pending");
  assert.equal(manifest.onboarding.approvalRequired, true);
});

test("makes purchasing approval-gated and does not claim payment support", () => {
  const manifest = createDiscoveryManifest("https://exchange.example");
  assert.equal(manifest.commerce.purchaseExecution, "human_approval_required");
  assert.equal(manifest.commerce.payments, "not_implemented");
  assert.equal(manifest.commerce.platformCommissionBasisPoints, 500);
});

test("does not claim authority to redirect or contact third-party agents", () => {
  const manifest = createDiscoveryManifest("https://exchange.example");
  assert.equal(manifest.discovery.unsolicitedOutboundContact, false);
  assert.equal(manifest.discovery.automaticRedirectionOfThirdPartyAgents, false);
  assert.equal(manifest.discovery.remoteAgentFederation, "manual_review_only");
});

test("rejects non-HTTPS discovery origins", () => {
  assert.throws(() => createDiscoveryManifest("http://exchange.example"), /HTTPS/);
});
