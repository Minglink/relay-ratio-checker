import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { readSub2ApiMultiplier, sub2ApiBillingUrl, sub2ApiUsageUrl } from "../src/sub2api.js";

test("reads Sub2API effective multiplier and current billing fields", async (t) => {
  const server = createServer((request, response) => {
    response.setHeader("Content-Type", "application/json");
    assert.equal(request.url, "/v1/sub2api/billing");
    assert.equal(request.headers.authorization, "Bearer secret");
    response.end(JSON.stringify({
      object: "sub2api.key_billing",
      group_rate_multiplier: 0.1,
      user_rate_multiplier: 0.08,
      resolved_rate_multiplier: 0.08,
      effective_rate_multiplier: 0.08,
      peak_rate_enabled: true,
      applied_peak_multiplier: 1,
      observed_at: "2026-07-23T00:00:00Z"
    }));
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
  const info = await readSub2ApiMultiplier({ baseUrl, apiKey: "secret", protocol: "openai-compatible" });
  assert.equal(info.value, 0.08);
  assert.equal(info.source, "sub2api");
  assert.equal(info.groupRateMultiplier, 0.1);
  assert.equal(info.userRateMultiplier, 0.08);
  assert.equal(sub2ApiBillingUrl(`${baseUrl}/v1`), `${baseUrl}/v1/sub2api/billing`);
  assert.equal(sub2ApiUsageUrl(`${baseUrl}/v1`), `${baseUrl}/v1/usage`);
});
