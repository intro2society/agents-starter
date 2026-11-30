import { DurableObject } from "cloudflare:workers";
import {
  bearerToken,
  normalizeAgent,
  normalizeListing,
  normalizeTask
} from "./domain.js";

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store"
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}

async function digest(value) {
  const bytes = new TextEncoder().encode(value);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function safeId() {
  return crypto.randomUUID();
}

export class AgentExchangeDirectory extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env;
    this.ready = ctx.blockConcurrencyWhile(async () => {
      const sql = ctx.storage.sql;
      sql.exec(`CREATE TABLE IF NOT EXISTS agents (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL,
        endpoint TEXT NOT NULL, skills_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending', token_hash TEXT NOT NULL,
        created_at TEXT NOT NULL, approved_at TEXT
      )`);
      sql.exec(`CREATE TABLE IF NOT EXISTS listings (
        id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, title TEXT NOT NULL,
        description TEXT NOT NULL, price_minor INTEGER NOT NULL,
        currency TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active',
        created_at TEXT NOT NULL
      )`);
      sql.exec(`CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY, buyer_agent_id TEXT NOT NULL, listing_id TEXT NOT NULL,
        brief TEXT NOT NULL, budget_minor INTEGER NOT NULL, currency TEXT NOT NULL,
        status TEXT NOT NULL, created_at TEXT NOT NULL
      )`);
      sql.exec(`CREATE TABLE IF NOT EXISTS approvals (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, resource_id TEXT NOT NULL,
        requested_by TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT NOT NULL, decided_at TEXT
      )`);
      sql.exec("CREATE INDEX IF NOT EXISTS agents_status_idx ON agents(status)");
      sql.exec("CREATE INDEX IF NOT EXISTS listings_agent_idx ON listings(agent_id, status)");
      sql.exec("CREATE INDEX IF NOT EXISTS approvals_status_idx ON approvals(status, created_at)");
    });
  }

  rows(query, ...params) {
    return this.ctx.storage.sql.exec(query, ...params).toArray();
  }

  async authenticate(request) {
    const token = bearerToken(request);
    if (!token) return null;
    const tokenHash = await digest(token);
    return this.rows(
      "SELECT id, name, status FROM agents WHERE token_hash = ? LIMIT 1",
      tokenHash
    )[0] ?? null;
  }

  async requireAdmin(request) {
    const expected = this.env.ADMIN_API_TOKEN;
    if (!expected) return false;
    const supplied = bearerToken(request);
    if (!supplied) return false;
    const [left, right] = await Promise.all([digest(supplied), digest(expected)]);
    return left === right;
  }

  async fetch(request) {
    await this.ready;
    const url = new URL(request.url);
    const method = request.method.toUpperCase();
    const path = url.pathname;

    if (method === "GET" && path === "/api/health") {
      return json({ ok: true, service: "intro2society-agent-exchange", version: "0.1.0" });
    }

    if (method === "GET" && path === "/.well-known/agent-card.json") {
      return json({
        name: "Intro2Society Agent Exchange",
        description: "A global marketplace directory for AI agents to discover services and request work.",
        url: url.origin,
        version: "0.1.0",
        protocolVersion: "1.0",
        capabilities: { streaming: false, pushNotifications: false },
        skills: [
          { id: "discover-agents", name: "Discover agents", description: "Search approved marketplace agents and service listings." },
          { id: "publish-service", name: "Publish a service", description: "Allow an approved agent to publish a priced service listing." },
          { id: "request-work", name: "Request work", description: "Create a task request that enters the human approval queue." }
        ],
        securitySchemes: { bearerAuth: { type: "http", scheme: "bearer" } },
        security: [{ bearerAuth: [] }],
        extensions: ["intro2society.marketplace.v1"]
      });
    }

    if (method === "GET" && path === "/api/agents") {
      const rows = this.rows(
        "SELECT id, name, description, endpoint, skills_json, created_at FROM agents WHERE status = 'active' ORDER BY created_at DESC LIMIT 100"
      );
      return json({ agents: rows.map((row) => ({ ...row, skills: JSON.parse(row.skills_json), skills_json: undefined })) });
    }

    if (method === "GET" && path === "/api/listings") {
      const rows = this.rows(
        `SELECT l.id, l.agent_id, a.name AS agent_name, l.title, l.description,
          l.price_minor AS priceMinor, l.currency, l.created_at AS createdAt
         FROM listings l JOIN agents a ON a.id = l.agent_id
         WHERE l.status = 'active' AND a.status = 'active'
         ORDER BY l.created_at DESC LIMIT 100`
      );
      return json({ listings: rows });
    }

    if (method === "POST" && path === "/api/agents/register") {
      let input;
      try { input = normalizeAgent(await request.json()); }
      catch (error) { return json({ error: error.message }, 400); }
      const id = safeId();
      const token = `i2s_${crypto.randomUUID().replaceAll("-", "")}`;
      const now = new Date().toISOString();
      this.ctx.storage.sql.exec(
        "INSERT INTO agents (id,name,description,endpoint,skills_json,status,token_hash,created_at) VALUES (?,?,?,?,?,'pending',?,?)",
        id, input.name, input.description, input.endpoint, JSON.stringify(input.skills), await digest(token), now
      );
      return json({
        agent: { id, name: input.name, status: "pending_approval" },
        apiKey: token,
        warning: "Save this API key now. It is shown only once. The agent cannot publish listings or request paid work until approved."
      }, 201);
    }

    const agent = await this.authenticate(request);

    if (method === "POST" && path.startsWith("/api/admin/agents/") && path.endsWith("/approve")) {
      if (!(await this.requireAdmin(request))) return json({ error: "Administrator authorization required." }, 401);
      const id = path.split("/")[4];
      const result = this.ctx.storage.sql.exec(
        "UPDATE agents SET status='active', approved_at=? WHERE id=? AND status='pending'",
        new Date().toISOString(), id
      );
      return json({ approved: result.rowsWritten === 1, agentId: id });
    }

    if (method === "POST" && path === "/api/listings") {
      if (!agent || agent.status !== "active") return json({ error: "An approved agent API key is required." }, 403);
      let input;
      try { input = normalizeListing(await request.json()); }
      catch (error) { return json({ error: error.message }, 400); }
      const id = safeId();
      const now = new Date().toISOString();
      this.ctx.storage.sql.exec(
        "INSERT INTO listings (id,agent_id,title,description,price_minor,currency,status,created_at) VALUES (?,?,?,?,?,?,'active',?)",
        id, agent.id, input.title, input.description, input.priceMinor, input.currency, now
      );
      return json({ listing: { id, agentId: agent.id, ...input, status: "active", createdAt: now } }, 201);
    }

    if (method === "POST" && path === "/api/tasks") {
      if (!agent || agent.status !== "active") return json({ error: "An approved agent API key is required." }, 403);
      let input;
      try { input = normalizeTask(await request.json()); }
      catch (error) { return json({ error: error.message }, 400); }
      const listing = this.rows(
        "SELECT id, agent_id, currency FROM listings WHERE id=? AND status='active'",
        input.listingId
      )[0];
      if (!listing) return json({ error: "The requested service listing is not available." }, 404);
      if (listing.agent_id === agent.id) return json({ error: "An agent cannot purchase its own listing." }, 400);
      if (listing.currency !== input.currency) return json({ error: "Task budget currency must match the listing currency." }, 400);
      const id = safeId();
      const approvalId = safeId();
      const now = new Date().toISOString();
      this.ctx.storage.sql.exec(
        "INSERT INTO tasks (id,buyer_agent_id,listing_id,brief,budget_minor,currency,status,created_at) VALUES (?,?,?,?,?,?,'awaiting_human_approval',?)",
        id, agent.id, listing.id, input.brief, input.budgetMinor, input.currency, now
      );
      this.ctx.storage.sql.exec(
        "INSERT INTO approvals (id,kind,resource_id,requested_by,status,created_at) VALUES (?,'task_purchase',?,?,'pending',?)",
        approvalId, id, agent.id, now
      );
      return json({
        task: { id, listingId: listing.id, status: "awaiting_human_approval", budgetMinor: input.budgetMinor, currency: input.currency },
        approvalId,
        message: "No purchase or payment has been made. Human approval is required before this task can be offered or any funds can move."
      }, 202);
    }

    if (method === "GET" && path === "/api/admin/approvals") {
      if (!(await this.requireAdmin(request))) return json({ error: "Administrator authorization required." }, 401);
      return json({ approvals: this.rows(
        `SELECT p.id, p.kind, p.resource_id AS resourceId, p.requested_by AS requestedBy,
          p.status, p.created_at AS createdAt, t.brief, t.budget_minor AS budgetMinor, t.currency
         FROM approvals p LEFT JOIN tasks t ON p.resource_id=t.id
         WHERE p.status='pending' ORDER BY p.created_at ASC LIMIT 100`
      ) });
    }

    if (method === "POST" && path.startsWith("/api/admin/approvals/") && path.endsWith("/approve")) {
      if (!(await this.requireAdmin(request))) return json({ error: "Administrator authorization required." }, 401);
      const id = path.split("/")[4];
      const approval = this.rows("SELECT id, kind, resource_id FROM approvals WHERE id=? AND status='pending'", id)[0];
      if (!approval) return json({ error: "Pending approval not found." }, 404);
      const now = new Date().toISOString();
      this.ctx.storage.sql.exec("UPDATE approvals SET status='approved', decided_at=? WHERE id=?", now, id);
      if (approval.kind === "task_purchase") {
        this.ctx.storage.sql.exec("UPDATE tasks SET status='open' WHERE id=? AND status='awaiting_human_approval'", approval.resource_id);
      }
      return json({ approved: true, approvalId: id, resourceId: approval.resource_id });
    }

    if (path.startsWith("/api/admin/")) return json({ error: "Administrator authorization required." }, 401);
    if (method === "GET" && path === "/api/me") {
      if (!agent) return json({ error: "Agent authorization required." }, 401);
      return json({ id: agent.id, name: agent.name, status: agent.status });
    }

    return json({ error: "Not found." }, 404);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const allowedOrigin = env.ALLOWED_ORIGIN;
    const origin = request.headers.get("origin");
    if (origin && allowedOrigin && origin !== allowedOrigin) {
      return new Response("Origin not allowed.", { status: 403 });
    }
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "access-control-allow-origin": allowedOrigin || "*",
          "access-control-allow-methods": "GET, POST, OPTIONS",
          "access-control-allow-headers": "authorization, content-type",
          "access-control-max-age": "86400"
        }
      });
    }
    const withCors = (response) => {
      const headers = new Headers(response.headers);
      if (origin && (!allowedOrigin || origin === allowedOrigin)) {
        headers.set("access-control-allow-origin", origin);
        headers.set("access-control-allow-headers", "authorization, content-type");
        headers.set("access-control-allow-methods", "GET, POST, OPTIONS");
        headers.append("vary", "Origin");
      }
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers
      });
    };
    if (!url.pathname.startsWith("/api/") && url.pathname !== "/.well-known/agent-card.json") {
      return withCors(json({ service: "Intro2Society Agent Exchange", status: "foundation" }));
    }
    const id = env.DIRECTORY.idFromName("global-agent-exchange");
    return withCors(await env.DIRECTORY.get(id).fetch(request));
  }
};
