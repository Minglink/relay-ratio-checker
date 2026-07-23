import { modelLookupCandidates, normalizeModelId, stripDateSuffix, stripProviderPrefix } from "./model-normalize.js";
import type { CostBreakdown, ModelMatch, PriceCatalog, PriceRecord, RatioResult, TokenPrice, TokenUsage } from "./types.js";

const BUILTIN_SOURCE = "built-in fallback; verify against official pricing";

const OPENAI_GPT56_METADATA = {
  source: "OpenAI API pricing; standard short-context tier",
  asOf: "2026-07-23",
  version: "openai-pricing-2026-07-23"
} as const;

export const BUILTIN_OFFICIAL_PRICES: Record<string, PriceRecord> = {
  "gpt-4o": price("gpt-4o", 2.5, 10, 1.25),
  "gpt-4o-mini": price("gpt-4o-mini", 0.15, 0.6, 0.075),
  "gpt-4-turbo": price("gpt-4-turbo", 10, 30),
  "gpt-3-5-turbo": price("gpt-3-5-turbo", 0.5, 1.5),
  "claude-sonnet-4-5": price("claude-sonnet-4-5", 3, 15, 0.3, 3.75),
  "claude-sonnet-4-6": price("claude-sonnet-4-6", 3, 15, 0.3, 3.75),
  "claude-opus-4-5": price("claude-opus-4-5", 5, 25, 0.5, 6.25),
  "claude-opus-4-6": price("claude-opus-4-6", 5, 25, 0.5, 6.25),
  "claude-haiku-4-5": price("claude-haiku-4-5", 1, 5, 0.1, 1.25),
  "gpt-5.6-sol": price("gpt-5.6-sol", 5, 30, 0.5, 6.25, OPENAI_GPT56_METADATA),
  "gpt-5.6-terra": price("gpt-5.6-terra", 2.5, 15, 0.25, 3.125, OPENAI_GPT56_METADATA),
  "gpt-5.6-luna": price("gpt-5.6-luna", 1, 6, 0.1, 1.25, OPENAI_GPT56_METADATA)
};

function price(
  model: string,
  input: number,
  output: number,
  cacheRead?: number,
  cacheWrite?: number,
  metadata: Pick<PriceRecord, "source" | "asOf" | "version"> = { source: BUILTIN_SOURCE, asOf: "unknown" }
): PriceRecord {
  return {
    model,
    input,
    output,
    cacheRead,
    cacheWrite,
    currency: "USD",
    unit: "per_1m_tokens",
    source: metadata.source,
    asOf: metadata.asOf,
    version: metadata.version
  };
}

export function scalePriceRecord(record: TokenPrice, multiplier: number, source = "multiplier-derived"): PriceRecord {
  if (!Number.isFinite(multiplier) || multiplier <= 0) throw new Error("multiplier must be greater than 0");
  const normalized = normalizePrice(record);
  return {
    ...normalized,
    input: normalized.input * multiplier,
    output: normalized.output * multiplier,
    cacheRead: normalized.cacheRead === undefined ? undefined : normalized.cacheRead * multiplier,
    cacheWrite: normalized.cacheWrite === undefined ? undefined : normalized.cacheWrite * multiplier,
    source: `${source} (${multiplier}x of ${normalized.source})`
  };
}

export function applyProviderMultiplier(catalog: PriceCatalog, multiplier: number): PriceCatalog {
  const derivedProvider = Object.fromEntries(
    Object.entries(catalog.official).map(([model, record]) => [model, scalePriceRecord(record, multiplier)])
  );
  return {
    ...catalog,
    provider: { ...derivedProvider, ...catalog.provider },
    multiplier
  };
}

export function normalizePrice(record: TokenPrice): PriceRecord {
  validatePrice(record);
  const factor = record.unit === "per_1k_tokens" ? 1000 : 1;
  return {
    ...record,
    input: record.input * factor,
    output: record.output * factor,
    cacheRead: record.cacheRead === undefined ? undefined : record.cacheRead * factor,
    cacheWrite: record.cacheWrite === undefined ? undefined : record.cacheWrite * factor,
    currency: record.currency || "USD",
    unit: "per_1m_tokens"
  };
}

function validatePrice(record: TokenPrice): void {
  for (const [name, value] of Object.entries(record)) {
    if (["model", "currency", "unit", "source", "asOf", "version"].includes(name)) continue;
    if (value !== undefined && (typeof value !== "number" || !Number.isFinite(value) || value < 0)) {
      throw new Error(`invalid ${name} price for ${record.model}`);
    }
  }
}

export function findPriceWithMatch(
  prices: Record<string, PriceRecord>,
  requestedModel: string,
  aliases: Record<string, string> = {}
): { price?: PriceRecord; match: ModelMatch } {
  const exactKeys = [requestedModel, requestedModel.toLowerCase()];
  for (const key of exactKeys) {
    if (prices[key]) return { price: normalizePrice(prices[key]), match: { requestedModel, matchedModel: key, matchType: "exact" } };
  }

  const alias = aliases[requestedModel] ?? aliases[requestedModel.toLowerCase()];
  if (alias && prices[alias]) {
    return { price: normalizePrice(prices[alias]), match: { requestedModel, matchedModel: alias, matchType: "alias" } };
  }

  const withoutProvider = stripProviderPrefix(requestedModel.toLowerCase());
  if (prices[withoutProvider]) {
    return { price: normalizePrice(prices[withoutProvider]), match: { requestedModel, matchedModel: withoutProvider, matchType: "provider-prefix" } };
  }

  const dateFree = stripDateSuffix(withoutProvider);
  if (dateFree !== withoutProvider && prices[dateFree]) {
    return { price: normalizePrice(prices[dateFree]), match: { requestedModel, matchedModel: dateFree, matchType: "date-suffix" } };
  }

  const normalized = normalizeModelId(requestedModel);
  for (const [key, record] of Object.entries(prices)) {
    if (normalizeModelId(key) === normalized) {
      return { price: normalizePrice(record), match: { requestedModel, matchedModel: key, matchType: "normalized" } };
    }
  }
  return { match: { requestedModel, matchType: "unavailable" } };
}

export function findPrice(prices: Record<string, PriceRecord>, modelId: string, aliases: Record<string, string> = {}): PriceRecord | undefined {
  return findPriceWithMatch(prices, modelId, aliases).price;
}

function componentRatio(provider: PriceRecord, official: PriceRecord, component: "input" | "output" | "cacheRead" | "cacheWrite"): number | undefined {
  const providerValue = provider[component];
  const officialValue = official[component];
  if (providerValue === undefined || officialValue === undefined || officialValue <= 0) return undefined;
  return providerValue / officialValue;
}

export function convertPriceToUsd(record: PriceRecord, rates: Record<string, number>): PriceRecord | undefined {
  const normalized = normalizePrice(record);
  const currency = normalized.currency.toUpperCase();
  const multiplier = currency === "USD" ? 1 : rates[currency];
  if (multiplier === undefined || multiplier <= 0) return undefined;
  return {
    ...normalized,
    currency: "USD",
    input: normalized.input * multiplier,
    output: normalized.output * multiplier,
    cacheRead: normalized.cacheRead === undefined ? undefined : normalized.cacheRead * multiplier,
    cacheWrite: normalized.cacheWrite === undefined ? undefined : normalized.cacheWrite * multiplier
  };
}

export function calculateTheoreticalRatio(
  official: PriceRecord | undefined,
  provider: PriceRecord | undefined,
  sampleTokens?: TokenUsage,
  currencyRatesToUsd: Record<string, number> = {}
): RatioResult {
  const warnings: string[] = [];
  if (!official || !provider) {
    return {
      kind: "unavailable",
      available: false,
      warnings,
      reason: !official ? "official price is unavailable" : "provider price is unavailable"
    };
  }

  const normalizedOfficial = normalizePrice(official);
  const normalizedProvider = normalizePrice(provider);
  let comparableOfficial = normalizedOfficial;
  let comparableProvider = normalizedProvider;
  if (normalizedOfficial.currency.toUpperCase() !== normalizedProvider.currency.toUpperCase()) {
    const officialUsd = convertPriceToUsd(normalizedOfficial, currencyRatesToUsd);
    const providerUsd = convertPriceToUsd(normalizedProvider, currencyRatesToUsd);
    if (!officialUsd || !providerUsd) {
      return {
        kind: "unavailable",
        available: false,
        warnings: ["official and provider currencies differ; add currencyRatesToUsd before calculating a ratio"],
        reason: "currency mismatch without exchange rate"
      };
    }
    comparableOfficial = officialUsd;
    comparableProvider = providerUsd;
  }

  if (comparableOfficial.cacheRead === undefined || comparableProvider.cacheRead === undefined) {
    warnings.push("cache read price is missing; cache ratio and cached-token cost are unavailable");
  }
  if (comparableOfficial.cacheWrite === undefined || comparableProvider.cacheWrite === undefined) {
    warnings.push("cache write price is missing; cache-write ratio and cached-token cost are unavailable");
  }

  const result: RatioResult = {
    kind: "configured",
    available: true,
    currency: comparableOfficial.currency,
    input: componentRatio(comparableProvider, comparableOfficial, "input"),
    output: componentRatio(comparableProvider, comparableOfficial, "output"),
    cacheRead: componentRatio(comparableProvider, comparableOfficial, "cacheRead"),
    cacheWrite: componentRatio(comparableProvider, comparableOfficial, "cacheWrite"),
    sampleTokens,
    warnings
  };

  if (sampleTokens) {
    const officialCost = calculateCost(comparableOfficial, sampleTokens);
    const providerCost = calculateCost(comparableProvider, sampleTokens);
    result.warnings.push(...officialCost.warnings, ...providerCost.warnings);
    result.officialCost = officialCost.total;
    result.providerCost = providerCost.total;
    if (officialCost.total !== undefined && providerCost.total !== undefined && officialCost.total > 0) {
      result.effective = providerCost.total / officialCost.total;
    }
  }
  return result;
}

export function calculateCost(priceRecord: TokenPrice, usage: TokenUsage): CostBreakdown {
  const price = normalizePrice(priceRecord);
  const warnings: string[] = [];
  const inputUncached = usage.inputSemantics === "uncached"
    ? usage.inputTotal
    : usage.inputTotal - usage.cacheRead - usage.cacheWrite;
  if (!Number.isInteger(inputUncached) || inputUncached < 0) {
    return { inputUncached, warnings: ["input token count is smaller than cache token count"], total: undefined };
  }

  const inputCost = (inputUncached * price.input) / 1_000_000;
  const outputCost = (usage.output * price.output) / 1_000_000;
  const cacheReadCost = usage.cacheRead > 0 && price.cacheRead === undefined
    ? undefined
    : (usage.cacheRead * (price.cacheRead ?? 0)) / 1_000_000;
  const cacheWriteCost = usage.cacheWrite > 0 && price.cacheWrite === undefined
    ? undefined
    : (usage.cacheWrite * (price.cacheWrite ?? 0)) / 1_000_000;
  if (price.cacheRead === undefined) warnings.push("cache read price is missing; no normal input price fallback was used");
  if (price.cacheWrite === undefined) warnings.push("cache write price is missing; no normal input price fallback was used");
  if (cacheReadCost === undefined || cacheWriteCost === undefined) {
    return { inputUncached, inputCost, outputCost, cacheReadCost, cacheWriteCost, warnings, total: undefined };
  }
  return {
    inputUncached,
    inputCost,
    outputCost,
    cacheReadCost,
    cacheWriteCost,
    warnings,
    total: inputCost + outputCost + cacheReadCost + cacheWriteCost
  };
}

export function loadPriceCatalog(raw: unknown, source = "custom"): PriceCatalog {
  if (!raw || typeof raw !== "object") throw new Error("price file must contain a JSON object");
  const value = raw as Record<string, unknown>;
  const currency = typeof value.currency === "string" ? value.currency : "USD";
  const asOf = typeof value.asOf === "string" ? value.asOf : undefined;
  const version = typeof value.version === "string" ? value.version : undefined;
  const official = parseSimplePriceMap(value.official, source, currency, asOf, version) ?? parseLiteLlmPriceMap(value, source);
  const provider = parseSimplePriceMap(value.provider, source, currency, asOf, version) ?? {};
  const aliases = parseStringMap(value.aliases);
  const currencyRatesToUsd = parseNumberMap(value.currencyRatesToUsd);
  const multiplier = parseMultiplier(value.multiplier);
  return { source, currency, asOf, version, official, provider, aliases, currencyRatesToUsd, multiplier };
}

function parseSimplePriceMap(value: unknown, source: string, currency: string, asOf?: string, version?: string): Record<string, PriceRecord> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const result: Record<string, PriceRecord> = {};
  for (const [model, rawPrice] of Object.entries(value as Record<string, unknown>)) {
    if (!rawPrice || typeof rawPrice !== "object") continue;
    const price = rawPrice as Record<string, unknown>;
    if (typeof price.input !== "number" || typeof price.output !== "number") continue;
    result[model] = {
      model: typeof price.model === "string" ? price.model : model,
      input: price.input,
      output: price.output,
      cacheRead: typeof price.cacheRead === "number" ? price.cacheRead : undefined,
      cacheWrite: typeof price.cacheWrite === "number" ? price.cacheWrite : undefined,
      currency: typeof price.currency === "string" ? price.currency : currency,
      unit: price.unit === "per_1k_tokens" ? "per_1k_tokens" : "per_1m_tokens",
      source: typeof price.source === "string" ? price.source : source,
      asOf: typeof price.asOf === "string" ? price.asOf : asOf ?? "unknown",
      version: typeof price.version === "string" ? price.version : version
    };
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

function parseLiteLlmPriceMap(value: Record<string, unknown>, source: string): Record<string, PriceRecord> {
  const result: Record<string, PriceRecord> = {};
  for (const [model, rawPrice] of Object.entries(value)) {
    if (!rawPrice || typeof rawPrice !== "object" || Array.isArray(rawPrice)) continue;
    const price = rawPrice as Record<string, unknown>;
    if (typeof price.input_cost_per_token !== "number" || typeof price.output_cost_per_token !== "number") continue;
    result[model] = {
      model,
      input: price.input_cost_per_token * 1_000_000,
      output: price.output_cost_per_token * 1_000_000,
      cacheRead: typeof price.cache_read_input_token_cost === "number" ? price.cache_read_input_token_cost * 1_000_000 : undefined,
      cacheWrite: typeof price.cache_creation_input_token_cost === "number" ? price.cache_creation_input_token_cost * 1_000_000 : undefined,
      currency: "USD",
      unit: "per_1m_tokens",
      source,
      asOf: "unknown"
    };
  }
  return result;
}

function parseStringMap(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
}

function parseNumberMap(value: unknown): Record<string, number> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).filter((entry): entry is [string, number] => typeof entry[1] === "number" && Number.isFinite(entry[1]) && entry[1] > 0).map(([currency, rate]) => [currency.toUpperCase(), rate]));
}

function parseMultiplier(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) throw new Error("multiplier must be a finite number greater than 0");
  return value;
}

export function builtinCatalog(): PriceCatalog {
  return {
    source: BUILTIN_SOURCE,
    currency: "USD",
    official: BUILTIN_OFFICIAL_PRICES,
    provider: {},
    aliases: { "gpt-5.6": "gpt-5.6-sol" },
    currencyRatesToUsd: {}
  };
}
