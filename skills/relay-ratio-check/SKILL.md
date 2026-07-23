---
name: relay-ratio-check
description: Check an authorized OpenAI-compatible relay's model availability and token pricing ratio. Use when the user asks to detect, compare, audit, or verify a relay station's token multiplier, pricing, balance deduction, or relay cost.
---

# Relay Ratio Check

Use the bundled local CLI for authorized OpenAI-compatible relay endpoints.

## Safety

- Never ask the user to paste an API key into chat or a report.
- Read credentials from `RELAY_API_KEY` or another environment variable.
- `scan` is read-only apart from the provider's model-list request and, in `--sub2api` mode, the read-only billing self-inspection request.
- `probe` sends five nonce-bearing input/output/mixed profiles by default and must include `--confirm-charge` only after the user has explicitly authorized the account and accepted possible charges.
- If no balance endpoint or balance delta is available, report the measured ratio as unavailable. Do not estimate it from token counts alone.
- Never assume an unlabelled balance is USD. Require a response `unit`/`currency` or an explicit `--balance-unit`; require `--balance-scale` for quota/credits/tokens.
- Prefer `--charge-url` usage/cost records over balance deltas. Use `--settle-delay-ms`, `--settle-timeout-ms`, and `--poll-interval-ms` for delayed billing.
- Treat `failed` requests with a balance change as anomalies and report them. Do not silently count them as successful ratios.

## Commands

The plugin must be built before first use:

```text
npm install
npm run build
```

Run the wrapper from the plugin root. The simple path needs only a model and the advertised multiplier:

```text
node scripts/relay-ratio-check.mjs scan --base-url https://relay.example.com --model claude-sonnet-4-5 --multiplier 0.08
node scripts/relay-ratio-check.mjs scan --base-url https://relay.example.com --sub2api
node scripts/relay-ratio-check.mjs probe --base-url https://relay.example.com --model claude-sonnet-4-5 --sub2api --multiplier 0.08 --confirm-charge
node scripts/relay-ratio-check.mjs probe --base-url https://relay.example.com --model gpt-5.6-luna --sub2api --multiplier 0.089 --model_reasoning_effort "xhigh" --confirm-charge
node scripts/relay-ratio-check.mjs probe --base-url https://relay.example.com --model gpt-4o --balance-url https://relay.example.com/api/balance --balance-unit USD --balance-direction decrease --multiplier 0.08 --confirm-charge
node scripts/relay-ratio-check.mjs report --input report.json --format markdown
```

Use `RELAY_API_KEY` or `--api-key-env NAME`; do not use a command-line API-key argument.

## Workflow

1. Ask for the authorized endpoint URL and model if they are not already available.
2. For a Sub2API endpoint, run `scan --sub2api` first. For the actual advertised-ratio audit, run `probe --sub2api --multiplier ADVERTISED_RATE`; the first value is the expected rate and `/v1/usage` supplies the observed charge.
3. Offer `probe` only when the user confirms that the account may be charged. `--sub2api` automatically checks `/v1/usage`; other relays need an explicit balance or charge endpoint.
4. Summarize self-reported multiplier, theoretical input/output/cache ratios, measured median/mean/MAD, multiplier difference, valid sample rate, billing source, warnings, and the report path.
5. For CC Switch, use the generated JSON/Markdown report alongside its custom usage-query configuration. Do not claim native CC Switch plugin support because CC Switch has no documented general third-party plugin API.
