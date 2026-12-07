import fs from 'node:fs';
import path from 'node:path';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  shell,
  type IpcMainInvokeEvent,
  type OpenDialogOptions,
  type SaveDialogOptions,
} from 'electron';
import { z, type ZodType } from 'zod';
import { AppError, toPublicError } from '../core/errors';
import { isTrustedRendererUrl, validatedDevelopmentUrl } from '../core/runtime-security';
import type { Services } from '../services';
import type { AuthStatus, LockReason } from '../services/auth-service';
import { assertPrinterAvailable, printInvoice, printTestPage } from '../services/invoice-printing';
import {
  authChangePinSchema,
  authSetupSchema,
  authUnlockSchema,
  collectPatientPaymentSchema,
  createMedicineSchema,
  createPatientSchema,
  createSupplierSchema,
  emptyInputSchema,
  exportBackupSchema,
  invoiceIdSchema,
  listAdjustmentBatchesSchema,
  listExpirySchema,
  listGstProfilesSchema,
  listMedicinesSchema,
  listPatientsSchema,
  listPurchasesSchema,
  listPurchaseReturnsSchema,
  listReturnsSchema,
  listSalesSchema,
  listStockAdjustmentsSchema,
  listSuppliersSchema,
  operationalReportSchema,
  patientIdSchema,
  postPurchaseSchema,
  postPurchaseReturnSchema,
  postSaleSchema,
  postSalesReturnSchema,
  postStockAdjustmentSchema,
  purchaseIdSchema,
  receiveStockSchema,
  saveSettingsSchema,
  saveGstProfileSchema,
  saleableBatchIdsSchema,
  searchSaleableBatchesSchema,
  stageProtectedRestoreSchema,
  updateMedicineSchema,
  updatePatientSchema,
  updateSupplierSchema,
} from './contracts';

type ApiSuccess<T> = { ok: true; data: T };
type ApiFailure = { ok: false; error: { code: string; message: string; fieldErrors?: Record<string, string[]> } };
let authorizationGuard: (() => boolean) | null = null;
let activityHook: (() => void) | null = null;

function isTrustedSender(event: IpcMainInvokeEvent): boolean {
  if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) {
    return false;
  }
  const senderUrl = event.senderFrame.url;
  const developmentUrl = validatedDevelopmentUrl(process.env.VITE_DEV_SERVER_URL, app.isPackaged);
  return isTrustedRendererUrl(senderUrl, app.getAppPath(), developmentUrl);
}

function register<TInput, TOutput>(
  channel: string,
  schema: ZodType<TInput>,
  handler: (input: TInput, event: IpcMainInvokeEvent) => TOutput | Promise<TOutput>,
  options: { allowWhenLocked?: boolean; trackActivity?: boolean } = {},
): void {
  ipcMain.handle(channel, async (event, rawInput: unknown): Promise<ApiSuccess<TOutput> | ApiFailure> => {
    if (!isTrustedSender(event)) {
      return { ok: false, error: { code: 'UNTRUSTED_SENDER', message: 'Request rejected.' } };
    }
    if (!options.allowWhenLocked && authorizationGuard && !authorizationGuard()) {
      return { ok: false, error: { code: 'AUTH_REQUIRED', message: 'Unlock Madina Medical to continue.' } };
    }

    const parsed = schema.safeParse(rawInput ?? {});
    if (!parsed.success) {
      const flattened = z.flattenError(parsed.error);
      return {
        ok: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Please check the highlighted information and try again.',
          fieldErrors: flattened.fieldErrors as Record<string, string[]>,
        },
      };
    }

    if (!options.allowWhenLocked && options.trackActivity !== false) {
      activityHook?.();
    }

    try {
      return { ok: true, data: await handler(parsed.data, event) };
    } catch (error) {
      return { ok: false, error: toPublicError(error) };
    }
  });
}

export function registerIpcHandlers(
  services: Services,
  restartAfterRestore: () => void,
  onSessionLocked?: (status: AuthStatus, reason: LockReason) => void,
): void {
  let restoreBusy = false;
  let restoreStaged = false;
  authorizationGuard = () => services.auth.isUnlocked();
  activityHook = () => services.auth.touchActivity();

  register('app:get-info', emptyInputSchema, () => ({
    appName: app.getName(),
    version: app.getVersion(),
    platform: process.platform,
    isPackaged: app.isPackaged,
  }), { allowWhenLocked: true });
  register('auth:status', emptyInputSchema, () => services.auth.getStatus(), { allowWhenLocked: true });
  register('auth:setup', authSetupSchema, (input) => services.auth.setup(input), { allowWhenLocked: true });
  register('auth:unlock', authUnlockSchema, (input) => services.auth.unlock(input), { allowWhenLocked: true });
  register('auth:lock', emptyInputSchema, () => services.auth.lock('MANUAL'), { trackActivity: false });
  register('auth:touch', emptyInputSchema, () => ({ unlocked: services.auth.isUnlocked() }));
  register('auth:change-pin', authChangePinSchema, (input) => {
    try {
      return services.auth.changePin(input);
    } catch (error) {
      if (!services.auth.isUnlocked()) {
        onSessionLocked?.(services.auth.getStatus(), 'PIN_CHANGE_LOCKOUT');
      }
      throw error;
    }
  });
  register('dashboard:get-summary', emptyInputSchema, () => services.dashboard.getSummary());
  register('catalog:list-medicines', listMedicinesSchema, (input) => services.catalog.listMedicines(input));
  register('catalog:create-medicine', createMedicineSchema, (input) => services.catalog.createMedicine(input));
  register('catalog:update-medicine', updateMedicineSchema, (input) => services.catalog.updateMedicine(input));
  register('inventory:receive-stock', receiveStockSchema, (input) => services.catalog.receiveStock(input));
  register(
    'inventory:list-batches',
    z.object({ medicineId: z.number().int().positive() }).strict(),
    ({ medicineId }) => services.catalog.listBatches(medicineId),
  );
  register('patients:list', listPatientsSchema, ({ query }) => services.patients.listPatients(query));
  register('patients:create', createPatientSchema, (input) => services.patients.createPatient(input));
  register('patients:update', updatePatientSchema, (input) => services.patients.updatePatient(input));
  register('patients:get-history', patientIdSchema, ({ patientId }) => services.patients.getPatientHistory(patientId));
  register('patients:collect-payment', collectPatientPaymentSchema, (input) => services.patients.collectPayment(input));
  register('suppliers:list', listSuppliersSchema, ({ query }) => services.suppliers.listSuppliers(query));
  register('suppliers:create', createSupplierSchema, (input) => services.suppliers.createSupplier(input));
  register('suppliers:update', updateSupplierSchema, (input) => services.suppliers.updateSupplier(input));
  register('purchases:post', postPurchaseSchema, (input) => services.purchases.postPurchase(input));
  register('purchases:list', listPurchasesSchema, ({ query, limit }) => services.purchases.listPurchases(query, limit));
  register('purchases:get', purchaseIdSchema, ({ purchaseId }) => services.purchases.getPurchase(purchaseId));
  register('purchase-returns:get-returnable', purchaseIdSchema, ({ purchaseId }) => services.purchaseReturns.getReturnablePurchase(purchaseId));
  register('purchase-returns:post', postPurchaseReturnSchema, (input) => services.purchaseReturns.postReturn(input));
  register('purchase-returns:list', listPurchaseReturnsSchema, ({ query, limit }) => services.purchaseReturns.listReturns(query, limit));
  register('sales:search-batches', searchSaleableBatchesSchema, ({ query }) => services.sales.searchSaleableBatches(query));
  register('sales:get-saleable-batches', saleableBatchIdsSchema, ({ batchIds }) => services.sales.getSaleableBatchesByIds(batchIds));
  register('sales:post', postSaleSchema, (input) => services.sales.postSale(input));
  register('sales:list', listSalesSchema, ({ query, limit, returnableOnly }) => services.sales.listSales(query, limit, returnableOnly));
  register('sales:get-invoice', invoiceIdSchema, ({ invoiceId }) => services.sales.getInvoice(invoiceId));
  register('returns:get-returnable-invoice', invoiceIdSchema, ({ invoiceId }) => services.returns.getReturnableInvoice(invoiceId));
  register('returns:post', postSalesReturnSchema, (input) => services.returns.postReturn(input));
  register('returns:list', listReturnsSchema, ({ query, limit }) => services.returns.listReturns(query, limit));
  register('adjustments:list-batches', listAdjustmentBatchesSchema, ({ query, limit }) => services.stockAdjustments.listBatches(query, limit));
  register('adjustments:post', postStockAdjustmentSchema, (input) => services.stockAdjustments.postAdjustment(input));
  register('adjustments:list', listStockAdjustmentsSchema, ({ query, limit }) => services.stockAdjustments.listAdjustments(query, limit));
  register('expiry:list', listExpirySchema, ({ window, query }) => services.reports.listExpiry(window, query));
  register('reports:operational', operationalReportSchema, ({ dateFrom, dateTo }) => services.reports.getOperationalReport(dateFrom, dateTo));
  register('reports:gst', operationalReportSchema, ({ dateFrom, dateTo }) => services.reports.getGstReport(dateFrom, dateTo));
  register('sales:print-invoice', invoiceIdSchema, async ({ invoiceId }) => {
    await printInvoice(services.sales.getInvoice(invoiceId), services.settings.getSettings());
    return { printed: true };
  });
  register('printing:list-printers', emptyInputSchema, async (_input, event) => {
    const printers = await event.sender.getPrintersAsync();
    return printers.map((printer) => ({
      name: printer.name,
      displayName: printer.displayName,
      description: printer.description,
    }));
  });
  register('printing:test', saveSettingsSchema, async (input) => {
    const printed = await printTestPage(input);
    return { printed };
  });
  register('settings:get', emptyInputSchema, () => services.settings.getSettings());
  register('settings:save', saveSettingsSchema, async (input, event) => {
    if (input.printerMode === 'DIRECT') {
      assertPrinterAvailable(input.printerName, await event.sender.getPrintersAsync());
    }
    return services.settings.saveSettings(input);
  });
  register('gst:list-states', emptyInputSchema, () => services.gst.listStates());
  register('gst:list-profiles', listGstProfilesSchema, ({ includeInactive }) => services.gst.listProfiles(includeInactive));
  register('gst:save-profile', saveGstProfileSchema, (input) => services.gst.saveProfile(input));
  register('backup:list', emptyInputSchema, () => ({
    directory: services.backup.backupDirectory,
    legacyDirectories: services.backup.legacyBackupDirectories,
    cloudSyncedWarning: services.backup.isCloudSyncedLocation(),
    dpapiProtected: services.backup.isDpapiProtectionActive(),
    backups: services.backup.listBackups(),
    legacyBackups: services.backup.listLegacyBackups(),
    health: services.backup.getBackupHealthSummary(),
  }));
  register('backup:create', emptyInputSchema, () => services.backup.createBackup('MANUAL'));
  register('backup:export', exportBackupSchema, async (input, event) => {
    const parent = BrowserWindow.fromWebContents(event.sender);
    if (!parent || parent.isDestroyed()) {
      throw new AppError('EXPORT_WINDOW_UNAVAILABLE', 'Reopen Settings and try exporting the backup again.');
    }
    const stamp = new Date().toISOString().slice(0, 10);
    const extension = input.format === 'ENCRYPTED' ? 'mbak' : 'sqlite3';
    const options: SaveDialogOptions = {
      title: input.format === 'ENCRYPTED' ? 'Export protected backup' : 'Export SQLite backup copy',
      defaultPath: path.join(services.backup.backupDirectory, `madina-medical-export-${stamp}.${extension}`),
      buttonLabel: 'Export backup',
      filters: [
        input.format === 'ENCRYPTED'
          ? { name: 'Madina Medical protected backup', extensions: ['mbak'] }
          : { name: 'SQLite database backup', extensions: ['sqlite3'] },
      ],
    };
    const selected = await dialog.showSaveDialog(parent, options);
    if (selected.canceled || !selected.filePath) return { cancelled: true as const };
    const exported = await services.backup.exportBackup(selected.filePath, input);
    return { cancelled: false as const, ...exported };
  });
  register('backup:choose-restore', emptyInputSchema, async (_input, event) => {
    if (restoreBusy || restoreStaged) {
      throw new AppError('RESTORE_ALREADY_RUNNING', 'Wait for the current backup restore to finish.');
    }
    const parent = BrowserWindow.fromWebContents(event.sender);
    if (!parent || parent.isDestroyed()) {
      throw new AppError('RESTORE_WINDOW_UNAVAILABLE', 'Reopen Settings and try restoring the backup again.');
    }
    const options: OpenDialogOptions = {
      title: 'Select a Madina Medical backup',
      defaultPath: services.backup.backupDirectory,
      buttonLabel: 'Verify and stage restore',
      properties: ['openFile'],
      filters: [
        { name: 'Madina Medical backups', extensions: ['mbak', 'sqlite3', 'db', 'backup'] },
        { name: 'All files', extensions: ['*'] },
      ],
    };
    restoreBusy = true;
    try {
      const selected = await dialog.showOpenDialog(parent, options);
      if (selected.canceled || !selected.filePaths[0]) return { cancelled: true as const };
      const chosenPath = selected.filePaths[0];
      const inspection = services.backup.inspectBackupSource(chosenPath);
      if (inspection.needsPassphrase) {
        return {
          cancelled: false as const,
          needsPassphrase: true as const,
          filePath: chosenPath,
          sourceFileName: path.basename(chosenPath),
        };
      }
      const staged = await services.backup.stageRestore(chosenPath);
      restoreStaged = true;
      return { cancelled: false as const, needsPassphrase: false as const, ...staged };
    } finally {
      restoreBusy = false;
    }
  });
  register('backup:stage-protected-restore', stageProtectedRestoreSchema, async (input) => {
    if (restoreBusy || restoreStaged) {
      throw new AppError('RESTORE_ALREADY_RUNNING', 'Wait for the current backup restore to finish.');
    }
    restoreBusy = true;
    try {
      const staged = await services.backup.stageRestore(input.filePath, { passphrase: input.passphrase });
      restoreStaged = true;
      return { needsPassphrase: false as const, ...staged };
    } finally {
      restoreBusy = false;
    }
  });
  register('backup:open-directory', emptyInputSchema, async () => {
    const resolved = path.resolve(services.backup.backupDirectory);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      throw new AppError('BACKUP_DIRECTORY_UNAVAILABLE', 'The local backup folder does not exist.');
    }
    const result = await shell.openPath(resolved);
    if (result) throw new Error(result);
    return { opened: true };
  });
  register('app:restart', emptyInputSchema, () => {
    if (restoreBusy || !restoreStaged) {
      throw new AppError('RESTORE_NOT_STAGED', 'Choose and verify a backup before restarting for restore.');
    }
    restoreBusy = true;
    setTimeout(restartAfterRestore, 150);
    return { restarting: true };
  });
}
