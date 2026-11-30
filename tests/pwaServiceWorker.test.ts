import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("../public/sw.js", import.meta.url), "utf8");

test("PWA shell caches the app entry point and versioned shell assets", () => {
  assert.match(source, /intro2society-shell-v2/);
  assert.match(source, /cache\.addAll\(SHELL\)/);
  assert.match(source, /request\.destination === "script"/);
  assert.match(source, /request\.destination === "style"/);
  assert.match(source, /url\.pathname\.startsWith\("\/assets\/"\)/);
  assert.match(source, /cache\.put\(request, response\.clone\(\)\)/);
});

test("PWA service worker never caches API, agent, or OAuth responses", () => {
  assert.match(source, /pathname\.startsWith\("\/api\/"\)/);
  assert.match(source, /pathname\.startsWith\("\/agents\/"\)/);
  assert.match(source, /pathname\.startsWith\("\/oauth\/"\)/);
  assert.match(source, /isPrivateOrDynamic\(url\.pathname\)/);
});

test("offline navigation falls back to the cached application shell", () => {
  assert.match(source, /\.catch\(\(\) => caches\.match\("\/"\)\)/);
});
