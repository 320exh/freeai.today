# Together AI

**Access date:** 2026-12-03. **Scope:** Together-owned documentation only; no credentials or API calls used.

## Free access, eligibility, expiration, and limits

### Takeaway

Together currently documents no free-trial program, but its serverless model catalog does list one chat model with free input and output pricing. This is zero-priced inference after account onboarding—not a no-payment-required trial.

### Cited Findings

- Together says it “doesn't currently offer free trials”; a first credit purchase of at least **$15** is required, free credits do not count toward it, and a positive balance is required to keep using the platform. Before that purchase, users cannot use the playground or create API keys. Later credit purchases have a $5 minimum. — [Credits](https://docs.together.ai/docs/billing-credits.md)
- The same page says prepaid balance credits do not currently expire. It does not state an expiration policy for promotional/free credits. — [Credits](https://docs.together.ai/docs/billing-credits.md)
- API requests use API keys, and the quickstart begins with account registration and key creation. Together also requires an organization to keep at least one valid credit or debit card on file, even if ACH is the default payment method. — [Authentication](https://docs.together.ai/docs/api-keys-authentication.md); [Quickstart](https://docs.together.ai/docs/quickstart.md); [Payment methods & invoices](https://docs.together.ai/docs/billing-payment-methods.md)
- The current serverless chat catalog lists **Prism-ML/Ternary-Bonsai-27B** with input and output prices shown as “Free” (context length 262,144); the other listed chat models have priced input/output. — [Available models](https://docs.together.ai/docs/serverless/models.md)
- Together describes serverless limits as best-effort: high volume or bursts may receive 429/503 responses, and model-specific limits or access restrictions may apply. The reviewed rate-limits page gives no numeric per-model RPM/TPM/RPD grid. — [Rate limits](https://docs.together.ai/docs/serverless/rate-limits.md)

### Inferences

- The catalog supports classifying Ternary Bonsai as **zero-cost inference**, but not as free-to-start access. The account-level purchase and card requirements should be represented separately from the model’s zero inference price.
- Store published request/token limits as unknown (`null`); do not infer “unlimited” from zero price.

### Gaps

- The expiration of any promotional/free credits is not specified in the reviewed official docs.
- The docs do not give fixed per-model request or token quotas.

## Official catalog and collection fields

### Takeaway

The official “Available models” page is a stable, public catalog URL with enough structured table content to identify model IDs and explicit prices. I did not verify a documented, credential-free machine-readable feed or a versioned API schema for free-access status.

### Cited Findings

- The serverless catalog tables expose model/organization names, API model strings, context length, input/cached-input/output prices, quantization, function-calling and structured-output support; separate image, video, and audio tables include their model strings and billing units/prices. — [Available models](https://docs.together.ai/docs/serverless/models.md)
- Together’s docs require API-key authentication for API requests, while its credits page says API keys cannot be created before the minimum purchase. No credentialed model-list request was made. — [Authentication](https://docs.together.ai/docs/api-keys-authentication.md); [Credits](https://docs.together.ai/docs/billing-credits.md)

### Inferences

- A collector could parse the official tables, normalize the API model string as the external ID, and classify only rows whose relevant input and output pricing are explicitly “Free.” The current free row is a positive source signal.
- Pricing, feature flags, and context length are present in the docs; account eligibility, promo-credit behavior, free-credit expiration, fixed quotas, and a model-specific evidence URL are not supplied by that catalog row and would need separate manual policy/source curation or remain unknown.
- Disappearance from the page could support removal detection only if the page is treated as an exhaustive current catalog. It has no explicit active/retired field or published snapshot/version, so parsing and mass-removal safeguards are important.

### Gaps

- The reviewed official docs do not establish whether a model-list API exposes these pricing/free fields or whether it can be called without credentials. They also do not promise a machine-stable table schema or document row-level history.

## Collector suitability under the repository contract

### Takeaway

**Conditional.** Together has official positive evidence for one zero-priced serverless model and a stable catalog URL, but no documented free-tier API/feed; account access requires a paid credit purchase, and the human-readable catalog is a fragile basis for fully automatic idempotency and removal detection.

### Cited Findings

- The source identifies the current free-priced model and its API ID, while the credits documentation separately imposes a $15 first purchase and requires a positive balance for platform use. — [Available models](https://docs.together.ai/docs/serverless/models.md); [Credits](https://docs.together.ai/docs/billing-credits.md)
- Together warns that model-specific access limits may change and serverless performance is best-effort. — [Rate limits](https://docs.together.ai/docs/serverless/rate-limits.md)

### Inferences

- Against `COLLECTORS.md`, a narrow collector is plausible if it treats the official model page as its source, uses an explicit-price rule (never a model name), records the purchase/card/API-key prerequisites, stores unknown limits as null, preserves provenance, and guards against incomplete or unexpectedly small catalog parses.
- Do not describe this as a no-card or free-trial tier. If the contract’s `requires_payment_method` field means an account prerequisite, Together’s documented requirements point to `1`; clarify that the inference price itself is zero.
- Because the docs do not offer a schema guarantee, active flag, or model-specific source URL, parsing/layout changes and stale documentation remain material risks. A strict “stable machine-readable endpoint” interpretation would make this a **no** until Together documents or verifies such a source.

### Gaps

- Whether the catalog page is maintained as an exhaustive real-time availability list, and whether its pricing tables have a supported machine-readable representation, remain unverified.
