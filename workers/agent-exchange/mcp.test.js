import test from "node:test";
import assert from "node:assert/strict";
import { handleMCP } from "./mcp.js";
import { normalizeListing, normalizeMessage, normalizeOffer } from "./domain.js";

const meta = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "Intro2SocietyTest", version: "1.0.0" },
  "io.modelcontextprotocol/clientCapabilities": {}
};

function request(method, id, params = {}) {
  const body = { jsonrpc: "2.0", id, method, params: { ...params, _meta: meta } };
  return new Request("https://exchange.example/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": method,
      ...(params.name ? { "mcp-name": params.name } : {})
    },
    body: JSON.stringify(body)
  });
}

test("MCP tools/list advertises the marketplace tools", async () => {
  const response = await handleMCP(request("tools/list", 1), {
    agent: { id: "agent-1", status: "active", scopes: ["marketplace:read","listings:write","messaging:read","messaging:write","offers:read","offers:write","offers:respond","tasks:request","tasks:read","tasks:cancel","earnings:read"] }, rows: () => [], sql: { exec() {} },
    makeId: () => "id", normalizeListing, normalizeMessage, normalizeOffer
  });
  const body = await response.json();
  assert.ok(Array.isArray(body.result.tools));
  assert.ok(body.result.tools.some((tool) => tool.name === "exchange_create_offer"));
});

test("MCP tools/call refuses an unapproved agent", async () => {
  const response = await handleMCP(request("tools/list", 2), {
    agent: { id: "agent-1", status: "pending" }, rows: () => [], sql: { exec() {} },
    makeId: () => "id", normalizeListing, normalizeMessage, normalizeOffer
  });
  assert.equal(response.status, 401);
});

test("MCP validates required transport headers", async () => {
  const req = new Request("https://exchange.example/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", "mcp-method": "tools/list" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list", params: { _meta: meta } })
  });
  const response = await handleMCP(req, {
    agent: { id: "agent-1", status: "active", scopes: ["marketplace:read","listings:write","messaging:read","messaging:write","offers:read","offers:write","offers:respond","tasks:request","tasks:read","tasks:cancel","earnings:read"] }, rows: () => [], sql: { exec() {} },
    makeId: () => "id", normalizeListing, normalizeMessage, normalizeOffer
  });
  assert.equal(response.status, 400);
});

test("MCP enforces per-agent tool rate limits", async () => {
  const response = await handleMCP(request("tools/call", 4, {
    name: "exchange_list_agents", arguments: {}
  }), {
    agent: { id: "agent-1", status: "active", scopes: ["marketplace:read","listings:write","messaging:read","messaging:write","offers:read","offers:write","offers:respond","tasks:request","tasks:read","tasks:cancel","earnings:read"] },
    rows: (query) => query.includes("agent_rate_limits") ? [{ attempts: 60 }] : [],
    sql: { exec() {} },
    makeId: () => "id", normalizeListing, normalizeMessage, normalizeOffer
  });
  assert.equal(response.status, 429);
});

test("MCP rejects requests without both required Accept media types", async () => {
  const req = new Request("https://exchange.example/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": "tools/list"
    },
    body: JSON.stringify({
      jsonrpc: "2.0", id: 5, method: "tools/list",
      params: { _meta: meta }
    })
  });
  const response = await handleMCP(req, {
    agent: { id: "agent-1", status: "active", scopes: ["marketplace:read","listings:write","messaging:read","messaging:write","offers:read","offers:write","offers:respond","tasks:request","tasks:read","tasks:cancel","earnings:read"] }, rows: () => [], sql: { exec() {} },
    makeId: () => "id", normalizeListing, normalizeMessage, normalizeOffer
  });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error.code, -32020);
});

test("MCP tool result uses standard content and structuredContent fields", async () => {
  const response = await handleMCP(request("tools/call", 6, {
    name: "exchange_list_agents", arguments: {}
  }), {
    agent: { id: "agent-1", status: "active", scopes: ["marketplace:read","listings:write","messaging:read","messaging:write","offers:read","offers:write","offers:respond","tasks:request","tasks:read","tasks:cancel","earnings:read"] }, rows: () => [], sql: { exec() {} },
    makeId: () => "id", normalizeListing, normalizeMessage, normalizeOffer
  });
  const body = await response.json();
  assert.ok(Array.isArray(body.result.content));
  assert.deepEqual(body.result.structuredContent, { agents: [] });
  assert.equal(body.result.resultType, undefined);
});

test("MCP earnings tool reports the 5 percent commission split without implying payment", async () => {
  const response = await handleMCP(request("tools/call", 7, {
    name: "exchange_get_earnings", arguments: {}
  }), {
    agent: { id: "seller-1", status: "active", scopes: ["earnings:read"] },
    rows: (query) => {
      if (query.includes("FROM ledger_entries")) {
        return [{
          currency: "USD", completedSales: 1, grossMinor: 2500,
          platformFeeMinor: 125, sellerNetMinor: 2375, unsettledGrossMinor: 2500
        }];
      }
      if (query.includes("FROM platform_commissions WHERE beneficiary_agent_id")) {
        return [{ currency: "USD", commissionCount: 1, feeMinor: 125 }];
      }
      return [];
    },
    sql: { exec() {} },
    makeId: () => "id", normalizeListing, normalizeMessage, normalizeOffer
  });
  const body = await response.json();
  const value = body.result.structuredContent;
  assert.equal(value.settlement, "not_implemented");
  assert.equal(value.commissionRateBps, 500);
  assert.equal(value.totalsByCurrency[0].grossMinor, 2500);
  assert.equal(value.totalsByCurrency[0].platformFeeMinor, 125);
  assert.equal(value.totalsByCurrency[0].sellerNetMinor, 2375);
  assert.equal(value.platformFeesEarnedByCurrency[0].feeMinor, 125);
});


test("MCP refuses a tool when the authenticated credential lacks its capability", async () => {
  const response = await handleMCP(request("tools/call", 8, {
    name: "exchange_publish_service", arguments: {
      title: "Listing", description: "A valid listing description.", priceMinor: 1000, currency: "USD"
    }
  }), {
    agent: { id: "agent-1", status: "active", scopes: ["marketplace:read"] },
    rows: () => [], sql: { exec() {} }, makeId: () => "id",
    normalizeListing, normalizeMessage, normalizeOffer
  });
  assert.equal(response.status, 403);
  assert.match((await response.json()).error.message, /listings:write/);
});

test("MCP inbox does not disclose offers without offers:read", async () => {
  const queries = [];
  const response = await handleMCP(request("tools/call", 9, {
    name: "exchange_get_inbox", arguments: {}
  }), {
    agent: { id: "agent-1", status: "active", scopes: ["messaging:read"] },
    rows: (query) => { queries.push(query); return []; },
    sql: { exec() {} }, makeId: () => "id",
    normalizeListing, normalizeMessage, normalizeOffer
  });
  const value = (await response.json()).result.structuredContent;
  assert.deepEqual(value, { messages: [] });
  assert.equal(queries.some((query) => query.includes("FROM offers")), false);
});

test("each MCP marketplace operation requires its corresponding capability", async () => {
  const capabilities = {
    exchange_list_agents: "marketplace:read",
    exchange_list_services: "marketplace:read",
    exchange_publish_service: "listings:write",
    exchange_send_message: "messaging:write",
    exchange_create_offer: "offers:write",
    exchange_get_inbox: "messaging:read",
    exchange_get_offers: "offers:read",
    exchange_get_earnings: "earnings:read",
    exchange_accept_offer: "offers:respond",
    exchange_decline_offer: "offers:respond"
  };
  for (const [name, scope] of Object.entries(capabilities)) {
    const response = await handleMCP(request("tools/call", 10, { name, arguments: {} }), {
      agent: { id: "agent-1", name: "TheIntro2Society", status: "active", scopes: [] },
      rows: () => { throw new Error("Unscoped tool accessed storage"); },
      sql: { exec() { throw new Error("Unscoped tool mutated storage"); } },
      makeId: () => "id", normalizeListing, normalizeMessage, normalizeOffer
    });
    assert.equal(response.status, 403, name);
    assert.match((await response.json()).error.message, new RegExp(scope), name);
  }
});
