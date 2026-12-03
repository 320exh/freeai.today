import { loadEnv } from "../src/lib/collectors/loadEnv";
import { displaySourceUrl, runSourceChecks, type SourceCheckTarget } from "../src/lib/source-checker";

async function main(): Promise<void> {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    console.log("Usage: npm run check:sources [-- --dry-run]");
    console.log("A dry run still makes rate-limited HTTP requests, but does not record check outcomes.");
    return;
  }

  loadEnv();

  const [{ getDb }, { DbSourceCheckSink }] = await Promise.all([
    import("../src/lib/db"),
    import("../src/lib/collectors/sourceCheckSink"),
  ]);

  const sourceRows = getDb().prepare(
    "SELECT id, url, title FROM sources WHERE url IS NOT NULL ORDER BY id"
  ).all();
  const sources = sourceRows.flatMap((row): SourceCheckTarget[] => {
    if (typeof row.id !== "string" || typeof row.url !== "string") return [];
    return [{
      id: row.id,
      url: row.url,
      title: typeof row.title === "string" ? row.title : null,
    }];
  });
  const dryRun = process.argv.includes("--dry-run");
  const results = await runSourceChecks({
    sources,
    sink: new DbSourceCheckSink(),
    dryRun,
  });

  for (const result of results) {
    const detail = result.httpStatus === null ? "DNS/network" : `HTTP ${result.httpStatus}`;
    console.log(
      `${result.status}\t${result.id.replace(/[\u0000-\u001f\u007f]/g, " ")}\t${displaySourceUrl(result.url)}\t${detail}${dryRun ? "\t(dry run)" : ""}`,
    );
  }
  console.log(`Checked ${results.length} source(s)${dryRun ? " (no check outcomes recorded)" : ""}.`);
}

const isMain =
  typeof process !== "undefined" &&
  process.argv[1] != null &&
  process.argv[1].endsWith("check-sources.ts");

if (isMain) {
  main().catch(() => {
    console.error("Source-link check failed.");
    process.exitCode = 1;
  });
}
