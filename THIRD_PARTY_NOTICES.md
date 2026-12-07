# Third-party research notices

Madina Medical contains original implementation code. The following open-source projects were reviewed as design references during GST workflow research; their source code and datasets are not bundled into this application.

## free-gst-billing-software

- Repository: https://github.com/iamramgarhia/free-gst-billing-software
- License: MIT
- Reviewed concepts: offline invoice flow, GSTIN validation, place of supply, CGST/SGST/UTGST/IGST separation and GST reporting.

## BillForge GST Invoice

- Repository: https://github.com/vaibhav-samdani/billforge-gst-invoice
- License: MIT
- Reviewed concepts: configurable GST invoice generation and invoice presentation.

## ERPNext

- Repository: https://github.com/frappe/erpnext
- License: GNU GPL (project license)
- Reviewed concepts only: tax templates, itemised HSN summaries, GST reports and separated print-format configuration. No ERPNext code was copied or incorporated.

## HSN datasets

No third-party HSN package or product-to-rate mapping is bundled. Medicine HSN codes and tax profiles remain empty until the store manager verifies and assigns them.
