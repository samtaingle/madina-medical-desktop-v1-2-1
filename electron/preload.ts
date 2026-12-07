import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';

type ApiResponse<T> =
  | { ok: true; data: T }
  | { ok: false; error: { code: string; message: string; fieldErrors?: Record<string, string[]> } };

function invoke<T>(channel: string, input: unknown = {}): Promise<ApiResponse<T>> {
  return ipcRenderer.invoke(channel, input) as Promise<ApiResponse<T>>;
}

const madinaApi = {
  getAppInfo: () => invoke('app:get-info'),
  getAuthStatus: () => invoke('auth:status'),
  setupOwner: (input: unknown) => invoke('auth:setup', input),
  unlockApp: (pin: string) => invoke('auth:unlock', { pin }),
  lockApp: () => invoke('auth:lock'),
  touchSession: () => invoke('auth:touch'),
  changeOwnerPin: (input: unknown) => invoke('auth:change-pin', input),
  getDashboardSummary: () => invoke('dashboard:get-summary'),
  listMedicines: (input: unknown) => invoke('catalog:list-medicines', input),
  createMedicine: (input: unknown) => invoke('catalog:create-medicine', input),
  updateMedicine: (input: unknown) => invoke('catalog:update-medicine', input),
  receiveStock: (input: unknown) => invoke('inventory:receive-stock', input),
  listBatches: (medicineId: number) => invoke('inventory:list-batches', { medicineId }),
  listPatients: (query = '') => invoke('patients:list', { query }),
  createPatient: (input: unknown) => invoke('patients:create', input),
  updatePatient: (input: unknown) => invoke('patients:update', input),
  getPatientHistory: (patientId: number) => invoke('patients:get-history', { patientId }),
  collectPatientPayment: (input: unknown) => invoke('patients:collect-payment', input),
  listSuppliers: (query = '') => invoke('suppliers:list', { query }),
  createSupplier: (input: unknown) => invoke('suppliers:create', input),
  updateSupplier: (input: unknown) => invoke('suppliers:update', input),
  postPurchase: (input: unknown) => invoke('purchases:post', input),
  listPurchases: (input: unknown) => invoke('purchases:list', input),
  getPurchase: (purchaseId: number) => invoke('purchases:get', { purchaseId }),
  getReturnablePurchase: (purchaseId: number) => invoke('purchase-returns:get-returnable', { purchaseId }),
  postPurchaseReturn: (input: unknown) => invoke('purchase-returns:post', input),
  listPurchaseReturns: (input: unknown) => invoke('purchase-returns:list', input),
  searchSaleableBatches: (query: string) => invoke('sales:search-batches', { query }),
  getSaleableBatches: (batchIds: number[]) => invoke('sales:get-saleable-batches', { batchIds }),
  postSale: (input: unknown) => invoke('sales:post', input),
  listSales: (input: unknown) => invoke('sales:list', input),
  getInvoice: (invoiceId: number) => invoke('sales:get-invoice', { invoiceId }),
  getReturnableInvoice: (invoiceId: number) => invoke('returns:get-returnable-invoice', { invoiceId }),
  postSalesReturn: (input: unknown) => invoke('returns:post', input),
  listSalesReturns: (input: unknown) => invoke('returns:list', input),
  listAdjustmentBatches: (input: unknown) => invoke('adjustments:list-batches', input),
  postStockAdjustment: (input: unknown) => invoke('adjustments:post', input),
  listStockAdjustments: (input: unknown) => invoke('adjustments:list', input),
  listExpiry: (input: unknown) => invoke('expiry:list', input),
  getOperationalReport: (input: unknown) => invoke('reports:operational', input),
  getGstReport: (input: unknown) => invoke('reports:gst', input),
  printInvoice: (invoiceId: number) => invoke('sales:print-invoice', { invoiceId }),
  listPrinters: () => invoke('printing:list-printers'),
  testPrinter: (input: unknown) => invoke('printing:test', input),
  getSettings: () => invoke('settings:get'),
  saveSettings: (input: unknown) => invoke('settings:save', input),
  listGstStates: () => invoke('gst:list-states'),
  listGstProfiles: (includeInactive = true) => invoke('gst:list-profiles', { includeInactive }),
  saveGstProfile: (input: unknown) => invoke('gst:save-profile', input),
  listBackups: () => invoke('backup:list'),
  createBackup: () => invoke('backup:create'),
  exportBackup: (input: unknown) => invoke('backup:export', input),
  chooseAndStageRestore: () => invoke('backup:choose-restore'),
  stageProtectedRestore: (input: unknown) => invoke('backup:stage-protected-restore', input),
  openBackupDirectory: () => invoke('backup:open-directory'),
  restartApp: () => invoke('app:restart'),
  onAuthLocked: (listener: (payload: { status: unknown; reason: string }) => void) => {
    const wrapped = (_event: IpcRendererEvent, payload: { status: unknown; reason: string }) => listener(payload);
    ipcRenderer.on('auth:session-locked', wrapped);
    return () => {
      ipcRenderer.removeListener('auth:session-locked', wrapped);
    };
  },
};

contextBridge.exposeInMainWorld('madina', Object.freeze(madinaApi));
