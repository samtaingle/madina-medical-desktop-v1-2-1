import { randomUUID } from 'node:crypto';
import type { AppDatabase } from '../core/database';
import { AppError } from '../core/errors';
import type { PostSalesReturnInput } from '../ipc/contracts';
import { AuditService } from './audit-service';

export type ReturnableInvoice = {
  id: number;
  invoiceNumber: string;
  patientName: string;
  patientPhone: string;
  paymentMethod: string;
  totalPaise: number;
  outstandingPaise: number;
  refundablePaidPaise: number;
  createdAtUtc: string;
  lines: Array<{
    id: number;
    medicineId: number;
    batchId: number;
    medicineName: string;
    batchNumber: string;
    expiryDate: string;
    quantitySoldBase: number;
    returnedQuantityBase: number;
    remainingQuantityBase: number;
    refundedPaise: number;
    unitsPerPack: number;
    baseUnit: string;
    packLabel: string;
    lineTotalPaise: number;
  }>;
};

export type SalesReturnListItem = {
  id: number;
  returnNumber: string;
  invoiceId: number;
  invoiceNumber: string;
  patientName: string;
  refundMethod: string;
  totalRefundPaise: number;
  externalRefundPaise: number;
  creditReductionPaise: number;
  reason: string;
  status: string;
  createdAtUtc: string;
  lineCount: number;
  quarantinedQuantityBase: number;
};

export type SalesReturnDetail = SalesReturnListItem & {
  lines: Array<{
    id: number;
    salesInvoiceLineId: number;
    medicineId: number;
    batchId: number;
    medicineName: string;
    batchNumber: string;
    quantityBase: number;
    disposition: 'SALEABLE' | 'QUARANTINE';
    refundPaise: number;
    reason: string;
  }>;
};

function financialYear(date = new Date()): string {
  const year = date.getFullYear();
  const start = date.getMonth() >= 3 ? year : year - 1;
  return `${start}-${String(start + 1).slice(-2)}`;
}

function getSetting(db: AppDatabase, key: string, fallback = ''): string {
  const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as { value: string } | undefined;
  return row?.value ?? fallback;
}

function nullable(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export class ReturnService {
  private readonly audit: AuditService;

  constructor(private readonly db: AppDatabase) {
    this.audit = new AuditService(db);
  }

  getReturnableInvoice(invoiceId: number): ReturnableInvoice {
    const invoice = this.db.prepare(`
      SELECT si.id, si.invoice_number, si.patient_name_snapshot, si.patient_phone_snapshot,
             si.payment_method, si.total_paise, si.status, si.created_at_utc,
             MAX(si.total_paise
               - COALESCE((SELECT SUM(sr.credit_reduction_paise) FROM sales_returns sr
                   WHERE sr.sales_invoice_id = si.id AND sr.status = 'POSTED'), 0)
               - COALESCE((SELECT SUM(ip.amount_paise) FROM invoice_payments ip
                   WHERE ip.sales_invoice_id = si.id), 0), 0) AS outstanding_paise
             ,MAX(COALESCE((SELECT SUM(ip.amount_paise) FROM invoice_payments ip
                   WHERE ip.sales_invoice_id = si.id), 0)
               - COALESCE((SELECT SUM(sr.external_refund_paise) FROM sales_returns sr
                   WHERE sr.sales_invoice_id = si.id AND sr.status = 'POSTED'), 0), 0)
               AS refundable_paid_paise
      FROM sales_invoices si WHERE si.id = ?
    `).get(invoiceId) as {
      id: number;
      invoice_number: string;
      patient_name_snapshot: string | null;
      patient_phone_snapshot: string | null;
      payment_method: string;
      total_paise: number;
      outstanding_paise: number;
      refundable_paid_paise: number;
      status: string;
      created_at_utc: string;
    } | undefined;
    if (!invoice || invoice.status !== 'POSTED') {
      throw new AppError('INVOICE_NOT_RETURNABLE', 'This sales invoice is not available for return.');
    }

    const lines = this.db.prepare(`
      SELECT
        sil.id, sil.medicine_id, sil.batch_id, sil.medicine_name_snapshot,
        sil.batch_number_snapshot, sil.expiry_date_snapshot, sil.quantity_base, sil.units_per_pack_snapshot,
        sil.base_unit_snapshot, sil.pack_label_snapshot, sil.line_total_paise,
        COALESCE(SUM(CASE WHEN sr.status = 'POSTED' THEN srl.quantity_base ELSE 0 END), 0)
          AS returned_quantity_base,
        COALESCE(SUM(CASE WHEN sr.status = 'POSTED' THEN srl.refund_paise ELSE 0 END), 0)
          AS refunded_paise
      FROM sales_invoice_lines sil
      LEFT JOIN sales_return_lines srl ON srl.sales_invoice_line_id = sil.id
      LEFT JOIN sales_returns sr ON sr.id = srl.sales_return_id
      WHERE sil.invoice_id = ?
      GROUP BY sil.id
      ORDER BY sil.id
    `).all(invoiceId) as Array<{
      id: number;
      medicine_id: number;
      batch_id: number;
      medicine_name_snapshot: string;
      batch_number_snapshot: string;
      expiry_date_snapshot: string;
      quantity_base: number;
      units_per_pack_snapshot: number;
      base_unit_snapshot: string;
      pack_label_snapshot: string;
      line_total_paise: number;
      returned_quantity_base: number;
      refunded_paise: number;
    }>;

    return {
      id: invoice.id,
      invoiceNumber: invoice.invoice_number,
      patientName: invoice.patient_name_snapshot ?? 'Walk-in customer',
      patientPhone: invoice.patient_phone_snapshot ?? '',
      paymentMethod: invoice.payment_method,
      totalPaise: invoice.total_paise,
      outstandingPaise: invoice.outstanding_paise,
      refundablePaidPaise: invoice.refundable_paid_paise,
      createdAtUtc: invoice.created_at_utc,
      lines: lines.map((line) => ({
        id: line.id,
        medicineId: line.medicine_id,
        batchId: line.batch_id,
        medicineName: line.medicine_name_snapshot,
        batchNumber: line.batch_number_snapshot,
        expiryDate: line.expiry_date_snapshot,
        quantitySoldBase: line.quantity_base,
        returnedQuantityBase: line.returned_quantity_base,
        remainingQuantityBase: line.quantity_base - line.returned_quantity_base,
        refundedPaise: line.refunded_paise,
        unitsPerPack: line.units_per_pack_snapshot,
        baseUnit: line.base_unit_snapshot,
        packLabel: line.pack_label_snapshot,
        lineTotalPaise: line.line_total_paise,
      })),
    };
  }

  postReturn(input: PostSalesReturnInput): SalesReturnDetail {
    const post = this.db.transaction(() => {
      const duplicate = this.db.prepare('SELECT id FROM sales_returns WHERE idempotency_key = ?')
        .get(input.requestId) as { id: number } | undefined;
      if (duplicate) return duplicate.id;

      const invoice = this.db.prepare(`
        SELECT id, invoice_number, status FROM sales_invoices WHERE id = ?
      `).get(input.invoiceId) as { id: number; invoice_number: string; status: string } | undefined;
      if (!invoice || invoice.status !== 'POSTED') {
        throw new AppError('INVOICE_NOT_RETURNABLE', 'This sales invoice is not available for return.');
      }

      const seen = new Set<number>();
      const prepared = input.lines.map((inputLine) => {
        if (seen.has(inputLine.salesInvoiceLineId)) {
          throw new AppError('DUPLICATE_RETURN_LINE', 'A sales line appears more than once in this return.');
        }
        seen.add(inputLine.salesInvoiceLineId);

        const line = this.db.prepare(`
          SELECT
            sil.id, sil.medicine_id, sil.batch_id, sil.medicine_name_snapshot,
            sil.batch_number_snapshot, sil.expiry_date_snapshot, sil.quantity_base, sil.line_total_paise,
            sil.inventory_cost_paise,
            sil.taxable_paise, sil.cgst_paise, sil.sgst_paise, sil.utgst_paise,
            sil.igst_paise, sil.cess_paise,
            COALESCE(SUM(CASE WHEN sr.status = 'POSTED' THEN srl.quantity_base ELSE 0 END), 0)
              AS returned_quantity_base,
            COALESCE(SUM(CASE WHEN sr.status = 'POSTED' THEN srl.refund_paise ELSE 0 END), 0)
              AS refunded_paise,
            COALESCE(SUM(CASE WHEN sr.status = 'POSTED' THEN srl.taxable_refund_paise ELSE 0 END), 0)
              AS taxable_refunded_paise,
            COALESCE(SUM(CASE WHEN sr.status = 'POSTED' THEN srl.cgst_refund_paise ELSE 0 END), 0)
              AS cgst_refunded_paise,
            COALESCE(SUM(CASE WHEN sr.status = 'POSTED' THEN srl.sgst_refund_paise ELSE 0 END), 0)
              AS sgst_refunded_paise,
            COALESCE(SUM(CASE WHEN sr.status = 'POSTED' THEN srl.utgst_refund_paise ELSE 0 END), 0)
              AS utgst_refunded_paise,
            COALESCE(SUM(CASE WHEN sr.status = 'POSTED' THEN srl.igst_refund_paise ELSE 0 END), 0)
              AS igst_refunded_paise,
            COALESCE(SUM(CASE WHEN sr.status = 'POSTED' THEN srl.cess_refund_paise ELSE 0 END), 0)
              AS cess_refunded_paise
          FROM sales_invoice_lines sil
          LEFT JOIN sales_return_lines srl ON srl.sales_invoice_line_id = sil.id
          LEFT JOIN sales_returns sr ON sr.id = srl.sales_return_id
          WHERE sil.id = ? AND sil.invoice_id = ?
          GROUP BY sil.id
        `).get(inputLine.salesInvoiceLineId, input.invoiceId) as {
          id: number;
          medicine_id: number;
          batch_id: number;
          medicine_name_snapshot: string;
          batch_number_snapshot: string;
          expiry_date_snapshot: string;
          quantity_base: number;
          line_total_paise: number;
          inventory_cost_paise: number;
          returned_quantity_base: number;
          refunded_paise: number;
          taxable_paise: number;
          cgst_paise: number;
          sgst_paise: number;
          utgst_paise: number;
          igst_paise: number;
          cess_paise: number;
          taxable_refunded_paise: number;
          cgst_refunded_paise: number;
          sgst_refunded_paise: number;
          utgst_refunded_paise: number;
          igst_refunded_paise: number;
          cess_refunded_paise: number;
        } | undefined;
        if (!line) throw new AppError('SALE_LINE_NOT_FOUND', 'A selected sales line was not found.');

        const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60_000)
          .toISOString().slice(0, 10);
        if (inputLine.disposition === 'SALEABLE' && line.expiry_date_snapshot <= today) {
          throw new AppError(
            'EXPIRED_RETURN_NOT_SALEABLE',
            `${line.medicine_name_snapshot} batch ${line.batch_number_snapshot} is expired or expires today and must be quarantined.`,
          );
        }

        const remaining = line.quantity_base - line.returned_quantity_base;
        if (inputLine.quantityBase > remaining) {
          throw new AppError(
            'RETURN_QUANTITY_EXCEEDED',
            `${line.medicine_name_snapshot} has only ${remaining} returnable base units.`,
          );
        }
        const isFinalReturn = inputLine.quantityBase === remaining;
        const refundPaise = isFinalReturn
          ? line.line_total_paise - line.refunded_paise
          : Math.round((inputLine.quantityBase * line.line_total_paise) / line.quantity_base);
        const allocateTax = (total: number, alreadyReturned: number) => {
          const remainingTax = Math.max(0, total - alreadyReturned);
          return isFinalReturn
            ? remainingTax
            : Math.min(remainingTax, Math.round((inputLine.quantityBase * total) / line.quantity_base));
        };
        const cgstRefundPaise = allocateTax(line.cgst_paise, line.cgst_refunded_paise);
        const sgstRefundPaise = allocateTax(line.sgst_paise, line.sgst_refunded_paise);
        const utgstRefundPaise = allocateTax(line.utgst_paise, line.utgst_refunded_paise);
        const igstRefundPaise = allocateTax(line.igst_paise, line.igst_refunded_paise);
        const cessRefundPaise = allocateTax(line.cess_paise, line.cess_refunded_paise);
        const lineTaxRefundTotal = cgstRefundPaise
          + sgstRefundPaise
          + utgstRefundPaise
          + igstRefundPaise
          + cessRefundPaise;
        const remainingTaxable = Math.max(0, line.taxable_paise - line.taxable_refunded_paise);
        const taxableRefundPaise = line.taxable_paise === 0
          ? 0
          : isFinalReturn
            ? remainingTaxable
            : Math.max(0, Math.min(remainingTaxable, refundPaise - lineTaxRefundTotal));
        const inventoryCostThrough = (quantityBase: number) => quantityBase >= line.quantity_base
          ? line.inventory_cost_paise
          : Math.round((quantityBase * line.inventory_cost_paise) / line.quantity_base);
        const inventoryCostReturnPaise = inventoryCostThrough(
          line.returned_quantity_base + inputLine.quantityBase,
        ) - inventoryCostThrough(line.returned_quantity_base);
        return {
          input: inputLine,
          line,
          refundPaise,
          inventoryCostReturnPaise,
          taxableRefundPaise,
          cgstRefundPaise,
          sgstRefundPaise,
          utgstRefundPaise,
          igstRefundPaise,
          cessRefundPaise,
        };
      });

      const totalRefundPaise = prepared.reduce((sum, line) => sum + line.refundPaise, 0);
      const taxableRefundPaise = prepared.reduce((sum, line) => sum + line.taxableRefundPaise, 0);
      const cgstRefundPaise = prepared.reduce((sum, line) => sum + line.cgstRefundPaise, 0);
      const sgstRefundPaise = prepared.reduce((sum, line) => sum + line.sgstRefundPaise, 0);
      const utgstRefundPaise = prepared.reduce((sum, line) => sum + line.utgstRefundPaise, 0);
      const igstRefundPaise = prepared.reduce((sum, line) => sum + line.igstRefundPaise, 0);
      const cessRefundPaise = prepared.reduce((sum, line) => sum + line.cessRefundPaise, 0);
      const settlement = this.db.prepare(`
        SELECT
          si.total_paise,
          COALESCE((SELECT SUM(ip.amount_paise) FROM invoice_payments ip
            WHERE ip.sales_invoice_id = si.id), 0) AS paid_paise,
          COALESCE((SELECT SUM(sr.credit_reduction_paise) FROM sales_returns sr
            WHERE sr.sales_invoice_id = si.id AND sr.status = 'POSTED'), 0) AS prior_credit_paise,
          COALESCE((SELECT SUM(sr.external_refund_paise) FROM sales_returns sr
            WHERE sr.sales_invoice_id = si.id AND sr.status = 'POSTED'), 0) AS prior_returns_paise
        FROM sales_invoices si WHERE si.id = ?
      `).get(input.invoiceId) as {
        total_paise: number;
        paid_paise: number;
        prior_credit_paise: number;
        prior_returns_paise: number;
      };
      // Clear unpaid customer credit balance first before issuing an external cash/UPI/card refund.
      const outstandingPaise = Math.max(
        0,
        settlement.total_paise - settlement.prior_credit_paise - settlement.paid_paise,
      );
      const priorPaidAvailablePaise = Math.max(
        0,
        settlement.paid_paise - settlement.prior_returns_paise,
      );
      const creditReductionPaise = Math.min(totalRefundPaise, outstandingPaise);
      const externalRefundPaise = Math.min(totalRefundPaise - creditReductionPaise, priorPaidAvailablePaise);
      if (input.refundMethod === 'CREDIT' && externalRefundPaise > 0) {
        throw new AppError(
          'RETURN_REFUND_REQUIRED',
          `₹${(externalRefundPaise / 100).toFixed(2)} must be paid back to the customer. Choose cash, UPI, card or other.`,
        );
      }
      if (input.refundMethod !== 'CREDIT' && externalRefundPaise === 0) {
        throw new AppError(
          'RETURN_CREDIT_ADJUSTMENT_REQUIRED',
          'No customer money is refundable. Choose Credit adjustment to reduce the unpaid balance.',
        );
      }
      const fy = financialYear();
      const sequence = this.db.prepare(`
        INSERT INTO return_sequences(financial_year, last_number)
        VALUES (?, 1)
        ON CONFLICT(financial_year) DO UPDATE SET last_number = last_number + 1
        RETURNING last_number
      `).get(fy) as { last_number: number };
      const prefix = getSetting(this.db, 'invoice_prefix', 'MM').toUpperCase();
      const returnNumber = `${prefix}/RET/${fy}/${String(sequence.last_number).padStart(6, '0')}`;

      const inserted = this.db.prepare(`
        INSERT INTO sales_returns(
          return_number, sales_invoice_id, refund_method, total_refund_paise,
          reason, idempotency_key, taxable_refund_paise, cgst_refund_paise,
          sgst_refund_paise, utgst_refund_paise, igst_refund_paise, cess_refund_paise,
          external_refund_paise, credit_reduction_paise
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        returnNumber,
        input.invoiceId,
        input.refundMethod,
        totalRefundPaise,
        input.reason,
        input.requestId,
        taxableRefundPaise,
        cgstRefundPaise,
        sgstRefundPaise,
        utgstRefundPaise,
        igstRefundPaise,
        cessRefundPaise,
        externalRefundPaise,
        creditReductionPaise,
      );
      const returnId = Number(inserted.lastInsertRowid);

      prepared.forEach(({
        input: inputLine, line, refundPaise, taxableRefundPaise: lineTaxableRefund,
        cgstRefundPaise: lineCgstRefund, sgstRefundPaise: lineSgstRefund,
        utgstRefundPaise: lineUtgstRefund, igstRefundPaise: lineIgstRefund,
        cessRefundPaise: lineCessRefund, inventoryCostReturnPaise,
      }, index) => {
        const batch = this.db.prepare(`
          SELECT b.quantity_on_hand_base, b.quarantined_quantity_base,
                 b.cost_basis_paise_per_pack, m.units_per_pack
          FROM medicine_batches b
          JOIN medicines m ON m.id = b.medicine_id
          WHERE b.id = ?
        `).get(line.batch_id) as {
          quantity_on_hand_base: number;
          quarantined_quantity_base: number;
          cost_basis_paise_per_pack: number;
          units_per_pack: number;
        } | undefined;
        if (!batch) throw new AppError('BATCH_NOT_FOUND', 'The original batch could not be found.');

        const saleableDelta = inputLine.disposition === 'SALEABLE' ? inputLine.quantityBase : 0;
        const quarantineDelta = inputLine.disposition === 'QUARANTINE' ? inputLine.quantityBase : 0;
        const saleableAfter = batch.quantity_on_hand_base + saleableDelta;
        const quarantineAfter = batch.quarantined_quantity_base + quarantineDelta;
        const quantityBefore = batch.quantity_on_hand_base + batch.quarantined_quantity_base;
        const quantityAfter = saleableAfter + quarantineAfter;
        const inventoryValueBeforePaise = Math.round(
          (quantityBefore * batch.cost_basis_paise_per_pack) / batch.units_per_pack,
        );
        const inventoryValueAfterPaise = inventoryValueBeforePaise + inventoryCostReturnPaise;
        const costBasisAfterPaisePerPack = Math.round(
          (inventoryValueAfterPaise * batch.units_per_pack) / quantityAfter,
        );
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
          line.batch_id,
        );

        this.db.prepare(`
          INSERT INTO sales_return_lines(
            sales_return_id, sales_invoice_line_id, medicine_id, batch_id,
            medicine_name_snapshot, batch_number_snapshot, quantity_base,
            disposition, refund_paise, reason, taxable_refund_paise,
            cgst_refund_paise, sgst_refund_paise, utgst_refund_paise,
            igst_refund_paise, cess_refund_paise
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          returnId,
          line.id,
          line.medicine_id,
          line.batch_id,
          line.medicine_name_snapshot,
          line.batch_number_snapshot,
          inputLine.quantityBase,
          inputLine.disposition,
          refundPaise,
          nullable(inputLine.reason),
          lineTaxableRefund,
          lineCgstRefund,
          lineSgstRefund,
          lineUtgstRefund,
          lineIgstRefund,
          lineCessRefund,
        );

        this.db.prepare(`
          INSERT INTO stock_movements(
            id, medicine_id, batch_id, movement_type, quantity_delta_base,
            quarantine_delta_base, balance_after_base, quarantine_balance_after_base,
            reference_type, reference_id, reason, idempotency_key
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'SALES_RETURN', ?, ?, ?)
        `).run(
          randomUUID(),
          line.medicine_id,
          line.batch_id,
          inputLine.disposition === 'SALEABLE' ? 'SALE_RETURN' : 'QUARANTINE_IN',
          saleableDelta,
          quarantineDelta,
          saleableAfter,
          quarantineAfter,
          String(returnId),
          nullable(inputLine.reason) ?? input.reason,
          `${input.requestId}:${index}`,
        );
      });

      this.audit.record('SALES_RETURN_POSTED', 'SALES_RETURN', returnId, {
        returnNumber,
        invoiceId: input.invoiceId,
        invoiceNumber: invoice.invoice_number,
        totalRefundPaise,
        externalRefundPaise,
        creditReductionPaise,
        lineCount: prepared.length,
        inventoryCostRestoredPaise: prepared.reduce(
          (sum, line) => sum + line.inventoryCostReturnPaise,
          0,
        ),
      });
      return returnId;
    });

    return this.getReturn(post());
  }

  listReturns(query: string, limit: number, returnId: number | null = null): SalesReturnListItem[] {
    const search = `%${query}%`;
    const rows = this.db.prepare(`
      SELECT
        sr.id, sr.return_number, sr.sales_invoice_id, si.invoice_number,
        COALESCE(si.patient_name_snapshot, 'Walk-in customer') AS patient_name,
        sr.refund_method, sr.total_refund_paise, sr.external_refund_paise,
        sr.credit_reduction_paise, sr.reason, sr.status,
        sr.created_at_utc, COUNT(srl.id) AS line_count,
        COALESCE(SUM(CASE WHEN srl.disposition = 'QUARANTINE' THEN srl.quantity_base ELSE 0 END), 0)
          AS quarantined_quantity_base
      FROM sales_returns sr
      JOIN sales_invoices si ON si.id = sr.sales_invoice_id
      LEFT JOIN sales_return_lines srl ON srl.sales_return_id = sr.id
      WHERE (? IS NULL AND (
        sr.return_number LIKE ? COLLATE NOCASE
        OR si.invoice_number LIKE ? COLLATE NOCASE
        OR COALESCE(si.patient_name_snapshot, '') LIKE ? COLLATE NOCASE
      )) OR sr.id = ?
      GROUP BY sr.id
      ORDER BY sr.created_at_utc DESC, sr.id DESC
      LIMIT ?
    `).all(returnId, search, search, search, returnId, limit) as Array<{
      id: number;
      return_number: string;
      sales_invoice_id: number;
      invoice_number: string;
      patient_name: string;
      refund_method: string;
      total_refund_paise: number;
      external_refund_paise: number;
      credit_reduction_paise: number;
      reason: string;
      status: string;
      created_at_utc: string;
      line_count: number;
      quarantined_quantity_base: number;
    }>;
    return rows.map((row) => ({
      id: row.id,
      returnNumber: row.return_number,
      invoiceId: row.sales_invoice_id,
      invoiceNumber: row.invoice_number,
      patientName: row.patient_name,
      refundMethod: row.refund_method,
      totalRefundPaise: row.total_refund_paise,
      externalRefundPaise: row.external_refund_paise,
      creditReductionPaise: row.credit_reduction_paise,
      reason: row.reason,
      status: row.status,
      createdAtUtc: row.created_at_utc,
      lineCount: row.line_count,
      quarantinedQuantityBase: row.quarantined_quantity_base,
    }));
  }

  getReturn(returnId: number): SalesReturnDetail {
    const item = this.listReturns('', 1, returnId)[0];
    if (!item) throw new AppError('RETURN_NOT_FOUND', 'Sales return not found.');
    const rows = this.db.prepare(`
      SELECT id, sales_invoice_line_id, medicine_id, batch_id, medicine_name_snapshot,
             batch_number_snapshot, quantity_base, disposition, refund_paise, reason
      FROM sales_return_lines WHERE sales_return_id = ? ORDER BY id
    `).all(returnId) as Array<{
      id: number;
      sales_invoice_line_id: number;
      medicine_id: number;
      batch_id: number;
      medicine_name_snapshot: string;
      batch_number_snapshot: string;
      quantity_base: number;
      disposition: 'SALEABLE' | 'QUARANTINE';
      refund_paise: number;
      reason: string | null;
    }>;
    return {
      ...item,
      lines: rows.map((row) => ({
        id: row.id,
        salesInvoiceLineId: row.sales_invoice_line_id,
        medicineId: row.medicine_id,
        batchId: row.batch_id,
        medicineName: row.medicine_name_snapshot,
        batchNumber: row.batch_number_snapshot,
        quantityBase: row.quantity_base,
        disposition: row.disposition,
        refundPaise: row.refund_paise,
        reason: row.reason ?? '',
      })),
    };
  }
}
