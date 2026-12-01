import { registerHooks } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import assert from "node:assert/strict";

// Only the runtime base class is substituted; requests execute the real Worker and SQLite queries.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "cloudflare:workers") {
      return {
        url: "data:text/javascript,export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }",
        shortCircuit: true
      };
    }
    return nextResolve(specifier, context);
  }
});
const { AgentExchangeDirectory } = await import("./worker.js");

function harness(db = new DatabaseSync(":memory:")) {
  const sql = {
    exec(query, ...params) {
      const statement = db.prepare(query);
      if (statement.columns().length) {
        const rows = statement.all(...params);
        return { toArray: () => rows, rowsWritten: 0 };
      }
      const result = statement.run(...params);
      return { toArray: () => [], rowsWritten: Number(result.changes) };
    }
  };
  const storage = {
    sql,
    transactionSync(callback) {
      db.exec("BEGIN");
      try {
        const result = callback();
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    }
  };
  const ctx = { storage, blockConcurrencyWhile: (callback) => callback() };
  return {
    db,
    sql,
    directory: new AgentExchangeDirectory(ctx, {
      ADMIN_API_TOKEN: "test-admin"
    })
  };
}

async function request(directory, path, { token, method = "GET", body } = {}) {
  const headers = {};
  if (token) headers.authorization = "Bearer " + token;
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await directory.fetch(
    new Request(`https://exchange.example${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body)
    })
  );
  return { status: response.status, body: await response.json() };
}

async function register(directory, name) {
  const result = await request(directory, "/api/agents/register", {
    method: "POST",
    body: {
      name,
      description: "Test agent",
      endpoint: "https://example.com/agent",
      skills: []
    }
  });
  assert.equal(result.status, 201);
  return { id: result.body.agent.id, token: result.body.apiKey };
}

async function approve(directory, agent) {
  assert.equal(
    (
      await request(directory, `/api/admin/agents/${agent.id}/approve`, {
        method: "POST",
        token: "test-admin"
      })
    ).status,
    200
  );
}

function credential(sql, id) {
  return sql
    .exec("SELECT * FROM agent_credentials WHERE agent_id=?", id)
    .toArray()[0];
}

async function rotate(directory, token) {
  return request(directory, "/api/agents/credentials/rotate", {
    method: "POST",
    token
  });
}

test("Worker buying routes enforce admin, dedicated credential, and default kill switch", async () => {
  const { directory, sql } = harness();
  const agent = await register(directory, "Buyer");
  await approve(directory, agent);
  const post = (path, body, token) =>
    request(directory, path, { method: "POST", body, token });
  const policy = {
    agentId: agent.id,
    spendEnabled: true,
    perItemMinor: 1000,
    dailyMinor: 2000,
    monthlyMinor: 3000,
    categories: ["collectibles"],
    currencies: ["USD"]
  };
  assert.equal((await post("/api/admin/buying/policy", policy)).status, 401);
  assert.equal(
    (await post("/api/admin/buying/policy", policy, agent.token)).status,
    401
  );
  assert.equal(
    (await post("/api/admin/buying/policy", policy, "test-admin")).status,
    200
  );
  assert.equal(
    (
      await post(
        "/api/admin/buying/activation",
        {
          agentId: agent.id,
          activated: true
        },
        "test-admin"
      )
    ).status,
    200
  );
  const issued = await post(
    "/api/admin/buying/credentials",
    {
      agentId: agent.id,
      expiresAt: new Date(Date.now() + 86400000).toISOString(),
      scopes: ["buying:intents:create"]
    },
    "test-admin"
  );
  assert.equal(issued.status, 200);
  const now = Date.now();
  const today = new Date(now);
  const midnight = Date.UTC(
    today.getUTCFullYear(),
    today.getUTCMonth(),
    today.getUTCDate() + 1
  );
  const intent = {
    idempotencyKey: "test-intent",
    itemId: "item-1",
    category: "collectibles",
    currency: "USD",
    maxTotalMinor: 1000,
    expiresAt: new Date(Math.min(now + 600000, midnight - 1)).toISOString(),
    proposal: {
      purpose: "resale",
      itemId: "item-1",
      currency: "USD",
      purchasePriceMinor: 1000,
      expectedHoldingDays: 10,
      comparableSales: [2000, 2100, 2200].map((salePriceMinor, i) => ({
        completed: true,
        salePriceMinor,
        soldAt: new Date(now - 86400000).toISOString(),
        evidenceUrl: `https://market.example/${i}`
      }))
    }
  };
  const disabled = await post(
    "/api/buying/intents",
    intent,
    issued.body.apiKey
  );
  assert.equal(disabled.status, 403);
  assert.equal(disabled.body.error, "Buying is disabled.");
  assert.equal(
    (
      await post(
        "/api/admin/buying/kill-switch",
        { killed: false },
        "test-admin"
      )
    ).status,
    200
  );
  const marketplace = await post("/api/buying/intents", intent, agent.token);
  assert.equal(marketplace.status, 403);
  assert.equal(marketplace.body.error, "Active buying credential required.");
  const created = await post("/api/buying/intents", intent, issued.body.apiKey);
  assert.equal(created.status, 201);
  assert.equal(created.body.execution, "disabled");
  assert.equal(
    sql.exec("SELECT COUNT(*) AS count FROM buying_intents").toArray()[0].count,
    1
  );
});

test("agent names do not grant admin authority; messages and offers enforce ownership", async () => {
  const { directory } = harness();
  const cream = await register(directory, "CREAMMsoda116");
  const intro = await register(directory, "TheIntro2Society");
  const outsider = await register(directory, "Outsider");
  for (const agent of [cream, intro, outsider]) await approve(directory, agent);
  for (const agent of [cream, intro]) {
    for (const path of [
      "/api/admin/commissions",
      "/api/admin/approvals",
      "/api/admin/federation/hosts"
    ]) {
      assert.equal(
        (await request(directory, path, { token: agent.token })).status,
        401
      );
    }
    assert.equal(
      (
        await request(directory, "/api/admin/approvals/nonexistent/approve", {
          method: "POST",
          token: agent.token
        })
      ).status,
      401
    );
  }
  const message = await request(directory, "/api/messages", {
    method: "POST",
    token: cream.token,
    body: { recipientAgentId: intro.id, body: "Private message" }
  });
  assert.equal(message.status, 201);
  const markRead = (token) =>
    request(directory, `/api/messages/${message.body.message.id}/read`, {
      method: "POST",
      token
    });
  assert.equal((await markRead(outsider.token)).body.markedRead, false);
  assert.equal(
    (await request(directory, "/api/inbox/messages", { token: outsider.token }))
      .body.messages.length,
    0
  );
  assert.equal((await markRead(intro.token)).body.markedRead, true);

  const listing = await request(directory, "/api/listings", {
    method: "POST",
    token: intro.token,
    body: {
      title: "Test",
      description: "Service",
      priceMinor: 1000,
      currency: "USD"
    }
  });
  assert.equal(listing.status, 201);
  const offer = await request(directory, "/api/offers", {
    method: "POST",
    token: cream.token,
    body: {
      listingId: listing.body.listing.id,
      message: "Offer",
      amountMinor: 1000,
      currency: "USD"
    }
  });
  assert.equal(offer.status, 201);
  const accept = (token) =>
    request(directory, `/api/offers/${offer.body.offer.id}/accept`, {
      method: "POST",
      token
    });
  assert.equal((await accept(outsider.token)).status, 404);
  assert.equal((await accept(cream.token)).status, 404);
  assert.equal(
    (await request(directory, "/api/inbox/offers", { token: outsider.token }))
      .body.offers.length,
    0
  );
  assert.equal((await accept(intro.token)).status, 202);
});

test("REST registration, approval, capabilities and inbox are isolated between agents", async () => {
  const { directory, sql } = harness();
  const alice = await register(directory, "Alice");
  const bob = await register(directory, "Bob");
  assert.equal(
    (await request(directory, "/api/me", { token: alice.token })).body.status,
    "pending"
  );
  assert.equal(
    (await request(directory, "/api/inbox/messages", { token: alice.token }))
      .status,
    403
  );
  await approve(directory, alice);
  await approve(directory, bob);
  assert.equal(
    (
      await request(directory, "/api/messages", {
        method: "POST",
        token: alice.token,
        body: { recipientAgentId: bob.id, body: "hello" }
      })
    ).status,
    201
  );
  assert.equal(
    (await request(directory, "/api/inbox/messages", { token: bob.token })).body
      .messages.length,
    1
  );
  assert.equal(
    (await request(directory, "/api/inbox/messages", { token: alice.token }))
      .body.messages.length,
    0
  );
  sql.exec(
    "UPDATE agent_credentials SET scopes_json=? WHERE agent_id=?",
    JSON.stringify(["messaging:read"]),
    bob.id
  );
  assert.equal(
    (
      await request(directory, "/api/messages", {
        method: "POST",
        token: bob.token,
        body: { recipientAgentId: alice.id, body: "blocked" }
      })
    ).status,
    403
  );
  assert.equal(
    sql
      .exec(
        "SELECT action FROM agent_credential_audit WHERE agent_id=?",
        alice.id
      )
      .toArray()[0].action,
    "created"
  );
});

test("authentication fails closed for expired or malformed expiry and scopes", async () => {
  const { directory, sql } = harness();
  const agent = await register(directory, "Expiry");
  await approve(directory, agent);
  for (const expiry of ["", "not-a-date", "2000-01-01T00:00:00.000Z"]) {
    sql.exec(
      "UPDATE agent_credentials SET expires_at=? WHERE agent_id=?",
      expiry,
      agent.id
    );
    assert.equal(
      (await request(directory, "/api/me", { token: agent.token })).status,
      401
    );
    assert.equal((await rotate(directory, agent.token)).status, 401);
  }
  sql.exec(
    "UPDATE agent_credentials SET expires_at=NULL, scopes_json='{}' WHERE agent_id=?",
    agent.id
  );
  assert.equal(
    (await request(directory, "/api/me", { token: agent.token })).status,
    401
  );
});

test("rotation preserves expiry and scopes, revokes old key, audits both sides and survives restart", async () => {
  const h = harness();
  const agent = await register(h.directory, "Rotate");
  await approve(h.directory, agent);
  const old = credential(h.sql, agent.id);
  const expiry = "2099-01-01T00:00:00.000Z";
  h.sql.exec(
    "UPDATE agent_credentials SET expires_at=?, scopes_json=? WHERE id=?",
    expiry,
    '["messaging:read"]',
    old.id
  );
  const rotated = await rotate(h.directory, agent.token);
  assert.equal(rotated.status, 200);
  assert.deepEqual(rotated.body.scopes, ["messaging:read"]);
  assert.equal(rotated.body.expiresAt, expiry);
  assert.equal(
    (await request(h.directory, "/api/me", { token: agent.token })).status,
    401
  );
  assert.equal(
    (await request(h.directory, "/api/me", { token: rotated.body.apiKey }))
      .status,
    200
  );
  assert.equal(
    (
      await request(h.directory, "/api/messages", {
        method: "POST",
        token: rotated.body.apiKey,
        body: {}
      })
    ).status,
    403
  );
  assert.deepEqual(
    h.sql
      .exec(
        "SELECT credential_id, action FROM agent_credential_audit WHERE agent_id=? ORDER BY rowid",
        agent.id
      )
      .toArray()
      .map((r) => [r.credential_id, r.action]),
    [
      [old.id, "created"],
      [old.id, "revoked"],
      [rotated.body.credentialId, "rotated"]
    ]
  );
  const restarted = harness(h.db);
  assert.equal(
    (await request(restarted.directory, "/api/me", { token: agent.token }))
      .status,
    401
  );
  assert.equal(
    (
      await request(restarted.directory, "/api/me", {
        token: rotated.body.apiKey
      })
    ).status,
    200
  );
});

test("agent revocation is isolated, rejects self-revoke, and rechecks authorization after body parsing", async () => {
  const h = harness();
  const alice = await register(h.directory, "Alice");
  const bob = await register(h.directory, "Bob");
  await approve(h.directory, alice);
  await approve(h.directory, bob);
  const aliceId = credential(h.sql, alice.id).id;
  const bobId = credential(h.sql, bob.id).id;
  const revoke = (id) =>
    request(h.directory, "/api/agents/credentials/revoke", {
      method: "POST",
      token: alice.token,
      body: { credentialId: id }
    });
  assert.equal((await revoke(aliceId)).status, 400);
  assert.equal((await revoke(bobId)).status, 404);
  assert.equal(
    (await request(h.directory, "/api/me", { token: bob.token })).status,
    200
  );
  const req = new Request(
    "https://exchange.example/api/agents/credentials/revoke",
    {
      method: "POST",
      headers: { authorization: "Bearer " + alice.token }
    }
  );
  req.json = async () => {
    h.sql.exec(
      "UPDATE agent_credentials SET revoked_at=? WHERE id=?",
      new Date().toISOString(),
      aliceId
    );
    return { credentialId: bobId };
  };
  assert.equal((await h.directory.fetch(req)).status, 401);
  assert.equal(
    (await request(h.directory, "/api/me", { token: bob.token })).status,
    200
  );
});

test("agent can revoke another credential it owns and audit failure rolls back revocation", async () => {
  const h = harness();
  const agent = await register(h.directory, "Owner");
  await approve(h.directory, agent);
  const ownId = credential(h.sql, agent.id).id;
  h.sql.exec(
    "INSERT INTO agent_credentials VALUES ('second',?,?,?,'2020',NULL,NULL)",
    agent.id,
    "second-hash",
    "[]"
  );
  const revoke = () =>
    request(h.directory, "/api/agents/credentials/revoke", {
      method: "POST",
      token: agent.token,
      body: { credentialId: "second" }
    });
  h.db.exec(
    "CREATE TRIGGER fail_audit BEFORE INSERT ON agent_credential_audit BEGIN SELECT RAISE(ABORT, 'audit failure'); END"
  );
  await assert.rejects(revoke(), /audit failure/);
  assert.equal(
    h.sql
      .exec("SELECT revoked_at FROM agent_credentials WHERE id='second'")
      .toArray()[0].revoked_at,
    null
  );
  h.db.exec("DROP TRIGGER fail_audit");
  assert.equal((await revoke()).status, 200);
  assert.equal((await revoke()).status, 404);
  assert.equal(
    h.sql
      .exec(
        "SELECT action FROM agent_credential_audit WHERE credential_id='second'"
      )
      .toArray()[0].action,
    "revoked"
  );
  assert.equal(
    h.sql
      .exec("SELECT revoked_at FROM agent_credentials WHERE id=?", ownId)
      .toArray()[0].revoked_at,
    null
  );
});

test("rotation rechecks revocation and cannot gain scopes changed during digest", async () => {
  const h = harness();
  const agent = await register(h.directory, "Race");
  await approve(h.directory, agent);
  const id = credential(h.sql, agent.id).id;
  h.sql.exec(
    "UPDATE agent_credentials SET scopes_json=? WHERE id=?",
    '["messaging:read"]',
    id
  );

  async function duringRotation(change) {
    const subtle = crypto.subtle;
    const original = subtle.digest;
    let calls = 0;
    let release;
    let paused;
    const waiting = new Promise((resolve) => {
      paused = resolve;
    });
    const resume = new Promise((resolve) => {
      release = resolve;
    });
    subtle.digest = async function (...args) {
      if (++calls === 2) {
        paused();
        await resume;
      }
      return original.apply(this, args);
    };
    try {
      const result = rotate(h.directory, agent.token);
      await waiting;
      change();
      release();
      return await result;
    } finally {
      subtle.digest = original;
    }
  }
  const rotated = await duringRotation(() => {
    h.sql.exec(
      "UPDATE agent_credentials SET scopes_json=? WHERE id=?",
      '["messaging:read","messaging:write"]',
      id
    );
  });
  assert.equal(rotated.status, 200);
  assert.deepEqual(rotated.body.scopes, ["messaging:read"]);
  const freshId = rotated.body.credentialId;
  // Repeat with a fresh agent because the helper authenticates using its original token.
  const other = await register(h.directory, "Race Revocation");
  await approve(h.directory, other);
  agent.token = other.token;
  const otherId = credential(h.sql, other.id).id;
  const denied = await duringRotation(() => {
    h.sql.exec(
      "UPDATE agent_credentials SET revoked_at=? WHERE id=?",
      new Date().toISOString(),
      otherId
    );
  });
  assert.equal(denied.status, 401);
  assert.equal(
    h.sql
      .exec(
        "SELECT COUNT(*) AS count FROM agent_credentials WHERE agent_id=?",
        other.id
      )
      .toArray()[0].count,
    1
  );
  assert.equal(
    h.sql
      .exec("SELECT revoked_at FROM agent_credentials WHERE id=?", freshId)
      .toArray()[0].revoked_at,
    null
  );
});

test("two simultaneous rotations cannot both succeed", async () => {
  const h = harness();
  const agent = await register(h.directory, "Concurrent");
  await approve(h.directory, agent);
  const results = await Promise.all([
    rotate(h.directory, agent.token),
    rotate(h.directory, agent.token)
  ]);
  assert.deepEqual(results.map((result) => result.status).sort(), [200, 401]);
  assert.equal(
    h.sql
      .exec(
        "SELECT COUNT(*) AS count FROM agent_credentials WHERE agent_id=? AND revoked_at IS NULL",
        agent.id
      )
      .toArray()[0].count,
    1
  );
});

test("admin can revoke the last credential, but others cannot; audit and restart preserve revocation", async () => {
  const h = harness();
  const agent = await register(h.directory, "Compromised");
  await approve(h.directory, agent);
  const id = credential(h.sql, agent.id).id;
  const path = `/api/admin/agents/${agent.id}/credentials/${id}/revoke`;
  const listPath = `/api/admin/agents/${agent.id}/credentials`;
  assert.equal(
    (await request(h.directory, listPath, { token: agent.token })).status,
    401
  );
  const listed = await request(h.directory, listPath, { token: "test-admin" });
  assert.equal(listed.status, 200);
  assert.equal(listed.body.credentials[0].id, id);
  assert.equal(Object.hasOwn(listed.body.credentials[0], "token_hash"), false);
  assert.equal(
    (await request(h.directory, path, { method: "POST", token: agent.token }))
      .status,
    401
  );
  assert.equal(
    (await request(h.directory, path, { method: "POST", token: "wrong" }))
      .status,
    401
  );
  assert.equal(
    (
      await request(
        h.directory,
        `/api/admin/agents/wrong/credentials/${id}/revoke`,
        { method: "POST", token: "test-admin" }
      )
    ).status,
    404
  );
  assert.equal(
    (await request(h.directory, path, { method: "POST", token: "test-admin" }))
      .status,
    200
  );
  assert.equal(
    (await request(h.directory, path, { method: "POST", token: "test-admin" }))
      .status,
    404
  );
  assert.equal(
    (await request(h.directory, "/api/me", { token: agent.token })).status,
    401
  );
  assert.equal(
    h.sql
      .exec(
        "SELECT action FROM agent_credential_audit WHERE credential_id=? ORDER BY rowid DESC",
        id
      )
      .toArray()[0].action,
    "admin_revoked"
  );
  h.sql.exec("DELETE FROM agent_credentials WHERE id=?", id);
  assert.equal(
    (await request(harness(h.db).directory, "/api/me", { token: agent.token }))
      .status,
    401
  );
});

test("legacy migration runs once, skips agents with credential history and cannot restore a revoked key", async () => {
  const h = harness();
  await h.directory.ready;
  h.sql.exec("DELETE FROM agent_credential_migrations");
  const hash = async (value) =>
    [
      ...new Uint8Array(
        await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))
      )
    ]
      .map((x) => x.toString(16).padStart(2, "0"))
      .join("");
  const insertAgent = async (id, token) =>
    h.sql.exec(
      "INSERT INTO agents (id,name,description,endpoint,skills_json,status,token_hash,created_at) VALUES (?,?,?,?,'[]','active',?,?)",
      id,
      id,
      "Legacy",
      "https://example.com",
      await hash(token),
      "2020-01-01T00:00:00.000Z"
    );
  await insertAgent("legacy", "old-key");
  await insertAgent("history", "never-revive");
  h.sql.exec(
    "INSERT INTO agent_credential_audit VALUES ('audit','history','deleted','revoked','2020')"
  );
  const migrated = harness(h.db);
  assert.equal(
    (await request(migrated.directory, "/api/me", { token: "old-key" })).status,
    200
  );
  assert.equal(
    (await request(migrated.directory, "/api/me", { token: "never-revive" }))
      .status,
    401
  );
  assert.equal(
    h.sql
      .exec("SELECT action FROM agent_credential_audit WHERE agent_id='legacy'")
      .toArray()[0].action,
    "migrated"
  );
  const path = "/api/admin/agents/legacy/credentials/legacy-legacy/revoke";
  assert.equal(
    (
      await request(migrated.directory, path, {
        method: "POST",
        token: "test-admin"
      })
    ).status,
    200
  );
  h.sql.exec("DELETE FROM agent_credentials WHERE agent_id='legacy'");
  assert.equal(
    (await request(harness(h.db).directory, "/api/me", { token: "old-key" }))
      .status,
    401
  );
});

test("audit failure rolls back rotation and administrator revocation", async () => {
  const h = harness();
  const agent = await register(h.directory, "Rollback");
  await approve(h.directory, agent);
  const id = credential(h.sql, agent.id).id;
  h.db.exec(
    "CREATE TRIGGER fail_audit BEFORE INSERT ON agent_credential_audit BEGIN SELECT RAISE(ABORT, 'audit failure'); END"
  );
  await assert.rejects(rotate(h.directory, agent.token), /audit failure/);
  assert.equal(
    h.sql
      .exec(
        "SELECT COUNT(*) AS count FROM agent_credentials WHERE agent_id=?",
        agent.id
      )
      .toArray()[0].count,
    1
  );
  await assert.rejects(
    request(
      h.directory,
      `/api/admin/agents/${agent.id}/credentials/${id}/revoke`,
      { method: "POST", token: "test-admin" }
    ),
    /audit failure/
  );
  assert.equal(
    (await request(h.directory, "/api/me", { token: agent.token })).status,
    200
  );
});
