export function isAllowedOrigin(origin, requestOrigin, allowedOrigin) {
  if (!origin) return true;
  return origin === requestOrigin || Boolean(allowedOrigin && origin === allowedOrigin);
}
