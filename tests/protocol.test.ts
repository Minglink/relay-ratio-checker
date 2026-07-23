import test from "node:test";
import assert from "node:assert/strict";
import { HttpError } from "../src/http.js";
import { buildProbeRequest, listModels, parseUsage, requestProbeCompletion } from "../src/protocol.js";

test("lists models and rejects responses without usage", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    if (String(input).endsWith("/v1/models")) {
      return new Response(JSON.stringify({ data: [{ id: "gpt-4o", owned_by: "test" }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: "OK" } }] }), {
      status: 200,
      headers: { "Content-Type": "application/json" }
    });
  };
  try {
    const target = { baseUrl: "https://relay.example.com", protocol: "openai-compatible" as const };
    const models = await listModels(target);
    assert.deepEqual(models.map((model) => model.id), ["gpt-4o"]);
    await assert.rejects(
      requestProbeCompletion({ ...target, model: "gpt-4o" }),
      /usage object/
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("surfaces HTTP status failures without exposing request secrets", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ error: "invalid key" }), {
    status: 401,
    headers: { "Content-Type": "application/json" }
  });
  try {
    await assert.rejects(
      listModels({ baseUrl: "https://relay.example.com", apiKey: "top-secret", protocol: "openai-compatible" }),
      (error: unknown) => error instanceof HttpError && error.status === 401 && !error.message.includes("top-secret")
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("normalizes cache tokens without double counting prompt tokens", () => {
  const usage = parseUsage({ prompt_tokens: "100", completion_tokens: "5", prompt_tokens_details: { cached_tokens: "20", cache_creation_tokens: 10 } });
  assert.deepEqual(usage, {
    inputTotal: 100,
    inputUncached: 70,
    output: 5,
    cacheRead: 20,
    cacheWrite: 10,
    inputSemantics: "total",
    unknownFields: []
  });
});

test("supports Responses usage and explicit uncached input semantics", () => {
  const usage = parseUsage({ input_tokens: 70, output_tokens: 5, input_tokens_details: { cached_tokens: 20 } }, "uncached");
  assert.equal(usage.inputTotal, 70);
  assert.equal(usage.inputUncached, 70);
  assert.equal(usage.cacheRead, 20);
});

test("rejects invalid token counts", () => {
  assert.throws(() => parseUsage({ prompt_tokens: -1, completion_tokens: 1 }), /valid input token count/);
  assert.throws(() => parseUsage({ prompt_tokens: 2.5, completion_tokens: 1 }), /valid input token count/);
});

test("supports Responses API paths, numeric usage strings, and changing probe nonces", async () => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
  globalThis.fetch = async (input, init) => {
    requests.push({ url: String(input), body: JSON.parse(String(init?.body)) as Record<string, unknown> });
    return new Response(JSON.stringify({ id: "resp-1", usage: { input_tokens: "70", output_tokens: "5", input_tokens_details: { cached_tokens: "20" } } }), {
      status: 200,
      headers: { "Content-Type": "application/json", "x-request-id": "request-1" }
    });
  };
  try {
    const target = { baseUrl: "https://relay.example.com", model: "gpt-4o", protocol: "openai-responses" as const, adapter: { responsesPath: "/responses", reasoningEffort: "xhigh" } };
    const first = await requestProbeCompletion(target, { name: "a", inputSize: "small", maxOutputTokens: 1, purpose: "input" });
    const second = await requestProbeCompletion(target, { name: "a", inputSize: "small", maxOutputTokens: 1, purpose: "input" });
    assert.equal(first.usage.cacheRead, 20);
    assert.equal(first.requestId, "request-1");
    assert.equal(requests[0]?.url, "https://relay.example.com/responses");
    assert.deepEqual(requests[0]?.body.reasoning, { effort: "xhigh" });
    assert.notEqual(requests[0]?.body.input, requests[1]?.body.input);
    assert.equal(second.usage.inputUncached, 50);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("maps model reasoning effort to Chat Completions request fields", () => {
  const request = buildProbeRequest(
    {
      baseUrl: "https://relay.example.com/v1",
      model: "gpt-5.6-luna",
      protocol: "openai-compatible",
      adapter: { reasoningEffort: "xhigh" }
    },
    { name: "reasoning", inputSize: "small", maxOutputTokens: 1, purpose: "mixed" },
    "nonce"
  );
  const body = JSON.parse(String(request.init.body)) as Record<string, unknown>;
  assert.equal(body.reasoning_effort, "xhigh");
});
