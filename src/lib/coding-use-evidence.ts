/**
 * Human-reviewed documentation evidence for exact provider routes.
 *
 * This registry is intentionally independent of collector-owned catalog data
 * and codingCapability. Missing entries mean "unknown", not "does not code".
 */
export interface CodingUseEvidence {
  availabilityId: string;
  providerModelId: string;
  modelVariant: string;
  statement: string;
  sourceTitle: string;
  sourceUrl: string;
  checkedAt: string;
}

const CODING_USE_EVIDENCE: Readonly<Record<string, CodingUseEvidence>> = {
  "openai/gpt-oss-120b__groq": {
    availabilityId: "openai/gpt-oss-120b__groq",
    providerModelId: "openai/gpt-oss-120b",
    modelVariant: "GPT-OSS 120B",
    statement:
      "Groq describes this exact model as suited to high-accuracy mathematical and coding tasks.",
    sourceTitle: "Groq GPT-OSS 120B documentation",
    sourceUrl: "https://console.groq.com/docs/model/openai/gpt-oss-120b",
    checkedAt: "2026-12-11",
  },
  "openrouter__google/gemma-4-31b-it:free__openrouter": {
    availabilityId: "openrouter__google/gemma-4-31b-it:free__openrouter",
    providerModelId: "google/gemma-4-31b-it",
    modelVariant: "Gemma 4 31B instruction-tuned",
    statement:
      "Google's Gemma 4 documentation describes coding, including code generation, completion, and correction; its 31B instruction-tuned model is included in the family.",
    sourceTitle: "Google Gemma 4 31B IT model card",
    sourceUrl: "https://huggingface.co/google/gemma-4-31B-it",
    checkedAt: "2026-12-11",
  },
  "openrouter__recursive/flint-v1.1:free__openrouter": {
    availabilityId: "openrouter__recursive/flint-v1.1:free__openrouter",
    providerModelId: "RecursiveSI/flint-v1.1",
    modelVariant: "Recursive Flint 1.1",
    statement:
      "Recursive describes this exact model as built for coding agents, including investigating codebases, fixing bugs, implementing features, and writing tests.",
    sourceTitle: "Recursive Flint 1.1 model card",
    sourceUrl: "https://huggingface.co/RecursiveSI/flint-v1.1",
    checkedAt: "2026-12-11",
  },
};

export function getCodingUseEvidence(availabilityId: string): CodingUseEvidence | null {
  return CODING_USE_EVIDENCE[availabilityId] ?? null;
}
