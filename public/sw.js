const CACHE = "intro2society-shell-v3";
const SHELL = ["/", "/manifest.webmanifest", "/icon.svg"];
const isPrivateOrDynamic = (pathname) =>
  pathname.startsWith("/api/") ||
  pathname.startsWith("/agents/") ||
  pathname.startsWith("/oauth/") ||
  pathname.startsWith("/exchange/api/") ||
  pathname.startsWith("/exchange/admin") ||
  pathname.startsWith("/exchange/mcp") ||
  pathname.startsWith("/exchange/a2a") ||
  pathname.startsWith("/exchange/.well-known/");

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith("intro2society-shell-") && key !== CACHE)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);

  if (
    request.method !== "GET" ||
    url.origin !== self.location.origin ||
    isPrivateOrDynamic(url.pathname)
  ) {
    return;
  }

  if (request.mode === "navigate") {
    // Only the real site homepage belongs in the offline shell cache.
    // Marketplace and other routed pages must never overwrite the cached root.
    if (url.pathname !== "/") return;
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            void caches.open(CACHE).then((cache) => cache.put("/", copy));
          }
          return response;
        })
        .catch(() => caches.match("/"))
    );
    return;
  }

  const isAppAsset =
    request.destination === "script" ||
    request.destination === "style" ||
    request.destination === "font" ||
    request.destination === "image" ||
    url.pathname.startsWith("/assets/") ||
    url.pathname === "/manifest.webmanifest" ||
    url.pathname === "/icon.svg";

  if (!isAppAsset) return;

  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const cached = await cache.match(request);
      if (cached) return cached;

      try {
        const response = await fetch(request);
        if (response.ok && response.type === "basic") {
          await cache.put(request, response.clone());
        }
        return response;
      } catch {
        return Response.error();
      }
    })
  );
});
