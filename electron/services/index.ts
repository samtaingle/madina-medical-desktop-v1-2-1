import path from 'node:path';
import type { BackupKeyProvider } from '../core/backup-crypto';
import type { AppDatabase } from '../core/database';
import { AuthService } from './auth-service';
import { BackupService } from './backup-service';
import { CatalogService } from './catalog-service';
import { DashboardService } from './dashboard-service';
import { GstService } from './gst-service';
import { PatientService } from './patient-service';
import { PurchaseService } from './purchase-service';
import { PurchaseReturnService } from './purchase-return-service';
import { ReportService } from './report-service';
import { ReturnService } from './return-service';
import { SalesService } from './sales-service';
import { SettingsService } from './settings-service';
import { StockAdjustmentService } from './stock-adjustment-service';
import { SupplierService } from './supplier-service';

export type Services = ReturnType<typeof createServices>;

export type CreateServicesOptions = {
  backupDirectory?: string;
  legacyBackupDirectories?: string[];
  keyProvider?: BackupKeyProvider | null;
};

export function createServices(
  db: AppDatabase,
  documentsOrLegacyDirectory: string,
  options?: CreateServicesOptions,
) {
  const resolvedBackupDirectory = options?.backupDirectory
    ?? path.join(documentsOrLegacyDirectory, 'Madina Medical Backups');
  return {
    auth: new AuthService(db),
    catalog: new CatalogService(db),
    dashboard: new DashboardService(db),
    gst: new GstService(db),
    patients: new PatientService(db),
    purchases: new PurchaseService(db),
    purchaseReturns: new PurchaseReturnService(db),
    reports: new ReportService(db),
    returns: new ReturnService(db),
    sales: new SalesService(db),
    settings: new SettingsService(db),
    stockAdjustments: new StockAdjustmentService(db),
    suppliers: new SupplierService(db),
    backup: new BackupService(db, resolvedBackupDirectory, {
      legacyBackupDirectories: options?.legacyBackupDirectories,
      keyProvider: options?.keyProvider,
    }),
  };
}
