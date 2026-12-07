import type {
  CreateMedicineRequest, CreateSupplierRequest, PostPurchaseRequest, PostPurchaseReturnRequest,
  SaveGstProfileInput, UpdateMedicineRequest, UpdateSupplierRequest,
} from '../electron/ipc/contracts';
import type { ReturnablePurchase } from '../electron/services/purchase-return-service';

export type { ReturnablePurchase } from '../electron/services/purchase-return-service';

export type ApiError = {
  code: string;
  message: string;
  fieldErrors?: Record<string, string[]>;
};

export type ApiResult<T> = { ok: true; data: T } | { ok: false; error: ApiError };

export type AuthStatus = {
  setupRequired: boolean;
  unlocked: boolean;
  ownerName: string;
  lockedUntilUtc: string;
};

export type Medicine = {
  id: number;
  medicineCode: string;
  name: string;
  genericName: string;
  manufacturer: string;
  strength: string;
  dosageForm: string;
  scheduleCategory: string;
  baseUnit: string;
  packLabel: string;
  unitsPerPack: number | null;
  barcode: string;
  hsnCode: string;
  defaultGstBps: number | null;
  gstTaxCategory: 'UNSET' | 'TAXABLE' | 'EXEMPT' | 'NIL_RATED' | 'NON_GST';
  gstCessBps: number;
  gstTaxProfileId: number | null;
  reorderLevelBase: number | null;
  rackLocation: string;
  sourceCategory: string;
  sourceItemName: string;
  sourceVariant: string;
  completionStatus: 'INCOMPLETE' | 'COMPLETE';
  totalQuantityBase: number;
  nextExpiryDate: string | null;
  activeBatchCount: number;
  hasBatchHistory: boolean;
  stockStatus: 'INCOMPLETE' | 'IN_STOCK' | 'LOW' | 'OUT';
  isExpiringSoon: boolean;
};

export type Patient = {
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
};

export type PatientHistory = {
  patient: Patient;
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
};

export type Supplier = {
  id: number;
  name: string;
  drugLicenceNumber: string;
  gstin: string;
  phone: string;
  email: string;
  address: string;
  isActive: boolean;
  purchaseCount: number;
  totalPurchasesPaise: number;
  createdAtUtc: string;
  updatedAtUtc: string;
};

export type PurchaseListItem = {
  id: number;
  supplierId: number;
  supplierName: string;
  supplierInvoiceNumber: string;
  invoiceDate: string;
  subtotalPaise: number;
  discountPaise: number;
  taxPaise: number;
  totalPaise: number;
  status: string;
  createdAtUtc: string;
  lineCount: number;
  receivedQuantityBase: number;
};

export type PurchaseDetail = PurchaseListItem & {
  supplierGstin: string;
  supplierDrugLicenceNumber: string;
  notes: string;
  lines: Array<{
    id: number;
    medicineId: number;
    batchId: number;
    medicineName: string;
    hsnCode: string;
    batchNumber: string;
    expiryDate: string;
    manufacturingDate: string;
    unitsPerPack: number;
    packLabel: string;
    baseUnit: string;
    purchasedQuantityBase: number;
    freeQuantityBase: number;
    receivedQuantityBase: number;
    purchasePricePaisePerPack: number;
    sellingPricePaisePerPack: number;
    mrpPaisePerPack: number;
    lineSubtotalPaise: number;
    discountPaise: number;
    gstBps: number;
    taxPaise: number;
    lineTotalPaise: number;
  }>;
};

export type PurchaseReturn = {
  id: number;
  returnNumber: string;
  purchaseId: number;
  supplierInvoiceNumber: string;
  supplierName: string;
  settlementMethod: string;
  supplierCreditNoteNumber: string;
  totalReturnPaise: number;
  reason: string;
  status: string;
  createdAtUtc: string;
  lineCount: number;
  paidQuantityBase: number;
  freeQuantityBase: number;
  quarantineQuantityBase: number;
};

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

export type GstState = { code: string; name: string };

export type GstTaxProfile = {
  id: number;
  code: string;
  name: string;
  taxCategory: 'TAXABLE' | 'EXEMPT' | 'NIL_RATED' | 'NON_GST';
  gstBps: number;
  cessBps: number;
  isActive: boolean;
  sortOrder: number;
};

export type DashboardSummary = {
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
};

export type GstReport = {
  dateFrom: string;
  dateTo: string;
  gstEnabled: boolean;
  summary: {
    outputTaxablePaise: number; outputCgstPaise: number; outputSgstPaise: number;
    outputUtgstPaise: number; outputIgstPaise: number; outputCessPaise: number;
    outputExemptSupplyPaise: number; outputNilRatedSupplyPaise: number; outputNonGstSupplyPaise: number;
    salesReturnTaxablePaise: number; salesReturnTaxPaise: number; netOutputTaxPaise: number;
    inputTaxablePaise: number; inputTaxPaise: number; purchaseReturnTaxPaise: number; netInputTaxPaise: number;
  };
  hsnSummary: Array<{
    hsnCode: string; taxCategory: string; gstBps: number; baseUnit: string; quantityBase: number;
    taxablePaise: number; cgstPaise: number; sgstPaise: number; utgstPaise: number;
    igstPaise: number; cessPaise: number; totalPaise: number;
  }>;
};

export type BackupItem = {
  fileName: string;
  filePath: string;
  sizeBytes: number;
  createdAtUtc: string;
  encrypted: boolean;
  protectionMode: 'DPAPI' | 'PASSPHRASE' | 'PLAINTEXT';
  isLegacyLocation: boolean;
};

export type AclInspectionReport = {
  supported: boolean;
  path: string;
  exists: boolean;
  inheritanceDisabled: boolean;
  currentUserAccount: string;
  currentUserSid: string;
  currentUserHasFullControl: boolean;
  systemHasFullControl: boolean;
  administratorsHaveFullControl: boolean;
  unexpectedPrincipals: string[];
  rawIdentities: Array<{ identity: string; rights: string; inherited: boolean }>;
  error?: string;
};

export type BackupHealthSummary = {
  localMaxAgeHours: number;
  offDeviceMaxAgeHours: number;
  latestLocalBackupAtUtc: string | null;
  localBackupAgeHours: number | null;
  localBackupAvailable: boolean;
  localBackupStale: boolean;
  latestOffDeviceExportAtUtc: string | null;
  offDeviceExportAgeHours: number | null;
  offDeviceExportAvailable: boolean;
  offDeviceExportStale: boolean;
  aclReport: AclInspectionReport;
};

export type BackupListData = {
  directory: string;
  legacyDirectories: string[];
  cloudSyncedWarning: boolean;
  dpapiProtected: boolean;
  backups: BackupItem[];
  legacyBackups: BackupItem[];
  health?: BackupHealthSummary;
};

export type SaleableBatch = {
  medicineId: number;
  medicineCode: string;
  barcode: string;
  medicineName: string;
  genericName: string;
  strength: string;
  scheduleCategory: string;
  billingRestrictedReason: string;
  unitsPerPack: number;
  baseUnit: string;
  packLabel: string;
  batchId: number;
  batchNumber: string;
  expiryDate: string;
  quantityAvailableBase: number;
  sellingPricePaisePerPack: number;
  mrpPaisePerPack: number;
  hsnCode: string;
  gstTaxCategory: 'UNSET' | 'TAXABLE' | 'EXEMPT' | 'NIL_RATED' | 'NON_GST';
  gstBps: number;
  cessBps: number;
};

export type InvoiceDetail = {
  id: number;
  invoiceNumber: string;
  patientId: number | null;
  patientName: string;
  patientPhone: string;
  prescriberName: string;
  prescriberAddress: string;
  subtotalPaise: number;
  discountPaise: number;
  taxPaise: number;
  totalPaise: number;
  amountPaidPaise: number;
  returnedPaise: number;
  externalRefundPaise: number;
  creditReductionPaise: number;
  netTotalPaise: number;
  netPaidPaise: number;
  balanceDuePaise: number;
  paymentStatus: 'PAID' | 'PARTIAL' | 'DUE';
  paymentMethod: string;
  status: string;
  createdAtUtc: string;
  storeName: string;
  storeAddress: string;
  storePhone: string;
  drugLicenceNumber: string;
  gstin: string;
  gstEnabled: boolean;
  gstRegisteredName: string;
  supplierStateCode: string;
  recipientName: string;
  recipientGstin: string;
  recipientAddress: string;
  placeOfSupplyStateCode: string;
  placeOfSupplyStateName: string;
  gstSupplyType: 'NONE' | 'INTRA_STATE' | 'INTER_STATE' | 'INTRA_UT';
  gstPriceBasis: 'INCLUSIVE' | 'EXCLUSIVE';
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  utgstPaise: number;
  igstPaise: number;
  cessPaise: number;
  notes: string;
  lines: Array<{
    id: number;
    medicineId: number;
    batchId: number;
    medicineName: string;
    batchNumber: string;
    expiryDate: string;
    quantityBase: number;
    unitsPerPack: number;
    baseUnit: string;
    packLabel: string;
    sellingPricePaisePerPack: number;
    mrpPaisePerPack: number;
    lineSubtotalPaise: number;
    discountPaise: number;
    taxPaise: number;
    lineTotalPaise: number;
    taxablePaise: number;
    cgstPaise: number;
    sgstPaise: number;
    utgstPaise: number;
    igstPaise: number;
    cessPaise: number;
    hsnCode: string;
    gstTaxCategory: 'UNSET' | 'TAXABLE' | 'EXEMPT' | 'NIL_RATED' | 'NON_GST';
    gstBps: number;
    cessBps: number;
  }>;
};

export type SaleListItem = {
  id: number;
  invoiceNumber: string;
  patientName: string;
  patientPhone: string;
  totalPaise: number;
  amountPaidPaise: number;
  returnedPaise: number;
  externalRefundPaise: number;
  creditReductionPaise: number;
  netTotalPaise: number;
  netPaidPaise: number;
  balanceDuePaise: number;
  paymentStatus: 'PAID' | 'PARTIAL' | 'DUE';
  paymentMethod: string;
  status: string;
  createdAtUtc: string;
  itemCount: number;
};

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

export type SalesReturn = {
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

export type AdjustmentBatch = {
  batchId: number;
  medicineId: number;
  medicineName: string;
  medicineCode: string;
  batchNumber: string;
  expiryDate: string;
  unitsPerPack: number;
  packLabel: string;
  baseUnit: string;
  saleableQuantityBase: number;
  quarantinedQuantityBase: number;
  status: string;
};

export type StockAdjustment = {
  id: number;
  adjustmentNumber: string;
  medicineName: string;
  batchNumber: string;
  adjustmentType: 'ADD_SALEABLE' | 'REMOVE_SALEABLE' | 'QUARANTINE' | 'RELEASE_QUARANTINE' | 'DISPOSE_QUARANTINE';
  quantityBase: number;
  saleableBeforeBase: number;
  saleableAfterBase: number;
  quarantineBeforeBase: number;
  quarantineAfterBase: number;
  reason: string;
  createdAtUtc: string;
};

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

export type MadinaBridge = {
  getAppInfo(): Promise<ApiResult<{ appName: string; version: string; platform: string; isPackaged: boolean }>>;
  getAuthStatus(): Promise<ApiResult<AuthStatus>>;
  setupOwner(input: { ownerName: string; pin: string }): Promise<ApiResult<AuthStatus>>;
  unlockApp(pin: string): Promise<ApiResult<AuthStatus>>;
  lockApp(): Promise<ApiResult<AuthStatus>>;
  touchSession(): Promise<ApiResult<{ unlocked: boolean }>>;
  changeOwnerPin(input: { currentPin: string; newPin: string }): Promise<ApiResult<AuthStatus>>;
  getDashboardSummary(): Promise<ApiResult<DashboardSummary>>;
  listMedicines(input: { query?: string; filter?: 'ALL' | 'INCOMPLETE' | 'LOW' | 'OUT' | 'EXPIRING' }): Promise<ApiResult<Medicine[]>>;
  createMedicine(input: CreateMedicineRequest): Promise<ApiResult<Medicine>>;
  updateMedicine(input: UpdateMedicineRequest): Promise<ApiResult<Medicine>>;
  receiveStock(input: Record<string, unknown>): Promise<ApiResult<{ batchId: number; quantityAddedBase: number; balanceBase: number }>>;
  listBatches(medicineId: number): Promise<ApiResult<unknown[]>>;
  listPatients(query?: string): Promise<ApiResult<Patient[]>>;
  createPatient(input: Record<string, unknown>): Promise<ApiResult<Patient>>;
  updatePatient(input: Record<string, unknown>): Promise<ApiResult<Patient>>;
  getPatientHistory(patientId: number): Promise<ApiResult<PatientHistory>>;
  collectPatientPayment(input: Record<string, unknown>): Promise<ApiResult<{
    id: number;
    receiptNumber: string;
    patientId: number;
    amountPaise: number;
    paymentMethod: string;
    note: string;
    createdAtUtc: string;
    remainingOutstandingPaise: number;
  }>>;
  listSuppliers(query?: string): Promise<ApiResult<Supplier[]>>;
  createSupplier(input: CreateSupplierRequest): Promise<ApiResult<Supplier>>;
  updateSupplier(input: UpdateSupplierRequest): Promise<ApiResult<Supplier>>;
  postPurchase(input: PostPurchaseRequest): Promise<ApiResult<PurchaseDetail>>;
  listPurchases(input: { query?: string; limit?: number }): Promise<ApiResult<PurchaseListItem[]>>;
  getPurchase(purchaseId: number): Promise<ApiResult<PurchaseDetail>>;
  getReturnablePurchase(purchaseId: number): Promise<ApiResult<ReturnablePurchase>>;
  postPurchaseReturn(input: PostPurchaseReturnRequest): Promise<ApiResult<PurchaseReturn>>;
  listPurchaseReturns(input: { query?: string; limit?: number }): Promise<ApiResult<PurchaseReturn[]>>;
  searchSaleableBatches(query: string): Promise<ApiResult<SaleableBatch[]>>;
  getSaleableBatches(batchIds: number[]): Promise<ApiResult<SaleableBatch[]>>;
  postSale(input: Record<string, unknown>): Promise<ApiResult<InvoiceDetail>>;
  listSales(input: { query?: string; limit?: number; returnableOnly?: boolean }): Promise<ApiResult<SaleListItem[]>>;
  getInvoice(invoiceId: number): Promise<ApiResult<InvoiceDetail>>;
  getReturnableInvoice(invoiceId: number): Promise<ApiResult<ReturnableInvoice>>;
  postSalesReturn(input: Record<string, unknown>): Promise<ApiResult<SalesReturn>>;
  listSalesReturns(input: { query?: string; limit?: number }): Promise<ApiResult<SalesReturn[]>>;
  listAdjustmentBatches(input: { query?: string; limit?: number }): Promise<ApiResult<AdjustmentBatch[]>>;
  postStockAdjustment(input: Record<string, unknown>): Promise<ApiResult<StockAdjustment>>;
  listStockAdjustments(input: { query?: string; limit?: number }): Promise<ApiResult<StockAdjustment[]>>;
  listExpiry(input: { window?: 'EXPIRED' | '30' | '60' | '90' | '180' | 'ALL'; query?: string }): Promise<ApiResult<ExpiryItem[]>>;
  getOperationalReport(input: { dateFrom: string; dateTo: string }): Promise<ApiResult<OperationalReport>>;
  getGstReport(input: { dateFrom: string; dateTo: string }): Promise<ApiResult<GstReport>>;
  printInvoice(invoiceId: number): Promise<ApiResult<{ printed: boolean }>>;
  listPrinters(): Promise<ApiResult<Array<{ name: string; displayName: string; description: string; isDefault?: boolean }>>>;
  testPrinter(input: Record<string, unknown>): Promise<ApiResult<{ printed: boolean }>>;
  getSettings(): Promise<ApiResult<AppSettings>>;
  saveSettings(input: Record<string, unknown>): Promise<ApiResult<AppSettings>>;
  listGstStates(): Promise<ApiResult<GstState[]>>;
  listGstProfiles(includeInactive?: boolean): Promise<ApiResult<GstTaxProfile[]>>;
  saveGstProfile(input: SaveGstProfileInput): Promise<ApiResult<GstTaxProfile>>;
  listBackups(): Promise<ApiResult<BackupListData>>;
  createBackup(): Promise<ApiResult<BackupItem>>;
  exportBackup(input: { format: 'ENCRYPTED' | 'PLAINTEXT'; passphrase?: string }): Promise<ApiResult<
    | { cancelled: true }
    | { cancelled: false; filePath: string; sizeBytes: number; sha256: string; encrypted: boolean }
  >>;
  chooseAndStageRestore(): Promise<ApiResult<
    | { cancelled: true }
    | { cancelled: false; needsPassphrase: true; filePath: string; sourceFileName: string }
    | {
      cancelled: false;
      needsPassphrase: false;
      sourceFileName: string;
      sha256: string;
      schemaVersion: number;
      preRestoreBackupPath: string;
    }
  >>;
  stageProtectedRestore(input: { filePath: string; passphrase: string }): Promise<ApiResult<{
    needsPassphrase: false;
    sourceFileName: string;
    sha256: string;
    schemaVersion: number;
    preRestoreBackupPath: string;
  }>>;
  openBackupDirectory(): Promise<ApiResult<{ opened: boolean }>>;
  restartApp(): Promise<ApiResult<{ restarting: boolean }>>;
  onAuthLocked(listener: (payload: { status: AuthStatus; reason: string }) => void): () => void;
};

declare global {
  interface Window {
    madina: MadinaBridge;
  }
}
