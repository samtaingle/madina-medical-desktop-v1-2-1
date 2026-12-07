import { BrowserWindow, type WebContentsPrintOptions } from 'electron';
import { AppError } from '../core/errors';
import { isAllowedPrintWindowUrl } from '../core/runtime-security';
import type { InvoiceDetail } from './sales-service';
import type { AppSettings } from './settings-service';

const PRINT_CSP = "default-src 'none'; style-src 'unsafe-inline'; script-src 'none'; img-src 'none'; connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none';";

type InvoicePrintSettings = Pick<AppSettings,
  'invoiceHeading' | 'invoiceFooter' | 'invoicePaperSize' | 'invoiceLayout'
  | 'invoiceShowPatientPhone' | 'invoiceShowPatientAddress' | 'invoiceShowPrescriber'
  | 'invoiceShowBatchExpiry' | 'invoiceShowHsn' | 'invoiceShowMrp'
  | 'invoiceShowGstBreakup' | 'invoiceShowPaymentMethod' | 'invoiceCopies'>;

const DEFAULT_PRINT_SETTINGS: InvoicePrintSettings = {
  invoiceHeading: 'Retail Invoice',
  invoiceFooter: 'Thank you. Please check medicines and expiry before leaving the counter.',
  invoicePaperSize: 'A5',
  invoiceLayout: 'DETAILED',
  invoiceShowPatientPhone: true,
  invoiceShowPatientAddress: true,
  invoiceShowPrescriber: true,
  invoiceShowBatchExpiry: true,
  invoiceShowHsn: true,
  invoiceShowMrp: true,
  invoiceShowGstBreakup: true,
  invoiceShowPaymentMethod: true,
  invoiceCopies: 1,
};

function escapeHtml(value: string): string {
  return value.replace(/[&<>'"]/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;',
  })[character] ?? character);
}

function money(paise: number): string {
  return `₹${(paise / 100).toFixed(2)}`;
}

function rate(bps: number): string {
  return `${(bps / 100).toFixed(bps % 100 === 0 ? 0 : 2)}%`;
}

function quantity(line: InvoiceDetail['lines'][number]): string {
  if (line.unitsPerPack <= 1) return `${line.quantityBase} ${escapeHtml(line.baseUnit)}`;
  const packs = Math.floor(line.quantityBase / line.unitsPerPack);
  const loose = line.quantityBase % line.unitsPerPack;
  return loose
    ? `${packs} ${escapeHtml(line.packLabel)} + ${loose} ${escapeHtml(line.baseUnit)}`
    : `${packs} ${escapeHtml(line.packLabel)}`;
}

export function renderInvoiceHtml(invoice: InvoiceDetail, settings: InvoicePrintSettings = DEFAULT_PRINT_SETTINGS): string {
  const thermal = settings.invoicePaperSize === 'THERMAL_80' || settings.invoicePaperSize === 'THERMAL_58';
  const compact = settings.invoiceLayout === 'COMPACT' || thermal;
  const date = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short' })
    .format(new Date(invoice.createdAtUtc));
  const documentHeading = invoice.gstEnabled ? 'TAX INVOICE' : settings.invoiceHeading;
  const pageSize = settings.invoicePaperSize === 'THERMAL_80'
    ? '80mm auto'
    : settings.invoicePaperSize === 'THERMAL_58'
      ? '58mm auto'
      : settings.invoicePaperSize;
  const rows = invoice.lines.map((line, index) => {
    const ratePerPackText = `${money(line.sellingPricePaisePerPack)} / ${line.packLabel}`;
    const mrpText = line.mrpPaisePerPack > 0 ? `MRP ${money(line.mrpPaisePerPack)}` : '';
    if (compact) {
      const metadata = [
        settings.invoiceShowBatchExpiry && `Batch ${line.batchNumber} · Exp ${line.expiryDate}`,
        settings.invoiceShowMrp && mrpText,
        invoice.gstEnabled && settings.invoiceShowHsn && line.hsnCode && `HSN ${line.hsnCode}`,
        invoice.gstEnabled && settings.invoiceShowGstBreakup && `GST ${rate(line.gstBps)}`,
        line.discountPaise > 0 && `Disc −${money(line.discountPaise)}`,
      ].filter(Boolean).join(' · ');
      return `<tr><td>${index + 1}</td><td><strong>${escapeHtml(line.medicineName)}</strong>${metadata ? `<small>${escapeHtml(metadata)}</small>` : ''}<small>${quantity(line)} · Rate ${escapeHtml(ratePerPackText)}</small></td><td class="right"><strong>${money(line.lineTotalPaise)}</strong></td></tr>`;
    }
    return `<tr>
      <td>${index + 1}</td>
      <td><strong>${escapeHtml(line.medicineName)}</strong>${settings.invoiceShowBatchExpiry ? `<small>Batch ${escapeHtml(line.batchNumber)} · Exp ${escapeHtml(line.expiryDate)}</small>` : ''}</td>
      ${invoice.gstEnabled && settings.invoiceShowHsn ? `<td>${escapeHtml(line.hsnCode || '—')}</td>` : ''}
      <td>${quantity(line)}</td>
      ${settings.invoiceShowMrp ? `<td class="right">${money(line.sellingPricePaisePerPack)}${line.mrpPaisePerPack > 0 ? `<small>MRP ${money(line.mrpPaisePerPack)}</small>` : ''}</td>` : ''}
      ${invoice.gstEnabled && settings.invoiceShowGstBreakup ? `<td class="right">${money(line.taxablePaise)}<small>${rate(line.gstBps)}</small></td>` : ''}
      <td class="right"><strong>${money(line.lineTotalPaise)}</strong></td>
    </tr>`;
  }).join('');

  const taxRows = invoice.gstEnabled && settings.invoiceShowGstBreakup ? `
    <div><span>Taxable value</span><strong>${money(invoice.taxablePaise)}</strong></div>
    ${invoice.cgstPaise ? `<div><span>CGST</span><strong>${money(invoice.cgstPaise)}</strong></div>` : ''}
    ${invoice.sgstPaise ? `<div><span>SGST</span><strong>${money(invoice.sgstPaise)}</strong></div>` : ''}
    ${invoice.utgstPaise ? `<div><span>UTGST</span><strong>${money(invoice.utgstPaise)}</strong></div>` : ''}
    ${invoice.igstPaise ? `<div><span>IGST</span><strong>${money(invoice.igstPaise)}</strong></div>` : ''}
    ${invoice.cessPaise ? `<div><span>Cess</span><strong>${money(invoice.cessPaise)}</strong></div>` : ''}
  ` : (invoice.taxPaise ? `<div><span>Tax</span><strong>${money(invoice.taxPaise)}</strong></div>` : '');

  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${PRINT_CSP}"><title>${escapeHtml(invoice.invoiceNumber)}</title>
  <style>
    @page { size: ${pageSize}; margin: ${thermal ? '4mm' : '10mm'}; }
    * { box-sizing: border-box; } body { color: #142d26; font: ${thermal ? '9px' : '10.5px'}/1.42 Arial, sans-serif; margin: 0; }
    header { text-align: center; border-bottom: ${thermal ? '1px dashed' : '2px solid'} #146b50; padding-bottom: ${thermal ? '6px' : '10px'}; }
    h1 { font-size: ${thermal ? '16px' : '22px'}; margin: 0 0 2px; } header p { margin: 2px 0; color: #4c625b; }
    .heading { margin-top: 6px; font-weight: 800; letter-spacing: .12em; font-size: ${thermal ? '9px' : '10px'}; }
    .meta { display: grid; grid-template-columns: ${thermal ? '1fr' : '1fr 1fr'}; gap: 5px 18px; margin: 10px 0; }
    .meta div { display: flex; justify-content: space-between; gap: 8px; border-bottom: 1px dotted #b9c8c2; padding-bottom: 2px; }
    .meta span { color: #6f807a; } table { width: 100%; border-collapse: collapse; margin-top: 7px; }
    th { text-align: left; color: #fff; background: #146b50; padding: ${thermal ? '4px 2px' : '6px'}; font-size: ${thermal ? '7px' : '8.5px'}; }
    td { padding: ${thermal ? '5px 2px' : '7px 5px'}; border-bottom: 1px solid #dfe7e4; vertical-align: top; }
    td small { display: block; color: #6f807a; margin-top: 2px; font-size: ${thermal ? '7px' : '8px'}; } .right { text-align: right; }
    .totals { width: ${thermal ? '100%' : '50%'}; margin: 10px 0 0 auto; } .totals div { display: flex; justify-content: space-between; gap: 10px; padding: 2px 0; }
    .totals .grand { border-top: 2px solid #146b50; margin-top: 4px; padding-top: 6px; font-size: ${thermal ? '12px' : '14px'}; font-weight: bold; }
    .totals .due { color: #a34420; font-size: ${thermal ? '11px' : '12px'}; font-weight: bold; }
    .details { margin-top: 10px; padding: 7px; background: #f2f7f5; border-radius: 4px; }
    .gst-note { margin-top: 8px; color: #536b63; font-size: ${thermal ? '7px' : '8px'}; text-align: center; }
    footer { text-align: center; color: #62766f; margin-top: 13px; border-top: 1px solid #dfe7e4; padding-top: 7px; font-size: ${thermal ? '7px' : '8px'}; }
  </style></head><body>
    <header><h1>${escapeHtml(invoice.storeName)}</h1>${invoice.storeAddress ? `<p>${escapeHtml(invoice.storeAddress)}</p>` : ''}<p>${[invoice.storePhone && `Phone: ${escapeHtml(invoice.storePhone)}`, invoice.drugLicenceNumber && `DL: ${escapeHtml(invoice.drugLicenceNumber)}`].filter(Boolean).join(' · ')}</p>${invoice.gstEnabled ? `<p><strong>GSTIN: ${escapeHtml(invoice.gstin)}</strong></p>` : ''}<div class="heading">${escapeHtml(documentHeading)}</div></header>
    <section class="meta"><div><span>Invoice</span><strong>${escapeHtml(invoice.invoiceNumber)}</strong></div><div><span>Date</span><strong>${escapeHtml(date)}</strong></div><div><span>${invoice.gstEnabled ? 'Recipient' : 'Patient'}</span><strong>${escapeHtml(invoice.recipientName || invoice.patientName)}</strong></div>${settings.invoiceShowPaymentMethod ? `<div><span>Payment</span><strong>${escapeHtml(invoice.paymentMethod)}</strong></div>` : ''}${settings.invoiceShowPatientPhone && invoice.patientPhone ? `<div><span>Phone</span><strong>${escapeHtml(invoice.patientPhone)}</strong></div>` : ''}${settings.invoiceShowPatientAddress && invoice.recipientAddress ? `<div><span>Address</span><strong>${escapeHtml(invoice.recipientAddress)}</strong></div>` : ''}${invoice.recipientGstin ? `<div><span>Recipient GSTIN</span><strong>${escapeHtml(invoice.recipientGstin)}</strong></div>` : ''}${invoice.gstEnabled ? `<div><span>Place of supply</span><strong>${escapeHtml(`${invoice.placeOfSupplyStateCode} · ${invoice.placeOfSupplyStateName}`)}</strong></div>` : ''}</section>
    <table><thead><tr><th>#</th><th>Medicine</th>${!compact && invoice.gstEnabled && settings.invoiceShowHsn ? '<th>HSN</th>' : ''}${!compact ? '<th>Quantity</th>' : ''}${!compact && settings.invoiceShowMrp ? '<th class="right">Rate</th>' : ''}${!compact && invoice.gstEnabled && settings.invoiceShowGstBreakup ? '<th class="right">Taxable / GST</th>' : ''}<th class="right">Amount</th></tr></thead><tbody>${rows}</tbody></table>
    <section class="totals"><div><span>Subtotal</span><strong>${money(invoice.subtotalPaise)}</strong></div>${invoice.discountPaise ? `<div><span>Discount</span><strong>− ${money(invoice.discountPaise)}</strong></div>` : ''}${taxRows}<div class="grand"><span>${invoice.returnedPaise > 0 ? 'Original total' : 'Total'}</span><strong>${money(invoice.totalPaise)}</strong></div>${invoice.returnedPaise > 0 ? `<div><span>Sales returns</span><strong>− ${money(invoice.returnedPaise)}</strong></div><div class="grand"><span>Net total</span><strong>${money(invoice.netTotalPaise)}</strong></div>` : ''}<div><span>Amount received</span><strong>${money(invoice.amountPaidPaise)}</strong></div>${invoice.externalRefundPaise > 0 ? `<div><span>Refunded to customer</span><strong>− ${money(invoice.externalRefundPaise)}</strong></div>` : ''}${invoice.creditReductionPaise > 0 ? `<div><span>Credit adjusted</span><strong>− ${money(invoice.creditReductionPaise)}</strong></div>` : ''}${invoice.balanceDuePaise ? `<div class="due"><span>Balance due</span><strong>${money(invoice.balanceDuePaise)}</strong></div>` : ''}</section>
    ${invoice.gstEnabled ? `<div class="gst-note">${invoice.gstPriceBasis === 'INCLUSIVE' ? 'Prices are inclusive of applicable GST.' : 'Applicable GST is added to the listed price.'}</div>` : ''}
    ${((settings.invoiceShowPrescriber && invoice.prescriberName) || invoice.notes) ? `<section class="details">${settings.invoiceShowPrescriber && invoice.prescriberName ? `<div><strong>Prescriber:</strong> ${escapeHtml(invoice.prescriberName)}${invoice.prescriberAddress ? ` · ${escapeHtml(invoice.prescriberAddress)}` : ''}</div>` : ''}${invoice.notes ? `<div><strong>Note:</strong> ${escapeHtml(invoice.notes)}</div>` : ''}</section>` : ''}
    <footer>${settings.invoiceFooter ? `${escapeHtml(settings.invoiceFooter)}<br>` : ''}Computer-generated ${invoice.gstEnabled ? 'tax invoice' : 'retail invoice'}.</footer>
  </body></html>`;
}

function printPageSize(paperSize: AppSettings['invoicePaperSize']): WebContentsPrintOptions['pageSize'] {
  if (paperSize === 'THERMAL_80') return { width: 80_000, height: 200_000 };
  if (paperSize === 'THERMAL_58') return { width: 58_000, height: 200_000 };
  return paperSize;
}

export function assertPrinterAvailable(printerName: string, printers: ReadonlyArray<{ name: string }>): void {
  if (!printerName) {
    throw new AppError('PRINTER_NOT_SELECTED', 'Select an installed printer in Settings before using direct printing.');
  }
  if (!printers.some((printer) => printer.name === printerName)) {
    throw new AppError('PRINTER_UNAVAILABLE', 'The selected printer is no longer available. Choose an installed printer or use the system print dialog.');
  }
}

async function printHtml(html: string, settings: AppSettings): Promise<boolean> {
  const window = new BrowserWindow({
    width: 760,
    height: 960,
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      partition: 'temp:madina-print',
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-attach-webview', (event) => event.preventDefault());
  window.webContents.on('will-navigate', (event, targetUrl) => {
    if (!isAllowedPrintWindowUrl(targetUrl)) event.preventDefault();
  });
  window.webContents.on('will-redirect', (event, targetUrl) => {
    if (!isAllowedPrintWindowUrl(targetUrl)) event.preventDefault();
  });
  try {
    await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    if (settings.printerMode === 'DIRECT') {
      assertPrinterAvailable(settings.printerName, await window.webContents.getPrintersAsync());
    }
    return await new Promise<boolean>((resolve, reject) => {
      window.webContents.print(
        {
          silent: settings.printerMode === 'DIRECT',
          deviceName: settings.printerMode === 'DIRECT' ? settings.printerName : undefined,
          printBackground: true,
          pageSize: printPageSize(settings.invoicePaperSize),
          copies: settings.invoiceCopies,
          margins: { marginType: 'printableArea' },
        },
        (success, failureReason) => {
          if (success) resolve(true);
          else if (failureReason.toLowerCase().includes('cancel')) resolve(false);
          else reject(new Error(failureReason || 'The printer could not start.'));
        },
      );
    });
  } finally {
    if (!window.isDestroyed()) window.destroy();
  }
}

export function renderPrinterTestHtml(settings: AppSettings): string {
  const thermal = settings.invoicePaperSize === 'THERMAL_80' || settings.invoicePaperSize === 'THERMAL_58';
  const pageSize = settings.invoicePaperSize === 'THERMAL_80'
    ? '80mm auto'
    : settings.invoicePaperSize === 'THERMAL_58'
      ? '58mm auto'
      : settings.invoicePaperSize;
  const printerLabel = settings.printerMode === 'DIRECT'
    ? settings.printerName
    : 'Selected in the Windows print dialog';
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${PRINT_CSP}"><title>Madina Medical printer test</title>
  <style>
    @page { size: ${pageSize}; margin: ${thermal ? '4mm' : '10mm'}; }
    * { box-sizing: border-box; } body { margin: 0; color: #142d26; font: ${thermal ? '9px' : '11px'}/1.45 Arial, sans-serif; }
    header { text-align: center; padding-bottom: 8px; border-bottom: 2px solid #146b50; }
    h1 { margin: 0 0 3px; font-size: ${thermal ? '16px' : '22px'}; } p { margin: 3px 0; }
    .details { margin: 12px 0; padding: 8px; border: 1px solid #b9c8c2; }
    .rule { height: 1px; margin: 8px 0; background: #142d26; } .dashed { border-top: 1px dashed #142d26; }
    .columns { display: grid; grid-template-columns: repeat(3, 1fr); gap: 4px; margin-top: 10px; }
    .columns span { min-height: 24px; display: grid; place-items: center; border: 1px solid #142d26; }
    footer { margin-top: 14px; padding-top: 7px; border-top: 1px dashed #142d26; text-align: center; }
  </style></head><body>
    <header><h1>${escapeHtml(settings.storeName || 'Madina Medical')}</h1><p>PRINTER CALIBRATION TEST</p></header>
    <section class="details"><strong>Paper:</strong> ${escapeHtml(settings.invoicePaperSize.replace('_', ' '))}<br><strong>Layout:</strong> ${escapeHtml(settings.invoiceLayout)}<br><strong>Printer:</strong> ${escapeHtml(printerLabel || 'Not selected')}</section>
    <p>The text and both edges of every box should be clear and fully visible.</p><div class="rule"></div><div class="dashed"></div>
    <div class="columns"><span>LEFT</span><span>CENTRE</span><span>RIGHT</span></div>
    <footer>Madina Medical · printer setup check<br>${new Date().toISOString()}</footer>
  </body></html>`;
}

export async function printInvoice(invoice: InvoiceDetail, settings: AppSettings): Promise<void> {
  await printHtml(renderInvoiceHtml(invoice, settings), settings);
}

export async function printTestPage(settings: AppSettings): Promise<boolean> {
  return printHtml(renderPrinterTestHtml(settings), settings);
}
