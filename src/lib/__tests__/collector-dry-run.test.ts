import { describe, expect, it } from "vitest";
import { databaseBooleanMatches } from "@/lib/collectors/run";

describe("collector dry-run SQLite boolean comparisons", () => {
  it("treats SQLite integer booleans as equivalent to normalized JavaScript booleans", () => {
    expect(databaseBooleanMatches(0, false)).toBe(true);
    expect(databaseBooleanMatches(1, true)).toBe(true);
    expect(databaseBooleanMatches(BigInt(0), false)).toBe(true);
    expect(databaseBooleanMatches(false, false)).toBe(true);
    expect(databaseBooleanMatches(1, false)).toBe(false);
    expect(databaseBooleanMatches(0, true)).toBe(false);
  });
});
