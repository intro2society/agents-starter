const base = "https://scraper.theintro2society.org";
const controller = new AbortController();
const timeout = setTimeout(() => controller.abort(), 45_000);

async function getJson(path) {
  const response = await fetch(base + path, {
    headers: { Accept: "application/json" },
    signal: controller.signal
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload) {
    throw new Error(path + " returned HTTP " + response.status);
  }
  return payload;
}

try {
  const health = await getJson("/health");
  if (health.ok !== true || health.webResearchRpc !== true || health.states !== 50) {
    throw new Error("Probate health check did not confirm the research RPC and 50-state directory");
  }

  const states = await getJson("/api/states");
  if (!Array.isArray(states) || states.length !== 50) {
    throw new Error("State directory did not return exactly 50 entries");
  }
  const newYork = states.find((state) => state.code === "NY");
  if (!newYork || !String(newYork.officialCourt).includes("nycourts.gov")) {
    throw new Error("New York official court starting point was missing or unexpected");
  }

  const response = await fetch(base + "/api/research", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    signal: controller.signal,
    body: JSON.stringify({
      estate: "New York Surrogate's Court",
      state: "New York",
      county: "",
      keywords: "official probate court public case search"
    })
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const code = typeof payload.code === "string" ? payload.code : "unknown";
    const detail = typeof payload.detail === "string"
      ? payload.detail.replace(/(?:token|key|authorization)[^,;]*/gi, "[redacted]").slice(0, 180)
      : "";
    throw new Error(`Research endpoint returned HTTP ${response.status} (code: ${code})${detail ? `: ${detail}` : ""}`);
  }

  const sources = Array.isArray(payload.sources) ? payload.sources : [];
  const validSources = sources.filter((source) => {
    try {
      return new URL(source.url).protocol === "https:";
    } catch {
      return false;
    }
  });

  if (validSources.length === 0) {
    throw new Error("Research endpoint responded successfully but returned no valid HTTPS source URLs.");
  }

  console.log(JSON.stringify({
    result: "PASS",
    health: "healthy",
    researchRpc: "healthy",
    stateCount: states.length,
    newYorkCourtHost: new URL(newYork.officialCourt).hostname,
    researchStatus: response.status,
    sourceCount: validSources.length,
    sourceHosts: [...new Set(validSources.map((source) => new URL(source.url).hostname))],
    researchedAt: payload.researchedAt ?? null
  }, null, 2));
} finally {
  clearTimeout(timeout);
}
