import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

test("CLI scan produces a JSON report from a local OpenAI-compatible mock", async () => {
  const server = createServer((request, response) => {
    response.setHeader("Content-Type", "application/json");
    if (request.url === "/v1/models") {
      response.end(JSON.stringify({ data: [{ id: "gpt-4o" }] }));
      return;
    }
    response.statusCode = 404;
    response.end(JSON.stringify({ error: "not found" }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const projectRoot = fileURLToPath(new URL("../", import.meta.url));
  const cliPath = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
  const child = spawn(process.execPath, [cliPath, "scan", "--base-url", `http://127.0.0.1:${address.port}`, "--price-file", "prices.example.json"], {
    cwd: projectRoot,
    env: { ...process.env, RELAY_API_KEY: "" }
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => { stdout += chunk.toString(); });
  child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
  const [code] = await once(child, "exit");
  server.closeAllConnections();
  server.close();
  assert.equal(code, 0, stderr);
  const result = JSON.parse(stdout) as { reports: Array<{ theoretical: { input?: number }; model: string; confidence: string; resultKind: string; warnings: string[] }> };
  assert.equal(result.reports[0]?.model, "gpt-4o");
  assert.equal(result.reports[0]?.theoretical.input, 0.08);
  assert.equal(result.reports[0]?.confidence, "configured");
  assert.equal(result.reports[0]?.resultKind, "configured");
  assert.ok(result.reports[0]?.warnings.some((warning) => warning.includes("price record")));
});

test("CLI scan reads the Sub2API effective multiplier", async () => {
  const server = createServer((request, response) => {
    response.setHeader("Content-Type", "application/json");
    if (request.url === "/v1/models") {
      response.end(JSON.stringify({ data: [{ id: "claude-sonnet-4-5" }] }));
      return;
    }
    if (request.url === "/v1/sub2api/billing") {
      assert.equal(request.headers.authorization, "Bearer secret");
      response.end(JSON.stringify({ effective_rate_multiplier: 0.08, group_rate_multiplier: 0.1 }));
      return;
    }
    response.statusCode = 404;
    response.end(JSON.stringify({ error: "not found" }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const projectRoot = fileURLToPath(new URL("../", import.meta.url));
  const cliPath = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
  const child = spawn(process.execPath, [cliPath, "scan", "--base-url", `http://127.0.0.1:${address.port}`, "--sub2api"], {
    cwd: projectRoot,
    env: { ...process.env, RELAY_API_KEY: "secret" }
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => { stdout += chunk.toString(); });
  child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
  const [code] = await once(child, "exit");
  server.closeAllConnections();
  server.close();
  assert.equal(code, 0, stderr);
  const result = JSON.parse(stdout) as { multiplier: { value: number; source: string }; reports: Array<{ multiplier?: { value: number }; theoretical: { input?: number } }> };
  assert.equal(result.multiplier.value, 0.08);
  assert.equal(result.multiplier.source, "sub2api");
  assert.equal(result.reports[0]?.multiplier?.value, 0.08);
  assert.equal(result.reports[0]?.theoretical.input, 0.08);
});

test("CLI Sub2API probe uses /v1/usage without a manual balance URL", async () => {
  let balance = 100;
  let probeRequests = 0;
  const server = createServer((request, response) => {
    response.setHeader("Content-Type", "application/json");
    if (request.url === "/v1/sub2api/billing") {
      response.end(JSON.stringify({ effective_rate_multiplier: 0.08 }));
      return;
    }
    if (request.url === "/v1/usage") {
      response.end(JSON.stringify({ balance, unit: "USD" }));
      return;
    }
    if (request.url === "/v1/chat/completions") {
      probeRequests += 1;
      balance -= 0.00001;
      response.end(JSON.stringify({ id: `probe-${probeRequests}`, usage: { prompt_tokens: 10, completion_tokens: 1 } }));
      return;
    }
    response.statusCode = 404;
    response.end(JSON.stringify({ error: "not found" }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const projectRoot = fileURLToPath(new URL("../", import.meta.url));
  const cliPath = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
  const child = spawn(process.execPath, [
    cliPath,
    "probe",
    "--base-url", `http://127.0.0.1:${address.port}`,
    "--model", "gpt-4o",
    "--sub2api",
    "--multiplier", "0.08",
    "--confirm-charge",
    "--background-window-ms", "0",
    "--settle-delay-ms", "0",
    "--settle-timeout-ms", "0",
    "--poll-interval-ms", "1",
    "--timeout-ms", "2000",
    "--max-total-charge", "1"
  ], {
    cwd: projectRoot,
    env: { ...process.env, RELAY_API_KEY: "secret" }
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => { stdout += chunk.toString(); });
  child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
  const [code] = await once(child, "exit");
  server.closeAllConnections();
  server.close();
  assert.equal(code, 0, stderr);
  const result = JSON.parse(stdout) as { measured?: { available: boolean; samples: unknown[] }; multiplier?: { value: number; source: string } };
  assert.equal(result.multiplier?.value, 0.08);
  assert.equal(result.multiplier?.source, "manual");
  assert.equal(result.measured?.available, true);
  assert.equal(result.measured?.samples.length, 5);
  assert.equal(probeRequests, 5);
});

test("CLI rejects unknown options and invalid numeric ranges", async () => {
  const projectRoot = fileURLToPath(new URL("../", import.meta.url));
  const cliPath = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
  const child = spawn(process.execPath, [cliPath, "probe", "--base-url", "https://relay.example.com", "--model", "gpt-4o", "--balance-url", "https://relay.example.com/balance", "--repeats", "2.5"], { cwd: projectRoot });
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
  const [code] = await once(child, "exit");
  assert.notEqual(code, 0);
  assert.match(stderr, /invalid value/);
});

test("CLI accepts explicit help command", async () => {
  const projectRoot = fileURLToPath(new URL("../", import.meta.url));
  const cliPath = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
  const child = spawn(process.execPath, [cliPath, "help"], { cwd: projectRoot });
  let stdout = "";
  child.stdout.on("data", (chunk) => { stdout += chunk.toString(); });
  const [code] = await once(child, "exit");
  assert.equal(code, 0);
  assert.match(stdout, /Relay Ratio Checker/);
});
