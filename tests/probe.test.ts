import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { runMeasuredProbe } from "../src/probe.js";

test("runs an authorized balance-delta probe and returns a median ratio", async (t) => {
  let balance = 100;
  const server = createServer((request, response) => {
    response.setHeader("Content-Type", "application/json");
    if (request.url === "/balance") {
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
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const result = await runMeasuredProbe(
    { baseUrl, model: "gpt-4o", protocol: "openai-compatible", apiKey: "secret" },
    { model: "gpt-4o", input: 2.5, output: 10, currency: "USD", source: "test", asOf: "2026-01-01", unit: "per_1m_tokens" },
    {
      balanceUrl: `${baseUrl}/balance`,
      repeats: 1,
      profiles: [{ name: "test", inputSize: "small", maxOutputTokens: 1, purpose: "mixed" }],
      balanceDirection: "decrease",
      backgroundWindowMs: 0,
      settleDelayMs: 0,
      settleTimeoutMs: 0,
      pollIntervalMs: 1,
      timeoutMs: 2_000,
      stopOnAnomaly: true,
      confirmCharge: true
    }
  );
  assert.equal(result.available, true);
  assert.ok(result.ratio);
  assert.equal(result.samples.length, 1);
  assert.doesNotMatch(JSON.stringify(result), /secret/gi, "result shape should not include the API key");
});

test("does not make a request without explicit charge confirmation", async () => {
  const result = await runMeasuredProbe(
    { baseUrl: "http://127.0.0.1:1", model: "gpt-4o", protocol: "openai-compatible" },
    { model: "gpt-4o", input: 2.5, output: 10, currency: "USD", source: "test", asOf: "2026-01-01", unit: "per_1m_tokens" },
    { balanceUrl: "http://127.0.0.1:1/balance", balanceDirection: "decrease", stopOnAnomaly: true, confirmCharge: false }
  );
  assert.equal(result.available, false);
  assert.match(result.reason ?? "", /confirm-charge/);
});
