import { describe, it, expect, vi } from "vitest";
import { NextRequest } from "next/server";
import * as queries from "@/lib/queries";
import { getAllModels } from "@/lib/queries";

function modelRequest(id: string): NextRequest {
  return new NextRequest(`https://example.com/api/models/${id}`, { method: "GET" });
}

function ctx(id: string) {
  return { params: Promise.resolve({ id }) };
}

describe("GET /api/models/[id]", () => {
  it("returns 200 with the existing response shape for a valid model", async () => {
    const { GET } = await import("@/app/api/models/[id]/route");
    const id = getAllModels()[0].id;
    const res = await GET(modelRequest(id), ctx(id));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.id).toBe(id);
    expect(Array.isArray(json.routes)).toBe(true);
    expect(typeof json.score).toBe("object");
    expect(json.score).toHaveProperty("total");
    expect(Array.isArray(json.harnessCompat)).toBe(true);
    expect(Array.isArray(json.sources)).toBe(true);
    expect(Array.isArray(json.changes)).toBe(true);
  });

  it("returns 404 for an unknown model", async () => {
    const { GET } = await import("@/app/api/models/[id]/route");
    const res = await GET(modelRequest("this-model-does-not-exist"), ctx("this-model-does-not-exist"));
    expect(res.status).toBe(404);
    const json = await res.json();
    expect(json.error).toBe("Model not found");
  });

  it("returns a generic 500 with a request reference when getModelView throws", async () => {
    const { GET } = await import("@/app/api/models/[id]/route");
    const internalError = new Error("SQLITE_CANTOPEN: C:\\private\\data\\freeai.db");
    const spy = vi.spyOn(queries, "getModelView").mockImplementation(() => {
      throw internalError;
    });
    const logSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const res = await GET(modelRequest("x"), ctx("x"));
      expect(res.status).toBe(500);
      const json = await res.json();
      expect(json.error).toBe("Failed to load model");
      expect(json).not.toHaveProperty("detail");
      expect(JSON.stringify(json)).not.toContain(internalError.message);
      expect(json.requestId).toBe(res.headers.get("x-request-id"));
      expect(json.requestId).toMatch(/^[0-9a-f-]{36}$/i);
      const errorLog = logSpy.mock.calls
        .map(([line]) => JSON.parse(String(line)) as Record<string, unknown>)
        .find((entry) => entry.msg === "Failed to load model");
      expect(errorLog).toMatchObject({
        level: "error",
        requestId: json.requestId,
        route: "/api/models/x",
        error: { name: "Error", message: internalError.message },
      });
      expect(logSpy.mock.calls.some(([line]) => {
        const entry = JSON.parse(String(line)) as Record<string, unknown>;
        return entry.msg === "API request" && entry.requestId === json.requestId &&
          entry.route === "/api/models/[id]" && typeof entry.durationMs === "number";
      })).toBe(true);
    } finally {
      logSpy.mockRestore();
      spy.mockRestore();
    }
  });

  it("does not expose database details from the free-models route", async () => {
    const { GET } = await import("@/app/api/models/free/route");
    const internalError = new Error("SQLITE_CANTOPEN: C:\\private\\data\\freeai.db");
    const querySpy = vi.spyOn(queries, "queryModels").mockImplementation(() => {
      throw internalError;
    });
    const logSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const res = await GET(new Request("https://example.com/api/models/free"));
      expect(res.status).toBe(500);
      const json = await res.json();
      expect(json.error).toBe("Failed to query models");
      expect(json).not.toHaveProperty("detail");
      expect(JSON.stringify(json)).not.toContain(internalError.message);
      expect(json.requestId).toBe(res.headers.get("x-request-id"));
      const errorLog = logSpy.mock.calls
        .map(([line]) => JSON.parse(String(line)) as Record<string, unknown>)
        .find((entry) => entry.msg === "Failed to query models");
      expect(errorLog).toMatchObject({
        level: "error",
        requestId: json.requestId,
        route: "/api/models/free",
        error: { name: "Error", message: internalError.message },
      });
      expect(logSpy.mock.calls.some(([line]) => {
        const entry = JSON.parse(String(line)) as Record<string, unknown>;
        return entry.msg === "API request" && entry.requestId === json.requestId &&
          entry.route === "/api/models/free" && typeof entry.durationMs === "number";
      })).toBe(true);
    } finally {
      logSpy.mockRestore();
      querySpy.mockRestore();
    }
  });
});
