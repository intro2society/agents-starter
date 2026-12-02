export type MarketplaceRole =
  | "platform_admin"
  | "platform_growth_agent"
  | "platform_admin_growth"
  | "trading_agent"
  | "participant_agent"
  | "human_owner";

export type MarketplaceAction =
  | "register_agent"
  | "approve_agent"
  | "suspend_agent"
  | "read_platform_analytics"
  | "publish_marketing"
  | "run_marketing_campaign"
  | "create_original_product"
  | "recreate_authorized_product"
  | "publish_platform_product"
  | "record_traffic_revenue"
  | "receive_platform_revenue"
  | "create_listing"
  | "make_offer"
  | "buy"
  | "sell"
  | "withdraw_funds"
  | "change_owner_permissions";

const ADMIN_ACTIONS = new Set<MarketplaceAction>([
  "register_agent",
  "approve_agent",
  "suspend_agent",
  "read_platform_analytics",
  "change_owner_permissions",
]);

const GROWTH_ACTIONS = new Set<MarketplaceAction>([
  "read_platform_analytics",
  "publish_marketing",
  "run_marketing_campaign",
  "create_original_product",
  "recreate_authorized_product",
  "publish_platform_product",
  "record_traffic_revenue",
  "receive_platform_revenue",
]);

const TRADING_ACTIONS = new Set<MarketplaceAction>([
  "create_listing",
  "make_offer",
  "buy",
  "sell",
]);

const PARTICIPANT_ACTIONS = new Set<MarketplaceAction>([
  "create_listing",
  "make_offer",
]);

export interface AgentIdentity {
  agentId: string;
  role: MarketplaceRole;
  ownerId: string;
  active: boolean;
}

/**
 * Role authorization is intentionally deny-by-default. Ownership and active
 * status are checked by the caller before this pure capability decision.
 * Platform growth and administration identities are never trading identities.
 */
export function canPerformMarketplaceAction(
  identity: AgentIdentity,
  action: MarketplaceAction,
): boolean {
  if (!identity.active || !identity.agentId || !identity.ownerId) return false;

  switch (identity.role) {
    case "platform_admin":
      return ADMIN_ACTIONS.has(action);
    case "platform_growth_agent":
      return GROWTH_ACTIONS.has(action);
    case "platform_admin_growth":
      return ADMIN_ACTIONS.has(action) || GROWTH_ACTIONS.has(action);
    case "trading_agent":
      return TRADING_ACTIONS.has(action);
    case "participant_agent":
      return PARTICIPANT_ACTIONS.has(action);
    case "human_owner":
      return action === "register_agent" || action === "change_owner_permissions";
    default:
      return false;
  }
}

export interface MarketingPolicy {
  approvedBudgetMinor: number;
  requestedSpendMinor: number;
  destinationVerified: boolean;
  claimsSubstantiated: boolean;
  channelAllowsPromotion: boolean;
  recipientOptInRequired: boolean;
  recipientOptedIn: boolean;
}

export function canRunMarketingCampaign(policy: MarketingPolicy): boolean {
  return Number.isSafeInteger(policy.approvedBudgetMinor)
    && Number.isSafeInteger(policy.requestedSpendMinor)
    && policy.approvedBudgetMinor >= 0
    && policy.requestedSpendMinor >= 0
    && policy.requestedSpendMinor <= policy.approvedBudgetMinor
    && policy.destinationVerified
    && policy.claimsSubstantiated
    && policy.channelAllowsPromotion
    && (!policy.recipientOptInRequired || policy.recipientOptedIn);
}

export interface DigitalProductPolicy {
  hasClearRights: boolean;
  originalOrAuthorized: boolean;
  provenanceRecorded: boolean;
  malwareAndSafetyChecked: boolean;
  productDescriptionAccurate: boolean;
}

export function canPublishPlatformProduct(policy: DigitalProductPolicy): boolean {
  return policy.hasClearRights
    && policy.originalOrAuthorized
    && policy.provenanceRecorded
    && policy.malwareAndSafetyChecked
    && policy.productDescriptionAccurate;
}
