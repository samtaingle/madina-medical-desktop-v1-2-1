# Customer Review Remediation — 5 December 2026

## Version 1.2.1 audit fixes

| Workflow | What changed |
| --- | --- |
| GST profiles and owner lock | Existing profiles save with the correct identifier. Save each edited profile on its row or discard pending admin changes before locking. Numeric tax fields can be cleared while editing. |
| Catalogue and patient records | The catalogue shows the current medicine name. Returning to the catalogue through Back resets the stock filter. Turning a patient reminder off clears its saved note and date. |
| Supplier receipts and returns | Paid quantities require a positive purchase rate. A free-only receipt preserves the last paid rate. Receipt movements record the current quarantine balance. Supplier credits use the purchase document. Stock leaves inventory at the batch's current weighted average cost. |
| Purchase tax | A tax-bearing purchase requires a valid supplier GSTIN and pharmacy state so its GST breakdown can be calculated. Purchase tax and eligibility for input tax credit are tracked separately. Historical invoice and supplier-credit amounts are preserved. |
| Settings and workflow validation | Invalid admin fields take the owner to the applicable section. An unavailable saved printer is labelled explicitly. Reports keep the last valid results while dates are being edited. Searches cap input at 100 characters. |
| Returns, printing and backup | Sale returns preserve the selected refund method during quantity edits and exclude fully returned invoices. In-progress operations guard dismissal and navigation. The restore chooser is attached to the pharmacy window, and a verified restore closes the database before restart. |

The upgrade reconciles historical valuation, quarantine balances and last paid rates where saved stock movements support the correction. Posted invoice totals, supplier credit amounts and historical GST components are preserved.

## Root cause

The shared project contained two unrelated applications. The browser-oriented JSX prototype used `window.api`, temporary/in-memory behaviour and a second Electron entry point, while the production TypeScript application used validated `window.madina` IPC and SQLite. The tester could therefore start or inspect the wrong application and see blank pages, temporary patients, different navigation and an obsolete bill layout.

The JavaScript prototype and its Electron/database/printer files have been deleted. The project now has one renderer (`src/main.tsx` / `src/App.tsx`), one preload (`electron/preload.ts`) and one Electron main process (`electron/main.ts`).

## Review item resolution

| Review item | Resolution |
| --- | --- |
| Purchases page blank | Verified the TypeScript page against live IPC; it now has loading, empty, error and populated states. The conflicting JSX purchases page was removed. |
| Home/navigation closes app | Navigation now uses validated in-window hash routes. Sidebar, dashboard links, F2, Back/Forward and invalid-route fallback all remain inside the single Electron window. The obsolete second main process was removed. |
| Returns page blank | Sales returns, supplier returns and stock corrections load through named IPC handlers with visible loading/error/empty states. |
| Stock page blank | The single `Medicines & stock` page loads the imported catalogue and live batch totals from SQLite. |
| Bill format incorrect | The production formatter supports A4, A5, 80 mm and 58 mm, configurable fields, GST detail, amount received and balance due. |
| Reports page blank | Operational, payment, stock, movement and GST/HSN reports were exercised after high-volume transactions. |
| Patient disappears later | Patient creation and lookup use SQLite. Creation/update/history now fetch directly by primary key instead of depending on the 500-row directory limit. Persistence is tested after closing and reopening the database. |
| Outstanding reminder | Patient profiles contain optional dated reminder details. Previous outstanding is shown during billing and in patient history; later payments now create audited receipts and reduce the oldest unpaid invoices. |
| Native Windows build failure | Normal `start`, `dev` and `test` commands no longer force `node-gyp`. The packaged dependency includes Windows x64 prebuilt SQLite binaries. `repair:native` is an exceptional developer-only command. |
| `localhost` connection issue | Vite binds on all local interfaces. Opening the renderer in a browser shows an explicit desktop-runtime message instead of a blank/crashed page. |
| Thermal printer support | 58 mm and 80 mm layouts are implemented. Admin can use the system dialog or direct printing through a selected installed Windows printer driver. Raw vendor ESC/POS is intentionally deferred until the printer model is known. |
| Nested source folder | The review archive is produced with exactly one top-level project folder containing `package.json`. |

## Credit and balance rules

- A full non-credit payment defaults to the invoice total.
- Credit defaults to zero received; partial payment accepts an explicit amount received.
- Any remaining balance requires a saved patient, preventing anonymous debt.
- Invoice payments are immutable ledger records linked to the original invoice.
- Later collections create a separate numbered receipt, are retry-safe, and cannot exceed the live outstanding balance.
- Customer returns reduce the live outstanding calculation; the balance cannot become negative.
- Printed invoices show total, amount received and balance due.
- Existing invoices are migrated as paid, so enabling this feature does not create false historical debt.

## Stress and regression evidence

The automated integration stress test posts and reads:

- 60 supplier purchase invoices;
- 550 patient records (past the 500-row directory display limit);
- 500 sales invoices;
- 20 sales returns;
- partial/credit balances and a patient reminder;
- operational reports and stock valuation;
- SQLite `quick_check` before and after closing/reopening the database.

All 74 automated tests and 19 Electron desktop scenarios passed. The desktop run used the built renderer, preload, main process and SQLite with a disposable profile. It checked edits through the screens, saved transactions through IPC, unavailable-printer handling, in-progress dismissal guards, and a verified restore through a desktop relaunch. The restore test used a controlled file selection and verified that the file chooser received the correct parent window.

The source-review ZIP can be extracted into a clean directory, installed with `npm ci`, and checked independently. The production-only dependency audit reported zero known vulnerabilities at packaging time. The full audit also flagged a moderate `glob` advisory in the developer packaging toolchain.

## Windows acceptance checklist

1. Install `Madina-Medical-Setup-1.2.1.exe` for customer testing.
2. Create the owner PIN, then close and reopen the application once.
3. Add a test patient, restart, and confirm the patient remains.
4. Complete one medicine, one supplier and one purchase before testing billing.
5. Post a paid bill, a partial bill and a credit bill; confirm balances in Patients and Sales history.
6. Post one customer return and confirm stock, balance and reports change together.
7. In Admin → Bill designer, select the actual paper width and installed printer.
8. Print at least a five-line and twenty-line bill, then confirm margins, cut position and legibility.
9. Create a manual backup and open its folder.

The installer is not code-signed, so Windows SmartScreen may warn during review. A production signing certificate should be added before wide distribution.
