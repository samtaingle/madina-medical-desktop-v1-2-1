import type { AppDatabase } from '../core/database';

function localIsoDate(date = new Date()): string {
  const offset = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 10);
}

function paddedUtcWindowForLocalDate(isoDate: string): { fromUtc: string; toUtc: string } {
  const [year, month, day] = isoDate.split('-').map(Number);
  return {
    fromUtc: new Date(Date.UTC(year, month - 1, day - 1, 0, 0, 0, 0)).toISOString(),
    toUtc: new Date(Date.UTC(year, month - 1, day + 2, 0, 0, 0, 0)).toISOString(),
  };
}

export class DashboardService {
  constructor(private readonly db: AppDatabase) {}

  getSummary(): {
    medicineCount: number;
    incompleteMedicineCount: number;
    patientCount: number;
    batchCount: number;
    lowStockCount: number;
    outOfStockCount: number;
    expiringSoonCount: number;
    stockValuePaise: number;
    todaySalesCount: number;
    todaySalesPaise: number;
    todayCollectionsPaise: number;
    outstandingPaise: number;
    todayPurchaseCount: number;
    todayPurchasesPaise: number;
  } {
    const warningSetting = this.db.prepare("SELECT value FROM app_settings WHERE key = 'inventory_expiry_warning_days'")
      .get() as { value: string } | undefined;
    const warningDays = Math.min(365, Math.max(7, Number(warningSetting?.value ?? 90) || 90));
    const todayLocal = localIsoDate();
    const { fromUtc, toUtc } = paddedUtcWindowForLocalDate(todayLocal);

    const row = this.db.prepare(`
      WITH
        stock AS (
          SELECT
            m.id,
            m.reorder_level_base,
            COALESCE(SUM(CASE
              WHEN b.status = 'ACTIVE' AND b.expiry_date > date('now', 'localtime')
                THEN b.quantity_on_hand_base
              ELSE 0
            END), 0) AS qty
          FROM medicines m
          LEFT JOIN medicine_batches b ON b.medicine_id = m.id
          WHERE m.is_active = 1 AND m.completion_status = 'COMPLETE'
          GROUP BY m.id
        ),
        returns_by_invoice AS (
          SELECT sales_invoice_id, COALESCE(SUM(credit_reduction_paise), 0) AS credit_reduction_paise
          FROM sales_returns
          WHERE status = 'POSTED'
          GROUP BY sales_invoice_id
        ),
        payments_by_invoice AS (
          SELECT sales_invoice_id, COALESCE(SUM(amount_paise), 0) AS amount_paid_paise
          FROM invoice_payments
          GROUP BY sales_invoice_id
        )
      SELECT
        (SELECT COUNT(*) FROM medicines WHERE is_active = 1) AS medicine_count,
        (SELECT COUNT(*) FROM medicines
          WHERE is_active = 1 AND completion_status = 'INCOMPLETE') AS incomplete_medicine_count,
        (SELECT COUNT(*) FROM patients WHERE is_active = 1) AS patient_count,
        (SELECT COUNT(*) FROM medicine_batches
          WHERE status = 'ACTIVE' AND quantity_on_hand_base > 0
            AND expiry_date > date('now', 'localtime')) AS batch_count,
        (SELECT COUNT(*) FROM stock WHERE qty > 0 AND qty <= reorder_level_base) AS low_stock_count,
        (SELECT COUNT(*) FROM stock WHERE qty = 0) AS out_of_stock_count,
        (SELECT COUNT(*) FROM medicine_batches
          WHERE status = 'ACTIVE' AND quantity_on_hand_base > 0
            AND expiry_date > date('now', 'localtime')
            AND expiry_date <= date('now', 'localtime', '+' || ? || ' days')) AS expiring_soon_count,
        (SELECT COALESCE(SUM(
          CAST(ROUND(
            CAST(b.quantity_on_hand_base AS REAL) * b.cost_basis_paise_per_pack / m.units_per_pack
          ) AS INTEGER)
        ), 0)
          FROM medicine_batches b
          JOIN medicines m ON m.id = b.medicine_id
          WHERE b.status = 'ACTIVE' AND b.quantity_on_hand_base > 0
            AND b.expiry_date > date('now', 'localtime')) AS stock_value_paise,
        (SELECT COUNT(*) FROM sales_invoices
          WHERE status = 'POSTED'
            AND created_at_utc >= ? AND created_at_utc < ?
            AND date(created_at_utc, 'localtime') = date('now', 'localtime'))
          AS today_sales_count,
        (SELECT COALESCE(SUM(total_paise), 0) FROM sales_invoices
          WHERE status = 'POSTED'
            AND created_at_utc >= ? AND created_at_utc < ?
            AND date(created_at_utc, 'localtime') = date('now', 'localtime'))
          AS today_sales_paise,
        (
          (SELECT COALESCE(SUM(amount_paise), 0) FROM invoice_payments
            WHERE date(created_at_utc, 'localtime') = date('now', 'localtime'))
          -
          (SELECT COALESCE(SUM(external_refund_paise), 0) FROM sales_returns
            WHERE status = 'POSTED'
              AND created_at_utc >= ? AND created_at_utc < ?
              AND date(created_at_utc, 'localtime') = date('now', 'localtime'))
        ) AS today_collections_paise,
        (SELECT COALESCE(SUM(MAX(
          si.total_paise
            - COALESCE(rbi.credit_reduction_paise, 0)
            - COALESCE(pbi.amount_paid_paise, 0),
          0
        )), 0)
          FROM sales_invoices si
          LEFT JOIN returns_by_invoice rbi ON rbi.sales_invoice_id = si.id
          LEFT JOIN payments_by_invoice pbi ON pbi.sales_invoice_id = si.id
          WHERE si.status = 'POSTED'
        ) AS outstanding_paise,
        (SELECT COUNT(*) FROM purchase_invoices
          WHERE status = 'POSTED' AND invoice_date = date('now', 'localtime'))
          AS today_purchase_count,
        (SELECT COALESCE(SUM(total_paise), 0) FROM purchase_invoices
          WHERE status = 'POSTED' AND invoice_date = date('now', 'localtime'))
          AS today_purchases_paise
    `).get(
      warningDays,
      fromUtc,
      toUtc,
      fromUtc,
      toUtc,
      fromUtc,
      toUtc,
    ) as {
      medicine_count: number;
      incomplete_medicine_count: number;
      patient_count: number;
      batch_count: number;
      low_stock_count: number;
      out_of_stock_count: number;
      expiring_soon_count: number;
      stock_value_paise: number;
      today_sales_count: number;
      today_sales_paise: number;
      today_collections_paise: number;
      outstanding_paise: number;
      today_purchase_count: number;
      today_purchases_paise: number;
    };

    return {
      medicineCount: row.medicine_count,
      incompleteMedicineCount: row.incomplete_medicine_count,
      patientCount: row.patient_count,
      batchCount: row.batch_count,
      lowStockCount: row.low_stock_count,
      outOfStockCount: row.out_of_stock_count,
      expiringSoonCount: row.expiring_soon_count,
      stockValuePaise: row.stock_value_paise,
      todaySalesCount: row.today_sales_count,
      todaySalesPaise: row.today_sales_paise,
      todayCollectionsPaise: row.today_collections_paise,
      outstandingPaise: row.outstanding_paise,
      todayPurchaseCount: row.today_purchase_count,
      todayPurchasesPaise: row.today_purchases_paise,
    };
  }
}
