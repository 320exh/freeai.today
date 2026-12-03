import { configuredDatabasePath, restoreDatabase } from "./db-tools";

function usage(): void {
  console.log("Usage: npm run db:restore -- <backup-file> [--target <database-file>] [--force]");
}

function main(args: string[]): void {
  if (args.includes("--help")) {
    usage();
    return;
  }

  let backupPath: string | undefined;
  let targetPath: string | undefined;
  let force = false;

  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === "--force") {
      force = true;
    } else if (arg === "--target") {
      const target = args[index + 1];
      if (!target) {
        usage();
        throw new Error("--target requires a database file path.");
      }
      targetPath = target;
      index++;
    } else if (arg.startsWith("--")) {
      usage();
      throw new Error(`Unknown restore option: ${arg}`);
    } else if (!backupPath) {
      backupPath = arg;
    } else {
      usage();
      throw new Error("Only one backup file may be restored at a time.");
    }
  }

  if (!backupPath) {
    usage();
    throw new Error("A backup file path is required.");
  }

  const result = restoreDatabase(backupPath, targetPath ?? configuredDatabasePath(), force);
  console.log(`SQLite database restored: ${result}`);
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error(`Database restore failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
