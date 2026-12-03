import { loadEnv } from "../src/lib/collectors/loadEnv";

async function main() {
  loadEnv();
  const {
    collectorHealthExitCode,
    formatCollectorHealthStatus,
    getCollectorHealthStatuses,
  } = await import("../src/lib/collector-health");

  const statuses = getCollectorHealthStatuses();
  for (const status of statuses) {
    console.log(formatCollectorHealthStatus(status));
  }
  process.exitCode = collectorHealthExitCode(statuses);
}

const isMain =
  typeof process !== "undefined" &&
  process.argv[1] != null &&
  process.argv[1].endsWith("collect-health.ts");

if (isMain) {
  main().catch(() => {
    console.error("Collector health check failed: collector history is unavailable");
    process.exitCode = 1;
  });
}
