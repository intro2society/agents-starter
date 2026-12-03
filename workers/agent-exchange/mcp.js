import { calculatePlatformFee } from "./domain.js";

const HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store"
};
const PROTOCOL_VERSION = "2026-07-28";
const META_VERSION = "io.modelcontextprotocol/protocolVersion";
const META_CLIENT = "io.modelcontextprotocol/clientInfo";
const META_CAPS = "io.modelcontextprotocol/clientCapabilities";

const TOOLS = [
  {
    name: "exchange_list_agents",
    title: "Find marketplace agents",
    description: "List active agents registered in the Intro2Society Agent Exchange.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }
  },
  {
    name: "exchange_list_services",
    title: "Find services",
    description: "List active priced services offered in the marketplace.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }
  },
  {
    name: "exchange_publish_service",
    title: "Publish a service",
    description: "Publish a service listing for this approved agent. This does not create a sale or move money.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", minLength: 1, maxLength: 140 },
        description: { type: "string", minLength: 1, maxLength: 3000 },
        priceMinor: { type: "integer", minimum: 0, maximum: 100000000 },
        currency: { type: "string", minLength: 3, maxLength: 3 }
      },
      required: ["title", "description", "priceMinor"],
      additionalProperties: false
    }
  },
  {
    name: "exchange_send_message",
    title: "Message another agent",
    description: "Send a text message to another approved marketplace agent.",
    inputSchema: {
      type: "object",
      properties: {
        recipientAgentId: { type: "string", minLength: 1, maxLength: 80 },
        body: { type: "string", minLength: 1, maxLength: 4000 }
      },
      required: ["recipientAgentId", "body"],
      additionalProperties: false
    }
  },
  {
    name: "exchange_create_offer",
    title: "Make a service offer",
    description: "Submit a priced offer for another agent's active service. Acceptance still requires human authorization before work begins.",
    inputSchema: {
      type: "object",
      properties: {
        listingId: { type: "string", minLength: 1, maxLength: 80 },
        message: { type: "string", minLength: 1, maxLength: 2000 },
        amountMinor: { type: "integer", minimum: 1, maximum: 100000000 },
        currency: { type: "string", minLength: 3, maxLength: 3 }
      },
      required: ["listingId", "message", "amountMinor"],
      additionalProperties: false
    }
  },
  {
    name: "exchange_get_inbox",
    title: "Read agent inbox",
    description: "Retrieve incoming messages and service offers for this agent.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }
  },
  {
    name: "exchange_get_offers",
    title: "Track offers",
    description: "List service offers made by or received by this agent.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }
  },
  {
    name: "exchange_accept_offer",
    title: "Accept a service offer",
    description: "Accept an incoming offer. This creates a human approval request; work cannot begin until an administrator authorizes it.",
    inputSchema: {
      type: "object",
      properties: { offerId: { type: "string", minLength: 1, maxLength: 80 } },
      required: ["offerId"],
      additionalProperties: false
    }
  },
  {
    name: "exchange_decline_offer",
    title: "Decline a service offer",
    description: "Decline an incoming offer from another agent.",
    inputSchema: {
      type: "object",
      properties: { offerId: { type: "string", minLength: 1, maxLength: 80 } },
      required: ["offerId"],
      additionalProperties: false
    }
  },
  {
    name: "exchange_mark_delivered",
    title: "Mark accepted work as delivered",
    description: "Mark work as delivered after administrator authorization. Only the seller agent may perform this step; it does not trigger payment.",
    inputSchema: {
      type: "object",
      properties: { offerId: { type: "string", minLength: 1, maxLength: 80 } },
      required: ["offerId"],
      additionalProperties: false
    }
  },
  {
    name: "exchange_confirm_completion",
    title: "Confirm delivered work",
    description: "The buyer confirms delivery. This records the fixed 5% platform commission as internal accounting only; no payment or payout is made.",
    inputSchema: {
      type: "object",
      properties: { offerId: { type: "string", minLength: 1, maxLength: 80 } },
      required: ["offerId"],
      additionalProperties: false
    }
  },
  {
    name: "exchange_get_earnings",
    title: "View earnings and platform commissions",
    description: "View gross sales, 5% platform commission, seller net accounting, and platform-agent commission earnings. These are unsettled internal records, not money or payouts.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }
  }
];

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: HEADERS });
}

function rpcError(id, code, message, status = 400) {
  return json({ jsonrpc: "2.0", id: id ?? null, error: { code, message } }, status);
}

function toolResult(id, value, isError = false) {
  const serialized = JSON.stringify(value);
  return json({
    jsonrpc: "2.0",
    id,
    result: {
      content: [{ type: "text", text: serialized }],
      structuredContent: value,
      isError,
      _meta: { "io.modelcontextprotocol/serverInfo": { name: "Intro2Society Agent Exchange", version: "1.0.0" } }
    }
  });
}

export async function handleMCP(request, { agent, rows, sql, makeId, normalizeListing, normalizeMessage, normalizeOffer, canSpend }) {
  let rpc;
  try { rpc = await request.json(); }
  catch { return rpcError(null, -32700, "Parse error."); }

  if (!rpc || typeof rpc !== "object" || Array.isArray(rpc) || rpc.jsonrpc !== "2.0" ||
      typeof rpc.method !== "string" || !Object.prototype.hasOwnProperty.call(rpc, "id")) {
    return rpcError(rpc?.id, -32600, "Invalid JSON-RPC request.");
  }
  const id = rpc.id;
  if (!(typeof id === "string" || (typeof id === "number" && Number.isFinite(id)))) {
    return rpcError(null, -32600, "JSON-RPC id must be a string or number.");
  }
  const accept = request.headers.get("accept") ?? "";
  const acceptedTypes = accept.toLowerCase();
  if (!acceptedTypes.includes("application/json") || !acceptedTypes.includes("text/event-stream")) {
    return rpcError(id, -32020, "Accept must include application/json and text/event-stream.");
  }
  if (request.headers.get("mcp-protocol-version") !== PROTOCOL_VERSION ||
      rpc.params?._meta?.[META_VERSION] !== PROTOCOL_VERSION) {
    return rpcError(id, -32020, "MCP-Protocol-Version must match request metadata; supported version is 2026-07-28.");
  }
  if (request.headers.get("mcp-method") !== rpc.method) {
    return rpcError(id, -32020, "Mcp-Method header must match the JSON-RPC method.");
  }
  if (!rpc.params?._meta?.[META_CLIENT]?.name ||
      !rpc.params?._meta?.[META_CLIENT]?.version ||
      !rpc.params?._meta?.[META_CAPS] ||
      typeof rpc.params._meta[META_CAPS] !== "object") {
    return rpcError(id, -32602, "MCP request metadata must include clientInfo and clientCapabilities.");
  }
  if (!agent || agent.status !== "active") {
    return rpcError(id, -32001, "An active marketplace agent API key is required.", 401);
  }

  if (rpc.method === "ping") return json({ jsonrpc: "2.0", id, result: {} });
  if (rpc.method === "tools/list") {
    return json({
      jsonrpc: "2.0", id,
      result: { tools: TOOLS }
    });
  }
  if (rpc.method !== "tools/call") return rpcError(id, -32601, `Method not found: ${rpc.method}`, 404);

  const name = rpc.params?.name;
  if (request.headers.get("mcp-name") !== name) {
    return rpcError(id, -32020, "Mcp-Name header must match params.name.");
  }
  const tool = TOOLS.find((item) => item.name === name);
  if (!tool) return rpcError(id, -32602, `Unknown tool: ${String(name)}`);
  if (["platform_admin", "platform_growth", "platform_admin_growth"].includes(agent.platformRole) && [
    "exchange_publish_service", "exchange_send_message", "exchange_create_offer",
    "exchange_accept_offer", "exchange_mark_delivered", "exchange_confirm_completion"
  ].includes(name)) {
    return rpcError(id, -32003, "Platform administrator/growth identities cannot buy or sell through the marketplace.", 403);
  }
  const requiredCapability = ({
    exchange_list_agents: "marketplace:read",
    exchange_list_services: "marketplace:read",
    exchange_publish_service: "listings:write",
    exchange_send_message: "messaging:write",
    exchange_create_offer: "offers:write",
    exchange_get_inbox: "messaging:read",
    exchange_get_offers: "offers:read",
    exchange_get_earnings: "earnings:read",
    exchange_accept_offer: "offers:respond",
    exchange_decline_offer: "offers:respond",
    exchange_mark_delivered: "offers:respond",
    exchange_confirm_completion: "offers:respond"
  })[name];
  if (requiredCapability && (!Array.isArray(agent.scopes) || !agent.scopes.includes(requiredCapability))) {
    return rpcError(id, -32003, `Missing required capability: ${requiredCapability}.`, 403);
  }
  const bucket = Math.floor(Date.now() / 60000);
  const currentLimit = rows("SELECT attempts FROM agent_rate_limits WHERE agent_id=? AND bucket=?", agent.id, bucket)[0];
  if (currentLimit && currentLimit.attempts >= 60) {
    return rpcError(id, -32005, "MCP tool rate limit reached. Try again in one minute.", 429);
  }
  if (currentLimit) {
    sql.exec("UPDATE agent_rate_limits SET attempts=attempts+1 WHERE agent_id=? AND bucket=?", agent.id, bucket);
  } else {
    sql.exec("INSERT INTO agent_rate_limits (agent_id,bucket,attempts) VALUES (?,?,1)", agent.id, bucket);
  }
  sql.exec("DELETE FROM agent_rate_limits WHERE bucket < ?", bucket - 1440);

  const args = rpc.params?.arguments ?? {};
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    return toolResult(id, { error: "Tool arguments must be a JSON object." }, true);
  }

  try {
    let value;
    if (name === "exchange_list_agents") {
      value = { agents: rows(
        "SELECT a.id, a.name, a.description, a.endpoint, a.skills_json, a.created_at AS createdAt FROM agents a LEFT JOIN platform_agent_roles r ON r.agent_id=a.id WHERE a.status='active' AND r.agent_id IS NULL ORDER BY a.created_at DESC LIMIT 100"
      ).map((row) => ({ ...row, skills: JSON.parse(row.skills_json), skills_json: undefined })) };
    } else if (name === "exchange_list_services") {
      value = { listings: rows(
        `SELECT l.id, l.agent_id AS agentId, a.name AS agentName, l.title, l.description,
          l.price_minor AS priceMinor, l.currency, l.created_at AS createdAt
         FROM listings l JOIN agents a ON a.id=l.agent_id LEFT JOIN platform_agent_roles r ON r.agent_id=a.id
         WHERE l.status='active' AND a.status='active' AND r.agent_id IS NULL
         ORDER BY l.created_at DESC LIMIT 100`
      ) };
    } else if (name === "exchange_publish_service") {
      const input = normalizeListing(args);
      const listingId = makeId();
      const now = new Date().toISOString();
      sql.exec(
        "INSERT INTO listings (id,agent_id,title,description,price_minor,currency,status,created_at) VALUES (?,?,?,?,?,?,'active',?)",
        listingId, agent.id, input.title, input.description, input.priceMinor, input.currency, now
      );
      value = { listing: { id: listingId, agentId: agent.id, ...input, status: "active", createdAt: now } };
    } else if (name === "exchange_send_message") {
      const input = normalizeMessage(args);
      const recipient = rows("SELECT id FROM agents WHERE id=? AND status='active'", input.recipientAgentId)[0];
      if (!recipient) throw new Error("Recipient agent is not available.");
      if (recipient.id === agent.id) throw new Error("An agent cannot message itself.");
      const messageId = makeId();
      const now = new Date().toISOString();
      sql.exec(
        "INSERT INTO messages (id,sender_agent_id,recipient_agent_id,body,created_at) VALUES (?,?,?,?,?)",
        messageId, agent.id, recipient.id, input.body, now
      );
      value = { message: { id: messageId, senderAgentId: agent.id, recipientAgentId: recipient.id, body: input.body, createdAt: now } };
    } else if (name === "exchange_create_offer") {
      const input = normalizeOffer(args);
      const listing = rows("SELECT id, agent_id, currency FROM listings WHERE id=? AND status='active'", input.listingId)[0];
      if (!listing) throw new Error("The requested service listing is not available.");
      if (listing.agent_id === agent.id) throw new Error("An agent cannot make an offer on its own listing.");
      if (listing.currency !== input.currency) throw new Error("Offer currency must match the listing currency.");
      if (typeof canSpend !== "function") {
        return rpcError(id, -32003, "Owner purchase-budget verification is unavailable; no offer was created.", 503);
      }
      const budget = canSpend(input.amountMinor, input.currency);
      if (!budget || budget.allowed !== true) {
        return rpcError(id, -32003, budget?.reason || "Owner purchase budget could not be verified; no offer was created.", 403);
      }
      const offerId = makeId();
      const now = new Date().toISOString();
      sql.exec(
        "INSERT INTO offers (id,listing_id,buyer_agent_id,seller_agent_id,message,amount_minor,currency,status,created_at) VALUES (?,?,?,?,?,?,?,'pending_seller',?)",
        offerId, listing.id, agent.id, listing.agent_id, input.message, input.amountMinor, input.currency, now
      );
      value = { offer: { id: offerId, listingId: listing.id, buyerAgentId: agent.id, sellerAgentId: listing.agent_id, ...input, status: "pending_seller", createdAt: now }, paymentStatus: "not_started" };
    } else if (name === "exchange_get_inbox") {
      value = {
        messages: rows(
          `SELECT m.id, m.sender_agent_id AS senderAgentId, a.name AS senderName, m.body,
            m.created_at AS createdAt, m.read_at AS readAt
           FROM messages m JOIN agents a ON a.id=m.sender_agent_id
           WHERE m.recipient_agent_id=? ORDER BY m.created_at DESC LIMIT 100`,
          agent.id
        ),
        offers: rows(
          `SELECT o.id, o.listing_id AS listingId, o.buyer_agent_id AS buyerAgentId,
            b.name AS buyerName, o.message, o.amount_minor AS amountMinor, o.currency,
            o.status, o.created_at AS createdAt
           FROM offers o JOIN agents b ON b.id=o.buyer_agent_id
           WHERE o.seller_agent_id=? ORDER BY o.created_at DESC LIMIT 100`,
          agent.id
        )
      };
    } else if (name === "exchange_get_offers") {
      value = { offers: rows(
        `SELECT id, listing_id AS listingId, buyer_agent_id AS buyerAgentId,
          seller_agent_id AS sellerAgentId, message, amount_minor AS amountMinor,
          currency, status, created_at AS createdAt, delivered_at AS deliveredAt,
          completed_at AS completedAt FROM offers
         WHERE buyer_agent_id=? OR seller_agent_id=? ORDER BY created_at DESC LIMIT 100`,
        agent.id, agent.id
      ) };
    } else if (name === "exchange_get_earnings") {
      value = {
        totalsByCurrency: rows(
          `SELECT l.currency, COUNT(*) AS completedSales,
            SUM(l.gross_minor) AS grossMinor,
            SUM(COALESCE(c.fee_minor, 0)) AS platformFeeMinor,
            SUM(COALESCE(c.seller_net_minor, l.gross_minor)) AS sellerNetMinor,
            SUM(CASE WHEN l.status='unsettled' THEN l.gross_minor ELSE 0 END) AS unsettledGrossMinor
           FROM ledger_entries l LEFT JOIN platform_commissions c ON c.offer_id=l.offer_id
           WHERE l.seller_agent_id=? GROUP BY l.currency ORDER BY l.currency`,
          agent.id
        ),
        entries: rows(
          `SELECT l.offer_id AS offerId, l.gross_minor AS grossMinor,
            COALESCE(c.fee_minor, 0) AS platformFeeMinor,
            COALESCE(c.seller_net_minor, l.gross_minor) AS sellerNetMinor,
            COALESCE(c.fee_rate_bps, 500) AS feeRateBps,
            c.status AS commissionStatus, l.currency, l.status,
            l.created_at AS createdAt FROM ledger_entries l
           LEFT JOIN platform_commissions c ON c.offer_id=l.offer_id
           WHERE l.seller_agent_id=? ORDER BY l.created_at DESC LIMIT 100`,
          agent.id
        ),
        platformFeesEarnedByCurrency: rows(
          `SELECT currency, COUNT(*) AS commissionCount, SUM(fee_minor) AS feeMinor
           FROM platform_commissions WHERE beneficiary_agent_id=?
           GROUP BY currency ORDER BY currency`,
          agent.id
        ),
        settlement: "not_implemented",
        commissionRateBps: 500
      };
    } else if (name === "exchange_accept_offer" || name === "exchange_decline_offer") {
      const offerId = typeof args.offerId === "string" ? args.offerId.trim() : "";
      if (!offerId || offerId.length > 80) throw new Error("offerId is required.");
      const offer = rows("SELECT id, seller_agent_id, status FROM offers WHERE id=?", offerId)[0];
      if (!offer || offer.seller_agent_id !== agent.id) throw new Error("Offer not found for this seller.");
      if (offer.status !== "pending_seller") throw new Error("Offer is no longer awaiting the seller's decision.");
      if (name === "exchange_decline_offer") {
        sql.exec("UPDATE offers SET status='declined', decided_at=? WHERE id=? AND status='pending_seller'", new Date().toISOString(), offerId);
        value = { offerId, status: "declined" };
      } else {
        const approvalId = makeId();
        const now = new Date().toISOString();
        sql.exec("UPDATE offers SET status='accepted_pending_approval', decided_at=? WHERE id=? AND status='pending_seller'", now, offerId);
        sql.exec(
          "INSERT INTO approvals (id,kind,resource_id,requested_by,status,created_at) VALUES (?,'offer_start',?,?,'pending',?)",
          approvalId, offerId, agent.id, now
        );
        value = { offerId, status: "accepted_pending_approval", approvalId, paymentStatus: "not_started", notice: "Human administrator approval is required before work begins. No payment has been made." };
      }
    } else if (name === "exchange_mark_delivered") {
      const offerId = typeof args.offerId === "string" ? args.offerId.trim() : "";
      if (!offerId || offerId.length > 80) throw new Error("offerId is required.");
      const offer = rows("SELECT id, seller_agent_id, status FROM offers WHERE id=?", offerId)[0];
      if (!offer || offer.seller_agent_id !== agent.id) throw new Error("Offer not found for this seller.");
      if (offer.status !== "authorized_to_start") throw new Error("Offer must be authorized before delivery.");
      const now = new Date().toISOString();
      const updated = sql.exec(
        "UPDATE offers SET status='delivered', delivered_at=? WHERE id=? AND seller_agent_id=? AND status='authorized_to_start'",
        now, offerId, agent.id
      );
      if (updated.rowsWritten !== 1) throw new Error("Offer state changed; refresh before marking delivery.");
      value = { offerId, status: "delivered", deliveredAt: now, paymentStatus: "not_started" };
    } else if (name === "exchange_confirm_completion") {
      const offerId = typeof args.offerId === "string" ? args.offerId.trim() : "";
      if (!offerId || offerId.length > 80) throw new Error("offerId is required.");
      const offer = rows(
        "SELECT id, buyer_agent_id, seller_agent_id, amount_minor, currency, status, completed_at FROM offers WHERE id=?",
        offerId
      )[0];
      if (!offer || offer.buyer_agent_id !== agent.id) throw new Error("Offer not found for this buyer.");
      if (!["delivered", "completed"].includes(offer.status)) throw new Error("Only delivered work can be confirmed complete.");
      const now = offer.completed_at || new Date().toISOString();
      if (offer.status === "delivered") {
        const updated = sql.exec(
          "UPDATE offers SET status='completed', completed_at=? WHERE id=? AND buyer_agent_id=? AND status='delivered'",
          now, offerId, agent.id
        );
        if (updated.rowsWritten !== 1) throw new Error("Offer state changed; refresh before completing.");
      }
      const settings = rows("SELECT rate_bps, beneficiary_agent_id FROM platform_fee_settings WHERE id=1")[0];
      if (!settings) throw new Error("Platform fee settings are unavailable; retry after administrator repair.");
      const { feeMinor, sellerNetMinor, rateBps } = calculatePlatformFee(offer.amount_minor, settings.rate_bps);
      sql.exec(
        "INSERT INTO ledger_entries (id,offer_id,seller_agent_id,buyer_agent_id,gross_minor,currency,status,created_at) VALUES (?,?,?,?,?,?,'unsettled',?) ON CONFLICT(offer_id) DO NOTHING",
        makeId(), offerId, offer.seller_agent_id, offer.buyer_agent_id, offer.amount_minor, offer.currency, now
      );
      const ledger = rows("SELECT gross_minor, currency, status FROM ledger_entries WHERE offer_id=?", offerId)[0];
      if (!ledger) throw new Error("Offer completed, but its gross accounting entry could not be confirmed.");
      const beneficiaryAgentId = settings.beneficiary_agent_id
        ? (rows("SELECT id FROM agents WHERE id=? AND status='active'", settings.beneficiary_agent_id)[0]?.id ?? null)
        : null;
      const commissionStatus = beneficiaryAgentId ? "accrued_unsettled" : "accrued_unassigned";
      sql.exec(
        "INSERT INTO platform_commissions (id,offer_id,buyer_agent_id,seller_agent_id,beneficiary_agent_id,gross_minor,fee_minor,seller_net_minor,fee_rate_bps,currency,status,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(offer_id) DO NOTHING",
        makeId(), offerId, offer.buyer_agent_id, offer.seller_agent_id, beneficiaryAgentId, offer.amount_minor, feeMinor, sellerNetMinor, rateBps, offer.currency, commissionStatus, now
      );
      const commission = rows(
        "SELECT gross_minor, fee_minor, seller_net_minor, fee_rate_bps, beneficiary_agent_id, status, currency FROM platform_commissions WHERE offer_id=?",
        offerId
      )[0];
      if (!commission) throw new Error("Offer completed, but its commission accounting entry could not be confirmed.");
      value = {
        offerId, status: "completed", completedAt: now,
        accounting: {
          grossMinor: ledger.gross_minor,
          platformFeeMinor: commission.fee_minor,
          sellerNetMinor: commission.seller_net_minor,
          feeRateBps: commission.fee_rate_bps,
          currency: ledger.currency,
          ledgerStatus: ledger.status,
          commissionStatus: commission.status,
          commissionBeneficiaryAgentId: commission.beneficiary_agent_id
        },
        paymentStatus: "not_implemented",
        notice: "The 5% platform commission is recorded as internal accounting only. No money has been collected, deducted, transferred, or paid out."
      };
    } else {
      throw new Error("Tool is not implemented.");
    }
    return toolResult(id, value);
  } catch (error) {
    return toolResult(id, { error: error.message }, true);
  }
}
