# SambaNova Cloud Free-Tier Collector Research

Access date: **2026-12-03**. SambaNova-owned official pages and its SambaNova-owned OpenAPI specification only.

## What official sources say about free access, signup, and restrictions

### Takeaway

SambaNova documents a direct Cloud **Free Tier** for accounts with no payment method, with explicit quotas for two models. A SambaCloud account and API key are required; the documented free quota is limited, and the models are Preview/evaluation-only with short-notice removal risk.

### Cited Findings

- The official rate-limits page says the **Free Tier** applies when “there is no payment method linked” and the **Developer Tier** applies when a payment method is linked. It lists `gpt-oss-120b` and `gemma-4-31B-it` in the Free Tier table, each at **20 RPM, 20 RPD, and 200,000 TPD**. TPD is tokens per day, not tokens per minute. [SambaNova model rate limits](https://docs.sambanova.ai/docs/en/models/rate-limits.md)
- The same page says Developer Tier has a **20 million tokens/day** cap across models, and that higher rate-limit access requires contacting sales. [SambaNova model rate limits](https://docs.sambanova.ai/docs/en/models/rate-limits.md)
- Quickstart prerequisites include a SambaCloud account; it directs developers to generate an API key and says each user may generate and use up to 25 keys. [Quickstart](https://docs.sambanova.ai/docs/en/get-started/quickstart.md); [API keys and URLs](https://docs.sambanova.ai/docs/en/get-started/api-keys-urls.md)
- SambaNova’s current model table lists four models for developer accounts: `gpt-oss-120b`, `MiniMax-M3.1-Flash`, `gemma-4-31B-it`, and `GLM-5.3`, with context length and supported modalities. It says all SambaCloud models are Preview, intended for evaluation and developer experimentation, “should not be used in production,” have limited capacity, and may be removed at short notice. [SambaCloud models](https://docs.sambanova.ai/docs/en/models/sambacloud-models.md)
- The SambaCloud plans page’s embedded plans copy says all developers get **$5 in free credits** and that initial credits expire after **3,650 days**. This is account credit, not by itself evidence that every model has zero inference price or a recurring free allowance. The page is client-rendered, and I did not sign up or verify that a new account receives the credit. [SambaCloud pricing/plans](https://cloud.sambanova.ai/plans/pricing)

### Inferences

- `requires_signup = 1`, `requires_api_key = 1`, and `requires_payment_method = 0` are evidence-backed values for a Free Tier route. Free access should be described as quota-limited, not unlimited. [Quickstart](https://docs.sambanova.ai/docs/en/get-started/quickstart.md); [Rate limits](https://docs.sambanova.ai/docs/en/models/rate-limits.md)
- The free-evidence set should currently be restricted to the two models explicitly named in the Free Tier table. The other two models in the general model catalog are **unknown for free access**, not free by implication. [Rate limits](https://docs.sambanova.ai/docs/en/models/rate-limits.md); [SambaCloud models](https://docs.sambanova.ai/docs/en/models/sambacloud-models.md)

### Gaps

- The Free Tier table does not list `MiniMax-M3.1-Flash` or `GLM-5.3`; the reviewed docs do not say whether their omission means paid-only, not yet documented, or a documentation lag.
- Public docs establish the Free Tier and its limits, but the pages reviewed do not explicitly state whether Free Tier inference consumes the displayed signup credits. Do not treat the $5 credit as a zero-price model signal.

## Official catalog and stable evidence sources

### Takeaway

There is an official machine-readable SambaCloud API catalog: authenticated `GET https://api.sambanova.ai/v1/models`, documented in SambaNova’s OpenAPI specification. A separate stable Markdown rate-limits page explicitly identifies Free Tier models and quotas. Together these support a conservative hybrid collector, but not free classification from the catalog alone.

### Cited Findings

- SambaNova’s official docs index links its OpenAPI specification in the SambaNova-owned `sambanova/sambanova-inference-api-spec` repository. [Documentation index](https://docs.sambanova.ai/docs/llms.txt); [OpenAPI specification](https://raw.githubusercontent.com/sambanova/sambanova-inference-api-spec/refs/heads/main/openapi.documented.json)
- The spec defines `GET /models` as “Get environment's available model list metadata,” returning a `data` list. Its model schema includes `id`, `owned_by`, `context_length`, `max_completion_tokens`, opaque `sn_metadata`, and optional `pricing.prompt`, `pricing.completion`, and `pricing.duration_per_hour`. The pricing descriptions specify USD per prompt/completion token and per input hour. [OpenAPI specification](https://raw.githubusercontent.com/sambanova/sambanova-inference-api-spec/refs/heads/main/openapi.documented.json)
- The same spec defines `GET /models/{model_id}` for individual model metadata and applies bearer API-key authentication globally. SambaNova’s API-key page identifies the Cloud base URL as `https://api.sambanova.ai/v1`. [OpenAPI specification](https://raw.githubusercontent.com/sambanova/sambanova-inference-api-spec/refs/heads/main/openapi.documented.json); [API keys and URLs](https://docs.sambanova.ai/docs/en/get-started/api-keys-urls.md)
- The public model documentation table adds model ID, context length, developer/owner, and supported modalities; the rate-limits page adds explicit Free Tier membership and RPM/RPD/TPD. [SambaCloud models](https://docs.sambanova.ai/docs/en/models/sambacloud-models.md); [Rate limits](https://docs.sambanova.ai/docs/en/models/rate-limits.md)
- The reviewed `GET /models` schema has no explicit `free_tier` boolean or quota fields; free classification therefore requires the separate rate-limits source or another verified rule. [OpenAPI specification](https://raw.githubusercontent.com/sambanova/sambanova-inference-api-spec/refs/heads/main/openapi.documented.json)

### Inferences

- The safest positive-evidence rule is the intersection of models in a successful `GET /models` response and models explicitly listed in the official Free Tier table. Use the API catalog for current availability, IDs, context/output limits, and published prices; use the rate-limit page for Free Tier membership and quotas.
- Do not infer that absent pricing fields or unlisted models are free. If the live catalog’s pricing values do not match a zero-cost interpretation, leave the free claim unknown until SambaNova’s official terms resolve the ambiguity.
- The rate-limits table’s `TPD` dimension does not map to `rate_limit_tpm`; preserve it as a free quota in tokens/day if the collector’s normalized fields permit it, or leave it unmodeled rather than mislabeling it. The documented RPM and RPD can be captured separately.

### Gaps

- The API is credentialed. No API request was made, and no live catalog payload or actual pricing values were inspected, per the research constraint. A collector would need a SambaNova API key in server environment configuration.
- The documented public evidence pages are shared model tables rather than separate public detail pages per model. The per-model API metadata URL is available in the spec but requires a key, so it may not work as a visitor-facing evidence link under the repository’s model-specific-source expectation.

## Reliability, collector-contract fit, and verdict

### Takeaway

**Verdict: CONDITIONAL YES.** SambaNova has authoritative sources capable of supporting a conservative, idempotent direct-API collector for explicitly listed Free Tier models. Confirm the live pricing semantics, account-scoped catalog behavior, and usable public provenance links before implementation.

### Cited Findings

- The API catalog is a list of the environment’s available model metadata, while the official Free Tier documentation supplies the positive free-access evidence and numeric limits. [OpenAPI specification](https://raw.githubusercontent.com/sambanova/sambanova-inference-api-spec/refs/heads/main/openapi.documented.json); [Rate limits](https://docs.sambanova.ai/docs/en/models/rate-limits.md)
- The official deprecation page records models moved off SambaCloud in 2026, while the OpenAPI specification’s Chat Completions request enum still includes some of those model IDs (including `DeepSeek-V3.1`, `DeepSeek-V3.2`, `Meta-Llama-3.3-70B-Instruct`, and `MiniMax-M3`). [Model deprecations](https://docs.sambanova.ai/docs/en/models/deprecations.md); [OpenAPI specification](https://raw.githubusercontent.com/sambanova/sambanova-inference-api-spec/refs/heads/main/openapi.documented.json)
- The repository contract requires explicit free classification, provenance, idempotency, removal detection, failure safety, and dry-run support; it says missing/partial source responses must not mutate existing data. (`COLLECTORS.md`, §§4–10.)

### Inferences

- For idempotency and removals, use the authenticated `/models` response as the live catalog and the Free Tier table as positive free evidence. API-catalog absence can support model removal after a complete response; do not infer a paid transition solely from absence in the Free Tier table until SambaNova confirms that table is exhaustive. Preserve existing data if either fetch or parsing is incomplete. Because only two free rows are currently documented, add a strict completeness/parser guard rather than relying only on the contract’s large-catalog mass-removal threshold.
- Do not use the OpenAPI request enum as the model catalog: the official deprecation record and the enum already disagree. Use the live `/models` endpoint for discovery, and keep the official Free Tier table as the positive free-status gate.
- The current table supports only two confirmed Free Tier routes; future models absent from that table must remain unknown until official free-tier evidence appears. Model modalities and Free Tier eligibility would remain sourced from official docs, not inferred from the API metadata.

### Gaps

- The rate-limits page does not explicitly define its table as exhaustive or state what an omitted model means. Confirm this interpretation before treating a later omission as a paid/removed transition.
- The API response may be environment/account-specific, as its spec describes the environment’s available models. Its behavior for a no-payment-method account, and whether its optional price fields are zero for the documented Free Tier models, remain unverified.
- The API and shared docs pages do not fully satisfy a strict visitor-clickable, model-specific public evidence URL requirement. Resolve whether the collector may use shared official documentation links, or whether authenticated `/models/{model_id}` links are acceptable.

### Official URLs reviewed (all accessed 2026-12-03)

- https://docs.sambanova.ai/docs/en/models/rate-limits.md
- https://docs.sambanova.ai/docs/en/models/sambacloud-models.md
- https://docs.sambanova.ai/docs/en/models/deprecations.md
- https://docs.sambanova.ai/docs/en/get-started/quickstart.md
- https://docs.sambanova.ai/docs/en/get-started/api-keys-urls.md
- https://docs.sambanova.ai/docs/llms.txt
- https://raw.githubusercontent.com/sambanova/sambanova-inference-api-spec/refs/heads/main/openapi.documented.json
- https://cloud.sambanova.ai/plans/pricing
