import { randomUUID } from 'node:crypto';
import type { AppDatabase } from '../core/database';
import { AppError } from '../core/errors';
import type { PostStockAdjustmentInput } from '../ipc/contracts';
import { AuditService } from './audit-service';

export type AdjustmentBatch = {
  batchId: number;
  medicineId: number;
  medicineName: string;
  medicineCode: string;
  batchNumber: string;
  expiryDate: string;
  unitsPerPack: number;
  packLabel: string;
  baseUnit: string;
  saleableQuantityBase: number;
  quarantinedQuantityBase: number;
  status: string;
};

export type StockAdjustmentItem = {
  id: number;
  adjustmentNumber: string;
  medicineName: string;
  batchNumber: string;
  adjustmentType: PostStockAdjustmentInput['adjustmentType'];
  quantityBase: number;
  saleableBeforeBase: number;
  saleableAfterBase: number;
  quarantineBeforeBase: number;
  quarantineAfterBase: number;
  reason: string;
  createdAtUtc: string;
};

export class StockAdjustmentService {
  private readonly audit: AuditService;

  constructor(private readonly db: AppDatabase) {
    this.audit = new AuditService(db);
  }

  listBatches(query: string, limit: number): AdjustmentBatch[] {
    const search = `%${query}%`;
    const rows = this.db.prepare(`
      SELECT
        b.id AS batch_id, m.id AS medicine_id, m.name AS medicine_name,
        m.medicine_code, b.batch_number, b.expiry_date, m.units_per_pack,
        m.pack_label, m.base_unit, b.quantity_on_hand_base,
        b.quarantined_quantity_base, b.status
      FROM medicine_batches b
      JOIN medicines m ON m.id = b.medicine_id
      WHERE (
        m.name LIKE ? COLLATE NOCASE
        OR COALESCE(m.medicine_code, '') LIKE ? COLLATE NOCASE
        OR b.batch_number LIKE ? COLLATE NOCASE
      )
        AND (
          b.quantity_on_hand_base > 0
          OR b.quarantined_quantity_base > 0
          OR b.expiry_date > date('now', 'localtime')
        )
      ORDER BY m.name COLLATE NOCASE, b.expiry_date, b.batch_number
      LIMIT ?
    `).all(search, search, search, limit) as Array<{
      batch_id: number;
      medicine_id: number;
      medicine_name: string;
      medicine_code: string;
      batch_number: string;
      expiry_date: string;
      units_per_pack: number;
      pack_label: string;
      base_unit: string;
      quantity_on_hand_base: number;
      quarantined_quantity_base: number;
      status: string;
    }>;
    return rows.map((row) => ({
      batchId: row.batch_id,
      medicineId: row.medicine_id,
      medicineName: row.medicine_name,
      medicineCode: row.medicine_code,
      batchNumber: row.batch_number,
      expiryDate: row.expiry_date,
      unitsPerPack: row.units_per_pack,
      packLabel: row.pack_label,
      baseUnit: row.base_unit,
      saleableQuantityBase: row.quantity_on_hand_base,
      quarantinedQuantityBase: row.quarantined_quantity_base,
      status: row.status,
    }));
  }

  postAdjustment(input: PostStockAdjustmentInput): StockAdjustmentItem {
    const post = this.db.transaction(() => {
      const duplicate = this.db.prepare('SELECT id FROM stock_adjustments WHERE idempotency_key = ?')
        .get(input.requestId) as { id: number } | undefined;
      if (duplicate) return duplicate.id;

      const batch = this.db.prepare(`
        SELECT b.id, b.medicine_id, b.quantity_on_hand_base, b.quarantined_quantity_base,
               b.purchase_price_paise_per_pack, b.cost_basis_paise_per_pack,
               b.expiry_date, m.name AS medicine_name, b.batch_number
        FROM medicine_batches b
        JOIN medicines m ON m.id = b.medicine_id
        WHERE b.id = ?
      `).get(input.batchId) as {
        id: number;
        medicine_id: number;
        quantity_on_hand_base: number;
        quarantined_quantity_base: number;
        purchase_price_paise_per_pack: number;
        cost_basis_paise_per_pack: number;
        expiry_date: string;
        medicine_name: string;
        batch_number: string;
      } | undefined;
      if (!batch) throw new AppError('BATCH_NOT_FOUND', 'Select an existing batch.');

      const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60_000)
        .toISOString().slice(0, 10);
      if (batch.expiry_date <= today
        && (input.adjustmentType === 'ADD_SALEABLE' || input.adjustmentType === 'RELEASE_QUARANTINE')) {
        throw new AppError(
          'EXPIRED_BATCH_NOT_SALEABLE',
          'Expired or expiring-today stock cannot be added or released into saleable inventory. Keep it quarantined.',
        );
      }

      let saleableDelta = 0;
      let quarantineDelta = 0;
      let movementType: string;
      switch (input.adjustmentType) {
        case 'ADD_SALEABLE':
          saleableDelta = input.quantityBase;
          movementType = 'ADJUSTMENT_IN';
          break;
        case 'REMOVE_SALEABLE':
          saleableDelta = -input.quantityBase;
          movementType = 'ADJUSTMENT_OUT';
          break;
        case 'QUARANTINE':
          saleableDelta = -input.quantityBase;
          quarantineDelta = input.quantityBase;
          movementType = 'QUARANTINE_IN';
          break;
        case 'RELEASE_QUARANTINE':
          saleableDelta = input.quantityBase;
          quarantineDelta = -input.quantityBase;
          movementType = 'QUARANTINE_RELEASE';
          break;
        case 'DISPOSE_QUARANTINE':
          quarantineDelta = -input.quantityBase;
          movementType = 'QUARANTINE_DISPOSAL';
          break;
      }

      const saleableAfter = batch.quantity_on_hand_base + saleableDelta;
      const quarantineAfter = batch.quarantined_quantity_base + quarantineDelta;
      if (saleableAfter < 0) {
        throw new AppError(
          'INSUFFICIENT_SALEABLE_STOCK',
          `Only ${batch.quantity_on_hand_base} saleable base units are available.`,
        );
      }
      if (quarantineAfter < 0) {
        throw new AppError(
          'INSUFFICIENT_QUARANTINED_STOCK',
          `Only ${batch.quarantined_quantity_base} quarantined base units are available.`,
        );
      }

      const adjustmentNumber = `ADJ-${new Date().getFullYear()}-${randomUUID().slice(0, 8).toUpperCase()}`;
      const inserted = this.db.prepare(`
        INSERT INTO stock_adjustments(
          adjustment_number, medicine_id, batch_id, adjustment_type, quantity_base,
          saleable_before_base, saleable_after_base, quarantine_before_base,
          quarantine_after_base, reason, idempotency_key
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        adjustmentNumber,
        batch.medicine_id,
        batch.id,
        input.adjustmentType,
        input.quantityBase,
        batch.quantity_on_hand_base,
        saleableAfter,
        batch.quarantined_quantity_base,
        quarantineAfter,
        input.reason,
        input.requestId,
      );
      const adjustmentId = Number(inserted.lastInsertRowid);

      const existingTotalBase = batch.quantity_on_hand_base + batch.quarantined_quantity_base;
      const costBasisAfterPaisePerPack = input.adjustmentType === 'ADD_SALEABLE'
        && existingTotalBase === 0
        && batch.cost_basis_paise_per_pack === 0
        && batch.purchase_price_paise_per_pack > 0
        ? batch.purchase_price_paise_per_pack
        : batch.cost_basis_paise_per_pack;

      this.db.prepare(`
        UPDATE medicine_batches
        SET quantity_on_hand_base = ?, quarantined_quantity_base = ?,
            cost_basis_paise_per_pack = ?,
            status = CASE
              WHEN ? > 0 THEN 'ACTIVE'
              WHEN ? > 0 THEN 'QUARANTINED'
              ELSE 'CLOSED'
            END,
            updated_at_utc = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE id = ?
      `).run(
        saleableAfter,
        quarantineAfter,
        costBasisAfterPaisePerPack,
        saleableAfter,
        quarantineAfter,
        batch.id,
      );

      this.db.prepare(`
        INSERT INTO stock_movements(
          id, medicine_id, batch_id, movement_type, quantity_delta_base,
          quarantine_delta_base, balance_after_base, quarantine_balance_after_base,
          reference_type, reference_id, reason, idempotency_key
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'STOCK_ADJUSTMENT', ?, ?, ?)
      `).run(
        randomUUID(),
        batch.medicine_id,
        batch.id,
        movementType,
        saleableDelta,
        quarantineDelta,
        saleableAfter,
        quarantineAfter,
        String(adjustmentId),
        input.reason,
        input.requestId,
      );
      this.audit.record('STOCK_ADJUSTED', 'STOCK_ADJUSTMENT', adjustmentId, {
        adjustmentNumber,
        batchId: batch.id,
        type: input.adjustmentType,
        quantityBase: input.quantityBase,
      });
      return adjustmentId;
    });

    const id = post();
    const item = this.listAdjustments('', 1, id)[0];
    if (!item) throw new AppError('ADJUSTMENT_NOT_FOUND', 'The stock adjustment could not be loaded.');
    return item;
  }

  listAdjustments(query: string, limit: number, adjustmentId: number | null = null): StockAdjustmentItem[] {
    const search = `%${query}%`;
    const rows = this.db.prepare(`
      SELECT
        sa.id, sa.adjustment_number, m.name AS medicine_name, b.batch_number,
        sa.adjustment_type, sa.quantity_base, sa.saleable_before_base,
        sa.saleable_after_base, sa.quarantine_before_base, sa.quarantine_after_base,
        sa.reason, sa.created_at_utc
      FROM stock_adjustments sa
      JOIN medicines m ON m.id = sa.medicine_id
      JOIN medicine_batches b ON b.id = sa.batch_id
      WHERE (? IS NULL AND (
        sa.adjustment_number LIKE ? COLLATE NOCASE
        OR m.name LIKE ? COLLATE NOCASE
        OR b.batch_number LIKE ? COLLATE NOCASE
        OR sa.reason LIKE ? COLLATE NOCASE
      )) OR sa.id = ?
      ORDER BY sa.created_at_utc DESC, sa.id DESC
      LIMIT ?
    `).all(adjustmentId, search, search, search, search, adjustmentId, limit) as Array<{
      id: number;
      adjustment_number: string;
      medicine_name: string;
      batch_number: string;
      adjustment_type: PostStockAdjustmentInput['adjustmentType'];
      quantity_base: number;
      saleable_before_base: number;
      saleable_after_base: number;
      quarantine_before_base: number;
      quarantine_after_base: number;
      reason: string;
      created_at_utc: string;
    }>;
    return rows.map((row) => ({
      id: row.id,
      adjustmentNumber: row.adjustment_number,
      medicineName: row.medicine_name,
      batchNumber: row.batch_number,
      adjustmentType: row.adjustment_type,
      quantityBase: row.quantity_base,
      saleableBeforeBase: row.saleable_before_base,
      saleableAfterBase: row.saleable_after_base,
      quarantineBeforeBase: row.quarantine_before_base,
      quarantineAfterBase: row.quarantine_after_base,
      reason: row.reason,
      createdAtUtc: row.created_at_utc,
    }));
  }
}
