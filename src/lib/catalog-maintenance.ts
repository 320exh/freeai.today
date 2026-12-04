import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export interface SeedRouteCandidate {
  id: string;
  status: string;
  data_origin: string;
  collection_mode: string;
  verification_confidence: string;
  last_verified_at: string | null;
  source_url: string | null;
  verification_notes: string | null;
}

export function getActiveSeedRouteCandidates(db: DatabaseSync): SeedRouteCandidate[] {
  return db.prepare(`
    SELECT id, status, data_origin, collection_mode, verification_confidence,
           last_verified_at, source_url, verification_notes
      FROM availability
     WHERE is_active = 1
       AND data_origin = 'seed'
       AND collection_mode IN ('seed', 'frozen')
     ORDER BY provider_id, model_id, id
  `).all().map((row) => ({
    id: String(row.id),
    status: String(row.status),
    data_origin: String(row.data_origin),
    collection_mode: String(row.collection_mode),
    verification_confidence: String(row.verification_confidence),
    last_verified_at: typeof row.last_verified_at === "string" ? row.last_verified_at : null,
    source_url: typeof row.source_url === "string" ? row.source_url : null,
    verification_notes: typeof row.verification_notes === "string" ? row.verification_notes : null,
  }));
}

/**
 * Remove seed/frozen claims from active public results without rewriting their
 * asserted status, verification labels, source, or prior history.
 */
export function deactivateActiveSeedRoutes(db: DatabaseSync, now = new Date()): string[] {
  db.exec("BEGIN IMMEDIATE");
  try {
    const candidates = getActiveSeedRouteCandidates(db);
    const ids: string[] = [];
    const day = now.toISOString().slice(0, 10);
    const auditNote =
      `Unlisted from active free results on ${day}: seed/frozen data was not backed by current live collector evidence. ` +
      "Original route status, verification labels, source, and history were preserved.";

    for (const route of candidates) {
      const previousNotes = route.verification_notes?.trim();
      const notes = previousNotes ? `${previousNotes}\n${auditNote}` : auditNote;
      const update = db.prepare(`
        UPDATE availability
           SET is_active = 0, verification_notes = ?
         WHERE id = ? AND is_active = 1
           AND data_origin = 'seed'
           AND collection_mode IN ('seed', 'frozen')
      `).run(notes, route.id);
      if (Number(update.changes) !== 1) continue;

      db.prepare(`
        INSERT INTO change_history
          (id, entity_type, entity_id, field_changed, old_value, new_value,
           change_source, source_url, detected_at, verified_at, verified_by, notes)
        VALUES (?, 'availability', ?, 'listing_deactivated', ?, ?, 'maintenance', ?, ?, NULL, NULL, ?)
      `).run(
        `maintenance-unlist-${randomUUID()}`,
        route.id,
        JSON.stringify({
          isActive: true,
          status: route.status,
          dataOrigin: route.data_origin,
          collectionMode: route.collection_mode,
          verificationConfidence: route.verification_confidence,
          lastVerifiedAt: route.last_verified_at,
        }),
        JSON.stringify({ isActive: false, statusPreserved: true, reason: "not-live-verified" }),
        route.source_url,
        now.toISOString(),
        auditNote,
      );
      ids.push(route.id);
    }

    db.exec("COMMIT");
    return ids;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
