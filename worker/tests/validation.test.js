import test from "node:test";
import assert from "node:assert/strict";
import { constantTimeEqual, validJobInput } from "../src/index.js";

test("constantTimeEqual accepts identical non-empty tokens", () => {
  assert.equal(constantTimeEqual("secret-token", "secret-token"), true);
});

test("constantTimeEqual rejects different, empty and missing tokens", () => {
  assert.equal(constantTimeEqual("secret-token", "other-token"), false);
  assert.equal(constantTimeEqual("", ""), false);
  assert.equal(constantTimeEqual(undefined, "secret-token"), false);
});

test("validJobInput accepts only supported job types and required fields", () => {
  assert.deepEqual(validJobInput({
    channelId: "primary",
    type: "research",
    title: "Research a topic",
    payload: { language: "en" }
  }), {
    channelId: "primary",
    type: "research",
    title: "Research a topic",
    payload: { language: "en" }
  });
  assert.equal(validJobInput({ channelId: "primary", type: "unknown", title: "Task" }), null);
  assert.equal(validJobInput({ channelId: "primary", type: "script", title: " " }), null);
});
