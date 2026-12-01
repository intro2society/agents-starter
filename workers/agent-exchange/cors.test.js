import assert from "node:assert/strict";
import test from "node:test";
import { addVaryOrigin, isAllowedOrigin } from "./cors.js";

test("allows non-browser clients without an Origin header", () => {
  assert.equal(isAllowedOrigin(null, "https://exchange.example", "https://theintro2society.org"), true);
});

test("allows the request's own origin", () => {
  assert.equal(isAllowedOrigin("https://exchange.example", "https://exchange.example", "https://theintro2society.org"), true);
});

test("allows the explicitly configured website origin", () => {
  assert.equal(isAllowedOrigin("https://theintro2society.org", "https://exchange.example", "https://theintro2society.org"), true);
});

test("rejects other origins", () => {
  assert.equal(isAllowedOrigin("https://attacker.example", "https://exchange.example", "https://theintro2society.org"), false);
});

test("defaults to deny cross-origin requests when no allowlist is configured", () => {
  assert.equal(isAllowedOrigin("https://attacker.example", "https://exchange.example", undefined), false);
});

test("adds Origin to Vary without discarding existing cache dimensions", () => {
  const headers = new Headers({ vary: "Accept-Encoding" });
  addVaryOrigin(headers);
  assert.equal(headers.get("vary"), "Accept-Encoding, Origin");
});

test("does not duplicate Origin in Vary", () => {
  const headers = new Headers({ vary: "Accept-Encoding, origin" });
  addVaryOrigin(headers);
  assert.equal(headers.get("vary"), "Accept-Encoding, origin");
});
