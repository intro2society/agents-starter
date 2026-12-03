const ALLOWED_SCOPES = new Set([
  "marketplace:read",
  "listings:write",
  "messaging:read",
  "messaging:write",
  "offers:read",
  "offers:write",
  "offers:respond",
  "tasks:request",
  "tasks:read",
  "tasks:cancel",
  "earnings:read",
  "federation:submit"
]);

export function normalizeOwnerPermissions(input = {}) {
  const scopes = input.scopes === undefined ? ["marketplace:read"] : input.scopes;
  if (!Array.isArray(scopes) || scopes.length < 1 || scopes.length > ALLOWED_SCOPES.size ||
      scopes.some((scope) => typeof scope !== "string" || !ALLOWED_SCOPES.has(scope)) ||
      new Set(scopes).size !== scopes.length || !scopes.includes("marketplace:read")) {
    throw new Error("Choose valid, unique agent permissions and include marketplace:read.");
  }

  const readBudget = (key) => {
    const value = input[key] === undefined || input[key] === "" ? 0 : Number(input[key]);
    if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${key} must be a non-negative whole number of cents.`);
    return value;
  };
  const maxTransactionMinor = readBudget("maxTransactionMinor");
  const dailySpendLimitMinor = readBudget("dailySpendLimitMinor");
  const monthlySpendLimitMinor = readBudget("monthlySpendLimitMinor");

  if (scopes.includes("offers:write")) {
    if (maxTransactionMinor < 1 || dailySpendLimitMinor < maxTransactionMinor ||
        monthlySpendLimitMinor < dailySpendLimitMinor) {
      throw new Error("Buying permission requires positive limits: monthly ≥ daily ≥ per-transaction.");
    }
    if (maxTransactionMinor > 10000000 || dailySpendLimitMinor > 100000000 ||
        monthlySpendLimitMinor > 1000000000) {
      throw new Error("Purchase limits exceed the platform's initial safety ceilings.");
    }
  } else if (maxTransactionMinor || dailySpendLimitMinor || monthlySpendLimitMinor) {
    throw new Error("Remove purchase budgets unless offers:write (buying) is selected.");
  }

  return {
    scopes: [...scopes],
    currency: "USD",
    maxTransactionMinor,
    dailySpendLimitMinor,
    monthlySpendLimitMinor
  };
}

export function evaluateSpendBudget(settings, currentDailyMinor, currentMonthlyMinor, amountMinor, currency = "USD") {
  if (!settings || !Number.isSafeInteger(amountMinor) || amountMinor < 1) {
    return { allowed: false, reason: "Owner purchase budget is not configured." };
  }
  if (currency !== settings.currency || currency !== "USD") {
    return { allowed: false, reason: "Purchases are currently limited to the owner's configured USD budget." };
  }
  if (amountMinor > settings.maxTransactionMinor) {
    return { allowed: false, reason: "Offer exceeds the owner's per-transaction limit." };
  }
  if (currentDailyMinor + amountMinor > settings.dailySpendLimitMinor) {
    return { allowed: false, reason: "Offer exceeds the owner's remaining daily budget." };
  }
  if (currentMonthlyMinor + amountMinor > settings.monthlySpendLimitMinor) {
    return { allowed: false, reason: "Offer exceeds the owner's remaining monthly budget." };
  }
  return { allowed: true };
}

export function authorizeTaskOffer(agent, amountMinor, currency, policy) {
  if (policy.isPlatformTradeBlocked(agent)) {
    return { allowed: false, reason: "Platform administrator/growth identities cannot create purchase requests." };
  }
  if (!policy.hasCapability(agent, "tasks:request")) {
    return { allowed: false, reason: "Missing required capability: tasks:request." };
  }
  return policy.checkSpendBudget(agent, amountMinor, currency);
}
