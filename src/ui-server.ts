import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { renderReportMarkdown, renderScanMarkdown } from "./report.js";

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_PATH = join(PROJECT_ROOT, "dist", "cli.js");
const UI_ROOT = join(PROJECT_ROOT, "ui");
const MAX_BODY_BYTES = 64 * 1024;
const MAX_CLI_OUTPUT_BYTES = 4 * 1024 * 1024;

type UiRequest = {
  action?: "scan" | "probe";
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  sub2api?: boolean;
  multiplier?: number | string;
  reasoningEffort?: string;
  repeats?: number | string;
  settleTimeoutMs?: number | string;
  timeoutMs?: number | string;
  maxTotalCharge?: number | string;
  balanceSource?: "balance" | "actual-cost";
  confirmCharge?: boolean;
};

type ModelsRequest = {
  baseUrl?: string;
  apiKey?: string;
};

export function startUiServer(port = Number(process.env.PORT ?? 4173), host = process.env.UI_HOST ?? "127.0.0.1"): void {
  const server = createServer((request, response) => {
    void handleRequest(request, response).catch((error) => {
      sendJson(response, 500, { error: error instanceof Error ? error.message : String(error) });
    });
  });
  server.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code === "EADDRINUSE") {
      console.error(`Relay Ratio UI 端口 ${port} 已被占用。请打开 http://${host}:${port}，或设置 PORT 后重试。`);
    } else {
      console.error(`Relay Ratio UI 启动失败：${error.message}`);
    }
    process.exitCode = 1;
  });
  server.listen(port, host, () => {
    console.log(`Relay Ratio UI: http://${host}:${port}`);
  });
}

async function handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
  if (request.method === "GET") {
    await serveStatic(url.pathname, response);
    return;
  }
  if (request.method === "POST" && url.pathname === "/api/check") {
    const input = parseUiRequest(JSON.parse(await readBody(request)) as UiRequest);
    const result = await runCheck(input);
    sendJson(response, 200, result);
    return;
  }
  if (request.method === "POST" && url.pathname === "/api/models") {
    const input = parseModelsRequest(JSON.parse(await readBody(request)) as ModelsRequest);
    const output = JSON.parse(await runCli(["scan", "--base-url", input.baseUrl, "--format", "json"], input.apiKey)) as { reports?: Array<{ model?: string }> };
    const models = [...new Set((output.reports ?? []).map((report) => report.model).filter((model): model is string => typeof model === "string" && model.length > 0))];
    sendJson(response, 200, { models });
    return;
  }
  sendJson(response, 404, { error: "not found" });
}

function parseModelsRequest(input: ModelsRequest): { baseUrl: string; apiKey: string } {
  const baseUrl = typeof input.baseUrl === "string" ? input.baseUrl.trim() : "";
  if (!baseUrl) throw new Error("请输入中转站地址");
  try {
    const parsed = new URL(baseUrl);
    if (!/^https?:$/.test(parsed.protocol)) throw new Error("只支持 HTTP 或 HTTPS 地址");
  } catch (error) {
    throw new Error(error instanceof Error ? error.message : "中转站地址无效");
  }
  return { baseUrl, apiKey: typeof input.apiKey === "string" ? input.apiKey.trim() : "" };
}

async function serveStatic(pathname: string, response: ServerResponse): Promise<void> {
  const files: Record<string, { path: string; type: string }> = {
    "/": { path: join(UI_ROOT, "index.html"), type: "text/html; charset=utf-8" },
    "/index.html": { path: join(UI_ROOT, "index.html"), type: "text/html; charset=utf-8" },
    "/app.js": { path: join(UI_ROOT, "app.js"), type: "text/javascript; charset=utf-8" },
    "/styles.css": { path: join(UI_ROOT, "styles.css"), type: "text/css; charset=utf-8" }
  };
  const file = files[pathname];
  if (!file) {
    sendJson(response, 404, { error: "not found" });
    return;
  }
  const data = await readFile(file.path);
  response.writeHead(200, { "Content-Type": file.type, "Cache-Control": "no-store" });
  response.end(data);
}

function parseUiRequest(input: UiRequest): Required<Pick<UiRequest, "action" | "baseUrl" | "sub2api" | "balanceSource" | "confirmCharge">> & UiRequest {
  const action = input.action === "probe" ? "probe" : "scan";
  const baseUrl = typeof input.baseUrl === "string" ? input.baseUrl.trim() : "";
  if (!baseUrl) throw new Error("请输入中转站地址");
  try {
    const parsed = new URL(baseUrl);
    if (!/^https?:$/.test(parsed.protocol)) throw new Error("只支持 HTTP 或 HTTPS 地址");
  } catch (error) {
    throw new Error(error instanceof Error ? error.message : "中转站地址无效");
  }
  const model = typeof input.model === "string" ? input.model.trim() : "";
  if (action === "probe" && !model) throw new Error("真实探测必须填写模型 ID");
  const sub2api = input.sub2api === true;
  const balanceSource = input.balanceSource === "actual-cost" ? "actual-cost" : "balance";
  const confirmCharge = input.confirmCharge === true;
  if (action === "probe" && !confirmCharge) throw new Error("真实探测需要勾选扣费确认");
  const multiplier = input.multiplier === undefined || input.multiplier === "" ? undefined : Number(input.multiplier);
  if (multiplier !== undefined && (!Number.isFinite(multiplier) || multiplier <= 0)) throw new Error("宣传倍率必须是大于 0 的数字");
  const repeats = input.repeats === undefined || input.repeats === "" ? 1 : Number(input.repeats);
  if (!Number.isInteger(repeats) || repeats < 1 || repeats > 10) throw new Error("重复次数必须是 1 到 10");
  const settleTimeoutMs = input.settleTimeoutMs === undefined || input.settleTimeoutMs === "" ? 10_000 : Number(input.settleTimeoutMs);
  if (!Number.isInteger(settleTimeoutMs) || settleTimeoutMs < 0 || settleTimeoutMs > 60_000) throw new Error("结算等待时间必须是 0 到 60000 毫秒");
  const timeoutMs = input.timeoutMs === undefined || input.timeoutMs === "" ? 60_000 : Number(input.timeoutMs);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 120_000) throw new Error("请求超时必须是 1000 到 120000 毫秒");
  const maxTotalCharge = input.maxTotalCharge === undefined || input.maxTotalCharge === "" ? 0.1 : Number(input.maxTotalCharge);
  if (!Number.isFinite(maxTotalCharge) || maxTotalCharge <= 0) throw new Error("总扣费上限必须大于 0");
  const reasoningEffort = typeof input.reasoningEffort === "string" && input.reasoningEffort.trim() ? input.reasoningEffort.trim() : undefined;
  if (reasoningEffort && !["none", "low", "medium", "high", "xhigh", "max"].includes(reasoningEffort)) {
    throw new Error("推理强度必须是 none、low、medium、high、xhigh 或 max");
  }
  return { ...input, action, baseUrl, model, sub2api, balanceSource, confirmCharge, multiplier, repeats, settleTimeoutMs, timeoutMs, maxTotalCharge, reasoningEffort };
}

async function runCheck(input: ReturnType<typeof parseUiRequest>): Promise<{ result: unknown; markdown: string }> {
  const args = [input.action, "--base-url", input.baseUrl, "--format", "json", "--timeout-ms", String(input.timeoutMs)];
  if (input.model) args.push("--model", input.model);
  if (input.sub2api) args.push("--sub2api");
  if (input.multiplier !== undefined) args.push("--multiplier", String(input.multiplier));
  if (input.reasoningEffort) args.push("--model_reasoning_effort", input.reasoningEffort);
  if (input.action === "probe") {
    args.push("--confirm-charge", "--repeats", String(input.repeats), "--settle-timeout-ms", String(input.settleTimeoutMs), "--max-total-charge", String(input.maxTotalCharge));
    if (input.balanceSource === "actual-cost") args.push("--balance-path", "usage.total.actual_cost", "--balance-direction", "increase");
  }
  const result = JSON.parse(await runCli(args, input.apiKey?.trim() ?? "")) as Record<string, unknown>;
  const markdown = Array.isArray(result.reports)
    ? renderScanMarkdown(result.reports as never[])
    : renderReportMarkdown(result as never);
  return { result, markdown };
}

function runCli(args: string[], apiKey: string): Promise<string> {
  return new Promise((resolveOutput, reject) => {
    const child = spawn(process.execPath, [CLI_PATH, ...args], {
      cwd: PROJECT_ROOT,
      env: { ...process.env, RELAY_API_KEY: apiKey },
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    let finished = false;
    const timeout = setTimeout(() => {
      child.kill();
      reject(new Error("检测超时，请检查中转站连接或结算等待时间"));
    }, 120_000);
    const append = (target: "stdout" | "stderr", chunk: Buffer): void => {
      if (target === "stdout") stdout += chunk.toString();
      else stderr += chunk.toString();
      if (stdout.length + stderr.length > MAX_CLI_OUTPUT_BYTES) child.kill();
    };
    child.stdout.on("data", (chunk: Buffer) => append("stdout", chunk));
    child.stderr.on("data", (chunk: Buffer) => append("stderr", chunk));
    child.on("error", (error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      reject(error);
    });
    child.on("close", (code) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      if (code !== 0) reject(new Error(stderr.trim() || `检测进程退出，状态码 ${code}`));
      else resolveOutput(stdout);
    });
  });
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) throw new Error("请求内容过大");
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  response.end(JSON.stringify(body));
}
