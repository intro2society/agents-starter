import { evaluatePurchaseInvestment } from "./buying-policy.js";

const SCOPES = ["buying:investments:screen", "buying:inventory:read", "buying:intents:read", "buying:intents:create"];
const MAX_AMOUNT = 100_000_000;
const MAX_TTL = 15 * 60_000;
const MAX_CREDENTIAL_TTL = 30 * 24 * 60 * 60_000;

class ControlError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const fail = (message, status = 400) => { throw new ControlError(message, status); };
const rows = (sql, query, ...args) => sql.exec(query, ...args).toArray();
const response = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
});

function object(value, keys) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).some((key) => !keys.includes(key))) fail("Invalid request fields.");
  return value;
}

function text(value, field, max = 200) {
  if (typeof value !== "string" || value !== value.trim() || !value || value.length > max) fail(`Invalid ${field}.`);
  return value;
}

function amount(value, field) {
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_AMOUNT) fail(`Invalid ${field}.`);
  return value;
}

function timestamp(value, field) {
  if (typeof value !== "string") fail(`Invalid ${field}.`);
  const ms = Date.parse(value);
  if (!Number.isFinite(ms) || new Date(ms).toISOString() !== value) fail(`Invalid ${field}.`);
  return ms;
}

function list(value, field, pattern) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 20 ||
      value.some((entry) => typeof entry !== "string" || !pattern.test(entry)) ||
      new Set(value).size !== value.length) fail(`Invalid ${field}.`);
  return [...value].sort();
}

// Stable serialization binds every proposal field, including evidence, to the key.
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function audit(sql, agentId, action, details, now) {
  sql.exec("INSERT INTO buying_control_audit (id,agent_id,action,details_json,created_at) VALUES (?,?,?,?,?)",
    crypto.randomUUID(), agentId, action, JSON.stringify(details), now);
}

function currentAgent(sql, id) {
  const agent = rows(sql, "SELECT id,status FROM agents WHERE id=?", id)[0];
  if (!agent || agent.status !== "active") fail("Active agent not found.", 404);
}

function activeCredential(sql, agent, now, scope) {
  if (!agent || typeof agent.id !== "string" || typeof agent.credentialId !== "string") fail("Agent authentication required.", 401);
  const credential = rows(sql, `SELECT a.status,c.scopes_json,c.created_at,c.expires_at FROM agent_credentials c
    JOIN agents a ON a.id=c.agent_id WHERE c.id=? AND c.agent_id=? AND c.revoked_at IS NULL`, agent.credentialId, agent.id)[0];
  let scopes;
  try { scopes = JSON.parse(credential?.scopes_json); } catch { fail("Agent authentication required.", 401); }
  const expiry = Date.parse(credential?.expires_at);
  const created = Date.parse(credential?.created_at);
  if (!credential || credential.status !== "active" || !(expiry > now) ||
      !Number.isFinite(created) || expiry > created + MAX_CREDENTIAL_TTL ||
      !Array.isArray(scopes) || scopes.some((s) => typeof s !== "string") || !scopes.includes(scope)) {
    fail("Active buying credential required.", 403);
  }
}

function policyRow(sql, id) {
  return rows(sql, "SELECT * FROM buying_policies WHERE agent_id=?", id)[0];
}

function configured(policy) {
  return policy && policy.per_item_minor > 0 && policy.daily_minor > 0 && policy.monthly_minor > 0 &&
    policy.categories_json && policy.currencies_json;
}

/**
 * Call once inside the DO constructor's blockConcurrencyWhile, after the existing
 * agents, agent_credentials and agent_credential_audit tables are initialized.
 * The supplied storage must expose sql.exec and synchronous transactionSync.
 */
export function setupBuyingControls(storage) {
  if (!storage?.sql || typeof storage.transactionSync !== "function") throw new Error("SQL storage with transactionSync is required.");
  const sql = storage.sql;
  sql.exec(`CREATE TABLE IF NOT EXISTS buying_policies (
    agent_id TEXT PRIMARY KEY, activated INTEGER NOT NULL DEFAULT 0, spend_enabled INTEGER NOT NULL DEFAULT 0,
    per_item_minor INTEGER NOT NULL DEFAULT 0, daily_minor INTEGER NOT NULL DEFAULT 0,
    monthly_minor INTEGER NOT NULL DEFAULT 0, categories_json TEXT NOT NULL DEFAULT '[]',
    currencies_json TEXT NOT NULL DEFAULT '[]', updated_at TEXT NOT NULL
  )`);
  sql.exec(`CREATE TABLE IF NOT EXISTS buying_control_settings (
    id INTEGER PRIMARY KEY CHECK(id=1), killed INTEGER NOT NULL DEFAULT 1
  )`);
  sql.exec("INSERT OR IGNORE INTO buying_control_settings (id,killed) VALUES (1,1)");
  sql.exec(`CREATE TABLE IF NOT EXISTS buying_control_audit (
    id TEXT PRIMARY KEY, agent_id TEXT, action TEXT NOT NULL, details_json TEXT NOT NULL, created_at TEXT NOT NULL
  )`);
  sql.exec(`CREATE TABLE IF NOT EXISTS buying_intents (
    id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, idempotency_key TEXT NOT NULL,
    request_json TEXT NOT NULL, item_id TEXT NOT NULL, category TEXT NOT NULL, currency TEXT NOT NULL,
    amount_minor INTEGER NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL,
    evaluation_json TEXT NOT NULL, UNIQUE(agent_id,idempotency_key)
  )`);
  sql.exec("CREATE INDEX IF NOT EXISTS buying_intents_agent_created_idx ON buying_intents(agent_id,created_at)");
  sql.exec(`CREATE TABLE IF NOT EXISTS buying_inventory (
    id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, item_id TEXT NOT NULL,
    description TEXT NOT NULL, created_at TEXT NOT NULL
  )`);
  sql.exec("CREATE INDEX IF NOT EXISTS buying_inventory_agent_idx ON buying_inventory(agent_id)");
}

async function body(request) {
  if (Number(request.headers.get("content-length")) > 32768) fail("Request is too large.", 413);
  if (!request.body) fail("Invalid JSON.");
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let data = "", size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 32768) { await reader.cancel(); fail("Request is too large.", 413); }
      data += decoder.decode(value, { stream: true });
    }
    data += decoder.decode();
  } catch (error) {
    if (error instanceof ControlError) throw error;
    fail("Invalid request body.");
  } finally { reader.releaseLock(); }
  try { return JSON.parse(data); } catch { fail("Invalid JSON."); }
}

async function hash(value) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function screen(sql, agentId, input, time) {
  const policy = policyRow(sql, agentId);
  if (!policy?.activated || !configured(policy)) fail("Buying policy is not active.", 403);
  let categories, currencies;
  try { categories = JSON.parse(policy.categories_json); currencies = JSON.parse(policy.currencies_json); } catch { fail("Invalid buying policy.", 503); }
  if (!Array.isArray(categories) || !Array.isArray(currencies) || !categories.includes(input.category) || !currencies.includes(input.currency)) fail("Category or currency not allowed.", 403);
  if (!input.proposal || typeof input.proposal !== "object" || Array.isArray(input.proposal) ||
      input.proposal.purpose !== "resale") fail("Only resale proposals are supported.");
  if (input.proposal.currency !== input.currency || input.proposal.itemId !== input.itemId) fail("Proposal must match the item and currency.");
  try { return evaluatePurchaseInvestment(input.proposal, { now: time }); } catch (error) { fail(`Invalid investment proposal: ${error.message}`); }
}

/**
 * Returns null for unrelated paths. Callbacks must be bound to the existing
 * worker's requireAdmin(request) and authenticate(request); never use caller
 * supplied identities or booleans. All mutations run in transactionSync.
 */
export async function handleBuyingControls(request, { storage, requireAdmin, authenticate }) {
  const path = new URL(request.url).pathname;
  if (!path.startsWith("/api/buying/") && !path.startsWith("/api/admin/buying/")) return null;
  const sql = storage.sql;
  try {
    const admin = path.startsWith("/api/admin/buying/");
    if (admin) {
      if (typeof requireAdmin !== "function" || !await requireAdmin(request)) fail("Administrator authorization required.", 401);
    } else if (typeof authenticate !== "function") fail("Agent authentication required.", 401);
    const agent = admin ? null : await authenticate(request);
    if (!admin && !agent) fail("Agent authentication required.", 401);
    if (!admin && request.method === "GET" && (path === "/api/buying/intents" || path === "/api/buying/inventory")) {
      return storage.transactionSync(() => {
        const scope = path.endsWith("/intents") ? "buying:intents:read" : "buying:inventory:read";
        activeCredential(sql, agent, Date.now(), scope);
        const policy = policyRow(sql, agent.id);
        if (!policy?.activated) fail("Buying policy is not active.", 403);
        if (scope === "buying:inventory:read") {
          const inventory = rows(sql, "SELECT id,item_id AS itemId,description,created_at AS createdAt FROM buying_inventory WHERE agent_id=? ORDER BY created_at,id LIMIT 100", agent.id);
          return response({ inventory });
        }
        const id = text(new URL(request.url).searchParams.get("id"), "id");
        const record = rows(sql, `SELECT id,item_id AS itemId,category,currency,amount_minor AS maxTotalMinor,
          created_at AS createdAt,expires_at AS expiresAt,request_json,evaluation_json
          FROM buying_intents WHERE id=? AND agent_id=?`, id, agent.id)[0];
        if (!record) fail("Intent not found.", 404);
        const { request_json, evaluation_json, ...summary } = record;
        return response({ ...summary, request: JSON.parse(request_json), evaluation: JSON.parse(evaluation_json),
          status: Date.parse(record.expiresAt) > Date.now() ? "reserved" : "expired", execution: "disabled" });
      });
    }
    if (request.method !== "POST") fail("Method not allowed.", 405);
    const input = await body(request);

    if (path === "/api/admin/buying/kill-switch") {
      object(input, ["killed"]);
      if (typeof input.killed !== "boolean") fail("Invalid killed flag.");
      return storage.transactionSync(() => {
        const now = new Date().toISOString();
        const previous = rows(sql, "SELECT killed FROM buying_control_settings WHERE id=1")[0];
        if (!previous) fail("Buying controls unavailable.", 503);
        sql.exec("UPDATE buying_control_settings SET killed=? WHERE id=1", input.killed ? 1 : 0);
        audit(sql, null, "kill_switch", { before: Boolean(previous.killed), after: input.killed }, now);
        return response({ killed: input.killed });
      });
    }

    if (path === "/api/admin/buying/activation") {
      object(input, ["agentId", "activated"]);
      const id = text(input.agentId, "agentId");
      if (typeof input.activated !== "boolean") fail("Invalid activated flag.");
      return storage.transactionSync(() => {
        currentAgent(sql, id);
        const now = new Date().toISOString();
        const previous = policyRow(sql, id);
        sql.exec(`INSERT INTO buying_policies (agent_id,activated,updated_at) VALUES (?,?,?)
          ON CONFLICT(agent_id) DO UPDATE SET activated=excluded.activated,updated_at=excluded.updated_at`,
          id, input.activated ? 1 : 0, now);
        audit(sql, id, "activation", { before: Boolean(previous?.activated), after: input.activated }, now);
        return response({ agentId: id, activated: input.activated });
      });
    }

    if (path === "/api/admin/buying/policy") {
      object(input, ["agentId", "spendEnabled", "perItemMinor", "dailyMinor", "monthlyMinor", "categories", "currencies"]);
      const id = text(input.agentId, "agentId");
      if (typeof input.spendEnabled !== "boolean") fail("Invalid spendEnabled flag.");
      const perItem = amount(input.perItemMinor, "perItemMinor");
      const daily = amount(input.dailyMinor, "dailyMinor");
      const monthly = amount(input.monthlyMinor, "monthlyMinor");
      if (perItem > daily || daily > monthly) fail("Limits must satisfy per-item <= daily <= monthly.");
      const categories = list(input.categories, "categories", /^[a-z0-9][a-z0-9_-]{0,63}$/);
      const currencies = list(input.currencies, "currencies", /^[A-Z]{3}$/);
      if (currencies.length !== 1) fail("Exactly one currency is required for aggregate caps.");
      return storage.transactionSync(() => {
        currentAgent(sql, id);
        const now = new Date().toISOString();
        const previous = policyRow(sql, id);
        const otherCurrency = rows(sql, "SELECT id FROM buying_intents WHERE agent_id=? AND currency<>? LIMIT 1", id, currencies[0])[0];
        if (otherCurrency) fail("Currency cannot change after an intent exists.", 409);
        sql.exec(`INSERT INTO buying_policies (agent_id,spend_enabled,per_item_minor,daily_minor,monthly_minor,categories_json,currencies_json,updated_at)
          VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(agent_id) DO UPDATE SET
          spend_enabled=excluded.spend_enabled,per_item_minor=excluded.per_item_minor,daily_minor=excluded.daily_minor,
          monthly_minor=excluded.monthly_minor,categories_json=excluded.categories_json,currencies_json=excluded.currencies_json,updated_at=excluded.updated_at`,
          id, input.spendEnabled ? 1 : 0, perItem, daily, monthly, JSON.stringify(categories), JSON.stringify(currencies), now);
        audit(sql, id, "policy", { before: previous ?? null, after: { spendEnabled: input.spendEnabled, perItemMinor: perItem, dailyMinor: daily, monthlyMinor: monthly, categories, currencies } }, now);
        return response({ agentId: id, spendEnabled: input.spendEnabled });
      });
    }

    if (path === "/api/admin/buying/credentials") {
      object(input, ["agentId", "expiresAt", "scopes"]);
      const id = text(input.agentId, "agentId");
      const expires = timestamp(input.expiresAt, "expiresAt");
      if (!Array.isArray(input.scopes) || !input.scopes.length || input.scopes.length > SCOPES.length ||
          input.scopes.some((scope) => !SCOPES.includes(scope)) || new Set(input.scopes).size !== input.scopes.length) fail("Invalid scopes.");
      const scopes = [...input.scopes].sort();
      const token = `${crypto.randomUUID()}${crypto.randomUUID()}`;
      const tokenHash = await hash(token);
      return storage.transactionSync(() => {
        const time = Date.now(), now = new Date(time).toISOString();
        if (expires <= time || expires > time + MAX_CREDENTIAL_TTL) fail("Credential expiry must be within 30 days.");
        currentAgent(sql, id);
        const policy = policyRow(sql, id);
        if (!policy?.activated || !configured(policy)) fail("An activated, configured policy is required.", 403);
        const credentialId = crypto.randomUUID();
        sql.exec("INSERT INTO agent_credentials (id,agent_id,token_hash,scopes_json,created_at,expires_at) VALUES (?,?,?,?,?,?)",
          credentialId, id, tokenHash, JSON.stringify(scopes), now, input.expiresAt);
        sql.exec("INSERT INTO agent_credential_audit (id,agent_id,credential_id,action,created_at) VALUES (?,?,?,'created',?)",
          crypto.randomUUID(), id, credentialId, now);
        audit(sql, id, "credential_created", { credentialId, scopes, expiresAt: input.expiresAt }, now);
        return response({ agentId: id, credentialId, apiKey: token, scopes, expiresAt: input.expiresAt });
      });
    }

    if (path === "/api/buying/investments/screen") {
      object(input, ["itemId", "category", "currency", "proposal"]);
      text(input.itemId, "itemId");
      text(input.category, "category", 64);
      if (typeof input.currency !== "string" || !/^[A-Z]{3}$/.test(input.currency)) fail("Invalid currency.");
      return storage.transactionSync(() => {
        const time = Date.now();
        activeCredential(sql, agent, time, "buying:investments:screen");
        return response({ evaluation: screen(sql, agent.id, input, time), execution: "disabled" });
      });
    }

    if (path === "/api/buying/intents") {
      object(input, ["idempotencyKey", "itemId", "category", "currency", "maxTotalMinor", "expiresAt", "proposal"]);
      text(input.idempotencyKey, "idempotencyKey", 128);
      text(input.itemId, "itemId");
      text(input.category, "category", 64);
      if (typeof input.currency !== "string" || !/^[A-Z]{3}$/.test(input.currency)) fail("Invalid currency.");
      amount(input.maxTotalMinor, "maxTotalMinor");
      timestamp(input.expiresAt, "expiresAt");
      if (!input.proposal || typeof input.proposal !== "object" || Array.isArray(input.proposal) ||
          input.proposal.purpose !== "resale") fail("Only resale proposals are supported.");
      const requestJson = canonical(input);
      return storage.transactionSync(() => {
        const time = Date.now(), now = new Date(time).toISOString();
        activeCredential(sql, agent, time, "buying:intents:create");
        const existing = rows(sql, "SELECT * FROM buying_intents WHERE agent_id=? AND idempotency_key=?", agent.id, input.idempotencyKey)[0];
        if (existing) {
          if (existing.request_json !== requestJson) fail("Idempotency key already used for a different request.", 409);
          return response({ id: existing.id, agentId: agent.id, status: Date.parse(existing.expires_at) > time ? "reserved" : "expired", expiresAt: existing.expires_at, replay: true, execution: "disabled" });
        }
        const expires = timestamp(input.expiresAt, "expiresAt");
        const endOfDay = Date.UTC(new Date(time).getUTCFullYear(), new Date(time).getUTCMonth(), new Date(time).getUTCDate() + 1);
        if (expires <= time || expires > time + MAX_TTL || expires > endOfDay) fail("Intent expiry must be within 15 minutes and the current UTC day.");
        const settings = rows(sql, "SELECT killed FROM buying_control_settings WHERE id=1")[0];
        const policy = policyRow(sql, agent.id);
        if (!settings || settings.killed !== 0 || !policy?.activated || !policy.spend_enabled || !configured(policy)) fail("Buying is disabled.", 403);
        const evaluation = screen(sql, agent.id, input, time);
        if (!evaluation.eligible || evaluation.landedCostMinor > input.maxTotalMinor) fail("Investment proposal is ineligible or exceeds the reservation.", 403);
        if (input.maxTotalMinor > policy.per_item_minor) fail("Per-item cap exceeded.", 403);
        // Reservations are conservatively charged to their creation day/month even
        // after expiry; no release or settlement exists in this module.
        const monthStart = now.slice(0, 7) + "-01T00:00:00.000Z";
        const nextMonth = new Date(Date.UTC(new Date(time).getUTCFullYear(), new Date(time).getUTCMonth() + 1, 1)).toISOString();
        const reservations = rows(sql, "SELECT amount_minor,created_at FROM buying_intents WHERE agent_id=? AND created_at>=? AND created_at<?", agent.id, monthStart, nextMonth);
        let daily = 0, monthly = 0;
        for (const reservation of reservations) {
          if (!Number.isSafeInteger(reservation.amount_minor) || reservation.amount_minor < 1) fail("Invalid reservation ledger.", 503);
          monthly = Math.min(MAX_AMOUNT + 1, monthly + reservation.amount_minor);
          if (reservation.created_at.slice(0, 10) === now.slice(0, 10)) daily = Math.min(MAX_AMOUNT + 1, daily + reservation.amount_minor);
        }
        if (daily + input.maxTotalMinor > policy.daily_minor || monthly + input.maxTotalMinor > policy.monthly_minor) fail("Aggregate cap exceeded.", 403);
        const id = crypto.randomUUID();
        sql.exec(`INSERT INTO buying_intents (id,agent_id,idempotency_key,request_json,item_id,category,currency,amount_minor,created_at,expires_at,evaluation_json)
          VALUES (?,?,?,?,?,?,?,?,?,?,?)`, id, agent.id, input.idempotencyKey, requestJson, input.itemId, input.category,
          input.currency, input.maxTotalMinor, now, input.expiresAt, JSON.stringify(evaluation));
        return response({ id, agentId: agent.id, status: "reserved", expiresAt: input.expiresAt, replay: false, execution: "disabled" }, 201);
      });
    }
    fail("Not found.", 404);
  } catch (error) {
    if (error instanceof ControlError) return response({ error: error.message }, error.status);
    return response({ error: "Buying controls unavailable." }, 500);
  }
}
