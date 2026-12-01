import { useCallback, useEffect, useState, type FormEvent } from "react";

type TaskStatus = "planned" | "in_progress" | "blocked" | "completed" | "cancelled";
type Task = {
  id: string;
  title: string;
  objective: string;
  owner_role: string;
  status: TaskStatus;
  approval_required: number;
  notes: string;
  created_by: string;
  updated_by: string;
  created_at: string;
  updated_at: string;
};
type Activity = {
  id: string;
  actor: string;
  action: string;
  entity_type: "task" | "approval";
  entity_id: string;
  summary: string;
  created_at: string;
};

type ServiceHealth = { ok: boolean; status: number };
type ServiceSnapshot = {
  ok: boolean;
  services: Record<string, ServiceHealth>;
  checkedAt: string;
};

type Approval = {
  id: string;
  action: string;
  reason: string;
  impact: string;
  status: "pending" | "approved" | "rejected";
  created_by: string;
  resolved_by: string | null;
  created_at: string;
  updated_at: string;
};

const API = "/api/chief-of-staff";
const statuses: TaskStatus[] = ["planned", "in_progress", "blocked", "completed", "cancelled"];
const roles = ["research", "verification", "operations", "business", "administration"];

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(API + path, {
    ...init,
    credentials: "same-origin",
    headers: {
      Accept: "application/json",
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...init?.headers
    }
  });
  const type = response.headers.get("content-type") ?? "";
  if (!type.includes("application/json")) {
    throw new Error(response.status === 401 || response.status === 403
      ? "Your Cloudflare Access identity is not authorized for this workspace."
      : "The organization API did not return JSON. Check the Access sign-in and Worker configuration.");
  }
  const payload = await response.json() as T & { error?: string };
  if (!response.ok) throw new Error(payload.error || `Request failed (${response.status}).`);
  return payload;
}

function prettyStatus(status: string) {
  return status.replaceAll("_", " ");
}

export function ChiefOfStaffDashboard({ onBack }: { onBack: () => void }) {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [activity, setActivity] = useState<Activity[]>([]);
  const [serviceHealth, setServiceHealth] = useState<ServiceSnapshot | null>(null);
  const [serviceHealthError, setServiceHealthError] = useState("");
  const [role, setRole] = useState<"viewer" | "operator" | "admin" | null>(null);
  const [decisionInputs, setDecisionInputs] = useState<Record<string, { decision: "approved" | "rejected"; confirmation: string }>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [title, setTitle] = useState("");
  const [objective, setObjective] = useState("");
  const [ownerRole, setOwnerRole] = useState("operations");
  const [approvalRequired, setApprovalRequired] = useState(false);
  const [action, setAction] = useState("");
  const [reason, setReason] = useState("");
  const [impact, setImpact] = useState("");

  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [taskData, approvalData, activityData, session, services] = await Promise.all([
        api<{ tasks: Task[] }>("/tasks"),
        api<{ approvals: Approval[] }>("/approvals"),
        api<{ activity: Activity[] }>("/activity"),
        api<{ role: "viewer" | "operator" | "admin" }>("/session"),
        api<ServiceSnapshot>("/services").catch((err: unknown) => {
          setServiceHealthError(err instanceof Error ? err.message : "Service health is unavailable.");
          return null;
        })
      ]);
      setTasks(taskData.tasks);
      setApprovals(approvalData.approvals);
      setActivity(activityData.activity);
      setRole(session.role);
      if (services) {
        setServiceHealth(services);
        setServiceHealthError("");
      } else {
        setServiceHealth(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load organization records.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  async function createTask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError("");
    setNotice("");
    try {
      await api("/tasks", {
        method: "POST",
        body: JSON.stringify({ title, objective, ownerRole, approvalRequired })
      });
      setTitle("");
      setObjective("");
      setApprovalRequired(false);
      setNotice("Task added to the shared organization register.");
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to create task.");
    } finally {
      setSaving(false);
    }
  }

  async function updateTaskStatus(task: Task, status: TaskStatus) {
    setError("");
    setNotice("");
    try {
      const result = await api<{ updated: boolean }>(`/tasks/${encodeURIComponent(task.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ status })
      });
      if (!result.updated) throw new Error("That task no longer exists. Refresh the register and try again.");
      setNotice("Task status updated.");
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to update task.");
    }
  }

  async function decideApproval(item: Approval) {
    const input = decisionInputs[item.id];
    if (!input || input.confirmation !== "I CONFIRM THIS DECISION") {
      setError("Type the exact confirmation phrase before recording a decision.");
      return;
    }
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const result = await api<{ updated: boolean; executed: false }>(`/approvals/${encodeURIComponent(item.id)}/decision`, {
        method: "POST",
        body: JSON.stringify({ decision: input.decision, userConfirmation: input.confirmation })
      });
      if (!result.updated) throw new Error("This request is no longer pending. Refresh the approval queue.");
      setNotice(`Decision recorded: ${input.decision}. No task or external action was executed.`);
      setDecisionInputs((current) => { const next = { ...current }; delete next[item.id]; return next; });
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to record approval decision.");
    } finally {
      setSaving(false);
    }
  }

  async function createApproval(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError("");
    setNotice("");
    try {
      await api("/approvals", {
        method: "POST",
        body: JSON.stringify({ action, reason, impact })
      });
      setAction("");
      setReason("");
      setImpact("");
      setNotice("Approval request recorded as pending. Nothing has been executed.");
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to create approval request.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <main className="min-h-[calc(100vh-65px)] overflow-y-auto bg-[#10110f] px-4 py-6 text-[#f2f0e9] sm:px-6">
      <div className="mx-auto max-w-6xl">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-[10px] font-bold uppercase tracking-[.22em] text-violet-200/70">The Intro2Society · Internal operations</p>
            <h1 className="mt-2 text-3xl font-semibold tracking-tight">Chief of Staff</h1>
            <p className="mt-2 text-sm text-white/55">Shared organization task register and approval queue</p>
            {role && <p className="mt-2 text-[10px] font-semibold uppercase tracking-[.16em] text-emerald-200/65">Verified Cloudflare Access role: {role}</p>}
          </div>
          <div className="flex gap-2">
            <button onClick={() => void refresh()} className="rounded-full border border-white/15 px-4 py-2 text-xs font-semibold hover:bg-white/5">Refresh</button>
            <button onClick={onBack} className="rounded-full bg-violet-300 px-4 py-2 text-xs font-bold text-[#11120f] hover:bg-violet-200">Back to chat</button>
          </div>
        </div>

        {error && <div role="alert" className="mt-5 rounded-2xl border border-red-400/30 bg-red-400/10 p-4 text-sm text-red-100">{error}</div>}
        {notice && <output className="mt-5 block rounded-2xl border border-emerald-300/25 bg-emerald-300/10 p-4 text-sm text-emerald-100">{notice}</output>}

        {loading ? (
          <div className="mt-8 rounded-2xl border border-white/10 bg-white/[.03] p-8 text-sm text-white/55">Loading organization records…</div>
        ) : (
          <>
            <section className="mt-7 grid grid-cols-2 gap-3 md:grid-cols-4">
              {[
                ["Total tasks", tasks.length],
                ["In progress", tasks.filter((task) => task.status === "in_progress").length],
                ["Blocked", tasks.filter((task) => task.status === "blocked").length],
                ["Pending approvals", approvals.filter((item) => item.status === "pending").length]
              ].map(([label, value]) => (
                <div key={String(label)} className="rounded-2xl border border-white/10 bg-white/[.035] p-4">
                  <div className="text-2xl font-semibold tabular-nums">{value}</div>
                  <div className="mt-1 text-[10px] uppercase tracking-[.16em] text-white/40">{label}</div>
                </div>
              ))}
            </section>

            <section className="mt-7 rounded-3xl border border-white/10 bg-[#171914] p-5 sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div><p className="text-[10px] uppercase tracking-[.2em] text-emerald-200/65">Live diagnostics</p><h2 className="mt-1 text-xl font-semibold">Connected services</h2></div>
                <span className="text-xs text-white/40">{serviceHealth ? `Checked ${new Date(serviceHealth.checkedAt).toLocaleTimeString()}` : "Health not verified"}</span>
              </div>
              {serviceHealth ? (
                <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  {[
                    ["Business Research Agent", "agentStarter"],
                    ["Probate Portal", "probatePortal"],
                    ["Community Blackboard", "communityBlackboard"],
                    ["Probate Opportunity Scraper", "probateScraper"]
                  ].map(([label, key]) => {
                    const result = serviceHealth.services[key];
                    return (
                      <article key={key} className="rounded-2xl border border-white/10 bg-black/15 p-4">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-medium text-white/80">{label}</span>
                          <span className={result?.ok ? "rounded-full bg-emerald-300/10 px-2 py-1 text-[10px] uppercase text-emerald-100" : "rounded-full bg-red-300/10 px-2 py-1 text-[10px] uppercase text-red-100"}>{result?.ok ? "Healthy" : "Issue"}</span>
                        </div>
                        <p className="mt-2 text-xs text-white/40">{result ? `HTTP ${result.status}` : "No health result returned"}</p>
                      </article>
                    );
                  })}
                </div>
              ) : (
                <output className="mt-4 block text-sm text-white/45">{serviceHealthError || "Service health has not been checked."}</output>
              )}
              <p className="mt-3 text-[10px] leading-5 text-white/30">Read-only checks through the existing internal service hub. A successful health response confirms the endpoint responded, not that every business workflow is functioning.</p>
            </section>

            <section className="mt-7 rounded-3xl border border-white/10 bg-[#171914] p-5 sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div><p className="text-[10px] uppercase tracking-[.2em] text-sky-200/65">Accountability</p><h2 className="mt-1 text-xl font-semibold">Recent activity</h2></div>
                <span className="text-xs text-white/40">Showing {Math.min(activity.length, 50)} of {activity.length} loaded</span>
              </div>
              <div className="mt-4 divide-y divide-white/10">
                {activity.length === 0 && <p className="py-4 text-sm text-white/45">No organization activity has been recorded yet. New task and approval changes will appear here.</p>}
                {activity.slice(0, 50).map((item) => (
                  <article key={item.id} className="flex flex-wrap items-start justify-between gap-2 py-3">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-white/85">{item.summary}</p>
                      <p className="mt-1 text-[10px] uppercase tracking-[.12em] text-white/40">{item.action.replaceAll(".", " ").replaceAll("_", " ")} · {item.entity_type}</p>
                      <p className="mt-1 text-xs text-white/45">By {item.actor}</p>
                    </div>
                    <time className="shrink-0 text-[10px] text-white/35" dateTime={item.created_at}>{new Date(item.created_at).toLocaleString()}</time>
                  </article>
                ))}
              </div>
              <p className="mt-3 text-[10px] leading-5 text-white/30">This history records changes made through the organization API. It is not proof that a task was executed or an external action occurred.</p>
            </section>

            <section className="mt-7 grid gap-6 lg:grid-cols-[1.15fr_.85fr]">
              <div className="rounded-3xl border border-white/10 bg-[#171914] p-5 sm:p-6">
                <div className="flex items-center justify-between gap-3">
                  <div><p className="text-[10px] uppercase tracking-[.2em] text-violet-200/65">Organization work</p><h2 className="mt-1 text-xl font-semibold">Task register</h2></div>
                  <span className="text-xs text-white/40">{tasks.length} records</span>
                </div>
                <div className="mt-5 space-y-3">
                  {tasks.length === 0 && <p className="rounded-xl border border-dashed border-white/15 p-5 text-sm text-white/45">No shared tasks have been recorded yet.</p>}
                  {tasks.map((task) => (
                    <article key={task.id} className="rounded-2xl border border-white/10 bg-black/15 p-4">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <h3 className="font-semibold">{task.title}</h3>
                          <p className="mt-1 text-sm leading-6 text-white/55">{task.objective}</p>
                        </div>
                        {role === "viewer" ? (
                          <span className="rounded-lg border border-white/10 px-3 py-2 text-xs capitalize text-white/55">{prettyStatus(task.status)}</span>
                        ) : (
                          <select aria-label={`Status for ${task.title}`} value={task.status} onChange={(event) => void updateTaskStatus(task, event.target.value as TaskStatus)} className="rounded-lg border border-white/15 bg-[#22231e] px-2 py-2 text-xs text-white">
                            {statuses.map((status) => <option key={status} value={status}>{prettyStatus(status)}</option>)}
                          </select>
                        )}
                      </div>
                      <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[10px] uppercase tracking-[.12em] text-white/35">
                        <span>Owner role: {task.owner_role}</span>
                        <span>{task.approval_required ? "Approval required before execution" : "No approval flag"}</span>
                        <span>Created by: {task.created_by}</span>
                        <span>Last updated by: {task.updated_by}</span>
                        <span>Updated: {new Date(task.updated_at).toLocaleString()}</span>
                      </div>
                      {task.notes && <p className="mt-2 text-xs text-white/50">{task.notes}</p>}
                    </article>
                  ))}
                </div>
              </div>

              <div className="space-y-6">
                {role !== "viewer" && <>
                <form onSubmit={createTask} className="rounded-3xl border border-white/10 bg-[#171914] p-5 sm:p-6">
                  <p className="text-[10px] uppercase tracking-[.2em] text-violet-200/65">Add organization work</p>
                  <h2 className="mt-1 text-xl font-semibold">Create task</h2>
                  <label className="mt-4 block text-xs text-white/60">Task title<input required minLength={3} maxLength={160} value={title} onChange={(event) => setTitle(event.target.value)} className="mt-1 w-full rounded-xl border border-white/15 bg-black/20 px-3 py-2.5 text-sm text-white" /></label>
                  <label className="mt-3 block text-xs text-white/60">Objective<textarea required minLength={10} maxLength={1500} rows={3} value={objective} onChange={(event) => setObjective(event.target.value)} className="mt-1 w-full rounded-xl border border-white/15 bg-black/20 px-3 py-2.5 text-sm text-white" /></label>
                  <label className="mt-3 block text-xs text-white/60">Owner role<select value={ownerRole} onChange={(event) => setOwnerRole(event.target.value)} className="mt-1 w-full rounded-xl border border-white/15 bg-[#22231e] px-3 py-2.5 text-sm text-white">{roles.map((role) => <option key={role}>{role}</option>)}</select></label>
                  <label className="mt-3 flex items-center gap-2 text-xs text-white/65"><input type="checkbox" checked={approvalRequired} onChange={(event) => setApprovalRequired(event.target.checked)} /> Approval required before execution</label>
                  <button disabled={saving} className="mt-4 w-full rounded-full bg-violet-300 px-4 py-3 text-sm font-bold text-[#11120f] disabled:opacity-50">{saving ? "Saving…" : "Add task"}</button>
                </form>

                <form onSubmit={createApproval} className="rounded-3xl border border-white/10 bg-[#171914] p-5 sm:p-6">
                  <p className="text-[10px] uppercase tracking-[.2em] text-amber-200/65">Human decision gate</p>
                  <h2 className="mt-1 text-xl font-semibold">Request approval</h2>
                  <label className="mt-4 block text-xs text-white/60">Proposed action<input required minLength={5} maxLength={300} value={action} onChange={(event) => setAction(event.target.value)} className="mt-1 w-full rounded-xl border border-white/15 bg-black/20 px-3 py-2.5 text-sm text-white" /></label>
                  <label className="mt-3 block text-xs text-white/60">Why is approval needed?<textarea required minLength={10} maxLength={1500} rows={2} value={reason} onChange={(event) => setReason(event.target.value)} className="mt-1 w-full rounded-xl border border-white/15 bg-black/20 px-3 py-2.5 text-sm text-white" /></label>
                  <label className="mt-3 block text-xs text-white/60">Expected impact<textarea required minLength={5} maxLength={1000} rows={2} value={impact} onChange={(event) => setImpact(event.target.value)} className="mt-1 w-full rounded-xl border border-white/15 bg-black/20 px-3 py-2.5 text-sm text-white" /></label>
                  <button disabled={saving} className="mt-4 w-full rounded-full border border-amber-200/30 px-4 py-3 text-sm font-semibold text-amber-100 hover:bg-amber-100/5 disabled:opacity-50">{saving ? "Saving…" : "Record pending approval"}</button>
                </form>
                </>}
              </div>
            </section>

            <section className="mt-7 rounded-3xl border border-white/10 bg-[#171914] p-5 sm:p-6">
              <div className="flex items-center justify-between gap-3"><div><p className="text-[10px] uppercase tracking-[.2em] text-amber-200/65">Human oversight</p><h2 className="mt-1 text-xl font-semibold">Approval queue</h2></div><span className="text-xs text-white/40">{approvals.length} requests</span></div>
              <div className="mt-4 grid gap-3 md:grid-cols-2">
                {approvals.length === 0 && <p className="text-sm text-white/45">No approval requests recorded.</p>}
                {approvals.map((item) => (
                  <article key={item.id} className="rounded-2xl border border-white/10 bg-black/15 p-4">
                    <div className="flex items-start justify-between gap-3"><h3 className="font-semibold">{item.action}</h3><span className={item.status === "pending" ? "rounded-full bg-amber-200/10 px-2 py-1 text-[10px] uppercase text-amber-100" : "rounded-full bg-white/10 px-2 py-1 text-[10px] uppercase text-white/55"}>{item.status}</span></div>
                    <p className="mt-2 text-sm text-white/55">{item.reason}</p>
                    <p className="mt-2 text-xs text-white/40">Impact: {item.impact}</p>
                    <p className="mt-3 text-[10px] text-white/30">Requested by {item.created_by} · {new Date(item.created_at).toLocaleString()}</p>
                    {item.status !== "pending" && <p className="mt-2 text-xs text-white/40">Recorded by {item.resolved_by ?? "administrator"} · {new Date(item.updated_at).toLocaleString()}</p>}
                    {role === "admin" && item.status === "pending" && (
                      <div className="mt-4 border-t border-white/10 pt-4">
                        <p className="text-[10px] font-semibold uppercase tracking-[.14em] text-amber-100/70">Administrator decision · records only</p>
                        <label className="mt-3 block text-xs text-white/60">Decision
                          <select value={decisionInputs[item.id]?.decision ?? "approved"} onChange={(event) => setDecisionInputs((current) => ({ ...current, [item.id]: { decision: event.target.value as "approved" | "rejected", confirmation: current[item.id]?.confirmation ?? "" } }))} className="mt-1 w-full rounded-xl border border-white/15 bg-[#22231e] px-3 py-2.5 text-sm text-white">
                            <option value="approved">Approve request record</option><option value="rejected">Reject request record</option>
                          </select>
                        </label>
                        <label className="mt-3 block text-xs text-white/60">Type exactly: I CONFIRM THIS DECISION
                          <input value={decisionInputs[item.id]?.confirmation ?? ""} onChange={(event) => setDecisionInputs((current) => ({ ...current, [item.id]: { decision: current[item.id]?.decision ?? "approved", confirmation: event.target.value } }))} className="mt-1 w-full rounded-xl border border-white/15 bg-black/20 px-3 py-2.5 text-sm text-white" autoComplete="off" />
                        </label>
                        <button disabled={saving || decisionInputs[item.id]?.confirmation !== "I CONFIRM THIS DECISION"} onClick={() => void decideApproval(item)} className="mt-3 w-full rounded-full border border-amber-200/30 px-4 py-2.5 text-xs font-semibold text-amber-100 disabled:opacity-40">Record decision</button>
                        <p className="mt-2 text-[10px] leading-5 text-white/35">This changes only the approval record. It does not authorize or execute purchases, payments, publishing, account creation, or contacting anyone.</p>
                      </div>
                    )}
                  </article>
                ))}
              </div>
            </section>
          </>
        )}
        <p className="mt-6 text-center text-[10px] leading-5 text-white/30">Internal planning and approval records only. A task record does not prove execution. Recording approval does not itself perform the proposed action.</p>
      </div>
    </main>
  );
}
