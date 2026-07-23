import test from "node:test";
import assert from "node:assert/strict";
import { modelLookupCandidates, normalizeModelId } from "../src/model-normalize.js";

test("normalizes provider prefixes and model suffixes", () => {
  assert.equal(normalizeModelId("OpenAI/GPT-4o-2024-05-13"), "openai/gpt-4o-2024-05-13");
  assert.equal(normalizeModelId("gpt-5.2-codex@low"), "gpt-5-2-codex-low");
  assert.equal(normalizeModelId("anthropic/claude-opus-4.8-v1:0[1m]"), "anthropic/claude-opus-4-8-v1");
});

test("keeps useful lookup fallbacks", () => {
  assert.deepEqual(modelLookupCandidates("OpenAI/GPT-4o"), ["openai/gpt-4o", "gpt-4o"]);
});
