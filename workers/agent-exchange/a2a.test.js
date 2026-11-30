import test from "node:test";
import assert from "node:assert/strict";
import { parseA2ATextMessage } from "./a2a.js";

test("extracts text from a valid A2A user message", () => {
  assert.equal(parseA2ATextMessage({
    role: "user",
    parts: [
      { kind: "text", text: "Research the market." },
      { kind: "text", text: "Include source links." }
    ]
  }), "Research the market.\n\nInclude source links.");
});

test("rejects non-user roles and unsupported A2A part types", () => {
  assert.throws(() => parseA2ATextMessage({
    role: "agent", parts: [{ kind: "text", text: "hello" }]
  }), /user-role/);
  assert.throws(() => parseA2ATextMessage({
    role: "user", parts: [{ kind: "file", file: { name: "x.pdf" } }]
  }), /text parts only/);
});

test("rejects empty and oversized A2A message parts", () => {
  assert.throws(() => parseA2ATextMessage({
    role: "user", parts: [{ kind: "text", text: " " }]
  }), /1-3000/);
  assert.throws(() => parseA2ATextMessage({
    role: "user", parts: Array.from({ length: 11 }, () => ({ kind: "text", text: "x" }))
  }), /between 1 and 10/);
});
