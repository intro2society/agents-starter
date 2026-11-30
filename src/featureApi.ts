import { isPublicHttpsUrl, readRenderedMarkdown } from "./webResearch";

type RateLimiter = { limit(input: { key: string }): Promise<{ success: boolean }> };
type ProbateEnvironment = Env & {
  BRAVE_SEARCH_API_KEY?: string;
  BROWSER?: { quickAction(action: "markdown", options: { url: string }): Promise<Response> };
  API_RATE_LIMITER?: RateLimiter;
};

function jsonError(message: string, status: number) { return Response.json({ error: message }, { status }); }

async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const value: unknown = await request.json();
    return value !== null && typeof value === "object" ? value as Record<string, unknown> : null;
  } catch { return null; }
}

export async function handleFeatureApiRequest(request: Request, env: Env): Promise<Response | null> {
  const { pathname } = new URL(request.url);
  if (pathname !== "/api/probate-search") return null;
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
  const contentLength = Number(request.headers.get("Content-Length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > 65_536) return jsonError("Request body is too large.", 413);
  const body = await readJson(request);
  if (!body) return jsonError("Expected a JSON request body.", 400);
  const decedent = typeof body.decedent === "string" ? body.decedent.trim() : "";
  const locality = typeof body.locality === "string" ? body.locality.trim() : "";
  if (!decedent || !locality) return jsonError("Enter an estate or decedent name and a Virginia county or independent city.", 400);
  if (decedent.length > 120 || locality.length > 120) return jsonError("Search terms must be 120 characters or fewer.", 413);
  const environment = env as ProbateEnvironment;
  if (environment.API_RATE_LIMITER) {
    const clientIp = request.headers.get("cf-connecting-ip") ?? "anonymous";
    try {
      const result = await environment.API_RATE_LIMITER.limit({ key: "probate-search:" + clientIp });
      if (!result.success) return jsonError("Probate research rate limit reached. Please try again shortly.", 429);
    } catch { return jsonError("Research protection is temporarily unavailable. Please try again shortly.", 503); }
  }
  const apiKey = environment.BRAVE_SEARCH_API_KEY;
  if (!apiKey) return jsonError("Public web search is not configured on this Worker yet. You can still use the official court links and save research entries.", 503);
  const searchUrl = new URL("https://api.search.brave.com/res/v1/web/search");
  searchUrl.searchParams.set("q", decedent + " probate estate records property " + locality + " Virginia");
  searchUrl.searchParams.set("count", "10");
  searchUrl.searchParams.set("safesearch", "strict");
  try {
    const response = await fetch(searchUrl, { headers: { Accept: "application/json", "Accept-Encoding": "gzip", "Cache-Control": "no-cache", "X-Subscription-Token": apiKey } });
    if (!response.ok) { console.error("Probate public web search failed:", response.status); return jsonError("The public web search provider is temporarily unavailable.", 502); }
    const data = await response.json() as { web?: { results?: Array<{ title?: string; url?: string; description?: string; age?: string; page_age?: string }> } };
    const results = (data.web?.results ?? []).flatMap((item) => {
      if (!item.url || !item.title) return [];
      const target = isPublicHttpsUrl(item.url);
      if (!target) return [];
      const host = target.hostname.toLowerCase();
      const official = host === "vacourts.gov" || host.endsWith(".vacourts.gov") || host === "virginia.gov" || host.endsWith(".virginia.gov") || host.endsWith(".gov");
      return [{ title: item.title.slice(0, 240), url: target.toString(), description: (item.description ?? "").slice(0, 700), date: item.age ?? item.page_age ?? null, sourceType: official ? "Government domain — verify the specific record" : "Other public web source — independent verification required" }];
    }).slice(0, 10);
    const browser = environment.BROWSER;
    if (browser) for (const item of results.slice(0, 2)) {
      try { const excerpt = await readRenderedMarkdown(browser, item.url); if (excerpt) item.description += "\n\nRendered public-page excerpt: " + excerpt.slice(0, 1200); }
      catch (error) { console.warn("Probate source page could not be rendered:", error); }
    }
    return Response.json({ results, searchedAt: new Date().toISOString(), query: { decedent, locality } }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { console.error("Probate public web search request failed:", error); return jsonError("The public web search could not be completed. Please try again.", 502); }
}