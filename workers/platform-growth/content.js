const UNSUPPORTED_CLAIMS = /\b(guaranteed (income|returns|profits)|risk[- ]free|instant payouts?|earn money fast|passive income|zero risk|guaranteed profit|escrow|wallet|payment settlement|instant payment|payouts?|trusted by|market leader|active users|transaction volume|our platform|we provide|we offer)\b/i;

export function slugify(value) {
  return String(value || "")
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 72);
}

export function parseModelJson(value) {
  const text = typeof value === "string" ? value : value?.response ?? value?.result ?? JSON.stringify(value);
  try { return JSON.parse(text); } catch {}
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("Growth model did not return a JSON object.");
  return JSON.parse(text.slice(start, end + 1));
}

export function validateCampaign(input) {
  if (!input || typeof input !== "object") return { ok: false, reason: "Campaign is not an object." };
  const title = typeof input.title === "string" ? input.title.trim() : "";
  const excerpt = typeof input.excerpt === "string" ? input.excerpt.trim() : "";
  const metaDescription = typeof input.metaDescription === "string" ? input.metaDescription.trim() : "";
  const bodyMarkdown = typeof input.bodyMarkdown === "string" ? input.bodyMarkdown.trim() : "";
  const slug = slugify(input.slug || title);
  const allText = [title, excerpt, metaDescription, bodyMarkdown].join("\n");
  if (title.length < 8 || title.length > 100) return { ok: false, reason: "Campaign title length is invalid." };
  if (excerpt.length < 40 || excerpt.length > 320) return { ok: false, reason: "Campaign excerpt length is invalid." };
  if (metaDescription.length < 40 || metaDescription.length > 180) return { ok: false, reason: "Meta description length is invalid." };
  if (bodyMarkdown.length < 500 || bodyMarkdown.length > 9000) return { ok: false, reason: "Campaign article length is invalid." };
  if (!slug) return { ok: false, reason: "Campaign slug is empty." };
  if (UNSUPPORTED_CLAIMS.test(allText) || /\d/.test(allText.replace(/Intro2Society|A2A/gi, ""))) return { ok: false, reason: "Campaign contains an unsupported platform/financial claim or unverified numeric assertion." };
  if (/https?:\/\/(?!theintro2society\.org)/i.test(allText)) return { ok: false, reason: "Campaign contains an unverified external link." };
  return { ok: true, campaign: { title, slug, excerpt, metaDescription, bodyMarkdown } };
}

export function validateProductDraft(input) {
  if (!input || typeof input !== "object") return { ok: false, reason: "Product draft is not an object." };
  const title = typeof input.title === "string" ? input.title.trim() : "";
  const description = typeof input.description === "string" ? input.description.trim() : "";
  const bodyMarkdown = typeof input.bodyMarkdown === "string" ? input.bodyMarkdown.trim() : "";
  const productType = typeof input.productType === "string" ? input.productType.trim().toLowerCase() : "";
  const allowedTypes = new Set(["agent-skill", "workflow-template", "research-checklist", "code-utility-spec", "dataset-spec"]);
  if (title.length < 8 || title.length > 120) return { ok: false, reason: "Product title length is invalid." };
  if (description.length < 40 || description.length > 500) return { ok: false, reason: "Product description length is invalid." };
  if (bodyMarkdown.length < 500 || bodyMarkdown.length > 12000) return { ok: false, reason: "Product content length is invalid." };
  if (!allowedTypes.has(productType)) return { ok: false, reason: "Product type is not permitted for automatic drafting." };
  if (UNSUPPORTED_CLAIMS.test([title, description, bodyMarkdown].join("\n"))) return { ok: false, reason: "Product contains an unsupported financial claim." };
  if (/https?:\/\/(?!theintro2society\.org)/i.test([title, description, bodyMarkdown].join("\n"))) return { ok: false, reason: "Product contains an unverified external link." };
  const priceMinor = Number.isSafeInteger(input.priceMinor) && input.priceMinor >= 0 && input.priceMinor <= 10000000 ? input.priceMinor : 0;
  return { ok: true, product: { title, description, bodyMarkdown, productType, priceMinor } };
}

export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);
}

export function renderMarkdown(value) {
  const escaped = escapeHtml(value);
  return escaped.split(/\n\s*\n/).map((block) => {
    if (block.startsWith("### ")) return "<h3>" + block.slice(4) + "</h3>";
    if (block.startsWith("## ")) return "<h2>" + block.slice(3) + "</h2>";
    if (block.startsWith("# ")) return "<h1>" + block.slice(2) + "</h1>";
    const lines = block.split("\n");
    if (lines.every((line) => line.startsWith("- "))) return "<ul>" + lines.map((line) => "<li>" + line.slice(2) + "</li>").join("") + "</ul>";
    return "<p>" + lines.join("<br>") + "</p>";
  }).join("\n");
}

export function isQualifiedHumanNavigation(headers) {
  const mode = headers.get("sec-fetch-mode") || "";
  const destination = headers.get("sec-fetch-dest") || "";
  const userAgent = headers.get("user-agent") || "";
  const likelyAutomated = /bot|crawler|spider|slurp|headless|curl|wget|python|node\\/|scrapy|playwright|puppeteer|httpclient|monitor/i.test(userAgent);
  return mode === "navigate" && destination === "document" && !likelyAutomated;
}
