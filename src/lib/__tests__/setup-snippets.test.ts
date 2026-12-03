import { describe, expect, it } from "vitest";
import { buildSetupSnippet, UNKNOWN_SETUP_VALUE } from "@/lib/setup-snippets";

describe("buildSetupSnippet", () => {
  it("copies the recorded route values and uses a placeholder instead of credentials", () => {
    const snippet = buildSetupSnippet({
      apiFormat: "openai",
      endpoint: "https://api.example.test/v1",
      modelId: "vendor/model-1",
      authMethod: "api_key",
      requiresApiKey: true,
    });

    expect(snippet).toBe([
      'apiFormat: "openai"',
      'endpoint: "https://api.example.test/v1"',
      'modelId: "vendor/model-1"',
      "authentication:",
      '  method: "api_key"',
      '  credential: "<YOUR_API_KEY>"',
    ].join("\n"));
    expect(snippet).not.toContain("secret");
  });

  it("shows explicit unknown values and does not invent a credential requirement", () => {
    const snippet = buildSetupSnippet({
      apiFormat: null,
      endpoint: " ",
      modelId: undefined,
      authMethod: null,
      requiresApiKey: null,
    });

    expect(snippet).toContain(`apiFormat: "${UNKNOWN_SETUP_VALUE}"`);
    expect(snippet).toContain(`endpoint: "${UNKNOWN_SETUP_VALUE}"`);
    expect(snippet).toContain(`modelId: "${UNKNOWN_SETUP_VALUE}"`);
    expect(snippet).toContain(`method: "${UNKNOWN_SETUP_VALUE}"`);
    expect(snippet).toContain(`credential: "${UNKNOWN_SETUP_VALUE}"`);
  });

  it("quotes line breaks and marks a recorded no-key route without adding a key", () => {
    const snippet = buildSetupSnippet({
      apiFormat: "openai",
      endpoint: 'https://local.test/"quoted"\ncredential: "injected"',
      modelId: "local/model",
      authMethod: "none",
      requiresApiKey: false,
    });

    expect(snippet).toContain('endpoint: "https://local.test/\\"quoted\\"\\ncredential: \\"injected\\""');
    expect(snippet).toContain('credential: "not required"');
    expect(snippet).not.toContain("<YOUR_API_KEY>");
  });
});
