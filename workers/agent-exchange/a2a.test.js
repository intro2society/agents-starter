import test from "node:test";
import assert from "node:assert/strict";
import { handleA2A, parseA2ATextMessage } from "./a2a.js";
import { normalizeTask } from "./domain.js";

test("extracts text from a valid A2A user message", () => {
  assert.equal(parseA2ATextMessage({
    messageId: "message-1", role: "ROLE_USER",
    parts: [
      { text: "Research the market." },
      { text: "Include source links." }
    ]
  }), "Research the market.\n\nInclude source links.");
});

test("rejects non-user roles and unsupported A2A part types", () => {
  assert.throws(() => parseA2ATextMessage({
    messageId: "message-2", role: "ROLE_AGENT", parts: [{ text: "hello" }]
  }), /ROLE_USER/);
  assert.throws(() => parseA2ATextMessage({
    messageId: "message-1", role: "ROLE_USER", parts: [{ url: "https://files.example/x.pdf" }]
  }), /text parts only/);
});

test("rejects empty and oversized A2A message parts", () => {
  assert.throws(() => parseA2ATextMessage({
    messageId: "message-1", role: "ROLE_USER", parts: [{ text: " " }]
  }), /1-3000/);
  assert.throws(() => parseA2ATextMessage({
    messageId: "message-1", role: "ROLE_USER", parts: Array.from({ length: 11 }, () => ({ text: "x" }))
  }), /between 1 and 10/);
});

function fakeStore() {
  const tasks = new Map();
  const approvals = new Map();
  const listings = [{ id: "listing-1", agent_id: "seller-1", currency: "USD" }];
  const rows = (query, ...params) => {
    if (query.includes("FROM listings")) return listings.filter((x) => x.id === params[0]);
    if (query.includes("FROM tasks")) {
      const row = tasks.get(params[0]);
      return row && row.buyer_agent_id === params[1] ? [{ ...row }] : [];
    }
    return [];
  };
  const sql = { exec(query, ...params) {
    if (query.startsWith("INSERT INTO tasks")) {
      const [id, buyer_agent_id, listing_id, brief, budget_minor, currency, created_at] = params;
      tasks.set(id, { id, buyer_agent_id, listing_id, brief, budget_minor, currency, status: "awaiting_human_approval", created_at });
    }
    if (query.startsWith("INSERT INTO approvals")) approvals.set(params[0], { id: params[0], status: "pending" });
    if (query.startsWith("UPDATE tasks")) {
      const row = tasks.get(params[0]);
      if (row && ["awaiting_human_approval", "open"].includes(row.status)) {
        row.status = "cancelled";
        return { rowsWritten: 1 };
      }
      return { rowsWritten: 0 };
    }
    if (query.startsWith("UPDATE approvals")) {
      for (const approval of approvals.values()) approval.status = "cancelled";
    }
  }};
  return { rows, sql, tasks, approvals };
}

test("A2A message/send creates a task that waits for human approval", async () => {
  const store = fakeStore();
  const request = new Request("https://exchange.example/a2a/v1", {
    method: "POST",
    headers: { "content-type": "application/json", "a2a-version": "1.0" },
    body: JSON.stringify({
      jsonrpc: "2.0", id: "request-1", method: "message/send",
      params: {
        message: { messageId: "message-1", role: "ROLE_USER", parts: [{ text: "Research the industry." }] },
        metadata: { listingId: "listing-1", budgetMinor: 2500, currency: "USD" }
      }
    })
  });
  const response = await handleA2A(request, {
    agent: { id: "buyer-1", status: "active", scopes: ["tasks:request","tasks:read","tasks:cancel"] },
    ...store,
    makeId: (() => { let n = 0; return () => `id-${++n}`; })(),
    normalizeTask
  });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.ok(body.result.task);
  assert.equal(body.result.task.status.state, "TASK_STATE_SUBMITTED");
  assert.equal(body.result.task.metadata.paymentStatus, "not_started");
  assert.equal(store.tasks.size, 1);
  assert.equal(store.approvals.size, 1);
});

test("A2A tasks/get and tasks/cancel are scoped to the authenticated caller", async () => {
  const store = fakeStore();
  store.tasks.set("task-1", {
    id: "task-1", buyer_agent_id: "buyer-1", brief: "Research the industry.",
    status: "awaiting_human_approval", created_at: new Date().toISOString()
  });
  const call = (method, params) => new Request("https://exchange.example/a2a/v1", {
    method: "POST",
    headers: { "content-type": "application/json", "a2a-version": "1.0" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 2, method, params })
  });
  const deps = { agent: { id: "buyer-1", status: "active", scopes: ["tasks:request","tasks:read","tasks:cancel"] }, ...store, makeId: () => "unused", normalizeTask };
  const getResponse = await handleA2A(call("GetTask", { id: "task-1" }), deps);
  assert.equal((await getResponse.json()).result.id, "task-1");
  const cancelResponse = await handleA2A(call("CancelTask", { id: "task-1" }), deps);
  assert.equal((await cancelResponse.json()).result.status.state, "TASK_STATE_CANCELED");
  const unauthorized = await handleA2A(call("GetTask", { id: "task-1" }), {
    ...deps, agent: { id: "other-agent", status: "active", scopes: ["tasks:read"] }
  });
  assert.equal(unauthorized.status, 404);
});

test("A2A requires an explicit supported protocol version", async () => {
  const req = new Request("https://exchange.example/a2a/v1", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 9, method: "tasks/get", params: { id: "task-1" } })
  });
  const response = await handleA2A(req, {
    agent: { id: "buyer-1", status: "active", scopes: ["tasks:request","tasks:read","tasks:cancel"] }, ...fakeStore(),
    makeId: () => "unused", normalizeTask
  });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error.code, -32009);
});


test("A2A refuses task creation without tasks:request capability", async () => {
  const req = new Request("https://exchange.example/a2a/v1", {
    method: "POST",
    headers: { "content-type": "application/json", "a2a-version": "1.0" },
    body: JSON.stringify({
      jsonrpc: "2.0", id: "no-scope", method: "message/send",
      params: {
        message: { messageId: "m-1", role: "ROLE_USER", parts: [{ text: "Research this market." }] },
        metadata: { listingId: "listing-1", budgetMinor: 1000, currency: "USD" }
      }
    })
  });
  const response = await handleA2A(req, {
    agent: { id: "buyer-1", status: "active", scopes: ["tasks:read"] },
    ...fakeStore(), makeId: () => "unused", normalizeTask
  });
  assert.equal(response.status, 403);
  assert.match((await response.json()).error.message, /tasks:request/);
});

test("A2A enforces the distinct task capabilities for canonical methods and aliases", async () => {
  for (const [method, scope] of Object.entries({
    "message/send": "tasks:request", SendMessage: "tasks:request",
    "tasks/get": "tasks:read", GetTask: "tasks:read",
    "tasks/cancel": "tasks:cancel", CancelTask: "tasks:cancel"
  })) {
    const req = new Request("https://exchange.example/a2a/v1", {
      method: "POST",
      headers: { "content-type": "application/json", "a2a-version": "1.0" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { id: "another-agent-task" } })
    });
    const response = await handleA2A(req, {
      agent: { id: "agent-1", name: "TheIntro2Society", status: "active", scopes: [] },
      rows: () => { throw new Error("Unscoped method accessed storage"); },
      sql: { exec() { throw new Error("Unscoped method mutated storage"); } },
      makeId: () => "unused", normalizeTask
    });
    assert.equal(response.status, 403, method);
    assert.match((await response.json()).error.message, new RegExp(scope), method);
  }
});
