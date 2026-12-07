import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { AppDatabase } from '../core/database';
import { AppError } from '../core/errors';
import type { AuthChangePinInput, AuthSetupInput, AuthUnlockInput } from '../ipc/contracts';
import { AuditService } from './audit-service';

type CredentialRow = {
  owner_name: string;
  pin_salt_hex: string;
  pin_hash_hex: string;
  failed_attempts: number;
  locked_until_utc: string | null;
};

export type AuthStatus = {
  setupRequired: boolean;
  unlocked: boolean;
  ownerName: string;
  lockedUntilUtc: string;
};

export type LockReason =
  | 'MANUAL'
  | 'IDLE_TIMEOUT'
  | 'SYSTEM_SUSPEND'
  | 'SCREEN_LOCKED'
  | 'PIN_CHANGE_LOCKOUT';

const MAX_ATTEMPTS = 5;
const LOCKOUT_DURATIONS_MS = [30_000, 60_000, 120_000, 300_000, 900_000] as const;

function hashPin(pin: string, salt: Buffer): Buffer {
  return scryptSync(pin, salt, 64, { N: 16_384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
}

function verifyPin(pin: string, saltHex: string, hashHex: string): boolean {
  const expected = Buffer.from(hashHex, 'hex');
  const actual = hashPin(pin, Buffer.from(saltHex, 'hex'));
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export class AuthService {
  private unlocked = false;
  private lastActivityAtMs = Date.now();
  private readonly audit: AuditService;

  constructor(private readonly db: AppDatabase) {
    this.audit = new AuditService(db);
  }

  private credential(): CredentialRow | undefined {
    return this.db.prepare(`
      SELECT owner_name, pin_salt_hex, pin_hash_hex, failed_attempts, locked_until_utc
      FROM owner_credentials WHERE id = 1
    `).get() as CredentialRow | undefined;
  }

  private assertNotLockedOut(credential: CredentialRow): void {
    if (!credential.locked_until_utc) return;
    const lockedUntil = new Date(credential.locked_until_utc).getTime();
    if (lockedUntil > Date.now()) {
      const seconds = Math.max(1, Math.ceil((lockedUntil - Date.now()) / 1000));
      throw new AppError('AUTH_TEMPORARILY_LOCKED', `Too many incorrect attempts. Try again in ${seconds} seconds.`);
    }
  }

  private handleFailedAttempt(action: 'unlock' | 'change-pin', currentFailedAttempts: number): never {
    const failedAttempts = currentFailedAttempts + 1;
    const shouldLock = failedAttempts % MAX_ATTEMPTS === 0;
    const tierIndex = shouldLock
      ? Math.min(LOCKOUT_DURATIONS_MS.length - 1, Math.floor(failedAttempts / MAX_ATTEMPTS) - 1)
      : 0;
    const lockoutMs = shouldLock ? LOCKOUT_DURATIONS_MS[tierIndex] : 0;
    const lockedUntilUtc = shouldLock ? new Date(Date.now() + lockoutMs).toISOString() : null;
    const lockoutSeconds = Math.round(lockoutMs / 1000);
    const remaining = MAX_ATTEMPTS - (failedAttempts % MAX_ATTEMPTS);

    this.db.prepare(`
      UPDATE owner_credentials
      SET failed_attempts = ?, locked_until_utc = ?,
          updated_at_utc = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE id = 1
    `).run(failedAttempts, lockedUntilUtc);

    this.audit.record(
      action === 'change-pin' ? 'OWNER_PIN_CHANGE_FAILED' : 'OWNER_UNLOCK_FAILED',
      'OWNER_CREDENTIAL',
      1,
      {
        locked: shouldLock,
        failedAttempts,
        ...(shouldLock ? { lockoutSeconds } : {}),
      },
    );

    if (shouldLock) {
      if (action === 'change-pin') {
        this.unlocked = false;
      }
      throw new AppError(
        'AUTH_TEMPORARILY_LOCKED',
        `Too many incorrect attempts. The app is locked for ${lockoutSeconds} seconds.`,
      );
    }

    throw new AppError(
      'AUTH_INVALID_PIN',
      action === 'change-pin'
        ? `The current PIN is incorrect. ${remaining} attempts remain.`
        : `Incorrect PIN. ${remaining} attempts remain.`,
    );
  }

  getStatus(): AuthStatus {
    const credential = this.credential();
    if (!credential) {
      return { setupRequired: true, unlocked: false, ownerName: '', lockedUntilUtc: '' };
    }
    const lockedUntilUtc = credential.locked_until_utc
      && new Date(credential.locked_until_utc).getTime() > Date.now()
      ? credential.locked_until_utc
      : '';
    return {
      setupRequired: false,
      unlocked: this.unlocked,
      ownerName: credential.owner_name,
      lockedUntilUtc,
    };
  }

  isUnlocked(): boolean {
    return this.unlocked;
  }

  touchActivity(nowMs = Date.now()): void {
    if (this.unlocked) {
      this.lastActivityAtMs = nowMs;
    }
  }

  getLastActivityAtMs(): number {
    return this.lastActivityAtMs;
  }

  lockIfIdle(idleTimeoutMs: number, nowMs = Date.now()): boolean {
    if (!this.unlocked || idleTimeoutMs <= 0) return false;
    if (nowMs - this.lastActivityAtMs >= idleTimeoutMs) {
      this.lock('IDLE_TIMEOUT');
      return true;
    }
    return false;
  }

  setup(input: AuthSetupInput): AuthStatus {
    if (this.credential()) throw new AppError('AUTH_ALREADY_CONFIGURED', 'Owner access has already been configured.');
    const salt = randomBytes(16);
    const hash = hashPin(input.pin, salt);
    this.db.transaction(() => {
      this.db.prepare(`
        INSERT INTO owner_credentials(id, owner_name, pin_salt_hex, pin_hash_hex)
        VALUES (1, ?, ?, ?)
      `).run(input.ownerName, salt.toString('hex'), hash.toString('hex'));
      this.audit.record('OWNER_AUTH_CONFIGURED', 'OWNER_CREDENTIAL', 1, { ownerName: input.ownerName });
    })();
    this.unlocked = true;
    this.lastActivityAtMs = Date.now();
    return this.getStatus();
  }

  unlock(input: AuthUnlockInput): AuthStatus {
    const credential = this.credential();
    if (!credential) throw new AppError('AUTH_SETUP_REQUIRED', 'Create the owner PIN before unlocking the app.');
    this.assertNotLockedOut(credential);

    if (!verifyPin(input.pin, credential.pin_salt_hex, credential.pin_hash_hex)) {
      this.handleFailedAttempt('unlock', credential.failed_attempts);
    }

    this.db.prepare(`
      UPDATE owner_credentials
      SET failed_attempts = 0, locked_until_utc = NULL,
          updated_at_utc = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE id = 1
    `).run();
    this.unlocked = true;
    this.lastActivityAtMs = Date.now();
    this.audit.record('OWNER_UNLOCKED', 'OWNER_CREDENTIAL', 1, {});
    return this.getStatus();
  }

  lock(reason: LockReason = 'MANUAL'): AuthStatus {
    const wasUnlocked = this.unlocked;
    this.unlocked = false;
    if ((wasUnlocked || reason === 'MANUAL') && this.credential()) {
      this.audit.record('OWNER_LOCKED', 'OWNER_CREDENTIAL', 1, { reason });
    }
    return this.getStatus();
  }

  changePin(input: AuthChangePinInput): AuthStatus {
    const credential = this.credential();
    if (!credential) throw new AppError('AUTH_SETUP_REQUIRED', 'Owner access is not configured.');
    if (!this.unlocked) throw new AppError('AUTH_REQUIRED', 'Unlock the app before changing the owner PIN.');
    try {
      this.assertNotLockedOut(credential);
    } catch (error) {
      this.unlocked = false;
      throw error;
    }

    if (!verifyPin(input.currentPin, credential.pin_salt_hex, credential.pin_hash_hex)) {
      this.handleFailedAttempt('change-pin', credential.failed_attempts);
    }

    const salt = randomBytes(16);
    const hash = hashPin(input.newPin, salt);
    this.db.transaction(() => {
      this.db.prepare(`
        UPDATE owner_credentials
        SET pin_salt_hex = ?, pin_hash_hex = ?, failed_attempts = 0,
            locked_until_utc = NULL,
            updated_at_utc = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE id = 1
      `).run(salt.toString('hex'), hash.toString('hex'));
      this.audit.record('OWNER_PIN_CHANGED', 'OWNER_CREDENTIAL', 1, {});
    })();
    this.lastActivityAtMs = Date.now();
    return this.getStatus();
  }
}
