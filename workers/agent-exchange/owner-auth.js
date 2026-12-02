const decoder = new TextDecoder();
let cachedJwks;
let cachedAt = 0;
function decodePart(value) {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "="));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}
function parsePart(value) { return JSON.parse(decoder.decode(decodePart(value))); }
async function getJwks(issuer) {
  if (cachedJwks && Date.now() - cachedAt < 300000) return cachedJwks;
  const response = await fetch(issuer + "/cdn-cgi/access/certs", { headers: { accept: "application/json" } });
  if (!response.ok) throw new Error("Unable to retrieve Access signing keys.");
  const payload = await response.json();
  if (!Array.isArray(payload.keys)) throw new Error("Invalid Access signing keys.");
  cachedJwks = payload.keys; cachedAt = Date.now(); return cachedJwks;
}
export async function verifyOwnerIdentity(request, env) {
  const domain = String(env.CF_ACCESS_TEAM_DOMAIN || "").trim().replace(/\\/$/, "");
  const issuer = domain.startsWith("https://") ? domain : domain ? "https://" + domain : "";
  const audience = String(env.CF_ACCESS_AUD || "").trim();
  const allowed = String(env.OWNER_EMAILS || "").split(",").map((v) => v.trim().toLowerCase()).filter(Boolean);
  const assertion = request.headers.get("cf-access-jwt-assertion");
  if (!issuer || !audience || !allowed.length || !assertion) return null;
  try {
    const parts = assertion.split("."); if (parts.length !== 3) return null;
    const header = parsePart(parts[0]), claims = parsePart(parts[1]);
    const now = Math.floor(Date.now() / 1000);
    if (header.alg !== "RS256" || typeof header.kid !== "string" || claims.iss !== issuer || !Number.isFinite(claims.exp) || claims.exp <= now || (claims.nbf && claims.nbf > now)) return null;
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!aud.includes(audience) || typeof claims.email !== "string") return null;
    const email = claims.email.trim().toLowerCase(); if (!allowed.includes(email) || claims.email_verified === false) return null;
    const jwk = (await getJwks(issuer)).find((key) => key.kid === header.kid && key.kty === "RSA"); if (!jwk) return null;
    const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, decodePart(parts[2]), new TextEncoder().encode(parts[0] + "." + parts[1]));
    return ok ? { email, subject: typeof claims.sub === "string" ? claims.sub : null } : null;
  } catch { return null; }
}