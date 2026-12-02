import assert from "node:assert/strict";
import test from "node:test";
import { readJsonBody } from "./requestGuards.js";

test("parses valid JSON within the configured byte limit", async () => {
  const request = new Request("https://example.test/api", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "hello" }] })
  });
  const result = await readJsonBody(request, 1024);
  assert.equal(result.ok, true);
  assert.equal(result.value.messages[0].content, "hello");
});

test("rejects a declared oversized body before reading it", async () => {
  const request = new Request("https://example.test/api", {
    method: "POST",
    headers: { "content-length": "5000" },
    body: "{}"
  });
  const result = await readJsonBody(request, 100);
  assert.deepEqual(result, { ok: false, status: 413, error: "Request body is too large." });
});

test("rejects an oversized streamed body even without a content-length header", async () => {
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("x".repeat(80)));
      controller.enqueue(new TextEncoder().encode("y".repeat(80)));
      controller.close();
    }
  });
  const request = new Request("https://example.test/api", { method: "POST", body, duplex: "half" });
  const result = await readJsonBody(request, 100);
  assert.equal(result.ok, false);
  assert.equal(result.status, 413);
});

test("rejects malformed JSON", async () => {
  const request = new Request("https://example.test/api", { method: "POST", body: "{" });
  const result = await readJsonBody(request, 100);
  assert.deepEqual(result, { ok: false, status: 400, error: "Invalid JSON." });
});

test("rejects an empty request body", async () => {
  const request = new Request("https://example.test/api", { method: "POST" });
  const result = await readJsonBody(request, 100);
  assert.equal(result.ok, false);
  assert.equal(result.status, 400);
});

test("rejects invalid byte limits", async () => {
  const request = new Request("https://example.test/api", { method: "POST", body: "{}" });
  await assert.rejects(() => readJsonBody(request, 0), /positive safe integer/);
});


test("identifies unauthenticated legacy workflow demo routes for fail-closed handling", async () => {
  const { isLegacyWorkflowRoute } = await import("./requestGuards.js");
  for (const path of [
    "/api/workflow/start",
    "/api/workflow/status/workflow-123",
    "/api/workflow/event/workflow-123",
    "/ws"
  ]) {
    assert.equal(isLegacyWorkflowRoute(path), true, path);
  }
  for (const path of ["/api/chat", "/v1/chat/completions", "/api/chief-of-staff/tasks", "/api/workflow"]) {
    assert.equal(isLegacyWorkflowRoute(path), false, path);
  }
});
