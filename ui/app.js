const form = document.querySelector("#checkForm");
const actionInputs = [...document.querySelectorAll('input[name="action"]')];
const probeConfirm = document.querySelector("#probeConfirm");
const confirmCharge = document.querySelector("#confirmCharge");
const runButton = document.querySelector("#runButton");
const runState = document.querySelector("#runState");
const formHint = document.querySelector("#formHint");
const emptyState = document.querySelector("#emptyState");
const resultSection = document.querySelector("#resultSection");
const summaryGrid = document.querySelector("#summaryGrid");
const verdict = document.querySelector("#verdict");
const detailGrid = document.querySelector("#detailGrid");
const warnings = document.querySelector("#warnings");
const scanTableWrap = document.querySelector("#scanTableWrap");
const samplesWrap = document.querySelector("#samplesWrap");
const resultTitle = document.querySelector("#resultTitle");
const downloadJson = document.querySelector("#downloadJson");
const downloadMarkdown = document.querySelector("#downloadMarkdown");
const loadModels = document.querySelector("#loadModels");
const modelStatus = document.querySelector("#modelStatus");
const modelOptions = document.querySelector("#modelOptions");
let lastResponse = null;

function selectedAction() {
  return actionInputs.find((input) => input.checked)?.value ?? "scan";
}

function updateActionState() {
  const probe = selectedAction() === "probe";
  probeConfirm.classList.toggle("hidden", !probe);
  formHint.textContent = probe ? "真实探测会发送模型请求并产生扣费。" : "只读扫描不会发送模型生成请求。";
  runButton.innerHTML = probe ? '<span class="button-icon">▶</span>开始真实探测' : '<span class="button-icon">▶</span>开始扫描';
}

actionInputs.forEach((input) => input.addEventListener("change", updateActionState));
updateActionState();

loadModels.addEventListener("click", async () => {
  const baseUrl = document.querySelector("#baseUrl").value.trim();
  const apiKey = document.querySelector("#apiKey").value;
  if (!baseUrl) {
    modelStatus.textContent = "请先填写中转站地址。";
    return;
  }
  loadModels.disabled = true;
  modelStatus.textContent = "正在读取模型列表...";
  try {
    const response = await fetch("/api/models", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ baseUrl, apiKey })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "模型列表读取失败");
    modelOptions.innerHTML = (data.models || []).map((model) => `<option value="${escapeHtml(model)}"></option>`).join("");
    modelStatus.textContent = data.models?.length ? `已加载 ${data.models.length} 个模型，也可以手动输入。` : "没有读取到模型，请手动输入模型 ID。";
  } catch (error) {
    modelStatus.textContent = error instanceof Error ? error.message : "模型列表读取失败";
  } finally {
    loadModels.disabled = false;
  }
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const action = selectedAction();
  if (action === "probe" && !confirmCharge.checked) {
    setState("请先确认真实扣费", "error");
    probeConfirm.classList.remove("hidden");
    confirmCharge.focus();
    return;
  }
  if (action === "probe" && !document.querySelector("#multiplier").value) {
    setState("请填写宣传倍率", "error");
    document.querySelector("#multiplier").focus();
    return;
  }
  const payload = {
    action,
    baseUrl: document.querySelector("#baseUrl").value,
    apiKey: document.querySelector("#apiKey").value,
    model: document.querySelector("#model").value,
    sub2api: document.querySelector("#sub2api").checked,
    multiplier: document.querySelector("#multiplier").value,
    reasoningEffort: document.querySelector("#reasoningEffort").value,
    repeats: document.querySelector("#repeats").value,
    timeoutMs: document.querySelector("#timeoutMs").value,
    settleTimeoutMs: document.querySelector("#settleTimeoutMs").value,
    maxTotalCharge: document.querySelector("#maxTotalCharge").value,
    balanceSource: document.querySelector("#balanceSource").value,
    confirmCharge: confirmCharge.checked
  };
  setBusy(true);
  try {
    const response = await fetch("/api/check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "检测失败");
    lastResponse = data;
    renderResult(data);
    setState("检测完成", "success");
  } catch (error) {
    setState(error instanceof Error ? error.message : "检测失败", "error");
  } finally {
    setBusy(false);
  }
});

downloadJson.addEventListener("click", () => {
  if (lastResponse) download("relay-ratio-report.json", JSON.stringify(lastResponse.result, null, 2), "application/json");
});

downloadMarkdown.addEventListener("click", () => {
  if (lastResponse) download("relay-ratio-report.md", lastResponse.markdown, "text/markdown");
});

function setBusy(busy) {
  runButton.disabled = busy;
  if (busy) setState("检测中...", "busy");
}

function setState(text, type) {
  runState.textContent = text;
  runState.className = `run-state ${type || ""}`;
}

function renderResult(data) {
  emptyState.classList.add("hidden");
  resultSection.classList.remove("hidden");
  const reports = Array.isArray(data.result?.reports) ? data.result.reports : [data.result];
  const report = reports[0] || {};
  resultTitle.textContent = report.model ? `${report.model} 倍率报告` : "倍率扫描报告";
  renderSummary(report);
  renderDetails(report);
  renderWarnings(reports);
  renderScanTable(reports);
  renderSamples(report);
  resultSection.scrollIntoView({ behavior: "smooth", block: "start" });
}

function renderSummary(report) {
  const expected = report.multiplier?.value;
  const measured = report.measured?.ratio;
  const comparison = report.multiplierComparison;
  summaryGrid.innerHTML = [
    metric("宣传倍率", formatRatio(expected), "teal"),
    metric("实测中位", formatRatio(measured), measured === undefined ? "" : "teal"),
    metric("偏差", comparison?.difference === undefined ? "-" : formatPercent(comparison.relativeDifference), comparison?.verdict === "mismatch" ? "red" : ""),
    metric("置信度", report.confidence || "-", report.confidence === "high" ? "teal" : "")
  ].join("");
  if (!comparison || comparison.verdict === "not-measured") {
    verdict.className = "verdict pending";
    verdict.textContent = "当前只有理论倍率，尚未完成真实扣费验证。";
  } else if (comparison.verdict === "match") {
    verdict.className = "verdict";
    verdict.textContent = `实测倍率 ${formatRatio(measured)} 与宣传倍率 ${formatRatio(expected)} 一致，偏差 ${formatPercent(comparison.relativeDifference)}。`;
  } else {
    verdict.className = "verdict mismatch";
    verdict.textContent = `实测倍率 ${formatRatio(measured)} 与宣传倍率 ${formatRatio(expected)} 不一致，偏差 ${formatPercent(comparison.relativeDifference)}。`;
  }
}

function renderDetails(report) {
  const measured = report.measured;
  detailGrid.innerHTML = [
    detail("结果类型", report.resultKind || "-"),
    detail("计费来源", measured?.billingSource?.type || "-"),
    detail("有效样本", measured ? `${measured.statistics?.validSampleCount ?? 0}/${measured.statistics?.sampleCount ?? 0}` : "-"),
    detail("模型匹配", report.modelMatch?.matchedModel || report.modelMatch?.matchType || "-")
  ].join("");
}

function renderWarnings(reports) {
  const entries = reports.flatMap((report) => report.warnings || []);
  warnings.classList.toggle("hidden", entries.length === 0);
  warnings.innerHTML = entries.length ? `<strong>注意</strong><ul>${entries.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>` : "";
}

function renderScanTable(reports) {
  if (reports.length <= 1) {
    scanTableWrap.classList.add("hidden");
    return;
  }
  scanTableWrap.classList.remove("hidden");
  scanTableWrap.innerHTML = `<table><thead><tr><th>模型</th><th>宣传倍率</th><th>输入</th><th>输出</th><th>结果</th><th>置信度</th></tr></thead><tbody>${reports.map((report) => `<tr><td>${escapeHtml(report.model || "-")}</td><td>${formatRatio(report.multiplier?.value)}</td><td>${formatRatio(report.theoretical?.input)}</td><td>${formatRatio(report.theoretical?.output)}</td><td>${escapeHtml(report.resultKind || "-")}</td><td>${escapeHtml(report.confidence || "-")}</td></tr>`).join("")}</tbody></table>`;
}

function renderSamples(report) {
  const samples = report.measured?.samples;
  if (!Array.isArray(samples) || samples.length === 0) {
    samplesWrap.classList.add("hidden");
    return;
  }
  samplesWrap.classList.remove("hidden");
  samplesWrap.innerHTML = `<table><thead><tr><th>Profile</th><th>状态</th><th>输入</th><th>输出</th><th>扣费 USD</th><th>官方成本 USD</th><th>倍率</th></tr></thead><tbody>${samples.map((sample) => `<tr><td>${escapeHtml(sample.profile?.name || "-")}</td><td>${escapeHtml(sample.requestStatus || "-")}</td><td>${sample.usage?.inputTotal ?? "-"}</td><td>${sample.usage?.output ?? "-"}</td><td>${formatMoney(sample.correctedChargeUsd)}</td><td>${formatMoney(sample.officialCost)}</td><td>${formatRatio(sample.ratio)}</td></tr>`).join("")}</tbody></table>`;
}

function metric(label, value, tone) { return `<div class="metric"><div class="metric-label">${label}</div><div class="metric-value ${tone || ""}">${value}</div></div>`; }
function detail(label, value) { return `<div class="detail"><span>${label}</span><strong>${escapeHtml(String(value))}</strong></div>`; }
function formatRatio(value) { return typeof value === "number" && Number.isFinite(value) ? `${value.toFixed(4)}x` : "-"; }
function formatPercent(value) { return typeof value === "number" && Number.isFinite(value) ? `${(Math.abs(value) * 100).toFixed(2)}%` : "-"; }
function formatMoney(value) { return typeof value === "number" && Number.isFinite(value) ? value.toFixed(8) : "-"; }
function escapeHtml(value) { return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;"); }
function download(filename, content, type) { const link = document.createElement("a"); link.href = URL.createObjectURL(new Blob([content], { type })); link.download = filename; link.click(); URL.revokeObjectURL(link.href); }
