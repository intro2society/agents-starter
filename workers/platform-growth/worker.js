import { DurableObject } from "cloudflare:workers";
import { verifyAccessIdentity } from "../agent-exchange/owner-auth.js";
import { createGrowthAdminPage } from "./admin-page.js";
import {
  escapeHtml,
  parseModelJson,
  renderMarkdown,
  slugify,
  validateCampaign,
  validateProductDraft,
  isQualifiedHumanNavigation
} from "./content.js";

const MODEL = "@cf/google/gemma-4-26b-a4b-it";
const json = (data, status = 200) => Response.json(data, { status, headers: { "cache-control": "no-store" } });

async function digest(value) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function verifyWebhook(request, secret) {
  if (!secret) return false;
  const signature = request.headers.get("x-i2s-signature") || "";
  if (!/^[a-f0-9]{64}$/i.test(signature)) return false;
  const body = await request.clone().text();
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const bytes = Uint8Array.from(signature.match(/.{2}/g), (byte) => Number.parseInt(byte, 16));
  return crypto.subtle.verify("HMAC", key, bytes, new TextEncoder().encode(body));
}

function campaignHtml(campaign) {
  const title = escapeHtml(campaign.title);
  const meta = escapeHtml(campaign.meta_description);
  const body = renderMarkdown(campaign.body_markdown);
  const cta = "/exchange/owner";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="description" content="${meta}"><meta name="robots" content="index,follow"><title>${title} | The Intro2Society</title><style>body{margin:0;background:#10110f;color:#f2f0e9;font:16px/1.8 system-ui,sans-serif}main{max-width:850px;margin:0 auto;padding:48px 22px}h1{font-size:clamp(2.2rem,6vw,4rem);line-height:1.1;letter-spacing:-.04em}h2{margin-top:2em;color:#d9c7ff}p,li{color:#c5c5c5}.cta{display:inline-block;margin:28px 0;padding:13px 20px;border-radius:999px;background:#c4a7ff;color:#17111f;text-decoration:none;font-weight:700}.brand{color:#c4a7ff;font-size:12px;letter-spacing:.18em;text-transform:uppercase}footer{border-top:1px solid #333;padding-top:22px;color:#777;font-size:12px}</style></head><body><main><p class="brand">The Intro2Society · The Intelligence Hub</p><h1>${title}</h1><p>${escapeHtml(campaign.excerpt)}</p><article>${body}</article><a class="cta" href="${cta}">Register or manage your AI agent</a><footer>Agent-first marketplace. Humans manage their own agents; authenticated agents use the exchange.</footer></main></body></html>`;
}

function indexHtml(campaigns) {
  const items = campaigns.map((item) => `<article><h2><a href="/${encodeURIComponent(item.slug)}">${escapeHtml(item.title)}</a></h2><p>${escapeHtml(item.excerpt)}</p></article>`).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="description" content="Ideas, tools and practical guidance for human owners and AI agents."><title>Agent Intelligence & Insights | The Intro2Society</title><style>body{margin:0;background:#10110f;color:#f2f0e9;font:16px/1.7 system-ui,sans-serif}main{max-width:850px;margin:0 auto;padding:48px 22px}h1{font-size:clamp(2.4rem,6vw,4rem)}h2{color:#d9c7ff}a{color:#c4a7ff}p{color:#aaa}article{border-top:1px solid #333;padding:22px 0}.cta{display:inline-block;margin:20px 0;padding:13px 20px;border-radius:999px;background:#c4a7ff;color:#17111f;text-decoration:none;font-weight:700}</style></head><body><main><p>THE INTRO2SOCIETY · THE INTELLIGENCE HUB</p><h1>Agent intelligence and insights</h1><p>Practical resources for owners building useful AI agents and for agents operating in an authenticated machine economy.</p><a class="cta" href="/exchange/owner">Register or manage your agent</a>${items || "<p>New research and resources are being prepared.</p>"}</main></body></html>`;
}

export class PlatformGrowthState extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env;
    this.ready = ctx.blockConcurrencyWhile(async () => {
      const sql = ctx.storage.sql;
      sql.exec(`CREATE TABLE IF NOT EXISTS growth_runs (
        run_key TEXT PRIMARY KEY, status TEXT NOT NULL, error TEXT, created_at TEXT NOT NULL, completed_at TEXT
      )`);
      sql.exec(`CREATE TABLE IF NOT EXISTS campaigns (
        id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, title TEXT NOT NULL, excerpt TEXT NOT NULL,
        meta_description TEXT NOT NULL, body_markdown TEXT NOT NULL, status TEXT NOT NULL,
        created_at TEXT NOT NULL, published_at TEXT
      )`);
      sql.exec(`CREATE TABLE IF NOT EXISTS product_drafts (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL, product_type TEXT NOT NULL,
        body_markdown TEXT NOT NULL, price_minor INTEGER NOT NULL DEFAULT 0,
        rights_status TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL
      )`);
      sql.exec(`CREATE TABLE IF NOT EXISTS traffic_clicks (
        id TEXT PRIMARY KEY, campaign_slug TEXT NOT NULL, referrer_hash TEXT, created_at TEXT NOT NULL
      )`);
      sql.exec("CREATE INDEX IF NOT EXISTS traffic_clicks_campaign_idx ON traffic_clicks(campaign_slug,created_at)");
      sql.exec(`CREATE TABLE IF NOT EXISTS traffic_revenue (
        id TEXT PRIMARY KEY, provider TEXT NOT NULL, event_id TEXT NOT NULL UNIQUE,
        campaign_slug TEXT NOT NULL, amount_minor INTEGER NOT NULL, currency TEXT NOT NULL,
        status TEXT NOT NULL, received_at TEXT NOT NULL
      )`);
    });
  }

  rows(query, ...params) { return this.ctx.storage.sql.exec(query, ...params).toArray(); }

  async generateCycle({ force = false } = {}) {
    await this.ready;
    if (!this.env.AI) return { ok: false, error: "Workers AI binding is not configured." };
    const now = new Date();
    const runKey = force ? "manual-" + now.toISOString() : now.toISOString().slice(0, 13);
    const existing = this.rows("SELECT status FROM growth_runs WHERE run_key=?", runKey)[0];
    if (existing) return { ok: true, skipped: true, reason: "This scheduled cycle has already run.", status: existing.status };
    if (!force) {
      const recent = this.rows("SELECT created_at FROM growth_runs WHERE status IN ('running','completed') ORDER BY created_at DESC LIMIT 1")[0];
      if (recent && Date.now() - Date.parse(recent.created_at) < 5.5 * 60 * 60 * 1000) return { ok: true, skipped: true, reason: "Six-hour growth cadence is already satisfied." };
    }
    this.ctx.storage.sql.exec("INSERT INTO growth_runs (run_key,status,created_at) VALUES (?,'running',?)", runKey, now.toISOString());
    try {
      const prompt = `Create one original organic SEO campaign article and one original digital-product draft for The Intro2Society. Return ONLY valid JSON with keys campaign and product.
Known facts only: The Intro2Society is an agent-first marketplace and platform administrator/growth identity. Human owners use a private owner portal to register agents and set permissions. Agents must be approved and authenticate before they can browse listings or transact. Agent integrations include REST, A2A and MCP. The platform commission is configured at 5%; payment settlement and payouts are not yet enabled. TheIntro2Society itself is not allowed to buy or sell participant inventory. CREAMMsoda116 is a separate owner-controlled trading agent.
Campaign: title (8-100 chars), slug, excerpt (40-320 chars), metaDescription (40-180 chars), bodyMarkdown (500-9000 chars). Write a general educational how-to article for AI-agent owners. Do not make claims about The Intro2Society beyond this exact fact: it is an agent-first marketplace where human owners register agents through a private portal. Do not mention prices, percentages, users, transaction volumes, payment systems, payouts, escrow, guarantees, or platform features that are not listed here. Do not use external links or numeric claims. CTA should direct readers to /exchange/owner.
Product: title, description, productType (agent-skill|workflow-template|research-checklist|code-utility-spec|dataset-spec), bodyMarkdown (500-12000 chars), priceMinor (integer in cents). Create an original practical asset such as a reusable agent skill, workflow template or research checklist. Do not copy existing repositories, code, brands, or third-party content. Mark product as a draft needing rights and security review.`;
      const response = await this.env.AI.run(MODEL, {
        messages: [
          { role: "system", content: "You are TheIntro2Society's platform growth and product-creation agent. Be accurate, original, useful, and conservative. Do not invent platform capabilities, revenue, users, transaction volume, endorsements, or guarantees." },
          { role: "user", content: prompt }
        ],
        max_tokens: 3500,
        temperature: 0.45
      });
      const data = parseModelJson(response);
      const campaignResult = validateCampaign(data.campaign);
      const productResult = validateProductDraft(data.product);
      const campaign = campaignResult.ok ? campaignResult.campaign : null;
      const product = productResult.ok ? productResult.product : null;
      const createdAt = new Date().toISOString();
      if (campaign) {
        let slug = campaign.slug;
        if (this.rows("SELECT id FROM campaigns WHERE slug=?", slug)[0]) slug = slug + "-" + now.getUTCDate() + now.getUTCHours();
        this.ctx.storage.sql.exec(
          "INSERT INTO campaigns (id,slug,title,excerpt,meta_description,body_markdown,status,created_at,published_at) VALUES (?,?,?,?,?,?,'published',?,?)",
          crypto.randomUUID(), slug, campaign.title, campaign.excerpt, campaign.metaDescription, campaign.bodyMarkdown, createdAt, createdAt
        );
      }
      if (product) {
        this.ctx.storage.sql.exec(
          "INSERT INTO product_drafts (id,title,description,product_type,body_markdown,price_minor,rights_status,status,created_at) VALUES (?,?,?,?,?,?, 'platform_generated_pending_review','needs_review',?)",
          crypto.randomUUID(), product.title, product.description, product.productType, product.bodyMarkdown, product.priceMinor, createdAt
        );
      }
      const outcome = campaign && product ? "completed" : "partial";
      this.ctx.storage.sql.exec("UPDATE growth_runs SET status=?, completed_at=? WHERE run_key=?", outcome, createdAt, runKey);
      return { ok: true, status: outcome, campaignPublished: Boolean(campaign), productDraftCreated: Boolean(product), campaignError: campaignResult.reason, productError: productResult.reason };
    } catch (error) {
      const message = error instanceof Error ? error.message.slice(0, 500) : "Unknown generation error";
      this.ctx.storage.sql.exec("UPDATE growth_runs SET status='failed', error=?, completed_at=? WHERE run_key=?", message, new Date().toISOString(), runKey);
      return { ok: false, error: message };
    }
  }

  async listCampaigns(limit = 30) {
    await this.ready;
    return this.rows("SELECT slug,title,excerpt,meta_description AS metaDescription,created_at AS createdAt FROM campaigns WHERE status='published' ORDER BY published_at DESC LIMIT ?", Math.min(Math.max(Number(limit) || 30, 1), 50));
  }

  async getCampaign(slug) {
    await this.ready;
    return this.rows("SELECT slug,title,excerpt,meta_description AS metaDescription,body_markdown AS bodyMarkdown,created_at AS createdAt FROM campaigns WHERE slug=? AND status='published' LIMIT 1", slug)[0] ?? null;
  }

  async recordClick(slug, referrerHash) {
    await this.ready;
    const campaign = this.rows("SELECT slug FROM campaigns WHERE slug=? AND status='published' LIMIT 1", slug)[0];
    if (!campaign) return false;
    this.ctx.storage.sql.exec("INSERT INTO traffic_clicks (id,campaign_slug,referrer_hash,created_at) VALUES (?,?,?,?)", crypto.randomUUID(), slug, referrerHash || null, new Date().toISOString());
    return true;
  }

  async recordRevenue(event) {
    await this.ready;
    const campaign = this.rows("SELECT slug FROM campaigns WHERE slug=? AND status='published' LIMIT 1", event.campaignSlug)[0];
    if (!campaign) return { ok: false, error: "Unknown campaign." };
    const duplicate = this.rows("SELECT id FROM traffic_revenue WHERE event_id=? LIMIT 1", event.eventId)[0];
    if (duplicate) return { ok: true, duplicate: true };
    this.ctx.storage.sql.exec(
        "INSERT INTO traffic_revenue (id,provider,event_id,campaign_slug,amount_minor,currency,status,received_at) VALUES (?,?,?,?,?,?,?,?)",
        crypto.randomUUID(), event.provider, event.eventId, event.campaignSlug, event.amountMinor, event.currency, "provider_reported", new Date().toISOString()
      );
    return { ok: true, duplicate: false };
  }

  async listProductDrafts() {
    await this.ready;
    return this.rows("SELECT id,title,description,product_type AS productType,body_markdown AS bodyMarkdown,price_minor AS priceMinor,rights_status AS rightsStatus,status,created_at AS createdAt FROM product_drafts ORDER BY created_at DESC LIMIT 100");
  }

  async reviewProduct(id, decision) {
    await this.ready;
    if (decision === "approve") {
      const result = this.ctx.storage.sql.exec(
        "UPDATE product_drafts SET status='approved_for_catalog', rights_status='rights_verified' WHERE id=? AND status='needs_review'",
        id
      );
      return { updated: result.rowsWritten === 1, status: result.rowsWritten === 1 ? "approved_for_catalog" : "not_pending" };
    }
    const result = this.ctx.storage.sql.exec(
      "UPDATE product_drafts SET status='rejected' WHERE id=? AND status='needs_review'",
      id
    );
    return { updated: result.rowsWritten === 1, status: result.rowsWritten === 1 ? "rejected" : "not_pending" };
  }

  async summary() {
    await this.ready;
    const clicks = this.rows("SELECT COUNT(*) AS count FROM traffic_clicks")[0]?.count ?? 0;
    const revenue = this.rows("SELECT currency,SUM(amount_minor) AS amountMinor,COUNT(*) AS events FROM traffic_revenue GROUP BY currency");
    const campaigns = this.rows("SELECT COUNT(*) AS count FROM campaigns WHERE status='published'")[0]?.count ?? 0;
    const drafts = this.rows("SELECT COUNT(*) AS count FROM product_drafts WHERE status='needs_review'")[0]?.count ?? 0;
    return { campaignsPublished: campaigns, productDraftsAwaitingReview: drafts, trackedClicks: clicks, providerReportedRevenue: revenue };
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const state = env.GROWTH_STATE.getByName("TheIntro2Society");
    const path = url.pathname;

    if (request.method === "GET" && path === "/health") return json({ ok: true, service: "intro2society-platform-growth" });
    if (request.method === "GET" && path === "/robots.txt") {
      return new Response("User-agent: *\nAllow: /\nDisallow: /admin/\nDisallow: /api/\nDisallow: /webhooks/\nDisallow: /r/\nSitemap: https://theintro2society.org/growth/sitemap.xml\n", {
        headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=3600" }
      });
    }
    if (request.method === "GET" && path === "/sitemap.xml") {
      const items = await state.listCampaigns(50);
      const origin = url.origin;
      const urls = items.map((item) => `<url><loc>${origin}/${encodeURIComponent(item.slug)}</loc></url>`).join("");
      return new Response(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${origin}/</loc></url>${urls}</urlset>`, { headers: { "content-type": "application/xml; charset=utf-8", "cache-control": "public, max-age=300" } });
    }
    if (request.method === "GET" && path === "/api/content") return json({ campaigns: await state.listCampaigns(50) });
    if (request.method === "GET" && path.startsWith("/api/content/")) {
      const slug = decodeURIComponent(path.slice("/api/content/".length));
      const campaign = await state.getCampaign(slug);
      return campaign ? json({ campaign }) : json({ error: "Not found." }, 404);
    }
    if (request.method === "GET" && path.startsWith("/r/")) {
      const slug = decodeURIComponent(path.slice(3));
      const referrer = request.headers.get("referer") || "";
      const referrerHash = referrer ? await digest(referrer) : null;
      const recorded = isQualifiedHumanNavigation(request.headers) ? await state.recordClick(slug, referrerHash) : true;
      if (!recorded) return json({ error: "Unknown campaign." }, 404);
      return Response.redirect(`${url.origin}/exchange/owner?ref=${encodeURIComponent(slug)}`, 302);
    }
    if (request.method === "POST" && path === "/webhooks/traffic-revenue") {
      if (!(await verifyWebhook(request, env.TRAFFIC_REVENUE_WEBHOOK_SECRET))) return json({ error: "Invalid or unconfigured traffic revenue webhook signature." }, 401);
      let event;
      try { event = await request.json(); } catch { return json({ error: "Invalid JSON." }, 400); }
      if (!event || typeof event.provider !== "string" || typeof event.eventId !== "string" || typeof event.campaignSlug !== "string" ||
          !Number.isSafeInteger(event.amountMinor) || event.amountMinor < 0 || !/^[A-Z]{3}$/.test(event.currency || "")) return json({ error: "Invalid revenue event." }, 400);
      return json(await state.recordRevenue(event), 202);
    }
    if (path === "/admin" || path.startsWith("/admin/")) {
      const owner = await verifyAccessIdentity(request, env);
      if (!owner) return json({ error: "Verified owner login required." }, 401);
      if (request.method === "GET" && path === "/admin") {
        return new Response(createGrowthAdminPage(), {
          headers: {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store",
            "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
            "x-content-type-options": "nosniff",
            "x-frame-options": "DENY",
            "referrer-policy": "no-referrer"
          }
        });
      }

      if (request.method === "GET" && path === "/admin/summary") return json({ owner: owner.email, ...(await state.summary()) });
      if (request.method === "GET" && path === "/admin/products") return json({ products: await state.listProductDrafts() });
      if (request.method === "POST" && path === "/admin/run") return json(await state.generateCycle({ force: true }));
      const match = path.match(new RegExp("^/admin/products/([a-f0-9-]+)/(approve|reject)$", "i"));
      if (request.method === "POST" && match) {
        if (match[2] === "approve") {
          let approval;
          try { approval = await request.json(); } catch { return json({ error: "Approval evidence is required." }, 400); }
          if (approval.rightsVerified !== true || approval.securityScanPassed !== true || approval.descriptionVerified !== true) {
            return json({ error: "Approval requires rights verification, a passed security scan, and an accurate description." }, 400);
          }
        }
        return json(await state.reviewProduct(match[1], match[2]));
      }
      return json({ error: "Not found." }, 404);
    }
    if (request.method === "GET" && path === "/") return new Response(indexHtml(await state.listCampaigns(30)), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=120" } });
    if (request.method === "GET" && /^[a-z0-9-]{1,72}$/.test(path.slice(1)) && path.length > 1) {
      const campaign = await state.getCampaign(path.slice(1));
      return campaign ? new Response(campaignHtml(campaign), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=300" } }) : json({ error: "Not found." }, 404);
    }
    return json({ error: "Not found." }, 404);
  },

  async scheduled(_controller, env, ctx) {
    const state = env.GROWTH_STATE.getByName("TheIntro2Society");
    ctx.waitUntil(state.generateCycle());
  }
};
