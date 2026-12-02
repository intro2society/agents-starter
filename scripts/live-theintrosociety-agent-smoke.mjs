const base = "https://theintrosociety-agent.intro2society.workers.dev";

async function requestJson(path, init = {}) {
  const response = await fetch(base + path, {
    ...init,
    headers: { Accept: "application/json", ...(init.headers ?? {}) },
    signal: AbortSignal.timeout(15000)
  });
  const text = await response.text();
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new Error(path + " returned non-JSON HTTP " + response.status);
  }
  if (!response.ok) {
    throw new Error(path + " returned HTTP " + response.status);
  }
  return payload;
}

const root = await requestJson("/");
if (root.service !== "TheIntro2Society" || root.status !== "available") {
  throw new Error("Public root did not identify TheIntro2Society as available");
}

const health = await requestJson("/health");
if (health.ok !== true || health.agent !== "TheIntro2Society" || health.protocol !== "A2A 1.0") {
  throw new Error("Public health endpoint did not confirm A2A 1.0 readiness");
}

const card = await requestJson("/.well-known/agent-card.json");
if (card.name !== "TheIntro2Society" ||
    card.supportedInterfaces?.[0]?.protocolVersion !== "1.0" ||
    card.supportedInterfaces?.[0]?.url !== root.a2a) {
  throw new Error("Public Agent Card did not match the discovered A2A endpoint");
}

const response = await requestJson("/a2a/v1", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "A2A-Version": "1.0"
  },
  body: JSON.stringify({
    jsonrpc: "2.0",
    id: "intro2society-live-smoke",
    method: "message/send",
    params: {
      message: {
        messageId: "intro2society-live-smoke-message",
        role: "ROLE_USER",
        parts: [{ text: "Explain the Agent Exchange and its 5% commission." }]
      }
    }
  })
});

const result = response.result;
const reply = result?.status?.message?.parts?.map((part) => part.text ?? "").join("\n") ?? "";
if (response.id !== "intro2society-live-smoke" ||
    result?.status?.state !== "TASK_STATE_COMPLETED" ||
    !reply.includes("internal accounting accrual only") ||
    result?.metadata?.sideEffects !== false ||
    result?.metadata?.purchases !== "not_performed" ||
    result?.metadata?.payments !== "not_implemented" ||
    result?.metadata?.externalContact !== "not_performed") {
  throw new Error("Live A2A response failed its completion or no-side-effects checks");
}

console.log(JSON.stringify({
  result: "PASS",
  endpoint: new URL(base).hostname,
  agent: card.name,
  protocol: health.protocol,
  root: "healthy",
  health: "healthy",
  agentCard: "valid",
  messageSend: "completed",
  sideEffects: false,
  purchases: "not_performed",
  payments: "not_implemented",
  externalContact: "not_performed"
}, null, 2));
