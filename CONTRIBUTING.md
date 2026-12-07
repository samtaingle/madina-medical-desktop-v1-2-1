# Contributing to Madina Medical Desktop

## Development Environment

- **Node.js:** `>= 24.0.0`
- **npm:** `>= 11.0.0`
- **Platform:** Windows 10/11 x64 recommended for full DPAPI, NTFS ACL, Electron, and NSIS installer support.

```bash
npm ci
npm run check
```

## Coding & Architecture Rules

1. **Preserve Transactional & Monetary Invariants**:
   - Store and compute all currency in integer **paise** (never floating point) and all inventory quantities in integer base units.
   - Never bypass `stock_movements` when altering physical or quarantined stock.
   - Keep posted sales invoices, credit allocations, and return reversals immutable.
2. **Never Use Live User Data in Development or Tests**:
   - Always test against temporary disposable SQLite files (`os.tmpdir()`) or isolated `--user-data-dir` profiles.
   - Do not modify existing migrations (`1..25`) or apply destructive schema changes against live data without tested forward migrations and verified backups.
3. **IPC & Electron Boundary Discipline**:
   - Validate all renderer inputs in `electron/ipc/contracts.ts` using Zod before reaching services.
   - Enforce owner-session unlock checks (`requireUnlocked()`) on every operational handler.
   - Never expose raw Node APIs or unrestricted filesystem/SQL access to the renderer.
4. **Logging & Privacy**:
   - Route operational diagnostics through `logDiagnostic(...)` so PII, PINs, passphrases, keys, and SQL queries remain redacted.
   - Never commit `.sqlite3`, `.mbak`, `.dpapi`, `.env`, `.log`, or real patient/store backups.

## Verification Checklist Before Committing

Run all verification suites cleanly before pushing:

```bash
npm run typecheck
npm test
npm run build
node scripts/e2e/run-electron-regression.mjs
```

Note: `tests/runtime-security.test.ts` includes a real Windows NTFS ACL inheritance test (`hardenWindowsDirectoryAcl` using `icacls.exe /inheritance:r`). If run inside a virtualized sandbox that strips DACL inheritance changes, execute `npm test` on normal local NTFS so the ACL assertions verify real Windows permissions.
