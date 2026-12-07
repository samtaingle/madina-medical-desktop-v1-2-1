import type { AppDatabase } from '../core/database';
import { AppError } from '../core/errors';
import type { CollectPatientPaymentInput, CreatePatientInput, UpdatePatientInput } from '../ipc/contracts';
import { AuditService } from './audit-service';

type PatientRow = {
  id: number;
  full_name: string;
  phone: string | null;
  age_years: number | null;
  sex: string | null;
  address: string | null;
  notes: string | null;
  outstanding_reminder_enabled: number;
  outstanding_reminder_date: string;
  outstanding_reminder_note: string;
  outstanding_paise: number;
  created_at_utc: string;
};

function nullable(value: string): string | null {
  return value.length === 0 ? null : value;
}

export class PatientService {
  private readonly audit: AuditService;

  constructor(private readonly db: AppDatabase) {
    this.audit = new AuditService(db);
  }

  private getPatientById(patientId: number): ReturnType<PatientService['listPatients']>[number] | undefined {
    const row = this.db.prepare(`
      SELECT
        p.id, p.full_name, p.phone, p.age_years, p.sex, p.address, p.notes,
        p.outstanding_reminder_enabled, p.outstanding_reminder_date,
        p.outstanding_reminder_note, p.created_at_utc,
        COALESCE((
          SELECT SUM(MAX(
            si.total_paise
              - COALESCE((SELECT SUM(sr.credit_reduction_paise) FROM sales_returns sr WHERE sr.sales_invoice_id = si.id AND sr.status = 'POSTED'), 0)
              - COALESCE((SELECT SUM(ip.amount_paise) FROM invoice_payments ip WHERE ip.sales_invoice_id = si.id), 0),
            0
          ))
          FROM sales_invoices si
          WHERE si.patient_id = p.id AND si.status = 'POSTED'
        ), 0) AS outstanding_paise
      FROM patients p
      WHERE p.id = ? AND p.is_active = 1
    `).get(patientId) as PatientRow | undefined;
    if (!row) return undefined;
    return {
      id: row.id,
      fullName: row.full_name,
      phone: row.phone ?? '',
      ageYears: row.age_years,
      sex: row.sex,
      address: row.address ?? '',
      notes: row.notes ?? '',
      outstandingPaise: row.outstanding_paise,
      outstandingReminderEnabled: row.outstanding_reminder_enabled === 1,
      outstandingReminderDate: row.outstanding_reminder_date,
      outstandingReminderNote: row.outstanding_reminder_note,
      createdAtUtc: row.created_at_utc,
    };
  }

  listPatients(query: string): Array<{
    id: number;
    fullName: string;
    phone: string;
    ageYears: number | null;
    sex: string | null;
    address: string;
    notes: string;
    outstandingPaise: number;
    outstandingReminderEnabled: boolean;
    outstandingReminderDate: string;
    outstandingReminderNote: string;
    createdAtUtc: string;
  }> {
    const search = `%${query}%`;
    const rows = this.db.prepare(`
      WITH invoice_balances AS (
        SELECT
          si.patient_id,
          MAX(
            si.total_paise
              - COALESCE((SELECT SUM(sr.credit_reduction_paise) FROM sales_returns sr WHERE sr.sales_invoice_id = si.id AND sr.status = 'POSTED'), 0)
              - COALESCE((SELECT SUM(ip.amount_paise) FROM invoice_payments ip WHERE ip.sales_invoice_id = si.id), 0),
            0
          ) AS outstanding_paise
        FROM sales_invoices si
        WHERE si.status = 'POSTED' AND si.patient_id IS NOT NULL
      )
      SELECT
        p.id, p.full_name, p.phone, p.age_years, p.sex, p.address, p.notes,
        p.outstanding_reminder_enabled, p.outstanding_reminder_date,
        p.outstanding_reminder_note, p.created_at_utc,
        COALESCE(SUM(ib.outstanding_paise), 0) AS outstanding_paise
      FROM patients p
      LEFT JOIN invoice_balances ib ON ib.patient_id = p.id
      WHERE p.is_active = 1
        AND (p.full_name LIKE ? COLLATE NOCASE OR COALESCE(p.phone, '') LIKE ?)
      GROUP BY p.id
      ORDER BY p.full_name COLLATE NOCASE
      LIMIT 500
    `).all(search, search) as PatientRow[];

    return rows.map((row) => ({
      id: row.id,
      fullName: row.full_name,
      phone: row.phone ?? '',
      ageYears: row.age_years,
      sex: row.sex,
      address: row.address ?? '',
      notes: row.notes ?? '',
      outstandingPaise: row.outstanding_paise,
      outstandingReminderEnabled: row.outstanding_reminder_enabled === 1,
      outstandingReminderDate: row.outstanding_reminder_date,
      outstandingReminderNote: row.outstanding_reminder_note,
      createdAtUtc: row.created_at_utc,
    }));
  }

  createPatient(input: CreatePatientInput): ReturnType<PatientService['listPatients']>[number] {
    const create = this.db.transaction(() => {
      const result = this.db.prepare(`
        INSERT INTO patients(
          full_name, phone, age_years, sex, address, notes,
          outstanding_reminder_enabled, outstanding_reminder_date, outstanding_reminder_note
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        input.fullName,
        nullable(input.phone),
        input.ageYears,
        input.sex,
        nullable(input.address),
        nullable(input.notes),
        input.outstandingReminderEnabled ? 1 : 0,
        input.outstandingReminderEnabled ? input.outstandingReminderDate ?? '' : '',
        input.outstandingReminderEnabled ? input.outstandingReminderNote ?? '' : '',
      );
      const id = Number(result.lastInsertRowid);
      this.audit.record('PATIENT_CREATED', 'PATIENT', id, {
        fullName: input.fullName,
        hasPhone: input.phone.length > 0,
      });
      return id;
    });

    const id = create();
    return this.getPatientById(id) as ReturnType<PatientService['listPatients']>[number];
  }

  updatePatient(input: UpdatePatientInput): ReturnType<PatientService['listPatients']>[number] {
    const update = this.db.transaction(() => {
      const changed = this.db.prepare(`
        UPDATE patients
        SET full_name = ?, phone = ?, age_years = ?, sex = ?, address = ?, notes = ?,
            outstanding_reminder_enabled = ?, outstanding_reminder_date = ?,
            outstanding_reminder_note = ?,
            updated_at_utc = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE id = ? AND is_active = 1
      `).run(
        input.fullName,
        nullable(input.phone),
        input.ageYears,
        input.sex,
        nullable(input.address),
        nullable(input.notes),
        input.outstandingReminderEnabled ? 1 : 0,
        input.outstandingReminderEnabled ? input.outstandingReminderDate ?? '' : '',
        input.outstandingReminderEnabled ? input.outstandingReminderNote ?? '' : '',
        input.patientId,
      );
      if (changed.changes !== 1) throw new AppError('PATIENT_NOT_FOUND', 'Patient not found or inactive.');
      this.audit.record('PATIENT_UPDATED', 'PATIENT', input.patientId, {
        fullName: input.fullName,
        hasPhone: input.phone.length > 0,
      });
    });
    update();
    const patient = this.getPatientById(input.patientId);
    if (!patient) throw new AppError('PATIENT_NOT_FOUND', 'The updated patient could not be loaded.');
    return patient;
  }

  collectPayment(input: CollectPatientPaymentInput): {
    id: number;
    receiptNumber: string;
    patientId: number;
    amountPaise: number;
    paymentMethod: string;
    note: string;
    createdAtUtc: string;
    remainingOutstandingPaise: number;
  } {
    const existing = this.db.prepare(`
      SELECT id, receipt_number, patient_id, amount_paise, payment_method, note, created_at_utc
      FROM patient_payment_receipts WHERE idempotency_key = ?
    `).get(input.requestId) as {
      id: number; receipt_number: string; patient_id: number; amount_paise: number;
      payment_method: string; note: string; created_at_utc: string;
    } | undefined;
    if (existing) {
      const patient = this.getPatientById(existing.patient_id);
      return {
        id: existing.id,
        receiptNumber: existing.receipt_number,
        patientId: existing.patient_id,
        amountPaise: existing.amount_paise,
        paymentMethod: existing.payment_method,
        note: existing.note,
        createdAtUtc: existing.created_at_utc,
        remainingOutstandingPaise: patient?.outstandingPaise ?? 0,
      };
    }

    const collect = this.db.transaction(() => {
      const patient = this.getPatientById(input.patientId);
      if (!patient) throw new AppError('PATIENT_NOT_FOUND', 'Patient not found or inactive.');
      if (input.amountPaise > patient.outstandingPaise) {
        throw new AppError('PAYMENT_EXCEEDS_OUTSTANDING', 'The received amount cannot exceed the patient outstanding balance.');
      }

      const invoices = this.db.prepare(`
        SELECT si.id, si.total_paise,
          COALESCE((SELECT SUM(sr.total_refund_paise) FROM sales_returns sr
            WHERE sr.sales_invoice_id = si.id AND sr.status = 'POSTED'), 0) AS returned_paise,
          COALESCE((SELECT SUM(sr.credit_reduction_paise) FROM sales_returns sr
            WHERE sr.sales_invoice_id = si.id AND sr.status = 'POSTED'), 0) AS credit_reduction_paise,
          COALESCE((SELECT SUM(ip.amount_paise) FROM invoice_payments ip
            WHERE ip.sales_invoice_id = si.id), 0) AS paid_paise
        FROM sales_invoices si
        WHERE si.patient_id = ? AND si.status = 'POSTED'
        ORDER BY si.created_at_utc, si.id
      `).all(input.patientId) as Array<{
        id: number;
        total_paise: number;
        returned_paise: number;
        credit_reduction_paise: number;
        paid_paise: number;
      }>;

      const inserted = this.db.prepare(`
        INSERT INTO patient_payment_receipts(
          receipt_number, patient_id, amount_paise, payment_method, note, idempotency_key
        ) VALUES (?, ?, ?, ?, ?, ?)
      `).run(`PENDING-${input.requestId}`, input.patientId, input.amountPaise, input.paymentMethod, input.note, input.requestId);
      const receiptId = Number(inserted.lastInsertRowid);
      const receiptNumber = `MM-RCPT-${String(receiptId).padStart(6, '0')}`;
      this.db.prepare('UPDATE patient_payment_receipts SET receipt_number = ? WHERE id = ?').run(receiptNumber, receiptId);

      let remaining = input.amountPaise;
      for (const invoice of invoices) {
        const outstanding = Math.max(
          0,
          invoice.total_paise - invoice.credit_reduction_paise - invoice.paid_paise,
        );
        if (outstanding === 0) continue;
        const allocated = Math.min(outstanding, remaining);
        this.db.prepare(`
          INSERT INTO invoice_payments(
            sales_invoice_id, patient_id, amount_paise, payment_method, note,
            idempotency_key, patient_payment_receipt_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(invoice.id, input.patientId, allocated, input.paymentMethod, input.note, `${input.requestId}:${invoice.id}`, receiptId);
        remaining -= allocated;
        if (remaining === 0) break;
      }
      if (remaining !== 0) throw new AppError('PAYMENT_ALLOCATION_FAILED', 'The payment could not be fully allocated. No amount was saved.');
      this.audit.record('PATIENT_PAYMENT_COLLECTED', 'PATIENT_PAYMENT_RECEIPT', receiptId, {
        patientId: input.patientId,
        receiptNumber,
        amountPaise: input.amountPaise,
        paymentMethod: input.paymentMethod,
      });
      return receiptId;
    });

    const receiptId = collect();
    const receipt = this.db.prepare(`
      SELECT id, receipt_number, patient_id, amount_paise, payment_method, note, created_at_utc
      FROM patient_payment_receipts WHERE id = ?
    `).get(receiptId) as {
      id: number; receipt_number: string; patient_id: number; amount_paise: number;
      payment_method: string; note: string; created_at_utc: string;
    };
    return {
      id: receipt.id,
      receiptNumber: receipt.receipt_number,
      patientId: receipt.patient_id,
      amountPaise: receipt.amount_paise,
      paymentMethod: receipt.payment_method,
      note: receipt.note,
      createdAtUtc: receipt.created_at_utc,
      remainingOutstandingPaise: this.getPatientById(input.patientId)?.outstandingPaise ?? 0,
    };
  }

  getPatientHistory(patientId: number): {
    patient: ReturnType<PatientService['listPatients']>[number];
    summary: {
      invoiceCount: number;
      grossPurchasesPaise: number;
      returnsPaise: number;
      netPurchasesPaise: number;
      amountPaidPaise: number;
      outstandingPaise: number;
      lastPurchaseAtUtc: string;
    };
    invoices: Array<{
      id: number;
      invoiceNumber: string;
      createdAtUtc: string;
      prescriberName: string;
      paymentMethod: string;
      totalPaise: number;
      returnedPaise: number;
      netPaise: number;
      amountPaidPaise: number;
      outstandingPaise: number;
      status: string;
      lines: Array<{
        id: number;
        medicineName: string;
        batchNumber: string;
        expiryDate: string;
        quantityBase: number;
        unitsPerPack: number;
        packLabel: string;
        baseUnit: string;
        lineTotalPaise: number;
        returnedQuantityBase: number;
      }>;
    }>;
    payments: Array<{
      id: number;
      receiptNumber: string;
      amountPaise: number;
      paymentMethod: string;
      note: string;
      createdAtUtc: string;
    }>;
  } {
    const patient = this.getPatientById(patientId);
    if (!patient) throw new AppError('PATIENT_NOT_FOUND', 'Patient not found or inactive.');

    const summary = this.db.prepare(`
      SELECT
        COALESCE(SUM(CASE WHEN si.status = 'POSTED' THEN 1 ELSE 0 END), 0) AS invoice_count,
        COALESCE(SUM(CASE WHEN si.status = 'POSTED' THEN si.total_paise ELSE 0 END), 0)
          AS gross_purchases_paise,
        COALESCE(SUM(CASE WHEN si.status = 'POSTED' THEN
          COALESCE((SELECT SUM(sr.total_refund_paise) FROM sales_returns sr
            WHERE sr.sales_invoice_id = si.id AND sr.status = 'POSTED'), 0)
          ELSE 0 END), 0) AS returns_paise,
        COALESCE(SUM(CASE WHEN si.status = 'POSTED' THEN
          COALESCE((SELECT SUM(ip.amount_paise) FROM invoice_payments ip
            WHERE ip.sales_invoice_id = si.id), 0)
          ELSE 0 END), 0) AS amount_paid_paise,
        COALESCE(SUM(CASE WHEN si.status = 'POSTED' THEN MAX(
          si.total_paise
            - COALESCE((SELECT SUM(sr.credit_reduction_paise) FROM sales_returns sr
                WHERE sr.sales_invoice_id = si.id AND sr.status = 'POSTED'), 0)
            - COALESCE((SELECT SUM(ip.amount_paise) FROM invoice_payments ip
                WHERE ip.sales_invoice_id = si.id), 0),
          0
        ) ELSE 0 END), 0) AS outstanding_paise,
        COALESCE(MAX(CASE WHEN si.status = 'POSTED' THEN si.created_at_utc END), '')
          AS last_purchase_at_utc
      FROM sales_invoices si
      WHERE si.patient_id = ?
    `).get(patientId) as {
      invoice_count: number;
      gross_purchases_paise: number;
      returns_paise: number;
      amount_paid_paise: number;
      outstanding_paise: number;
      last_purchase_at_utc: string;
    };

    const invoiceRows = this.db.prepare(`
      SELECT
        si.id, si.invoice_number, si.created_at_utc, si.prescriber_name_snapshot,
        si.payment_method, si.total_paise, si.status,
        COALESCE((
          SELECT SUM(sr.total_refund_paise)
          FROM sales_returns sr
          WHERE sr.sales_invoice_id = si.id AND sr.status = 'POSTED'
        ), 0) AS returned_paise,
        COALESCE((
          SELECT SUM(sr.credit_reduction_paise)
          FROM sales_returns sr
          WHERE sr.sales_invoice_id = si.id AND sr.status = 'POSTED'
        ), 0) AS credit_reduction_paise,
        COALESCE((
          SELECT SUM(ip.amount_paise)
          FROM invoice_payments ip
          WHERE ip.sales_invoice_id = si.id
        ), 0) AS amount_paid_paise
      FROM sales_invoices si
      WHERE si.patient_id = ?
      ORDER BY si.created_at_utc DESC, si.id DESC
      LIMIT 500
    `).all(patientId) as Array<{
      id: number;
      invoice_number: string;
      created_at_utc: string;
      prescriber_name_snapshot: string | null;
      payment_method: string;
      total_paise: number;
      status: string;
      returned_paise: number;
      credit_reduction_paise: number;
      amount_paid_paise: number;
    }>;

    const lineStatement = this.db.prepare(`
      SELECT
        sil.id, sil.medicine_name_snapshot, sil.batch_number_snapshot,
        sil.expiry_date_snapshot, sil.quantity_base, sil.units_per_pack_snapshot,
        sil.pack_label_snapshot, sil.base_unit_snapshot, sil.line_total_paise,
        COALESCE((
          SELECT SUM(srl.quantity_base)
          FROM sales_return_lines srl
          JOIN sales_returns sr ON sr.id = srl.sales_return_id
          WHERE srl.sales_invoice_line_id = sil.id AND sr.status = 'POSTED'
        ), 0) AS returned_quantity_base
      FROM sales_invoice_lines sil
      WHERE sil.invoice_id = ?
      ORDER BY sil.id
    `);

    const invoices = invoiceRows.map((invoice) => ({
      id: invoice.id,
      invoiceNumber: invoice.invoice_number,
      createdAtUtc: invoice.created_at_utc,
      prescriberName: invoice.prescriber_name_snapshot ?? '',
      paymentMethod: invoice.payment_method,
      totalPaise: invoice.total_paise,
      returnedPaise: invoice.returned_paise,
      netPaise: invoice.total_paise - invoice.returned_paise,
      amountPaidPaise: invoice.amount_paid_paise,
      outstandingPaise: Math.max(
        0,
        invoice.total_paise - invoice.credit_reduction_paise - invoice.amount_paid_paise,
      ),
      status: invoice.status,
      lines: (lineStatement.all(invoice.id) as Array<{
        id: number;
        medicine_name_snapshot: string;
        batch_number_snapshot: string;
        expiry_date_snapshot: string;
        quantity_base: number;
        units_per_pack_snapshot: number;
        pack_label_snapshot: string;
        base_unit_snapshot: string;
        line_total_paise: number;
        returned_quantity_base: number;
      }>).map((line) => ({
        id: line.id,
        medicineName: line.medicine_name_snapshot,
        batchNumber: line.batch_number_snapshot,
        expiryDate: line.expiry_date_snapshot,
        quantityBase: line.quantity_base,
        unitsPerPack: line.units_per_pack_snapshot,
        packLabel: line.pack_label_snapshot,
        baseUnit: line.base_unit_snapshot,
        lineTotalPaise: line.line_total_paise,
        returnedQuantityBase: line.returned_quantity_base,
      })),
    }));
    const payments = (this.db.prepare(`
      SELECT id, receipt_number, amount_paise, payment_method, note, created_at_utc
      FROM patient_payment_receipts
      WHERE patient_id = ?
      ORDER BY created_at_utc DESC, id DESC
      LIMIT 500
    `).all(patientId) as Array<{
      id: number; receipt_number: string; amount_paise: number; payment_method: string; note: string; created_at_utc: string;
    }>).map((payment) => ({
      id: payment.id,
      receiptNumber: payment.receipt_number,
      amountPaise: payment.amount_paise,
      paymentMethod: payment.payment_method,
      note: payment.note,
      createdAtUtc: payment.created_at_utc,
    }));

    return {
      patient,
      summary: {
        invoiceCount: summary.invoice_count,
        grossPurchasesPaise: summary.gross_purchases_paise,
        returnsPaise: summary.returns_paise,
        netPurchasesPaise: summary.gross_purchases_paise - summary.returns_paise,
        amountPaidPaise: summary.amount_paid_paise,
        outstandingPaise: summary.outstanding_paise,
        lastPurchaseAtUtc: summary.last_purchase_at_utc,
      },
      invoices,
      payments,
    };
  }
}
