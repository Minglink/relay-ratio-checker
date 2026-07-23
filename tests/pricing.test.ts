import test from "node:test";
import assert from "node:assert/strict";
import { applyProviderMultiplier, builtinCatalog, calculateCost, calculateTheoreticalRatio, findPriceWithMatch, loadPriceCatalog } from "../src/pricing.js";

test("calculates token component ratios", () => {
  const official = { model: "model", input: 2, output: 8, cacheRead: 1, currency: "USD", source: "test", asOf: "2026-01-01", unit: "per_1m_tokens" as const };
  const provider = { ...official, input: 4, output: 16, cacheRead: 2 };
  const result = calculateTheoreticalRatio(
    official,
    provider
  );
  assert.equal(result.available, true);
  assert.equal(result.input, 2);
  assert.equal(result.output, 2);
  assert.equal(result.cacheRead, 2);
});

test("calculates effective cost using token weights", () => {
  const official = { model: "model", input: 2, output: 8, currency: "USD", source: "test", asOf: "2026-01-01", unit: "per_1m_tokens" as const };
  const provider = { ...official, input: 4, output: 12 };
  const usage = { inputTotal: 1000, inputUncached: 1000, output: 500, cacheRead: 0, cacheWrite: 0, inputSemantics: "total" as const };
  assert.equal(calculateCost(official, usage).total, 0.006);
  const result = calculateTheoreticalRatio(official, provider, usage);
  assert.equal(result.effective, 0.01 / 0.006);
});

test("loads simple and LiteLLM-style price maps", () => {
  const simple = loadPriceCatalog({ official: { model: { input: 1, output: 2 } }, provider: { model: { input: 3, output: 4 } } });
  assert.equal(simple.official.model.input, 1);
  assert.equal(simple.provider.model.output, 4);
  const lite = loadPriceCatalog({ model: { input_cost_per_token: 0.000001, output_cost_per_token: 0.000002 } });
  assert.equal(lite.official.model.input, 1);
  assert.equal(lite.official.model.output, 2);
});

test("derives all provider components from one multiplier", () => {
  const catalog = loadPriceCatalog({
    official: {
      model: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 }
    }
  });
  const derived = applyProviderMultiplier(catalog, 0.08);
  assert.equal(derived.provider.model.input, 0.24);
  assert.equal(derived.provider.model.output, 1.2);
  assert.equal(derived.provider.model.cacheRead, 0.024);
  assert.equal(derived.provider.model.cacheWrite, 0.3);
  assert.equal(calculateTheoreticalRatio(derived.official.model, derived.provider.model).input, 0.08);
  assert.equal(derived.multiplier, 0.08);
});

test("loads a compact multiplier-only price file", () => {
  const catalog = loadPriceCatalog({ multiplier: 0.08 });
  assert.equal(catalog.multiplier, 0.08);
  assert.deepEqual(catalog.provider, {});
});

test("includes official GPT-5.6 family prices and aliases", () => {
  const catalog = builtinCatalog();
  assert.equal(catalog.official["gpt-5.6-luna"].input, 1);
  assert.equal(catalog.official["gpt-5.6-luna"].output, 6);
  assert.equal(catalog.official["gpt-5.6-luna"].cacheRead, 0.1);
  assert.equal(catalog.official["gpt-5.6-luna"].cacheWrite, 1.25);
  assert.equal(findPriceWithMatch(catalog.official, "gpt-5.6-luna").match.matchType, "exact");
  assert.equal(findPriceWithMatch(catalog.official, "gpt-5.6", catalog.aliases).price?.model, "gpt-5.6-sol");
});

test("does not charge cached tokens at the normal input price", () => {
  const price = { model: "model", input: 2, output: 8, cacheRead: 0.5, cacheWrite: 1, currency: "USD", source: "test", asOf: "2026-01-01", unit: "per_1m_tokens" as const };
  const usage = { inputTotal: 100, inputUncached: 70, output: 5, cacheRead: 20, cacheWrite: 10, inputSemantics: "total" as const };
  const cost = calculateCost(price, usage);
  assert.ok(Math.abs((cost.total ?? 0) - (70 * 2 + 20 * 0.5 + 10 * 1 + 5 * 8) / 1_000_000) < 1e-12);
});

test("warns instead of falling back when cache prices are missing", () => {
  const price = { model: "model", input: 2, output: 8, currency: "USD", source: "test", asOf: "2026-01-01", unit: "per_1m_tokens" as const };
  const usage = { inputTotal: 100, inputUncached: 80, output: 5, cacheRead: 20, cacheWrite: 0, inputSemantics: "total" as const };
  const cost = calculateCost(price, usage);
  assert.equal(cost.total, undefined);
  assert.match(cost.warnings.join(" "), /cache read price is missing/);
});

test("requires an exchange rate for mismatched theoretical currencies", () => {
  const official = { model: "model", input: 2, output: 8, currency: "USD", source: "official", asOf: "2026-01-01", unit: "per_1m_tokens" as const };
  const provider = { ...official, currency: "CNY", input: 4, output: 16 };
  assert.equal(calculateTheoreticalRatio(official, provider).available, false);
  assert.equal(calculateTheoreticalRatio(official, provider, undefined, { CNY: 0.14 }).input, 2 * 0.14);
});

test("matches exact IDs, explicit aliases, provider prefixes, dates, then normalized IDs", () => {
  const record = (model: string) => ({ model, input: 1, output: 2, currency: "USD", source: "test", asOf: "2026-01-01", unit: "per_1m_tokens" as const });
  const prices = {
    "vendor/model-2026-01-01": record("vendor/model-2026-01-01"),
    "model": record("model")
  };
  assert.equal(findPriceWithMatch(prices, "vendor/model-2026-01-01").match.matchType, "exact");
  assert.equal(findPriceWithMatch(prices, "my-model", { "my-model": "model" }).match.matchType, "alias");
  assert.equal(findPriceWithMatch(prices, "other/model").match.matchType, "provider-prefix");
  assert.equal(findPriceWithMatch(prices, "model-2026-02-02").match.matchType, "date-suffix");
});
