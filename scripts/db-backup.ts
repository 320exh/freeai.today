import path from "node:path";
import { chmodSync } from "node:fs";
import { backupDatabase, configuredDatabasePath } from "./db-tools";

function usage(): void {
  console.log("Usage: npm run db:backup [-- --output <backup-file>]");
}

function main(args: string[]): void {
  if (args.includes("--help")) {
    usage();
    return;
  }

  let outputPath: string;
  if (args.length === 0) {
    const backupDirectory = path.join(process.cwd(), "data", "backups");
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    outputPath = path.join(backupDirectory, `freeai-${timestamp}.sqlite`);
  } else if (args.length === 2 && args[0] === "--output" && args[1]) {
    outputPath = args[1];
  } else {
    usage();
    throw new Error("Invalid backup arguments.");
  }

  const result = backupDatabase(configuredDatabasePath(), outputPath);
  try {
    chmodSync(result, 0o600);
  } catch (error) {
    if (process.platform !== "win32") throw error;
  }
  console.log(`Consistent SQLite backup created: ${result}`);
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error(`Database backup failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
