import type { CheckReport, Confidence, MeasuredResult, RatioResult } from "./types.js";

export function reportConfidence(theoretical: RatioResult, measured?: MeasuredResult): Confidence {
  if (measured?.available) return measured.confidence;
  if (theoretical.available) return "configured";
  return "unavailable";
}

export function renderReportMarkdown(report: CheckReport): string {
  const lines = [
    "# Relay Ratio Report",
    "",
    `- Endpoint: ${report.endpoint}`,
    `- Model: ${report.model}`,
    `- Protocol: ${report.protocol}`,
    `- Checked: ${report.checkedAt}`,
    `- Result kind: **${report.resultKind}**`,
    `- Confidence: **${report.confidence}**`,
    `- Price source: ${report.priceSource ?? "unknown"}`,
    `- Price as of: ${report.priceAsOf ?? "unknown"}`,
    `- Price version: ${report.priceVersion ?? "unknown"}`,
    `- Model match: ${report.modelMatch?.matchType ?? "unavailable"}${report.modelMatch?.matchedModel ? ` (${report.modelMatch.matchedModel})` : ""}`,
    `- Multiplier: ${report.multiplier ? `${formatRatio(report.multiplier.value)} (${report.multiplier.source})` : "not configured"}`,
    `- Multiplier comparison: ${renderMultiplierComparison(report)}`,
    "",
    "## Configured ratio",
    renderRatio(report.theoretical),
    "",
    "## Measured ratio",
    report.measured ? renderMeasured(report.measured) : "Not requested.",
  ];
  if ((report.warnings ?? []).length > 0) lines.push("", "## Warnings", ...(report.warnings ?? []).map((warning) => `- ${warning}`));
  return `${lines.join("\n")}\n`;
}

export function renderScanMarkdown(reports: CheckReport[]): string {
  const lines = [
    "# Relay Ratio Scan",
    "",
    "| Model | Multiplier | Input | Output | Result kind | Confidence |",
    "| --- | ---: | ---: | ---: | --- | --- |"
  ];
  for (const report of reports) lines.push(`| ${report.model} | ${formatRatio(report.multiplier?.value)} | ${formatRatio(report.theoretical.input)} | ${formatRatio(report.theoretical.output)} | ${report.resultKind} | ${report.confidence} |`);
  return `${lines.join("\n")}\n`;
}

function renderRatio(result: RatioResult): string {
  if (!result.available) return `Unavailable: ${result.reason ?? "unknown reason"}`;
  const lines = [
    `- Input uncached: ${formatRatio(result.input)}`,
    `- Output: ${formatRatio(result.output)}`,
    `- Cache read: ${formatRatio(result.cacheRead)}`,
    `- Cache write: ${formatRatio(result.cacheWrite)}`
  ];
  if (result.effective !== undefined) lines.push(`- Effective sample ratio: ${formatRatio(result.effective)}`);
  if ((result.warnings ?? []).length > 0) lines.push(...(result.warnings ?? []).map((warning) => `- Warning: ${warning}`));
  return lines.join("\n");
}

function renderMeasured(result: MeasuredResult): string {
  const lines = [
    `- Kind: **${result.kind}**`,
    `- Billing source: ${result.billingSource.type}${result.billingSource.authoritative ? " (authoritative)" : ""}`,
    `- Balance unit: ${result.balanceUnit ?? "unknown"}`,
    `- Exchange rate to USD: ${result.exchangeRateToUsd ?? "not provided"}`,
    `- Effective median ratio: ${formatRatio(result.ratio)}`,
    `- Samples: ${result.statistics.sampleCount}`,
    `- Valid samples: ${result.statistics.validSampleCount} (${formatPercent(result.statistics.validSampleRate)})`,
    `- Mean: ${formatRatio(result.statistics.mean)}`,
    `- Standard deviation: ${formatRatio(result.statistics.standardDeviation)}`,
    `- MAD: ${formatRatio(result.statistics.mad)} (${formatPercent(result.statistics.madRatio)})`,
    `- Min / max: ${formatRatio(result.statistics.min)} / ${formatRatio(result.statistics.max)}`
  ];
  if (result.componentRatios) lines.push(`- Estimated components: input ${formatRatio(result.componentRatios.input)}, output ${formatRatio(result.componentRatios.output)}, cache read ${formatRatio(result.componentRatios.cacheRead)}, cache write ${formatRatio(result.componentRatios.cacheWrite)}`);
  if (result.reason) lines.push(`- Reason: ${result.reason}`);
  if (result.warnings.length > 0) lines.push(...result.warnings.map((warning) => `- Warning: ${warning}`));
  lines.push("", "### Samples", "", "| Profile | Status | Started | Input total | Input uncached | Output | Cache read | Cache write | Before | After | Raw charge | Charge USD | Official USD | Ratio | Error |", "| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | ");
  for (const sample of result.samples) {
    const usage = sample.usage;
    lines.push(`| ${sample.profile.name} | ${sample.requestStatus} | ${sample.requestStartedAt} | ${usage?.inputTotal ?? "-"} | ${usage?.inputUncached ?? "-"} | ${usage?.output ?? "-"} | ${usage?.cacheRead ?? "-"} | ${usage?.cacheWrite ?? "-"} | ${sample.balanceBefore?.amount ?? "-"} | ${sample.balanceAfter?.amount ?? "-"} | ${formatMoney(sample.rawCharge)} | ${formatMoney(sample.correctedChargeUsd)} | ${formatMoney(sample.officialCost)} | ${formatRatio(sample.ratio)} | ${sample.error ?? ""} |`);
  }
  return lines.join("\n");
}

function renderMultiplierComparison(report: CheckReport): string {
  const comparison = report.multiplierComparison;
  if (!comparison) return "not configured";
  if (comparison.verdict === "not-measured") return "not measured";
  return `${comparison.verdict}; measured ${formatRatio(comparison.measured)}, difference ${formatRatio(comparison.difference)}`;
}

function formatRatio(value: number | undefined): string {
  return value === undefined ? "-" : `${value.toFixed(4)}x`;
}

function formatMoney(value: number | undefined): string {
  return value === undefined ? "-" : value.toFixed(8);
}

function formatPercent(value: number | undefined): string {
  return value === undefined ? "-" : `${(value * 100).toFixed(2)}%`;
}
