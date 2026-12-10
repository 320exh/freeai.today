export interface GeminiAliasArchive {
  modelId: string;
  replacementModelId: string;
  replacementName: string;
  replacementHref: string;
  replacementLinkText: string;
  replacementLinkIsExternal: boolean;
  explanation: string;
}

const GOOGLE_GEMINI_ALIAS_ARCHIVES: Record<string, GeminiAliasArchive> = {
  "gemini-2.5-flash": {
    modelId: "gemini-2.5-flash",
    replacementModelId: "gemini-3.5-flash-lite",
    replacementName: "Gemini 3.5 Flash-Lite",
    replacementHref: "/models/gemini-3.5-flash-lite",
    replacementLinkText: "Gemini 3.5 Flash-Lite",
    replacementLinkIsExternal: false,
    explanation:
      "Google automatically routes Gemini 2.5 Flash API requests to gemini-3.5-flash-lite at the same rates.",
  },
  "gemini-2.5-pro": {
    modelId: "gemini-2.5-pro",
    replacementModelId: "gemini-3.8-flash",
    replacementName: "Gemini 3.8 Flash",
    replacementHref: "https://aistudio.google.com/docs/deprecations",
    replacementLinkText: "Google's official replacement guidance",
    replacementLinkIsExternal: true,
    explanation:
      "Google automatically routes Gemini 2.5 Pro API requests to gemini-3.8-flash at the same rates.",
  },
};

type GeminiAliasRouteIdentity = {
  id: string;
  modelId: string;
  providerId: string;
};

export function getGeminiAliasArchiveForModel(
  modelId: string,
  providerId: string | null | undefined,
): GeminiAliasArchive | null {
  if (providerId !== "google") return null;
  return GOOGLE_GEMINI_ALIAS_ARCHIVES[modelId] ?? null;
}

/** Archive only the exact Google availability route; other providers stay active. */
export function isArchivedGoogleGeminiAliasRoute(
  route: GeminiAliasRouteIdentity,
): boolean {
  const archive = getGeminiAliasArchiveForModel(route.modelId, route.providerId);
  return archive !== null && route.id === `${archive.modelId}__google`;
}
