import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import {
  decryptBackupFile,
  inspectEncryptedBackupHeader,
  type BackupKeyProvider,
} from './backup-crypto';
import { openDatabase, type AppDatabase } from './database';
import { assertDatabaseState } from './database-validation';
import { restrictDirectoryPermissions, restrictFilePermissions } from './file-security';
import { logDiagnostic } from './logger';

type RestorePhase = 'STAGED' | 'SAFETY_READY' | 'SWAPPED' | 'RECORDED';

export type PendingRestoreMarker = {
  formatVersion: 2;
  sourceFileName: string;
  sourcePath: string;
  sha256: string;
  schemaVersion: number;
  stagedAtUtc: string;
  preRestoreBackupPath: string;
  phase: RestorePhase;
  safetyPath: string;
  preserveCorruptedLive?: boolean;
};

export type RestoreOutcome = {
  status: 'APPLIED' | 'FAILED';
  sourceFileName: string;
  sourcePath: string;
  sha256: string;
  preRestoreBackupPath: string;
  stagedAtUtc: string;
  details: string;
};

export type DatabaseOpenResult = {
  database: AppDatabase;
  restoreOutcome: RestoreOutcome | null;
};

export type OpenDatabaseWithRestoreOptions = {
  keyProvider?: BackupKeyProvider | null;
};

export function fileSha256(filePath: string): string {
  const hash = createHash('sha256');
  const descriptor = fs.openSync(filePath, 'r');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  try {
    let bytesRead = 0;
    do {
      bytesRead = fs.readSync(descriptor, buffer, 0, buffer.length, null);
      if (bytesRead > 0) hash.update(buffer.subarray(0, bytesRead));
    } while (bytesRead > 0);
  } finally {
    fs.closeSync(descriptor);
  }
  return hash.digest('hex');
}

export function getRestorePaths(databasePath: string): { pendingPath: string; markerPath: string } {
  return {
    pendingPath: `${databasePath}.pending-restore`,
    markerPath: `${databasePath}.restore-pending.json`,
  };
}

export function validateRestoreCandidate(filePath: string): { sha256: string; schemaVersion: number } {
  const stat = fs.statSync(filePath);
  if (!stat.isFile() || stat.size === 0) throw new Error('The selected backup is not a usable database file.');

  const verificationDb = new Database(filePath, { readonly: true, fileMustExist: true });
  try {
    verificationDb.pragma('busy_timeout = 5000');
    verificationDb.pragma('foreign_keys = ON');
    const { schemaVersion } = assertDatabaseState(verificationDb);
    return { sha256: fileSha256(filePath), schemaVersion };
  } finally {
    verificationDb.close();
  }
}

function parseMarker(markerPath: string, databasePath: string): PendingRestoreMarker {
  const value = JSON.parse(fs.readFileSync(markerPath, 'utf8')) as Partial<PendingRestoreMarker> & {
    formatVersion?: number;
  };
  if (
    ![1, 2].includes(value.formatVersion ?? 0)
    || typeof value.sourceFileName !== 'string'
    || typeof value.sourcePath !== 'string'
    || typeof value.sha256 !== 'string'
    || typeof value.schemaVersion !== 'number'
    || typeof value.stagedAtUtc !== 'string'
    || typeof value.preRestoreBackupPath !== 'string'
  ) throw new Error('The pending restore instruction is invalid.');
  if (value.formatVersion === 2) {
    const resolvedSafetyPath = typeof value.safetyPath === 'string'
      ? path.resolve(value.safetyPath)
      : '';
    const safetyPrefix = `${path.resolve(databasePath)}.restore-safety-`;
    if (!['STAGED', 'SAFETY_READY', 'SWAPPED', 'RECORDED'].includes(value.phase ?? '')
      || typeof value.safetyPath !== 'string'
      || !resolvedSafetyPath.startsWith(safetyPrefix)) {
      throw new Error('The pending restore phase is invalid.');
    }
    return value as PendingRestoreMarker;
  }
  const token = `${value.stagedAtUtc.replace(/[^0-9A-Za-z-]/g, '-')}-${value.sha256.slice(0, 12)}`;
  return {
    formatVersion: 2,
    sourceFileName: value.sourceFileName,
    sourcePath: value.sourcePath,
    sha256: value.sha256,
    schemaVersion: value.schemaVersion,
    stagedAtUtc: value.stagedAtUtc,
    preRestoreBackupPath: value.preRestoreBackupPath,
    phase: 'STAGED',
    safetyPath: `${databasePath}.restore-safety-${token}`,
  };
}

export function fsyncFile(filePath: string): void {
  // Windows FlushFileBuffers requires write access ('r+') on the handle.
  restrictFilePermissions(filePath);
  const descriptor = fs.openSync(filePath, 'r+');
  try {
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
}

export function fsyncParent(filePath: string): void {
  try {
    const descriptor = fs.openSync(path.dirname(filePath), 'r');
    try {
      fs.fsyncSync(descriptor);
    } finally {
      fs.closeSync(descriptor);
    }
  } catch {
    // Some Windows filesystems do not allow opening directories for fsync.
  }
}

export function writeUtf8FileDurably(targetPath: string, content: string): void {
  const temporaryPath = `${targetPath}.next`;
  if (fs.existsSync(temporaryPath)) fs.unlinkSync(temporaryPath);
  const descriptor = fs.openSync(temporaryPath, 'w', 0o600);
  try {
    fs.writeFileSync(descriptor, content, 'utf8');
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
  fs.renameSync(temporaryPath, targetPath);
  fsyncParent(targetPath);
}

function writeMarker(markerPath: string, marker: PendingRestoreMarker): void {
  writeUtf8FileDurably(markerPath, JSON.stringify(marker, null, 2));
}

function isWindowsLockError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === 'EBUSY' || code === 'EPERM';
}

function pauseForLockRetry(milliseconds = 40): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

function renameWithLockRetry(sourcePath: string, targetPath: string): void {
  let attempt = 0;
  while (true) {
    try {
      fs.renameSync(sourcePath, targetPath);
      return;
    } catch (error) {
      if (attempt >= 3 || !isWindowsLockError(error)) throw error;
      attempt += 1;
      pauseForLockRetry(40 * attempt);
    }
  }
}

function unlinkIfExistsWithLockRetry(targetPath: string): void {
  if (!fs.existsSync(targetPath)) return;
  let attempt = 0;
  while (true) {
    try {
      if (fs.existsSync(targetPath)) fs.unlinkSync(targetPath);
      return;
    } catch (error) {
      if (attempt >= 3 || !isWindowsLockError(error)) throw error;
      attempt += 1;
      pauseForLockRetry(40 * attempt);
    }
  }
}

function removeDatabaseSidecars(basePath: string): void {
  for (const suffix of ['-wal', '-shm']) {
    unlinkIfExistsWithLockRetry(`${basePath}${suffix}`);
  }
}

function removeDatabaseFiles(basePath: string): void {
  for (const suffix of ['', '-wal', '-shm']) {
    unlinkIfExistsWithLockRetry(`${basePath}${suffix}`);
  }
}

function moveDatabaseWithSidecars(sourceBasePath: string, targetBasePath: string): void {
  for (const suffix of ['', '-wal', '-shm']) {
    const source = `${sourceBasePath}${suffix}`;
    if (!fs.existsSync(source)) continue;
    const target = `${targetBasePath}${suffix}`;
    unlinkIfExistsWithLockRetry(target);
    renameWithLockRetry(source, target);
  }
  fsyncParent(targetBasePath);
}

function rollbackFromPreRestoreBackup(
  preRestoreBackupPath: string,
  databasePath: string,
  timestamp: string,
  keyProvider: BackupKeyProvider | null,
): void {
  const stagedRecoveryPath = `${databasePath}.prerestore-staged.tmp`;
  const stagedRecoveryNestedTmp = `${stagedRecoveryPath}.tmp`;

  try {
    unlinkIfExistsWithLockRetry(stagedRecoveryNestedTmp);
    unlinkIfExistsWithLockRetry(stagedRecoveryPath);

    const encryptedHeader = inspectEncryptedBackupHeader(preRestoreBackupPath);
    if (!encryptedHeader) {
      fs.copyFileSync(preRestoreBackupPath, stagedRecoveryPath);
      restrictFilePermissions(stagedRecoveryPath);
    } else {
      if (encryptedHeader.mode !== 'DPAPI') {
        throw new Error(`Protected pre-restore backup uses unsupported recovery mode (${encryptedHeader.mode}).`);
      }
      if (!keyProvider) {
        throw new Error('The local DPAPI key provider is unavailable to unlock the pre-restore backup.');
      }
      let localKey: Buffer | null = null;
      try {
        localKey = keyProvider.tryLoadLocalKey();
      } catch (keyError) {
        throw new Error(
          keyError instanceof Error
            ? `The Windows DPAPI master key could not be loaded: ${keyError.message}`
            : 'The Windows DPAPI master key could not be loaded.',
        );
      }
      if (!localKey) {
        throw new Error('The Windows DPAPI master key required to unlock the pre-restore backup is missing.');
      }
      decryptBackupFile(preRestoreBackupPath, stagedRecoveryPath, () => localKey!);
    }

    fsyncFile(stagedRecoveryPath);
    validateRestoreCandidate(stagedRecoveryPath);

    // Only replace the failed database after the recovery copy has been decrypted and validated.
    if (fs.existsSync(databasePath)) {
      const failedPath = `${databasePath}.restore-failed-${timestamp}`;
      moveDatabaseWithSidecars(databasePath, failedPath);
    }
    removeDatabaseSidecars(databasePath);
    renameWithLockRetry(stagedRecoveryPath, databasePath);
    fsyncFile(databasePath);
    fsyncParent(databasePath);
  } finally {
    try {
      if (fs.existsSync(stagedRecoveryNestedTmp)) fs.unlinkSync(stagedRecoveryNestedTmp);
    } catch {
      // Best-effort temp cleanup; never throw over primary error or touch source backup.
    }
    try {
      if (fs.existsSync(stagedRecoveryPath)) fs.unlinkSync(stagedRecoveryPath);
    } catch {
      // Best-effort temp cleanup; never throw over primary error or touch source backup.
    }
  }
}

function preserveCorruptedLiveBackup(safetyPath: string, databasePath: string): string {
  const recoveryDirectory = path.join(path.dirname(databasePath), 'corrupted-recovery');
  restrictDirectoryPermissions(recoveryDirectory);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const recoveryBasePath = path.join(recoveryDirectory, `${path.basename(databasePath)}.corrupted-${stamp}`);
  moveDatabaseWithSidecars(safetyPath, recoveryBasePath);
  for (const suffix of ['', '-wal', '-shm']) {
    if (fs.existsSync(`${recoveryBasePath}${suffix}`)) {
      restrictFilePermissions(`${recoveryBasePath}${suffix}`);
    }
  }
  return recoveryBasePath;
}

function findSafetyCandidates(databasePath: string): string[] {
  const directory = path.dirname(databasePath);
  const prefix = `${path.basename(databasePath)}.restore-safety-`;
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory)
    .filter((name) => name.startsWith(prefix) && !name.endsWith('-wal') && !name.endsWith('-shm'))
    .map((name) => path.join(directory, name));
}

function hasValidSqliteHeader(databasePath: string): boolean {
  try {
    const stat = fs.statSync(databasePath);
    if (!stat.isFile() || stat.size < 100) return false;
    const header = Buffer.alloc(16);
    const descriptor = fs.openSync(databasePath, 'r');
    try {
      const bytesRead = fs.readSync(descriptor, header, 0, 16, 0);
      return bytesRead === 16 && header.toString('utf8') === 'SQLite format 3\0';
    } finally {
      fs.closeSync(descriptor);
    }
  } catch {
    return false;
  }
}

function prepareLiveDatabaseForSwap(databasePath: string): { corruptedLiveDetected: boolean } {
  if (!hasValidSqliteHeader(databasePath)) {
    return { corruptedLiveDetected: true };
  }

  let corruptedLiveDetected = false;
  let database: Database.Database | null = null;
  try {
    database = new Database(databasePath, { fileMustExist: true });
    database.pragma('busy_timeout = 5000');
    database.pragma('wal_checkpoint(TRUNCATE)');
    try {
      assertDatabaseState(database);
    } catch {
      corruptedLiveDetected = true;
    }
  } catch {
    corruptedLiveDetected = true;
  } finally {
    if (database?.open) database.close();
  }

  if (!corruptedLiveDetected) {
    removeDatabaseSidecars(databasePath);
    fsyncFile(databasePath);
  }
  return { corruptedLiveDetected };
}

function recordOutcome(database: AppDatabase, outcome: RestoreOutcome): void {
  if (outcome.status === 'APPLIED' && outcome.stagedAtUtc) {
    const existing = database.prepare(`
      SELECT 1 FROM restore_history
      WHERE status = 'APPLIED' AND sha256 = ? AND staged_at_utc = ?
      LIMIT 1
    `).get(outcome.sha256, outcome.stagedAtUtc);
    if (existing) return;
  }
  database.prepare(`
    INSERT INTO restore_history(
      source_file_name, source_path, sha256, pre_restore_backup_path,
      status, details, staged_at_utc
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    outcome.sourceFileName,
    outcome.sourcePath,
    outcome.sha256,
    outcome.preRestoreBackupPath || null,
    outcome.status,
    outcome.details || null,
    outcome.stagedAtUtc || null,
  );
  database.prepare(`
    INSERT INTO audit_events(event_type, entity_type, entity_id, details_json)
    VALUES (?, 'DATABASE', 'madina-medical.sqlite3', ?)
  `).run(
    outcome.status === 'APPLIED' ? 'RESTORE_APPLIED' : 'RESTORE_FAILED',
    JSON.stringify({
      sourceFileName: outcome.sourceFileName,
      sha256: outcome.sha256,
      details: outcome.details,
    }),
  );
}

export function openDatabaseWithPendingRestore(
  databasePath: string,
  options: OpenDatabaseWithRestoreOptions = {},
): DatabaseOpenResult {
  const { pendingPath, markerPath } = getRestorePaths(databasePath);
  if (!fs.existsSync(pendingPath) && !fs.existsSync(markerPath)) {
    return { database: openDatabase(databasePath), restoreOutcome: null };
  }

  let marker: PendingRestoreMarker | null = null;
  let restoredDatabase: AppDatabase | null = null;
  try {
    if (!fs.existsSync(markerPath)) {
      throw new Error('The pending restore package is incomplete.');
    }
    marker = parseMarker(markerPath, databasePath);
    writeMarker(markerPath, marker);

    if (marker.phase === 'STAGED') {
      if (!fs.existsSync(pendingPath)) throw new Error('The staged restore database is missing.');
      const candidate = validateRestoreCandidate(pendingPath);
      if (candidate.sha256 !== marker.sha256) {
        throw new Error('The staged backup checksum changed after verification.');
      }
      let preserveCorruptedLive = false;
      if (fs.existsSync(databasePath)) {
        const prepared = prepareLiveDatabaseForSwap(databasePath);
        preserveCorruptedLive = prepared.corruptedLiveDetected;
      }
      if (fs.existsSync(marker.safetyPath)) removeDatabaseFiles(marker.safetyPath);
      marker = { ...marker, phase: 'SAFETY_READY', preserveCorruptedLive };
      writeMarker(markerPath, marker);
    }

    if (marker.phase === 'SAFETY_READY') {
      if (!fs.existsSync(marker.safetyPath)) {
        if (fs.existsSync(databasePath)) {
          moveDatabaseWithSidecars(databasePath, marker.safetyPath);
        }
      }
      if (fs.existsSync(pendingPath)) {
        if (fs.existsSync(databasePath)) {
          throw new Error('The restore swap is ambiguous and was stopped before replacing more data.');
        }
        removeDatabaseSidecars(databasePath);
        const candidate = validateRestoreCandidate(pendingPath);
        if (candidate.sha256 !== marker.sha256) {
          throw new Error('The staged backup checksum changed during restore.');
        }
        fs.renameSync(pendingPath, databasePath);
        fsyncFile(databasePath);
        fsyncParent(databasePath);
      } else {
        if (!fs.existsSync(databasePath) || fileSha256(databasePath) !== marker.sha256) {
          throw new Error('The interrupted restore could not identify the staged database safely.');
        }
      }
      marker = { ...marker, phase: 'SWAPPED' };
      writeMarker(markerPath, marker);
    }

    if (!fs.existsSync(databasePath)) throw new Error('The restored database is missing after the swap.');

    restoredDatabase = openDatabase(databasePath);
    let corruptedRecoveryPath = '';
    if (marker.preserveCorruptedLive && fs.existsSync(marker.safetyPath)) {
      corruptedRecoveryPath = preserveCorruptedLiveBackup(marker.safetyPath, databasePath);
    }
    const outcome: RestoreOutcome = {
      status: 'APPLIED',
      sourceFileName: marker.sourceFileName,
      sourcePath: marker.sourcePath,
      sha256: marker.sha256,
      preRestoreBackupPath: marker.preRestoreBackupPath,
      stagedAtUtc: marker.stagedAtUtc,
      details: corruptedRecoveryPath
        ? `Verified schema version ${marker.schemaVersion} restored over a damaged live database. Damaged files preserved at ${corruptedRecoveryPath}.`
        : `Verified schema version ${marker.schemaVersion} restored and migrated successfully.`,
    };
    if (marker.phase !== 'RECORDED') {
      recordOutcome(restoredDatabase, outcome);
      marker = { ...marker, phase: 'RECORDED' };
      writeMarker(markerPath, marker);
    }
    logDiagnostic('INFO', 'restore', 'Database restore completed', {
      sourceFileName: outcome.sourceFileName,
      corruptedLivePreserved: Boolean(corruptedRecoveryPath),
    });
    try {
      if (fs.existsSync(marker.safetyPath)) removeDatabaseFiles(marker.safetyPath);
      if (fs.existsSync(pendingPath)) fs.unlinkSync(pendingPath);
      if (fs.existsSync(markerPath)) fs.unlinkSync(markerPath);
    } catch (cleanupError) {
      console.error('[Restore cleanup warning]', cleanupError);
    }
    return { database: restoredDatabase, restoreOutcome: outcome };
  } catch (error) {
    const details = error instanceof Error ? error.message : 'Unknown restore error.';
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    if (restoredDatabase?.open) restoredDatabase.close();
    if (marker?.safetyPath && fs.existsSync(marker.safetyPath)) {
      if (fs.existsSync(databasePath)) {
        const failedPath = `${databasePath}.restore-failed-${timestamp}`;
        moveDatabaseWithSidecars(databasePath, failedPath);
      }
      moveDatabaseWithSidecars(marker.safetyPath, databasePath);
    } else if (marker?.preRestoreBackupPath
      && fs.existsSync(marker.preRestoreBackupPath)
      && (marker.phase === 'SWAPPED' || !fs.existsSync(databasePath))) {
      try {
        rollbackFromPreRestoreBackup(
          marker.preRestoreBackupPath,
          databasePath,
          timestamp,
          options.keyProvider ?? null,
        );
      } catch (rollbackError) {
        const rollbackReason = rollbackError instanceof Error
          ? rollbackError.message
          : 'Unknown pre-restore rollback error.';
        throw new Error(
          `Restore failed (${details}), and automatic rollback from the pre-restore backup failed (${rollbackReason}). Recovery markers and backups remain untouched on disk.`,
        );
      }
    }
    if (!fs.existsSync(databasePath)) {
      const safetyCandidates = findSafetyCandidates(databasePath);
      if (safetyCandidates.length === 1) {
        moveDatabaseWithSidecars(safetyCandidates[0], databasePath);
      }
    }
    if (!fs.existsSync(databasePath) && fs.existsSync(pendingPath)) {
      try {
        validateRestoreCandidate(pendingPath);
        removeDatabaseSidecars(databasePath);
        fs.renameSync(pendingPath, databasePath);
        fsyncFile(databasePath);
        fsyncParent(databasePath);
      } catch (pendingError) {
        throw new Error(
          `Restore failed and recovery artifacts were retained because no valid live database could be identified: ${pendingError instanceof Error ? pendingError.message : details}`,
        );
      }
    }

    if (!fs.existsSync(databasePath)) {
      throw new Error(`Restore failed and recovery artifacts were retained because no unambiguous live database could be recovered: ${details}`);
    }

    let database: AppDatabase;
    try {
      database = openDatabase(databasePath);
    } catch (openError) {
      throw new Error(
        `Restore failed (${details}), and the original database on disk could not be opened safely (${openError instanceof Error ? openError.message : 'invalid database'}). Recovery files remain on disk.`,
      );
    }
    if (fs.existsSync(pendingPath)) fs.unlinkSync(pendingPath);
    if (fs.existsSync(markerPath)) fs.unlinkSync(markerPath);
    const outcome: RestoreOutcome = {
      status: 'FAILED',
      sourceFileName: marker?.sourceFileName ?? path.basename(pendingPath),
      sourcePath: marker?.sourcePath ?? '',
      sha256: marker?.sha256 ?? '',
      preRestoreBackupPath: marker?.preRestoreBackupPath ?? '',
      stagedAtUtc: marker?.stagedAtUtc ?? '',
      details,
    };
    recordOutcome(database, outcome);
    logDiagnostic('WARN', 'restore', 'Database restore rolled back to original snapshot', {
      sourceFileName: outcome.sourceFileName,
      details,
    });
    return { database, restoreOutcome: outcome };
  }
}
