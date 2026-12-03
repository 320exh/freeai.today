export const REGISTERED_COLLECTORS = [
  { id: "openrouter", name: "OpenRouter" },
  { id: "google", name: "Google AI (Gemini)" },
  { id: "groq", name: "Groq" },
  { id: "sambanova", name: "SambaNova Cloud" },
] as const;

export type RegisteredCollectorId = (typeof REGISTERED_COLLECTORS)[number]["id"];
