import type { Collector, CollectorResult, NormalizedModel, RawModelListing, RawPricing } from "./types";

/**
 * Shared orchestration: run a collector's discovery + pricing loop, normalize and
 * validate each record, then hand off to a sink. The collector never touches the
 * database directly — it only exposes `discover` / `fetchPricing` / `normalize` /
 * `validate`. This keeps collectors trivially unit-testable.
 */
export class CollectorOrchestrator {
  constructor(private readonly collector: Collector, private readonly sink: import("./types").CollectorSink) {}

  async run(externalIds?: string[]): Promise<CollectorResult> {
    const listings: RawModelListing[] = externalIds
      ? externalIds.map((id) => ({ externalId: id, displayName: id }))
      : await this.collector.discover();

    const availabilities: CollectorResult["availabilities"] = [];
    const models = new Map<string, NormalizedModel>();

    for (const listing of listings) {
      const raw: RawPricing | null = await this.collector.fetchPricing(listing.externalId);
      if (!raw) continue;

      const normalized = this.collector.normalize(listing.externalId, raw);
      const issues = this.collector.validate(normalized);
      const model: NormalizedModel = {
        id: normalized.modelId,
        name: listing.displayName.trim() || listing.externalId,
        providerId: normalized.providerId,
        family: listing.family,
        version: listing.version,
      };

      await this.sink.upsertModel(model);
      await this.sink.upsertAvailability(normalized, issues);

      models.set(model.id, model);
      availabilities.push(normalized);
    }

    const result: CollectorResult = {
      models: [...models.values()],
      availabilities,
      collectedAt: new Date().toISOString(),
    };
    await this.sink.finish(result);
    return result;
  }
}
