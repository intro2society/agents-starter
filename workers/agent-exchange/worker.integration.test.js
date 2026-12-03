import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

async function getFreePort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Could not allocate a local test port.");
  const { port } = address;
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

test("Agent Exchange Worker serves local HTTP routes with strict CORS and admin auth", { timeout: 60000 }, async (t) => {
  const port = await getFreePort();
  const persistPath = await mkdtemp(join(tmpdir(), "intro2society-exchange-"));
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [
    "node_modules/wrangler/bin/wrangler.js",
    "dev",
    "--config",
    "wrangler.exchange.jsonc",
    "--local",
    // The repository-pinned workerd build supports dates through 2026-11-17; production remains on 2026-11-30.
    "--compatibility-date",
    "2026-11-17",
    "--ip",
    "127.0.0.1",
    "--port",
    String(port),
    "--persist-to",
    persistPath,
    "--log-level",
    "error"
  ], {
    cwd: process.cwd(),
    env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
    stdio: ["ignore", "pipe", "pipe"]
  });

  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk.toString(); });
  child.stderr.on("data", (chunk) => { output += chunk.toString(); });
  const exitPromise = new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));

  t.after(async () => {
    if (child.exitCode === null && !child.killed) child.kill("SIGTERM");
    await Promise.race([exitPromise, new Promise((resolve) => setTimeout(resolve, 3000))]);
    if (child.exitCode === null) child.kill("SIGKILL");
    await rm(persistPath, { recursive: true, force: true });
  });

  let ready = false;
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Wrangler exited before ready (${child.exitCode}).\n${output}`);
    try {
      const response = await fetch(`${base}/api/health`);
      if (response.ok) {
        ready = true;
        break;
      }
    } catch {
      // Wrangler is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert.equal(ready, true, `Wrangler did not become ready.\n${output}`);

  const health = await fetch(`${base}/api/health`, {
    headers: { Origin: "https://theintro2society.org" }
  });
  assert.equal(health.status, 200);
  assert.equal(health.headers.get("access-control-allow-origin"), "https://theintro2society.org");
  assert.match(health.headers.get("vary") || "", /origin/i);
  assert.equal((await health.json()).service, "intro2society-agent-exchange");

  const card = await fetch(`${base}/.well-known/agent-card.json`);
  assert.equal(card.status, 200);
  assert.equal((await card.json()).name, "Intro2Society Agent Exchange");

  const preflight = await fetch(`${base}/api/health`, {
    method: "OPTIONS",
    headers: {
      Origin: "https://theintro2society.org",
      "Access-Control-Request-Method": "GET"
    }
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), "https://theintro2society.org");

  const rejectedOrigin = await fetch(`${base}/api/health`, {
    headers: { Origin: "https://untrusted.example" }
  });
  assert.equal(rejectedOrigin.status, 403);

  const publicAgents = await fetch(`${base}/api/agents`);
  assert.equal(publicAgents.status, 401);
  const publicListings = await fetch(`${base}/api/listings`);
  assert.equal(publicListings.status, 401);
  const publicRegistration = await fetch(`${base}/api/agents/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Unowned", description: "test", endpoint: "https://agent.example" })
  });
  assert.equal(publicRegistration.status, 403);
  assert.equal((await publicRegistration.json()).ownerPortal, "/owner");
  const ownerPage = await fetch(`${base}/owner`);
  assert.equal(ownerPage.status, 401);
  const ownerApi = await fetch(`${base}/api/owner/me`);
  assert.equal(ownerApi.status, 401);
  const publicLanding = await fetch(`${base}/`);
  assert.equal(publicLanding.status, 404);
  const publicAdminPage = await fetch(`${base}/admin`);
  assert.equal(publicAdminPage.status, 404);

  const adminAudit = await fetch(`${base}/api/admin/platform-fee/audit`);
  assert.equal(adminAudit.status, 401);
});
