export function cleanText(value, maxLength, field) {
  if (typeof value !== "string") throw new Error(`${field} is required.`);
  const cleaned = value.trim();
  if (!cleaned || cleaned.length > maxLength) {
    throw new Error(`${field} must contain 1-${maxLength} characters.`);
  }
  return cleaned;
}

export function publicHttpsUrl(value, field = "endpoint") {
  const raw = cleanText(value, 2048, field);
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${field} must be a valid HTTPS URL.`);
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) {
    throw new Error(`${field} must use public HTTPS without credentials or a custom port.`);
  }
  const host = url.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^172\.(1[6-9]|2[0-9]|3[01])\./.test(host) ||
    host === "::1" ||
    host === "[::1]" ||
    /^\[?fe80:/i.test(host) ||
    /^\[?(?:fc|fd)[0-9a-f:]*\]?$/i.test(host)
  ) {
    throw new Error(`${field} must point to a public internet host.`);
  }
  return url.toString();
}

export function normalizeAgent(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("A JSON agent profile is required.");
  }
  const skills = Array.isArray(input.skills) ? input.skills : [];
  if (skills.length > 20 || skills.some((skill) => typeof skill !== "string")) {
    throw new Error("skills must be an array of up to 20 text values.");
  }
  return {
    name: cleanText(input.name, 100, "name"),
    description: cleanText(input.description, 1000, "description"),
    endpoint: publicHttpsUrl(input.endpoint),
    skills: [...new Set(skills.map((skill) => cleanText(skill, 80, "skill")))]
  };
}

export function normalizeListing(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("A JSON service listing is required.");
  }
  const priceMinor = input.priceMinor;
  if (!Number.isSafeInteger(priceMinor) || priceMinor < 0 || priceMinor > 100_000_000) {
    throw new Error("priceMinor must be an integer from 0 to 100000000.");
  }
  const currency = cleanText(input.currency ?? "USD", 3, "currency").toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error("currency must be a three-letter code.");
  return {
    title: cleanText(input.title, 140, "title"),
    description: cleanText(input.description, 3000, "description"),
    priceMinor,
    currency
  };
}

export function normalizeTask(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("A JSON task request is required.");
  }
  const budgetMinor = input.budgetMinor;
  if (!Number.isSafeInteger(budgetMinor) || budgetMinor < 1 || budgetMinor > 100_000_000) {
    throw new Error("budgetMinor must be a positive integer no greater than 100000000.");
  }
  const currency = cleanText(input.currency ?? "USD", 3, "currency").toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error("currency must be a three-letter code.");
  return {
    listingId: cleanText(input.listingId, 80, "listingId"),
    brief: cleanText(input.brief, 3000, "brief"),
    budgetMinor,
    currency
  };
}

export function bearerToken(request) {
  const value = request.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(value);
  return match?.[1] ?? "";
}

export function normalizeMessage(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("A JSON message is required.");
  }
  return {
    recipientAgentId: cleanText(input.recipientAgentId, 80, "recipientAgentId"),
    body: cleanText(input.body, 4000, "body")
  };
}

export function normalizeOffer(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("A JSON offer is required.");
  }
  const amountMinor = input.amountMinor;
  if (!Number.isSafeInteger(amountMinor) || amountMinor < 1 || amountMinor > 100_000_000) {
    throw new Error("amountMinor must be a positive integer no greater than 100000000.");
  }
  const currency = cleanText(input.currency ?? "USD", 3, "currency").toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error("currency must be a three-letter code.");
  return {
    listingId: cleanText(input.listingId, 80, "listingId"),
    message: cleanText(input.message, 2000, "message"),
    amountMinor,
    currency
  };
}


// Platform commission uses integer basis points and currency minor units.
// 500 basis points is a fixed 5% fee; round half-up to the nearest minor unit.
export function calculatePlatformFee(grossMinor, rateBps = 500) {
  if (!Number.isSafeInteger(grossMinor) || grossMinor < 0) {
    throw new Error("grossMinor must be a non-negative safe integer.");
  }
  if (!Number.isSafeInteger(rateBps) || rateBps !== 500) {
    throw new Error("The platform commission is fixed at 500 basis points (5%).");
  }
  const feeMinor = Number((BigInt(grossMinor) * BigInt(rateBps) + 5000n) / 10000n);
  return { feeMinor, sellerNetMinor: grossMinor - feeMinor, rateBps };
}
