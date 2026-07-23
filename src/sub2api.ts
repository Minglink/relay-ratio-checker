import { authHeaders, endpointUrl, firstNumber, requestJson, valueAtPath } from "./http.js";
import type { CheckTarget, MultiplierInfo } from "./types.js";

export function sub2ApiBillingUrl(baseUrl: string): string {
  return endpointUrl(baseUrl, "/v1/sub2api/billing");
}

export function sub2ApiUsageUrl(baseUrl: string): string {
  return endpointUrl(baseUrl, "/v1/usage");
}

export async function readSub2ApiMultiplier(target: Omit<CheckTarget, "model">, timeoutMs = 15_000): Promise<MultiplierInfo> {
  const endpoint = sub2ApiBillingUrl(target.baseUrl);
  const response = await requestJson<unknown>(
    endpoint,
    { headers: authHeaders(target.apiKey, target.adapter?.authHeader) },
    timeoutMs
  );
  const effective = firstNumber(response.data, ["effective_rate_multiplier", "data.effective_rate_multiplier"]);
  if (effective === undefined || effective <= 0) {
    throw new Error("Sub2API billing response did not contain a positive effective_rate_multiplier");
  }
  return {
    value: effective,
    source: "sub2api",
    endpoint,
    groupRateMultiplier: firstNumber(response.data, ["group_rate_multiplier", "data.group_rate_multiplier"]),
    userRateMultiplier: firstNumber(response.data, ["user_rate_multiplier", "data.user_rate_multiplier"]),
    resolvedRateMultiplier: firstNumber(response.data, ["resolved_rate_multiplier", "data.resolved_rate_multiplier"]),
    effectiveRateMultiplier: effective,
    peakRateEnabled: firstBoolean(response.data, ["peak_rate_enabled", "data.peak_rate_enabled"]),
    appliedPeakMultiplier: firstNumber(response.data, ["applied_peak_multiplier", "data.applied_peak_multiplier"]),
    observedAt: firstString(response.data, ["observed_at", "data.observed_at"])
  };
}

function firstString(value: unknown, paths: string[]): string | undefined {
  for (const path of paths) {
    const candidate = valueAtPath(value, path);
    if (typeof candidate === "string" && candidate.trim() !== "") return candidate;
  }
  return undefined;
}

function firstBoolean(value: unknown, paths: string[]): boolean | undefined {
  for (const path of paths) {
    const candidate = valueAtPath(value, path);
    if (typeof candidate === "boolean") return candidate;
  }
  return undefined;
}
