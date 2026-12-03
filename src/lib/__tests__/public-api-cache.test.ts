import { describe, expect, it } from "vitest";
import {
  PUBLIC_API_CACHE_CONTROL,
  withPublicApiCache,
} from "@/lib/public-api-cache";

describe("public API HTTP caching", () => {
  it("adds a weak body ETag and app-level cache policy to successful GET responses", async () => {
    const response = await withPublicApiCache(
      new Request("https://freeai.today/api/models/free"),
      Response.json({ models: ["example"] }),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe(PUBLIC_API_CACHE_CONTROL);
    expect(response.headers.get("ETag")).toMatch(/^W\/"[A-Za-z0-9_-]+"$/);
    expect(await response.json()).toEqual({ models: ["example"] });
  });

  it("returns 304 for a matching weak or strong If-None-Match validator", async () => {
    const body = { models: ["example"] };
    const first = await withPublicApiCache(
      new Request("https://freeai.today/api/models/free"),
      Response.json(body),
    );
    const etag = first.headers.get("ETag")!;

    const weakMatch = await withPublicApiCache(
      new Request("https://freeai.today/api/models/free", {
        headers: { "If-None-Match": etag },
      }),
      Response.json(body),
    );
    expect(weakMatch.status).toBe(304);
    expect(weakMatch.headers.get("ETag")).toBe(etag);
    expect(weakMatch.headers.get("Cache-Control")).toBe(PUBLIC_API_CACHE_CONTROL);
    expect(await weakMatch.text()).toBe("");

    const strongMatch = await withPublicApiCache(
      new Request("https://freeai.today/api/models/free", {
        headers: { "If-None-Match": etag.replace(/^W\//, "") },
      }),
      Response.json(body),
    );
    expect(strongMatch.status).toBe(304);
  });

  it("does not publicly cache errors or other request methods", async () => {
    const notFound = await withPublicApiCache(
      new Request("https://freeai.today/api/models/missing"),
      Response.json({ error: "not found" }, { status: 404 }),
    );
    expect(notFound.status).toBe(404);
    expect(notFound.headers.get("Cache-Control")).toBeNull();
    expect(notFound.headers.get("ETag")).toBeNull();

    const post = await withPublicApiCache(
      new Request("https://freeai.today/api/changes", { method: "POST" }),
      Response.json({ ok: true }),
    );
    expect(post.headers.get("Cache-Control")).toBeNull();
    expect(post.headers.get("ETag")).toBeNull();
  });
});
