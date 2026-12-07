import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownUp, CircleAlert, PackageCheck, PackageMinus, RotateCcw, Search, ShieldAlert, SlidersHorizontal } from 'lucide-react';
import { Modal } from '../components/Modal';
import { formatDate, formatStock, rupeesFromPaise, unwrap } from '../lib';
import type { AdjustmentBatch, ReturnableInvoice, SaleListItem, SalesReturn, StockAdjustment } from '../types';
import type { ReturnsMode } from '../routing';
import { PurchaseReturnsPanel } from './PurchaseReturnsPanel';

type Notify = (toast: { kind: 'success' | 'error'; message: string }) => void;
type ReturnDisposition = 'SALEABLE' | 'QUARANTINE';
type AdjustmentType = StockAdjustment['adjustmentType'];

const adjustmentLabels: Record<AdjustmentType, string> = {
  ADD_SALEABLE: 'Add saleable stock',
  REMOVE_SALEABLE: 'Remove saleable stock',
  QUARANTINE: 'Move saleable stock to quarantine',
  RELEASE_QUARANTINE: 'Release quarantined stock',
  DISPOSE_QUARANTINE: 'Dispose quarantined stock',
};

function wholeQuantity(value: string | undefined): number | null {
  if (!value?.trim()) return 0;
  const parsed = Number(value);
  return Number.isFinite(parsed) && Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
}

function quantityIssue(value: string | undefined, remaining: number): string {
  if (!value?.trim()) return '';
  const quantity = wholeQuantity(value);
  if (quantity === null) return 'Enter a non-negative whole number.';
  if (quantity > remaining) return `Only ${remaining} remaining; reduce the return quantity.`;
  return '';
}

function todayLocalIso(): string {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

function ReturnModal({ invoiceId, onClose, onSaved }: {
  invoiceId: number;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [invoice, setInvoice] = useState<ReturnableInvoice | null>(null);
  const [entries, setEntries] = useState<Record<number, { quantity: string; disposition: ReturnDisposition; reason: string }>>({});
  const [refundMethod, setRefundMethod] = useState<'CASH' | 'UPI' | 'CARD' | 'CREDIT' | 'OTHER'>('CASH');
  const [reason, setReason] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const requestId = useRef(crypto.randomUUID());
  const savingRef = useRef(false);

  useEffect(() => {
    setError('');
    window.madina.getReturnableInvoice(invoiceId).then((result) => {
      try {
        const loaded = unwrap(result);
        setInvoice(loaded);
        const method = loaded.refundablePaidPaise <= 0
          ? 'CREDIT'
          : ['CASH', 'UPI', 'CARD', 'OTHER'].includes(loaded.paymentMethod)
          ? loaded.paymentMethod as typeof refundMethod
          : 'OTHER';
        setRefundMethod(method);
        setEntries(Object.fromEntries(loaded.lines.map((line) => [line.id, {
          quantity: '0',
          disposition: line.expiryDate <= todayLocalIso() ? 'QUARANTINE' as const : 'SALEABLE' as const,
          reason: '',
        }])));
      } catch (cause) {
        setError((cause as Error).message);
      } finally {
        setLoading(false);
      }
    }).catch((cause) => { setError((cause as Error).message); setLoading(false); });
  }, [invoiceId]);

  const estimatedRefundPaise = useMemo(() => {
    if (!invoice) return 0;
    return invoice.lines.reduce((sum, line) => {
      const quantity = wholeQuantity(entries[line.id]?.quantity);
      if (quantity === null || quantity > line.remainingQuantityBase) return sum;
      if (quantity === 0) return sum;
      const refund = quantity === line.remainingQuantityBase
        ? line.lineTotalPaise - line.refundedPaise
        : Math.round((quantity * line.lineTotalPaise) / line.quantitySoldBase);
      return sum + refund;
    }, 0);
  }, [entries, invoice]);
  const estimatedCreditReductionPaise = Math.min(
    estimatedRefundPaise,
    invoice?.outstandingPaise ?? 0,
  );
  const estimatedExternalRefundPaise = Math.min(
    estimatedRefundPaise - estimatedCreditReductionPaise,
    invoice?.refundablePaidPaise ?? 0,
  );
  const effectiveRefundMethod = estimatedExternalRefundPaise > 0
    ? refundMethod === 'CREDIT' ? 'OTHER' : refundMethod
    : 'CREDIT';

  function updateEntry(lineId: number, patch: Partial<{ quantity: string; disposition: ReturnDisposition; reason: string }>) {
    setEntries((current) => ({ ...current, [lineId]: { ...current[lineId], ...patch } }));
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (savingRef.current) return;
    if (!invoice) return;
    const lines = [];
    for (const line of invoice.lines) {
      const entry = entries[line.id];
      const quantityBase = wholeQuantity(entry?.quantity);
      if (quantityBase === null) {
        setError(`${line.medicineName} return quantity must be a non-negative whole number.`);
        return;
      }
      if (quantityBase > line.remainingQuantityBase) {
        setError(`${line.medicineName} return quantity cannot exceed ${line.remainingQuantityBase} remaining base units.`);
        return;
      }
      if (quantityBase > 0) {
        lines.push({
          salesInvoiceLineId: line.id,
          quantityBase,
          disposition: entry?.disposition ?? 'QUARANTINE',
          reason: entry?.reason.trim() ?? '',
        });
      }
    }
    if (lines.length === 0) {
      setError('Enter a return quantity for at least one medicine.');
      return;
    }
    const normalizedReason = reason.trim();
    if (normalizedReason.length < 3) {
      setError('Enter a return reason with at least 3 characters.');
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setError('');
    try {
      unwrap(await window.madina.postSalesReturn({
        requestId: requestId.current,
        invoiceId: invoice.id,
        refundMethod: effectiveRefundMethod,
        reason: normalizedReason,
        lines,
      }));
      onSaved();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  return (
    <Modal title="Process sales return" description="Return quantities are checked against the original immutable invoice." onClose={onClose} busy={saving} wide>
      {loading ? <div className="loading-panel">Loading returnable items…</div> : error && !invoice ? <div className="form-error"><CircleAlert size={17} />{error}</div> : invoice && (
        <form onSubmit={submit} className="form-stack" data-navigation-blocked={saving ? 'true' : undefined}>
          {error && <div className="form-error"><CircleAlert size={17} />{error}</div>}
          <div className="detail-summary-grid">
            <div><small>Original invoice</small><strong>{invoice.invoiceNumber}</strong><span>{formatDate(invoice.createdAtUtc)}</span></div>
            <div><small>Patient</small><strong>{invoice.patientName}</strong><span>{invoice.patientPhone || 'No phone recorded'}</span></div>
            <div><small>Original total</small><strong>{rupeesFromPaise(invoice.totalPaise)}</strong><span>{invoice.outstandingPaise > 0 ? `${rupeesFromPaise(invoice.outstandingPaise)} still due` : `${invoice.paymentMethod} · paid`}</span></div>
          </div>
          <div className="draft-lines return-lines"><table><thead><tr><th>Medicine / batch</th><th>Sold</th><th>Already returned</th><th>Return now</th><th>Disposition</th></tr></thead><tbody>{invoice.lines.map((line) => {
            const entry = entries[line.id];
            const expired = line.expiryDate <= todayLocalIso();
            const inputError = quantityIssue(entry?.quantity, line.remainingQuantityBase);
            const errorId = `sales-return-quantity-${line.id}-error`;
            return <tr key={line.id} className={line.remainingQuantityBase === 0 ? 'disabled-row' : ''}>
              <td><strong>{line.medicineName}</strong><small>Batch {line.batchNumber} · Exp {formatDate(line.expiryDate)}{expired ? ' · Expired' : ''}</small></td>
              <td><strong>{formatStock(line.quantitySoldBase, line.unitsPerPack, line.packLabel, line.baseUnit)}</strong></td>
              <td><strong>{line.returnedQuantityBase ? formatStock(line.returnedQuantityBase, line.unitsPerPack, line.packLabel, line.baseUnit) : '—'}</strong><small>{line.remainingQuantityBase} base units remain</small></td>
              <td><input disabled={line.remainingQuantityBase === 0} className="table-input" type="number" min="0" step="1" max={line.remainingQuantityBase} value={entry?.quantity ?? '0'} onChange={(event) => updateEntry(line.id, { quantity: event.target.value })} aria-label={`Return quantity for ${line.medicineName}`} aria-invalid={inputError ? 'true' : undefined} aria-describedby={inputError ? errorId : undefined} />{inputError && <small id={errorId} role="alert" style={{ color: '#a93642', fontWeight: 700 }}>{inputError}</small>}</td>
              <td><select disabled={line.remainingQuantityBase === 0} className="table-select" value={entry?.disposition ?? (expired ? 'QUARANTINE' : 'SALEABLE')} onChange={(event) => updateEntry(line.id, { disposition: event.target.value as ReturnDisposition })}><option value="SALEABLE" disabled={expired}>Sealed / saleable</option><option value="QUARANTINE">{expired ? 'Expired — quarantine required' : 'Damaged / quarantine'}</option></select></td>
            </tr>;
          })}</tbody></table></div>
          <div className="form-grid two">
            <label className="field"><span>{estimatedExternalRefundPaise > 0 ? 'Customer refund method *' : 'Settlement method *'}</span><select value={effectiveRefundMethod} onChange={(event) => setRefundMethod(event.target.value as typeof refundMethod)}><option value="CREDIT" disabled={estimatedExternalRefundPaise > 0}>Reduce unpaid balance (credit adjustment)</option><option value="CASH" disabled={estimatedExternalRefundPaise <= 0}>Cash refund</option><option value="UPI" disabled={estimatedExternalRefundPaise <= 0}>UPI refund</option><option value="CARD" disabled={estimatedExternalRefundPaise <= 0}>Card refund</option><option value="OTHER" disabled={estimatedExternalRefundPaise <= 0}>Other paid refund</option></select><small>{estimatedExternalRefundPaise > 0 ? `${rupeesFromPaise(estimatedExternalRefundPaise)} is paid back; ${rupeesFromPaise(estimatedCreditReductionPaise)} reduces the balance.` : 'No customer money is paid back; the return reduces the unpaid balance.'}</small></label>
            <label className="field"><span>Return reason *</span><input required minLength={3} maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Why is the customer returning these medicines?" /></label>
          </div>
          <div className="safety-note"><ShieldAlert size={17} /><span>Only unopened, pharmacist-approved stock should return to saleable inventory. Opened, damaged or doubtful packs must be quarantined.</span></div>
          <div className="purchase-total-strip"><span>Return value <strong>{rupeesFromPaise(estimatedRefundPaise)}</strong></span><span>Customer refund <strong>{rupeesFromPaise(estimatedExternalRefundPaise)}</strong></span><span className="grand">Balance reduction <strong>{rupeesFromPaise(estimatedCreditReductionPaise)}</strong></span></div>
          <div className="form-actions"><button type="button" className="secondary-button" onClick={onClose} disabled={saving}>Cancel</button><button className="primary-button" disabled={saving}>{saving ? 'Posting return…' : 'Post return'}</button></div>
        </form>
      )}
    </Modal>
  );
}

function AdjustmentModal({ batch, onClose, onSaved }: {
  batch: AdjustmentBatch;
  onClose: () => void;
  onSaved: () => void;
}) {
  const expired = batch.expiryDate <= todayLocalIso();
  const initialAdjustment: AdjustmentType = batch.saleableQuantityBase > 0
    ? 'QUARANTINE'
    : batch.quarantinedQuantityBase > 0 ? 'DISPOSE_QUARANTINE' : 'ADD_SALEABLE';
  const [adjustmentType, setAdjustmentType] = useState<AdjustmentType>(initialAdjustment);
  const [quantity, setQuantity] = useState('1');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const savingRef = useRef(false);
  const requestId = useRef(crypto.randomUUID());
  const availableAdjustmentTypes = (Object.keys(adjustmentLabels) as AdjustmentType[]).filter((value) => {
    if (expired && (value === 'ADD_SALEABLE' || value === 'RELEASE_QUARANTINE')) return false;
    if ((value === 'REMOVE_SALEABLE' || value === 'QUARANTINE') && batch.saleableQuantityBase <= 0) return false;
    if ((value === 'RELEASE_QUARANTINE' || value === 'DISPOSE_QUARANTINE') && batch.quarantinedQuantityBase <= 0) return false;
    return true;
  });
  const maximumAdjustmentQuantity = adjustmentType === 'REMOVE_SALEABLE' || adjustmentType === 'QUARANTINE'
    ? batch.saleableQuantityBase
    : adjustmentType === 'RELEASE_QUARANTINE' || adjustmentType === 'DISPOSE_QUARANTINE'
      ? batch.quarantinedQuantityBase
      : undefined;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (savingRef.current) return;
    const quantityBase = wholeQuantity(quantity);
    if (quantityBase === null || quantityBase <= 0) {
      setError('Enter a positive whole-number quantity.');
      return;
    }
    if (maximumAdjustmentQuantity !== undefined && quantityBase > maximumAdjustmentQuantity) {
      setError(`Quantity cannot exceed the available balance of ${maximumAdjustmentQuantity}.`);
      return;
    }
    const normalizedReason = reason.trim();
    if (normalizedReason.length < 3) {
      setError('Enter a correction reason with at least 3 characters.');
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setError('');
    try {
      unwrap(await window.madina.postStockAdjustment({
        requestId: requestId.current,
        batchId: batch.batchId,
        adjustmentType,
        quantityBase,
        reason: normalizedReason,
      }));
      onSaved();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  return (
    <Modal title="Stock correction" description={`${batch.medicineName} · Batch ${batch.batchNumber}`} onClose={onClose} busy={saving}>
      <form onSubmit={submit} className="form-stack" data-navigation-blocked={saving ? 'true' : undefined}>
        {error && <div className="form-error"><CircleAlert size={17} />{error}</div>}
        <div className="stock-balance-pair"><div><small>Saleable</small><strong>{formatStock(batch.saleableQuantityBase, batch.unitsPerPack, batch.packLabel, batch.baseUnit)}</strong></div><div><small>Quarantined</small><strong>{formatStock(batch.quarantinedQuantityBase, batch.unitsPerPack, batch.packLabel, batch.baseUnit)}</strong></div></div>
        <label className="field"><span>Correction action *</span><select value={adjustmentType} onChange={(event) => { const next = event.target.value as AdjustmentType; setAdjustmentType(next); const max = next === 'REMOVE_SALEABLE' || next === 'QUARANTINE' ? batch.saleableQuantityBase : next === 'RELEASE_QUARANTINE' || next === 'DISPOSE_QUARANTINE' ? batch.quarantinedQuantityBase : undefined; if (max !== undefined && Number(quantity) > max) setQuantity(String(max)); }}>{availableAdjustmentTypes.map((value) => <option key={value} value={value}>{adjustmentLabels[value]}</option>)}</select></label>
        <label className="field"><span>Quantity in {batch.baseUnit.toLowerCase()}s *</span><input required min="1" step="1" max={maximumAdjustmentQuantity} type="number" value={quantity} onChange={(event) => setQuantity(event.target.value)} /><small>{maximumAdjustmentQuantity === undefined ? 'Enter the physically verified quantity.' : `Maximum available for this action: ${maximumAdjustmentQuantity}`}</small></label>
        <label className="field"><span>Reason *</span><textarea required minLength={3} maxLength={500} rows={3} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Record the physical count, damage, expiry or authorization reason" /></label>
        <div className="safety-note"><ShieldAlert size={17} /><span>{expired ? 'This batch is expired. It can only move into quarantine, be removed, or be disposed—not returned to saleable stock.' : 'This creates an immutable adjustment and movement record. It does not edit or erase earlier transactions.'}</span></div>
        <div className="form-actions"><button type="button" className="secondary-button" onClick={onClose} disabled={saving}>Cancel</button><button className="primary-button" disabled={saving}>{saving ? 'Saving correction…' : 'Post correction'}</button></div>
      </form>
    </Modal>
  );
}

export function ReturnsPage({ notify, mode, onModeChange }: { notify: Notify; mode: ReturnsMode; onModeChange: (mode: ReturnsMode) => void }) {
  const [query, setQuery] = useState('');
  const [sales, setSales] = useState<SaleListItem[]>([]);
  const [returns, setReturns] = useState<SalesReturn[]>([]);
  const [batches, setBatches] = useState<AdjustmentBatch[]>([]);
  const [adjustments, setAdjustments] = useState<StockAdjustment[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [returningInvoiceId, setReturningInvoiceId] = useState<number | null>(null);
  const [adjustingBatch, setAdjustingBatch] = useState<AdjustmentBatch | null>(null);
  const loadSequence = useRef(0);

  const load = useCallback(async () => {
    const sequence = ++loadSequence.current;
    setLoading(true);
    setError('');
    try {
      if (mode === 'returns') {
        const [saleResult, returnResult] = await Promise.all([
          window.madina.listSales({ query, limit: 100, returnableOnly: true }),
          window.madina.listSalesReturns({ query, limit: 100 }),
        ]);
        if (loadSequence.current === sequence) {
          setSales(unwrap(saleResult));
          setReturns(unwrap(returnResult));
        }
      } else if (mode === 'adjustments') {
        const [batchResult, adjustmentResult] = await Promise.all([
          window.madina.listAdjustmentBatches({ query, limit: 250 }),
          window.madina.listStockAdjustments({ query, limit: 100 }),
        ]);
        if (loadSequence.current === sequence) {
          setBatches(unwrap(batchResult));
          setAdjustments(unwrap(adjustmentResult));
        }
      } else {
        if (loadSequence.current === sequence) setError('');
      }
      if (loadSequence.current === sequence) setError('');
    } catch (cause) {
      if (loadSequence.current === sequence) setError((cause as Error).message);
    } finally {
      if (loadSequence.current === sequence) setLoading(false);
    }
  }, [mode, query]);

  useEffect(() => {
    const timer = window.setTimeout(load, 180);
    return () => { window.clearTimeout(timer); loadSequence.current += 1; };
  }, [load]);

  return (
    <div className="page-stack">
      <section className="page-toolbar returns-toolbar">
        <div className="segmented-control" role="tablist" aria-label="Return workflow"><button role="tab" aria-selected={mode === 'returns'} className={mode === 'returns' ? 'active' : ''} onClick={() => { onModeChange('returns'); setQuery(''); }}><RotateCcw size={16} /> Sales returns</button><button role="tab" aria-selected={mode === 'purchaseReturns'} className={mode === 'purchaseReturns' ? 'active' : ''} onClick={() => { onModeChange('purchaseReturns'); setQuery(''); }}><PackageMinus size={16} /> Supplier returns</button><button role="tab" aria-selected={mode === 'adjustments'} className={mode === 'adjustments' ? 'active' : ''} onClick={() => { onModeChange('adjustments'); setQuery(''); }}><SlidersHorizontal size={16} /> Stock corrections</button></div>
        <div className="search-box"><Search size={18} /><input maxLength={100} value={query} onChange={(event) => setQuery(event.target.value)} placeholder={mode === 'returns' ? 'Find invoice, patient or return number' : mode === 'purchaseReturns' ? 'Find supplier, purchase invoice, return or credit note' : 'Find medicine, code, batch or adjustment'} /></div>
      </section>
      {error ? <section className="panel"><div className="empty-state"><div className="empty-icon"><CircleAlert size={28} /></div><h3>Could not load corrections</h3><p>{error}</p></div></section> : loading ? <section className="panel"><div className="loading-panel">Loading records…</div></section> : mode === 'returns' ? (
        <>
          <section className="panel table-panel compact-section">
            <div className="table-heading"><div><span className="eyebrow">Original invoices</span><h3>Select a sale to return</h3></div><span className="table-note">The app prevents cumulative returns above the sold quantity</span></div>
            {sales.length === 0 ? <div className="empty-state small"><div className="empty-icon"><RotateCcw size={26} /></div><h3>No matching returnable sales</h3><p>Invoices with at least one unreturned item will appear here.</p></div> : <div className="table-scroll short-table"><table><thead><tr><th>Invoice</th><th>Date</th><th>Patient</th><th>Total</th><th /></tr></thead><tbody>{sales.map((sale) => <tr key={sale.id}><td><strong className="code-text">{sale.invoiceNumber}</strong></td><td><strong>{formatDate(sale.createdAtUtc)}</strong></td><td><strong>{sale.patientName}</strong><small>{sale.patientPhone || 'No phone'}</small></td><td><strong>{rupeesFromPaise(sale.totalPaise)}</strong></td><td><button className="compact-button" onClick={() => setReturningInvoiceId(sale.id)}><RotateCcw size={15} /> Return items</button></td></tr>)}</tbody></table></div>}
          </section>
          <section className="panel table-panel compact-section">
            <div className="table-heading"><div><span className="eyebrow">Return register</span><h3>Showing {returns.length} posted return{returns.length === 1 ? '' : 's'}</h3></div></div>
            {returns.length === 0 ? <div className="empty-state small"><div className="empty-icon"><PackageCheck size={26} /></div><h3>No returns posted</h3><p>Processed sales returns will appear here.</p></div> : <div className="table-scroll short-table"><table><thead><tr><th>Return</th><th>Original invoice</th><th>Patient</th><th>Items</th><th>Disposition</th><th>Settlement</th></tr></thead><tbody>{returns.map((item) => <tr key={item.id}><td><strong className="code-text">{item.returnNumber}</strong><small>{formatDate(item.createdAtUtc)}</small></td><td><strong className="code-text">{item.invoiceNumber}</strong></td><td><strong>{item.patientName}</strong><small>{item.reason}</small></td><td><strong>{item.lineCount}</strong></td><td>{item.quarantinedQuantityBase > 0 ? <span className="status-pill low">Includes quarantine</span> : <span className="status-pill in_stock">Saleable</span>}</td><td><strong>{rupeesFromPaise(item.totalRefundPaise)} return</strong><small>{item.externalRefundPaise > 0 ? `${rupeesFromPaise(item.externalRefundPaise)} ${item.refundMethod} refund` : 'No money paid back'}{item.creditReductionPaise > 0 ? ` · ${rupeesFromPaise(item.creditReductionPaise)} balance reduction` : ''}</small></td></tr>)}</tbody></table></div>}
          </section>
        </>
      ) : mode === 'purchaseReturns' ? <PurchaseReturnsPanel query={query} notify={notify} /> : (
        <>
          <section className="panel table-panel compact-section">
            <div className="table-heading"><div><span className="eyebrow">Batch balances</span><h3>Select stock to correct</h3></div><span className="table-note">Use only after a physical check or authorized disposition decision</span></div>
            {batches.length === 0 ? <div className="empty-state small"><div className="empty-icon"><ArrowDownUp size={26} /></div><h3>No matching batches</h3><p>Receive stock before recording corrections.</p></div> : <div className="table-scroll short-table"><table><thead><tr><th>Medicine / batch</th><th>Expiry</th><th>Saleable</th><th>Quarantined</th><th /></tr></thead><tbody>{batches.map((batch) => <tr key={batch.batchId}><td><strong>{batch.medicineName}</strong><small>{batch.medicineCode} · Batch {batch.batchNumber}</small></td><td><strong>{formatDate(batch.expiryDate)}</strong></td><td><strong>{formatStock(batch.saleableQuantityBase, batch.unitsPerPack, batch.packLabel, batch.baseUnit)}</strong></td><td><strong>{batch.quarantinedQuantityBase ? formatStock(batch.quarantinedQuantityBase, batch.unitsPerPack, batch.packLabel, batch.baseUnit) : '—'}</strong></td><td><button className="compact-button" onClick={() => setAdjustingBatch(batch)}><SlidersHorizontal size={15} /> Correct</button></td></tr>)}</tbody></table></div>}
          </section>
          <section className="panel table-panel compact-section">
            <div className="table-heading"><div><span className="eyebrow">Adjustment register</span><h3>Showing {adjustments.length} correction{adjustments.length === 1 ? '' : 's'}</h3></div></div>
            {adjustments.length === 0 ? <div className="empty-state small"><div className="empty-icon"><PackageCheck size={26} /></div><h3>No stock corrections</h3><p>Audited corrections will appear here.</p></div> : <div className="table-scroll short-table"><table><thead><tr><th>Adjustment</th><th>Medicine / batch</th><th>Action</th><th>Quantity</th><th>Balances</th><th>Reason</th></tr></thead><tbody>{adjustments.map((item) => <tr key={item.id}><td><strong className="code-text">{item.adjustmentNumber}</strong><small>{formatDate(item.createdAtUtc)}</small></td><td><strong>{item.medicineName}</strong><small>Batch {item.batchNumber}</small></td><td><span className="status-pill low">{adjustmentLabels[item.adjustmentType]}</span></td><td><strong>{item.quantityBase} base units</strong></td><td><strong>{item.saleableBeforeBase} → {item.saleableAfterBase} saleable</strong><small>{item.quarantineBeforeBase} → {item.quarantineAfterBase} quarantined</small></td><td><strong>{item.reason}</strong></td></tr>)}</tbody></table></div>}
          </section>
        </>
      )}
      {returningInvoiceId !== null && <ReturnModal invoiceId={returningInvoiceId} onClose={() => setReturningInvoiceId(null)} onSaved={() => { setReturningInvoiceId(null); void load(); notify({ kind: 'success', message: 'Sales return posted and stock disposition recorded.' }); }} />}
      {adjustingBatch && <AdjustmentModal batch={adjustingBatch} onClose={() => setAdjustingBatch(null)} onSaved={() => { setAdjustingBatch(null); void load(); notify({ kind: 'success', message: 'Stock correction posted.' }); }} />}
    </div>
  );
}
