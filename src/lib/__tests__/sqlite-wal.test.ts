import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

describe("file-backed SQLite connections", () => {
  let originalDb: TestDb | undefined;
  let originalDbPath: string | undefined;
  let directory: string;
  let databasePath: string;
  let connections: TestDb[];

  beforeEach(() => {
    originalDb = globalWithDb.__freeaiDb;
    originalDbPath = process.env.FREEAI_DB_PATH;
    connections = [];
    directory = mkdtempSync(path.join(os.tmpdir(), "freeai-sqlite-wal-"));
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

  it("sets WAL mode and a 5-second busy timeout on each app connection", async () => {
    const { getDb } = await import("@/lib/db");
    const webDb = getDb() as TestDb;
    connections.push(webDb);

    // A second connection simulates the separate collector process, which uses the same
    // connection factory but has its own process-local singleton.
    delete globalWithDb.__freeaiDb;
    const collectorDb = getDb() as TestDb;
    connections.push(collectorDb);

    for (const db of [webDb, collectorDb]) {
      expect(db.prepare("PRAGMA journal_mode").get()).toMatchObject({ journal_mode: "wal" });
      expect(db.prepare("PRAGMA busy_timeout").get()).toMatchObject({ timeout: 5_000 });
    }

    webDb.exec("CREATE TABLE wal_probe (value TEXT NOT NULL)");
    collectorDb.exec("BEGIN");
    expect(collectorDb.prepare("SELECT COUNT(*) AS count FROM wal_probe").get()?.count).toBe(0);

    webDb.exec("BEGIN IMMEDIATE");
    webDb.prepare("INSERT INTO wal_probe (value) VALUES (?)").run("committed");
    expect(() => webDb.exec("COMMIT")).not.toThrow();

    // The active reader keeps its original snapshot while the writer commits.
    expect(collectorDb.prepare("SELECT COUNT(*) AS count FROM wal_probe").get()?.count).toBe(0);
    collectorDb.exec("COMMIT");
    expect(collectorDb.prepare("SELECT COUNT(*) AS count FROM wal_probe").get()?.count).toBe(1);
  });
});
