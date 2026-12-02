export function isAllowedOrigin(origin, requestOrigin, allowedOrigin) {
  if (!origin) return true;
  return origin === requestOrigin || Boolean(allowedOrigin && origin === allowedOrigin);
}

export function addVaryOrigin(headers) {
  const values = (headers.get("vary") || "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  if (!values.some((value) => value.toLowerCase() === "origin")) {
    values.push("Origin");
  }
  headers.set("vary", values.join(", "));
  return headers;
}
