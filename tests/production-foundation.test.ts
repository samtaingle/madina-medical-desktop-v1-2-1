import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openDatabase } from '../electron/core/database';
import { createDpapiKeyProvider } from '../electron/core/backup-crypto';
import { AppError } from '../electron/core/errors';
import { migrations } from '../electron/core/migrations';
import { fileSha256, getRestorePaths, openDatabaseWithPendingRestore, validateRestoreCandidate } from '../electron/core/restore';
import { BackupService } from '../electron/services/backup-service';
import { AuthService } from '../electron/services/auth-service';
import { CatalogService } from '../electron/services/catalog-service';
import { DashboardService } from '../electron/services/dashboard-service';
import { PatientService } from '../electron/services/patient-service';
import { PurchaseService } from '../electron/services/purchase-service';
import { PurchaseReturnService } from '../electron/services/purchase-return-service';
import { ReportService } from '../electron/services/report-service';
import { ReturnService } from '../electron/services/return-service';
import { SettingsService } from '../electron/services/settings-service';
import { SalesService } from '../electron/services/sales-service';
import { StockAdjustmentService } from '../electron/services/stock-adjustment-service';
import { SupplierService } from '../electron/services/supplier-service';
import { renderInvoiceHtml, renderPrinterTestHtml } from '../electron/services/invoice-printing';

const temporaryDirectories: string[] = [];
const databases: Database.Database[] = [];

function testContext() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'madina-medical-test-'));
  temporaryDirectories.push(directory);
  const db = openDatabase(path.join(directory, 'test.sqlite3'));
  databases.push(db);
  return {
    directory,
    db,
    auth: new AuthService(db),
    catalog: new CatalogService(db),
    patients: new PatientService(db),
    purchases: new PurchaseService(db),
    purchaseReturns: new PurchaseReturnService(db),
    reports: new ReportService(db),
    returns: new ReturnService(db),
    settings: new SettingsService(db),
    dashboard: new DashboardService(db),
    sales: new SalesService(db),
    stockAdjustments: new StockAdjustmentService(db),
    suppliers: new SupplierService(db),
  };
}

function addMedicine(catalog: CatalogService) {
  return catalog.createMedicine({
    name: 'Paracetamol',
    genericName: 'Paracetamol',
    manufacturer: 'Quality Labs',
    strength: '500 mg',
    dosageForm: 'Tablet',
    scheduleCategory: 'GENERAL',
    baseUnit: 'Tablet',
    packLabel: 'Strip',
    unitsPerPack: 10,
    barcode: '',
    hsnCode: '',
    reorderLevelBase: 20,
    rackLocation: 'A-01',
  });
}

function localIsoDate(date = new Date()) {
  const offset = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 10);
}

function localIsoDaysFromNow(days: number) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return localIsoDate(date);
}

function applyMigrationsThrough(db: Database.Database, maximumVersion: number) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      applied_at_utc TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
  `);
  const apply = db.transaction((version: number) => {
    const migration = migrations.find((candidate) => candidate.version === version);
    if (!migration) throw new Error(`Migration ${version} is missing.`);
    db.exec(migration.sql);
    migration.run?.(db);
    db.prepare('INSERT INTO schema_migrations(version, name) VALUES (?, ?)')
      .run(migration.version, migration.name);
  });
  const applied = new Set(db.prepare('SELECT version FROM schema_migrations').pluck().all() as number[]);
  migrations
    .filter((migration) => migration.version <= maximumVersion && !applied.has(migration.version))
    .forEach((migration) => apply(migration.version));
}

afterEach(() => {
  while (databases.length) {
    const db = databases.pop();
    if (db?.open) db.close();
  }
  while (temporaryDirectories.length) {
    const directory = temporaryDirectories.pop();
    if (directory && fs.existsSync(directory)) fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe('production database foundation', () => {
  it('applies versioned migrations and keeps GST disabled by default', () => {
    const { db, settings } = testContext();
    const versions = db.prepare('SELECT version FROM schema_migrations ORDER BY version').pluck().all();
    expect(versions).toEqual(migrations.map((migration) => migration.version));
    expect(db.prepare("SELECT COUNT(*) FROM medicines WHERE catalog_source = 'Medicine_Stock.xlsx'").pluck().get()).toBe(191);
    expect(db.prepare("SELECT COUNT(*) FROM medicines WHERE completion_status = 'INCOMPLETE'").pluck().get()).toBe(191);
    expect(db.prepare('SELECT COUNT(*) FROM medicine_batches').pluck().get()).toBe(0);
    expect(db.pragma('synchronous', { simple: true })).toBe(2);
    expect(settings.getSettings()).toMatchObject({
      storeName: 'Madina Medical',
      storeAddress: 'ZP Urdu School, Nagar Panchayat Road, Barshitakli, Dist. Akola, Maharashtra - 444401',
      drugLicenceNumber: '20/596857, 21/596858',
      gstEnabled: false,
      gstin: '',
    });
  });

  it('seeds approved store identity only into empty settings', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'madina-identity-migration-test-'));
    temporaryDirectories.push(directory);
    const db = new Database(path.join(directory, 'migration.sqlite3'));
    databases.push(db);
    db.pragma('foreign_keys = ON');
    applyMigrationsThrough(db, 23);
    db.prepare("UPDATE app_settings SET value = 'Manager custom address' WHERE key = 'store_address'").run();
    applyMigrationsThrough(db, 24);

    expect(new SettingsService(db).getSettings()).toMatchObject({
      storeAddress: 'Manager custom address',
      drugLicenceNumber: '20/596857, 21/596858',
      gstEnabled: false,
      gstin: '',
    });
  });

  it('preserves imported catalogue rows with empty operational data and blocks stock until completion', () => {
    const { db, catalog } = testContext();
    const imported = catalog.listMedicines({ query: 'Milixim-O', filter: 'INCOMPLETE' });
    expect(imported).toHaveLength(1);
    expect(imported[0]).toMatchObject({
      sourceCategory: 'General Medicines',
      sourceItemName: 'Milixim-O',
      sourceVariant: '',
      completionStatus: 'INCOMPLETE',
      unitsPerPack: null,
      nextExpiryDate: null,
      totalQuantityBase: 0,
    });
    expect(db.prepare('SELECT generic_name FROM medicines WHERE id = ?').pluck().get(imported[0].id)).toBeNull();
    expect(() => catalog.receiveStock({
      requestId: randomUUID(), medicineId: imported[0].id, batchNumber: 'BLOCKED-1',
      expiryDate: '2030-12-31', packs: 1, looseUnits: 0,
      purchasePricePaisePerPack: 100, sellingPricePaisePerPack: 100,
      mrpPaisePerPack: 100, reason: '',
    })).toThrow('Complete the medicine');
    expect(db.prepare('SELECT COUNT(*) FROM medicine_batches').pluck().get()).toBe(0);
  });

  it('lets the manager complete an imported medicine before receiving stock', () => {
    const { catalog } = testContext();
    const imported = catalog.listMedicines({ query: 'Milixim-O', filter: 'INCOMPLETE' })[0];
    const completed = catalog.updateMedicine({
      medicineId: imported.id,
      name: imported.name,
      genericName: '',
      manufacturer: '',
      strength: '',
      dosageForm: 'Tablet',
      scheduleCategory: 'GENERAL',
      baseUnit: 'Tablet',
      packLabel: 'Strip',
      unitsPerPack: 10,
      barcode: '',
      hsnCode: '',
      defaultGstBps: 0,
      reorderLevelBase: 0,
      rackLocation: '',
    });
    expect(completed).toMatchObject({ completionStatus: 'COMPLETE', unitsPerPack: 10 });
    const received = catalog.receiveStock({
      requestId: randomUUID(), medicineId: completed.id, batchNumber: 'READY-1',
      expiryDate: '2030-12-31', packs: 1, looseUnits: 0,
      purchasePricePaisePerPack: 8000, sellingPricePaisePerPack: 9500,
      mrpPaisePerPack: 10000, reason: 'Opening stock',
    });
    expect(received.quantityAddedBase).toBe(10);
  });

  it('creates a medicine and records received stock exactly once', () => {
    const { db, catalog, dashboard } = testContext();
    const medicine = addMedicine(catalog);
    const requestId = randomUUID();
    const input = {
      requestId,
      medicineId: medicine.id,
      batchNumber: 'B-100',
      expiryDate: '2030-12-31',
      packs: 5,
      looseUnits: 3,
      purchasePricePaisePerPack: 8000,
      sellingPricePaisePerPack: 9500,
      mrpPaisePerPack: 10000,
      reason: 'Opening stock',
    };

    expect(catalog.receiveStock(input)).toMatchObject({ quantityAddedBase: 53, balanceBase: 53 });
    expect(catalog.receiveStock(input)).toMatchObject({ quantityAddedBase: 53, balanceBase: 53 });

    const batch = db.prepare('SELECT quantity_on_hand_base FROM medicine_batches').get() as { quantity_on_hand_base: number };
    const movementCount = db.prepare('SELECT COUNT(*) FROM stock_movements').pluck().get();
    expect(batch.quantity_on_hand_base).toBe(53);
    expect(movementCount).toBe(1);
    expect(dashboard.getSummary()).toMatchObject({ medicineCount: 192, incompleteMedicineCount: 191, batchCount: 1 });
  });

  it('locks every stock unit field after batch history exists', () => {
    const { catalog } = testContext();
    const medicine = addMedicine(catalog);
    catalog.receiveStock({
      requestId: randomUUID(), medicineId: medicine.id, batchNumber: 'PACK-LOCK-1',
      expiryDate: '2035-12-31', packs: 1, looseUnits: 0,
      purchasePricePaisePerPack: 8000, sellingPricePaisePerPack: 9500,
      mrpPaisePerPack: 10000, reason: '',
    });
    const update = {
      medicineId: medicine.id, name: medicine.name, genericName: medicine.genericName,
      manufacturer: medicine.manufacturer, strength: medicine.strength,
      dosageForm: medicine.dosageForm, scheduleCategory: 'GENERAL' as const,
      baseUnit: 'Tablet', packLabel: 'Strip', unitsPerPack: 10,
      barcode: medicine.barcode, hsnCode: medicine.hsnCode, defaultGstBps: 0,
      gstTaxCategory: 'UNSET' as const, gstCessBps: 0, gstTaxProfileId: null,
      reorderLevelBase: 20, rackLocation: medicine.rackLocation,
    };
    expect(() => catalog.updateMedicine({ ...update, baseUnit: 'Capsule' }))
      .toThrow('Base unit, pack label and pack size cannot be changed');
    expect(() => catalog.updateMedicine({ ...update, packLabel: 'Bottle' }))
      .toThrow('Base unit, pack label and pack size cannot be changed');
    expect(() => catalog.updateMedicine({ ...update, unitsPerPack: 20 }))
      .toThrow('Base unit, pack label and pack size cannot be changed');
    expect(catalog.updateMedicine({ ...update, name: 'Paracetamol Updated' }).name)
      .toBe('Paracetamol Updated');
  });

  it('uses the configured expiry warning window in the catalogue filter', () => {
    const { db, catalog } = testContext();
    const medicine = addMedicine(catalog);
    catalog.receiveStock({
      requestId: randomUUID(), medicineId: medicine.id, batchNumber: 'WARNING-WINDOW-1',
      expiryDate: localIsoDaysFromNow(60), packs: 1, looseUnits: 0,
      purchasePricePaisePerPack: 8000, sellingPricePaisePerPack: 9500,
      mrpPaisePerPack: 10000, reason: '',
    });
    db.prepare("UPDATE app_settings SET value = '30' WHERE key = 'inventory_expiry_warning_days'").run();
    expect(catalog.listMedicines({ query: medicine.medicineCode, filter: 'EXPIRING' })).toHaveLength(0);
    expect(catalog.listMedicines({ query: medicine.medicineCode, filter: 'ALL' })[0].isExpiringSoon).toBe(false);
    db.prepare("UPDATE app_settings SET value = '180' WHERE key = 'inventory_expiry_warning_days'").run();
    expect(catalog.listMedicines({ query: medicine.medicineCode, filter: 'EXPIRING' })).toHaveLength(1);
  });

  it('applies catalogue stock filters before the 500-row display limit', () => {
    const { db, catalog } = testContext();
    const insertMedicine = db.prepare(`
      INSERT INTO medicines(
        medicine_code, name, dosage_form, schedule_category, base_unit,
        pack_label, units_per_pack, reorder_level_base, completion_status
      ) VALUES (?, ?, 'Tablet', 'GENERAL', 'Tablet', 'Strip', 10, 0, 'COMPLETE')
    `);
    const insertBatch = db.prepare(`
      INSERT INTO medicine_batches(
        medicine_id, batch_number, expiry_date, purchase_price_paise_per_pack,
        cost_basis_paise_per_pack, selling_price_paise_per_pack,
        mrp_paise_per_pack, quantity_on_hand_base
      ) VALUES (?, ?, '2035-12-31', 100, 100, 100, 100, 10)
    `);
    db.transaction(() => {
      for (let index = 0; index < 510; index += 1) {
        const inserted = insertMedicine.run(
          `FILTER-FILLER-${String(index).padStart(3, '0')}`,
          `AAA Filter Filler ${String(index).padStart(3, '0')}`,
        );
        insertBatch.run(Number(inserted.lastInsertRowid), `FILTER-${String(index).padStart(3, '0')}`);
      }
      insertMedicine.run('FILTER-TARGET', 'ZZZ Filter Target');
    })();

    const outOfStock = catalog.listMedicines({ query: '', filter: 'OUT' });
    expect(outOfStock).toHaveLength(1);
    expect(outOfStock[0]).toMatchObject({ medicineCode: 'FILTER-TARGET', stockStatus: 'OUT' });
  });

  it('stores month-precision expiry only as month-end and prevents precision changes', () => {
    const { db, catalog, purchases, suppliers } = testContext();
    const medicine = addMedicine(catalog);
    const manual = {
      requestId: randomUUID(), medicineId: medicine.id, batchNumber: 'MONTH-MANUAL-1',
      expiryDate: '2035-02-27', expiryPrecision: 'MONTH' as const,
      packs: 1, looseUnits: 0, purchasePricePaisePerPack: 8000,
      sellingPricePaisePerPack: 9500, mrpPaisePerPack: 10000, reason: '',
    };
    expect(() => catalog.receiveStock(manual)).toThrow('final calendar day');
    const received = catalog.receiveStock({
      ...manual, requestId: randomUUID(), expiryDate: '2035-02-28',
    });
    expect(db.prepare('SELECT expiry_date, expiry_precision FROM medicine_batches WHERE id = ?')
      .get(received.batchId)).toMatchObject({ expiry_date: '2035-02-28', expiry_precision: 'MONTH' });
    expect(() => catalog.receiveStock({
      ...manual, requestId: randomUUID(), expiryDate: '2035-02-28', expiryPrecision: 'DAY',
    })).toThrow('different expiry precision');

    const supplier = suppliers.createSupplier({
      name: 'Month Precision Supplier', drugLicenceNumber: '', gstin: '',
      phone: '', email: '', address: '',
    });
    const purchaseLine = {
      medicineId: medicine.id, batchNumber: 'MONTH-PURCHASE-1', expiryDate: '2035-04-29',
      expiryPrecision: 'MONTH' as const, manufacturingDate: '', purchasedPacks: 1,
      purchasedLooseUnits: 0, freePacks: 0, freeLooseUnits: 0,
      purchasePricePaisePerPack: 8000, sellingPricePaisePerPack: 9500,
      mrpPaisePerPack: 10000, discountPaise: 0, gstBps: 0, cessBps: 0,
      rackLocation: '',
    };
    expect(() => purchases.postPurchase({
      requestId: randomUUID(), supplierId: supplier.id, supplierInvoiceNumber: 'MONTH-BAD',
      invoiceDate: localIsoDate(), notes: '', lines: [purchaseLine],
    })).toThrow('final calendar day');
    const purchase = purchases.postPurchase({
      requestId: randomUUID(), supplierId: supplier.id, supplierInvoiceNumber: 'MONTH-GOOD',
      invoiceDate: localIsoDate(), notes: '',
      lines: [{ ...purchaseLine, expiryDate: '2035-04-30' }],
    });
    expect(db.prepare('SELECT expiry_date, expiry_precision FROM medicine_batches WHERE id = ?')
      .get(purchase.lines[0].batchId)).toMatchObject({ expiry_date: '2035-04-30', expiry_precision: 'MONTH' });
    expect(() => purchases.postPurchase({
      requestId: randomUUID(), supplierId: supplier.id, supplierInvoiceNumber: 'MONTH-CONFLICT',
      invoiceDate: localIsoDate(), notes: '',
      lines: [{ ...purchaseLine, expiryDate: '2035-04-30', expiryPrecision: 'DAY' }],
    })).toThrow('different expiry precision');
  });

  it('uses one canonical batch identity across manual and purchase receipts', () => {
    const { db, catalog, purchases, sales, suppliers } = testContext();
    const medicine = addMedicine(catalog);
    const manual = catalog.receiveStock({
      requestId: randomUUID(), medicineId: medicine.id, batchNumber: ' abc-123 ',
      expiryDate: '2035-12-31', packs: 1, looseUnits: 0,
      purchasePricePaisePerPack: 8000, sellingPricePaisePerPack: 9500,
      mrpPaisePerPack: 10000, reason: '',
    });
    const supplier = suppliers.createSupplier({
      name: 'Canonical Batch Supplier', drugLicenceNumber: '', gstin: '',
      phone: '', email: '', address: '',
    });
    const purchase = purchases.postPurchase({
      requestId: randomUUID(), supplierId: supplier.id, supplierInvoiceNumber: 'CANON-BATCH-1',
      invoiceDate: localIsoDate(), notes: '',
      lines: [{
        medicineId: medicine.id, batchNumber: 'AbC-123', expiryDate: '2035-12-31',
        expiryPrecision: 'DAY', manufacturingDate: '', purchasedPacks: 1,
        purchasedLooseUnits: 0, freePacks: 0, freeLooseUnits: 0,
        purchasePricePaisePerPack: 9000, sellingPricePaisePerPack: 9500,
        mrpPaisePerPack: 10000, discountPaise: 0, gstBps: 0, cessBps: 0,
        rackLocation: '',
      }],
    });

    expect(purchase.lines[0].batchId).toBe(manual.batchId);
    expect(db.prepare(`
      SELECT batch_number, quantity_on_hand_base FROM medicine_batches WHERE id = ?
    `).get(manual.batchId)).toMatchObject({ batch_number: 'ABC-123', quantity_on_hand_base: 20 });
    expect(db.prepare('SELECT COUNT(*) FROM medicine_batches WHERE medicine_id = ?')
      .pluck().get(medicine.id)).toBe(1);
    expect(sales.searchSaleableBatches('ABC-123')[0]).toMatchObject({
      batchId: manual.batchId,
      batchNumber: 'ABC-123',
    });
    expect(sales.getSaleableBatchesByIds([manual.batchId, 999_999])).toEqual([
      expect.objectContaining({ batchId: manual.batchId, batchNumber: 'ABC-123' }),
    ]);
  });

  it('rejects expired batches and selling prices above MRP without changing stock', () => {
    const { db, catalog } = testContext();
    const medicine = addMedicine(catalog);
    const common = {
      medicineId: medicine.id,
      batchNumber: 'BAD-1',
      expiryDate: '2020-01-01',
      packs: 1,
      looseUnits: 0,
      purchasePricePaisePerPack: 8000,
      sellingPricePaisePerPack: 9500,
      mrpPaisePerPack: 10000,
      reason: '',
    };

    expect(() => catalog.receiveStock({ ...common, requestId: randomUUID() })).toThrowError(AppError);
    expect(() => catalog.receiveStock({
      ...common,
      requestId: randomUUID(),
      expiryDate: '2030-01-01',
      sellingPricePaisePerPack: 11000,
    })).toThrow('Selling price cannot be greater than MRP');
    expect(db.prepare('SELECT COUNT(*) FROM medicine_batches').pluck().get()).toBe(0);
    expect(db.prepare('SELECT COUNT(*) FROM stock_movements').pluck().get()).toBe(0);
  });

  it('stores searchable patient records', () => {
    const { patients } = testContext();
    const patient = patients.createPatient({
      fullName: 'Amina Khan',
      phone: '9876543210',
      ageYears: 42,
      sex: 'FEMALE',
      address: 'Main Road',
      notes: 'Prefers printed medicine instructions',
    });
    expect(patient.fullName).toBe('Amina Khan');
    expect(patients.listPatients('9876')).toHaveLength(1);
    expect(patients.listPatients('not present')).toHaveLength(0);
  });

  it('keeps patient-history totals complete when detail rows are capped at 500', () => {
    const { db, patients } = testContext();
    const patient = patients.createPatient({
      fullName: 'Long History Patient', phone: '', ageYears: 55,
      sex: 'NOT_STATED', address: '', notes: '',
    });
    const insert = db.prepare(`
      INSERT INTO sales_invoices(
        invoice_number, patient_id, patient_name_snapshot, subtotal_paise,
        discount_paise, tax_paise, total_paise, payment_method, idempotency_key
      ) VALUES (?, ?, ?, 100, 0, 0, 100, 'CREDIT', ?)
    `);
    db.transaction(() => {
      for (let index = 1; index <= 501; index += 1) {
        insert.run(`HISTORY-${String(index).padStart(4, '0')}`, patient.id, patient.fullName, randomUUID());
      }
    })();

    const history = patients.getPatientHistory(patient.id);
    expect(history.invoices).toHaveLength(500);
    expect(history.summary).toMatchObject({
      invoiceCount: 501,
      grossPurchasesPaise: 50_100,
      returnsPaise: 0,
      netPurchasesPaise: 50_100,
      outstandingPaise: 50_100,
    });
  });

  it('updates patient profiles and derives purchase and return history', () => {
    const { catalog, patients, returns, sales } = testContext();
    const patient = patients.createPatient({
      fullName: 'Amina Khan', phone: '9000000000', ageYears: 42,
      sex: 'FEMALE', address: 'Old Road', notes: '',
    });
    const updated = patients.updatePatient({
      patientId: patient.id, fullName: 'Amina Begum', phone: '9111111111', ageYears: 43,
      sex: 'FEMALE', address: 'New Road', notes: 'Regular customer',
    });
    expect(updated).toMatchObject({
      fullName: 'Amina Begum', phone: '9111111111', ageYears: 43,
      address: 'New Road', notes: 'Regular customer',
    });

    const medicine = addMedicine(catalog);
    const stock = catalog.receiveStock({
      requestId: randomUUID(), medicineId: medicine.id, batchNumber: 'PAT-1', expiryDate: '2030-12-31',
      packs: 2, looseUnits: 0, purchasePricePaisePerPack: 8000,
      sellingPricePaisePerPack: 9500, mrpPaisePerPack: 10000, reason: '',
    });
    const invoice = sales.postSale({
      requestId: randomUUID(), patientId: patient.id, prescriberName: 'Dr Ahmed', prescriberAddress: 'Clinic Road',
      paymentMethod: 'UPI', discountPaise: 0, notes: '',
      lines: [{ medicineId: medicine.id, batchId: stock.batchId, quantityBase: 10 }],
    });
    returns.postReturn({
      requestId: randomUUID(), invoiceId: invoice.id, refundMethod: 'UPI',
      reason: 'Sealed medicine returned',
      lines: [{
        salesInvoiceLineId: invoice.lines[0].id,
        quantityBase: 2,
        disposition: 'SALEABLE',
        reason: '',
      }],
    });

    const history = patients.getPatientHistory(patient.id);
    expect(history.patient.fullName).toBe('Amina Begum');
    expect(history.summary).toMatchObject({
      invoiceCount: 1,
      grossPurchasesPaise: 9500,
      returnsPaise: 1900,
      netPurchasesPaise: 7600,
    });
    expect(history.invoices[0]).toMatchObject({
      id: invoice.id,
      prescriberName: 'Dr Ahmed',
      paymentMethod: 'UPI',
      returnedPaise: 1900,
      netPaise: 7600,
    });
    expect(history.invoices[0].lines[0]).toMatchObject({
      medicineName: 'Paracetamol 500 mg',
      batchNumber: 'PAT-1',
      returnedQuantityBase: 2,
    });
  });

  it('requires a valid GSTIN before GST can be enabled', () => {
    const { settings } = testContext();
    expect(() => settings.saveSettings({
      storeName: 'Madina Medical',
      storeSubtitle: 'Pharmacy',
      storeAddress: '',
      storePhone: '',
      drugLicenceNumber: '',
      invoicePrefix: 'MM',
      gstEnabled: true,
      gstin: 'INVALID',
    })).toThrow('valid 15-character GSTIN');
    expect(settings.getSettings().gstEnabled).toBe(false);
  });

  it('hashes the owner PIN, locks the session, throttles failures, and supports PIN changes', () => {
    const { auth, db } = testContext();
    expect(auth.getStatus()).toMatchObject({ setupRequired: true, unlocked: false });
    expect(auth.setup({ ownerName: 'Store Owner', pin: '246810' })).toMatchObject({
      setupRequired: false,
      unlocked: true,
      ownerName: 'Store Owner',
    });
    const stored = db.prepare('SELECT pin_salt_hex, pin_hash_hex FROM owner_credentials WHERE id = 1')
      .get() as { pin_salt_hex: string; pin_hash_hex: string };
    expect(stored.pin_salt_hex).not.toContain('246810');
    expect(stored.pin_hash_hex).not.toContain('246810');
    expect(stored.pin_hash_hex).toHaveLength(128);

    expect(auth.lock().unlocked).toBe(false);
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      expect(() => auth.unlock({ pin: '111111' })).toThrow('Incorrect PIN');
    }
    expect(() => auth.unlock({ pin: '111111' })).toThrow('locked for 30 seconds');
    expect(() => auth.unlock({ pin: '246810' })).toThrow('Too many incorrect attempts');
    db.prepare("UPDATE owner_credentials SET locked_until_utc = '2000-01-01T00:00:00.000Z'").run();
    expect(auth.unlock({ pin: '246810' }).unlocked).toBe(true);
    auth.changePin({ currentPin: '246810', newPin: '135790' });
    auth.lock();
    expect(() => auth.unlock({ pin: '246810' })).toThrow('Incorrect PIN');
    expect(auth.unlock({ pin: '135790' }).unlocked).toBe(true);
    const restartedSession = new AuthService(db);
    expect(restartedSession.getStatus().unlocked).toBe(false);
    expect(restartedSession.unlock({ pin: '135790' }).unlocked).toBe(true);
  });

  it('creates a verified SQLite backup that can be opened', async () => {
    const { db, directory, catalog } = testContext();
    addMedicine(catalog);
    const backup = new BackupService(db, path.join(directory, 'backups'), 2);
    const created = await backup.createBackup('MANUAL');
    expect(fs.existsSync(created.filePath)).toBe(true);
    expect(created.sizeBytes).toBeGreaterThan(0);
    expect(backup.listBackups()).toHaveLength(1);
  });

  it('hashes backup files correctly across fixed-size read chunks', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'madina-hash-test-'));
    temporaryDirectories.push(directory);
    const filePath = path.join(directory, 'large-backup.sqlite3');
    const contents = Buffer.alloc((2 * 1024 * 1024) + 37, 0xab);
    fs.writeFileSync(filePath, contents);
    expect(fileSha256(filePath)).toBe(createHash('sha256').update(contents).digest('hex'));
  });

  it('does not let an unverified lookalike file suppress the daily backup', async () => {
    const { db, directory } = testContext();
    const backupDirectory = path.join(directory, 'local-day-backups');
    fs.mkdirSync(backupDirectory, { recursive: true });
    const existingPath = path.join(backupDirectory, 'madina-medical-existing.sqlite3');
    fs.writeFileSync(existingPath, 'existing local-day marker');
    const now = new Date();
    const startOfLocalDay = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 1, 0);
    fs.utimesSync(existingPath, startOfLocalDay, startOfLocalDay);
    const backup = new BackupService(db, backupDirectory, 5);
    const created = await backup.ensureDailyBackup();
    expect(created).not.toBeNull();
    expect(created?.filePath).not.toBe(existingPath);
    expect(backup.listBackups()).toEqual([expect.objectContaining({ filePath: created?.filePath })]);
  });

  it('rejects backups with broken schema, migration history or foreign keys', async () => {
    const { db, directory, catalog } = testContext();
    addMedicine(catalog);
    const backup = new BackupService(db, path.join(directory, 'validation-backups'), 10);

    const missingTable = await backup.createBackup('MANUAL');
    const missingTableDb = new Database(missingTable.filePath);
    missingTableDb.exec('DROP TABLE patient_payment_receipts');
    missingTableDb.close();
    expect(() => validateRestoreCandidate(missingTable.filePath)).toThrow('patient_payment_receipts');

    const brokenLedger = await backup.createBackup('MANUAL');
    const brokenLedgerDb = new Database(brokenLedger.filePath);
    brokenLedgerDb.prepare('DELETE FROM schema_migrations WHERE version = 3').run();
    brokenLedgerDb.close();
    expect(() => validateRestoreCandidate(brokenLedger.filePath)).toThrow('migration history');

    const orphaned = await backup.createBackup('MANUAL');
    const orphanedDb = new Database(orphaned.filePath);
    orphanedDb.pragma('foreign_keys = OFF');
    orphanedDb.prepare(`
      INSERT INTO medicine_batches(
        medicine_id, batch_number, expiry_date, purchase_price_paise_per_pack,
        selling_price_paise_per_pack, mrp_paise_per_pack, quantity_on_hand_base
      ) VALUES (999999, 'ORPHAN-BATCH', '2035-12-31', 0, 0, 0, 1)
    `).run();
    orphanedDb.close();
    expect(() => validateRestoreCandidate(orphaned.filePath)).toThrow('foreign-key');
  });

  it('restores only after verification and keeps a pre-restore safety backup', async () => {
    const { db, directory, catalog } = testContext();
    const databasePath = path.join(directory, 'test.sqlite3');
    const backupService = new BackupService(db, path.join(directory, 'backups'), 5);
    const original = addMedicine(catalog);
    const restoreSource = await backupService.createBackup('MANUAL');

    const laterMedicine = catalog.createMedicine({
      name: 'Later medicine', genericName: '', manufacturer: '', strength: '',
      dosageForm: 'Tablet', scheduleCategory: 'GENERAL', baseUnit: 'Tablet', packLabel: 'Strip',
      unitsPerPack: 10, barcode: '', hsnCode: '', reorderLevelBase: 0, rackLocation: '',
    });
    expect(catalog.listMedicines({ query: 'Later medicine', filter: 'ALL' })).toHaveLength(1);

    const staged = await backupService.stageRestore(restoreSource.filePath);
    expect(staged.sourceFileName).toBe(restoreSource.fileName);
    expect(fs.existsSync(staged.preRestoreBackupPath)).toBe(true);
    db.close();
    databases.splice(databases.indexOf(db), 1);

    const opened = openDatabaseWithPendingRestore(databasePath);
    databases.push(opened.database);
    expect(opened.restoreOutcome?.status).toBe('APPLIED');
    expect(opened.database.prepare('SELECT id FROM medicines WHERE id = ?').pluck().get(original.id)).toBe(original.id);
    expect(opened.database.prepare('SELECT id FROM medicines WHERE id = ?').pluck().get(laterMedicine.id)).toBeUndefined();
    expect(opened.database.prepare('SELECT status FROM restore_history ORDER BY id DESC LIMIT 1').pluck().get()).toBe('APPLIED');
    expect(opened.database.pragma('quick_check', { simple: true })).toBe('ok');
  });

  it('rejects a staged backup whose checksum changes and reopens the original data', async () => {
    const { db, directory, catalog } = testContext();
    const databasePath = path.join(directory, 'test.sqlite3');
    const backupService = new BackupService(db, path.join(directory, 'backups'), 5);
    const liveMedicine = addMedicine(catalog);
    const restoreSource = await backupService.createBackup('MANUAL');
    await backupService.stageRestore(restoreSource.filePath);
    fs.appendFileSync(getRestorePaths(databasePath).pendingPath, 'tampered');
    db.close();
    databases.splice(databases.indexOf(db), 1);

    const opened = openDatabaseWithPendingRestore(databasePath);
    databases.push(opened.database);
    expect(opened.restoreOutcome?.status).toBe('FAILED');
    expect(opened.restoreOutcome?.details).toContain('checksum changed');
    expect(opened.database.prepare('SELECT id FROM medicines WHERE id = ?').pluck().get(liveMedicine.id)).toBe(liveMedicine.id);
    expect(opened.database.prepare('SELECT status FROM restore_history ORDER BY id DESC LIMIT 1').pluck().get()).toBe('FAILED');
    expect(opened.database.pragma('quick_check', { simple: true })).toBe('ok');
  });

  it('completes an interrupted restore after the original database was secured', async () => {
    const { db, directory, catalog } = testContext();
    const databasePath = path.join(directory, 'test.sqlite3');
    const backupService = new BackupService(db, path.join(directory, 'backups'), 5);
    const original = addMedicine(catalog);
    const restoreSource = await backupService.createBackup('MANUAL');
    const later = catalog.createMedicine({
      name: 'Written after restore source', genericName: '', manufacturer: '', strength: '',
      dosageForm: 'Tablet', scheduleCategory: 'GENERAL', baseUnit: 'Tablet', packLabel: 'Strip',
      unitsPerPack: 10, barcode: '', hsnCode: '', reorderLevelBase: 0, rackLocation: '',
    });
    await backupService.stageRestore(restoreSource.filePath);
    db.pragma('wal_checkpoint(TRUNCATE)');
    db.close();
    databases.splice(databases.indexOf(db), 1);

    const paths = getRestorePaths(databasePath);
    const marker = JSON.parse(fs.readFileSync(paths.markerPath, 'utf8')) as {
      phase: string;
      safetyPath: string;
    };
    marker.phase = 'SAFETY_READY';
    fs.writeFileSync(paths.markerPath, JSON.stringify(marker, null, 2));
    fs.renameSync(databasePath, marker.safetyPath);

    const opened = openDatabaseWithPendingRestore(databasePath);
    databases.push(opened.database);
    expect(opened.restoreOutcome?.status).toBe('APPLIED');
    expect(opened.database.prepare('SELECT id FROM medicines WHERE id = ?').pluck().get(original.id)).toBe(original.id);
    expect(opened.database.prepare('SELECT id FROM medicines WHERE id = ?').pluck().get(later.id)).toBeUndefined();
    expect(fs.existsSync(paths.pendingPath)).toBe(false);
    expect(fs.existsSync(paths.markerPath)).toBe(false);
    expect(fs.existsSync(marker.safetyPath)).toBe(false);
  });

  it('retains and promotes a valid staged database when live data and the marker are unavailable', async () => {
    const { db, directory, catalog } = testContext();
    const databasePath = path.join(directory, 'test.sqlite3');
    const backupService = new BackupService(db, path.join(directory, 'backups'), 5);
    const sourceMedicine = addMedicine(catalog);
    const restoreSource = await backupService.createBackup('MANUAL');
    const laterMedicine = catalog.createMedicine({
      name: 'Not present in staged source', genericName: '', manufacturer: '', strength: '',
      dosageForm: 'Tablet', scheduleCategory: 'GENERAL', baseUnit: 'Tablet', packLabel: 'Strip',
      unitsPerPack: 10, barcode: '', hsnCode: '', reorderLevelBase: 0, rackLocation: '',
    });
    await backupService.stageRestore(restoreSource.filePath);
    db.pragma('wal_checkpoint(TRUNCATE)');
    db.close();
    databases.splice(databases.indexOf(db), 1);

    const paths = getRestorePaths(databasePath);
    for (const suffix of ['', '-wal', '-shm']) {
      const candidate = `${databasePath}${suffix}`;
      if (fs.existsSync(candidate)) fs.unlinkSync(candidate);
    }
    fs.writeFileSync(paths.markerPath, '{ malformed marker');

    const opened = openDatabaseWithPendingRestore(databasePath);
    databases.push(opened.database);
    expect(opened.restoreOutcome?.status).toBe('FAILED');
    expect(opened.database.prepare('SELECT id FROM medicines WHERE id = ?').pluck().get(sourceMedicine.id))
      .toBe(sourceMedicine.id);
    expect(opened.database.prepare('SELECT id FROM medicines WHERE id = ?').pluck().get(laterMedicine.id))
      .toBeUndefined();
    expect(fs.existsSync(paths.pendingPath)).toBe(false);
    expect(fs.existsSync(paths.markerPath)).toBe(false);
    expect(opened.database.pragma('quick_check', { simple: true })).toBe('ok');
  });

  it('recovers and restores a verified backup even when the live database and WAL sidecars are corrupted', async () => {
    const { db, directory, catalog } = testContext();
    const databasePath = path.join(directory, 'test.sqlite3');
    const backupService = new BackupService(db, path.join(directory, 'backups'), 5);
    const original = addMedicine(catalog);
    const restoreSource = await backupService.createBackup('MANUAL');

    const later = catalog.createMedicine({
      name: 'Pre-corruption entry', genericName: '', manufacturer: '', strength: '',
      dosageForm: 'Tablet', scheduleCategory: 'GENERAL', baseUnit: 'Tablet', packLabel: 'Strip',
      unitsPerPack: 10, barcode: '', hsnCode: '', reorderLevelBase: 0, rackLocation: '',
    });
    await backupService.stageRestore(restoreSource.filePath);
    db.close();
    databases.splice(databases.indexOf(db), 1);

    // Corrupt live DB header/bytes and leave stale WAL/SHM sidecars on disk.
    fs.writeFileSync(databasePath, Buffer.from('corrupted-sqlite-header-data'));
    fs.writeFileSync(`${databasePath}-wal`, Buffer.from('corrupted-wal-data'));
    fs.writeFileSync(`${databasePath}-shm`, Buffer.from('corrupted-shm-data'));

    const opened = openDatabaseWithPendingRestore(databasePath);
    databases.push(opened.database);
    expect(opened.restoreOutcome?.status).toBe('APPLIED');
    expect(opened.restoreOutcome?.details).toContain('corrupted-recovery');
    expect(opened.database.prepare('SELECT id FROM medicines WHERE id = ?').pluck().get(original.id)).toBe(original.id);
    expect(opened.database.prepare('SELECT id FROM medicines WHERE id = ?').pluck().get(later.id)).toBeUndefined();
    expect(opened.database.pragma('quick_check', { simple: true })).toBe('ok');

    const recoveryDir = path.join(directory, 'corrupted-recovery');
    expect(fs.existsSync(recoveryDir)).toBe(true);
    const recoveryFiles = fs.readdirSync(recoveryDir);
    expect(recoveryFiles.some((name) => name.endsWith('.sqlite3') || name.includes('.corrupted-'))).toBe(true);
    expect(recoveryFiles.some((name) => name.endsWith('-wal'))).toBe(true);
    expect(recoveryFiles.some((name) => name.endsWith('-shm'))).toBe(true);
  });

  it('serializes concurrent backup requests and prevents duplicate daily backups', async () => {
    const { db, directory, catalog } = testContext();
    addMedicine(catalog);
    const backupService = new BackupService(db, path.join(directory, 'concurrent-backups'), 10);

    const [daily1, daily2, manual1, manual2] = await Promise.all([
      backupService.ensureDailyBackup(),
      backupService.ensureDailyBackup(),
      backupService.createBackup('MANUAL'),
      backupService.createBackup('MANUAL'),
    ]);

    expect(fs.existsSync(manual1.filePath)).toBe(true);
    expect(fs.existsSync(manual2.filePath)).toBe(true);
    expect(manual1.filePath).not.toBe(manual2.filePath);
    // At most one daily backup is created when triggered concurrently on the same day.
    expect([daily1, daily2].filter((item) => item !== null)).toHaveLength(1);
    expect(backupService.listBackups()).toHaveLength(3);
  });

  it('preserves newly verified backups when pruning encounters a locked old backup file', async () => {
    const { db, directory, catalog } = testContext();
    addMedicine(catalog);
    const backupService = new BackupService(db, path.join(directory, 'locked-prune-backups'), 1);
    const firstBackup = await backupService.createBackup('MANUAL');

    const originalUnlink = fs.unlinkSync.bind(fs);
    const unlinkSpy = vi.spyOn(fs, 'unlinkSync').mockImplementation((targetPath) => {
      if (path.resolve(String(targetPath)) === path.resolve(firstBackup.filePath)) {
        const err = Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
        throw err;
      }
      return originalUnlink(targetPath);
    });

    try {
      const secondBackup = await backupService.createBackup('MANUAL');
      expect(fs.existsSync(secondBackup.filePath)).toBe(true);
      expect(fs.existsSync(firstBackup.filePath)).toBe(true);
      expect(backupService.listBackups().some((item) => item.filePath === secondBackup.filePath)).toBe(true);
    } finally {
      unlinkSpy.mockRestore();
    }
  });

  it('does not record duplicate RESTORE_APPLIED events if interrupted before cleanup', async () => {
    const { db, directory, catalog } = testContext();
    const databasePath = path.join(directory, 'test.sqlite3');
    const backupService = new BackupService(db, path.join(directory, 'backups'), 5);
    addMedicine(catalog);
    const restoreSource = await backupService.createBackup('MANUAL');
    await backupService.stageRestore(restoreSource.filePath);
    db.close();
    databases.splice(databases.indexOf(db), 1);

    const firstOpen = openDatabaseWithPendingRestore(databasePath);
    const paths = getRestorePaths(databasePath);
    const stagedMarker = firstOpen.restoreOutcome!;
    firstOpen.database.close();

    // Simulate crash after outcome was recorded in DB but before marker cleanup completed.
    fs.writeFileSync(paths.markerPath, JSON.stringify({
      formatVersion: 2,
      sourceFileName: stagedMarker.sourceFileName,
      sourcePath: stagedMarker.sourcePath,
      sha256: stagedMarker.sha256,
      schemaVersion: migrations.at(-1)!.version,
      stagedAtUtc: stagedMarker.stagedAtUtc,
      preRestoreBackupPath: stagedMarker.preRestoreBackupPath,
      phase: 'RECORDED',
      safetyPath: `${databasePath}.restore-safety-replay`,
    }));

    const secondOpen = openDatabaseWithPendingRestore(databasePath);
    databases.push(secondOpen.database);
    const appliedCount = secondOpen.database.prepare(
      "SELECT COUNT(*) FROM restore_history WHERE status = 'APPLIED'",
    ).pluck().get() as number;
    const auditCount = secondOpen.database.prepare(
      "SELECT COUNT(*) FROM audit_events WHERE event_type = 'RESTORE_APPLIED'",
    ).pluck().get() as number;
    expect(appliedCount).toBe(1);
    expect(auditCount).toBe(1);
    expect(fs.existsSync(paths.markerPath)).toBe(false);
  });

  it('consolidates WAL sidecars when staging a restore from a source backup with active WAL', async () => {
    const { db, directory, catalog } = testContext();
    const databasePath = path.join(directory, 'test.sqlite3');
    const backupService = new BackupService(db, path.join(directory, 'backups'), 5);
    const baseline = addMedicine(catalog);
    const baseBackup = await backupService.createBackup('MANUAL');

    // Simulate an external backup copy that still has uncommitted WAL frames alongside it.
    const walSourcePath = path.join(directory, 'wal-source.sqlite3');
    fs.copyFileSync(baseBackup.filePath, walSourcePath);
    const walDb = new Database(walSourcePath);
    walDb.pragma('journal_mode = WAL');
    walDb.pragma('wal_autocheckpoint = 0');
    const walCatalog = new CatalogService(walDb);
    const walMedicine = walCatalog.createMedicine({
      name: 'WAL Frame Medicine', genericName: '', manufacturer: '', strength: '',
      dosageForm: 'Tablet', scheduleCategory: 'GENERAL', baseUnit: 'Tablet', packLabel: 'Strip',
      unitsPerPack: 10, barcode: '', hsnCode: '', reorderLevelBase: 0, rackLocation: '',
    });
    expect(fs.existsSync(`${walSourcePath}-wal`)).toBe(true);

    await backupService.stageRestore(walSourcePath);
    walDb.close();
    db.close();
    databases.splice(databases.indexOf(db), 1);

    const opened = openDatabaseWithPendingRestore(databasePath);
    databases.push(opened.database);
    expect(opened.restoreOutcome?.status).toBe('APPLIED');
    expect(opened.database.prepare('SELECT id FROM medicines WHERE id = ?').pluck().get(baseline.id)).toBe(baseline.id);
    expect(opened.database.prepare('SELECT id FROM medicines WHERE id = ?').pluck().get(walMedicine.id)).toBe(walMedicine.id);
  });

  it('recovers from plaintext and DPAPI-encrypted PRE_RESTORE backups after SWAPPED crashes and handles missing keys, corruption, interrupted temp files, and Windows file locks', async () => {
    const mockSafeStorage = {
      isEncryptionAvailable: () => true,
      encryptString: (text: string) => Buffer.from(`DPAPI-F01:${text}`, 'utf8'),
      decryptString: (buf: Buffer) => {
        const value = buf.toString('utf8');
        if (!value.startsWith('DPAPI-F01:')) throw new Error('Invalid DPAPI wrapper');
        return value.slice('DPAPI-F01:'.length);
      },
    };

    // 1. Plaintext PRE_RESTORE emergency rollback when SWAPPED database fails and safetyPath is missing
    {
      const { db, directory, catalog } = testContext();
      const databasePath = path.join(directory, 'test.sqlite3');
      const backupService = new BackupService(db, path.join(directory, 'backups'), 5);
      const medBeforeBackup = addMedicine(catalog);
      const restoreSource = await backupService.createBackup('MANUAL');
      const medBeforeRestore = catalog.createMedicine({
        name: 'Plaintext Pre-Restore State', genericName: '', manufacturer: '', strength: '',
        dosageForm: 'Tablet', scheduleCategory: 'GENERAL', baseUnit: 'Tablet', packLabel: 'Strip',
        unitsPerPack: 10, barcode: '', hsnCode: '', reorderLevelBase: 0, rackLocation: '',
      });
      await backupService.stageRestore(restoreSource.filePath);
      db.close();
      databases.splice(databases.indexOf(db), 1);

      const { markerPath, pendingPath } = getRestorePaths(databasePath);
      const marker = JSON.parse(fs.readFileSync(markerPath, 'utf8')) as {
        phase: string;
        preRestoreBackupPath: string;
        safetyPath: string;
      };
      expect(marker.preRestoreBackupPath.endsWith('.sqlite3')).toBe(true);
      fs.writeFileSync(markerPath, JSON.stringify({ ...marker, phase: 'SWAPPED' }, null, 2));
      if (fs.existsSync(pendingPath)) fs.unlinkSync(pendingPath);
      if (fs.existsSync(marker.safetyPath)) fs.unlinkSync(marker.safetyPath);
      fs.writeFileSync(databasePath, Buffer.from('corrupt-swapped-sqlite-bytes'));

      const opened = openDatabaseWithPendingRestore(databasePath);
      databases.push(opened.database);
      expect(opened.restoreOutcome?.status).toBe('FAILED');
      expect(opened.database.pragma('quick_check', { simple: true })).toBe('ok');
      expect(opened.database.prepare('SELECT id FROM medicines WHERE id = ?').pluck().get(medBeforeBackup.id)).toBe(medBeforeBackup.id);
      expect(opened.database.prepare('SELECT id FROM medicines WHERE id = ?').pluck().get(medBeforeRestore.id)).toBe(medBeforeRestore.id);
      expect(fs.existsSync(marker.preRestoreBackupPath)).toBe(true);
      expect(fs.existsSync(`${databasePath}.prerestore-staged.tmp`)).toBe(false);
    }

    // 2. DPAPI-encrypted PRE_RESTORE emergency rollback: missing key -> corrupted temp -> EBUSY lock -> successful recovery
    {
      const { db, directory, catalog } = testContext();
      const databasePath = path.join(directory, 'test.sqlite3');
      const keyFilePath = path.join(directory, 'backup-master.key.dpapi');
      const keyProvider = createDpapiKeyProvider(keyFilePath, mockSafeStorage);
      const backupService = new BackupService(db, path.join(directory, 'dpapi-backups'), {
        retentionCount: 5,
        keyProvider,
      });

      const medBeforeBackup = addMedicine(catalog);
      const restoreSource = await backupService.createBackup('MANUAL');
      const medBeforeRestore = catalog.createMedicine({
        name: 'DPAPI Pre-Restore State', genericName: '', manufacturer: '', strength: '',
        dosageForm: 'Tablet', scheduleCategory: 'GENERAL', baseUnit: 'Tablet', packLabel: 'Strip',
        unitsPerPack: 10, barcode: '', hsnCode: '', reorderLevelBase: 0, rackLocation: '',
      });
      await backupService.stageRestore(restoreSource.filePath);
      db.close();
      databases.splice(databases.indexOf(db), 1);

      const { markerPath, pendingPath } = getRestorePaths(databasePath);
      const marker = JSON.parse(fs.readFileSync(markerPath, 'utf8')) as {
        phase: string;
        preRestoreBackupPath: string;
        safetyPath: string;
      };
      expect(marker.preRestoreBackupPath.endsWith('.mbak')).toBe(true);
      fs.writeFileSync(markerPath, JSON.stringify({ ...marker, phase: 'SWAPPED' }, null, 2));
      if (fs.existsSync(pendingPath)) fs.unlinkSync(pendingPath);
      if (fs.existsSync(marker.safetyPath)) fs.unlinkSync(marker.safetyPath);
      fs.writeFileSync(databasePath, Buffer.from('corrupt-swapped-sqlite-bytes'));

      // (a) Missing key fails safely and preserves marker + source backup
      const missingKeyProvider = createDpapiKeyProvider(path.join(directory, 'absent.key.dpapi'), mockSafeStorage);
      expect(() => openDatabaseWithPendingRestore(databasePath, { keyProvider: missingKeyProvider }))
        .toThrow(/master key.*missing/i);
      expect(fs.existsSync(markerPath)).toBe(true);
      expect(fs.existsSync(marker.preRestoreBackupPath)).toBe(true);
      expect(fs.existsSync(`${databasePath}.prerestore-staged.tmp`)).toBe(false);

      // (b) Transient Windows EBUSY file lock on target rename preserves marker + source backup, cleans temp
      const originalRename = fs.renameSync.bind(fs);
      const renameSpy = vi.spyOn(fs, 'renameSync').mockImplementation((sourcePath, targetPath) => {
        if (String(sourcePath).endsWith('.prerestore-staged.tmp') && path.resolve(String(targetPath)) === path.resolve(databasePath)) {
          throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
        }
        return originalRename(sourcePath, targetPath);
      });
      try {
        expect(() => openDatabaseWithPendingRestore(databasePath, { keyProvider })).toThrow(/EBUSY/);
        expect(fs.existsSync(markerPath)).toBe(true);
        expect(fs.existsSync(marker.preRestoreBackupPath)).toBe(true);
        expect(fs.existsSync(`${databasePath}.prerestore-staged.tmp`)).toBe(false);
      } finally {
        renameSpy.mockRestore();
      }

      // (c) Stale interrupted decryption temp files are replaced cleanly and retry with valid key recovers fully
      fs.writeFileSync(`${databasePath}.prerestore-staged.tmp`, Buffer.from('interrupted-partial-decrypt'));
      fs.writeFileSync(`${databasePath}.prerestore-staged.tmp.tmp`, Buffer.from('interrupted-nested-decrypt'));
      const opened = openDatabaseWithPendingRestore(databasePath, { keyProvider });
      databases.push(opened.database);
      expect(opened.restoreOutcome?.status).toBe('FAILED');
      expect(opened.database.pragma('quick_check', { simple: true })).toBe('ok');
      expect(opened.database.prepare('SELECT id FROM medicines WHERE id = ?').pluck().get(medBeforeBackup.id)).toBe(medBeforeBackup.id);
      expect(opened.database.prepare('SELECT id FROM medicines WHERE id = ?').pluck().get(medBeforeRestore.id)).toBe(medBeforeRestore.id);
      expect(fs.existsSync(markerPath)).toBe(false);
      expect(fs.existsSync(marker.preRestoreBackupPath)).toBe(true);
      expect(fs.existsSync(`${databasePath}.prerestore-staged.tmp`)).toBe(false);
    }

    // 3. Corrupted DPAPI PRE_RESTORE .mbak fails decryption/validation before touching markers or backups
    {
      const { db, directory, catalog } = testContext();
      const databasePath = path.join(directory, 'test.sqlite3');
      const keyProvider = createDpapiKeyProvider(path.join(directory, 'backup-master.key.dpapi'), mockSafeStorage);
      const backupService = new BackupService(db, path.join(directory, 'corrupt-backups'), {
        retentionCount: 5,
        keyProvider,
      });
      addMedicine(catalog);
      const restoreSource = await backupService.createBackup('MANUAL');
      await backupService.stageRestore(restoreSource.filePath);
      db.close();
      databases.splice(databases.indexOf(db), 1);

      const { markerPath, pendingPath } = getRestorePaths(databasePath);
      const marker = JSON.parse(fs.readFileSync(markerPath, 'utf8')) as {
        phase: string;
        preRestoreBackupPath: string;
        safetyPath: string;
      };
      fs.writeFileSync(markerPath, JSON.stringify({ ...marker, phase: 'SWAPPED' }, null, 2));
      if (fs.existsSync(pendingPath)) fs.unlinkSync(pendingPath);
      if (fs.existsSync(marker.safetyPath)) fs.unlinkSync(marker.safetyPath);
      fs.writeFileSync(databasePath, Buffer.from('corrupt-swapped-sqlite-bytes'));

      const corruptedMbak = fs.readFileSync(marker.preRestoreBackupPath);
      corruptedMbak[corruptedMbak.length - 1] ^= 0xff;
      fs.writeFileSync(marker.preRestoreBackupPath, corruptedMbak);

      expect(() => openDatabaseWithPendingRestore(databasePath, { keyProvider }))
        .toThrow(/automatic rollback from the pre-restore backup failed/i);
      expect(fs.existsSync(markerPath)).toBe(true);
      expect(fs.existsSync(marker.preRestoreBackupPath)).toBe(true);
      expect(fs.existsSync(`${databasePath}.prerestore-staged.tmp`)).toBe(false);
    }
  });

  it('posts a supplier purchase exactly once and links every received unit to its source', () => {
    const { db, catalog, purchases, settings, suppliers } = testContext();
    const medicine = addMedicine(catalog);
    const supplier = suppliers.createSupplier({
      name: 'Reliable Pharma Distributors',
      drugLicenceNumber: '',
      gstin: '27AAPFU0939F1ZV',
      phone: '9876500000',
      email: '',
      address: '',
    });
    settings.saveSettings({
      ...settings.getSettings(),
      gstEnabled: false,
      gstin: '',
      gstStateCode: '27',
      gstDefaultPlaceOfSupplyCode: '27',
    });
    const requestId = randomUUID();
    const input = {
      requestId,
      supplierId: supplier.id,
      supplierInvoiceNumber: 'RPD-1042',
      invoiceDate: '2025-01-15',
      notes: '',
      lines: [{
        medicineId: medicine.id,
        batchNumber: 'PUR-42',
        expiryDate: '2030-12-31',
        expiryPrecision: 'DAY' as const,
        manufacturingDate: '',
        purchasedPacks: 2,
        purchasedLooseUnits: 3,
        freePacks: 1,
        freeLooseUnits: 0,
        purchasePricePaisePerPack: 8000,
        sellingPricePaisePerPack: 9500,
        mrpPaisePerPack: 10000,
        discountPaise: 1000,
        gstBps: 500,
        rackLocation: '',
      }],
    };

    const first = purchases.postPurchase(input);
    const retried = purchases.postPurchase(input);
    expect(retried.id).toBe(first.id);
    expect(first).toMatchObject({
      supplierName: 'Reliable Pharma Distributors',
      supplierInvoiceNumber: 'RPD-1042',
      subtotalPaise: 18400,
      discountPaise: 1000,
      taxPaise: 870,
      totalPaise: 18270,
      lineCount: 1,
      receivedQuantityBase: 33,
    });
    expect(first.lines[0]).toMatchObject({
      purchasedQuantityBase: 23,
      freeQuantityBase: 10,
      receivedQuantityBase: 33,
      manufacturingDate: '',
    });
    expect(db.prepare(`
      SELECT quantity_on_hand_base, received_quantity_base, free_quantity_received_base,
             supplier_id, purchase_reference, manufacturing_date
      FROM medicine_batches WHERE id = ?
    `).get(first.lines[0].batchId)).toMatchObject({
      quantity_on_hand_base: 33,
      received_quantity_base: 33,
      free_quantity_received_base: 10,
      supplier_id: supplier.id,
      purchase_reference: 'RPD-1042',
      manufacturing_date: null,
    });
    expect(db.prepare("SELECT COUNT(*) FROM stock_movements WHERE movement_type = 'PURCHASE'").pluck().get()).toBe(1);
    expect(suppliers.listSuppliers('Reliable')[0]).toMatchObject({
      purchaseCount: 1,
      totalPurchasesPaise: 18270,
    });
    expect(() => purchases.postPurchase({ ...input, requestId: randomUUID() }))
      .toThrow('already been recorded');
  });

  it('requires tax jurisdiction for GST or cess while preserving pre-registration invoice tax', () => {
    const { db, catalog, purchases, settings, suppliers } = testContext();
    const medicine = addMedicine(catalog);
    const unregisteredSupplier = suppliers.createSupplier({
      name: 'Unregistered Purchase Supplier', drugLicenceNumber: '', gstin: '',
      phone: '', email: '', address: '',
    });
    const line = (batchNumber: string, gstBps: number, cessBps: number) => ({
      medicineId: medicine.id, batchNumber, expiryDate: '2035-12-31',
      expiryPrecision: 'DAY' as const, manufacturingDate: '', purchasedPacks: 1,
      purchasedLooseUnits: 0, freePacks: 0, freeLooseUnits: 0,
      purchasePricePaisePerPack: 10_000, sellingPricePaisePerPack: 11_000,
      mrpPaisePerPack: 12_000, discountPaise: 0, gstBps, cessBps, rackLocation: '',
    });
    const post = (supplierId: number, invoiceNumber: string, purchaseLine: ReturnType<typeof line>) =>
      purchases.postPurchase({
        requestId: randomUUID(), supplierId, supplierInvoiceNumber: invoiceNumber,
        invoiceDate: localIsoDate(), notes: '', lines: [purchaseLine],
      });

    expect(() => post(
      unregisteredSupplier.id,
      'TAX-CLASS-GST',
      line('TAX-CLASS-GST', 500, 0),
    )).toThrow('Add a valid supplier GSTIN and the pharmacy business state');
    expect(() => post(
      unregisteredSupplier.id,
      'TAX-CLASS-CESS',
      line('TAX-CLASS-CESS', 0, 100),
    )).toThrow('Add a valid supplier GSTIN and the pharmacy business state');
    expect(db.prepare('SELECT COUNT(*) FROM purchase_invoices').pluck().get()).toBe(0);

    settings.saveSettings({
      ...settings.getSettings(),
      gstEnabled: false,
      gstin: '',
      gstStateCode: '27',
      gstDefaultPlaceOfSupplyCode: '27',
    });
    const registeredSupplier = suppliers.createSupplier({
      name: 'Registered Purchase Supplier', drugLicenceNumber: '',
      gstin: '27AAPFU0939F1ZV', phone: '', email: '', address: 'Mumbai',
    });
    const preRegistration = post(
      registeredSupplier.id,
      'PRE-REG-TAX-1',
      line('PRE-REG-TAX-1', 500, 100),
    );

    expect(preRegistration).toMatchObject({
      subtotalPaise: 10_000,
      taxPaise: 600,
      totalPaise: 10_600,
    });
    expect(db.prepare(`
      SELECT gst_supply_type_snapshot, cgst_paise, sgst_paise, igst_paise,
             cess_paise, itc_eligible_snapshot
      FROM purchase_invoices WHERE id = ?
    `).get(preRegistration.id)).toMatchObject({
      gst_supply_type_snapshot: 'INTRA_STATE',
      cgst_paise: 250,
      sgst_paise: 250,
      igst_paise: 0,
      cess_paise: 100,
      itc_eligible_snapshot: 0,
    });
    expect(db.prepare(`
      SELECT tax_paise, inventory_cost_paise
      FROM purchase_invoice_lines WHERE purchase_invoice_id = ?
    `).get(preRegistration.id)).toMatchObject({
      tax_paise: 600,
      inventory_cost_paise: 10_600,
    });
  });

  it('rejects zero-price paid stock and preserves paid rate plus quarantine on free-only receipts', () => {
    const { db, catalog, purchases, stockAdjustments, suppliers } = testContext();
    const medicine = addMedicine(catalog);
    const supplier = suppliers.createSupplier({
      name: 'Free Goods Supplier', drugLicenceNumber: '', gstin: '',
      phone: '', email: '', address: '',
    });
    const line = {
      medicineId: medicine.id, batchNumber: 'FREE-RATE-1', expiryDate: '2035-12-31',
      expiryPrecision: 'DAY' as const, manufacturingDate: '', purchasedPacks: 1,
      purchasedLooseUnits: 0, freePacks: 0, freeLooseUnits: 0,
      purchasePricePaisePerPack: 8000, sellingPricePaisePerPack: 9500,
      mrpPaisePerPack: 10_000, discountPaise: 0, gstBps: 0, cessBps: 0,
      rackLocation: '',
    };
    const post = (invoiceNumber: string, purchaseLine: typeof line) => purchases.postPurchase({
      requestId: randomUUID(), supplierId: supplier.id, supplierInvoiceNumber: invoiceNumber,
      invoiceDate: localIsoDate(), notes: '', lines: [purchaseLine],
    });

    expect(() => post('PAID-ZERO-PRICE', {
      ...line,
      batchNumber: 'PAID-ZERO-PRICE',
      purchasePricePaisePerPack: 0,
    })).toThrow('Enter a purchase price greater than zero for the paid quantity');
    expect(db.prepare('SELECT COUNT(*) FROM purchase_invoices').pluck().get()).toBe(0);

    const paid = post('FREE-RATE-PAID', line);
    const batchId = paid.lines[0].batchId;
    stockAdjustments.postAdjustment({
      requestId: randomUUID(), batchId, adjustmentType: 'QUARANTINE',
      quantityBase: 3, reason: 'Isolate stock before free-goods receipt',
    });
    post('FREE-RATE-BONUS', {
      ...line,
      purchasedPacks: 0,
      freePacks: 1,
      purchasePricePaisePerPack: 0,
    });

    expect(db.prepare(`
      SELECT quantity_on_hand_base, quarantined_quantity_base,
             purchase_price_paise_per_pack, cost_basis_paise_per_pack,
             received_quantity_base, free_quantity_received_base
      FROM medicine_batches WHERE id = ?
    `).get(batchId)).toMatchObject({
      quantity_on_hand_base: 17,
      quarantined_quantity_base: 3,
      purchase_price_paise_per_pack: 8000,
      cost_basis_paise_per_pack: 4000,
      received_quantity_base: 20,
      free_quantity_received_base: 10,
    });
    expect(db.prepare(`
      SELECT quantity_delta_base, quarantine_delta_base,
             balance_after_base, quarantine_balance_after_base
      FROM stock_movements
      WHERE batch_id = ? AND movement_type = 'PURCHASE'
      ORDER BY rowid DESC LIMIT 1
    `).get(batchId)).toMatchObject({
      quantity_delta_base: 10,
      quarantine_delta_base: 0,
      balance_after_base: 17,
      quarantine_balance_after_base: 3,
    });
  });

  it('posts partial supplier returns for paid and free stock without overstating value', () => {
    const { db, catalog, purchases, purchaseReturns, reports, stockAdjustments, suppliers } = testContext();
    const medicine = addMedicine(catalog);
    const supplier = suppliers.createSupplier({
      name: 'Returnable Pharma', drugLicenceNumber: '', gstin: '', phone: '', email: '', address: '',
    });
    const purchase = purchases.postPurchase({
      requestId: randomUUID(), supplierId: supplier.id, supplierInvoiceNumber: 'RET-PUR-1',
      invoiceDate: localIsoDate(), notes: '',
      lines: [{
        medicineId: medicine.id, batchNumber: 'SUP-RET-1', expiryDate: '2030-12-31',
        expiryPrecision: 'DAY', manufacturingDate: '', purchasedPacks: 2,
        purchasedLooseUnits: 0, freePacks: 1, freeLooseUnits: 0,
        purchasePricePaisePerPack: 8000, sellingPricePaisePerPack: 9500,
        mrpPaisePerPack: 10000, discountPaise: 0, gstBps: 0, rackLocation: '',
      }],
    });
    const purchaseLine = purchase.lines[0];
    const firstRequestId = randomUUID();
    const firstInput = {
      requestId: firstRequestId,
      purchaseId: purchase.id,
      settlementMethod: 'CREDIT_NOTE' as const,
      supplierCreditNoteNumber: 'CN-1001',
      reason: 'Supplier recalled sealed stock',
      lines: [{
        purchaseInvoiceLineId: purchaseLine.id,
        paidQuantityBase: 5,
        freeQuantityBase: 2,
        stockSource: 'SALEABLE' as const,
      }],
    };
    const first = purchaseReturns.postReturn(firstInput);
    expect(purchaseReturns.postReturn(firstInput).id).toBe(first.id);
    expect(first).toMatchObject({
      supplierInvoiceNumber: 'RET-PUR-1',
      totalReturnPaise: 4000,
      paidQuantityBase: 5,
      freeQuantityBase: 2,
      supplierCreditNoteNumber: 'CN-1001',
    });
    expect(db.prepare(`
      SELECT quantity_on_hand_base, quarantined_quantity_base, received_quantity_base
      FROM medicine_batches WHERE id = ?
    `).get(purchaseLine.batchId)).toMatchObject({
      quantity_on_hand_base: 23,
      quarantined_quantity_base: 0,
      received_quantity_base: 30,
    });

    stockAdjustments.postAdjustment({
      requestId: randomUUID(), batchId: purchaseLine.batchId, adjustmentType: 'QUARANTINE',
      quantityBase: 3, reason: 'Supplier instructed pharmacy to isolate recalled stock',
    });
    const second = purchaseReturns.postReturn({
      requestId: randomUUID(), purchaseId: purchase.id, settlementMethod: 'BANK',
      supplierCreditNoteNumber: '', reason: 'Recalled stock collected from quarantine',
      lines: [{
        purchaseInvoiceLineId: purchaseLine.id,
        paidQuantityBase: 2,
        freeQuantityBase: 0,
        stockSource: 'QUARANTINE',
      }],
    });
    expect(second).toMatchObject({ totalReturnPaise: 1600, quarantineQuantityBase: 2 });
    expect(db.prepare(`
      SELECT quantity_on_hand_base, quarantined_quantity_base
      FROM medicine_batches WHERE id = ?
    `).get(purchaseLine.batchId)).toMatchObject({
      quantity_on_hand_base: 20,
      quarantined_quantity_base: 1,
    });
    expect(purchaseReturns.getReturnablePurchase(purchase.id).lines[0]).toMatchObject({
      returnedPaidQuantityBase: 7,
      returnedFreeQuantityBase: 2,
      remainingPaidQuantityBase: 13,
      remainingFreeQuantityBase: 8,
      refundedPaise: 5600,
    });
    expect(() => purchaseReturns.postReturn({
      requestId: randomUUID(), purchaseId: purchase.id, settlementMethod: 'OTHER',
      supplierCreditNoteNumber: '', reason: 'Attempt above purchased quantity',
      lines: [{ purchaseInvoiceLineId: purchaseLine.id, paidQuantityBase: 14, freeQuantityBase: 0, stockSource: 'SALEABLE' }],
    })).toThrow('Only 13 paid base units');
    expect(db.prepare("SELECT COUNT(*) FROM stock_movements WHERE movement_type = 'PURCHASE_RETURN'").pluck().get()).toBe(2);

    const report = reports.getOperationalReport(localIsoDate(), localIsoDate());
    expect(report.summary).toMatchObject({
      purchaseTotalPaise: 16000,
      purchaseReturnsPaise: 5600,
      netPurchasesPaise: 10400,
      purchaseCount: 1,
      purchaseReturnCount: 2,
    });
    expect(suppliers.listSuppliers('Returnable')[0].totalPurchasesPaise).toBe(10400);
  });

  it('keeps current moving-average inventory basis while crediting the original purchase value', () => {
    const { db, catalog, purchases, purchaseReturns, suppliers } = testContext();
    const medicine = addMedicine(catalog);
    const supplier = suppliers.createSupplier({
      name: 'Weighted Cost Supplier', drugLicenceNumber: '', gstin: '', phone: '', email: '', address: '',
    });
    const purchase = (invoiceNumber: string, purchasePricePaisePerPack: number) => purchases.postPurchase({
      requestId: randomUUID(), supplierId: supplier.id, supplierInvoiceNumber: invoiceNumber,
      invoiceDate: localIsoDate(), notes: '',
      lines: [{
        medicineId: medicine.id, batchNumber: 'WEIGHTED-PUR-1', expiryDate: '2035-12-31',
        expiryPrecision: 'DAY', manufacturingDate: '', purchasedPacks: 1,
        purchasedLooseUnits: 0, freePacks: 0, freeLooseUnits: 0,
        purchasePricePaisePerPack, sellingPricePaisePerPack: 25000,
        mrpPaisePerPack: 30000, discountPaise: 0, gstBps: 0, cessBps: 0,
        rackLocation: '',
      }],
    });

    const first = purchase('WEIGHTED-PUR-LOW', 10000);
    const second = purchase('WEIGHTED-PUR-HIGH', 20000);
    const batchId = first.lines[0].batchId;
    expect(second.lines[0].batchId).toBe(batchId);
    expect(db.prepare(`
      SELECT quantity_on_hand_base, cost_basis_paise_per_pack
      FROM medicine_batches WHERE id = ?
    `).get(batchId)).toMatchObject({
      quantity_on_hand_base: 20,
      cost_basis_paise_per_pack: 15000,
    });

    const supplierReturn = purchaseReturns.postReturn({
      requestId: randomUUID(), purchaseId: second.id, settlementMethod: 'CREDIT_NOTE',
      supplierCreditNoteNumber: 'WEIGHTED-CN-1', reason: 'Return higher-cost purchase layer',
      lines: [{
        purchaseInvoiceLineId: second.lines[0].id,
        paidQuantityBase: 10,
        freeQuantityBase: 0,
        stockSource: 'SALEABLE',
      }],
    });
    expect(supplierReturn.totalReturnPaise).toBe(20_000);

    expect(db.prepare(`
      SELECT quantity_on_hand_base, cost_basis_paise_per_pack,
             ROUND(quantity_on_hand_base * cost_basis_paise_per_pack / 10.0) AS inventory_value_paise
      FROM medicine_batches WHERE id = ?
    `).get(batchId)).toMatchObject({
      quantity_on_hand_base: 10,
      cost_basis_paise_per_pack: 15000,
      inventory_value_paise: 15000,
    });
  });

  it('posts a sale, deducts stock once, and returns the same invoice on retry', () => {
    const { db, catalog, sales } = testContext();
    const medicine = addMedicine(catalog);
    const stock = catalog.receiveStock({
      requestId: randomUUID(),
      medicineId: medicine.id,
      batchNumber: 'SALE-1',
      expiryDate: '2030-12-31',
      packs: 5,
      looseUnits: 3,
      purchasePricePaisePerPack: 8000,
      sellingPricePaisePerPack: 9500,
      mrpPaisePerPack: 10000,
      reason: 'Opening stock',
    });
    const requestId = randomUUID();
    const saleInput = {
      requestId,
      patientId: null,
      prescriberName: '',
      prescriberAddress: '',
      paymentMethod: 'CASH' as const,
      discountPaise: 400,
      notes: 'Test invoice',
      lines: [{ medicineId: medicine.id, batchId: stock.batchId, quantityBase: 12 }],
    };

    const first = sales.postSale(saleInput);
    const retried = sales.postSale(saleInput);
    expect(first.id).toBe(retried.id);
    expect(first.invoiceNumber).toMatch(/^MM\/\d{4}-\d{2}\/000001$/);
    expect(first).toMatchObject({ subtotalPaise: 11400, discountPaise: 400, totalPaise: 11000 });
    expect(db.prepare('SELECT quantity_on_hand_base FROM medicine_batches WHERE id = ?').pluck().get(stock.batchId)).toBe(41);
    expect(db.prepare("SELECT COUNT(*) FROM stock_movements WHERE movement_type = 'SALE'").pluck().get()).toBe(1);
    expect(db.prepare('SELECT COUNT(*) FROM sales_invoices').pluck().get()).toBe(1);
  });

  it('persists partial patient balances, reminders and the balance-due invoice format', () => {
    const { catalog, dashboard, patients, sales } = testContext();
    const patient = patients.createPatient({
      fullName: 'Credit Patient', phone: '9000000001', ageYears: 35,
      sex: 'NOT_STATED', address: '', notes: '', outstandingReminderEnabled: true,
      outstandingReminderDate: localIsoDate(), outstandingReminderNote: 'Collect previous balance',
    });
    const medicine = addMedicine(catalog);
    const stock = catalog.receiveStock({
      requestId: randomUUID(), medicineId: medicine.id, batchNumber: 'CREDIT-1', expiryDate: '2030-12-31',
      packs: 2, looseUnits: 0, purchasePricePaisePerPack: 8000,
      sellingPricePaisePerPack: 9500, mrpPaisePerPack: 10000, reason: '',
    });
    const invoice = sales.postSale({
      requestId: randomUUID(), patientId: patient.id, prescriberName: '', prescriberAddress: '',
      paymentMethod: 'CREDIT', amountPaidPaise: 2500, discountPaise: 0, notes: '',
      lines: [{ medicineId: medicine.id, batchId: stock.batchId, quantityBase: 10 }],
    });

    expect(invoice).toMatchObject({
      totalPaise: 9500,
      amountPaidPaise: 2500,
      balanceDuePaise: 7000,
      paymentStatus: 'PARTIAL',
    });
    expect(patients.listPatients('Credit Patient')[0]).toMatchObject({
      outstandingPaise: 7000,
      outstandingReminderEnabled: true,
      outstandingReminderNote: 'Collect previous balance',
    });
    const html = renderInvoiceHtml(invoice);
    expect(html).toContain('Amount received');
    expect(html).toContain('Balance due');
    expect(html).toContain('₹70.00');

    const paymentRequestId = randomUUID();
    const receipt = patients.collectPayment({
      requestId: paymentRequestId,
      patientId: patient.id,
      amountPaise: 3000,
      paymentMethod: 'UPI',
      note: 'Collected on next visit',
    });
    const retriedReceipt = patients.collectPayment({
      requestId: paymentRequestId,
      patientId: patient.id,
      amountPaise: 3000,
      paymentMethod: 'UPI',
      note: 'Collected on next visit',
    });
    expect(receipt).toMatchObject({ amountPaise: 3000, remainingOutstandingPaise: 4000, paymentMethod: 'UPI' });
    expect(receipt.receiptNumber).toMatch(/^MM-RCPT-\d{6}$/);
    expect(retriedReceipt.id).toBe(receipt.id);
    expect(patients.getPatientHistory(patient.id)).toMatchObject({
      summary: { amountPaidPaise: 5500, outstandingPaise: 4000 },
      payments: [{ id: receipt.id, amountPaise: 3000, paymentMethod: 'UPI' }],
    });
    expect(dashboard.getSummary()).toMatchObject({
      todaySalesCount: 1,
      todaySalesPaise: 9500,
      todayCollectionsPaise: 5500,
      outstandingPaise: 4000,
    });
    expect(() => patients.collectPayment({
      requestId: randomUUID(), patientId: patient.id, amountPaise: 4001, paymentMethod: 'CASH', note: '',
    })).toThrowError(AppError);
  });

  it('supports partial sales returns, quarantines damaged stock, and prevents over-returning', () => {
    const { db, catalog, returns, sales } = testContext();
    const medicine = addMedicine(catalog);
    const stock = catalog.receiveStock({
      requestId: randomUUID(), medicineId: medicine.id, batchNumber: 'RET-1', expiryDate: '2030-12-31',
      packs: 5, looseUnits: 3, purchasePricePaisePerPack: 8000,
      sellingPricePaisePerPack: 9500, mrpPaisePerPack: 10000, reason: '',
    });
    const invoice = sales.postSale({
      requestId: randomUUID(), patientId: null, prescriberName: '', prescriberAddress: '',
      paymentMethod: 'CASH', discountPaise: 0, notes: '',
      lines: [{ medicineId: medicine.id, batchId: stock.batchId, quantityBase: 12 }],
    });
    const saleLineId = invoice.lines[0].id;
    const saleableRequestId = randomUUID();
    const saleableReturn = returns.postReturn({
      requestId: saleableRequestId,
      invoiceId: invoice.id,
      refundMethod: 'CASH',
      reason: 'Customer returned sealed strips',
      lines: [{
        salesInvoiceLineId: saleLineId,
        quantityBase: 5,
        disposition: 'SALEABLE',
        reason: '',
      }],
    });
    expect(returns.postReturn({
      requestId: saleableRequestId,
      invoiceId: invoice.id,
      refundMethod: 'CASH',
      reason: 'Customer returned sealed strips',
      lines: [{ salesInvoiceLineId: saleLineId, quantityBase: 5, disposition: 'SALEABLE', reason: '' }],
    }).id).toBe(saleableReturn.id);
    expect(saleableReturn.totalRefundPaise).toBe(4750);

    const damagedReturn = returns.postReturn({
      requestId: randomUUID(),
      invoiceId: invoice.id,
      refundMethod: 'CASH',
      reason: 'Pack was opened and damaged',
      lines: [{
        salesInvoiceLineId: saleLineId,
        quantityBase: 4,
        disposition: 'QUARANTINE',
        reason: 'Damaged pack',
      }],
    });
    expect(damagedReturn).toMatchObject({ totalRefundPaise: 3800, quarantinedQuantityBase: 4 });
    expect(db.prepare(`
      SELECT quantity_on_hand_base, quarantined_quantity_base
      FROM medicine_batches WHERE id = ?
    `).get(stock.batchId)).toMatchObject({
      quantity_on_hand_base: 46,
      quarantined_quantity_base: 4,
    });
    expect(returns.getReturnableInvoice(invoice.id).lines[0]).toMatchObject({
      quantitySoldBase: 12,
      returnedQuantityBase: 9,
      remainingQuantityBase: 3,
      refundedPaise: 8550,
    });
    expect(() => returns.postReturn({
      requestId: randomUUID(), invoiceId: invoice.id, refundMethod: 'CASH',
      reason: 'Attempt too many',
      lines: [{ salesInvoiceLineId: saleLineId, quantityBase: 4, disposition: 'SALEABLE', reason: '' }],
    })).toThrow('only 3 returnable');
    expect(db.prepare('SELECT COUNT(*) FROM sales_returns').pluck().get()).toBe(2);
    expect(db.prepare("SELECT COUNT(*) FROM stock_movements WHERE movement_type = 'QUARANTINE_IN'").pluck().get()).toBe(1);
  });

  it('restores a sales return at its snapshotted sale-time inventory cost', () => {
    const { db, catalog, returns, sales } = testContext();
    const medicine = addMedicine(catalog);
    const firstReceipt = catalog.receiveStock({
      requestId: randomUUID(), medicineId: medicine.id, batchNumber: 'SALE-COST-1',
      expiryDate: '2035-12-31', packs: 1, looseUnits: 0,
      purchasePricePaisePerPack: 10000, sellingPricePaisePerPack: 25000,
      mrpPaisePerPack: 30000, reason: 'First cost layer',
    });
    const invoice = sales.postSale({
      requestId: randomUUID(), patientId: null, prescriberName: '', prescriberAddress: '',
      paymentMethod: 'CASH', discountPaise: 0, notes: '',
      lines: [{ medicineId: medicine.id, batchId: firstReceipt.batchId, quantityBase: 10 }],
    });
    expect(db.prepare(`
      SELECT inventory_cost_paise FROM sales_invoice_lines WHERE id = ?
    `).pluck().get(invoice.lines[0].id)).toBe(10000);

    catalog.receiveStock({
      requestId: randomUUID(), medicineId: medicine.id, batchNumber: 'SALE-COST-1',
      expiryDate: '2035-12-31', packs: 1, looseUnits: 0,
      purchasePricePaisePerPack: 20000, sellingPricePaisePerPack: 25000,
      mrpPaisePerPack: 30000, reason: 'Replacement cost layer',
    });
    expect(db.prepare(`
      SELECT quantity_on_hand_base, cost_basis_paise_per_pack
      FROM medicine_batches WHERE id = ?
    `).get(firstReceipt.batchId)).toMatchObject({
      quantity_on_hand_base: 10,
      cost_basis_paise_per_pack: 20000,
    });

    returns.postReturn({
      requestId: randomUUID(), invoiceId: invoice.id, refundMethod: 'CASH',
      reason: 'Restore original sale cost',
      lines: [{
        salesInvoiceLineId: invoice.lines[0].id,
        quantityBase: 10,
        disposition: 'SALEABLE',
        reason: '',
      }],
    });
    expect(db.prepare(`
      SELECT quantity_on_hand_base, cost_basis_paise_per_pack,
             ROUND(quantity_on_hand_base * cost_basis_paise_per_pack / 10.0) AS inventory_value_paise
      FROM medicine_batches WHERE id = ?
    `).get(firstReceipt.batchId)).toMatchObject({
      quantity_on_hand_base: 20,
      cost_basis_paise_per_pack: 15000,
      inventory_value_paise: 30000,
    });
  });

  it('splits paid refunds from balance reductions across cumulative sales returns', () => {
    const { catalog, dashboard, patients, reports, returns, sales } = testContext();
    const patient = patients.createPatient({
      fullName: 'Return Settlement Patient', phone: '', ageYears: 40,
      sex: 'NOT_STATED', address: '', notes: '',
    });
    const medicine = addMedicine(catalog);
    const stock = catalog.receiveStock({
      requestId: randomUUID(), medicineId: medicine.id, batchNumber: 'SETTLE-1',
      expiryDate: '2035-12-31', packs: 5, looseUnits: 0,
      purchasePricePaisePerPack: 8000, sellingPricePaisePerPack: 10000,
      mrpPaisePerPack: 10000, reason: '',
    });
    const sale = (quantityBase: number, amountPaidPaise: number | null, patientId: number | null) => sales.postSale({
      requestId: randomUUID(), patientId, prescriberName: '', prescriberAddress: '',
      paymentMethod: amountPaidPaise === null ? 'CASH' as const : 'CREDIT' as const,
      amountPaidPaise, discountPaise: 0, notes: '',
      lines: [{ medicineId: medicine.id, batchId: stock.batchId, quantityBase }],
    });

    const paid = sale(1, null, null);
    const paidReturn = returns.postReturn({
      requestId: randomUUID(), invoiceId: paid.id, refundMethod: 'CASH',
      reason: 'Fully paid return',
      lines: [{ salesInvoiceLineId: paid.lines[0].id, quantityBase: 1, disposition: 'SALEABLE', reason: '' }],
    });
    expect(paidReturn).toMatchObject({
      totalRefundPaise: 1000, externalRefundPaise: 1000, creditReductionPaise: 0,
    });

    const unpaid = sale(2, 0, patient.id);
    const unpaidReturn = returns.postReturn({
      requestId: randomUUID(), invoiceId: unpaid.id, refundMethod: 'CREDIT',
      reason: 'Fully unpaid return',
      lines: [{ salesInvoiceLineId: unpaid.lines[0].id, quantityBase: 1, disposition: 'SALEABLE', reason: '' }],
    });
    expect(unpaidReturn).toMatchObject({
      totalRefundPaise: 1000, externalRefundPaise: 0, creditReductionPaise: 1000,
    });

    const partial = sale(10, 2500, patient.id);
    expect(() => returns.postReturn({
      requestId: randomUUID(), invoiceId: partial.id, refundMethod: 'UPI',
      reason: 'Should clear credit before cash refund',
      lines: [{ salesInvoiceLineId: partial.lines[0].id, quantityBase: 2, disposition: 'SALEABLE', reason: '' }],
    })).toThrow();

    const firstPartial = returns.postReturn({
      requestId: randomUUID(), invoiceId: partial.id, refundMethod: 'CREDIT',
      reason: 'First return clears outstanding credit balance first',
      lines: [{ salesInvoiceLineId: partial.lines[0].id, quantityBase: 2, disposition: 'SALEABLE', reason: '' }],
    });
    expect(firstPartial).toMatchObject({
      totalRefundPaise: 2000, externalRefundPaise: 0, creditReductionPaise: 2000,
    });
    expect(returns.getReturnableInvoice(partial.id).refundablePaidPaise).toBe(2500);

    const crossing = returns.postReturn({
      requestId: randomUUID(), invoiceId: partial.id, refundMethod: 'UPI',
      reason: 'Return clears remaining credit then refunds excess paid amount',
      lines: [{ salesInvoiceLineId: partial.lines[0].id, quantityBase: 6, disposition: 'SALEABLE', reason: '' }],
    });
    expect(crossing).toMatchObject({
      totalRefundPaise: 6000, externalRefundPaise: 500, creditReductionPaise: 5500,
    });
    expect(returns.getReturnableInvoice(partial.id).refundablePaidPaise).toBe(2000);

    const paidPortion = returns.postReturn({
      requestId: randomUUID(), invoiceId: partial.id, refundMethod: 'UPI',
      reason: 'Later return after credit is cleared refunds externally',
      lines: [{ salesInvoiceLineId: partial.lines[0].id, quantityBase: 1, disposition: 'SALEABLE', reason: '' }],
    });
    expect(paidPortion).toMatchObject({
      totalRefundPaise: 1000, externalRefundPaise: 1000, creditReductionPaise: 0,
    });
    expect(patients.listPatients('Return Settlement Patient')[0].outstandingPaise).toBe(1000);
    expect(dashboard.getSummary()).toMatchObject({
      outstandingPaise: 1000,
      todayCollectionsPaise: 1000,
    });

    const report = reports.getOperationalReport(localIsoDate(), localIsoDate());
    expect(report.payments.find((row) => row.method === 'CASH')).toMatchObject({
      salesPaise: 1000, refundsPaise: 1000, netPaise: 0,
    });
    expect(report.payments.find((row) => row.method === 'UPI')).toMatchObject({
      salesPaise: 0, refundsPaise: 1500, netPaise: -1500,
    });
  });

  it('moves stock into and out of quarantine through audited adjustments', () => {
    const { db, catalog, stockAdjustments } = testContext();
    const medicine = addMedicine(catalog);
    const stock = catalog.receiveStock({
      requestId: randomUUID(), medicineId: medicine.id, batchNumber: 'ADJ-1', expiryDate: '2030-12-31',
      packs: 2, looseUnits: 0, purchasePricePaisePerPack: 8000,
      sellingPricePaisePerPack: 9500, mrpPaisePerPack: 10000, reason: '',
    });

    stockAdjustments.postAdjustment({
      requestId: randomUUID(), batchId: stock.batchId, adjustmentType: 'QUARANTINE',
      quantityBase: 4, reason: 'Damaged during shelf inspection',
    });
    stockAdjustments.postAdjustment({
      requestId: randomUUID(), batchId: stock.batchId, adjustmentType: 'RELEASE_QUARANTINE',
      quantityBase: 1, reason: 'Pharmacist confirmed pack is saleable',
    });
    stockAdjustments.postAdjustment({
      requestId: randomUUID(), batchId: stock.batchId, adjustmentType: 'DISPOSE_QUARANTINE',
      quantityBase: 2, reason: 'Approved damaged-stock disposal',
    });
    expect(db.prepare(`
      SELECT quantity_on_hand_base, quarantined_quantity_base
      FROM medicine_batches WHERE id = ?
    `).get(stock.batchId)).toMatchObject({
      quantity_on_hand_base: 17,
      quarantined_quantity_base: 1,
    });
    expect(stockAdjustments.listAdjustments('Paracetamol', 20)).toHaveLength(3);
    expect(() => stockAdjustments.postAdjustment({
      requestId: randomUUID(), batchId: stock.batchId, adjustmentType: 'DISPOSE_QUARANTINE',
      quantityBase: 2, reason: 'Should not be allowed',
    })).toThrow('Only 1 quarantined');
    expect(db.prepare('SELECT COUNT(*) FROM stock_adjustments').pluck().get()).toBe(3);
  });

  it('derives expiry intelligence and operational reports from saved transactions', () => {
    const { catalog, reports, returns, sales } = testContext();
    const medicine = addMedicine(catalog);
    const stock = catalog.receiveStock({
      requestId: randomUUID(), medicineId: medicine.id, batchNumber: 'EXP-20',
      expiryDate: localIsoDaysFromNow(20), packs: 2, looseUnits: 0,
      purchasePricePaisePerPack: 8000, sellingPricePaisePerPack: 9500,
      mrpPaisePerPack: 10000, reason: '',
    });
    const invoice = sales.postSale({
      requestId: randomUUID(), patientId: null, prescriberName: '', prescriberAddress: '',
      paymentMethod: 'CASH', discountPaise: 0, notes: '',
      lines: [{ medicineId: medicine.id, batchId: stock.batchId, quantityBase: 2 }],
    });
    returns.postReturn({
      requestId: randomUUID(), invoiceId: invoice.id, refundMethod: 'CASH',
      reason: 'Sealed unit returned',
      lines: [{
        salesInvoiceLineId: invoice.lines[0].id,
        quantityBase: 1,
        disposition: 'SALEABLE',
        reason: '',
      }],
    });

    const expiry = reports.listExpiry('30', 'EXP-20');
    expect(expiry).toHaveLength(1);
    expect(expiry[0]).toMatchObject({
      batchNumber: 'EXP-20',
      saleableQuantityBase: 19,
      status: 'CRITICAL',
      valueAtRiskPaise: 15200,
    });

    const today = localIsoDate();
    const report = reports.getOperationalReport(today, today);
    expect(report.summary).toMatchObject({
      grossSalesPaise: 1900,
      salesReturnsPaise: 950,
      netSalesPaise: 950,
      billCount: 1,
      returnCount: 1,
      stockValuePaise: 15200,
    });
    expect(report.payments[0]).toMatchObject({
      method: 'CASH',
      salesPaise: 1900,
      refundsPaise: 950,
      netPaise: 950,
    });
    expect(report.movements.map((movement) => movement.movementType))
      .toEqual(expect.arrayContaining(['OPENING_STOCK', 'SALE', 'SALE_RETURN']));
  });

  it('excludes expired physical stock from saleable counts and inventory valuation', () => {
    const { db, catalog, dashboard, reports, sales } = testContext();
    const medicine = addMedicine(catalog);
    const stock = catalog.receiveStock({
      requestId: randomUUID(), medicineId: medicine.id, batchNumber: 'EXPIRED-METRIC-1',
      expiryDate: localIsoDaysFromNow(30), packs: 1, looseUnits: 0,
      purchasePricePaisePerPack: 8000, sellingPricePaisePerPack: 9500,
      mrpPaisePerPack: 10000, reason: '',
    });
    db.prepare("UPDATE medicine_batches SET expiry_date = date('now', 'localtime', '-1 day') WHERE id = ?")
      .run(stock.batchId);

    expect(sales.searchSaleableBatches('EXPIRED-METRIC-1')).toHaveLength(0);
    expect(catalog.listMedicines({ query: medicine.medicineCode, filter: 'ALL' })[0]).toMatchObject({
      id: medicine.id,
      totalQuantityBase: 0,
      activeBatchCount: 0,
      nextExpiryDate: null,
      stockStatus: 'OUT',
    });
    expect(dashboard.getSummary()).toMatchObject({
      batchCount: 0,
      outOfStockCount: 1,
      expiringSoonCount: 0,
      stockValuePaise: 0,
    });

    const report = reports.getOperationalReport(localIsoDate(), localIsoDate());
    expect(report.summary.stockValuePaise).toBe(0);
    expect(report.stock.find((row) => row.medicineId === medicine.id)).toMatchObject({
      saleableQuantityBase: 0,
      stockValuePaise: 0,
      status: 'OUT',
    });
    expect(reports.listExpiry('EXPIRED', 'EXPIRED-METRIC-1')[0]).toMatchObject({
      batchId: stock.batchId,
      saleableQuantityBase: 10,
      valueAtRiskPaise: 8000,
      status: 'EXPIRED',
    });
  });

  it('removes only migration-12 synthetic payments from historical credit invoices', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'madina-migration-test-'));
    temporaryDirectories.push(directory);
    const db = new Database(path.join(directory, 'migration.sqlite3'));
    databases.push(db);
    db.pragma('foreign_keys = ON');
    applyMigrationsThrough(db, 11);

    const insertInvoice = db.prepare(`
      INSERT INTO sales_invoices(
        invoice_number, subtotal_paise, discount_paise, tax_paise, total_paise,
        payment_method, idempotency_key
      ) VALUES (?, 10000, 0, 0, 10000, ?, ?)
    `);
    const cashInvoiceId = Number(insertInvoice.run('LEGACY-CASH', 'CASH', randomUUID()).lastInsertRowid);
    const creditInvoiceId = Number(insertInvoice.run('LEGACY-CREDIT', 'CREDIT', randomUUID()).lastInsertRowid);

    applyMigrationsThrough(db, 15);
    db.prepare(`
      INSERT INTO invoice_payments(
        sales_invoice_id, amount_paise, payment_method, note, idempotency_key
      ) VALUES (?, 2500, 'UPI', 'Real later collection', ?)
    `).run(creditInvoiceId, randomUUID());
    applyMigrationsThrough(db, 16);

    expect(db.prepare(`
      SELECT amount_paise FROM invoice_payments
      WHERE sales_invoice_id = ? AND idempotency_key = ?
    `).pluck().get(cashInvoiceId, `migration-12-invoice-${cashInvoiceId}`)).toBe(10000);
    expect(db.prepare(`
      SELECT COUNT(*) FROM invoice_payments
      WHERE sales_invoice_id = ? AND idempotency_key = ?
    `).pluck().get(creditInvoiceId, `migration-12-invoice-${creditInvoiceId}`)).toBe(0);
    expect(db.prepare(`
      SELECT amount_paise FROM invoice_payments
      WHERE sales_invoice_id = ? AND note = 'Real later collection'
    `).pluck().get(creditInvoiceId)).toBe(2500);

    db.prepare(`
      INSERT INTO sales_returns(
        return_number, sales_invoice_id, refund_method, total_refund_paise,
        reason, idempotency_key
      ) VALUES (?, ?, ?, ?, 'Legacy return', ?)
    `).run('LEGACY-RET-CASH', cashInvoiceId, 'CASH', 2000, randomUUID());
    db.prepare(`
      INSERT INTO sales_returns(
        return_number, sales_invoice_id, refund_method, total_refund_paise,
        reason, idempotency_key
      ) VALUES (?, ?, ?, ?, 'Legacy return', ?)
    `).run('LEGACY-RET-CREDIT', creditInvoiceId, 'CREDIT', 1000, randomUUID());
    applyMigrationsThrough(db, 17);
    expect(db.prepare(`
      SELECT external_refund_paise, credit_reduction_paise
      FROM sales_returns WHERE return_number = 'LEGACY-RET-CASH'
    `).get()).toMatchObject({ external_refund_paise: 2000, credit_reduction_paise: 0 });
    expect(db.prepare(`
      SELECT external_refund_paise, credit_reduction_paise
      FROM sales_returns WHERE return_number = 'LEGACY-RET-CREDIT'
    `).get()).toMatchObject({ external_refund_paise: 0, credit_reduction_paise: 1000 });
  });

  it('repairs historical weighted costs and backfills sale-line cost snapshots', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'madina-cost-migration-test-'));
    temporaryDirectories.push(directory);
    const db = new Database(path.join(directory, 'migration.sqlite3'));
    databases.push(db);
    db.pragma('foreign_keys = ON');
    applyMigrationsThrough(db, 17);

    const catalog = new CatalogService(db);
    const suppliers = new SupplierService(db);
    const purchases = new PurchaseService(db);
    const medicine = addMedicine(catalog);
    const supplier = suppliers.createSupplier({
      name: 'Historical Cost Supplier', drugLicenceNumber: '', gstin: '', phone: '', email: '', address: '',
    });
    const purchase = purchases.postPurchase({
      requestId: randomUUID(), supplierId: supplier.id, supplierInvoiceNumber: 'HIST-COST-PUR-1',
      invoiceDate: localIsoDate(), notes: '',
      lines: [{
        medicineId: medicine.id, batchNumber: 'HIST-COST-1', expiryDate: '2035-12-31',
        expiryPrecision: 'DAY', manufacturingDate: '', purchasedPacks: 1,
        purchasedLooseUnits: 0, freePacks: 1, freeLooseUnits: 0,
        purchasePricePaisePerPack: 10000, sellingPricePaisePerPack: 15000,
        mrpPaisePerPack: 20000, discountPaise: 0, gstBps: 0, cessBps: 0,
        rackLocation: '',
      }],
    });
    const purchaseBatchId = purchase.lines[0].batchId;
    const manualBatch = catalog.receiveStock({
      requestId: randomUUID(), medicineId: medicine.id, batchNumber: 'HIST-MANUAL-1',
      expiryDate: '2035-12-31', packs: 1, looseUnits: 0,
      purchasePricePaisePerPack: 7777, sellingPricePaisePerPack: 10000,
      mrpPaisePerPack: 12000, reason: 'Historical manual stock',
    });
    db.prepare(`
      UPDATE medicine_batches SET cost_basis_paise_per_pack = 123
      WHERE id IN (?, ?)
    `).run(purchaseBatchId, manualBatch.batchId);

    const invoiceId = Number(db.prepare(`
      INSERT INTO sales_invoices(
        invoice_number, subtotal_paise, discount_paise, tax_paise, total_paise,
        payment_method, idempotency_key
      ) VALUES ('HIST-COST-SALE-1', 7500, 0, 0, 7500, 'CASH', ?)
    `).run(randomUUID()).lastInsertRowid);
    const saleLineId = Number(db.prepare(`
      INSERT INTO sales_invoice_lines(
        invoice_id, medicine_id, batch_id, medicine_name_snapshot,
        batch_number_snapshot, expiry_date_snapshot, quantity_base,
        unit_price_paise_per_base, line_subtotal_paise, discount_paise,
        gst_bps, tax_paise, line_total_paise
      ) VALUES (?, ?, ?, 'Paracetamol 500 mg', 'HIST-COST-1', '2035-12-31',
                5, 1500, 7500, 0, 0, 0, 7500)
    `).run(invoiceId, medicine.id, purchaseBatchId).lastInsertRowid);

    applyMigrationsThrough(db, 18);
    expect(db.prepare(`
      SELECT cost_basis_paise_per_pack FROM medicine_batches WHERE id = ?
    `).pluck().get(purchaseBatchId)).toBe(5000);
    expect(db.prepare(`
      SELECT cost_basis_paise_per_pack FROM medicine_batches WHERE id = ?
    `).pluck().get(manualBatch.batchId)).toBe(7777);

    applyMigrationsThrough(db, 19);
    expect(db.prepare(`
      SELECT inventory_cost_paise FROM sales_invoice_lines WHERE id = ?
    `).pluck().get(saleLineId)).toBe(2500);
  });

  it('chronologically replays interleaved inventory costs while skipping manual batches', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'madina-cost-replay-test-'));
    temporaryDirectories.push(directory);
    const db = new Database(path.join(directory, 'migration.sqlite3'));
    databases.push(db);
    db.pragma('foreign_keys = ON');
    applyMigrationsThrough(db, 22);

    const catalog = new CatalogService(db);
    const purchases = new PurchaseService(db);
    const purchaseReturns = new PurchaseReturnService(db);
    const returns = new ReturnService(db);
    const sales = new SalesService(db);
    const suppliers = new SupplierService(db);
    const medicine = addMedicine(catalog);
    const supplier = suppliers.createSupplier({
      name: 'Replay Cost Supplier', drugLicenceNumber: '', gstin: '', phone: '', email: '', address: '',
    });
    const purchase = (
      invoiceNumber: string,
      batchNumber: string,
      purchasePricePaisePerPack: number,
      freePacks = 0,
    ) => purchases.postPurchase({
      requestId: randomUUID(), supplierId: supplier.id, supplierInvoiceNumber: invoiceNumber,
      invoiceDate: localIsoDate(), notes: '',
      lines: [{
        medicineId: medicine.id, batchNumber, expiryDate: '2035-12-31',
        expiryPrecision: 'DAY', manufacturingDate: '', purchasedPacks: 1,
        purchasedLooseUnits: 0, freePacks, freeLooseUnits: 0,
        purchasePricePaisePerPack, sellingPricePaisePerPack: 25000,
        mrpPaisePerPack: 30000, discountPaise: 0, gstBps: 0, cessBps: 0,
        rackLocation: '',
      }],
    });

    const first = purchase('REPLAY-PUR-1', 'REPLAY-SALES-RETURN', 10000);
    const firstBatchId = first.lines[0].batchId;
    const firstSale = sales.postSale({
      requestId: randomUUID(), patientId: null, prescriberName: '', prescriberAddress: '',
      paymentMethod: 'CASH', discountPaise: 0, notes: '',
      lines: [{ medicineId: medicine.id, batchId: firstBatchId, quantityBase: 9 }],
    });
    purchase('REPLAY-PUR-2', 'REPLAY-SALES-RETURN', 20000);
    expect(db.prepare(`
      SELECT quantity_on_hand_base, cost_basis_paise_per_pack
      FROM medicine_batches WHERE id = ?
    `).get(firstBatchId)).toMatchObject({
      quantity_on_hand_base: 11,
      cost_basis_paise_per_pack: 19091,
    });
    expect(db.prepare('SELECT inventory_cost_paise FROM sales_invoice_lines WHERE id = ?')
      .pluck().get(firstSale.lines[0].id)).toBe(9000);
    returns.postReturn({
      requestId: randomUUID(), invoiceId: firstSale.id, refundMethod: 'CASH',
      reason: 'Historical sale return for replay',
      lines: [{
        salesInvoiceLineId: firstSale.lines[0].id,
        quantityBase: 5,
        disposition: 'SALEABLE',
        reason: '',
      }],
    });
    expect(db.prepare(`
      SELECT quantity_on_hand_base, cost_basis_paise_per_pack
      FROM medicine_batches WHERE id = ?
    `).get(firstBatchId)).toMatchObject({
      quantity_on_hand_base: 16,
      cost_basis_paise_per_pack: 16250,
    });

    const freePurchase = purchase('REPLAY-FREE-1', 'REPLAY-PURCHASE-RETURN', 10000, 1);
    const freeBatchId = freePurchase.lines[0].batchId;
    const freeSale = sales.postSale({
      requestId: randomUUID(), patientId: null, prescriberName: '', prescriberAddress: '',
      paymentMethod: 'CASH', discountPaise: 0, notes: '',
      lines: [{ medicineId: medicine.id, batchId: freeBatchId, quantityBase: 15 }],
    });
    const higherPurchase = purchase('REPLAY-FREE-2', 'REPLAY-PURCHASE-RETURN', 20000);
    const supplierReturn = purchaseReturns.postReturn({
      requestId: randomUUID(), purchaseId: higherPurchase.id, settlementMethod: 'CREDIT_NOTE',
      supplierCreditNoteNumber: 'REPLAY-CN-1', reason: 'Historical supplier return for replay',
      lines: [{
        purchaseInvoiceLineId: higherPurchase.lines[0].id,
        paidQuantityBase: 5,
        freeQuantityBase: 0,
        stockSource: 'SALEABLE',
      }],
    });
    expect(db.prepare(`
      SELECT quantity_on_hand_base, cost_basis_paise_per_pack
      FROM medicine_batches WHERE id = ?
    `).get(freeBatchId)).toMatchObject({
      quantity_on_hand_base: 10,
      cost_basis_paise_per_pack: 15000,
    });

    const manualBatch = catalog.receiveStock({
      requestId: randomUUID(), medicineId: medicine.id, batchNumber: 'REPLAY-MANUAL-SKIP',
      expiryDate: '2035-12-31', packs: 1, looseUnits: 0,
      purchasePricePaisePerPack: 7000, sellingPricePaisePerPack: 9000,
      mrpPaisePerPack: 10000, reason: 'Unrecoverable manual receipt',
    });

    // Recreate the path-dependent v18/v19 result that v23 must supersede.
    db.prepare('UPDATE medicine_batches SET cost_basis_paise_per_pack = 15000 WHERE id = ?')
      .run(firstBatchId);
    db.prepare('UPDATE sales_invoice_lines SET inventory_cost_paise = 13500 WHERE id = ?')
      .run(firstSale.lines[0].id);
    db.prepare('UPDATE medicine_batches SET cost_basis_paise_per_pack = 8000 WHERE id = ?')
      .run(freeBatchId);
    db.prepare('UPDATE sales_invoice_lines SET inventory_cost_paise = 12000 WHERE id = ?')
      .run(freeSale.lines[0].id);
    db.prepare('UPDATE medicine_batches SET cost_basis_paise_per_pack = 4321 WHERE id = ?')
      .run(manualBatch.batchId);

    applyMigrationsThrough(db, 23);

    expect(db.prepare(`
      SELECT quantity_on_hand_base, cost_basis_paise_per_pack
      FROM medicine_batches WHERE id = ?
    `).get(firstBatchId)).toMatchObject({
      quantity_on_hand_base: 16,
      cost_basis_paise_per_pack: 16250,
    });
    expect(db.prepare('SELECT inventory_cost_paise FROM sales_invoice_lines WHERE id = ?')
      .pluck().get(firstSale.lines[0].id)).toBe(9000);
    expect(db.prepare(`
      SELECT quantity_on_hand_base, cost_basis_paise_per_pack
      FROM medicine_batches WHERE id = ?
    `).get(freeBatchId)).toMatchObject({
      quantity_on_hand_base: 10,
      cost_basis_paise_per_pack: 15000,
    });
    expect(db.prepare('SELECT inventory_cost_paise FROM sales_invoice_lines WHERE id = ?')
      .pluck().get(freeSale.lines[0].id)).toBe(7500);
    expect(db.prepare('SELECT cost_basis_paise_per_pack FROM medicine_batches WHERE id = ?')
      .pluck().get(manualBatch.batchId)).toBe(4321);

    const monetarySnapshot = db.prepare(`
      SELECT total_return_paise, taxable_return_paise, cgst_return_paise,
             sgst_return_paise, utgst_return_paise, igst_return_paise,
             cess_return_paise
      FROM purchase_returns WHERE id = ?
    `).get(supplierReturn.id);
    db.prepare('UPDATE medicine_batches SET cost_basis_paise_per_pack = 0 WHERE id = ?')
      .run(freeBatchId);
    db.prepare('UPDATE sales_invoice_lines SET inventory_cost_paise = 1 WHERE id = ?')
      .run(freeSale.lines[0].id);

    applyMigrationsThrough(db, 25);

    expect(db.prepare(`
      SELECT quantity_on_hand_base, cost_basis_paise_per_pack
      FROM medicine_batches WHERE id = ?
    `).get(freeBatchId)).toMatchObject({
      quantity_on_hand_base: 10,
      cost_basis_paise_per_pack: 15000,
    });
    expect(db.prepare('SELECT inventory_cost_paise FROM sales_invoice_lines WHERE id = ?')
      .pluck().get(freeSale.lines[0].id)).toBe(7500);
    expect(db.prepare(`
      SELECT total_return_paise, taxable_return_paise, cgst_return_paise,
             sgst_return_paise, utgst_return_paise, igst_return_paise,
             cess_return_paise
      FROM purchase_returns WHERE id = ?
    `).get(supplierReturn.id)).toEqual(monetarySnapshot);
    expect(db.prepare('SELECT cost_basis_paise_per_pack FROM medicine_batches WHERE id = ?')
      .pluck().get(manualBatch.batchId)).toBe(4321);
  });

  it('repairs only purchase quarantine snapshots whose complete movement chain reconciles', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'madina-quarantine-repair-test-'));
    temporaryDirectories.push(directory);
    const db = new Database(path.join(directory, 'migration.sqlite3'));
    databases.push(db);
    db.pragma('foreign_keys = ON');
    applyMigrationsThrough(db, 24);

    const catalog = new CatalogService(db);
    const purchases = new PurchaseService(db);
    const stockAdjustments = new StockAdjustmentService(db);
    const suppliers = new SupplierService(db);
    const medicine = addMedicine(catalog);
    const supplier = suppliers.createSupplier({
      name: 'Quarantine Snapshot Supplier', drugLicenceNumber: '', gstin: '',
      phone: '', email: '', address: '',
    });
    const post = (invoiceNumber: string, batchNumber: string) => purchases.postPurchase({
      requestId: randomUUID(), supplierId: supplier.id, supplierInvoiceNumber: invoiceNumber,
      invoiceDate: localIsoDate(), notes: '',
      lines: [{
        medicineId: medicine.id, batchNumber, expiryDate: '2035-12-31',
        expiryPrecision: 'DAY', manufacturingDate: '', purchasedPacks: 1,
        purchasedLooseUnits: 0, freePacks: 0, freeLooseUnits: 0,
        purchasePricePaisePerPack: 8000, sellingPricePaisePerPack: 9500,
        mrpPaisePerPack: 10_000, discountPaise: 0, gstBps: 0, cessBps: 0,
        rackLocation: '',
      }],
    });
    const makeHistory = (prefix: string) => {
      const first = post(`${prefix}-1`, prefix);
      const batchId = first.lines[0].batchId;
      stockAdjustments.postAdjustment({
        requestId: randomUUID(), batchId, adjustmentType: 'QUARANTINE',
        quantityBase: 3, reason: 'Historical quarantine before another receipt',
      });
      const second = post(`${prefix}-2`, prefix);
      const release = stockAdjustments.postAdjustment({
        requestId: randomUUID(), batchId, adjustmentType: 'RELEASE_QUARANTINE',
        quantityBase: 1, reason: 'Historical quarantine release after receipt',
      });
      const purchaseMovementId = db.prepare(`
        SELECT id FROM stock_movements
        WHERE batch_id = ? AND movement_type = 'PURCHASE'
          AND reference_type = 'PURCHASE_INVOICE' AND reference_id = ?
      `).pluck().get(batchId, String(second.id)) as string;
      return { batchId, purchaseMovementId, releaseId: release.id };
    };

    const reconciled = makeHistory('Q-SNAPSHOT-GOOD');
    const broken = makeHistory('Q-SNAPSHOT-BROKEN');
    db.prepare(`
      UPDATE stock_movements SET quarantine_balance_after_base = 0 WHERE id = ?
    `).run(reconciled.purchaseMovementId);
    db.prepare(`
      UPDATE stock_movements SET quarantine_balance_after_base = 0 WHERE id = ?
    `).run(broken.purchaseMovementId);
    db.prepare(`
      UPDATE stock_movements SET quarantine_balance_after_base = 0
      WHERE batch_id = ? AND reference_type = 'STOCK_ADJUSTMENT' AND reference_id = ?
    `).run(broken.batchId, String(broken.releaseId));

    applyMigrationsThrough(db, 25);

    expect(db.prepare(`
      SELECT quarantine_balance_after_base FROM stock_movements WHERE id = ?
    `).pluck().get(reconciled.purchaseMovementId)).toBe(3);
    expect(db.prepare(`
      SELECT quarantine_balance_after_base FROM stock_movements WHERE id = ?
    `).pluck().get(broken.purchaseMovementId)).toBe(0);
    expect(db.prepare(`
      SELECT quarantine_balance_after_base FROM stock_movements
      WHERE batch_id = ? AND reference_type = 'STOCK_ADJUSTMENT' AND reference_id = ?
    `).pluck().get(broken.batchId, String(broken.releaseId))).toBe(0);
    expect(db.prepare(`
      SELECT quantity_on_hand_base, quarantined_quantity_base
      FROM medicine_batches WHERE id IN (?, ?) ORDER BY id
    `).all(reconciled.batchId, broken.batchId)).toEqual([
      { quantity_on_hand_base: 18, quarantined_quantity_base: 2 },
      { quantity_on_hand_base: 18, quarantined_quantity_base: 2 },
    ]);
  });

  it('recovers a provable last paid rate while skipping manual and broken purchase streams', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'madina-paid-rate-repair-test-'));
    temporaryDirectories.push(directory);
    const db = new Database(path.join(directory, 'migration.sqlite3'));
    databases.push(db);
    db.pragma('foreign_keys = ON');
    applyMigrationsThrough(db, 24);

    const catalog = new CatalogService(db);
    const purchases = new PurchaseService(db);
    const suppliers = new SupplierService(db);
    const medicine = addMedicine(catalog);
    const supplier = suppliers.createSupplier({
      name: 'Paid Rate Repair Supplier', drugLicenceNumber: '', gstin: '',
      phone: '', email: '', address: '',
    });
    const post = (
      invoiceNumber: string,
      batchNumber: string,
      purchasePricePaisePerPack: number,
      paidPacks: number,
      freePacks: number,
    ) => purchases.postPurchase({
      requestId: randomUUID(), supplierId: supplier.id, supplierInvoiceNumber: invoiceNumber,
      invoiceDate: localIsoDate(), notes: '',
      lines: [{
        medicineId: medicine.id, batchNumber, expiryDate: '2035-12-31',
        expiryPrecision: 'DAY', manufacturingDate: '', purchasedPacks: paidPacks,
        purchasedLooseUnits: 0, freePacks, freeLooseUnits: 0,
        purchasePricePaisePerPack, sellingPricePaisePerPack: 11_000,
        mrpPaisePerPack: 12_000, discountPaise: 0, gstBps: 0, cessBps: 0,
        rackLocation: '',
      }],
    });
    const makePaidThenFree = (prefix: string, paidRate: number) => {
      const paid = post(`${prefix}-PAID`, prefix, paidRate, 1, 0);
      const free = post(`${prefix}-FREE`, prefix, 0, 0, 1);
      return { paid, free, batchId: paid.lines[0].batchId };
    };

    const recoverable = makePaidThenFree('RATE-RECOVERABLE', 8000);
    const manual = makePaidThenFree('RATE-MANUAL', 9000);
    catalog.receiveStock({
      requestId: randomUUID(), medicineId: medicine.id, batchNumber: 'RATE-MANUAL',
      expiryDate: '2035-12-31', packs: 1, looseUnits: 0,
      purchasePricePaisePerPack: 7000, sellingPricePaisePerPack: 11_000,
      mrpPaisePerPack: 12_000, reason: 'Ambiguous manual receipt after supplier history',
    });
    const broken = makePaidThenFree('RATE-BROKEN', 10_000);

    db.prepare(`
      UPDATE medicine_batches SET purchase_price_paise_per_pack = 0
      WHERE id IN (?, ?, ?)
    `).run(recoverable.batchId, manual.batchId, broken.batchId);
    db.prepare(`
      UPDATE stock_movements SET reference_id = '999999'
      WHERE batch_id = ? AND movement_type = 'PURCHASE'
        AND reference_type = 'PURCHASE_INVOICE' AND reference_id = ?
    `).run(broken.batchId, String(broken.free.id));

    // Reproduce a historical pre-registration invoice whose tax was real but
    // could not be allocated to GST components. The repair must not invent them.
    db.prepare(`
      UPDATE purchase_invoices
      SET tax_paise = 400, total_paise = 8400,
          gst_supply_type_snapshot = 'NONE', cgst_paise = 0, sgst_paise = 0,
          utgst_paise = 0, igst_paise = 0, cess_paise = 0,
          itc_eligible_snapshot = 0
      WHERE id = ?
    `).run(recoverable.paid.id);
    db.prepare(`
      UPDATE purchase_invoice_lines
      SET gst_bps = 500, tax_paise = 400, line_total_paise = 8400,
          inventory_cost_paise = 8400, cgst_paise = 0, sgst_paise = 0,
          utgst_paise = 0, igst_paise = 0, cess_paise = 0
      WHERE id = ?
    `).run(recoverable.paid.lines[0].id);
    const historicalTaxSnapshot = db.prepare(`
      SELECT tax_paise, total_paise, gst_supply_type_snapshot, cgst_paise,
             sgst_paise, utgst_paise, igst_paise, cess_paise,
             itc_eligible_snapshot
      FROM purchase_invoices WHERE id = ?
    `).get(recoverable.paid.id);

    applyMigrationsThrough(db, 25);

    expect(db.prepare(`
      SELECT id, purchase_price_paise_per_pack FROM medicine_batches
      WHERE id IN (?, ?, ?) ORDER BY id
    `).all(recoverable.batchId, manual.batchId, broken.batchId)).toEqual([
      { id: recoverable.batchId, purchase_price_paise_per_pack: 8000 },
      { id: manual.batchId, purchase_price_paise_per_pack: 0 },
      { id: broken.batchId, purchase_price_paise_per_pack: 0 },
    ]);
    expect(db.prepare(`
      SELECT tax_paise, total_paise, gst_supply_type_snapshot, cgst_paise,
             sgst_paise, utgst_paise, igst_paise, cess_paise,
             itc_eligible_snapshot
      FROM purchase_invoices WHERE id = ?
    `).get(recoverable.paid.id)).toEqual(historicalTaxSnapshot);
  });

  it('repairs linked GST profiles and historical non-taxable snapshots in forward migrations', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'madina-gst-migration-test-'));
    temporaryDirectories.push(directory);
    const db = new Database(path.join(directory, 'migration.sqlite3'));
    databases.push(db);
    db.pragma('foreign_keys = ON');
    applyMigrationsThrough(db, 19);

    const catalog = new CatalogService(db);
    const medicine = addMedicine(catalog);
    const activeProfileId = db.prepare("SELECT id FROM gst_tax_profiles WHERE code = 'GST-5'")
      .pluck().get() as number;
    const inactiveProfileId = Number(db.prepare(`
      INSERT INTO gst_tax_profiles(
        code, name, tax_category, gst_bps, cess_bps, is_active, sort_order
      ) VALUES ('LEGACY-INACTIVE', 'Legacy inactive profile', 'TAXABLE', 1800, 0, 0, 999)
    `).run().lastInsertRowid);
    const inactiveMedicine = catalog.createMedicine({
      name: 'Inactive Profile Medicine', genericName: '', manufacturer: '', strength: '10 mg',
      dosageForm: 'Tablet', scheduleCategory: 'GENERAL', baseUnit: 'Tablet', packLabel: 'Strip',
      unitsPerPack: 10, barcode: '', hsnCode: '', defaultGstBps: 1800,
      gstTaxCategory: 'TAXABLE', gstCessBps: 0, gstTaxProfileId: null,
      reorderLevelBase: 0, rackLocation: '',
    });
    db.prepare(`
      UPDATE medicines
      SET gst_tax_profile_id = ?, gst_tax_category = 'TAXABLE',
          default_gst_bps = 1800, gst_cess_bps = 100
      WHERE id = ?
    `).run(activeProfileId, medicine.id);
    db.prepare('UPDATE medicines SET gst_tax_profile_id = ? WHERE id = ?')
      .run(inactiveProfileId, inactiveMedicine.id);

    applyMigrationsThrough(db, 20);
    expect(db.prepare(`
      SELECT gst_tax_profile_id, gst_tax_category, default_gst_bps, gst_cess_bps
      FROM medicines WHERE id = ?
    `).get(medicine.id)).toMatchObject({
      gst_tax_profile_id: activeProfileId,
      gst_tax_category: 'TAXABLE',
      default_gst_bps: 500,
      gst_cess_bps: 0,
    });
    expect(db.prepare(`
      SELECT gst_tax_profile_id, default_gst_bps FROM medicines WHERE id = ?
    `).get(inactiveMedicine.id)).toMatchObject({
      gst_tax_profile_id: null,
      default_gst_bps: 1800,
    });

    const exemptMedicine = catalog.createMedicine({
      name: 'Historical Exempt Medicine', genericName: '', manufacturer: '', strength: '10 mg',
      dosageForm: 'Tablet', scheduleCategory: 'GENERAL', baseUnit: 'Tablet', packLabel: 'Strip',
      unitsPerPack: 10, barcode: '', hsnCode: '3004', defaultGstBps: 0,
      gstTaxCategory: 'EXEMPT', gstCessBps: 0, gstTaxProfileId: null,
      reorderLevelBase: 0, rackLocation: '',
    });
    const stock = catalog.receiveStock({
      requestId: randomUUID(), medicineId: exemptMedicine.id, batchNumber: 'LEGACY-EXEMPT-1',
      expiryDate: '2035-12-31', packs: 1, looseUnits: 0,
      purchasePricePaisePerPack: 8000, sellingPricePaisePerPack: 10000,
      mrpPaisePerPack: 10000, reason: '',
    });
    const settings = new SettingsService(db);
    settings.saveSettings({
      ...settings.getSettings(), storeAddress: 'Main Road, Mumbai', gstEnabled: true,
      gstin: '27AAPFU0939F1ZV', gstRegisteredName: 'Madina Medical', gstStateCode: '27',
      gstDefaultPlaceOfSupplyCode: '27', gstPriceBasis: 'EXCLUSIVE',
    });
    const sales = new SalesService(db);
    const invoice = sales.postSale({
      requestId: randomUUID(), patientId: null, prescriberName: '', prescriberAddress: '',
      placeOfSupplyStateCode: '27', paymentMethod: 'CASH', discountPaise: 0, notes: '',
      lines: [{ medicineId: exemptMedicine.id, batchId: stock.batchId, quantityBase: 10 }],
    });
    const salesReturn = new ReturnService(db).postReturn({
      requestId: randomUUID(), invoiceId: invoice.id, refundMethod: 'CASH',
      reason: 'Historical exempt return',
      lines: [{
        salesInvoiceLineId: invoice.lines[0].id, quantityBase: 5,
        disposition: 'SALEABLE', reason: '',
      }],
    });
    db.prepare('UPDATE sales_invoice_lines SET taxable_paise = line_total_paise WHERE id = ?')
      .run(invoice.lines[0].id);
    db.prepare('UPDATE sales_invoices SET taxable_paise = total_paise WHERE id = ?').run(invoice.id);
    db.prepare('UPDATE sales_return_lines SET taxable_refund_paise = refund_paise WHERE sales_return_id = ?')
      .run(salesReturn.id);
    db.prepare('UPDATE sales_returns SET taxable_refund_paise = total_refund_paise WHERE id = ?')
      .run(salesReturn.id);

    applyMigrationsThrough(db, 21);
    expect(db.prepare('SELECT taxable_paise FROM sales_invoice_lines WHERE id = ?')
      .pluck().get(invoice.lines[0].id)).toBe(0);
    expect(db.prepare('SELECT taxable_paise FROM sales_invoices WHERE id = ?')
      .pluck().get(invoice.id)).toBe(0);
    expect(db.prepare('SELECT taxable_refund_paise FROM sales_return_lines WHERE sales_return_id = ?')
      .pluck().get(salesReturn.id)).toBe(0);
    expect(db.prepare('SELECT taxable_refund_paise FROM sales_returns WHERE id = ?')
      .pluck().get(salesReturn.id)).toBe(0);

    db.prepare(`
      INSERT INTO medicine_batches(
        medicine_id, batch_number, expiry_date, purchase_price_paise_per_pack,
        selling_price_paise_per_pack, mrp_paise_per_pack, quantity_on_hand_base
      ) VALUES (?, 'legacy-exempt-1', '2035-12-31', 8000, 10000, 10000, 1)
    `).run(exemptMedicine.id);
    applyMigrationsThrough(db, 22);
    const canonicalBatches = db.prepare(`
      SELECT batch_number FROM medicine_batches
      WHERE medicine_id = ? ORDER BY id
    `).pluck().all(exemptMedicine.id) as string[];
    expect(canonicalBatches[0]).toBe('LEGACY-EXEMPT-1');
    expect(canonicalBatches[1]).toMatch(/^LEGACY-EXEMPT-1-DUP-/);
    expect(db.prepare(`
      SELECT COUNT(*) FROM sqlite_master
      WHERE type = 'index' AND name = 'idx_batches_medicine_number_nocase'
    `).pluck().get()).toBe(1);
    expect(() => db.prepare(`
      INSERT INTO medicine_batches(
        medicine_id, batch_number, expiry_date, purchase_price_paise_per_pack,
        selling_price_paise_per_pack, mrp_paise_per_pack, quantity_on_hand_base
      ) VALUES (?, 'legacy-exempt-1', '2035-12-31', 8000, 10000, 10000, 1)
    `).run(exemptMedicine.id)).toThrow('batch number must be trimmed and uppercase');
  });

  it('rolls back an invoice when stock is insufficient', () => {
    const { db, catalog, sales } = testContext();
    const medicine = addMedicine(catalog);
    const stock = catalog.receiveStock({
      requestId: randomUUID(), medicineId: medicine.id, batchNumber: 'LOW-1', expiryDate: '2030-12-31',
      packs: 1, looseUnits: 0, purchasePricePaisePerPack: 8000,
      sellingPricePaisePerPack: 9500, mrpPaisePerPack: 10000, reason: '',
    });
    expect(() => sales.postSale({
      requestId: randomUUID(), patientId: null, prescriberName: '', prescriberAddress: '',
      paymentMethod: 'UPI', discountPaise: 0, notes: '',
      lines: [{ medicineId: medicine.id, batchId: stock.batchId, quantityBase: 11 }],
    })).toThrow('Only 10 base units');
    expect(db.prepare('SELECT COUNT(*) FROM sales_invoices').pluck().get()).toBe(0);
    expect(db.prepare('SELECT quantity_on_hand_base FROM medicine_batches WHERE id = ?').pluck().get(stock.batchId)).toBe(10);
  });

  it('rejects a stale quoted bill total without changing invoice or stock data', () => {
    const { db, catalog, sales } = testContext();
    const medicine = addMedicine(catalog);
    const stock = catalog.receiveStock({
      requestId: randomUUID(), medicineId: medicine.id, batchNumber: 'STALE-QUOTE-1',
      expiryDate: '2035-12-31', packs: 1, looseUnits: 0,
      purchasePricePaisePerPack: 8000, sellingPricePaisePerPack: 9500,
      mrpPaisePerPack: 12000, reason: '',
    });
    db.prepare('UPDATE medicine_batches SET selling_price_paise_per_pack = 10000 WHERE id = ?')
      .run(stock.batchId);

    expect(() => sales.postSale({
      requestId: randomUUID(), patientId: null, prescriberName: '', prescriberAddress: '',
      paymentMethod: 'CASH', expectedTotalPaise: 9500, discountPaise: 0, notes: '',
      lines: [{ medicineId: medicine.id, batchId: stock.batchId, quantityBase: 10 }],
    })).toThrow('bill total changed');
    expect(db.prepare('SELECT COUNT(*) FROM sales_invoices').pluck().get()).toBe(0);
    expect(db.prepare('SELECT quantity_on_hand_base FROM medicine_batches WHERE id = ?')
      .pluck().get(stock.batchId)).toBe(10);
  });

  it('enforces Schedule H1 patient and prescriber records', () => {
    const { catalog, patients, sales } = testContext();
    const medicine = catalog.createMedicine({
      name: 'Restricted medicine', genericName: '', manufacturer: '', strength: '10 mg',
      dosageForm: 'Tablet', scheduleCategory: 'H1', baseUnit: 'Tablet', packLabel: 'Strip',
      unitsPerPack: 10, barcode: '', hsnCode: '', reorderLevelBase: 0, rackLocation: '',
    });
    const stock = catalog.receiveStock({
      requestId: randomUUID(), medicineId: medicine.id, batchNumber: 'H1-1', expiryDate: '2030-12-31',
      packs: 1, looseUnits: 0, purchasePricePaisePerPack: 10000,
      sellingPricePaisePerPack: 12000, mrpPaisePerPack: 13000, reason: '',
    });
    const baseSale = {
      requestId: randomUUID(), patientId: null, prescriberName: 'Dr Test', prescriberAddress: '',
      paymentMethod: 'CASH' as const, discountPaise: 0, notes: '',
      lines: [{ medicineId: medicine.id, batchId: stock.batchId, quantityBase: 1 }],
    };
    expect(() => sales.postSale(baseSale)).toThrow('Schedule H1 sales require');

    const patient = patients.createPatient({
      fullName: 'Record Patient', phone: '', ageYears: 30, sex: 'NOT_STATED', address: '', notes: '',
    });
    const invoice = sales.postSale({
      ...baseSale,
      requestId: randomUUID(),
      patientId: patient.id,
      prescriberAddress: 'Clinic Road',
    });
    expect(invoice.patientName).toBe('Record Patient');
    expect(invoice.prescriberAddress).toBe('Clinic Road');
  });

  it('marks Schedule X search results as restricted and still blocks direct posting', () => {
    const { catalog, sales } = testContext();
    const medicine = catalog.createMedicine({
      name: 'Schedule X medicine', genericName: '', manufacturer: '', strength: '10 mg',
      dosageForm: 'Tablet', scheduleCategory: 'X', baseUnit: 'Tablet', packLabel: 'Strip',
      unitsPerPack: 10, barcode: '', hsnCode: '', reorderLevelBase: 0, rackLocation: '',
    });
    const stock = catalog.receiveStock({
      requestId: randomUUID(), medicineId: medicine.id, batchNumber: 'X-1', expiryDate: '2030-12-31',
      packs: 1, looseUnits: 0, purchasePricePaisePerPack: 10000,
      sellingPricePaisePerPack: 12000, mrpPaisePerPack: 13000, reason: '',
    });

    expect(sales.searchSaleableBatches('Schedule X medicine')[0]).toMatchObject({
      medicineId: medicine.id,
      billingRestrictedReason: expect.stringContaining('Schedule X billing'),
    });
    expect(() => sales.postSale({
      requestId: randomUUID(), patientId: null, prescriberName: '', prescriberAddress: '',
      paymentMethod: 'CASH', discountPaise: 0, notes: '',
      lines: [{ medicineId: medicine.id, batchId: stock.batchId, quantityBase: 1 }],
    })).toThrow('Schedule X sales require');
  });

  it('renders escaped, offline invoice HTML', () => {
    const { catalog, sales } = testContext();
    const medicine = addMedicine(catalog);
    const stock = catalog.receiveStock({
      requestId: randomUUID(), medicineId: medicine.id, batchNumber: 'PRINT-1', expiryDate: '2030-12-31',
      packs: 1, looseUnits: 0, purchasePricePaisePerPack: 8000,
      sellingPricePaisePerPack: 9500, mrpPaisePerPack: 10000, reason: '',
    });
    const invoice = sales.postSale({
      requestId: randomUUID(), patientId: null, prescriberName: '', prescriberAddress: '',
      paymentMethod: 'CARD', discountPaise: 0, notes: '<script>alert(1)</script>',
      lines: [{ medicineId: medicine.id, batchId: stock.batchId, quantityBase: 10 }],
    });
    const html = renderInvoiceHtml(invoice);
    expect(html).toContain(invoice.invoiceNumber);
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).not.toMatch(/https?:\/\//);
  });

  it('keeps weighted-average cost rounding exact, restores cost on ADD_SALEABLE, preserves quarantine balance, and blocks batch price/MRP drift', () => {
    const { db, catalog, dashboard, purchases, purchaseReturns, sales, stockAdjustments, suppliers } = testContext();
    const supplier = suppliers.createSupplier({
      name: 'Batch Integrity Supplier', gstin: '', drugLicenceNumber: '', phone: '', email: '', address: '',
    });
    const medicine = catalog.createMedicine({
      name: 'Exact Cost Med', genericName: 'Test', manufacturer: 'Lab', strength: '50 mg',
      dosageForm: 'Tablet', scheduleCategory: 'GENERAL', baseUnit: 'Tablet', packLabel: 'Pack',
      unitsPerPack: 3, barcode: '8905556667778', hsnCode: '', reorderLevelBase: 0, rackLocation: '',
    });
    const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10);

    const p1 = purchases.postPurchase({
      requestId: randomUUID(), supplierId: supplier.id, supplierInvoiceNumber: 'WAC-1', invoiceDate: today, notes: '',
      lines: [{
        medicineId: medicine.id, batchNumber: 'WAC-B1', expiryDate: '2030-12-31',
        expiryPrecision: 'DAY', manufacturingDate: '', purchasedPacks: 1, purchasedLooseUnits: 0,
        freePacks: 0, freeLooseUnits: 0, purchasePricePaisePerPack: 100,
        sellingPricePaisePerPack: 150, mrpPaisePerPack: 200, discountPaise: 0, gstBps: 0, cessBps: 0, rackLocation: '',
      }],
    });
    const p2 = purchases.postPurchase({
      requestId: randomUUID(), supplierId: supplier.id, supplierInvoiceNumber: 'WAC-2', invoiceDate: today, notes: '',
      lines: [{
        medicineId: medicine.id, batchNumber: 'WAC-B1', expiryDate: '2030-12-31',
        expiryPrecision: 'DAY', manufacturingDate: '', purchasedPacks: 1, purchasedLooseUnits: 0,
        freePacks: 0, freeLooseUnits: 0, purchasePricePaisePerPack: 101,
        sellingPricePaisePerPack: 150, mrpPaisePerPack: 200, discountPaise: 0, gstBps: 0, cessBps: 0, rackLocation: '',
      }],
    });
    const batchId = p1.lines[0].batchId;
    const costBasisAfterTwo = db.prepare('SELECT cost_basis_paise_per_pack FROM medicine_batches WHERE id = ?').pluck().get(batchId) as number;
    // (100 + 101) / 2 = 100.5 -> Math.round = 101 (old unit-level double rounding yielded 102)
    expect(costBasisAfterTwo).toBe(101);

    // Repeat paid purchase or manual receiveStock with changed selling price or MRP is rejected while stock > 0
    expect(() => purchases.postPurchase({
      requestId: randomUUID(), supplierId: supplier.id, supplierInvoiceNumber: 'WAC-DRIFT', invoiceDate: today, notes: '',
      lines: [{
        medicineId: medicine.id, batchNumber: 'WAC-B1', expiryDate: '2030-12-31',
        expiryPrecision: 'DAY', manufacturingDate: '', purchasedPacks: 1, purchasedLooseUnits: 0,
        freePacks: 0, freeLooseUnits: 0, purchasePricePaisePerPack: 101,
        sellingPricePaisePerPack: 160, mrpPaisePerPack: 200, discountPaise: 0, gstBps: 0, cessBps: 0, rackLocation: '',
      }],
    })).toThrow(/different selling price/i);

    expect(() => catalog.receiveStock({
      requestId: randomUUID(), medicineId: medicine.id, batchNumber: 'WAC-B1', expiryDate: '2030-12-31',
      packs: 1, looseUnits: 0, purchasePricePaisePerPack: 101, sellingPricePaisePerPack: 150, mrpPaisePerPack: 220, reason: '',
    })).toThrow(/different selling price/i);

    // Free-only repeat receipt preserves batch prices & GST profile
    purchases.postPurchase({
      requestId: randomUUID(), supplierId: supplier.id, supplierInvoiceNumber: 'WAC-FREE', invoiceDate: today, notes: '',
      lines: [{
        medicineId: medicine.id, batchNumber: 'WAC-B1', expiryDate: '2030-12-31',
        expiryPrecision: 'DAY', manufacturingDate: '', purchasedPacks: 0, purchasedLooseUnits: 0,
        freePacks: 1, freeLooseUnits: 0, purchasePricePaisePerPack: 0,
        sellingPricePaisePerPack: 199, mrpPaisePerPack: 199, discountPaise: 0, gstBps: 0, cessBps: 0, rackLocation: '',
      }],
    });
    expect(db.prepare('SELECT selling_price_paise_per_pack, mrp_paise_per_pack FROM medicine_batches WHERE id = ?').get(batchId)).toMatchObject({
      selling_price_paise_per_pack: 150,
      mrp_paise_per_pack: 200,
    });

    // Quarantine 2 units, then sell 1 unit -> stock_movements row must preserve quarantine_balance_after_base = 2
    stockAdjustments.postAdjustment({
      requestId: randomUUID(), batchId, adjustmentType: 'QUARANTINE', quantityBase: 2, reason: 'Check quarantine history',
    });
    expect(sales.searchSaleableBatches('8905556667778')[0]).toMatchObject({
      batchId,
      barcode: '8905556667778',
    });
    const smallSale = sales.postSale({
      requestId: randomUUID(), patientId: null, prescriberName: '', prescriberAddress: '',
      paymentMethod: 'CASH', discountPaise: 0, notes: '',
      lines: [{ medicineId: medicine.id, batchId, quantityBase: 1 }],
    });
    const saleMovement = db.prepare(`
      SELECT quarantine_balance_after_base FROM stock_movements
      WHERE batch_id = ? AND movement_type = 'SALE' ORDER BY id DESC LIMIT 1
    `).pluck().get(batchId);
    expect(saleMovement).toBe(2);
    expect(dashboard.getSummary().todayCollectionsPaise).toBe(smallSale.totalPaise);

    // Clear batch to 0 via sale + release quarantine + purchase returns, then ADD_SALEABLE restores purchase price cost basis
    stockAdjustments.postAdjustment({
      requestId: randomUUID(), batchId, adjustmentType: 'RELEASE_QUARANTINE', quantityBase: 2, reason: 'Release for return',
    });
    sales.postSale({
      requestId: randomUUID(), patientId: null, prescriberName: '', prescriberAddress: '',
      paymentMethod: 'CASH', discountPaise: 0, notes: '',
      lines: [{ medicineId: medicine.id, batchId, quantityBase: 2 }],
    });
    purchaseReturns.postReturn({
      requestId: randomUUID(), purchaseId: p1.id, settlementMethod: 'CREDIT_NOTE',
      supplierCreditNoteNumber: 'CN-CLR-1', reason: 'Clear p1',
      lines: [{ purchaseInvoiceLineId: p1.lines[0].id, paidQuantityBase: 3, freeQuantityBase: 0, stockSource: 'SALEABLE' }],
    });
    purchaseReturns.postReturn({
      requestId: randomUUID(), purchaseId: p2.id, settlementMethod: 'CREDIT_NOTE',
      supplierCreditNoteNumber: 'CN-CLR-2', reason: 'Clear p2',
      lines: [{ purchaseInvoiceLineId: p2.lines[0].id, paidQuantityBase: 3, freeQuantityBase: 0, stockSource: 'SALEABLE' }],
    });
    const zeroedBatch = db.prepare('SELECT quantity_on_hand_base, cost_basis_paise_per_pack, purchase_price_paise_per_pack FROM medicine_batches WHERE id = ?')
      .get(batchId) as { quantity_on_hand_base: number; cost_basis_paise_per_pack: number; purchase_price_paise_per_pack: number };
    expect(zeroedBatch.quantity_on_hand_base).toBe(0);
    expect(zeroedBatch.cost_basis_paise_per_pack).toBe(0);

    stockAdjustments.postAdjustment({
      requestId: randomUUID(), batchId, adjustmentType: 'ADD_SALEABLE', quantityBase: 3, reason: 'Found shelf strip',
    });
    const restoredBatch = db.prepare('SELECT quantity_on_hand_base, cost_basis_paise_per_pack FROM medicine_batches WHERE id = ?')
      .get(batchId) as { quantity_on_hand_base: number; cost_basis_paise_per_pack: number };
    expect(restoredBatch).toEqual({
      quantity_on_hand_base: 3,
      cost_basis_paise_per_pack: zeroedBatch.purchase_price_paise_per_pack,
    });
  });

  it('escalates lockouts exponentially without permanent lockout, throttles PIN changes, and enforces idle and system locks', () => {
    const { auth, db, settings } = testContext();
    auth.setup({ ownerName: 'Security Owner', pin: '246810' });
    auth.lock('MANUAL');

    // Cycle 1: 5 failures -> 30s lockout
    for (let i = 1; i <= 4; i += 1) {
      expect(() => auth.unlock({ pin: '111111' })).toThrow(`Incorrect PIN. ${5 - i} attempts remain.`);
    }
    expect(() => auth.unlock({ pin: '111111' })).toThrow('locked for 30 seconds');
    expect(auth.getStatus().lockedUntilUtc).not.toBe('');

    // Simulate restart during active lockout: new AuthService still sees lockedUntilUtc
    const restartedDuringLock = new AuthService(db);
    expect(restartedDuringLock.getStatus()).toMatchObject({ unlocked: false });
    expect(restartedDuringLock.getStatus().lockedUntilUtc).not.toBe('');
    expect(() => restartedDuringLock.unlock({ pin: '246810' })).toThrow('Try again in');

    // Expire first lockout -> Cycle 2: 5 more failures -> escalates to 60s
    db.prepare("UPDATE owner_credentials SET locked_until_utc = '2000-01-01T00:00:00.000Z'").run();
    for (let i = 1; i <= 4; i += 1) {
      expect(() => auth.unlock({ pin: '111111' })).toThrow(`Incorrect PIN. ${5 - i} attempts remain.`);
    }
    expect(() => auth.unlock({ pin: '111111' })).toThrow('locked for 60 seconds');

    // Simulate cap at 900s (never permanent)
    db.prepare("UPDATE owner_credentials SET failed_attempts = 24, locked_until_utc = NULL").run();
    expect(() => auth.unlock({ pin: '111111' })).toThrow('locked for 900 seconds');

    // Unlocking with correct PIN resets failed attempt escalation
    db.prepare("UPDATE owner_credentials SET locked_until_utc = '2000-01-01T00:00:00.000Z'").run();
    expect(auth.unlock({ pin: '246810' }).unlocked).toBe(true);

    // Change PIN throttling: 5 wrong current PINs lock out and drop unlocked state
    for (let i = 1; i <= 4; i += 1) {
      expect(() => auth.changePin({ currentPin: '000000', newPin: '135790' }))
        .toThrow(`current PIN is incorrect. ${5 - i} attempts remain.`);
      expect(auth.isUnlocked()).toBe(true);
    }
    expect(() => auth.changePin({ currentPin: '000000', newPin: '135790' })).toThrow('locked for 30 seconds');
    expect(auth.isUnlocked()).toBe(false);
    expect(db.prepare("SELECT COUNT(*) FROM audit_events WHERE event_type = 'OWNER_PIN_CHANGE_FAILED'").pluck().get()).toBe(5);

    // Expire and verify idle timeout & suspend locking
    db.prepare("UPDATE owner_credentials SET locked_until_utc = '2000-01-01T00:00:00.000Z'").run();
    auth.unlock({ pin: '246810' });
    const configured = settings.saveSettings({ ...settings.getSettings(), idleLockMinutes: 5 });
    expect(configured.idleLockMinutes).toBe(5);
    const baseTime = Date.now();
    auth.touchActivity(baseTime);
    expect(auth.lockIfIdle(5 * 60_000, baseTime + 4 * 60_000)).toBe(false);
    expect(auth.isUnlocked()).toBe(true);
    expect(auth.lockIfIdle(5 * 60_000, baseTime + 5 * 60_000)).toBe(true);
    expect(auth.isUnlocked()).toBe(false);
  });

  it('protects automatic DPAPI backups, exports passphrase-protected USB copies, and preserves legacy backups untouched', async () => {
    const { db, directory, catalog, settings } = testContext();
    const databasePath = path.join(directory, 'test.sqlite3');
    const original = addMedicine(catalog);

    const legacyDir = path.join(directory, 'OneDrive', 'Documents', 'Madina Medical Backups');
    const localBackupDir = path.join(directory, 'user-data', 'backups');
    fs.mkdirSync(legacyDir, { recursive: true });
    const legacyBackupService = new BackupService(db, legacyDir, 5);
    const legacyPlainBackup = await legacyBackupService.createBackup('MANUAL');

    const mockSafeStorage = {
      isEncryptionAvailable: () => true,
      encryptString: (text: string) => Buffer.from(`DPAPI-MOCK:${text}`, 'utf8'),
      decryptString: (buf: Buffer) => {
        const text = buf.toString('utf8');
        if (!text.startsWith('DPAPI-MOCK:')) throw new Error('Invalid DPAPI wrapper');
        return text.slice('DPAPI-MOCK:'.length);
      },
    };
    const keyProvider = createDpapiKeyProvider(path.join(directory, 'user-data', 'backup-master.key.dpapi'), mockSafeStorage);
    const protectedBackupService = new BackupService(db, localBackupDir, {
      retentionCount: 1,
      legacyBackupDirectories: [legacyDir],
      keyProvider,
    });

    expect(protectedBackupService.isDpapiProtectionActive()).toBe(true);
    expect(protectedBackupService.isCloudSyncedLocation()).toBe(false);

    // Create two protected backups -> retention=1 prunes only in localBackupDir, never touches legacyDir
    const firstProtected = await protectedBackupService.createBackup('MANUAL');
    await protectedBackupService.createBackup('MANUAL');
    expect(firstProtected.fileName.endsWith('.mbak')).toBe(true);
    expect(firstProtected.encrypted).toBe(true);
    expect(firstProtected.protectionMode).toBe('DPAPI');
    expect(() => new Database(firstProtected.filePath, { readonly: true })).toThrow();
    expect(fs.existsSync(legacyPlainBackup.filePath)).toBe(true);
    expect(protectedBackupService.listBackups().some((b) => b.filePath === legacyPlainBackup.filePath && b.isLegacyLocation)).toBe(true);

    // Create passphrase-protected USB export, add later medicine, then verify wrong/missing passphrase rejection & full restore
    const usbExportPath = path.join(directory, 'usb-drive', 'madina-usb.mbak');
    const exported = await protectedBackupService.exportBackup(usbExportPath, {
      format: 'ENCRYPTED',
      passphrase: 'pharmacy-recovery-key',
    });
    expect(exported.encrypted).toBe(true);
    expect(fs.existsSync(usbExportPath)).toBe(true);
    expect(db.prepare("SELECT COUNT(*) FROM audit_events WHERE event_type = 'BACKUP_EXPORTED'").pluck().get()).toBe(1);

    const later = catalog.createMedicine({
      name: 'Post Export Med', genericName: '', manufacturer: '', strength: '',
      dosageForm: 'Tablet', scheduleCategory: 'GENERAL', baseUnit: 'Tablet', packLabel: 'Strip',
      unitsPerPack: 10, barcode: '', hsnCode: '', reorderLevelBase: 0, rackLocation: '',
    });

    await expect(protectedBackupService.stageRestore(usbExportPath)).rejects.toThrow('Enter the passphrase');
    await expect(protectedBackupService.stageRestore(usbExportPath, { passphrase: 'wrong-key' }))
      .rejects.toThrow('Incorrect backup passphrase');

    const staged = await protectedBackupService.stageRestore(usbExportPath, { passphrase: 'pharmacy-recovery-key' });
    expect(staged.preRestoreBackupPath.endsWith('.mbak')).toBe(true);
    db.close();
    databases.splice(databases.indexOf(db), 1);

    const reopened = openDatabaseWithPendingRestore(databasePath);
    databases.push(reopened.database);
    expect(reopened.restoreOutcome?.status).toBe('APPLIED');
    expect(reopened.database.prepare('SELECT id FROM medicines WHERE id = ?').pluck().get(original.id)).toBe(original.id);
    expect(reopened.database.prepare('SELECT id FROM medicines WHERE id = ?').pluck().get(later.id)).toBeUndefined();

    // Also verify print window templates enforce strict Content-Security-Policy
    const testHtml = renderPrinterTestHtml(new SettingsService(reopened.database).getSettings());
    expect(testHtml).toContain('http-equiv="Content-Security-Policy"');
    expect(testHtml).toContain("script-src 'none'");
  });

  it('tracks separate local vs off-device backup health, shorter 2/3-minute idle-lock presets, and CTE/SARGable report accuracy (F-10, F-11, F-12)', async () => {
    const ctx = testContext();
    const backupDir = path.join(ctx.directory, 'backups');
    const usbDir = path.join(ctx.directory, 'usb');
    fs.mkdirSync(usbDir, { recursive: true });

    // F-11: Default remains 15 minutes; optional shorter 2 and 3 minute presets validate and persist cleanly
    const initialSettings = ctx.settings.getSettings();
    expect(initialSettings.idleLockMinutes).toBe(15);
    const updatedTwo = ctx.settings.saveSettings({ ...initialSettings, idleLockMinutes: 2 });
    expect(updatedTwo.idleLockMinutes).toBe(2);
    const updatedThree = ctx.settings.saveSettings({ ...updatedTwo, idleLockMinutes: 3 });
    expect(updatedThree.idleLockMinutes).toBe(3);

    // F-10: Missing local & off-device backups report unavailable/stale separately + read-only aclReport
    const backupService = new BackupService(ctx.db, backupDir, { retentionCount: 7 });
    const emptyHealth = backupService.getBackupHealthSummary();
    expect(emptyHealth.localBackupAvailable).toBe(false);
    expect(emptyHealth.localBackupStale).toBe(true);
    expect(emptyHealth.offDeviceExportAvailable).toBe(false);
    expect(emptyHealth.offDeviceExportStale).toBe(true);
    expect(emptyHealth.aclReport.path).toBe(path.resolve(backupDir));

    // Create local backup: local becomes fresh while off-device stays unavailable/stale
    const localBackup = await backupService.createBackup('MANUAL');
    const localOnlyHealth = backupService.getBackupHealthSummary();
    expect(localOnlyHealth.localBackupAvailable).toBe(true);
    expect(localOnlyHealth.localBackupStale).toBe(false);
    expect(localOnlyHealth.offDeviceExportAvailable).toBe(false);
    expect(localOnlyHealth.offDeviceExportStale).toBe(true);

    // Stale threshold check via nowMs (+48h -> local >24h stale, off-device still missing)
    const createdMs = Date.parse(localBackup.createdAtUtc);
    const staleLocalHealth = backupService.getBackupHealthSummary({ nowMs: createdMs + 48 * 3_600_000 });
    expect(staleLocalHealth.localBackupAvailable).toBe(true);
    expect(staleLocalHealth.localBackupStale).toBe(true);

    // Export off-device copy -> off-device becomes available & fresh; becomes stale past 168h while keeping recent local unaffected if freshly created
    const exportPath = path.join(usbDir, 'off-device-copy.mbak');
    await backupService.exportBackup(exportPath, {
      format: 'ENCRYPTED',
      passphrase: 'stage2-test-passphrase',
    });
    const fullHealth = backupService.getBackupHealthSummary();
    expect(fullHealth.offDeviceExportAvailable).toBe(true);
    expect(fullHealth.offDeviceExportStale).toBe(false);
    expect(fullHealth.latestOffDeviceExportAtUtc).not.toBeNull();
    const exportMs = Date.parse(fullHealth.latestOffDeviceExportAtUtc!);
    const staleExportHealth = backupService.getBackupHealthSummary({ nowMs: exportMs + 200 * 3_600_000 });
    expect(staleExportHealth.offDeviceExportStale).toBe(true);

    // F-12: Verify DashboardService & ReportService accuracy with credit sale, partial return, partial payment, and last_sold_at_utc
    const supplier = ctx.suppliers.createSupplier({
      name: 'Stage2 Pharma Supply',
      drugLicenceNumber: '',
      gstin: '',
      phone: '9876543210',
      email: '',
      address: 'Main Road',
    });
    const medSold = addMedicine(ctx.catalog);
    const medUnsold = ctx.catalog.createMedicine({
      name: 'Unsold Vitamin',
      genericName: 'Vitamin C',
      manufacturer: 'Quality Labs',
      strength: '500 mg',
      dosageForm: 'Tablet',
      scheduleCategory: 'GENERAL',
      baseUnit: 'Tablet',
      packLabel: 'Strip',
      unitsPerPack: 10,
      barcode: '8901234500099',
      hsnCode: '3004',
      reorderLevelBase: 20,
      rackLocation: 'R2',
    });
    const patient = ctx.patients.createPatient({
      fullName: 'Stage2 Patient',
      phone: '9988776655',
      ageYears: 30,
      sex: 'NOT_STATED',
      address: 'Ward 4',
      notes: '',
      outstandingReminderEnabled: false,
      outstandingReminderDate: '',
      outstandingReminderNote: '',
    });

    const todayLocal = localIsoDate();
    ctx.purchases.postPurchase({
      requestId: randomUUID(),
      supplierId: supplier.id,
      supplierInvoiceNumber: 'SUP-S2-1',
      invoiceDate: todayLocal,
      notes: '',
      lines: [
        {
          medicineId: medSold.id,
          batchNumber: 'S2B1',
          expiryDate: '2028-12-31',
          expiryPrecision: 'DAY',
          manufacturingDate: '',
          purchasedPacks: 5,
          purchasedLooseUnits: 0,
          freePacks: 0,
          freeLooseUnits: 0,
          purchasePricePaisePerPack: 4000,
          sellingPricePaisePerPack: 6000,
          mrpPaisePerPack: 7000,
          discountPaise: 0,
          gstBps: 0,
          rackLocation: '',
        },
        {
          medicineId: medUnsold.id,
          batchNumber: 'S2B2',
          expiryDate: '2028-12-31',
          expiryPrecision: 'DAY',
          manufacturingDate: '',
          purchasedPacks: 1,
          purchasedLooseUnits: 0,
          freePacks: 0,
          freeLooseUnits: 0,
          purchasePricePaisePerPack: 2000,
          sellingPricePaisePerPack: 2500,
          mrpPaisePerPack: 3000,
          discountPaise: 0,
          gstBps: 0,
          rackLocation: 'R2',
        },
      ],
    });

    const soldBatch = ctx.sales.searchSaleableBatches('S2B1').find((b) => b.batchNumber === 'S2B1')!;
    const sale = ctx.sales.postSale({
      requestId: randomUUID(),
      patientId: patient.id,
      prescriberName: 'Dr. Stage2',
      prescriberAddress: '',
      paymentMethod: 'CREDIT',
      amountPaidPaise: 4000,
      discountPaise: 0,
      notes: 'Credit test',
      lines: [{ medicineId: medSold.id, batchId: soldBatch.batchId, quantityBase: 20 }], // 2 packs * 6000 = 12000 paise
    });
    ctx.returns.postReturn({
      requestId: randomUUID(),
      invoiceId: sale.id,
      refundMethod: 'CREDIT',
      reason: '1 pack returned',
      lines: [{ salesInvoiceLineId: sale.lines[0].id, quantityBase: 10, disposition: 'SALEABLE', reason: '' }], // 6000 paise reduces unpaid balance from 8000 -> 2000
    });
    ctx.patients.collectPayment({
      requestId: randomUUID(),
      patientId: patient.id,
      amountPaise: 2000,
      paymentMethod: 'CASH',
      note: 'Final settlement',
    });

    const summary = ctx.dashboard.getSummary();
    expect(summary).toMatchObject({
      todaySalesCount: 1,
      todaySalesPaise: 12000,
      todayCollectionsPaise: 6000,
      outstandingPaise: 0,
      lowStockCount: 1, // medUnsold has 10 base <= reorder 20
    });

    const opReport = ctx.reports.getOperationalReport(todayLocal, todayLocal);
    expect(opReport.summary).toMatchObject({
      billCount: 1,
      returnCount: 1,
      grossSalesPaise: 12000,
      salesReturnsPaise: 6000,
      netSalesPaise: 6000,
    });
    const soldStockRow = opReport.stock.find((row) => row.medicineId === medSold.id);
    const unsoldStockRow = opReport.stock.find((row) => row.medicineId === medUnsold.id);
    expect(soldStockRow?.lastSoldAtUtc).toBeTruthy();
    expect(unsoldStockRow?.lastSoldAtUtc).toBe('');
    expect(unsoldStockRow?.status).toBe('LOW');
    expect(opReport.daily[0]).toMatchObject({
      date: todayLocal,
      salesPaise: 12000,
      returnsPaise: 6000,
      netSalesPaise: 6000,
      billCount: 1,
    });
    const gstReport = ctx.reports.getGstReport(todayLocal, todayLocal);
    expect(gstReport.dateFrom).toBe(todayLocal);
    expect(gstReport.dateTo).toBe(todayLocal);
    expect(gstReport.gstEnabled).toBe(false);
    expect(gstReport.summary.netOutputTaxPaise).toBe(0);
    expect(gstReport.hsnSummary).toEqual([]);
  });
});
