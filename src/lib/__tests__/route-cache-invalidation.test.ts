import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

type TestDb = {
  close: () => void;
  exec: (sql: string) => void;
  prepare: (sql: string) => {
    get: (...params: unknown[]) => Record<string, unknown> | undefined;
    run: (...params: unknown[]) => unknown;
  };
};

type GlobalWithDb = typeof globalThis & { __freeaiDb?: TestDb };

const globalWithDb = globalThis as GlobalWithDb;

describe("cross-process route cache invalidation", () => {
  let originalDb: TestDb | undefined;
  let originalDbPath: string | undefined;
  let directory: string;
  let databasePath: string;
  let connections: TestDb[];

  beforeEach(() => {
    originalDb = globalWithDb.__freeaiDb;
    originalDbPath = process.env.FREEAI_DB_PATH;
    connections = [];
    directory = mkdtempSync(path.join(os.tmpdir(), "freeai-route-cache-"));
    databasePath = path.join(directory, "test.sqlite");
    delete globalWithDb.__freeaiDb;
    process.env.FREEAI_DB_PATH = databasePath;
    vi.resetModules();
  });

  afterEach(() => {
    for (const connection of connections.reverse()) {
      try {
        connection.exec("ROLLBACK");
      } catch {
        // The connection may not have an active transaction.
      }
      connection.close();
    }
    if (originalDb) {
      globalWithDb.__freeaiDb = originalDb;
    } else {
      delete globalWithDb.__freeaiDb;
    }
    if (originalDbPath === undefined) {
      delete process.env.FREEAI_DB_PATH;
    } else {
      process.env.FREEAI_DB_PATH = originalDbPath;
    }
    vi.resetModules();
    rmSync(directory, { recursive: true, force: true });
  });

  it("rebuilds after a second connection commits and performs one version query per call", async () => {
    const { getDb } = await import("@/lib/db");
    const webDb = getDb() as TestDb;
    connections.push(webDb);

    const { ensureSeeded } = await import("@/lib/queries");
    ensureSeeded();

    const { buildFreeAccessRoutes, invalidateRouteCache } = await import("@/lib/intelligence");
    invalidateRouteCache();

    let versionQueries = 0;
    const originalPrepare = webDb.prepare.bind(webDb);
    webDb.prepare = ((sql: string) => {
      if (sql.trim().toLowerCase() === "pragma data_version") versionQueries += 1;
      return originalPrepare(sql);
    }) as typeof webDb.prepare;

    const buildOnce = () => {
      const before = versionQueries;
      const result = buildFreeAccessRoutes();
      expect(versionQueries - before).toBe(1);
      return result;
    };

    const initialRoutes = buildOnce();
    expect(buildOnce()).toBe(initialRoutes);

    const collectorDb = new DatabaseSync(databasePath) as unknown as TestDb;
    connections.push(collectorDb);
    collectorDb.exec("BEGIN IMMEDIATE");
    collectorDb.prepare("INSERT INTO models (id, name) VALUES (?, ?)").run(
      "cache-probe-model",
      "Cache Probe Model",
    );
    collectorDb.prepare("INSERT INTO providers (id, name, category) VALUES (?, ?, ?)").run(
      "cache-probe-provider",
      "Cache Probe Provider",
      "direct_api",
    );
    collectorDb.prepare(
      `INSERT INTO availability (id, model_id, provider_id, access_type, status, is_active)
       VALUES (?, ?, ?, ?, ?, 1)`,
    ).run(
      "cache-probe-route",
      "cache-probe-model",
      "cache-probe-provider",
      "free_tier",
      "available",
    );
    collectorDb.exec("COMMIT");

    const refreshedRoutes = buildOnce();
    expect(refreshedRoutes).not.toBe(initialRoutes);
    expect(refreshedRoutes.some((route) => route.routeId === "cache-probe-route")).toBe(true);
  });
});
