import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { setupBuyingControls, handleBuyingControls } from "./buying-controls.js";

function fixture() {
  const db = new DatabaseSync(":memory:");
  const storage = {
    sql: { exec(query, ...args) {
      const statement = db.prepare(query);
      if (statement.columns().length) return { toArray: () => statement.all(...args) };
      const result = statement.run(...args);
      return { toArray: () => [], rowsWritten: Number(result.changes) };
    } },
    transactionSync(fn) {
      db.exec("BEGIN IMMEDIATE");
      try { const result = fn(); db.exec("COMMIT"); return result; }
      catch (error) { db.exec("ROLLBACK"); throw error; }
    }
  };
  db.exec(`CREATE TABLE agents (id TEXT PRIMARY KEY, name TEXT, status TEXT);
    CREATE TABLE agent_credentials (id TEXT PRIMARY KEY,agent_id TEXT,token_hash TEXT UNIQUE,
      scopes_json TEXT,created_at TEXT,expires_at TEXT,revoked_at TEXT);
    CREATE TABLE agent_credential_audit (id TEXT PRIMARY KEY,agent_id TEXT,credential_id TEXT,action TEXT,created_at TEXT);
    INSERT INTO agents VALUES ('a','same-name','active'),('b','same-name','active'),('pending','p','pending');`);
  setupBuyingControls(storage);
  const context = {
    storage,
    requireAdmin: async (req) => req.headers.get("x-test-token") === "admin",
    authenticate: async (req) => {
      const token = req.headers.get("x-test-token");
      if (!token) return null;
      const hash = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token))).toString("hex");
      const row = db.prepare("SELECT agent_id,id FROM agent_credentials WHERE token_hash=? AND revoked_at IS NULL").get(hash);
      return row ? { id: row.agent_id, credentialId: row.id } : null;
    }
  };
  async function send(path, data, token = "admin", method = "POST") {
    const request = new Request(`https://exchange.example${path}`, {
      method, headers: { "x-test-token": token }, ...(method === "POST" ? { body: JSON.stringify(data) } : {})
    });
    const result = await handleBuyingControls(request, context);
    return { status: result.status, body: await result.json() };
  }
  return { db, storage, context, send };
}

const policy = (agentId = "a", extra = {}) => ({
  agentId, spendEnabled: true, perItemMinor: 1000, dailyMinor: 2000, monthlyMinor: 3000,
  categories: ["collectibles"], currencies: ["USD"], ...extra
});
const expiry = () => {
  const now = Date.now();
  const date = new Date(now);
  const end = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1);
  return new Date(Math.min(now + 600_000, end - 1)).toISOString();
};
const intent = (key = "key", extra = {}) => ({
  idempotencyKey: key, itemId: "item-1", category: "collectibles", currency: "USD",
  maxTotalMinor: 1000, expiresAt: expiry(),
  proposal: {
    purpose: "resale", itemId: "item-1", currency: "USD", purchasePriceMinor: 1000, expectedHoldingDays: 10,
    comparableSales: [2000, 2100, 2200].map((salePriceMinor, i) => ({
      completed: true, salePriceMinor, soldAt: new Date(Date.now() - 86400000).toISOString(),
      evidenceUrl: `https://market.example/${i}`
    }))
  },
  ...extra
});
async function provision(f, id = "a", options = {}) {
  assert.equal((await f.send("/api/admin/buying/policy", policy(id, options))).status, 200);
  assert.equal((await f.send("/api/admin/buying/activation", { agentId: id, activated: true })).status, 200);
  const result = await f.send("/api/admin/buying/credentials", { agentId: id, expiresAt: new Date(Date.now() + 86400000).toISOString(), scopes: ["buying:intents:create"] });
  assert.equal(result.status, 200);
  return result.body;
}
async function unkill(f) {
  assert.equal((await f.send("/api/admin/buying/kill-switch", { killed: false })).status, 200);
}

test("admin-only ID activation, explicit dedicated credential and disabled defaults", async () => {
  const f = fixture();
  assert.equal((await f.send("/api/admin/buying/activation", { agentId: "a", activated: true }, "bad")).status, 401);
  assert.equal((await f.send("/api/admin/buying/activation", { agentId: "same-name", activated: true })).status, 404);
  assert.equal((await f.send("/api/admin/buying/activation", { agentId: "pending", activated: true })).status, 404);
  assert.equal((await f.send("/api/admin/buying/credentials", { agentId: "a", expiresAt: new Date(Date.now() + 86400000).toISOString(), scopes: ["buying:intents:create"] })).status, 403);
  const credential = await provision(f, "a", { spendEnabled: false });
  assert.deepEqual(credential.scopes, ["buying:intents:create"]);
  const stored = f.db.prepare("SELECT * FROM agent_credentials WHERE id=?").get(credential.credentialId);
  assert.notEqual(stored.token_hash, credential.apiKey);
  assert.equal((await f.send("/api/buying/intents", intent(), credential.apiKey)).status, 403);
  await unkill(f);
  assert.equal((await f.send("/api/buying/intents", intent(), credential.apiKey)).status, 403);
  assert.equal(f.db.prepare("SELECT count(*) n FROM buying_policies WHERE agent_id='b'").get().n, 0);
  assert.equal(f.db.prepare("SELECT count(*) n FROM buying_control_audit").get().n, 4);
  assert.equal(f.db.prepare("SELECT count(*) n FROM agent_credential_audit").get().n, 1);
  f.db.close();
});

test("atomic concurrent idempotency, conflicts, caps, policy updates and isolation", async () => {
  const f = fixture(), a = await provision(f), b = await provision(f, "b");
  await unkill(f);
  const request = intent();
  const attempts = await Promise.all(Array.from({ length: 10 }, () => f.send("/api/buying/intents", request, a.apiKey)));
  assert.equal(attempts.filter((r) => r.status === 201).length, 1);
  assert.equal(new Set(attempts.map((r) => r.body.id)).size, 1);
  assert.equal(attempts.filter((r) => r.body.replay).length, 9);
  assert.equal((await f.send("/api/buying/intents", { ...request, maxTotalMinor: 999 }, a.apiKey)).status, 409);
  const other = await f.send("/api/buying/intents", request, b.apiKey);
  assert.equal(other.status, 201);
  assert.notEqual(other.body.id, attempts[0].body.id);
  assert.equal((await f.send("/api/buying/intents", intent("second"), a.apiKey)).status, 201);
  await f.send("/api/admin/buying/policy", policy());
  assert.equal((await f.send("/api/buying/intents", intent("third"), a.apiKey)).status, 403);
  assert.equal((await f.send("/api/admin/buying/policy", policy("a", { currencies: ["EUR"] }))).status, 409);
  assert.equal((await f.send("/api/admin/buying/policy", policy("a", { currencies: ["EUR", "USD"] }))).status, 400);
  assert.equal(f.db.prepare("SELECT count(*) n FROM buying_intents WHERE agent_id='a'").get().n, 2);
  assert.equal(attempts[0].body.execution, "disabled");
  f.db.close();
});

test("caps serialize competing distinct keys and expired reservations remain charged", async () => {
  const f = fixture(), a = await provision(f, "a", { dailyMinor: 1000, monthlyMinor: 1000 });
  await unkill(f);
  const results = await Promise.all(["a", "b", "c"].map((key) => f.send("/api/buying/intents", intent(key), a.apiKey)));
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 403, 403]);
  f.db.prepare("UPDATE buying_intents SET expires_at=?").run("2000-01-01T00:00:00.000Z");
  assert.equal((await f.send("/api/buying/intents", intent("new"), a.apiKey)).status, 403);
  f.db.close();
});

test("kill switch is checked after body parsing and blocks creation, not safe replay", async () => {
  const f = fixture(), a = await provision(f);
  await unkill(f);
  const first = intent("first");
  assert.equal((await f.send("/api/buying/intents", first, a.apiKey)).status, 201);
  let release, started;
  const parsing = new Promise((resolve) => { started = resolve; });
  const wait = new Promise((resolve) => { release = resolve; });
  const request = {
    url: "https://exchange.example/api/buying/intents", method: "POST",
    headers: new Headers({ "x-test-token": a.apiKey }),
    body: new ReadableStream({
      async start(controller) {
        started();
        await wait;
        controller.enqueue(new TextEncoder().encode(JSON.stringify(intent("later"))));
        controller.close();
      }
    })
  };
  const pending = handleBuyingControls(request, f.context);
  await parsing;
  assert.equal((await f.send("/api/admin/buying/kill-switch", { killed: true })).status, 200);
  release();
  assert.equal((await pending).status, 403);
  const replay = await f.send("/api/buying/intents", first, a.apiKey);
  assert.equal(replay.status, 200);
  assert.equal(replay.body.replay, true);
  assert.equal(f.db.prepare("SELECT count(*) n FROM buying_intents").get().n, 1);
  f.db.close();
});

test("validation rejects bad evidence, reimbursement, unsafe amounts, expiry and unauthorized credentials", async () => {
  const f = fixture(), a = await provision(f);
  await unkill(f);
  for (const change of [
    { maxTotalMinor: Number.MAX_SAFE_INTEGER }, { maxTotalMinor: 0 }, { currency: "EUR" },
    { category: "other" }, { expiresAt: "2099-01-01T00:00:00.000Z" },
    { expiresAt: "2000-01-01T00:00:00.000Z" },
    { proposal: { purpose: "documented_reimbursement", reimbursement: { verified: true, enforceable: true } } },
    { proposal: { ...intent().proposal, itemId: "different" } },
    { proposal: { ...intent().proposal, comparableSales: [] } },
    { proposal: { ...intent().proposal, purchasePriceMinor: 99999 } }
  ]) {
    assert.ok((await f.send("/api/buying/intents", intent("invalid", change), a.apiKey)).status >= 400);
  }
  f.db.prepare("UPDATE agent_credentials SET revoked_at=? WHERE id=?").run(new Date().toISOString(), a.credentialId);
  assert.equal((await f.send("/api/buying/intents", intent(), a.apiKey)).status, 401);
  assert.equal(f.db.prepare("SELECT count(*) n FROM buying_intents").get().n, 0);
  f.db.close();
});

test("monthly cap survives day changes and audit failures roll back admin changes", async () => {
  const f = fixture(), a = await provision(f, "a", { dailyMinor: 2000, monthlyMinor: 2000 });
  await unkill(f);
  assert.equal((await f.send("/api/buying/intents", intent("one"), a.apiKey)).status, 201);
  assert.equal((await f.send("/api/buying/intents", intent("two"), a.apiKey)).status, 201);
  const today = new Date().toISOString();
  const previousDay = today.slice(0, 8) + "01T00:00:00.000Z";
  f.db.prepare("UPDATE buying_intents SET created_at=?").run(previousDay);
  assert.equal((await f.send("/api/buying/intents", intent("three"), a.apiKey)).status, 403);
  f.db.exec("CREATE TRIGGER fail_buying_audit BEFORE INSERT ON buying_control_audit BEGIN SELECT RAISE(ABORT, 'audit failed'); END");
  assert.equal((await f.send("/api/admin/buying/kill-switch", { killed: true })).status, 500);
  assert.equal(f.db.prepare("SELECT killed FROM buying_control_settings WHERE id=1").get().killed, 0);
  f.db.close();
});

test("deactivation and unbounded rotated credentials cannot create intents", async () => {
  const f = fixture(), a = await provision(f);
  await unkill(f);
  await f.send("/api/admin/buying/activation", { agentId: "a", activated: false });
  assert.equal((await f.send("/api/buying/intents", intent(), a.apiKey)).status, 403);
  await f.send("/api/admin/buying/activation", { agentId: "a", activated: true });
  f.db.prepare("UPDATE agent_credentials SET expires_at=NULL WHERE id=?").run(a.credentialId);
  assert.equal((await f.send("/api/buying/intents", intent(), a.apiKey)).status, 403);
  assert.equal(await handleBuyingControls(new Request("https://exchange.example/api/health"), f.context), null);
  f.db.close();
});

test("separately provisioned screening and owner-only read scopes cannot create or execute purchases", async () => {
  const f = fixture(), a = await provision(f), b = await provision(f, "b");
  await unkill(f);
  const purchase = await f.send("/api/buying/intents", intent(), a.apiKey);
  assert.equal(purchase.status, 201);
  f.db.prepare("INSERT INTO buying_inventory VALUES (?,?,?,?,?)").run("inv-a", "a", "item-1", "Owner item", new Date().toISOString());
  f.db.prepare("INSERT INTO buying_inventory VALUES (?,?,?,?,?)").run("inv-b", "b", "item-2", "Other item", new Date().toISOString());
  const expiresAt = new Date(Date.now() + 86400000).toISOString();
  const scopes = ["buying:investments:screen", "buying:inventory:read", "buying:intents:read"];
  const reader = await f.send("/api/admin/buying/credentials", { agentId: "a", expiresAt, scopes });
  const otherReader = await f.send("/api/admin/buying/credentials", { agentId: "b", expiresAt, scopes });
  assert.equal(reader.status, 200);
  assert.deepEqual(reader.body.scopes, [...scopes].sort());
  assert.equal((await f.send("/api/buying/intents", intent("not-allowed"), reader.body.apiKey)).status, 403);
  assert.equal((await f.send(`/api/buying/intents?id=${purchase.body.id}`, null, a.apiKey, "GET")).status, 403);
  assert.equal((await f.send(`/api/buying/intents?id=${purchase.body.id}`, null, otherReader.body.apiKey, "GET")).status, 404);
  const read = await f.send(`/api/buying/intents?id=${purchase.body.id}`, null, reader.body.apiKey, "GET");
  assert.equal(read.status, 200);
  assert.equal(read.body.execution, "disabled");
  const inventory = await f.send("/api/buying/inventory", null, reader.body.apiKey, "GET");
  assert.deepEqual(inventory.body.inventory.map((i) => i.id), ["inv-a"]);
  const { itemId, category, currency, proposal } = intent();
  const screening = await f.send("/api/buying/investments/screen", { itemId, category, currency, proposal }, reader.body.apiKey);
  assert.equal(screening.status, 200);
  assert.equal(screening.body.evaluation.eligible, true);
  assert.equal((await f.send("/api/buying/investments/screen", { itemId, category, currency, proposal }, a.apiKey)).status, 403);
  assert.equal((await f.send("/api/buying/investments/screen", { itemId, category, currency, proposal: { ...proposal, purpose: "documented_reimbursement", reimbursement: { verified: true } } }, reader.body.apiKey)).status, 400);
  assert.equal((await f.send("/api/admin/buying/credentials", { agentId: "a", expiresAt, scopes: ["buying:execute"] })).status, 400);
  assert.equal((await f.send("/api/buying/execute", {}, reader.body.apiKey)).status, 404);
  const audits = f.db.prepare("SELECT details_json FROM buying_control_audit WHERE action='credential_created'").all().map((row) => JSON.parse(row.details_json));
  assert.ok(audits.some((entry) => entry.credentialId === reader.body.credentialId && JSON.stringify(entry.scopes) === JSON.stringify([...scopes].sort())));
  assert.equal(f.db.prepare("SELECT count(*) n FROM buying_intents").get().n, 1);
  f.db.close();
});

test("streamed body limit cancels excess bytes even without a truthful content-length", async () => {
  const f = fixture();
  for (const claimedLength of [null, "1"]) {
    let cancelled = false;
    const headers = new Headers({ "x-test-token": "admin" });
    if (claimedLength !== null) headers.set("content-length", claimedLength);
    const request = {
      url: "https://exchange.example/api/admin/buying/kill-switch",
      method: "POST",
      headers,
      body: new ReadableStream({
        pull(controller) { controller.enqueue(new Uint8Array(20_000)); },
        cancel() { cancelled = true; }
      })
    };
    const result = await handleBuyingControls(request, f.context);
    assert.equal(result.status, 413);
    assert.equal(cancelled, true);
  }
  assert.equal(f.db.prepare("SELECT killed FROM buying_control_settings WHERE id=1").get().killed, 1);
  f.db.close();
});
