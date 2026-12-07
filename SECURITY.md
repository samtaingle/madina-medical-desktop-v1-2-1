# Security Policy

## Architectural Trust Boundaries

1. **Process Isolation**:
   - The Electron renderer runs with `contextIsolation: true`, Chromium `sandbox: true`, and `nodeIntegration: false`.
   - Preload ([electron/preload.ts](electron/preload.ts)) exposes only named, Zod-validated IPC channels under `window.madina`. Arbitrary SQL queries, filesystem paths, and generic `ipcRenderer.invoke` calls are not exposed.
   - Navigation outside the exact packaged/development renderer origin is blocked ([electron/core/runtime-security.ts](electron/core/runtime-security.ts)).
   - Offline print windows enforce `script-src 'none'` via Content-Security-Policy and block non-print external URLs.

2. **Local Authentication & Locking**:
   - Owner access uses a 6–12 digit local PIN salted and hashed before storage.
   - All business, inventory, patient, financial, and backup IPC handlers reject calls with `AUTH_REQUIRED` until unlocked.
   - Failed PIN attempts escalate temporary lockouts up to 15 minutes (`locked_until_utc` persisted in SQLite).
   - Sessions lock automatically on inactivity (`2`, `3`, `5`, `10`, `15`, `30`, `60` minutes), `powerMonitor` suspend, and Windows screen-lock events while preserving open billing drafts in memory.

3. **Backup Encryption & Restore Verification**:
   - Automatic local backups outside cloud-synced folders use AES-256-GCM encryption (`.mbak`) wrapped with Electron `safeStorage` (Windows DPAPI) when DPAPI is available.
   - Portable exports support user-chosen passphrases with scrypt/PBKDF key derivation and authenticated encryption.
   - Restores validate SQLite header, schema version, foreign keys, `PRAGMA quick_check`, and SHA-256 digests before staging, and preserve both plaintext and DPAPI-encrypted `PRE_RESTORE` rollback copies across interrupted swap recovery.

4. **Windows NTFS ACLs & Diagnostic Logging**:
   - Read-only `inspectDirectoryAcl` and explicit `hardenWindowsDirectoryAcl` ([electron/core/file-security.ts](electron/core/file-security.ts)) support restricting data/backup directories to the current user SID, `NT AUTHORITY\SYSTEM`, and `BUILTIN\Administrators` with inheritance disabled.
   - Diagnostic logs ([electron/core/logger.ts](electron/core/logger.ts)) rotate at 2 MiB (max 3 files) and automatically scrub PINs, passphrases, keys, hex blobs, GSTINs, raw SQL queries, patient contacts, and billing line payloads.

## Repository Security Hygiene

Never commit to version control:
- Live or test SQLite databases (`*.sqlite3`, `*.db`, `*-wal`, `*-shm`)
- Encrypted or plaintext backups (`*.mbak`, `*.bak`, `phase1-safety-backup/`)
- DPAPI key files (`*.dpapi`, `*master.key*`), signing certificates (`.pfx`, `.p12`), or `.env` secrets
- Diagnostic log files (`*.log`) or personal Windows `%APPDATA%` / OneDrive directories

## Reporting a Security Issue

Because this repository is maintained as a private commercial application, report any discovered vulnerabilities directly to the project owner or repository maintainer rather than opening public issues or attaching customer databases, backup archives, or diagnostic logs.
