# Real Electron regression harness

This harness launches the application through the installed Electron runtime and drives the real renderer over Chrome DevTools Protocol. It therefore covers the production renderer bundle, context-isolated preload bridge, IPC contracts/services, and a real SQLite database without Playwright, browser mocks, or production test hooks.

Run from the project root:

```bash
node scripts/e2e/run-electron-regression.mjs
```

Useful options:

- `--skip-build` reuses the current `dist/` and `dist-electron/` output.
- `--keep` retains the disposable data directory and successful-run artifacts.

The runner creates a new OS temporary sandbox, passes its database profile through Electron's explicit `--user-data-dir` switch, and starts through the test-only `electron-main.cjs` entry. Before loading the compiled production main process, that entry sets the application path and Electron Documents path to validated locations inside `MADINA_E2E_SANDBOX`. The runner then verifies the resolved backup directory through the live IPC bridge before executing test mutations. It does not replace `HOME` or other user-profile environment variables. Failed runs are retained automatically and include `results.json`, Electron output, renderer diagnostics when present, and screenshots for failed scenarios. The wrapper is excluded from packaged application files.

Covered workflows:

- first-run owner setup and subsequent lock/unlock;
- edit/save of an existing GST profile and dirty-state clearing;
- imported-medicine completion/rename visibility;
- invalid report date edits preserving the last valid report;
- purchase modal navigation protection and purchase posting;
- sales-return posting;
- supplier-return posting and finite refund previews;
- backup creation, parented restore selection, restore staging, process relaunch, and rollback to the selected SQLite snapshot.

The restore scenario replaces the native file chooser only inside `electron-main.cjs`, returns a fixture path inside the disposable sandbox, and records whether the chooser received a live parent `BrowserWindow` with a single-file constraint. The real restore validation, staging, safety backup, restart, and startup application paths remain unchanged.

The test owns no production hooks and never uses the customer database. Do not point it at a packaged production installation. A successful direct print still requires a separate acceptance test on the customer's actual printer; automated checks cover missing-printer rejection but cannot prove paper width, margins, cutter behavior, or Windows driver output.
