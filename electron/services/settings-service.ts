import type { AppDatabase } from '../core/database';
import { AppError } from '../core/errors';
import { gstStateName, isKnownGstStateCode, normalizeGstin, validateGstin } from '../core/gst';
import type { SaveSettingsInput } from '../ipc/contracts';
import { AuditService } from './audit-service';

export type AppSettings = {
  storeName: string;
  storeSubtitle: string;
  storeAddress: string;
  storePhone: string;
  drugLicenceNumber: string;
  invoicePrefix: string;
  gstEnabled: boolean;
  gstin: string;
  gstRegisteredName: string;
  gstStateCode: string;
  gstStateName: string;
  gstPriceBasis: 'INCLUSIVE' | 'EXCLUSIVE';
  gstDefaultPlaceOfSupplyCode: string;
  gstDefaultPlaceOfSupplyName: string;
  gstRegistrationType: 'REGULAR';
  invoiceHeading: string;
  invoiceFooter: string;
  invoicePaperSize: 'A4' | 'A5' | 'THERMAL_80' | 'THERMAL_58';
  invoiceLayout: 'DETAILED' | 'COMPACT';
  invoiceShowPatientPhone: boolean;
  invoiceShowPatientAddress: boolean;
  invoiceShowPrescriber: boolean;
  invoiceShowBatchExpiry: boolean;
  invoiceShowHsn: boolean;
  invoiceShowMrp: boolean;
  invoiceShowGstBreakup: boolean;
  invoiceShowPaymentMethod: boolean;
  invoiceCopies: number;
  printerMode: 'SYSTEM_DIALOG' | 'DIRECT';
  printerName: string;
  inventoryExpiryWarningDays: number;
  inventoryAllowNegativeStock: false;
  inventoryBlockExpiredSales: true;
  patientRequiredForSale: boolean;
  backupRetentionCount: number;
  idleLockMinutes: number;
  currency: 'INR';
};

export class SettingsService {
  private readonly audit: AuditService;

  constructor(private readonly db: AppDatabase) {
    this.audit = new AuditService(db);
  }

  getSettings(): AppSettings {
    const rows = this.db.prepare('SELECT key, value FROM app_settings').all() as Array<{ key: string; value: string }>;
    const values = Object.fromEntries(rows.map((row) => [row.key, row.value]));
    return {
      storeName: values.store_name ?? 'Madina Medical',
      storeSubtitle: values.store_subtitle ?? 'Pharmacy & Patient Care',
      storeAddress: values.store_address ?? '',
      storePhone: values.store_phone ?? '',
      drugLicenceNumber: values.drug_licence_number ?? '',
      invoicePrefix: values.invoice_prefix ?? 'MM',
      gstEnabled: values.gst_enabled === 'true',
      gstin: values.gstin ?? '',
      gstRegisteredName: values.gst_registered_name ?? '',
      gstStateCode: values.gst_state_code ?? '',
      gstStateName: gstStateName(values.gst_state_code ?? ''),
      gstPriceBasis: values.gst_price_basis === 'EXCLUSIVE' ? 'EXCLUSIVE' : 'INCLUSIVE',
      gstDefaultPlaceOfSupplyCode: values.gst_default_place_of_supply_code ?? '',
      gstDefaultPlaceOfSupplyName: gstStateName(values.gst_default_place_of_supply_code ?? ''),
      gstRegistrationType: 'REGULAR',
      invoiceHeading: values.invoice_heading ?? 'Retail Invoice',
      invoiceFooter: values.invoice_footer ?? 'Thank you. Please check medicines and expiry before leaving the counter.',
      invoicePaperSize: ['A4', 'A5', 'THERMAL_80', 'THERMAL_58'].includes(values.invoice_paper_size)
        ? values.invoice_paper_size as AppSettings['invoicePaperSize']
        : 'A5',
      invoiceLayout: values.invoice_layout === 'COMPACT' ? 'COMPACT' : 'DETAILED',
      invoiceShowPatientPhone: values.invoice_show_patient_phone !== 'false',
      invoiceShowPatientAddress: values.invoice_show_patient_address !== 'false',
      invoiceShowPrescriber: values.invoice_show_prescriber !== 'false',
      invoiceShowBatchExpiry: values.invoice_show_batch_expiry !== 'false',
      invoiceShowHsn: values.invoice_show_hsn !== 'false',
      invoiceShowMrp: values.invoice_show_mrp !== 'false',
      invoiceShowGstBreakup: values.invoice_show_gst_breakup !== 'false',
      invoiceShowPaymentMethod: values.invoice_show_payment_method !== 'false',
      invoiceCopies: Math.min(3, Math.max(1, Number(values.invoice_copies ?? 1) || 1)),
      printerMode: values.printer_mode === 'DIRECT' ? 'DIRECT' : 'SYSTEM_DIALOG',
      printerName: values.printer_name ?? '',
      inventoryExpiryWarningDays: Math.min(365, Math.max(7, Number(values.inventory_expiry_warning_days ?? 90) || 90)),
      inventoryAllowNegativeStock: false,
      inventoryBlockExpiredSales: true,
      patientRequiredForSale: values.patient_required_for_sale === 'true',
      backupRetentionCount: Math.min(365, Math.max(7, Number(values.backup_retention_count ?? 30) || 30)),
      idleLockMinutes: Math.min(120, Math.max(1, Number(values.idle_lock_minutes ?? 15) || 15)),
      currency: 'INR',
    };
  }

  saveSettings(input: SaveSettingsInput): AppSettings {
    if (input.printerMode === 'DIRECT' && !input.printerName.trim()) {
      throw new AppError('PRINTER_NOT_SELECTED', 'Select an installed printer before enabling direct printing.');
    }
    const gstin = normalizeGstin(input.gstin);
    const gstinValidation = gstin ? validateGstin(gstin) : null;
    if (gstinValidation && !gstinValidation.valid) {
      throw new AppError('INVALID_GSTIN', gstinValidation.error);
    }
    if (input.gstStateCode && !isKnownGstStateCode(input.gstStateCode)) {
      throw new AppError('INVALID_GST_STATE', 'Select a valid Indian GST state or Union Territory.');
    }
    if (input.gstDefaultPlaceOfSupplyCode
      && !isKnownGstStateCode(input.gstDefaultPlaceOfSupplyCode)) {
      throw new AppError('INVALID_PLACE_OF_SUPPLY', 'Select a valid default place of supply.');
    }
    if (gstinValidation?.valid && input.gstStateCode
      && gstinValidation.stateCode !== input.gstStateCode) {
      throw new AppError('GSTIN_STATE_MISMATCH', 'The selected business state must match the first two digits of the GSTIN.');
    }
    if (input.gstEnabled) {
      if (!gstinValidation?.valid) {
        throw new AppError('INVALID_GSTIN', 'Enter a checksum-valid GSTIN before enabling GST billing.');
      }
      if (!input.gstRegisteredName.trim()) {
        throw new AppError('GST_REGISTERED_NAME_REQUIRED', 'Enter the legal name registered under GST.');
      }
      if (!input.gstStateCode) {
        throw new AppError('GST_STATE_REQUIRED', 'Select the pharmacy GST registration state.');
      }
      if (!input.storeAddress.trim()) {
        throw new AppError('GST_ADDRESS_REQUIRED', 'Enter the pharmacy address before enabling GST billing.');
      }
    }

    const updates: Record<string, string> = {
      store_name: input.storeName,
      store_subtitle: input.storeSubtitle,
      store_address: input.storeAddress,
      store_phone: input.storePhone,
      drug_licence_number: input.drugLicenceNumber,
      invoice_prefix: input.invoicePrefix.toUpperCase(),
      gst_enabled: String(input.gstEnabled),
      gstin,
      gst_registered_name: input.gstRegisteredName,
      gst_state_code: input.gstStateCode,
      gst_price_basis: input.gstPriceBasis,
      gst_default_place_of_supply_code: input.gstDefaultPlaceOfSupplyCode || input.gstStateCode,
      gst_registration_type: 'REGULAR',
      invoice_heading: input.invoiceHeading,
      invoice_footer: input.invoiceFooter,
      invoice_paper_size: input.invoicePaperSize,
      invoice_layout: input.invoiceLayout,
      invoice_show_patient_phone: String(input.invoiceShowPatientPhone),
      invoice_show_patient_address: String(input.invoiceShowPatientAddress),
      invoice_show_prescriber: String(input.invoiceShowPrescriber),
      invoice_show_batch_expiry: String(input.invoiceShowBatchExpiry),
      invoice_show_hsn: String(input.invoiceShowHsn),
      invoice_show_mrp: String(input.invoiceShowMrp),
      invoice_show_gst_breakup: String(input.invoiceShowGstBreakup),
      invoice_show_payment_method: String(input.invoiceShowPaymentMethod),
      invoice_copies: String(input.invoiceCopies),
      printer_mode: input.printerMode,
      printer_name: input.printerName,
      inventory_expiry_warning_days: String(input.inventoryExpiryWarningDays),
      inventory_allow_negative_stock: 'false',
      inventory_block_expired_sales: 'true',
      patient_required_for_sale: String(input.patientRequiredForSale),
      backup_retention_count: String(input.backupRetentionCount),
      idle_lock_minutes: String(input.idleLockMinutes ?? 15),
    };

    const save = this.db.transaction(() => {
      const statement = this.db.prepare(`
        INSERT INTO app_settings(key, value, updated_at_utc)
        VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
        ON CONFLICT(key) DO UPDATE SET
          value = excluded.value,
          updated_at_utc = excluded.updated_at_utc
      `);
      for (const [key, value] of Object.entries(updates)) statement.run(key, value);
      this.audit.record('SETTINGS_UPDATED', 'APP_SETTINGS', 'singleton', {
        changedKeys: Object.keys(updates),
        gstEnabled: input.gstEnabled,
      });
    });
    save();
    return this.getSettings();
  }
}
