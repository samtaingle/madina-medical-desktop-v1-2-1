import fs from 'node:fs';
import path from 'node:path';
import { restrictDirectoryPermissions, restrictFilePermissions } from './file-security';

export const DEFAULT_MAX_LOG_BYTES = 2 * 1024 * 1024;
export const DEFAULT_RETAINED_LOG_FILES = 3;

export type LogLevel = 'INFO' | 'WARN' | 'ERROR';

export type LoggerOptions = {
  logDirectory: string;
  fileName?: string;
  maxFileBytes?: number;
  maxFiles?: number;
};

const SENSITIVE_KEY_PATTERN = /^(.*(pin|passphrase|password|secret|key|salt|hash|token|dpapi|patient|phone|address|notes|fullname|gstin|prescriber|recipient|lines|cart|payload).*)$/i;

export function redactSensitiveText(input: string): string {
  let output = String(input ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Scrub raw SQL statements and long hex cryptographic/key blobs
  output = output.replace(/\b(SELECT|INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM)\b[^|;]{12,}/gi, '[SQL_REDACTED]');
  output = output.replace(/\b[a-f0-9]{32,}\b/gi, '[HEX_REDACTED]');
  output = output.replace(/(?:DPAPI|MOCK-DPAPI):[^\s,;}\]]+/gi, '[KEY_REDACTED]');
  output = output.replace(/\b[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/g, '[GSTIN_REDACTED]');
  output = output.replace(/("(?:[^"]*(?:pin|passphrase|password|secret|key|salt|hash|patient|phone|address|gstin|prescriber)[^"]*)":\s*)"[^"]*"/gi, '$1"[REDACTED]"');
  output = output.replace(/\b(pin|passphrase|password|phone)\s*[:=]\s*[^\s,;}\]]+/gi, '$1=[REDACTED]');

  if (output.length > 600) {
    output = `${output.slice(0, 597)}...`;
  }
  return output;
}

export function sanitizeLogContext(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (depth > 2) return '[TRUNCATED]';
  if (typeof value === 'string') return redactSensitiveText(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactSensitiveText(value.message),
      code: (value as NodeJS.ErrnoException).code,
    };
  }
  if (Array.isArray(value)) {
    return `[Array(${value.length})]`;
  }
  if (typeof value === 'object') {
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      clean[k] = SENSITIVE_KEY_PATTERN.test(k) ? '[REDACTED]' : sanitizeLogContext(v, depth + 1);
    }
    return clean;
  }
  return redactSensitiveText(String(value));
}

export class BoundedDiagnosticLogger {
  readonly logDirectory: string;
  readonly activeLogPath: string;
  private readonly maxFileBytes: number;
  private readonly maxFiles: number;

  constructor(options: LoggerOptions) {
    this.logDirectory = path.resolve(options.logDirectory);
    this.activeLogPath = path.join(this.logDirectory, options.fileName ?? 'app.log');
    this.maxFileBytes = Math.max(256, options.maxFileBytes ?? DEFAULT_MAX_LOG_BYTES);
    this.maxFiles = Math.max(1, Math.min(10, options.maxFiles ?? DEFAULT_RETAINED_LOG_FILES));
    restrictDirectoryPermissions(this.logDirectory);
  }

  private rotateIfNeeded(nextEntryBytes: number): void {
    if (!fs.existsSync(this.activeLogPath)) return;
    const stat = fs.statSync(this.activeLogPath);
    if (stat.size + nextEntryBytes <= this.maxFileBytes) return;

    const maxArchiveIndex = this.maxFiles - 1;
    if (maxArchiveIndex <= 0) {
      fs.unlinkSync(this.activeLogPath);
      return;
    }
    const oldest = `${this.activeLogPath}.${maxArchiveIndex}`;
    if (fs.existsSync(oldest)) {
      fs.unlinkSync(oldest);
    }
    for (let index = maxArchiveIndex - 1; index >= 1; index -= 1) {
      const source = `${this.activeLogPath}.${index}`;
      const target = `${this.activeLogPath}.${index + 1}`;
      if (fs.existsSync(source)) {
        fs.renameSync(source, target);
        restrictFilePermissions(target);
      }
    }
    fs.renameSync(this.activeLogPath, `${this.activeLogPath}.1`);
    restrictFilePermissions(`${this.activeLogPath}.1`);
  }

  write(level: LogLevel, category: string, message: string, context?: unknown): void {
    try {
      restrictDirectoryPermissions(this.logDirectory);
      const safeCategory = redactSensitiveText(category).slice(0, 64);
      const safeMessage = redactSensitiveText(message);
      const contextText = context !== undefined
        ? ` ${JSON.stringify(sanitizeLogContext(context))}`
        : '';
      const line = `${new Date().toISOString()} [${level}] [${safeCategory}] ${safeMessage}${contextText}\n`;
      const byteLength = Buffer.byteLength(line, 'utf8');

      this.rotateIfNeeded(byteLength);
      const descriptor = fs.openSync(this.activeLogPath, 'a', 0o600);
      try {
        fs.writeSync(descriptor, line, undefined, 'utf8');
      } finally {
        fs.closeSync(descriptor);
      }
      restrictFilePermissions(this.activeLogPath);
    } catch {
      // Diagnostic logging must never crash transactional or recovery paths.
    }
  }

  info(category: string, message: string, context?: unknown): void {
    this.write('INFO', category, message, context);
  }

  warn(category: string, message: string, context?: unknown): void {
    this.write('WARN', category, message, context);
  }

  error(category: string, message: string, context?: unknown): void {
    this.write('ERROR', category, message, context);
  }

  listLogFiles(): Array<{ fileName: string; filePath: string; sizeBytes: number }> {
    if (!fs.existsSync(this.logDirectory)) return [];
    const baseName = path.basename(this.activeLogPath);
    return fs.readdirSync(this.logDirectory)
      .filter((name) => name === baseName || name.startsWith(`${baseName}.`))
      .sort()
      .map((name) => {
        const filePath = path.join(this.logDirectory, name);
        return {
          fileName: name,
          filePath,
          sizeBytes: fs.statSync(filePath).size,
        };
      });
  }
}

let sharedLogger: BoundedDiagnosticLogger | null = null;

export function configureAppLogger(options: LoggerOptions): BoundedDiagnosticLogger {
  sharedLogger = new BoundedDiagnosticLogger(options);
  return sharedLogger;
}

export function getAppLogger(): BoundedDiagnosticLogger | null {
  return sharedLogger;
}

export function resetAppLoggerForTests(): void {
  sharedLogger = null;
}

export function logDiagnostic(level: LogLevel, category: string, message: string, context?: unknown): void {
  sharedLogger?.write(level, category, message, context);
}
