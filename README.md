# Relay Ratio Checker

用于检查 OpenAI 兼容中转站 Token 倍率的本地 CLI、浏览器 UI 和 Codex Skill。

它的目标是验证中转站宣传的倍率是否真实，而不是只读取模型名称或猜测价格。理论倍率来自宣传值、Sub2API 配置或价格表；实测倍率来自真实请求前后的余额、用量或扣费记录。

你是否也好奇，自己购买的中转站倍率到底是不是真的？为什么看起来倍率很低，账户余额却消耗得特别快？你以为自己捡到了便宜，实际上是获得了真实优惠，还是被虚假的低倍率宣传误导了？

这个工具会用实际请求和账户扣费数据给出答案：先计算理论倍率，再通过授权账号的余额、用量或扣费记录验证实际倍率，让每一次消耗都有依据，让“便宜”不再只停留在宣传页面上。

## 重要说明

- `scan` 只读扫描，不发送模型请求，也不会产生扣费。
- `probe` 才是真实倍率验证，会发送少量真实请求，必须显式添加 `--confirm-charge`。
- 真实探测只用于自己拥有或明确获授权的账号。
- 报告中的 `configured` 只是理论配置，`unavailable` 表示没有足够的计费证据，都不能作为“宣传倍率正确”的结论。
- 只有报告出现 `observed-effective`、`estimated-component` 或 UI 中的“实测中位”时，才有实际扣费证据。
- API Key 只从环境变量、命令行交互输入或本地 UI 输入读取，不会上传到本项目。

## 安装和测试

需要 Node.js 20 或更新版本。

```powershell
npm install
npm run build
npm test
```

## CLI 用法

PowerShell 中先设置当前窗口使用的 API Key：

```powershell
$env:RELAY_API_KEY = "你的中转站 API Key"
```

只读扫描，检查模型和理论倍率：

```powershell
node scripts/relay-ratio-check.mjs scan `
  --base-url "https://relay.example.com/v1" `
  --model "gpt-5.6-luna" `
  --multiplier 0.089 `
  --format markdown
```

Sub2API 模式会自动读取 `/v1/sub2api/billing` 中的 `effective_rate_multiplier`：

```powershell
node scripts/relay-ratio-check.mjs scan `
  --base-url "https://relay.example.com/v1" `
  --model "gpt-5.6-luna" `
  --sub2api `
  --format markdown
```

真实探测，用于验证宣传的 `0.089` 倍是否真的从余额中扣出：

```powershell
node scripts/relay-ratio-check.mjs probe `
  --base-url "https://relay.example.com/v1" `
  --model "gpt-5.6-luna" `
  --sub2api `
  --multiplier 0.089 `
  --model_reasoning_effort "xhigh" `
  --repeats 2 `
  --settle-timeout-ms 10000 `
  --max-total-charge 0.10 `
  --confirm-charge `
  --format markdown `
  --output ".\relay-ratio-report.md"
```

PowerShell 多行命令中，反引号必须是每行最后一个字符。参数写法是 `--model "模型 ID"`，不能写成 `--model = "模型 ID"`；`--model_reasoning_effort "xhigh"` 也不能在参数名和参数值之间加等号。

对于推理模型，服务商可能在请求完成前已经扣费，因此请求超时不一定代表没有扣费。建议把 UI 或 CLI 的请求超时设为 60000 毫秒，并等待余额结算后再判断。

## 如何判断结果

假设中转站宣传倍率为 `0.089`：

1. `Advertised` 或 `宣传倍率` 是输入的对照值，不是实测结果。
2. `Measured median` 或 `实测中位` 是多次扣费样本计算出的实际倍率。
3. 两者接近且置信度为 `medium` 或 `high`，通常可判断为匹配。
4. 两者差距明显，或有效样本为 `0`，不能判断为匹配。
5. `balance changed` 但请求显示 timeout 时，仍要查看报告中的扣费样本；余额发生变化说明请求可能已经产生扣费。

## 本地 UI

启动本地浏览器界面：

```powershell
npm install
npm run build
npm run ui
```

打开命令输出的地址，默认是 `http://127.0.0.1:4173`。如果端口被占用，换一个端口：

```powershell
$env:PORT = 4176
npm run ui
```

### UI 详细使用流程

1. 在“中转站地址”填写兼容 OpenAI API 的地址，例如 `https://relay.example.com/v1`。如果服务商只提供域名，先点击“刷新模型”测试，必要时再补上 `/v1`。
2. 在 API Key 输入框粘贴密钥。密钥只发送给本机 UI 服务和你填写的中转站，不会写入报告。完成后建议关闭页面，并撤销不再使用的密钥。
3. 点击“刷新模型”，从 `/v1/models` 返回的列表中选择模型。服务商隐藏模型时，也可以直接手动输入模型 ID，例如 `gpt-5.6-luna`。
4. 填写中转站宣传的倍率，例如宣传“0.089 倍”就填写 `0.089`。这是最后比较真伪的基准值。
5. 首先选择“只读扫描”，检查地址、模型和理论价格。只读扫描不会发送模型请求，也不会产生扣费。
6. 要验证真实倍率，选择“真实探测”。使用 Sub2API 的中转站打开“Sub2API 模式”，系统会自动读取余额/用量接口。
7. 设置推理强度、请求超时、结算等待时间和重复次数。`xhigh` 或延迟较高的中转站建议把请求超时设为 `60000` 毫秒。
8. 确认账号是自己拥有或明确获授权的账号，勾选允许真实扣费探测，然后点击“开始真实探测”。探测会发送少量真实请求，可能产生扣费。
9. 结果中只有“实测中位”或“实测倍率”是扣费证据。`configured` 只是理论配置，`unavailable` 表示没有得到足够的余额/用量证据。
10. 重点比较“实测中位”和“宣传倍率”：两者接近且置信度较高，通常表示匹配；差距明显则表示不匹配。重复次数建议至少为 2，结算延迟明显时可提高到 3-5。
11. 完成后使用“下载 JSON”或“下载 Markdown”保存报告。报告中的 API Key 会自动脱敏，但仍建议不要把包含真实中转站地址和扣费数据的报告直接公开。

## Codex Skill

Skill 位于 `skills/relay-ratio-check/SKILL.md`。在 Codex 中可以直接提出“检查这个中转站的宣传倍率”，Skill 会调用本地 CLI，并保持真实探测默认关闭。

## CC Switch

参考 `integrations/cc-switch/README.md`。CC Switch 的自定义用量查询可以展示余额；本项目 CLI/UI 负责独立完成倍率审计。CC Switch 不需要启用某个“倍率检测插件”才能使用本项目，独立 UI 和 CLI 可以直接运行。

## 价格和 Sub2API

普通场景只需要填写 `--multiplier`，不需要手动维护完整价格表。Sub2API 模式会读取服务商当前的 `effective_rate_multiplier`，这个值包含用户覆盖倍率和当前可能生效的高峰倍率。

项目内置 GPT-5.6 Sol、Terra、Luna 的官方标准短上下文价格，并支持 `prices.example.json` 和 `prices.advanced.example.json` 作为高级覆盖配置。价格表用于计算官方成本基准，真实审计仍以授权账号的余额/用量差额为依据。

## License

本项目暂未附加额外许可证。公开代码前请根据你的发布需要补充许可证文件。
