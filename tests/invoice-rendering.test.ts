import { describe, expect, it } from 'vitest';
import { assertPrinterAvailable, renderPrinterTestHtml } from '../electron/services/invoice-printing';
import type { AppSettings } from '../electron/services/settings-service';

describe('direct printing configuration', () => {
  it('checks the OS device ID before a printer can be saved or used', () => {
    expect(() => assertPrinterAvailable('receipt-01', [{ name: 'receipt-01' }])).not.toThrow();
    expect(() => assertPrinterAvailable('', [])).toThrow('Select an installed printer');
    expect(() => assertPrinterAvailable('old-receipt', [{ name: 'receipt-01' }])).toThrow('no longer available');
  });
});

const settings: AppSettings = {
  storeName: 'Madina <Medical>',
  storeSubtitle: '',
  storeAddress: '',
  storePhone: '',
  drugLicenceNumber: '',
  invoicePrefix: 'MM',
  gstEnabled: false,
  gstin: '',
  gstRegisteredName: '',
  gstStateCode: '',
  gstStateName: '',
  gstPriceBasis: 'INCLUSIVE',
  gstDefaultPlaceOfSupplyCode: '',
  gstDefaultPlaceOfSupplyName: '',
  gstRegistrationType: 'REGULAR',
  invoiceHeading: 'Retail Invoice',
  invoiceFooter: '',
  invoicePaperSize: 'THERMAL_80',
  invoiceLayout: 'COMPACT',
  invoiceShowPatientPhone: true,
  invoiceShowPatientAddress: true,
  invoiceShowPrescriber: true,
  invoiceShowBatchExpiry: true,
  invoiceShowHsn: true,
  invoiceShowMrp: true,
  invoiceShowGstBreakup: true,
  invoiceShowPaymentMethod: true,
  invoiceCopies: 1,
  printerMode: 'DIRECT',
  printerName: 'Counter & Receipt',
  inventoryExpiryWarningDays: 90,
  inventoryAllowNegativeStock: false,
  inventoryBlockExpiredSales: true,
  patientRequiredForSale: false,
  backupRetentionCount: 30,
  currency: 'INR',
};

describe('invoice and printer rendering', () => {
  it('renders a safe calibration page using the selected thermal format', () => {
    const html = renderPrinterTestHtml(settings);
    expect(html).toContain('@page { size: 80mm auto');
    expect(html).toContain('PRINTER CALIBRATION TEST');
    expect(html).toContain('Counter &amp; Receipt');
    expect(html).toContain('Madina &lt;Medical&gt;');
    expect(html).not.toContain('Madina <Medical>');
  });
});
