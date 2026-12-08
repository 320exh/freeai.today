import { loadEnv } from "../src/lib/collectors/loadEnv";

async function main() {
  const jsonOutput = process.argv.includes("--json");
  loadEnv({ quiet: jsonOutput });
  const {
    collectorNotificationState,
    collectorHealthExitCode,
    formatCollectorHealthStatus,
    HEALTH_CHECK_INTERVAL_MS,
    getCollectorHealthStatuses,
  } = await import("../src/lib/collector-health");
  const { getDbReadOnly } = await import("../src/lib/db");
  const { EVIDENCE_EXPIRY_WARNING_MS } = await import("../src/lib/collector-evidence-health");

  const db = getDbReadOnly();
  try {
    const statuses = getCollectorHealthStatuses(Date.now(), db);
    if (jsonOutput) {
      console.log(JSON.stringify({
        checkedAt: new Date().toISOString(),
        readOnly: true,
        suggestedCheckIntervalMinutes: HEALTH_CHECK_INTERVAL_MS / 60_000,
        expiryWarningMinutes: EVIDENCE_EXPIRY_WARNING_MS / 60_000,
        statuses: statuses.map((status) => ({
          ...status,
          notificationKey: `collector-health:${status.id}`,
          notificationState: collectorNotificationState(status),
        })),
      }, null, 2));
    } else {
      for (const status of statuses) {
        console.log(formatCollectorHealthStatus(status));
      }
    }
    process.exitCode = collectorHealthExitCode(statuses);
  } finally {
    db.close();
  }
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
