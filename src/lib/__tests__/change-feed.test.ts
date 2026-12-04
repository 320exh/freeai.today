import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CategorizedChange } from "@/lib/intelligence";

const routeMocks = vi.hoisted(() => ({
  getChanges: vi.fn(),
  getCategorizedChanges: vi.fn(),
}));

vi.mock("@/lib/queries", () => ({
  getChanges: routeMocks.getChanges,
}));

vi.mock("@/lib/intelligence", () => ({
  getCategorizedChanges: routeMocks.getCategorizedChanges,
  CHANGE_CATEGORY_META: {
    became_free: { label: "Became free", icon: "new", color: "green" },
    became_paid: { label: "Became paid", icon: "paid", color: "yellow" },
    limit_decreased: { label: "Free limit decreased", icon: "down", color: "orange" },
    limit_increased: { label: "Free limit increased", icon: "up", color: "green" },
    limit_changed: { label: "Free limit changed", icon: "changed", color: "blue" },
    removed: { label: "Removed", icon: "removed", color: "red" },
    restored: { label: "Restored", icon: "restored", color: "green" },
    provider_changed: { label: "Provider changed", icon: "provider", color: "blue" },
  },
}));

import { GET } from "@/app/(app)/changes/feed.xml/route";

const changes: CategorizedChange[] = [
  {
    id: "change-1",
    category: "became_free",
    entityId: "deepseek-r1__openrouter",
    entityName: "DeepSeek <R1> & friends",
    modelId: "deepseek-r1",
    fieldChanged: "status_change",
    oldValue: "paid",
    newValue: "free & available",
    detectedAt: "2026-12-02T10:00:00.000Z",
    verifiedAt: null,
    notes: 'A <note> & "quoted" text',
    sourceUrl: "https://example.com/source",
    scope: "model",
    providerId: "openrouter",
    providerName: "OpenRouter",
  },
  {
    id: "change-2",
    category: "removed",
    entityId: "gemini-flash__google",
    entityName: "Gemini Flash",
    modelId: "gemini-flash",
    fieldChanged: "removed",
    oldValue: "free tier",
    newValue: null,
    detectedAt: "2026-12-01T10:00:00.000Z",
    verifiedAt: null,
    notes: null,
    sourceUrl: null,
    scope: "provider",
    providerId: "google",
    providerName: "Google AI",
  },
];

describe("change Atom feed", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    routeMocks.getChanges.mockReturnValue([]);
    routeMocks.getCategorizedChanges.mockReturnValue(changes);
  });

  it("returns an Atom document with matching model and provider links", async () => {
    const response = GET(new Request("https://freeai.today/changes/feed.xml"));
    const body = await response.text();

    expect(response.headers.get("content-type")).toBe("application/atom+xml; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(body).toContain('<feed xmlns="http://www.w3.org/2005/Atom">');
    expect(body).toContain("<author><name>FreeAI.today</name></author>");
    expect(body).toContain('href="https://freeai.today/models/deepseek-r1"');
    expect(body).toContain('href="https://freeai.today/providers/google"');
    expect(body).toContain("<id>https://freeai.today/changes#change-1</id>");
    expect(routeMocks.getChanges).toHaveBeenCalledWith(200);
  });

  it("escapes titles and notes as XML text", async () => {
    const response = GET(new Request("https://freeai.today/changes/feed.xml"));
    const body = await response.text();

    expect(body).toContain("DeepSeek &lt;R1&gt; &amp; friends: Became free");
    expect(body).toContain("A &lt;note&gt; &amp; &quot;quoted&quot; text");
    expect(body).not.toContain("<note>");
    expect(body).toContain("paid → free &amp; available");
  });

  it("applies the category, provider, and model query filters", async () => {
    const request = new Request(
      "https://freeai.today/changes/feed.xml?cat=became_free&prov=openrouter&model=deepseek-r1",
    );
    const body = await (await GET(request)).text();

    expect(body).toContain("change-1");
    expect(body).not.toContain("change-2");
  });

  it("accepts the long API filter names and returns an empty valid feed for no matches", async () => {
    const request = new Request(
      "https://freeai.today/changes/feed.xml?category=removed&provider=google&model=missing",
    );
    const body = await (await GET(request)).text();

    expect(body).toContain('<feed xmlns="http://www.w3.org/2005/Atom">');
    expect(body).toContain("<updated>1970-01-01T00:00:00.000Z</updated>");
    expect(body).not.toContain("<entry>");
  });

  it("drops entries that do not have a valid Atom timestamp", async () => {
    routeMocks.getCategorizedChanges.mockReturnValue([
      { ...changes[0], detectedAt: "not-a-date" },
    ]);
    const body = await (
      await GET(new Request("https://freeai.today/changes/feed.xml"))
    ).text();

    expect(body).not.toContain("<entry>");
    expect(body).toContain("<updated>1970-01-01T00:00:00.000Z</updated>");
  });
});
