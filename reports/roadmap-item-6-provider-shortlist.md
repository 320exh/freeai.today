# Roadmap item 6: official-source provider shortlist

**Research date:** 2026-12-03
**Scope:** Official provider-owned documentation only. No credentials were used and no
credentialed or live model-catalog API requests were made.

## Recommendation

**SambaNova is the strongest match** for a direct-provider free-tier collector, subject to
owner approval of its preview/evaluation-only models and the account-scoped API key needed
for catalog discovery. Its official documentation explicitly identifies a no-payment-method
Free Tier, names two models, and publishes per-model quotas. Free eligibility can be gated
conservatively by that documentation and intersected with the official model catalog.

This is conditional rather than fully verified: the model endpoint was not called, the docs
do not say whether the free-tier table is exhaustive, and the published catalog is
authenticated. If those conditions are not acceptable, defer item 6 rather than infer free
access for another provider.

## Comparison

| Provider | Official evidence | Access semantics | Collector fit |
| --- | --- | --- | --- |
| **SambaNova** | [Free Tier rate limits](https://docs.sambanova.ai/docs/en/models/rate-limits.md), [SambaCloud models](https://docs.sambanova.ai/docs/en/models/sambacloud-models.md), and an authenticated [`GET /v1/models` OpenAPI definition](https://raw.githubusercontent.com/sambanova/sambanova-inference-api-spec/refs/heads/main/openapi.documented.json). | The documented Free Tier has no linked payment method. It names `gpt-oss-120b` and `gemma-4-31B-it`, each at 20 RPM, 20 RPD, and 200,000 TPD. These are Preview/evaluation models, not for production, and may be removed on short notice. | **Conditional yes; recommended.** Use the docs as the positive free-status/quota source and the API response for current catalog metadata. Needs a server-side API key. Do not treat other catalog models as free. Confirm table completeness, price semantics, and acceptable public provenance before treating omissions as transitions. |
| **Together AI** | [Serverless model catalog](https://docs.together.ai/docs/serverless/models.md), [credits](https://docs.together.ai/docs/billing-credits.md), [authentication](https://docs.together.ai/docs/api-keys-authentication.md). | The catalog lists `Prism-ML/Ternary-Bonsai-27B` with Free input and output prices. This is zero-priced inference after account onboarding, not a free trial: the first credit purchase must be at least $15, a positive balance is required, and a valid payment card must be on file. | **Conditional.** Could collect only the explicitly zero-priced catalog row, with payment prerequisites shown separately. The source is a human-readable page without a documented machine-readable pricing feed or fixed per-model quotas, so parsing and removal detection need strict safeguards. |
| **Cerebras** | [Public models API](https://inference-docs.cerebras.ai/api-reference/models/public-models.md), [model catalog](https://inference-docs.cerebras.ai/models/overview), [account and billing](https://inference-docs.cerebras.ai/console/account-billing.md), and [pricing](https://www.cerebras.ai/pricing). | A one-time $5 promotional credit requires a verified payment method and expires after 30 days. The models have positive token prices; this is temporary trial credit, not zero-cost inference or a renewing free tier. | **No for a conventional free-tier collector.** The public no-key API is useful for discovery, but using it would require a distinct product category for temporary paid-usage credit and explicit approval of that meaning. |
| **Mistral** | [Usage and rate limits](https://docs.mistral.ai/admin/billing-usage/usage-limits/), [models API](https://docs.mistral.ai/api/endpoint/models/), and [pricing](https://docs.mistral.ai/inference/pricing/). | Current Free mode is for Vibe/Studio and includes no API usage; API model requests fail until paid API access or prepaid credits are enabled. Moderation 2 is listed at a zero price, but its Free-mode API eligibility is undocumented. | **No for a general free-tier collector.** The authenticated model catalog has no free-status or price field, and the only zero-price exception has unresolved entitlement. |

## Decision points before implementation

1. Choose **SambaNova** if the product accepts a direct, limited Free Tier whose documented
   models are preview/evaluation-only, and accepts the server-side API key needed to discover
   the current catalog.
2. Choose **Together AI** only if “free” may mean zero model price despite a paid onboarding
   requirement; do not label this free-to-start or a free trial.
3. Choose **Cerebras** only if a temporary promotional-credit trial is a new, separately
   represented access category. It should not be labeled zero-cost inference.
4. **Mistral is not recommended** unless Mistral clarifies Free-mode API eligibility for
   Moderation 2 or documents a general free API tier.
5. If none of these semantics fit, keep item 6 paused.

No provider was implemented or registered. If SambaNova is selected, its API key must be
provided separately through server environment configuration; no credential belongs in this
repository.

## Detailed notes

- `research_notes/Official Free Tier Collector Sources/sambanova.md`
- `research_notes/Official Free Tier Collector Sources/together.md`
- `research_notes/Official Free Tier Collector Sources/cerebras.md`
- `research_notes/Official Free Tier Collector Sources/mistral.md`
