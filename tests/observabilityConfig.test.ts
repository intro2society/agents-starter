import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const config = JSON.parse(
  readFileSync(new URL("../wrangler.exchange.jsonc", import.meta.url), "utf8")
) as {
  observability?: {
    redact_query_string?: boolean;
  };
};

test("Agent Exchange telemetry redacts request query strings", () => {
  assert.equal(config.observability?.redact_query_string, true);
});
