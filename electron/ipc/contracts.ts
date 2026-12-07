import { z } from 'zod';

const optionalText = (max: number) => z.string().trim().max(max).optional().default('');

export const emptyInputSchema = z.object({}).strict();

export const listMedicinesSchema = z.object({
  query: z.string().trim().max(100).optional().default(''),
  filter: z.enum(['ALL', 'INCOMPLETE', 'LOW', 'OUT', 'EXPIRING']).optional().default('ALL'),
}).strict();

export const createMedicineSchema = z.object({
  name: z.string().trim().min(2).max(160),
  genericName: optionalText(160),
  manufacturer: optionalText(160),
  strength: optionalText(80),
  dosageForm: optionalText(80),
  scheduleCategory: z.enum(['GENERAL', 'H', 'H1', 'X']).default('GENERAL'),
  baseUnit: z.string().trim().min(1).max(40),
  packLabel: z.string().trim().min(1).max(40),
  unitsPerPack: z.number().int().min(1).max(10000),
  barcode: optionalText(100),
  hsnCode: optionalText(20),
  defaultGstBps: z.number().int().min(0).max(10000).optional().default(0),
  gstTaxCategory: z.enum(['UNSET', 'TAXABLE', 'EXEMPT', 'NIL_RATED', 'NON_GST']).optional().default('UNSET'),
  gstCessBps: z.number().int().min(0).max(10000).optional().default(0),
  gstTaxProfileId: z.number().int().positive().nullable().optional().default(null),
  reorderLevelBase: z.number().int().min(0).max(10000000),
  rackLocation: optionalText(50),
}).strict();

export const updateMedicineSchema = z.object({
  medicineId: z.number().int().positive(),
  name: z.string().trim().min(2).max(160),
  genericName: optionalText(160),
  manufacturer: optionalText(160),
  strength: optionalText(80),
  dosageForm: optionalText(80),
  scheduleCategory: z.enum(['GENERAL', 'H', 'H1', 'X']),
  baseUnit: z.string().trim().min(1).max(40),
  packLabel: z.string().trim().min(1).max(40),
  unitsPerPack: z.number().int().min(1).max(10000),
  barcode: optionalText(100),
  hsnCode: optionalText(20),
  defaultGstBps: z.number().int().min(0).max(10000),
  gstTaxCategory: z.enum(['UNSET', 'TAXABLE', 'EXEMPT', 'NIL_RATED', 'NON_GST']).optional().default('UNSET'),
  gstCessBps: z.number().int().min(0).max(10000).optional().default(0),
  gstTaxProfileId: z.number().int().positive().nullable().optional().default(null),
  reorderLevelBase: z.number().int().min(0).max(10000000),
  rackLocation: optionalText(50),
}).strict();

export const receiveStockSchema = z.object({
  requestId: z.string().uuid(),
  medicineId: z.number().int().positive(),
  batchNumber: z.string().trim().min(1).max(80),
  expiryDate: z.iso.date(),
  expiryPrecision: z.enum(['DAY', 'MONTH']).optional(),
  packs: z.number().int().min(0).max(1000000),
  looseUnits: z.number().int().min(0).max(1000000),
  purchasePricePaisePerPack: z.number().int().min(0).max(1000000000),
  sellingPricePaisePerPack: z.number().int().min(0).max(1000000000),
  mrpPaisePerPack: z.number().int().min(0).max(1000000000),
  reason: optionalText(240),
}).strict();

export const listPatientsSchema = z.object({
  query: z.string().trim().max(100).optional().default(''),
}).strict();

export const listSuppliersSchema = z.object({
  query: z.string().trim().max(100).optional().default(''),
}).strict();

export const createSupplierSchema = z.object({
  name: z.string().trim().min(2).max(160),
  drugLicenceNumber: optionalText(100),
  gstin: optionalText(15),
  phone: optionalText(20),
  email: optionalText(160),
  address: optionalText(500),
}).strict();

export const updateSupplierSchema = createSupplierSchema.extend({
  supplierId: z.number().int().positive(),
}).strict();

export const createPatientSchema = z.object({
  fullName: z.string().trim().min(2).max(160),
  phone: z.string().trim().max(20).optional().default(''),
  ageYears: z.number().int().min(0).max(130).nullable().optional().default(null),
  sex: z.enum(['MALE', 'FEMALE', 'OTHER', 'NOT_STATED']).nullable().optional().default(null),
  address: optionalText(500),
  notes: optionalText(1000),
  outstandingReminderEnabled: z.boolean().optional().default(false),
  outstandingReminderDate: z.union([z.literal(''), z.iso.date()]).optional().default(''),
  outstandingReminderNote: optionalText(500),
}).strict();

export const updatePatientSchema = createPatientSchema.extend({
  patientId: z.number().int().positive(),
}).strict();

export const patientIdSchema = z.object({
  patientId: z.number().int().positive(),
}).strict();

export const collectPatientPaymentSchema = z.object({
  requestId: z.string().uuid(),
  patientId: z.number().int().positive(),
  amountPaise: z.number().int().positive().max(1000000000),
  paymentMethod: z.enum(['CASH', 'UPI', 'CARD', 'OTHER']),
  note: optionalText(500),
}).strict();

export const saveSettingsSchema = z.object({
  storeName: z.string().trim().min(2).max(160),
  storeSubtitle: z.string().trim().max(160),
  storeAddress: z.string().trim().max(500),
  storePhone: z.string().trim().max(20),
  drugLicenceNumber: z.string().trim().max(100),
  invoicePrefix: z.string().trim().min(1).max(10).regex(/^[A-Za-z0-9-]+$/),
  gstEnabled: z.boolean(),
  gstin: z.string().trim().max(15),
  gstRegisteredName: z.string().trim().max(160),
  gstStateCode: z.string().trim().regex(/^$|^[0-9]{2}$/),
  gstStateName: z.string().trim().max(100).optional().default(''),
  gstPriceBasis: z.enum(['INCLUSIVE', 'EXCLUSIVE']),
  gstDefaultPlaceOfSupplyCode: z.string().trim().regex(/^$|^[0-9]{2}$/),
  gstDefaultPlaceOfSupplyName: z.string().trim().max(100).optional().default(''),
  gstRegistrationType: z.literal('REGULAR').optional().default('REGULAR'),
  invoiceHeading: z.string().trim().min(2).max(80),
  invoiceFooter: z.string().trim().max(500),
  invoicePaperSize: z.enum(['A4', 'A5', 'THERMAL_80', 'THERMAL_58']),
  invoiceLayout: z.enum(['DETAILED', 'COMPACT']),
  invoiceShowPatientPhone: z.boolean(),
  invoiceShowPatientAddress: z.boolean(),
  invoiceShowPrescriber: z.boolean(),
  invoiceShowBatchExpiry: z.boolean(),
  invoiceShowHsn: z.boolean(),
  invoiceShowMrp: z.boolean(),
  invoiceShowGstBreakup: z.boolean(),
  invoiceShowPaymentMethod: z.boolean(),
  invoiceCopies: z.number().int().min(1).max(3),
  printerMode: z.enum(['SYSTEM_DIALOG', 'DIRECT']),
  printerName: z.string().trim().max(300),
  inventoryExpiryWarningDays: z.number().int().min(7).max(365),
  inventoryAllowNegativeStock: z.literal(false).optional().default(false),
  inventoryBlockExpiredSales: z.literal(true).optional().default(true),
  patientRequiredForSale: z.boolean(),
  backupRetentionCount: z.number().int().min(7).max(365),
  idleLockMinutes: z.number().int().min(1).max(120).optional().default(15),
  currency: z.literal('INR'),
}).strict().refine(
  (input) => input.printerMode !== 'DIRECT' || input.printerName.length > 0,
  { message: 'Select an installed printer before enabling direct printing.', path: ['printerName'] },
);

export const listGstProfilesSchema = z.object({
  includeInactive: z.boolean().optional().default(true),
}).strict();

export const saveGstProfileSchema = z.object({
  profileId: z.number().int().positive().optional(),
  code: z.string().trim().min(1).max(30).regex(/^[A-Za-z0-9-]+$/),
  name: z.string().trim().min(2).max(100),
  taxCategory: z.enum(['TAXABLE', 'EXEMPT', 'NIL_RATED', 'NON_GST']),
  gstBps: z.number().int().min(0).max(10000),
  cessBps: z.number().int().min(0).max(10000),
  isActive: z.boolean(),
  sortOrder: z.number().int().min(0).max(10000),
}).strict();

export const searchSaleableBatchesSchema = z.object({
  query: z.string().trim().min(1).max(100),
}).strict();

export const saleableBatchIdsSchema = z.object({
  batchIds: z.array(z.number().int().positive()).min(1).max(100),
}).strict();

export const postSaleSchema = z.object({
  requestId: z.string().uuid(),
  patientId: z.number().int().positive().nullable().optional().default(null),
  prescriberName: z.string().trim().max(160).optional().default(''),
  prescriberAddress: z.string().trim().max(500).optional().default(''),
  recipientName: z.string().trim().max(160).optional().default(''),
  recipientGstin: z.string().trim().max(15).optional().default(''),
  recipientAddress: z.string().trim().max(500).optional().default(''),
  placeOfSupplyStateCode: z.string().trim().regex(/^$|^[0-9]{2}$/).optional().default(''),
  paymentMethod: z.enum(['CASH', 'UPI', 'CARD', 'CREDIT', 'OTHER']),
  amountPaidPaise: z.number().int().min(0).max(1000000000).nullable().optional().default(null),
  expectedTotalPaise: z.number().int().min(0).max(1000000000).nullable().optional().default(null),
  discountPaise: z.number().int().min(0).max(1000000000),
  notes: z.string().trim().max(500).optional().default(''),
  lines: z.array(z.object({
    medicineId: z.number().int().positive(),
    batchId: z.number().int().positive(),
    quantityBase: z.number().int().positive().max(1000000),
  }).strict()).min(1).max(100),
}).strict();

const purchaseLineSchema = z.object({
  medicineId: z.number().int().positive(),
  batchNumber: z.string().trim().min(1).max(80),
  expiryDate: z.iso.date(),
  expiryPrecision: z.enum(['DAY', 'MONTH']).optional().default('DAY'),
  manufacturingDate: z.union([z.literal(''), z.iso.date()]).optional().default(''),
  purchasedPacks: z.number().int().min(0).max(1000000),
  purchasedLooseUnits: z.number().int().min(0).max(1000000),
  freePacks: z.number().int().min(0).max(1000000).optional().default(0),
  freeLooseUnits: z.number().int().min(0).max(1000000).optional().default(0),
  purchasePricePaisePerPack: z.number().int().min(0).max(1000000000),
  sellingPricePaisePerPack: z.number().int().min(0).max(1000000000),
  mrpPaisePerPack: z.number().int().min(0).max(1000000000),
  discountPaise: z.number().int().min(0).max(1000000000).optional().default(0),
  gstBps: z.number().int().min(0).max(10000).optional().default(0),
  cessBps: z.number().int().min(0).max(10000).optional().default(0),
  rackLocation: optionalText(50),
}).strict().refine(
  (line) => line.purchasedPacks > 0 || line.purchasedLooseUnits > 0
    || line.freePacks > 0 || line.freeLooseUnits > 0,
  { message: 'Enter a purchased or free quantity.' },
);

export const postPurchaseSchema = z.object({
  requestId: z.string().uuid(),
  supplierId: z.number().int().positive(),
  supplierInvoiceNumber: z.string().trim().min(1).max(100),
  invoiceDate: z.iso.date(),
  notes: optionalText(1000),
  lines: z.array(purchaseLineSchema).min(1).max(100),
}).strict();

export const postPurchaseReturnSchema = z.object({
  requestId: z.string().uuid(),
  purchaseId: z.number().int().positive(),
  settlementMethod: z.enum(['CREDIT_NOTE', 'CASH', 'BANK', 'OTHER']),
  supplierCreditNoteNumber: optionalText(100),
  reason: z.string().trim().min(3).max(500),
  lines: z.array(z.object({
    purchaseInvoiceLineId: z.number().int().positive(),
    paidQuantityBase: z.number().int().min(0).max(1000000),
    freeQuantityBase: z.number().int().min(0).max(1000000),
    stockSource: z.enum(['SALEABLE', 'QUARANTINE']),
  }).strict().refine(
    (line) => line.paidQuantityBase > 0 || line.freeQuantityBase > 0,
    { message: 'Enter a paid or free return quantity.' },
  )).min(1).max(100),
}).strict().refine(
  (input) => input.settlementMethod !== 'CREDIT_NOTE' || input.supplierCreditNoteNumber.length > 0,
  { message: 'Enter the supplier credit note number.', path: ['supplierCreditNoteNumber'] },
);

export const listPurchaseReturnsSchema = z.object({
  query: z.string().trim().max(100).optional().default(''),
  limit: z.number().int().min(1).max(500).optional().default(100),
}).strict();

export const listPurchasesSchema = z.object({
  query: z.string().trim().max(100).optional().default(''),
  limit: z.number().int().min(1).max(500).optional().default(100),
}).strict();

export const purchaseIdSchema = z.object({
  purchaseId: z.number().int().positive(),
}).strict();

export const postSalesReturnSchema = z.object({
  requestId: z.string().uuid(),
  invoiceId: z.number().int().positive(),
  refundMethod: z.enum(['CASH', 'UPI', 'CARD', 'CREDIT', 'OTHER']),
  reason: z.string().trim().min(3).max(500),
  lines: z.array(z.object({
    salesInvoiceLineId: z.number().int().positive(),
    quantityBase: z.number().int().positive().max(1000000),
    disposition: z.enum(['SALEABLE', 'QUARANTINE']),
    reason: optionalText(240),
  }).strict()).min(1).max(100),
}).strict();

export const listReturnsSchema = z.object({
  query: z.string().trim().max(100).optional().default(''),
  limit: z.number().int().min(1).max(500).optional().default(100),
}).strict();

export const listAdjustmentBatchesSchema = z.object({
  query: z.string().trim().max(100).optional().default(''),
  limit: z.number().int().min(1).max(500).optional().default(100),
}).strict();

export const postStockAdjustmentSchema = z.object({
  requestId: z.string().uuid(),
  batchId: z.number().int().positive(),
  adjustmentType: z.enum([
    'ADD_SALEABLE',
    'REMOVE_SALEABLE',
    'QUARANTINE',
    'RELEASE_QUARANTINE',
    'DISPOSE_QUARANTINE',
  ]),
  quantityBase: z.number().int().positive().max(1000000),
  reason: z.string().trim().min(3).max(500),
}).strict();

export const listStockAdjustmentsSchema = z.object({
  query: z.string().trim().max(100).optional().default(''),
  limit: z.number().int().min(1).max(500).optional().default(100),
}).strict();

export const listExpirySchema = z.object({
  window: z.enum(['EXPIRED', '30', '60', '90', '180', 'ALL']).optional().default('90'),
  query: z.string().trim().max(100).optional().default(''),
}).strict();

export const operationalReportSchema = z.object({
  dateFrom: z.iso.date(),
  dateTo: z.iso.date(),
}).strict();

export const listSalesSchema = z.object({
  query: z.string().trim().max(100).optional().default(''),
  limit: z.number().int().min(1).max(500).optional().default(100),
  returnableOnly: z.boolean().optional().default(false),
}).strict();

export const invoiceIdSchema = z.object({
  invoiceId: z.number().int().positive(),
}).strict();

export const authSetupSchema = z.object({
  ownerName: z.string().trim().min(2).max(100),
  pin: z.string().regex(/^\d{6,12}$/, 'PIN must contain 6 to 12 digits.'),
}).strict();

export const authUnlockSchema = z.object({
  pin: z.string().regex(/^\d{6,12}$/, 'PIN must contain 6 to 12 digits.'),
}).strict();

export const authChangePinSchema = z.object({
  currentPin: z.string().regex(/^\d{6,12}$/, 'Current PIN must contain 6 to 12 digits.'),
  newPin: z.string().regex(/^\d{6,12}$/, 'New PIN must contain 6 to 12 digits.'),
}).strict().refine(
  (input) => input.currentPin !== input.newPin,
  { message: 'New PIN must be different from the current PIN.', path: ['newPin'] },
);

export const exportBackupSchema = z.object({
  format: z.enum(['ENCRYPTED', 'PLAINTEXT']),
  passphrase: z.string().max(128).optional().default(''),
}).strict().refine(
  (input) => input.format !== 'ENCRYPTED' || input.passphrase.length >= 8,
  { message: 'Use a backup passphrase of at least 8 characters.', path: ['passphrase'] },
);

export const stageProtectedRestoreSchema = z.object({
  filePath: z.string().trim().min(1).max(1000),
  passphrase: z.string().min(1).max(128),
}).strict();

export type CreateMedicineInput = z.infer<typeof createMedicineSchema>;
export type UpdateMedicineInput = z.infer<typeof updateMedicineSchema>;
export type ReceiveStockInput = z.infer<typeof receiveStockSchema>;
export type CreatePatientInput = z.infer<typeof createPatientSchema>;
export type UpdatePatientInput = z.infer<typeof updatePatientSchema>;
export type CollectPatientPaymentInput = z.infer<typeof collectPatientPaymentSchema>;
export type CreateSupplierInput = z.infer<typeof createSupplierSchema>;
export type UpdateSupplierInput = z.infer<typeof updateSupplierSchema>;
export type SaveSettingsInput = z.infer<typeof saveSettingsSchema>;
export type SaveGstProfileInput = z.infer<typeof saveGstProfileSchema>;
export type PostSaleInput = z.infer<typeof postSaleSchema>;
export type PostPurchaseInput = z.infer<typeof postPurchaseSchema>;
export type PostPurchaseReturnInput = z.infer<typeof postPurchaseReturnSchema>;
export type PostSalesReturnInput = z.infer<typeof postSalesReturnSchema>;
export type PostStockAdjustmentInput = z.infer<typeof postStockAdjustmentSchema>;
export type AuthSetupInput = z.infer<typeof authSetupSchema>;
export type AuthUnlockInput = z.infer<typeof authUnlockSchema>;
export type AuthChangePinInput = z.infer<typeof authChangePinSchema>;

export type CreateSupplierRequest = z.input<typeof createSupplierSchema>;
export type CreateMedicineRequest = z.input<typeof createMedicineSchema>;
export type UpdateMedicineRequest = z.input<typeof updateMedicineSchema>;
export type UpdateSupplierRequest = z.input<typeof updateSupplierSchema>;
export type PostPurchaseRequest = z.input<typeof postPurchaseSchema>;
export type PostPurchaseReturnRequest = z.input<typeof postPurchaseReturnSchema>;
