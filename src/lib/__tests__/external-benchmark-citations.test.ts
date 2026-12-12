import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FetchLike } from "@/lib/collectors/openrouter";
import { runGroqCollector, runOpenRouterCollector } from "@/lib/collectors/run";
import { resetDb } from "@/lib/db";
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

function groqFetch(catalogIds: string[]): FetchLike {
  const rows = catalogIds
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

async function renderModelDetail(id: string): Promise<string> {
  return renderToStaticMarkup(
    await ModelPage({ params: Promise.resolve({ id: id.split("/") }) }),
  );
}

async function refreshCatalogs(): Promise<void> {
  const groq = await runGroqCollector({
    apiKey: "test-key",
    fetchImpl: groqFetch(["openai/gpt-oss-120b", "openai/gpt-oss-20b"]),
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

describe("external benchmark citations", () => {
  it("shows publisher results only on their exact model pages and labels result scope", async () => {
    await refreshCatalogs();

    const gemmaDetail = await renderModelDetail(
      "openrouter__google/gemma-4-31b-it:free",
    );
    expect(gemmaDetail).toContain("External benchmark citations");
    expect(gemmaDetail).toContain("LiveCodeBench v6");
    expect(gemmaDetail).toContain("80.0%");
    expect(gemmaDetail).toContain("not FreeAI.today measurements");
    expect(gemmaDetail).toContain("CC BY 4.0");
    expect(gemmaDetail).toContain("https://arxiv.org/abs/2607.02770");
    expect(gemmaDetail).toContain("https://creativecommons.org/licenses/by/4.0/");
    expect(gemmaDetail).toContain("does not state the evaluation date");
    expect(gemmaDetail).not.toContain("SWE-bench Verified");

    const flintDetail = await renderModelDetail(
      "openrouter__recursive/flint-v1.1:free",
    );
    expect(flintDetail).not.toContain("External benchmark citations");
    expect(flintDetail).not.toContain("SWE-bench Verified");

    const groqDetail = await renderModelDetail("openai/gpt-oss-120b");
    expect(groqDetail).not.toContain("External benchmark citations");
    expect(groqDetail).not.toContain("62.4%");

    const unsupportedGroqDetail = await renderModelDetail("openai/gpt-oss-20b");
    expect(unsupportedGroqDetail).not.toContain("External benchmark citations");
    expect(unsupportedGroqDetail).not.toContain("60.7%");
  });
});
