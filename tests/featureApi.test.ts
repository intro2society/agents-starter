import assert from "node:assert/strict";
import test from "node:test";
import { handleFeatureApiRequest } from "../src/featureApi.ts";

test("standalone public AI inference endpoints are no longer exposed", async () => {
  const env = {} as Env;
  for (const path of ["/api/image-generation", "/api/code-review"]) {
    const response = await handleFeatureApiRequest(
      new Request("https://theintro2society.org" + path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: "test", code: "const x = 1;" })
      }),
      env
    );
    assert.equal(response, null);
  }
});

test("probate research fails closed when rate-limit protection denies a request", async () => {
  const env = {
    API_RATE_LIMITER: { limit: async () => ({ success: false }) }
  } as unknown as Env;
  const response = await handleFeatureApiRequest(
    new Request("https://theintro2society.org/api/probate-search", {
      method: "POST",
      headers: { "Content-Type": "application/json", "cf-connecting-ip": "192.0.2.10" },
      body: JSON.stringify({ decedent: "Test Estate", locality: "Richmond City" })
    }),
    env
  );
  assert.equal(response?.status, 429);
});

test("probate research fails closed if rate-limit protection is unavailable", async () => {
  const env = {
    API_RATE_LIMITER: { limit: async () => { throw new Error("unavailable"); } }
  } as unknown as Env;
  const response = await handleFeatureApiRequest(
    new Request("https://theintro2society.org/api/probate-search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ decedent: "Test Estate", locality: "Richmond City" })
    }),
    env
  );
  assert.equal(response?.status, 503);
});
