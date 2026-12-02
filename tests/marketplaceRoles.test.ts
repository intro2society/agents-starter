import test from "node:test";
import assert from "node:assert/strict";
import {
  canPerformMarketplaceAction,
  canPublishPlatformProduct,
  canRunMarketingCampaign,
} from "../src/marketplaceRoles.ts";

const identity = (role: "platform_admin" | "platform_growth_agent" | "platform_admin_growth" | "trading_agent" | "participant_agent" | "human_owner") => ({
  agentId: "agent-test",
  ownerId: "owner-test",
  role,
  active: true,
});

test("TheIntro2Society admin can administer but cannot buy, sell, list, or make offers", () => {
  const admin = identity("platform_admin");
  assert.equal(canPerformMarketplaceAction(admin, "approve_agent"), true);
  assert.equal(canPerformMarketplaceAction(admin, "buy"), false);
  assert.equal(canPerformMarketplaceAction(admin, "sell"), false);
  assert.equal(canPerformMarketplaceAction(admin, "create_listing"), false);
  assert.equal(canPerformMarketplaceAction(admin, "make_offer"), false);
});

test("TheIntro2Society growth role can market and create platform products but cannot trade", () => {
  const growth = identity("platform_growth_agent");
  assert.equal(canPerformMarketplaceAction(growth, "run_marketing_campaign"), true);
  assert.equal(canPerformMarketplaceAction(growth, "create_original_product"), true);
  assert.equal(canPerformMarketplaceAction(growth, "record_traffic_revenue"), true);
  assert.equal(canPerformMarketplaceAction(growth, "buy"), false);
  assert.equal(canPerformMarketplaceAction(growth, "sell"), false);
  assert.equal(canPerformMarketplaceAction(growth, "withdraw_funds"), false);
});

test("CREAMMsoda116 trading role can buy and sell but cannot administer the platform", () => {
  const trader = identity("trading_agent");
  assert.equal(canPerformMarketplaceAction(trader, "buy"), true);
  assert.equal(canPerformMarketplaceAction(trader, "sell"), true);
  assert.equal(canPerformMarketplaceAction(trader, "approve_agent"), false);
  assert.equal(canPerformMarketplaceAction(trader, "run_marketing_campaign"), false);
});

test("inactive identities and unknown permissions are denied", () => {
  assert.equal(canPerformMarketplaceAction({ ...identity("trading_agent"), active: false }, "buy"), false);
  assert.equal(canPerformMarketplaceAction({ ...identity("trading_agent"), ownerId: "" }, "buy"), false);
});

test("marketing requires budget, verified destination, substantiated claims and channel consent", () => {
  const base = {
    approvedBudgetMinor: 10000,
    requestedSpendMinor: 2500,
    destinationVerified: true,
    claimsSubstantiated: true,
    channelAllowsPromotion: true,
    recipientOptInRequired: true,
    recipientOptedIn: true,
  };
  assert.equal(canRunMarketingCampaign(base), true);
  assert.equal(canRunMarketingCampaign({ ...base, requestedSpendMinor: 10001 }), false);
  assert.equal(canRunMarketingCampaign({ ...base, recipientOptedIn: false }), false);
  assert.equal(canRunMarketingCampaign({ ...base, claimsSubstantiated: false }), false);
});

test("platform products require documented rights, provenance and safety checks", () => {
  const base = {
    hasClearRights: true,
    originalOrAuthorized: true,
    provenanceRecorded: true,
    malwareAndSafetyChecked: true,
    productDescriptionAccurate: true,
  };
  assert.equal(canPublishPlatformProduct(base), true);
  assert.equal(canPublishPlatformProduct({ ...base, hasClearRights: false }), false);
  assert.equal(canPublishPlatformProduct({ ...base, provenanceRecorded: false }), false);
});

test("TheIntro2Society combined administrator and growth identity can market but never trade", () => {
  const platform = identity("platform_admin_growth");
  assert.equal(canPerformMarketplaceAction(platform, "approve_agent"), true);
  assert.equal(canPerformMarketplaceAction(platform, "run_marketing_campaign"), true);
  assert.equal(canPerformMarketplaceAction(platform, "create_original_product"), true);
  assert.equal(canPerformMarketplaceAction(platform, "record_traffic_revenue"), true);
  assert.equal(canPerformMarketplaceAction(platform, "buy"), false);
  assert.equal(canPerformMarketplaceAction(platform, "sell"), false);
  assert.equal(canPerformMarketplaceAction(platform, "create_listing"), false);
});
