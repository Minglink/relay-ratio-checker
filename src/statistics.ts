import { normalizePrice } from "./pricing.js";
import type { ChargeFit, PriceRecord, ProbeSample, StatisticsSummary } from "./types.js";

export function validSamples(samples: ProbeSample[]): ProbeSample[] {
  return samples.filter((sample) => sample.requestStatus === "success" && sample.ratio !== undefined && Number.isFinite(sample.ratio) && sample.ratio > 0 && sample.correctedChargeUsd !== undefined && sample.correctedChargeUsd > 0 && !sample.backgroundAnomaly);
}

export function calculateStatistics(samples: ProbeSample[]): StatisticsSummary {
  const ratios = validSamples(samples).map((sample) => sample.ratio as number).sort((left, right) => left - right);
  if (ratios.length === 0) return { sampleCount: samples.length, validSampleCount: 0, validSampleRate: 0 };
  const median = medianOf(ratios);
  const mean = ratios.reduce((sum, value) => sum + value, 0) / ratios.length;
  const variance = ratios.reduce((sum, value) => sum + ((value - mean) ** 2), 0) / ratios.length;
  const mad = medianOf(ratios.map((value) => Math.abs(value - median)).sort((left, right) => left - right));
  return {
    sampleCount: samples.length,
    validSampleCount: ratios.length,
    validSampleRate: samples.length === 0 ? 0 : ratios.length / samples.length,
    median,
    mean,
    standardDeviation: Math.sqrt(variance),
    mad,
    madRatio: median === 0 ? undefined : mad / Math.abs(median),
    min: ratios[0],
    max: ratios[ratios.length - 1]
  };
}

export function confidenceFor(samples: ProbeSample[], statistics: StatisticsSummary): "high" | "medium" | "low" | "unavailable" {
  if (statistics.validSampleCount === 0) return "unavailable";
  const hasAnomaly = samples.some((sample) => sample.backgroundAnomaly || sample.balanceChangedAfterFailure);
  if (statistics.validSampleCount >= 5 && statistics.validSampleRate >= 0.8 && (statistics.madRatio ?? Infinity) < 0.05 && !hasAnomaly) return "high";
  if (statistics.validSampleCount >= 3 && (statistics.madRatio ?? Infinity) < 0.15 && !hasAnomaly) return "medium";
  return "low";
}

export function fitChargeModel(samples: ProbeSample[], officialPrice: PriceRecord | undefined): ChargeFit {
  const warnings: string[] = [];
  if (!officialPrice) return { available: false, warnings: ["official price is unavailable; component regression cannot be calculated"] };
  const valid = validSamples(samples).filter((sample) => sample.usage && sample.correctedChargeUsd !== undefined);
  if (valid.length < 3) return { available: false, warnings: ["at least three valid samples are required for charge regression"] };
  const price = normalizePrice(officialPrice);
  const allFeatures = valid.map((sample) => {
    const usage = sample.usage!;
    return [1, usage.inputUncached, usage.output, usage.cacheRead, usage.cacheWrite];
  });
  const active = [0, 1, 2, 3, 4].filter((column) => column === 0 || new Set(allFeatures.map((row) => row[column])).size > 1);
  if (valid.length < active.length) return { available: false, warnings: ["not enough varied probe profiles for component regression"] };
  const matrix = allFeatures.map((row) => active.map((column) => row[column]));
  const target = valid.map((sample) => sample.correctedChargeUsd!);
  const coefficients = leastSquares(matrix, target);
  if (!coefficients) return { available: false, warnings: ["probe profiles do not provide an independent charge fit"] };
  const byColumn = new Map(active.map((column, index) => [column, coefficients[index]]));
  const inputCoefficient = byColumn.get(1);
  const outputCoefficient = byColumn.get(2);
  const cacheReadCoefficient = byColumn.get(3);
  const cacheWriteCoefficient = byColumn.get(4);
  const ratio = (coefficient: number | undefined, pricePerMillion: number | undefined): number | undefined => {
    if (coefficient === undefined || pricePerMillion === undefined || pricePerMillion <= 0) return undefined;
    return coefficient * 1_000_000 / pricePerMillion;
  };
  if (cacheReadCoefficient !== undefined && price.cacheRead === undefined) warnings.push("cache read price is missing; cache component ratio is unavailable");
  if (cacheWriteCoefficient !== undefined && price.cacheWrite === undefined) warnings.push("cache write price is missing; cache component ratio is unavailable");
  const residual = Math.sqrt(target.reduce((sum, value, index) => {
    const predicted = matrix[index].reduce((accumulator, feature, coefficientIndex) => accumulator + feature * coefficients[coefficientIndex], 0);
    return sum + (value - predicted) ** 2;
  }, 0) / target.length);
  const averageCharge = target.reduce((sum, value) => sum + value, 0) / target.length;
  const fixedFee = byColumn.get(0);
  if (fixedFee !== undefined && averageCharge > 0 && fixedFee / averageCharge > 0.2) warnings.push("single-request ratio is not representative; fixed fee is a significant share of measured charge");
  return {
    available: true,
    fixedFee,
    input: ratio(inputCoefficient, price.input),
    output: ratio(outputCoefficient, price.output),
    cacheRead: ratio(cacheReadCoefficient, price.cacheRead),
    cacheWrite: ratio(cacheWriteCoefficient, price.cacheWrite),
    residual,
    warnings
  };
}

function medianOf(values: number[]): number {
  const middle = Math.floor(values.length / 2);
  return values.length % 2 === 0 ? (values[middle - 1] + values[middle]) / 2 : values[middle];
}

function leastSquares(matrix: number[][], target: number[]): number[] | undefined {
  const columns = matrix[0]?.length ?? 0;
  if (columns === 0) return undefined;
  const normal = Array.from({ length: columns }, () => Array<number>(columns + 1).fill(0));
  for (let row = 0; row < matrix.length; row += 1) {
    for (let left = 0; left < columns; left += 1) {
      for (let right = 0; right < columns; right += 1) normal[left][right] += matrix[row][left] * matrix[row][right];
      normal[left][columns] += matrix[row][left] * target[row];
    }
  }
  for (let pivot = 0; pivot < columns; pivot += 1) {
    let best = pivot;
    for (let row = pivot + 1; row < columns; row += 1) {
      if (Math.abs(normal[row][pivot]) > Math.abs(normal[best][pivot])) best = row;
    }
    if (Math.abs(normal[best][pivot]) < 1e-12) return undefined;
    [normal[pivot], normal[best]] = [normal[best], normal[pivot]];
    const divisor = normal[pivot][pivot];
    for (let column = pivot; column <= columns; column += 1) normal[pivot][column] /= divisor;
    for (let row = 0; row < columns; row += 1) {
      if (row === pivot) continue;
      const factor = normal[row][pivot];
      for (let column = pivot; column <= columns; column += 1) normal[row][column] -= factor * normal[pivot][column];
    }
  }
  return normal.map((row) => row[columns]);
}
