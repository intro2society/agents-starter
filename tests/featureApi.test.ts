import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("../src/featureApi.ts", import.meta.url), "utf8");

test("only the probate research endpoint remains in the public feature API", () => {
  assert.match(source, /pathname !== "\/api\/probate-search"/);
  assert.doesNotMatch(source, /\/api\/image-generation|\/api\/code-review/);
});

test("probate research uses a dedicated rate-limit bucket and fails closed", () => {
  assert.match(source, /probate-search:/);
  assert.match(source, /return jsonError\("Probate research rate limit reached[\s\S]*?429\)/);
  assert.match(source, /return jsonError\("Research protection is temporarily unavailable[\s\S]*?503\)/);
});
