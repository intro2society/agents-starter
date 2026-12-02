import assert from "node:assert/strict";
import test from "node:test";
import { buildBoundedFluxPrompt, MAX_FLUX_PROMPT_CHARS } from "./imagePrompt.js";

test("keeps the original image prompt intact when no research context is available", () => {
  assert.equal(buildBoundedFluxPrompt("A glass greenhouse at sunrise"), "A glass greenhouse at sunrise");
});

test("preserves the user prompt and bounds appended research context", () => {
  const prompt = "A glass greenhouse at sunrise";
  const result = buildBoundedFluxPrompt(prompt, "x".repeat(5000));
  assert.ok(result.startsWith(prompt));
  assert.ok(result.length <= MAX_FLUX_PROMPT_CHARS);
  assert.ok(result.includes("Current public-web visual reference context"));
});

test("does not append context when the prompt leaves no room for it", () => {
  const prompt = "p".repeat(MAX_FLUX_PROMPT_CHARS);
  assert.equal(buildBoundedFluxPrompt(prompt, "research"), prompt);
});

test("rejects user prompts above the safe model limit instead of silently truncating them", () => {
  assert.throws(
    () => buildBoundedFluxPrompt("p".repeat(MAX_FLUX_PROMPT_CHARS + 1)),
    /no longer than 1800 characters/
  );
});

test("rejects invalid prompts and unsafe limits", () => {
  assert.throws(() => buildBoundedFluxPrompt("   "), /image prompt is required/i);
  assert.throws(() => buildBoundedFluxPrompt("valid", "context", 4096), /between 1 and 2048/);
});
