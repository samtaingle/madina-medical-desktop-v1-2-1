import { randomUUID } from 'node:crypto';
import type { AppDatabase } from '../core/database';
import { isLastCalendarDayOfMonth } from '../core/dates';
import { AppError } from '../core/errors';
import { gstSupplyType, splitGstIntoComponents, validateGstin, type GstSupplyType } from '../core/gst';
import type { PostPurchaseInput } from '../ipc/contracts';
import { AuditService } from './audit-service';

type PreparedLine = {
  input: PostPurchaseInput['lines'][number];
  batchNumber: string;
  medicine: {
    id: number;
    name: string;
    strength: string | null;
    hsn_code: string | null;
    units_per_pack: number;
    pack_label: string;
    base_unit: string;
    completion_status: 'INCOMPLETE' | 'COMPLETE';
  };
  purchasedQuantityBase: number;
  freeQuantityBase: number;
  receivedQuantityBase: number;
  lineSubtotalPaise: number;
  taxPaise: number;
  cessPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  utgstPaise: number;
  igstPaise: number;
  lineTotalPaise: number;
  inventoryCostPaise: number;
};

export type PurchaseListItem = {
  id: number;
  supplierId: number;
  supplierName: string;
  supplierInvoiceNumber: string;
  invoiceDate: string;
  subtotalPaise: number;
  discountPaise: number;
  taxPaise: number;
  totalPaise: number;
  status: string;
  createdAtUtc: string;
  lineCount: number;
  receivedQuantityBase: number;
};

export type PurchaseDetail = PurchaseListItem & {
  supplierGstin: string;
  supplierDrugLicenceNumber: string;
  notes: string;
  lines: Array<{
    id: number;
    medicineId: number;
    batchId: number;
    medicineName: string;
    hsnCode: string;
    batchNumber: string;
    expiryDate: string;
    manufacturingDate: string;
    unitsPerPack: number;
    packLabel: string;
    baseUnit: string;
    purchasedQuantityBase: number;
    freeQuantityBase: number;
    receivedQuantityBase: number;
    purchasePricePaisePerPack: number;
    sellingPricePaisePerPack: number;
    mrpPaisePerPack: number;
    lineSubtotalPaise: number;
    discountPaise: number;
    gstBps: number;
    taxPaise: number;
    lineTotalPaise: number;
  }>;
};

function localIsoDate(): string {
  const now = new Date();
  const offset = now.getTimezoneOffset() * 60_000;
  return new Date(now.getTime() - offset).toISOString().slice(0, 10);
}

function nullable(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function getSetting(db: AppDatabase, key: string, fallback = ''): string {
  const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as { value: string } | undefined;
  return row?.value ?? fallback;
}

export class PurchaseService {
  private readonly audit: AuditService;

  constructor(private readonly db: AppDatabase) {
    this.audit = new AuditService(db);
  }

  postPurchase(input: PostPurchaseInput): PurchaseDetail {
    const post = this.db.transaction(() => {
      const duplicateRequest = this.db.prepare(
        'SELECT id FROM purchase_invoices WHERE idempotency_key = ?',
      ).get(input.requestId) as { id: number } | undefined;
      if (duplicateRequest) return duplicateRequest.id;

      if (input.invoiceDate > localIsoDate()) {
        throw new AppError('FUTURE_PURCHASE_DATE', 'Purchase invoice date cannot be in the future.');
      }

      const supplier = this.db.prepare(`
        SELECT id, name, gstin, drug_licence_number
        FROM suppliers WHERE id = ? AND is_active = 1
      `).get(input.supplierId) as {
        id: number;
        name: string;
        gstin: string | null;
        drug_licence_number: string | null;
      } | undefined;
      if (!supplier) throw new AppError('SUPPLIER_NOT_FOUND', 'Select an active supplier.');
      const supplierGstin = supplier.gstin ? validateGstin(supplier.gstin) : null;
      const supplierStateCode = supplierGstin?.valid ? supplierGstin.stateCode : '';
      const recipientStateCode = getSetting(this.db, 'gst_state_code');
      const purchaseSupplyType: GstSupplyType = gstSupplyType(supplierStateCode, recipientStateCode);
      const inputTaxRecoverable = getSetting(this.db, 'gst_enabled', 'false') === 'true'
        && supplierGstin?.valid === true
        && purchaseSupplyType !== 'NONE';

      const duplicateInvoice = this.db.prepare(`
        SELECT id FROM purchase_invoices
        WHERE supplier_id = ? AND supplier_invoice_number = ? COLLATE NOCASE
      `).get(input.supplierId, input.supplierInvoiceNumber) as { id: number } | undefined;
      if (duplicateInvoice) {
        throw new AppError(
          'PURCHASE_INVOICE_EXISTS',
          'This supplier invoice number has already been recorded.',
        );
      }

      const seenBatches = new Set<string>();
      let runningCgst = 0;
      let runningStateOrUtGst = 0;
      const preparedLines: PreparedLine[] = input.lines.map((line) => {
        const medicine = this.db.prepare(`
          SELECT id, name, strength, hsn_code, units_per_pack, pack_label, base_unit,
                 completion_status
          FROM medicines WHERE id = ? AND is_active = 1
        `).get(line.medicineId) as PreparedLine['medicine'] | undefined;
        if (!medicine) throw new AppError('MEDICINE_NOT_FOUND', 'A selected medicine is unavailable.');
        if (medicine.completion_status !== 'COMPLETE') {
          throw new AppError(
            'MEDICINE_INCOMPLETE',
            `Complete ${medicine.name}'s pack and schedule details before purchasing stock.`,
          );
        }

        const batchNumber = line.batchNumber.trim().toUpperCase();
        const batchKey = `${medicine.id}:${batchNumber}`;
        if (seenBatches.has(batchKey)) {
          throw new AppError(
            'DUPLICATE_PURCHASE_LINE',
            `${medicine.name} batch ${batchNumber} appears more than once on this invoice.`,
          );
        }
        seenBatches.add(batchKey);

        if (line.purchasedLooseUnits >= medicine.units_per_pack
          || line.freeLooseUnits >= medicine.units_per_pack) {
          throw new AppError(
            'INVALID_LOOSE_QUANTITY',
            `Loose quantity for ${medicine.name} must be below ${medicine.units_per_pack}.`,
          );
        }
        if (line.expiryPrecision === 'MONTH' && !isLastCalendarDayOfMonth(line.expiryDate)) {
          throw new AppError(
            'INVALID_MONTH_EXPIRY_DATE',
            `Month/year expiry for ${medicine.name} must be stored as the final calendar day of that month.`,
          );
        }
        if (line.expiryDate <= localIsoDate()) {
          throw new AppError(
            'EXPIRED_BATCH',
            `${medicine.name} batch ${batchNumber} is expired or expires today.`,
          );
        }
        if (line.manufacturingDate && line.manufacturingDate > localIsoDate()) {
          throw new AppError('FUTURE_MANUFACTURING_DATE', 'Manufacturing date cannot be in the future.');
        }
        if (line.manufacturingDate && line.manufacturingDate >= line.expiryDate) {
          throw new AppError(
            'INVALID_MANUFACTURING_DATE',
            'Manufacturing date must be earlier than the expiry date.',
          );
        }
        if (line.sellingPricePaisePerPack > line.mrpPaisePerPack) {
          throw new AppError(
            'PRICE_ABOVE_MRP',
            `${medicine.name}'s selling price cannot be greater than MRP.`,
          );
        }

        const purchasedQuantityBase = (line.purchasedPacks * medicine.units_per_pack)
          + line.purchasedLooseUnits;
        const freeQuantityBase = (line.freePacks * medicine.units_per_pack)
          + line.freeLooseUnits;
        const receivedQuantityBase = purchasedQuantityBase + freeQuantityBase;
        if (receivedQuantityBase <= 0) {
          throw new AppError('INVALID_QUANTITY', `Enter a quantity for ${medicine.name}.`);
        }
        if (purchasedQuantityBase > 0 && line.purchasePricePaisePerPack <= 0) {
          throw new AppError(
            'PURCHASE_PRICE_REQUIRED',
            `Enter a purchase price greater than zero for the paid quantity of ${medicine.name}.`,
          );
        }

        const lineSubtotalPaise = Math.round(
          (purchasedQuantityBase * line.purchasePricePaisePerPack) / medicine.units_per_pack,
        );
        if (line.discountPaise > lineSubtotalPaise) {
          throw new AppError(
            'DISCOUNT_TOO_HIGH',
            `${medicine.name}'s discount cannot exceed its purchase value.`,
          );
        }
        const taxablePaise = lineSubtotalPaise - line.discountPaise;
        const gstBps = line.gstBps ?? 0;
        const cessBps = line.cessBps ?? 0;
        const gstPaise = Math.round((taxablePaise * gstBps) / 10000);
        const cessPaise = Math.round((taxablePaise * cessBps) / 10000);
        if (purchaseSupplyType === 'NONE' && gstPaise + cessPaise > 0) {
          throw new AppError(
            'PURCHASE_TAX_CLASSIFICATION_REQUIRED',
            `Add a valid supplier GSTIN and the pharmacy business state before recording GST or cess for ${medicine.name}.`,
          );
        }
        const { cgstPaise, sgstPaise, utgstPaise, igstPaise } = splitGstIntoComponents(
          gstPaise,
          purchaseSupplyType,
          runningCgst <= runningStateOrUtGst ? 'CGST' : 'SGST',
        );
        runningCgst += cgstPaise;
        runningStateOrUtGst += sgstPaise + utgstPaise;
        const taxPaise = gstPaise + cessPaise;
        const lineTotalPaise = taxablePaise + taxPaise;
        const inventoryCostPaise = taxablePaise + (inputTaxRecoverable ? 0 : taxPaise);

        return {
          input: line,
          batchNumber,
          medicine,
          purchasedQuantityBase,
          freeQuantityBase,
          receivedQuantityBase,
          lineSubtotalPaise,
          taxPaise,
          cessPaise,
          cgstPaise,
          sgstPaise,
          utgstPaise,
          igstPaise,
          lineTotalPaise,
          inventoryCostPaise,
        };
      });

      const subtotalPaise = preparedLines.reduce((sum, line) => sum + line.lineSubtotalPaise, 0);
      const discountPaise = preparedLines.reduce((sum, line) => sum + line.input.discountPaise, 0);
      const taxPaise = preparedLines.reduce((sum, line) => sum + line.taxPaise, 0);
      const cgstPaise = preparedLines.reduce((sum, line) => sum + line.cgstPaise, 0);
      const sgstPaise = preparedLines.reduce((sum, line) => sum + line.sgstPaise, 0);
      const utgstPaise = preparedLines.reduce((sum, line) => sum + line.utgstPaise, 0);
      const igstPaise = preparedLines.reduce((sum, line) => sum + line.igstPaise, 0);
      const cessPaise = preparedLines.reduce((sum, line) => sum + line.cessPaise, 0);
      const totalPaise = subtotalPaise - discountPaise + taxPaise;

      const insertedInvoice = this.db.prepare(`
        INSERT INTO purchase_invoices(
          supplier_id, supplier_name_snapshot, supplier_gstin_snapshot,
          supplier_drug_licence_snapshot, supplier_invoice_number, invoice_date,
          subtotal_paise, discount_paise, tax_paise, total_paise, notes, idempotency_key,
          supplier_state_code_snapshot, recipient_state_code_snapshot,
          gst_supply_type_snapshot, cgst_paise, sgst_paise, utgst_paise, igst_paise, cess_paise,
          itc_eligible_snapshot
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        supplier.id,
        supplier.name,
        supplier.gstin,
        supplier.drug_licence_number,
        input.supplierInvoiceNumber,
        input.invoiceDate,
        subtotalPaise,
        discountPaise,
        taxPaise,
        totalPaise,
        nullable(input.notes),
        input.requestId,
        supplierStateCode,
        recipientStateCode,
        purchaseSupplyType,
        cgstPaise,
        sgstPaise,
        utgstPaise,
        igstPaise,
        cessPaise,
        inputTaxRecoverable ? 1 : 0,
      );
      const purchaseId = Number(insertedInvoice.lastInsertRowid);

      preparedLines.forEach((line, index) => {
        const existingBatch = this.db.prepare(`
          SELECT id, expiry_date, expiry_precision, manufacturing_date, quantity_on_hand_base,
                 quarantined_quantity_base, cost_basis_paise_per_pack,
                 selling_price_paise_per_pack, mrp_paise_per_pack, purchase_gst_bps
          FROM medicine_batches
          WHERE medicine_id = ? AND batch_number = ?
        `).get(line.medicine.id, line.batchNumber) as {
          id: number;
          expiry_date: string;
          expiry_precision: 'DAY' | 'MONTH';
          manufacturing_date: string | null;
          quantity_on_hand_base: number;
          quarantined_quantity_base: number;
          cost_basis_paise_per_pack: number;
          selling_price_paise_per_pack: number;
          mrp_paise_per_pack: number;
          purchase_gst_bps: number;
        } | undefined;

        let batchId: number;
        let previousBalance = 0;
        let quarantineBalanceAfter = 0;
        const incomingCostBasisPaisePerPack = Math.round(
          (line.inventoryCostPaise * line.medicine.units_per_pack) / line.receivedQuantityBase,
        );
        if (existingBatch) {
          if (existingBatch.expiry_date !== line.input.expiryDate) {
            throw new AppError(
              'BATCH_EXPIRY_MISMATCH',
              `${line.medicine.name} batch ${line.batchNumber} already has another expiry date.`,
            );
          }
          if (existingBatch.expiry_precision !== line.input.expiryPrecision) {
            throw new AppError(
              'BATCH_EXPIRY_PRECISION_MISMATCH',
              `Batch ${line.batchNumber} already exists with a different expiry precision.`,
            );
          }
          if (existingBatch.manufacturing_date && line.input.manufacturingDate
            && existingBatch.manufacturing_date !== line.input.manufacturingDate) {
            throw new AppError(
              'BATCH_MANUFACTURING_MISMATCH',
              `${line.medicine.name} batch ${line.batchNumber} already has another manufacturing date.`,
            );
          }
          batchId = existingBatch.id;
          previousBalance = existingBatch.quantity_on_hand_base;
          quarantineBalanceAfter = existingBatch.quarantined_quantity_base;
          const existingQuantityBase = existingBatch.quantity_on_hand_base
            + existingBatch.quarantined_quantity_base;
          const incomingGstBps = line.input.gstBps ?? 0;
          if (existingQuantityBase > 0 && line.purchasedQuantityBase > 0 && (
            existingBatch.selling_price_paise_per_pack !== line.input.sellingPricePaisePerPack
            || existingBatch.mrp_paise_per_pack !== line.input.mrpPaisePerPack
            || existingBatch.purchase_gst_bps !== incomingGstBps
          )) {
            throw new AppError(
              'BATCH_PRICE_MISMATCH',
              `${line.medicine.name} batch ${line.batchNumber} already has stock on hand at a different selling price, MRP or GST rate. Use a distinct batch code for changed terms.`,
            );
          }
          // Multiply unrounded line inventory cost directly to avoid double-rounding drift.
          const weightedCostBasisPaisePerPack = Math.round((
            (existingQuantityBase * existingBatch.cost_basis_paise_per_pack)
            + (line.inventoryCostPaise * line.medicine.units_per_pack)
          ) / (existingQuantityBase + line.receivedQuantityBase));
          this.db.prepare(`
            UPDATE medicine_batches
            SET manufacturing_date = COALESCE(manufacturing_date, ?),
                expiry_precision = ?,
                purchase_price_paise_per_pack = CASE
                  WHEN ? > 0 THEN ?
                  ELSE purchase_price_paise_per_pack
                END,
                cost_basis_paise_per_pack = ?,
                selling_price_paise_per_pack = CASE
                  WHEN ? > 0 THEN ?
                  ELSE selling_price_paise_per_pack
                END,
                mrp_paise_per_pack = CASE
                  WHEN ? > 0 THEN ?
                  ELSE mrp_paise_per_pack
                END,
                quantity_on_hand_base = quantity_on_hand_base + ?,
                supplier_id = COALESCE(supplier_id, ?),
                purchase_reference = COALESCE(purchase_reference, ?),
                received_quantity_base = received_quantity_base + ?,
                free_quantity_received_base = free_quantity_received_base + ?,
                batch_rack_location = COALESCE(?, batch_rack_location),
                purchase_discount_paise = purchase_discount_paise + ?,
                purchase_gst_bps = CASE
                  WHEN ? > 0 THEN ?
                  ELSE purchase_gst_bps
                END,
                status = 'ACTIVE',
                updated_at_utc = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
            WHERE id = ?
          `).run(
            nullable(line.input.manufacturingDate),
            line.input.expiryPrecision,
            line.purchasedQuantityBase,
            line.input.purchasePricePaisePerPack,
            weightedCostBasisPaisePerPack,
            line.purchasedQuantityBase,
            line.input.sellingPricePaisePerPack,
            line.purchasedQuantityBase,
            line.input.mrpPaisePerPack,
            line.receivedQuantityBase,
            supplier.id,
            input.supplierInvoiceNumber,
            line.receivedQuantityBase,
            line.freeQuantityBase,
            nullable(line.input.rackLocation),
            line.input.discountPaise,
            line.purchasedQuantityBase,
            incomingGstBps,
            batchId,
          );
        } else {
          const insertedBatch = this.db.prepare(`
            INSERT INTO medicine_batches(
              medicine_id, batch_number, expiry_date, purchase_price_paise_per_pack,
              cost_basis_paise_per_pack, selling_price_paise_per_pack,
              mrp_paise_per_pack, quantity_on_hand_base,
              manufacturing_date, expiry_precision, supplier_id, purchase_reference,
              received_quantity_base, free_quantity_received_base, batch_rack_location,
              purchase_discount_paise, purchase_gst_bps
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            line.medicine.id,
            line.batchNumber,
            line.input.expiryDate,
            line.input.purchasePricePaisePerPack,
            incomingCostBasisPaisePerPack,
            line.input.sellingPricePaisePerPack,
            line.input.mrpPaisePerPack,
            line.receivedQuantityBase,
            nullable(line.input.manufacturingDate),
            line.input.expiryPrecision,
            supplier.id,
            input.supplierInvoiceNumber,
            line.receivedQuantityBase,
            line.freeQuantityBase,
            nullable(line.input.rackLocation),
            line.input.discountPaise,
            line.input.gstBps ?? 0,
          );
          batchId = Number(insertedBatch.lastInsertRowid);
        }

        const balanceAfterBase = previousBalance + line.receivedQuantityBase;
        const insertedLine = this.db.prepare(`
          INSERT INTO purchase_invoice_lines(
            purchase_invoice_id, medicine_id, batch_id, medicine_name_snapshot,
            hsn_code_snapshot, batch_number_snapshot, expiry_date_snapshot,
            manufacturing_date_snapshot, units_per_pack_snapshot, pack_label_snapshot,
            base_unit_snapshot, purchased_quantity_base, free_quantity_base,
            received_quantity_base, purchase_price_paise_per_pack,
            selling_price_paise_per_pack, mrp_paise_per_pack, line_subtotal_paise,
            discount_paise, gst_bps, tax_paise, line_total_paise,
            cess_bps, cgst_paise, sgst_paise, utgst_paise, igst_paise, cess_paise,
            inventory_cost_paise
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          purchaseId,
          line.medicine.id,
          batchId,
          [line.medicine.name, line.medicine.strength].filter(Boolean).join(' '),
          line.medicine.hsn_code,
          line.batchNumber,
          line.input.expiryDate,
          nullable(line.input.manufacturingDate),
          line.medicine.units_per_pack,
          line.medicine.pack_label,
          line.medicine.base_unit,
          line.purchasedQuantityBase,
          line.freeQuantityBase,
          line.receivedQuantityBase,
          line.input.purchasePricePaisePerPack,
          line.input.sellingPricePaisePerPack,
          line.input.mrpPaisePerPack,
          line.lineSubtotalPaise,
          line.input.discountPaise,
          line.input.gstBps ?? 0,
          line.taxPaise,
          line.lineTotalPaise,
          line.input.cessBps ?? 0,
          line.cgstPaise,
          line.sgstPaise,
          line.utgstPaise,
          line.igstPaise,
          line.cessPaise,
          line.inventoryCostPaise,
        );

        this.db.prepare(`
          INSERT INTO stock_movements(
            id, medicine_id, batch_id, movement_type, quantity_delta_base,
            quarantine_delta_base, balance_after_base, quarantine_balance_after_base,
            reference_type, reference_id, reason, idempotency_key
          ) VALUES (?, ?, ?, 'PURCHASE', ?, 0, ?, ?, 'PURCHASE_INVOICE', ?, ?, ?)
        `).run(
          randomUUID(),
          line.medicine.id,
          batchId,
          line.receivedQuantityBase,
          balanceAfterBase,
          quarantineBalanceAfter,
          String(purchaseId),
          `Supplier invoice ${input.supplierInvoiceNumber}; purchase line ${String(insertedLine.lastInsertRowid)}`,
          `${input.requestId}:${index}`,
        );
      });

      this.audit.record('PURCHASE_POSTED', 'PURCHASE_INVOICE', purchaseId, {
        supplierId: supplier.id,
        supplierInvoiceNumber: input.supplierInvoiceNumber,
        lineCount: preparedLines.length,
        totalPaise,
        inputTaxRecoverable,
      });
      return purchaseId;
    });

    return this.getPurchase(post());
  }

  listPurchases(query: string, limit: number): PurchaseListItem[] {
    const search = `%${query}%`;
    const rows = this.db.prepare(`
      SELECT
        pi.id, pi.supplier_id, pi.supplier_name_snapshot, pi.supplier_invoice_number,
        pi.invoice_date, pi.subtotal_paise, pi.discount_paise, pi.tax_paise,
        pi.total_paise, pi.status, pi.created_at_utc,
        COUNT(pil.id) AS line_count,
        COALESCE(SUM(pil.received_quantity_base), 0) AS received_quantity_base
      FROM purchase_invoices pi
      LEFT JOIN purchase_invoice_lines pil ON pil.purchase_invoice_id = pi.id
      WHERE pi.supplier_invoice_number LIKE ? COLLATE NOCASE
        OR pi.supplier_name_snapshot LIKE ? COLLATE NOCASE
      GROUP BY pi.id
      ORDER BY pi.invoice_date DESC, pi.id DESC
      LIMIT ?
    `).all(search, search, limit) as Array<{
      id: number;
      supplier_id: number;
      supplier_name_snapshot: string;
      supplier_invoice_number: string;
      invoice_date: string;
      subtotal_paise: number;
      discount_paise: number;
      tax_paise: number;
      total_paise: number;
      status: string;
      created_at_utc: string;
      line_count: number;
      received_quantity_base: number;
    }>;
    return rows.map((row) => ({
      id: row.id,
      supplierId: row.supplier_id,
      supplierName: row.supplier_name_snapshot,
      supplierInvoiceNumber: row.supplier_invoice_number,
      invoiceDate: row.invoice_date,
      subtotalPaise: row.subtotal_paise,
      discountPaise: row.discount_paise,
      taxPaise: row.tax_paise,
      totalPaise: row.total_paise,
      status: row.status,
      createdAtUtc: row.created_at_utc,
      lineCount: row.line_count,
      receivedQuantityBase: row.received_quantity_base,
    }));
  }

  getPurchase(purchaseId: number): PurchaseDetail {
    const header = this.db.prepare(`
      SELECT
        pi.id, pi.supplier_id, pi.supplier_name_snapshot, pi.supplier_gstin_snapshot,
        pi.supplier_drug_licence_snapshot, pi.supplier_invoice_number, pi.invoice_date,
        pi.subtotal_paise, pi.discount_paise, pi.tax_paise, pi.total_paise,
        pi.notes, pi.status, pi.created_at_utc,
        COUNT(pil.id) AS line_count,
        COALESCE(SUM(pil.received_quantity_base), 0) AS received_quantity_base
      FROM purchase_invoices pi
      LEFT JOIN purchase_invoice_lines pil ON pil.purchase_invoice_id = pi.id
      WHERE pi.id = ?
      GROUP BY pi.id
    `).get(purchaseId) as {
      id: number;
      supplier_id: number;
      supplier_name_snapshot: string;
      supplier_gstin_snapshot: string | null;
      supplier_drug_licence_snapshot: string | null;
      supplier_invoice_number: string;
      invoice_date: string;
      subtotal_paise: number;
      discount_paise: number;
      tax_paise: number;
      total_paise: number;
      notes: string | null;
      status: string;
      created_at_utc: string;
      line_count: number;
      received_quantity_base: number;
    } | undefined;
    if (!header) throw new AppError('PURCHASE_NOT_FOUND', 'Purchase invoice not found.');

    const rows = this.db.prepare(`
      SELECT
        id, medicine_id, batch_id, medicine_name_snapshot, hsn_code_snapshot,
        batch_number_snapshot, expiry_date_snapshot, manufacturing_date_snapshot,
        units_per_pack_snapshot, pack_label_snapshot, base_unit_snapshot,
        purchased_quantity_base, free_quantity_base, received_quantity_base,
        purchase_price_paise_per_pack, selling_price_paise_per_pack,
        mrp_paise_per_pack, line_subtotal_paise, discount_paise, gst_bps,
        tax_paise, line_total_paise
      FROM purchase_invoice_lines
      WHERE purchase_invoice_id = ? ORDER BY id
    `).all(purchaseId) as Array<{
      id: number;
      medicine_id: number;
      batch_id: number;
      medicine_name_snapshot: string;
      hsn_code_snapshot: string | null;
      batch_number_snapshot: string;
      expiry_date_snapshot: string;
      manufacturing_date_snapshot: string | null;
      units_per_pack_snapshot: number;
      pack_label_snapshot: string;
      base_unit_snapshot: string;
      purchased_quantity_base: number;
      free_quantity_base: number;
      received_quantity_base: number;
      purchase_price_paise_per_pack: number;
      selling_price_paise_per_pack: number;
      mrp_paise_per_pack: number;
      line_subtotal_paise: number;
      discount_paise: number;
      gst_bps: number;
      tax_paise: number;
      line_total_paise: number;
    }>;

    return {
      id: header.id,
      supplierId: header.supplier_id,
      supplierName: header.supplier_name_snapshot,
      supplierGstin: header.supplier_gstin_snapshot ?? '',
      supplierDrugLicenceNumber: header.supplier_drug_licence_snapshot ?? '',
      supplierInvoiceNumber: header.supplier_invoice_number,
      invoiceDate: header.invoice_date,
      subtotalPaise: header.subtotal_paise,
      discountPaise: header.discount_paise,
      taxPaise: header.tax_paise,
      totalPaise: header.total_paise,
      notes: header.notes ?? '',
      status: header.status,
      createdAtUtc: header.created_at_utc,
      lineCount: header.line_count,
      receivedQuantityBase: header.received_quantity_base,
      lines: rows.map((row) => ({
        id: row.id,
        medicineId: row.medicine_id,
        batchId: row.batch_id,
        medicineName: row.medicine_name_snapshot,
        hsnCode: row.hsn_code_snapshot ?? '',
        batchNumber: row.batch_number_snapshot,
        expiryDate: row.expiry_date_snapshot,
        manufacturingDate: row.manufacturing_date_snapshot ?? '',
        unitsPerPack: row.units_per_pack_snapshot,
        packLabel: row.pack_label_snapshot,
        baseUnit: row.base_unit_snapshot,
        purchasedQuantityBase: row.purchased_quantity_base,
        freeQuantityBase: row.free_quantity_base,
        receivedQuantityBase: row.received_quantity_base,
        purchasePricePaisePerPack: row.purchase_price_paise_per_pack,
        sellingPricePaisePerPack: row.selling_price_paise_per_pack,
        mrpPaisePerPack: row.mrp_paise_per_pack,
        lineSubtotalPaise: row.line_subtotal_paise,
        discountPaise: row.discount_paise,
        gstBps: row.gst_bps,
        taxPaise: row.tax_paise,
        lineTotalPaise: row.line_total_paise,
      })),
    };
  }
}
