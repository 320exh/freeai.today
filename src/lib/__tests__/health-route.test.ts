import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as database from "@/lib/db";

const db = database.getDb();

describe("GET /api/health", () => {
  beforeEach(() => {
    db.prepare("DELETE FROM collector_runs").run();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    db.prepare("DELETE FROM collector_runs").run();
  });

  it("returns a minimal no-store healthy response with the latest successful run age", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-03T12:00:00.000Z"));

    const insert = db.prepare(
      `INSERT INTO collector_runs (id, collector, started_at, finished_at, status, dry_run)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    insert.run("health-old-success", "google", "2026-12-03T11:00:00.000Z", "2026-12-03T11:00:00.000Z", "success", 0);
    insert.run("health-new-partial", "google", "2026-12-03T11:59:00.000Z", "2026-12-03T11:59:00.000Z", "partial", 0);
    insert.run("health-new-dry-run", "google", "2026-12-03T11:59:30.000Z", "2026-12-03T11:59:30.000Z", "success", 1);
    insert.run("health-latest-success", "google", "2026-12-03T11:57:00.000Z", "2026-12-03T11:57:00.000Z", "success", 0);

    const { GET } = await import("@/app/api/health/route");
    const response = await GET(new Request("https://freeai.today/api/health"));

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const body = await response.json();
    expect(body).toEqual({
      ok: true,
      db: "ok",
      lastCollectorSuccessAgeMinutes: 3,
    });
    expect(Object.keys(body).sort()).toEqual(["db", "lastCollectorSuccessAgeMinutes", "ok"]);
  });

  it("reports a healthy database with a null age when no successful collection exists", async () => {
    const { GET } = await import("@/app/api/health/route");

    const response = await GET(new Request("https://freeai.today/api/health"));

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({
      ok: true,
      db: "ok",
      lastCollectorSuccessAgeMinutes: null,
    });
  });

  it("returns 503 without exposing database errors when the database cannot be read", async () => {
    const internalError = new Error("SQLITE_CANTOPEN: C:\\private\\data\\freeai.db");
    vi.spyOn(database, "getDb").mockImplementation(() => {
      throw internalError;
    });
    const { GET } = await import("@/app/api/health/route");

    const response = await GET(new Request("https://freeai.today/api/health"));

    expect(response.status).toBe(503);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const body = await response.json();
    expect(body).toEqual({
      ok: false,
      db: "error",
      lastCollectorSuccessAgeMinutes: null,
    });
    expect(JSON.stringify(body)).not.toContain(internalError.message);
  });
});
