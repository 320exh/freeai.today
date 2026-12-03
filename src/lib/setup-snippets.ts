export const UNKNOWN_SETUP_VALUE = "unknown — check the source";

export interface SetupSnippetInput {
  apiFormat: string | null | undefined;
  endpoint: string | null | undefined;
  modelId: string | null | undefined;
  authMethod: string | null | undefined;
  requiresApiKey: boolean | null | undefined;
}

function knownValue(value: string | null | undefined): string {
  const normalized = value?.trim();
  return normalized || UNKNOWN_SETUP_VALUE;
}

function quote(value: string): string {
  // JSON string quoting keeps database values on one YAML-compatible scalar line.
  return JSON.stringify(value);
}

/** Build a language-neutral setup reference using only recorded route values. */
export function buildSetupSnippet(input: SetupSnippetInput): string {
  const credential = input.requiresApiKey === true
    ? "<YOUR_API_KEY>"
    : input.requiresApiKey === false
      ? "not required"
      : UNKNOWN_SETUP_VALUE;

  return [
    `apiFormat: ${quote(knownValue(input.apiFormat))}`,
    `endpoint: ${quote(knownValue(input.endpoint))}`,
    `modelId: ${quote(knownValue(input.modelId))}`,
    "authentication:",
    `  method: ${quote(knownValue(input.authMethod))}`,
    `  credential: ${quote(credential)}`,
  ].join("\n");
}
