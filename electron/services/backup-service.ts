import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import {
  decryptBackupFile,
  derivePassphraseKey,
  encryptBackupFile,
  inspectEncryptedBackupHeader,
  type BackupKeyProvider,
} from '../core/backup-crypto';
import type { AppDatabase } from '../core/database';
import { assertDatabaseState } from '../core/database-validation';
import { AppError } from '../core/errors';
import {
  inspectDirectoryAcl,
  isCloudSyncedPath,
  isPathInsideDirectory,
  restrictDirectoryPermissions,
  restrictFilePermissions,
  type AclInspectionReport,
} from '../core/file-security';
import { logDiagnostic } from '../core/logger';
import {
  fileSha256,
  fsyncFile,
  fsyncParent,
  getRestorePaths,
  validateRestoreCandidate,
  writeUtf8FileDurably,
  type PendingRestoreMarker,
} from '../core/restore';
import { AuditService } from './audit-service';

export type BackupProtectionLabel = 'DPAPI' | 'PASSPHRASE' | 'PLAINTEXT';

export type BackupItem = {
  fileName: string;
  filePath: string;
  sizeBytes: number;
  createdAtUtc: string;
  encrypted: boolean;
  protectionMode: BackupProtectionLabel;
  isLegacyLocation: boolean;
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

export type BackupServiceOptions = {
  retentionCount?: number;
  legacyBackupDirectories?: string[];
  keyProvider?: BackupKeyProvider | null;
};

function localCalendarDate(value = new Date()): string {
  const offset = value.getTimezoneOffset() * 60_000;
  return new Date(value.getTime() - offset).toISOString().slice(0, 10);
}

function detectFileProtection(filePath: string): { encrypted: boolean; protectionMode: BackupProtectionLabel } {
  try {
    const header = inspectEncryptedBackupHeader(filePath);
    if (header) return { encrypted: true, protectionMode: header.mode };
  } catch {
    // Malformed encrypted header will fail verification cleanly when inspected/staged.
  }
  return { encrypted: false, protectionMode: 'PLAINTEXT' };
}

function looksLikeSqliteFile(filePath: string): boolean {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size < 100) return false;
    const header = Buffer.alloc(16);
    const descriptor = fs.openSync(filePath, 'r');
    try {
      return fs.readSync(descriptor, header, 0, 16, 0) === 16
        && header.toString('utf8') === 'SQLite format 3\0';
    } finally {
      fs.closeSync(descriptor);
    }
  } catch {
    return false;
  }
}

export class BackupService {
  private backupQueue: Promise<unknown> = Promise.resolve();
  private readonly retentionCount?: number;
  readonly legacyBackupDirectories: string[];
  private readonly keyProvider: BackupKeyProvider | null;
  private readonly audit: AuditService;

  constructor(
    private readonly db: AppDatabase,
    readonly backupDirectory: string,
    retentionCountOrOptions?: number | BackupServiceOptions,
  ) {
    if (typeof retentionCountOrOptions === 'number') {
      this.retentionCount = retentionCountOrOptions;
      this.legacyBackupDirectories = [];
      this.keyProvider = null;
    } else {
      this.retentionCount = retentionCountOrOptions?.retentionCount;
      this.legacyBackupDirectories = (retentionCountOrOptions?.legacyBackupDirectories ?? [])
        .map((dir) => path.resolve(dir))
        .filter((dir) => dir !== path.resolve(backupDirectory));
      this.keyProvider = retentionCountOrOptions?.keyProvider ?? null;
    }
    this.audit = new AuditService(db);
    restrictDirectoryPermissions(this.backupDirectory);
  }

  private runSerialized<T>(task: () => Promise<T>): Promise<T> {
    const next = this.backupQueue.then(task, task);
    this.backupQueue = next.then(() => undefined, () => undefined);
    return next;
  }

  async flushPendingOperations(): Promise<void> {
    await this.backupQueue;
  }

  isDpapiProtectionActive(): boolean {
    return Boolean(this.keyProvider?.isAvailable());
  }

  isCloudSyncedLocation(): boolean {
    return isCloudSyncedPath(this.backupDirectory);
  }

  private async verifySqliteCopy(sqlitePath: string): Promise<void> {
    const verificationDb = new Database(sqlitePath, { readonly: true, fileMustExist: true });
    try {
      verificationDb.pragma('busy_timeout = 5000');
      verificationDb.pragma('foreign_keys = ON');
      assertDatabaseState(verificationDb);
    } finally {
      verificationDb.close();
    }
  }

  async createBackup(reason: 'STARTUP_DAILY' | 'MANUAL' | 'PRE_RESTORE'): Promise<BackupItem> {
    return this.runSerialized(() => this.createBackupLocked(reason));
  }

  private async createBackupLocked(reason: 'STARTUP_DAILY' | 'MANUAL' | 'PRE_RESTORE'): Promise<BackupItem> {
    restrictDirectoryPermissions(this.backupDirectory);
    const useDpapiEncryption = this.isDpapiProtectionActive();
    const extension = useDpapiEncryption ? '.mbak' : '.sqlite3';
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    let fileName = `madina-medical-${timestamp}${extension}`;
    let destination = path.join(this.backupDirectory, fileName);
    let suffix = 1;
    while (fs.existsSync(destination)) {
      fileName = `madina-medical-${timestamp}-${suffix}${extension}`;
      destination = path.join(this.backupDirectory, fileName);
      suffix += 1;
    }

    const tempSqlitePath = useDpapiEncryption ? `${destination}.plain.tmp` : destination;
    let createdBackup: BackupItem;
    try {
      if (useDpapiEncryption && fs.existsSync(tempSqlitePath)) fs.unlinkSync(tempSqlitePath);
      await this.db.backup(tempSqlitePath);
      await this.verifySqliteCopy(tempSqlitePath);
      fsyncFile(tempSqlitePath);

      if (useDpapiEncryption) {
        const localKey = this.keyProvider!.getOrCreateLocalKey();
        encryptBackupFile(tempSqlitePath, destination, { mode: 'DPAPI', key: localKey });
        fsyncFile(destination);
      }

      restrictFilePermissions(destination);
      const stat = fs.statSync(destination);
      const sha256 = fileSha256(destination);
      this.db.prepare(`
        INSERT INTO backup_history(
          file_name, file_path, file_size_bytes, sha256, reason, verification_status
        ) VALUES (?, ?, ?, ?, ?, 'VERIFIED')
      `).run(fileName, destination, stat.size, sha256, reason);
      createdBackup = {
        fileName,
        filePath: destination,
        sizeBytes: stat.size,
        createdAtUtc: stat.mtime.toISOString(),
        encrypted: useDpapiEncryption,
        protectionMode: useDpapiEncryption ? 'DPAPI' : 'PLAINTEXT',
        isLegacyLocation: false,
      };
    } catch (error) {
      if (fs.existsSync(destination)) {
        try {
          fs.unlinkSync(destination);
        } catch (cleanupError) {
          console.warn(`[Backup cleanup warning] ${destination}`, cleanupError);
        }
      }
      console.error('[Backup failed]', error);
      logDiagnostic('ERROR', 'backup', 'Automatic or manual backup creation failed', { reason, error });
      throw new AppError('BACKUP_FAILED', 'The backup could not be created. The live database was not changed.');
    } finally {
      if (useDpapiEncryption && fs.existsSync(tempSqlitePath)) {
        try {
          fs.unlinkSync(tempSqlitePath);
        } catch (cleanupError) {
          console.warn(`[Temp SQLite cleanup warning] ${tempSqlitePath}`, cleanupError);
        }
      }
    }

    // Pruning must never invalidate or delete the newly verified backup.
    try {
      this.pruneOldBackups();
    } catch (pruneError) {
      console.warn('[Backup pruning warning]', pruneError);
    }
    return createdBackup;
  }

  async exportBackup(
    destinationPath: string,
    options: { format: 'ENCRYPTED' | 'PLAINTEXT'; passphrase?: string },
  ): Promise<{ filePath: string; sizeBytes: number; sha256: string; encrypted: boolean }> {
    return this.runSerialized(async () => {
      const resolvedDestination = path.resolve(destinationPath);
      const liveDatabasePath = path.resolve(this.db.name);
      if (resolvedDestination === liveDatabasePath) {
        throw new AppError('BACKUP_INVALID_DESTINATION', 'Choose a backup destination outside the live database path.');
      }
      if (options.format === 'ENCRYPTED' && (!options.passphrase || options.passphrase.length < 8)) {
        throw new AppError('BACKUP_PASSPHRASE_WEAK', 'Use a backup passphrase of at least 8 characters.');
      }

      restrictDirectoryPermissions(path.dirname(resolvedDestination));
      const tempSqlitePath = `${resolvedDestination}.plain.tmp`;
      try {
        if (fs.existsSync(tempSqlitePath)) fs.unlinkSync(tempSqlitePath);
        await this.db.backup(tempSqlitePath);
        await this.verifySqliteCopy(tempSqlitePath);
        fsyncFile(tempSqlitePath);

        if (options.format === 'ENCRYPTED') {
          encryptBackupFile(tempSqlitePath, resolvedDestination, {
            mode: 'PASSPHRASE',
            passphrase: options.passphrase!,
          });
        } else {
          const tempCopy = `${resolvedDestination}.tmp`;
          if (fs.existsSync(tempCopy)) fs.unlinkSync(tempCopy);
          fs.copyFileSync(tempSqlitePath, tempCopy);
          fsyncFile(tempCopy);
          fs.renameSync(tempCopy, resolvedDestination);
        }
        restrictFilePermissions(resolvedDestination);
        fsyncFile(resolvedDestination);

        const stat = fs.statSync(resolvedDestination);
        const sha256 = fileSha256(resolvedDestination);
        this.audit.record('BACKUP_EXPORTED', 'BACKUP', path.basename(resolvedDestination), {
          filePath: resolvedDestination,
          sizeBytes: stat.size,
          sha256,
          encrypted: options.format === 'ENCRYPTED',
        });
        return {
          filePath: resolvedDestination,
          sizeBytes: stat.size,
          sha256,
          encrypted: options.format === 'ENCRYPTED',
        };
      } catch (error) {
        if (error instanceof AppError) throw error;
        console.error('[Backup export failed]', error);
        logDiagnostic('ERROR', 'backup', 'Portable backup export failed', { format: options.format, error });
        throw new AppError('BACKUP_EXPORT_FAILED', 'The backup export could not be written to the selected folder.');
      } finally {
        if (fs.existsSync(tempSqlitePath)) {
          try {
            fs.unlinkSync(tempSqlitePath);
          } catch {
            // Best-effort cleanup of temp snapshot.
          }
        }
      }
    });
  }

  inspectBackupSource(sourcePath: string): { needsPassphrase: boolean; protectionMode: BackupProtectionLabel } {
    const resolved = path.resolve(sourcePath);
    if (!fs.existsSync(resolved)) {
      throw new AppError('RESTORE_SOURCE_MISSING', 'The selected backup file no longer exists.');
    }
    const header = inspectEncryptedBackupHeader(resolved);
    if (!header) return { needsPassphrase: false, protectionMode: 'PLAINTEXT' };
    return {
      needsPassphrase: header.mode === 'PASSPHRASE',
      protectionMode: header.mode,
    };
  }

  async ensureDailyBackup(): Promise<BackupItem | null> {
    return this.runSerialized(async () => {
      const today = localCalendarDate();
      const rows = this.db.prepare(`
        SELECT file_path, file_size_bytes, sha256, created_at_utc
        FROM backup_history
        WHERE verification_status = 'VERIFIED'
        ORDER BY created_at_utc DESC, id DESC
        LIMIT 20
      `).all() as Array<{
        file_path: string;
        file_size_bytes: number;
        sha256: string;
        created_at_utc: string;
      }>;
      const existingToday = rows.some((row) => {
        if (localCalendarDate(new Date(row.created_at_utc)) !== today) return false;
        try {
          if (!fs.existsSync(row.file_path)) return false;
          const stat = fs.statSync(row.file_path);
          return stat.isFile()
            && stat.size === row.file_size_bytes
            && fileSha256(row.file_path) === row.sha256;
        } catch {
          return false;
        }
      });
      return existingToday ? null : this.createBackupLocked('STARTUP_DAILY');
    });
  }

  async stageRestore(
    sourcePath: string,
    options?: { passphrase?: string },
  ): Promise<{
    sourceFileName: string;
    sha256: string;
    schemaVersion: number;
    preRestoreBackupPath: string;
  }> {
    return this.runSerialized(async () => {
      const liveDatabasePath = path.resolve(this.db.name);
      const resolvedSourcePath = path.resolve(sourcePath);
      if (resolvedSourcePath === liveDatabasePath) {
        throw new AppError('RESTORE_INVALID_SOURCE', 'Select a verified backup, not the live database.');
      }

      const { pendingPath, markerPath } = getRestorePaths(liveDatabasePath);
      const temporaryPendingPath = `${pendingPath}.tmp`;
      const decryptedSourceTempPath = `${pendingPath}.decrypted.tmp`;
      let sqliteSourcePath = resolvedSourcePath;
      let isEncryptedSource = false;

      try {
        const encryptedHeader = inspectEncryptedBackupHeader(resolvedSourcePath);
        if (encryptedHeader) {
          isEncryptedSource = true;
          if (encryptedHeader.mode === 'PASSPHRASE' && !options?.passphrase) {
            throw new AppError(
              'BACKUP_PASSPHRASE_REQUIRED',
              'Enter the passphrase used when this protected backup was exported.',
            );
          }
          decryptBackupFile(resolvedSourcePath, decryptedSourceTempPath, (header) => {
            if (header.mode === 'DPAPI') {
              const key = this.keyProvider?.tryLoadLocalKey();
              if (!key) {
                throw new Error('This protected backup requires the original Windows user session key.');
              }
              return key;
            }
            return derivePassphraseKey(options!.passphrase!, header.saltBase64 ?? '');
          });
          sqliteSourcePath = decryptedSourceTempPath;
        }

        const sourceCandidate = validateRestoreCandidate(sqliteSourcePath);
        const preRestoreBackup = await this.createBackupLocked('PRE_RESTORE');

        if (fs.existsSync(temporaryPendingPath)) fs.unlinkSync(temporaryPendingPath);
        const sourceHasWal = !isEncryptedSource && fs.existsSync(`${sqliteSourcePath}-wal`);
        if (sourceHasWal) {
          const sourceDb = new Database(sqliteSourcePath, { readonly: true, fileMustExist: true });
          try {
            sourceDb.pragma('busy_timeout = 5000');
            await sourceDb.backup(temporaryPendingPath);
          } finally {
            sourceDb.close();
          }
        } else {
          fs.copyFileSync(sqliteSourcePath, temporaryPendingPath);
        }

        fsyncFile(temporaryPendingPath);
        const stagedCandidate = validateRestoreCandidate(temporaryPendingPath);
        if (!sourceHasWal && stagedCandidate.sha256 !== sourceCandidate.sha256) {
          throw new Error('The backup changed while it was being staged.');
        }

        if (fs.existsSync(markerPath)) fs.unlinkSync(markerPath);
        if (fs.existsSync(pendingPath)) fs.unlinkSync(pendingPath);
        fs.renameSync(temporaryPendingPath, pendingPath);
        restrictFilePermissions(pendingPath);
        fsyncParent(pendingPath);

        const stagedAtUtc = new Date().toISOString();
        const restoreToken = `${stagedAtUtc.replace(/[:.]/g, '-')}-${stagedCandidate.sha256.slice(0, 12)}`;
        const marker: PendingRestoreMarker = {
          formatVersion: 2,
          sourceFileName: path.basename(resolvedSourcePath),
          sourcePath: resolvedSourcePath,
          sha256: stagedCandidate.sha256,
          schemaVersion: stagedCandidate.schemaVersion,
          stagedAtUtc,
          preRestoreBackupPath: preRestoreBackup.filePath,
          phase: 'STAGED',
          safetyPath: `${liveDatabasePath}.restore-safety-${restoreToken}`,
        };
        writeUtf8FileDurably(markerPath, JSON.stringify(marker, null, 2));
        return {
          sourceFileName: marker.sourceFileName,
          sha256: marker.sha256,
          schemaVersion: marker.schemaVersion,
          preRestoreBackupPath: marker.preRestoreBackupPath,
        };
      } catch (error) {
        if (fs.existsSync(temporaryPendingPath)) {
          try {
            fs.unlinkSync(temporaryPendingPath);
          } catch (cleanupError) {
            console.warn(`[Restore temp cleanup warning] ${temporaryPendingPath}`, cleanupError);
          }
        }
        if (fs.existsSync(pendingPath) && !fs.existsSync(markerPath)) {
          try {
            fs.unlinkSync(pendingPath);
          } catch (cleanupError) {
            console.warn(`[Restore pending cleanup warning] ${pendingPath}`, cleanupError);
          }
        }
        if (error instanceof AppError) throw error;
        console.error('[Restore staging failed]', error);
        throw new AppError(
          'RESTORE_VALIDATION_FAILED',
          error instanceof Error ? error.message : 'The selected backup could not be verified.',
        );
      } finally {
        if (fs.existsSync(decryptedSourceTempPath)) {
          try {
            fs.unlinkSync(decryptedSourceTempPath);
          } catch (cleanupError) {
            console.warn(`[Restore decrypted temp cleanup warning] ${decryptedSourceTempPath}`, cleanupError);
          }
        }
      }
    });
  }

  listBackups(): BackupItem[] {
    restrictDirectoryPermissions(this.backupDirectory);
    const rows = this.db.prepare(`
      SELECT file_name, file_path, file_size_bytes, sha256, created_at_utc
      FROM backup_history
      WHERE verification_status = 'VERIFIED'
      ORDER BY created_at_utc DESC, id DESC
    `).all() as Array<{
      file_name: string;
      file_path: string;
      file_size_bytes: number;
      sha256: string;
      created_at_utc: string;
    }>;
    return rows.flatMap((row) => {
      try {
        if (!fs.existsSync(row.file_path)) return [];
        const stat = fs.statSync(row.file_path);
        if (!stat.isFile() || stat.size !== row.file_size_bytes) return [];
        if (fileSha256(row.file_path) !== row.sha256) return [];
        const protection = detectFileProtection(row.file_path);
        return [{
          fileName: row.file_name,
          filePath: row.file_path,
          sizeBytes: row.file_size_bytes,
          createdAtUtc: row.created_at_utc,
          encrypted: protection.encrypted,
          protectionMode: protection.protectionMode,
          isLegacyLocation: !isPathInsideDirectory(row.file_path, this.backupDirectory),
        }];
      } catch (error) {
        console.warn(`[Backup verification skipped] ${row.file_path}`, error);
        return [];
      }
    });
  }

  listLegacyBackups(): BackupItem[] {
    const knownPaths = new Set(this.listBackups().map((item) => path.resolve(item.filePath)));
    const discovered: BackupItem[] = [];
    for (const legacyDir of this.legacyBackupDirectories) {
      if (!fs.existsSync(legacyDir)) continue;
      let entries: string[];
      try {
        entries = fs.readdirSync(legacyDir);
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!/\.(sqlite3|db|backup|mbak)$/i.test(entry)) continue;
        const fullPath = path.resolve(legacyDir, entry);
        if (knownPaths.has(fullPath)) continue;
        try {
          const stat = fs.statSync(fullPath);
          if (!stat.isFile() || stat.size === 0) continue;
          const header = inspectEncryptedBackupHeader(fullPath);
          if (!header && !looksLikeSqliteFile(fullPath)) continue;
          discovered.push({
            fileName: entry,
            filePath: fullPath,
            sizeBytes: stat.size,
            createdAtUtc: stat.mtime.toISOString(),
            encrypted: Boolean(header),
            protectionMode: header ? header.mode : 'PLAINTEXT',
            isLegacyLocation: true,
          });
        } catch {
          // Ignore unreadable or non-backup entries in legacy directories without touching them.
        }
      }
    }
    return discovered.sort((a, b) => b.createdAtUtc.localeCompare(a.createdAtUtc));
  }

  getBackupHealthSummary(options?: {
    localMaxAgeHours?: number;
    offDeviceMaxAgeHours?: number;
    nowMs?: number;
  }): BackupHealthSummary {
    const readPositiveHours = (key: string, fallback: number): number => {
      const row = this.db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as { value: string } | undefined;
      const numeric = Number(row?.value ?? fallback);
      return Number.isFinite(numeric) && numeric >= 1 && numeric <= 24 * 365 ? Math.floor(numeric) : fallback;
    };
    const localMaxAgeHours = options?.localMaxAgeHours ?? readPositiveHours('backup_local_max_age_hours', 24);
    const offDeviceMaxAgeHours = options?.offDeviceMaxAgeHours ?? readPositiveHours('backup_offdevice_max_age_hours', 168);
    const nowMs = options?.nowMs ?? Date.now();

    const localBackups = this.listBackups()
      .filter((backup) => isPathInsideDirectory(backup.filePath, this.backupDirectory));
    const latestLocalBackupAtUtc = localBackups[0]?.createdAtUtc ?? null;
    const localBackupAgeHours = latestLocalBackupAtUtc
      ? Math.max(0, Number(((nowMs - new Date(latestLocalBackupAtUtc).getTime()) / 3_600_000).toFixed(1)))
      : null;
    const localBackupAvailable = localBackups.length > 0;
    const localBackupStale = !localBackupAvailable
      || localBackupAgeHours === null
      || localBackupAgeHours > localMaxAgeHours;

    const latestExport = this.db.prepare(`
      SELECT created_at_utc FROM audit_events
      WHERE event_type = 'BACKUP_EXPORTED'
      ORDER BY created_at_utc DESC, id DESC
      LIMIT 1
    `).get() as { created_at_utc: string } | undefined;
    const latestOffDeviceExportAtUtc = latestExport?.created_at_utc ?? null;
    const offDeviceExportAgeHours = latestOffDeviceExportAtUtc
      ? Math.max(0, Number(((nowMs - new Date(latestOffDeviceExportAtUtc).getTime()) / 3_600_000).toFixed(1)))
      : null;
    const offDeviceExportAvailable = Boolean(latestOffDeviceExportAtUtc);
    const offDeviceExportStale = !offDeviceExportAvailable
      || offDeviceExportAgeHours === null
      || offDeviceExportAgeHours > offDeviceMaxAgeHours;

    return {
      localMaxAgeHours,
      offDeviceMaxAgeHours,
      latestLocalBackupAtUtc,
      localBackupAgeHours,
      localBackupAvailable,
      localBackupStale,
      latestOffDeviceExportAtUtc,
      offDeviceExportAgeHours,
      offDeviceExportAvailable,
      offDeviceExportStale,
      aclReport: inspectDirectoryAcl(this.backupDirectory),
    };
  }

  private pruneOldBackups(): void {
    const configured = this.db.prepare("SELECT value FROM app_settings WHERE key = 'backup_retention_count'")
      .get() as { value: string } | undefined;
    const retentionCount = this.retentionCount
      ?? Math.min(365, Math.max(7, Number(configured?.value ?? 30) || 30));
    // Never delete or move legacy backups located outside the current local backupDirectory.
    const managedLocalBackups = this.listBackups()
      .filter((backup) => isPathInsideDirectory(backup.filePath, this.backupDirectory));
    const oldBackups = managedLocalBackups.slice(retentionCount);
    for (const backup of oldBackups) {
      try {
        if (fs.existsSync(backup.filePath)) fs.unlinkSync(backup.filePath);
        this.db.prepare('DELETE FROM backup_history WHERE file_path = ?').run(backup.filePath);
      } catch (error) {
        console.warn(`[Backup pruning skipped locked file] ${backup.filePath}`, error);
      }
    }
  }
}
