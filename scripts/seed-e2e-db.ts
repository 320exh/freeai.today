import path from "node:path";
import { seedDatabase } from "../src/lib/seed";

const databasePath = process.env.FREEAI_DB_PATH;
const defaultDatabasePath = path.resolve(process.cwd(), "data", "freeai.db");

if (
  !databasePath ||
  databasePath === ":memory:" ||
  path.resolve(databasePath) === defaultDatabasePath ||
  !path.basename(databasePath).startsWith("freeai-e2e-")
) {
  throw new Error(
    "Set FREEAI_DB_PATH to a disposable file named freeai-e2e-*.sqlite before seeding browser-test data.",
  );
}

seedDatabase();
console.info("Seeded the disposable browser-test database.");
