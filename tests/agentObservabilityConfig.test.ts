import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const config = JSON.parse(
  readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8")
) as {
  observability?: {
    enabled?: boolean;
    head_sampling_rate?: number;
    redact_query_string?: boolean;
    logs?: {
      enabled?: boolean;
      head_sampling_rate?: number;
      invocation_logs?: boolean;
      persist?: boolean;
    };
    traces?: {
      enabled?: boolean;
      head_sampling_rate?: number;
      persist?: boolean;
    };
  };
};

test("agent Worker enables query-redacted Workers observability", () => {
  const observability = config.observability;

  assert.ok(observability);
  assert.equal(observability.enabled, true);
  assert.equal(observability.redact_query_string, true);
  assert.equal(observability.logs?.enabled, true);
  assert.equal(observability.logs?.invocation_logs, true);
  assert.equal(observability.logs?.persist, true);
  assert.equal(observability.traces?.enabled, true);
  assert.equal(observability.traces?.persist, true);
});

test("agent Worker keeps telemetry sampling within conservative bounds", () => {
  const observability = config.observability;

  assert.ok(observability);
  assert.equal(observability.head_sampling_rate, 0.1);
  assert.equal(observability.logs?.head_sampling_rate, 0.1);
  assert.equal(observability.traces?.head_sampling_rate, 0.05);

  for (const rate of [
    observability.head_sampling_rate,
    observability.logs?.head_sampling_rate,
    observability.traces?.head_sampling_rate
  ]) {
    assert.equal(typeof rate, "number");
    assert.ok(rate >= 0 && rate <= 0.1);
  }
});
