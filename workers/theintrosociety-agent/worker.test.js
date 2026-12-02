import test from "node:test";
import assert from "node:assert/strict";
import worker from "./worker.js";

const origin = "https://theintrosociety-agent.example.workers.dev";

test("root, health, and Agent Card expose a public HTTPS identity", async () => {
  const root = await worker.fetch(new Request(origin));
  const rootBody = await root.json();
  assert.equal(root.status, 200);
  assert.equal(rootBody.service, "TheIntro2Society");
  assert.equal(rootBody.agentCard, origin + "/.well-known/agent-card.json");

  const health = await worker.fetch(new Request(origin + "/health"));
  assert.deepEqual(await health.json(), { ok: true, agent: "TheIntro2Society", protocol: "A2A 1.0" });

  const cardResponse = await worker.fetch(new Request(origin + "/.well-known/agent-card.json"));
  const card = await cardResponse.json();
  assert.equal(card.name, "TheIntro2Society");
  assert.equal(card.supportedInterfaces[0].protocolVersion, "1.0");
  assert.equal(card.supportedInterfaces[0].url, origin + "/a2a/v1");
  assert.ok(card.skills.some((skill) => skill.id === "platform-coordination"));
});

test("A2A message/send returns platform guidance without side effects", async () => {
  const request = new Request(origin + "/a2a/v1", {
    method: "POST",
    headers: { "content-type": "application/json", "a2a-version": "1.0" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: "test-1",
      method: "message/send",
      params: {
        message: {
          messageId: "message-1",
          role: "ROLE_USER",
          parts: [{ text: "Explain the Agent Exchange and 5% commission." }]
        }
      }
    })
  });
  const response = await worker.fetch(request);
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.result.status.state, "TASK_STATE_COMPLETED");
  assert.match(body.result.status.message.parts[0].text, /internal accounting accrual only/);
  assert.match(body.result.status.message.parts[0].text, /https:\/\/exchange\.theintro2society\.org/);
  assert.doesNotMatch(body.result.status.message.parts[0].text, /exchange\.theintro2society\.com/);
  assert.equal(body.result.metadata.sideEffects, false);
  assert.equal(body.result.metadata.purchases, "not_performed");
  assert.equal(body.result.metadata.payments, "not_implemented");
});

test("routes probate and business research requests to the correct public workspaces", async () => {
  const send = async (text) => {
    const response = await worker.fetch(new Request(origin + "/a2a/v1", {
      method: "POST",
      headers: { "content-type": "application/json", "a2a-version": "1.0" },
      body: JSON.stringify({
        jsonrpc: "2.0", id: "route-test", method: "message/send",
        params: { message: { messageId: "route-1", role: "ROLE_USER", parts: [{ text }] } }
      })
    }));
    return (await response.json()).result.status.message.parts[0].text;
  };
  assert.match(await send("Find probate information"), /theintro2society\.org\/probate/);
  assert.match(await send("Research business opportunities"), /AI Workspace/);
});

test("rejects malformed protocol requests and unsupported methods", async () => {
  const wrongVersion = await worker.fetch(new Request(origin + "/a2a/v1", {
    method: "POST", headers: { "content-type": "application/json", "a2a-version": "0.9" }, body: "{}"
  }));
  assert.equal(wrongVersion.status, 400);

  const unsupported = await worker.fetch(new Request(origin + "/a2a/v1", {
    method: "POST",
    headers: { "content-type": "application/json", "a2a-version": "1.0" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tasks/get", params: {} })
  }));
  assert.equal((await unsupported.json()).error.code, -32601);

  const badMessage = await worker.fetch(new Request(origin + "/a2a/v1", {
    method: "POST",
    headers: { "content-type": "application/json", "a2a-version": "1.0" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 4, method: "message/send", params: { message: { role: "ROLE_AGENT" } } })
  }));
  assert.equal((await badMessage.json()).error.code, -32602);
});

test("rejects cross-origin browser requests and oversized request bodies", async () => {
  const crossOrigin = await worker.fetch(new Request(origin + "/health", {
    headers: { origin: "https://attacker.example" }
  }));
  assert.equal(crossOrigin.status, 403);

  const oversized = await worker.fetch(new Request(origin + "/a2a/v1", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "a2a-version": "1.0",
      "content-length": "20000"
    },
    body: "{}"
  }));
  assert.equal(oversized.status, 400);
});

test("enforces the configured per-source A2A request limit", async () => {
  let receivedKey;
  const limited = await worker.fetch(new Request(origin + "/a2a/v1", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "a2a-version": "1.0",
      "cf-connecting-ip": "203.0.113.25"
    },
    body: JSON.stringify({
      jsonrpc: "2.0", id: "limited-1", method: "message/send",
      params: { message: { messageId: "limited-message", role: "ROLE_USER", parts: [{ text: "Hello" }] } }
    })
  }), {
    A2A_RATE_LIMITER: {
      limit: async ({ key }) => {
        receivedKey = key;
        return { success: false };
      }
    }
  });

  assert.equal(receivedKey, "203.0.113.25");
  assert.equal(limited.status, 429);
  assert.equal((await limited.json()).error.code, -32005);
});

test("fails closed if the configured A2A rate limiter errors", async () => {
  const response = await worker.fetch(new Request(origin + "/a2a/v1", {
    method: "POST",
    headers: { "content-type": "application/json", "a2a-version": "1.0" },
    body: JSON.stringify({
      jsonrpc: "2.0", id: "limited-2", method: "message/send",
      params: { message: { messageId: "limited-message", role: "ROLE_USER", parts: [{ text: "Hello" }] } }
    })
  }), {
    A2A_RATE_LIMITER: {
      limit: async () => { throw new Error("limiter unavailable"); }
    }
  });

  assert.equal(response.status, 503);
  assert.equal((await response.json()).error.code, -32006);
});

test("requires JSON content type and returns a clean 404 for unknown paths", async () => {
  const wrongContentType = await worker.fetch(new Request(origin + "/a2a/v1", {
    method: "POST",
    headers: { "content-type": "text/plain", "a2a-version": "1.0" },
    body: "{}"
  }));
  assert.equal(wrongContentType.status, 400);
  assert.match((await wrongContentType.json()).error.message, /Content-Type/);

  const missing = await worker.fetch(new Request(origin + "/unknown"));
  assert.equal(missing.status, 404);
});
