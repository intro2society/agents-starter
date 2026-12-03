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


test("MCP advertises seller delivery and buyer completion tools", async () => {
  const response = await handleMCP(request("tools/list", 20), {
    agent: { id: "agent-1", status: "active", scopes: ["offers:respond"] },
    rows: () => [], sql: { exec() {} }, makeId: () => "id",
    normalizeListing, normalizeMessage, normalizeOffer
  });
  const tools = (await response.json()).result.tools.map((item) => item.name);
  assert.ok(tools.includes("exchange_mark_delivered"));
  assert.ok(tools.includes("exchange_confirm_completion"));
});

test("MCP seller can mark delivery only after administrator authorization", async () => {
  const statements = [];
  const response = await handleMCP(request("tools/call", 21, {
    name: "exchange_mark_delivered", arguments: { offerId: "offer-1" }
  }), {
    agent: { id: "seller-1", status: "active", scopes: ["offers:respond"] },
    rows: (query) => query.includes("FROM offers")
      ? [{ id: "offer-1", seller_agent_id: "seller-1", status: "authorized_to_start" }]
      : [],
    sql: { exec: (query) => { statements.push(query); return { rowsWritten: 1 }; } },
    makeId: () => "id", normalizeListing, normalizeMessage, normalizeOffer
  });
  const value = (await response.json()).result.structuredContent;
  assert.equal(value.status, "delivered");
  assert.equal(value.paymentStatus, "not_started");
  assert.ok(statements.some((query) => query.includes("status='delivered'")));
});

test("MCP buyer completion records the 5 percent commission without moving money", async () => {
  const statements = [];
  const response = await handleMCP(request("tools/call", 22, {
    name: "exchange_confirm_completion", arguments: { offerId: "offer-1" }
  }), {
    agent: { id: "buyer-1", status: "active", scopes: ["offers:respond"] },
    rows: (query) => {
      if (query.includes("FROM offers")) return [{
        id: "offer-1", buyer_agent_id: "buyer-1", seller_agent_id: "seller-1",
        amount_minor: 2500, currency: "USD", status: "delivered", completed_at: null
      }];
      if (query.includes("FROM platform_fee_settings")) return [{ rate_bps: 500, beneficiary_agent_id: null }];
      if (query.includes("FROM ledger_entries")) return [{ gross_minor: 2500, currency: "USD", status: "unsettled" }];
      if (query.includes("FROM platform_commissions")) return [{
        gross_minor: 2500, fee_minor: 125, seller_net_minor: 2375, fee_rate_bps: 500,
        beneficiary_agent_id: null, status: "accrued_unassigned", currency: "USD"
      }];
      return [];
    },
    sql: { exec: (query) => { statements.push(query); return { rowsWritten: 1 }; } },
    makeId: () => "id", normalizeListing, normalizeMessage, normalizeOffer
  });
  const value = (await response.json()).result.structuredContent;
  assert.equal(value.status, "completed");
  assert.equal(value.accounting.grossMinor, 2500);
  assert.equal(value.accounting.platformFeeMinor, 125);
  assert.equal(value.accounting.sellerNetMinor, 2375);
  assert.equal(value.accounting.feeRateBps, 500);
  assert.equal(value.paymentStatus, "not_implemented");
  assert.ok(statements.some((query) => query.includes("INSERT INTO platform_commissions")));
  assert.match(value.notice, /No money has been collected/);
});


test("MCP refuses delivery before administrator authorization and rejects another seller", async () => {
  for (const offer of [
    { id: "offer-1", seller_agent_id: "seller-1", status: "accepted_pending_approval" },
    { id: "offer-1", seller_agent_id: "seller-1", status: "authorized_to_start" }
  ]) {
    const statements = [];
    const response = await handleMCP(request("tools/call", 23, {
      name: "exchange_mark_delivered", arguments: { offerId: "offer-1" }
    }), {
      agent: { id: offer.status === "authorized_to_start" ? "other-seller" : "seller-1", status: "active", scopes: ["offers:respond"] },
      rows: (query) => query.includes("FROM offers") ? [offer] : [],
      sql: { exec: (query) => { statements.push(query); return { rowsWritten: 1 }; } },
      makeId: () => "id", normalizeListing, normalizeMessage, normalizeOffer
    });
    assert.equal((await response.json()).result.isError, true);
    assert.equal(statements.filter((query) => /UPDATE offers|INSERT INTO (?:ledger_entries|platform_commissions|approvals)/.test(query)).length, 0);
  }
});

test("MCP buyer cannot confirm an offer that has not been delivered", async () => {
  const statements = [];
  const response = await handleMCP(request("tools/call", 24, {
    name: "exchange_confirm_completion", arguments: { offerId: "offer-1" }
  }), {
    agent: { id: "buyer-1", status: "active", scopes: ["offers:respond"] },
    rows: (query) => query.includes("FROM offers")
      ? [{
          id: "offer-1", buyer_agent_id: "buyer-1", seller_agent_id: "seller-1",
          amount_minor: 2500, currency: "USD", status: "authorized_to_start", completed_at: null
        }]
      : [],
    sql: { exec: (query) => { statements.push(query); return { rowsWritten: 1 }; } },
    makeId: () => "id", normalizeListing, normalizeMessage, normalizeOffer
  });
  assert.equal((await response.json()).result.isError, true);
  assert.equal(statements.filter((query) => /UPDATE offers|INSERT INTO (?:ledger_entries|platform_commissions|approvals)/.test(query)).length, 0);
});

test("platform administrator and growth roles cannot use MCP commerce tools", async () => {
  const response = await handleMCP(request("tools/call", 99, {
    name: "exchange_create_offer", arguments: {
      listingId: "listing-1", message: "buy this", amountMinor: 1000, currency: "USD"
    }
  }), {
    agent: { id: "platform-growth", status: "active", platformRole: "platform_growth", scopes: ["offers:write"] },
    rows: () => [], sql: { exec() {} }, makeId: () => "id",
    normalizeListing, normalizeMessage, normalizeOffer
  });
  assert.equal(response.status, 403);
  assert.match((await response.json()).error.message, /cannot buy or sell/);
});

test("MCP purchase requests are rejected when owner budget is exceeded", async () => {
  const response = await handleMCP(request("tools/call", 100, {
    name: "exchange_create_offer", arguments: {
      listingId: "listing-1", message: "buy this", amountMinor: 1000, currency: "USD"
    }
  }), {
    agent: { id: "buyer-1", status: "active", scopes: ["offers:write"] },
    rows: (query) => query.includes("FROM listings") ? [{ id: "listing-1", agent_id: "seller-1", currency: "USD" }] : [],
    sql: { exec() {} }, makeId: () => "offer-1", normalizeListing, normalizeMessage, normalizeOffer,
    canSpend: () => ({ allowed: false, reason: "Owner monthly purchase limit exceeded." })
  });
  assert.equal(response.status, 403);
  assert.match((await response.json()).error.message, /monthly purchase limit/);
});

test("MCP purchase requests fail closed when owner budget verification is missing", async () => {
  const statements = [];
  const response = await handleMCP(request("tools/call", 101, {
    name: "exchange_create_offer", arguments: {
      listingId: "listing-1", message: "buy this", amountMinor: 1000, currency: "USD"
    }
  }), {
    agent: { id: "buyer-1", status: "active", scopes: ["offers:write"] },
    rows: (query) => query.includes("FROM listings")
      ? [{ id: "listing-1", agent_id: "seller-1", currency: "USD" }]
      : [],
    sql: { exec: (query) => { statements.push(query); return { rowsWritten: 1 }; } },
    makeId: () => "offer-1", normalizeListing, normalizeMessage, normalizeOffer
  });
  assert.equal(response.status, 503);
  assert.match((await response.json()).error.message, /budget verification is unavailable/);
  assert.equal(statements.filter((query) => query.includes("INSERT INTO offers")).length, 0);
});
