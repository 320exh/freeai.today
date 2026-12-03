import { DatabaseSync } from "node:sqlite";
import { existsSync, linkSync, mkdirSync, renameSync, rmSync, unlinkSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

const BUSY_TIMEOUT_MS = 5_000;

const REQUIRED_SCHEMA_COLUMNS: Record<string, string[]> = {
  models: ["id", "name", "provider_id"],
  providers: ["id", "name", "category"],
  harnesses: ["id", "name"],
  availability: ["id", "model_id", "provider_id", "access_type", "status", "is_active"],
  sources: ["id", "url"],
  availability_sources: ["availability_id", "source_id"],
  verification_history: ["id", "availability_id", "verified_at"],
  change_history: ["id", "entity_type", "entity_id"],
  model_harness_compatibility: ["id", "model_id", "harness_id"],
  collector_runs: ["id", "collector", "started_at", "status"],
};

function absolutePath(filePath: string): string {
  if (filePath === ":memory:") {
    throw new Error("A file-backed SQLite database path is required.");
  }
  return path.resolve(filePath);
}

export function configuredDatabasePath(): string {
  return absolutePath(
    process.env.FREEAI_DB_PATH && process.env.FREEAI_DB_PATH.length > 0
      ? process.env.FREEAI_DB_PATH
      : path.join(process.cwd(), "data", "freeai.db"),
  );
}

function sqliteString(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function removeSqliteFiles(filePath: string): void {
  for (const candidate of [filePath, `${filePath}-wal`, `${filePath}-shm`]) {
    rmSync(candidate, { force: true });
  }
}

function hasSqliteFiles(filePath: string): boolean {
  return [filePath, `${filePath}-wal`, `${filePath}-shm`].some((candidate) =>
    existsSync(candidate),
  );
}

export function validateDatabaseFile(filePath: string): void {
  const resolved = absolutePath(filePath);
  if (!existsSync(resolved)) {
    throw new Error(`Database file does not exist: ${resolved}`);
  }

  const db = new DatabaseSync(resolved, { readOnly: true });
  try {
    db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);

    const integrityRow = db.prepare("PRAGMA integrity_check").get();
    const integrity = integrityRow ? Object.values(integrityRow)[0] : undefined;
    if (integrity !== "ok") {
      throw new Error(`SQLite integrity check failed for ${resolved}: ${String(integrity)}`);
    }

    const missing: string[] = [];
    for (const [table, requiredColumns] of Object.entries(REQUIRED_SCHEMA_COLUMNS)) {
      const rows = db.prepare(`PRAGMA table_info("${table}")`).all() as { name: string }[];
      const columns = new Set(rows.map((row) => row.name));
      if (rows.length === 0) {
        missing.push(`table ${table}`);
        continue;
      }
      for (const column of requiredColumns) {
        if (!columns.has(column)) missing.push(`${table}.${column}`);
      }
    }

    if (missing.length > 0) {
      throw new Error(`SQLite schema is incompatible; missing ${missing.join(", ")}.`);
    }
  } finally {
    db.close();
  }
}

function vacuumInto(sourcePath: string, destinationPath: string): void {
  const db = new DatabaseSync(sourcePath, { readOnly: true });
  try {
    db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    db.exec(`VACUUM INTO ${sqliteString(destinationPath)}`);
  } finally {
    db.close();
  }
}

export function backupDatabase(sourcePath: string, outputPath: string): string {
  const source = absolutePath(sourcePath);
  const output = absolutePath(outputPath);

  if (source === output) {
    throw new Error("Backup output must be different from the source database.");
  }
  if (hasSqliteFiles(output)) {
    throw new Error(`Backup output already exists: ${output}`);
  }

  validateDatabaseFile(source);
  mkdirSync(path.dirname(output), { recursive: true });

  try {
    vacuumInto(source, output);
    validateDatabaseFile(output);
    return output;
  } catch (error) {
    removeSqliteFiles(output);
    throw error;
  }
}

export function restoreDatabase(
  backupPath: string,
  targetPath: string,
  force = false,
): string {
  const backup = absolutePath(backupPath);
  const target = absolutePath(targetPath);

  if (backup === target) {
    throw new Error("Restore source and target must be different files.");
  }
  if (hasSqliteFiles(target) && !force) {
    throw new Error(`Restore target already exists; pass --force to replace it: ${target}`);
  }

  validateDatabaseFile(backup);
  mkdirSync(path.dirname(target), { recursive: true });

  const staged = path.join(
    path.dirname(target),
    `.${path.basename(target)}.${randomUUID()}.restore-tmp`,
  );

  try {
    vacuumInto(backup, staged);
    validateDatabaseFile(staged);

    if (force) {
      rmSync(`${target}-wal`, { force: true });
      rmSync(`${target}-shm`, { force: true });
      renameSync(staged, target);
    } else {
      // A hard link atomically refuses to replace a target created during the restore.
      linkSync(staged, target);
      unlinkSync(staged);
    }

    return target;
  } finally {
    removeSqliteFiles(staged);
  }
}
