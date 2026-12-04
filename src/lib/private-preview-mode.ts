import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { extractBasicAuth } from "./basic-auth";

export function isPreviewPasscodeConfigured(): boolean {
  return Boolean(process.env.PREVIEW_PASSCODE);
}

export function verifyPreviewBasicAuth(authHeader: string | null): boolean {
  const credentials = extractBasicAuth(authHeader);
  const expectedPasscode = process.env.PREVIEW_PASSCODE;
  if (!credentials || credentials.username !== "preview" || !expectedPasscode) return false;

  const supplied = Buffer.from(credentials.password, "utf8");
  const expected = Buffer.from(expectedPasscode, "utf8");
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

export function safePreviewReturnTo(value: string | null, origin: string): string {
  if (!value || !value.startsWith("/") || value.startsWith("//")) return "/dashboard";

  try {
    const target = new URL(value, origin);
    if (target.origin !== origin) return "/dashboard";
    if (target.pathname === "/" && target.searchParams.get("preview") === "unlock") return "/dashboard";
    return target.pathname === "/" ? "/dashboard" : `${target.pathname}${target.search}`;
  } catch {
    return "/dashboard";
  }
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

export function constructionPage(returnTo: string): Response {
  const form = `<form action="/" method="get">
    <input type="hidden" name="preview" value="unlock">
    <input type="hidden" name="returnTo" value="${escapeHtml(returnTo)}">
    <button type="submit">Preview the site</button>
  </form>`;

  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="robots" content="noindex, nofollow">
    <meta name="color-scheme" content="light dark">
    <title>FreeAI.today — Under construction</title>
    <style>
      /* Mirrors the almanac/ledger tokens in src/app/globals.css (self-contained: no app CSS loads here). */
      :root {
        color-scheme: light;
        --bg: #f4f2ec; --fg: #191814; --fg-dim: #55524a; --fg-mute: #6b675e; --border: #dcd8cc;
        --ink: #191814; --ink-contrast: #fdfcf8; --mark: #e2f04b; --mark-ink: #191814;
        --sans: ui-sans-serif, system-ui, "Segoe UI Variable Text", "Segoe UI", -apple-system, BlinkMacSystemFont, Roboto, Arial, sans-serif;
        --display: "Iowan Old Style", "Charter", "Bitstream Charter", "Sitka Heading", Cambria, Georgia, serif;
        --mono: ui-monospace, "Cascadia Mono", "SF Mono", Menlo, Consolas, monospace;
      }
      @media (prefers-color-scheme: dark) {
        :root {
          color-scheme: dark;
          --bg: #131311; --fg: #ecebe3; --fg-dim: #aaa799; --fg-mute: #9b978a; --border: #2d2c27;
          --ink: #ecebe3; --ink-contrast: #131311; --mark: #d9ee3f; --mark-ink: #131311;
        }
      }
      * { box-sizing: border-box; }
      html { background: var(--bg); color: var(--fg); font-family: var(--sans); -webkit-text-size-adjust: 100%; }
      body { min-height: 100vh; min-height: 100dvh; margin: 0; display: flex; flex-direction: column; -webkit-font-smoothing: antialiased; }
      ::selection { background: var(--mark); color: var(--mark-ink); }
      .frame { width: 100%; max-width: 1400px; margin: 0 auto; padding: 0 24px; }
      header { border-bottom: 1px solid var(--border); }
      header .frame { height: 56px; display: flex; align-items: center; justify-content: space-between; gap: 16px; }
      .wordmark { display: inline-flex; align-items: center; white-space: nowrap; font-family: var(--display); font-weight: 600; font-size: 19px; letter-spacing: -0.02em; line-height: 1; }
      .today { display: inline-flex; align-items: center; font-family: var(--mono); font-size: 0.42em; font-weight: 500; letter-spacing: 0; line-height: 1; background: var(--mark); color: var(--mark-ink); padding: 0.05em 0.25em; margin-left: 0.16em; transform: translateY(0.08em); }
      .eyebrow { font-family: var(--mono); font-size: 11px; font-weight: 500; letter-spacing: 0.08em; text-transform: uppercase; color: var(--fg-mute); }
      main { flex: 1; display: flex; align-items: center; }
      main .frame { padding-top: 64px; padding-bottom: 64px; }
      .sheet { max-width: 640px; border-top: 1px solid var(--ink); padding-top: 20px; }
      h1 { margin: 16px 0 14px; font-family: var(--display); font-weight: 600; font-size: clamp(2.5rem, 9vw, 4.25rem); line-height: 1.02; letter-spacing: -0.025em; }
      .hero-wordmark { font-size: inherit; letter-spacing: inherit; }
      p { margin: 0 0 28px; max-width: 46ch; color: var(--fg-dim); font-size: 16px; line-height: 1.6; }
      form { margin: 0; }
      form button { display: inline-flex; align-items: center; min-height: 40px; padding: 8px 16px; border: 1px solid var(--ink); border-radius: 4px; background: var(--ink); color: var(--ink-contrast); font: inherit; font-size: 14px; font-weight: 600; cursor: pointer; transition: background-color 0.12s, color 0.12s; }
      form button::after { content: "\\2192"; margin-left: 8px; }
      form button:hover { background: transparent; color: var(--ink); }
      form button:focus-visible { outline: 2px solid var(--ink); outline-offset: 3px; }
      footer { border-top: 1px solid var(--ink); }
      footer .frame { padding-top: 16px; padding-bottom: 16px; }
      @media (max-width: 640px) {
        .frame { padding: 0 16px; }
        main { align-items: flex-start; }
        main .frame { padding-top: 40px; padding-bottom: 40px; }
        p { font-size: 15px; }
        form button { width: 100%; justify-content: center; }
      }
      @media (prefers-reduced-motion: reduce) { * { transition: none !important; } }
    </style>
  </head>
  <body>
    <header>
      <div class="frame">
        <span class="wordmark">FreeAI<span class="today">.today</span></span>
        <span class="eyebrow">Private preview</span>
      </div>
    </header>
    <main>
      <div class="frame">
        <div class="sheet">
          <div class="eyebrow">Status · Under construction</div>
          <h1><span class="wordmark hero-wordmark">FreeAI<span class="today">.today</span></span></h1>
          <p>This site is under construction. Check back soon.</p>
          ${form}
        </div>
      </div>
    </main>
    <footer>
      <div class="frame"><span class="eyebrow">freeai.today</span></div>
    </footer>
  </body>
</html>`;

  return new NextResponse(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
}
