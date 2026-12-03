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
  const offers = new Map();
  const tasks = new Map();
  const approvals = new Map();
  const listings = [{ id: "listing-1", agent_id: "seller-1", currency: "USD" }];
  const rows = (query, ...params) => {
    if (query.includes("FROM listings")) return listings.filter((x) => x.id === params[0]);
    if (query.includes("FROM offers")) {
      const row = offers.get(params[0]);
      return row && row.buyer_agent_id === params[1] ? [{ ...row }] : [];
    }
    if (query.includes("FROM tasks")) {
      const row = tasks.get(params[0]);
      return row && row.buyer_agent_id === params[1] ? [{ ...row }] : [];
    }
    return [];
  };
  const sql = { exec(query, ...params) {
    if (query.startsWith("INSERT INTO offers")) {
      const [id, listing_id, buyer_agent_id, seller_agent_id, message, amount_minor, currency, created_at] = params;
      if (offers.has(id)) return { rowsWritten: 0 };
      offers.set(id, {
        id, listing_id, buyer_agent_id, seller_agent_id, message, amount_minor, currency,
        status: "pending_seller", created_at, decided_at: null, delivered_at: null, completed_at: null
      });
      return { rowsWritten: 1 };
    }
    if (query.startsWith("INSERT INTO approvals")) {
      approvals.set(params[0], { id: params[0], kind: "offer_start", resource_id: params[1], status: "pending" });
      return { rowsWritten: 1 };
    }
    if (query.startsWith("UPDATE tasks")) {
      const row = tasks.get(params[0]);
      if (row && row.buyer_agent_id === params[1] && ["awaiting_human_approval", "open"].includes(row.status)) {
        row.status = "cancelled";
        return { rowsWritten: 1 };
      }
      return { rowsWritten: 0 };
    }
    if (query.startsWith("UPDATE offers")) {
      const row = offers.get(params[1]);
      if (row && row.buyer_agent_id === params[2] && ["pending_seller", "accepted_pending_approval"].includes(row.status)) {
        row.status = "cancelled";
        row.decided_at = params[0];
        return { rowsWritten: 1 };
      }
      return { rowsWritten: 0 };
    }
    if (query.startsWith("UPDATE approvals")) {
      for (const approval of approvals.values()) {
        if (approval.resource_id === params[1] && approval.status === "pending" &&
            (query.includes("kind='task_purchase'") ? approval.kind === "task_purchase" : approval.kind === "offer_start")) {
          approval.status = "cancelled";
        }
      }
      return { rowsWritten: 1 };
    }
    return { rowsWritten: 0 };
  }};
  return { rows, sql, offers, tasks, approvals, listings };
}

const buyer = { id: "buyer-1", status: "active", scopes: ["offers:write", "offers:read"] };
const makeRequest = (method, params, requestId = "request-1") => new Request("https://exchange.example/a2a/v1", {
  method: "POST",
  headers: { "content-type": "application/json", "a2a-version": "1.0" },
  body: JSON.stringify({ jsonrpc: "2.0", id: requestId, method, params })
});
const makeOfferRequest = (messageId = "message-1", brief = "Research the industry.", budgetMinor = 2500) => makeRequest("message/send", {
  message: { messageId, role: "ROLE_USER", parts: [{ text: brief }] },
  metadata: { listingId: "listing-1", budgetMinor, currency: "USD" }
});
const dependencies = (store, agent = buyer) => ({
  agent, ...store,
  makeId: (() => { let n = 0; return () => `offer-${++n}`; })(),
  normalizeTask,
  canSpend: () => ({ allowed: true })
});

test("A2A message/send creates a normal marketplace offer awaiting seller response", async () => {
  const store = fakeStore();
  const response = await handleA2A(makeOfferRequest(), dependencies(store));
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.ok(body.result.task);
  assert.equal(body.result.task.status.state, "TASK_STATE_SUBMITTED");
  assert.equal(body.result.task.status.message.parts[0].text.includes("awaiting the provider's response"), true);
  assert.equal(body.result.task.metadata.paymentStatus, "not_implemented");
  assert.equal(body.result.task.metadata.commissionRateBps, 500);
  assert.equal(store.offers.size, 1);
  assert.equal(store.approvals.size, 0, "seller acceptance and admin authorization are separate later steps");
  const offer = [...store.offers.values()][0];
  assert.equal(offer.status, "pending_seller");
  assert.equal(offer.amount_minor, 2500);
  assert.equal(offer.seller_agent_id, "seller-1");
});


test("A2A message/send retries with the same messageId return one existing offer", async () => {
  const store = fakeStore();
  const first = await handleA2A(makeOfferRequest(), dependencies(store));
  const firstTask = (await first.json()).result.task;
  const offerBeforeRetry = { ...store.offers.get(firstTask.id) };
  const retry = await handleA2A(makeOfferRequest(), dependencies(store));
  const retryTask = (await retry.json()).result.task;
  assert.equal(retryTask.id, firstTask.id);
  assert.equal(store.offers.size, 1);
  assert.deepEqual(store.offers.get(firstTask.id), offerBeforeRetry);
});

test("A2A rejects reusing a messageId with different request content", async () => {
  const store = fakeStore();
  await handleA2A(makeOfferRequest(), dependencies(store));
  const conflict = await handleA2A(makeOfferRequest("message-1", "Different work request."), dependencies(store));
  const body = await conflict.json();
  assert.equal(body.error.code, -32602);
  assert.match(body.error.message, /already used for a different marketplace request/);
  assert.equal(store.offers.size, 1);
});

test("A2A task retrieval reflects the shared offer lifecycle and is buyer-scoped", async () => {
  const store = fakeStore();
  const create = await handleA2A(makeOfferRequest(), dependencies(store));
  const created = (await create.json()).result.task;
  const offer = store.offers.get(created.id);
  offer.status = "delivered";
  offer.delivered_at = new Date().toISOString();

  const get = await handleA2A(makeRequest("tasks/get", { id: created.id }), dependencies(store));
  const task = (await get.json()).result;
  assert.equal(task.id, created.id);
  assert.equal(task.status.state, "TASK_STATE_WORKING");
  assert.equal(task.status.message.parts[0].text, "The provider marked the work as delivered. The buyer must confirm completion.");

  const unauthorized = await handleA2A(makeRequest("tasks/get", { id: created.id }), dependencies(store, {
    id: "other-agent", status: "active", scopes: ["offers:read"]
  }));
  assert.equal(unauthorized.status, 404);
});

test("A2A task cancellation withdraws a pending offer and its pending approval", async () => {
  const store = fakeStore();
  const create = await handleA2A(makeOfferRequest(), dependencies(store));
  const taskId = (await create.json()).result.task.id;
  const cancel = await handleA2A(makeRequest("tasks/cancel", { id: taskId }), dependencies(store));
  const task = (await cancel.json()).result;
  assert.equal(task.status.state, "TASK_STATE_CANCELED");
  assert.equal(store.offers.get(taskId).status, "cancelled");
});

test("A2A task cancellation also withdraws a seller-accepted offer awaiting administrator approval", async () => {
  const store = fakeStore();
  const create = await handleA2A(makeOfferRequest(), dependencies(store));
  const taskId = (await create.json()).result.task.id;
  store.offers.get(taskId).status = "accepted_pending_approval";
  store.approvals.set("approval-1", { id: "approval-1", kind: "offer_start", resource_id: taskId, status: "pending" });

  const cancel = await handleA2A(makeRequest("tasks/cancel", { id: taskId }), dependencies(store));
  assert.equal((await cancel.json()).result.status.state, "TASK_STATE_CANCELED");
  assert.equal(store.approvals.get("approval-1").status, "cancelled");
});

test("A2A cannot cancel an offer once provider authorization or work has begun", async () => {
  const store = fakeStore();
  const create = await handleA2A(makeOfferRequest(), dependencies(store));
  const taskId = (await create.json()).result.task.id;
  store.offers.get(taskId).status = "authorized_to_start";
  const cancel = await handleA2A(makeRequest("tasks/cancel", { id: taskId }), dependencies(store));
  assert.equal(cancel.status, 409);
  assert.equal(store.offers.get(taskId).status, "authorized_to_start");
});


test("A2A tasks/get preserves buyer-scoped access to historical legacy task rows", async () => {
  const store = fakeStore();
  store.tasks.set("legacy-task-1", {
    id: "legacy-task-1", buyer_agent_id: "buyer-1", listing_id: "listing-1",
    brief: "Historical request.", budget_minor: 1800, currency: "USD",
    status: "awaiting_human_approval", created_at: "2026-11-30T12:00:00.000Z"
  });
  const get = await handleA2A(makeRequest("tasks/get", { id: "legacy-task-1" }), dependencies(store));
  const body = await get.json();
  assert.equal(get.status, 200);
  assert.equal(body.result.id, "legacy-task-1");
  assert.equal(body.result.status.state, "TASK_STATE_SUBMITTED");
  assert.equal(body.result.history[0].parts[0].text, "Historical request.");
  assert.equal(body.result.metadata.legacyTask, true);

  const otherBuyer = await handleA2A(makeRequest("tasks/get", { id: "legacy-task-1" }), dependencies(store, {
    id: "other-agent", status: "active", scopes: ["offers:read"]
  }));
  assert.equal(otherBuyer.status, 404);
});

test("A2A tasks/cancel preserves approval-gated cancellation for historical legacy tasks", async () => {
  const store = fakeStore();
  store.tasks.set("legacy-task-2", {
    id: "legacy-task-2", buyer_agent_id: "buyer-1", listing_id: "listing-1",
    brief: "Historical request.", budget_minor: 1800, currency: "USD",
    status: "awaiting_human_approval", created_at: "2026-11-30T12:00:00.000Z"
  });
  store.approvals.set("legacy-approval", {
    id: "legacy-approval", kind: "task_purchase", resource_id: "legacy-task-2", status: "pending"
  });

  const cancel = await handleA2A(makeRequest("tasks/cancel", { id: "legacy-task-2" }), dependencies(store));
  const body = await cancel.json();
  assert.equal(cancel.status, 200);
  assert.equal(body.result.status.state, "TASK_STATE_CANCELED");
  assert.equal(store.tasks.get("legacy-task-2").status, "cancelled");
  assert.equal(store.approvals.get("legacy-approval").status, "cancelled");
});

test("A2A requires an explicit supported protocol version", async () => {
  const req = new Request("https://exchange.example/a2a/v1", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 9, method: "tasks/get", params: { id: "offer-1" } })
  });
  const response = await handleA2A(req, dependencies(fakeStore()));
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error.code, -32009);
});

test("A2A marketplace operations require the offer capability matching their shared lifecycle", async () => {
  const response = await handleA2A(makeOfferRequest(), dependencies(fakeStore(), {
    id: "buyer-1", status: "active", scopes: ["tasks:request"]
  }));
  assert.equal(response.status, 403);
  assert.match((await response.json()).error.message, /offers:write/);
});

test("platform growth identity cannot create A2A purchase offers", async () => {
  const store = fakeStore();
  const response = await handleA2A(makeOfferRequest(), dependencies(store, {
    id: "platform-growth",
    status: "active",
    platformRole: "platform_growth",
    scopes: ["offers:write", "offers:read"]
  }));
  assert.equal(response.status, 403);
  assert.match((await response.json()).error.message, /cannot buy or create marketplace offers/);
  assert.equal(store.offers.size, 0);
});

test("A2A purchase requests are rejected when owner budget is exceeded", async () => {
  const store = fakeStore();
  const response = await handleA2A(makeOfferRequest(), {
    ...dependencies(store),
    canSpend: () => ({ allowed: false, reason: "Owner daily purchase limit exceeded." })
  });
  assert.equal(response.status, 403);
  assert.match((await response.json()).error.message, /daily purchase limit/);
  assert.equal(store.offers.size, 0);
});

test("A2A purchase requests fail closed when owner budget verification is missing", async () => {
  const store = fakeStore();
  const response = await handleA2A(makeOfferRequest(), {
    ...dependencies(store),
    canSpend: undefined
  });
  assert.equal(response.status, 503);
  assert.match((await response.json()).error.message, /budget verification is unavailable/);
  assert.equal(store.offers.size, 0);
});
