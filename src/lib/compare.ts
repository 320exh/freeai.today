import { queryModels } from "@/lib/queries";

export interface CompareRoute {
  dailyLimit: number | null;
  freeQuotaValue: number | null;
  freeQuotaUnit: string | null;
  freeQuotaPeriod: string | null;
  rateLimitRpm: number | null;
  requiresApiKey: boolean;
  lastVerifiedAt: string | null;
}

export interface CompareModel {
  id: string;
  name: string;
  family: string | null;
  providerId: string;
  contextWindow: number | null;
  codingCapability: number | null;
  visionSupport: boolean;
  reasoningSupport: boolean;
  toolCalling: boolean;
  structuredOutput: boolean;
  isOpenSource: boolean;
  bestAccessType: string | null;
  bestConfidence: string;
  noPaymentMethod: boolean;
  harnessCount: number;
  freeRouteCount: number;
  routes: CompareRoute[];
}

export interface CompareCatalog {
  models: CompareModel[];
  total: number;
}

/** Load the complete free-model catalog with only the fields used by the compare picker. */
export function getCompareCatalog(): CompareCatalog {
  const allModels = queryModels({ sort: "live-first" });
  const models = allModels.map((model): CompareModel => ({
    id: model.id,
    name: model.name,
    family: model.family,
    providerId: model.providerId,
    contextWindow: model.contextWindow,
    codingCapability: model.codingCapability,
    visionSupport: model.visionSupport,
    reasoningSupport: model.reasoningSupport,
    toolCalling: model.toolCalling,
    structuredOutput: model.structuredOutput,
    isOpenSource: model.isOpenSource,
    bestAccessType: model.bestAccessType,
    bestConfidence: model.bestConfidence,
    noPaymentMethod: model.noPaymentMethod,
    harnessCount: model.harnessCount,
    freeRouteCount: model.freeRouteCount,
    routes: model.routes.map(({ availability }) => ({
      dailyLimit: availability.dailyLimit,
      freeQuotaValue: availability.freeQuotaValue,
      freeQuotaUnit: availability.freeQuotaUnit,
      freeQuotaPeriod: availability.freeQuotaPeriod,
      rateLimitRpm: availability.rateLimitRpm,
      requiresApiKey: availability.requiresApiKey,
      lastVerifiedAt: availability.lastVerifiedAt,
    })),
  }));

  return { models, total: allModels.length };
}
