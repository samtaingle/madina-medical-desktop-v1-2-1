import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createDpapiKeyProvider,
  decryptBackupFile,
  derivePassphraseKey,
  encryptBackupFile,
  inspectEncryptedBackupHeader,
} from '../electron/core/backup-crypto';
import {
  hardenWindowsDirectoryAcl,
  inspectDirectoryAcl,
  isCloudSyncedPath,
  isPathInsideDirectory,
} from '../electron/core/file-security';
import {
  BoundedDiagnosticLogger,
  DEFAULT_MAX_LOG_BYTES,
  DEFAULT_RETAINED_LOG_FILES,
  redactSensitiveText,
  sanitizeLogContext,
} from '../electron/core/logger';
import { openDatabase } from '../electron/core/database';
import { openDatabaseWithPendingRestore } from '../electron/core/restore';
import { BackupService } from '../electron/services/backup-service';
import { CatalogService } from '../electron/services/catalog-service';
import {
  isAllowedPrintWindowUrl,
  isTrustedRendererUrl,
  productionRendererUrl,
  validatedDevelopmentUrl,
} from '../electron/core/runtime-security';

describe('desktop renderer trust boundary', () => {
  const appPath = path.resolve('/opt/madina-medical/resources/app.asar');

  it('ignores every development URL in a packaged build', () => {
    expect(validatedDevelopmentUrl('http://127.0.0.1:5173', true)).toBeNull();
    expect(validatedDevelopmentUrl('https://attacker.example', true)).toBeNull();
  });

  it('allows only local HTTP development origins in an unpackaged build', () => {
    expect(validatedDevelopmentUrl('http://127.0.0.1:5173', false)).toBe('http://127.0.0.1:5173');
    expect(validatedDevelopmentUrl('http://localhost:5173/path?query=1', false)).toBe('http://localhost:5173');
    expect(validatedDevelopmentUrl('https://127.0.0.1:5173', false)).toBeNull();
    expect(validatedDevelopmentUrl('http://attacker.example:5173', false)).toBeNull();
  });

  it('trusts the exact packaged renderer document, including hash routes, but no sibling file', () => {
    const expected = productionRendererUrl(appPath);
    expect(isTrustedRendererUrl(`${expected}#/billing`, appPath, null)).toBe(true);
    expect(isTrustedRendererUrl(expected.replace('index.html', 'malicious.html'), appPath, null)).toBe(false);
    expect(isTrustedRendererUrl('file:///tmp/index.html', appPath, null)).toBe(false);
    expect(isTrustedRendererUrl('https://attacker.example/', appPath, null)).toBe(false);
  });

  it('does not accept development URL prefix lookalikes or non-root frames', () => {
    const developmentUrl = 'http://127.0.0.1:5173';
    expect(isTrustedRendererUrl('http://127.0.0.1:5173/#/reports', appPath, developmentUrl)).toBe(true);
    expect(isTrustedRendererUrl('http://127.0.0.1:5173.evil.example/', appPath, developmentUrl)).toBe(false);
    expect(isTrustedRendererUrl('http://127.0.0.1:5173/embedded.html', appPath, developmentUrl)).toBe(false);
  });

  it('restricts print window URLs and detects cloud-synced backup paths', () => {
    expect(isAllowedPrintWindowUrl('data:text/html;charset=utf-8,%3Ch1%3EInvoice%3C%2Fh1%3E')).toBe(true);
    expect(isAllowedPrintWindowUrl('https://attacker.example/')).toBe(false);
    expect(isAllowedPrintWindowUrl('file:///C:/Windows/win.ini')).toBe(false);
    expect(isAllowedPrintWindowUrl('javascript:alert(1)')).toBe(false);

    expect(isCloudSyncedPath('C:\\Users\\Owner\\OneDrive\\Documents\\Madina Medical Backups')).toBe(true);
    expect(isCloudSyncedPath('C:\\Users\\Owner\\OneDrive - Pharmacy\\Backups')).toBe(true);
    expect(isCloudSyncedPath('C:\\Users\\Owner\\Dropbox\\Backups')).toBe(true);
    expect(isCloudSyncedPath('C:\\Users\\Owner\\AppData\\Roaming\\madina-medical-desktop\\backups')).toBe(false);
    expect(isPathInsideDirectory(
      'C:\\Users\\Owner\\AppData\\Roaming\\madina-medical-desktop\\backups\\b1.mbak',
      'C:\\Users\\Owner\\AppData\\Roaming\\madina-medical-desktop\\backups',
    )).toBe(true);
    expect(isPathInsideDirectory(
      'C:\\Users\\Owner\\OneDrive\\Documents\\Madina Medical Backups\\old.sqlite3',
      'C:\\Users\\Owner\\AppData\\Roaming\\madina-medical-desktop\\backups',
    )).toBe(false);
  });

  const tempDirs: string[] = [];
  afterEach(() => {
    while (tempDirs.length) {
      const dir = tempDirs.pop();
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('encrypts and authenticates backups with DPAPI safeStorage wrapping and portable passphrases', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'madina-crypto-test-'));
    tempDirs.push(dir);
    const sample = path.join(dir, 'sample.sqlite3');
    const payload = Buffer.from('SQLite format 3\0' + 'A'.repeat(2048));
    fs.writeFileSync(sample, payload);

    const mockSafeStorage = {
      isEncryptionAvailable: () => true,
      encryptString: (text: string) => Buffer.from(`MOCK-DPAPI:${text}`, 'utf8'),
      decryptString: (buf: Buffer) => {
        const str = buf.toString('utf8');
        if (!str.startsWith('MOCK-DPAPI:')) throw new Error('DPAPI mismatch');
        return str.slice('MOCK-DPAPI:'.length);
      },
    };
    const keyProvider = createDpapiKeyProvider(path.join(dir, 'backup.key.dpapi'), mockSafeStorage);
    const dpapiOut = path.join(dir, 'dpapi.mbak');
    encryptBackupFile(sample, dpapiOut, { mode: 'DPAPI', key: keyProvider.getOrCreateLocalKey() });
    expect(inspectEncryptedBackupHeader(dpapiOut)?.mode).toBe('DPAPI');

    const restoredDpapi = path.join(dir, 'restored-dpapi.sqlite3');
    decryptBackupFile(dpapiOut, restoredDpapi, () => keyProvider.tryLoadLocalKey()!);
    expect(fs.readFileSync(restoredDpapi)).toEqual(payload);

    // Portable passphrase mode
    const usbOut = path.join(dir, 'usb.mbak');
    encryptBackupFile(sample, usbOut, { mode: 'PASSPHRASE', passphrase: 'strong-pharmacy-passphrase' });
    expect(inspectEncryptedBackupHeader(usbOut)?.mode).toBe('PASSPHRASE');

    const restoredUsb = path.join(dir, 'restored-usb.sqlite3');
    expect(() => decryptBackupFile(
      usbOut,
      restoredUsb,
      (hdr) => derivePassphraseKey('wrong-passphrase', hdr.saltBase64!),
    )).toThrow(/Incorrect backup passphrase/);

    decryptBackupFile(
      usbOut,
      restoredUsb,
      (hdr) => derivePassphraseKey('strong-pharmacy-passphrase', hdr.saltBase64!),
    );
    expect(fs.readFileSync(restoredUsb)).toEqual(payload);
  });

  it('rotates bounded diagnostic logs cleanly and redacts PINs, passphrases, keys, SQL, and patient/billing payloads (F-09)', () => {
    expect(DEFAULT_MAX_LOG_BYTES).toBe(2 * 1024 * 1024);
    expect(DEFAULT_RETAINED_LOG_FILES).toBe(3);

    const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'madina-log-test-'));
    tempDirs.push(logDir);

    const logger = new BoundedDiagnosticLogger({
      logDirectory: logDir,
      maxFileBytes: 512,
      maxFiles: 3,
    });

    for (let i = 0; i < 20; i += 1) {
      logger.write(
        'WARN',
        'auth-test',
        `pin=654321 passphrase=secret-usb-phrase DPAPI:abcdef123456 27ABCDE1234F1Z5 SELECT * FROM patients WHERE phone='9876543210' ${'x'.repeat(120)}`,
        {
          pin: '654321',
          passphrase: 'secret-usb-phrase',
          dpapiKey: 'DPAPI:secret',
          patientPhone: '9876543210',
          cart: [{ medicineName: 'Amoxicillin' }],
          sqlAttempt: 'INSERT INTO sales_invoices VALUES (1, 2, 3)',
          safeCode: `EVENT_${i}`,
        },
      );
    }

    const files = logger.listLogFiles().map((entry) => entry.filePath);
    expect(files.length).toBeLessThanOrEqual(3);
    expect(files.some((f) => f.endsWith('app.log'))).toBe(true);

    const combined = files.map((file) => fs.readFileSync(file, 'utf8')).join('\n');
    expect(combined).not.toContain('654321');
    expect(combined).not.toContain('secret-usb-phrase');
    expect(combined).not.toContain('9876543210');
    expect(combined).not.toContain('27ABCDE1234F1Z5');
    expect(combined).not.toContain('INSERT INTO sales_invoices');
    expect(combined).not.toContain('Amoxicillin');
    expect(combined).toContain('[REDACTED]');
    expect(combined).toContain('EVENT_19');

    const redacted = redactSensitiveText('hex=' + 'a1'.repeat(20) + ' pin:998877 SELECT name FROM users WHERE id=1');
    expect(redacted).toContain('[HEX_REDACTED]');
    expect(redacted).toContain('[SQL_REDACTED]');
    expect(redacted).not.toContain('998877');

    const sanitized = sanitizeLogContext({
      ownerPin: '112233',
      nested: { lines: [{ qty: 2 }], safeLabel: 'ok' },
    }) as Record<string, unknown>;
    expect(sanitized.ownerPin).toBe('[REDACTED]');
  });

  it('enforces strict Windows NTFS ACLs on an isolated workspace without breaking SQLite WAL, backup, restore, or reopen (F-06)', async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'madina-acl-test-'));
    tempDirs.push(rootDir);
    const isolatedUserData = path.join(rootDir, 'user-data');
    const isolatedBackups = path.join(isolatedUserData, 'backups');
    fs.mkdirSync(isolatedBackups, { recursive: true });

    const aclReport = hardenWindowsDirectoryAcl(isolatedUserData);
    if (process.platform === 'win32') {
      expect(aclReport.supported).toBe(true);
      expect(aclReport.exists).toBe(true);
      expect(aclReport.inheritanceDisabled).toBe(true);
      expect(aclReport.currentUserHasFullControl).toBe(true);
      expect(aclReport.systemHasFullControl).toBe(true);
      expect(aclReport.administratorsHaveFullControl).toBe(true);
      expect(aclReport.unexpectedPrincipals).toEqual([]);
      expect(inspectDirectoryAcl(isolatedBackups).inheritanceDisabled).toBe(true);
    }

    const dbPath = path.join(isolatedUserData, 'madina-medical.sqlite3');
    const db = openDatabase(dbPath);
    const catalog = new CatalogService(db);
    const med = catalog.createMedicine({
      name: 'ACL Verified Med',
      genericName: 'Test',
      manufacturer: '',
      strength: '500 mg',
      dosageForm: 'Tablet',
      scheduleCategory: 'GENERAL',
      baseUnit: 'Tablet',
      packLabel: 'Strip',
      unitsPerPack: 10,
      barcode: '',
      hsnCode: '',
      reorderLevelBase: 0,
      rackLocation: '',
    });

    const countAtBackup = db.prepare('SELECT COUNT(*) FROM medicines').pluck().get() as number;
    const backupService = new BackupService(db, isolatedBackups, { retentionCount: 7 });
    const backup = await backupService.createBackup('MANUAL');
    expect(fs.existsSync(backup.filePath)).toBe(true);

    const postMed = catalog.createMedicine({
      name: 'Post Backup Med',
      genericName: 'Test',
      manufacturer: '',
      strength: '250 mg',
      dosageForm: 'Tablet',
      scheduleCategory: 'GENERAL',
      baseUnit: 'Tablet',
      packLabel: 'Strip',
      unitsPerPack: 10,
      barcode: '',
      hsnCode: '',
      reorderLevelBase: 0,
      rackLocation: '',
    });

    await backupService.stageRestore(backup.filePath);
    db.close();

    const reopened = openDatabaseWithPendingRestore(dbPath);
    try {
      expect(reopened.restoreOutcome?.status).toBe('APPLIED');
      expect(reopened.database.prepare('SELECT id FROM medicines WHERE id = ?').pluck().get(med.id)).toBe(med.id);
      expect(reopened.database.prepare('SELECT id FROM medicines WHERE id = ?').pluck().get(postMed.id)).toBeUndefined();
      expect(reopened.database.prepare('SELECT COUNT(*) FROM medicines').pluck().get()).toBe(countAtBackup);
    } finally {
      reopened.database.close();
    }
  });
});
