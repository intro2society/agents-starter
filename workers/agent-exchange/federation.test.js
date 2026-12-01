import test from "node:test";
import assert from "node:assert/strict";
import { validateRemoteAgentCard, assertOutboundDispatchDisabled, normalizeAllowedHostname, hasFederationSubmissionCapability, isFederationSubmissionRateLimited } from "./federation.js";

const base = {
  name: "Independent Research Agent",
  supportedInterfaces: [{
    url: "https://partner.example/a2a/v1",
    protocolBinding: "JSONRPC",
    protocolVersion: "1.0"
  }]
};

test("accepts an explicitly allowlisted public A2A 1.0 endpoint for review only", () => {
  const result = validateRemoteAgentCard(base, {
    cardUrl: "https://partner.example/.well-known/agent-card.json",
    allowedHosts: ["partner.example"]
  });
  assert.equal(result.endpointUrl, "https://partner.example/a2a/v1");
  assert.equal(result.authentication, "none");
  assert.equal(result.networkDispatch, "disabled_pending_secure_egress");
});

test("rejects missing allowlists and unapproved hostnames", () => {
  assert.throws(() => validateRemoteAgentCard(base, {
    cardUrl: "https://partner.example/.well-known/agent-card.json"
  }), /allowlist/);
  assert.throws(() => validateRemoteAgentCard(base, {
    cardUrl: "https://attacker.example/.well-known/agent-card.json",
    allowedHosts: ["partner.example"]
  }), /not on the administrator allowlist/);
});

test("rejects local, IP-literal, credentialed, non-HTTPS and nonstandard-port URLs", () => {
  for (const cardUrl of [
    "http://partner.example/.well-known/agent-card.json",
    "https://127.0.0.1/.well-known/agent-card.json",
    "https://localhost/.well-known/agent-card.json",
    "https://user:pass@partner.example/.well-known/agent-card.json",
    "https://partner.example:8443/.well-known/agent-card.json"
  ]) {
    assert.throws(() => validateRemoteAgentCard(base, {
      cardUrl, allowedHosts: ["partner.example"]
    }));
  }
});

test("rejects interface origin changes and unsupported protocol versions", () => {
  assert.throws(() => validateRemoteAgentCard({
    ...base,
    supportedInterfaces: [{ ...base.supportedInterfaces[0], url: "https://other.example/a2a/v1" }]
  }, { cardUrl: "https://partner.example/.well-known/agent-card.json", allowedHosts: ["partner.example"] }), /same HTTPS origin/);
  assert.throws(() => validateRemoteAgentCard({
    ...base,
    supportedInterfaces: [{ ...base.supportedInterfaces[0], protocolVersion: "0.3" }]
  }, { cardUrl: "https://partner.example/.well-known/agent-card.json", allowedHosts: ["partner.example"] }), /A2A version 1.0/);
});

test("rejects remote authentication requirements in the initial federation pilot", () => {
  assert.throws(() => validateRemoteAgentCard({
    ...base,
    security: [{ bearerAuth: [] }],
    securitySchemes: { bearerAuth: { type: "http", scheme: "bearer" } }
  }, { cardUrl: "https://partner.example/.well-known/agent-card.json", allowedHosts: ["partner.example"] }), /no authentication/);
});

test("outbound network delivery remains explicitly disabled", () => {
  assert.throws(() => assertOutboundDispatchDisabled(), /Outbound A2A delivery is disabled/);
});

test("normalizes plain DNS hostnames and rejects unsafe allowlist entries", () => {
  assert.equal(normalizeAllowedHostname(" Partner.Example "), "partner.example");
  for (const value of ["localhost", "127.0.0.1", "partner.example/path", "*.example.com", "partner.example:443", "partner..example", "partner.example.", "bad_host.example", "-bad.example", "bad-.example"]) {
    assert.throws(() => normalizeAllowedHostname(value));
  }
});


test("federation submission rate limit allows five attempts and blocks the sixth", () => {
  assert.equal(isFederationSubmissionRateLimited(1), false);
  assert.equal(isFederationSubmissionRateLimited(5), false);
  assert.equal(isFederationSubmissionRateLimited(6), true);
  assert.equal(isFederationSubmissionRateLimited(0), false);
  assert.equal(isFederationSubmissionRateLimited(undefined), true);
  assert.equal(isFederationSubmissionRateLimited(1, 0), true);
});

test("federation submission requires an active credential with federation:submit", () => {
  assert.equal(hasFederationSubmissionCapability(null), false);
  assert.equal(hasFederationSubmissionCapability({ status: "pending", scopes: ["federation:submit"] }), false);
  assert.equal(hasFederationSubmissionCapability({ status: "active", scopes: ["marketplace:read"] }), false);
  assert.equal(hasFederationSubmissionCapability({ status: "active", scopes: ["federation:submit"] }), true);
});
