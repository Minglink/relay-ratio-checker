export type Protocol = "openai-compatible" | "openai-chat" | "openai-responses" | "custom";

export type ResultKind = "configured" | "observed-effective" | "estimated-component" | "unavailable";

export type Confidence = "high" | "medium" | "low" | "unavailable" | "configured";

export type PriceComponent = "input" | "output" | "cacheRead" | "cacheWrite";

export type InputSemantics = "total" | "uncached";

export type BalanceUnit = "USD" | "CNY" | "credits" | "quota" | "tokens" | "unknown";

export type BalanceDirection = "decrease" | "increase";

export interface CheckTarget {
  baseUrl: string;
  apiKey?: string;
  model: string;
  protocol: Protocol;
  adapter?: ProtocolAdapterOptions;
}

export interface ProtocolAdapterOptions {
  modelsPath?: string;
  chatPath?: string;
  responsesPath?: string;
  authHeader?: string;
  maxCompletionTokens?: number;
  reasoningEffort?: string;
  customBody?: Record<string, unknown>;
  inputSemantics?: InputSemantics;
}

export interface PriceRecord {
  model: string;
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
  currency: string;
  unit: "per_1m_tokens" | "per_1k_tokens";
  source: string;
  asOf: string;
  version?: string;
}

export type TokenPrice = PriceRecord;

export interface PriceCatalog {
  source: string;
  currency: string;
  asOf?: string;
  version?: string;
  official: Record<string, PriceRecord>;
  provider: Record<string, PriceRecord>;
  aliases: Record<string, string>;
  currencyRatesToUsd: Record<string, number>;
  multiplier?: number;
}

export interface ModelMatch {
  requestedModel: string;
  matchedModel?: string;
  matchType: "exact" | "alias" | "provider-prefix" | "date-suffix" | "normalized" | "unavailable";
}

export interface CostBreakdown {
  total?: number;
  inputCost?: number;
  outputCost?: number;
  cacheReadCost?: number;
  cacheWriteCost?: number;
  inputUncached: number;
  warnings: string[];
}

export interface TokenUsage {
  inputTotal: number;
  inputUncached: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  inputSemantics: InputSemantics;
  unknownFields?: string[];
}

export interface RatioResult {
  kind: ResultKind;
  available: boolean;
  currency?: string;
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  effective?: number;
  officialCost?: number;
  providerCost?: number;
  sampleTokens?: TokenUsage;
  warnings: string[];
  reason?: string;
}

export interface BalanceSnapshot {
  amount: number;
  unit: BalanceUnit;
  currency?: string;
  scale?: number;
  observedAt: string;
}

export interface BalanceOptions {
  balanceUrl: string;
  balancePath?: string;
  balanceUnitPath?: string;
  balanceCurrencyPath?: string;
  balanceScalePath?: string;
  balanceUnit?: BalanceUnit;
  balanceCurrency?: string;
  balanceScale?: number;
  balanceDirection: BalanceDirection;
  exchangeRateToUsd?: number;
  timeoutMs?: number;
}

export interface ProbeProfile {
  name: string;
  inputSize: "small" | "medium" | "large";
  maxOutputTokens: number;
  purpose: "mixed" | "input" | "output" | "cache";
}

export interface ProbeRequest {
  profile: ProbeProfile;
  nonce: string;
  url: string;
  init: RequestInit;
}

export interface ProbeResponse {
  usage: TokenUsage;
  requestId?: string;
  rawUsage?: unknown;
  rawResponse?: unknown;
  status: "success";
  receivedAt: string;
}

export interface ProtocolAdapter {
  listModels(target: Omit<CheckTarget, "model">, timeoutMs?: number): Promise<ModelInfo[]>;
  sendProbe(target: CheckTarget, profile: ProbeProfile, timeoutMs?: number): Promise<ProbeResponse>;
}

export interface ProbeSample {
  profile: ProbeProfile;
  requestStatus: "success" | "failed" | "timeout";
  requestStartedAt: string;
  requestFinishedAt: string;
  requestId?: string;
  usage?: TokenUsage;
  balanceBefore?: BalanceSnapshot;
  balanceBackground?: BalanceSnapshot;
  balanceAfter?: BalanceSnapshot;
  backgroundDeltaUsd?: number;
  probeDeltaUsd?: number;
  correctedChargeUsd?: number;
  rawCharge?: number;
  chargeUsd?: number;
  officialCost?: number;
  ratio?: number;
  balanceChangedAfterFailure: boolean;
  backgroundAnomaly: boolean;
  error?: string;
}

export interface StatisticsSummary {
  sampleCount: number;
  validSampleCount: number;
  validSampleRate: number;
  median?: number;
  mean?: number;
  standardDeviation?: number;
  mad?: number;
  madRatio?: number;
  min?: number;
  max?: number;
}

export interface ChargeFit {
  available: boolean;
  fixedFee?: number;
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  residual?: number;
  warnings: string[];
}

export interface BillingSourceInfo {
  type: "charge-record" | "usage-cost" | "balance-delta" | "unavailable";
  authoritative: boolean;
}

export interface ChargeRecord {
  amount: number;
  unit: BalanceUnit;
  requestId?: string;
  observedAt: string;
}

export interface BillingSource {
  type: Exclude<BillingSourceInfo["type"], "unavailable">;
  readBalance(target: CheckTarget, options: BalanceOptions): Promise<BalanceSnapshot>;
  readCharge?(target: CheckTarget, requestId: string | undefined, options: ProbeOptions): Promise<ChargeRecord | undefined>;
}

export interface MeasuredResult {
  kind: Exclude<ResultKind, "configured">;
  available: boolean;
  currency?: string;
  balanceUnit?: BalanceUnit;
  exchangeRateToUsd?: number;
  ratio?: number;
  componentRatios?: Pick<ChargeFit, "input" | "output" | "cacheRead" | "cacheWrite">;
  samples: ProbeSample[];
  statistics: StatisticsSummary;
  fit?: ChargeFit;
  confidence: Confidence;
  billingSource: BillingSourceInfo;
  warnings: string[];
  reason?: string;
}

export interface CheckReport {
  checkedAt: string;
  endpoint: string;
  model: string;
  protocol: Protocol;
  resultKind: ResultKind;
  theoretical: RatioResult;
  measured?: MeasuredResult;
  confidence: Confidence;
  priceSource?: string;
  priceAsOf?: string;
  priceVersion?: string;
  modelMatch?: ModelMatch;
  multiplier?: MultiplierInfo;
  multiplierComparison?: MultiplierComparison;
  warnings: string[];
}

export interface ModelInfo {
  id: string;
  object?: string;
  ownedBy?: string;
}

export type MultiplierSource = "manual" | "config" | "sub2api";

export interface MultiplierInfo {
  value: number;
  source: MultiplierSource;
  endpoint?: string;
  groupRateMultiplier?: number;
  userRateMultiplier?: number;
  resolvedRateMultiplier?: number;
  effectiveRateMultiplier?: number;
  peakRateEnabled?: boolean;
  appliedPeakMultiplier?: number;
  observedAt?: string;
}

export interface MultiplierComparison {
  advertised: number;
  measured?: number;
  difference?: number;
  relativeDifference?: number;
  verdict: "not-measured" | "match" | "mismatch";
}

export interface ProbeOptions extends BalanceOptions {
  repeats?: number;
  settleDelayMs?: number;
  settleTimeoutMs?: number;
  pollIntervalMs?: number;
  backgroundWindowMs?: number;
  maxBackgroundChargeUsd?: number;
  maxTotalChargeUsd?: number;
  maxSingleChargeUsd?: number;
  stopOnAnomaly: boolean;
  confirmCharge: boolean;
  profiles?: ProbeProfile[];
  chargeUrl?: string;
  chargeSource?: "charge-record" | "usage-cost";
  chargePath?: string;
  chargeIdPath?: string;
  chargeUnit?: BalanceUnit;
  chargeScale?: number;
  chargeDirection?: BalanceDirection;
}

export interface HttpJsonResponse<T> {
  status: number;
  headers: Headers;
  data: T;
}
