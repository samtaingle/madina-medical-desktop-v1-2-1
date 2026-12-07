import type { AppDatabase } from '../core/database';
import { INDIAN_GST_STATES } from '../core/gst';
import { AppError } from '../core/errors';
import { AuditService } from './audit-service';

export type GstTaxProfile = {
  id: number;
  code: string;
  name: string;
  taxCategory: 'TAXABLE' | 'EXEMPT' | 'NIL_RATED' | 'NON_GST';
  gstBps: number;
  cessBps: number;
  isActive: boolean;
  sortOrder: number;
};

export class GstService {
  private readonly audit: AuditService;

  constructor(private readonly db: AppDatabase) {
    this.audit = new AuditService(db);
  }

  listStates(): Array<{ code: string; name: string }> {
    return INDIAN_GST_STATES.map(([code, name]) => ({ code, name }));
  }

  listProfiles(includeInactive = true): GstTaxProfile[] {
    const rows = this.db.prepare(`
      SELECT id, code, name, tax_category, gst_bps, cess_bps, is_active, sort_order
      FROM gst_tax_profiles
      WHERE ? = 1 OR is_active = 1
      ORDER BY sort_order, gst_bps, name COLLATE NOCASE, id
    `).all(includeInactive ? 1 : 0) as Array<{
      id: number;
      code: string;
      name: string;
      tax_category: GstTaxProfile['taxCategory'];
      gst_bps: number;
      cess_bps: number;
      is_active: number;
      sort_order: number;
    }>;
    return rows.map((row) => ({
      id: row.id,
      code: row.code,
      name: row.name,
      taxCategory: row.tax_category,
      gstBps: row.gst_bps,
      cessBps: row.cess_bps,
      isActive: row.is_active === 1,
      sortOrder: row.sort_order,
    }));
  }

  saveProfile(input: {
    profileId?: number;
    code: string;
    name: string;
    taxCategory: GstTaxProfile['taxCategory'];
    gstBps: number;
    cessBps: number;
    isActive: boolean;
    sortOrder: number;
  }): GstTaxProfile {
    const code = input.code.trim().toUpperCase();
    const name = input.name.trim();
    if (input.taxCategory !== 'TAXABLE' && (input.gstBps !== 0 || input.cessBps !== 0)) {
      throw new AppError('GST_PROFILE_RATE_INVALID', 'Exempt, nil-rated and non-GST profiles must use a zero rate.');
    }

    const save = this.db.transaction(() => {
      if (input.profileId) {
        const linkedMedicineCount = Number(this.db.prepare(`
          SELECT COUNT(*) FROM medicines WHERE gst_tax_profile_id = ?
        `).pluck().get(input.profileId) ?? 0);
        if (!input.isActive && linkedMedicineCount > 0) {
          throw new AppError(
            'GST_PROFILE_IN_USE',
            `Reassign ${linkedMedicineCount} linked medicine${linkedMedicineCount === 1 ? '' : 's'} before deactivating this GST profile.`,
          );
        }
        const changed = this.db.prepare(`
          UPDATE gst_tax_profiles
          SET code = ?, name = ?, tax_category = ?, gst_bps = ?, cess_bps = ?,
              is_active = ?, sort_order = ?,
              updated_at_utc = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
          WHERE id = ?
        `).run(
          code, name, input.taxCategory, input.gstBps, input.cessBps,
          input.isActive ? 1 : 0, input.sortOrder, input.profileId,
        );
        if (changed.changes !== 1) throw new AppError('GST_PROFILE_NOT_FOUND', 'GST tax profile not found.');
        if (input.isActive) {
          this.db.prepare(`
            UPDATE medicines
            SET gst_tax_category = ?, default_gst_bps = ?, gst_cess_bps = ?,
                updated_at_utc = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
            WHERE gst_tax_profile_id = ?
          `).run(input.taxCategory, input.gstBps, input.cessBps, input.profileId);
        }
        this.audit.record('GST_PROFILE_UPDATED', 'GST_TAX_PROFILE', input.profileId, {
          code,
          name,
          linkedMedicineCount,
          propagated: input.isActive,
        });
        return input.profileId;
      }
      try {
        const inserted = this.db.prepare(`
          INSERT INTO gst_tax_profiles(
            code, name, tax_category, gst_bps, cess_bps, is_active, sort_order
          ) VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(
          code, name, input.taxCategory, input.gstBps, input.cessBps,
          input.isActive ? 1 : 0, input.sortOrder,
        );
        const id = Number(inserted.lastInsertRowid);
        this.audit.record('GST_PROFILE_CREATED', 'GST_TAX_PROFILE', id, { code, name });
        return id;
      } catch (error) {
        if (error instanceof Error && error.message.includes('UNIQUE')) {
          throw new AppError('GST_PROFILE_CODE_EXISTS', 'A GST tax profile already uses this code.');
        }
        throw error;
      }
    });

    const id = save();
    const profile = this.listProfiles(true).find((item) => item.id === id);
    if (!profile) throw new AppError('GST_PROFILE_NOT_FOUND', 'The saved GST profile could not be loaded.');
    return profile;
  }
}
