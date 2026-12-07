# Madina Medical 1.2.1 — Install and Test

Release date: 5 December 2026

## Which file to use

- Install `Madina-Medical-Setup-1.2.1.exe` on a Windows x64 laptop.
- For code review, extract `Madina-Medical-Source-Review-1.2.1.zip` and open the folder inside it.
- Compare the files with `SHA256SUMS-1.2.1.txt` before installation or review.

Use 1.2.1 for acceptance testing. If upgrading an existing installation, create a verified backup in Settings before running the installer and keep your existing owner PIN.

## First installation

1. Copy the installer to the customer's Windows laptop and run it.
2. Windows may show an unknown-publisher warning because this review build is not code-signed. Continue only when the file came directly from the project owner and its SHA-256 hash matches the supplied manifest.
3. Choose the installation folder and finish setup.
4. On first installation, create the owner's 6–12 digit PIN and store it securely. On upgrade, unlock with the existing PIN.
5. Open **Settings & backup → Business** and confirm the store name, address, phone and drug-licence details.
6. Leave GST disabled until the pharmacy has a valid GSTIN and its accountant has verified the applicable HSN codes and tax rates.

## Customer acceptance test

1. Add or complete one medicine, including pack size and reorder level.
2. Add one supplier and record a purchase with a future-expiry batch.
3. Close and reopen the application; confirm the medicine, supplier, purchase and stock remain available.
4. Add a patient, close and reopen again, and confirm the patient remains available.
5. Create a paid bill, a partial-payment bill and a credit bill for the saved patient.
6. Confirm the patient's outstanding balance, reminder and later payment receipt.
7. Post one customer return and verify that stock, balance and reports update together.
8. Test the selected A4, A5, 80 mm or 58 mm layout using the customer's actual printer and Windows printer driver.
9. Create a manual backup, open the backup folder and copy a verified backup to a removable USB drive.

Schedule X sales are intentionally blocked until a dedicated compliant workflow is implemented.

## Developer verification

Requirements: Node.js 24+ and npm 11+.

```bash
npm ci
npm run check
npm audit
```

To rebuild the Windows x64 installer:

```bash
npm run package:win
npm run package:source
npm run release:checksums
npm run package:handoff
```

The application is offline-first. Opening the Vite address in a normal browser does not provide SQLite, backup or printer access; operational testing must use Electron or the installed Windows application.
