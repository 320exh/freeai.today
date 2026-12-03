export type QuickSearchType = "model" | "provider" | "harness";

export interface QuickSearchEntry {
  id: string;
  name: string;
  type: QuickSearchType;
}

export interface QuickSearchResult extends QuickSearchEntry {
  href: string;
}

export const QUICK_SEARCH_GROUPS: { type: QuickSearchType; label: string }[] = [
  { type: "model", label: "Models" },
  { type: "provider", label: "Providers" },
  { type: "harness", label: "Harnesses" },
];

const HREF_PREFIX: Record<QuickSearchType, string> = {
  model: "/models/",
  provider: "/providers/",
  harness: "/harnesses/",
};

function normalize(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

function matchRank(entry: QuickSearchEntry, query: string): number | null {
  const name = normalize(entry.name);
  const id = normalize(entry.id);

  if (name === query || id === query) return 0;
  if (name.startsWith(query)) return 1;
  if (id.startsWith(query)) return 2;
  if (name.includes(query)) return 3;
  if (id.includes(query)) return 4;
  return null;
}

/** Match names and IDs, ranked by relevance and returned in entity-type groups. */
export function searchQuickSearch(
  entries: QuickSearchEntry[],
  value: string,
  limitPerGroup = 8,
): QuickSearchResult[] {
  const query = normalize(value.trim());
  if (!query) return [];

  return QUICK_SEARCH_GROUPS.flatMap(({ type }) =>
    entries
      .filter((entry) => entry.type === type)
      .map((entry) => ({ entry, rank: matchRank(entry, query) }))
      .filter((match): match is { entry: QuickSearchEntry; rank: number } => match.rank !== null)
      .sort((a, b) =>
        a.rank - b.rank ||
        a.entry.name.localeCompare(b.entry.name) ||
        a.entry.id.localeCompare(b.entry.id),
      )
      .slice(0, limitPerGroup)
      .map(({ entry }) => ({
        ...entry,
        href: `${HREF_PREFIX[entry.type]}${encodeURIComponent(entry.id)}`,
      })),
  );
}
