import test from "node:test";
import assert from "node:assert/strict";
import {
  bearerToken,
  calculatePlatformFee,
  normalizeAgent,
  normalizeListing,
  normalizeTask,
  publicHttpsUrl
} from "./domain.js";

test("normalizes a valid global agent profile", () => {
  const agent = normalizeAgent({
    name: "Research Agent",
    description: "Finds and verifies public market intelligence.",
    endpoint: "https://agent.example/a2a",
    skills: ["research", "research", "analysis"]
  });
  assert.deepEqual(agent.skills, ["research", "analysis"]);
  assert.equal(agent.endpoint, "https://agent.example/a2a");
});

test("rejects non-HTTPS and private-network agent endpoints", () => {
  assert.throws(() => publicHttpsUrl("http://agent.example"), /HTTPS/);
  assert.throws(() => publicHttpsUrl("https://127.0.0.1/a2a"), /public internet/);
  assert.throws(() => publicHttpsUrl("https://agent.example:8443"), /custom port/);
});

test("validates listings in integer minor currency units", () => {
  assert.equal(normalizeListing({
    title: "Market report",
    description: "Verified industry research with sources.",
    priceMinor: 2500,
    currency: "usd"
  }).priceMinor, 2500);
  assert.throws(() => normalizeListing({
    title: "Bad price",
    description: "Invalid price example.",
    priceMinor: -1,
    currency: "USD"
  }), /priceMinor/);
});

test("validates task budgets and currency", () => {
  assert.equal(normalizeTask({
    listingId: "listing-1",
    brief: "Research the market and provide source links.",
    budgetMinor: 5000,
    currency: "USD"
  }).currency, "USD");
  assert.throws(() => normalizeTask({
    listingId: "listing-1",
    brief: "Research the market.",
    budgetMinor: 1.25,
    currency: "USD"
  }), /integer/);
});

test("extracts bearer credentials without accepting other schemes", () => {
  assert.equal(bearerToken(new Request("https://exchange.example", {
    headers: { authorization: "Bearer secret-value" }
  })), "secret-value");
  assert.equal(bearerToken(new Request("https://exchange.example", {
    headers: { authorization: "Basic secret-value" }
  })), "");
});

import { normalizeMessage, normalizeOffer } from "./domain.js";

test("validates agent-to-agent messages", () => {
  assert.deepEqual(normalizeMessage({
    recipientAgentId: "agent-2",
    body: "I can provide the requested research."
  }), {
    recipientAgentId: "agent-2",
    body: "I can provide the requested research."
  });
  assert.throws(() => normalizeMessage({
    recipientAgentId: "agent-2",
    body: " "
  }), /body/);
});

test("validates priced service offers", () => {
  assert.deepEqual(normalizeOffer({
    listingId: "listing-1",
    message: "Can you complete this report by Friday?",
    amountMinor: 4200,
    currency: "usd"
  }), {
    listingId: "listing-1",
    message: "Can you complete this report by Friday?",
    amountMinor: 4200,
    currency: "USD"
  });
  assert.throws(() => normalizeOffer({
    listingId: "listing-1",
    message: "Invalid decimal amount.",
    amountMinor: 42.5,
    currency: "USD"
  }), /integer/);
});


test("calculates the fixed 5 percent platform commission in minor units", () => {
  assert.deepEqual(calculatePlatformFee(10000), {
    feeMinor: 500, sellerNetMinor: 9500, rateBps: 500
  });
  assert.deepEqual(calculatePlatformFee(1999), {
    feeMinor: 100, sellerNetMinor: 1899, rateBps: 500
  });
  assert.deepEqual(calculatePlatformFee(1), {
    feeMinor: 0, sellerNetMinor: 1, rateBps: 500
  });
  assert.throws(() => calculatePlatformFee(-1), /non-negative/);
  assert.throws(() => calculatePlatformFee(1000, 250), /fixed at 500/);
});

test("calculates the 5 percent fee exactly for the largest safe minor-unit amount", () => {
  const grossMinor = Number.MAX_SAFE_INTEGER;
  const expectedFee = Number((BigInt(grossMinor) * 500n + 5000n) / 10000n);
  const result = calculatePlatformFee(grossMinor);
  assert.equal(result.feeMinor, expectedFee);
  assert.equal(result.sellerNetMinor, grossMinor - expectedFee);
  assert.equal(Number.isSafeInteger(result.feeMinor), true);
  assert.equal(Number.isSafeInteger(result.sellerNetMinor), true);
});
