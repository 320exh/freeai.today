export const DEFAULT_SITE_URL = "https://freeai.today";

export function getSiteBaseUrl(): string {
  return (process.env.SITE_URL ?? DEFAULT_SITE_URL).replace(/\/+$/, "");
}

export function absoluteSiteUrl(path: string): string {
  return new URL(path, getSiteBaseUrl()).toString();
}
