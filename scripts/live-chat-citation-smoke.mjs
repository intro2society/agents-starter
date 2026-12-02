const base = "https://theintro2society.org";

const response = await fetch(base + "/api/chat", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    messages: [{
      role: "user",
      content: "Research Cloudflare Browser Rendering using official Cloudflare documentation as your primary source. Explain it in 2-3 sentences and include the exact HTTPS source URLs you consulted. Prefer developers.cloudflare.com."
    }]
  }),
  signal: AbortSignal.timeout(90000)
});

const body = await response.text();
let payload = {};
try {
  payload = JSON.parse(body);
} catch {
  throw new Error("Chat endpoint returned non-JSON HTTP " + response.status);
}

if (!response.ok) {
  if (String(payload.error ?? "").includes("4006")) {
    console.log("SKIP: Workers AI free daily quota exhausted (error 4006); no retry made.");
    process.exit(0);
  }
  throw new Error("Chat endpoint returned HTTP " + response.status);
}

const answer = payload.choices?.[0]?.message?.content;
if (typeof answer !== "string" || answer.length < 30) {
  throw new Error("Chat endpoint returned no substantive assistant answer");
}

const urls = [...new Set(answer.match(/https:\/\/[^\s)\]}>]+/g) ?? [])];
if (urls.length === 0) {
  throw new Error("Chat answer contained no HTTPS source URL");
}

const hosts = [...new Set(urls.map((value) => {
  try {
    return new URL(value.replace(/[.,;]+$/, "")).hostname;
  } catch {
    return null;
  }
}).filter(Boolean))];

if (hosts.length === 0) {
  throw new Error("Chat answer contained no valid HTTPS source URL");
}

const hasOfficialCloudflareSource = hosts.some((host) =>
  host === "developers.cloudflare.com" || host === "blog.cloudflare.com"
);
if (!hasOfficialCloudflareSource) {
  throw new Error("Chat answer cited URLs but none came from official Cloudflare documentation or its engineering blog");
}

console.log(JSON.stringify({
  result: "PASS",
  endpointStatus: response.status,
  sourceCount: urls.length,
  officialCloudflareSource: true,
  sourceHosts: hosts.slice(0, 8)
}, null, 2));
