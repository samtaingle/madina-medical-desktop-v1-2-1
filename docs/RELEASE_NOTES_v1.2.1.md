# Release Notes — Madina Medical Desktop v1.2.1

**Release Version:** `1.2.1`
**Target Platform:** Windows 10 / 11 (x64 Desktop, Electron `45.6.0`, SQLite `better-sqlite3` `13.0.3`)

---

## Summary of Capabilities & Hardening in v1.2.1

Madina Medical v1.2.1 combines the complete offline pharmacy billing, inventory, purchase, sales/return, patient credit, and GST workflow foundation with Phase 1–3B Stage 2 reliability, security, and query performance hardening:

### Reliability & Disaster Recovery
- **Verified Backups:** Automatic daily and manual local SQLite snapshots verified with `PRAGMA quick_check`, foreign-key validation, and chunked SHA-256 verification.
- **At-Rest Backup Encryption (Phase 3A):** Local automatic backups default outside cloud-synced folders (`%APPDATA%\madina-medical-desktop\backups`) and use Windows DPAPI (`safeStorage`)-wrapped AES-256-GCM `.mbak` envelopes when available. Portable `.mbak` exports use user-supplied passphrases for off-device USB storage.
- **Emergency `PRE_RESTORE` Rollback (`F-01`):** Startup crash recovery detects plaintext vs DPAPI-encrypted `PRE_RESTORE` safety backups during `SWAPPED` failures and cleanly handles missing keys, corruption, and Windows file locks without losing original pharmacy data.
- **Backup Health & Recovery Checklist (`F-10`):** Operations panel tracks local vs off-device backup age and staleness separately, shows read-only directory ACL status, and provides an explicit recovery checklist.

### Security & Diagnostics
- **Process & IPC Hardening:** Sandboxed renderer with `contextIsolation`, strict origin checks, offline invoice print CSP (`script-src 'none'`), and Zod-validated IPC gated by owner PIN authentication.
- **Configurable Inactivity Auto-Lock (`F-11`):** Owner Security settings now include `2` and `3` minute auto-lock presets alongside `5`, `10`, `15` (default), `30`, and `60` minutes, plus automatic locking on Windows sleep and lock-screen events while preserving open billing drafts in memory.
- **Bounded Redacted Diagnostic Logging (`F-09`):** `app.log` rotates at `2 MiB` (max `3` retained files) and scrubs PINs, passphrases, DPAPI/hex keys, GSTINs, SQL queries, patient contacts, and cart payloads.
- **NTFS ACL Utility (`F-06`):** Read-only `inspectDirectoryAcl()` and explicit `hardenWindowsDirectoryAcl()` verified against disposable Windows NTFS workspaces under a standard non-elevated user account (live existing `%APPDATA%` ACLs are left untouched in Stage 2).

### Performance (`F-12`)
- **Synthetic Multi-Year Query Optimization:** Optimized `DashboardService` (CTEs replacing per-invoice correlated subqueries) and `ReportService` (pre-aggregated `last_sold_at_utc` join + SARGable UTC bounds) while preserving identical business rules and pagination.
- Measured median improvement on `i5-12450H` / `15.67 GiB` RAM:
  - Year 1 (`15,000` sales): 30-day operational report improved from `1,609.82 ms` to `38.83 ms`.
  - Year 3 (`45,000` sales): 30-day operational report improved from `1,765.45 ms` to `100.61 ms`.
  - Year 5 (`90,000` sales): 30-day operational report improved from `1,800.32 ms` to `220.74 ms`.

---

## Verification Snapshot

- `npm run typecheck`: Passed (0 errors)
- `npm run build`: Passed (`dist/` + `dist-electron/`)
- `npm test`: Passed (`9/9` test files, `92/92` tests on local Windows NTFS)
- `node scripts/e2e/run-electron-regression.mjs`: Passed (`21/21` Electron CDP scenarios)

---

## Known Release Boundaries

- **Unsigned Installer Artifact:** `Madina-Medical-Setup-1.2.1.exe` is currently unsigned (Windows SmartScreen warnings are expected prior to Phase 3B Stage 3 Authenticode signing).
- **Schedule X Dispensing:** Blocked pending dedicated compliance workflow.
- **Live User Data Safety:** Development, unit testing, and E2E verification run exclusively against disposable databases and never touch live pharmacy data or historical backups.
