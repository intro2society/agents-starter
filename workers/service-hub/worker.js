export function resolveService(pathname, hostname = "theintro2society.org") {
  if (hostname === "scraper.theintro2society.org") {
    return "PROBATE_SCRAPER";
  }
  if (hostname !== "theintro2society.org") return null;
  if (pathname === "/exchange" || pathname === "/exchange/" || pathname.startsWith("/exchange/")) {
    return "AGENT_EXCHANGE";
  }
  if (pathname === "/growth" || pathname === "/growth/" || pathname.startsWith("/growth/")) {
    return "PLATFORM_GROWTH";
  }
  if (pathname === "/probate" || pathname === "/probate/") {
    return "PROBATE_PORTAL";
  }
  if (
    pathname === "/blackboard" ||
    pathname === "/blackboard/" ||
    pathname === "/blackboard/health" ||
    pathname.startsWith("/blackboard/api/")
  ) {
    return "COMMUNITY_BLACKBOARD";
  }
  if (pathname === "/api/probate-search") {
    return "AGENT_STARTER";
  }
  if (pathname === "/api/probate-directory") {
    return "PROBATE_SCRAPER";
  }
  return null;
}

export function rewriteExchangeHtml(html) {
  return html
    .replaceAll('href="/api/', 'href="/exchange/api/')
    .replaceAll('href="/.well-known/', 'href="/exchange/.well-known/')
    .replaceAll('href="/mcp"', 'href="/exchange/mcp"')
    .replaceAll('href="/a2a/', 'href="/exchange/a2a/')
    .replaceAll('href="/admin"', 'href="/exchange/admin"')
    .replaceAll('href="/"', 'href="/exchange/"')
    .replaceAll('fetch("/api/', 'fetch("/exchange/api/')
    .replaceAll('api("/api/', 'api("/exchange/api/');
}

export function createForwardedRequest(request, bindingName, requestId) {
  const headers = new Headers(request.headers);
  headers.set("X-Request-Id", requestId);
  let targetUrl = request.url;
  if (bindingName === "AGENT_EXCHANGE") {
    const url = new URL(request.url);
    const suffix = url.pathname.slice("/exchange".length);
    url.pathname = suffix || "/";
    targetUrl = url.toString();
  } else if (bindingName === "PLATFORM_GROWTH") {
    const url = new URL(request.url);
    const suffix = url.pathname.slice("/growth".length);
    url.pathname = suffix || "/";
    targetUrl = url.toString();
  } else if (new URL(request.url).pathname === "/api/probate-directory") {
    targetUrl = new URL("/api/states", request.url).toString();
  }
  const withRequestId = new Request(request, { headers });
  return targetUrl === request.url ? withRequestId : new Request(targetUrl, withRequestId);
}

async function checkService(binding, request) {
  try {
    const response = await binding.fetch(request);
    return {
      ok: response.ok,
      status: response.status
    };
  } catch {
    return { ok: false, status: 502 };
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/__hub/health") {
      if (request.method !== "GET") {
        return new Response("Method not allowed", {
          status: 405,
          headers: { Allow: "GET" }
        });
      }
      return Response.json({
        ok: true,
        service: "intro2society-service-hub",
        routing: ["agent-exchange", "platform-growth", "probate", "blackboard", "probate-search", "probate-scraper"]
      }, {
        headers: { "Cache-Control": "no-store" }
      });
    }

    if (url.pathname === "/__hub/check") {
      if (request.method !== "GET") {
        return new Response("Method not allowed", {
          status: 405,
          headers: { Allow: "GET" }
        });
      }

      const checks = await Promise.all([
        checkService(
          env.AGENT_STARTER,
          new Request("https://internal.invalid/api/health")
        ),
        checkService(
          env.AGENT_EXCHANGE,
          new Request("https://internal.invalid/api/health")
        ),
        checkService(
          env.PLATFORM_GROWTH,
          new Request("https://internal.invalid/health")
        ),
        checkService(
          env.PROBATE_PORTAL,
          new Request("https://internal.invalid/probate")
        ),
        checkService(
          env.COMMUNITY_BLACKBOARD,
          new Request("https://internal.invalid/blackboard/health")
        ),
        checkService(
          env.PROBATE_SCRAPER,
          new Request("https://internal.invalid/health")
        )
      ]);

      const services = {
        agentStarter: checks[0],
        agentExchange: checks[1],
        platformGrowth: checks[2],
        probatePortal: checks[3],
        communityBlackboard: checks[4],
        probateScraper: checks[5]
      };
      const ok = Object.values(services).every((result) => result.ok);

      console.log(JSON.stringify({
        event: "service_health_check",
        ok,
        services: Object.fromEntries(
          Object.entries(services).map(([name, result]) => [name, result.status])
        )
      }));
      return Response.json({ ok, services }, {
        status: ok ? 200 : 503,
        headers: { "Cache-Control": "no-store" }
      });
    }

    if (url.pathname === "/api/probate-directory" && request.method !== "GET") {
      return new Response("Method not allowed", { status: 405, headers: { Allow: "GET" } });
    }

    const bindingName = resolveService(url.pathname, url.hostname);
    if (!bindingName) {
      return new Response("Not found", { status: 404 });
    }

    const service = env[bindingName];
    if (!service || typeof service.fetch !== "function") {
      return new Response("Service temporarily unavailable", { status: 503 });
    }

    const requestId = crypto.randomUUID();
    const startedAt = Date.now();
    try {
      const forwardedRequest = createForwardedRequest(request, bindingName, requestId);
      const response = await service.fetch(forwardedRequest);
      const durationMs = Date.now() - startedAt;
      const headers = new Headers(response.headers);
      headers.set("X-Intro2Society-Gateway", "service-hub");
      headers.set("X-Request-Id", requestId);
      console.log(JSON.stringify({
        event: "service_forward",
        requestId,
        service: bindingName,
        method: request.method,
        path: url.pathname,
        status: response.status,
        durationMs
      }));
      let responseBody = response.body;
      if (bindingName === "AGENT_EXCHANGE" && (headers.get("content-type") || "").includes("text/html")) {
        responseBody = rewriteExchangeHtml(await response.text());
        headers.delete("content-length");
        headers.delete("content-md5");
        headers.delete("etag");
      }
      return new Response(responseBody, {
        status: response.status,
        statusText: response.statusText,
        headers
      });
    } catch (error) {
      console.error(JSON.stringify({
        event: "service_forward_error",
        requestId,
        service: bindingName,
        method: request.method,
        path: url.pathname,
        durationMs: Date.now() - startedAt,
        error: error instanceof Error ? error.message : "Unknown upstream error"
      }));
      return new Response("Upstream service unavailable", {
        status: 502,
        headers: { "X-Request-Id": requestId }
      });
    }
  }
};
