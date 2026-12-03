# Cerebras Inference

Evaluation/access date: 2026-12-03. Documentation-only review; no API endpoint was called.

## Official free-access terms, models, limits, and requirements

### Takeaway

Cerebras currently offers a time-limited, one-time Free Trial credit—not a recurring or permanently free inference tier. Trial access covers Shared Inference models, but requires a verified payment method and does not make their per-token prices zero.

### Cited Findings

- The Shared Inference catalog currently lists `gpt-oss-120b` and `qwen-3.8-27b`; it says these models are available on Free Trial and Pay as You Go, subject to limits and pricing. Additional model families may require Dedicated Inference. [Model Catalog](https://inference-docs.cerebras.ai/models/overview)
- New accounts receive $5 in credits after adding a verified payment method. Credits expire 30 days after grant and apply to public models. Cerebras says there is no permanently free tier or automatically renewing no-cost allowance; access pauses when trial credits expire or run out unless the customer buys credits. [Account & Billing](https://inference-docs.cerebras.ai/console/account-billing.md); [Rate Limits](https://inference-docs.cerebras.ai/support/rate-limits.md)
- The pricing-page terms describe the $5 as a one-time promotional credit, say users are not automatically enrolled in paid usage, and limit the tier to development, evaluation, and experimentation—not production. Credits may be withheld or revoked for fraud, abuse, or duplicate accounts. [Cerebras Inference Pricing](https://www.cerebras.ai/pricing)
- Programmable inference setup involves signing up/logging in and creating an API key; API requests use bearer-key authentication. The Playground is documented as usable without an API key or installation. [Quickstart](https://inference-docs.cerebras.ai/quickstart.md); [API Keys](https://inference-docs.cerebras.ai/console/api-keys.md)
- Published model prices are positive: GPT OSS is $0.35/M input and $0.75/M output tokens; Qwen 3.8 27B is $0.99/M input and $1.49/M output tokens. [GPT OSS model page](https://inference-docs.cerebras.ai/models/openai-oss.md); [Qwen 3.8 27B model page](https://inference-docs.cerebras.ai/models/qwen-3.8-27b.md)
- Published Free Trial limits are model-specific. GPT OSS: 5 RPM, 30K uncached TPM, 90K total TPM, 1M TPH, and 1M TPD. Qwen 3.8 27B: 300 RPM, 150K uncached TPM, 750K total TPM, and no hourly/daily token cap; Free Trial image use is limited to 2 images/request and 10 MiB/request. The docs say quotas can vary by organization/project and direct customers to the Console for their exact limits. [Rate Limits](https://inference-docs.cerebras.ai/support/rate-limits.md); [Usage & Monitoring](https://inference-docs.cerebras.ai/console/usage-monitoring.md)

### Inferences

- “Free” here means temporary promotional balance against priced inference, not zero-cost inference or a renewable free plan. It should not be presented as permanently free or as requiring no payment method. [Pricing](https://www.cerebras.ai/pricing); [Rate Limits](https://inference-docs.cerebras.ai/support/rate-limits.md)

### Gaps

- The reviewed docs do not state whether the verified payment method must be a credit card specifically; they use “verified payment method.” [Account & Billing](https://inference-docs.cerebras.ai/console/account-billing.md)

## Official machine-readable catalog and fields

### Takeaway

Cerebras documents a public, unauthenticated model-list API suitable for model discovery and price/catalog provenance. It does not expose a Free Trial or promotional-credit eligibility field, so trial status and terms still need to be curated from separate official documentation.

### Cited Findings

- The official **Public models** API reference documents `GET https://api.cerebras.ai/public/v1/models`, says it requires no API key, and describes it as returning publicly available Cerebras models. It also documents retrieval by model ID. [Public models API reference](https://inference-docs.cerebras.ai/api-reference/models/public-models.md)
- The default response schema documents model IDs, names, descriptions, owner, creation time, Hugging Face ID, prompt/completion pricing, capabilities, supported parameters, architecture, context/output limits, RPM/TPM limits, deprecation and preview flags, and quantization. The OpenRouter-compatible format adds input/output modalities, context/output lengths, feature lists, and pricing dimensions such as request, image, and cache read/write. [Public models API reference](https://inference-docs.cerebras.ai/api-reference/models/public-models.md)
- The API reference documents a list response (`data` array) and describes the endpoint as supporting programmatic model discovery. Separately, the Shared Inference catalog says its listed models are eligible for Free Trial. [Public models API reference](https://inference-docs.cerebras.ai/api-reference/models/public-models.md); [Model Catalog](https://inference-docs.cerebras.ai/models/overview)
- The documented API fields include actual per-token pricing and generic limits, but do not include a free-tier flag, Free Trial eligibility, credit amount/expiry, or payment-method requirement. The Free Trial terms and limits are described on separate docs/pricing pages. [Public models API reference](https://inference-docs.cerebras.ai/api-reference/models/public-models.md); [Rate Limits](https://inference-docs.cerebras.ai/support/rate-limits.md); [Account & Billing](https://inference-docs.cerebras.ai/console/account-billing.md)

### Inferences

- The public API is a strong candidate for catalog discovery, stable external IDs, current price/capability fields, and absence detection, provided a collector rejects empty, malformed, or suspiciously truncated responses rather than treating them as removals.
- Model inclusion in the Free Trial would have to be derived by joining the catalog with Cerebras’s documented rule that Shared Inference catalog models are trial-eligible. The one-time credit terms, production restriction, and tier-specific limits remain documentation-derived rather than API-discovered.
- Cerebras’s limits include uncached and total TPM plus TPH/TPD, while the collector contract’s common limit fields are narrower. A faithful record would need to preserve these distinctions in provenance/reason text or extend the representation; do not collapse them into a misleading single quota.

### Gaps

- The endpoint reference says “publicly available” models, while the Free Trial statement is scoped to the Shared Inference catalog. The docs reviewed do not explicitly guarantee these two sets always match.
- The endpoint documentation specifies its URL and response but does not state an uptime or schema-compatibility guarantee. No live response was checked, by design.

## Collector suitability under `COLLECTORS.md`

### Takeaway

**Verdict: Conditional.** The source is suitable for a Cerebras model-catalog collector, but not for a conventional no-cost/free-tier collector unless the owner explicitly chooses to represent Cerebras’s temporary, payment-method-required promotional trial as a distinct kind of access.

### Cited Findings

- The public API provides a documented, unauthenticated catalog and current model IDs/prices/metadata; the official docs separately establish Free Trial model eligibility, limits, payment requirement, and expiration. [Public models API reference](https://inference-docs.cerebras.ai/api-reference/models/public-models.md); [Model Catalog](https://inference-docs.cerebras.ai/models/overview); [Rate Limits](https://inference-docs.cerebras.ai/support/rate-limits.md); [Account & Billing](https://inference-docs.cerebras.ai/console/account-billing.md)
- Both current model pages publish positive token prices, and the Free Trial credits are one-time and expire after 30 days. [GPT OSS](https://inference-docs.cerebras.ai/models/openai-oss.md); [Qwen 3.8 27B](https://inference-docs.cerebras.ai/models/qwen-3.8-27b.md); [Account & Billing](https://inference-docs.cerebras.ai/console/account-billing.md)

### Inferences

- For `COLLECTORS.md`’s free-availability claim, do not classify these models as zero-cost inference. A collector could be approved only with explicit owner agreement that the product will surface “$5 temporary trial credit; verified payment method; 30-day expiry; priced usage” rather than imply an always-free/no-card tier.
- If that scope is accepted, use the public API for model inventory and change detection, and retain separate official documentation provenance for trial terms and limits. Keep disappearance handling subject to the contract’s failure-safety and mass-removal protections.

### Gaps

- Whether FreeAI.today’s current route/access model can accurately present a temporary promotional-credit trial without changing user-facing semantics is an owner/product decision, not settled by Cerebras’s docs.
