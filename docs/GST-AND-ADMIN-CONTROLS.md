# Madina Medical GST and Admin Controls

## Deployment position

Madina Medical is an offline, single-owner pharmacy application. GST billing is disabled by default because the customer is not currently GST-registered. Blank GST fields are valid while disabled. The application does not collect, calculate, label, or print GST until the owner explicitly enables it.

Enabling GST requires all of the following:

- a checksum-valid 15-character GSTIN;
- a business state matching the first two GSTIN digits;
- the GST-registered legal name;
- the pharmacy address;
- a valid default place of supply;
- a verified HSN code and tax profile on every medicine being billed.

## Owner admin panel

The admin panel is divided into five task-focused areas:

1. **Business** — store identity, address, phone, drug licence, financial-year invoice prefix and currency.
2. **Bill designer** — A4, A5, 80 mm or 58 mm paper; detailed or compact layout; copies; footer; visible invoice fields; live preview.
3. **GST centre** — GST activation, legal identity, GSTIN, state, place of supply, inclusive/exclusive pricing and editable tax profiles.
4. **Operations** — expiry warning window, optional mandatory-patient policy, backup retention, verified backup and safe restore.
5. **Security** — local owner PIN change.

Stock below zero, sale of expired stock and editing posted invoices are intentionally not configurable. These controls protect inventory integrity. Corrections use audited sales returns, supplier returns and stock adjustments.

## GST calculation model

Amounts are stored and calculated as integer paise. Floating-point currency values are not used.

- **Inclusive prices:** taxable value is extracted from the selling price after discount. This is the recommended pharmacy retail mode because it avoids adding GST above an MRP-inclusive selling price.
- **Exclusive prices:** GST and cess are added after the discount. The final pack price is blocked if it exceeds recorded MRP.
- **Same state:** GST is split between CGST and SGST.
- **Same Union Territory without legislature:** GST is split between CGST and UTGST.
- **Different state:** the whole GST amount is recorded as IGST.
- **Returns:** taxable value and every tax component are reversed proportionally. The last partial return receives the rounding remainder so a full return exactly reverses the original line.

Each posted invoice stores immutable snapshots of the GST status, seller GSTIN and legal name, seller state, recipient details, place of supply, price basis, HSN, tax category, rate, taxable value and tax components.

## Seeded data policy

The application seeds editable calculation profiles for 0%, 5%, 12%, 18%, 28%, exempt, nil-rated and non-GST supplies, plus the current Indian GST state/territory code list used for validation and place-of-supply selection.

No medicine was automatically assigned an HSN code or GST rate. Product classification and rates can change and must be verified by the pharmacy’s accountant or GST professional before activation. This prevents an unverified open-source dataset from silently becoming tax advice.

## Invoice behaviour

Non-GST bills use the owner’s selected heading. GST-enabled bills are labelled **TAX INVOICE** and can show:

- supplier identity, address, phone, drug licence and GSTIN;
- financial-year-unique invoice number and issue date/time;
- recipient name, address and GSTIN when supplied;
- place of supply and state code;
- medicine, HSN, batch, expiry, quantity and rate;
- taxable value, GST rate and CGST/SGST/UTGST/IGST/cess breakup;
- discount, payment label, prescriber details, total and configured footer.

System-dialog printing remains available so the owner can select the installed printer and its driver settings. Direct mode sends the document through the specifically selected installed printer driver. The real printer model must be acceptance-tested before production rollout.

## Reports

The GST & HSN report provides date-filtered:

- output taxable value and component taxes after customer returns;
- purchase input tax and supplier-return reversal;
- net output and input tax working figures;
- net HSN/category/rate quantity, taxable value and tax-component summary.

This is a working report for reconciliation. It is not a GST portal filing client and does not submit GSTR returns.

## Research basis

- [CBIC invoice rules](https://cbic-gst.gov.in/gst-invoice-rules.html) were used for required invoice data and bill-of-supply distinctions.
- [CBIC CGST Act](https://cbic-gst.gov.in/hindi/CGST-bill-e.html) was used for the rule that an unregistered person must not collect GST and for credit-note/return principles.
- [ERPNext India GST material](https://github.com/frappe/erpnext) informed the separation of tax templates, HSN-level breakup, reports and print formats. No GPL code was copied.
- [free-gst-billing-software](https://github.com/iamramgarhia/free-gst-billing-software) and [BillForge GST Invoice](https://github.com/vaibhav-samdani/billforge-gst-invoice) were reviewed as MIT-licensed design references for offline GST workflows and validation. See `THIRD_PARTY_NOTICES.md`.

Tax law and rates can change. A GST professional should review configuration before the owner enables GST billing.
