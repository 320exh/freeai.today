export const GEMINI_EVIDENCE_MODEL_IDS = [
  "gemini-2.5-flash",
  "gemini-2.5-flash-lite",
  "gemini-2.5-pro",
  "gemini-3.1-flash-lite",
  "gemini-3.5-flash",
  "gemini-3.5-flash-lite",
  "gemini-3.6-flash",
  "gemini-3.7-flash",
  "gemini-3.8-flash",
] as const;

export const GEMINI_CLAIM_TTL_MS = 6 * 60 * 60 * 1000;

export type GeminiLifecycleStatus =
  | "current"
  | "current_restricted"
  | "scheduled_shutdown"
  | "deprecated_alias"
  | "shutdown"
  | "unknown";

export interface GeminiPricingEvidence {
  status: "free" | "paid" | "unknown";
  pricingModelId: string | null;
  basis: "exact_id" | "documented_alias" | null;
  input: string | null;
  output: string | null;
}

export interface GeminiLifecycleEvidence {
  status: GeminiLifecycleStatus;
  replacementModelId: string | null;
  shutdownDate: string | null;
  accessRestriction: string | null;
}

export interface GeminiOfficialEvidence {
  exactModelId: string;
  apiCatalogListed: boolean;
  publicDocsMentioned: boolean;
  evaluatedClaims: {
    catalogListing: boolean;
    pricing: boolean;
    lifecycle: boolean;
  };
  pricing: GeminiPricingEvidence;
  lifecycle: GeminiLifecycleEvidence;
}

export interface GeminiOfficialEvidenceResult {
  evidenceByModelId: Map<string, GeminiOfficialEvidence>;
  incompleteModelIds: string[];
  unconfirmedModelIds: string[];
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function countKnownModelIds(text: string): number {
  return GEMINI_EVIDENCE_MODEL_IDS.filter((modelId) =>
    new RegExp(`(?<![A-Za-z0-9_.-])${escapeRegex(modelId)}(?![A-Za-z0-9_.-])`).test(text),
  ).length;
}

function isUsableModelsDocument(text: string | null): text is string {
  return !!text &&
    text.length >= 200 &&
    countKnownModelIds(text) >= 2 &&
    /\bmodels?\b/i.test(text);
}

function isUsablePricingDocument(text: string | null): text is string {
  return !!text &&
    text.length >= 200 &&
    countKnownModelIds(text) >= 2 &&
    /\bpricing\b/i.test(text) &&
    /\bInput price\b/i.test(text) &&
    /\bOutput price\b/i.test(text);
}

function isUsableDeprecationsDocument(text: string | null): text is string {
  return !!text &&
    text.length >= 200 &&
    countKnownModelIds(text) >= 2 &&
    /\b(?:deprecat|shut.?down|replacement|automatically rout)/i.test(text);
}

function modelIdEntryContext(text: string, modelId: string): string {
  const expression = new RegExp(
    `(?<![A-Za-z0-9_.-])${escapeRegex(modelId)}(?![A-Za-z0-9_.-])`,
  );
  const lines = text.split(/\r?\n/);
  const lineIndex = lines.findIndex((line) => expression.test(line));
  if (lineIndex < 0) return "";

  let activeTableStart = -1;
  for (let index = 0; index <= lineIndex; index++) {
    if (lines[index].includes("{% table %}")) activeTableStart = index;
    if (lines[index].includes("{% /table %}")) activeTableStart = -1;
  }
  if (activeTableStart >= 0) {
    let start = activeTableStart + 1;
    let end = lines.length;
    for (let index = activeTableStart + 1; index < lineIndex; index++) {
      if (lines[index].trim() === "---") start = index + 1;
    }
    for (let index = lineIndex + 1; index < lines.length; index++) {
      if (lines[index].includes("{% /table %}")) {
        end = index;
        break;
      }
      if (lines[index].trim() === "---") {
        end = index;
        break;
      }
    }
    return lines.slice(start, end).join("\n");
  }

  // Official docs use both one-line table rows and wrapped prose/bullets.
  // Collect only the current model entry so a neighboring model's lifecycle
  // wording or redirect rates cannot leak into this exact ID's claim.
  if (lines[lineIndex].trimStart().startsWith("|")) return lines[lineIndex];
  let start = lineIndex;
  while (
    start > 0 &&
    lines[start - 1].trim() &&
    !/^#{1,6}\s/.test(lines[start - 1]) &&
    !/^\s*(?:[-*]\s|---\s*$)/.test(lines[start - 1])
  ) {
    start--;
  }
  let end = lineIndex;
  while (
    end + 1 < lines.length &&
    lines[end + 1].trim() &&
    !/^#{1,6}\s/.test(lines[end + 1]) &&
    !/^\s*(?:[-*]\s|---\s*$)/.test(lines[end + 1])
  ) {
    end++;
  }
  return lines.slice(start, end + 1).join("\n");
}

function findApiAlias(
  deprecationsMarkdown: string,
  modelId: string,
): { replacementModelId: string; ratesExplicit: boolean } | null {
  const context = modelIdEntryContext(deprecationsMarkdown, modelId);
  if (!context) return null;
  const exactId = new RegExp(
    `(?<![A-Za-z0-9_.-])${escapeRegex(modelId)}(?![A-Za-z0-9_.-])`,
    "g",
  );
  let occurrence: RegExpExecArray | null;
  while ((occurrence = exactId.exec(context)) !== null) {
    const afterExactId = context.slice(occurrence.index + modelId.length);
    const route = /automatically\s+rout(?:e|es|ed|ing)[\s\S]{0,300}?`?(gemini-[a-z0-9.-]+)`?/i.exec(afterExactId);
    const replacementModelId = route?.[1];
    if (!route || !replacementModelId || replacementModelId === modelId) continue;
    const routeContext = afterExactId.slice(route.index, route.index + 500);

    return {
      replacementModelId,
      ratesExplicit:
        /\b(?:at|using)\s+(?:the\s+)?(?:same\s+)?(?:replacement\s+)?rates?\b/i.test(routeContext) ||
        /\bat\s+\[[^\]]+\brates?\]/i.test(routeContext) ||
        /\bcharged\s+at\s+the\s+same\s+rate\b/i.test(routeContext),
    };
  }
  return null;
}

function shutdownDateFromDeprecations(
  deprecationsMarkdown: string,
  modelId: string,
): string | null {
  const context = modelIdEntryContext(deprecationsMarkdown, modelId);
  if (!context) return null;
  if (/no shutdown date announced/i.test(context)) return null;
  const dates = context.match(
    /\b(?:January|February|March|April|May|June|July|August|September|October|November|December) \d{1,2}, \d{4}\b/g,
  );
  // The deprecation table puts the shutdown date after the release/deprecation
  // dates. A date alone never establishes that the endpoint has shut down.
  return dates?.at(-1) ?? null;
}

export function parseGeminiLifecycle(
  modelId: string,
  modelsMarkdown: string,
  deprecationsMarkdown: string,
  now = new Date(),
): GeminiLifecycleEvidence {
  const modelContext = modelIdEntryContext(modelsMarkdown, modelId);
  const deprecationContext = modelIdEntryContext(deprecationsMarkdown, modelId);
  const alias = findApiAlias(deprecationsMarkdown, modelId);

  // Google explicitly says requests to these old IDs continue through an
  // automatic route. A deprecated alias is therefore not treated as shut down.
  if (alias) {
    return {
      status: "deprecated_alias",
      replacementModelId: alias.replacementModelId,
      shutdownDate: shutdownDateFromDeprecations(deprecationsMarkdown, modelId),
      accessRestriction: null,
    };
  }

  const combined = `${modelContext}\n${deprecationContext}`;
  const restriction =
    /prior Gemini 2\.5 model usage|actively used (?:them|the model) in the past|users who have actively used|only (?:available|accessible) to (?:previous|prior) users/i.test(combined)
      ? "Access is limited to users with prior Gemini 2.5 model usage."
      : null;
  if (restriction && /not deprecated|remains available through the API|continue to be served/i.test(combined)) {
    return {
      status: "current_restricted",
      replacementModelId: null,
      shutdownDate: null,
      accessRestriction: restriction,
    };
  }

  const explicitlyShutdown =
    /\(Shut down\)|shut down|endpoint is no longer available|completely turned off/i.test(combined);
  if (explicitlyShutdown) {
    return {
      status: "shutdown",
      replacementModelId: null,
      shutdownDate: shutdownDateFromDeprecations(deprecationsMarkdown, modelId),
      accessRestriction: null,
    };
  }

  const shutdownDate = shutdownDateFromDeprecations(deprecationsMarkdown, modelId);
  if (shutdownDate && Date.parse(shutdownDate) > now.getTime()) {
    const replacementModelId =
      deprecationContext.match(/`(gemini-[a-z0-9.-]+)`/gi)
        ?.map((match) => match.slice(1, -1))
        .find((candidate) => candidate !== modelId) ?? null;
    return {
      status: "scheduled_shutdown",
      replacementModelId,
      shutdownDate,
      accessRestriction: null,
    };
  }

  if (shutdownDate && Date.parse(shutdownDate) <= now.getTime()) {
    return {
      status: "unknown",
      replacementModelId: null,
      shutdownDate,
      accessRestriction: null,
    };
  }

  if (hasGeminiModelId(modelsMarkdown, modelId)) {
    return {
      status: "current",
      replacementModelId: null,
      shutdownDate,
      accessRestriction: null,
    };
  }

  return {
    status: "unknown",
    replacementModelId: null,
    shutdownDate,
    accessRestriction: null,
  };
}

function pricingSection(markdown: string, modelId: string): string {
  const expression = new RegExp(
    `(?<![A-Za-z0-9_.-])${escapeRegex(modelId)}(?![A-Za-z0-9_.-])`,
  );
  const match = expression.exec(markdown);
  if (!match) return "";
  const headingPattern = /^#{1,4}\s+.+$/gm;
  let headingStart = -1;
  let nextHeading = -1;
  for (const heading of markdown.matchAll(headingPattern)) {
    const index = heading.index ?? 0;
    if (index <= match.index) headingStart = index;
    else {
      nextHeading = index;
      break;
    }
  }
  if (headingStart < 0) return "";
  return markdown.slice(headingStart, nextHeading < 0 ? undefined : nextHeading);
}

function standardPriceValue(section: string, label: string): string | null {
  const standardTab = section.indexOf('{% tab title="Standard" %}');
  const standardEnd = standardTab < 0 ? -1 : section.indexOf("{% /tab %}", standardTab);
  const standard = standardTab >= 0
    ? section.slice(standardTab, standardEnd < 0 ? undefined : standardEnd)
    : section;
  const lines = standard.split(/\r?\n/);
  const rowIndex = lines.findIndex((line) => line.trim().startsWith(`* ${label}`));
  if (rowIndex < 0) return null;

  for (let index = rowIndex + 1; index < lines.length; index++) {
    const value = lines[index].trim();
    if (!value || value === "---" || !value.startsWith("* ")) continue;
    return value.slice(2).trim();
  }
  return null;
}

function recognizedPriceValue(value: string): boolean {
  return /\bfree of charge\b|\bnot available\b|\bunavailable\b|\bnot offered\b|\$|(?:USD|EUR|GBP)\s*[\d.]+|[\d.]+\s*(?:USD|EUR|GBP)\b/i.test(value);
}

function parseExactPricing(markdown: string, modelId: string): GeminiPricingEvidence {
  const section = pricingSection(markdown, modelId);
  if (!section) {
    return { status: "unknown", pricingModelId: null, basis: null, input: null, output: null };
  }

  const input = standardPriceValue(section, "Input price");
  const output = standardPriceValue(section, "Output price");
  if (input == null || output == null) {
    return { status: "unknown", pricingModelId: modelId, basis: "exact_id", input, output };
  }
  if (!recognizedPriceValue(input) || !recognizedPriceValue(output)) {
    return { status: "unknown", pricingModelId: modelId, basis: "exact_id", input, output };
  }
  const isFree = /free of charge/i.test(input) && /free of charge/i.test(output);
  const isPaid =
    !/free of charge/i.test(input) &&
    !/free of charge/i.test(output) &&
    !/not available/i.test(input) &&
    !/not available/i.test(output);

  return {
    status: isFree ? "free" : isPaid ? "paid" : "unknown",
    pricingModelId: modelId,
    basis: "exact_id",
    input,
    output,
  };
}

function parseGeminiPricingClaim(
  modelId: string,
  pricingMarkdown: string | null,
  deprecationsMarkdown: string | null,
): { pricing: GeminiPricingEvidence; evaluated: boolean } {
  if (!pricingMarkdown) {
    return {
      pricing: { status: "unknown", pricingModelId: null, basis: null, input: null, output: null },
      evaluated: false,
    };
  }

  const direct = parseExactPricing(pricingMarkdown, modelId);
  const exactSectionPresent = pricingSection(pricingMarkdown, modelId) !== "";
  const directValuesEvaluated =
    direct.input != null &&
    direct.output != null &&
    recognizedPriceValue(direct.input) &&
    recognizedPriceValue(direct.output);
  if (direct.status !== "unknown") return { pricing: direct, evaluated: true };

  const alias = deprecationsMarkdown
    ? findApiAlias(deprecationsMarkdown, modelId)
    : null;
  if (alias?.ratesExplicit) {
    const replacementSectionPresent =
      pricingSection(pricingMarkdown, alias.replacementModelId) !== "";
    const replacement = parseExactPricing(pricingMarkdown, alias.replacementModelId);
    const replacementValuesEvaluated =
      replacement.input != null &&
      replacement.output != null &&
      recognizedPriceValue(replacement.input) &&
      recognizedPriceValue(replacement.output);
    if (replacement.status !== "unknown") {
      return {
        pricing: { ...replacement, basis: "documented_alias" },
        evaluated: true,
      };
    }
    if (replacementValuesEvaluated) {
      return {
        pricing: {
          ...replacement,
          basis: "documented_alias",
        },
        evaluated: true,
      };
    }
    if (replacementSectionPresent) {
      return { pricing: direct, evaluated: false };
    }
  }

  // Absence of an exact-ID price is meaningful only when both documents were
  // fetched and have enough structure to evaluate the pricing and any
  // explicitly documented replacement-rate rule.
  if (!directValuesEvaluated) {
    return {
      pricing: direct,
      evaluated: !exactSectionPresent &&
        isUsablePricingDocument(pricingMarkdown) &&
        isUsableDeprecationsDocument(deprecationsMarkdown),
    };
  }
  return { pricing: direct, evaluated: true };
}

export function parseGeminiPricing(
  modelId: string,
  pricingMarkdown: string,
  deprecationsMarkdown: string,
): GeminiPricingEvidence {
  return parseGeminiPricingClaim(modelId, pricingMarkdown, deprecationsMarkdown).pricing;
}

export function buildGeminiOfficialEvidence(input: {
  modelIds: readonly string[];
  apiCatalogIds: ReadonlySet<string>;
  modelsMarkdown: string | null;
  pricingMarkdown: string | null;
  deprecationsMarkdown: string | null;
  catalogEvaluated?: boolean;
  now?: Date;
}): GeminiOfficialEvidenceResult {
  const evidenceByModelId = new Map<string, GeminiOfficialEvidence>();
  const incompleteModelIds: string[] = [];
  const unconfirmedModelIds: string[] = [];
  const now = input.now ?? new Date();
  const modelsUsable = isUsableModelsDocument(input.modelsMarkdown);
  const deprecationsUsable = isUsableDeprecationsDocument(input.deprecationsMarkdown);

  for (const exactModelId of input.modelIds) {
    const lifecycle = parseGeminiLifecycle(
      exactModelId,
      input.modelsMarkdown ?? "",
      input.deprecationsMarkdown ?? "",
      now,
    );
    const pricingClaim = parseGeminiPricingClaim(
      exactModelId,
      input.pricingMarkdown,
      input.deprecationsMarkdown,
    );
    const evaluatedClaims = {
      catalogListing: input.catalogEvaluated ?? true,
      pricing: pricingClaim.evaluated,
      lifecycle: modelsUsable && deprecationsUsable,
    };
    evidenceByModelId.set(exactModelId, {
      exactModelId,
      apiCatalogListed: input.apiCatalogIds.has(exactModelId),
      publicDocsMentioned: hasGeminiModelId(input.modelsMarkdown ?? "", exactModelId),
      evaluatedClaims,
      pricing: pricingClaim.pricing,
      lifecycle,
    });
    if (!evaluatedClaims.catalogListing || !evaluatedClaims.pricing || !evaluatedClaims.lifecycle) {
      incompleteModelIds.push(exactModelId);
    }
    if (lifecycle.status === "unknown" || pricingClaim.pricing.status === "unknown") {
      unconfirmedModelIds.push(exactModelId);
    }
  }

  return { evidenceByModelId, incompleteModelIds, unconfirmedModelIds };
}

export function formatGeminiLifecycle(value: unknown): string {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "Lifecycle unknown";
  const lifecycle = value as Partial<GeminiLifecycleEvidence>;
  switch (lifecycle.status) {
    case "current":
      return "Current model";
    case "current_restricted":
      return lifecycle.accessRestriction ?? "Current model with restricted access";
    case "scheduled_shutdown":
      return `Current; earliest possible shutdown${lifecycle.shutdownDate ? `: ${lifecycle.shutdownDate}` : ""}`;
    case "deprecated_alias":
      return `Deprecated API alias${lifecycle.replacementModelId ? ` → ${lifecycle.replacementModelId}` : ""} (API requests auto-route; not a shutdown observation)`;
    case "shutdown":
      return "Shut down; no longer served";
    default:
      return "Lifecycle unknown";
  }
}

export function formatGeminiPricing(value: unknown): string {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "Published pricing unknown";
  const pricing = value as Partial<GeminiPricingEvidence>;
  const classification = (value as Record<string, unknown>).classification;
  const publishedFreeTier = (value as Record<string, unknown>).publishedFreeTier === true;
  if (pricing.status !== "free" && classification !== "free_tier" &&
      classification !== "free_tier_via_redirect" && !publishedFreeTier) {
    return classification === "paid"
      ? "Published pricing is not free of charge"
      : "Published pricing unknown";
  }
  if (pricing.basis === "documented_alias" || classification === "free_tier_via_redirect") {
    return `Free tier via documented replacement rates${pricing.pricingModelId ? ` (${pricing.pricingModelId})` : ""}`;
  }
  return "Free tier published for this exact model ID";
}

export function parseGeminiPublicCatalogListing(markdown: string, modelId: string): boolean {
  return hasGeminiModelId(markdown, modelId);
}

export function isGeminiLifecycleServed(lifecycle: GeminiLifecycleEvidence): boolean {
  return lifecycle.status === "current" ||
    lifecycle.status === "current_restricted" ||
    lifecycle.status === "scheduled_shutdown" ||
    lifecycle.status === "deprecated_alias";
}

export function isGeminiLifecycleExplicitlyShutdown(lifecycle: GeminiLifecycleEvidence): boolean {
  return lifecycle.status === "shutdown";
}

export function hasGeminiModelId(markdown: string, modelId: string): boolean {
  return new RegExp(`(?<![A-Za-z0-9_.-])${escapeRegex(modelId)}(?![A-Za-z0-9_.-])`).test(markdown);
}
