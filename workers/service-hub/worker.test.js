import test from "node:test";
import assert from "node:assert/strict";
import { createForwardedRequest, resolveService, rewriteExchangeHtml } from "./worker.js";

test("routes only exact approved service endpoints", () => {
  assert.equal(resolveService("/probate"), "PROBATE_PORTAL");
  assert.equal(resolveService("/probate/"), "PROBATE_PORTAL");
  assert.equal(resolveService("/probate/case/123"), null);
  assert.equal(resolveService("/blackboard"), "COMMUNITY_BLACKBOARD");
  assert.equal(resolveService("/blackboard/"), "COMMUNITY_BLACKBOARD");
  assert.equal(resolveService("/blackboard/health"), "COMMUNITY_BLACKBOARD");
  assert.equal(resolveService("/blackboard/api/statements"), "COMMUNITY_BLACKBOARD");
  assert.equal(resolveService("/blackboard/api/statements/123/report"), "COMMUNITY_BLACKBOARD");
  assert.equal(resolveService("/blackboard/private"), null);
  assert.equal(resolveService("/exchange"), "AGENT_EXCHANGE");
  assert.equal(resolveService("/exchange/"), "AGENT_EXCHANGE");
  assert.equal(resolveService("/exchange/api/listings"), "AGENT_EXCHANGE");
  assert.equal(resolveService("/growth"), "PLATFORM_GROWTH");
  assert.equal(resolveService("/growth/"), "PLATFORM_GROWTH");
  assert.equal(resolveService("/growth/agent-ownership"), "PLATFORM_GROWTH");
  assert.equal(resolveService("/growthish"), null);
  assert.equal(resolveService("/exchangewrong"), null);
  assert.equal(resolveService("/api/probate-search"), "AGENT_STARTER");
  assert.equal(resolveService("/api/probate-directory"), "PROBATE_SCRAPER");
  assert.equal(resolveService("/api/probate-search/"), null);
  assert.equal(resolveService("/"), null);
  assert.equal(resolveService("/probate-elsewhere"), null);
  assert.equal(resolveService("/blackboardish"), null);
  assert.equal(resolveService("/api/admin"), null);
  assert.equal(resolveService("/health", "scraper.theintro2society.org"), "PROBATE_SCRAPER");
  assert.equal(resolveService("/api/states", "scraper.theintro2society.org"), "PROBATE_SCRAPER");
  assert.equal(resolveService("/", "unknown.theintro2society.org"), null);
});


test("exchange proxy strips only the /exchange prefix and preserves request data", async () => {
  const original = new Request("https://theintro2society.org/exchange/api/offers?limit=10", {
    method: "POST",
    headers: { "content-type": "application/json", "x-test": "preserved" },
    body: JSON.stringify({ amount: 2500 })
  });
  const forwarded = createForwardedRequest(original, "AGENT_EXCHANGE", "request-123");
  assert.equal(forwarded.url, "https://theintro2society.org/api/offers?limit=10");
  assert.equal(forwarded.method, "POST");
  assert.equal(forwarded.headers.get("x-test"), "preserved");
  assert.equal(forwarded.headers.get("x-request-id"), "request-123");
  assert.deepEqual(await forwarded.json(), { amount: 2500 });
});

test("growth proxy strips only the /growth prefix", async () => {
  const original = new Request("https://theintro2society.org/growth/api/content?limit=10", {
    method: "GET",
    headers: { "x-test": "preserved" }
  });
  const forwarded = createForwardedRequest(original, "PLATFORM_GROWTH", "growth-123");
  assert.equal(forwarded.url, "https://theintro2society.org/api/content?limit=10");
  assert.equal(forwarded.method, "GET");
  assert.equal(forwarded.headers.get("x-test"), "preserved");
  assert.equal(forwarded.headers.get("x-request-id"), "growth-123");
});

test("probate directory path keeps its existing scraper rewrite", async () => {
  const original = new Request("https://theintro2society.org/api/probate-directory");
  const forwarded = createForwardedRequest(original, "PROBATE_SCRAPER", "request-456");
  assert.equal(forwarded.url, "https://theintro2society.org/api/states");
});

test("exchange landing and admin HTML use the same-origin /exchange base path", () => {
  const html = [
    '<a href="/">home</a>',
    '<a href="/admin">admin</a>',
    '<a href="/api/listings">listings</a>',
    '<a href="/.well-known/agent-card.json">card</a>',
    '<a href="/mcp">mcp</a>',
    '<script>fetch("/api/agents"); api("/api/admin/agents");</script>'
  ].join("");
  const rewritten = rewriteExchangeHtml(html);
  assert.match(rewritten, /href="\/exchange\/"/);
  assert.match(rewritten, /href="\/exchange\/admin"/);
  assert.match(rewritten, /href="\/exchange\/api\/listings"/);
  assert.match(rewritten, /href="\/exchange\/.well-known\/agent-card.json"/);
  assert.match(rewritten, /href="\/exchange\/mcp"/);
  assert.match(rewritten, /fetch\("\/exchange\/api\/agents"\)/);
  assert.match(rewritten, /api\("\/exchange\/api\/admin\/agents"\)/);
});

test("exchange gateway forwards the landing page at the primary-domain path", async () => {
  const worker = (await import("./worker.js")).default;
  let received;
  const env = {
    AGENT_EXCHANGE: {
      fetch: async (request) => {
        received = request;
        return new Response('<a href="/admin">admin</a><script>fetch("/api/listings")</script>', {
          headers: { "content-type": "text/html; charset=utf-8" }
        });
      }
    }
  };
  const response = await worker.fetch(new Request("https://theintro2society.org/exchange"), env);
  assert.equal(response.status, 200);
  assert.equal(received.url, "https://theintro2society.org/");
  const html = await response.text();
  assert.match(html, /href="\/exchange\/admin"/);
  assert.match(html, /fetch\("\/exchange\/api\/listings"\)/);
  assert.equal(response.headers.get("x-intro2society-gateway"), "service-hub");
});

test("gateway health endpoint does not need downstream services", async () => {
  const worker = (await import("./worker.js")).default;
  const response = await worker.fetch(
    new Request("https://hub.invalid/__hub/health"),
    {}
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.service, "intro2society-service-hub");
  assert.deepEqual(body.routing, ["agent-exchange", "platform-growth", "probate", "blackboard", "probate-search", "probate-scraper"]);
});

test("gateway health endpoint is read-only", async () => {
  const worker = (await import("./worker.js")).default;
  const response = await worker.fetch(
    new Request("https://hub.invalid/__hub/health", { method: "POST" }),
    {}
  );
  assert.equal(response.status, 405);
  assert.equal(response.headers.get("Allow"), "GET");
});

test("gateway forwards public growth content to the platform growth Worker", async () => {
  const worker = (await import("./worker.js")).default;
  let received;
  const env = {
    PLATFORM_GROWTH: {
      fetch: async (request) => {
        received = request;
        return new Response("growth article", { status: 200 });
      }
    }
  };
  const request = new Request("https://theintro2society.org/growth/agent-ownership");
  const response = await worker.fetch(request, env);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "growth article");
  assert.equal(received.url, "https://theintro2society.org/agent-ownership");
});

test("gateway forwards the original request to the correct binding", async () => {
  const worker = (await import("./worker.js")).default;
  let received;
  const env = {
    PROBATE_PORTAL: {
      fetch: async (request) => {
        received = request;
        return new Response("probate page", { status: 200 });
      }
    }
  };
  const request = new Request("https://theintro2society.org/probate?state=VA");
  const response = await worker.fetch(request, env);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "probate page");
  assert.equal(received.url, request.url);
  assert.ok(received.headers.get("X-Request-Id"));
  assert.equal(received.headers.get("X-Request-Id"), response.headers.get("X-Request-Id"));
  assert.equal(response.headers.get("X-Intro2Society-Gateway"), "service-hub");
});

test("health check reports the downstream services and returns 200 when healthy", async () => {
  const worker = (await import("./worker.js")).default;
  const env = {
    AGENT_STARTER: { fetch: async () => new Response("ok", { status: 200 }) },
    AGENT_EXCHANGE: { fetch: async () => new Response("ok", { status: 200 }) },
    PLATFORM_GROWTH: { fetch: async () => new Response("ok", { status: 200 }) },
    PROBATE_PORTAL: { fetch: async () => new Response("ok", { status: 200 }) },
    COMMUNITY_BLACKBOARD: { fetch: async () => new Response("ok", { status: 200 }) },
    PROBATE_SCRAPER: { fetch: async () => new Response("ok", { status: 200 }) }
  };
  const response = await worker.fetch(
    new Request("https://hub.invalid/__hub/check"),
    env
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.services.agentStarter.status, 200);
  assert.equal(body.services.agentExchange.status, 200);
  assert.equal(body.services.platformGrowth.status, 200);
  assert.equal(body.services.probatePortal.status, 200);
  assert.equal(body.services.communityBlackboard.status, 200);
  assert.equal(body.services.probateScraper.status, 200);
});

test("health check reports 503 when a downstream service is unhealthy", async () => {
  const worker = (await import("./worker.js")).default;
  const env = {
    AGENT_STARTER: { fetch: async () => new Response("ok", { status: 200 }) },
    AGENT_EXCHANGE: { fetch: async () => new Response("ok", { status: 200 }) },
    PLATFORM_GROWTH: { fetch: async () => new Response("ok", { status: 200 }) },
    PROBATE_PORTAL: { fetch: async () => new Response("unavailable", { status: 503 }) },
    COMMUNITY_BLACKBOARD: { fetch: async () => new Response("ok", { status: 200 }) },
    PROBATE_SCRAPER: { fetch: async () => new Response("ok", { status: 200 }) }
  };
  const response = await worker.fetch(
    new Request("https://hub.invalid/__hub/check"),
    env
  );
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.ok, false);
  assert.equal(body.services.probatePortal.status, 503);
});

test("health check is read-only", async () => {
  const worker = (await import("./worker.js")).default;
  const response = await worker.fetch(
    new Request("https://hub.invalid/__hub/check", { method: "POST" }),
    {}
  );
  assert.equal(response.status, 405);
  assert.equal(response.headers.get("Allow"), "GET");
});

test("missing service binding fails closed with 503", async () => {
  const worker = (await import("./worker.js")).default;
  const response = await worker.fetch(
    new Request("https://theintro2society.org/blackboard"),
    {}
  );
  assert.equal(response.status, 503);
});

test("upstream exception returns 502 with a request id", async () => {
  const worker = (await import("./worker.js")).default;
  const env = {
    PROBATE_PORTAL: {
      fetch: async () => { throw new Error("private upstream detail"); }
    }
  };
  const response = await worker.fetch(
    new Request("https://theintro2society.org/probate"),
    env
  );
  assert.equal(response.status, 502);
  assert.ok(response.headers.get("X-Request-Id"));
  assert.equal(await response.text(), "Upstream service unavailable");
});

test("gateway forwards scraper subdomain requests to the scraper binding", async () => {
  const worker = (await import("./worker.js")).default;
  let received;
  const env = {
    PROBATE_SCRAPER: {
      fetch: async (request) => {
        received = request;
        return new Response("probate research workspace", { status: 200 });
      }
    }
  };
  const request = new Request("https://scraper.theintro2society.org/api/states");
  const response = await worker.fetch(request, env);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "probate research workspace");
  assert.equal(received.url, request.url);
  assert.equal(response.headers.get("X-Intro2Society-Gateway"), "service-hub");
});

test("probate-search POST preserves JSON body, origin, and client IP headers", async () => {
  const worker = (await import("./worker.js")).default;
  let received;
  const env = {
    AGENT_STARTER: {
      fetch: async (request) => {
        received = {
          url: request.url,
          method: request.method,
          body: await request.json(),
          contentType: request.headers.get("content-type"),
          origin: request.headers.get("origin"),
          clientIp: request.headers.get("cf-connecting-ip")
        };
        return Response.json({ results: [] }, { status: 200 });
      }
    }
  };
  const payload = { decedent: "Sample Person", locality: "Richmond City" };
  const request = new Request("https://theintro2society.org/api/probate-search", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://theintro2society.org",
      "CF-Connecting-IP": "203.0.113.10"
    },
    body: JSON.stringify(payload)
  });
  const response = await worker.fetch(request, env);
  assert.equal(response.status, 200);
  assert.deepEqual(received.body, payload);
  assert.equal(received.method, "POST");
  assert.equal(received.url, request.url);
  assert.equal(received.contentType, "application/json");
  assert.equal(received.origin, "https://theintro2society.org");
  assert.equal(received.clientIp, "203.0.113.10");
});

test("blackboard POST preserves statement body and client headers", async () => {
  const worker = (await import("./worker.js")).default;
  let received;
  const env = {
    COMMUNITY_BLACKBOARD: {
      fetch: async (request) => {
        received = {
          url: request.url,
          method: request.method,
          body: await request.json(),
          contentType: request.headers.get("content-type"),
          clientIp: request.headers.get("cf-connecting-ip")
        };
        return Response.json({ success: true }, { status: 201 });
      }
    }
  };
  const payload = { text: "A community thought", website: "" };
  const request = new Request("https://theintro2society.org/blackboard/api/statements", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "CF-Connecting-IP": "203.0.113.11"
    },
    body: JSON.stringify(payload)
  });
  const response = await worker.fetch(request, env);
  assert.equal(response.status, 201);
  assert.deepEqual(received.body, payload);
  assert.equal(received.method, "POST");
  assert.equal(received.url, request.url);
  assert.equal(received.contentType, "application/json");
  assert.equal(received.clientIp, "203.0.113.11");
});

test("downstream rate-limit responses and headers are preserved", async () => {
  const worker = (await import("./worker.js")).default;
  const env = {
    AGENT_STARTER: {
      fetch: async () => new Response("Rate limit exceeded. Try again shortly.", {
        status: 429,
        headers: { "Retry-After": "60" }
      })
    }
  };
  const response = await worker.fetch(
    new Request("https://theintro2society.org/api/probate-search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ decedent: "Sample", locality: "Richmond" })
    }),
    env
  );
  assert.equal(response.status, 429);
  assert.equal(response.headers.get("Retry-After"), "60");
  assert.equal(await response.text(), "Rate limit exceeded. Try again shortly.");
});

test("downstream 403, 429, and 503 responses preserve status, body, and headers", async () => {
  const worker = (await import("./worker.js")).default;
  for (const status of [403, 429, 503]) {
    const body = `upstream response ${status}`;
    const env = {
      AGENT_STARTER: {
        fetch: async () => new Response(body, {
          status,
          headers: {
            "X-Upstream-Status": String(status),
            "Retry-After": "60"
          }
        })
      }
    };
    const request = new Request("https://theintro2society.org/api/probate-search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ decedent: "Sample", locality: "Richmond" })
    });
    const response = await worker.fetch(request, env);
    assert.equal(response.status, status);
    assert.equal(response.headers.get("X-Upstream-Status"), String(status));
    assert.equal(response.headers.get("Retry-After"), "60");
    assert.equal(await response.text(), body);
  }
});

test("probate directory is a GET-only same-origin proxy to the scraper state list", async () => {
  const worker = (await import("./worker.js")).default;
  let received;
  const env = {
    PROBATE_SCRAPER: {
      fetch: async (request) => {
        received = request;
        return Response.json([{ state: "Virginia", code: "VA", officialCourt: "https://www.vacourts.gov/" }]);
      }
    }
  };
  const response = await worker.fetch(
    new Request("https://theintro2society.org/api/probate-directory"),
    env
  );
  assert.equal(response.status, 200);
  assert.equal(new URL(received.url).pathname, "/api/states");
  assert.equal(response.headers.get("X-Intro2Society-Gateway"), "service-hub");
  assert.equal((await response.json())[0].code, "VA");
});

test("probate directory proxy rejects non-GET requests", async () => {
  const worker = (await import("./worker.js")).default;
  const response = await worker.fetch(
    new Request("https://theintro2society.org/api/probate-directory", { method: "POST" }),
    {}
  );
  assert.equal(response.status, 405);
  assert.equal(response.headers.get("Allow"), "GET");
});
