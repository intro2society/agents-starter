import { DurableObject } from "cloudflare:workers";

type TaskStatus = "planned" | "in_progress" | "blocked" | "completed" | "cancelled";
type ApprovalStatus = "pending" | "approved" | "rejected";

type TaskInput = {
  title: string;
  objective: string;
  ownerRole: "research" | "verification" | "operations" | "business" | "administration";
  approvalRequired?: boolean;
  notes?: string;
};
type ApprovalInput = { action: string; reason: string; impact: string };

function json(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}
async function readBody<T>(request: Request): Promise<T | null> {
  try {
    const body: unknown = await request.json();
    return body && typeof body === "object" ? body as T : null;
  } catch { return null; }
}
function boundedString(value: unknown, min: number, max: number): value is string {
  return typeof value === "string" && value.trim().length >= min && value.length <= max;
}

export class ChiefOfStaffStore extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS chief_tasks (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        objective TEXT NOT NULL,
        owner_role TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'planned',
        approval_required INTEGER NOT NULL DEFAULT 0,
        notes TEXT NOT NULL DEFAULT '',
        created_by TEXT NOT NULL,
        updated_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `);
    ctx.storage.sql.exec("CREATE INDEX IF NOT EXISTS idx_org_chief_tasks_updated ON chief_tasks(updated_at DESC)");
    ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS chief_approval_requests (
        id TEXT PRIMARY KEY,
        action TEXT NOT NULL,
        reason TEXT NOT NULL,
        impact TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        user_decision TEXT,
        created_by TEXT NOT NULL,
        resolved_by TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `);
    ctx.storage.sql.exec("CREATE INDEX IF NOT EXISTS idx_org_chief_approvals_status ON chief_approval_requests(status, created_at DESC)");
    ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS chief_activity (
        id TEXT PRIMARY KEY,
        actor TEXT NOT NULL,
        action TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        summary TEXT NOT NULL,
        created_at TEXT NOT NULL
      )
    `);
    ctx.storage.sql.exec("CREATE INDEX IF NOT EXISTS idx_org_chief_activity_created ON chief_activity(created_at DESC)");
  }

  private recordActivity(actor: string, action: string, entityType: string, entityId: string, summary: string, createdAt: string) {
    this.ctx.storage.sql.exec(
      "INSERT INTO chief_activity (id,actor,action,entity_type,entity_id,summary,created_at) VALUES (?,?,?,?,?,?,?)",
      crypto.randomUUID(), actor.toLowerCase(), action, entityType, entityId, summary.slice(0, 300), createdAt
    );
    this.ctx.storage.sql.exec(
      "DELETE FROM chief_activity WHERE id NOT IN (SELECT id FROM chief_activity ORDER BY created_at DESC, id DESC LIMIT 5000)"
    );
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const parts = url.pathname.split("/").filter(Boolean);
    const now = new Date().toISOString();

    if (parts[0] === "tasks" && parts.length === 1 && request.method === "GET") {
      const status = url.searchParams.get("status");
      const allowed = ["planned", "in_progress", "blocked", "completed", "cancelled"];
      if (status && !allowed.includes(status)) return json({ error: "Invalid task status." }, 400);
      const rows = status
        ? [...this.ctx.storage.sql.exec("SELECT * FROM chief_tasks WHERE status = ? ORDER BY updated_at DESC LIMIT 100", status)]
        : [...this.ctx.storage.sql.exec("SELECT * FROM chief_tasks ORDER BY updated_at DESC LIMIT 100")];
      return json({ tasks: rows });
    }

    if (parts[0] === "tasks" && parts.length === 1 && request.method === "POST") {
      const body = await readBody<TaskInput>(request);
      const createdBy = request.headers.get("X-Organization-Actor") ?? "";
      if (!body || !boundedString(body.title, 3, 160) || !boundedString(body.objective, 10, 1500) ||
        !["research", "verification", "operations", "business", "administration"].includes(body.ownerRole) ||
        (body.approvalRequired !== undefined && typeof body.approvalRequired !== "boolean") ||
        (body.notes !== undefined && (typeof body.notes !== "string" || body.notes.length > 2000)) ||
        !boundedString(createdBy, 3, 254)) return json({ error: "Invalid task payload." }, 400);
      const id = crypto.randomUUID();
      this.ctx.storage.sql.exec(
        "INSERT INTO chief_tasks (id,title,objective,owner_role,status,approval_required,notes,created_by,updated_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
        id, body.title.trim(), body.objective.trim(), body.ownerRole, "planned",
        body.approvalRequired ? 1 : 0, body.notes ?? "", createdBy.toLowerCase(), createdBy.toLowerCase(), now, now
      );
      this.recordActivity(createdBy, "task.created", "task", id, body.title.trim(), now);
      return json({ id, status: "planned", recorded: true, executionStarted: false }, 201);
    }

    if (parts[0] === "tasks" && parts.length === 2 && request.method === "PATCH") {
      const body = await readBody<{ status?: TaskStatus; notes?: string }>(request);
      const updatedBy = request.headers.get("X-Organization-Actor") ?? "";
      const allowed: TaskStatus[] = ["planned", "in_progress", "blocked", "completed", "cancelled"];
      if (!body || !boundedString(parts[1], 1, 80) || !body.status || !allowed.includes(body.status) ||
        (body.notes !== undefined && (typeof body.notes !== "string" || body.notes.length > 2000)) ||
        !boundedString(updatedBy, 3, 254)) {
        return json({ error: "Invalid task update." }, 400);
      }
      const previous = [...this.ctx.storage.sql.exec(
        "SELECT status FROM chief_tasks WHERE id = ? LIMIT 1", parts[1]
      )][0] as { status?: string } | undefined;
      const result = this.ctx.storage.sql.exec(
        "UPDATE chief_tasks SET status = ?, notes = COALESCE(?, notes), updated_by = ?, updated_at = ? WHERE id = ?",
        body.status, body.notes ?? null, updatedBy.toLowerCase(), now, parts[1]
      );
      if (result.rowsWritten > 0) {
        const priorStatus = previous?.status ?? "unknown";
        const summary = priorStatus === body.status
          ? `Task details updated; status remains ${body.status}`
          : `Task status changed: ${priorStatus} → ${body.status}`;
        this.recordActivity(updatedBy, "task.status_changed", "task", parts[1], summary, now);
      }
      return json({ updated: result.rowsWritten > 0, id: parts[1], status: body.status });
    }

    if (parts[0] === "activity" && parts.length === 1 && request.method === "GET") {
      const rows = [...this.ctx.storage.sql.exec(
        "SELECT id,actor,action,entity_type,entity_id,summary,created_at FROM chief_activity ORDER BY created_at DESC LIMIT 100"
      )];
      return json({ activity: rows });
    }

    if (parts[0] === "approvals" && parts.length === 1 && request.method === "GET") {
      const status = url.searchParams.get("status");
      const allowed: ApprovalStatus[] = ["pending", "approved", "rejected"];
      if (status && !allowed.includes(status as ApprovalStatus)) return json({ error: "Invalid approval status." }, 400);
      const rows = status
        ? [...this.ctx.storage.sql.exec("SELECT * FROM chief_approval_requests WHERE status = ? ORDER BY created_at DESC LIMIT 100", status)]
        : [...this.ctx.storage.sql.exec("SELECT * FROM chief_approval_requests ORDER BY created_at DESC LIMIT 100")];
      return json({ approvals: rows });
    }

    if (parts[0] === "approvals" && parts.length === 1 && request.method === "POST") {
      const body = await readBody<ApprovalInput>(request);
      const createdBy = request.headers.get("X-Organization-Actor") ?? "";
      if (!body || !boundedString(body.action, 5, 300) || !boundedString(body.reason, 10, 1500) ||
        !boundedString(body.impact, 5, 1000) || !boundedString(createdBy, 3, 254)) {
        return json({ error: "Invalid approval request." }, 400);
      }
      const id = crypto.randomUUID();
      this.ctx.storage.sql.exec(
        "INSERT INTO chief_approval_requests (id,action,reason,impact,status,user_decision,created_by,resolved_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
        id, body.action.trim(), body.reason.trim(), body.impact.trim(), "pending", null,
        createdBy.toLowerCase(), null, now, now
      );
      this.recordActivity(createdBy, "approval.requested", "approval", id, body.action.trim(), now);
      return json({ id, status: "pending", approved: false, executed: false }, 201);
    }

    if (parts[0] === "approvals" && parts.length === 3 && parts[2] === "decision" && request.method === "POST") {
      const body = await readBody<{ decision?: ApprovalStatus; userConfirmation?: string }>(request);
      const resolvedBy = request.headers.get("X-Organization-Actor") ?? "";
      if (!body || !boundedString(parts[1], 1, 80) || !["approved", "rejected"].includes(body.decision ?? "") ||
        body.userConfirmation !== "I CONFIRM THIS DECISION" || !boundedString(resolvedBy, 3, 254)) {
        return json({ error: "Invalid approval decision." }, 400);
      }
      const result = this.ctx.storage.sql.exec(
        "UPDATE chief_approval_requests SET status = ?, user_decision = ?, resolved_by = ?, updated_at = ? WHERE id = ? AND status = 'pending'",
        body.decision!, body.userConfirmation.trim(), resolvedBy.toLowerCase(), now, parts[1]
      );
      if (result.rowsWritten > 0) this.recordActivity(resolvedBy, `approval.${body.decision}`, "approval", parts[1], `Approval decision recorded: ${body.decision}`, now);
      return json({ updated: result.rowsWritten > 0, id: parts[1], status: body.decision, executed: false });
    }

    return json({ error: "Not found." }, 404);
  }
}
