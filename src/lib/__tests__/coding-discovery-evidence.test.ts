import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FetchLike } from "@/lib/collectors/openrouter";
import { runGroqCollector, runOpenRouterCollector } from "@/lib/collectors/run";
import { getCodingUseEvidence } from "@/lib/coding-use-evidence";
import { getDb, resetDb } from "@/lib/db";
import FreePage from "@/app/(app)/free/page";
import ModelPage from "@/app/(app)/models/[...id]/page";

const navigationMock = vi.hoisted(() => ({ push: vi.fn(), search: "" }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: navigationMock.push }),
  usePathname: () => "/free",
  useSearchParams: () => new URLSearchParams(navigationMock.search),
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

const OPENROUTER_MODELS = [
  {
    id: "google/gemma-4-31b-it:free",
    name: "Google: Gemma 4 31B (free)",
    context_length: 262144,
    architecture: {
      modality: "text+image->text",
      input_modalities: ["text", "image"],
      output_modalities: ["text"],
    },
    pricing: { prompt: "0", completion: "0", request: "0" },
    top_provider: { max_completion_tokens: 32768 },
    supported_parameters: ["tools", "temperature"],
  },
  {
    id: "recursive/flint-v1.1:free",
    name: "Recursive: Flint 1.1 (free)",
    context_length: 262144,
    architecture: {
      modality: "text->text",
      input_modalities: ["text"],
      output_modalities: ["text"],
    },
    pricing: { prompt: "0", completion: "0", request: "0" },
    top_provider: { max_completion_tokens: 32768 },
    supported_parameters: ["tools", "temperature"],
  },
];

function groqFetch(catalogIds: string[], freePlanIds: string[]): FetchLike {
  const rows = freePlanIds
    .map((id) => `<tr><td>${id}</td><td>30</td><td>1000</td><td>8000</td></tr>`)
    .join("");
  const html = `<h2>Free Plan</h2><table>
    <tr><th>MODEL ID</th><th>RPM</th><th>RPD</th><th>TPM</th></tr>${rows}
  </table>`;

  return vi.fn(() => Promise.resolve({
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => ({ data: catalogIds.map((id) => ({ id, active: true })) }),
    text: async () => html,
  })) as unknown as FetchLike;
}

function openRouterFetch(): FetchLike {
  return vi.fn(() => Promise.resolve({
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => ({ data: OPENROUTER_MODELS }),
    text: async () => "",
  })) as unknown as FetchLike;
}

async function renderFreePage(): Promise<string> {
  return renderToStaticMarkup(
    await FreePage({ searchParams: Promise.resolve({}) }),
  );
}

async function renderModelDetail(id: string): Promise<string> {
  return renderToStaticMarkup(
    await ModelPage({ params: Promise.resolve({ id: id.split("/") }) }),
  );
}

async function refreshCatalogs(): Promise<void> {
  const groq = await runGroqCollector({
    apiKey: "test-key",
    fetchImpl: groqFetch(
      ["openai/gpt-oss-120b", "openai/gpt-oss-20b"],
      ["openai/gpt-oss-120b", "openai/gpt-oss-20b"],
    ),
  });
  const openrouter = await runOpenRouterCollector({ fetchImpl: openRouterFetch() });
  expect(groq.status).toBe("success");
  expect(openrouter.status).toBe("success");
}

beforeEach(() => {
  navigationMock.push.mockReset();
  navigationMock.search = "";
  resetDb();
});

describe("exact-route coding-use documentation", () => {
  it("shows linked documentation separately from coding scores, with missing evidence unknown", async () => {
    await refreshCatalogs();

    const freePage = await renderFreePage();
    expect(freePage).toContain("Coding use documented");
    expect(freePage).toContain("Unknown — no exact-model source is recorded for this route.");
    expect(freePage).toContain("https://console.groq.com/docs/model/openai/gpt-oss-120b");
    expect(freePage).toContain("https://huggingface.co/google/gemma-4-31B-it");
    expect(freePage).toContain("https://huggingface.co/RecursiveSI/flint-v1.1");

    const groqDetail = await renderModelDetail("openai/gpt-oss-120b");
    expect(groqDetail).toContain("Coding use documented");
    expect(groqDetail).toContain("GPT-OSS 120B");
    expect(groqDetail).toContain("https://console.groq.com/docs/model/openai/gpt-oss-120b");

    const gemmaDetail = await renderModelDetail(
      "openrouter__google/gemma-4-31b-it:free",
    );
    expect(gemmaDetail).toContain("Gemma 4 31B instruction-tuned");
    expect(gemmaDetail).toContain("Coding use documented");

    const flintDetail = await renderModelDetail(
      "openrouter__recursive/flint-v1.1:free",
    );
    expect(flintDetail).toContain("Recursive Flint 1.1");
    expect(flintDetail).toContain("Coding use documented");

    const unsupportedGroqDetail = await renderModelDetail("openai/gpt-oss-20b");
    expect(unsupportedGroqDetail).toContain("Coding use documentation");
    expect(unsupportedGroqDetail).toContain("Unknown — no exact-model source");
    expect(getCodingUseEvidence("openai/gpt-oss-20b__groq")).toBeNull();
    expect(
      getCodingUseEvidence(
        "openrouter__google/gemma-4-31b-it__openrouter",
      ),
    ).toBeNull();
  });

  it("keeps checked-in evidence through normal mocked collector refreshes", async () => {
    await refreshCatalogs();
    const before = [
      getCodingUseEvidence("openai/gpt-oss-120b__groq"),
      getCodingUseEvidence(
        "openrouter__google/gemma-4-31b-it:free__openrouter",
      ),
      getCodingUseEvidence(
        "openrouter__recursive/flint-v1.1:free__openrouter",
      ),
    ];
    const codingScoresBefore = getDb()
      .prepare("SELECT id, coding_capability FROM models ORDER BY id")
      .all();

    await refreshCatalogs();

    expect([
      getCodingUseEvidence("openai/gpt-oss-120b__groq"),
      getCodingUseEvidence(
        "openrouter__google/gemma-4-31b-it:free__openrouter",
      ),
      getCodingUseEvidence(
        "openrouter__recursive/flint-v1.1:free__openrouter",
      ),
    ]).toEqual(before);
    expect(
      getDb()
        .prepare("SELECT id, coding_capability FROM models ORDER BY id")
        .all(),
    ).toEqual(codingScoresBefore);

    const detail = await renderModelDetail("openai/gpt-oss-120b");
    expect(detail).toContain("Coding use documented");
    expect(detail).toContain("Groq GPT-OSS 120B documentation");
  });
});
