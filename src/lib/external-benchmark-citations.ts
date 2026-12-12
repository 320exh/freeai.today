export type ExternalBenchmarkScope = "model" | "model_plus_harness";

export interface ExternalBenchmarkCitation {
  catalogModelId: string;
  evaluatedModel: string;
  benchmark: string;
  score: string;
  metric: string;
  scope: ExternalBenchmarkScope;
  harness: string | null;
  provenanceNote: string;
  sourceTitle: string;
  sourceUrl: string;
  sourceLicense: string;
  sourceLicenseUrl?: string;
}

/**
 * Publisher-reported results with an exact live-catalog model match.
 *
 * These are external model/model-plus-harness results, never provider-route
 * measurements and never codingCapability scores.
 */
const EXTERNAL_BENCHMARK_CITATIONS: Readonly<
  Record<string, readonly ExternalBenchmarkCitation[]>
> = {
  "openrouter__google/gemma-4-31b-it:free": [
    {
      catalogModelId: "openrouter__google/gemma-4-31b-it:free",
      evaluatedModel: "Google Gemma 4 31B instruction-tuned",
      benchmark: "LiveCodeBench v6",
      score: "80.0%",
      metric: "Publisher-reported score; report evaluates instruction-tuned models",
      scope: "model",
      harness: null,
      provenanceNote:
        "Gemma Team's technical report v2 (posted 2026-07-24) reports the score for Gemma 4 31B IT. It does not state the evaluation date or LiveCodeBench harness/settings. This is a model result, not an OpenRouter route result.",
      sourceTitle: "Gemma 4 Technical Report — Gemma Team",
      sourceUrl: "https://arxiv.org/abs/2607.02770",
      sourceLicense: "CC BY 4.0",
      sourceLicenseUrl: "https://creativecommons.org/licenses/by/4.0/",
    },
  ],
  "openai/gpt-oss-120b": [
    {
      catalogModelId: "openai/gpt-oss-120b",
      evaluatedModel: "OpenAI gpt-oss-120b",
      benchmark: "SWE-bench Verified",
      score: "62.4%",
      metric: "pass@1 · high reasoning · default system prompt",
      scope: "model_plus_harness",
      harness: "OpenAI evaluation on a fixed subset of 477 verified tasks",
      provenanceNote:
        "OpenAI's August 2025 model card (Table 3) reports this high-reasoning pass@1 result; Section 2.6 specifies its default system prompt. It gives the 477-task subset but not the evaluation date, dataset commit/version, or exact GPT-OSS tool/harness settings. This is a publisher model-plus-harness result, not a Groq route result.",
      sourceTitle: "gpt-oss-120b & gpt-oss-20b Model Card — OpenAI",
      sourceUrl: "https://arxiv.org/abs/2508.10925",
      sourceLicense: "CC BY 4.0",
      sourceLicenseUrl: "https://creativecommons.org/licenses/by/4.0/",
    },
  ],
  "openai/gpt-oss-20b": [
    {
      catalogModelId: "openai/gpt-oss-20b",
      evaluatedModel: "OpenAI gpt-oss-20b",
      benchmark: "SWE-bench Verified",
      score: "60.7%",
      metric: "pass@1 · high reasoning · default system prompt",
      scope: "model_plus_harness",
      harness: "OpenAI evaluation on a fixed subset of 477 verified tasks",
      provenanceNote:
        "OpenAI's August 2025 model card (Table 3) reports this high-reasoning pass@1 result; Section 2.6 specifies its default system prompt. It gives the 477-task subset but not the evaluation date, dataset commit/version, or exact GPT-OSS tool/harness settings. This is a publisher model-plus-harness result, not a Groq route result.",
      sourceTitle: "gpt-oss-120b & gpt-oss-20b Model Card — OpenAI",
      sourceUrl: "https://arxiv.org/abs/2508.10925",
      sourceLicense: "CC BY 4.0",
      sourceLicenseUrl: "https://creativecommons.org/licenses/by/4.0/",
    },
  ],
};

export function getExternalBenchmarkCitations(
  catalogModelId: string,
): readonly ExternalBenchmarkCitation[] {
  return EXTERNAL_BENCHMARK_CITATIONS[catalogModelId] ?? [];
}
