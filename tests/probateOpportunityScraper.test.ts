import assert from "node:assert/strict";
import test from "node:test";
// @ts-expect-error Recovered Worker snapshot is JavaScript without a declaration file.
import worker from "../recovered-production-workers/probate-opportunity-scraper/worker.js";

test("health reports the private WebResearchService RPC as ready", async () => {
  const response = await worker.fetch(
    new Request("https://scraper.example/health"),
    {
      AGENT_STARTER: {
        ping: async () => ({ ok: true, entrypoint: "WebResearchService" })
      }
    }
  );

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true,
    states: 50,
    workspace: true,
    webResearchEnabled: true,
    webResearchRpc: true
  });
});

test("health fails closed when the private RPC is unavailable", async () => {
  const response = await worker.fetch(
    new Request("https://scraper.example/health"),
    {
      AGENT_STARTER: {
        ping: async () => {
          throw new Error("RPC unavailable");
        }
      }
    }
  );

  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.ok, false);
  assert.equal(body.webResearchEnabled, true);
  assert.equal(body.webResearchRpc, false);
});

test("states endpoint exposes exactly 50 official judiciary starting points", async () => {
  const response = await worker.fetch(
    new Request("https://scraper.example/api/states"),
    {}
  );

  assert.equal(response.status, 200);
  const states = (await response.json()) as Array<{
    state: string;
    code: string;
    officialCourt: string;
  }>;
  assert.equal(states.length, 50);
  assert.deepEqual(states.find((state) => state.code === "NY"), {
    state: "New York",
    code: "NY",
    officialCourt: "https://www.nycourts.gov/"
  });
});

test("research rejects non-JSON content types before parsing", async () => {
  let called = false;
  const response = await worker.fetch(
    new Request("https://scraper.example/api/research", {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: '{"estate":"Sample Estate","state":"Virginia"}'
    }),
    {
      AGENT_STARTER: {
        research: async () => {
          called = true;
          return { sources: [] };
        }
      }
    }
  );

  assert.equal(response.status, 415);
  assert.equal(called, false);
});

test("research measures the request limit in UTF-8 bytes, not characters", async () => {
  let called = false;
  const response = await worker.fetch(
    new Request("https://scraper.example/api/research", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ estate: "😀".repeat(3000), state: "Virginia" })
    }),
    {
      AGENT_STARTER: {
        research: async () => {
          called = true;
          return { sources: [] };
        }
      }
    }
  );

  assert.equal(response.status, 413);
  assert.equal(called, false);
});

test("research cancels an oversized streamed body without reading further chunks", async () => {
  let cancelCalled = false;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      controller.enqueue(new Uint8Array(8193));
    },
    cancel() {
      cancelCalled = true;
    }
  });
  const response = await worker.fetch(
    new Request("https://scraper.example/api/research", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: stream,
      // Node's Request implementation requires duplex for a streaming body.
      duplex: "half"
    } as RequestInit),
    { AGENT_STARTER: { research: async () => ({ sources: [] }) } }
  );

  assert.equal(response.status, 413);
  assert.equal(cancelCalled, true);
});

test("research rejects invalid state input before calling the private RPC", async () => {
  let called = false;
  const response = await worker.fetch(
    new Request("https://scraper.example/api/research", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ estate: "Sample Estate", state: "Not a state" })
    }),
    {
      AGENT_STARTER: {
        research: async () => {
          called = true;
          return { sources: [] };
        }
      }
    }
  );

  assert.equal(response.status, 400);
  assert.equal(called, false);
});

test("research delegates bounded public-web research through the private RPC", async () => {
  let invocation: [string, number, boolean, string] | undefined;
  const response = await worker.fetch(
    new Request("https://scraper.example/api/research", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "CF-Connecting-IP": "203.0.113.20"
      },
      body: JSON.stringify({
        estate: "Sample Estate",
        state: "Virginia",
        county: "Richmond City",
        keywords: "property"
      })
    }),
    {
      AGENT_STARTER: {
        research: async (...args: [string, number, boolean, string]) => {
          invocation = args;
          return {
            sources: [{ title: "Official source", url: "https://courts.example.gov/" }],
            researchedAt: "2026-12-02T00:00:00.000Z",
            note: "Research leads require independent verification."
          };
        }
      }
    }
  );

  assert.equal(response.status, 200);
  assert.ok(invocation);
  assert.equal(
    invocation[0],
    "Sample Estate probate estate records property Richmond City Virginia property"
  );
  assert.equal(invocation[1], 5);
  assert.equal(invocation[2], true);
  assert.equal(invocation[3], "probate-scraper:203.0.113.20");
  const body = await response.json();
  assert.equal(body.sources.length, 1);
  assert.equal(body.sources[0].title, "Official source");
  assert.equal(response.headers.get("Cache-Control"), "no-store");
});

test("research maps upstream rate limits to HTTP 429 with retry guidance", async () => {
  const response = await worker.fetch(
    new Request("https://scraper.example/api/research", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ estate: "Sample Estate", state: "Virginia" })
    }),
    {
      AGENT_STARTER: {
        research: async () => {
          throw new Error("Research rate limit exceeded.");
        }
      }
    }
  );

  assert.equal(response.status, 429);
  assert.equal(response.headers.get("Retry-After"), "60");
  assert.equal((await response.json()).code, "rate_limited");
});

test("research maps provider failures to a bounded HTTP 502 response", async () => {
  const response = await worker.fetch(
    new Request("https://scraper.example/api/research", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ estate: "Sample Estate", state: "Virginia" })
    }),
    {
      AGENT_STARTER: {
        research: async () => {
          throw new Error("Web search provider returned HTTP 422.");
        }
      }
    }
  );

  assert.equal(response.status, 502);
  const body = await response.json();
  assert.equal(body.code, "research_unavailable");
  assert.equal(body.error, "The public-web research request could not be completed.");
});
