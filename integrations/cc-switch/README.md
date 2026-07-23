# CC Switch integration

CC Switch already supports custom usage-query scripts and editable model prices. This project does not pretend that CC Switch has a general third-party plugin API.

Use this adapter workflow:

1. For a Sub2API provider, run `relay-ratio-check scan --sub2api` with the same base URL and API key used by the CC Switch provider. For another single-rate relay, use `--multiplier 0.08` instead.
2. Open the JSON or Markdown report next to the provider's CC Switch usage-query configuration.
3. For New API or One-API deployments, configure the provider's existing balance query in CC Switch and keep the ratio report as the pricing audit record. Sub2API exposes `/v1/usage` for balance/usage and `/v1/sub2api/billing` for its current effective token multiplier.
4. Run `probe` separately when a real balance-delta measurement is authorized. Keep the probe disabled for normal provider switching.

The report intentionally separates theoretical and measured ratios so CC Switch's displayed quota is not confused with a verified billing multiplier.
