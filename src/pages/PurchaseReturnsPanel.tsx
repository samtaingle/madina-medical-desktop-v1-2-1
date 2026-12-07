import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CircleAlert, PackageCheck, PackageMinus, ShieldAlert } from 'lucide-react';
import { Modal } from '../components/Modal';
import { formatDate, formatStock, rupeesFromPaise, unwrap } from '../lib';
import type { PurchaseListItem, PurchaseReturn, ReturnablePurchase } from '../types';

type Notify = (toast: { kind: 'success' | 'error'; message: string }) => void;
type StockSource = 'SALEABLE' | 'QUARANTINE';

function wholeQuantity(value: string | undefined): number | null {
  if (!value?.trim()) return 0;
  const parsed = Number(value);
  return Number.isFinite(parsed) && Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
}

function quantityIssue(value: string | undefined, remaining: number, label: string): string {
  if (!value?.trim()) return '';
  const quantity = wholeQuantity(value);
  if (quantity === null) return 'Enter a non-negative whole number.';
  if (quantity > remaining) return `Only ${remaining} remaining for ${label} returns.`;
  return '';
}

function PurchaseReturnModal({ purchaseId, onClose, onSaved }: {
  purchaseId: number;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [purchase, setPurchase] = useState<ReturnablePurchase | null>(null);
  const [entries, setEntries] = useState<Record<number, {
    paid: string;
    free: string;
    stockSource: StockSource;
  }>>({});
  const [settlementMethod, setSettlementMethod] = useState<'CREDIT_NOTE' | 'CASH' | 'BANK' | 'OTHER'>('CREDIT_NOTE');
  const [creditNoteNumber, setCreditNoteNumber] = useState('');
  const [reason, setReason] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const requestId = useRef(crypto.randomUUID());
  const savingRef = useRef(false);

  useEffect(() => {
    window.madina.getReturnablePurchase(purchaseId).then((result) => {
      try {
        const loaded = unwrap(result);
        setPurchase(loaded);
        setEntries(Object.fromEntries(loaded.lines.map((line) => [line.id, {
          paid: '0', free: '0', stockSource: (line.saleableQuantityBase > 0 ? 'SALEABLE' : 'QUARANTINE') as StockSource,
        }])));
      } catch (cause) {
        setError((cause as Error).message);
      } finally {
        setLoading(false);
      }
    }).catch((cause) => { setError((cause as Error).message); setLoading(false); });
  }, [purchaseId]);

  const estimatedReturnPaise = useMemo(() => {
    if (!purchase) return 0;
    return purchase.lines.reduce((sum, line) => {
      const entry = entries[line.id];
      const paid = wholeQuantity(entry?.paid);
      const free = wholeQuantity(entry?.free);
      const sourceAvailable = entry?.stockSource === 'QUARANTINE'
        ? line.quarantinedQuantityBase
        : line.saleableQuantityBase;
      if (paid === null || free === null || paid > line.remainingPaidQuantityBase
        || free > line.remainingFreeQuantityBase || paid + free > sourceAvailable) return sum;
      if (paid === 0) return sum;
      const value = paid === line.remainingPaidQuantityBase
        ? line.lineTotalPaise - line.refundedPaise
        : line.purchasedQuantityBase === 0
          ? 0
          : Math.round((paid * line.lineTotalPaise) / line.purchasedQuantityBase);
      return sum + value;
    }, 0);
  }, [entries, purchase]);

  function update(lineId: number, patch: Partial<{ paid: string; free: string; stockSource: StockSource }>) {
    setEntries((current) => ({ ...current, [lineId]: { ...current[lineId], ...patch } }));
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (savingRef.current) return;
    if (!purchase) return;
    const lines = [];
    for (const line of purchase.lines) {
      const entry = entries[line.id];
      const paidQuantityBase = wholeQuantity(entry?.paid);
      const freeQuantityBase = wholeQuantity(entry?.free);
      if (paidQuantityBase === null || freeQuantityBase === null) {
        setError(`${line.medicineName} return quantities must be non-negative whole numbers.`);
        return;
      }
      if (paidQuantityBase > line.remainingPaidQuantityBase
        || freeQuantityBase > line.remainingFreeQuantityBase) {
        setError(`${line.medicineName} return quantity is greater than the remaining paid or free quantity.`);
        return;
      }
      const stockSource = entry?.stockSource ?? 'SALEABLE';
      const sourceAvailable = stockSource === 'QUARANTINE'
        ? line.quarantinedQuantityBase
        : line.saleableQuantityBase;
      if (paidQuantityBase + freeQuantityBase > sourceAvailable) {
        setError(`${line.medicineName} return quantity is greater than the selected stock source balance.`);
        return;
      }
      if (paidQuantityBase > 0 || freeQuantityBase > 0) {
        lines.push({
          purchaseInvoiceLineId: line.id,
          paidQuantityBase,
          freeQuantityBase,
          stockSource,
        });
      }
    }
    if (lines.length === 0) {
      setError('Enter a paid or free return quantity for at least one batch.');
      return;
    }
    const normalizedReason = reason.trim();
    const normalizedCreditNote = creditNoteNumber.trim();
    if (normalizedReason.length < 3) {
      setError('Enter a return reason with at least 3 characters.');
      return;
    }
    if (settlementMethod === 'CREDIT_NOTE' && !normalizedCreditNote) {
      setError('Enter the supplier credit note number.');
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setError('');
    try {
      unwrap(await window.madina.postPurchaseReturn({
        requestId: requestId.current,
        purchaseId: purchase.id,
        settlementMethod,
        supplierCreditNoteNumber: normalizedCreditNote,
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
    <Modal title="Return stock to supplier" description="Quantities and value are reconciled against the original purchase invoice." onClose={onClose} busy={saving} wide>
      {loading ? <div className="loading-panel">Loading purchase batches…</div> : error && !purchase ? <div className="form-error"><CircleAlert size={17} />{error}</div> : purchase && (
        <form onSubmit={submit} className="form-stack" data-navigation-blocked={saving ? 'true' : undefined}>
          {error && <div className="form-error"><CircleAlert size={17} />{error}</div>}
          <div className="detail-summary-grid">
            <div><small>Supplier invoice</small><strong>{purchase.supplierInvoiceNumber}</strong><span>{formatDate(purchase.invoiceDate)}</span></div>
            <div><small>Supplier</small><strong>{purchase.supplierName}</strong><span>Original purchase source</span></div>
            <div><small>Original total</small><strong>{rupeesFromPaise(purchase.totalPaise)}</strong><span>Paid returns carry proportional value</span></div>
          </div>
          <div className="draft-lines return-lines"><table><thead><tr><th>Medicine / batch</th><th>Remaining paid / free</th><th>Current stock</th><th>Paid return</th><th>Free return</th><th>Take from</th></tr></thead><tbody>{purchase.lines.map((line) => {
            const entry = entries[line.id];
            const fullyReturned = line.remainingPaidQuantityBase === 0 && line.remainingFreeQuantityBase === 0;
            const sourceAvailable = entry?.stockSource === 'QUARANTINE' ? line.quarantinedQuantityBase : line.saleableQuantityBase;
            const paidNow = wholeQuantity(entry?.paid) ?? 0;
            const freeNow = wholeQuantity(entry?.free) ?? 0;
            const paidSourceRemaining = Math.max(0, sourceAvailable - freeNow);
            const freeSourceRemaining = Math.max(0, sourceAvailable - paidNow);
            const paidError = quantityIssue(entry?.paid, line.remainingPaidQuantityBase, 'paid')
              || (paidNow > paidSourceRemaining ? `Only ${paidSourceRemaining} remaining in the selected stock source.` : '');
            const freeError = quantityIssue(entry?.free, line.remainingFreeQuantityBase, 'free')
              || (freeNow > freeSourceRemaining ? `Only ${freeSourceRemaining} remaining in the selected stock source.` : '');
            const paidErrorId = `purchase-return-paid-${line.id}-error`;
            const freeErrorId = `purchase-return-free-${line.id}-error`;
            return <tr key={line.id} className={fullyReturned ? 'disabled-row' : ''}>
              <td><strong>{line.medicineName}</strong><small>Batch {line.batchNumber}</small></td>
              <td><strong>{formatStock(line.remainingPaidQuantityBase, line.unitsPerPack, line.packLabel, line.baseUnit)}</strong><small>{line.remainingFreeQuantityBase ? `${formatStock(line.remainingFreeQuantityBase, line.unitsPerPack, line.packLabel, line.baseUnit)} free` : 'No free units remain'}</small></td>
              <td><strong>{line.saleableQuantityBase} saleable</strong><small>{line.quarantinedQuantityBase} quarantined</small></td>
              <td><input disabled={fullyReturned || sourceAvailable <= 0} className="table-input" type="number" min="0" step="1" max={Math.max(0, Math.min(line.remainingPaidQuantityBase, paidSourceRemaining))} value={entry?.paid ?? '0'} onChange={(event) => update(line.id, { paid: event.target.value })} aria-label={`Paid return quantity for ${line.medicineName}`} aria-invalid={paidError ? 'true' : undefined} aria-describedby={paidError ? paidErrorId : undefined} />{paidError && <small id={paidErrorId} role="alert" style={{ color: '#a93642', fontWeight: 700 }}>{paidError}</small>}</td>
              <td><input disabled={fullyReturned || sourceAvailable <= 0} className="table-input" type="number" min="0" step="1" max={Math.max(0, Math.min(line.remainingFreeQuantityBase, freeSourceRemaining))} value={entry?.free ?? '0'} onChange={(event) => update(line.id, { free: event.target.value })} aria-label={`Free return quantity for ${line.medicineName}`} aria-invalid={freeError ? 'true' : undefined} aria-describedby={freeError ? freeErrorId : undefined} />{freeError && <small id={freeErrorId} role="alert" style={{ color: '#a93642', fontWeight: 700 }}>{freeError}</small>}</td>
              <td><select disabled={fullyReturned} className="table-select" value={entry?.stockSource ?? (line.saleableQuantityBase > 0 ? 'SALEABLE' : 'QUARANTINE')} onChange={(event) => update(line.id, { stockSource: event.target.value as StockSource, paid: '0', free: '0' })}><option value="SALEABLE" disabled={line.saleableQuantityBase <= 0}>Saleable ({line.saleableQuantityBase})</option><option value="QUARANTINE" disabled={line.quarantinedQuantityBase <= 0}>Quarantine ({line.quarantinedQuantityBase})</option></select><small>{sourceAvailable} available from selected source</small></td>
            </tr>;
          })}</tbody></table></div>
          <div className="form-grid three">
            <label className="field"><span>Settlement *</span><select value={settlementMethod} onChange={(event) => setSettlementMethod(event.target.value as typeof settlementMethod)}><option value="CREDIT_NOTE">Supplier credit note</option><option value="CASH">Cash received</option><option value="BANK">Bank transfer</option><option value="OTHER">Other</option></select></label>
            <label className="field"><span>Supplier credit note {settlementMethod === 'CREDIT_NOTE' ? '*' : ''}</span><input required={settlementMethod === 'CREDIT_NOTE'} maxLength={100} value={creditNoteNumber} onChange={(event) => setCreditNoteNumber(event.target.value)} placeholder="Optional for non-credit settlements" /></label>
            <label className="field"><span>Reason *</span><input required minLength={3} maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Expiry, damage, recall…" /></label>
          </div>
          <div className="safety-note"><ShieldAlert size={17} /><span>Free units reduce stock but carry no supplier refund value. Quarantined units can be returned directly without first releasing them to saleable stock.</span></div>
          <div className="purchase-total-strip"><span className="grand">Estimated supplier value <strong>{rupeesFromPaise(estimatedReturnPaise)}</strong></span></div>
          <div className="form-actions"><button type="button" className="secondary-button" onClick={onClose} disabled={saving}>Cancel</button><button className="primary-button" disabled={saving}>{saving ? 'Posting supplier return…' : 'Post supplier return'}</button></div>
        </form>
      )}
    </Modal>
  );
}

export function PurchaseReturnsPanel({ query, notify }: { query: string; notify: Notify }) {
  const [purchases, setPurchases] = useState<PurchaseListItem[]>([]);
  const [returns, setReturns] = useState<PurchaseReturn[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [returningPurchaseId, setReturningPurchaseId] = useState<number | null>(null);
  const loadSequence = useRef(0);

  const load = useCallback(async () => {
    const sequence = ++loadSequence.current;
    setLoading(true);
    setError('');
    try {
      const [purchaseResult, returnResult] = await Promise.all([
        window.madina.listPurchases({ query, limit: 100 }),
        window.madina.listPurchaseReturns({ query, limit: 100 }),
      ]);
      if (loadSequence.current === sequence) {
        setPurchases(unwrap(purchaseResult));
        setReturns(unwrap(returnResult));
        setError('');
      }
    } catch (cause) {
      if (loadSequence.current === sequence) setError((cause as Error).message);
    } finally {
      if (loadSequence.current === sequence) setLoading(false);
    }
  }, [query]);

  useEffect(() => {
    const timer = window.setTimeout(load, 180);
    return () => { window.clearTimeout(timer); loadSequence.current += 1; };
  }, [load]);

  if (error) return <section className="panel"><div className="empty-state"><div className="empty-icon"><CircleAlert size={28} /></div><h3>Could not load supplier returns</h3><p>{error}</p></div></section>;
  if (loading) return <section className="panel"><div className="loading-panel">Loading supplier records…</div></section>;
  return (
    <>
      <section className="panel table-panel compact-section">
        <div className="table-heading"><div><span className="eyebrow">Original purchases</span><h3>Select a purchase to return</h3></div><span className="table-note">Paid and free quantities are protected independently</span></div>
        {purchases.length === 0 ? <div className="empty-state small"><div className="empty-icon"><PackageMinus size={26} /></div><h3>No matching purchases</h3><p>Posted supplier purchases will appear here.</p></div> : <div className="table-scroll short-table"><table><thead><tr><th>Supplier invoice</th><th>Date</th><th>Supplier</th><th>Received</th><th>Total</th><th /></tr></thead><tbody>{purchases.map((purchase) => <tr key={purchase.id}><td><strong className="code-text">{purchase.supplierInvoiceNumber}</strong></td><td><strong>{formatDate(purchase.invoiceDate)}</strong></td><td><strong>{purchase.supplierName}</strong></td><td><strong>{purchase.receivedQuantityBase} base units</strong></td><td><strong>{rupeesFromPaise(purchase.totalPaise)}</strong></td><td><button className="compact-button" onClick={() => setReturningPurchaseId(purchase.id)}><PackageMinus size={15} /> Return stock</button></td></tr>)}</tbody></table></div>}
      </section>
      <section className="panel table-panel compact-section">
        <div className="table-heading"><div><span className="eyebrow">Supplier return register</span><h3>Showing {returns.length} posted return{returns.length === 1 ? '' : 's'}</h3></div></div>
        {returns.length === 0 ? <div className="empty-state small"><div className="empty-icon"><PackageCheck size={26} /></div><h3>No supplier returns posted</h3><p>Returned purchase batches and supplier settlements will appear here.</p></div> : <div className="table-scroll short-table"><table><thead><tr><th>Return</th><th>Supplier invoice</th><th>Supplier</th><th>Quantities</th><th>Settlement</th><th>Value</th></tr></thead><tbody>{returns.map((item) => <tr key={item.id}><td><strong className="code-text">{item.returnNumber}</strong><small>{formatDate(item.createdAtUtc)}</small></td><td><strong className="code-text">{item.supplierInvoiceNumber}</strong></td><td><strong>{item.supplierName}</strong><small>{item.reason}</small></td><td><strong>{item.paidQuantityBase} paid · {item.freeQuantityBase} free</strong>{item.quarantineQuantityBase > 0 && <small>{item.quarantineQuantityBase} from quarantine</small>}</td><td><span className="status-pill low">{item.settlementMethod.replace('_', ' ')}</span><small>{item.supplierCreditNoteNumber || 'No reference'}</small></td><td><strong>{rupeesFromPaise(item.totalReturnPaise)}</strong></td></tr>)}</tbody></table></div>}
      </section>
      {returningPurchaseId !== null && <PurchaseReturnModal purchaseId={returningPurchaseId} onClose={() => setReturningPurchaseId(null)} onSaved={() => { setReturningPurchaseId(null); void load(); notify({ kind: 'success', message: 'Supplier return posted and stock deducted.' }); }} />}
    </>
  );
}
