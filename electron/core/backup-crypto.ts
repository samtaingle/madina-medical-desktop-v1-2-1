import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  scryptSync,
} from 'node:crypto';
import fs from 'node:fs';
import { restrictFilePermissions } from './file-security';

const ENVELOPE_MAGIC = 'MADINA-BAK-v1\n';
const HEADER_TERMINATOR = '\n\n';
const MAX_HEADER_BYTES = 16 * 1024;

export type BackupProtectionMode = 'DPAPI' | 'PASSPHRASE';

export interface BackupKeyProvider {
  isAvailable(): boolean;
  getOrCreateLocalKey(): Buffer;
  tryLoadLocalKey(): Buffer | null;
}

type EncryptedEnvelopeHeader = {
  format: 'MADINA-BAK-v1';
  mode: BackupProtectionMode;
  cipher: 'aes-256-gcm';
  ivBase64: string;
  tagBase64: string;
  saltBase64?: string;
  plaintextSha256: string;
  plaintextSizeBytes: number;
  createdAtUtc: string;
};

export function createDpapiKeyProvider(
  keyFilePath: string,
  safeStorageApi: {
    isEncryptionAvailable(): boolean;
    encryptString(plainText: string): Buffer;
    decryptString(encrypted: Buffer): string;
  },
): BackupKeyProvider {
  let cachedKey: Buffer | null = null;
  return {
    isAvailable(): boolean {
      try {
        return safeStorageApi.isEncryptionAvailable();
      } catch {
        return false;
      }
    },
    tryLoadLocalKey(): Buffer | null {
      if (cachedKey) return cachedKey;
      if (!this.isAvailable() || !fs.existsSync(keyFilePath)) return null;
      const wrapped = fs.readFileSync(keyFilePath);
      const decodedHex = safeStorageApi.decryptString(wrapped);
      const raw = Buffer.from(decodedHex, 'hex');
      if (raw.length !== 32) {
        throw new Error('The local backup protection key is corrupted.');
      }
      cachedKey = raw;
      return raw;
    },
    getOrCreateLocalKey(): Buffer {
      const existing = this.tryLoadLocalKey();
      if (existing) return existing;
      if (!this.isAvailable()) {
        throw new Error('Windows DPAPI / OS key storage is unavailable on this session.');
      }
      const generated = randomBytes(32);
      const wrapped = safeStorageApi.encryptString(generated.toString('hex'));
      const tempPath = `${keyFilePath}.tmp`;
      if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
      const descriptor = fs.openSync(tempPath, 'w', 0o600);
      try {
        fs.writeSync(descriptor, wrapped);
        fs.fsyncSync(descriptor);
      } finally {
        fs.closeSync(descriptor);
      }
      fs.renameSync(tempPath, keyFilePath);
      restrictFilePermissions(keyFilePath);
      cachedKey = generated;
      return generated;
    },
  };
}

export function inspectEncryptedBackupHeader(filePath: string): EncryptedEnvelopeHeader | null {
  const stat = fs.statSync(filePath);
  if (!stat.isFile() || stat.size < ENVELOPE_MAGIC.length + HEADER_TERMINATOR.length) return null;
  const probeSize = Math.min(stat.size, MAX_HEADER_BYTES);
  const probe = Buffer.alloc(probeSize);
  const descriptor = fs.openSync(filePath, 'r');
  try {
    const bytesRead = fs.readSync(descriptor, probe, 0, probeSize, 0);
    const slice = probe.subarray(0, bytesRead);
    if (!slice.subarray(0, ENVELOPE_MAGIC.length).equals(Buffer.from(ENVELOPE_MAGIC, 'utf8'))) {
      return null;
    }
    const terminatorIndex = slice.indexOf(HEADER_TERMINATOR, ENVELOPE_MAGIC.length, 'utf8');
    if (terminatorIndex < 0) {
      throw new Error('The encrypted backup header is truncated or malformed.');
    }
    const jsonText = slice.subarray(ENVELOPE_MAGIC.length, terminatorIndex).toString('utf8');
    const parsed = JSON.parse(jsonText) as Partial<EncryptedEnvelopeHeader>;
    if (
      parsed.format !== 'MADINA-BAK-v1'
      || (parsed.mode !== 'DPAPI' && parsed.mode !== 'PASSPHRASE')
      || parsed.cipher !== 'aes-256-gcm'
      || typeof parsed.ivBase64 !== 'string'
      || typeof parsed.tagBase64 !== 'string'
      || typeof parsed.plaintextSha256 !== 'string'
      || typeof parsed.plaintextSizeBytes !== 'number'
    ) {
      throw new Error('The encrypted backup metadata is invalid or unsupported.');
    }
    return parsed as EncryptedEnvelopeHeader;
  } finally {
    fs.closeSync(descriptor);
  }
}

export function encryptBackupFile(
  sourceSqlitePath: string,
  destinationPath: string,
  options:
    | { mode: 'DPAPI'; key: Buffer }
    | { mode: 'PASSPHRASE'; passphrase: string },
): void {
  const plaintext = fs.readFileSync(sourceSqlitePath);
  const plaintextSha256 = createHash('sha256').update(plaintext).digest('hex');
  const iv = randomBytes(12);
  let encryptionKey: Buffer;
  let saltBase64: string | undefined;

  if (options.mode === 'DPAPI') {
    if (options.key.length !== 32) throw new Error('Backup encryption key must be 32 bytes.');
    encryptionKey = options.key;
  } else {
    if (options.passphrase.length < 8) {
      throw new Error('Use a backup passphrase of at least 8 characters.');
    }
    const salt = randomBytes(16);
    saltBase64 = salt.toString('base64');
    encryptionKey = scryptSync(options.passphrase, salt, 32, { N: 16_384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  }

  const cipher = createCipheriv('aes-256-gcm', encryptionKey, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  const header: EncryptedEnvelopeHeader = {
    format: 'MADINA-BAK-v1',
    mode: options.mode,
    cipher: 'aes-256-gcm',
    ivBase64: iv.toString('base64'),
    tagBase64: tag.toString('base64'),
    ...(saltBase64 ? { saltBase64 } : {}),
    plaintextSha256,
    plaintextSizeBytes: plaintext.length,
    createdAtUtc: new Date().toISOString(),
  };

  const prefix = Buffer.from(`${ENVELOPE_MAGIC}${JSON.stringify(header)}${HEADER_TERMINATOR}`, 'utf8');
  const tempPath = `${destinationPath}.tmp`;
  if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
  const descriptor = fs.openSync(tempPath, 'w', 0o600);
  try {
    fs.writeSync(descriptor, prefix);
    fs.writeSync(descriptor, ciphertext);
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
  fs.renameSync(tempPath, destinationPath);
  restrictFilePermissions(destinationPath);
}

export function decryptBackupFile(
  encryptedPath: string,
  destinationSqlitePath: string,
  resolveKey: (header: EncryptedEnvelopeHeader) => Buffer,
): { mode: BackupProtectionMode; plaintextSha256: string } {
  const header = inspectEncryptedBackupHeader(encryptedPath);
  if (!header) {
    throw new Error('The selected file is not a protected Madina Medical backup.');
  }
  const fileBytes = fs.readFileSync(encryptedPath);
  const terminatorOffset = fileBytes.indexOf(HEADER_TERMINATOR, ENVELOPE_MAGIC.length, 'utf8');
  if (terminatorOffset < 0) {
    throw new Error('The encrypted backup header could not be located.');
  }
  const ciphertext = fileBytes.subarray(terminatorOffset + HEADER_TERMINATOR.length);
  const key = resolveKey(header);
  const decipher = createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(header.ivBase64, 'base64'),
  );
  decipher.setAuthTag(Buffer.from(header.tagBase64, 'base64'));
  let plaintext: Buffer;
  try {
    plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new Error(
      header.mode === 'PASSPHRASE'
        ? 'Incorrect backup passphrase or corrupted backup file.'
        : 'This backup cannot be unlocked on this Windows user account, or the file was modified.',
    );
  }

  const actualSha256 = createHash('sha256').update(plaintext).digest('hex');
  if (actualSha256 !== header.plaintextSha256 || plaintext.length !== header.plaintextSizeBytes) {
    throw new Error('The decrypted backup failed integrity verification.');
  }

  const tempPath = `${destinationSqlitePath}.tmp`;
  if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
  const descriptor = fs.openSync(tempPath, 'w', 0o600);
  try {
    fs.writeSync(descriptor, plaintext);
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
  fs.renameSync(tempPath, destinationSqlitePath);
  restrictFilePermissions(destinationSqlitePath);
  return { mode: header.mode, plaintextSha256: actualSha256 };
}

export function derivePassphraseKey(passphrase: string, saltBase64: string): Buffer {
  return scryptSync(
    passphrase,
    Buffer.from(saltBase64, 'base64'),
    32,
    { N: 16_384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 },
  );
}
