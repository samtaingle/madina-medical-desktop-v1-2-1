import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CalendarClock, CircleAlert, Search, ShieldAlert, SlidersHorizontal } from 'lucide-react';
import { formatDate, formatStock, rupeesFromPaise, unwrap } from '../lib';
import type { ExpiryItem } from '../types';

type WindowFilter = 'EXPIRED' | '30' | '60' | '90' | '180' | 'ALL';

const windowLabels: Record<WindowFilter, string> = {
  EXPIRED: 'Expired',
  '30': 'Next 30 days',
  '60': 'Next 60 days',
  '90': 'Next 90 days',
  '180': 'Next 180 days',
  ALL: 'All dated stock',
};

function statusLabel(item: ExpiryItem): string {
  if (item.daysRemaining === 0) return 'Expires today';
  if (item.status === 'EXPIRED') return 'Expired';
  return `${item.daysRemaining} ${item.daysRemaining === 1 ? 'day' : 'days'}`;
}

export function ExpiryPage({ onOpenCorrections }: { onOpenCorrections: () => void }) {
  const [items, setItems] = useState<ExpiryItem[]>([]);
  const [query, setQuery] = useState('');
  const [windowFilter, setWindowFilter] = useState<WindowFilter>('90');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const loadSequence = useRef(0);

  const load = useCallback(async () => {
    const sequence = ++loadSequence.current;
    setLoading(true);
    setError('');
    try {
      const next = unwrap(await window.madina.listExpiry({ window: 'ALL', query }));
      if (loadSequence.current === sequence) { setItems(next); setError(''); }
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

  const visible = useMemo(() => items.filter((item) => {
    if (windowFilter === 'ALL') return true;
    if (windowFilter === 'EXPIRED') return item.daysRemaining <= 0;
    return item.daysRemaining >= 0 && item.daysRemaining <= Number(windowFilter);
  }), [items, windowFilter]);
  const counts = useMemo(() => ({
    expired: items.filter((item) => item.daysRemaining <= 0).length,
    thirty: items.filter((item) => item.daysRemaining >= 0 && item.daysRemaining <= 30).length,
    ninety: items.filter((item) => item.daysRemaining >= 0 && item.daysRemaining <= 90).length,
    quarantined: items.filter((item) => item.quarantinedQuantityBase > 0).length,
  }), [items]);
  const visibleValuePaise = visible.reduce((sum, item) => sum + item.valueAtRiskPaise, 0);

  return (
    <div className="page-stack">
      <section className="page-toolbar">
        <div className="search-box"><Search size={18} /><input maxLength={100} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search medicine, batch, supplier or code" /></div>
        <div className="toolbar-actions"><select value={windowFilter} onChange={(event) => setWindowFilter(event.target.value as WindowFilter)}>{Object.entries(windowLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select><button className="secondary-button" onClick={onOpenCorrections}><SlidersHorizontal size={16} /> Stock corrections</button></div>
      </section>
      <section className="expiry-summary-grid">
        <article className="mini-stat danger"><span>Expired / expires today</span><strong>{counts.expired}</strong><small>Must not be sold</small></article>
        <article className="mini-stat warning"><span>Due in 30 days</span><strong>{counts.thirty}</strong><small>Immediate review</small></article>
        <article className="mini-stat watch"><span>Due in 90 days</span><strong>{counts.ninety}</strong><small>Plan sale or return</small></article>
        <article className="mini-stat purple"><span>With quarantine</span><strong>{counts.quarantined}</strong><small>Awaiting disposition</small></article>
        <article className="mini-stat blue"><span>Visible value at risk</span><strong>{rupeesFromPaise(visibleValuePaise)}</strong><small>At recorded purchase cost</small></article>
      </section>
      <section className="panel table-panel">
        <div className="table-heading"><div><span className="eyebrow">Expiry workspace</span><h3>{visible.length} batch{visible.length === 1 ? '' : 'es'} · {windowLabels[windowFilter]}</h3></div><span className="table-note">Month/year precision remains recorded; the app never invents a manufacturing date</span></div>
        {error ? <div className="empty-state"><div className="empty-icon"><CircleAlert size={28} /></div><h3>Could not load expiry records</h3><p>{error}</p></div> : loading ? <div className="loading-panel">Loading expiry intelligence…</div> : visible.length === 0 ? <div className="empty-state"><div className="empty-icon"><CalendarClock size={28} /></div><h3>No batches in this window</h3><p>Try another expiry range or search.</p></div> : <div className="table-scroll"><table><thead><tr><th>Medicine / batch</th><th>Expiry</th><th>Saleable stock</th><th>Quarantine</th><th>Source</th><th>Value at risk</th><th>Status</th></tr></thead><tbody>{visible.map((item) => <tr key={item.batchId}>
          <td><strong>{item.medicineName}</strong><small>{item.medicineCode} · Batch {item.batchNumber}{item.rackLocation ? ` · Rack ${item.rackLocation}` : ''}</small></td>
          <td><strong>{formatDate(item.expiryDate)}</strong><small>{item.expiryPrecision === 'MONTH' ? 'Month/year precision' : 'Exact date recorded'}</small></td>
          <td><strong>{formatStock(item.saleableQuantityBase, item.unitsPerPack, item.packLabel, item.baseUnit)}</strong></td>
          <td><strong>{item.quarantinedQuantityBase ? formatStock(item.quarantinedQuantityBase, item.unitsPerPack, item.packLabel, item.baseUnit) : '—'}</strong></td>
          <td><strong>{item.supplierName || 'Manual/opening stock'}</strong><small>{item.purchaseReference || 'No purchase reference'}</small></td>
          <td><strong>{rupeesFromPaise(item.valueAtRiskPaise)}</strong></td>
          <td><span className={`status-pill expiry-${item.status.toLowerCase()}`}>{statusLabel(item)}</span></td>
        </tr>)}</tbody></table></div>}
      </section>
      {counts.expired > 0 && <section className="danger-note"><ShieldAlert size={18} /><div><strong>Expired stock is blocked from billing.</strong><span>Use Stock corrections to quarantine or dispose it after physical verification and authorization.</span></div></section>}
    </div>
  );
}
