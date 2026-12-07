# Changelog

All notable implemented changes in **Madina Medical Desktop** are documented here.

## [1.2.1] — Production Foundation & Phase 3B Stage 2 Hardening

### Added
- **NTFS ACL Inspection & Hardening (`F-06`)**: Added `inspectDirectoryAcl()` and `hardenWindowsDirectoryAcl()` in `electron/core/file-security.ts` with post-ACL self-write verification probe and safety recovery, verified on real Windows NTFS under standard non-elevated user accounts.
- **Bounded Diagnostic Logging (`F-09`)**: Added `BoundedDiagnosticLogger` (`2 MiB` max/file, `3` retained files, `0o600`/`0o700`, sensitive field/SQL/key/PII redaction) wired into main lifecycle, backup, restore, and error paths.
- **Backup Health & Recovery Checklist UI (`F-10`)**: Added `BackupService.getBackupHealthSummary()` and Operations tab cards separating local vs off-device USB export availability/staleness, read-only ACL folder status, and recovery checklist guidance.
- **Shorter Idle-Lock Presets (`F-11`)**: Added `2 minutes` and `3 minutes` auto-lock presets to Security settings while keeping `15 minutes` default and preserving in-memory billing drafts across automatic lock/unlock.
- **Emergency DPAPI Rollback Recovery (`F-01`)**: Fixed `PRE_RESTORE` decryption during `SWAPPED` crash recovery in `electron/core/restore.ts` for both plaintext and DPAPI-encrypted safety backups, with explicit key-loss/corruption/locked-file handling.
- **DPAPI & Passphrase Backup Encryption (Phase 3A)**: Added AES-256-GCM `.mbak` protection wrapped with Windows DPAPI `safeStorage` for local backups and portable passphrase export/restore for off-device USB copies, defaulting automatic backups outside OneDrive/Documents.

### Changed & Optimized
- **Query Performance Optimization (`F-12`)**: Replaced per-medicine correlated `last_sold_at_utc` subqueries with a single pre-aggregated join, eliminated N+1 invoice outstanding subqueries in `DashboardService` via CTEs, and added padded SARGable UTC bounds in `ReportService` (reducing Year 1–5 30-day operational report medians from `1,610–1,800 ms` to `38.8–220.7 ms`).
- **Billing, Inventory & Financial Integrity (Phase 2)**: Hardened barcode `Enter` scan-to-cart debounce, saved-draft refresh race guards, credit/payment toggle reset behavior, patient keyboard navigation, moving-average purchase cost replay, supplier purchase-return free/paid splits, and proportional GST return reversals.
- **Backup & Restore Atomicity (Phase 1)**: Consolidated WAL sidecars cleanly during backup/restore staging, fixed E2E Windows handle/cleanup sequencing, and enforced chunked SHA-256 + `PRAGMA quick_check` verification before promoting any restore candidate.

## [1.2.1-base] — Initial Production Desktop Foundation
- Unified single-window React + TypeScript + Electron + SQLite (`better-sqlite3`) pharmacy desktop application replacing legacy prototypes.
- Implemented migrations `1..25`, 191 seeded catalog items (`Needs details` workflow), Schedule H/H1/X controls, A4/A5/58mm/80mm offline invoice printing, patient credit ledger with reminders, and NSIS Windows x64 packaging.
