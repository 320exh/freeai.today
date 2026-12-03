import { FRESHNESS_LABELS } from "@/lib/format";
import { getHarness, getModelView, getProvider } from "@/lib/queries";

export interface SocialImageData {
  entityType: string;
  title: string;
  detail: string;
}

export function getModelSocialImageData(id: string): SocialImageData {
  const model = getModelView(id);
  if (!model) {
    return {
      entityType: "AI Model",
      title: "Model not found",
      detail: "No tracked free-route data",
    };
  }

  return {
    entityType: "AI Model",
    title: model.name,
    detail: model.routes.length > 0
      ? `Best-route freshness · ${FRESHNESS_LABELS[model.bestFreshness]}`
      : "Best-route freshness unavailable · No tracked free route",
  };
}

export function getProviderSocialImageData(id: string): SocialImageData {
  const provider = getProvider(id);
  return {
    entityType: "AI Provider",
    title: provider?.name ?? "Provider not found",
    detail: provider
      ? "Free-model access, limits, and signup details"
      : "No provider details available",
  };
}

export function getHarnessSocialImageData(id: string): SocialImageData {
  const harness = getHarness(id);
  return {
    entityType: "Coding Harness",
    title: harness?.name ?? "Harness not found",
    detail: harness
      ? "Compatibility and setup details for free AI models"
      : "No harness details available",
  };
}
