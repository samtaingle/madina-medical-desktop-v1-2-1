# Architecture — Madina Medical Desktop (v1.2.1)

## 1. High-Level Process Model

Madina Medical runs as a single-window, offline-first Electron application with strict privilege separation:

```text
+-------------------------------------------------------------------+
| Electron Renderer (src/)                                          |
| React 18 + TypeScript + Vite (contextIsolation: true, sandboxed)  |
| - No Node.js, no direct SQLite access, no raw ipcRenderer.invoke  |
+------------------------------+------------------------------------+
                               | window.madina (electron/preload.ts)
                               v
+-------------------------------------------------------------------+
| Electron Main Process (electron/main.ts)                          |
| - Zod request validation (electron/ipc/contracts.ts)              |
| - Session lock gate (requireUnlocked() per handler)               |
| - Idle timer, powerMonitor suspend/lock-screen handlers           |
| - Diagnostic logger & offline print window controller             |
+------------------------------+------------------------------------+
                               |
                               v
+-------------------------------------------------------------------+
| Domain Services (electron/services/) & Core (electron/core/)      |
| - Synchronous atomic SQLite transactions (better-sqlite3, WAL)    |
| - 25 versioned forward migrations                                 |
| - Backup encryption (.mbak DPAPI / Passphrase) & staged restore   |
+-------------------------------------------------------------------+
```

## 2. Directory Layout

| Directory / File | Responsibility |
|---|---|
| `electron/main.ts` | App startup, pending restore resolution (`openDatabaseWithPendingRestore`), daily backup scheduling, auto-lock timer, Windows power events, BrowserWindow hardening |
| `electron/preload.ts` | Narrow typed bridge exposing `window.madina` IPC methods and lock notifications |
| `electron/ipc/contracts.ts` | Zod schemas and input constraints for settings, medicines, purchases, sales, returns, patients, GST, auth, backup, and restore |
| `electron/ipc/register-handlers.ts` | Maps IPC channel names to service calls with auth enforcement (`AUTH_REQUIRED`), error sanitization, and diagnostic logging |
| `electron/core/database.ts` | SQLite initialization (`WAL`, `foreign_keys = ON`, `busy_timeout`), migration execution, and startup verification |
| `electron/core/migrations.ts` | 25 versioned schema & data-reconciliation migrations |
| `electron/core/restore.ts` | Crash-safe restore marker state machine (`STAGED` → `SWAPPED` → `CLEANUP`) and DPAPI/plaintext `PRE_RESTORE` rollback recovery |
| `electron/core/backup-crypto.ts` | `.mbak` header framing, AES-256-GCM encryption/authentication, DPAPI `safeStorage` key wrapping, passphrase derivation |
| `electron/core/file-security.ts` | Windows NTFS ACL inspection (`inspectDirectoryAcl`), explicit directory hardening (`hardenWindowsDirectoryAcl`), cloud-sync path detection |
| `electron/core/logger.ts` | Bounded diagnostic logger (`app.log`, 2 MiB max/file, 3 files retained) with sensitive-field scrubbing |
| `electron/services/` | Domain services: `auth`, `audit`, `backup`, `catalog`, `dashboard`, `gst`, `invoice-printing`, `patient`, `purchase`, `purchase-return`, `report`, `return`, `sales`, `settings`, `stock-adjustment`, `supplier` |
| `src/` | React workspace UI (`App.tsx`, `pages/*`, `components/*`, `routing.ts`, `lib.ts`, `types.ts`) |
| `tests/` | Vitest unit, security, migration, GST, UI, architecture-contract, and stress suites |
| `scripts/` | Release packaging (`package-source.mjs`, `write-checksums.mjs`, `package-handoff.mjs`) and Electron CDP E2E harness (`scripts/e2e/`) |

## 3. Data Storage & Transactional Guarantees

- **Integer Units Only:** Financial amounts use integer paise; quantities use integer base units (`units_per_pack * packs + loose`).
- **Ledger Integrity:** All stock changes occur inside `better-sqlite3` transactions alongside immutable rows in `stock_movements`.
- **Immutable Sales & Credits:** Posted `sales_invoices`, line snapshots, and `patient_payments` cannot be mutated; adjustments flow through `sales_returns` and `purchase_returns`.
- **Idempotency:** Stock receipts, purchases, sales, returns, and credit collections enforce client-generated `requestId` keys to prevent duplicate posting on retries.

## 4. Backup & Crash-Safe Restore State Machine

1. **Backup Creation (`BackupService`):** Serialized queue executes SQLite online backup to a temporary file, verifies integrity with `PRAGMA quick_check`, foreign-key checks, and migration version validation, hashes via SHA-256, optionally wraps as DPAPI AES-256-GCM `.mbak`, writes `backup_history`, and prunes only managed files inside the configured local directory (never legacy/OneDrive folders).
2. **Restore Staging:** Selected backup (`.sqlite3` or `.mbak` via DPAPI or user passphrase) is verified, copied to pending restore storage, and accompanied by a `PRE_RESTORE` safety copy plus restore marker JSON.
3. **Startup Promotion & Rollback (`openDatabaseWithPendingRestore`):** Runs before opening services at relaunch. If promoting the staged file fails validation or triggers an error during `SWAPPED`, Madina Medical detects plaintext vs DPAPI `PRE_RESTORE` backups, decrypts if required, restores the pre-restore state cleanly, and records the outcome before returning control.
