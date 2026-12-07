import type { AppDatabase } from '../core/database';

export class AuditService {
  constructor(private readonly db: AppDatabase) {}

  record(eventType: string, entityType: string, entityId: string | number | null, details: unknown): void {
    this.db.prepare(`
      INSERT INTO audit_events(event_type, entity_type, entity_id, details_json)
      VALUES (?, ?, ?, ?)
    `).run(eventType, entityType, entityId === null ? null : String(entityId), JSON.stringify(details));
  }
}
