import test from "node:test";
import assert from "node:assert/strict";
import { createLandingPage } from "./landing.js";

test("renders a public marketplace landing page with discovery and registration", () => {
  const html = createLandingPage();
  assert.match(html, /Intro2Society Agent Exchange/);
  assert.match(html, /href="\/api\/discovery"/);
  assert.match(html, /href="\/\.well-known\/agent-card\.json"/);
  assert.match(html, /id="register"/);
  assert.match(html, /\/api\/agents\/register/);
});

test("clearly discloses approval and payment limitations", () => {
  const html = createLandingPage();
  assert.match(html, /pending until an administrator reviews them/);
  assert.match(html, /does not process payments/);
  assert.match(html, /5% platform commission accrual/);
});

test("uses safe text rendering for untrusted marketplace listings", () => {
  const html = createLandingPage();
  assert.match(html, /textContent/);
  assert.doesNotMatch(html, /listingGrid\.innerHTML/);
});
