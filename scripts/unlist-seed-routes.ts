import { chmodSync, existsSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { deactivateActiveSeedRoutes, getActiveSeedRouteCandidates } from "../src/lib/catalog-maintenance";
import { loadEnv } from "../src/lib/collectors/loadEnv";
import { backupDatabase, configuredDatabasePath } from "./db-tools";

function usage(): void {
  console.log("Usage: npm run catalog:unlist-seed-routes [-- --apply]");
  console.log("Default is read-only. --apply first creates and validates a private SQLite backup.");
}

function main(args: string[]): void {
  if (args.includes("--help")) {
    usage();
    return;
  }
  if (args.some((arg) => arg !== "--apply")) {
    usage();
    throw new Error("Unknown argument.");
  }

  loadEnv();
  const databasePath = configuredDatabasePath();
  if (!existsSync(databasePath)) throw new Error(`Database does not exist: ${databasePath}`);

  const planningDb = new DatabaseSync(databasePath, { readOnly: true });
  planningDb.exec("PRAGMA busy_timeout = 5000");
  let planned: ReturnType<typeof getActiveSeedRouteCandidates>;
  try {
    planned = getActiveSeedRouteCandidates(planningDb);
  } finally {
    planningDb.close();
  }

  console.log(`Active seed/frozen routes eligible for unlisting: ${planned.length}`);
  for (const route of planned) console.log(`  ${route.id} (${route.collection_mode}, ${route.data_origin})`);

  if (!args.includes("--apply")) {
    console.log("Read-only dry run; no database changes made. Pass --apply to create a backup and unlist these rows.");
    return;
  }
  if (planned.length === 0) {
    console.log("No active seed/frozen rows to unlist.");
    return;
  }

  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupPath = path.join(process.cwd(), "data", "backups", `freeai-before-seed-unlist-${timestamp}.sqlite`);
  backupDatabase(databasePath, backupPath);
  try {
    chmodSync(backupPath, 0o600);
  } catch (error) {
    if (process.platform !== "win32") throw error;
  }
  console.log(`Validated backup created before changes: ${backupPath}`);

  const db = new DatabaseSync(databasePath);
  db.exec("PRAGMA busy_timeout = 5000");
  try {
    const unlisted = deactivateActiveSeedRoutes(db);
    console.log(`Unlisted ${unlisted.length} active seed/frozen routes. Source, status, confidence, and prior history remain intact.`);
    console.log(`Audit rows appended to change_history: ${unlisted.length}`);
  } finally {
    db.close();
  }
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error(`Seed-route cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
