# Testing Guide — Madina Medical Desktop (v1.2.1)

All automated tests run strictly against temporary disposable SQLite databases and isolated Electron `--user-data-dir` profiles. No test opens or modifies a live production database or historical user backup folder.

## Quick Verification Commands

```bash
npm run typecheck                            # Renderer & Electron main TypeScript checks
npm test                                     # Vitest suite (9 files, 92 tests)
npm run build                                # Production compile (dist/ + dist-electron/)
npm run check                                # typecheck + npm test + npm run build
node scripts/e2e/run-electron-regression.mjs # Full real-Electron CDP E2E regression (21 scenarios)
```

## Unit & Integration Test Suites (`tests/`)

| Test File | Tests | Scope |
|---|---|---|
| `tests/production-foundation.test.ts` | 58 | Migrations `1..25`, medicine catalog & batch rules, patient credit ledger & reminders, purchases, purchase/sales returns, moving-average cost replay, `PRE_RESTORE` crash recovery (plaintext & DPAPI), backup health (`F-10`), `2`/`3` min lock presets (`F-11`), report accuracy (`F-12`) |
| `tests/gst-foundation.test.ts` | 8 | GSTIN checksum validation, state/place-of-supply rules, inclusive/exclusive GST & Cess math, proportional return tax reversals, HSN reporting |
| `tests/runtime-security.test.ts` | 8 | Renderer origin checks, print URL guard, cloud-sync path detection, DPAPI & passphrase `.mbak` encryption, bounded redacted diagnostic logging (`F-09`), Windows NTFS ACL hardening (`F-06`) |
| `tests/ui-helpers.test.ts` | 5 | UI formatting, routing, and billing helper functions |
| `tests/architecture-contracts.test.ts` | 5 | Preload-to-IPC handler wiring, route-to-page consistency, single-implementation guarantees |
| `tests/release-contracts.test.ts` | 3 | Packaging manifests, security exclusions, and release build invariants |
| `tests/ipc-security.test.ts` | 2 | Sender frame validation, untrusted URL rejection, lock-screen `AUTH_REQUIRED` enforcement |
| `tests/invoice-rendering.test.ts` | 2 | HTML escaping, A4/A5/80mm/58mm template formatting, `script-src 'none'` CSP |
| `tests/integration-stress.test.ts` | 1 | High-volume workflow stress (60 purchases, 550 patients, 500 sales, 20 returns, valuation & `quick_check` after reopen) |

### Windows Note on NTFS ACL Tests
`tests/runtime-security.test.ts` runs `hardenWindowsDirectoryAcl()` (`icacls.exe /inheritance:r`) against an isolated temporary directory and asserts `inheritanceDisabled === true`, `currentUserHasFullControl`, `systemHasFullControl`, `administratorsHaveFullControl`, and `unexpectedPrincipals === []`. Run `npm test` on normal local NTFS (outside virtualized OS sandboxes that ignore DACL inheritance changes) so real Windows ACL behavior is exercised.

## Real Electron E2E Regression (`scripts/e2e/`)

```bash
node scripts/e2e/run-electron-regression.mjs
```

- Builds `dist/` and `dist-electron/` (pass `--skip-build` to reuse an existing build) and drives the real compiled Electron app over Chrome DevTools Protocol (`cdp-client.mjs`).
- Launches an isolated sandbox profile (`MADINA_E2E_SANDBOX` + `--user-data-dir`) via `scripts/e2e/electron-main.cjs`.
- Covers **21 end-to-end desktop scenarios** including first-run PIN setup, GST profile saves, purchase/sales/supplier returns, barcode `Enter` scan billing, draft quantity/credit controls, manual lock guard & lockout countdown across reload, backup health UI (`F-10`), `2`/`3`/`5` minute inactivity lock persistence (`F-11`), DPAPI backup creation outside OneDrive/Documents, and UI-triggered restore + Electron relaunch verification.
- Automatically deletes disposable sandbox directories on clean exit (pass `--keep` to preserve artifacts).
