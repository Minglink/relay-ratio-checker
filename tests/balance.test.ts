import test from "node:test";
import assert from "node:assert/strict";
import { readBalance, runMeasuredProbe } from "../src/probe.js";
import { createServer } from "node:http";
import { once } from "node:events";

test("does not assume USD when the balance unit is absent", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ balance: 100 }), { status: 200, headers: { "Content-Type": "application/json" } });
  try {
    await assert.rejects(
      readBalance({ baseUrl: "https://relay.example.com", model: "model", protocol: "openai-compatible" }, { balanceUrl: "https://relay.example.com/balance", balanceDirection: "decrease" }),
      /balance unit is unknown/
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("reads quota scale and increase-direction balances", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ remaining: 100000, unit: "quota", scale: 0.000001 }), { status: 200, headers: { "Content-Type": "application/json" } });
  try {
    const snapshot = await readBalance(
      { baseUrl: "https://relay.example.com", model: "model", protocol: "openai-compatible" },
      { balanceUrl: "https://relay.example.com/balance", balanceDirection: "increase" }
    );
    assert.equal(snapshot.unit, "quota");
    assert.equal(snapshot.scale, 0.000001);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("subtracts measured background activity from probe charge", async (t) => {
  let balance = 100;
  let balanceReads = 0;
  const server = createServer((request, response) => {
    response.setHeader("Content-Type", "application/json");
    if (request.url === "/balance") {
      balanceReads += 1;
      if (balanceReads === 2) balance -= 0.00001;
      response.end(JSON.stringify({ balance, unit: "USD" }));
      return;
    }
    if (request.url === "/v1/chat/completions") {
      balance -= 0.00007;
      response.end(JSON.stringify({ usage: { prompt_tokens: 10, completion_tokens: 1 } }));
      return;
    }
    response.statusCode = 404;
    response.end(JSON.stringify({ error: "not found" }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const result = await runMeasuredProbe(
    { baseUrl: `http://127.0.0.1:${address.port}`, model: "gpt-4o", protocol: "openai-compatible" },
    { model: "gpt-4o", input: 2.5, output: 10, currency: "USD", source: "test", asOf: "2026-01-01", unit: "per_1m_tokens" },
    { balanceUrl: `http://127.0.0.1:${address.port}/balance`, balanceDirection: "decrease", profiles: [{ name: "test", inputSize: "small", maxOutputTokens: 1, purpose: "mixed" }], repeats: 1, backgroundWindowMs: 0, settleDelayMs: 0, settleTimeoutMs: 0, pollIntervalMs: 1, maxBackgroundChargeUsd: 0.1, stopOnAnomaly: true, confirmCharge: true }
  );
  assert.equal(result.available, true);
  assert.ok(Math.abs((result.samples[0]?.correctedChargeUsd ?? 0) - 0.00006) < 1e-9);
});

test("records a failed request that still changed the balance", async (t) => {
  let balance = 100;
  const server = createServer((request, response) => {
    response.setHeader("Content-Type", "application/json");
    if (request.url === "/balance") {
      response.end(JSON.stringify({ balance, unit: "USD" }));
      return;
    }
    balance -= 0.00007;
    response.statusCode = 500;
    response.end(JSON.stringify({ error: "upstream failed after charge" }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const result = await runMeasuredProbe(
    { baseUrl: `http://127.0.0.1:${address.port}`, model: "gpt-4o", protocol: "openai-compatible" },
    { model: "gpt-4o", input: 2.5, output: 10, currency: "USD", source: "test", asOf: "2026-01-01", unit: "per_1m_tokens" },
    { balanceUrl: `http://127.0.0.1:${address.port}/balance`, balanceDirection: "decrease", profiles: [{ name: "test", inputSize: "small", maxOutputTokens: 1, purpose: "mixed" }], repeats: 1, backgroundWindowMs: 0, settleDelayMs: 0, settleTimeoutMs: 0, pollIntervalMs: 1, maxBackgroundChargeUsd: 0.1, stopOnAnomaly: true, confirmCharge: true }
  );
  assert.equal(result.available, false);
  assert.equal(result.samples[0]?.requestStatus, "failed");
  assert.equal(result.samples[0]?.balanceChangedAfterFailure, true);
});

test("prefers an authoritative charge endpoint over balance deltas", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/balance")) return new Response(JSON.stringify({ balance: 100, unit: "USD" }), { status: 200, headers: { "Content-Type": "application/json" } });
    if (url.endsWith("/v1/chat/completions")) return new Response(JSON.stringify({ id: "req-1", usage: { prompt_tokens: 10, completion_tokens: 1 } }), { status: 200, headers: { "Content-Type": "application/json" } });
    if (url.endsWith("/charge/req-1")) return new Response(JSON.stringify({ cost: 0.00007, unit: "USD" }), { status: 200, headers: { "Content-Type": "application/json" } });
    return new Response(JSON.stringify({ error: "not found" }), { status: 404, headers: { "Content-Type": "application/json" } });
  };
  try {
    const result = await runMeasuredProbe(
      { baseUrl: "https://relay.example.com", model: "gpt-4o", protocol: "openai-compatible" },
      { model: "gpt-4o", input: 2.5, output: 10, currency: "USD", source: "test", asOf: "2026-01-01", unit: "per_1m_tokens" },
      { balanceUrl: "https://relay.example.com/balance", balanceDirection: "decrease", profiles: [{ name: "test", inputSize: "small", maxOutputTokens: 1, purpose: "mixed" }], repeats: 1, backgroundWindowMs: 0, settleDelayMs: 0, settleTimeoutMs: 0, pollIntervalMs: 1, chargeUrl: "https://relay.example.com/charge/{{requestId}}", chargePath: "cost", chargeUnit: "USD", stopOnAnomaly: true, confirmCharge: true }
    );
    assert.equal(result.billingSource.type, "charge-record");
    assert.equal(result.billingSource.authoritative, true);
    assert.equal(result.samples[0]?.chargeUsd, 0.00007);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("polls until a delayed balance charge settles", async () => {
  const originalFetch = globalThis.fetch;
  let balanceCalls = 0;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/balance")) {
      balanceCalls += 1;
      const balance = balanceCalls >= 4 ? 99.99993 : 100;
      return new Response(JSON.stringify({ balance, unit: "USD" }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response(JSON.stringify({ usage: { prompt_tokens: 10, completion_tokens: 1 } }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    const result = await runMeasuredProbe(
      { baseUrl: "https://relay.example.com", model: "gpt-4o", protocol: "openai-compatible" },
      { model: "gpt-4o", input: 2.5, output: 10, currency: "USD", source: "test", asOf: "2026-01-01", unit: "per_1m_tokens" },
      { balanceUrl: "https://relay.example.com/balance", balanceDirection: "decrease", profiles: [{ name: "test", inputSize: "small", maxOutputTokens: 1, purpose: "mixed" }], repeats: 1, backgroundWindowMs: 0, settleDelayMs: 0, settleTimeoutMs: 20, pollIntervalMs: 1, maxBackgroundChargeUsd: 0.1, stopOnAnomaly: true, confirmCharge: true }
    );
    assert.equal(result.available, true);
    assert.ok(balanceCalls >= 4);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
