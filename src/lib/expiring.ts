const DAY_MS = 24 * 60 * 60 * 1000;

export const DEFAULT_EXPIRING_DAYS = 14;
export const MAX_EXPIRING_DAYS = 365;

export function parseExpiringDays(value: string | null): number | undefined {
  if (!value || !/^\d{1,3}$/.test(value)) return undefined;
  const days = Number(value);
  return Number.isInteger(days) && days >= 1 && days <= MAX_EXPIRING_DAYS
    ? days
    : undefined;
}

/**
 * Treat date-only expiry values as valid through the end of that UTC calendar
 * day. Timestamp values retain their exact instant.
 */
export function expirationSortValue(expiresAt: string | null | undefined): number {
  const value = expiresAt?.trim();
  if (!value) return Number.POSITIVE_INFINITY;

  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return Number.POSITIVE_INFINITY;

  return /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? timestamp + DAY_MS - 1
    : timestamp;
}

export function compareExpirationDates(
  left: string | null | undefined,
  right: string | null | undefined,
): number {
  const leftValue = expirationSortValue(left);
  const rightValue = expirationSortValue(right);
  if (leftValue === rightValue) return 0;
  return leftValue < rightValue ? -1 : 1;
}

export function isExpiringWithinDays(
  expiresAt: string | null | undefined,
  days: number,
  now: number | Date = Date.now(),
): boolean {
  if (!Number.isInteger(days) || days < 1 || days > MAX_EXPIRING_DAYS) return false;

  const expiration = expirationSortValue(expiresAt);
  const nowMs = now instanceof Date ? now.getTime() : now;
  if (!Number.isFinite(expiration) || !Number.isFinite(nowMs) || expiration < nowMs) {
    return false;
  }

  const currentDay = new Date(nowMs);
  const startOfToday = Date.UTC(
    currentDay.getUTCFullYear(),
    currentDay.getUTCMonth(),
    currentDay.getUTCDate(),
  );
  const endOfWindow = startOfToday + (days + 1) * DAY_MS - 1;
  return expiration <= endOfWindow;
}
