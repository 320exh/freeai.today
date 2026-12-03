import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { backupDatabase, restoreDatabase } from "../../../scripts/db-tools";

type GlobalWithDb = typeof globalThis & { __freeaiDb?: DatabaseSync };
const globalWithDb = globalThis as GlobalWithDb;

describe("SQLite backup and restore tools", () => {
  let originalDb: DatabaseSync | undefined;
  let originalDbPath: string | undefined;
  let directory: string;
  let sourcePath: string;
  let seededModelCount: number;
  let seededProviderCount: number;

  beforeEach(async () => {
    originalDb = globalWithDb.__freeaiDb;
    originalDbPath = process.env.FREEAI_DB_PATH;
    directory = mkdtempSync(path.join(os.tmpdir(), "freeai-db-tools-"));
    sourcePath = path.join(directory, "source.sqlite");
    delete globalWithDb.__freeaiDb;
    process.env.FREEAI_DB_PATH = sourcePath;
    vi.resetModules();

    const { getDb } = await import("@/lib/db");
    const { seedDatabase } = await import("@/lib/seed");
    seedDatabase();

    const db = getDb() as DatabaseSync;
    seededModelCount = Number(db.prepare("SELECT COUNT(*) AS count FROM models").get()?.count);
    seededProviderCount = Number(db.prepare("SELECT COUNT(*) AS count FROM providers").get()?.count);
    db.close();
    delete globalWithDb.__freeaiDb;

    if (originalDbPath === undefined) {
      delete process.env.FREEAI_DB_PATH;
    } else {
      process.env.FREEAI_DB_PATH = originalDbPath;
    }
    vi.resetModules();
  });

  afterEach(() => {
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

  it("creates an integrity-checked snapshot while another connection has an uncommitted write", () => {
    const writer = new DatabaseSync(sourcePath);
    const backupPath = path.join(directory, "during-write.sqlite");
    try {
      writer.exec("BEGIN IMMEDIATE");
      writer
        .prepare("INSERT INTO models (id, name, provider_id) VALUES (?, ?, ?)")
        .run("uncommitted-model", "Uncommitted model", "openrouter");

      expect(backupDatabase(sourcePath, backupPath)).toBe(backupPath);

      const backup = new DatabaseSync(backupPath, { readOnly: true });
      try {
        expect(backup.prepare("PRAGMA integrity_check").get()).toMatchObject({ integrity_check: "ok" });
        expect(backup.prepare("SELECT id FROM models WHERE id = ?").get("uncommitted-model")).toBeUndefined();
        expect(Number(backup.prepare("SELECT COUNT(*) AS count FROM models").get()?.count)).toBe(seededModelCount);
      } finally {
        backup.close();
      }

      writer.exec("COMMIT");
      expect(writer.prepare("SELECT id FROM models WHERE id = ?").get("uncommitted-model")).toBeTruthy();
    } finally {
      try {
        writer.exec("ROLLBACK");
      } catch {
        // The transaction may already be committed.
      }
      writer.close();
    }
  });

  it("round-trips seeded data and requires --force before replacing a target", () => {
    const backupPath = path.join(directory, "seeded-backup.sqlite");
    const targetPath = path.join(directory, "restore-target.sqlite");
    backupDatabase(sourcePath, backupPath);

    const existing = new DatabaseSync(targetPath);
    existing.exec("CREATE TABLE sentinel (value TEXT); INSERT INTO sentinel VALUES ('keep-me')");
    existing.close();

    expect(() => restoreDatabase(backupPath, targetPath)).toThrow(/pass --force/);
    const unchanged = new DatabaseSync(targetPath, { readOnly: true });
    expect(unchanged.prepare("SELECT value FROM sentinel").get()?.value).toBe("keep-me");
    unchanged.close();

    expect(restoreDatabase(backupPath, targetPath, true)).toBe(targetPath);
    const restored = new DatabaseSync(targetPath, { readOnly: true });
    try {
      expect(restored.prepare("PRAGMA integrity_check").get()).toMatchObject({ integrity_check: "ok" });
      expect(Number(restored.prepare("SELECT COUNT(*) AS count FROM models").get()?.count)).toBe(seededModelCount);
      expect(Number(restored.prepare("SELECT COUNT(*) AS count FROM providers").get()?.count)).toBe(seededProviderCount);
      expect(restored.prepare("SELECT name FROM sqlite_master WHERE name = 'sentinel'").get()).toBeUndefined();
    } finally {
      restored.close();
    }
  });

  it("rejects a database with an incompatible schema without creating a restore target", () => {
    const invalidPath = path.join(directory, "wrong-schema.sqlite");
    const targetPath = path.join(directory, "should-not-exist.sqlite");
    const invalid = new DatabaseSync(invalidPath);
    invalid.exec("CREATE TABLE unrelated (value TEXT)");
    invalid.close();

    expect(() => restoreDatabase(invalidPath, targetPath)).toThrow(/schema is incompatible/);
    expect(existsSync(targetPath)).toBe(false);
  });
});
