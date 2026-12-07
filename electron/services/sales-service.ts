import { randomUUID } from 'node:crypto';
import type { AppDatabase } from '../core/database';
import { AppError } from '../core/errors';
import {
  calculateGstLine,
  gstStateName,
  gstSupplyType,
  normalizeGstin,
  validateGstin,
  type GstPriceBasis,
  type GstSupplyType,
  type GstTaxCategory,
} from '../core/gst';
import type { PostSaleInput } from '../ipc/contracts';
import { AuditService } from './audit-service';

export type SaleableBatch = {
  medicineId: number;
  medicineCode: string;
  barcode: string;
  medicineName: string;
  genericName: string;
  strength: string;
  scheduleCategory: string;
  billingRestrictedReason: string;
  unitsPerPack: number;
  baseUnit: string;
  packLabel: string;
  batchId: number;
  batchNumber: string;
  expiryDate: string;
  quantityAvailableBase: number;
  sellingPricePaisePerPack: number;
  mrpPaisePerPack: number;
  hsnCode: string;
  gstTaxCategory: GstTaxCategory;
  gstBps: number;
  cessBps: number;
};

type SaleableBatchRow = {
  medicine_id: number;
  medicine_code: string;
  barcode: string | null;
  medicine_name: string;
  generic_name: string | null;
  strength: string | null;
  schedule_category: string;
  units_per_pack: number;
  base_unit: string;
  pack_label: string;
  hsn_code: string | null;
  default_gst_bps: number;
  gst_tax_category: GstTaxCategory;
  gst_cess_bps: number;
  batch_id: number;
  batch_number: string;
  expiry_date: string;
  quantity_on_hand_base: number;
  selling_price_paise_per_pack: number;
  mrp_paise_per_pack: number;
};

function mapSaleableBatch(row: SaleableBatchRow): SaleableBatch {
  return {
    medicineId: row.medicine_id,
    medicineCode: row.medicine_code,
    barcode: row.barcode ?? '',
    medicineName: row.medicine_name,
    genericName: row.generic_name ?? '',
    strength: row.strength ?? '',
    scheduleCategory: row.schedule_category,
    billingRestrictedReason: row.schedule_category === 'X'
      ? 'Schedule X billing requires a dedicated compliance workflow and is not enabled.'
      : '',
    unitsPerPack: row.units_per_pack,
    baseUnit: row.base_unit,
    packLabel: row.pack_label,
    batchId: row.batch_id,
    batchNumber: row.batch_number,
    expiryDate: row.expiry_date,
    quantityAvailableBase: row.quantity_on_hand_base,
    sellingPricePaisePerPack: row.selling_price_paise_per_pack,
    mrpPaisePerPack: row.mrp_paise_per_pack,
    hsnCode: row.hsn_code ?? '',
    gstTaxCategory: row.gst_tax_category,
    gstBps: row.default_gst_bps,
    cessBps: row.gst_cess_bps,
  };
}

export type InvoiceLineDetail = {
  id: number;
  medicineId: number;
  batchId: number;
  medicineName: string;
  batchNumber: string;
  expiryDate: string;
  quantityBase: number;
  unitsPerPack: number;
  baseUnit: string;
  packLabel: string;
  sellingPricePaisePerPack: number;
  mrpPaisePerPack: number;
  lineSubtotalPaise: number;
  discountPaise: number;
  taxPaise: number;
  lineTotalPaise: number;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  utgstPaise: number;
  igstPaise: number;
  cessPaise: number;
  hsnCode: string;
  gstTaxCategory: GstTaxCategory;
  gstBps: number;
  cessBps: number;
};

export type InvoiceDetail = {
  id: number;
  invoiceNumber: string;
  patientId: number | null;
  patientName: string;
  patientPhone: string;
  prescriberName: string;
  prescriberAddress: string;
  subtotalPaise: number;
  discountPaise: number;
  taxPaise: number;
  totalPaise: number;
  amountPaidPaise: number;
  returnedPaise: number;
  externalRefundPaise: number;
  creditReductionPaise: number;
  netTotalPaise: number;
  netPaidPaise: number;
  balanceDuePaise: number;
  paymentStatus: 'PAID' | 'PARTIAL' | 'DUE';
  paymentMethod: string;
  status: string;
  createdAtUtc: string;
  storeName: string;
  storeAddress: string;
  storePhone: string;
  drugLicenceNumber: string;
  gstin: string;
  gstEnabled: boolean;
  gstRegisteredName: string;
  supplierStateCode: string;
  recipientName: string;
  recipientGstin: string;
  recipientAddress: string;
  placeOfSupplyStateCode: string;
  placeOfSupplyStateName: string;
  gstSupplyType: GstSupplyType;
  gstPriceBasis: GstPriceBasis;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  utgstPaise: number;
  igstPaise: number;
  cessPaise: number;
  notes: string;
  lines: InvoiceLineDetail[];
};

type BatchSaleRow = {
  medicine_id: number;
  medicine_name: string;
  generic_name: string | null;
  strength: string | null;
  schedule_category: string;
  units_per_pack: number;
  base_unit: string;
  pack_label: string;
  default_gst_bps: number;
  hsn_code: string | null;
  gst_tax_category: GstTaxCategory;
  gst_cess_bps: number;
  batch_id: number;
  batch_number: string;
  expiry_date: string;
  quantity_on_hand_base: number;
  quarantined_quantity_base: number;
  cost_basis_paise_per_pack: number;
  selling_price_paise_per_pack: number;
  mrp_paise_per_pack: number;
};

function financialYear(date = new Date()): string {
  const year = date.getFullYear();
  const start = date.getMonth() >= 3 ? year : year - 1;
  return `${start}-${String(start + 1).slice(-2)}`;
}

function localIsoDate(date = new Date()): string {
  const offset = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 10);
}

function getSetting(db: AppDatabase, key: string, fallback = ''): string {
  const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as { value: string } | undefined;
  return row?.value ?? fallback;
}

export class SalesService {
  private readonly audit: AuditService;

  constructor(private readonly db: AppDatabase) {
    this.audit = new AuditService(db);
  }

  private hasSalesLineMrpSnapshot(): boolean {
    const columns = this.db.pragma('table_info(sales_invoice_lines)') as Array<{ name: string }>;
    return columns.some((column) => column.name === 'mrp_paise_per_pack_snapshot');
  }

  searchSaleableBatches(query: string): SaleableBatch[] {
    const search = `%${query}%`;
    const rows = this.db.prepare(`
      SELECT
        m.id AS medicine_id,
        m.medicine_code,
        m.barcode,
        m.name AS medicine_name,
        m.generic_name,
        m.strength,
        m.schedule_category,
        m.units_per_pack,
        m.base_unit,
        m.pack_label,
        m.hsn_code,
        m.default_gst_bps,
        m.gst_tax_category,
        m.gst_cess_bps,
        b.id AS batch_id,
        b.batch_number,
        b.expiry_date,
        b.quantity_on_hand_base,
        b.selling_price_paise_per_pack,
        b.mrp_paise_per_pack
      FROM medicine_batches b
      JOIN medicines m ON m.id = b.medicine_id
      WHERE m.is_active = 1
        AND b.status = 'ACTIVE'
        AND b.quantity_on_hand_base > 0
        AND b.expiry_date > date('now', 'localtime')
        AND (
          m.name LIKE ? COLLATE NOCASE
          OR COALESCE(m.generic_name, '') LIKE ? COLLATE NOCASE
          OR COALESCE(m.barcode, '') LIKE ? COLLATE NOCASE
          OR COALESCE(m.medicine_code, '') LIKE ? COLLATE NOCASE
          OR b.batch_number LIKE ? COLLATE NOCASE
        )
      ORDER BY m.name COLLATE NOCASE, b.expiry_date, b.batch_number
      LIMIT 100
    `).all(search, search, search, search, search) as SaleableBatchRow[];

    return rows.map(mapSaleableBatch);
  }

  getSaleableBatchesByIds(batchIds: number[]): SaleableBatch[] {
    if (batchIds.length === 0) return [];
    const placeholders = batchIds.map(() => '?').join(', ');
    const rows = this.db.prepare(`
      SELECT
        m.id AS medicine_id,
        m.medicine_code,
        m.barcode,
        m.name AS medicine_name,
        m.generic_name,
        m.strength,
        m.schedule_category,
        m.units_per_pack,
        m.base_unit,
        m.pack_label,
        m.hsn_code,
        m.default_gst_bps,
        m.gst_tax_category,
        m.gst_cess_bps,
        b.id AS batch_id,
        b.batch_number,
        b.expiry_date,
        b.quantity_on_hand_base,
        b.selling_price_paise_per_pack,
        b.mrp_paise_per_pack
      FROM medicine_batches b
      JOIN medicines m ON m.id = b.medicine_id
      WHERE b.id IN (${placeholders})
        AND m.is_active = 1
        AND b.status = 'ACTIVE'
        AND b.quantity_on_hand_base > 0
        AND b.expiry_date > date('now', 'localtime')
      ORDER BY b.id
    `).all(...batchIds) as SaleableBatchRow[];
    return rows.map(mapSaleableBatch);
  }

  postSale(input: PostSaleInput): InvoiceDetail {
    const post = this.db.transaction(() => {
      const existing = this.db.prepare('SELECT id FROM sales_invoices WHERE idempotency_key = ?')
        .get(input.requestId) as { id: number } | undefined;
      if (existing) return existing.id;

      const combined = new Map<number, { medicineId: number; batchId: number; quantityBase: number }>();
      for (const line of input.lines) {
        const current = combined.get(line.batchId);
        if (current) {
          if (current.medicineId !== line.medicineId) {
            throw new AppError('INVALID_SALE_LINE', 'A batch was linked to the wrong medicine.');
          }
          current.quantityBase += line.quantityBase;
        } else {
          combined.set(line.batchId, { ...line });
        }
      }

      let patient: { id: number; full_name: string; phone: string | null; address: string | null } | undefined;
      if (input.patientId) {
        patient = this.db.prepare('SELECT id, full_name, phone, address FROM patients WHERE id = ? AND is_active = 1')
          .get(input.patientId) as typeof patient;
        if (!patient) throw new AppError('PATIENT_NOT_FOUND', 'The selected patient could not be found.');
      }
      if (getSetting(this.db, 'patient_required_for_sale', 'false') === 'true' && !patient) {
        throw new AppError('PATIENT_REQUIRED', 'Select or create a patient before completing this bill.');
      }

      const lineRows = [...combined.values()].map((line) => {
        const row = this.db.prepare(`
          SELECT
            m.id AS medicine_id, m.name AS medicine_name, m.generic_name, m.strength,
            m.schedule_category, m.units_per_pack, m.base_unit, m.pack_label,
            m.default_gst_bps, m.hsn_code, m.gst_tax_category, m.gst_cess_bps,
            b.id AS batch_id, b.batch_number, b.expiry_date,
            b.quantity_on_hand_base, b.quarantined_quantity_base, b.cost_basis_paise_per_pack,
            b.selling_price_paise_per_pack, b.mrp_paise_per_pack
          FROM medicine_batches b
          JOIN medicines m ON m.id = b.medicine_id
          WHERE b.id = ? AND m.id = ? AND m.is_active = 1 AND b.status = 'ACTIVE'
        `).get(line.batchId, line.medicineId) as BatchSaleRow | undefined;
        if (!row) throw new AppError('BATCH_NOT_AVAILABLE', 'A selected batch is no longer available.');
        if (row.expiry_date <= localIsoDate()) {
          throw new AppError('EXPIRED_BATCH', `${row.medicine_name} batch ${row.batch_number} has expired.`);
        }
        if (row.quantity_on_hand_base < line.quantityBase) {
          throw new AppError('INSUFFICIENT_STOCK', `Only ${row.quantity_on_hand_base} base units of ${row.medicine_name} remain in batch ${row.batch_number}.`);
        }
        if (row.schedule_category === 'X') {
          throw new AppError('SCHEDULE_X_RESTRICTED', 'Schedule X sales require a dedicated compliance workflow and are not enabled.');
        }
        return { input: line, row };
      });

      const hasScheduleH1 = lineRows.some(({ row }) => row.schedule_category === 'H1');
      const hasPrescriptionMedicine = lineRows.some(({ row }) => row.schedule_category === 'H' || row.schedule_category === 'H1');
      if (hasPrescriptionMedicine && !input.prescriberName) {
        throw new AppError('PRESCRIBER_REQUIRED', 'Prescriber name is required for Schedule H or H1 medicines.');
      }
      if (hasScheduleH1 && (!patient || !input.prescriberAddress)) {
        throw new AppError('H1_RECORD_REQUIRED', 'Schedule H1 sales require a saved patient and the prescriber address.');
      }

      const gstEnabled = getSetting(this.db, 'gst_enabled', 'false') === 'true';
      const storeGstin = gstEnabled ? normalizeGstin(getSetting(this.db, 'gstin')) : '';
      const storeStateCode = gstEnabled ? getSetting(this.db, 'gst_state_code') : '';
      const gstRegisteredName = gstEnabled
        ? getSetting(this.db, 'gst_registered_name', getSetting(this.db, 'store_name', 'Madina Medical'))
        : '';
      const priceBasis: GstPriceBasis = getSetting(this.db, 'gst_price_basis', 'INCLUSIVE') === 'EXCLUSIVE'
        ? 'EXCLUSIVE'
        : 'INCLUSIVE';
      const placeOfSupplyStateCode = gstEnabled
        ? (input.placeOfSupplyStateCode
          || getSetting(this.db, 'gst_default_place_of_supply_code')
          || storeStateCode)
        : '';
      const supplyType = gstEnabled ? gstSupplyType(storeStateCode, placeOfSupplyStateCode) : 'NONE';
      if (gstEnabled) {
        const storeValidation = validateGstin(storeGstin);
        if (!storeValidation.valid || storeValidation.stateCode !== storeStateCode || supplyType === 'NONE') {
          throw new AppError('GST_CONFIGURATION_INVALID', 'Review the GSTIN, business state and place of supply in Settings before billing.');
        }
        const missingTaxProfile = lineRows.find(({ row }) => row.gst_tax_category === 'UNSET' || !row.hsn_code);
        if (missingTaxProfile) {
          throw new AppError(
            'GST_TAX_PROFILE_REQUIRED',
            `Add an HSN code and GST tax profile to ${missingTaxProfile.row.medicine_name} before GST billing.`,
          );
        }
      }
      const recipientGstin = normalizeGstin(input.recipientGstin);
      if (recipientGstin) {
        const recipientValidation = validateGstin(recipientGstin);
        if (!recipientValidation.valid) throw new AppError('RECIPIENT_GSTIN_INVALID', recipientValidation.error);
        if (!input.recipientName.trim()) {
          throw new AppError('RECIPIENT_NAME_REQUIRED', 'Enter the registered recipient name for a B2B GST invoice.');
        }
        if (!input.recipientAddress.trim()) {
          throw new AppError('RECIPIENT_ADDRESS_REQUIRED', 'Enter the registered recipient address for a B2B GST invoice.');
        }
      }

      const baseLines = lineRows.map(({ input: line, row }) => ({
        input: line,
        row,
        grossPaise: Math.round(
          (line.quantityBase * row.selling_price_paise_per_pack) / row.units_per_pack,
        ),
      }));
      const subtotalPaise = baseLines.reduce((sum, line) => sum + line.grossPaise, 0);
      if (input.discountPaise > subtotalPaise) {
        throw new AppError('DISCOUNT_TOO_HIGH', 'Discount cannot be greater than the sale subtotal.');
      }
      let allocatedDiscount = 0;
      let runningCgst = 0;
      let runningStateOrUtGst = 0;
      const calculated = baseLines.map(({ input: line, row, grossPaise }, index) => {
        if (row.selling_price_paise_per_pack > row.mrp_paise_per_pack) {
          throw new AppError('PRICE_ABOVE_MRP', `${row.medicine_name}'s selling price cannot exceed MRP.`);
        }
        const lineDiscount = index === baseLines.length - 1
          ? input.discountPaise - allocatedDiscount
          : Math.floor((input.discountPaise * grossPaise) / Math.max(subtotalPaise, 1));
        allocatedDiscount += lineDiscount;
        const calculation = calculateGstLine({
          grossPaise,
          discountPaise: lineDiscount,
          category: gstEnabled ? row.gst_tax_category : 'NON_GST',
          gstBps: row.default_gst_bps,
          cessBps: row.gst_cess_bps,
          priceBasis,
          supplyType,
          oddSplitPreference: runningCgst <= runningStateOrUtGst ? 'CGST' : 'SGST',
        });
        runningCgst += calculation.cgstPaise;
        runningStateOrUtGst += calculation.sgstPaise + calculation.utgstPaise;
        if (gstEnabled && priceBasis === 'EXCLUSIVE') {
          const packTotal = calculateGstLine({
            grossPaise: row.selling_price_paise_per_pack,
            discountPaise: 0,
            category: row.gst_tax_category,
            gstBps: row.default_gst_bps,
            cessBps: row.gst_cess_bps,
            priceBasis,
            supplyType,
          }).totalPaise;
          if (packTotal > row.mrp_paise_per_pack) {
            throw new AppError('GST_PRICE_ABOVE_MRP', `${row.medicine_name}'s price including GST would exceed MRP.`);
          }
        } else if (calculation.totalPaise > Math.round((line.quantityBase * row.mrp_paise_per_pack) / row.units_per_pack)) {
          throw new AppError('PRICE_ABOVE_MRP', `${row.medicine_name}'s billed total exceeds MRP.`);
        }
        return { input: line, row, grossPaise, calculation };
      });
      const taxablePaise = calculated.reduce((sum, line) => sum + line.calculation.taxablePaise, 0);
      const cgstPaise = calculated.reduce((sum, line) => sum + line.calculation.cgstPaise, 0);
      const sgstPaise = calculated.reduce((sum, line) => sum + line.calculation.sgstPaise, 0);
      const utgstPaise = calculated.reduce((sum, line) => sum + line.calculation.utgstPaise, 0);
      const igstPaise = calculated.reduce((sum, line) => sum + line.calculation.igstPaise, 0);
      const cessPaise = calculated.reduce((sum, line) => sum + line.calculation.cessPaise, 0);
      const taxPaise = cgstPaise + sgstPaise + utgstPaise + igstPaise + cessPaise;
      const totalPaise = calculated.reduce((sum, line) => sum + line.calculation.totalPaise, 0);
      if (input.expectedTotalPaise != null && input.expectedTotalPaise !== totalPaise) {
        throw new AppError(
          'SALE_TOTAL_CHANGED',
          'The bill total changed because stock pricing or tax settings were updated. Review the refreshed bill before saving.',
        );
      }
      const amountPaidPaise = input.amountPaidPaise ?? (input.paymentMethod === 'CREDIT' ? 0 : totalPaise);
      if (amountPaidPaise > totalPaise) {
        throw new AppError('PAYMENT_EXCEEDS_TOTAL', 'Amount received cannot be greater than the invoice total.');
      }
      if (amountPaidPaise < totalPaise && !patient) {
        throw new AppError('PATIENT_REQUIRED_FOR_CREDIT', 'Select or create a patient before leaving any balance outstanding.');
      }

      const fy = financialYear();
      const sequence = this.db.prepare(`
        INSERT INTO invoice_sequences(financial_year, last_number)
        VALUES (?, 1)
        ON CONFLICT(financial_year) DO UPDATE SET last_number = last_number + 1
        RETURNING last_number
      `).get(fy) as { last_number: number };
      const prefix = getSetting(this.db, 'invoice_prefix', 'MM').toUpperCase();
      const invoiceNumber = `${prefix}/${fy}/${String(sequence.last_number).padStart(6, '0')}`;

      const inserted = this.db.prepare(`
        INSERT INTO sales_invoices(
          invoice_number, patient_id, patient_name_snapshot, patient_phone_snapshot,
          prescriber_name_snapshot, prescriber_address_snapshot,
          subtotal_paise, discount_paise, tax_paise, total_paise,
          payment_method, idempotency_key,
          store_name_snapshot, store_address_snapshot, store_phone_snapshot,
          drug_licence_snapshot, gstin_snapshot, notes,
          gst_enabled_snapshot, gst_registered_name_snapshot,
          supplier_state_code_snapshot, recipient_name_snapshot,
          recipient_gstin_snapshot, recipient_address_snapshot,
          place_of_supply_state_code_snapshot, place_of_supply_state_name_snapshot,
          gst_supply_type_snapshot, gst_price_basis_snapshot,
          taxable_paise, cgst_paise, sgst_paise, utgst_paise, igst_paise, cess_paise
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        invoiceNumber,
        patient?.id ?? null,
        patient?.full_name ?? null,
        patient?.phone ?? null,
        input.prescriberName || null,
        input.prescriberAddress || null,
        subtotalPaise,
        input.discountPaise,
        taxPaise,
        totalPaise,
        input.paymentMethod,
        input.requestId,
        getSetting(this.db, 'store_name', 'Madina Medical'),
        getSetting(this.db, 'store_address'),
        getSetting(this.db, 'store_phone'),
        getSetting(this.db, 'drug_licence_number'),
        storeGstin,
        input.notes,
        gstEnabled ? 1 : 0,
        gstRegisteredName,
        storeStateCode,
        input.recipientName || patient?.full_name || '',
        recipientGstin,
        input.recipientAddress || patient?.address || '',
        placeOfSupplyStateCode,
        gstStateName(placeOfSupplyStateCode),
        supplyType,
        priceBasis,
        taxablePaise,
        cgstPaise,
        sgstPaise,
        utgstPaise,
        igstPaise,
        cessPaise,
      );
      const invoiceId = Number(inserted.lastInsertRowid);

      if (amountPaidPaise > 0) {
        this.db.prepare(`
          INSERT INTO invoice_payments(
            sales_invoice_id, patient_id, amount_paise, payment_method, note, idempotency_key
          ) VALUES (?, ?, ?, ?, 'Payment received while posting invoice', ?)
        `).run(invoiceId, patient?.id ?? null, amountPaidPaise, input.paymentMethod, `${input.requestId}:payment`);
      }

      const includeMrpSnapshot = this.hasSalesLineMrpSnapshot();
      calculated.forEach(({ input: line, row, grossPaise, calculation }) => {
        if (includeMrpSnapshot) {
          this.db.prepare(`
            INSERT INTO sales_invoice_lines(
              invoice_id, medicine_id, batch_id, medicine_name_snapshot,
              batch_number_snapshot, expiry_date_snapshot, quantity_base,
              unit_price_paise_per_base, line_subtotal_paise, discount_paise,
              gst_bps, tax_paise, line_total_paise,
              units_per_pack_snapshot, base_unit_snapshot, pack_label_snapshot,
              selling_price_paise_per_pack_snapshot, mrp_paise_per_pack_snapshot,
              hsn_code_snapshot, gst_tax_category_snapshot, cess_bps, taxable_paise,
              cgst_paise, sgst_paise, utgst_paise, igst_paise, cess_paise,
              inventory_cost_paise
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            invoiceId,
            row.medicine_id,
            row.batch_id,
            [row.medicine_name, row.strength].filter(Boolean).join(' '),
            row.batch_number,
            row.expiry_date,
            line.quantityBase,
            Math.round(row.selling_price_paise_per_pack / row.units_per_pack),
            grossPaise,
            calculation.discountPaise,
            gstEnabled ? row.default_gst_bps : 0,
            calculation.taxPaise,
            calculation.totalPaise,
            row.units_per_pack,
            row.base_unit,
            row.pack_label,
            row.selling_price_paise_per_pack,
            row.mrp_paise_per_pack,
            row.hsn_code ?? '',
            gstEnabled ? row.gst_tax_category : 'NON_GST',
            gstEnabled ? row.gst_cess_bps : 0,
            calculation.taxablePaise,
            calculation.cgstPaise,
            calculation.sgstPaise,
            calculation.utgstPaise,
            calculation.igstPaise,
            calculation.cessPaise,
            Math.round((line.quantityBase * row.cost_basis_paise_per_pack) / row.units_per_pack),
          );
        } else {
          this.db.prepare(`
            INSERT INTO sales_invoice_lines(
              invoice_id, medicine_id, batch_id, medicine_name_snapshot,
              batch_number_snapshot, expiry_date_snapshot, quantity_base,
              unit_price_paise_per_base, line_subtotal_paise, discount_paise,
              gst_bps, tax_paise, line_total_paise,
              units_per_pack_snapshot, base_unit_snapshot, pack_label_snapshot,
              selling_price_paise_per_pack_snapshot,
              hsn_code_snapshot, gst_tax_category_snapshot, cess_bps, taxable_paise,
              cgst_paise, sgst_paise, utgst_paise, igst_paise, cess_paise,
              inventory_cost_paise
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            invoiceId,
            row.medicine_id,
            row.batch_id,
            [row.medicine_name, row.strength].filter(Boolean).join(' '),
            row.batch_number,
            row.expiry_date,
            line.quantityBase,
            Math.round(row.selling_price_paise_per_pack / row.units_per_pack),
            grossPaise,
            calculation.discountPaise,
            gstEnabled ? row.default_gst_bps : 0,
            calculation.taxPaise,
            calculation.totalPaise,
            row.units_per_pack,
            row.base_unit,
            row.pack_label,
            row.selling_price_paise_per_pack,
            row.hsn_code ?? '',
            gstEnabled ? row.gst_tax_category : 'NON_GST',
            gstEnabled ? row.gst_cess_bps : 0,
            calculation.taxablePaise,
            calculation.cgstPaise,
            calculation.sgstPaise,
            calculation.utgstPaise,
            calculation.igstPaise,
            calculation.cessPaise,
            Math.round((line.quantityBase * row.cost_basis_paise_per_pack) / row.units_per_pack),
          );
        }

        const changed = this.db.prepare(`
          UPDATE medicine_batches
          SET quantity_on_hand_base = quantity_on_hand_base - ?,
              status = CASE
                WHEN quantity_on_hand_base - ? > 0 THEN 'ACTIVE'
                WHEN quarantined_quantity_base > 0 THEN 'QUARANTINED'
                ELSE 'CLOSED'
              END,
              updated_at_utc = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
          WHERE id = ? AND quantity_on_hand_base >= ?
        `).run(line.quantityBase, line.quantityBase, row.batch_id, line.quantityBase);
        if (changed.changes !== 1) {
          throw new AppError('INSUFFICIENT_STOCK', `${row.medicine_name} stock changed before the bill was saved. Review the cart and try again.`);
        }
        const balance = row.quantity_on_hand_base - line.quantityBase;
        this.db.prepare(`
          INSERT INTO stock_movements(
            id, medicine_id, batch_id, movement_type, quantity_delta_base,
            balance_after_base, quarantine_balance_after_base,
            reference_type, reference_id, reason, idempotency_key
          ) VALUES (?, ?, ?, 'SALE', ?, ?, ?, 'SALES_INVOICE', ?, ?, ?)
        `).run(
          randomUUID(),
          row.medicine_id,
          row.batch_id,
          -line.quantityBase,
          balance,
          row.quarantined_quantity_base,
          String(invoiceId),
          invoiceNumber,
          `${input.requestId}:${row.batch_id}`,
        );
      });

      this.audit.record('SALE_POSTED', 'SALES_INVOICE', invoiceId, {
        invoiceNumber,
        totalPaise,
        amountPaidPaise,
        balanceDuePaise: totalPaise - amountPaidPaise,
        paymentMethod: input.paymentMethod,
        lineCount: calculated.length,
      });
      return invoiceId;
    });

    return this.getInvoice(post());
  }

  listSales(query: string, limit: number, returnableOnly = false): Array<{
    id: number;
    invoiceNumber: string;
    patientName: string;
    patientPhone: string;
    totalPaise: number;
    amountPaidPaise: number;
    balanceDuePaise: number;
    paymentStatus: 'PAID' | 'PARTIAL' | 'DUE';
    paymentMethod: string;
    status: string;
    createdAtUtc: string;
    itemCount: number;
  }> {
    const search = `%${query}%`;
    const rows = this.db.prepare(`
      SELECT si.id, si.invoice_number, si.patient_name_snapshot, si.patient_phone_snapshot,
             si.total_paise, si.payment_method, si.status, si.created_at_utc,
             COALESCE((SELECT SUM(ip.amount_paise) FROM invoice_payments ip WHERE ip.sales_invoice_id = si.id), 0) AS amount_paid_paise,
             COALESCE((SELECT SUM(sr.total_refund_paise) FROM sales_returns sr WHERE sr.sales_invoice_id = si.id AND sr.status = 'POSTED'), 0) AS returned_paise,
             COALESCE((SELECT SUM(sr.external_refund_paise) FROM sales_returns sr WHERE sr.sales_invoice_id = si.id AND sr.status = 'POSTED'), 0) AS external_refund_paise,
             COUNT(sl.id) AS item_count
      FROM sales_invoices si
      LEFT JOIN sales_invoice_lines sl ON sl.invoice_id = si.id
      WHERE (
        si.invoice_number LIKE ? COLLATE NOCASE
        OR COALESCE(si.patient_name_snapshot, '') LIKE ? COLLATE NOCASE
        OR COALESCE(si.patient_phone_snapshot, '') LIKE ?
      )
      AND (? = 0 OR (
        si.status = 'POSTED'
        AND EXISTS (
          SELECT 1 FROM sales_invoice_lines candidate
          WHERE candidate.invoice_id = si.id
          AND candidate.quantity_base > COALESCE((
            SELECT SUM(rl.quantity_base)
            FROM sales_return_lines rl
            JOIN sales_returns r ON r.id = rl.sales_return_id AND r.status = 'POSTED'
            WHERE rl.sales_invoice_line_id = candidate.id
          ), 0)
        )
      ))
      GROUP BY si.id
      ORDER BY si.created_at_utc DESC, si.id DESC
      LIMIT ?
    `).all(search, search, search, Number(returnableOnly), limit) as Array<{
      id: number;
      invoice_number: string;
      patient_name_snapshot: string | null;
      patient_phone_snapshot: string | null;
      total_paise: number;
      amount_paid_paise: number;
      returned_paise: number;
      external_refund_paise: number;
      payment_method: string;
      status: string;
      created_at_utc: string;
      item_count: number;
    }>;
    return rows.map((row) => {
      const netPaidPaise = Math.max(0, row.amount_paid_paise - row.external_refund_paise);
      const netTotalPaise = Math.max(0, row.total_paise - row.returned_paise);
      const balanceDuePaise = Math.max(0, netTotalPaise - netPaidPaise);
      return {
      id: row.id,
      invoiceNumber: row.invoice_number,
      patientName: row.patient_name_snapshot ?? 'Walk-in customer',
      patientPhone: row.patient_phone_snapshot ?? '',
      totalPaise: row.total_paise,
      amountPaidPaise: row.amount_paid_paise,
      balanceDuePaise,
      paymentStatus: balanceDuePaise === 0 ? 'PAID' : netPaidPaise > 0 && netTotalPaise > 0 ? 'PARTIAL' : 'DUE',
      paymentMethod: row.payment_method,
      status: row.status,
      createdAtUtc: row.created_at_utc,
      itemCount: row.item_count,
      };
    });
  }

  getInvoice(invoiceId: number): InvoiceDetail {
    const row = this.db.prepare(`
      SELECT * FROM sales_invoices WHERE id = ?
    `).get(invoiceId) as Record<string, unknown> | undefined;
    if (!row) throw new AppError('INVOICE_NOT_FOUND', 'Invoice not found.');

    const payment = this.db.prepare(`
      SELECT COALESCE(SUM(amount_paise), 0) AS amount_paid_paise
      FROM invoice_payments WHERE sales_invoice_id = ?
    `).get(invoiceId) as { amount_paid_paise: number };
    const returned = this.db.prepare(`
      SELECT COALESCE(SUM(total_refund_paise), 0) AS returned_paise,
             COALESCE(SUM(external_refund_paise), 0) AS external_refund_paise,
             COALESCE(SUM(credit_reduction_paise), 0) AS credit_reduction_paise
      FROM sales_returns WHERE sales_invoice_id = ? AND status = 'POSTED'
    `).get(invoiceId) as {
      returned_paise: number;
      external_refund_paise: number;
      credit_reduction_paise: number;
    };
    const netTotalPaise = Math.max(0, (row.total_paise as number) - returned.returned_paise);
    const netPaidPaise = Math.max(0, payment.amount_paid_paise - returned.external_refund_paise);
    const balanceDuePaise = Math.max(0, netTotalPaise - netPaidPaise);

    const includeMrpSnapshot = this.hasSalesLineMrpSnapshot();
    const lines = this.db.prepare(`
      SELECT id, medicine_id, batch_id, medicine_name_snapshot, batch_number_snapshot,
             expiry_date_snapshot, quantity_base, line_subtotal_paise, discount_paise,
             tax_paise, line_total_paise, units_per_pack_snapshot, base_unit_snapshot,
             pack_label_snapshot, selling_price_paise_per_pack_snapshot,
             ${includeMrpSnapshot ? 'mrp_paise_per_pack_snapshot,' : '0 AS mrp_paise_per_pack_snapshot,'}
             hsn_code_snapshot, gst_tax_category_snapshot, gst_bps, cess_bps,
             taxable_paise, cgst_paise, sgst_paise, utgst_paise, igst_paise, cess_paise
      FROM sales_invoice_lines WHERE invoice_id = ? ORDER BY id
    `).all(invoiceId) as Array<Record<string, unknown>>;

    return {
      id: row.id as number,
      invoiceNumber: row.invoice_number as string,
      patientId: row.patient_id as number | null,
      patientName: (row.patient_name_snapshot as string | null) ?? 'Walk-in customer',
      patientPhone: (row.patient_phone_snapshot as string | null) ?? '',
      prescriberName: (row.prescriber_name_snapshot as string | null) ?? '',
      prescriberAddress: (row.prescriber_address_snapshot as string | null) ?? '',
      subtotalPaise: row.subtotal_paise as number,
      discountPaise: row.discount_paise as number,
      taxPaise: row.tax_paise as number,
      totalPaise: row.total_paise as number,
      amountPaidPaise: payment.amount_paid_paise,
      returnedPaise: returned.returned_paise,
      externalRefundPaise: returned.external_refund_paise,
      creditReductionPaise: returned.credit_reduction_paise,
      netTotalPaise,
      netPaidPaise,
      balanceDuePaise,
      paymentStatus: balanceDuePaise === 0 ? 'PAID' : netPaidPaise > 0 && netTotalPaise > 0 ? 'PARTIAL' : 'DUE',
      paymentMethod: row.payment_method as string,
      status: row.status as string,
      createdAtUtc: row.created_at_utc as string,
      storeName: row.store_name_snapshot as string,
      storeAddress: row.store_address_snapshot as string,
      storePhone: row.store_phone_snapshot as string,
      drugLicenceNumber: row.drug_licence_snapshot as string,
      gstin: row.gstin_snapshot as string,
      gstEnabled: (row.gst_enabled_snapshot as number) === 1,
      gstRegisteredName: row.gst_registered_name_snapshot as string,
      supplierStateCode: row.supplier_state_code_snapshot as string,
      recipientName: row.recipient_name_snapshot as string,
      recipientGstin: row.recipient_gstin_snapshot as string,
      recipientAddress: row.recipient_address_snapshot as string,
      placeOfSupplyStateCode: row.place_of_supply_state_code_snapshot as string,
      placeOfSupplyStateName: row.place_of_supply_state_name_snapshot as string,
      gstSupplyType: row.gst_supply_type_snapshot as GstSupplyType,
      gstPriceBasis: row.gst_price_basis_snapshot as GstPriceBasis,
      taxablePaise: row.taxable_paise as number,
      cgstPaise: row.cgst_paise as number,
      sgstPaise: row.sgst_paise as number,
      utgstPaise: row.utgst_paise as number,
      igstPaise: row.igst_paise as number,
      cessPaise: row.cess_paise as number,
      notes: row.notes as string,
      lines: lines.map((line) => ({
        id: line.id as number,
        medicineId: line.medicine_id as number,
        batchId: line.batch_id as number,
        medicineName: line.medicine_name_snapshot as string,
        batchNumber: line.batch_number_snapshot as string,
        expiryDate: line.expiry_date_snapshot as string,
        quantityBase: line.quantity_base as number,
        unitsPerPack: line.units_per_pack_snapshot as number,
        baseUnit: line.base_unit_snapshot as string,
        packLabel: line.pack_label_snapshot as string,
        sellingPricePaisePerPack: line.selling_price_paise_per_pack_snapshot as number,
        mrpPaisePerPack: (line.mrp_paise_per_pack_snapshot as number | undefined) ?? 0,
        lineSubtotalPaise: line.line_subtotal_paise as number,
        discountPaise: line.discount_paise as number,
        taxPaise: line.tax_paise as number,
        lineTotalPaise: line.line_total_paise as number,
        taxablePaise: line.taxable_paise as number,
        cgstPaise: line.cgst_paise as number,
        sgstPaise: line.sgst_paise as number,
        utgstPaise: line.utgst_paise as number,
        igstPaise: line.igst_paise as number,
        cessPaise: line.cess_paise as number,
        hsnCode: line.hsn_code_snapshot as string,
        gstTaxCategory: line.gst_tax_category_snapshot as GstTaxCategory,
        gstBps: line.gst_bps as number,
        cessBps: line.cess_bps as number,
      })),
    };
  }
}
