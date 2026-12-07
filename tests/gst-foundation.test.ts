import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type Database from 'better-sqlite3';
import { openDatabase } from '../electron/core/database';
import { calculateGstLine, gstSupplyType, validateGstin } from '../electron/core/gst';
import { CatalogService } from '../electron/services/catalog-service';
import { GstService } from '../electron/services/gst-service';
import { renderInvoiceHtml } from '../electron/services/invoice-printing';
import { PurchaseReturnService } from '../electron/services/purchase-return-service';
import { PurchaseService } from '../electron/services/purchase-service';
import { ReportService } from '../electron/services/report-service';
import { ReturnService } from '../electron/services/return-service';
import { SalesService } from '../electron/services/sales-service';
import { SettingsService } from '../electron/services/settings-service';
import { SupplierService } from '../electron/services/supplier-service';

const directories: string[] = [];
const databases: Database.Database[] = [];

function context() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'madina-gst-test-'));
  directories.push(directory);
  const db = openDatabase(path.join(directory, 'test.sqlite3'));
  databases.push(db);
  return {
    db,
    catalog: new CatalogService(db),
    gst: new GstService(db),
    purchases: new PurchaseService(db),
    purchaseReturns: new PurchaseReturnService(db),
    reports: new ReportService(db),
    returns: new ReturnService(db),
    sales: new SalesService(db),
    settings: new SettingsService(db),
    suppliers: new SupplierService(db),
  };
}

afterEach(() => {
  while (databases.length) { const db = databases.pop(); if (db?.open) db.close(); }
  while (directories.length) { const directory = directories.pop(); if (directory) fs.rmSync(directory, { recursive: true, force: true }); }
});

describe('configurable Indian GST foundation', () => {
  it('validates GSTIN checksum and performs paise-safe inclusive splits', () => {
    expect(validateGstin('27AAPFU0939F1ZV')).toMatchObject({ valid: true, stateCode: '27', stateName: 'Maharashtra' });
    expect(validateGstin('27AAPFU0939F1ZA').valid).toBe(false);
    expect(gstSupplyType('27', '27')).toBe('INTRA_STATE');
    expect(gstSupplyType('27', '29')).toBe('INTER_STATE');
    expect(calculateGstLine({
      grossPaise: 10_500, discountPaise: 0, category: 'TAXABLE', gstBps: 500,
      cessBps: 0, priceBasis: 'INCLUSIVE', supplyType: 'INTRA_STATE',
    })).toMatchObject({ taxablePaise: 10_000, cgstPaise: 250, sgstPaise: 250, totalPaise: 10_500 });
    expect(calculateGstLine({
      grossPaise: 10_500, discountPaise: 500, category: 'EXEMPT', gstBps: 1800,
      cessBps: 100, priceBasis: 'EXCLUSIVE', supplyType: 'INTRA_STATE',
    })).toMatchObject({ taxablePaise: 0, taxPaise: 0, totalPaise: 10_000 });
  });

  it('posts intra-state and inter-state GST invoices, reverses returns, and reports HSN totals', () => {
    const { catalog, reports, returns, sales, settings } = context();
    const medicine = catalog.createMedicine({
      name: 'GST Test Medicine', genericName: 'Test salt', manufacturer: 'Quality Labs',
      strength: '500 mg', dosageForm: 'Tablet', scheduleCategory: 'GENERAL',
      baseUnit: 'Tablet', packLabel: 'Strip', unitsPerPack: 10, barcode: '', hsnCode: '3004',
      defaultGstBps: 500, gstTaxCategory: 'TAXABLE', gstCessBps: 0, gstTaxProfileId: null,
      reorderLevelBase: 0, rackLocation: '',
    });
    const batch = catalog.receiveStock({
      requestId: randomUUID(), medicineId: medicine.id, batchNumber: 'GST-01', expiryDate: '2030-12-31',
      packs: 2, looseUnits: 0, purchasePricePaisePerPack: 8_000,
      sellingPricePaisePerPack: 10_500, mrpPaisePerPack: 10_500, reason: '',
    });
    const current = settings.getSettings();
    const enabled = settings.saveSettings({
      ...current,
      storeAddress: 'Main Road, Mumbai', gstEnabled: true, gstin: '27AAPFU0939F1ZV',
      gstRegisteredName: 'Madina Medical', gstStateCode: '27',
      gstDefaultPlaceOfSupplyCode: '27', gstPriceBasis: 'INCLUSIVE',
    });
    const common = {
      patientId: null, prescriberName: '', prescriberAddress: '', recipientName: '',
      recipientGstin: '', recipientAddress: '', paymentMethod: 'CASH' as const,
      discountPaise: 0, notes: '',
      lines: [{ medicineId: medicine.id, batchId: batch.batchId, quantityBase: 10 }],
    };
    const localInvoice = sales.postSale({ ...common, requestId: randomUUID(), placeOfSupplyStateCode: '27' });
    expect(localInvoice).toMatchObject({
      gstEnabled: true, taxablePaise: 10_000, cgstPaise: 250, sgstPaise: 250,
      igstPaise: 0, taxPaise: 500, totalPaise: 10_500,
    });
    const interstateInvoice = sales.postSale({ ...common, requestId: randomUUID(), placeOfSupplyStateCode: '29' });
    expect(interstateInvoice).toMatchObject({ taxablePaise: 10_000, cgstPaise: 0, sgstPaise: 0, igstPaise: 500 });

    const html = renderInvoiceHtml(localInvoice, enabled);
    expect(html).toContain('TAX INVOICE');
    expect(html).toContain('27AAPFU0939F1ZV');
    expect(html).toContain('3004');

    returns.postReturn({
      requestId: randomUUID(), invoiceId: localInvoice.id, refundMethod: 'CASH', reason: 'Sealed pack returned',
      lines: [{ salesInvoiceLineId: localInvoice.lines[0].id, quantityBase: 10, disposition: 'SALEABLE', reason: '' }],
    });
    const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
    const report = reports.getGstReport(today, today);
    expect(report.summary).toMatchObject({
      salesReturnTaxPaise: 500, netOutputTaxPaise: 500,
      outputCgstPaise: 0, outputSgstPaise: 0, outputIgstPaise: 500,
    });
    expect(report.hsnSummary).toHaveLength(1);
    expect(report.hsnSummary[0]).toMatchObject({ hsnCode: '3004', quantityBase: 10, taxablePaise: 10_000, igstPaise: 500 });
  });

  it('keeps unlike base units separate in the HSN quantity summary', () => {
    const { catalog, reports, sales, settings } = context();
    settings.saveSettings({
      ...settings.getSettings(), storeAddress: 'Main Road, Mumbai', gstEnabled: true,
      gstin: '27AAPFU0939F1ZV', gstRegisteredName: 'Madina Medical', gstStateCode: '27',
      gstDefaultPlaceOfSupplyCode: '27', gstPriceBasis: 'INCLUSIVE',
    });
    const create = (name: string, baseUnit: string) => catalog.createMedicine({
      name, genericName: 'Test salt', manufacturer: 'Quality Labs', strength: '100 mg',
      dosageForm: baseUnit, scheduleCategory: 'GENERAL', baseUnit, packLabel: 'Pack',
      unitsPerPack: 10, barcode: '', hsnCode: '3004', defaultGstBps: 500,
      gstTaxCategory: 'TAXABLE', gstCessBps: 0, gstTaxProfileId: null,
      reorderLevelBase: 0, rackLocation: '',
    });
    const tablet = create('HSN Tablet Medicine', 'Tablet');
    const capsule = create('HSN Capsule Medicine', 'Capsule');
    const receive = (medicineId: number, batchNumber: string) => catalog.receiveStock({
      requestId: randomUUID(), medicineId, batchNumber, expiryDate: '2030-12-31',
      packs: 1, looseUnits: 0, purchasePricePaisePerPack: 8000,
      sellingPricePaisePerPack: 10_500, mrpPaisePerPack: 10_500, reason: '',
    });
    const tabletBatch = receive(tablet.id, 'HSN-TAB-1');
    const capsuleBatch = receive(capsule.id, 'HSN-CAP-1');
    const invoice = sales.postSale({
      requestId: randomUUID(), patientId: null, prescriberName: '', prescriberAddress: '',
      placeOfSupplyStateCode: '27', paymentMethod: 'CASH', discountPaise: 0, notes: '',
      lines: [
        { medicineId: tablet.id, batchId: tabletBatch.batchId, quantityBase: 2 },
        { medicineId: capsule.id, batchId: capsuleBatch.batchId, quantityBase: 3 },
      ],
    });
    const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
    const rows = reports.getGstReport(today, today).hsnSummary;
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.baseUnit === 'Tablet')).toMatchObject({
      hsnCode: '3004', gstBps: 500, quantityBase: 2,
    });
    expect(rows.find((row) => row.baseUnit === 'Capsule')).toMatchObject({
      hsnCode: '3004', gstBps: 500, quantityBase: 3,
    });
    expect(rows.reduce((sum, row) => sum + row.taxablePaise, 0)).toBe(invoice.taxablePaise);
    expect(rows.reduce((sum, row) => sum + row.cgstPaise + row.sgstPaise + row.utgstPaise + row.igstPaise + row.cessPaise, 0)).toBe(invoice.taxPaise);
    expect(rows.reduce((sum, row) => sum + row.totalPaise, 0)).toBe(invoice.totalPaise);
  });

  it('reports exempt supply value without misclassifying it as taxable turnover', () => {
    const { catalog, reports, returns, sales, settings } = context();
    settings.saveSettings({
      ...settings.getSettings(), storeAddress: 'Main Road, Mumbai', gstEnabled: true,
      gstin: '27AAPFU0939F1ZV', gstRegisteredName: 'Madina Medical', gstStateCode: '27',
      gstDefaultPlaceOfSupplyCode: '27', gstPriceBasis: 'EXCLUSIVE',
    });
    const medicine = catalog.createMedicine({
      name: 'GST Exempt Medicine', genericName: 'Exempt salt', manufacturer: 'Quality Labs',
      strength: '100 mg', dosageForm: 'Tablet', scheduleCategory: 'GENERAL',
      baseUnit: 'Tablet', packLabel: 'Strip', unitsPerPack: 10, barcode: '', hsnCode: '3004',
      defaultGstBps: 0, gstTaxCategory: 'EXEMPT', gstCessBps: 0, gstTaxProfileId: null,
      reorderLevelBase: 0, rackLocation: '',
    });
    const batch = catalog.receiveStock({
      requestId: randomUUID(), medicineId: medicine.id, batchNumber: 'EXEMPT-1',
      expiryDate: '2030-12-31', packs: 1, looseUnits: 0,
      purchasePricePaisePerPack: 8000, sellingPricePaisePerPack: 10_000,
      mrpPaisePerPack: 10_000, reason: '',
    });
    const invoice = sales.postSale({
      requestId: randomUUID(), patientId: null, prescriberName: '', prescriberAddress: '',
      placeOfSupplyStateCode: '27', paymentMethod: 'CASH', discountPaise: 0, notes: '',
      lines: [{ medicineId: medicine.id, batchId: batch.batchId, quantityBase: 10 }],
    });
    expect(invoice).toMatchObject({ taxablePaise: 0, taxPaise: 0, totalPaise: 10_000 });
    returns.postReturn({
      requestId: randomUUID(), invoiceId: invoice.id, refundMethod: 'CASH',
      reason: 'Partial exempt return',
      lines: [{ salesInvoiceLineId: invoice.lines[0].id, quantityBase: 5, disposition: 'SALEABLE', reason: '' }],
    });
    const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
    const report = reports.getGstReport(today, today);
    expect(report.summary).toMatchObject({
      outputTaxablePaise: 0,
      outputExemptSupplyPaise: 5000,
      outputNilRatedSupplyPaise: 0,
      outputNonGstSupplyPaise: 0,
      netOutputTaxPaise: 0,
    });
    expect(report.hsnSummary[0]).toMatchObject({
      taxCategory: 'EXEMPT', baseUnit: 'Tablet', quantityBase: 5,
      taxablePaise: 0, totalPaise: 5000,
    });
  });

  it('propagates active GST profile edits and blocks deactivation while linked', () => {
    const { catalog, gst, sales, settings } = context();
    const profile = gst.saveProfile({
      code: 'TEST-RATE', name: 'Test GST 5%', taxCategory: 'TAXABLE',
      gstBps: 500, cessBps: 0, isActive: true, sortOrder: 500,
    });
    const medicine = catalog.createMedicine({
      name: 'Profile Linked Medicine', genericName: 'Test salt', manufacturer: 'Quality Labs',
      strength: '100 mg', dosageForm: 'Tablet', scheduleCategory: 'GENERAL',
      baseUnit: 'Tablet', packLabel: 'Strip', unitsPerPack: 10, barcode: '', hsnCode: '3004',
      defaultGstBps: 0, gstTaxCategory: 'UNSET', gstCessBps: 0,
      gstTaxProfileId: profile.id, reorderLevelBase: 0, rackLocation: '',
    });
    const updated = gst.saveProfile({
      profileId: profile.id, code: 'TEST-RATE', name: 'Test GST 12%', taxCategory: 'TAXABLE',
      gstBps: 1200, cessBps: 0, isActive: true, sortOrder: 500,
    });
    expect(updated.gstBps).toBe(1200);
    expect(catalog.listMedicines({ query: medicine.medicineCode, filter: 'ALL' })[0]).toMatchObject({
      gstTaxProfileId: profile.id,
      gstTaxCategory: 'TAXABLE',
      defaultGstBps: 1200,
    });
    expect(() => gst.saveProfile({
      profileId: profile.id, code: 'TEST-RATE', name: 'Test GST 12%', taxCategory: 'TAXABLE',
      gstBps: 1200, cessBps: 0, isActive: false, sortOrder: 500,
    })).toThrow('Reassign 1 linked medicine');

    settings.saveSettings({
      ...settings.getSettings(), storeAddress: 'Main Road, Mumbai', gstEnabled: true,
      gstin: '27AAPFU0939F1ZV', gstRegisteredName: 'Madina Medical', gstStateCode: '27',
      gstDefaultPlaceOfSupplyCode: '27', gstPriceBasis: 'INCLUSIVE',
    });
    const batch = catalog.receiveStock({
      requestId: randomUUID(), medicineId: medicine.id, batchNumber: 'PROFILE-1',
      expiryDate: '2030-12-31', packs: 1, looseUnits: 0,
      purchasePricePaisePerPack: 8000, sellingPricePaisePerPack: 11_200,
      mrpPaisePerPack: 11_200, reason: '',
    });
    expect(sales.postSale({
      requestId: randomUUID(), patientId: null, prescriberName: '', prescriberAddress: '',
      placeOfSupplyStateCode: '27', paymentMethod: 'CASH', discountPaise: 0, notes: '',
      lines: [{ medicineId: medicine.id, batchId: batch.batchId, quantityBase: 10 }],
    })).toMatchObject({ taxablePaise: 10_000, taxPaise: 1200, totalPaise: 11_200 });
  });

  it('snapshots purchase ITC eligibility and reports only eligible purchases and returns', () => {
    const { db, catalog, purchases, purchaseReturns, reports, settings, suppliers } = context();
    const medicine = catalog.createMedicine({
      name: 'ITC Test Medicine', genericName: 'Test salt', manufacturer: 'Quality Labs',
      strength: '100 mg', dosageForm: 'Tablet', scheduleCategory: 'GENERAL',
      baseUnit: 'Tablet', packLabel: 'Strip', unitsPerPack: 10, barcode: '', hsnCode: '3004',
      defaultGstBps: 500, gstTaxCategory: 'TAXABLE', gstCessBps: 0, gstTaxProfileId: null,
      reorderLevelBase: 0, rackLocation: '',
    });
    const supplier = suppliers.createSupplier({
      name: 'Registered GST Supplier', drugLicenceNumber: '', gstin: '27AAPFU0939F1ZV',
      phone: '', email: '', address: 'Mumbai',
    });
    settings.saveSettings({
      ...settings.getSettings(), storeAddress: 'Main Road, Mumbai', gstEnabled: false,
      gstin: '27AAPFU0939F1ZV', gstRegisteredName: 'Madina Medical', gstStateCode: '27',
      gstDefaultPlaceOfSupplyCode: '27', gstPriceBasis: 'INCLUSIVE',
    });
    const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
    const line = (batchNumber: string) => ({
      medicineId: medicine.id, batchNumber, expiryDate: '2030-12-31',
      expiryPrecision: 'DAY' as const, manufacturingDate: '', purchasedPacks: 1,
      purchasedLooseUnits: 0, freePacks: 0, freeLooseUnits: 0,
      purchasePricePaisePerPack: 10_000, sellingPricePaisePerPack: 11_000,
      mrpPaisePerPack: 12_000, discountPaise: 0, gstBps: 500, cessBps: 0,
      rackLocation: '',
    });

    const preRegistration = purchases.postPurchase({
      requestId: randomUUID(), supplierId: supplier.id,
      supplierInvoiceNumber: 'PRE-GST-1', invoiceDate: today, notes: '',
      lines: [line('PRE-GST-BATCH')],
    });
    expect(db.prepare('SELECT itc_eligible_snapshot FROM purchase_invoices WHERE id = ?')
      .pluck().get(preRegistration.id)).toBe(0);

    settings.saveSettings({ ...settings.getSettings(), gstEnabled: true });
    const eligible = purchases.postPurchase({
      requestId: randomUUID(), supplierId: supplier.id,
      supplierInvoiceNumber: 'POST-GST-1', invoiceDate: today, notes: '',
      lines: [line('POST-GST-BATCH')],
    });
    expect(db.prepare('SELECT itc_eligible_snapshot FROM purchase_invoices WHERE id = ?')
      .pluck().get(eligible.id)).toBe(1);
    settings.saveSettings({ ...settings.getSettings(), gstEnabled: false });

    purchaseReturns.postReturn({
      requestId: randomUUID(), purchaseId: preRegistration.id, settlementMethod: 'CREDIT_NOTE',
      supplierCreditNoteNumber: 'PRE-CN-1', reason: 'Return pre-registration stock',
      lines: [{
        purchaseInvoiceLineId: preRegistration.lines[0].id, paidQuantityBase: 10,
        freeQuantityBase: 0, stockSource: 'SALEABLE',
      }],
    });
    purchaseReturns.postReturn({
      requestId: randomUUID(), purchaseId: eligible.id, settlementMethod: 'CREDIT_NOTE',
      supplierCreditNoteNumber: 'POST-CN-1', reason: 'Partial eligible return',
      lines: [{
        purchaseInvoiceLineId: eligible.lines[0].id, paidQuantityBase: 5,
        freeQuantityBase: 0, stockSource: 'SALEABLE',
      }],
    });

    expect(reports.getGstReport(today, today).summary).toMatchObject({
      inputTaxablePaise: 5000,
      inputTaxPaise: 500,
      purchaseReturnTaxPaise: 250,
      netInputTaxPaise: 250,
    });
  });

  it('balances odd-paise CGST/SGST across lines, preserves inclusive cess invariants, and reconciles partial return taxes', () => {
    const { db, catalog, gst, purchases, purchaseReturns, returns, sales, settings, suppliers } = context();
    gst.saveProfile({
      code: 'GST_0_CESS_1', name: 'Zero GST + 1% Cess',
      taxCategory: 'TAXABLE', gstBps: 0, cessBps: 100, isActive: true, sortOrder: 99,
    });
    expect(calculateGstLine({
      grossPaise: 1000, discountPaise: 0, category: 'TAXABLE',
      gstBps: 0, cessBps: 100, priceBasis: 'INCLUSIVE', supplyType: 'INTRA_STATE',
    })).toMatchObject({
      taxablePaise: 990, cgstPaise: 0, sgstPaise: 0, utgstPaise: 0, igstPaise: 0,
      cessPaise: 10, taxPaise: 10, totalPaise: 1000,
    });
    const clampedCess = calculateGstLine({
      grossPaise: 10, discountPaise: 0, category: 'TAXABLE',
      gstBps: 0, cessBps: 20_000, priceBasis: 'INCLUSIVE', supplyType: 'INTRA_STATE',
    });
    expect(clampedCess.taxablePaise + clampedCess.taxPaise).toBe(10);
    expect(clampedCess.cessPaise).toBe(clampedCess.taxPaise);

    settings.saveSettings({
      ...settings.getSettings(),
      gstEnabled: true,
      gstRegisteredName: 'Madina Medical Store',
      storeAddress: '123 Main Road, Mumbai',
      gstin: '27AAPFU0939F1ZV',
      gstStateCode: '27',
      gstDefaultPlaceOfSupplyCode: '27',
      gstPriceBasis: 'EXCLUSIVE',
    });

    const profile5 = gst.listProfiles().find((p) => p.gstBps === 500 && p.taxCategory === 'TAXABLE')!;
    const supplier = suppliers.createSupplier({
      name: 'Odd Paise Supplier', gstin: '27AAPFU0939F1ZV', drugLicenceNumber: '', phone: '', email: '', address: '',
    });
    const medicines = [1, 2, 3].map((idx) => catalog.createMedicine({
      name: `Odd Med ${idx}`, genericName: 'Test', manufacturer: 'Lab', strength: '10 mg',
      dosageForm: 'Tablet', scheduleCategory: 'GENERAL', baseUnit: 'Tablet', packLabel: 'Strip',
      unitsPerPack: 10, barcode: `89000000000${idx}`, hsnCode: '30049099',
      defaultGstBps: profile5.gstBps, gstTaxCategory: profile5.taxCategory,
      gstCessBps: profile5.cessBps, gstTaxProfileId: profile5.id,
      reorderLevelBase: 0, rackLocation: '',
    }));

    const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
    const purchase = purchases.postPurchase({
      requestId: randomUUID(), supplierId: supplier.id, supplierInvoiceNumber: 'ODD-PUR-1',
      invoiceDate: today, notes: '',
      lines: medicines.map((m, idx) => ({
        medicineId: m.id, batchNumber: `ODD-B-${idx + 1}`, expiryDate: '2030-12-31',
        expiryPrecision: 'DAY' as const, manufacturingDate: '', purchasedPacks: 1,
        purchasedLooseUnits: 0, freePacks: 0, freeLooseUnits: 0,
        purchasePricePaisePerPack: 100, sellingPricePaisePerPack: 100, mrpPaisePerPack: 150,
        discountPaise: 0, gstBps: 500, cessBps: 0, rackLocation: '',
      })),
    });
    const purchaseRow = db.prepare('SELECT cgst_paise, sgst_paise, tax_paise FROM purchase_invoices WHERE id = ?')
      .get(purchase.id) as { cgst_paise: number; sgst_paise: number; tax_paise: number };
    const purchaseTaxablePaise = purchase.subtotalPaise - purchase.discountPaise;
    expect(purchaseRow.tax_paise).toBe(15);
    expect(purchaseRow.cgst_paise).toBe(8);
    expect(purchaseRow.sgst_paise).toBe(7);

    const sale = sales.postSale({
      requestId: randomUUID(), patientId: null, prescriberName: '', prescriberAddress: '',
      paymentMethod: 'CASH', discountPaise: 0, notes: '',
      lines: purchase.lines.map((line, idx) => ({
        medicineId: medicines[idx].id, batchId: line.batchId, quantityBase: 10,
      })),
    });
    expect(sale.taxPaise).toBe(15);
    expect(sale.cgstPaise).toBe(8);
    expect(sale.sgstPaise).toBe(7);

    const ret1 = returns.postReturn({
      requestId: randomUUID(), invoiceId: sale.id, refundMethod: 'CASH', reason: 'Partial odd return 1',
      lines: [
        { salesInvoiceLineId: sale.lines[0].id, quantityBase: 3, disposition: 'SALEABLE', reason: '' },
      ],
    });
    const ret1Row = db.prepare(`
      SELECT taxable_refund_paise, cgst_refund_paise, sgst_refund_paise, utgst_refund_paise, igst_refund_paise, cess_refund_paise
      FROM sales_returns WHERE id = ?
    `).get(ret1.id) as {
      taxable_refund_paise: number; cgst_refund_paise: number; sgst_refund_paise: number;
      utgst_refund_paise: number; igst_refund_paise: number; cess_refund_paise: number;
    };
    expect(ret1Row.taxable_refund_paise + ret1Row.cgst_refund_paise + ret1Row.sgst_refund_paise
      + ret1Row.utgst_refund_paise + ret1Row.igst_refund_paise + ret1Row.cess_refund_paise)
      .toBe(ret1.totalRefundPaise);

    const ret2 = returns.postReturn({
      requestId: randomUUID(), invoiceId: sale.id, refundMethod: 'CASH', reason: 'Final odd return 2',
      lines: [
        { salesInvoiceLineId: sale.lines[0].id, quantityBase: 7, disposition: 'SALEABLE', reason: '' },
        { salesInvoiceLineId: sale.lines[1].id, quantityBase: 10, disposition: 'SALEABLE', reason: '' },
        { salesInvoiceLineId: sale.lines[2].id, quantityBase: 10, disposition: 'SALEABLE', reason: '' },
      ],
    });
    const ret2Row = db.prepare(`
      SELECT taxable_refund_paise, cgst_refund_paise, sgst_refund_paise
      FROM sales_returns WHERE id = ?
    `).get(ret2.id) as { taxable_refund_paise: number; cgst_refund_paise: number; sgst_refund_paise: number };
    expect(ret1Row.taxable_refund_paise + ret2Row.taxable_refund_paise).toBe(sale.taxablePaise);
    expect(ret1Row.cgst_refund_paise + ret2Row.cgst_refund_paise).toBe(sale.cgstPaise);
    expect(ret1Row.sgst_refund_paise + ret2Row.sgst_refund_paise).toBe(sale.sgstPaise);

    const pret1 = purchaseReturns.postReturn({
      requestId: randomUUID(), purchaseId: purchase.id, settlementMethod: 'CREDIT_NOTE',
      supplierCreditNoteNumber: 'ODD-CN-1', reason: 'Partial purchase return',
      lines: [{ purchaseInvoiceLineId: purchase.lines[0].id, paidQuantityBase: 3, freeQuantityBase: 0, stockSource: 'SALEABLE' }],
    });
    const pret2 = purchaseReturns.postReturn({
      requestId: randomUUID(), purchaseId: purchase.id, settlementMethod: 'CREDIT_NOTE',
      supplierCreditNoteNumber: 'ODD-CN-2', reason: 'Final purchase return',
      lines: [
        { purchaseInvoiceLineId: purchase.lines[0].id, paidQuantityBase: 7, freeQuantityBase: 0, stockSource: 'SALEABLE' },
        { purchaseInvoiceLineId: purchase.lines[1].id, paidQuantityBase: 10, freeQuantityBase: 0, stockSource: 'SALEABLE' },
        { purchaseInvoiceLineId: purchase.lines[2].id, paidQuantityBase: 10, freeQuantityBase: 0, stockSource: 'SALEABLE' },
      ],
    });
    const pret1Row = db.prepare(`
      SELECT taxable_return_paise, cgst_return_paise, sgst_return_paise FROM purchase_returns WHERE id = ?
    `).get(pret1.id) as { taxable_return_paise: number; cgst_return_paise: number; sgst_return_paise: number };
    const pret2Row = db.prepare(`
      SELECT taxable_return_paise, cgst_return_paise, sgst_return_paise FROM purchase_returns WHERE id = ?
    `).get(pret2.id) as { taxable_return_paise: number; cgst_return_paise: number; sgst_return_paise: number };
    expect(pret1Row.taxable_return_paise + pret1Row.cgst_return_paise + pret1Row.sgst_return_paise).toBe(pret1.totalReturnPaise);
    expect(pret1Row.taxable_return_paise + pret2Row.taxable_return_paise).toBe(purchaseTaxablePaise);
    expect(pret1Row.cgst_return_paise + pret2Row.cgst_return_paise).toBe(purchaseRow.cgst_paise);
    expect(pret1Row.sgst_return_paise + pret2Row.sgst_return_paise).toBe(purchaseRow.sgst_paise);
  });

  it('enforces MRP on inclusive/non-GST sales and preserves MRP snapshot & return adjustments on reprinted invoices', () => {
    const { db, catalog, gst, returns, sales, settings } = context();
    const profile5 = gst.listProfiles().find((p) => p.gstBps === 500 && p.taxCategory === 'TAXABLE')!;
    const med = catalog.createMedicine({
      name: 'MRP Snapshot Med', genericName: 'Test', manufacturer: 'Lab', strength: '100 mg',
      dosageForm: 'Tablet', scheduleCategory: 'GENERAL', baseUnit: 'Tablet', packLabel: 'Strip',
      unitsPerPack: 10, barcode: '8901112223334', hsnCode: '30049099',
      defaultGstBps: profile5.gstBps, gstTaxCategory: profile5.taxCategory,
      gstCessBps: profile5.cessBps, gstTaxProfileId: profile5.id,
      reorderLevelBase: 0, rackLocation: '',
    });
    const stock = catalog.receiveStock({
      requestId: randomUUID(), medicineId: med.id, batchNumber: 'MRP-B1', expiryDate: '2030-12-31',
      packs: 2, looseUnits: 0, purchasePricePaisePerPack: 8000, sellingPricePaisePerPack: 10_000, mrpPaisePerPack: 10_000, reason: '',
    });

    // Force an over-MRP batch row directly to test defensive MRP enforcement on non-GST and inclusive GST sales
    db.prepare('UPDATE medicine_batches SET selling_price_paise_per_pack = 10500 WHERE id = ?').run(stock.batchId);
    expect(() => sales.postSale({
      requestId: randomUUID(), patientId: null, prescriberName: '', prescriberAddress: '',
      paymentMethod: 'CASH', discountPaise: 0, notes: '',
      lines: [{ medicineId: med.id, batchId: stock.batchId, quantityBase: 10 }],
    })).toThrow(/MRP/);

    settings.saveSettings({
      ...settings.getSettings(),
      gstEnabled: true,
      gstRegisteredName: 'Madina Medical Store',
      storeAddress: '123 Main Road, Mumbai',
      gstin: '27AAPFU0939F1ZV',
      gstStateCode: '27',
      gstDefaultPlaceOfSupplyCode: '27',
      gstPriceBasis: 'INCLUSIVE',
    });
    expect(() => sales.postSale({
      requestId: randomUUID(), patientId: null, prescriberName: '', prescriberAddress: '',
      paymentMethod: 'CASH', discountPaise: 0, notes: '',
      lines: [{ medicineId: med.id, batchId: stock.batchId, quantityBase: 10 }],
    })).toThrow(/MRP/);

    // Restore valid batch price <= MRP and verify snapshot stays 10_000 even if batch MRP changes later
    db.prepare('UPDATE medicine_batches SET selling_price_paise_per_pack = 9500 WHERE id = ?').run(stock.batchId);
    const invoice = sales.postSale({
      requestId: randomUUID(), patientId: null, prescriberName: '', prescriberAddress: '',
      paymentMethod: 'CASH', discountPaise: 0, notes: '',
      lines: [{ medicineId: med.id, batchId: stock.batchId, quantityBase: 10 }],
    });
    expect(invoice.lines[0].mrpPaisePerPack).toBe(10_000);

    db.prepare('UPDATE medicine_batches SET mrp_paise_per_pack = 12000 WHERE id = ?').run(stock.batchId);
    expect(sales.getInvoice(invoice.id).lines[0].mrpPaisePerPack).toBe(10_000);

    returns.postReturn({
      requestId: randomUUID(), invoiceId: invoice.id, refundMethod: 'CASH', reason: 'Partial return for reprint',
      lines: [{ salesInvoiceLineId: invoice.lines[0].id, quantityBase: 2, disposition: 'SALEABLE', reason: '' }],
    });
    const reprinted = sales.getInvoice(invoice.id);
    expect(reprinted).toMatchObject({
      totalPaise: 9500,
      returnedPaise: 1900,
      externalRefundPaise: 1900,
      netTotalPaise: 7600,
      netPaidPaise: 7600,
      balanceDuePaise: 0,
    });
    const html = renderInvoiceHtml(reprinted);
    expect(html).toContain('MRP');
    expect(html).toContain('100.00');
    expect(html).toContain('Original total');
    expect(html).toContain('Sales returns');
    expect(html).toContain('Net total');
    expect(html).toContain('76.00');
  });
});
