# Original Plan Coverage Audit — 3 December 2026

## Scope decision

The first brief described an Angular/Express/MySQL, multi-user pharmacy system. The later approved customer scope changed the product to a single-person, fully offline Windows application that runs only on one i5 laptop. The shipped architecture is therefore Electron + React + TypeScript + local SQLite. This is an intentional scope decision: it removes the server and internet dependency while retaining transactional pharmacy controls.

## Implemented and verified

- One active TypeScript application; the conflicting JSX prototype and obsolete Electron/database paths are removed.
- Imported medicine catalogue, editable medicine master, multiple batches, pack/base-unit conversion, barcode search, FEFO suggestions, expiry blocking, negative-stock prevention and immutable stock movements.
- Supplier profiles, transactional purchase entry, free quantities, discounts/tax metadata, duplicate protection, purchase history and supplier returns.
- Transactional POS, partial/credit billing, patient selection, Schedule H/H1 record checks, invoice numbering, retry protection and stock deduction rollback.
- Saved patient profiles, history, returns, live outstanding balances, dated reminders and audited later-payment receipts.
- Sales returns, saleable/quarantine disposition, supplier returns and reasoned stock corrections.
- A4, A5, 80 mm and 58 mm invoice layouts, saved-invoice reprinting, Windows printer selection and direct/system-dialog modes.
- GST off by default, owner-editable GST settings/profiles, GSTIN validation, state/place-of-supply logic, inclusive/exclusive calculations and HSN working reports.
- Operational reports for sales, purchases, returns, actual collections/refunds, stock valuation/reorder, expiry and stock movements.
- Owner PIN, locked IPC authorization, audit events, verified daily/manual backups and staged restore with rollback.
- In-window hash routing, Back/Forward support, invalid-route fallback, stale-response protection, bridge/handler parity tests and clean-source bootstrap tests.

## Deliberately different from the first brief

- No Angular, Express or MySQL server: the approved offline single-laptop deployment uses Electron and SQLite.
- No Admin/Pharmacist/Cashier accounts: the approved single-person deployment uses one owner PIN. Transaction and audit schemas can be extended later without rewriting history.
- Payment method remains an operational/printed label; the app does not connect to banks, UPI providers or payment gateways.

## Not claimed as complete

- Schedule X sales remain blocked until a legally reviewed, dedicated workflow is approved.
- Split-tender payments and line-level discount permissions are not enabled; the current workflow supports one payment label, amount received and a bill-level discount.
- Supplier payment allocation, full supplier ledgers, general cash/bank accounting and formal double-entry accounting are not included in the approved single-counter scope.
- CSV/Excel export and formal physical-stock-count sessions are not implemented; the app provides on-screen reports and audited stock corrections.
- Raw vendor-specific ESC/POS commands are not used. Thermal layouts print through the Windows driver; the actual printer model, margins and cutter behaviour still require physical acceptance testing.
- The installer is not code-signed, so Windows SmartScreen may warn until a signing certificate is purchased.

These exclusions are product-scope items, not blank pages or disconnected integrations. They should be scheduled only after customer approval and, where applicable, legal/accounting review.
