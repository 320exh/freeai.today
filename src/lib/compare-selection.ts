export const MAX_COMPARE_MODELS = 6;

/** Resolve query-string IDs against the loaded catalog and enforce the picker limit. */
export function parseCompareIds(
  value: string | null,
  models: ReadonlyArray<{ id: string }>,
): string[] {
  if (!value) return [];

  const available = new Set(models.map((model) => model.id));
  const selected = new Set<string>();
  for (const part of value.split(",")) {
    const id = part.trim();
    if (!id || !available.has(id)) continue;
    selected.add(id);
    if (selected.size === MAX_COMPARE_MODELS) break;
  }
  return [...selected];
}
