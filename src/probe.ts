import { authHeaders, firstNumber, requestJson, valueAtPath } from "./http.js";
import { calculateCost, convertPriceToUsd } from "./pricing.js";
import { DEFAULT_PROBE_PROFILES, requestProbeCompletion } from "./protocol.js";
import { calculateStatistics, confidenceFor, fitChargeModel } from "./statistics.js";
import type { BalanceOptions, BalanceSnapshot, BalanceUnit, BillingSource, CheckTarget, MeasuredResult, ProbeOptions, ProbeProfile, ProbeSample, TokenPrice } from "./types.js";

export async function readBalance(target: CheckTarget, options: BalanceOptions): Promise<BalanceSnapshot> {
  const response = await requestJson<unknown>(
    options.balanceUrl,
    { headers: authHeaders(target.apiKey, target.adapter?.authHeader) },
    options.timeoutMs ?? 15_000
  );
  const amount = firstNumber(response.data, options.balancePath ? [options.balancePath] : [
    "data.balance",
    "data.quota",
    "balance",
    "quota",
    "remaining",
    "data.remaining"
  ]);
  if (amount === undefined) throw new Error("balance response did not contain a numeric balance; pass --balance-path");
  const rawUnit = firstString(response.data, options.balanceUnitPath ? [options.balanceUnitPath] : ["data.unit", "unit"]);
  const rawCurrency = firstString(response.data, options.balanceCurrencyPath ? [options.balanceCurrencyPath] : ["data.currency", "currency"]);
  const unit = normalizeBalanceUnit(rawUnit ?? rawCurrency ?? options.balanceUnit ?? options.balanceCurrency);
  if (unit === "unknown") throw new Error("balance unit is unknown; pass --balance-unit or configure a unit field");
  const scale = firstNumber(response.data, options.balanceScalePath ? [options.balanceScalePath] : ["data.scale", "scale", "data.scale_to_usd", "scale_to_usd"]) ?? options.balanceScale ?? (unit === "USD" || unit === "CNY" ? 1 : undefined);
  if (scale === undefined || !Number.isFinite(scale) || scale <= 0) throw new Error(`balance scale is required for ${unit}; pass --balance-scale`);
  return { amount, unit, currency: rawCurrency ?? options.balanceCurrency ?? unit, scale, observedAt: new Date().toISOString() };
}

export const balanceBillingSource: BillingSource = { type: "balance-delta", readBalance };

export async function runMeasuredProbe(target: CheckTarget, officialPrice: TokenPrice | undefined, options: ProbeOptions): Promise<MeasuredResult> {
  const empty = (reason: string, warnings: string[] = []): MeasuredResult => ({
    kind: "unavailable",
    available: false,
    samples: [],
    statistics: { sampleCount: 0, validSampleCount: 0, validSampleRate: 0 },
    confidence: "unavailable",
    billingSource: { type: "unavailable", authoritative: false },
    warnings,
    reason
  });
  if (!options.confirmCharge) return empty("real probe is disabled; pass --confirm-charge to acknowledge possible account charges");
  if (!officialPrice) return empty("official price is unavailable for the selected model");
  const profiles = options.profiles && options.profiles.length > 0 ? options.profiles : DEFAULT_PROBE_PROFILES;
  const repeats = options.repeats ?? 1;
  const samples: ProbeSample[] = [];
  const warnings: string[] = [];
  let totalCharge = 0;
  let billingType: "charge-record" | "usage-cost" | "balance-delta" = "balance-delta";

  for (const profile of profiles) {
    for (let repeat = 0; repeat < repeats; repeat += 1) {
      const sample = await runSingleSample(target, officialPrice, profile, options);
      samples.push(sample);
      if (sample.chargeUsd !== undefined) billingType = options.chargeUrl ? (options.chargeSource ?? "charge-record") : billingType;
      if (sample.correctedChargeUsd !== undefined && sample.correctedChargeUsd > 0) totalCharge += sample.correctedChargeUsd;
      if (sample.error) warnings.push(`${profile.name}: ${sample.error}`);
      if (sample.backgroundAnomaly) warnings.push(`${profile.name}: background balance activity made the sample unreliable`);
      if (sample.balanceChangedAfterFailure) warnings.push(`${profile.name}: request failed but the balance changed`);
      if (options.maxSingleChargeUsd !== undefined && (sample.correctedChargeUsd ?? 0) > options.maxSingleChargeUsd) {
        warnings.push(`${profile.name}: single charge exceeded --max-single-charge`);
        if (options.stopOnAnomaly) break;
      }
      if (options.maxTotalChargeUsd !== undefined && totalCharge > options.maxTotalChargeUsd) {
        warnings.push("total probe charge exceeded --max-total-charge");
        if (options.stopOnAnomaly) break;
      }
      if (options.stopOnAnomaly && (sample.backgroundAnomaly || sample.balanceChangedAfterFailure)) break;
    }
    if (options.stopOnAnomaly && samples.some((sample) => sample.backgroundAnomaly || sample.balanceChangedAfterFailure)) break;
    if (options.maxTotalChargeUsd !== undefined && totalCharge > options.maxTotalChargeUsd && options.stopOnAnomaly) break;
  }

  const statistics = calculateStatistics(samples);
  const confidence = confidenceFor(samples, statistics);
  const ratios = samples.filter((sample) => sample.ratio !== undefined).map((sample) => sample.ratio!);
  if (ratios.length === 0) {
    const delayed = samples.some((sample) => sample.requestStatus === "success" && (sample.correctedChargeUsd ?? 0) === 0);
    const unknownUnit = samples.some((sample) => sample.error?.includes("balance unit is unknown"));
    return {
      kind: "unavailable",
      available: false,
      samples,
      statistics,
      confidence: "unavailable",
      billingSource: { type: billingType, authoritative: billingType === "charge-record" },
      warnings,
      reason: unknownUnit ? "measured ratio unavailable: balance unit is unknown" : delayed ? "charge delayed or balance endpoint is not authoritative" : "no reliable positive charge was observed"
    };
  }
  const fit = fitChargeModel(samples, officialPrice);
  const resultKind = fit.available && (fit.input !== undefined || fit.output !== undefined || fit.cacheRead !== undefined || fit.cacheWrite !== undefined)
    ? "estimated-component"
    : "observed-effective";
  warnings.push(...fit.warnings);
  return {
    kind: resultKind,
    available: true,
    currency: samples.find((sample) => sample.balanceAfter)?.balanceAfter?.currency ?? "USD",
    balanceUnit: samples.find((sample) => sample.balanceAfter)?.balanceAfter?.unit,
    exchangeRateToUsd: options.exchangeRateToUsd,
    ratio: statistics.median,
    componentRatios: fit.available ? { input: fit.input, output: fit.output, cacheRead: fit.cacheRead, cacheWrite: fit.cacheWrite } : undefined,
    samples,
    statistics,
    fit,
    confidence,
    billingSource: { type: billingType, authoritative: billingType === "charge-record" },
    warnings
  };
}

async function runSingleSample(target: CheckTarget, officialPrice: TokenPrice, profile: ProbeProfile, options: ProbeOptions): Promise<ProbeSample> {
  const startedAt = new Date().toISOString();
  const base: ProbeSample = {
    profile,
    requestStatus: "failed",
    requestStartedAt: startedAt,
    requestFinishedAt: startedAt,
    balanceChangedAfterFailure: false,
    backgroundAnomaly: false
  };
  let before: BalanceSnapshot | undefined;
  let background: BalanceSnapshot | undefined;
  try {
    before = await readBalance(target, options);
    await sleep(options.backgroundWindowMs ?? 500);
    background = await readBalance(target, options);
  } catch (error) {
    base.error = errorMessage(error);
    base.requestFinishedAt = new Date().toISOString();
    return base;
  }
  base.balanceBefore = before;
  base.balanceBackground = background;
  const backgroundDeltaUsd = deltaUsd(before, background, options, options.exchangeRateToUsd);
  base.backgroundDeltaUsd = backgroundDeltaUsd;
  base.backgroundAnomaly = backgroundDeltaUsd !== undefined && options.maxBackgroundChargeUsd !== undefined && Math.abs(backgroundDeltaUsd) > options.maxBackgroundChargeUsd;
  let response;
  try {
    response = await requestProbeCompletion(target, profile, options.timeoutMs ?? 15_000);
    base.requestStatus = "success";
    base.requestId = response.requestId ?? firstString(response.rawResponse, options.chargeIdPath ? [options.chargeIdPath] : []);
    base.usage = response.usage;
  } catch (error) {
    base.requestStatus = error instanceof Error && error.message.includes("timed out") ? "timeout" : "failed";
    base.error = errorMessage(error);
  }
  base.requestFinishedAt = new Date().toISOString();
  const settled = await readSettledBalance(target, options, background).catch((error) => ({ snapshot: undefined, changed: false, error: errorMessage(error) }));
  base.balanceAfter = settled.snapshot;
  if ("error" in settled && settled.error) base.error = [base.error, settled.error].filter(Boolean).join("; ");
  if (settled.snapshot) {
    const probeDeltaUsd = deltaUsd(background, settled.snapshot, options, options.exchangeRateToUsd);
    base.probeDeltaUsd = probeDeltaUsd;
    base.balanceChangedAfterFailure = base.requestStatus !== "success" && settled.snapshot.amount !== background.amount;
    if (probeDeltaUsd !== undefined && probeDeltaUsd < 0) base.error = [base.error, "balance moved in the opposite direction of the configured charge direction"].filter(Boolean).join("; ");
    if (probeDeltaUsd !== undefined && backgroundDeltaUsd !== undefined) {
      const balanceCharge = probeDeltaUsd - backgroundDeltaUsd;
      base.correctedChargeUsd = balanceCharge > 0 ? balanceCharge : undefined;
    } else {
      base.error = [base.error, "balance unit cannot be converted to USD; provide an exchange rate or scale"].filter(Boolean).join("; ");
    }
    if (base.usage) {
      const cost = calculateCost(convertPriceToUsd(officialPrice, options.exchangeRateToUsd ? { [officialPrice.currency]: options.exchangeRateToUsd } : {}) ?? officialPrice, base.usage);
      base.officialCost = cost.total;
      if (cost.warnings.length > 0) base.error = [base.error, ...cost.warnings].filter(Boolean).join("; ");
      if (base.officialCost !== undefined && base.correctedChargeUsd !== undefined && base.officialCost > 0 && base.requestStatus === "success") base.ratio = base.correctedChargeUsd / base.officialCost;
    }
  }
  if (options.chargeUrl) {
    if (!base.requestId && options.chargeUrl.includes("{{requestId}}")) base.error = [base.error, "charge endpoint requires a request id but the response did not provide one"].filter(Boolean).join("; ");
    const charge = await readCharge(target, options, base.requestId).catch((error) => {
      base.error = [base.error, `charge endpoint: ${errorMessage(error)}`].filter(Boolean).join("; ");
      return undefined;
    });
    if (charge !== undefined) {
      base.rawCharge = charge.raw;
      base.chargeUsd = charge.usd;
      base.correctedChargeUsd = charge.usd;
      if (base.officialCost !== undefined && base.officialCost > 0 && base.requestStatus === "success") base.ratio = charge.usd / base.officialCost;
    }
  }
  return base;
}

async function readSettledBalance(target: CheckTarget, options: ProbeOptions, reference: BalanceSnapshot): Promise<{ snapshot: BalanceSnapshot; changed: boolean }> {
  await sleep(options.settleDelayMs ?? 500);
  let latest = await readBalance(target, options);
  const deadline = Date.now() + (options.settleTimeoutMs ?? 5_000);
  while (Date.now() < deadline) {
    if (latest.amount !== reference.amount) return { snapshot: latest, changed: true };
    await sleep(options.pollIntervalMs ?? 500);
    latest = await readBalance(target, options);
  }
  return { snapshot: latest, changed: latest.amount !== reference.amount };
}

async function readCharge(target: CheckTarget, options: ProbeOptions, requestId?: string): Promise<{ raw: number; usd: number } | undefined> {
  if (!options.chargeUrl) return undefined;
  let url = options.chargeUrl;
  const hadRequestIdPlaceholder = url.includes("{{requestId}}");
  if (requestId) url = url.replaceAll("{{requestId}}", encodeURIComponent(requestId));
  if (!hadRequestIdPlaceholder && requestId && !url.includes("?")) url += `?requestId=${encodeURIComponent(requestId)}`;
  const response = await requestJson<unknown>(url, { headers: authHeaders(target.apiKey, target.adapter?.authHeader) }, options.timeoutMs ?? 15_000);
  const raw = firstNumber(response.data, options.chargePath ? [options.chargePath] : ["data.cost", "data.charge", "cost", "charge", "amount"]);
  if (raw === undefined) return undefined;
  const unit = normalizeBalanceUnit(firstString(response.data, ["data.unit", "unit", "data.currency", "currency"]) ?? options.chargeUnit);
  if (unit === "unknown") return undefined;
  const scale = options.chargeScale ?? (unit === "USD" || unit === "CNY" ? 1 : undefined);
  if (scale === undefined) throw new Error(`charge scale is required for ${unit}`);
  const native = raw * scale;
  const usd = unit === "USD" ? native : unit === "CNY" ? options.exchangeRateToUsd === undefined ? undefined : native * options.exchangeRateToUsd : native;
  if (usd === undefined) throw new Error("charge currency is CNY; provide --balance-to-usd-rate");
  return usd > 0 ? { raw, usd } : undefined;
}

function deltaUsd(before: BalanceSnapshot, after: BalanceSnapshot, options: ProbeOptions, exchangeRateToUsd?: number): number | undefined {
  const rawDelta = options.balanceDirection === "increase" ? after.amount - before.amount : before.amount - after.amount;
  const scale = after.scale ?? before.scale ?? 1;
  const native = rawDelta * scale;
  if (after.unit === "USD") return native;
  if (after.unit === "CNY") return exchangeRateToUsd === undefined ? undefined : native * exchangeRateToUsd;
  return native;
}

function normalizeBalanceUnit(value: unknown): BalanceUnit {
  if (typeof value !== "string") return "unknown";
  const normalized = value.trim().toLowerCase();
  if (["usd", "$", "dollar", "dollars"].includes(normalized)) return "USD";
  if (["cny", "rmb", "¥", "yuan"].includes(normalized)) return "CNY";
  if (["credit", "credits"].includes(normalized)) return "credits";
  if (["quota", "points", "point"].includes(normalized)) return "quota";
  if (["token", "tokens"].includes(normalized)) return "tokens";
  return "unknown";
}

function firstString(value: unknown, paths: string[]): string | undefined {
  for (const path of paths) {
    const candidate = valueAtPath(value, path);
    if (typeof candidate === "string" && candidate.trim() !== "") return candidate;
  }
  return undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sleep(milliseconds: number): Promise<void> {
  return milliseconds <= 0 ? Promise.resolve() : new Promise((resolve) => setTimeout(resolve, milliseconds));
}
