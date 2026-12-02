const endpoint = "https://scraper.theintro2society.org/api/research";
const controller = new AbortController();
const timeout = setTimeout(() => controller.abort(), 45_000);

try {
  const response = await fetch(endpoint, {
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
    endpointStatus: response.status,
    sourceCount: validSources.length,
    sourceHosts: [...new Set(validSources.map((source) => new URL(source.url).hostname))],
    researchedAt: payload.researchedAt ?? null
  }, null, 2));
} finally {
  clearTimeout(timeout);
}
