import { randomUUID } from 'node:crypto';
import type { AppDatabase } from '../core/database';
import { isLastCalendarDayOfMonth } from '../core/dates';
import { AppError } from '../core/errors';
import type { CreateMedicineInput, ReceiveStockInput, UpdateMedicineInput } from '../ipc/contracts';
import { AuditService } from './audit-service';

type MedicineRow = {
  id: number;
  medicine_code: string;
  name: string;
  generic_name: string | null;
  manufacturer: string | null;
  strength: string | null;
  dosage_form: string | null;
  schedule_category: string;
  base_unit: string;
  pack_label: string;
  units_per_pack: number;
  barcode: string | null;
  hsn_code: string | null;
  default_gst_bps: number;
  gst_tax_category: 'UNSET' | 'TAXABLE' | 'EXEMPT' | 'NIL_RATED' | 'NON_GST';
  gst_cess_bps: number;
  gst_tax_profile_id: number | null;
  reorder_level_base: number;
  rack_location: string | null;
  source_category: string | null;
  source_item_name: string | null;
  source_variant: string | null;
  completion_status: 'INCOMPLETE' | 'COMPLETE';
  total_quantity_base: number;
  next_expiry_date: string | null;
  active_batch_count: number;
  batch_history_count: number;
};

type BatchRow = {
  id: number;
  batch_number: string;
  expiry_date: string;
  purchase_price_paise_per_pack: number;
  selling_price_paise_per_pack: number;
  mrp_paise_per_pack: number;
  quantity_on_hand_base: number;
  status: string;
};

export type MedicineListItem = {
  id: number;
  medicineCode: string;
  name: string;
  genericName: string;
  manufacturer: string;
  strength: string;
  dosageForm: string;
  scheduleCategory: string;
  baseUnit: string;
  packLabel: string;
  unitsPerPack: number | null;
  barcode: string;
  hsnCode: string;
  defaultGstBps: number | null;
  gstTaxCategory: 'UNSET' | 'TAXABLE' | 'EXEMPT' | 'NIL_RATED' | 'NON_GST';
  gstCessBps: number;
  gstTaxProfileId: number | null;
  reorderLevelBase: number | null;
  rackLocation: string;
  sourceCategory: string;
  sourceItemName: string;
  sourceVariant: string;
  completionStatus: 'INCOMPLETE' | 'COMPLETE';
  totalQuantityBase: number;
  nextExpiryDate: string | null;
  activeBatchCount: number;
  hasBatchHistory: boolean;
  stockStatus: 'INCOMPLETE' | 'IN_STOCK' | 'LOW' | 'OUT';
  isExpiringSoon: boolean;
};

function nullable(value: string): string | null {
  return value.length === 0 ? null : value;
}

function todayLocalIso(): string {
  const now = new Date();
  const offset = now.getTimezoneOffset() * 60_000;
  return new Date(now.getTime() - offset).toISOString().slice(0, 10);
}

function isoDaysFromNow(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() + days);
  const offset = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 10);
}

export class CatalogService {
  private readonly audit: AuditService;

  constructor(private readonly db: AppDatabase) {
    this.audit = new AuditService(db);
  }

  listMedicines(input: { query: string; filter: 'ALL' | 'INCOMPLETE' | 'LOW' | 'OUT' | 'EXPIRING' }): MedicineListItem[] {
    const search = `%${input.query}%`;
    const warningSetting = this.db.prepare(
      "SELECT value FROM app_settings WHERE key = 'inventory_expiry_warning_days'",
    ).get() as { value: string } | undefined;
    const warningDays = Math.min(365, Math.max(7, Number(warningSetting?.value ?? 90) || 90));
    const expiryLimit = isoDaysFromNow(warningDays);
    const rows = this.db.prepare(`
      WITH medicine_stock AS (
        SELECT
        m.id,
        m.medicine_code,
        m.name,
        m.generic_name,
        m.manufacturer,
        m.strength,
        m.dosage_form,
        m.schedule_category,
        m.base_unit,
        m.pack_label,
        m.units_per_pack,
        m.barcode,
        m.hsn_code,
        m.default_gst_bps,
        m.gst_tax_category,
        m.gst_cess_bps,
        m.gst_tax_profile_id,
        m.reorder_level_base,
        m.rack_location,
        m.source_category,
        m.source_item_name,
        m.source_variant,
        m.completion_status,
        COALESCE(SUM(CASE
          WHEN b.status = 'ACTIVE' AND b.expiry_date > date('now', 'localtime')
            THEN b.quantity_on_hand_base
          ELSE 0
        END), 0)
          AS total_quantity_base,
        MIN(CASE
          WHEN b.status = 'ACTIVE' AND b.quantity_on_hand_base > 0
            AND b.expiry_date > date('now', 'localtime') THEN b.expiry_date
          ELSE NULL
        END) AS next_expiry_date,
        COUNT(CASE
          WHEN b.status = 'ACTIVE' AND b.quantity_on_hand_base > 0
            AND b.expiry_date > date('now', 'localtime') THEN 1
        END)
          AS active_batch_count,
        COUNT(b.id) AS batch_history_count
        FROM medicines m
        LEFT JOIN medicine_batches b ON b.medicine_id = m.id
        WHERE m.is_active = 1
          AND (
            m.name LIKE ? COLLATE NOCASE
            OR COALESCE(m.generic_name, '') LIKE ? COLLATE NOCASE
            OR COALESCE(m.barcode, '') LIKE ? COLLATE NOCASE
            OR COALESCE(m.medicine_code, '') LIKE ? COLLATE NOCASE
            OR COALESCE(m.source_category, '') LIKE ? COLLATE NOCASE
            OR COALESCE(m.source_item_name, '') LIKE ? COLLATE NOCASE
            OR COALESCE(m.source_variant, '') LIKE ? COLLATE NOCASE
          )
        GROUP BY m.id
      )
      SELECT * FROM medicine_stock
      WHERE CASE ?
        WHEN 'INCOMPLETE' THEN completion_status = 'INCOMPLETE'
        WHEN 'LOW' THEN completion_status = 'COMPLETE'
          AND total_quantity_base > 0 AND total_quantity_base <= reorder_level_base
        WHEN 'OUT' THEN completion_status = 'COMPLETE' AND total_quantity_base <= 0
        WHEN 'EXPIRING' THEN total_quantity_base > 0
          AND next_expiry_date IS NOT NULL AND next_expiry_date <= ?
        ELSE 1
      END
      ORDER BY name COLLATE NOCASE
      LIMIT 500
    `).all(search, search, search, search, search, search, search, input.filter, expiryLimit) as MedicineRow[];
    const mapped = rows.map((row): MedicineListItem => {
      const isComplete = row.completion_status === 'COMPLETE';
      const stockStatus = !isComplete
        ? 'INCOMPLETE'
        : row.total_quantity_base <= 0
          ? 'OUT'
          : row.total_quantity_base <= row.reorder_level_base
            ? 'LOW'
            : 'IN_STOCK';
      return {
        id: row.id,
        medicineCode: row.medicine_code,
        name: row.name,
        genericName: row.generic_name ?? '',
        manufacturer: row.manufacturer ?? '',
        strength: row.strength ?? '',
        dosageForm: row.dosage_form ?? '',
        scheduleCategory: isComplete ? row.schedule_category : '',
        baseUnit: isComplete ? row.base_unit : '',
        packLabel: isComplete ? row.pack_label : '',
        unitsPerPack: isComplete ? row.units_per_pack : null,
        barcode: row.barcode ?? '',
        hsnCode: row.hsn_code ?? '',
        defaultGstBps: isComplete ? row.default_gst_bps : null,
        gstTaxCategory: row.gst_tax_category,
        gstCessBps: row.gst_cess_bps,
        gstTaxProfileId: row.gst_tax_profile_id,
        reorderLevelBase: isComplete ? row.reorder_level_base : null,
        rackLocation: row.rack_location ?? '',
        sourceCategory: row.source_category ?? '',
        sourceItemName: row.source_item_name ?? '',
        sourceVariant: row.source_variant ?? '',
        completionStatus: row.completion_status,
        totalQuantityBase: row.total_quantity_base,
        nextExpiryDate: row.next_expiry_date,
        activeBatchCount: row.active_batch_count,
        hasBatchHistory: row.batch_history_count > 0,
        stockStatus,
        isExpiringSoon: Boolean(row.next_expiry_date && row.next_expiry_date <= expiryLimit),
      };
    });

    return mapped;
  }

  createMedicine(input: CreateMedicineInput): MedicineListItem {
    const create = this.db.transaction(() => {
      if (input.barcode) {
        const existing = this.db.prepare('SELECT id FROM medicines WHERE barcode = ?').get(input.barcode);
        if (existing) throw new AppError('BARCODE_EXISTS', 'This barcode is already assigned to another medicine.');
      }

      const gst = this.resolveGstFields(input);
      const result = this.db.prepare(`
        INSERT INTO medicines(
          name, generic_name, manufacturer, strength, dosage_form, schedule_category,
          base_unit, pack_label, units_per_pack, barcode, hsn_code,
          default_gst_bps, gst_tax_category, gst_cess_bps, gst_tax_profile_id,
          reorder_level_base, rack_location
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        input.name,
        nullable(input.genericName),
        nullable(input.manufacturer),
        nullable(input.strength),
        nullable(input.dosageForm),
        input.scheduleCategory,
        input.baseUnit,
        input.packLabel,
        input.unitsPerPack,
        nullable(input.barcode),
        nullable(input.hsnCode),
        gst.gstBps,
        gst.category,
        gst.cessBps,
        gst.profileId,
        input.reorderLevelBase,
        nullable(input.rackLocation),
      );

      const id = Number(result.lastInsertRowid);
      const medicineCode = `MED-${String(id).padStart(6, '0')}`;
      this.db.prepare('UPDATE medicines SET medicine_code = ? WHERE id = ?').run(medicineCode, id);
      this.audit.record('MEDICINE_CREATED', 'MEDICINE', id, { medicineCode, name: input.name });
      return id;
    });

    const id = create();
    const item = this.listMedicines({ query: `MED-${String(id).padStart(6, '0')}`, filter: 'ALL' })[0];
    if (!item) throw new AppError('MEDICINE_NOT_FOUND', 'The new medicine could not be loaded.');
    return item;
  }

  updateMedicine(input: UpdateMedicineInput): MedicineListItem {
    const update = this.db.transaction(() => {
      const existing = this.db.prepare(`
        SELECT m.medicine_code, m.base_unit, m.pack_label, m.units_per_pack,
          EXISTS(SELECT 1 FROM medicine_batches b WHERE b.medicine_id = m.id) AS has_batches
        FROM medicines m WHERE m.id = ? AND m.is_active = 1
      `).get(input.medicineId) as {
        medicine_code: string;
        base_unit: string;
        pack_label: string;
        units_per_pack: number;
        has_batches: number;
      } | undefined;
      if (!existing) throw new AppError('MEDICINE_NOT_FOUND', 'Medicine not found or inactive.');
      if (existing.has_batches && (
        existing.base_unit !== input.baseUnit
        || existing.pack_label !== input.packLabel
        || existing.units_per_pack !== input.unitsPerPack
      )) {
        throw new AppError(
          'PACK_STRUCTURE_LOCKED',
          'Base unit, pack label and pack size cannot be changed after batch history exists because that would reinterpret stock and transaction quantities. Create a new medicine record for a different pack structure.',
        );
      }

      if (input.barcode) {
        const duplicate = this.db.prepare('SELECT id FROM medicines WHERE barcode = ? AND id != ?')
          .get(input.barcode, input.medicineId);
        if (duplicate) throw new AppError('BARCODE_EXISTS', 'This barcode is already assigned to another medicine.');
      }

      const gst = this.resolveGstFields(input);
      this.db.prepare(`
        UPDATE medicines
        SET name = ?, generic_name = ?, manufacturer = ?, strength = ?, dosage_form = ?,
            schedule_category = ?, base_unit = ?, pack_label = ?, units_per_pack = ?,
            barcode = ?, hsn_code = ?, default_gst_bps = ?, gst_tax_category = ?,
            gst_cess_bps = ?, gst_tax_profile_id = ?, reorder_level_base = ?,
            rack_location = ?, completion_status = 'COMPLETE',
            updated_at_utc = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE id = ?
      `).run(
        input.name,
        nullable(input.genericName),
        nullable(input.manufacturer),
        nullable(input.strength),
        nullable(input.dosageForm),
        input.scheduleCategory,
        input.baseUnit,
        input.packLabel,
        input.unitsPerPack,
        nullable(input.barcode),
        nullable(input.hsnCode),
        gst.gstBps,
        gst.category,
        gst.cessBps,
        gst.profileId,
        input.reorderLevelBase,
        nullable(input.rackLocation),
        input.medicineId,
      );
      this.audit.record('MEDICINE_UPDATED', 'MEDICINE', input.medicineId, {
        medicineCode: existing.medicine_code,
        name: input.name,
        completionStatus: 'COMPLETE',
      });
      return existing.medicine_code;
    });

    const medicineCode = update();
    const item = this.listMedicines({ query: medicineCode, filter: 'ALL' })[0];
    if (!item) throw new AppError('MEDICINE_NOT_FOUND', 'The updated medicine could not be loaded.');
    return item;
  }

  private resolveGstFields(input: CreateMedicineInput | UpdateMedicineInput): {
    category: MedicineListItem['gstTaxCategory'];
    gstBps: number;
    cessBps: number;
    profileId: number | null;
  } {
    if (input.gstTaxProfileId) {
      const profile = this.db.prepare(`
        SELECT id, tax_category, gst_bps, cess_bps
        FROM gst_tax_profiles WHERE id = ? AND is_active = 1
      `).get(input.gstTaxProfileId) as {
        id: number;
        tax_category: Exclude<MedicineListItem['gstTaxCategory'], 'UNSET'>;
        gst_bps: number;
        cess_bps: number;
      } | undefined;
      if (!profile) throw new AppError('GST_PROFILE_NOT_FOUND', 'Select an active GST tax profile.');
      return {
        category: profile.tax_category,
        gstBps: profile.gst_bps,
        cessBps: profile.cess_bps,
        profileId: profile.id,
      };
    }
    const category = input.gstTaxCategory ?? 'UNSET';
    const gstBps = input.defaultGstBps ?? 0;
    const cessBps = input.gstCessBps ?? 0;
    if (category !== 'TAXABLE'
      && (gstBps !== 0 || cessBps !== 0)) {
      throw new AppError('GST_RATE_INVALID', 'Only taxable medicines can have GST or cess rates.');
    }
    return {
      category,
      gstBps: category === 'TAXABLE' ? gstBps : 0,
      cessBps: category === 'TAXABLE' ? cessBps : 0,
      profileId: null,
    };
  }

  receiveStock(input: ReceiveStockInput): { batchId: number; quantityAddedBase: number; balanceBase: number } {
    const receive = this.db.transaction(() => {
      const duplicate = this.db.prepare(`
        SELECT batch_id, quantity_delta_base, balance_after_base
        FROM stock_movements WHERE idempotency_key = ?
      `).get(input.requestId) as {
        batch_id: number;
        quantity_delta_base: number;
        balance_after_base: number;
      } | undefined;
      if (duplicate) {
        return {
          batchId: duplicate.batch_id,
          quantityAddedBase: duplicate.quantity_delta_base,
          balanceBase: duplicate.balance_after_base,
        };
      }

      const medicine = this.db.prepare(`
        SELECT id, units_per_pack, name, completion_status
        FROM medicines WHERE id = ? AND is_active = 1
      `).get(input.medicineId) as {
        id: number;
        units_per_pack: number;
        name: string;
        completion_status: 'INCOMPLETE' | 'COMPLETE';
      } | undefined;
      if (!medicine) throw new AppError('MEDICINE_NOT_FOUND', 'Medicine not found or inactive.');
      if (medicine.completion_status !== 'COMPLETE') {
        throw new AppError(
          'MEDICINE_INCOMPLETE',
          'Complete the medicine, schedule and pack details before receiving stock.',
        );
      }
      if (input.looseUnits >= medicine.units_per_pack) {
        throw new AppError(
          'INVALID_LOOSE_QUANTITY',
          `Loose quantity must be less than ${medicine.units_per_pack} ${medicine.units_per_pack === 1 ? 'unit' : 'units'} per pack.`,
        );
      }

      const quantityAddedBase = (input.packs * medicine.units_per_pack) + input.looseUnits;
      if (quantityAddedBase <= 0) throw new AppError('INVALID_QUANTITY', 'Enter at least one unit of stock.');
      const expiryPrecision = input.expiryPrecision ?? 'DAY';
      if (expiryPrecision === 'MONTH' && !isLastCalendarDayOfMonth(input.expiryDate)) {
        throw new AppError(
          'INVALID_MONTH_EXPIRY_DATE',
          'Month/year expiry must be stored as the final calendar day of that month.',
        );
      }
      if (input.expiryDate <= todayLocalIso()) {
        throw new AppError('EXPIRED_BATCH', 'Expired or expiring-today stock cannot be added as saleable inventory.');
      }
      if (input.sellingPricePaisePerPack > input.mrpPaisePerPack) {
        throw new AppError('PRICE_ABOVE_MRP', 'Selling price cannot be greater than MRP.');
      }
      const batchNumber = input.batchNumber.trim().toUpperCase();

      const existing = this.db.prepare(`
        SELECT id, expiry_date, expiry_precision, quantity_on_hand_base, quarantined_quantity_base,
               cost_basis_paise_per_pack, selling_price_paise_per_pack, mrp_paise_per_pack
        FROM medicine_batches
        WHERE medicine_id = ? AND batch_number = ?
      `).get(input.medicineId, batchNumber) as {
        id: number;
        expiry_date: string;
        expiry_precision: 'DAY' | 'MONTH';
        quantity_on_hand_base: number;
        quarantined_quantity_base: number;
        cost_basis_paise_per_pack: number;
        selling_price_paise_per_pack: number;
        mrp_paise_per_pack: number;
      } | undefined;

      let batchId: number;
      let previousBalance = 0;
      let quarantineBalanceAfter = 0;
      if (existing) {
        if (existing.expiry_date !== input.expiryDate) {
          throw new AppError('BATCH_EXPIRY_MISMATCH', 'This batch number already exists with a different expiry date.');
        }
        if (existing.expiry_precision !== expiryPrecision) {
          throw new AppError(
            'BATCH_EXPIRY_PRECISION_MISMATCH',
            'This batch number already exists with a different expiry precision.',
          );
        }
        const existingQuantityBase = existing.quantity_on_hand_base
          + existing.quarantined_quantity_base;
        if (existingQuantityBase > 0 && (
          existing.selling_price_paise_per_pack !== input.sellingPricePaisePerPack
          || existing.mrp_paise_per_pack !== input.mrpPaisePerPack
        )) {
          throw new AppError(
            'BATCH_PRICE_MISMATCH',
            'This batch already has stock on hand at a different selling price or MRP. Use a separate batch suffix if the printed MRP or price changed.',
          );
        }
        batchId = existing.id;
        previousBalance = existing.quantity_on_hand_base;
        quarantineBalanceAfter = existing.quarantined_quantity_base;
        const weightedCostBasisPaisePerPack = Math.round((
          (existingQuantityBase * existing.cost_basis_paise_per_pack)
          + (quantityAddedBase * input.purchasePricePaisePerPack)
        ) / (existingQuantityBase + quantityAddedBase));
        this.db.prepare(`
          UPDATE medicine_batches
          SET expiry_precision = ?, purchase_price_paise_per_pack = ?, cost_basis_paise_per_pack = ?,
              selling_price_paise_per_pack = ?,
              mrp_paise_per_pack = ?, quantity_on_hand_base = quantity_on_hand_base + ?,
              status = 'ACTIVE', updated_at_utc = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
          WHERE id = ?
        `).run(
          expiryPrecision,
          input.purchasePricePaisePerPack,
          weightedCostBasisPaisePerPack,
          input.sellingPricePaisePerPack,
          input.mrpPaisePerPack,
          quantityAddedBase,
          batchId,
        );
      } else {
        const inserted = this.db.prepare(`
          INSERT INTO medicine_batches(
            medicine_id, batch_number, expiry_date, expiry_precision, purchase_price_paise_per_pack,
            cost_basis_paise_per_pack, selling_price_paise_per_pack,
            mrp_paise_per_pack, quantity_on_hand_base
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          input.medicineId,
          batchNumber,
          input.expiryDate,
          expiryPrecision,
          input.purchasePricePaisePerPack,
          input.purchasePricePaisePerPack,
          input.sellingPricePaisePerPack,
          input.mrpPaisePerPack,
          quantityAddedBase,
        );
        batchId = Number(inserted.lastInsertRowid);
      }

      const balanceBase = previousBalance + quantityAddedBase;
      this.db.prepare(`
        INSERT INTO stock_movements(
          id, medicine_id, batch_id, movement_type, quantity_delta_base,
          balance_after_base, quarantine_balance_after_base,
          reference_type, reason, idempotency_key
        ) VALUES (?, ?, ?, 'OPENING_STOCK', ?, ?, ?, 'MANUAL_OPENING', ?, ?)
      `).run(
        randomUUID(),
        input.medicineId,
        batchId,
        quantityAddedBase,
        balanceBase,
        quarantineBalanceAfter,
        nullable(input.reason) ?? 'Opening or manually received stock',
        input.requestId,
      );
      this.audit.record('STOCK_RECEIVED', 'BATCH', batchId, {
        medicineId: input.medicineId,
        quantityAddedBase,
        balanceBase,
        batchNumber,
        expiryPrecision,
      });

      return { batchId, quantityAddedBase, balanceBase };
    });

    return receive();
  }

  listBatches(medicineId: number): Array<{
    id: number;
    batchNumber: string;
    expiryDate: string;
    purchasePricePaisePerPack: number;
    sellingPricePaisePerPack: number;
    mrpPaisePerPack: number;
    quantityOnHandBase: number;
    status: string;
  }> {
    const rows = this.db.prepare(`
      SELECT id, batch_number, expiry_date, purchase_price_paise_per_pack,
             selling_price_paise_per_pack, mrp_paise_per_pack,
             quantity_on_hand_base, status
      FROM medicine_batches
      WHERE medicine_id = ?
      ORDER BY expiry_date, batch_number
    `).all(medicineId) as BatchRow[];
    return rows.map((row) => ({
      id: row.id,
      batchNumber: row.batch_number,
      expiryDate: row.expiry_date,
      purchasePricePaisePerPack: row.purchase_price_paise_per_pack,
      sellingPricePaisePerPack: row.selling_price_paise_per_pack,
      mrpPaisePerPack: row.mrp_paise_per_pack,
      quantityOnHandBase: row.quantity_on_hand_base,
      status: row.status,
    }));
  }
}
