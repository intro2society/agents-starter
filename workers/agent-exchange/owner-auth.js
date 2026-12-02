let cachedKeys;
let cachedAt = 0;

function decodeSegment(segment) {
  const normalized = segment.replaceAll("-", "+").replaceAll("_", "/");
  const padded = normalized + "=".repeat((4 - normalized.length % 4) % 4);
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(padded), (char) => char.charCodeAt(0))));
}

function decodeBytes(segment) {
  const normalized = segment.replaceAll("-", "+").replaceAll("_", "/");
  const padded = normalized + "=".repeat((4 - normalized.length % 4) % 4);
  return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
}

function issuerUrl(value) {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.port || url.pathname !== "/" || url.search || url.hash) return null;
    return url.origin;
  } catch {
    return null;
  }
}

async function getKeys(issuer, fetcher) {
  if (cachedKeys && Date.now() - cachedAt < 300000) return cachedKeys;
  const response = await fetcher(`${issuer}/cdn-cgi/access/certs`, {
    headers: { accept: "application/json" },
    redirect: "error",
  });
  if (!response.ok) throw new Error("Cloudflare Access signing keys are unavailable.");
  const body = await response.json();
  if (!Array.isArray(body.keys) || body.keys.length === 0) throw new Error("Cloudflare Access signing keys are invalid.");
  cachedKeys = body.keys;
  cachedAt = Date.now();
  return cachedKeys;
}

/**
 * Verify the Cloudflare Access assertion. Never trust identity headers alone:
 * the signed JWT, issuer, audience and time claims are all checked here.
 */
export async function verifyAccessIdentity(request, env, fetcher = fetch) {
  const token = request.headers.get("cf-access-jwt-assertion");
  const issuer = issuerUrl(env.ACCESS_ISSUER);
  const audience = env.ACCESS_AUD;
  if (!token || !issuer || typeof audience !== "string" || !audience.trim()) return null;

  const parts = token.split(".");
  if (parts.length !== 3) return null;

  try {
    const header = decodeSegment(parts[0]);
    const claims = decodeSegment(parts[1]);
    if (header.alg !== "RS256" || typeof header.kid !== "string") return null;
    if (claims.iss !== issuer || !(Array.isArray(claims.aud) ? claims.aud : [claims.aud]).includes(audience)) return null;

    const now = Math.floor(Date.now() / 1000);
    if (!Number.isFinite(claims.exp) || claims.exp <= now) return null;
    if (Number.isFinite(claims.nbf) && claims.nbf > now + 60) return null;
    if (Number.isFinite(claims.iat) && claims.iat > now + 60) return null;
    if (typeof claims.sub !== "string" || !claims.sub.trim() || typeof claims.email !== "string" || !claims.email.includes("@")) return null;

    const jwk = (await getKeys(issuer, fetcher)).find((key) => key.kid === header.kid && key.kty === "RSA" && key.use === "sig");
    if (!jwk) return null;
    const publicKey = await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
    const valid = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      publicKey,
      decodeBytes(parts[2]),
      new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
    );
    if (!valid) return null;

    return {
      subject: claims.sub,
      email: claims.email.toLowerCase(),
      name: typeof claims.name === "string" ? claims.name.slice(0, 160) : "",
    };
  } catch {
    return null;
  }
}
