# FreeAI.today coding discovery and benchmark review

**Checked:** 2026-12-11
**Scope:** public FreeAI.today website and an offline pilot only. No inference was run, and no permissions request was sent.

## Keep the signals separate

1. **Coding use documented** is a link-backed record that a publisher documents coding use for the exact model variant. It is not a measurement of the provider route.
2. **External benchmark citations** are publisher results for a named model or model-plus-harness. They are not FreeAI.today measurements or provider-route results.
3. **FreeAI.today Coding Benchmark** is a proposed local evaluation. No route has been evaluated yet.

None of these signals changes `codingCapability /5`, its filters, route pricing, payment status, or account access.

## Exact route and source checks

The live OpenRouter public catalog at `https://openrouter.ai/api/v1/models` returned these exact IDs on the check date:

| FreeAI.today route | Live provider model ID | Catalog price | Documentation evidence |
| --- | --- | --- | --- |
| `openai/gpt-oss-120b__groq` | `openai/gpt-oss-120b` | Groq model-page token rates; see below | [Groq GPT-OSS 120B docs](https://console.groq.com/docs/model/openai/gpt-oss-120b) call out coding tasks. |
| `openrouter__google/gemma-4-31b-it:free__openrouter` | `google/gemma-4-31b-it:free` | $0 prompt and completion | [Google's exact 31B IT model card](https://huggingface.co/google/gemma-4-31B-it) documents coding. |
| `openrouter__recursive/flint-v1.1:free__openrouter` | `recursive/flint-v1.1:free` | $0 prompt and completion | [Recursive Flint 1.1 model card](https://huggingface.co/RecursiveSI/flint-v1.1) says the model is built for coding agents. |

The OpenRouter catalog lists the exact Gemma 4 31B IT and Flint 1.1 free routes. Those listing prices and IDs say nothing about successful access, payment requirements outside those listed rates, or benchmark performance. Groq's listing and docs identify the exact GPT-OSS 120B API model. Checked-in evidence is independent of collector-owned catalog data, so normal refreshes do not overwrite it.

## External results: rights, coverage, and provenance

### Gemma 4 31B IT — eligible for a caveated model citation

- Google's [Gemma 4 Technical Report, v2](https://arxiv.org/abs/2607.02770) reports **80.0 on LiveCodeBench v6** for Gemma 4 31B. Its evaluation section says it evaluates instruction-tuned models; Google's exact [31B IT model card](https://huggingface.co/google/gemma-4-31B-it) identifies the matching catalog variant and links the same report.
- The report page identifies **CC BY 4.0**. The citation links the report and identifies Gemma Team as the source; this is the report's license, not the model weights' Apache license.
- The report's v2 was posted 2026-07-24. That is a report revision date, **not** a disclosed evaluation date. The report does not disclose the LiveCodeBench harness/settings or evaluation date. The UI states these gaps.
- The exact free route is present in the current OpenRouter catalog, but the cited score is **model-level**, not an OpenRouter result.

### Flint 1.1 — withhold pending provenance

- Recursive's [model card](https://huggingface.co/RecursiveSI/flint-v1.1) reports **76.6% SWE-bench Verified**, mean pass@1 over five attempts, using `mini-swe-agent`. The repository declares Apache-2.0, and the linked benchmark graphic is in that repository.
- The card identifies a BF16 checkpoint in the repository and says SWE-bench uses `mini-swe-agent`, but does not identify the evaluated checkpoint revision/hash, evaluation date, exact harness version/configuration, or runtime/hardware. It also warns results vary with checkpoint precision and runtime. The Hugging Face auto-generated eval-result PR only imports the model-card numbers; it does not supply the missing run provenance.
- **Unblock:** Recursive should publish the evaluation date, exact checkpoint revision/precision, benchmark snapshot, `mini-swe-agent` version/configuration, and runtime/hardware, and confirm the result graphic/table is covered by the repository license. Then review whether a clearly labeled *model + harness* citation is appropriate. This would still not establish OpenRouter route performance.

### Other publisher checks

- Groq's [GPT-OSS 120B](https://console.groq.com/docs/model/openai/gpt-oss-120b) and [20B](https://console.groq.com/docs/model/openai/gpt-oss-20b) pages list SWE-bench Verified scores (62.4% and 60.7%, respectively). They do not give evaluation dates, benchmark run provenance, or a harness/checkpoint/runtime sufficient to attribute these to a FreeAI.today provider route. Do not display them as route results.
- The live [EvalPlus `results.json`](https://evalplus.github.io/results.json) contains 125 rows and no GPT-OSS, Gemma 4, or Flint entry. The [EvalPlus repository](https://github.com/evalplus/evalplus) declares Apache-2.0; it separately notes MIT licensing for files under `evalplus/eval`. It is a useful licensing lead, not a result source covering these three candidates.
- Groq's [OpenBench repository](https://github.com/groq/openbench) is MIT-licensed; its README describes a provider-agnostic evaluation/plugin framework. This pilot uses a small standalone runner instead because its ten original tasks, exact route attribution, distinct access failures, and offline sandbox are easier to audit without importing a larger plugin stack. No OpenBench code is copied.

## Artificial Analysis permission follow-up

Reviewed the [Pro Data Platform Terms PDF](https://artificialanalysiscdn.com/legal/ProDataPlatformTerms.pdf):

- **§2.3:** all tiers may make brief citations of individual data points in public content, with the exact attribution `Source: Artificial Analysis (artificialanalysis.ai)` and a hyperlink where feasible, provided the citations do not reproduce data in structured, tabular, or machine-readable form. Public charts have separate attribution requirements.
- **§2.4:** raw data files, bulk/machine-readable downloads, and exposing raw data through a customer-facing product/API/dashboard are restricted.
- **§2.5:** prior written consent is required to use the data in a third-party product whose primary purpose is benchmarking, ranking, comparison, competitive intelligence, or model/provider selection guidance. Because FreeAI.today is a public model/provider discovery and selection site, do not assume a one-number citation is exempt from §2.5 even though §2.3 permits brief citations in general.

**Draft only — do not send without approval**

**To:** Artificial Analysis data/licensing team via [artificialanalysis.ai/contact](https://artificialanalysis.ai/contact)
**Subject:** Written permission for attributed model-score citations on FreeAI.today

> Hello Artificial Analysis team,
>
> We operate FreeAI.today, a public directory for discovering and comparing AI models and provider routes. We would like written permission to display a small number of selected, named Artificial Analysis scores on individual public model-detail pages. Initial candidates, if present in your catalog, are OpenAI GPT-OSS 120B and 20B, Google Gemma 4 31B IT, and Recursive Flint 1.1.
>
> Each display would be a brief individual score with your requested attribution and a link to its source page. We would not initially offer an API, bulk download, machine-readable export, raw data file, or a copied leaderboard/table. The pages do provide model/provider discovery and selection guidance, so please confirm whether this use is permitted under §§2.3–2.5 and provide the required prior written consent under §2.5 if needed.
>
> Which plan, tier, or separate agreement covers this use, and what are its pricing and attribution conditions? For each score you authorize, can you provide the benchmark version, evaluation date, exact evaluated model/checkpoint/variant, and any provider, harness, or runtime details needed to describe its scope accurately? Please also confirm any update/removal requirements and whether permission covers individual public model pages.
>
> We have not copied or published Artificial Analysis data and will wait for written approval before using any score.

No request has been sent, and no plan has been purchased. The decision needed later is whether to proceed with the proposed use after Artificial Analysis confirms permission, plan, and terms.

## Offline pilot and future Groq comparison

The pilot is `freeai-coding-py/1.0.0`: Python 3.12, ten original tasks, fixed weights totaling 10,000 basis points, public and hidden cases, and three attempts. It has no model API client or live-inference command. Access failures, candidate execution failures, and incomplete sandbox coverage remain distinct; incomplete runs do not receive scores. Equal results use dense ties. Route identity is checked by route ID, provider ID, and provider model ID.

The runner executes candidate files only in a no-network Docker container with a read-only root, resource limits, and only two read-only file mounts. It requires an already-present, SHA-256-pinned image; it never pulls. Candidate files must be outside the website checkout and symlinks are rejected. A per-case timeout is distinguished from an outer Docker startup/daemon timeout. Offline artifacts say `access_status: "not_run"`; they do not imply the provider route was reached. Container hardening is not a hostile-code proof; a real release should use a disposable isolated VM. The test suite verifies scoring, ties, coverage, exact route attribution, access-failure handling, strict JSON type equality, pinned-image requirements, and path isolation. No generated candidate code was executed in this work.

### Future Groq GPT-OSS 120B vs 20B run (not authorized or run)

- Exact API model IDs: `openai/gpt-oss-120b` and `openai/gpt-oss-20b`; FreeAI.today route IDs would be `openai/gpt-oss-120b__groq` and `openai/gpt-oss-20b__groq`.
- The current Groq [rate-limit table](https://console.groq.com/docs/rate-limits) lists each model on the Free Plan at **30 RPM, 1,000 RPD, 8,000 TPM, 200,000 TPD**. Exact organization limits are account-specific and must be rechecked in Console.
- The [reasoning docs](https://console.groq.com/docs/reasoning) document `temperature`, `top_p`, `max_completion_tokens`, `seed`, `reasoning_effort` (`low`/`medium`/`high`), and `include_reasoning` for GPT-OSS. `reasoning_format` is not supported for GPT-OSS. A controlled future request could use the same settings on each model, e.g. temperature 0.6, top-p 0.95, 4,096 max completion tokens, medium reasoning effort, reasoning excluded from the response, and fixed seeds 1/2/3. Final settings should be recorded before any run.
- Ten tasks × three attempts means **30 generation requests per model, 60 total**—not one inference request per test case. At a 4,096 completion-token cap that is at most 122,880 output tokens per model, plus input tokens, under the published 200,000 TPD limit if actual use stays within budget. Because TPM is 8,000, pace from observed usage (about one request/minute is a conservative initial cap) rather than using the full RPM allowance.
- Groq model pages currently show published token prices of **$0.33 input / $0.71 output per million** for 120B and **$0.17 / $0.36** for 20B. These price listings are separate from the Free Plan quota; do not infer the account's charges from either table. Groq's Billing FAQ says upgrading to Developer tier requires a valid payment method and usage is billed; no upgrade or purchase is authorized.
- Groq's [Services Agreement](https://console.groq.com/docs/legal/services-agreement) (last modified 2026-06-22) requires an Account (§3.2), places responsibility for API keys on the customer, applies model-specific terms (§4.1), and says inputs/outputs are not used for training absent explicit permission/instruction (§4.2). It requires users to be 18+ and says these services are not for consumer use. The AUP requires staying within published rate limits. The Agreement §6.3(e) bars using its service to develop/improve products similar to or competing with Groq Cloud Services; it does not state a general ban on benchmark publication. No account/key was inspected, and whether a public comparison page implicates §6.3(e) is not resolved here.
- If needed before a public Groq comparison, ask: “Does a small model-evaluation pilot and publication of attributed aggregate GPT-OSS 120B vs 20B results on FreeAI.today constitute developing or improving a service similar to or competing with Groq Cloud Services under §6.3(e), and are there any separate benchmark-publication conditions?” The Agreement §16.1 directs concerns to Groq's legal team; §17.1 designates [GroqLegal@groq.com](mailto:GroqLegal@groq.com) for notices. No question has been sent.
- **Prerequisite:** an authorized Groq Account and API key for the two exact model IDs. Keep any key outside the repo and never mount it into the candidate-code sandbox. No API key, account permission, or inference request was used or verified.

## Release and PR readiness

The focused website changes are separated conceptually into (1) documented coding-use evidence, (2) eligible external citations, and (3) the offline pilot. No PR was opened because this workspace has uncommitted changes and no commits were authorized. Preserve `AGENTS.md`'s existing local edit and untracked `opencode.jsonc`; neither is part of the proposed feature PRs.
