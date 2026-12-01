import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const server = readFileSync(new URL("../src/server.ts", import.meta.url), "utf8");
const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");

function documentedDefault(name: string): string {
  const match = server.match(new RegExp(`const ${name} = ["']([^"']+)["']`));
  assert.ok(match, `Missing source default for ${name}`);
  return match[1];
}

test("README model defaults stay aligned with the Worker source", () => {
  const chatModel = documentedDefault("DEFAULT_CHAT_MODEL");
  const taskModel = documentedDefault("DEFAULT_TASK_MODEL");

  assert.ok(
    readme.includes("- `AI_CHAT_MODEL` → `" + chatModel + "`"),
    "README chat model default must match src/server.ts"
  );
  assert.ok(
    readme.includes("- `AI_TASK_MODEL` → `" + taskModel + "`"),
    "README task model default must match src/server.ts"
  );
});
