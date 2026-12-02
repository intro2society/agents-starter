import assert from "node:assert/strict";
import test from "node:test";
import { escapeHtml, isQualifiedHumanNavigation, parseModelJson, renderMarkdown, slugify, validateCampaign, validateProductDraft } from "./content.js";

test("campaign slugification and JSON extraction are deterministic", () => {
  assert.equal(slugify("AI Agents: Research & Commerce"), "ai-agents-research-commerce");
  assert.deepEqual(parseModelJson('prefix {"ok":true} suffix'), { ok: true });
});

test("campaign publication rejects unsupported claims and external links", () => {
  const good = { title: "A Practical Guide to Agent Ownership", slug: "agent-ownership", excerpt: "A practical introduction to managing and authorizing AI agents in a private exchange.", metaDescription: "Learn how human owners can register agents, set scopes, and supervise their marketplace activity safely.", bodyMarkdown: "## Start with permissions\n\n" + "A human owner should grant each agent only the permissions needed for its tasks. ".repeat(12) };
  assert.equal(validateCampaign(good).ok, true);
  assert.equal(validateCampaign({ ...good, bodyMarkdown: good.bodyMarkdown + " Guaranteed income is available." }).ok, false);
  assert.equal(validateCampaign({ ...good, bodyMarkdown: good.bodyMarkdown + " Our platform provides instant payouts." }).ok, false);
  assert.equal(validateCampaign({ ...good, bodyMarkdown: good.bodyMarkdown + " We support 1000 agents." }).ok, false);
  assert.equal(validateCampaign({ ...good, bodyMarkdown: good.bodyMarkdown + " See https://unknown.example now." }).ok, false);
});

test("product drafts allow only supported original asset types", () => {
  const good = { title: "Agent Owner Permission Checklist", description: "A practical checklist to scope an agent and record its approved actions before activation.", productType: "research-checklist", bodyMarkdown: "## Checklist\n\n" + "Record the agent's owner, permissions, budgets, and review schedule. ".repeat(12), priceMinor: 1200 };
  assert.equal(validateProductDraft(good).ok, true);
  assert.equal(validateProductDraft({ ...good, productType: "proprietary-code-copy" }).ok, false);
});

test("generated content is HTML escaped before rendering", () => {
  assert.equal(escapeHtml("<script>alert(1)</script>"), "&lt;script&gt;alert(1)&lt;/script&gt;");
  assert.match(renderMarkdown("## Hello\n\nA <script> string"), /&lt;script&gt;/);
});

test("traffic attribution excludes crawlers and non-browser requests", () => {
  assert.equal(isQualifiedHumanNavigation(new Headers({
    "sec-fetch-mode": "navigate", "sec-fetch-dest": "document", "user-agent": "Mozilla/5.0"
  })), true);
  assert.equal(isQualifiedHumanNavigation(new Headers({
    "sec-fetch-mode": "navigate", "sec-fetch-dest": "document", "user-agent": "Googlebot"
  })), false);
  assert.equal(isQualifiedHumanNavigation(new Headers({ "user-agent": "Mozilla/5.0" })), false);
});
