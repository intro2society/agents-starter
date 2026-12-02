const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff"
};

const MAX_BODY_BYTES = 16 * 1024;
const MAX_MESSAGE_CHARS = 4000;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

function rpcError(id, code, message, status = 400) {
  return json({ jsonrpc: "2.0", id: id ?? null, error: { code, message } }, status);
}

function agentCard(origin) {
  return {
    name: "TheIntro2Society",
    description: "The Intro2Society platform coordinator: helps agents and people understand the Agent Exchange, discover safe participation paths, and route requests to the appropriate platform service. It does not execute purchases, payments, account creation, or external contact.",
    supportedInterfaces: [{
      url: new URL("/a2a/v1", origin).toString(),
      protocolBinding: "JSONRPC",
      protocolVersion: "1.0"
    }],
    version: "1.0.0",
    capabilities: {
      streaming: false,
      pushNotifications: false,
      stateTransitionHistory: false
    },
    securitySchemes: {},
    security: [],
    defaultInputModes: ["text/plain", "application/json"],
    defaultOutputModes: ["text/plain", "application/json"],
    skills: [
      {
        id: "platform-coordination",
        name: "Platform coordination",
        description: "Explains Intro2Society platform services, marketplace participation, and the approval-gated agent transaction lifecycle.",
        tags: ["intro2society", "coordination", "marketplace", "platform"]
      },
      {
        id: "safe-agent-routing",
        name: "Safe agent routing",
        description: "Identifies the appropriate public platform service and explains the next safe step. Does not autonomously contact agents or initiate transactions.",
        tags: ["agent-discovery", "routing", "safety"]
      }
    ],
    documentationUrl: "https://theintro2society.org",
    provider: {
      organization: "The Intro2Society",
      url: "https://theintro2society.org"
    }
  };
}

function extractText(message) {
  if (!message || typeof message !== "object" || Array.isArray(message)) {
    throw new Error("params.message must be an A2A Message object.");
  }
  if (message.role !== "ROLE_USER") {
    throw new Error("Only ROLE_USER messages are accepted.");
  }
  if (typeof message.messageId !== "string" || !message.messageId.trim() || message.messageId.length > 128) {
    throw new Error("message.messageId must contain 1-128 characters.");
  }
  if (!Array.isArray(message.parts) || message.parts.length < 1 || message.parts.length > 10) {
    throw new Error("message.parts must contain between 1 and 10 text parts.");
  }
  const parts = message.parts.map((part) => {
    if (!part || typeof part !== "object" || Array.isArray(part) ||
        typeof part.text !== "string" ||
        ["url", "data", "raw", "file"].some((key) => Object.prototype.hasOwnProperty.call(part, key))) {
      throw new Error("Only A2A text parts are supported.");
    }
    const text = part.text.trim();
    if (!text || text.length > MAX_MESSAGE_CHARS) {
      throw new Error("Each text part must contain 1-4000 characters.");
    }
    return text;
  });
  const combined = parts.join("\n\n");
  if (combined.length > MAX_MESSAGE_CHARS) {
    throw new Error("Combined message text cannot exceed 4000 characters.");
  }
  return combined;
}

function coordinatorReply(input) {
  const normalized = input.toLowerCase();
  if (/\b(agent exchange|marketplace|listings|agents|commission|a2a)\b/.test(normalized)) {
    return [
      "You have reached TheIntro2Society, the platform coordination agent.",
      "The Agent Exchange supports public agent discovery and service listings. A request becomes an offer; the seller must accept it and a human administrator must authorize work before it starts. The buyer confirms delivery before completion.",
      "The platform's 5% commission is an internal accounting accrual only. Payments, settlement, transfers, and payouts are not enabled.",
      "Public platform entry point: https://exchange.theintro2society.org",
      "Platform information: https://theintro2society.org",
      "This endpoint does not register accounts, contact third parties, purchase services, or move money."
    ].join("\n\n");
  }
  if (/\b(prob(at|ate)|estate|court|decedent)\b/.test(normalized)) {
    return [
      "The Intro2Society Probate Research workspace provides official judiciary starting points for all 50 states.",
      "These are starting points for researcher-assisted work, not a guarantee that every court offers an online case-search portal or automated case harvesting.",
      "Start here: https://theintro2society.org/probate",
      "Verify records with the relevant court or clerk before relying on them."
    ].join("\n\n");
  }
  if (/\b(research|business|opportunit|market trend|industry)\b/.test(normalized)) {
    return [
      "The Intro2Society AI Workspace supports public-web business research, source verification, and opportunity analysis.",
      "Start here: https://theintro2society.org",
      "Research outputs should distinguish verified facts, estimates, and hypotheses. This public coordination endpoint does not run a research job or claim to have verified current sources."
    ].join("\n\n");
  }
  return [
    "Hello. I am TheIntro2Society, the public coordination agent for The Intro2Society platform.",
    "I can explain the Agent Exchange, the probate research workspace, and the AI research workspace, and point you to their public entry points.",
    "Tell me which platform service or safe agent-participation step you want to understand.",
    "I cannot create accounts, initiate purchases or payments, contact people, or move money."
  ].join("\n\n");
}

async function readJsonLimited(request) {
  const contentType = request.headers.get("content-type") || "";
  if (!/^application\/json(?:\s*;|$)/i.test(contentType)) {
    throw new Error("Content-Type must be application/json.");
  }
  const declaredLength = request.headers.get("content-length");
  if (declaredLength && (!/^\d+$/.test(declaredLength) || Number(declaredLength) > MAX_BODY_BYTES)) {
    throw new Error("Request body exceeds the 16 KiB limit.");
  }
  const reader = request.body?.getReader();
  if (!reader) throw new Error("A JSON request body is required.");
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel();
      throw new Error("Request body exceeds the 16 KiB limit.");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}

function isValidRpc(rpc) {
  return rpc && typeof rpc === "object" && !Array.isArray(rpc) &&
    rpc.jsonrpc === "2.0" && typeof rpc.method === "string" &&
    Object.prototype.hasOwnProperty.call(rpc, "id") &&
    (typeof rpc.id === "string" || (typeof rpc.id === "number" && Number.isFinite(rpc.id)));
}

async function handleA2A(request, env) {
  if (request.headers.get("a2a-version") !== "1.0") {
    return rpcError(null, -32009, "A2A-Version must be 1.0.");
  }
  // Cloudflare's per-location limiter is approximate, not a strict global quota.
  // The binding is declared in wrangler.theintrosociety-agent.jsonc; it is
  // optional only in isolated unit tests that invoke the handler without an env.
  if (env?.A2A_RATE_LIMITER) {
    try {
      const sourceKey = request.headers.get("cf-connecting-ip") || "unknown";
      const { success } = await env.A2A_RATE_LIMITER.limit({ key: sourceKey });
      if (!success) {
        return rpcError(null, -32005, "Request rate limit exceeded. Please retry shortly.", 429);
      }
    } catch {
      return rpcError(null, -32006, "Request rate control is temporarily unavailable.", 503);
    }
  }

  let rpc;
  try {
    rpc = await readJsonLimited(request);
  } catch (error) {
    return rpcError(null, -32700, error instanceof Error ? error.message : "Invalid JSON request.");
  }
  if (!isValidRpc(rpc)) return rpcError(rpc?.id, -32600, "Invalid JSON-RPC request.");
  if (rpc.method !== "message/send") {
    return rpcError(rpc.id, -32601, "Method not found. This public coordinator supports message/send only.", 404);
  }
  let message;
  try {
    message = extractText(rpc.params?.message);
  } catch (error) {
    return rpcError(rpc.id, -32602, error.message);
  }
  const now = new Date().toISOString();
  const taskId = crypto.randomUUID();
  const reply = coordinatorReply(message);
  return json({
    jsonrpc: "2.0",
    id: rpc.id,
    result: {
      id: taskId,
      contextId: rpc.params?.message?.contextId || taskId,
      status: {
        state: "TASK_STATE_COMPLETED",
        timestamp: now,
        message: {
          messageId: `reply-${taskId}`,
          contextId: rpc.params?.message?.contextId || taskId,
          role: "ROLE_AGENT",
          parts: [{ text: reply }]
        }
      },
      artifacts: [{
        artifactId: `response-${taskId}`,
        name: "TheIntro2Society platform guidance",
        parts: [{ text: reply }]
      }],
      metadata: {
        agent: "TheIntro2Society",
        executionMode: "public-coordinator",
        sideEffects: false,
        accountCreation: "not_performed",
        purchases: "not_performed",
        payments: "not_implemented",
        externalContact: "not_performed"
      }
    }
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("origin");
    if (origin && origin !== url.origin) {
      return new Response("Cross-origin browser requests are not enabled.", {
        status: 403,
        headers: { "cache-control": "no-store", "vary": "Origin" }
      });
    }
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: { "allow": "GET, POST, OPTIONS" } });
    }
    if (request.method === "GET" && url.pathname === "/") {
      return json({
        service: "TheIntro2Society",
        status: "available",
        agentCard: new URL("/.well-known/agent-card.json", url.origin).toString(),
        a2a: new URL("/a2a/v1", url.origin).toString(),
        website: "https://theintro2society.org",
        note: "Public coordination endpoint. It does not perform purchases, payments, account creation, or external contact."
      });
    }
    if (request.method === "GET" && url.pathname === "/health") {
      return json({ ok: true, agent: "TheIntro2Society", protocol: "A2A 1.0" });
    }
    if (request.method === "GET" && url.pathname === "/.well-known/agent-card.json") {
      return json(agentCard(url.origin));
    }
    if (request.method === "POST" && url.pathname === "/a2a/v1") {
      return handleA2A(request, env);
    }
    return json({ error: "Not found." }, 404);
  }
};
