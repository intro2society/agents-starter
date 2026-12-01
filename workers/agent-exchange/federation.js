const A2A_VERSION = "1.0";

/** Only active credentials explicitly issued federation:submit may queue cards for review. */
export function hasFederationSubmissionCapability(agent) {
  return Boolean(agent && agent.status === "active" && Array.isArray(agent.scopes) && agent.scopes.includes("federation:submit"));
}

/** Fixed-window federation queue limit; invalid counters fail closed. */
export function isFederationSubmissionRateLimited(attempts, limit = 5) {
  return !Number.isSafeInteger(attempts) || !Number.isSafeInteger(limit) || limit < 1 || attempts > limit;
}
export function normalizeAllowedHostname(value) {
  if (typeof value !== "string") throw new Error("hostname must be text.");
  const hostname = value.trim().toLowerCase();
  if (!hostname || hostname.length > 253 || hostname.endsWith(".") ||
      hostname.includes("/") || hostname.includes(":") || hostname.includes("@") ||
      hostname.includes("*") || hostname.includes("..")) {
    throw new Error("hostname must be a plain fully qualified DNS hostname.");
  }
  let parsed;
  try { parsed = new URL("https://" + hostname); }
  catch { throw new Error("hostname must be a valid DNS hostname."); }
  if (parsed.hostname !== hostname || !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?))*$/.test(hostname) || !hostname.includes(".") ||
      hostname === "localhost" || hostname.endsWith(".localhost") ||
      hostname.endsWith(".local") || hostname.endsWith(".internal") ||
      isIpLiteral(hostname)) {
    throw new Error("hostname must be a public DNS hostname, not an IP or local address.");
  }
  return hostname;
}

const OUTBOUND_DISPATCH_ENABLED = false;

function isIpLiteral(hostname) {
  const host = hostname.replace(/^\[|\]$/g, "");
  return host.includes(":") || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host);
}

function parsePublicHttpsUrl(value, label) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${label} must be an absolute HTTPS URL.`);
  }
  if (url.protocol !== "https:" || url.username || url.password ||
      url.hash || url.search || url.port && url.port !== "443" ||
      !url.hostname.includes(".") || isIpLiteral(url.hostname) ||
      url.hostname === "localhost" || url.hostname.endsWith(".localhost") ||
      url.hostname.endsWith(".local")) {
    throw new Error(`${label} must use a public HTTPS hostname without credentials, query, fragment, or non-standard port.`);
  }
  return url;
}

/**
 * Validates a fetched A2A Agent Card before it is shown for human review.
 * This function performs no network access and is not an SSRF defense by itself.
 */
export function validateRemoteAgentCard(card, { cardUrl, allowedHosts = [] } = {}) {
  if (!card || typeof card !== "object" || Array.isArray(card)) {
    throw new Error("Remote Agent Card must be a JSON object.");
  }
  if (!Array.isArray(allowedHosts) || allowedHosts.length === 0) {
    throw new Error("At least one explicitly approved remote hostname is required.");
  }
  const cardLocation = parsePublicHttpsUrl(cardUrl, "Agent Card URL");
  const host = cardLocation.hostname.toLowerCase();
  const allowlist = new Set(allowedHosts.map((value) => String(value).trim().toLowerCase()));
  if (!allowlist.has(host)) {
    throw new Error("Remote hostname is not on the administrator allowlist.");
  }
  if (!Array.isArray(card.supportedInterfaces) || card.supportedInterfaces.length === 0) {
    throw new Error("Remote Agent Card must declare a supported A2A interface.");
  }
  const selected = card.supportedInterfaces.find((entry) =>
    entry && entry.protocolBinding === "JSONRPC" && entry.protocolVersion === A2A_VERSION
  );
  if (!selected) {
    throw new Error("Remote Agent Card must expose JSONRPC A2A version 1.0.");
  }
  const endpoint = parsePublicHttpsUrl(selected.url, "A2A interface URL");
  if (endpoint.origin !== cardLocation.origin) {
    throw new Error("A2A interface must use the same HTTPS origin as its Agent Card.");
  }
  if ((Array.isArray(card.security) && card.security.length > 0) ||
      (card.security && !Array.isArray(card.security)) ||
      (card.securitySchemes && Object.keys(card.securitySchemes).length > 0)) {
    throw new Error("This federation pilot only supports remote agents that require no authentication.");
  }
  return Object.freeze({
    name: typeof card.name === "string" ? card.name.slice(0, 120) : "Unverified remote agent",
    cardUrl: cardLocation.href,
    endpointUrl: endpoint.href,
    hostname: host,
    protocolBinding: "JSONRPC",
    protocolVersion: A2A_VERSION,
    authentication: "none",
    networkDispatch: "disabled_pending_secure_egress"
  });
}

/** Fail closed until a DNS-pinning egress proxy and operator controls exist. */
export function assertOutboundDispatchDisabled() {
  if (!OUTBOUND_DISPATCH_ENABLED) {
    throw new Error("Outbound A2A delivery is disabled until secure egress enforcement is configured.");
  }
}
