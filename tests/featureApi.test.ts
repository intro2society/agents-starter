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
  assert.match(source, /Probate research rate limit reached/);
  assert.match(source, /Research protection is temporarily unavailable/);
  assert.match(source, /429/);
  assert.match(source, /503/);
});
