import assert from "node:assert/strict";
import test from "node:test";
import { createOwnerPage } from "./owner-page.js";

test("owner portal uses the protected /exchange/api/owner path", () => {
  const html = createOwnerPage();
  assert.match(html, /fetch\("\/exchange\/api\/owner\/me"/);
  assert.match(html, /fetch\("\/exchange\/api\/owner\/agents\/register"/);
  assert.match(html, /\/exchange\/api\/owner\/agents\//);
  assert.doesNotMatch(html, /fetch\("\/api\/owner\//);
  assert.match(html, /noindex,nofollow/);
});
