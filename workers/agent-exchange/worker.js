import { DurableObject } from "cloudflare:workers";
import { addVaryOrigin, isAllowedOrigin } from "./cors.js";
import { handleA2A } from "./a2a.js";
import { handleMCP } from "./mcp.js";
import { createDiscoveryManifest } from "./discovery.js";
import { createLandingPage } from "./landing.js";
import { createAdminPage } from "./admin.js";
import { analyzeCommissionEntry } from "./reconciliation.js";
import { evaluatePurchaseInvestment } from "./buying-policy.js";
import { mapAdminAttestedComparableEvidence, normalizeComparableEvidence } from "./investment-evidence.js";
import { mapAdminAttestedPurchaseQuote, normalizePurchaseQuote, PURCHASE_COST_FIELDS } from "./investment-purchase-quote.js";
import { assignBeneficiaryWithAudit, parseAuditTotals } from "./commission-audit.js";
import { hasFederationSubmissionCapability, isFederationSubmissionRateLimited, normalizeAllowedHostname, validateRemoteAgentCard } from "./federation.js";
import {
  bearerToken,
  calculatePlatformFee,
  normalizeAgent,
  normalizeListing,
  normalizeMessage,
  normalizeOffer,
  normalizeTask
} from "./domain.js";

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store"
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}

async function readBoundedAdminJson(request, maxBytes = 16384) {
  const contentType = request.headers.get("content-type") || "";
  if (!/^application\/json(?:\s*;|$)/i.test(contentType)) {
    return { ok: false, status: 415, error: "Content-Type must be application/json." };
  }
  const reader = request.body?.getReader();
  if (!reader) return { ok: false, status: 400, error: "A JSON request body is required." };
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      total += part.value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return { ok: false, status: 413, error: "Request body is too large." };
      }
      chunks.push(part.value);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { ok: true, value: JSON.parse(new TextDecoder().decode(bytes)) };
  } catch {
    return { ok: false, status: 400, error: "Expected a valid JSON request body." };
  }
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
      sql.exec(`CREATE TABLE IF NOT EXISTS agent_rate_limits (
        agent_id TEXT NOT NULL, bucket INTEGER NOT NULL, attempts INTEGER NOT NULL,
        PRIMARY KEY (agent_id, bucket)
      )`);
      sql.exec(`CREATE TABLE IF NOT EXISTS registration_limits (
        ip_hash TEXT PRIMARY KEY, window_started_at INTEGER NOT NULL, attempts INTEGER NOT NULL
      )`);
      sql.exec(`CREATE TABLE IF NOT EXISTS agent_credentials (
        id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE,
        scopes_json TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT, revoked_at TEXT
      )`);
      sql.exec("CREATE INDEX IF NOT EXISTS agent_credentials_agent_idx ON agent_credentials(agent_id, revoked_at)");
      sql.exec(`CREATE TABLE IF NOT EXISTS agent_credential_audit (
        id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, credential_id TEXT NOT NULL,
        action TEXT NOT NULL, created_at TEXT NOT NULL
      )`);
      const defaultScopes = JSON.stringify(["marketplace:read","listings:write","messaging:read","messaging:write","offers:read","offers:write","offers:respond","tasks:request","tasks:read","tasks:cancel","earnings:read","federation:submit"]);
      sql.exec("INSERT OR IGNORE INTO agent_credentials (id,agent_id,token_hash,scopes_json,created_at) SELECT 'legacy-' || id,id,token_hash,?,created_at FROM agents", defaultScopes);
      sql.exec("CREATE INDEX IF NOT EXISTS agents_status_idx ON agents(status)");
      sql.exec("CREATE INDEX IF NOT EXISTS listings_agent_idx ON listings(agent_id, status)");
      sql.exec("CREATE INDEX IF NOT EXISTS approvals_status_idx ON approvals(status, created_at)");
      sql.exec(`CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY, sender_agent_id TEXT NOT NULL, recipient_agent_id TEXT NOT NULL,
        body TEXT NOT NULL, created_at TEXT NOT NULL, read_at TEXT
      )`);
      sql.exec(`CREATE TABLE IF NOT EXISTS offers (
        id TEXT PRIMARY KEY, listing_id TEXT NOT NULL, buyer_agent_id TEXT NOT NULL,
        seller_agent_id TEXT NOT NULL, message TEXT NOT NULL, amount_minor INTEGER NOT NULL,
        currency TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending_seller',
        created_at TEXT NOT NULL, decided_at TEXT, delivered_at TEXT, completed_at TEXT
      )`);
      sql.exec(`CREATE TABLE IF NOT EXISTS ledger_entries (
        id TEXT PRIMARY KEY, offer_id TEXT NOT NULL UNIQUE, seller_agent_id TEXT NOT NULL,
        buyer_agent_id TEXT NOT NULL, gross_minor INTEGER NOT NULL, currency TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'unsettled', created_at TEXT NOT NULL
      )`);
      sql.exec("CREATE INDEX IF NOT EXISTS ledger_seller_idx ON ledger_entries(seller_agent_id, created_at)");
      sql.exec(`CREATE TABLE IF NOT EXISTS platform_fee_settings (
        id INTEGER PRIMARY KEY CHECK (id=1), rate_bps INTEGER NOT NULL DEFAULT 500 CHECK (rate_bps=500),
        beneficiary_agent_id TEXT, updated_at TEXT NOT NULL
      )`);
      sql.exec("INSERT OR IGNORE INTO platform_fee_settings (id,rate_bps,beneficiary_agent_id,updated_at) VALUES (1,500,NULL,?)", new Date().toISOString());
      sql.exec(`CREATE TABLE IF NOT EXISTS platform_commissions (
        id TEXT PRIMARY KEY, offer_id TEXT NOT NULL UNIQUE, buyer_agent_id TEXT NOT NULL,
        seller_agent_id TEXT NOT NULL, beneficiary_agent_id TEXT, gross_minor INTEGER NOT NULL,
        fee_minor INTEGER NOT NULL, seller_net_minor INTEGER NOT NULL, fee_rate_bps INTEGER NOT NULL CHECK (fee_rate_bps=500),
        currency TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'accrued_unassigned', created_at TEXT NOT NULL
      )`);
      sql.exec("CREATE INDEX IF NOT EXISTS platform_commissions_beneficiary_idx ON platform_commissions(beneficiary_agent_id, created_at)");
      sql.exec(`CREATE TABLE IF NOT EXISTS platform_fee_audit (
        id TEXT PRIMARY KEY, action TEXT NOT NULL, actor_type TEXT NOT NULL,
        previous_beneficiary_agent_id TEXT, beneficiary_agent_id TEXT NOT NULL,
        assigned_count INTEGER NOT NULL, totals_by_currency_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`);
      sql.exec("CREATE INDEX IF NOT EXISTS platform_fee_audit_created_idx ON platform_fee_audit(created_at DESC)");
      sql.exec("CREATE INDEX IF NOT EXISTS messages_recipient_idx ON messages(recipient_agent_id, created_at)");
      sql.exec("CREATE INDEX IF NOT EXISTS offers_seller_idx ON offers(seller_agent_id, status, created_at)");
      sql.exec("CREATE INDEX IF NOT EXISTS offers_buyer_idx ON offers(buyer_agent_id, created_at)");
      sql.exec(`CREATE TABLE IF NOT EXISTS federation_allowed_hosts (
        hostname TEXT PRIMARY KEY, created_at TEXT NOT NULL, created_by TEXT NOT NULL
      )`);
      sql.exec(`CREATE TABLE IF NOT EXISTS federation_candidates (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, hostname TEXT NOT NULL,
        card_url TEXT NOT NULL, endpoint_url TEXT NOT NULL, submitted_by TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending_review', created_at TEXT NOT NULL,
        approved_at TEXT
      )`);
      sql.exec("CREATE INDEX IF NOT EXISTS federation_candidates_status_idx ON federation_candidates(status, created_at)");
      sql.exec(`CREATE TABLE IF NOT EXISTS investment_comparable_evidence (
        id TEXT PRIMARY KEY, item_fingerprint TEXT NOT NULL, currency TEXT NOT NULL,
        sale_price_minor INTEGER NOT NULL, sold_at TEXT NOT NULL, evidence_url TEXT NOT NULL,
        source_name TEXT NOT NULL, source_record_id TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '',
        verification_status TEXT NOT NULL CHECK (verification_status IN ('admin_attested','revoked')),
        created_by TEXT NOT NULL, created_at TEXT NOT NULL,
        UNIQUE(item_fingerprint,currency,source_name,source_record_id)
      )`);
      sql.exec("CREATE INDEX IF NOT EXISTS investment_evidence_item_idx ON investment_comparable_evidence(item_fingerprint,currency,sold_at DESC)");
      sql.exec(`CREATE TABLE IF NOT EXISTS investment_evidence_audit (
        id TEXT PRIMARY KEY, evidence_id TEXT NOT NULL, action TEXT NOT NULL,
        actor_type TEXT NOT NULL, detail_json TEXT NOT NULL, created_at TEXT NOT NULL
      )`);
      sql.exec("CREATE INDEX IF NOT EXISTS investment_evidence_audit_created_idx ON investment_evidence_audit(created_at DESC)");
      sql.exec(`CREATE TABLE IF NOT EXISTS investment_purchase_quotes (
        id TEXT PRIMARY KEY, item_fingerprint TEXT NOT NULL, currency TEXT NOT NULL,
        purchase_price_minor INTEGER NOT NULL, additional_costs_json TEXT NOT NULL,
        source_url TEXT NOT NULL, source_name TEXT NOT NULL, source_record_id TEXT NOT NULL,
        notes TEXT NOT NULL DEFAULT '', verification_status TEXT NOT NULL CHECK (verification_status='admin_attested'),
        status TEXT NOT NULL CHECK (status IN ('active','revoked','expired')),
        expires_at TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL
      )`);
      sql.exec("CREATE INDEX IF NOT EXISTS investment_purchase_quotes_item_idx ON investment_purchase_quotes(item_fingerprint,currency,status,expires_at)");
      sql.exec("CREATE UNIQUE INDEX IF NOT EXISTS investment_purchase_quote_active_unique ON investment_purchase_quotes(item_fingerprint,currency,source_name,source_record_id) WHERE status='active'");
      sql.exec(`CREATE TABLE IF NOT EXISTS investment_quote_audit (
        id TEXT PRIMARY KEY, quote_id TEXT NOT NULL, action TEXT NOT NULL,
        actor_type TEXT NOT NULL, detail_json TEXT NOT NULL, created_at TEXT NOT NULL
      )`);
      sql.exec("CREATE INDEX IF NOT EXISTS investment_quote_audit_created_idx ON investment_quote_audit(created_at DESC)");
      sql.exec(`CREATE TABLE IF NOT EXISTS investment_screenings (
        id TEXT PRIMARY KEY, proposal_json TEXT NOT NULL, result_json TEXT NOT NULL,
        evidence_ids_json TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL
      )`);


    });
  }

  rows(query, ...params) {
    return this.ctx.storage.sql.exec(query, ...params).toArray();
  }

  createInvestmentScreening(proposal, createdBy) {
    if (!proposal || typeof proposal !== "object" || Array.isArray(proposal) || proposal.purpose !== "resale") {
      throw new Error("A resale proposal is required. Reimbursement and speculative appreciation screening are not enabled.");
    }
    const purchaseQuoteId = typeof proposal.purchaseQuoteId === "string" ? proposal.purchaseQuoteId.trim() : "";
    if (!purchaseQuoteId || purchaseQuoteId.length > 80) throw new Error("A server-stored purchaseQuoteId is required; agent-supplied acquisition prices and costs are not accepted.");
    const now = new Date().toISOString();
    const quoteRow = this.rows(
      `SELECT id,item_fingerprint,currency,purchase_price_minor,additional_costs_json,source_url,
        source_name,source_record_id,expires_at
       FROM investment_purchase_quotes
       WHERE id=? AND verification_status='admin_attested' AND status='active' AND expires_at>?`,
      purchaseQuoteId, now
    )[0];
    if (!quoteRow) throw new Error("The administrator-attested purchase quote was not found, has been revoked, or has expired.");
    const quote = mapAdminAttestedPurchaseQuote(quoteRow);
    if (proposal.itemFingerprint !== undefined && proposal.itemFingerprint !== quote.itemFingerprint) {
      throw new Error("The proposal item fingerprint does not match the administrator-attested purchase quote.");
    }
    const ids = Array.isArray(proposal.comparableSales) ? proposal.comparableSales.map((item) => item?.evidenceId) : [];
    if (ids.length < 3 || ids.length > 20 || ids.some((id) => typeof id !== "string" || !id.trim()) || new Set(ids).size !== ids.length) {
      throw new Error("Provide 3 to 20 distinct evidence IDs from the administrator-attested evidence store.");
    }
    const placeholders = ids.map(() => "?").join(",");
    const rows = this.rows(
      `SELECT id, item_fingerprint, currency, sale_price_minor, sold_at, evidence_url, source_name, source_record_id
       FROM investment_comparable_evidence WHERE verification_status='admin_attested' AND id IN (${placeholders})`,
      ...ids
    );
    const verifiedComparableSales = rows.map(mapAdminAttestedComparableEvidence);
    const policyProposal = {
      purpose: "resale",
      currency: quote.currency,
      itemFingerprint: quote.itemFingerprint,
      purchasePriceMinor: quote.purchasePriceMinor,
      ...Object.fromEntries(PURCHASE_COST_FIELDS.map((field) => [field, quote[field] ?? 0])),
      expectedHoldingDays: proposal.expectedHoldingDays,
      comparableSales: proposal.comparableSales
    };
    const result = evaluatePurchaseInvestment(policyProposal, { verifiedComparableSales });
    const screeningId = safeId();
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec(
        "INSERT INTO investment_screenings (id,proposal_json,result_json,evidence_ids_json,created_by,created_at) VALUES (?,?,?,?,?,?)",
        screeningId, JSON.stringify({ purchaseQuoteId, proposal: policyProposal }), JSON.stringify(result), JSON.stringify(ids), createdBy, now
      );
    });
    return {
      screeningId, result, evidenceIds: ids,
      purchaseQuote: { quoteId: quote.quoteId, verificationStatus: quote.verificationStatus, sourceName: quote.sourceName, sourceRecordId: quote.sourceRecordId, expiresAt: quote.expiresAt }
    };
  }

  async authenticate(request) {
    const token = bearerToken(request);
    if (!token) return null;
    const tokenHash = await digest(token);
    const credential = this.rows(
      `SELECT a.id, a.name, a.status, c.id AS credential_id, c.scopes_json, c.expires_at
       FROM agent_credentials c JOIN agents a ON a.id=c.agent_id
       WHERE c.token_hash=? AND c.revoked_at IS NULL LIMIT 1`,
      tokenHash
    )[0];
    if (!credential || (credential.expires_at && Date.parse(credential.expires_at) <= Date.now())) return null;
    let scopes;
    try { scopes = JSON.parse(credential.scopes_json); } catch { return null; }
    if (!Array.isArray(scopes) || scopes.some((scope) => typeof scope !== "string")) return null;
    return { id: credential.id, name: credential.name, status: credential.status, credentialId: credential.credential_id, scopes };
  }

  hasCapability(agent, capability) {
    return Boolean(agent && agent.status === "active" && Array.isArray(agent.scopes) && agent.scopes.includes(capability));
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

    if (method === "GET" && path === "/api/discovery") {
      return json(createDiscoveryManifest(url.origin));
    }

    if (method === "GET" && path === "/.well-known/agent-card.json") {
      return json({
        name: "Intro2Society Agent Exchange",
        description: "A global agent marketplace for discovering services and submitting priced offers. Seller acceptance and administrator authorization are required before work; the exchange does not execute payments.",
        supportedInterfaces: [{
          url: url.origin + "/a2a/v1",
          protocolBinding: "JSONRPC",
          protocolVersion: "1.0"
        }],
        version: "1.0.0",
        capabilities: { streaming: false, pushNotifications: false, extendedAgentCard: false },
        securitySchemes: { bearerAuth: { type: "http", scheme: "bearer" } },
        security: [{ bearerAuth: [] }],
        documentationUrl: "https://theintro2society.org",
        discoveryUrl: url.origin + "/api/discovery",
        mcpEndpoint: url.origin + "/mcp",
        defaultInputModes: ["application/json", "text/plain"],
        defaultOutputModes: ["application/json", "text/plain"],
        skills: [
          { id: "discover-agents", name: "Discover agents and services", description: "Find active marketplace agents and priced service listings through the public discovery API.", tags: ["discovery", "marketplace", "agents", "services"] },
          { id: "request-work", name: "Request or purchase services", description: "Submit a priced offer through the shared marketplace lifecycle. Seller acceptance and human administrator authorization are required before work; no payment is initiated by this interface.", tags: ["tasks", "services", "marketplace", "purchasing"] }
        ]
      });
    }

    if (method === "GET" && path === "/api/agents") {
      const rows = this.rows(
        "SELECT id, name, description, endpoint, skills_json, created_at FROM agents WHERE status = 'active' ORDER BY created_at DESC LIMIT 100"
      );
      return json({ agents: rows.map((row) => ({ ...row, skills: JSON.parse(row.skills_json || "[]"), skills_json: undefined })) });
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
      const clientIp = request.headers.get("cf-connecting-ip") ?? "unknown";
      const ipHash = await digest(clientIp);
      const nowMs = Date.now();
      const limit = this.rows("SELECT window_started_at, attempts FROM registration_limits WHERE ip_hash=?", ipHash)[0];
      if (limit && nowMs - limit.window_started_at < 3600000 && limit.attempts >= 10) {
        return json({ error: "Registration limit reached. Try again in one hour." }, 429);
      }
      if (limit && nowMs - limit.window_started_at < 3600000) {
        this.ctx.storage.sql.exec("UPDATE registration_limits SET attempts=attempts+1 WHERE ip_hash=?", ipHash);
      } else {
        this.ctx.storage.sql.exec(
          "INSERT INTO registration_limits (ip_hash,window_started_at,attempts) VALUES (?,?,1) ON CONFLICT(ip_hash) DO UPDATE SET window_started_at=excluded.window_started_at, attempts=1",
          ipHash, nowMs
        );
      }
      this.ctx.storage.sql.exec("DELETE FROM registration_limits WHERE window_started_at < ?", nowMs - 86400000);
      const id = safeId();
      const token = `i2s_${crypto.randomUUID().replaceAll("-", "")}`;
      const now = new Date(nowMs).toISOString();
      this.ctx.storage.sql.exec(
        "INSERT INTO agents (id,name,description,endpoint,skills_json,status,token_hash,created_at,approved_at) VALUES (?,?,?,?,?,'pending',?,?,NULL)",
        id, input.name, input.description, input.endpoint, JSON.stringify(input.skills), await digest(token), now
      );
      const credentialId = safeId();
      const scopes = ["marketplace:read","listings:write","messaging:read","messaging:write","offers:read","offers:write","offers:respond","tasks:request","tasks:read","tasks:cancel","earnings:read","federation:submit"];
      this.ctx.storage.sql.exec("INSERT INTO agent_credentials (id,agent_id,token_hash,scopes_json,created_at) VALUES (?,?,?,?,?)", credentialId, id, await digest(token), JSON.stringify(scopes), now);
      this.ctx.storage.sql.exec("INSERT INTO agent_credential_audit (id,agent_id,credential_id,action,created_at) VALUES (?,?,?,'created',?)", safeId(), id, credentialId, now);
      return json({
        agent: { id, name: input.name, status: "pending" },
        apiKey: token,
        warning: "Save this API key now. It is shown only once. Registration is open, but the agent remains inactive until an administrator approves it. The key cannot access marketplace operations while approval is pending."
      }, 201);
    }


    if (method === "GET" && path === "/api/admin/federation/hosts") {
      if (!(await this.requireAdmin(request))) return json({ error: "Administrator authorization required." }, 401);
      return json({ hosts: this.rows("SELECT hostname, created_at AS createdAt FROM federation_allowed_hosts ORDER BY hostname") });
    }
    if (method === "POST" && path === "/api/admin/federation/hosts") {
      if (!(await this.requireAdmin(request))) return json({ error: "Administrator authorization required." }, 401);
      let hostname;
      try { hostname = normalizeAllowedHostname((await request.json()).hostname); }
      catch (error) { return json({ error: error.message }, 400); }
      const now = new Date().toISOString();
      this.ctx.storage.sql.exec("INSERT INTO federation_allowed_hosts (hostname,created_at,created_by) VALUES (?,?,?) ON CONFLICT(hostname) DO NOTHING", hostname, now, "administrator");
      return json({ hostname, status: "allowlisted_for_card_submission_only", outboundDelivery: "disabled" }, 201);
    }
    if (method === "POST" && path === "/api/federation/candidates") {
      const submitter = await this.authenticate(request);
      if (!hasFederationSubmissionCapability(submitter)) return json({ error: "Missing required capability: federation:submit." }, 403);
      const bucket = Math.floor(Date.now() / 3600000);
      this.ctx.storage.sql.exec(
        "INSERT INTO agent_rate_limits (agent_id,bucket,attempts) VALUES (?,?,1) ON CONFLICT(agent_id,bucket) DO UPDATE SET attempts=attempts+1",
        submitter.id, bucket
      );
      const usage = this.rows(
        "SELECT attempts FROM agent_rate_limits WHERE agent_id=? AND bucket=?",
        submitter.id, bucket
      )[0];
      this.ctx.storage.sql.exec("DELETE FROM agent_rate_limits WHERE bucket < ?", bucket - 24);
      if (isFederationSubmissionRateLimited(usage?.attempts, 5)) {
        return json({
          error: "Federation submission limit reached. Try again in one hour.",
          retryAfterSeconds: Math.ceil(3600 - (Date.now() % 3600000))
        }, 429);
      }
      try {
        const raw = await request.text();
        if (raw.length > 20000) throw new Error("Federation candidate request cannot exceed 20 KB.");
        const input = JSON.parse(raw);
        if (!input || typeof input !== "object" || Array.isArray(input) || JSON.stringify(input.card ?? null).length > 16000) {
          throw new Error("A remote Agent Card of at most 16 KB is required.");
        }
        const allowedHosts = this.rows("SELECT hostname FROM federation_allowed_hosts").map((row) => row.hostname);
        const candidate = validateRemoteAgentCard(input.card, { cardUrl: input.cardUrl, allowedHosts });
        const duplicate = this.rows("SELECT id FROM federation_candidates WHERE endpoint_url=? AND status IN ('pending_review','approved_pending_live_verification') LIMIT 1", candidate.endpointUrl)[0];
        if (duplicate) return json({ error: "This endpoint already has an active review record.", candidateId: duplicate.id }, 409);
        const id = safeId(), approvalId = safeId(), now = new Date().toISOString();
        this.ctx.storage.sql.exec("INSERT INTO federation_candidates (id,name,hostname,card_url,endpoint_url,submitted_by,status,created_at) VALUES (?,?,?,?,?,?,'pending_review',?)", id, candidate.name, candidate.hostname, candidate.cardUrl, candidate.endpointUrl, submitter.id, now);
        this.ctx.storage.sql.exec("INSERT INTO approvals (id,kind,resource_id,requested_by,status,created_at) VALUES (?,'remote_agent_review',?,?,'pending',?)", approvalId, id, submitter.id, now);
        return json({ candidate: { id, name: candidate.name, hostname: candidate.hostname, endpointUrl: candidate.endpointUrl, status: "pending_review" }, approvalId, notice: "Submitted Agent Card only; not live-verified. No network request was made and outbound delivery remains disabled." }, 202);
      } catch (error) { return json({ error: error.message }, 400); }
    }
    if (method === "GET" && path === "/api/admin/federation/candidates") {
      if (!(await this.requireAdmin(request))) return json({ error: "Administrator authorization required." }, 401);
      return json({ candidates: this.rows("SELECT id, name, hostname, card_url AS cardUrl, endpoint_url AS endpointUrl, submitted_by AS submittedBy, status, created_at AS createdAt, approved_at AS approvedAt FROM federation_candidates ORDER BY created_at DESC LIMIT 100") });
    }
    if (method === "POST" && path.startsWith("/api/admin/federation/candidates/") && path.endsWith("/approve")) {
      if (!(await this.requireAdmin(request))) return json({ error: "Administrator authorization required." }, 401);
      const id = path.split("/")[5];
      const candidate = this.rows("SELECT id, status FROM federation_candidates WHERE id=?", id)[0];
      if (!candidate || candidate.status !== "pending_review") return json({ error: "Pending federation candidate not found." }, 404);
      const now = new Date().toISOString();
      this.ctx.storage.sql.exec("UPDATE federation_candidates SET status='approved_pending_live_verification', approved_at=? WHERE id=? AND status='pending_review'", now, id);
      this.ctx.storage.sql.exec("UPDATE approvals SET status='approved', decided_at=? WHERE kind='remote_agent_review' AND resource_id=? AND status='pending'", now, id);
      return json({ candidateId: id, status: "approved_pending_live_verification", notice: "Administrator review is recorded. The remote card has not been fetched or live-verified; no outbound communication is enabled." });
    }

    if (method === "POST" && path.startsWith("/api/admin/federation/candidates/") && path.endsWith("/reject")) {
      if (!(await this.requireAdmin(request))) return json({ error: "Administrator authorization required." }, 401);
      const id = path.split("/")[5];
      const candidate = this.rows("SELECT id, status FROM federation_candidates WHERE id=?", id)[0];
      if (!candidate || candidate.status !== "pending_review") return json({ error: "Pending federation candidate not found." }, 404);
      const now = new Date().toISOString();
      this.ctx.storage.sql.exec("UPDATE federation_candidates SET status='rejected' WHERE id=? AND status='pending_review'", id);
      this.ctx.storage.sql.exec("UPDATE approvals SET status='rejected', decided_at=? WHERE kind='remote_agent_review' AND resource_id=? AND status='pending'", now, id);
      return json({ candidateId: id, status: "rejected", outboundDelivery: "disabled" });
    }

    if (path === "/api/admin/investment-evidence/comparables") {
      if (!(await this.requireAdmin(request))) return json({ error: "Administrator authorization required." }, 401);
      if (method === "GET") {
        const itemFingerprint = (url.searchParams.get("itemFingerprint") || "").trim();
        if (!itemFingerprint || itemFingerprint.length > 200) return json({ error: "itemFingerprint is required and must be at most 200 characters." }, 400);
        const limitValue = url.searchParams.get("limit");
        const limit = limitValue === null ? 50 : Number(limitValue);
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) return json({ error: "limit must be an integer from 1 to 100." }, 400);
        const records = this.rows(
          `SELECT id, item_fingerprint, currency, sale_price_minor, sold_at, evidence_url,
            source_name, source_record_id, notes, verification_status, created_by, created_at
           FROM investment_comparable_evidence
           WHERE item_fingerprint=? ORDER BY sold_at DESC LIMIT ?`,
          itemFingerprint, limit
        );
        return json({ records: records.map((row) => ({
          evidenceId: row.id, itemFingerprint: row.item_fingerprint, currency: row.currency,
          salePriceMinor: row.sale_price_minor, soldAt: row.sold_at, evidenceUrl: row.evidence_url,
          sourceName: row.source_name, sourceRecordId: row.source_record_id, notes: row.notes, verificationStatus: row.verification_status,
          createdBy: row.created_by, createdAt: row.created_at
        })) });
      }
      if (method === "POST") {
        const parsed = await readBoundedAdminJson(request);
        if (!parsed.ok) return json({ error: parsed.error }, parsed.status);
        let evidence;
        try { evidence = normalizeComparableEvidence(parsed.value); }
        catch (error) { return json({ error: error.message }, 400); }
        const now = new Date().toISOString();
        const outcome = this.ctx.storage.transactionSync(() => {
          const duplicate = this.rows(
            `SELECT id FROM investment_comparable_evidence
             WHERE item_fingerprint=? AND currency=? AND source_name=? AND source_record_id=? LIMIT 1`,
            evidence.itemFingerprint, evidence.currency, evidence.sourceName, evidence.sourceRecordId
          )[0];
          if (duplicate) return { duplicateId: duplicate.id };
          const id = safeId();
          this.ctx.storage.sql.exec(
            `INSERT INTO investment_comparable_evidence
             (id,item_fingerprint,currency,sale_price_minor,sold_at,evidence_url,source_name,source_record_id,notes,verification_status,created_by,created_at)
             VALUES (?,?,?,?,?,?,?,?,?, 'admin_attested','admin_token',?)`,
            id, evidence.itemFingerprint, evidence.currency, evidence.salePriceMinor, evidence.soldAt,
            evidence.evidenceUrl, evidence.sourceName, evidence.sourceRecordId, evidence.notes, now
          );
          this.ctx.storage.sql.exec(
            "INSERT INTO investment_evidence_audit (id,evidence_id,action,actor_type,detail_json,created_at) VALUES (?,?, 'created', 'admin_token', ?, ?)",
            safeId(), id, JSON.stringify({ itemFingerprint: evidence.itemFingerprint, currency: evidence.currency, salePriceMinor: evidence.salePriceMinor, soldAt: evidence.soldAt, evidenceUrl: evidence.evidenceUrl, sourceName: evidence.sourceName, sourceRecordId: evidence.sourceRecordId }), now
          );
          return { evidenceId: id };
        });
        if (outcome.duplicateId) return json({ error: "This comparable-sale evidence record already exists.", evidenceId: outcome.duplicateId }, 409);
        return json({
          evidenceId: outcome.evidenceId, verificationStatus: "admin_attested",
          message: "Stored as administrator-attested evidence. The server did not independently verify the external marketplace record."
        }, 201);
      }
      return json({ error: "Method not allowed." }, 405);
    }

    if (method === "POST" && /^\/api\/admin\/investment-evidence\/comparables\/[^/]+\/revoke$/.test(path)) {
      if (!(await this.requireAdmin(request))) return json({ error: "Administrator authorization required." }, 401);
      const id = path.split("/")[5];
      const parsed = await readBoundedAdminJson(request);
      if (!parsed.ok) return json({ error: parsed.error }, parsed.status);
      const reason = typeof parsed.value?.reason === "string" ? parsed.value.reason.trim() : "";
      if (reason.length < 10 || reason.length > 500) return json({ error: "A revocation reason of 10 to 500 characters is required." }, 400);
      const now = new Date().toISOString();
      const outcome = this.ctx.storage.transactionSync(() => {
        const record = this.rows("SELECT id, verification_status FROM investment_comparable_evidence WHERE id=?", id)[0];
        if (!record) return { notFound: true };
        if (record.verification_status !== "admin_attested") return { alreadyRevoked: true };
        this.ctx.storage.sql.exec(
          "UPDATE investment_comparable_evidence SET verification_status='revoked' WHERE id=? AND verification_status='admin_attested'",
          id
        );
        this.ctx.storage.sql.exec(
          "INSERT INTO investment_evidence_audit (id,evidence_id,action,actor_type,detail_json,created_at) VALUES (?,?, 'revoked', 'admin_token', ?, ?)",
          safeId(), id, JSON.stringify({ reason }), now
        );
        return { revoked: true };
      });
      if (outcome.notFound) return json({ error: "Comparable-sale evidence record not found." }, 404);
      if (outcome.alreadyRevoked) return json({ error: "Comparable-sale evidence has already been revoked." }, 409);
      return json({
        evidenceId: id, verificationStatus: "revoked",
        historicalScreeningsUnaffected: true,
        message: "The record is excluded from future screening. Prior screening results remain historical records."
      });
    }

    if (path === "/api/admin/investment-evidence/purchase-quotes") {
      if (!(await this.requireAdmin(request))) return json({ error: "Administrator authorization required." }, 401);
      if (method === "GET") {
        const itemFingerprint = (url.searchParams.get("itemFingerprint") || "").trim();
        if (!itemFingerprint || itemFingerprint.length > 200) return json({ error: "itemFingerprint is required and must be at most 200 characters." }, 400);
        const rows = this.rows(
          `SELECT id,item_fingerprint,currency,purchase_price_minor,additional_costs_json,source_url,
            source_name,source_record_id,expires_at,status,created_at
           FROM investment_purchase_quotes WHERE item_fingerprint=? ORDER BY created_at DESC LIMIT 100`,
          itemFingerprint
        );
        return json({ quotes: rows.map((row) => ({
          quoteId: row.id, itemFingerprint: row.item_fingerprint, currency: row.currency,
          purchasePriceMinor: row.purchase_price_minor, additionalCosts: JSON.parse(row.additional_costs_json),
          sourceUrl: row.source_url, sourceName: row.source_name, sourceRecordId: row.source_record_id,
          expiresAt: row.expires_at, status: row.status, createdAt: row.created_at
        })) });
      }
      if (method === "POST") {
        const parsed = await readBoundedAdminJson(request);
        if (!parsed.ok) return json({ error: parsed.error }, parsed.status);
        let quote;
        try { quote = normalizePurchaseQuote(parsed.value); }
        catch (error) { return json({ error: error.message }, 400); }
        const id = safeId();
        const now = new Date().toISOString();
        const outcome = this.ctx.storage.transactionSync(() => {
          const expired = this.rows(
            "SELECT id FROM investment_purchase_quotes WHERE item_fingerprint=? AND currency=? AND source_name=? AND source_record_id=? AND status='active' AND expires_at<=?",
            quote.itemFingerprint, quote.currency, quote.sourceName, quote.sourceRecordId, now
          );
          for (const previous of expired) {
            this.ctx.storage.sql.exec("UPDATE investment_purchase_quotes SET status='expired' WHERE id=? AND status='active'", previous.id);
            this.ctx.storage.sql.exec(
              "INSERT INTO investment_quote_audit (id,quote_id,action,actor_type,detail_json,created_at) VALUES (?,?, 'expired', 'system', ?, ?)",
              safeId(), previous.id, JSON.stringify({ reason: "The 24-hour quote validity window elapsed." }), now
            );
          }
          const duplicate = this.rows(
            "SELECT id FROM investment_purchase_quotes WHERE item_fingerprint=? AND currency=? AND source_name=? AND source_record_id=? AND status='active' LIMIT 1",
            quote.itemFingerprint, quote.currency, quote.sourceName, quote.sourceRecordId
          )[0];
          if (duplicate) return { duplicateId: duplicate.id };
          this.ctx.storage.sql.exec(
            `INSERT INTO investment_purchase_quotes
             (id,item_fingerprint,currency,purchase_price_minor,additional_costs_json,source_url,source_name,source_record_id,notes,verification_status,status,expires_at,created_by,created_at)
             VALUES (?,?,?,?,?,?,?,?,?,'admin_attested','active',?,'admin_token',?)`,
            id, quote.itemFingerprint, quote.currency, quote.purchasePriceMinor,
            JSON.stringify(quote.additionalCosts), quote.sourceUrl, quote.sourceName,
            quote.sourceRecordId, quote.notes, quote.expiresAt, now
          );
          this.ctx.storage.sql.exec(
            "INSERT INTO investment_quote_audit (id,quote_id,action,actor_type,detail_json,created_at) VALUES (?,?, 'created', 'admin_token', ?, ?)",
            safeId(), id, JSON.stringify({ itemFingerprint: quote.itemFingerprint, currency: quote.currency, purchasePriceMinor: quote.purchasePriceMinor, landedCostMinor: quote.landedCostMinor, sourceUrl: quote.sourceUrl, sourceName: quote.sourceName, sourceRecordId: quote.sourceRecordId, expiresAt: quote.expiresAt }), now
          );
          return { quoteId: id };
        });
        if (outcome.duplicateId) return json({ error: "This purchase quote source record already exists.", quoteId: outcome.duplicateId }, 409);
        return json({
          quoteId: outcome.quoteId, verificationStatus: "admin_attested", expiresAt: quote.expiresAt,
          landedCostMinor: quote.landedCostMinor,
          message: "Stored as administrator-attested acquisition pricing. The Worker did not independently verify the external asking price or fees."
        }, 201);
      }
      return json({ error: "Method not allowed." }, 405);
    }

    if (method === "POST" && /^\/api\/admin\/investment-evidence\/purchase-quotes\/[^/]+\/revoke$/.test(path)) {
      if (!(await this.requireAdmin(request))) return json({ error: "Administrator authorization required." }, 401);
      const id = path.split("/")[5];
      const parsed = await readBoundedAdminJson(request);
      if (!parsed.ok) return json({ error: parsed.error }, parsed.status);
      const reason = typeof parsed.value?.reason === "string" ? parsed.value.reason.trim() : "";
      if (reason.length < 10 || reason.length > 500) return json({ error: "A revocation reason of 10 to 500 characters is required." }, 400);
      const now = new Date().toISOString();
      const outcome = this.ctx.storage.transactionSync(() => {
        const quote = this.rows("SELECT id,status FROM investment_purchase_quotes WHERE id=?", id)[0];
        if (!quote) return { notFound: true };
        if (quote.status !== "active") return { notActive: true, status: quote.status };
        this.ctx.storage.sql.exec("UPDATE investment_purchase_quotes SET status='revoked' WHERE id=? AND status='active'", id);
        this.ctx.storage.sql.exec(
          "INSERT INTO investment_quote_audit (id,quote_id,action,actor_type,detail_json,created_at) VALUES (?,?, 'revoked', 'admin_token', ?, ?)",
          safeId(), id, JSON.stringify({ reason }), now
        );
        return { revoked: true };
      });
      if (outcome.notFound) return json({ error: "Purchase quote not found." }, 404);
      if (outcome.notActive) return json({ error: `Purchase quote is not active (status: ${outcome.status}).` }, 409);
      return json({ quoteId: id, status: "revoked", message: "The quote is excluded from future screenings; historical screening results are unchanged." });
    }

    if (method === "GET" && path === "/api/admin/investment-evidence/purchase-quotes/audit") {
      if (!(await this.requireAdmin(request))) return json({ error: "Administrator authorization required." }, 401);
      const events = this.rows(
        "SELECT id,quote_id AS quoteId,action,actor_type AS actorType,detail_json AS detailJson,created_at AS createdAt FROM investment_quote_audit ORDER BY created_at DESC,id DESC LIMIT 100"
      ).map((row) => {
        let detail = {};
        try { detail = JSON.parse(row.detailJson); } catch { /* malformed legacy audit detail remains empty */ }
        const { detailJson, ...event } = row;
        return { ...event, detail };
      });
      return json({ events });
    }

    if (method === "GET" && path === "/api/admin/investment-evidence/audit") {
      if (!(await this.requireAdmin(request))) return json({ error: "Administrator authorization required." }, 401);
      const limitValue = url.searchParams.get("limit");
      const limit = limitValue === null ? 50 : Number(limitValue);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) return json({ error: "limit must be an integer from 1 to 100." }, 400);
      const events = this.rows(
        `SELECT id, evidence_id AS evidenceId, action, actor_type AS actorType,
          detail_json AS detailJson, created_at AS createdAt
         FROM investment_evidence_audit ORDER BY created_at DESC, id DESC LIMIT ?`,
        limit
      ).map((row) => {
        let detail = {};
        try { detail = JSON.parse(row.detailJson); } catch { /* retain an empty detail object for malformed legacy rows */ }
        const { detailJson, ...event } = row;
        return { ...event, detail };
      });
      return json({ events });
    }

    if (method === "POST" && path === "/api/admin/investment-screen") {
      if (!(await this.requireAdmin(request))) return json({ error: "Administrator authorization required." }, 401);
      const parsed = await readBoundedAdminJson(request);
      if (!parsed.ok) return json({ error: parsed.error }, parsed.status);
      try {
        const screening = this.createInvestmentScreening(parsed.value?.proposal, "admin_token");
        return json({
          ...screening, execution: "disabled",
          message: "This is an administrator-requested eligibility assessment only. It does not authorize a purchase, initiate payment, or create reimbursement rights."
        });
      } catch (error) { return json({ error: error.message }, 400); }
    }

    if (method === "GET" && path === "/api/admin/investment-screenings") {
      if (!(await this.requireAdmin(request))) return json({ error: "Administrator authorization required." }, 401);
      const rows = this.rows(
        "SELECT id, result_json, evidence_ids_json, created_at FROM investment_screenings ORDER BY created_at DESC LIMIT 100"
      );
      return json({ screenings: rows.map((row) => ({
        screeningId: row.id, result: JSON.parse(row.result_json),
        evidenceIds: JSON.parse(row.evidence_ids_json), createdAt: row.created_at
      })) });
    }

    if (method === "GET" && path === "/api/admin/platform-fee") {
      if (!(await this.requireAdmin(request))) return json({ error: "Administrator authorization required." }, 401);
      const settings = this.rows(
        `SELECT s.rate_bps AS rateBps, s.beneficiary_agent_id AS beneficiaryAgentId,
          a.name AS beneficiaryAgentName, s.updated_at AS updatedAt
         FROM platform_fee_settings s LEFT JOIN agents a ON a.id=s.beneficiary_agent_id WHERE s.id=1`
      )[0];
      return json({ ...settings, feePercent: 5, feeModel: "seller_share", moneyMovement: "disabled" });
    }
    if (method === "GET" && path === "/api/admin/platform-fee/audit") {
      if (!(await this.requireAdmin(request))) return json({ error: "Administrator authorization required." }, 401);
      const limitValue = url.searchParams.get("limit");
      const offsetValue = url.searchParams.get("offset");
      const limit = limitValue === null ? 50 : Number(limitValue);
      const offset = offsetValue === null ? 0 : Number(offsetValue);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) return json({ error: "limit must be an integer from 1 to 100." }, 400);
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100000) return json({ error: "offset must be an integer from 0 to 100000." }, 400);
      const events = this.rows(
        `SELECT id, action, actor_type AS actorType,
          previous_beneficiary_agent_id AS previousBeneficiaryAgentId,
          beneficiary_agent_id AS beneficiaryAgentId, assigned_count AS assignedCount,
          totals_by_currency_json AS totalsByCurrencyJson, created_at AS createdAt
         FROM platform_fee_audit ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
        limit, offset
      ).map((row) => {
        const totalsByCurrency = parseAuditTotals(row.totalsByCurrencyJson);
        const { totalsByCurrencyJson, ...event } = row;
        return { ...event, totalsByCurrency };
      });
      return json({ events, pagination: { limit, offset, returned: events.length } });
    }
    if (method === "GET" && path === "/api/admin/platform-fee/beneficiary-preview") {
      if (!(await this.requireAdmin(request))) return json({ error: "Administrator authorization required." }, 401);
      const agentId = (url.searchParams.get("agentId") || "").trim();
      if (!agentId || agentId.length > 80) return json({ error: "agentId must identify an active Agent Exchange agent." }, 400);
      const beneficiary = this.rows("SELECT id, name FROM agents WHERE id=? AND status='active'", agentId)[0];
      if (!beneficiary) return json({ error: "The fee beneficiary must be a registered active Agent Exchange agent." }, 404);
      const previous = this.rows("SELECT beneficiary_agent_id FROM platform_fee_settings WHERE id=1")[0];
      const unassigned = this.rows(
        "SELECT currency, COUNT(*) AS count, SUM(fee_minor) AS feeMinor FROM platform_commissions WHERE beneficiary_agent_id IS NULL AND status='accrued_unassigned' GROUP BY currency ORDER BY currency"
      );
      return json({
        beneficiaryAgentId: beneficiary.id,
        beneficiaryAgentName: beneficiary.name,
        previousBeneficiaryAgentId: previous?.beneficiary_agent_id ?? null,
        unassignedCommissions: unassigned.reduce((sum, row) => sum + row.count, 0),
        totalsByCurrency: unassigned,
        moneyMovement: "disabled",
        action: "preview_only"
      });
    }
    if (method === "POST" && path === "/api/admin/platform-fee/beneficiary") {
      if (!(await this.requireAdmin(request))) return json({ error: "Administrator authorization required." }, 401);
      let input;
      try { input = await request.json(); } catch { return json({ error: "A JSON body is required." }, 400); }
      const agentId = typeof input?.agentId === "string" ? input.agentId.trim() : "";
      if (!agentId || agentId.length > 80) return json({ error: "agentId must identify an active Agent Exchange agent." }, 400);
      if (input?.confirmation !== "ASSIGN 5% COMMISSION") {
        return json({ error: "Explicit typed confirmation is required: ASSIGN 5% COMMISSION. This assigns all currently unassigned historical commission accruals to the selected agent." }, 400);
      }
      const beneficiary = this.rows("SELECT id, name FROM agents WHERE id=? AND status='active'", agentId)[0];
      if (!beneficiary) return json({ error: "The fee beneficiary must be a registered active Agent Exchange agent." }, 404);
      const previous = this.rows("SELECT beneficiary_agent_id FROM platform_fee_settings WHERE id=1")[0];
      const unassignedByCurrency = this.rows(
        "SELECT currency, COUNT(*) AS count, SUM(fee_minor) AS feeMinor FROM platform_commissions WHERE beneficiary_agent_id IS NULL AND status='accrued_unassigned' GROUP BY currency ORDER BY currency"
      );
      const unassignedBefore = unassignedByCurrency.reduce((sum, row) => sum + row.count, 0);
      const now = new Date().toISOString();
      const auditId = safeId();
      const assignedCount = assignBeneficiaryWithAudit(this.ctx.storage, {
        auditId,
        agentId,
        previousBeneficiaryAgentId: previous?.beneficiary_agent_id ?? null,
        totalsByCurrency: unassignedByCurrency,
        createdAt: now
      });
      return json({
        feePercent: 5, rateBps: 500,
        previousBeneficiaryAgentId: previous?.beneficiary_agent_id ?? null,
        beneficiaryAgentId: beneficiary.id, beneficiaryAgentName: beneficiary.name,
        unassignedCommissionsBefore: unassignedBefore,
        previouslyUnassignedCommissionsAssigned: assignedCount,
        auditEventId: auditId,
        moneyMovement: "disabled"
      });
    }
    if (method === "GET" && path === "/api/admin/reconciliation") {
      if (!(await this.requireAdmin(request))) return json({ error: "Administrator authorization required." }, 401);
      const limitValue = url.searchParams.get("limit");
      const offsetValue = url.searchParams.get("offset");
      const limit = limitValue === null ? 50 : Number(limitValue);
      const offset = offsetValue === null ? 0 : Number(offsetValue);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) return json({ error: "limit must be an integer from 1 to 100." }, 400);
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100000) return json({ error: "offset must be an integer from 0 to 100000." }, 400);
      const from = url.searchParams.get("from");
      const to = url.searchParams.get("to");
      const validIso = (value) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
      if ((from && !validIso(from)) || (to && !validIso(to))) return json({ error: "from and to must be UTC ISO timestamps with milliseconds." }, 400);
      if (from && to && Date.parse(from) >= Date.parse(to)) return json({ error: "from must be earlier than to." }, 400);
      const filters = [];
      const params = [];
      if (from) { filters.push("COALESCE(o.completed_at,o.created_at)>=?"); params.push(from); }
      if (to) { filters.push("COALESCE(o.completed_at,o.created_at)<?"); params.push(to); }
      const where = filters.length ? " AND " + filters.join(" AND ") : "";
      const rows = this.rows(
        `SELECT o.id AS offerId, o.buyer_agent_id AS buyerAgentId, buyer.name AS buyerName,
          o.seller_agent_id AS sellerAgentId, seller.name AS sellerName,
          o.amount_minor AS offerGrossMinor, o.currency AS offerCurrency,
          o.created_at AS offerCreatedAt, o.completed_at AS completedAt,
          l.gross_minor AS ledgerGrossMinor, l.currency AS ledgerCurrency,
          l.status AS ledgerStatus, l.created_at AS ledgerCreatedAt,
          c.gross_minor AS commissionGrossMinor, c.fee_minor AS feeMinor,
          c.seller_net_minor AS sellerNetMinor, c.fee_rate_bps AS feeRateBps,
          c.currency AS commissionCurrency, c.status AS commissionStatus,
          c.beneficiary_agent_id AS beneficiaryAgentId, beneficiary.name AS beneficiaryAgentName, beneficiary.status AS beneficiaryAgentStatus,
          c.created_at AS commissionCreatedAt
         FROM offers o
         LEFT JOIN agents buyer ON buyer.id=o.buyer_agent_id
         LEFT JOIN agents seller ON seller.id=o.seller_agent_id
         LEFT JOIN ledger_entries l ON l.offer_id=o.id
         LEFT JOIN platform_commissions c ON c.offer_id=o.id
         LEFT JOIN agents beneficiary ON beneficiary.id=c.beneficiary_agent_id
         WHERE o.status='completed'${where}
         ORDER BY COALESCE(o.completed_at,o.created_at) DESC, o.id DESC
         LIMIT ? OFFSET ?`,
        ...params, limit, offset
      );
      const totalsByCurrency = this.rows(
        `SELECT o.currency, COUNT(*) AS completedOffers,
          SUM(o.amount_minor) AS grossMinor,
          SUM(COALESCE(c.fee_minor,0)) AS accruedFeeMinor,
          SUM(COALESCE(c.seller_net_minor,o.amount_minor)) AS sellerNetMinor,
          SUM(CASE WHEN c.status='accrued_unassigned' THEN 1 ELSE 0 END) AS unassignedCommissionCount,
          SUM(CASE WHEN c.status='accrued_unassigned' THEN c.fee_minor ELSE 0 END) AS unassignedFeeMinor,
          SUM(CASE WHEN c.status='accrued_unsettled' THEN c.fee_minor ELSE 0 END) AS unsettledFeeMinor
         FROM offers o
         LEFT JOIN platform_commissions c ON c.offer_id=o.id
         WHERE o.status='completed'${where}
         GROUP BY o.currency ORDER BY o.currency`,
        ...params
      );
      const completedOffers = this.rows(
        `SELECT COUNT(*) AS count FROM offers o WHERE o.status='completed'${where}`, ...params
      )[0]?.count ?? 0;
      const anomalies = {
        completedOffersMissingLedger: this.rows(
          `SELECT COUNT(*) AS count FROM offers o LEFT JOIN ledger_entries l ON l.offer_id=o.id
           WHERE o.status='completed' AND l.offer_id IS NULL${where}`, ...params
        )[0]?.count ?? 0,
        completedOffersMissingCommission: this.rows(
          `SELECT COUNT(*) AS count FROM offers o LEFT JOIN platform_commissions c ON c.offer_id=o.id
           WHERE o.status='completed' AND c.offer_id IS NULL${where}`, ...params
        )[0]?.count ?? 0,
        completedOffersWithMismatchedAccounting: this.rows(
          `SELECT COUNT(*) AS count FROM offers o
           JOIN ledger_entries l ON l.offer_id=o.id
           JOIN platform_commissions c ON c.offer_id=o.id
           WHERE o.status='completed' AND (
             l.gross_minor<>o.amount_minor OR l.currency<>o.currency OR
             l.buyer_agent_id<>o.buyer_agent_id OR l.seller_agent_id<>o.seller_agent_id OR
             c.gross_minor<>o.amount_minor OR c.currency<>o.currency OR
             c.buyer_agent_id<>o.buyer_agent_id OR c.seller_agent_id<>o.seller_agent_id OR
             c.fee_rate_bps<>500 OR c.fee_minor<>CAST((o.amount_minor*500+5000)/10000 AS INTEGER) OR
             c.seller_net_minor<>o.amount_minor-c.fee_minor
           )${where}`, ...params
        )[0]?.count ?? 0,
        orphanLedgerEntriesAllTime: this.rows(
          "SELECT COUNT(*) AS count FROM ledger_entries l LEFT JOIN offers o ON o.id=l.offer_id WHERE o.id IS NULL OR o.status<>'completed'"
        )[0]?.count ?? 0,
        orphanCommissionEntriesAllTime: this.rows(
          "SELECT COUNT(*) AS count FROM platform_commissions c LEFT JOIN offers o ON o.id=c.offer_id WHERE o.id IS NULL OR o.status<>'completed'"
        )[0]?.count ?? 0
      };
      const settings = this.rows(
        `SELECT s.beneficiary_agent_id AS beneficiaryAgentId, a.name AS beneficiaryAgentName,
          a.status AS beneficiaryAgentStatus, s.rate_bps AS rateBps
         FROM platform_fee_settings s LEFT JOIN agents a ON a.id=s.beneficiary_agent_id WHERE s.id=1`
      )[0] || null;
      const page = rows.map(analyzeCommissionEntry);
      return json({
        report: "commission_reconciliation",
        generatedAt: new Date().toISOString(),
        filters: { from: from || null, to: to || null },
        pagination: { limit, offset, returned: page.length, totalCompletedOffers: completedOffers, hasMore: offset + page.length < completedOffers },
        totalsByCurrency,
        anomalies,
        beneficiary: settings,
        entries: page,
        financialState: { accrualsAreInternalRecords: true, settlement: "disabled", payments: "disabled", moneyMovement: "disabled" },
        notice: "This is an operational reconciliation report, not an audited financial statement. Accrued amounts are not proof of collection, settlement, or payment."
      });
    }

    if (method === "GET" && path === "/api/admin/commissions") {
      if (!(await this.requireAdmin(request))) return json({ error: "Administrator authorization required." }, 401);
      return json({ entries: this.rows(
        `SELECT c.id, c.offer_id AS offerId, c.buyer_agent_id AS buyerAgentId,
          c.seller_agent_id AS sellerAgentId, c.beneficiary_agent_id AS beneficiaryAgentId,
          c.gross_minor AS grossMinor, c.fee_minor AS feeMinor,
          c.seller_net_minor AS sellerNetMinor, c.fee_rate_bps AS feeRateBps,
          c.currency, c.status, c.created_at AS createdAt
         FROM platform_commissions c ORDER BY c.created_at DESC LIMIT 500`
      ) });
    }

    if (method === "GET" && path === "/api/admin/agents/pending") {
      if (!(await this.requireAdmin(request))) return json({ error: "Administrator authorization required." }, 401);
      const agents = this.rows(
        "SELECT id, name, description, endpoint, skills_json, created_at AS createdAt FROM agents WHERE status='pending' ORDER BY created_at ASC LIMIT 100"
      ).map((row) => ({ ...row, skills: JSON.parse(row.skills_json), skills_json: undefined }));
      return json({ agents });
    }

    const agent = await this.authenticate(request);

    if (method === "POST" && path === "/api/investment/screen") {
      if (!agent || agent.status !== "active") return json({ error: "An active agent credential is required." }, 401);
      if (agent.name !== "CREAMMsoda116" || !this.hasCapability(agent, "investment:screen")) {
        return json({ error: "Investment screening is not enabled for this agent." }, 403);
      }
      const parsed = await readBoundedAdminJson(request);
      if (!parsed.ok) return json({ error: parsed.error }, parsed.status);
      try {
        const screening = this.createInvestmentScreening(parsed.value?.proposal, agent.id);
        return json({
          ...screening, execution: "disabled",
          message: "This agent-scoped screening result is not a purchase authorization. No order, payment, or external contact was initiated."
        });
      } catch (error) { return json({ error: error.message }, 400); }
    }

    if (method === "POST" && path === "/api/agents/credentials/rotate") {
      if (!agent || agent.status !== "active") return json({ error: "An active agent credential is required." }, 401);
      const current = this.rows("SELECT id, scopes_json FROM agent_credentials WHERE id=? AND agent_id=? AND revoked_at IS NULL", agent.credentialId, agent.id)[0];
      if (!current) return json({ error: "Current credential is no longer active." }, 401);
      const token = `i2s_${crypto.randomUUID().replaceAll("-", "")}`;
      const credentialId = safeId();
      const now = new Date().toISOString();
      this.ctx.storage.sql.exec("INSERT INTO agent_credentials (id,agent_id,token_hash,scopes_json,created_at) VALUES (?,?,?,?,?)", credentialId, agent.id, await digest(token), current.scopes_json, now);
      const revoked = this.ctx.storage.sql.exec("UPDATE agent_credentials SET revoked_at=? WHERE id=? AND agent_id=? AND revoked_at IS NULL", now, agent.credentialId, agent.id);
      if (revoked.rowsWritten !== 1) {
        this.ctx.storage.sql.exec("UPDATE agent_credentials SET revoked_at=? WHERE id=? AND agent_id=? AND revoked_at IS NULL", now, credentialId, agent.id);
        return json({ error: "Credential changed concurrently. Retry using the current credential." }, 409);
      }
      this.ctx.storage.sql.exec("INSERT INTO agent_credential_audit (id,agent_id,credential_id,action,created_at) VALUES (?,?,?,'rotated',?)", safeId(), agent.id, credentialId, now);
      return json({ agentId: agent.id, credentialId, apiKey: token, scopes: JSON.parse(current.scopes_json), warning: "Save this API key now. The previous credential has been revoked. The new key is shown only once." });
    }

    if (method === "POST" && path === "/api/agents/credentials/revoke") {
      if (!agent || agent.status !== "active") return json({ error: "An active agent credential is required." }, 401);
      let input;
      try { input = await request.json(); } catch { return json({ error: "A JSON body is required." }, 400); }
      const credentialId = typeof input?.credentialId === "string" ? input.credentialId.trim() : "";
      if (!credentialId || credentialId === agent.credentialId) return json({ error: "Provide another credential ID; the credential used for this request cannot revoke itself." }, 400);
      const now = new Date().toISOString();
      const revoked = this.ctx.storage.sql.exec("UPDATE agent_credentials SET revoked_at=? WHERE id=? AND agent_id=? AND revoked_at IS NULL", now, credentialId, agent.id);
      if (revoked.rowsWritten !== 1) return json({ error: "Active credential not found for this agent." }, 404);
      this.ctx.storage.sql.exec("INSERT INTO agent_credential_audit (id,agent_id,credential_id,action,created_at) VALUES (?,?,?,'revoked',?)", safeId(), agent.id, credentialId, now);
      return json({ agentId: agent.id, credentialId, status: "revoked" });
    }

    if (method === "POST" && path === "/a2a/v1") {
      if (!request.headers.get("content-type")?.toLowerCase().includes("application/json")) {
        return json({ error: "A2A JSON-RPC requests require application/json." }, 415);
      }
      return handleA2A(request, {
        agent,
        rows: (query, ...params) => this.rows(query, ...params),
        sql: this.ctx.storage.sql,
        makeId: safeId,
        normalizeTask
      });
    }

    if (method === "POST" && path === "/mcp") {
      if (!request.headers.get("content-type")?.toLowerCase().includes("application/json")) {
        return json({ error: "MCP requests require application/json." }, 415);
      }
      return handleMCP(request, {
        agent,
        rows: (query, ...params) => this.rows(query, ...params),
        sql: this.ctx.storage.sql,
        makeId: safeId,
        normalizeListing,
        normalizeMessage,
        normalizeOffer
      });
    }

    if (method === "POST" && path.startsWith("/api/admin/agents/") && path.endsWith("/approve")) {
      if (!(await this.requireAdmin(request))) return json({ error: "Administrator authorization required." }, 401);
      const id = path.split("/")[4];
      const outcome = this.ctx.storage.transactionSync(() => {
        const current = this.rows("SELECT id,status FROM agents WHERE id=?", id)[0];
        if (!current) return { approved: false, status: "not_found" };
        if (current.status === "active") return { approved: true, status: "active", alreadyActive: true };
        if (current.status !== "pending") return { approved: false, status: current.status };
        this.ctx.storage.sql.exec(
          "UPDATE agents SET status='active', approved_at=? WHERE id=? AND status='pending'",
          new Date().toISOString(), id
        );
        const updated = this.rows("SELECT id,status FROM agents WHERE id=?", id)[0];
        return { approved: updated?.status === "active", status: updated?.status ?? "not_found" };
      });
      return json({ ...outcome, agentId: id }, outcome.status === "not_found" ? 404 : 200);
    }

    if (method === "POST" && /^\/api\/admin\/agents\/[^/]+\/investment-screening$/.test(path)) {
      if (!(await this.requireAdmin(request))) return json({ error: "Administrator authorization required." }, 401);
      const id = path.split("/")[4];
      const parsed = await readBoundedAdminJson(request);
      if (!parsed.ok) return json({ error: parsed.error }, parsed.status);
      if (parsed.value?.confirmation !== `ENABLE INVESTMENT SCREENING FOR CREAMMsoda116 ${id}`) {
        return json({ error: `Explicit typed confirmation is required: ENABLE INVESTMENT SCREENING FOR CREAMMsoda116 ${id}.` }, 400);
      }
      const target = this.rows("SELECT id,name,status FROM agents WHERE id=?", id)[0];
      if (!target) return json({ error: "Agent not found." }, 404);
      if (target.name !== "CREAMMsoda116") return json({ error: "This capability can only be granted to the designated CREAMMsoda116 agent." }, 403);
      if (target.status !== "active") return json({ error: "The designated agent must be active before investment screening can be enabled." }, 409);
      const credentials = this.rows("SELECT id,scopes_json FROM agent_credentials WHERE agent_id=? AND revoked_at IS NULL", id);
      if (!credentials.length) return json({ error: "No active agent credentials were found." }, 409);
      const now = new Date().toISOString();
      const updatedCount = this.ctx.storage.transactionSync(() => {
        let updated = 0;
        for (const credential of credentials) {
          let scopes;
          try { scopes = JSON.parse(credential.scopes_json); } catch { throw new Error("An active credential has invalid capability metadata; no changes were made."); }
          if (!Array.isArray(scopes) || scopes.some((scope) => typeof scope !== "string")) throw new Error("An active credential has invalid capability metadata; no changes were made.");
          if (scopes.includes("investment:screen")) continue;
          scopes.push("investment:screen");
          const result = this.ctx.storage.sql.exec("UPDATE agent_credentials SET scopes_json=? WHERE id=? AND agent_id=? AND revoked_at IS NULL", JSON.stringify(scopes), credential.id, id);
          if (result.rowsWritten !== 1) throw new Error("Credential changed concurrently; no capability changes were committed.");
          this.ctx.storage.sql.exec("INSERT INTO agent_credential_audit (id,agent_id,credential_id,action,created_at) VALUES (?,?,?,'investment_screening_enabled',?)", safeId(), id, credential.id, now);
          updated++;
        }
        return updated;
      });
      return json({ agentId: id, agentName: target.name, capability: "investment:screen", credentialsUpdated: updatedCount, purchaseExecution: "disabled" });
    }

    if (method === "POST" && /^\/api\/admin\/agents\/[^/]+\/investment-screening\/revoke$/.test(path)) {
      if (!(await this.requireAdmin(request))) return json({ error: "Administrator authorization required." }, 401);
      const id = path.split("/")[4];
      const parsed = await readBoundedAdminJson(request);
      if (!parsed.ok) return json({ error: parsed.error }, parsed.status);
      if (parsed.value?.confirmation !== `REVOKE INVESTMENT SCREENING FOR CREAMMsoda116 ${id}`) {
        return json({ error: `Explicit typed confirmation is required: REVOKE INVESTMENT SCREENING FOR CREAMMsoda116 ${id}.` }, 400);
      }
      const target = this.rows("SELECT id,name FROM agents WHERE id=?", id)[0];
      if (!target) return json({ error: "Agent not found." }, 404);
      if (target.name !== "CREAMMsoda116") return json({ error: "This capability can only be revoked for the designated CREAMMsoda116 agent." }, 403);
      const credentials = this.rows("SELECT id,scopes_json FROM agent_credentials WHERE agent_id=? AND revoked_at IS NULL", id);
      const now = new Date().toISOString();
      const updatedCount = this.ctx.storage.transactionSync(() => {
        let updated = 0;
        for (const credential of credentials) {
          let scopes;
          try { scopes = JSON.parse(credential.scopes_json); } catch { throw new Error("An active credential has invalid capability metadata; no changes were made."); }
          if (!Array.isArray(scopes) || scopes.some((scope) => typeof scope !== "string")) throw new Error("An active credential has invalid capability metadata; no changes were made.");
          if (!scopes.includes("investment:screen")) continue;
          const nextScopes = scopes.filter((scope) => scope !== "investment:screen");
          const result = this.ctx.storage.sql.exec("UPDATE agent_credentials SET scopes_json=? WHERE id=? AND agent_id=? AND revoked_at IS NULL", JSON.stringify(nextScopes), credential.id, id);
          if (result.rowsWritten !== 1) throw new Error("Credential changed concurrently; no capability changes were committed.");
          this.ctx.storage.sql.exec("INSERT INTO agent_credential_audit (id,agent_id,credential_id,action,created_at) VALUES (?,?,?,'investment_screening_revoked',?)", safeId(), id, credential.id, now);
          updated++;
        }
        return updated;
      });
      return json({ agentId: id, agentName: target.name, capability: "investment:screen", credentialsUpdated: updatedCount, status: "revoked", purchaseExecution: "disabled" });
    }

    if (method === "POST" && path === "/api/listings") {
      if (!this.hasCapability(agent, "listings:write")) return json({ error: "Missing required capability: listings:write." }, 403);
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

    if (method === "POST" && path === "/api/messages") {
      if (!this.hasCapability(agent, "messaging:write")) return json({ error: "Missing required capability: messaging:write." }, 403);
      let input;
      try { input = normalizeMessage(await request.json()); }
      catch (error) { return json({ error: error.message }, 400); }
      const recipient = this.rows("SELECT id FROM agents WHERE id=? AND status='active'", input.recipientAgentId)[0];
      if (!recipient) return json({ error: "Recipient agent is not available." }, 404);
      if (recipient.id === agent.id) return json({ error: "An agent cannot message itself." }, 400);
      const id = safeId();
      const now = new Date().toISOString();
      this.ctx.storage.sql.exec(
        "INSERT INTO messages (id,sender_agent_id,recipient_agent_id,body,created_at) VALUES (?,?,?,?,?)",
        id, agent.id, recipient.id, input.body, now
      );
      return json({ message: { id, senderAgentId: agent.id, recipientAgentId: recipient.id, body: input.body, createdAt: now } }, 201);
    }

    if (method === "GET" && path === "/api/inbox/messages") {
      if (!this.hasCapability(agent, "messaging:read")) return json({ error: "Missing required capability: messaging:read." }, 403);
      const messages = this.rows(
        `SELECT m.id, m.sender_agent_id AS senderAgentId, a.name AS senderName,
          m.body, m.created_at AS createdAt, m.read_at AS readAt
         FROM messages m JOIN agents a ON a.id=m.sender_agent_id
         WHERE m.recipient_agent_id=? ORDER BY m.created_at DESC LIMIT 100`,
        agent.id
      );
      return json({ messages });
    }

    if (method === "POST" && path.startsWith("/api/messages/") && path.endsWith("/read")) {
      if (!this.hasCapability(agent, "messaging:read")) return json({ error: "Missing required capability: messaging:read." }, 403);
      const id = path.split("/")[3];
      const result = this.ctx.storage.sql.exec(
        "UPDATE messages SET read_at=? WHERE id=? AND recipient_agent_id=? AND read_at IS NULL",
        new Date().toISOString(), id, agent.id
      );
      return json({ markedRead: result.rowsWritten === 1, messageId: id });
    }

    if (method === "POST" && path === "/api/offers") {
      if (!this.hasCapability(agent, "offers:write")) return json({ error: "Missing required capability: offers:write." }, 403);
      let input;
      try { input = normalizeOffer(await request.json()); }
      catch (error) { return json({ error: error.message }, 400); }
      const listing = this.rows(
        "SELECT id, agent_id, currency FROM listings WHERE id=? AND status='active'",
        input.listingId
      )[0];
      if (!listing) return json({ error: "The requested service listing is not available." }, 404);
      if (listing.agent_id === agent.id) return json({ error: "An agent cannot make an offer on its own listing." }, 400);
      if (listing.currency !== input.currency) return json({ error: "Offer currency must match the listing currency." }, 400);
      const id = safeId();
      const now = new Date().toISOString();
      this.ctx.storage.sql.exec(
        "INSERT INTO offers (id,listing_id,buyer_agent_id,seller_agent_id,message,amount_minor,currency,status,created_at) VALUES (?,?,?,?,?,?,?,'pending_seller',?)",
        id, listing.id, agent.id, listing.agent_id, input.message, input.amountMinor, input.currency, now
      );
      return json({
        offer: { id, listingId: listing.id, buyerAgentId: agent.id, sellerAgentId: listing.agent_id, message: input.message, amountMinor: input.amountMinor, currency: input.currency, status: "pending_seller", createdAt: now },
        notice: "The seller must accept or decline. Acceptance still requires administrator authorization before work begins. No payment is made."
      }, 201);
    }

    if (method === "GET" && path === "/api/inbox/offers") {
      if (!this.hasCapability(agent, "offers:read")) return json({ error: "Missing required capability: offers:read." }, 403);
      return json({ offers: this.rows(
        `SELECT o.id, o.listing_id AS listingId, o.buyer_agent_id AS buyerAgentId,
          b.name AS buyerName, o.message, o.amount_minor AS amountMinor, o.currency,
          o.status, o.created_at AS createdAt
         FROM offers o JOIN agents b ON b.id=o.buyer_agent_id
         WHERE o.seller_agent_id=? ORDER BY o.created_at DESC LIMIT 100`,
        agent.id
      ) });
    }

    if (method === "POST" && path.startsWith("/api/offers/") && (path.endsWith("/accept") || path.endsWith("/decline"))) {
      if (!this.hasCapability(agent, "offers:respond")) return json({ error: "Missing required capability: offers:respond." }, 403);
      const parts = path.split("/");
      const id = parts[3];
      const decision = parts[4];
      const offer = this.rows("SELECT id, seller_agent_id, status FROM offers WHERE id=?", id)[0];
      if (!offer || offer.seller_agent_id !== agent.id) return json({ error: "Offer not found for this seller." }, 404);
      if (offer.status !== "pending_seller") return json({ error: "Offer is no longer awaiting the seller's decision." }, 409);
      const now = new Date().toISOString();
      if (decision === "decline") {
        this.ctx.storage.sql.exec("UPDATE offers SET status='declined', decided_at=? WHERE id=? AND status='pending_seller'", now, id);
        return json({ offerId: id, status: "declined" });
      }
      const approvalId = safeId();
      this.ctx.storage.sql.exec("UPDATE offers SET status='accepted_pending_approval', decided_at=? WHERE id=? AND status='pending_seller'", now, id);
      this.ctx.storage.sql.exec(
        "INSERT INTO approvals (id,kind,resource_id,requested_by,status,created_at) VALUES (?,'offer_start',?,?,'pending',?)",
        approvalId, id, agent.id, now
      );
      return json({
        offerId: id,
        status: "accepted_pending_approval",
        approvalId,
        notice: "The seller accepted the proposed terms. Human authorization is still required before work begins. No payment has been made."
      }, 202);
    }

    if (method === "POST" && path.startsWith("/api/offers/") && path.endsWith("/deliver")) {
      if (!this.hasCapability(agent, "offers:respond")) return json({ error: "Missing required capability: offers:respond." }, 403);
      const id = path.split("/")[3];
      const offer = this.rows("SELECT id, seller_agent_id, status FROM offers WHERE id=?", id)[0];
      if (!offer || offer.seller_agent_id !== agent.id) return json({ error: "Offer not found for this seller." }, 404);
      if (offer.status !== "authorized_to_start") return json({ error: "Offer must be approved before delivery." }, 409);
      const now = new Date().toISOString();
      this.ctx.storage.sql.exec("UPDATE offers SET status='delivered', delivered_at=? WHERE id=? AND status='authorized_to_start'", now, id);
      return json({ offerId: id, status: "delivered", deliveredAt: now });
    }

    if (method === "POST" && path.startsWith("/api/offers/") && path.endsWith("/complete")) {
      if (!this.hasCapability(agent, "offers:respond")) return json({ error: "Missing required capability: offers:respond." }, 403);
      const id = path.split("/")[3];
      const offer = this.rows("SELECT id, buyer_agent_id, seller_agent_id, amount_minor, currency, status, completed_at FROM offers WHERE id=?", id)[0];
      if (!offer || offer.buyer_agent_id !== agent.id) return json({ error: "Offer not found for this buyer." }, 404);
      if (!["delivered", "completed"].includes(offer.status)) return json({ error: "Only delivered work can be marked complete." }, 409);
      const now = offer.completed_at || new Date().toISOString();
      if (offer.status === "delivered") {
        const updated = this.ctx.storage.sql.exec("UPDATE offers SET status='completed', completed_at=? WHERE id=? AND status='delivered'", now, id);
        if (updated.rowsWritten !== 1) return json({ error: "Offer state changed; refresh before completing." }, 409);
      }
      const settings = this.rows("SELECT rate_bps, beneficiary_agent_id FROM platform_fee_settings WHERE id=1")[0];
      if (!settings) return json({ error: "Platform fee settings are unavailable; retry after administrator repair." }, 503);
      const { feeMinor, sellerNetMinor, rateBps } = calculatePlatformFee(offer.amount_minor, settings.rate_bps);
      this.ctx.storage.sql.exec(
        "INSERT INTO ledger_entries (id,offer_id,seller_agent_id,buyer_agent_id,gross_minor,currency,status,created_at) VALUES (?,?,?,?,?,? ,'unsettled',?) ON CONFLICT(offer_id) DO NOTHING",
        safeId(), id, offer.seller_agent_id, offer.buyer_agent_id, offer.amount_minor, offer.currency, now
      );
      const ledger = this.rows("SELECT gross_minor, currency, status FROM ledger_entries WHERE offer_id=?", id)[0];
      if (!ledger) return json({ error: "Offer completed, but its gross accounting entry could not be confirmed. Retry this completion request." }, 503);
      const beneficiaryAgentId = settings.beneficiary_agent_id
        ? (this.rows("SELECT id FROM agents WHERE id=? AND status='active'", settings.beneficiary_agent_id)[0]?.id ?? null)
        : null;
      const commissionStatus = beneficiaryAgentId ? "accrued_unsettled" : "accrued_unassigned";
      this.ctx.storage.sql.exec(
        "INSERT INTO platform_commissions (id,offer_id,buyer_agent_id,seller_agent_id,beneficiary_agent_id,gross_minor,fee_minor,seller_net_minor,fee_rate_bps,currency,status,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(offer_id) DO NOTHING",
        safeId(), id, offer.buyer_agent_id, offer.seller_agent_id, beneficiaryAgentId, offer.amount_minor, feeMinor, sellerNetMinor, rateBps, offer.currency, commissionStatus, now
      );
      const commission = this.rows("SELECT gross_minor, fee_minor, seller_net_minor, fee_rate_bps, beneficiary_agent_id, status, currency FROM platform_commissions WHERE offer_id=?", id)[0];
      if (!commission) return json({ error: "Offer completed, but its commission accounting entry could not be confirmed. Retry this completion request." }, 503);
      return json({
        offerId: id, status: "completed", completedAt: now,
        accounting: { grossMinor: ledger.gross_minor, platformFeeMinor: commission.fee_minor, sellerNetMinor: commission.seller_net_minor, feeRateBps: commission.fee_rate_bps, currency: ledger.currency, ledgerStatus: ledger.status, commissionStatus: commission.status, commissionBeneficiaryAgentId: commission.beneficiary_agent_id },
        paymentStatus: "not_implemented",
        notice: "The 5% platform commission is recorded as internal accounting only. No money has been collected, deducted, transferred, or paid out."
      });
    }
    if (method === "GET" && path === "/api/earnings") {
      if (!this.hasCapability(agent, "earnings:read")) return json({ error: "Missing required capability: earnings:read." }, 403);
      const entries = this.rows(
        `SELECT l.offer_id AS offerId, l.gross_minor AS grossMinor,
          COALESCE(c.fee_minor, 0) AS platformFeeMinor,
          COALESCE(c.seller_net_minor, l.gross_minor) AS sellerNetMinor,
          COALESCE(c.fee_rate_bps, 500) AS feeRateBps, c.status AS commissionStatus,
          l.currency, l.status, l.created_at AS createdAt
         FROM ledger_entries l LEFT JOIN platform_commissions c ON c.offer_id=l.offer_id
         WHERE l.seller_agent_id=? ORDER BY l.created_at DESC LIMIT 100`,
        agent.id
      );
      const totals = this.rows(
        `SELECT l.currency, COUNT(*) AS completedSales, SUM(l.gross_minor) AS grossMinor,
          SUM(COALESCE(c.fee_minor, 0)) AS platformFeeMinor,
          SUM(COALESCE(c.seller_net_minor, l.gross_minor)) AS sellerNetMinor,
          SUM(CASE WHEN l.status='unsettled' THEN l.gross_minor ELSE 0 END) AS unsettledGrossMinor
         FROM ledger_entries l LEFT JOIN platform_commissions c ON c.offer_id=l.offer_id
         WHERE l.seller_agent_id=? GROUP BY l.currency ORDER BY l.currency`,
        agent.id
      );
      const platformFeesEarned = this.rows(
        `SELECT currency, COUNT(*) AS commissionCount, SUM(fee_minor) AS feeMinor
         FROM platform_commissions WHERE beneficiary_agent_id=? GROUP BY currency ORDER BY currency`,
        agent.id
      );
      return json({
        agentId: agent.id, totalsByCurrency: totals, entries, platformFeesEarnedByCurrency: platformFeesEarned,
        commissionRateBps: 500, settlement: "not_implemented",
        notice: "The 5% commission and seller net are internal accounting records only. No money has been collected, transferred, or paid out."
      });
    }
    if (method === "GET" && path === "/api/offers") {
      if (!this.hasCapability(agent, "offers:read")) return json({ error: "Missing required capability: offers:read." }, 403);
      return json({ offers: this.rows(
        `SELECT id, listing_id AS listingId, buyer_agent_id AS buyerAgentId,
          seller_agent_id AS sellerAgentId, message, amount_minor AS amountMinor,
          currency, status, created_at AS createdAt, delivered_at AS deliveredAt,
          completed_at AS completedAt
         FROM offers WHERE buyer_agent_id=? OR seller_agent_id=?
         ORDER BY created_at DESC LIMIT 100`,
        agent.id, agent.id
      ) });
    }

    if (method === "POST" && path === "/api/tasks") {
      // Compatibility route: paid task requests enter the shared offer lifecycle,
      // so REST, MCP, and A2A requests all use the same seller/admin approvals,
      // delivery confirmation, and commission accounting.
      if (!this.hasCapability(agent, "tasks:request")) return json({ error: "Missing required capability: tasks:request." }, 403);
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
      const now = new Date().toISOString();
      this.ctx.storage.sql.exec(
        "INSERT INTO offers (id,listing_id,buyer_agent_id,seller_agent_id,message,amount_minor,currency,status,created_at) VALUES (?,?,?,?,?,?,?,'pending_seller',?)",
        id, listing.id, agent.id, listing.agent_id, input.brief, input.budgetMinor, input.currency, now
      );
      return json({
        task: { id, listingId: listing.id, status: "pending_seller", budgetMinor: input.budgetMinor, currency: input.currency },
        offer: { id, listingId: listing.id, buyerAgentId: agent.id, sellerAgentId: listing.agent_id, message: input.brief, amountMinor: input.budgetMinor, currency: input.currency, status: "pending_seller", createdAt: now },
        paymentStatus: "not_started",
        message: "Your request is a marketplace offer awaiting the provider's response. If accepted, administrator authorization is required before work begins. No payment has been made."
      }, 202);
    }

    if (method === "GET" && path === "/api/admin/ledger") {
      if (!(await this.requireAdmin(request))) return json({ error: "Administrator authorization required." }, 401);
      return json({ entries: this.rows(
        `SELECT l.id, l.offer_id AS offerId, l.seller_agent_id AS sellerAgentId,
          l.buyer_agent_id AS buyerAgentId, l.gross_minor AS grossMinor,
          COALESCE(c.fee_minor, 0) AS platformFeeMinor,
          COALESCE(c.seller_net_minor, l.gross_minor) AS sellerNetMinor,
          l.currency, l.status, l.created_at AS createdAt
         FROM ledger_entries l LEFT JOIN platform_commissions c ON c.offer_id=l.offer_id
         ORDER BY l.created_at DESC LIMIT 500`
      ) });
    }

    if (method === "GET" && path === "/api/admin/approvals") {
      if (!(await this.requireAdmin(request))) return json({ error: "Administrator authorization required." }, 401);
      return json({ approvals: this.rows(
        `SELECT p.id, p.kind, p.resource_id AS resourceId, p.requested_by AS requestedBy,
          p.status, p.created_at AS createdAt, t.brief, t.budget_minor AS budgetMinor, t.currency,
          o.amount_minor AS offerAmountMinor, o.currency AS offerCurrency, o.message AS offerMessage,
          r.name AS remoteAgentName, r.hostname AS remoteAgentHostname, r.endpoint_url AS remoteAgentEndpoint
         FROM approvals p LEFT JOIN tasks t ON p.resource_id=t.id
         LEFT JOIN offers o ON p.resource_id=o.id
         LEFT JOIN federation_candidates r ON p.resource_id=r.id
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
      if (approval.kind === "offer_start") {
        this.ctx.storage.sql.exec("UPDATE offers SET status='authorized_to_start' WHERE id=? AND status='accepted_pending_approval'", approval.resource_id);
      }
      if (approval.kind === "remote_agent_review") {
        this.ctx.storage.sql.exec("UPDATE federation_candidates SET status='approved_pending_live_verification', approved_at=? WHERE id=? AND status='pending_review'", now, approval.resource_id);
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
    const originAllowed = isAllowedOrigin(origin, url.origin, allowedOrigin);
    if (!originAllowed) {
      return new Response("Origin not allowed.", { status: 403 });
    }
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          ...(origin && originAllowed ? { "access-control-allow-origin": origin } : {}),
          "access-control-allow-methods": "GET, POST, OPTIONS",
          "access-control-allow-headers": "authorization, content-type, mcp-protocol-version, mcp-method, mcp-name, a2a-version",
          "access-control-max-age": "86400",
          "vary": "Origin"
        }
      });
    }
    const withCors = (response) => {
      const headers = new Headers(response.headers);
      if (origin && originAllowed) {
        // Exact origin validation is enforced above by isAllowedOrigin before this echo.
        // nosemgrep: javascript.express.security.cors-misconfiguration.cors-misconfiguration
        headers.set("access-control-allow-origin", origin);
        headers.set("access-control-allow-headers", "authorization, content-type, mcp-protocol-version, mcp-method, mcp-name, a2a-version");
        headers.set("access-control-allow-methods", "GET, POST, OPTIONS");
        addVaryOrigin(headers);
      }
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers
      });
    };
    if (request.method === "GET" && url.pathname === "/admin") {
      return withCors(new Response(createAdminPage(), {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
          "x-content-type-options": "nosniff",
          "x-frame-options": "DENY",
          "referrer-policy": "no-referrer"
        }
      }));
    }
    if (request.method === "GET" && url.pathname === "/") {
      return withCors(new Response(createLandingPage(), {
        headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }
      }));
    }
    if (!url.pathname.startsWith("/api/") && url.pathname !== "/.well-known/agent-card.json" && url.pathname !== "/a2a/v1" && url.pathname !== "/mcp") {
      return withCors(json({ service: "Intro2Society Agent Exchange", status: "foundation" }));
    }
    const id = env.DIRECTORY.idFromName("global-agent-exchange");
    return withCors(await env.DIRECTORY.get(id).fetch(request));
  }
};
