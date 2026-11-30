import test from "node:test";
import assert from "node:assert/strict";
import {
  bearerToken,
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
