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
  if (status === "awaiting_human_approval" || status === "open") return "TASK_STATE_SUBMITTED";
  if (status === "completed") return "TASK_STATE_COMPLETED";
  if (status === "cancelled") return "TASK_STATE_CANCELED";
  if (status === "rejected") return "TASK_STATE_REJECTED";
  if (status === "failed") return "TASK_STATE_FAILED";
  return "TASK_STATE_WORKING";
}

function toTask(row) {
  const state = taskState(row.status);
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
        parts: [{
          text: row.status === "awaiting_human_approval"
            ? "Your request is queued for human approval. No work or payment has started."
            : state === "TASK_STATE_SUBMITTED"
              ? "Your request was approved for marketplace processing. A provider has not yet been assigned."
              : `Marketplace request status: ${state}.`
        }]
      }
    },
    history: [{
      messageId: `request-${row.id}`,
      contextId: row.id,
      role: "ROLE_USER",
      parts: [{ text: row.brief }]
    }],
    metadata: row.metadata ?? {}
  };
}

export async function handleA2A(request, { agent, rows, sql, makeId, normalizeTask }) {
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

  // Use the A2A 1.0 JSON-RPC method names. Keep the original pilot aliases
  // temporarily so already-integrated clients are not broken.
  const method = ({ SendMessage: "message/send", GetTask: "tasks/get", CancelTask: "tasks/cancel" })[rpc.method] ?? rpc.method;

  const requiredCapability = ({
    "message/send": "tasks:request",
    "tasks/get": "tasks:read",
    "tasks/cancel": "tasks:cancel"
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

    const taskId = makeId();
    const approvalId = makeId();
    const now = new Date().toISOString();
    sql.exec(
      "INSERT INTO tasks (id,buyer_agent_id,listing_id,brief,budget_minor,currency,status,created_at) VALUES (?,?,?,?,?,?,'awaiting_human_approval',?)",
      taskId, agent.id, listing.id, input.brief, input.budgetMinor, input.currency, now
    );
    sql.exec(
      "INSERT INTO approvals (id,kind,resource_id,requested_by,status,created_at) VALUES (?,'task_purchase',?,?,'pending',?)",
      approvalId, taskId, agent.id, now
    );
    const task = toTask({
      id: taskId, status: "awaiting_human_approval", created_at: now, brief: input.brief
    });
    task.metadata = { approvalId, paymentStatus: "not_started" };
    return response({ jsonrpc: "2.0", id, result: { task } });
  }

  if (method === "tasks/get") {
    const taskId = rpc.params?.id;
    if (typeof taskId !== "string" || !taskId.trim()) {
      return rpcError(id, -32602, "params.id is required.");
    }
    const task = rows(
      "SELECT id, brief, status, created_at FROM tasks WHERE id=? AND buyer_agent_id=?",
      taskId, agent.id
    )[0];
    if (!task) return rpcError(id, -32001, "Task not found.", 404);
    return response({ jsonrpc: "2.0", id, result: toTask(task) });
  }

  if (method === "tasks/cancel") {
    const taskId = rpc.params?.id;
    if (typeof taskId !== "string" || !taskId.trim()) {
      return rpcError(id, -32602, "params.id is required.");
    }
    const task = rows(
      "SELECT id, status FROM tasks WHERE id=? AND buyer_agent_id=?",
      taskId, agent.id
    )[0];
    if (!task) return rpcError(id, -32004, "Task not found.", 404);
    if (!["awaiting_human_approval", "open"].includes(task.status)) {
      return rpcError(id, -32002, "Task can no longer be canceled.", 400);
    }
    const canceled = sql.exec("UPDATE tasks SET status='cancelled' WHERE id=? AND buyer_agent_id=? AND status IN ('awaiting_human_approval', 'open')", taskId, agent.id);
    if (canceled.rowsWritten !== 1) return rpcError(id, -32002, "Task state changed; refresh before canceling.", 400);
    sql.exec(
      "UPDATE approvals SET status='cancelled', decided_at=? WHERE kind='task_purchase' AND resource_id=? AND status='pending'",
      new Date().toISOString(), taskId
    );
    const updated = rows(
      "SELECT id, brief, status, created_at FROM tasks WHERE id=? AND buyer_agent_id=?",
      taskId, agent.id
    )[0];
    return response({ jsonrpc: "2.0", id, result: toTask(updated) });
  }

  return rpcError(id, -32601, `Method not found: ${rpc.method}`, 404);
}
