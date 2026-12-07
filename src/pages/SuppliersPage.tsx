import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { Building2, CircleAlert, PencilLine, Plus, Search, Truck } from 'lucide-react';
import { Modal } from '../components/Modal';
import { rupeesFromPaise, unwrap } from '../lib';
import type { Supplier } from '../types';

type Notify = (toast: { kind: 'success' | 'error'; message: string }) => void;

const emptyForm = {
  name: '',
  drugLicenceNumber: '',
  gstin: '',
  phone: '',
  email: '',
  address: '',
};

function SupplierModal({ supplier, onClose, onSaved }: {
  supplier?: Supplier;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [form, setForm] = useState(() => supplier ? {
    name: supplier.name,
    drugLicenceNumber: supplier.drugLicenceNumber,
    gstin: supplier.gstin,
    phone: supplier.phone,
    email: supplier.email,
    address: supplier.address,
  } : emptyForm);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [error, setError] = useState('');
  const update = (key: keyof typeof form, value: string) => {
    setForm((current) => ({ ...current, [key]: value }));
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (savingRef.current) return;
    const normalizedForm = Object.fromEntries(
      Object.entries(form).map(([key, value]) => [key, value.trim()]),
    ) as typeof form;
    if (normalizedForm.name.length < 2) {
      setError('Enter a supplier name with at least 2 characters.');
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setError('');
    try {
      if (supplier) {
        unwrap(await window.madina.updateSupplier({ ...normalizedForm, supplierId: supplier.id }));
      } else {
        unwrap(await window.madina.createSupplier(normalizedForm));
      }
      onSaved();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  return (
    <Modal
      title={supplier ? 'Edit supplier' : 'Add supplier'}
      description="Only enter information shown on the supplier's verified documents. Unknown fields can stay empty."
      onClose={onClose}
      busy={saving}
      wide
    >
      <form onSubmit={submit} className="form-stack" data-navigation-blocked={saving ? 'true' : undefined}>
        {error && <div className="form-error"><CircleAlert size={17} />{error}</div>}
        <div className="form-grid two">
          <label className="field"><span>Supplier name *</span><input required minLength={2} maxLength={160} autoFocus value={form.name} onChange={(event) => update('name', event.target.value)} /></label>
          <label className="field"><span>Phone</span><input inputMode="tel" maxLength={20} value={form.phone} onChange={(event) => update('phone', event.target.value)} /></label>
          <label className="field"><span>Drug licence number</span><input maxLength={100} value={form.drugLicenceNumber} onChange={(event) => update('drugLicenceNumber', event.target.value)} /></label>
          <label className="field"><span>GSTIN</span><input maxLength={15} value={form.gstin} onChange={(event) => update('gstin', event.target.value.toUpperCase())} placeholder="Leave empty if unavailable" /></label>
          <label className="field"><span>Email</span><input type="email" maxLength={160} value={form.email} onChange={(event) => update('email', event.target.value)} /></label>
          <label className="field"><span>Address</span><textarea rows={3} maxLength={500} value={form.address} onChange={(event) => update('address', event.target.value)} /></label>
        </div>
        <div className="form-actions">
          <button type="button" className="secondary-button" onClick={onClose} disabled={saving}>Cancel</button>
          <button className="primary-button" disabled={saving}>{saving ? 'Saving…' : supplier ? 'Save changes' : 'Add supplier'}</button>
        </div>
      </form>
    </Modal>
  );
}

export function SuppliersPage({ notify }: { notify: Notify }) {
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showAdd, setShowAdd] = useState(false);
  const [editing, setEditing] = useState<Supplier | null>(null);
  const loadSequence = useRef(0);

  const load = useCallback(async () => {
    const sequence = ++loadSequence.current;
    setLoading(true);
    setError('');
    try {
      const next = unwrap(await window.madina.listSuppliers(query));
      if (loadSequence.current === sequence) { setSuppliers(next); setError(''); }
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

  return (
    <div className="page-stack">
      <section className="page-toolbar">
        <div className="search-box"><Search size={18} /><input maxLength={100} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search supplier, phone, GSTIN or licence" /></div>
        <button className="primary-button" onClick={() => setShowAdd(true)}><Plus size={18} /> Add supplier</button>
      </section>
      <section className="panel table-panel">
        <div className="table-heading">
          <div><span className="eyebrow">Supplier directory</span><h3>Showing {suppliers.length} supplier{suppliers.length === 1 ? '' : 's'}</h3></div>
          <span className="table-note">Net totals subtract posted supplier returns</span>
        </div>
        {error ? (
          <div className="empty-state"><div className="empty-icon"><CircleAlert size={28} /></div><h3>Could not load suppliers</h3><p>{error}</p></div>
        ) : loading ? (
          <div className="loading-panel">Loading suppliers…</div>
        ) : suppliers.length === 0 ? (
          <div className="empty-state"><div className="empty-icon"><Truck size={28} /></div><h3>No suppliers yet</h3><p>Add the first verified supplier before recording a purchase invoice.</p><button className="primary-button" onClick={() => setShowAdd(true)}><Plus size={18} /> Add first supplier</button></div>
        ) : (
          <div className="table-scroll"><table><thead><tr><th>Supplier</th><th>Contact</th><th>Licence / GSTIN</th><th>Purchases</th><th>Net purchased</th><th /></tr></thead><tbody>{suppliers.map((supplier) => (
            <tr key={supplier.id}>
              <td><div className="medicine-cell"><div className="medicine-avatar supplier"><Building2 size={18} /></div><div><strong>{supplier.name}</strong><small>{supplier.address || 'Address not recorded'}</small></div></div></td>
              <td><strong>{supplier.phone || '—'}</strong><small>{supplier.email || 'Email not recorded'}</small></td>
              <td><strong>{supplier.drugLicenceNumber || '—'}</strong><small>{supplier.gstin ? `GSTIN ${supplier.gstin}` : 'GSTIN not recorded'}</small></td>
              <td><strong>{supplier.purchaseCount}</strong><small>posted invoice{supplier.purchaseCount === 1 ? '' : 's'}</small></td>
              <td><strong>{rupeesFromPaise(supplier.totalPurchasesPaise)}</strong></td>
              <td><button className="compact-button" onClick={() => setEditing(supplier)}><PencilLine size={15} /> Edit</button></td>
            </tr>
          ))}</tbody></table></div>
        )}
      </section>
      {showAdd && <SupplierModal onClose={() => setShowAdd(false)} onSaved={() => { setShowAdd(false); void load(); notify({ kind: 'success', message: 'Supplier added.' }); }} />}
      {editing && <SupplierModal supplier={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void load(); notify({ kind: 'success', message: 'Supplier updated.' }); }} />}
    </div>
  );
}
