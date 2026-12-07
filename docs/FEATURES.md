# Implemented Features — Madina Medical v1.2.1

This document summarizes the implemented functionality currently verified in Madina Medical v1.2.1.

## 1. Billing & Point of Sale (`src/App.tsx`, `electron/services/sales-service.ts`)
- Instant barcode `Enter` scan-to-cart and debounced medicine search (`FEFO` batch sorting).
- Base-unit and pack-equivalent display, quantity steppers/manual numeric editing, and draft refresh race-condition guards.
- Keyboard-navigable patient picker (`ArrowUp`/`ArrowDown`/`Enter`/`Escape`) showing outstanding credit reminders.
- Payment methods (`CASH`, `UPI`, `CARD`, `CREDIT`, `OTHER`) with automatic amount-received handling, credit balance checks (requiring a saved patient when balance due > 0), and flat discount validation.
- Schedule compliance controls:
  - **Schedule H:** Requires prescriber name.
  - **Schedule H1:** Requires saved patient, prescriber name, and prescriber address.
  - **Schedule X:** Marked restricted and intentionally blocked from billing until a dedicated register is implemented.
- Financial-year sequence numbering (`MM/YYYY-YY/NNNNNN`) and immutable posted invoice snapshots.

## 2. Offline Printing & Bill Designer (`electron/services/invoice-printing.ts`)
- Formats: **A4**, **A5**, **80 mm thermal**, and **58 mm thermal** in **Detailed** or **Compact** layouts.
- Configurable visibility flags for phone, address, prescriber, batch/expiry, HSN code, selling rate/MRP column, GST breakup, payment label, footer text, and copy count (`1–3`).
- Supports Windows system print dialog or direct printing to a selected installed printer driver with calibration test printing and strict CSP (`script-src 'none'`).

## 3. Medicines, Stock & Expiry (`electron/services/catalog-service.ts`, `src/pages/ExpiryPage.tsx`)
- 191 seeded catalog items start in `Needs details` state with zero stock until pack conversion and medicine details are completed.
- Batch receiving checks non-expired dates, MRP >= selling price, and unit consistency (locking pack conversions after stock history exists).
- Quarantine vs saleable quantity tracking, audited stock adjustments (`StockAdjustmentService`), and configurable expiry warning windows (`30`, `60`, `90`, `180`, `365` days).

## 4. Suppliers, Purchases & Returns
- **Suppliers (`src/pages/SuppliersPage.tsx`, `electron/services/supplier-service.ts`):** Duplicate-checked active supplier directory with Drug Licence and checksum-verified optional GSTIN.
- **Purchases (`src/pages/PurchasesPage.tsx`, `electron/services/purchase-service.ts`):** Supplier invoices with duplicate-number protection, paid/free quantities, optional manufacturing date, batch rack, moving-average cost calculation, and GST input-tax recording.
- **Customer Returns (`src/pages/ReturnsPage.tsx`, `electron/services/return-service.ts`):** Partial/full returns linked to original invoice lines, cumulative quantity caps, proportional GST/discount reversal, and `SALEABLE` vs `QUARANTINE` disposition.
- **Supplier Purchase Returns (`src/pages/PurchaseReturnsPanel.tsx`, `electron/services/purchase-return-service.ts`):** Linked to original purchase lines with separate paid/free quantities and saleable/quarantine deductions.

## 5. Patients & Credit Ledger (`electron/services/patient-service.ts`)
- Searchable patient directory bypassing display-cap truncation on direct lookup, create, or history queries.
- Derived purchase, return, and balance summaries with optional dated payment reminders and oldest-invoice-first credit collection receipts.

## 6. GST Centre (`electron/services/gst-service.ts`, `electron/core/gst.ts`)
- **Disabled by default** for non-GST stores; empty GST draft fields permitted until enabled.
- Activation requires checksum-valid 15-character GSTIN, matching state code, legal name, store address, and verified HSN/tax profiles on billed medicines.
- Supports `INCLUSIVE` and `EXCLUSIVE` pricing with automatic `CGST+SGST`, `CGST+UTGST`, and `IGST` calculation plus editable tax profiles.

## 7. Operational & GST Reports (`electron/services/report-service.ts`, `src/pages/ReportsPage.tsx`)
- Date-filtered operational reports covering gross/net sales, sales returns, purchases, purchase returns, payment-method collections/refunds, stock valuation, medicine `lastSoldAtUtc` & status, and stock-movement logs.
- GST & HSN working compliance summary net of returns (output taxes, input taxes, exempt/nil-rated/non-GST totals, and HSN table).

## 8. Security, Backup Health & Diagnostics
- **Owner Auth (`electron/services/auth-service.ts`):** Local salted/hashed 6–12 digit PIN, exponential attempt lockouts, inactivity auto-lock (`2`, `3`, `5`, `10`, `15`, `30`, `60` min presets), Windows sleep/lock-screen lock, and in-memory billing draft pause/resume.
- **Backups & Recovery (`electron/services/backup-service.ts`, `electron/core/restore.ts`):** Automatic local DPAPI `.mbak` backups outside OneDrive, portable passphrase `.mbak` export, separate local vs off-device health warnings, read-only ACL status check, recovery checklist, and crash-safe `PRE_RESTORE` rollback recovery.
- **Diagnostic Logging (`electron/core/logger.ts`):** Bounded rotating `app.log` (`2 MiB`, `3` files) scrubbing secrets, keys, SQL, GSTINs, and PII.
- **NTFS ACL Utility (`electron/core/file-security.ts`):** `inspectDirectoryAcl` and `hardenWindowsDirectoryAcl` tested against disposable directories under standard Windows user accounts.
