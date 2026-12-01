import type { ChiefOfStaffStore } from "./chiefOfStaffStore";

type Role = "viewer" | "operator" | "admin";
type AccessEnvironment = Env & {
  ChiefOfStaffStore: DurableObjectNamespace<ChiefOfStaffStore>;
  INTRO2SOCIETY_HUB?: Fetcher;
  CHIEF_OF_STAFF_ACCESS_AUD?: string;
  CHIEF_OF_STAFF_ACCESS_ISSUER?: string;
  CHIEF_OF_STAFF_ADMIN_EMAILS?: string;
  CHIEF_OF_STAFF_OPERATOR_EMAILS?: string;
  CHIEF_OF_STAFF_VIEWER_EMAILS?: string;
};

type AccessClaims = { iss?: string; aud?: string | string[]; exp?: number; nbf?: number; email?: string };
let cachedJwks: { expiresAt: number; keys: JsonWebKey[] } | null = null;

function decodeBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "="));
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}
function parsePart<T>(value: string): T {
  return JSON.parse(new TextDecoder().decode(decodeBase64Url(value))) as T;
}
function roleFor(email: string, env: AccessEnvironment): Role | null {
  const normalized = email.toLowerCase();
  const matches = (list: string | undefined) => (list ?? "").split(",").map((item) => item.trim().toLowerCase()).filter(Boolean).includes(normalized);
  if (matches(env.CHIEF_OF_STAFF_ADMIN_EMAILS)) return "admin";
  if (matches(env.CHIEF_OF_STAFF_OPERATOR_EMAILS)) return "operator";
  if (matches(env.CHIEF_OF_STAFF_VIEWER_EMAILS)) return "viewer";
  return null;
}
async function getJwks(issuer: string): Promise<JsonWebKey[]> {
  if (cachedJwks && cachedJwks.expiresAt > Date.now()) return cachedJwks.keys;
  const response = await fetch(issuer + "/cdn-cgi/access/certs", { headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error("Access signing keys unavailable.");
  const body = await response.json() as { keys?: JsonWebKey[] };
  if (!Array.isArray(body.keys) || body.keys.length === 0) throw new Error("Access signing keys invalid.");
  cachedJwks = { keys: body.keys, expiresAt: Date.now() + 5 * 60_000 };
  return body.keys;
}
async function authenticate(request: Request, env: AccessEnvironment): Promise<{ email: string; role: Role } | null> {
  const aud = env.CHIEF_OF_STAFF_ACCESS_AUD?.trim();
  const issuer = (env.CHIEF_OF_STAFF_ACCESS_ISSUER ?? "https://intro2society.cloudflareaccess.com").replace(/\/$/, "");
  if (!aud) throw new Error("Chief of Staff Access audience is not configured.");
  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!token || token.length > 16_384) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const header = parsePart<{ alg?: string; kid?: string }>(parts[0]);
    if (header.alg !== "RS256" || !header.kid) return null;
    const claims = parsePart<AccessClaims>(parts[1]);
    const now = Math.floor(Date.now() / 1000);
    const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (claims.iss !== issuer || !audiences.includes(aud) ||
      typeof claims.exp !== "number" || claims.exp <= now ||
      (typeof claims.nbf === "number" && claims.nbf > now) ||
      typeof claims.email !== "string") return null;
    const jwk = (await getJwks(issuer)).find((key) => (key as JsonWebKey & { kid?: string }).kid === header.kid);
    if (!jwk) return null;
    const publicKey = await crypto.subtle.importKey(
      "jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]
    );
    const valid = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5", publicKey, decodeBase64Url(parts[2]),
      new TextEncoder().encode(parts[0] + "." + parts[1])
    );
    if (!valid) return null;
    const email = claims.email.trim().toLowerCase();
    const role = roleFor(email, env);
    return role ? { email, role } : null;
  } catch {
    return null;
  }
}
async function readBoundedBody(request: Request, limit: number): Promise<string | null> {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}
function jsonError(message: string, status: number): Response {
  return Response.json({ error: message }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function handleChiefOfStaffApiRequest(request: Request, env: Env): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname !== "/api/chief-of-staff" && !url.pathname.startsWith("/api/chief-of-staff/")) return null;
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: { Allow: "GET, POST, PATCH, OPTIONS" } });
  if (!["GET", "POST", "PATCH"].includes(request.method)) return jsonError("Method not allowed.", 405);
  const contentLengthHeader = request.headers.get("Content-Length");
  if (contentLengthHeader !== null) {
    if (!/^[0-9]+$/.test(contentLengthHeader)) return jsonError("Invalid Content-Length.", 400);
    const contentLength = Number(contentLengthHeader);
    if (!Number.isSafeInteger(contentLength)) return jsonError("Invalid Content-Length.", 400);
    if (contentLength > 16_384) return jsonError("Request body too large.", 413);
  }
  const contentType = request.headers.get("Content-Type");
  const mediaType = contentType?.split(";", 1)[0].trim().toLowerCase();
  if (request.method !== "GET" && mediaType !== "application/json") {
    return jsonError("Content-Type must be application/json.", 415);
  }
  const environment = env as AccessEnvironment;
  if (!environment.ChiefOfStaffStore) return jsonError("Chief of Staff storage is not configured.", 503);
  if (!environment.CHIEF_OF_STAFF_ACCESS_AUD || !environment.CHIEF_OF_STAFF_ADMIN_EMAILS) {
    return jsonError("Chief of Staff organization access is not configured. This endpoint remains closed.", 503);
  }
  const identity = await authenticate(request, environment);
  if (!identity) return jsonError("Authentication required.", 401);
  const parts = url.pathname.replace(/^\/api\/chief-of-staff\/?/, "").split("/").filter(Boolean);
  if (request.method === "GET" && parts.length === 1 && parts[0] === "session") {
    return Response.json({ role: identity.role }, { headers: { "Cache-Control": "no-store" } });
  }
  if (request.method === "GET" && parts.length === 1 && parts[0] === "services") {
    if (!environment.INTRO2SOCIETY_HUB) return jsonError("Service hub binding is not configured.", 503);
    try {
      const health = await environment.INTRO2SOCIETY_HUB.fetch(new Request("https://internal.invalid/__hub/check", { signal: AbortSignal.timeout(5_000) }));
      const contentType = health.headers.get("content-type") ?? "";
      if (!contentType.includes("application/json")) return jsonError("Service hub returned an invalid health response.", 502);
      const payload = await health.json() as { ok?: unknown; services?: unknown };
      if (!payload.services || typeof payload.services !== "object") return jsonError("Service hub returned an incomplete health response.", 502);
      return Response.json({
        ok: payload.ok === true,
        services: payload.services,
        checkedAt: new Date().toISOString()
      }, { headers: { "Cache-Control": "no-store" } });
    } catch {
      return jsonError("Service hub health check failed.", 502);
    }
  }
  const isDecision = parts[0] === "approvals" && parts.length === 3 && parts[2] === "decision";
  if (isDecision && identity.role !== "admin") return jsonError("Administrator role required.", 403);
  if (request.method !== "GET" && identity.role === "viewer") return jsonError("Operator role required.", 403);
  const path = "/" + parts.join("/");
  const target = new URL("https://chief-of-staff.internal" + path);
  target.search = url.search;
  const body = request.method === "GET" ? undefined : await readBoundedBody(request, 16_384);
  if (request.method !== "GET" && body === null) return jsonError("Request body too large.", 413);
  const stub = environment.ChiefOfStaffStore.get(environment.ChiefOfStaffStore.idFromName("intro2society-organization"));
  const headers = new Headers({ "X-Organization-Actor": identity.email });
  if (body !== undefined) headers.set("Content-Type", "application/json");
  return stub.fetch(new Request(target, { method: request.method, headers, body }));
}
