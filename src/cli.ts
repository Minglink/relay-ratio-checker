import { readFile, writeFile } from "node:fs/promises";
import { stdin, stdout } from "node:process";
import { pathToFileURL } from "node:url";
import { applyProviderMultiplier, builtinCatalog, calculateTheoreticalRatio, convertPriceToUsd, findPriceWithMatch, loadPriceCatalog } from "./pricing.js";
import { runMeasuredProbe } from "./probe.js";
import { listModels } from "./protocol.js";
import { renderReportMarkdown, renderScanMarkdown } from "./report.js";
import { readSub2ApiMultiplier, sub2ApiUsageUrl } from "./sub2api.js";
import type { BalanceDirection, BalanceUnit, CheckReport, CheckTarget, Confidence, InputSemantics, MultiplierComparison, MultiplierInfo, PriceCatalog, Protocol, ProtocolAdapterOptions } from "./types.js";

interface CliOptions {
  command: string;
  positionals: string[];
  values: Record<string, string>;
  flags: Set<string>;
}

const COMMON_OPTIONS = new Set([
  "base-url", "model", "official-model", "price-file", "multiplier", "sub2api", "format", "output", "api-key-env", "api-key-stdin", "prompt-key", "timeout-ms",
  "protocol", "models-path", "chat-path", "responses-path", "auth-header", "max-completion-tokens", "model-reasoning-effort", "model_reasoning_effort", "request-body-json",
  "input-semantics", "limit", "help"
]);
const PROBE_OPTIONS = new Set([
  "balance-url", "balance-path", "balance-unit-path", "balance-currency-path", "balance-scale-path", "balance-unit", "balance-currency", "balance-scale",
  "balance-direction", "balance-to-usd-rate", "repeats", "settle-delay-ms", "settle-timeout-ms", "poll-interval-ms", "background-window-ms",
  "max-background-charge", "max-total-charge", "max-single-charge", "charge-url", "charge-source", "charge-path", "charge-id-path", "charge-unit", "charge-scale",
  "confirm-charge", "no-stop-on-anomaly"
]);
const REPORT_OPTIONS = new Set(["input", "format", "output", "help"]);

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  if (options.command === "help" || options.flags.has("help")) {
    printHelp();
    return;
  }
  try {
    const result = options.command === "scan"
      ? await runScan(options)
      : options.command === "probe"
        ? await runProbe(options)
        : options.command === "report"
          ? await runReport(options)
          : fail(`unknown command: ${options.command}`);
    await emitResult(result, options);
  } catch (error) {
    console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}

async function runScan(options: CliOptions): Promise<{ reports: CheckReport[]; priceSource: string; multiplier?: MultiplierInfo }> {
  const baseUrl = required(options, "base-url");
  const apiKey = await resolveApiKey(options);
  const protocol = parseProtocol(options.values.protocol);
  const adapter = parseAdapter(options);
  const baseTarget: Omit<CheckTarget, "model"> = { baseUrl, apiKey, protocol, adapter };
  const models = options.values.model
    ? [options.values.model]
    : (await listModels(baseTarget, numberOption(options, "timeout-ms", 15_000, { min: 1 }))).map((model) => model.id);
  const limit = numberOption(options, "limit", models.length, { min: 0, integer: true });
  const catalog = applyOfficialModelAlias(await loadCatalog(options), options);
  const multiplier = await resolveMultiplier(options, baseTarget, catalog);
  const effectiveCatalog = multiplier ? applyProviderMultiplier(catalog, multiplier.value) : catalog;
  const reports = models.slice(0, limit).map((model) => createReport({ baseUrl, apiKey, model, protocol, adapter }, effectiveCatalog, undefined, multiplier));
  return { reports, priceSource: effectiveCatalog.source, multiplier };
}

async function runProbe(options: CliOptions): Promise<CheckReport> {
  const baseUrl = required(options, "base-url");
  const model = required(options, "model");
  const apiKey = await resolveApiKey(options);
  const protocol = parseProtocol(options.values.protocol);
  const adapter = parseAdapter(options);
  const target: CheckTarget = { baseUrl, apiKey, model, protocol, adapter };
  const catalog = applyOfficialModelAlias(await loadCatalog(options), options);
  const multiplier = await resolveMultiplier(options, { baseUrl, apiKey, protocol, adapter }, catalog);
  const effectiveCatalog = multiplier ? applyProviderMultiplier(catalog, multiplier.value) : catalog;
  const balanceUrl = options.values["balance-url"] ?? (options.flags.has("sub2api") ? sub2ApiUsageUrl(baseUrl) : undefined);
  if (!balanceUrl) throw new Error("missing --balance-url (or use --sub2api to use /v1/usage automatically)");
  const officialMatch = findPriceWithMatch(catalog.official, model, catalog.aliases);
  const officialUsd = officialMatch.price ? convertPriceToUsd(officialMatch.price, catalog.currencyRatesToUsd) : undefined;
  const measured = await runMeasuredProbe(target, officialUsd, {
    balanceUrl,
    balancePath: options.values["balance-path"],
    balanceUnitPath: options.values["balance-unit-path"],
    balanceCurrencyPath: options.values["balance-currency-path"],
    balanceScalePath: options.values["balance-scale-path"],
    balanceUnit: parseBalanceUnit(options.values["balance-unit"]) ?? (options.flags.has("sub2api") ? "USD" : undefined),
    balanceCurrency: options.values["balance-currency"],
    balanceScale: numberOption(options, "balance-scale", undefined, { min: 0, exclusiveMin: true }),
    balanceDirection: parseDirection(options.values["balance-direction"], "decrease"),
    exchangeRateToUsd: numberOption(options, "balance-to-usd-rate", undefined, { min: 0, exclusiveMin: true }),
    repeats: numberOption(options, "repeats", 1, { min: 1, max: 10, integer: true }),
    settleDelayMs: numberOption(options, "settle-delay-ms", 500, { min: 0, integer: true }),
    settleTimeoutMs: numberOption(options, "settle-timeout-ms", 5_000, { min: 0, integer: true }),
    pollIntervalMs: numberOption(options, "poll-interval-ms", 500, { min: 1, integer: true }),
    backgroundWindowMs: numberOption(options, "background-window-ms", 500, { min: 0, integer: true }),
    maxBackgroundChargeUsd: numberOption(options, "max-background-charge", 0.01, { min: 0, exclusiveMin: true }),
    maxTotalChargeUsd: numberOption(options, "max-total-charge", undefined, { min: 0, exclusiveMin: true }),
    maxSingleChargeUsd: numberOption(options, "max-single-charge", undefined, { min: 0, exclusiveMin: true }),
    stopOnAnomaly: !options.flags.has("no-stop-on-anomaly"),
    confirmCharge: options.flags.has("confirm-charge"),
    chargeUrl: options.values["charge-url"],
    chargeSource: parseChargeSource(options.values["charge-source"]),
    chargePath: options.values["charge-path"],
    chargeIdPath: options.values["charge-id-path"],
    chargeUnit: parseBalanceUnit(options.values["charge-unit"]),
    chargeScale: numberOption(options, "charge-scale", undefined, { min: 0, exclusiveMin: true })
  });
  const report = createReport(target, effectiveCatalog, measured, multiplier);
  if (!options.flags.has("confirm-charge")) report.warnings.unshift("Measured probe was skipped. Use --confirm-charge only for an authorized account.");
  return report;
}

async function runReport(options: CliOptions): Promise<CheckReport | CheckReport[]> {
  const input = options.values.input ? await readFile(options.values.input, "utf8") : await readStdin();
  const parsed = JSON.parse(input) as unknown;
  if (Array.isArray(parsed)) return parsed as CheckReport[];
  if (parsed && typeof parsed === "object" && "reports" in parsed && Array.isArray((parsed as { reports?: unknown }).reports)) return (parsed as { reports: CheckReport[] }).reports;
  return parsed as CheckReport;
}

function createReport(target: CheckTarget, catalog: PriceCatalog, measured?: CheckReport["measured"], multiplier?: MultiplierInfo): CheckReport {
  const official = findPriceWithMatch(catalog.official, target.model, catalog.aliases);
  const provider = findPriceWithMatch(catalog.provider, target.model, catalog.aliases);
  const theoretical = calculateTheoreticalRatio(official.price, provider.price, undefined, catalog.currencyRatesToUsd);
  const warnings = [...theoretical.warnings];
  if (!official.price) warnings.push("No official price matched this model; add an explicit alias or price record.");
  if (!provider.price) warnings.push("No provider price was configured; configured theoretical ratios are unavailable.");
  for (const record of [official.price, provider.price]) {
    if (!record) continue;
    if (record.asOf === "unknown") warnings.push("price record date is unknown; verify the price before treating the ratio as current");
    else if (isPriceStale(record.asOf)) warnings.push(`price record is older than 180 days (${record.asOf}); verify the price before measuring a real ratio`);
  }
  if (measured?.warnings) warnings.push(...measured.warnings);
  const multiplierComparison = multiplier ? compareMultiplier(multiplier.value, measured?.ratio) : undefined;
  if (multiplier?.source === "sub2api") warnings.push("Sub2API multiplier is self-reported by /v1/sub2api/billing; a real charge probe is still required for verification.");
  if (multiplierComparison?.verdict === "mismatch") warnings.push(`measured ratio differs from the configured multiplier by ${(Math.abs(multiplierComparison.relativeDifference ?? 0) * 100).toFixed(2)}%`);
  const resultKind = measured?.available ? measured.kind : theoretical.kind;
  const confidence: Confidence = measured?.available ? measured.confidence : theoretical.available ? "configured" : "unavailable";
  const price = official.price ?? provider.price;
  return {
    checkedAt: new Date().toISOString(),
    endpoint: target.baseUrl,
    model: target.model,
    protocol: target.protocol,
    resultKind,
    theoretical,
    measured,
    confidence,
    priceSource: price?.source ?? catalog.source,
    priceAsOf: price?.asOf,
    priceVersion: price?.version,
    modelMatch: official.match.matchType === "unavailable" ? provider.match : official.match,
    multiplier,
    multiplierComparison,
    warnings
  };
}

function compareMultiplier(advertised: number, measured?: number): MultiplierComparison {
  if (measured === undefined) return { advertised, verdict: "not-measured" };
  const difference = measured - advertised;
  const relativeDifference = advertised === 0 ? undefined : difference / advertised;
  return {
    advertised,
    measured,
    difference,
    relativeDifference,
    verdict: relativeDifference !== undefined && Math.abs(relativeDifference) <= 0.1 ? "match" : "mismatch"
  };
}

function isPriceStale(asOf: string): boolean {
  const timestamp = Date.parse(asOf);
  return Number.isFinite(timestamp) && Date.now() - timestamp > 180 * 24 * 60 * 60 * 1000;
}

async function loadCatalog(options: CliOptions): Promise<PriceCatalog> {
  const builtin = builtinCatalog();
  const file = options.values["price-file"];
  if (!file) return builtin;
  const custom = loadPriceCatalog(JSON.parse(await readFile(file, "utf8")), file);
  return {
    source: custom.source,
    currency: custom.currency,
    asOf: custom.asOf,
    version: custom.version,
    official: { ...builtin.official, ...custom.official },
    provider: custom.provider,
    aliases: custom.aliases,
    currencyRatesToUsd: custom.currencyRatesToUsd,
    multiplier: custom.multiplier
  };
}

function applyOfficialModelAlias(catalog: PriceCatalog, options: CliOptions): PriceCatalog {
  const requestedModel = options.values.model;
  const officialModel = options.values["official-model"];
  if (officialModel && !requestedModel) throw new Error("--official-model requires --model");
  if (!officialModel || !requestedModel) return catalog;
  return { ...catalog, aliases: { ...catalog.aliases, [requestedModel]: officialModel } };
}

async function resolveMultiplier(
  options: CliOptions,
  target: Omit<CheckTarget, "model">,
  catalog: PriceCatalog
): Promise<MultiplierInfo | undefined> {
  const manual = numberOption(options, "multiplier", undefined, { min: 0, exclusiveMin: true });
  if (manual !== undefined) return { value: manual, source: "manual" };
  if (options.flags.has("sub2api")) return readSub2ApiMultiplier(target, numberOption(options, "timeout-ms", 15_000, { min: 1 }));
  if (catalog.multiplier !== undefined) return { value: catalog.multiplier, source: "config" };
  return undefined;
}

function parseAdapter(options: CliOptions): ProtocolAdapterOptions | undefined {
  const customBody = options.values["request-body-json"] ? JSON.parse(options.values["request-body-json"]) as Record<string, unknown> : undefined;
  const adapter: ProtocolAdapterOptions = {
    modelsPath: options.values["models-path"],
    chatPath: options.values["chat-path"],
    responsesPath: options.values["responses-path"],
    authHeader: options.values["auth-header"],
    maxCompletionTokens: numberOption(options, "max-completion-tokens", undefined, { min: 1, integer: true }),
    reasoningEffort: options.values["model-reasoning-effort"] ?? options.values.model_reasoning_effort,
    customBody,
    inputSemantics: parseInputSemantics(options.values["input-semantics"])
  };
  return Object.values(adapter).some((value) => value !== undefined) ? adapter : undefined;
}

function parseArgs(args: string[]): CliOptions {
  const command = args[0] && !args[0].startsWith("-") ? args[0] : "help";
  const values: Record<string, string> = {};
  const flags = new Set<string>();
  const positionals: string[] = [];
  const hasExplicitCommand = args[0] !== undefined && !args[0].startsWith("-");
  for (let index = hasExplicitCommand ? 1 : 0; index < args.length; index += 1) {
    const arg = args[index];
    if (!arg.startsWith("--")) {
      positionals.push(arg);
      continue;
    }
    let name = arg.slice(2);
    const inlineEquals = name.indexOf("=");
    if (inlineEquals >= 0) {
      const inlineValue = name.slice(inlineEquals + 1);
      name = name.slice(0, inlineEquals);
      if (inlineValue) values[name] = inlineValue;
      else flags.add(name);
      continue;
    }
    const next = args[index + 1];
    if (next === "=" && args[index + 2] && !args[index + 2].startsWith("--")) {
      values[name] = args[index + 2]!;
      index += 2;
    } else if (next && !next.startsWith("--")) {
      values[name] = next;
      index += 1;
    } else flags.add(name);
  }
  const allowed = command === "probe" ? new Set([...COMMON_OPTIONS, ...PROBE_OPTIONS]) : command === "scan" ? COMMON_OPTIONS : REPORT_OPTIONS;
  for (const name of [...Object.keys(values), ...flags]) if (!allowed.has(name)) throw new Error(`unknown option --${name}`);
  if (positionals.length > 0) throw new Error(`unexpected positional argument: ${positionals[0]}`);
  return { command, positionals, values, flags };
}

function numberOption(options: CliOptions, name: string, fallback: number | undefined, constraints: { min?: number; max?: number; integer?: boolean; exclusiveMin?: boolean } = {}): number | undefined {
  const raw = options.values[name];
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || (constraints.integer && !Number.isInteger(value)) || (constraints.min !== undefined && (constraints.exclusiveMin ? value <= constraints.min : value < constraints.min)) || (constraints.max !== undefined && value > constraints.max)) {
    throw new Error(`--${name} has an invalid value`);
  }
  return value;
}

function parseProtocol(value?: string): Protocol {
  if (!value || value === "openai-compatible" || value === "openai-chat") return value === "openai-chat" ? "openai-chat" : "openai-compatible";
  if (value === "openai-responses" || value === "custom") return value;
  throw new Error("--protocol must be openai-compatible, openai-chat, openai-responses, or custom");
}

function parseInputSemantics(value?: string): InputSemantics | undefined {
  if (value === undefined) return undefined;
  if (value === "total" || value === "uncached") return value;
  throw new Error("--input-semantics must be total or uncached");
}

function parseBalanceUnit(value?: string): BalanceUnit | undefined {
  if (value === undefined) return undefined;
  const normalized = value.toLowerCase();
  if (["usd", "cny", "credits", "quota", "tokens"].includes(normalized)) return normalized as BalanceUnit;
  throw new Error("balance unit must be USD, CNY, credits, quota, or tokens");
}

function parseDirection(value: string | undefined, fallback: BalanceDirection): BalanceDirection {
  if (!value) return fallback;
  if (value === "decrease" || value === "increase") return value;
  throw new Error("balance direction must be decrease or increase");
}

function parseChargeSource(value?: string): "charge-record" | "usage-cost" | undefined {
  if (value === undefined) return undefined;
  if (value === "charge-record" || value === "usage-cost") return value;
  throw new Error("--charge-source must be charge-record or usage-cost");
}

async function emitResult(result: unknown, options: CliOptions): Promise<void> {
  const format = options.values.format ?? "json";
  if (format !== "json" && format !== "markdown") throw new Error("--format must be json or markdown");
  const reports = isScanResult(result) ? result.reports : result as CheckReport | CheckReport[];
  const output = format === "markdown" ? Array.isArray(reports) ? renderScanMarkdown(reports) : renderReportMarkdown(reports) : JSON.stringify(result, null, 2);
  if (options.values.output) {
    await writeFile(options.values.output, output, "utf8");
    console.error(`Wrote ${options.values.output}`);
  } else console.log(output);
}

function isScanResult(result: unknown): result is { reports: CheckReport[] } {
  return Boolean(result && typeof result === "object" && "reports" in result && Array.isArray((result as { reports?: unknown }).reports));
}

async function resolveApiKey(options: CliOptions): Promise<string | undefined> {
  const envName = options.values["api-key-env"] ?? "RELAY_API_KEY";
  if (process.env[envName]) return process.env[envName]!.trim();
  if (options.flags.has("api-key-stdin")) return (await readStdin()).trim() || undefined;
  if (options.flags.has("prompt-key")) return readSecret();
  return undefined;
}

function readSecret(): Promise<string | undefined> {
  if (!stdin.isTTY || !stdout.isTTY) return readStdin().then((value) => value.trim() || undefined);
  return new Promise((resolve) => {
    let value = "";
    stdout.write("API key (hidden): ");
    stdin.setRawMode?.(true);
    stdin.resume();
    const onData = (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      if (text === "\u0003" || text === "\r" || text === "\n") {
        stdin.setRawMode?.(false);
        stdin.pause();
        stdin.off("data", onData);
        stdout.write("\n");
        resolve(text === "\u0003" ? undefined : value.trim() || undefined);
      } else value += text;
    };
    stdin.on("data", onData);
  });
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

function required(options: CliOptions, name: string): string {
  const value = options.values[name];
  if (!value) throw new Error(`missing --${name}`);
  return value;
}

function fail(message: string): never {
  throw new Error(message);
}

function printHelp(): void {
  console.log(`Relay Ratio Checker\n\nCommands:\n  scan    list models and report configured ratios\n  probe   run multi-profile balance or billing measurements\n  report  convert JSON reports to Markdown\n\nSimple multiplier mode:\n  --multiplier 0.08          derive provider prices as 0.08x of official prices\n  --sub2api                  use Sub2API billing/usage endpoints\n  --official-model MODEL     map --model to a different official price record\n\nProbe request options:\n  --model_reasoning_effort xhigh  send reasoning effort (Chat: reasoning_effort; Responses: reasoning.effort)\n  --request-body-json JSON        add provider-specific request fields\n\nSub2API probe:\n  --sub2api                  use /v1/usage as the balance endpoint\n  --multiplier 0.08          compare measured charge against the advertised value\n  --confirm-charge           required before any real probe request\n\nImportant probe options:\n  --balance-unit USD|CNY|credits|quota|tokens\n  --balance-scale NUMBER       standard money per reported balance unit\n  --balance-direction decrease|increase\n  --settle-delay-ms NUMBER     delay before polling a charge\n  --settle-timeout-ms NUMBER   maximum settlement wait\n  --charge-url URL              authoritative charge/usage endpoint\n  --max-single-charge NUMBER   safety limit in USD\n  --max-total-charge NUMBER     safety limit in USD\n\nCredentials are read from RELAY_API_KEY, --api-key-env, --api-key-stdin, or --prompt-key.\n`);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main();
