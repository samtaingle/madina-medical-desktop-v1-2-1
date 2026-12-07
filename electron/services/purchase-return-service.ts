import { randomUUID } from 'node:crypto';
import type { AppDatabase } from '../core/database';
import { AppError } from '../core/errors';
import type { PostPurchaseReturnInput } from '../ipc/contracts';
import { AuditService } from './audit-service';

export type ReturnablePurchase = {
  id: number;
  supplierId: number;
  supplierName: string;
  supplierInvoiceNumber: string;
  invoiceDate: string;
  totalPaise: number;
  lines: Array<{
    id: number;
    medicineId: number;
    batchId: number;
    medicineName: string;
    batchNumber: string;
    unitsPerPack: number;
    packLabel: string;
    baseUnit: string;
    purchasedQuantityBase: number;
    freeQuantityBase: number;
    receivedQuantityBase: number;
    inventoryCostPaise: number;
    returnedPaidQuantityBase: number;
    returnedFreeQuantityBase: number;
    remainingPaidQuantityBase: number;
    remainingFreeQuantityBase: number;
    refundedPaise: number;
    lineTotalPaise: number;
    taxablePaise: number;
    cgstPaise: number;
    sgstPaise: number;
    utgstPaise: number;
    igstPaise: number;
    cessPaise: number;
    taxableReturnedPaise: number;
    cgstReturnedPaise: number;
    sgstReturnedPaise: number;
    utgstReturnedPaise: number;
    igstReturnedPaise: number;
    cessReturnedPaise: number;
    saleableQuantityBase: number;
    quarantinedQuantityBase: number;
  }>;
};

export type PurchaseReturn = {
  id: number;
  returnNumber: string;
  purchaseId: number;
  supplierInvoiceNumber: string;
  supplierName: string;
  settlementMethod: string;
  supplierCreditNoteNumber: string;
  totalReturnPaise: number;
  reason: string;
  status: string;
  createdAtUtc: string;
  lineCount: number;
  paidQuantityBase: number;
  freeQuantityBase: number;
  quarantineQuantityBase: number;
};

function financialYear(date = new Date()): string {
  const year = date.getFullYear();
  const start = date.getMonth() >= 3 ? year : year - 1;
  return `${start}-${String(start + 1).slice(-2)}`;
}

function nullable(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export class PurchaseReturnService {
  private readonly audit: AuditService;

  constructor(private readonly db: AppDatabase) {
    this.audit = new AuditService(db);
  }

  getReturnablePurchase(purchaseId: number): ReturnablePurchase {
    const purchase = this.db.prepare(`
      SELECT id, supplier_id, supplier_name_snapshot, supplier_invoice_number,
             invoice_date, total_paise, status
      FROM purchase_invoices WHERE id = ?
    `).get(purchaseId) as {
      id: number;
      supplier_id: number;
      supplier_name_snapshot: string;
      supplier_invoice_number: string;
      invoice_date: string;
      total_paise: number;
      status: string;
    } | undefined;
    if (!purchase) throw new AppError('PURCHASE_NOT_FOUND', 'Purchase invoice not found.');
    if (purchase.status !== 'POSTED') {
      throw new AppError('PURCHASE_NOT_RETURNABLE', 'Only posted purchase invoices can be returned.');
    }

    const rows = this.db.prepare(`
      SELECT
        pil.id, pil.medicine_id, pil.batch_id, pil.medicine_name_snapshot,
        pil.batch_number_snapshot, pil.units_per_pack_snapshot,
        pil.pack_label_snapshot, pil.base_unit_snapshot,
        pil.purchased_quantity_base, pil.free_quantity_base, pil.received_quantity_base,
        pil.inventory_cost_paise, pil.line_total_paise,
        pil.line_subtotal_paise - pil.discount_paise AS taxable_paise,
        pil.cgst_paise, pil.sgst_paise, pil.utgst_paise, pil.igst_paise, pil.cess_paise,
        b.quantity_on_hand_base, b.quarantined_quantity_base,
        COALESCE(SUM(CASE WHEN pr.status = 'POSTED' THEN prl.paid_quantity_base ELSE 0 END), 0)
          AS returned_paid_quantity_base,
        COALESCE(SUM(CASE WHEN pr.status = 'POSTED' THEN prl.free_quantity_base ELSE 0 END), 0)
          AS returned_free_quantity_base,
        COALESCE(SUM(CASE WHEN pr.status = 'POSTED' THEN prl.return_value_paise ELSE 0 END), 0)
          AS refunded_paise,
        COALESCE(SUM(CASE WHEN pr.status = 'POSTED' THEN prl.taxable_return_paise ELSE 0 END), 0) AS taxable_returned_paise,
        COALESCE(SUM(CASE WHEN pr.status = 'POSTED' THEN prl.cgst_return_paise ELSE 0 END), 0) AS cgst_returned_paise,
        COALESCE(SUM(CASE WHEN pr.status = 'POSTED' THEN prl.sgst_return_paise ELSE 0 END), 0) AS sgst_returned_paise,
        COALESCE(SUM(CASE WHEN pr.status = 'POSTED' THEN prl.utgst_return_paise ELSE 0 END), 0) AS utgst_returned_paise,
        COALESCE(SUM(CASE WHEN pr.status = 'POSTED' THEN prl.igst_return_paise ELSE 0 END), 0) AS igst_returned_paise,
        COALESCE(SUM(CASE WHEN pr.status = 'POSTED' THEN prl.cess_return_paise ELSE 0 END), 0) AS cess_returned_paise
      FROM purchase_invoice_lines pil
      JOIN medicine_batches b ON b.id = pil.batch_id
      LEFT JOIN purchase_return_lines prl ON prl.purchase_invoice_line_id = pil.id
      LEFT JOIN purchase_returns pr ON pr.id = prl.purchase_return_id
      WHERE pil.purchase_invoice_id = ?
      GROUP BY pil.id
      ORDER BY pil.id
    `).all(purchaseId) as Array<{
      id: number;
      medicine_id: number;
      batch_id: number;
      medicine_name_snapshot: string;
      batch_number_snapshot: string;
      units_per_pack_snapshot: number;
      pack_label_snapshot: string;
      base_unit_snapshot: string;
      purchased_quantity_base: number;
      free_quantity_base: number;
      received_quantity_base: number;
      inventory_cost_paise: number;
      line_total_paise: number;
      taxable_paise: number;
      cgst_paise: number;
      sgst_paise: number;
      utgst_paise: number;
      igst_paise: number;
      cess_paise: number;
      quantity_on_hand_base: number;
      quarantined_quantity_base: number;
      returned_paid_quantity_base: number;
      returned_free_quantity_base: number;
      refunded_paise: number;
      taxable_returned_paise: number;
      cgst_returned_paise: number;
      sgst_returned_paise: number;
      utgst_returned_paise: number;
      igst_returned_paise: number;
      cess_returned_paise: number;
    }>;

    return {
      id: purchase.id,
      supplierId: purchase.supplier_id,
      supplierName: purchase.supplier_name_snapshot,
      supplierInvoiceNumber: purchase.supplier_invoice_number,
      invoiceDate: purchase.invoice_date,
      totalPaise: purchase.total_paise,
      lines: rows.map((row) => ({
        id: row.id,
        medicineId: row.medicine_id,
        batchId: row.batch_id,
        medicineName: row.medicine_name_snapshot,
        batchNumber: row.batch_number_snapshot,
        unitsPerPack: row.units_per_pack_snapshot,
        packLabel: row.pack_label_snapshot,
        baseUnit: row.base_unit_snapshot,
        purchasedQuantityBase: row.purchased_quantity_base,
        freeQuantityBase: row.free_quantity_base,
        receivedQuantityBase: row.received_quantity_base,
        inventoryCostPaise: row.inventory_cost_paise,
        returnedPaidQuantityBase: row.returned_paid_quantity_base,
        returnedFreeQuantityBase: row.returned_free_quantity_base,
        remainingPaidQuantityBase: row.purchased_quantity_base - row.returned_paid_quantity_base,
        remainingFreeQuantityBase: row.free_quantity_base - row.returned_free_quantity_base,
        refundedPaise: row.refunded_paise,
        lineTotalPaise: row.line_total_paise,
        taxablePaise: row.taxable_paise,
        cgstPaise: row.cgst_paise,
        sgstPaise: row.sgst_paise,
        utgstPaise: row.utgst_paise,
        igstPaise: row.igst_paise,
        cessPaise: row.cess_paise,
        taxableReturnedPaise: row.taxable_returned_paise,
        cgstReturnedPaise: row.cgst_returned_paise,
        sgstReturnedPaise: row.sgst_returned_paise,
        utgstReturnedPaise: row.utgst_returned_paise,
        igstReturnedPaise: row.igst_returned_paise,
        cessReturnedPaise: row.cess_returned_paise,
        saleableQuantityBase: row.quantity_on_hand_base,
        quarantinedQuantityBase: row.quarantined_quantity_base,
      })),
    };
  }

  postReturn(input: PostPurchaseReturnInput): PurchaseReturn {
    const post = this.db.transaction(() => {
      const duplicate = this.db.prepare('SELECT id FROM purchase_returns WHERE idempotency_key = ?')
        .get(input.requestId) as { id: number } | undefined;
      if (duplicate) return duplicate.id;

      const purchase = this.getReturnablePurchase(input.purchaseId);
      const purchaseLines = new Map(purchase.lines.map((line) => [line.id, line]));
      const seenLines = new Set<number>();
      const prepared = input.lines.map((line) => {
        if (seenLines.has(line.purchaseInvoiceLineId)) {
          throw new AppError('DUPLICATE_PURCHASE_RETURN_LINE', 'A purchase line appears more than once in this return.');
        }
        seenLines.add(line.purchaseInvoiceLineId);
        const original = purchaseLines.get(line.purchaseInvoiceLineId);
        if (!original) {
          throw new AppError('INVALID_PURCHASE_RETURN_LINE', 'A return line does not belong to the selected purchase.');
        }
        if (line.paidQuantityBase > original.remainingPaidQuantityBase) {
          throw new AppError(
            'PURCHASE_RETURN_EXCEEDS_PAID',
            `Only ${original.remainingPaidQuantityBase} paid base units of ${original.medicineName} remain returnable.`,
          );
        }
        if (line.freeQuantityBase > original.remainingFreeQuantityBase) {
          throw new AppError(
            'PURCHASE_RETURN_EXCEEDS_FREE',
            `Only ${original.remainingFreeQuantityBase} free base units of ${original.medicineName} remain returnable.`,
          );
        }
        const totalQuantityBase = line.paidQuantityBase + line.freeQuantityBase;
        const available = line.stockSource === 'SALEABLE'
          ? original.saleableQuantityBase
          : original.quarantinedQuantityBase;
        if (totalQuantityBase > available) {
          throw new AppError(
            'INSUFFICIENT_RETURN_STOCK',
            `Only ${available} ${line.stockSource.toLowerCase()} base units of ${original.medicineName} are currently available.`,
          );
        }
        const returnValuePaise = line.paidQuantityBase === original.remainingPaidQuantityBase
          ? original.lineTotalPaise - original.refundedPaise
          : original.purchasedQuantityBase === 0
            ? 0
            : Math.round((line.paidQuantityBase * original.lineTotalPaise) / original.purchasedQuantityBase);
        const isFinalPaidReturn = line.paidQuantityBase === original.remainingPaidQuantityBase;
        const allocateTax = (total: number, alreadyReturned: number) => {
          const remainingTax = Math.max(0, total - alreadyReturned);
          if (line.paidQuantityBase === 0) return 0;
          return isFinalPaidReturn
            ? remainingTax
            : Math.min(remainingTax, Math.round((line.paidQuantityBase * total) / Math.max(original.purchasedQuantityBase, 1)));
        };
        const cgstReturnPaise = allocateTax(original.cgstPaise, original.cgstReturnedPaise);
        const sgstReturnPaise = allocateTax(original.sgstPaise, original.sgstReturnedPaise);
        const utgstReturnPaise = allocateTax(original.utgstPaise, original.utgstReturnedPaise);
        const igstReturnPaise = allocateTax(original.igstPaise, original.igstReturnedPaise);
        const cessReturnPaise = allocateTax(original.cessPaise, original.cessReturnedPaise);
        const lineTaxReturnTotal = cgstReturnPaise
          + sgstReturnPaise
          + utgstReturnPaise
          + igstReturnPaise
          + cessReturnPaise;
        const remainingTaxable = Math.max(0, original.taxablePaise - original.taxableReturnedPaise);
        const taxableReturnPaise = line.paidQuantityBase === 0 || original.taxablePaise === 0
          ? 0
          : isFinalPaidReturn
            ? remainingTaxable
            : Math.max(0, Math.min(remainingTaxable, returnValuePaise - lineTaxReturnTotal));
        return {
          input: line,
          original,
          totalQuantityBase,
          returnValuePaise,
          taxableReturnPaise,
          cgstReturnPaise,
          sgstReturnPaise,
          utgstReturnPaise,
          igstReturnPaise,
          cessReturnPaise,
        };
      });

      const year = financialYear();
      this.db.prepare(`
        INSERT INTO purchase_return_sequences(financial_year, last_number) VALUES (?, 1)
        ON CONFLICT(financial_year) DO UPDATE SET last_number = last_number + 1
      `).run(year);
      const sequence = this.db.prepare(`
        SELECT last_number FROM purchase_return_sequences WHERE financial_year = ?
      `).pluck().get(year) as number;
      const returnNumber = `PR/${year}/${String(sequence).padStart(6, '0')}`;
      const totalReturnPaise = prepared.reduce((sum, line) => sum + line.returnValuePaise, 0);
      const taxableReturnPaise = prepared.reduce((sum, line) => sum + line.taxableReturnPaise, 0);
      const cgstReturnPaise = prepared.reduce((sum, line) => sum + line.cgstReturnPaise, 0);
      const sgstReturnPaise = prepared.reduce((sum, line) => sum + line.sgstReturnPaise, 0);
      const utgstReturnPaise = prepared.reduce((sum, line) => sum + line.utgstReturnPaise, 0);
      const igstReturnPaise = prepared.reduce((sum, line) => sum + line.igstReturnPaise, 0);
      const cessReturnPaise = prepared.reduce((sum, line) => sum + line.cessReturnPaise, 0);
      const inserted = this.db.prepare(`
        INSERT INTO purchase_returns(
          return_number, purchase_invoice_id, supplier_id, supplier_name_snapshot,
          settlement_method, supplier_credit_note_number, total_return_paise,
          reason, idempotency_key, taxable_return_paise, cgst_return_paise,
          sgst_return_paise, utgst_return_paise, igst_return_paise, cess_return_paise
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        returnNumber,
        purchase.id,
        purchase.supplierId,
        purchase.supplierName,
        input.settlementMethod,
        nullable(input.supplierCreditNoteNumber),
        totalReturnPaise,
        input.reason,
        input.requestId,
        taxableReturnPaise,
        cgstReturnPaise,
        sgstReturnPaise,
        utgstReturnPaise,
        igstReturnPaise,
        cessReturnPaise,
      );
      const returnId = Number(inserted.lastInsertRowid);
      let inventoryCostRemovedPaise = 0;

      prepared.forEach((line, index) => {
        const freshBatch = this.db.prepare(`
          SELECT b.quantity_on_hand_base, b.quarantined_quantity_base,
                 b.cost_basis_paise_per_pack, m.units_per_pack
          FROM medicine_batches b
          JOIN medicines m ON m.id = b.medicine_id
          WHERE b.id = ?
        `).get(line.original.batchId) as {
          quantity_on_hand_base: number;
          quarantined_quantity_base: number;
          cost_basis_paise_per_pack: number;
          units_per_pack: number;
        } | undefined;
        if (!freshBatch) throw new AppError('BATCH_NOT_FOUND', 'A purchase batch no longer exists.');
        const available = line.input.stockSource === 'SALEABLE'
          ? freshBatch.quantity_on_hand_base
          : freshBatch.quarantined_quantity_base;
        if (available < line.totalQuantityBase) {
          throw new AppError('INSUFFICIENT_RETURN_STOCK', `Stock changed while returning ${line.original.medicineName}.`);
        }

        const saleableAfter = freshBatch.quantity_on_hand_base
          - (line.input.stockSource === 'SALEABLE' ? line.totalQuantityBase : 0);
        const quarantineAfter = freshBatch.quarantined_quantity_base
          - (line.input.stockSource === 'QUARANTINE' ? line.totalQuantityBase : 0);
        const quantityBefore = freshBatch.quantity_on_hand_base + freshBatch.quarantined_quantity_base;
        const quantityAfter = saleableAfter + quarantineAfter;
        const inventoryValueBeforePaise = Math.round(
          (quantityBefore * freshBatch.cost_basis_paise_per_pack) / freshBatch.units_per_pack,
        );
        const inventoryValueAfterPaise = quantityAfter > 0
          ? Math.round(
            (quantityAfter * freshBatch.cost_basis_paise_per_pack) / freshBatch.units_per_pack,
          )
          : 0;
        const costBasisAfterPaisePerPack = quantityAfter > 0
          ? freshBatch.cost_basis_paise_per_pack
          : 0;
        inventoryCostRemovedPaise += inventoryValueBeforePaise - inventoryValueAfterPaise;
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
          line.original.batchId,
        );

        this.db.prepare(`
          INSERT INTO purchase_return_lines(
            purchase_return_id, purchase_invoice_line_id, medicine_id, batch_id,
            medicine_name_snapshot, batch_number_snapshot, paid_quantity_base,
            free_quantity_base, stock_source, return_value_paise,
            taxable_return_paise, cgst_return_paise, sgst_return_paise,
            utgst_return_paise, igst_return_paise, cess_return_paise
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          returnId,
          line.original.id,
          line.original.medicineId,
          line.original.batchId,
          line.original.medicineName,
          line.original.batchNumber,
          line.input.paidQuantityBase,
          line.input.freeQuantityBase,
          line.input.stockSource,
          line.returnValuePaise,
          line.taxableReturnPaise,
          line.cgstReturnPaise,
          line.sgstReturnPaise,
          line.utgstReturnPaise,
          line.igstReturnPaise,
          line.cessReturnPaise,
        );

        this.db.prepare(`
          INSERT INTO stock_movements(
            id, medicine_id, batch_id, movement_type, quantity_delta_base,
            quarantine_delta_base, balance_after_base, quarantine_balance_after_base,
            reference_type, reference_id, reason, idempotency_key
          ) VALUES (?, ?, ?, 'PURCHASE_RETURN', ?, ?, ?, ?, 'PURCHASE_RETURN', ?, ?, ?)
        `).run(
          randomUUID(),
          line.original.medicineId,
          line.original.batchId,
          line.input.stockSource === 'SALEABLE' ? -line.totalQuantityBase : 0,
          line.input.stockSource === 'QUARANTINE' ? -line.totalQuantityBase : 0,
          saleableAfter,
          quarantineAfter,
          String(returnId),
          `${returnNumber}; supplier invoice ${purchase.supplierInvoiceNumber}`,
          `${input.requestId}:${index}`,
        );
      });

      this.audit.record('PURCHASE_RETURN_POSTED', 'PURCHASE_RETURN', returnId, {
        purchaseId: purchase.id,
        supplierId: purchase.supplierId,
        lineCount: prepared.length,
        totalReturnPaise,
        inventoryCostRemovedPaise,
      });
      return returnId;
    });

    const returnId = post();
    const saved = this.listReturns('', 1, returnId)[0];
    if (!saved) throw new AppError('PURCHASE_RETURN_NOT_FOUND', 'The posted purchase return could not be loaded.');
    return saved;
  }

  listReturns(query: string, limit: number, returnId: number | null = null): PurchaseReturn[] {
    const search = `%${query}%`;
    const rows = this.db.prepare(`
      SELECT
        pr.id, pr.return_number, pr.purchase_invoice_id, pi.supplier_invoice_number,
        pr.supplier_name_snapshot, pr.settlement_method, pr.supplier_credit_note_number,
        pr.total_return_paise, pr.reason, pr.status, pr.created_at_utc,
        COUNT(prl.id) AS line_count,
        COALESCE(SUM(prl.paid_quantity_base), 0) AS paid_quantity_base,
        COALESCE(SUM(prl.free_quantity_base), 0) AS free_quantity_base,
        COALESCE(SUM(CASE WHEN prl.stock_source = 'QUARANTINE'
          THEN prl.paid_quantity_base + prl.free_quantity_base ELSE 0 END), 0)
          AS quarantine_quantity_base
      FROM purchase_returns pr
      JOIN purchase_invoices pi ON pi.id = pr.purchase_invoice_id
      LEFT JOIN purchase_return_lines prl ON prl.purchase_return_id = pr.id
      WHERE (? IS NULL AND (
        pr.return_number LIKE ? COLLATE NOCASE
        OR pr.supplier_name_snapshot LIKE ? COLLATE NOCASE
        OR pi.supplier_invoice_number LIKE ? COLLATE NOCASE
        OR COALESCE(pr.supplier_credit_note_number, '') LIKE ? COLLATE NOCASE
      )) OR pr.id = ?
      GROUP BY pr.id
      ORDER BY pr.created_at_utc DESC, pr.id DESC
      LIMIT ?
    `).all(returnId, search, search, search, search, returnId, limit) as Array<{
      id: number;
      return_number: string;
      purchase_invoice_id: number;
      supplier_invoice_number: string;
      supplier_name_snapshot: string;
      settlement_method: string;
      supplier_credit_note_number: string | null;
      total_return_paise: number;
      reason: string;
      status: string;
      created_at_utc: string;
      line_count: number;
      paid_quantity_base: number;
      free_quantity_base: number;
      quarantine_quantity_base: number;
    }>;
    return rows.map((row) => ({
      id: row.id,
      returnNumber: row.return_number,
      purchaseId: row.purchase_invoice_id,
      supplierInvoiceNumber: row.supplier_invoice_number,
      supplierName: row.supplier_name_snapshot,
      settlementMethod: row.settlement_method,
      supplierCreditNoteNumber: row.supplier_credit_note_number ?? '',
      totalReturnPaise: row.total_return_paise,
      reason: row.reason,
      status: row.status,
      createdAtUtc: row.created_at_utc,
      lineCount: row.line_count,
      paidQuantityBase: row.paid_quantity_base,
      freeQuantityBase: row.free_quantity_base,
      quarantineQuantityBase: row.quarantine_quantity_base,
    }));
  }
}
