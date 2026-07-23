import test from "node:test";
import assert from "node:assert/strict";
import { calculateStatistics, confidenceFor, fitChargeModel } from "../src/statistics.js";
import type { ProbeSample } from "../src/types.js";

function sample(ratio: number, input: number, output: number, charge: number): ProbeSample {
  return {
    profile: { name: `p-${input}-${output}`, inputSize: "small", maxOutputTokens: 1, purpose: "mixed" },
    requestStatus: "success",
    requestStartedAt: "2026-01-01T00:00:00Z",
    requestFinishedAt: "2026-01-01T00:00:01Z",
    usage: { inputTotal: input, inputUncached: input, output, cacheRead: 0, cacheWrite: 0, inputSemantics: "total" },
    correctedChargeUsd: charge,
    officialCost: charge / ratio,
    ratio,
    balanceChangedAfterFailure: false,
    backgroundAnomaly: false
  };
}

test("computes mean, median, MAD and valid sample rate", () => {
  const samples = [1, 1, 1, 1, 1].map((ratio, index) => sample(ratio + index * 0.001, 10 + index, 2, 0.0001));
  const stats = calculateStatistics(samples);
  assert.equal(stats.validSampleCount, 5);
  assert.equal(stats.validSampleRate, 1);
  assert.equal(stats.median, 1.002);
  assert.equal(confidenceFor(samples, stats), "high");
});

test("fits a fixed fee and component coefficients", () => {
  const price = { model: "model", input: 2, output: 8, currency: "USD", source: "test", asOf: "2026-01-01", unit: "per_1m_tokens" as const };
  const samples = [
    sample(2, 100, 10, 0.00058),
    sample(2, 200, 10, 0.00098),
    sample(2, 100, 20, 0.00074),
    sample(2, 300, 30, 0.00170),
    sample(2, 400, 15, 0.00186)
  ];
  const fit = fitChargeModel(samples, price);
  assert.equal(fit.available, true);
  assert.ok(Math.abs((fit.input ?? 0) - 2) < 0.01);
  assert.ok(Math.abs((fit.output ?? 0) - 2) < 0.01);
  assert.ok(Math.abs((fit.fixedFee ?? 0) - 0.00002) < 0.000001);
});
