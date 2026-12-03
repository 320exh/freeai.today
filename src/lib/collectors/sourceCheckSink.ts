import { getDb } from "../db";
import type { SourceCheckResult, SourceCheckSink } from "../source-checker";

export class DbSourceCheckSink implements SourceCheckSink {
  recordCheck(result: SourceCheckResult): void {
    const db = getDb();
    const update = db.prepare(
      `UPDATE sources
          SET last_checked_at = ?,
              date_last_checked = ?,
              last_check_status = ?,
              consecutive_failures = CASE
                WHEN ? = 'broken' THEN COALESCE(consecutive_failures, 0) + 1
                ELSE 0
              END
        WHERE id = ?`
    ).run(
      result.checkedAt,
      result.checkedAt.slice(0, 10),
      result.status,
      result.status,
      result.id,
    );

    if (Number(update.changes) !== 1) {
      throw new Error("Source check result could not be recorded");
    }
  }
}
