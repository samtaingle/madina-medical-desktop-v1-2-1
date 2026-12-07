# Madina Medical Desktop (v1.2.1)

An offline-first Windows desktop pharmacy management, billing, inventory, and patient ledger application built with **React**, **TypeScript**, **Electron**, and **SQLite** (`better-sqlite3`). Designed for reliable day-to-day counter operations in a single-owner pharmacy with zero internet requirement.

---

## Project Overview

Madina Medical provides an integrated local workspace covering medicine master management, FEFO batch dispensing, supplier purchases, sales & purchase returns, expiry tracking, patient credit ledgers, optional GST invoicing, operational/GST reporting, DPAPI-encrypted automatic local backups, portable passphrase-protected `.mbak` exports, and safe pre-restore rollback recovery.

Money values are stored and calculated strictly as integer **paise** (`INR`), and stock movements are recorded inside atomic SQLite transactions using integer base units with immutable ledger entries.

---

## Main Features

- **Counter Billing & POS (`New bill`)**: Instant barcode `Enter` scan-to-cart, FEFO batch lookup, base-unit/pack quantity editing, credit/partial payment toggles, patient outstanding balance reminders, Schedule H prescriber validation, Schedule H1 patient + prescriber enforcement, Schedule X intentional dispensing block, flat discounts, retry-safe (`requestId`) invoice posting, and financial-year unique invoice numbering (`MM/YYYY-YY/NNNNNN`).
- **Invoice & Thermal Printing (`Bill designer`)**: Offline HTML invoice rendering with strict Content-Security-Policy (`script-src 'none'`), supporting **A4**, **A5**, **80 mm thermal**, and **58 mm thermal** formats via Windows system print dialog or direct selected printer driver.
- **Medicines & Batch Stock**: 191 catalog medicines seeded initially in `Needs details` state until pack conversion and metadata are completed; batch receiving with expiry and MRP validation, moving-average purchase cost tracking, reorder alerts, and immutable `stock_movements`.
- **Purchases & Returns**: Transactional supplier purchases with paid/free packs, batch cost reconciliation, supplier purchase returns (paid + free + saleable/quarantine deductions), customer sales returns (proportional tax/discount reversal + saleable/quarantined disposition), and audited stock corrections.
- **Expiry Intelligence**: Categorized views for `EXPIRED`, `CRITICAL`, `WARNING` (30/60/90/180-day windows), `WATCH`, and `SAFE` batches with purchase-cost value at risk.
- **Patients & Credit Ledger**: Patient search, purchase/return history, dated outstanding reminders, and oldest-invoice-first credit payment receipts.
- **Reports & Dashboard**: Daily/range Operational Reports (gross/net sales, returns, purchases, collections, refunds, stock valuation, movements), GST & HSN compliance working reports, and an Overview dashboard with low-stock and expiry alerts.
- **GST Centre (Off by Default)**: Checksum-valid 15-character GSTIN enforcement, state/place-of-supply validation, inclusive/exclusive pricing, CGST/SGST/UTGST/IGST computation, and editable GST/Cess tax profiles.
- **Security & Access Control**:
  - Salted local owner PIN (`6–12` digits) with exponential temporary lockout escalation.
  - Strict Electron `contextIsolation`, sandboxed renderer, navigation blocking, and validated Zod IPC contracts (`window.madina`).
  - Automatic session lock on inactivity (`2`, `3`, `5`, `10`, `15` [default], `30`, `60` minutes), Windows sleep/suspend, and Windows lock-screen without discarding open in-memory billing drafts.
  - Read-only Windows NTFS ACL inspection (`inspectDirectoryAcl`) and explicit directory ACL hardening (`hardenWindowsDirectoryAcl`) restricting directories to the current Windows user SID, `SYSTEM`, and `Administrators`.
  - Persistent bounded diagnostic logging (`app.log`, up to `2 MiB` per file and `3` retained files) with redaction of PINs, passphrases, keys, SQL, GSTINs, and patient/billing fields.
- **Backup & Disaster Recovery**:
  - Daily and manual verified local backups written outside cloud-synced folders (Windows DPAPI `safeStorage`-wrapped AES-256-GCM `.mbak` on desktop when DPAPI is available).
  - Portable passphrase-protected `.mbak` export for USB / off-device storage.
  - Separate local vs off-device backup health status, stale warnings, and recovery guidance in Settings → Operations.
  - Atomic staged restore pipeline with `PRAGMA quick_check`, SHA-256 verification, plaintext/DPAPI `PRE_RESTORE` backup, crash marker recovery, and automatic rollback if the replacement database fails validation.

See [docs/FEATURES.md](docs/FEATURES.md) for detailed module coverage.

---

## Technology Stack

- **Frontend:** React `^18.3.1`, TypeScript `^5.7.3`, Vite `^8.3.5`, `lucide-react` `^0.475.0`
- **Desktop Runtime:** Electron `45.6.0` (Windows x64 target via `electron-builder` `^26.18.0`)
- **Database:** SQLite via `better-sqlite3` `^13.0.3` (WAL mode, foreign keys enforced, `25` versioned schema migrations)
- **Validation:** Zod `^4.6.7`
- **Testing:** Vitest `^5.0.5` (unit & integration), custom CDP Electron E2E regression suite

---

## Application Architecture

```text
electron/
  main.ts                  # Hardened Electron main process, auto-lock, startup recovery & lifecycle
  preload.ts               # Context-isolated preload exposing typed window.madina API
  core/
    backup-crypto.ts       # AES-256-GCM .mbak encryption, DPAPI key wrapping, passphrase KDF
    database.ts            # SQLite connection, WAL pragmas, migration runner
    database-validation.ts # Schema, foreign-key, and PRAGMA quick_check validation
    dates.ts               # Local/UTC calendar boundary helpers
    errors.ts              # Public structured AppError codes & diagnostic logging
    file-security.ts       # NTFS ACL inspection/hardening, cloud-sync path detection, chmod
    gst.ts                 # Checksum GSTIN validator and GST breakup calculator
    logger.ts              # Bounded rotating diagnostic logger with sensitive-field redaction
    medicine-stock-seed.ts # Initial 191-row catalog seed metadata
    migrations.ts          # 25 versioned SQLite migrations
    restore.ts             # Crash-safe restore staging, PRE_RESTORE rollback, restart handoff
    runtime-security.ts    # Renderer origin and print-window URL guards
  ipc/
    contracts.ts           # Zod request schemas & response contracts
    register-handlers.ts   # Auth-gated IPC handlers
  services/                # Modular business logic & SQLite repositories
src/
  main.tsx                 # React entry point
  App.tsx                  # Workspace navigation, Billing, Dashboard, Medicines, Patients, Sales, Settings
  pages/                   # Purchases, Suppliers, Returns, Expiry, Reports pages
  components/              # Shared Modal and PageErrorBoundary components
  types.ts                 # Shared renderer IPC types
tests/                     # 9 Vitest unit/integration suites (92 tests)
scripts/                   # Release packaging, checksums, and real-Electron E2E suite (21 scenarios)
docs/                      # Architecture, features, testing, release notes, and remediation docs
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for IPC boundaries, transaction rules, and restore state machine details.

---

## Installation & Development Setup

### Prerequisites
- **OS:** Windows 10/11 (x64 recommended; DPAPI and Windows NTFS ACL features target Windows)
- **Node.js:** `>= 24.0.0`
- **npm:** `>= 11.0.0`

### Install Dependencies
```bash
npm ci
```
> Note: `better-sqlite3` ships prebuilt Windows x64 binaries, so normal installation does not require compiling native modules.

### Run in Development Mode
```bash
npm run dev
```
Starts the Vite dev server (`127.0.0.1:5173`) alongside the compiled Electron main process (`npm run build:electron:main`). Opening port `5173` directly in a browser intentionally displays an informational desktop-runtime screen because database, backup, encryption, and printer APIs require Electron.

### Start Production Build Locally
```bash
npm start
```

---

## Build Instructions

```bash
npm run typecheck    # TypeScript checks for renderer & Electron main
npm run build        # Compile Electron main + bundle Vite frontend into dist/ and dist-electron/
npm run package:win  # Build Windows x64 NSIS installer into release/
```

Additional release helper scripts in `package.json`:
- `npm run package:source` — Generates a clean source archive excluding build outputs, logs, `.env`, and SQLite files.
- `npm run release:checksums` — Generates SHA-256 checksum manifests for release artifacts.
- `npm run package:handoff` — Prepares release handoff bundle.

---

## Testing Instructions

```bash
npm run typecheck                            # Static type verification
npm test                                     # Vitest unit & integration suite (92 tests across 9 files)
npm run check                                # typecheck + unit tests + production build
node scripts/e2e/run-electron-regression.mjs # Full compiled Electron CDP E2E regression (21 scenarios)
```

All tests run exclusively against disposable temporary SQLite databases and sandboxed Electron `--user-data-dir` directories. See [docs/TESTING.md](docs/TESTING.md) for test coverage details.

---

## Windows Desktop Application Information

- **Runtime Data Location:** `%APPDATA%\madina-medical-desktop\madina-medical.sqlite3`
- **Default Automatic Backup Location:** `%APPDATA%\madina-medical-desktop\backups` (kept outside OneDrive / Documents sync folders; legacy backups remain untouched in their original folder).
- **Diagnostic Logs:** `%APPDATA%\madina-medical-desktop\logs\app.log` (max 2 MiB/file, 3 retained files, redacted).
- **Installer Format:** NSIS x64 (`Madina-Medical-Setup-1.2.1.exe`, `appId: com.madinamedical.pharmacybilling`).

---

## Screenshots

> Add UI screenshots in `docs/screenshots/` before public distribution.

- `[Placeholder]` **Login / PIN Lock Screen** (`docs/screenshots/login.png`)
- `[Placeholder]` **Overview Dashboard** (`docs/screenshots/dashboard.png`)
- `[Placeholder]` **POS Billing & Checkout** (`docs/screenshots/billing.png`)
- `[Placeholder]` **Operations, Backup Health & Recovery Checklist** (`docs/screenshots/settings-backup.png`)

---

## Version Information

- **Current Version:** `1.2.1`
- **Stage Status:** Phase 1, Phase 2, Phase 3A, Phase 3B Stage 1 (`F-01`), and Phase 3B Stage 2 (`F-06`, `F-09`, `F-10`, `F-11`, `F-12`) completed. See [CHANGELOG.md](CHANGELOG.md) and [docs/RELEASE_NOTES_v1.2.1.md](docs/RELEASE_NOTES_v1.2.1.md).

---

## Known Limitations

- **Schedule X Dispensing:** Intentionally blocked in the billing workflow until a dedicated Schedule X register and compliance workflow is implemented.
- **Unbound Code Signing:** The current `electron-builder` NSIS build is unsigned; Windows SmartScreen prompts may appear on clean machines until an EV/OV Authenticode signing certificate is configured.
- **Database At-Rest Encryption:** Live SQLite storage relies on Windows OS/account boundaries and optional BitLocker + NTFS ACLs rather than SQLCipher (Stage 3 evaluation pending).
- **Physical Printer Calibration:** Print formats (`A4`, `A5`, `80 mm`, `58 mm`) generate formatted print HTML through Windows printer drivers; physical thermal cutter margins and paper alignment require validation on the target store printer hardware.
- **Single-Owner Local Auth:** Multi-user role accounts and live audit log export/verification are deferred beyond `v1.2.1`.

---

## Future Development Roadmap

- **Phase 3B Stage 3 (Pending Approval):**
  - Windows NTFS ACL rollout guidance / migration check for existing AppData directories and standard-user acceptance testing.
  - Physical Windows sleep/lock-screen acceptance testing and multi-PC portable `.mbak` restore drills.
  - EV/OV Windows Authenticode code signing and auto-update delivery decision.
  - Long-term database at-rest protection decision (BitLocker + NTFS ACLs vs SQLCipher) and controlled Migration 26 dry-run on database clones.
  - Dedicated Schedule X dispensing compliance register and role-based access extensions.
