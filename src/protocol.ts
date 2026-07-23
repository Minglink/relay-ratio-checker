import { randomUUID } from "node:crypto";
import { authHeaders, endpointUrl, requestJson, valueAtPath } from "./http.js";
import type { CheckTarget, InputSemantics, ModelInfo, ProbeProfile, ProbeResponse, ProtocolAdapter, ProtocolAdapterOptions, TokenUsage } from "./types.js";

interface ModelsResponse {
  data?: Array<{ id?: string; object?: string; owned_by?: string }>;
}

interface GenericResponse {
  usage?: unknown;
  id?: string;
}

export const DEFAULT_PROBE_PROFILES: ProbeProfile[] = [
  { name: "input-small", inputSize: "small", maxOutputTokens: 1, purpose: "input" },
  { name: "input-large", inputSize: "large", maxOutputTokens: 1, purpose: "input" },
  { name: "output-small", inputSize: "small", maxOutputTokens: 64, purpose: "output" },
  { name: "output-medium", inputSize: "medium", maxOutputTokens: 256, purpose: "output" },
  { name: "mixed-medium", inputSize: "medium", maxOutputTokens: 64, purpose: "mixed" }
];

export const openAIProtocolAdapter: ProtocolAdapter = {
  listModels,
  sendProbe: (target, profile, timeoutMs) => requestProbeCompletion(target, profile, timeoutMs)
};

export async function listModels(target: Omit<CheckTarget, "model">, timeoutMs = 15_000): Promise<ModelInfo[]> {
  const adapter = target.adapter;
  const response = await requestJson<ModelsResponse>(
    endpointUrl(target.baseUrl, adapter?.modelsPath ?? "/v1/models"),
    { headers: authHeaders(target.apiKey, adapter?.authHeader) },
    timeoutMs
  );
  return (response.data.data ?? [])
    .filter((model): model is { id: string; object?: string; owned_by?: string } => typeof model.id === "string" && model.id.length > 0)
    .map((model) => ({ id: model.id, object: model.object, ownedBy: model.owned_by }));
}

export async function requestProbeCompletion(
  target: CheckTarget,
  profileOrTimeout: ProbeProfile | number = DEFAULT_PROBE_PROFILES[0],
  timeoutMs = 15_000
): Promise<ProbeResponse> {
  const profile = typeof profileOrTimeout === "number" ? DEFAULT_PROBE_PROFILES[0] : profileOrTimeout;
  const effectiveTimeout = typeof profileOrTimeout === "number" ? profileOrTimeout : timeoutMs;
  const nonce = randomUUID();
  const request = buildProbeRequest(target, profile, nonce);
  const response = await requestJson<GenericResponse>(request.url, request.init, effectiveTimeout);
  const usage = parseUsage(response.data.usage, inputSemanticsFor(target));
  const requestId = response.headers.get("x-request-id") ?? (typeof response.data.id === "string" ? response.data.id : undefined);
  return {
    usage,
    requestId,
    rawUsage: response.data.usage,
    rawResponse: response.data,
    status: "success",
    receivedAt: new Date().toISOString()
  };
}

export function buildProbeRequest(target: CheckTarget, profile: ProbeProfile, nonce: string): { url: string; init: RequestInit } {
  const adapter = target.adapter;
  const maxOutputTokens = adapter?.maxCompletionTokens ?? profile.maxOutputTokens;
  const prompt = createPrompt(profile.inputSize, profile.purpose, nonce);
  const protocol = target.protocol === "openai-compatible" ? "openai-chat" : target.protocol;
  const headers = authHeaders(target.apiKey, adapter?.authHeader);
  if (protocol === "openai-responses") {
    const body = {
      ...(adapter?.customBody ?? {}),
      ...(adapter?.reasoningEffort ? { reasoning: { effort: adapter.reasoningEffort } } : {}),
      model: target.model,
      input: prompt,
      max_output_tokens: maxOutputTokens,
      stream: false
    };
    return {
      url: endpointUrl(target.baseUrl, adapter?.responsesPath ?? "/v1/responses"),
      init: { method: "POST", headers, body: JSON.stringify(body) }
    };
  }
  const body = {
    ...(adapter?.customBody ?? {}),
    ...(adapter?.reasoningEffort ? { reasoning_effort: adapter.reasoningEffort } : {}),
    model: target.model,
    messages: [{ role: "user", content: prompt }],
    temperature: 0,
    max_tokens: maxOutputTokens,
    stream: false
  };
  return {
    url: endpointUrl(target.baseUrl, adapter?.chatPath ?? "/v1/chat/completions"),
    init: { method: "POST", headers, body: JSON.stringify(body) }
  };
}

export function createPrompt(inputSize: ProbeProfile["inputSize"], purpose: ProbeProfile["purpose"], nonce: string): string {
  const base = `Relay ratio probe. Purpose: ${purpose}. Probe nonce: ${nonce}. `;
  const unit = "Use this text only to measure authorized token billing. ";
  const repeats = inputSize === "small" ? 1 : inputSize === "medium" ? 16 : 96;
  return `${base}${unit.repeat(repeats)}Reply briefly.`;
}

export function parseUsage(rawUsage: unknown, inputSemantics: InputSemantics = "total"): TokenUsage {
  if (!rawUsage || typeof rawUsage !== "object") throw new Error("completion response did not include a usage object");
  const usage = rawUsage as Record<string, unknown>;
  const inputTotal = requiredCount(usage, ["prompt_tokens", "input_tokens", "total_input_tokens"], "input");
  const output = requiredCount(usage, ["completion_tokens", "output_tokens", "total_output_tokens"], "output");
  const cacheRead = optionalCount(usage, [
    "prompt_tokens_details.cached_tokens",
    "input_tokens_details.cached_tokens",
    "cached_tokens",
    "cache_read_input_tokens"
  ]);
  const cacheWrite = optionalCount(usage, [
    "prompt_tokens_details.cache_creation_tokens",
    "input_tokens_details.cache_creation_tokens",
    "cache_creation_input_tokens",
    "cache_write_input_tokens"
  ]);
  const safeCacheRead = cacheRead ?? 0;
  const safeCacheWrite = cacheWrite ?? 0;
  const inputUncached = inputSemantics === "uncached" ? inputTotal : inputTotal - safeCacheRead - safeCacheWrite;
  if (inputUncached < 0) throw new Error("usage input tokens are smaller than cache tokens");
  const known = new Set(["prompt_tokens", "input_tokens", "total_input_tokens", "completion_tokens", "output_tokens", "total_output_tokens", "cached_tokens", "cache_read_input_tokens", "cache_creation_input_tokens", "cache_write_input_tokens", "prompt_tokens_details", "input_tokens_details"]);
  return {
    inputTotal,
    inputUncached,
    output,
    cacheRead: safeCacheRead,
    cacheWrite: safeCacheWrite,
    inputSemantics,
    unknownFields: Object.keys(usage).filter((key) => !known.has(key))
  };
}

function inputSemanticsFor(target: CheckTarget): InputSemantics {
  return target.adapter?.inputSemantics ?? "total";
}

function requiredCount(value: Record<string, unknown>, paths: string[], label: string): number {
  const count = optionalCount(value, paths);
  if (count === undefined) throw new Error(`usage did not include a valid ${label} token count`);
  return count;
}

function optionalCount(value: Record<string, unknown>, paths: string[]): number | undefined {
  for (const path of paths) {
    const candidate = valueAtPath(value, path);
    const count = numericTokenCount(candidate);
    if (count !== undefined) return count;
  }
  return undefined;
}

function numericTokenCount(value: unknown): number | undefined {
  const number = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
  if (!Number.isFinite(number) || !Number.isInteger(number) || number < 0) return undefined;
  return number;
}
