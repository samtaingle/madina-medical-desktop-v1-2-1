import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowDownUp, BadgeIndianRupee, BarChart3, Boxes, CalendarDays, CircleAlert, CreditCard, ReceiptText, RotateCcw, Truck } from 'lucide-react';
import { formatDate, formatStock, rupeesFromPaise, unwrap } from '../lib';
import type { GstReport, OperationalReport } from '../types';

type ReportTab = 'daily' | 'payments' | 'stock' | 'movements' | 'gst';

function todayLocalIso(): string {
  const now = new Date();
  const offset = now.getTimezoneOffset() * 60_000;
  return new Date(now.getTime() - offset).toISOString().slice(0, 10);
}

function monthStartIso(): string {
  const today = todayLocalIso();
  return `${today.slice(0, 8)}01`;
}

function isCompleteIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function dateRangeError(dateFrom: string, dateTo: string): string {
  if (!isCompleteIsoDate(dateFrom) || !isCompleteIsoDate(dateTo)) {
    return 'Choose complete From and To dates.';
  }
  if (dateFrom > dateTo) return 'The From date cannot be after the To date.';
  if (dateTo > todayLocalIso()) return 'Reports cannot include a future date.';
  return '';
}

function signedQuantity(value: number): string {
  if (value > 0) return `+${value}`;
  return String(value);
}

export function ReportsPage() {
  const [dateFrom, setDateFrom] = useState(monthStartIso());
  const [dateTo, setDateTo] = useState(todayLocalIso());
  const [tab, setTab] = useState<ReportTab>('daily');
  const [report, setReport] = useState<OperationalReport | null>(null);
  const [gstReport, setGstReport] = useState<GstReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const loadSequence = useRef(0);
  const rangeError = dateRangeError(dateFrom, dateTo);

  const load = useCallback(async () => {
    const sequence = ++loadSequence.current;
    setLoading(true);
    setError('');
    try {
      const [operations, gst] = await Promise.all([
        window.madina.getOperationalReport({ dateFrom, dateTo }),
        window.madina.getGstReport({ dateFrom, dateTo }),
      ]);
      if (loadSequence.current === sequence) {
        setReport(unwrap(operations));
        setGstReport(unwrap(gst));
        setError('');
      }
    } catch (cause) {
      if (loadSequence.current === sequence) setError((cause as Error).message);
    } finally {
      if (loadSequence.current === sequence) setLoading(false);
    }
  }, [dateFrom, dateTo]);

  useEffect(() => {
    if (rangeError) {
      loadSequence.current += 1;
      setLoading(false);
      return undefined;
    }
    const timer = window.setTimeout(load, 120);
    return () => { window.clearTimeout(timer); loadSequence.current += 1; };
  }, [load, rangeError]);

  return (
    <div className="page-stack">
      <section className="page-toolbar report-toolbar">
        <div className="report-date-range"><label><span>From</span><input type="date" max={dateTo || todayLocalIso()} value={dateFrom} onChange={(event) => setDateFrom(event.target.value)} /></label><label><span>To</span><input type="date" min={dateFrom || undefined} max={todayLocalIso()} value={dateTo} onChange={(event) => setDateTo(event.target.value)} /></label></div>
        <span className="table-note">All figures are derived from saved transactions; net sales are not labelled as profit.</span>
      </section>
      {(rangeError || error) && <div className="form-error" role="alert"><CircleAlert size={17} />{rangeError || error}</div>}
      {!report && loading ? <section className="panel"><div className="loading-panel">Calculating operational reports…</div></section> : !report ? <section className="panel"><div className="empty-state"><div className="empty-icon"><CircleAlert size={28} /></div><h3>{rangeError ? 'Choose a valid report period' : 'Could not build report'}</h3><p>{rangeError || error || 'No report data is available yet.'}</p></div></section> : <>
        <section className="report-summary-grid">
          <article className="report-stat"><div className="stat-icon green"><ReceiptText size={19} /></div><span>Gross sales</span><strong>{rupeesFromPaise(report.summary.grossSalesPaise)}</strong><small>{report.summary.billCount} posted bills</small></article>
          <article className="report-stat"><div className="stat-icon amber"><RotateCcw size={19} /></div><span>Sales returns</span><strong>{rupeesFromPaise(report.summary.salesReturnsPaise)}</strong><small>{report.summary.returnCount} posted returns</small></article>
          <article className="report-stat"><div className="stat-icon blue"><BadgeIndianRupee size={19} /></div><span>Net sales</span><strong>{rupeesFromPaise(report.summary.netSalesPaise)}</strong><small>Sales less customer returns</small></article>
          <article className="report-stat"><div className="stat-icon purple"><Truck size={19} /></div><span>Net purchases</span><strong>{rupeesFromPaise(report.summary.netPurchasesPaise)}</strong><small>{rupeesFromPaise(report.summary.purchaseTotalPaise)} gross · {rupeesFromPaise(report.summary.purchaseReturnsPaise)} returned</small></article>
          <article className="report-stat"><div className="stat-icon green"><Boxes size={19} /></div><span>Stock valuation</span><strong>{rupeesFromPaise(report.summary.stockValuePaise)}</strong><small>Saleable stock at batch cost</small></article>
        </section>
        <section className="report-tabs" role="tablist" aria-label="Report view"><button role="tab" aria-selected={tab === 'daily'} className={tab === 'daily' ? 'active' : ''} onClick={() => setTab('daily')}><CalendarDays size={16} /> Daily activity</button><button role="tab" aria-selected={tab === 'payments'} className={tab === 'payments' ? 'active' : ''} onClick={() => setTab('payments')}><CreditCard size={16} /> Payment labels</button><button role="tab" aria-selected={tab === 'stock'} className={tab === 'stock' ? 'active' : ''} onClick={() => setTab('stock')}><Boxes size={16} /> Stock & reorder</button><button role="tab" aria-selected={tab === 'movements'} className={tab === 'movements' ? 'active' : ''} onClick={() => setTab('movements')}><ArrowDownUp size={16} /> Stock movement</button><button role="tab" aria-selected={tab === 'gst'} className={tab === 'gst' ? 'active' : ''} onClick={() => setTab('gst')}><BadgeIndianRupee size={16} /> GST & HSN</button></section>
        <section className="panel table-panel report-table-panel" role="tabpanel">
          {tab === 'daily' && <><div className="table-heading"><div><span className="eyebrow">Daily activity</span><h3>Sales, returns and purchases by date</h3></div></div>{report.daily.length === 0 ? <div className="empty-state small"><div className="empty-icon"><BarChart3 size={26} /></div><h3>No transactions in this period</h3><p>Change the date range or begin billing.</p></div> : <div className="table-scroll"><table><thead><tr><th>Date</th><th>Bills</th><th>Gross sales</th><th>Sales returns</th><th>Net sales</th><th>Purchases</th><th>Supplier returns</th><th>Net purchases</th></tr></thead><tbody>{report.daily.map((row) => <tr key={row.date}><td><strong>{formatDate(row.date)}</strong></td><td><strong>{row.billCount}</strong></td><td><strong>{rupeesFromPaise(row.salesPaise)}</strong></td><td><strong>{rupeesFromPaise(row.returnsPaise)}</strong></td><td><strong>{rupeesFromPaise(row.netSalesPaise)}</strong></td><td><strong>{rupeesFromPaise(row.purchasePaise)}</strong></td><td><strong>{rupeesFromPaise(row.purchaseReturnsPaise)}</strong></td><td><strong>{rupeesFromPaise(row.netPurchasePaise)}</strong></td></tr>)}</tbody></table></div>}</>}
          {tab === 'payments' && <><div className="table-heading"><div><span className="eyebrow">Actual collections</span><h3>Money received and refunds by payment label</h3></div><span className="table-note">Includes later customer-due receipts; this is not bank reconciliation</span></div>{report.payments.length === 0 ? <div className="empty-state small"><div className="empty-icon"><CreditCard size={26} /></div><h3>No payment activity</h3><p>No collections or refunds were recorded in this period.</p></div> : <div className="table-scroll"><table><thead><tr><th>Method</th><th>Invoices</th><th>Collected</th><th>Refunds</th><th>Net labelled amount</th></tr></thead><tbody>{report.payments.map((row) => <tr key={row.method}><td><span className="payment-pill">{row.method}</span></td><td><strong>{row.billCount}</strong></td><td><strong>{rupeesFromPaise(row.salesPaise)}</strong></td><td><strong>{rupeesFromPaise(row.refundsPaise)}</strong></td><td><strong>{rupeesFromPaise(row.netPaise)}</strong></td></tr>)}</tbody></table></div>}</>}
          {tab === 'stock' && <><div className="table-heading"><div><span className="eyebrow">Stock intelligence</span><h3>Current valuation and reorder position</h3></div></div>{report.stock.length === 0 ? <div className="empty-state small"><div className="empty-icon"><Boxes size={26} /></div><h3>No completed medicines</h3><p>Complete medicine details and receive stock first.</p></div> : <div className="table-scroll"><table><thead><tr><th>Medicine</th><th>Saleable</th><th>Quarantined</th><th>Reorder level</th><th>Value</th><th>Last sold</th><th>Status</th></tr></thead><tbody>{report.stock.map((row) => <tr key={row.medicineId}><td><strong>{row.medicineName}</strong><small>{row.medicineCode}</small></td><td><strong>{formatStock(row.saleableQuantityBase, row.unitsPerPack, row.packLabel, row.baseUnit)}</strong></td><td><strong>{row.quarantinedQuantityBase ? formatStock(row.quarantinedQuantityBase, row.unitsPerPack, row.packLabel, row.baseUnit) : '—'}</strong></td><td><strong>{row.reorderLevelBase} base units</strong></td><td><strong>{rupeesFromPaise(row.stockValuePaise)}</strong></td><td><strong>{row.lastSoldAtUtc ? formatDate(row.lastSoldAtUtc) : 'Never'}</strong></td><td><span className={`status-pill ${row.status.toLowerCase()}`}>{row.status.replace('_', ' ')}</span></td></tr>)}</tbody></table></div>}</>}
          {tab === 'movements' && <><div className="table-heading"><div><span className="eyebrow">Immutable ledger</span><h3>Stock movement register</h3></div><span className="table-note">Up to 500 movements for the selected period</span></div>{report.movements.length === 0 ? <div className="empty-state small"><div className="empty-icon"><ArrowDownUp size={26} /></div><h3>No stock movements</h3><p>No stock changed in this period.</p></div> : <div className="table-scroll"><table><thead><tr><th>Date</th><th>Medicine / batch</th><th>Movement</th><th>Saleable Δ / balance</th><th>Quarantine Δ / balance</th><th>Reference / reason</th></tr></thead><tbody>{report.movements.map((row) => <tr key={row.id}><td><strong>{formatDate(row.occurredAtUtc)}</strong></td><td><strong>{row.medicineName}</strong><small>Batch {row.batchNumber}</small></td><td><span className="status-pill in_stock">{row.movementType.replaceAll('_', ' ')}</span></td><td><strong>{signedQuantity(row.saleableDeltaBase)} / {row.saleableBalanceBase}</strong></td><td><strong>{signedQuantity(row.quarantineDeltaBase)} / {row.quarantineBalanceBase}</strong></td><td><strong>{[row.referenceType, row.referenceId].filter(Boolean).join(' #') || '—'}</strong><small>{row.reason || 'No note'}</small></td></tr>)}</tbody></table></div>}</>}
          {tab === 'gst' && gstReport && <><div className="table-heading"><div><span className="eyebrow">GST working report</span><h3>Output, input and HSN summary</h3></div><span className={`status-pill ${gstReport.gstEnabled ? 'in_stock' : 'low'}`}>{gstReport.gstEnabled ? 'GST enabled' : 'GST currently off'}</span></div><div className="gst-report-strip"><div><span>Net output tax</span><strong>{rupeesFromPaise(gstReport.summary.netOutputTaxPaise)}</strong><small>After customer returns</small></div><div><span>CGST / SGST</span><strong>{rupeesFromPaise(gstReport.summary.outputCgstPaise)} / {rupeesFromPaise(gstReport.summary.outputSgstPaise)}</strong><small>Net outward supply</small></div><div><span>IGST / UTGST</span><strong>{rupeesFromPaise(gstReport.summary.outputIgstPaise)} / {rupeesFromPaise(gstReport.summary.outputUtgstPaise)}</strong><small>Net outward supply</small></div><div><span>Net input tax</span><strong>{rupeesFromPaise(gstReport.summary.netInputTaxPaise)}</strong><small>Purchase tax after returns</small></div></div>{gstReport.hsnSummary.length === 0 ? <div className="empty-state small"><div className="empty-icon"><BadgeIndianRupee size={26} /></div><h3>No GST transactions in this period</h3><p>The report remains ready while GST billing is disabled.</p></div> : <div className="table-scroll"><table><thead><tr><th>HSN / category</th><th>Rate</th><th>Net quantity</th><th>Taxable value</th><th>CGST</th><th>SGST / UTGST</th><th>IGST</th><th>Cess</th><th>Invoice value</th></tr></thead><tbody>{gstReport.hsnSummary.map((row) => <tr key={`${row.hsnCode}-${row.taxCategory}-${row.gstBps}-${row.baseUnit}`}><td><strong>{row.hsnCode || 'Not recorded'}</strong><small>{row.taxCategory.replaceAll('_', ' ')}</small></td><td><strong>{row.gstBps / 100}%</strong></td><td><strong>{row.quantityBase} {row.baseUnit}</strong></td><td><strong>{rupeesFromPaise(row.taxablePaise)}</strong></td><td>{rupeesFromPaise(row.cgstPaise)}</td><td>{rupeesFromPaise(row.sgstPaise + row.utgstPaise)}</td><td>{rupeesFromPaise(row.igstPaise)}</td><td>{rupeesFromPaise(row.cessPaise)}</td><td><strong>{rupeesFromPaise(row.totalPaise)}</strong></td></tr>)}</tbody></table></div>}</>}
        </section>
      </>}
    </div>
  );
}
