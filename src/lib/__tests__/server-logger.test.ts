import { afterEach, describe, expect, it, vi } from "vitest";
import {
  logServerEvent,
  REQUEST_ID_HEADER,
  withRequestLogging,
} from "@/lib/server-logger";

describe("server request logging", () => {
  afterEach(() => vi.restoreAllMocks());

  it("sets an ID on the response and logs a correlated one-line request record", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    let handlerRequestId: string | null = null;
    const get = withRequestLogging("/api/test", (request: Request) => {
      handlerRequestId = request.headers.get(REQUEST_ID_HEADER);
      return Response.json({ ok: true });
    });

    const response = await get(new Request("https://freeai.today/api/test?q=private-filter"));
    const requestId = response.headers.get(REQUEST_ID_HEADER);
    const record = JSON.parse(String(info.mock.calls[0][0])) as Record<string, unknown>;

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(requestId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(handlerRequestId).toBe(requestId);
    expect(record).toMatchObject({
      level: "info",
      msg: "API request",
      requestId,
      route: "/api/test",
      method: "GET",
      status: 200,
    });
    expect(typeof record.durationMs).toBe("number");
    expect(info.mock.calls[0].join(" ")).not.toContain("private-filter");
  });

  it("preserves a middleware-generated ID instead of accepting a client ID in its place", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const get = withRequestLogging("/api/test", () => Response.json({ ok: true }));
    const response = await get(new Request("https://freeai.today/api/test", {
      headers: { [REQUEST_ID_HEADER]: "middleware-generated-id" },
    }));

    expect(response.headers.get(REQUEST_ID_HEADER)).toBe("middleware-generated-id");
    expect(JSON.parse(String(info.mock.calls[0][0]))).toMatchObject({
      requestId: "middleware-generated-id",
      route: "/api/test",
    });
  });

  it("redacts authorization and cookie values, including nested fields", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    logServerEvent("warn", "redaction check", {
      requestId: "test-id",
      route: "/api/test",
      durationMs: 3,
    }, {
      authorization: "Basic private-password",
      headers: {
        Cookie: "session=private-cookie",
        "set-cookie": "token=private-token",
        accept: "application/json",
      },
    });

    const line = String(warn.mock.calls[0][0]);
    const record = JSON.parse(line) as {
      authorization: string;
      headers: Record<string, string>;
    };
    expect(record.authorization).toBe("[REDACTED]");
    expect(record.headers).toEqual({
      Cookie: "[REDACTED]",
      "set-cookie": "[REDACTED]",
      accept: "application/json",
    });
    expect(line).not.toContain("private-password");
    expect(line).not.toContain("private-cookie");
    expect(line).not.toContain("private-token");
  });
});
