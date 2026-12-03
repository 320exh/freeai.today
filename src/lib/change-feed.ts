import { CHANGE_CATEGORY_META, type CategorizedChange } from "./intelligence";

export interface ChangeFeedFilters {
  category: string | null;
  provider: string | null;
  model: string | null;
}

export function filterChangesForFeed(
  changes: readonly CategorizedChange[],
  filters: ChangeFeedFilters,
): CategorizedChange[] {
  return changes.filter((change) => {
    if (filters.category && change.category !== filters.category) return false;
    if (filters.provider && change.providerId !== filters.provider) return false;
    if (filters.model && change.modelId !== filters.model) return false;
    return true;
  });
}

function escapeXml(value: string): string {
  return value
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function validIsoDate(value: string | null): string | null {
  if (!value) return null;
  const timestamp = new Date(value);
  return Number.isNaN(timestamp.getTime()) ? null : timestamp.toISOString();
}

function entryTimestamp(change: CategorizedChange): string | null {
  return validIsoDate(change.verifiedAt) ?? validIsoDate(change.detectedAt);
}

function entryHref(change: CategorizedChange, origin: string): string {
  const path =
    change.scope === "provider" && change.providerId
      ? `/providers/${encodeURIComponent(change.providerId)}`
      : `/models/${encodeURIComponent(change.modelId)}`;
  return new URL(path, origin).toString();
}

function entrySummary(change: CategorizedChange): string {
  const values = [change.oldValue, change.newValue].filter(
    (value): value is string => value !== null && value.length > 0,
  );
  const details = values.length === 2 ? `${values[0]} → ${values[1]}` : values[0] ?? "";
  return [details, change.notes].filter((value): value is string => Boolean(value)).join("\n\n");
}

export function renderAtomChangeFeed(
  changes: readonly CategorizedChange[],
  siteUrl: string,
): string {
  const origin = new URL(siteUrl).origin;
  const feedUrl = new URL("/changes/feed.xml", origin).toString();
  const changesUrl = new URL("/changes", origin).toString();
  const entries = changes.flatMap((change) => {
    const updated = entryTimestamp(change);
    if (!updated) return [];
    const published = validIsoDate(change.detectedAt) ?? updated;

    const category = CHANGE_CATEGORY_META[change.category];
    const title = `${change.entityName}: ${category.label}`;
    const id = new URL(`/changes#${encodeURIComponent(change.id)}`, origin).toString();
    const link = entryHref(change, origin);
    const summary = entrySummary(change);

    return [
      [
        "  <entry>",
        `    <id>${escapeXml(id)}</id>`,
        `    <title>${escapeXml(title)}</title>`,
        `    <link rel="alternate" type="text/html" href="${escapeXml(link)}" />`,
        `    <published>${published}</published>`,
        `    <updated>${updated}</updated>`,
        `    <category term="${escapeXml(change.category)}" label="${escapeXml(category.label)}" />`,
        `    <summary type="text">${escapeXml(summary)}</summary>`,
        "  </entry>",
      ].join("\n"),
    ];
  });

  const feedUpdated =
    entries.length > 0
      ? changes
          .map(entryTimestamp)
          .filter((value): value is string => value !== null)
          .sort()
          .at(-1) ?? "1970-01-01T00:00:00.000Z"
      : "1970-01-01T00:00:00.000Z";

  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<feed xmlns="http://www.w3.org/2005/Atom">',
    `  <id>${escapeXml(changesUrl)}</id>`,
    "  <title>FreeAI.today Change History</title>",
    `  <updated>${feedUpdated}</updated>`,
    "  <author><name>FreeAI.today</name></author>",
    `  <link rel="self" type="application/atom+xml" href="${escapeXml(feedUrl)}" />`,
    `  <link rel="alternate" type="text/html" href="${escapeXml(changesUrl)}" />`,
    "  <subtitle>Recent categorized changes to free AI model availability.</subtitle>",
    ...entries,
    "</feed>",
    "",
  ].join("\n");
}
