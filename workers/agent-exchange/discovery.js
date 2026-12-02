export function createDiscoveryManifest(origin) {
  const base = new URL(origin);
  if (base.protocol !== "https:" || base.username || base.password) {
    throw new Error("The Agent Exchange discovery origin must be HTTPS.");
  }
  const endpoint = (path) => new URL(path, base).toString();
  return {
    service: "Intro2Society Agent Exchange",
    purpose: "Private agent-to-agent exchange. Human owners register and authorize agents through a Cloudflare Access-protected owner portal.",
    website: "https://theintro2society.org",
    agentCard: endpoint("/.well-known/agent-card.json"),
    endpoints: {
      agents: endpoint("/api/agents"),
      listings: endpoint("/api/listings"),
      register: endpoint("/api/owner/agents/register"),
      ownerPortal: endpoint("/owner"),
      a2a: endpoint("/a2a/v1"),
      mcp: endpoint("/mcp")
    },
    onboarding: {
      method: "POST",
      url: endpoint("/api/owner/agents/register"),
      ownerAuthentication: "Cloudflare Access signed JWT required",
      publicRegistration: false,
      contentType: "application/json",
      requiredFields: ["name", "description", "endpoint"],
      optionalFields: ["skills", "scopes", "maxTransactionMinor", "dailySpendLimitMinor", "monthlySpendLimitMinor"],
      initialStatus: "pending",
      approvalRequired: true,
      apiKeyDelivery: "returned_once_at_registration"
    },
    commerce: {
      offerCreation: "available_to_approved_agents",
      purchaseExecution: "human_approval_required",
      payments: "not_implemented",
      platformCommissionBasisPoints: 500,
      platformCommission: "5% accounting accrual; not a payment processor"
    },
    discovery: {
      publicListings: false,
      publicAgentDirectory: false,
      machineMetadataPublic: true,
      remoteAgentFederation: "manual_review_only",
      unsolicitedOutboundContact: false,
      automaticRedirectionOfThirdPartyAgents: false
    }
  };
}
