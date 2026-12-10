import path from "node:path";
import { getDb } from "../src/lib/db";
import { seedDatabase } from "../src/lib/seed";

const databasePath = process.env.FREEAI_DB_PATH;
const defaultDatabasePath = path.resolve(process.cwd(), "data", "freeai.db");

if (
  !databasePath ||
  databasePath === ":memory:" ||
  path.resolve(databasePath) === defaultDatabasePath ||
  !path.basename(databasePath).startsWith("freeai-e2e-")
) {
  throw new Error(
    "Set FREEAI_DB_PATH to a disposable file named freeai-e2e-*.sqlite before seeding browser-test data.",
  );
}

seedDatabase();
seedModelDetailFixtures();
console.info("Seeded the disposable browser-test database.");

function seedModelDetailFixtures(): void {
  const db = getDb();
  const observedAt = new Date(Date.now() - 60_000).toISOString();
  const freshnessTtlMs = 6 * 60 * 60 * 1000;
  db.prepare(`
    INSERT OR IGNORE INTO availability
      (id, model_id, provider_id, access_type, status, is_active, source_url, source_title,
       source_type, last_verified_at, verification_method, verification_confidence,
       data_origin, collection_mode)
    VALUES ('gemini-2.5-pro__google', 'gemini-2.5-pro', 'google', 'free_tier', 'available', 1,
      'https://ai.google.dev/gemini-api/docs/deprecations', 'Google Gemini API — Deprecations',
      'official_docs', ?, 'e2e_fixture', 'likely', 'seed', 'seed')
  `).run(observedAt);
  const sourceId = "src-openrouter-model-detail-e2e";
  const sourceUrl = "https://openrouter.ai/api/v1/models";
  const sourceTitle = "OpenRouter Models API fixture";
  const fixtures = [
    {
      modelId: "openrouter__nvidia/nemotron-3.5-lightning:free",
      name: "NVIDIA Nemotron 3.5 Lightning fixture",
      exactModelId: "nvidia/nemotron-3.5-lightning:free",
    },
    {
      modelId: "openrouter__plain-model-detail-fixture",
      name: "Plain model detail fixture",
      exactModelId: "plain-model-detail-fixture",
    },
  ];

  const insertModel = db.prepare(
    "INSERT OR IGNORE INTO models (id, name, provider_id) VALUES (?, ?, 'openrouter')",
  );
  const insertAvailability = db.prepare(`
    INSERT OR IGNORE INTO availability
      (id, model_id, provider_id, access_type, status, is_active, source_url, source_title,
       source_type, last_verified_at, verification_method, verification_confidence,
       data_origin, collection_mode)
    VALUES (?, ?, 'openrouter', 'free_through_aggregator', 'available', 1, ?, ?,
      'official_docs', ?, 'e2e_fixture', 'likely', 'live_collector', 'live')
  `);
  const insertEvidence = db.prepare(`
    INSERT OR IGNORE INTO availability_claim_evidence
      (availability_id, claim_key, value_json, source_id, source_url, source_title,
       observed_at, freshness_ttl_ms, confidence)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'likely')
  `);
  const insertSource = db.prepare(`
    INSERT OR IGNORE INTO sources
      (id, url, title, source_type, provider_id, claim_supported, is_verified, reliability)
    VALUES (?, ?, ?, 'official_docs', 'openrouter', 'E2E-only catalog fixture', 0, 'likely')
  `);

  insertSource.run(sourceId, sourceUrl, sourceTitle);
  for (const fixture of fixtures) {
    const availabilityId = `${fixture.modelId}__openrouter`;
    insertModel.run(fixture.modelId, fixture.name);
    insertAvailability.run(
      availabilityId,
      fixture.modelId,
      sourceUrl,
      sourceTitle,
      observedAt,
    );
    db.prepare(
      "INSERT OR IGNORE INTO availability_sources (availability_id, source_id, role) VALUES (?, ?, 'evidence')",
    ).run(availabilityId, sourceId);

    insertEvidence.run(
      availabilityId,
      "catalog_listing",
      JSON.stringify({ exactModelId: fixture.exactModelId, listed: true }),
      sourceId,
      sourceUrl,
      sourceTitle,
      observedAt,
      freshnessTtlMs,
    );
    insertEvidence.run(
      availabilityId,
      "pricing",
      JSON.stringify({
        classification: "zero_cost_inference",
        exactModelId: fixture.exactModelId,
        reportedPrices: { completion: "0", prompt: "0" },
      }),
      sourceId,
      sourceUrl,
      sourceTitle,
      observedAt,
      freshnessTtlMs,
    );
  }
}
