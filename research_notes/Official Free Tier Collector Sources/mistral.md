# Mistral AI La Plateforme (accessed 2026-12-03)

## Free/Experiment plan, signup, limits, and restrictions

### Takeaway

Current official material describes a **Free mode** for Vibe, not a generally usable free La Plateforme inference tier. I found no current official definition of an “Experiment” API plan; the docs say Free mode has no API usage, while identifying a separate zero-priced Moderation 2 model whose availability to Free-mode API accounts is not clarified.

### Cited Findings

- The current plan names are Free mode, Pro, Education, Team, and Enterprise; Free mode is the default for new accounts. Its included allowance is for Vibe, not API usage. — [Subscriptions](https://docs.mistral.ai/admin/billing-usage/subscriptions/); [Billing and usage](https://docs.mistral.ai/admin/billing-usage/)
- The official pricing page describes Free as limited Vibe access (including limited messages/searches and coding sessions) and says Free users also get access to Studio. The billing docs distinguish the Studio playground/Vibe allowance from API usage. — [Mistral pricing](https://mistral.ai/pricing/); [Billing and usage](https://docs.mistral.ai/admin/billing-usage/)
- The usage-and-rate-limits docs say Free-mode API keys can be created, but model requests fail with HTTP 402, code 2314, until pay-as-you-go is enabled with prepaid credits or the organization moves to Pro, Education, or Team. — [Usage and rate limits](https://docs.mistral.ai/admin/billing-usage/usage-limits/)
- The API key quickstart requires a Mistral account on a plan with API access and links to billing setup. The account setup docs say signing up creates an Organization; billing docs say pay-as-you-go needs prepaid credits and a payment method to buy them. — [Create your first API key](https://docs.mistral.ai/getting-started/quickstarts/studio/activate-and-generate-api-key/); [Create your Organization](https://docs.mistral.ai/admin/set-up-organization/create-organization/); [Billing](https://docs.mistral.ai/admin/billing-usage/billing/)
- The public API rate-limit documentation gives no global fixed numbers: the organization’s Admin Panel shows completion limits per model as tokens/minute and requests/second. — [Usage and rate limits](https://docs.mistral.ai/admin/billing-usage/usage-limits/)
- The model-specific pricing page lists **Mistral Moderation 2** input as “Free.” Separately, the Free-mode docs say there is no API usage and model requests fail with 402; they do not explain whether this zero-priced model is an exception. — [Mistral Moderation 2](https://docs.mistral.ai/models/mistral-moderation-26-03/); [Pricing](https://docs.mistral.ai/inference/pricing/); [Usage and rate limits](https://docs.mistral.ai/admin/billing-usage/usage-limits/)
- Labs models are explicitly “may be free of charge or priced”; they are experimental, can be silently updated, and may be removed with one month’s notice. A `labs-` identifier alone therefore does not establish zero-cost access. — [Model lifecycle policy](https://docs.mistral.ai/inference/model-lifecycle/); [Labs](https://docs.mistral.ai/inference/labs/)

### Inferences

- “Free” on the consumer pricing page refers to Vibe/Studio access, not evidence of a free general-purpose direct API tier. The current docs do not support classifying the broad model catalog as `direct_api` free.
- API rate limits should be stored as unknown for a public collector unless Mistral publishes a global value: the documented figures are organization-specific and viewed in the Admin Panel.
- The Moderation 2 price is a real narrow zero-price signal, but the plan-level API restriction makes its eligibility under Free mode ambiguous. It should not be emitted as a Free-mode API route without an explicit official clarification.

### Gaps

- I found no current official page defining an “Experiment” plan or mapping that historical term to current Free mode; current billing docs use Free mode and say it has no API usage. — [Subscriptions](https://docs.mistral.ai/admin/billing-usage/subscriptions/); [Usage and rate limits](https://docs.mistral.ai/admin/billing-usage/usage-limits/)
- The consulted current signup, key, and billing docs do not state whether phone/SMS verification is required. This is not evidence that no phone requirement exists. — [Create your first API key](https://docs.mistral.ai/getting-started/quickstarts/studio/activate-and-generate-api-key/); [Create your Organization](https://docs.mistral.ai/admin/set-up-organization/create-organization/)
- The docs do not clarify whether the free-priced Moderation 2 API endpoint is callable while an organization is in Free mode, nor publish a global free-tier model/limit grid. — [Mistral Moderation 2](https://docs.mistral.ai/models/mistral-moderation-26-03/); [Usage and rate limits](https://docs.mistral.ai/admin/billing-usage/usage-limits/)

## Official catalog and free-access evidence

### Takeaway

Mistral documents an official machine-readable `GET /v1/models` catalog, but its response describes models available to a user and has no price, free-plan eligibility, or rate-limit field. Official model and pricing pages provide useful corroboration, but they are separate human-readable sources and do not supply a documented public free-access feed.

### Cited Findings

- The API reference documents **GET `/v1/models`** as “List all models available to the user.” Its response includes base and fine-tuned model cards. — [Models API reference](https://docs.mistral.ai/api/endpoint/models/)
- The documented model-card fields include `id`, `name`, `aliases`, `description`, `capabilities`, `max_context_length`, `created`, `deprecation`, `deprecation_replacement_model`, `billing_model_name`, `owned_by`, and `type`. Capability flags cover, among other things, chat completion, vision, audio, embeddings, moderation, OCR, and function calling. — [Models API reference](https://docs.mistral.ai/api/endpoint/models/)
- The API key docs state keys authenticate Mistral API requests; the API-key quickstart demonstrates a bearer key. Given the endpoint’s “available to the user” description, treat it as an account-scoped catalog, not a documented anonymous global catalog. — [API keys](https://docs.mistral.ai/admin/identity-access/api-keys/); [Create your first API key](https://docs.mistral.ai/getting-started/quickstarts/studio/activate-and-generate-api-key/); [Models API reference](https://docs.mistral.ai/api/endpoint/models/)
- The model-card schema does **not** document price, free status, plan entitlement, request/token quotas, or a max-output-token field. The separate official pricing page shows prices by model/service; e.g. it lists Mistral Moderation 2 as Free, while many other services are priced per tokens, pages, minutes, or characters. — [Models API reference](https://docs.mistral.ai/api/endpoint/models/); [Pricing](https://docs.mistral.ai/inference/pricing/)
- The official [Models page](https://docs.mistral.ai/models/) links model cards and includes model identifiers and deprecated/retired entries with lifecycle dates and alternatives. The [model lifecycle policy](https://docs.mistral.ai/inference/model-lifecycle/) says retired identifiers may be rejected or routed to a replacement.

### Inferences

- The catalog can support normalization of model IDs, aliases, names, context length, capability flags, and lifecycle metadata. A collector could use stable internal IDs based on the model `id`, while treating aliases as aliases rather than separate models.
- The API catalog and pricing page must be joined manually or through a separately maintained mapping: `billing_model_name` is not a documented free-price field, and a model’s presence in the user-scoped catalog does not prove Free-mode API access.
- Pricing, zero-cost status, rate limits, API entitlement, and the Moderation 2 exception would need manual curation or an official clarification. The pricing page is a canonical official URL, but not a documented machine-readable pricing endpoint; HTML/table parsing would need change guards.
- Absence from one account’s catalog could indicate that account’s entitlement/scope rather than global model retirement. It should not alone trigger global removal detection.

### Gaps

- The docs do not say whether `GET /v1/models` returns the same catalog for Free-mode, paid, and enterprise accounts, or whether it can be called without an API key. I made no credentialed API calls. — [Models API reference](https://docs.mistral.ai/api/endpoint/models/); [API keys](https://docs.mistral.ai/admin/identity-access/api-keys/)
- No official public schema/API was found that joins model availability, price, Free-mode entitlement, and rate limits in one response. The endpoint schema and pricing page expose these as separate concerns. — [Models API reference](https://docs.mistral.ai/api/endpoint/models/); [Pricing](https://docs.mistral.ai/inference/pricing/); [Usage and rate limits](https://docs.mistral.ai/admin/billing-usage/usage-limits/)

## Collector suitability and verdict

### Takeaway

**Verdict: No** for a general Mistral free-tier availability collector under the current collector contract. The official sources do not define a generally free API tier, and the one explicitly zero-priced model has unresolved Free-mode API eligibility; the catalog is also account-scoped and separates model discovery from pricing.

### Cited Findings

- The collector contract requires a stable official source authoritative for pricing/availability, an explicit free-classification rule, and safe removal detection; unknown values must not be asserted free. — [COLLECTORS.md](../../COLLECTORS.md)
- Mistral’s current Free mode includes no API usage, and API model requests fail with 402 until paid API access or pay-as-you-go credits are enabled. — [Usage and rate limits](https://docs.mistral.ai/admin/billing-usage/usage-limits/)
- The catalog lists models available to a particular user and supplies no price/free field; pricing and rate-limit information are documented separately. — [Models API reference](https://docs.mistral.ai/api/endpoint/models/); [Pricing](https://docs.mistral.ai/inference/pricing/); [Usage and rate limits](https://docs.mistral.ai/admin/billing-usage/usage-limits/)
- Mistral’s lifecycle documentation describes deprecation and retirement transitions, but an API catalog disappearance is not documented as proof of global retirement. — [Model lifecycle policy](https://docs.mistral.ai/inference/model-lifecycle/); [Models](https://docs.mistral.ai/models/)

### Inferences

- An idempotent, provenance-tracked catalog collector could be built around `/v1/models` for a particular account, with response completeness guards and non-destructive removal handling. It would report that account’s model catalog, not a publicly verifiable free tier.
- Do not classify every catalog entry as free, infer free status from model names/`labs-` prefixes, or mark a model globally removed just because it disappears from one account’s response.
- Reconsider only if Mistral documents API usage included in Free mode or explicitly documents a free API exception (including whether Moderation 2 is usable without paid API entitlement), and publishes a stable rule/source suitable for ongoing classification.

### Gaps

- No official evidence currently resolves Free-mode API access to Moderation 2; that is the only zero-priced hosted model I found in the current API pricing material. — [Mistral Moderation 2](https://docs.mistral.ai/models/mistral-moderation-26-03/); [Pricing](https://docs.mistral.ai/inference/pricing/); [Usage and rate limits](https://docs.mistral.ai/admin/billing-usage/usage-limits/)
- No public, fixed per-model API rate-limit grid or globally complete free-model catalog was found; current rate limits are shown in an organization’s Admin Panel. — [Usage and rate limits](https://docs.mistral.ai/admin/billing-usage/usage-limits/)
