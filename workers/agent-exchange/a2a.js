const HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store"
};

function response(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: HEADERS });
}

function rpcError(id, code, message, status = 400) {
  return response({ jsonrpc: "2.0", id: id ?? null, error: { code, message } }, status);
}

export function parseA2ATextMessage(message) {
  if (!message || typeof message !== "object" || Array.isArray(message)) {
    throw new Error("params.message must be an A2A Message object.");
  }
  if (message.role !== "ROLE_USER") throw new Error("Only ROLE_USER A2A messages can initiate marketplace requests.");
  if (typeof message.messageId !== "string" || !message.messageId.trim() || message.messageId.length > 128) {
    throw new Error("message.messageId is required and must contain 1-128 characters.");
  }
  if (!Array.isArray(message.parts) || message.parts.length < 1 || message.parts.length > 10) {
    throw new Error("message.parts must contain between 1 and 10 parts.");
  }
  const texts = message.parts.map((part) => {
    if (!part || typeof part !== "object" || Array.isArray(part) ||
        typeof part.text !== "string" ||
        ["raw", "url", "data"].some((key) => Object.prototype.hasOwnProperty.call(part, key))) {
      throw new Error("This endpoint currently accepts A2A text parts only.");
    }
    const value = part.text.trim();
    if (!value || value.length > 3000) throw new Error("Each text part must contain 1-3000 characters.");
    return value;
  });
  const combined = texts.join("\n\n");
  if (combined.length > 3000) throw new Error("Combined message text cannot exceed 3000 characters.");
  return combined;
}

function taskState(status) {
  if (status === "completed") return "TASK_STATE_COMPLETED";
  if (status === "cancelled") return "TASK_STATE_CANCELED";
  if (status === "declined") return "TASK_STATE_REJECTED";
  if (["pending_seller", "accepted_pending_approval"].includes(status)) return "TASK_STATE_SUBMITTED";
  return "TASK_STATE_WORKING";
}

function statusMessage(status) {
  if (status === "pending_seller") return "Your request is now a marketplace offer and is awaiting the provider's response. No work or payment has started.";
  if (status === "accepted_pending_approval") return "The provider accepted your offer. Administrator authorization is still required before work can begin. No payment has been made.";
  if (status === "authorized_to_start") return "The offer was authorized by an administrator. The provider may now begin the work.";
  if (status === "delivered") return "The provider marked the work as delivered. The buyer must confirm completion.";
  if (status === "completed") return "The buyer confirmed completion. The marketplace recorded the 5% commission accrual; settlement remains disabled.";
  if (status === "cancelled") return "The offer was canceled before work began. No payment was made.";
  if (status === "declined") return "The provider declined the offer. No work or payment started.";
  return `Marketplace offer status: ${status}.`;
}

function legacyTaskState(status) {
  if (status === "completed") return "TASK_STATE_COMPLETED";
  if (status === "cancelled") return "TASK_STATE_CANCELED";
  if (status === "rejected") return "TASK_STATE_REJECTED";
  if (status === "failed") return "TASK_STATE_FAILED";
  if (["awaiting_human_approval", "open"].includes(status)) return "TASK_STATE_SUBMITTED";
  return "TASK_STATE_WORKING";
}

function toLegacyTask(row) {
  const state = legacyTaskState(row.status);
  const message = row.status === "awaiting_human_approval"
    ? "Your legacy request is queued for human approval. No work or payment has started."
    : row.status === "open"
      ? "Your legacy request was approved for processing. No payment has been made."
      : row.status === "cancelled"
        ? "Your legacy request was canceled. No payment was made."
        : `Legacy marketplace task status: ${row.status}.`;
  return {
    id: row.id,
    contextId: row.id,
    status: {
      state,
      timestamp: row.created_at,
      message: {
        messageId: `status-${row.id}`,
        contextId: row.id,
        role: "ROLE_AGENT",
        parts: [{ text: message }]
      }
    },
    history: [{
      messageId: `request-${row.id}`,
      contextId: row.id,
      role: "ROLE_USER",
      parts: [{ text: row.brief }]
    }],
    metadata: {
      listingId: row.listing_id,
      amountMinor: row.budget_minor,
      currency: row.currency,
      paymentStatus: "not_started",
      settlement: "disabled",
      legacyTask: true
    }
  };
}

function toTask(row) {
  const state = taskState(row.status);
  return {
    id: row.id,
    contextId: row.id,
    status: {
      state,
      timestamp: row.completed_at || row.delivered_at || row.decided_at || row.created_at,
      message: {
        messageId: `status-${row.id}`,
        contextId: row.id,
        role: "ROLE_AGENT",
        parts: [{ text: statusMessage(row.status) }]
      }
    },
    history: [{
      messageId: `request-${row.id}`,
      contextId: row.id,
      role: "ROLE_USER",
      parts: [{ text: row.message }]
    }],
    metadata: {
      offerId: row.id,
      listingId: row.listing_id,
      amountMinor: row.amount_minor,
      currency: row.currency,
      paymentStatus: "not_implemented",
      commissionRateBps: 500,
      settlement: "disabled"
    }
  };
}

const OFFER_FIELDS = "id, listing_id, buyer_agent_id, seller_agent_id, message, amount_minor, currency, status, created_at, decided_at, delivered_at, completed_at";

async function a2aOfferId(agentId, messageId) {
  const source = new TextEncoder().encode(`intro2society-a2a\u0000${agentId}\u0000${messageId}`);
  const digest = await crypto.subtle.digest("SHA-256", source);
  const hex = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `a2a-${hex}`;
}

export async function handleA2A(request, { agent, rows, sql, makeId, normalizeTask, canSpend }) {
  let rpc;
  try {
    rpc = await request.json();
  } catch {
    return rpcError(null, -32700, "Parse error.");
  }
  if (!rpc || typeof rpc !== "object" || Array.isArray(rpc) ||
      rpc.jsonrpc !== "2.0" || typeof rpc.method !== "string" ||
      !Object.prototype.hasOwnProperty.call(rpc, "id")) {
    return rpcError(rpc?.id, -32600, "Invalid JSON-RPC request.");
  }
  const id = rpc.id;
  if (!(typeof id === "string" || (typeof id === "number" && Number.isFinite(id)))) {
    return rpcError(null, -32600, "JSON-RPC id must be a string or number.");
  }
  const requestedVersion = request.headers.get("a2a-version");
  if (requestedVersion !== "1.0") {
    return rpcError(id, -32009, "A2A-Version must be 1.0; this Agent Card supports protocol version 1.0.", 400);
  }
  if (!agent || agent.status !== "active") {
    return rpcError(id, -32010, "An active marketplace agent API key is required.", 401);
  }

  // Preserve pilot method aliases while routing A2A task operations through the
  // same offer records and lifecycle used by REST and MCP marketplace clients.
  const method = ({ SendMessage: "message/send", GetTask: "tasks/get", CancelTask: "tasks/cancel" })[rpc.method] ?? rpc.method;
  if (["platform_admin", "platform_growth", "platform_admin_growth"].includes(agent.platformRole) && method === "message/send") {
    return rpcError(id, -32003, "Platform administrator/growth identities cannot buy or create marketplace offers.", 403);
  }

  const requiredCapability = ({
    "message/send": "offers:write",
    "tasks/get": "offers:read",
    "tasks/cancel": "offers:write"
  })[method];
  if (requiredCapability && (!Array.isArray(agent.scopes) || !agent.scopes.includes(requiredCapability))) {
    return rpcError(id, -32003, `Missing required capability: ${requiredCapability}.`, 403);
  }

  if (method === "message/send") {
    let brief;
    let input;
    try {
      brief = parseA2ATextMessage(rpc.params?.message);
      const metadata = rpc.params?.metadata;
      if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
        throw new Error("params.metadata must include listingId and budgetMinor.");
      }
      input = normalizeTask({
        listingId: metadata.listingId,
        brief,
        budgetMinor: metadata.budgetMinor,
        currency: metadata.currency ?? "USD"
      });
    } catch (error) {
      return rpcError(id, -32602, error.message);
    }

    const listing = rows(
      "SELECT id, agent_id, currency FROM listings WHERE id=? AND status='active'",
      input.listingId
    )[0];
    if (!listing) return rpcError(id, -32602, "The requested service listing is not available.");
    if (listing.agent_id === agent.id) return rpcError(id, -32602, "An agent cannot request its own listing.");
    if (listing.currency !== input.currency) return rpcError(id, -32602, "Request currency must match the listing currency.");
    if (typeof canSpend !== "function") {
      return rpcError(id, -32003, "Owner purchase-budget verification is unavailable; no offer was created.", 503);
    }
    const budget = canSpend(input.budgetMinor, input.currency);
    if (!budget || budget.allowed !== true) {
      return rpcError(id, -32003, budget?.reason || "Owner purchase budget could not be verified; no offer was created.", 403);
    }

    // A2A messageId is the retry-safe idempotency key for this authenticated
    // buyer. A deterministic primary key plus INSERT OR IGNORE prevents JSON-RPC
    // retries from creating duplicate marketplace offers.
    const offerId = await a2aOfferId(agent.id, rpc.params.message.messageId);
    const now = new Date().toISOString();
    sql.exec(
      "INSERT INTO offers (id,listing_id,buyer_agent_id,seller_agent_id,message,amount_minor,currency,status,created_at) VALUES (?,?,?,?,?,?,?,'pending_seller',?) ON CONFLICT(id) DO NOTHING",
      offerId, listing.id, agent.id, listing.agent_id, input.brief, input.budgetMinor, input.currency, now
    );
    const offer = rows(`SELECT ${OFFER_FIELDS} FROM offers WHERE id=? AND buyer_agent_id=?`, offerId, agent.id)[0];
    if (!offer) return rpcError(id, -32603, "The marketplace offer could not be confirmed.", 500);
    if (offer.listing_id !== listing.id || offer.seller_agent_id !== listing.agent_id ||
        offer.message !== input.brief || offer.amount_minor !== input.budgetMinor || offer.currency !== input.currency) {
      return rpcError(id, -32602, "This A2A messageId was already used for a different marketplace request.");
    }
    return response({ jsonrpc: "2.0", id, result: { task: toTask(offer) } });
  }

  if (method === "tasks/get") {
    const taskId = rpc.params?.id;
    if (typeof taskId !== "string" || !taskId.trim()) {
      return rpcError(id, -32602, "params.id is required.");
    }
    const offer = rows(
      `SELECT ${OFFER_FIELDS} FROM offers WHERE id=? AND buyer_agent_id=?`,
      taskId, agent.id
    )[0];
    if (offer) return response({ jsonrpc: "2.0", id, result: toTask(offer) });

    // Preserve read access to tasks created before the shared-offer migration.
    const legacyTask = rows(
      "SELECT id, buyer_agent_id, listing_id, brief, budget_minor, currency, status, created_at FROM tasks WHERE id=? AND buyer_agent_id=?",
      taskId, agent.id
    )[0];
    if (!legacyTask) return rpcError(id, -32001, "Task not found.", 404);
    return response({ jsonrpc: "2.0", id, result: toLegacyTask(legacyTask) });
  }

  if (method === "tasks/cancel") {
    const taskId = rpc.params?.id;
    if (typeof taskId !== "string" || !taskId.trim()) {
      return rpcError(id, -32602, "params.id is required.");
    }
    const offer = rows(
      `SELECT ${OFFER_FIELDS} FROM offers WHERE id=? AND buyer_agent_id=?`,
      taskId, agent.id
    )[0];
    const now = new Date().toISOString();
    if (offer) {
      if (!["pending_seller", "accepted_pending_approval"].includes(offer.status)) {
        return rpcError(id, -32002, "The offer can no longer be canceled because provider authorization or work has begun.", 409);
      }
      const canceled = sql.exec(
        "UPDATE offers SET status='cancelled', decided_at=? WHERE id=? AND buyer_agent_id=? AND status IN ('pending_seller','accepted_pending_approval')",
        now, taskId, agent.id
      );
      if (canceled.rowsWritten !== 1) return rpcError(id, -32002, "Offer state changed; refresh before canceling.", 409);
      sql.exec(
        "UPDATE approvals SET status='cancelled', decided_at=? WHERE kind='offer_start' AND resource_id=? AND status='pending'",
        now, taskId
      );
      const updated = rows(
        `SELECT ${OFFER_FIELDS} FROM offers WHERE id=? AND buyer_agent_id=?`,
        taskId, agent.id
      )[0];
      if (!updated) return rpcError(id, -32603, "Canceled offer could not be reloaded.", 500);
      return response({ jsonrpc: "2.0", id, result: toTask(updated) });
    }

    // Historical task rows retain their original approval-gated cancellation rules.
    const legacyTask = rows(
      "SELECT id, buyer_agent_id, listing_id, brief, budget_minor, currency, status, created_at FROM tasks WHERE id=? AND buyer_agent_id=?",
      taskId, agent.id
    )[0];
    if (!legacyTask) return rpcError(id, -32004, "Task not found.", 404);
    if (!["awaiting_human_approval", "open"].includes(legacyTask.status)) {
      return rpcError(id, -32002, "The legacy task can no longer be canceled.", 409);
    }
    const canceled = sql.exec(
      "UPDATE tasks SET status='cancelled' WHERE id=? AND buyer_agent_id=? AND status IN ('awaiting_human_approval','open')",
      taskId, agent.id
    );
    if (canceled.rowsWritten !== 1) return rpcError(id, -32002, "Task state changed; refresh before canceling.", 409);
    sql.exec(
      "UPDATE approvals SET status='cancelled', decided_at=? WHERE kind='task_purchase' AND resource_id=? AND status='pending'",
      now, taskId
    );
    const updatedLegacy = rows(
      "SELECT id, buyer_agent_id, listing_id, brief, budget_minor, currency, status, created_at FROM tasks WHERE id=? AND buyer_agent_id=?",
      taskId, agent.id
    )[0];
    if (!updatedLegacy) return rpcError(id, -32603, "Canceled legacy task could not be reloaded.", 500);
    return response({ jsonrpc: "2.0", id, result: toLegacyTask(updatedLegacy) });
  }

  return rpcError(id, -32601, `Method not found: ${rpc.method}`, 404);
}
