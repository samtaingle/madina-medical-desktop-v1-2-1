import type { AppDatabase } from '../core/database';
import { AppError } from '../core/errors';

export type ExpiryWindow = 'EXPIRED' | '30' | '60' | '90' | '180' | 'ALL';

export type ExpiryItem = {
  batchId: number;
  medicineId: number;
  medicineName: string;
  medicineCode: string;
  batchNumber: string;
  expiryDate: string;
  daysRemaining: number;
  saleableQuantityBase: number;
  quarantinedQuantityBase: number;
  unitsPerPack: number;
  packLabel: string;
  baseUnit: string;
  purchasePricePaisePerPack: number;
  valueAtRiskPaise: number;
  supplierName: string;
  purchaseReference: string;
  rackLocation: string;
  expiryPrecision: 'DAY' | 'MONTH';
  status: 'EXPIRED' | 'CRITICAL' | 'WARNING' | 'WATCH' | 'SAFE';
};

export type OperationalReport = {
  dateFrom: string;
  dateTo: string;
  summary: {
    grossSalesPaise: number;
    salesReturnsPaise: number;
    netSalesPaise: number;
    purchaseTotalPaise: number;
    purchaseReturnsPaise: number;
    netPurchasesPaise: number;
    billCount: number;
    returnCount: number;
    purchaseCount: number;
    purchaseReturnCount: number;
    stockValuePaise: number;
  };
  daily: Array<{
    date: string;
    salesPaise: number;
    returnsPaise: number;
    netSalesPaise: number;
    purchasePaise: number;
    purchaseReturnsPaise: number;
    netPurchasePaise: number;
    billCount: number;
  }>;
  payments: Array<{
    method: string;
    salesPaise: number;
    refundsPaise: number;
    netPaise: number;
    billCount: number;
  }>;
  stock: Array<{
    medicineId: number;
    medicineName: string;
    medicineCode: string;
    saleableQuantityBase: number;
    quarantinedQuantityBase: number;
    unitsPerPack: number;
    packLabel: string;
    baseUnit: string;
    reorderLevelBase: number;
    stockValuePaise: number;
    lastSoldAtUtc: string;
    status: 'IN_STOCK' | 'LOW' | 'OUT';
  }>;
  movements: Array<{
    id: string;
    occurredAtUtc: string;
    medicineName: string;
    batchNumber: string;
    movementType: string;
    saleableDeltaBase: number;
    quarantineDeltaBase: number;
    saleableBalanceBase: number;
    quarantineBalanceBase: number;
    referenceType: string;
    referenceId: string;
    reason: string;
  }>;
};

export type GstReport = {
  dateFrom: string;
  dateTo: string;
  gstEnabled: boolean;
  summary: {
    outputTaxablePaise: number;
    outputCgstPaise: number;
    outputSgstPaise: number;
    outputUtgstPaise: number;
    outputIgstPaise: number;
    outputCessPaise: number;
    outputExemptSupplyPaise: number;
    outputNilRatedSupplyPaise: number;
    outputNonGstSupplyPaise: number;
    salesReturnTaxablePaise: number;
    salesReturnTaxPaise: number;
    netOutputTaxPaise: number;
    inputTaxablePaise: number;
    inputTaxPaise: number;
    purchaseReturnTaxPaise: number;
    netInputTaxPaise: number;
  };
  hsnSummary: Array<{
    hsnCode: string;
    taxCategory: string;
    gstBps: number;
    baseUnit: string;
    quantityBase: number;
    taxablePaise: number;
    cgstPaise: number;
    sgstPaise: number;
    utgstPaise: number;
    igstPaise: number;
    cessPaise: number;
    totalPaise: number;
  }>;
};

function todayLocalIso(): string {
  const now = new Date();
  const offset = now.getTimezoneOffset() * 60_000;
  return new Date(now.getTime() - offset).toISOString().slice(0, 10);
}

function paddedUtcWindowForLocalRange(dateFrom: string, dateTo: string): { fromUtc: string; toUtc: string } {
  const [y1, m1, d1] = dateFrom.split('-').map(Number);
  const [y2, m2, d2] = dateTo.split('-').map(Number);
  return {
    fromUtc: new Date(Date.UTC(y1, m1 - 1, d1 - 1, 0, 0, 0, 0)).toISOString(),
    toUtc: new Date(Date.UTC(y2, m2 - 1, d2 + 2, 0, 0, 0, 0)).toISOString(),
  };
}

export class ReportService {
  constructor(private readonly db: AppDatabase) {}

  listExpiry(window: ExpiryWindow, query: string): ExpiryItem[] {
    const search = `%${query}%`;
    const rows = this.db.prepare(`
      SELECT
        b.id AS batch_id, m.id AS medicine_id, m.name AS medicine_name,
        m.medicine_code, b.batch_number, b.expiry_date,
        CAST(julianday(b.expiry_date) - julianday(date('now', 'localtime')) AS INTEGER)
          AS days_remaining,
        b.quantity_on_hand_base, b.quarantined_quantity_base, m.units_per_pack,
        m.pack_label, m.base_unit, b.purchase_price_paise_per_pack,
        CAST(ROUND(
          CAST((b.quantity_on_hand_base + b.quarantined_quantity_base) AS REAL)
            * b.cost_basis_paise_per_pack / m.units_per_pack
        ) AS INTEGER) AS value_at_risk_paise,
        COALESCE(s.name, '') AS supplier_name,
        COALESCE(b.purchase_reference, '') AS purchase_reference,
        COALESCE(b.batch_rack_location, m.rack_location, '') AS rack_location,
        b.expiry_precision
      FROM medicine_batches b
      JOIN medicines m ON m.id = b.medicine_id
      LEFT JOIN suppliers s ON s.id = b.supplier_id
      WHERE (b.quantity_on_hand_base > 0 OR b.quarantined_quantity_base > 0)
        AND (
          m.name LIKE ? COLLATE NOCASE
          OR COALESCE(m.medicine_code, '') LIKE ? COLLATE NOCASE
          OR b.batch_number LIKE ? COLLATE NOCASE
          OR COALESCE(s.name, '') LIKE ? COLLATE NOCASE
        )
      ORDER BY b.expiry_date, m.name COLLATE NOCASE, b.batch_number
    `).all(search, search, search, search) as Array<{
      batch_id: number;
      medicine_id: number;
      medicine_name: string;
      medicine_code: string;
      batch_number: string;
      expiry_date: string;
      days_remaining: number;
      quantity_on_hand_base: number;
      quarantined_quantity_base: number;
      units_per_pack: number;
      pack_label: string;
      base_unit: string;
      purchase_price_paise_per_pack: number;
      value_at_risk_paise: number;
      supplier_name: string;
      purchase_reference: string;
      rack_location: string;
      expiry_precision: 'DAY' | 'MONTH';
    }>;

    return rows.map((row): ExpiryItem => ({
      batchId: row.batch_id,
      medicineId: row.medicine_id,
      medicineName: row.medicine_name,
      medicineCode: row.medicine_code,
      batchNumber: row.batch_number,
      expiryDate: row.expiry_date,
      daysRemaining: row.days_remaining,
      saleableQuantityBase: row.quantity_on_hand_base,
      quarantinedQuantityBase: row.quarantined_quantity_base,
      unitsPerPack: row.units_per_pack,
      packLabel: row.pack_label,
      baseUnit: row.base_unit,
      purchasePricePaisePerPack: row.purchase_price_paise_per_pack,
      valueAtRiskPaise: row.value_at_risk_paise,
      supplierName: row.supplier_name,
      purchaseReference: row.purchase_reference,
      rackLocation: row.rack_location,
      expiryPrecision: row.expiry_precision,
      status: row.days_remaining <= 0
        ? 'EXPIRED'
        : row.days_remaining <= 30
          ? 'CRITICAL'
          : row.days_remaining <= 60
            ? 'WARNING'
            : row.days_remaining <= 180
              ? 'WATCH'
              : 'SAFE',
    })).filter((item) => {
      if (window === 'EXPIRED') return item.daysRemaining <= 0;
      if (window === 'ALL') return true;
      return item.daysRemaining > 0 && item.daysRemaining <= Number(window);
    });
  }

  getOperationalReport(dateFrom: string, dateTo: string): OperationalReport {
    if (dateFrom > dateTo) {
      throw new AppError('INVALID_REPORT_RANGE', 'Report start date must be on or before the end date.');
    }
    if (dateTo > todayLocalIso()) {
      throw new AppError('FUTURE_REPORT_RANGE', 'Report end date cannot be in the future.');
    }
    const { fromUtc, toUtc } = paddedUtcWindowForLocalRange(dateFrom, dateTo);

    const sales = this.db.prepare(`
      SELECT COUNT(*) AS bill_count, COALESCE(SUM(total_paise), 0) AS total_paise
      FROM sales_invoices
      WHERE status = 'POSTED'
        AND created_at_utc >= ? AND created_at_utc < ?
        AND date(created_at_utc, 'localtime') BETWEEN ? AND ?
    `).get(fromUtc, toUtc, dateFrom, dateTo) as { bill_count: number; total_paise: number };
    const returns = this.db.prepare(`
      SELECT COUNT(*) AS return_count, COALESCE(SUM(total_refund_paise), 0) AS total_paise
      FROM sales_returns
      WHERE status = 'POSTED'
        AND created_at_utc >= ? AND created_at_utc < ?
        AND date(created_at_utc, 'localtime') BETWEEN ? AND ?
    `).get(fromUtc, toUtc, dateFrom, dateTo) as { return_count: number; total_paise: number };
    const purchases = this.db.prepare(`
      SELECT COUNT(*) AS purchase_count, COALESCE(SUM(total_paise), 0) AS total_paise
      FROM purchase_invoices
      WHERE status = 'POSTED' AND invoice_date BETWEEN ? AND ?
    `).get(dateFrom, dateTo) as { purchase_count: number; total_paise: number };
    const purchaseReturns = this.db.prepare(`
      SELECT COUNT(*) AS return_count, COALESCE(SUM(total_return_paise), 0) AS total_paise
      FROM purchase_returns
      WHERE status = 'POSTED'
        AND created_at_utc >= ? AND created_at_utc < ?
        AND date(created_at_utc, 'localtime') BETWEEN ? AND ?
    `).get(fromUtc, toUtc, dateFrom, dateTo) as { return_count: number; total_paise: number };
    const valuation = this.db.prepare(`
      SELECT COALESCE(SUM(CAST(ROUND(
        CAST(b.quantity_on_hand_base AS REAL) * b.cost_basis_paise_per_pack / m.units_per_pack
      ) AS INTEGER)), 0) AS value_paise
      FROM medicine_batches b
      JOIN medicines m ON m.id = b.medicine_id
      WHERE b.status = 'ACTIVE' AND b.quantity_on_hand_base > 0
        AND b.expiry_date > date('now', 'localtime')
    `).get() as { value_paise: number };

    const dailyMap = new Map<string, OperationalReport['daily'][number]>();
    const getDay = (date: string) => {
      const existing = dailyMap.get(date);
      if (existing) return existing;
      const created = {
        date, salesPaise: 0, returnsPaise: 0, netSalesPaise: 0,
        purchasePaise: 0, purchaseReturnsPaise: 0, netPurchasePaise: 0, billCount: 0,
      };
      dailyMap.set(date, created);
      return created;
    };
    const salesDaily = this.db.prepare(`
      SELECT date(created_at_utc, 'localtime') AS day, COUNT(*) AS bill_count,
             COALESCE(SUM(total_paise), 0) AS total_paise
      FROM sales_invoices
      WHERE status = 'POSTED'
        AND created_at_utc >= ? AND created_at_utc < ?
        AND date(created_at_utc, 'localtime') BETWEEN ? AND ?
      GROUP BY day
    `).all(fromUtc, toUtc, dateFrom, dateTo) as Array<{ day: string; bill_count: number; total_paise: number }>;
    salesDaily.forEach((row) => {
      const day = getDay(row.day);
      day.salesPaise = row.total_paise;
      day.billCount = row.bill_count;
    });
    const returnDaily = this.db.prepare(`
      SELECT date(created_at_utc, 'localtime') AS day,
             COALESCE(SUM(total_refund_paise), 0) AS total_paise
      FROM sales_returns
      WHERE status = 'POSTED'
        AND created_at_utc >= ? AND created_at_utc < ?
        AND date(created_at_utc, 'localtime') BETWEEN ? AND ?
      GROUP BY day
    `).all(fromUtc, toUtc, dateFrom, dateTo) as Array<{ day: string; total_paise: number }>;
    returnDaily.forEach((row) => { getDay(row.day).returnsPaise = row.total_paise; });
    const purchaseDaily = this.db.prepare(`
      SELECT invoice_date AS day, COALESCE(SUM(total_paise), 0) AS total_paise
      FROM purchase_invoices
      WHERE status = 'POSTED' AND invoice_date BETWEEN ? AND ?
      GROUP BY invoice_date
    `).all(dateFrom, dateTo) as Array<{ day: string; total_paise: number }>;
    purchaseDaily.forEach((row) => { getDay(row.day).purchasePaise = row.total_paise; });
    const purchaseReturnDaily = this.db.prepare(`
      SELECT date(created_at_utc, 'localtime') AS day,
             COALESCE(SUM(total_return_paise), 0) AS total_paise
      FROM purchase_returns
      WHERE status = 'POSTED'
        AND created_at_utc >= ? AND created_at_utc < ?
        AND date(created_at_utc, 'localtime') BETWEEN ? AND ?
      GROUP BY day
    `).all(fromUtc, toUtc, dateFrom, dateTo) as Array<{ day: string; total_paise: number }>;
    purchaseReturnDaily.forEach((row) => { getDay(row.day).purchaseReturnsPaise = row.total_paise; });
    const daily = [...dailyMap.values()]
      .map((day) => ({
        ...day,
        netSalesPaise: day.salesPaise - day.returnsPaise,
        netPurchasePaise: day.purchasePaise - day.purchaseReturnsPaise,
      }))
      .sort((a, b) => b.date.localeCompare(a.date));

    const paymentSales = this.db.prepare(`
      SELECT payment_method AS method, COUNT(DISTINCT sales_invoice_id) AS bill_count,
             COALESCE(SUM(amount_paise), 0) AS total_paise
      FROM invoice_payments
      WHERE date(created_at_utc, 'localtime') BETWEEN ? AND ?
      GROUP BY payment_method
    `).all(dateFrom, dateTo) as Array<{ method: string; bill_count: number; total_paise: number }>;
    const paymentReturns = this.db.prepare(`
      SELECT refund_method AS method, COALESCE(SUM(external_refund_paise), 0) AS total_paise
      FROM sales_returns
      WHERE status = 'POSTED'
        AND created_at_utc >= ? AND created_at_utc < ?
        AND date(created_at_utc, 'localtime') BETWEEN ? AND ?
      GROUP BY refund_method
      HAVING SUM(external_refund_paise) > 0
    `).all(fromUtc, toUtc, dateFrom, dateTo) as Array<{ method: string; total_paise: number }>;
    const refundsByMethod = new Map(paymentReturns.map((row) => [row.method, row.total_paise]));
    const methods = new Set([...paymentSales.map((row) => row.method), ...paymentReturns.map((row) => row.method)]);
    const payments = [...methods].sort().map((method) => {
      const sale = paymentSales.find((row) => row.method === method);
      const salesPaise = sale?.total_paise ?? 0;
      const refundsPaise = refundsByMethod.get(method) ?? 0;
      return { method, salesPaise, refundsPaise, netPaise: salesPaise - refundsPaise, billCount: sale?.bill_count ?? 0 };
    });

    const stockRows = this.db.prepare(`
      SELECT
        m.id, m.name, m.medicine_code, m.units_per_pack, m.pack_label, m.base_unit,
        m.reorder_level_base,
        COALESCE(SUM(CASE
          WHEN b.status = 'ACTIVE' AND b.expiry_date > date('now', 'localtime')
            THEN b.quantity_on_hand_base
          ELSE 0
        END), 0) AS saleable_quantity_base,
        COALESCE(SUM(b.quarantined_quantity_base), 0) AS quarantined_quantity_base,
        COALESCE(SUM(CASE
          WHEN b.status = 'ACTIVE' AND b.expiry_date > date('now', 'localtime')
            THEN CAST(ROUND(
              CAST(b.quantity_on_hand_base AS REAL) * b.cost_basis_paise_per_pack / m.units_per_pack
            ) AS INTEGER)
          ELSE 0
        END), 0) AS stock_value_paise,
        COALESCE(MAX(ls.last_sold_at_utc), '') AS last_sold_at_utc
      FROM medicines m
      LEFT JOIN medicine_batches b ON b.medicine_id = m.id
      LEFT JOIN (
        SELECT sil.medicine_id, MAX(si.created_at_utc) AS last_sold_at_utc
        FROM sales_invoice_lines sil
        JOIN sales_invoices si ON si.id = sil.invoice_id
        WHERE si.status = 'POSTED'
        GROUP BY sil.medicine_id
      ) ls ON ls.medicine_id = m.id
      WHERE m.is_active = 1 AND m.completion_status = 'COMPLETE'
      GROUP BY m.id
      ORDER BY m.name COLLATE NOCASE
    `).all() as Array<{
      id: number;
      name: string;
      medicine_code: string;
      units_per_pack: number;
      pack_label: string;
      base_unit: string;
      reorder_level_base: number;
      saleable_quantity_base: number;
      quarantined_quantity_base: number;
      stock_value_paise: number;
      last_sold_at_utc: string;
    }>;
    const stock = stockRows.map((row) => ({
      medicineId: row.id,
      medicineName: row.name,
      medicineCode: row.medicine_code,
      saleableQuantityBase: row.saleable_quantity_base,
      quarantinedQuantityBase: row.quarantined_quantity_base,
      unitsPerPack: row.units_per_pack,
      packLabel: row.pack_label,
      baseUnit: row.base_unit,
      reorderLevelBase: row.reorder_level_base,
      stockValuePaise: row.stock_value_paise,
      lastSoldAtUtc: row.last_sold_at_utc,
      status: row.saleable_quantity_base <= 0
        ? 'OUT' as const
        : row.saleable_quantity_base <= row.reorder_level_base
          ? 'LOW' as const
          : 'IN_STOCK' as const,
    }));

    const movementRows = this.db.prepare(`
      SELECT
        sm.id, sm.occurred_at_utc, m.name AS medicine_name, b.batch_number,
        sm.movement_type, sm.quantity_delta_base, sm.quarantine_delta_base,
        sm.balance_after_base, sm.quarantine_balance_after_base,
        sm.reference_type, sm.reference_id, sm.reason
      FROM stock_movements sm
      JOIN medicines m ON m.id = sm.medicine_id
      JOIN medicine_batches b ON b.id = sm.batch_id
      WHERE date(sm.occurred_at_utc, 'localtime') BETWEEN ? AND ?
      ORDER BY sm.occurred_at_utc DESC
      LIMIT 500
    `).all(dateFrom, dateTo) as Array<{
      id: string;
      occurred_at_utc: string;
      medicine_name: string;
      batch_number: string;
      movement_type: string;
      quantity_delta_base: number;
      quarantine_delta_base: number;
      balance_after_base: number;
      quarantine_balance_after_base: number;
      reference_type: string | null;
      reference_id: string | null;
      reason: string | null;
    }>;

    return {
      dateFrom,
      dateTo,
      summary: {
        grossSalesPaise: sales.total_paise,
        salesReturnsPaise: returns.total_paise,
        netSalesPaise: sales.total_paise - returns.total_paise,
        purchaseTotalPaise: purchases.total_paise,
        purchaseReturnsPaise: purchaseReturns.total_paise,
        netPurchasesPaise: purchases.total_paise - purchaseReturns.total_paise,
        billCount: sales.bill_count,
        returnCount: returns.return_count,
        purchaseCount: purchases.purchase_count,
        purchaseReturnCount: purchaseReturns.return_count,
        stockValuePaise: valuation.value_paise,
      },
      daily,
      payments,
      stock,
      movements: movementRows.map((row) => ({
        id: row.id,
        occurredAtUtc: row.occurred_at_utc,
        medicineName: row.medicine_name,
        batchNumber: row.batch_number,
        movementType: row.movement_type,
        saleableDeltaBase: row.quantity_delta_base,
        quarantineDeltaBase: row.quarantine_delta_base,
        saleableBalanceBase: row.balance_after_base,
        quarantineBalanceBase: row.quarantine_balance_after_base,
        referenceType: row.reference_type ?? '',
        referenceId: row.reference_id ?? '',
        reason: row.reason ?? '',
      })),
    };
  }

  getGstReport(dateFrom: string, dateTo: string): GstReport {
    if (dateFrom > dateTo) throw new AppError('INVALID_REPORT_RANGE', 'Report start date must be on or before the end date.');
    if (dateTo > todayLocalIso()) throw new AppError('FUTURE_REPORT_RANGE', 'Report end date cannot be in the future.');
    const { fromUtc, toUtc } = paddedUtcWindowForLocalRange(dateFrom, dateTo);
    type TaxTotals = { taxable: number; cgst: number; sgst: number; utgst: number; igst: number; cess: number };
    const sales = this.db.prepare(`
      SELECT COALESCE(SUM(sil.taxable_paise), 0) taxable,
        COALESCE(SUM(sil.cgst_paise), 0) cgst, COALESCE(SUM(sil.sgst_paise), 0) sgst,
        COALESCE(SUM(sil.utgst_paise), 0) utgst, COALESCE(SUM(sil.igst_paise), 0) igst,
        COALESCE(SUM(sil.cess_paise), 0) cess
      FROM sales_invoice_lines sil
      JOIN sales_invoices si ON si.id = sil.invoice_id
      WHERE si.status = 'POSTED' AND si.gst_enabled_snapshot = 1
        AND sil.gst_tax_category_snapshot = 'TAXABLE'
        AND si.created_at_utc >= ? AND si.created_at_utc < ?
        AND date(si.created_at_utc, 'localtime') BETWEEN ? AND ?
    `).get(fromUtc, toUtc, dateFrom, dateTo) as TaxTotals;
    const salesReturns = this.db.prepare(`
      SELECT COALESCE(SUM(srl.taxable_refund_paise), 0) taxable,
        COALESCE(SUM(srl.cgst_refund_paise), 0) cgst, COALESCE(SUM(srl.sgst_refund_paise), 0) sgst,
        COALESCE(SUM(srl.utgst_refund_paise), 0) utgst, COALESCE(SUM(srl.igst_refund_paise), 0) igst,
        COALESCE(SUM(srl.cess_refund_paise), 0) cess
      FROM sales_return_lines srl
      JOIN sales_returns sr ON sr.id = srl.sales_return_id
      JOIN sales_invoice_lines sil ON sil.id = srl.sales_invoice_line_id
      JOIN sales_invoices si ON si.id = sr.sales_invoice_id
      WHERE sr.status = 'POSTED' AND si.gst_enabled_snapshot = 1
        AND sil.gst_tax_category_snapshot = 'TAXABLE'
        AND sr.created_at_utc >= ? AND sr.created_at_utc < ?
        AND date(sr.created_at_utc, 'localtime') BETWEEN ? AND ?
    `).get(fromUtc, toUtc, dateFrom, dateTo) as TaxTotals;
    type SupplyTotalRow = { category: string; total: number };
    const suppliedByCategory = this.db.prepare(`
      SELECT sil.gst_tax_category_snapshot category,
        COALESCE(SUM(sil.line_total_paise), 0) total
      FROM sales_invoice_lines sil
      JOIN sales_invoices si ON si.id = sil.invoice_id
      WHERE si.status = 'POSTED' AND si.gst_enabled_snapshot = 1
        AND si.created_at_utc >= ? AND si.created_at_utc < ?
        AND date(si.created_at_utc, 'localtime') BETWEEN ? AND ?
      GROUP BY sil.gst_tax_category_snapshot
    `).all(fromUtc, toUtc, dateFrom, dateTo) as SupplyTotalRow[];
    const returnedByCategory = this.db.prepare(`
      SELECT sil.gst_tax_category_snapshot category,
        COALESCE(SUM(srl.refund_paise), 0) total
      FROM sales_return_lines srl
      JOIN sales_returns sr ON sr.id = srl.sales_return_id
      JOIN sales_invoice_lines sil ON sil.id = srl.sales_invoice_line_id
      JOIN sales_invoices si ON si.id = sr.sales_invoice_id
      WHERE sr.status = 'POSTED' AND si.gst_enabled_snapshot = 1
        AND sr.created_at_utc >= ? AND sr.created_at_utc < ?
        AND date(sr.created_at_utc, 'localtime') BETWEEN ? AND ?
      GROUP BY sil.gst_tax_category_snapshot
    `).all(fromUtc, toUtc, dateFrom, dateTo) as SupplyTotalRow[];
    const supplied = new Map(suppliedByCategory.map((row) => [row.category, row.total]));
    const supplyReturns = new Map(returnedByCategory.map((row) => [row.category, row.total]));
    const netSupply = (category: string) => (supplied.get(category) ?? 0) - (supplyReturns.get(category) ?? 0);
    const purchases = this.db.prepare(`
      SELECT COALESCE(SUM(pil.line_subtotal_paise - pil.discount_paise), 0) taxable,
        COALESCE(SUM(pil.cgst_paise), 0) cgst, COALESCE(SUM(pil.sgst_paise), 0) sgst,
        COALESCE(SUM(pil.utgst_paise), 0) utgst, COALESCE(SUM(pil.igst_paise), 0) igst,
        COALESCE(SUM(pil.cess_paise), 0) cess
      FROM purchase_invoice_lines pil
      JOIN purchase_invoices pi ON pi.id = pil.purchase_invoice_id
      WHERE pi.status = 'POSTED' AND pi.itc_eligible_snapshot = 1
        AND pi.invoice_date BETWEEN ? AND ?
        AND (pil.cgst_paise + pil.sgst_paise + pil.utgst_paise + pil.igst_paise + pil.cess_paise) > 0
    `).get(dateFrom, dateTo) as TaxTotals;
    const purchaseReturns = this.db.prepare(`
      SELECT COALESCE(SUM(prl.taxable_return_paise), 0) taxable,
        COALESCE(SUM(prl.cgst_return_paise), 0) cgst, COALESCE(SUM(prl.sgst_return_paise), 0) sgst,
        COALESCE(SUM(prl.utgst_return_paise), 0) utgst, COALESCE(SUM(prl.igst_return_paise), 0) igst,
        COALESCE(SUM(prl.cess_return_paise), 0) cess
      FROM purchase_return_lines prl
      JOIN purchase_returns pr ON pr.id = prl.purchase_return_id
      JOIN purchase_invoices pi ON pi.id = pr.purchase_invoice_id
      WHERE pr.status = 'POSTED' AND pi.itc_eligible_snapshot = 1
        AND (prl.cgst_return_paise + prl.sgst_return_paise + prl.utgst_return_paise
          + prl.igst_return_paise + prl.cess_return_paise) > 0
        AND pr.created_at_utc >= ? AND pr.created_at_utc < ?
        AND date(pr.created_at_utc, 'localtime') BETWEEN ? AND ?
    `).get(fromUtc, toUtc, dateFrom, dateTo) as TaxTotals;
    type BreakupRow = { hsn: string; category: string; rate: number; base_unit: string; quantity: number; taxable: number; cgst: number; sgst: number; utgst: number; igst: number; cess: number; total: number };
    const sold = this.db.prepare(`
      SELECT COALESCE(sil.hsn_code_snapshot, '') hsn, sil.gst_tax_category_snapshot category,
        sil.gst_bps rate, sil.base_unit_snapshot base_unit,
        COALESCE(SUM(sil.quantity_base), 0) quantity,
        COALESCE(SUM(CASE WHEN sil.gst_tax_category_snapshot = 'TAXABLE' THEN sil.taxable_paise ELSE 0 END), 0) taxable,
        COALESCE(SUM(sil.cgst_paise), 0) cgst,
        COALESCE(SUM(sil.sgst_paise), 0) sgst, COALESCE(SUM(sil.utgst_paise), 0) utgst,
        COALESCE(SUM(sil.igst_paise), 0) igst, COALESCE(SUM(sil.cess_paise), 0) cess,
        COALESCE(SUM(sil.line_total_paise), 0) total
      FROM sales_invoice_lines sil JOIN sales_invoices si ON si.id = sil.invoice_id
      WHERE si.status = 'POSTED' AND si.gst_enabled_snapshot = 1
        AND si.created_at_utc >= ? AND si.created_at_utc < ?
        AND date(si.created_at_utc, 'localtime') BETWEEN ? AND ?
      GROUP BY hsn, category, rate, base_unit
    `).all(fromUtc, toUtc, dateFrom, dateTo) as BreakupRow[];
    const returned = this.db.prepare(`
      SELECT COALESCE(sil.hsn_code_snapshot, '') hsn, sil.gst_tax_category_snapshot category,
        sil.gst_bps rate, sil.base_unit_snapshot base_unit,
        COALESCE(SUM(srl.quantity_base), 0) quantity,
        COALESCE(SUM(CASE WHEN sil.gst_tax_category_snapshot = 'TAXABLE' THEN srl.taxable_refund_paise ELSE 0 END), 0) taxable,
        COALESCE(SUM(srl.cgst_refund_paise), 0) cgst, COALESCE(SUM(srl.sgst_refund_paise), 0) sgst,
        COALESCE(SUM(srl.utgst_refund_paise), 0) utgst, COALESCE(SUM(srl.igst_refund_paise), 0) igst,
        COALESCE(SUM(srl.cess_refund_paise), 0) cess, COALESCE(SUM(srl.refund_paise), 0) total
      FROM sales_return_lines srl
      JOIN sales_returns sr ON sr.id = srl.sales_return_id
      JOIN sales_invoice_lines sil ON sil.id = srl.sales_invoice_line_id
      JOIN sales_invoices si ON si.id = sr.sales_invoice_id
      WHERE sr.status = 'POSTED' AND si.gst_enabled_snapshot = 1
        AND sr.created_at_utc >= ? AND sr.created_at_utc < ?
        AND date(sr.created_at_utc, 'localtime') BETWEEN ? AND ?
      GROUP BY hsn, category, rate, base_unit
    `).all(fromUtc, toUtc, dateFrom, dateTo) as BreakupRow[];
    const map = new Map<string, BreakupRow>();
    sold.forEach((row) => map.set(`${row.hsn}|${row.category}|${row.rate}|${row.base_unit}`, { ...row }));
    returned.forEach((row) => {
      const key = `${row.hsn}|${row.category}|${row.rate}|${row.base_unit}`;
      const target = map.get(key) ?? { hsn: row.hsn, category: row.category, rate: row.rate, base_unit: row.base_unit, quantity: 0, taxable: 0, cgst: 0, sgst: 0, utgst: 0, igst: 0, cess: 0, total: 0 };
      target.quantity -= row.quantity; target.taxable -= row.taxable; target.cgst -= row.cgst;
      target.sgst -= row.sgst; target.utgst -= row.utgst; target.igst -= row.igst;
      target.cess -= row.cess; target.total -= row.total; map.set(key, target);
    });
    const tax = (row: TaxTotals) => row.cgst + row.sgst + row.utgst + row.igst + row.cess;
    return {
      dateFrom, dateTo,
      gstEnabled: (this.db.prepare("SELECT value FROM app_settings WHERE key = 'gst_enabled'").pluck().get() as string | undefined) === 'true',
      summary: {
        outputTaxablePaise: sales.taxable - salesReturns.taxable,
        outputCgstPaise: sales.cgst - salesReturns.cgst,
        outputSgstPaise: sales.sgst - salesReturns.sgst,
        outputUtgstPaise: sales.utgst - salesReturns.utgst,
        outputIgstPaise: sales.igst - salesReturns.igst,
        outputCessPaise: sales.cess - salesReturns.cess,
        outputExemptSupplyPaise: netSupply('EXEMPT'),
        outputNilRatedSupplyPaise: netSupply('NIL_RATED'),
        outputNonGstSupplyPaise: netSupply('NON_GST'),
        salesReturnTaxablePaise: salesReturns.taxable,
        salesReturnTaxPaise: tax(salesReturns),
        netOutputTaxPaise: tax(sales) - tax(salesReturns),
        inputTaxablePaise: purchases.taxable - purchaseReturns.taxable,
        inputTaxPaise: tax(purchases),
        purchaseReturnTaxPaise: tax(purchaseReturns),
        netInputTaxPaise: tax(purchases) - tax(purchaseReturns),
      },
      hsnSummary: [...map.values()].filter((row) => row.quantity || row.total).sort((a, b) => a.hsn.localeCompare(b.hsn) || a.rate - b.rate || a.base_unit.localeCompare(b.base_unit)).map((row) => ({
        hsnCode: row.hsn, taxCategory: row.category, gstBps: row.rate,
        baseUnit: row.base_unit, quantityBase: row.quantity,
        taxablePaise: row.taxable, cgstPaise: row.cgst,
        sgstPaise: row.sgst, utgstPaise: row.utgst, igstPaise: row.igst,
        cessPaise: row.cess, totalPaise: row.total,
      })),
    };
  }
}
