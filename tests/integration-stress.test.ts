import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../electron/core/database';
import { createServices } from '../electron/services';

function localIsoDate(): string {
  const now = new Date();
  const offset = now.getTimezoneOffset() * 60_000;
  return new Date(now.getTime() - offset).toISOString().slice(0, 10);
}

describe('desktop integration stress', () => {
  it('keeps purchases, sales, returns, reports and patient balances consistent after reopen', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'madina-stress-'));
    const databasePath = path.join(directory, 'stress.sqlite3');
    let db = openDatabase(databasePath);

    try {
      let services = createServices(db, directory);
      const medicine = services.catalog.createMedicine({
        name: 'Stress Test Medicine', genericName: 'Test Generic', manufacturer: 'Test Labs',
        strength: '10 mg', dosageForm: 'Tablet', scheduleCategory: 'GENERAL',
        baseUnit: 'Tablet', packLabel: 'Strip', unitsPerPack: 10, barcode: '', hsnCode: '',
        reorderLevelBase: 100, rackLocation: 'QA-01',
      });
      const supplier = services.suppliers.createSupplier({
        name: 'Stress Test Supplier', drugLicenceNumber: '', gstin: '', phone: '', email: '', address: '',
      });

      const batchIds: number[] = [];
      for (let index = 1; index <= 60; index += 1) {
        const purchase = services.purchases.postPurchase({
          requestId: randomUUID(), supplierId: supplier.id,
          supplierInvoiceNumber: `LOAD-${String(index).padStart(4, '0')}`,
          invoiceDate: localIsoDate(), notes: 'Automated integration load',
          lines: [{
            medicineId: medicine.id, batchNumber: `LOAD-BATCH-${String(index).padStart(4, '0')}`,
            expiryDate: '2035-12-31', expiryPrecision: 'DAY', manufacturingDate: '',
            purchasedPacks: 20, purchasedLooseUnits: 0, freePacks: 0, freeLooseUnits: 0,
            purchasePricePaisePerPack: 8000, sellingPricePaisePerPack: 9500,
            mrpPaisePerPack: 10000, discountPaise: 0, gstBps: 0, cessBps: 0, rackLocation: 'QA-01',
          }],
        });
        batchIds.push(purchase.lines[0].batchId);
      }

      let lastPatientId = 0;
      for (let index = 1; index <= 550; index += 1) {
        const patient = services.patients.createPatient({
          fullName: `Load Patient ${String(index).padStart(4, '0')}`,
          phone: `8${String(index).padStart(9, '0')}`,
          ageYears: 30, sex: 'NOT_STATED', address: '', notes: '',
          outstandingReminderEnabled: index === 550,
          outstandingReminderDate: index === 550 ? localIsoDate() : '',
          outstandingReminderNote: index === 550 ? 'Review the account balance' : '',
        });
        lastPatientId = patient.id;
      }

      const invoices: Array<{ id: number; lineId: number; hasOutstanding: boolean }> = [];
      for (let index = 0; index < 500; index += 1) {
        const partial = index % 10 === 0;
        const invoice = services.sales.postSale({
          requestId: randomUUID(), patientId: lastPatientId,
          prescriberName: '', prescriberAddress: '', paymentMethod: partial ? 'CREDIT' : 'CASH',
          amountPaidPaise: partial ? 500 : null, discountPaise: 0, notes: '',
          lines: [{ medicineId: medicine.id, batchId: batchIds[index % batchIds.length], quantityBase: 2 }],
        });
        invoices.push({ id: invoice.id, lineId: invoice.lines[0].id, hasOutstanding: partial });
      }

      for (let index = 0; index < invoices.length; index += 25) {
        services.returns.postReturn({
          requestId: randomUUID(), invoiceId: invoices[index].id,
          refundMethod: invoices[index].hasOutstanding ? 'CREDIT' : 'CASH',
          reason: 'Automated sealed-unit return',
          lines: [{
            salesInvoiceLineId: invoices[index].lineId,
            quantityBase: 1, disposition: 'SALEABLE', reason: '',
          }],
        });
      }

      expect(services.purchases.listPurchases('', 100)).toHaveLength(60);
      expect(services.sales.listSales('', 500)).toHaveLength(500);
      expect(services.returns.listReturns('', 100)).toHaveLength(20);
      const patientBeforeRestart = services.patients.listPatients('Load Patient 0550')[0];
      expect(patientBeforeRestart).toMatchObject({
        id: lastPatientId,
        outstandingReminderEnabled: true,
        outstandingReminderNote: 'Review the account balance',
      });
      expect(patientBeforeRestart.outstandingPaise).toBeGreaterThan(0);

      const paymentRequestId = randomUUID();
      const receipt = services.patients.collectPayment({
        requestId: paymentRequestId,
        patientId: lastPatientId,
        amountPaise: 1000,
        paymentMethod: 'UPI',
        note: 'Stress-test due collection',
      });
      expect(services.patients.collectPayment({
        requestId: paymentRequestId,
        patientId: lastPatientId,
        amountPaise: 1000,
        paymentMethod: 'UPI',
        note: 'Stress-test due collection',
      }).id).toBe(receipt.id);
      const outstandingAfterPayment = patientBeforeRestart.outstandingPaise - 1000;

      const report = services.reports.getOperationalReport(localIsoDate(), localIsoDate());
      expect(report.summary).toMatchObject({
        purchaseCount: 60,
        billCount: 500,
        returnCount: 20,
      });
      expect(db.pragma('quick_check', { simple: true })).toBe('ok');

      db.close();
      db = openDatabase(databasePath);
      services = createServices(db, directory);
      const patientAfterRestart = services.patients.listPatients('Load Patient 0550')[0];
      expect(patientAfterRestart).toMatchObject({
        id: lastPatientId,
        outstandingPaise: outstandingAfterPayment,
        outstandingReminderEnabled: true,
      });
      expect(services.patients.getPatientHistory(lastPatientId).payments[0]).toMatchObject({
        id: receipt.id,
        amountPaise: 1000,
        paymentMethod: 'UPI',
      });
      expect(services.sales.listSales('', 500)).toHaveLength(500);
      expect(db.pragma('quick_check', { simple: true })).toBe('ok');
    } finally {
      if (db.open) db.close();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }, 60_000);
});
