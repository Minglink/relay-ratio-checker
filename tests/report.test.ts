import test from "node:test";
import assert from "node:assert/strict";
import { renderReportMarkdown, renderScanMarkdown } from "../src/report.js";
import type { CheckReport } from "../src/types.js";

const report: CheckReport = {
  checkedAt: "2026-07-23T00:00:00.000Z",
  endpoint: "https://relay.example.com",
  model: "gpt-4o",
  protocol: "openai-compatible",
  resultKind: "configured",
  theoretical: { kind: "configured", available: true, input: 2, output: 2, warnings: [] },
  confidence: "medium",
  warnings: [],
  priceSource: "test",
  priceAsOf: "2026-01-01"
};

test("renders report and scan Markdown without credentials", () => {
  const markdown = renderReportMarkdown(report);
  assert.match(markdown, /gpt-4o/);
  assert.match(markdown, /2\.0000x/);
  assert.doesNotMatch(markdown, /apiKey|Authorization|Bearer/);
  assert.match(renderScanMarkdown([report]), /\| gpt-4o \|/);
});
