import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArrowRight,
  BadgeIndianRupee,
  Building2,
  CalendarClock,
  Boxes,
  CheckCircle2,
  ChartNoAxesCombined,
  ChevronRight,
  CircleAlert,
  Clock3,
  DatabaseBackup,
  Eye,
  FileClock,
  FolderOpen,
  HeartPulse,
  KeyRound,
  LayoutDashboard,
  LockKeyhole,
  PackagePlus,
  PencilLine,
  Pill,
  Plus,
  Printer,
  ReceiptText,
  RotateCcw,
  Search,
  Settings,
  ShieldCheck,
  ShoppingCart,
  Trash2,
  Truck,
  Users,
} from 'lucide-react';
import { Modal } from './components/Modal';
import { PageErrorBoundary } from './components/PageErrorBoundary';
import { calculateGstLine, gstSupplyType } from '../electron/core/gst';
import { saveSettingsSchema, type UpdateMedicineRequest } from '../electron/ipc/contracts';
import { formatDate, formatStock, paiseFromRupees, rupeesFromPaise, UiApiError, unwrap } from './lib';
import { PurchasesPage } from './pages/PurchasesPage';
import { ExpiryPage } from './pages/ExpiryPage';
import { ReportsPage } from './pages/ReportsPage';
import { ReturnsPage } from './pages/ReturnsPage';
import { SuppliersPage } from './pages/SuppliersPage';
import { hashForPage, hashForReturnsMode, pageFromHash, returnsModeFromHash, type PageId, type ReturnsMode } from './routing';
import type { AppSettings, AuthStatus, BackupHealthSummary, BackupItem, BackupListData, DashboardSummary, GstState, GstTaxProfile, InvoiceDetail, Medicine, Patient, PatientHistory, SaleableBatch, SaleListItem } from './types';

type ToastState = { kind: 'success' | 'error'; message: string } | null;

const navItems = [
  { id: 'dashboard' as const, label: 'Overview', icon: LayoutDashboard },
  { id: 'billing' as const, label: 'New bill', icon: ShoppingCart, shortcut: 'F2' },
  { id: 'medicines' as const, label: 'Medicines & stock', icon: Boxes },
  { id: 'purchases' as const, label: 'Purchases', icon: Truck },
  { id: 'suppliers' as const, label: 'Suppliers', icon: Building2 },
  { id: 'patients' as const, label: 'Patients', icon: Users },
  { id: 'sales' as const, label: 'Sales history', icon: FileClock },
  { id: 'returns' as const, label: 'Returns & stock', icon: RotateCcw },
  { id: 'expiry' as const, label: 'Expiry', icon: CalendarClock },
  { id: 'reports' as const, label: 'Reports', icon: ChartNoAxesCombined },
  { id: 'settings' as const, label: 'Settings & backup', icon: Settings },
];

function EmptyState({ icon: Icon, title, copy, action }: {
  icon: typeof Archive;
  title: string;
  copy: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="empty-state">
      <div className="empty-icon"><Icon size={28} /></div>
      <h3>{title}</h3>
      <p>{copy}</p>
      {action}
    </div>
  );
}

function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}

function effectiveMonthEnd(month: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  if (!match) return '';
  const monthNumber = Number(match[2]);
  if (monthNumber < 1 || monthNumber > 12) return '';
  const finalDay = new Date(Date.UTC(Number(match[1]), monthNumber, 0)).getUTCDate();
  return `${match[1]}-${match[2]}-${String(finalDay).padStart(2, '0')}`;
}

function isCurrentLocalDay(isoTimestamp: string): boolean {
  const value = new Date(isoTimestamp);
  const today = new Date();
  return !Number.isNaN(value.getTime())
    && value.getFullYear() === today.getFullYear()
    && value.getMonth() === today.getMonth()
    && value.getDate() === today.getDate();
}

type MedicineFilter = 'ALL' | 'INCOMPLETE' | 'LOW' | 'OUT' | 'EXPIRING';

function DashboardPage({ onNavigate, onOpenMedicines }: { onNavigate: (page: PageId) => void; onOpenMedicines: (filter: MedicineFilter) => void }) {
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    window.madina.getDashboardSummary().then((result) => {
      try { setSummary(unwrap(result)); } catch (cause) { setError((cause as Error).message); }
    }).catch((cause) => setError((cause as Error).message));
  }, []);

  if (error) return <EmptyState icon={CircleAlert} title="Dashboard unavailable" copy={error} />;
  if (!summary) return <div className="loading-panel">Loading pharmacy overview…</div>;

  const cards = [
    { label: "Today's sales", value: rupeesFromPaise(summary.todaySalesPaise), detail: `${summary.todaySalesCount} posted bill${summary.todaySalesCount === 1 ? '' : 's'}`, icon: ReceiptText, tone: 'green' },
    { label: "Today's collections", value: rupeesFromPaise(summary.todayCollectionsPaise), detail: 'Invoice and later due payments', icon: BadgeIndianRupee, tone: 'blue' },
    { label: 'Customer outstanding', value: rupeesFromPaise(summary.outstandingPaise), detail: 'Open balance across saved patients', icon: Clock3, tone: 'amber' },
    { label: "Today's purchases", value: rupeesFromPaise(summary.todayPurchasesPaise), detail: `${summary.todayPurchaseCount} posted purchase${summary.todayPurchaseCount === 1 ? '' : 's'}`, icon: Truck, tone: 'purple' },
    { label: 'Medicines', value: summary.medicineCount, detail: `${summary.incompleteMedicineCount} need details · ${summary.batchCount} active batches`, icon: Pill, tone: 'green' },
    { label: 'Stock value', value: rupeesFromPaise(summary.stockValuePaise), detail: 'At recorded purchase cost', icon: BadgeIndianRupee, tone: 'blue' },
    { label: 'Patients', value: summary.patientCount, detail: 'Patient records on this laptop', icon: Users, tone: 'purple' },
    { label: 'Needs attention', value: summary.incompleteMedicineCount + summary.lowStockCount + summary.outOfStockCount + summary.expiringSoonCount, detail: 'Incomplete, low, out or expiring', icon: CircleAlert, tone: 'amber' },
  ];

  return (
    <div className="page-stack">
      <section className="welcome-panel">
        <div>
          <span className="eyebrow">Today at Madina Medical</span>
          <h2>Everything important, at a glance.</h2>
          <p>Inventory and patient data are stored only on this laptop. GST billing is controlled from the owner admin panel.</p>
        </div>
        <button className="primary-button" onClick={() => onNavigate('billing')}>
          <ShoppingCart size={18} /> Start a bill
        </button>
      </section>

      <section className="stat-grid">
        {cards.map(({ label, value, detail, icon: Icon, tone }) => (
          <article className="stat-card" key={label}>
            <div className={`stat-icon ${tone}`}><Icon size={20} /></div>
            <span>{label}</span>
            <strong>{value}</strong>
            <small>{detail}</small>
          </article>
        ))}
      </section>

      <section className="two-column-grid">
        <article className="panel attention-panel">
          <div className="panel-heading">
            <div><span className="eyebrow">Inventory watch</span><h3>Items needing attention</h3></div>
            <button className="text-button" onClick={() => onOpenMedicines('ALL')}>View stock <ArrowRight size={15} /></button>
          </div>
          <div className="attention-list">
            <button onClick={() => onOpenMedicines('INCOMPLETE')}><span className="dot amber" /><div><strong>{summary.incompleteMedicineCount} catalogue entries need details</strong><small>Add pack rules before receiving stock</small></div><ChevronRight size={18} /></button>
            <button onClick={() => onOpenMedicines('LOW')}><span className="dot amber" /><div><strong>{summary.lowStockCount} low-stock medicines</strong><small>At or below their reorder level</small></div><ChevronRight size={18} /></button>
            <button onClick={() => onOpenMedicines('OUT')}><span className="dot red" /><div><strong>{summary.outOfStockCount} out of stock</strong><small>No saleable quantity available</small></div><ChevronRight size={18} /></button>
            <button onClick={() => onNavigate('expiry')}><span className="dot blue" /><div><strong>{summary.expiringSoonCount} batches in the expiry warning window</strong><small>The owner controls the warning period in Operations</small></div><ChevronRight size={18} /></button>
          </div>
        </article>
        <article className="panel progress-panel">
          <div className="panel-heading"><div><span className="eyebrow">Daily safeguards</span><h3>Protected pharmacy workflow</h3></div><ShieldCheck className="success-icon" size={25} /></div>
          <ul className="check-list">
            <li><CheckCircle2 size={17} /> Bills and stock movements save together</li>
            <li><CheckCircle2 size={17} /> Expired stock is blocked from sale</li>
            <li><CheckCircle2 size={17} /> Returns and corrections keep an audit trail</li>
            <li><CheckCircle2 size={17} /> Patient balances update from posted transactions</li>
            <li><CheckCircle2 size={17} /> Daily backup status is visible in Operations</li>
            <li><CheckCircle2 size={17} /> Owner PIN protects local pharmacy records</li>
          </ul>
        </article>
      </section>
    </div>
  );
}

const initialMedicineForm = {
  name: '', genericName: '', manufacturer: '', strength: '', dosageForm: 'Tablet',
  scheduleCategory: 'GENERAL', baseUnit: 'Tablet', packLabel: 'Strip', unitsPerPack: '10',
  barcode: '', hsnCode: '', gstTaxProfileId: '', gstTaxCategory: 'UNSET', defaultGstRate: '',
  gstCessRate: '', reorderLevelBase: '20', rackLocation: '',
};

function formForMedicine(medicine?: Medicine) {
  if (!medicine) return initialMedicineForm;
  const incomplete = medicine.completionStatus === 'INCOMPLETE';
  return {
    name: medicine.name,
    genericName: medicine.genericName,
    manufacturer: medicine.manufacturer,
    strength: medicine.strength,
    dosageForm: medicine.dosageForm,
    scheduleCategory: incomplete ? '' : medicine.scheduleCategory,
    baseUnit: incomplete ? '' : medicine.baseUnit,
    packLabel: incomplete ? '' : medicine.packLabel,
    unitsPerPack: incomplete || medicine.unitsPerPack === null ? '' : String(medicine.unitsPerPack),
    barcode: medicine.barcode,
    hsnCode: medicine.hsnCode,
    gstTaxProfileId: medicine.gstTaxProfileId ? String(medicine.gstTaxProfileId) : '',
    gstTaxCategory: medicine.gstTaxCategory,
    defaultGstRate: incomplete || medicine.defaultGstBps === null || medicine.defaultGstBps === 0
      ? ''
      : String(medicine.defaultGstBps / 100),
    gstCessRate: incomplete || medicine.gstCessBps === 0 ? '' : String(medicine.gstCessBps / 100),
    reorderLevelBase: incomplete || medicine.reorderLevelBase === null
      ? ''
      : String(medicine.reorderLevelBase),
    rackLocation: medicine.rackLocation,
  };
}

function MedicineModal({ medicine, onClose, onSaved }: {
  medicine?: Medicine;
  onClose: () => void;
  onSaved: (saved: Medicine) => void;
}) {
  const [form, setForm] = useState(() => formForMedicine(medicine));
  const [gstProfiles, setGstProfiles] = useState<GstTaxProfile[]>([]);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [error, setError] = useState('');
  const update = (key: keyof typeof form, value: string) => setForm((current) => ({ ...current, [key]: value }));
  const importedIncomplete = medicine?.completionStatus === 'INCOMPLETE';
  const packStructureLocked = medicine?.hasBatchHistory === true;
  useEffect(() => { window.madina.listGstProfiles(false).then((result) => { try { setGstProfiles(unwrap(result)); } catch (cause) { setError((cause as Error).message); } }).catch((cause) => setError((cause as Error).message)); }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (savingRef.current) return;
    const { defaultGstRate, gstCessRate, ...fields } = form;
    if (fields.name.trim().length < 2) { setError('Enter a medicine name.'); return; }
    if (!fields.baseUnit.trim() || !fields.packLabel.trim()) {
      setError('Enter the pack label and base unit.');
      return;
    }
    const scheduleCategory = fields.scheduleCategory;
    if (scheduleCategory !== 'GENERAL' && scheduleCategory !== 'H' && scheduleCategory !== 'H1' && scheduleCategory !== 'X') {
      setError('Select the medicine’s drug schedule.');
      return;
    }
    savingRef.current = true;
    setSaving(true); setError('');
    try {
      const payload = {
        ...fields,
        name: fields.name.trim(),
        scheduleCategory,
        unitsPerPack: Number(form.unitsPerPack),
        gstTaxProfileId: form.gstTaxProfileId ? Number(form.gstTaxProfileId) : null,
        gstTaxCategory: form.gstTaxCategory as Medicine['gstTaxCategory'],
        defaultGstBps: defaultGstRate ? Math.round(Number(defaultGstRate) * 100) : 0,
        gstCessBps: gstCessRate ? Math.round(Number(gstCessRate) * 100) : 0,
        reorderLevelBase: form.reorderLevelBase ? Number(form.reorderLevelBase) : 0,
      } satisfies Omit<UpdateMedicineRequest, 'medicineId'>;
      const saved = medicine
        ? unwrap(await window.madina.updateMedicine({ ...payload, medicineId: medicine.id }))
        : unwrap(await window.madina.createMedicine(payload));
      onSaved(saved);
    } catch (cause) { setError((cause as Error).message); } finally { savingRef.current = false; setSaving(false); }
  }

  return (
    <Modal
      title={medicine ? (importedIncomplete ? 'Complete medicine details' : 'Edit medicine') : 'Add medicine'}
      description="Product details are saved separately from batch, expiry, pricing and quantity."
      onClose={onClose}
      busy={saving}
      wide
    >
      <form onSubmit={submit} className="form-stack">
        {error && <div className="form-error"><CircleAlert size={17} /> {error}</div>}
        {importedIncomplete && (
          <div className="safety-note">
            <ShieldCheck size={17} />
            <span>
              Imported source: {medicine?.sourceCategory || 'Uncategorised'}
              {medicine?.sourceVariant ? ` · Recorded variant: ${medicine.sourceVariant}` : ''}.
              Missing fields have intentionally been left empty.
            </span>
          </div>
        )}
        <div className="form-grid three">
          <Field label="Medicine name *"><input required value={form.name} onChange={(e) => update('name', e.target.value)} autoFocus /></Field>
          <Field label="Generic name"><input value={form.genericName} onChange={(e) => update('genericName', e.target.value)} /></Field>
          <Field label="Strength"><input value={form.strength} onChange={(e) => update('strength', e.target.value)} placeholder="e.g. 500 mg" /></Field>
          <Field label="Manufacturer"><input value={form.manufacturer} onChange={(e) => update('manufacturer', e.target.value)} /></Field>
          <Field label="Dosage form"><input value={form.dosageForm} onChange={(e) => update('dosageForm', e.target.value)} placeholder="Tablet, syrup, injection…" /></Field>
          <Field label="Drug schedule *">
            <select required value={form.scheduleCategory} onChange={(e) => update('scheduleCategory', e.target.value)}><option value="">Select schedule</option><option value="GENERAL">General / OTC</option><option value="H">Schedule H</option><option value="H1">Schedule H1</option><option value="X">Schedule X</option></select>
          </Field>
        </div>
        <div className="section-divider"><span>Pack and stock rules</span></div>
        <div className="form-grid three">
          <Field label="Pack label *" hint={packStructureLocked ? 'Locked because this medicine has batch history.' : 'How the outer pack is sold or purchased'}><input required disabled={packStructureLocked} value={form.packLabel} onChange={(e) => update('packLabel', e.target.value)} /></Field>
          <Field label="Base unit *" hint={packStructureLocked ? 'Locked to preserve stock and transaction meaning.' : 'Smallest unit you may sell'}><input required disabled={packStructureLocked} value={form.baseUnit} onChange={(e) => update('baseUnit', e.target.value)} /></Field>
          <Field label="Units per pack *" hint={packStructureLocked ? 'Create a new medicine master if the pack structure truly changed.' : undefined}><input required disabled={packStructureLocked} min="1" type="number" value={form.unitsPerPack} onChange={(e) => update('unitsPerPack', e.target.value)} /></Field>
          <Field label="Reorder level" hint="Counted in base units"><input required min="0" type="number" value={form.reorderLevelBase} onChange={(e) => update('reorderLevelBase', e.target.value)} /></Field>
          <Field label="Rack location"><input value={form.rackLocation} onChange={(e) => update('rackLocation', e.target.value)} placeholder="e.g. A-03" /></Field>
          <Field label="Barcode"><input value={form.barcode} onChange={(e) => update('barcode', e.target.value)} /></Field>
          <Field label="HSN code"><input value={form.hsnCode} onChange={(e) => update('hsnCode', e.target.value)} /></Field>
          <Field label="GST tax profile" hint="Leave unassigned until the product rate is verified"><select value={form.gstTaxProfileId} onChange={(e) => { const profile = gstProfiles.find((item) => item.id === Number(e.target.value)); setForm((current) => ({ ...current, gstTaxProfileId: e.target.value, gstTaxCategory: profile?.taxCategory ?? 'UNSET', defaultGstRate: profile ? String(profile.gstBps / 100) : '', gstCessRate: profile?.cessBps ? String(profile.cessBps / 100) : '' })); }}><option value="">Not assigned</option>{gstProfiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.name}{profile.cessBps ? ` + cess ${profile.cessBps / 100}%` : ''}</option>)}</select></Field>
          <Field label="GST category" hint={form.gstTaxProfileId ? 'Controlled by the selected profile.' : 'Use a verified profile where possible.'}><select value={form.gstTaxCategory} disabled={Boolean(form.gstTaxProfileId)} onChange={(e) => update('gstTaxCategory', e.target.value)}><option value="UNSET">Not verified</option><option value="TAXABLE">Taxable</option><option value="EXEMPT">Exempt</option><option value="NIL_RATED">Nil-rated</option><option value="NON_GST">Non-GST</option></select></Field>
          <Field label="GST rate (%)"><input min="0" max="100" step="0.01" type="number" value={form.defaultGstRate} disabled={Boolean(form.gstTaxProfileId)} onChange={(e) => update('defaultGstRate', e.target.value)} /></Field>
          <Field label="Cess rate (%)"><input min="0" max="100" step="0.01" type="number" value={form.gstCessRate} disabled={Boolean(form.gstTaxProfileId)} onChange={(e) => update('gstCessRate', e.target.value)} /></Field>
        </div>
        <div className="form-actions"><button type="button" className="secondary-button" onClick={onClose} disabled={saving}>Cancel</button><button className="primary-button" disabled={saving}>{saving ? 'Saving…' : medicine ? (importedIncomplete ? 'Complete details' : 'Save changes') : 'Add medicine'}</button></div>
      </form>
    </Modal>
  );
}

function StockModal({ medicine, onClose, onSaved }: { medicine: Medicine; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({ batchNumber: '', expiryDate: '', expiryPrecision: 'MONTH' as 'DAY' | 'MONTH', packs: '', looseUnits: '0', purchasePrice: '', sellingPrice: '', mrp: '', reason: '' });
  const [saving, setSaving] = useState(false); const [error, setError] = useState('');
  const savingRef = useRef(false);
  const requestId = useRef(crypto.randomUUID());
  const unitsPerPack = medicine.unitsPerPack ?? 1;
  const packLabel = medicine.packLabel || 'Pack';
  const baseUnit = medicine.baseUnit || 'Unit';
  const update = (key: keyof typeof form, value: string) => setForm((current) => ({ ...current, [key]: value }));
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (savingRef.current) return;
    const batchNumber = form.batchNumber.trim();
    if (!batchNumber) { setError('Enter a batch number.'); return; }
    if ([form.purchasePrice, form.sellingPrice, form.mrp].some((value) => !value.trim() || !Number.isFinite(Number(value)) || Number(value) < 0)) {
      setError('Enter valid purchase, selling and MRP prices.');
      return;
    }
    savingRef.current = true;
    setSaving(true); setError('');
    try {
      unwrap(await window.madina.receiveStock({
        requestId: requestId.current, medicineId: medicine.id, batchNumber,
        expiryDate: form.expiryDate, expiryPrecision: form.expiryPrecision,
        packs: Number(form.packs), looseUnits: Number(form.looseUnits),
        purchasePricePaisePerPack: paiseFromRupees(form.purchasePrice),
        sellingPricePaisePerPack: paiseFromRupees(form.sellingPrice),
        mrpPaisePerPack: paiseFromRupees(form.mrp), reason: form.reason,
      }));
      onSaved();
    } catch (cause) { setError((cause as Error).message); } finally { savingRef.current = false; setSaving(false); }
  }
  return (
    <Modal title="Receive stock" description={`${medicine.name} ${medicine.strength} · 1 ${packLabel.toLowerCase()} = ${unitsPerPack} ${baseUnit.toLowerCase()}`} onClose={onClose} busy={saving} wide>
      <form onSubmit={submit} className="form-stack">
        {error && <div className="form-error"><CircleAlert size={17} /> {error}</div>}
        <div className="form-grid three">
          <Field label="Batch number *"><input required value={form.batchNumber} onChange={(e) => update('batchNumber', e.target.value)} autoFocus /></Field>
          <Field label={form.expiryPrecision === 'MONTH' ? 'Expiry month *' : 'Expiry date *'} hint={form.expiryPrecision === 'MONTH' ? 'Uses the final calendar day of the printed month.' : undefined}><input required type={form.expiryPrecision === 'MONTH' ? 'month' : 'date'} value={form.expiryPrecision === 'MONTH' ? form.expiryDate.slice(0, 7) : form.expiryDate} onChange={(e) => update('expiryDate', form.expiryPrecision === 'MONTH' ? effectiveMonthEnd(e.target.value) : e.target.value)} /></Field>
          <Field label="Expiry precision"><select value={form.expiryPrecision} onChange={(e) => setForm((current) => ({ ...current, expiryPrecision: e.target.value as 'DAY' | 'MONTH', expiryDate: e.target.value === 'MONTH' && current.expiryDate ? effectiveMonthEnd(current.expiryDate.slice(0, 7)) : current.expiryDate }))}><option value="MONTH">Month/year printed</option><option value="DAY">Exact date printed</option></select></Field>
          <Field label={`Number of ${packLabel.toLowerCase()}s *`}><input required min="0" type="number" value={form.packs} onChange={(e) => update('packs', e.target.value)} /></Field>
          <Field label={`Loose ${baseUnit.toLowerCase()}s`} hint={`Must be below ${unitsPerPack}`}><input required min="0" max={unitsPerPack - 1} type="number" value={form.looseUnits} onChange={(e) => update('looseUnits', e.target.value)} /></Field>
          <Field label="Purchase price / pack *"><div className="money-input"><span>₹</span><input required min="0" step="0.01" type="number" value={form.purchasePrice} onChange={(e) => update('purchasePrice', e.target.value)} /></div></Field>
          <Field label="Selling price / pack *"><div className="money-input"><span>₹</span><input required min="0" step="0.01" type="number" value={form.sellingPrice} onChange={(e) => update('sellingPrice', e.target.value)} /></div></Field>
          <Field label="MRP / pack *"><div className="money-input"><span>₹</span><input required min="0" step="0.01" type="number" value={form.mrp} onChange={(e) => update('mrp', e.target.value)} /></div></Field>
          <Field label="Note"><input value={form.reason} onChange={(e) => update('reason', e.target.value)} placeholder="Opening balance / supplier invoice…" /></Field>
        </div>
        <div className="safety-note"><ShieldCheck size={17} /><span>This creates an immutable stock-ledger entry. Existing stock is never silently overwritten.</span></div>
        <div className="form-actions"><button type="button" className="secondary-button" onClick={onClose} disabled={saving}>Cancel</button><button className="primary-button" disabled={saving}>{saving ? 'Receiving…' : 'Receive stock'}</button></div>
      </form>
    </Modal>
  );
}

function MedicinesPage({ notify, initialFilter }: { notify: (toast: ToastState) => void; initialFilter: MedicineFilter }) {
  const [medicines, setMedicines] = useState<Medicine[]>([]); const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<MedicineFilter>(initialFilter); const [loading, setLoading] = useState(true);
  const [showAdd, setShowAdd] = useState(false); const [editing, setEditing] = useState<Medicine | null>(null);
  const [receiving, setReceiving] = useState<Medicine | null>(null); const [error, setError] = useState('');
  const loadSequence = useRef(0);
  useEffect(() => setFilter(initialFilter), [initialFilter]);
  const load = useCallback(async () => {
    const sequence = ++loadSequence.current;
    setLoading(true); setError('');
    try {
      const next = unwrap(await window.madina.listMedicines({ query, filter }));
      if (loadSequence.current === sequence) setMedicines(next);
    }
    catch (cause) { if (loadSequence.current === sequence) setError((cause as Error).message); }
    finally { if (loadSequence.current === sequence) setLoading(false); }
  }, [query, filter]);
  useEffect(() => { const timer = window.setTimeout(load, 180); return () => { window.clearTimeout(timer); loadSequence.current += 1; }; }, [load]);

  return (
    <div className="page-stack">
      <section className="page-toolbar">
        <div className="search-box"><Search size={18} /><input value={query} onChange={(e) => setQuery(e.target.value)} maxLength={100} placeholder="Search name, source category, variant, barcode or code" /></div>
        <div className="toolbar-actions"><select value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)}><option value="ALL">All medicines</option><option value="INCOMPLETE">Needs details</option><option value="LOW">Low stock</option><option value="OUT">Out of stock</option><option value="EXPIRING">Expiry warning</option></select><button className="primary-button" onClick={() => setShowAdd(true)}><Plus size={18} /> Add medicine</button></div>
      </section>
      <section className="panel table-panel">
        <div className="table-heading"><div><span className="eyebrow">Medicine master</span><h3>Showing {medicines.length} medicine{medicines.length === 1 ? '' : 's'}</h3></div><span className="table-note">Search reaches the full catalogue; imported entries need details before use</span></div>
        {error ? <EmptyState icon={CircleAlert} title="Could not load inventory" copy={error} /> : loading ? <div className="loading-panel">Loading stock…</div> : medicines.length === 0 ? <EmptyState icon={Pill} title="No medicines found" copy={query || filter !== 'ALL' ? 'Try changing your search or stock filter.' : 'Add the first medicine, then receive its opening batch.'} action={!query && filter === 'ALL' ? <button className="primary-button" onClick={() => setShowAdd(true)}><Plus size={18} /> Add first medicine</button> : undefined} /> : (
          <div className="table-scroll"><table><thead><tr><th>Medicine</th><th>Code / rack</th><th>Available stock</th><th>Nearest expiry</th><th>Status</th><th /></tr></thead><tbody>{medicines.map((medicine) => {
            const incomplete = medicine.completionStatus === 'INCOMPLETE';
            const stockLabel = medicine.unitsPerPack === null
              ? '—'
              : formatStock(medicine.totalQuantityBase, medicine.unitsPerPack, medicine.packLabel, medicine.baseUnit);
            const statusLabel = medicine.stockStatus === 'INCOMPLETE'
              ? 'Needs details'
              : medicine.stockStatus === 'IN_STOCK'
                ? 'In stock'
                : medicine.stockStatus === 'LOW'
                  ? 'Low stock'
                  : 'Out of stock';
            return <tr key={medicine.id}><td><div className="medicine-cell"><div className="medicine-avatar"><Pill size={18} /></div><div><strong>{medicine.name}{!incomplete && medicine.strength ? ` ${medicine.strength}` : ''}</strong><small>{incomplete ? [medicine.sourceCategory, medicine.sourceVariant].filter(Boolean).join(' · ') || 'Imported catalogue entry' : [medicine.genericName, medicine.manufacturer].filter(Boolean).join(' · ') || medicine.dosageForm || 'No additional details'}</small></div></div></td><td><strong className="code-text">{medicine.medicineCode}</strong><small>{medicine.rackLocation ? `Rack ${medicine.rackLocation}` : incomplete ? 'Rack not recorded' : 'Rack not set'}</small></td><td><strong>{stockLabel}</strong><small>{incomplete ? 'Pack and quantity not recorded' : `${medicine.activeBatchCount} active batch${medicine.activeBatchCount === 1 ? '' : 'es'}`}</small></td><td><strong>{incomplete ? '—' : formatDate(medicine.nextExpiryDate)}</strong>{incomplete ? <small>Expiry not recorded</small> : medicine.isExpiringSoon && <small className="warning-text">Review soon</small>}</td><td><span className={`status-pill ${medicine.stockStatus.toLowerCase()}`}>{statusLabel}</span></td><td><div className="row-actions"><button className="compact-button" onClick={() => setEditing(medicine)}><PencilLine size={16} /> {incomplete ? 'Complete' : 'Edit'}</button>{!incomplete && <button className="compact-button" onClick={() => setReceiving(medicine)}><PackagePlus size={16} /> Receive</button>}</div></td></tr>;
          })}</tbody></table></div>
        )}
      </section>
      {showAdd && <MedicineModal onClose={() => setShowAdd(false)} onSaved={() => { setShowAdd(false); void load(); notify({ kind: 'success', message: 'Medicine added successfully.' }); }} />}
      {editing && <MedicineModal medicine={editing} onClose={() => setEditing(null)} onSaved={() => { const wasIncomplete = editing.completionStatus === 'INCOMPLETE'; setEditing(null); void load(); notify({ kind: 'success', message: wasIncomplete ? 'Medicine details completed. Stock can now be received.' : 'Medicine updated successfully.' }); }} />}
      {receiving && <StockModal medicine={receiving} onClose={() => setReceiving(null)} onSaved={() => { setReceiving(null); void load(); notify({ kind: 'success', message: 'Stock received and ledger updated.' }); }} />}
    </div>
  );
}

function PatientModal({ patient, onClose, onSaved }: { patient?: Patient; onClose: () => void; onSaved: (saved: Patient) => void }) {
  const [form, setForm] = useState(() => ({
    fullName: patient?.fullName ?? '',
    phone: patient?.phone ?? '',
    ageYears: patient?.ageYears === null || patient?.ageYears === undefined ? '' : String(patient.ageYears),
    sex: patient?.sex ?? 'NOT_STATED',
    address: patient?.address ?? '',
    notes: patient?.notes ?? '',
    outstandingReminderEnabled: patient?.outstandingReminderEnabled ?? false,
    outstandingReminderDate: patient?.outstandingReminderEnabled ? patient.outstandingReminderDate : '',
    outstandingReminderNote: patient?.outstandingReminderEnabled ? patient.outstandingReminderNote : '',
  }));
  const [saving, setSaving] = useState(false); const [error, setError] = useState('');
  const savingRef = useRef(false);
  const update = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) => setForm((current) => ({ ...current, [key]: value }));
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (savingRef.current) return;
    const fullName = form.fullName.trim();
    if (fullName.length < 2) { setError('Enter the patient’s full name.'); return; }
    savingRef.current = true;
    setSaving(true); setError('');
    try {
      const payload = { ...form, fullName, ageYears: form.ageYears ? Number(form.ageYears) : null };
      const saved = patient
        ? unwrap(await window.madina.updatePatient({ ...payload, patientId: patient.id }))
        : unwrap(await window.madina.createPatient(payload));
      onSaved(saved);
    }
    catch (cause) { setError((cause as Error).message); } finally { savingRef.current = false; setSaving(false); }
  }
  return <Modal title={patient ? 'Edit patient' : 'Add patient'} description="Keep only the information needed for billing, medicine records and future visits." onClose={onClose} busy={saving} wide><form onSubmit={submit} className="form-stack">{error && <div className="form-error"><CircleAlert size={17} />{error}</div>}<div className="form-grid two"><Field label="Patient name *"><input required value={form.fullName} onChange={(e) => update('fullName', e.target.value)} autoFocus /></Field><Field label="Phone"><input value={form.phone} onChange={(e) => update('phone', e.target.value)} inputMode="tel" /></Field><Field label="Age"><input min="0" max="130" type="number" value={form.ageYears} onChange={(e) => update('ageYears', e.target.value)} /></Field><Field label="Sex"><select value={form.sex} onChange={(e) => update('sex', e.target.value)}><option value="NOT_STATED">Not stated</option><option value="MALE">Male</option><option value="FEMALE">Female</option><option value="OTHER">Other</option></select></Field><Field label="Address"><textarea value={form.address} onChange={(e) => update('address', e.target.value)} rows={3} /></Field><Field label="Clinical / billing note"><textarea value={form.notes} onChange={(e) => update('notes', e.target.value)} rows={3} /></Field></div><label className="credit-reminder-toggle"><input type="checkbox" checked={form.outstandingReminderEnabled} onChange={(e) => setForm((current) => ({ ...current, outstandingReminderEnabled: e.target.checked, ...(e.target.checked ? {} : { outstandingReminderDate: '', outstandingReminderNote: '' }) }))} /><span><strong>Outstanding balance reminder</strong><small>Show this reminder when the patient is selected during billing.</small></span></label>{form.outstandingReminderEnabled && <div className="form-grid two"><Field label="Reminder date"><input type="date" value={form.outstandingReminderDate} onChange={(e) => update('outstandingReminderDate', e.target.value)} /></Field><Field label="Reminder note"><input value={form.outstandingReminderNote} onChange={(e) => update('outstandingReminderNote', e.target.value)} placeholder="For example: Ask about previous balance" /></Field></div>}<div className="safety-note"><ShieldCheck size={17} /><span>Patient information stays in this app's local data folder; collect only what the pharmacy needs and enable Windows device encryption.</span></div><div className="form-actions"><button type="button" className="secondary-button" onClick={onClose} disabled={saving}>Cancel</button><button className="primary-button" disabled={saving}>{saving ? 'Saving…' : patient ? 'Save changes' : 'Add patient'}</button></div></form></Modal>;
}

function CollectPatientPaymentModal({ patient, outstandingPaise, onClose, onSaved }: {
  patient: Patient;
  outstandingPaise: number;
  onClose: () => void;
  onSaved: (receiptNumber: string) => void;
}) {
  const [amount, setAmount] = useState((outstandingPaise / 100).toFixed(2));
  const [paymentMethod, setPaymentMethod] = useState('CASH');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const requestId = useRef(crypto.randomUUID());
  const savingRef = useRef(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (savingRef.current) return;
    const amountPaise = paiseFromRupees(amount);
    if (amountPaise <= 0 || amountPaise > outstandingPaise) {
      setError('Enter an amount above zero and no more than the outstanding balance.');
      return;
    }
    savingRef.current = true;
    setSaving(true); setError('');
    try {
      const receipt = unwrap(await window.madina.collectPatientPayment({
        requestId: requestId.current,
        patientId: patient.id,
        amountPaise,
        paymentMethod,
        note,
      }));
      onSaved(receipt.receiptNumber);
    } catch (cause) { setError((cause as Error).message); }
    finally { savingRef.current = false; setSaving(false); }
  }
  return <Modal title="Collect outstanding payment" description={`${patient.fullName} · Outstanding ${rupeesFromPaise(outstandingPaise)}`} onClose={onClose} busy={saving}><form onSubmit={submit} className="form-stack">{error && <div className="form-error"><CircleAlert size={17} />{error}</div>}<Field label="Amount received *"><div className="money-input"><span>₹</span><input autoFocus required type="number" min="0.01" max={outstandingPaise / 100} step="0.01" value={amount} onChange={(event) => setAmount(event.target.value)} /></div></Field><Field label="Payment method"><select value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value)}><option value="CASH">Cash</option><option value="UPI">UPI</option><option value="CARD">Card</option><option value="OTHER">Other</option></select></Field><Field label="Receipt note"><textarea rows={2} value={note} onChange={(event) => setNote(event.target.value)} placeholder="Optional reference or note" /></Field><div className="safety-note"><ShieldCheck size={17} /><span>The payment is allocated to the oldest unpaid invoices first and saved as a separate audited receipt.</span></div><div className="form-actions"><button type="button" className="secondary-button" onClick={onClose} disabled={saving}>Cancel</button><button className="primary-button" disabled={saving || paiseFromRupees(amount) <= 0}>{saving ? 'Collecting…' : 'Save payment receipt'}</button></div></form></Modal>;
}

function PatientHistoryModal({ patient, onClose, notify, onPatientChanged }: { patient: Patient; onClose: () => void; notify: (toast: ToastState) => void; onPatientChanged: () => void }) {
  const [history, setHistory] = useState<PatientHistory | null>(null);
  const [error, setError] = useState('');
  const [printingId, setPrintingId] = useState<number | null>(null);
  const printingRef = useRef(false);
  const [showPayment, setShowPayment] = useState(false);
  const load = useCallback(() => {
    setError('');
    window.madina.getPatientHistory(patient.id).then((result) => {
      try { setHistory(unwrap(result)); } catch (cause) { setError((cause as Error).message); }
    }).catch((cause) => setError((cause as Error).message));
  }, [patient.id]);
  useEffect(() => { load(); }, [load]);
  async function print(invoiceId: number) {
    if (printingRef.current) return;
    printingRef.current = true;
    setPrintingId(invoiceId);
    try { unwrap(await window.madina.printInvoice(invoiceId)); }
    catch (cause) { notify({ kind: 'error', message: (cause as Error).message }); }
    finally { printingRef.current = false; setPrintingId(null); }
  }
  return <Modal title="Patient purchase history" description={`${patient.fullName}${patient.phone ? ` · ${patient.phone}` : ''}`} onClose={onClose} busy={printingId !== null} wide>{error ? <div className="form-error"><CircleAlert size={17} />{error}</div> : !history ? <div className="loading-panel">Loading patient history…</div> : <div className="patient-history">{history.patient.outstandingReminderEnabled && <div className="credit-reminder-banner"><Clock3 size={18} /><span><strong>Outstanding reminder{history.patient.outstandingReminderDate ? ` · ${formatDate(history.patient.outstandingReminderDate)}` : ''}</strong><small>{history.patient.outstandingReminderNote || 'Review the patient balance during the next visit.'}</small></span></div>}<div className="detail-summary-grid"><div><small>Posted bills</small><strong>{history.summary.invoiceCount}</strong><span>{history.summary.lastPurchaseAtUtc ? `Last visit ${formatDate(history.summary.lastPurchaseAtUtc)}` : 'No purchases yet'}</span></div><div><small>Gross purchases</small><strong>{rupeesFromPaise(history.summary.grossPurchasesPaise)}</strong><span>Before customer returns</span></div><div><small>Paid</small><strong>{rupeesFromPaise(history.summary.amountPaidPaise)}</strong><span>Invoice and later receipts</span></div><div className={history.summary.outstandingPaise ? 'balance-due-card' : ''}><small>Outstanding</small><strong>{rupeesFromPaise(history.summary.outstandingPaise)}</strong><span>{rupeesFromPaise(history.summary.returnsPaise)} returned</span></div></div>{history.summary.outstandingPaise > 0 && <div className="patient-payment-action"><div><strong>Record a later payment</strong><small>Creates a receipt and reduces the oldest unpaid invoices.</small></div><button className="primary-button" onClick={() => setShowPayment(true)}><BadgeIndianRupee size={17} /> Collect outstanding</button></div>}{history.payments.length > 0 && <div className="payment-receipt-list"><div className="table-heading"><div><span className="eyebrow">Payment receipts</span><h3>{history.payments.length} collection{history.payments.length === 1 ? '' : 's'}</h3></div></div>{history.payments.map((payment) => <div key={payment.id}><span><strong>{payment.receiptNumber}</strong><small>{formatDate(payment.createdAtUtc)} · {payment.paymentMethod}{payment.note ? ` · ${payment.note}` : ''}</small></span><strong>{rupeesFromPaise(payment.amountPaise)}</strong></div>)}</div>}{history.invoices.length === 0 ? <div className="empty-state small"><div className="empty-icon"><FileClock size={26} /></div><h3>No purchase history</h3><p>Invoices linked to this patient will appear here.</p></div> : <div className="history-list">{history.invoices.map((invoice) => <details key={invoice.id}><summary><div><strong>{invoice.invoiceNumber}</strong><small>{formatDate(invoice.createdAtUtc)} · {invoice.paymentMethod}{invoice.prescriberName ? ` · ${invoice.prescriberName}` : ''}</small></div><div><strong>{rupeesFromPaise(invoice.netPaise)}</strong><small>{invoice.outstandingPaise ? `${rupeesFromPaise(invoice.outstandingPaise)} due` : invoice.returnedPaise ? `${rupeesFromPaise(invoice.returnedPaise)} returned` : 'Paid'}</small></div></summary><div className="history-lines"><table><thead><tr><th>Medicine / batch</th><th>Quantity</th><th>Returned</th><th>Amount</th></tr></thead><tbody>{invoice.lines.map((line) => <tr key={line.id}><td><strong>{line.medicineName}</strong><small>Batch {line.batchNumber} · Exp {formatDate(line.expiryDate)}</small></td><td><strong>{formatStock(line.quantityBase, line.unitsPerPack, line.packLabel, line.baseUnit)}</strong></td><td><strong>{line.returnedQuantityBase ? formatStock(line.returnedQuantityBase, line.unitsPerPack, line.packLabel, line.baseUnit) : '—'}</strong></td><td><strong>{rupeesFromPaise(line.lineTotalPaise)}</strong></td></tr>)}</tbody></table><button className="compact-button history-print" onClick={() => void print(invoice.id)} disabled={printingId === invoice.id}><Printer size={15} />{printingId === invoice.id ? 'Opening…' : 'Reprint invoice'}</button></div></details>)}</div>}{showPayment && <CollectPatientPaymentModal patient={history.patient} outstandingPaise={history.summary.outstandingPaise} onClose={() => setShowPayment(false)} onSaved={(receiptNumber) => { setShowPayment(false); load(); onPatientChanged(); notify({ kind: 'success', message: `Payment saved as ${receiptNumber}.` }); }} />}</div>}</Modal>;
}

function PatientsPage({ notify }: { notify: (toast: ToastState) => void }) {
  const [patients, setPatients] = useState<Patient[]>([]); const [query, setQuery] = useState(''); const [showAdd, setShowAdd] = useState(false); const [editing, setEditing] = useState<Patient | null>(null); const [viewing, setViewing] = useState<Patient | null>(null); const [loading, setLoading] = useState(true); const [error, setError] = useState('');
  const loadSequence = useRef(0);
  const load = useCallback(async () => {
    const sequence = ++loadSequence.current;
    setLoading(true);
    try {
      const next = unwrap(await window.madina.listPatients(query));
      if (loadSequence.current === sequence) { setPatients(next); setError(''); }
    } catch (cause) { if (loadSequence.current === sequence) setError((cause as Error).message); }
    finally { if (loadSequence.current === sequence) setLoading(false); }
  }, [query]);
  useEffect(() => { const timer = window.setTimeout(load, 180); return () => { window.clearTimeout(timer); loadSequence.current += 1; }; }, [load]);
  return <div className="page-stack"><section className="page-toolbar"><div className="search-box"><Search size={18} /><input value={query} onChange={(e) => setQuery(e.target.value)} maxLength={100} placeholder="Search patient name or phone" /></div><button className="primary-button" onClick={() => setShowAdd(true)}><Plus size={18} /> Add patient</button></section><section className="panel table-panel"><div className="table-heading"><div><span className="eyebrow">Patient directory</span><h3>Showing {patients.length} patient{patients.length === 1 ? '' : 's'}</h3></div><span className="table-note">Profiles, balances and invoice history are saved in SQLite</span></div>{error ? <EmptyState icon={CircleAlert} title="Could not load patients" copy={error} /> : loading ? <div className="loading-panel">Loading patients…</div> : patients.length === 0 ? <EmptyState icon={Users} title="No patient records yet" copy="Create a patient now, or create one while preparing a bill later." action={<button className="primary-button" onClick={() => setShowAdd(true)}><Plus size={18} /> Add first patient</button>} /> : <div className="table-scroll"><table><thead><tr><th>Patient</th><th>Phone</th><th>Age / sex</th><th>Outstanding</th><th>Reminder</th><th>Added</th><th /></tr></thead><tbody>{patients.map((patient) => <tr key={patient.id}><td><div className="medicine-cell"><div className="medicine-avatar patient"><HeartPulse size={18} /></div><div><strong>{patient.fullName}</strong><small>Patient #{String(patient.id).padStart(5, '0')}</small></div></div></td><td>{patient.phone || '—'}</td><td>{patient.ageYears ?? '—'}{patient.sex && patient.sex !== 'NOT_STATED' ? ` / ${patient.sex.toLowerCase()}` : ''}</td><td><strong className={patient.outstandingPaise ? 'outstanding-amount' : ''}>{rupeesFromPaise(patient.outstandingPaise)}</strong></td><td>{patient.outstandingReminderEnabled ? <span className="status-pill low">{patient.outstandingReminderDate ? formatDate(patient.outstandingReminderDate) : 'Enabled'}</span> : '—'}</td><td>{formatDate(patient.createdAtUtc)}</td><td><div className="row-actions"><button className="compact-button" onClick={() => setViewing(patient)}><Eye size={15} /> History</button><button className="compact-button" onClick={() => setEditing(patient)}><PencilLine size={15} /> Edit</button></div></td></tr>)}</tbody></table></div>}</section>{showAdd && <PatientModal onClose={() => setShowAdd(false)} onSaved={() => { setShowAdd(false); void load(); notify({ kind: 'success', message: 'Patient record created.' }); }} />}{editing && <PatientModal patient={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void load(); notify({ kind: 'success', message: 'Patient updated.' }); }} />}{viewing && <PatientHistoryModal patient={viewing} onClose={() => setViewing(null)} notify={notify} onPatientChanged={() => void load()} />}</div>;
}

type CartLine = SaleableBatch & { quantityBase: number; quantityInput?: string };

type BillingDraft = {
  requestId: string;
  cart: CartLine[];
  patientId: string;
  patientQuery: string;
  recipientName: string;
  recipientGstin: string;
  recipientAddress: string;
  placeOfSupplyStateCode: string;
  prescriberName: string;
  prescriberAddress: string;
  paymentMethod: string;
  amountReceived: string;
  discount: string;
  notes: string;
};

function InvoiceCompleteModal({ invoice, onClose, notify }: {
  invoice: InvoiceDetail;
  onClose: () => void;
  notify: (toast: ToastState) => void;
}) {
  const [printing, setPrinting] = useState(false);
  const printingRef = useRef(false);
  async function print() {
    if (printingRef.current) return;
    printingRef.current = true;
    setPrinting(true);
    try {
      unwrap(await window.madina.printInvoice(invoice.id));
    } catch (cause) {
      notify({ kind: 'error', message: (cause as Error).message });
    } finally {
      printingRef.current = false;
      setPrinting(false);
    }
  }
  return (
    <Modal title="Sale completed" description="The invoice and stock movements were saved together." onClose={onClose} busy={printing}>
      <div className="invoice-success">
        <div className="success-circle"><CheckCircle2 size={34} /></div>
        <span className="eyebrow">Invoice {invoice.invoiceNumber}</span>
        <strong>{rupeesFromPaise(invoice.totalPaise)}</strong>
        <p>{invoice.patientName} · {invoice.paymentMethod}{invoice.balanceDuePaise ? ` · ${rupeesFromPaise(invoice.balanceDuePaise)} due` : ' · Paid'}</p>
        <div className="invoice-success-actions">
          <button className="secondary-button" onClick={onClose} disabled={printing}>New bill</button>
          <button className="primary-button" onClick={print} disabled={printing}><Printer size={17} /> {printing ? 'Opening printer…' : 'Print invoice'}</button>
        </div>
      </div>
    </Modal>
  );
}

function BillingPage({
  notify,
  isActive,
  focusSearchSignal,
  initialDraft,
  onDraftChange,
}: {
  notify: (toast: ToastState) => void;
  isActive: boolean;
  focusSearchSignal: number;
  initialDraft: BillingDraft | null;
  onDraftChange: (draft: BillingDraft | null) => void;
}) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SaleableBatch[]>([]);
  const [resultsQuery, setResultsQuery] = useState('');
  const [highlightedResult, setHighlightedResult] = useState(0);
  const [cart, setCart] = useState<CartLine[]>(() => initialDraft?.cart ?? []);
  const [patients, setPatients] = useState<Patient[]>([]);
  const [appSettings, setAppSettings] = useState<AppSettings | null>(null);
  const [gstStates, setGstStates] = useState<GstState[]>([]);
  const [patientId, setPatientId] = useState(() => initialDraft?.patientId ?? '');
  const [patientQuery, setPatientQuery] = useState(() => initialDraft?.patientQuery ?? '');
  const [patientPickerOpen, setPatientPickerOpen] = useState(false);
  const [highlightedPatient, setHighlightedPatient] = useState(0);
  const [patientSearching, setPatientSearching] = useState(false);
  const [configurationLoading, setConfigurationLoading] = useState(true);
  const [configurationError, setConfigurationError] = useState('');
  const [recipientName, setRecipientName] = useState(() => initialDraft?.recipientName ?? '');
  const [recipientGstin, setRecipientGstin] = useState(() => initialDraft?.recipientGstin ?? '');
  const [recipientAddress, setRecipientAddress] = useState(() => initialDraft?.recipientAddress ?? '');
  const [placeOfSupplyStateCode, setPlaceOfSupplyStateCode] = useState(() => initialDraft?.placeOfSupplyStateCode ?? '');
  const [prescriberName, setPrescriberName] = useState(() => initialDraft?.prescriberName ?? '');
  const [prescriberAddress, setPrescriberAddress] = useState(() => initialDraft?.prescriberAddress ?? '');
  const [paymentMethod, setPaymentMethod] = useState(() => initialDraft?.paymentMethod ?? 'CASH');
  const [amountReceived, setAmountReceived] = useState(() => initialDraft?.amountReceived ?? '');
  const [discount, setDiscount] = useState(() => initialDraft?.discount ?? '0');
  const [notes, setNotes] = useState(() => initialDraft?.notes ?? '');
  const [searching, setSearching] = useState(false);
  const [cartRefreshing, setCartRefreshing] = useState(false);
  const [cartRefreshError, setCartRefreshError] = useState('');
  const [posting, setPosting] = useState(false);
  const [error, setError] = useState('');
  const [completed, setCompleted] = useState<InvoiceDetail | null>(null);
  const [showPatientModal, setShowPatientModal] = useState(false);
  const requestId = useRef(initialDraft?.requestId ?? crypto.randomUUID());
  const searchSequence = useRef(0);
  const patientSearchSequence = useRef(0);
  const cartRefreshSequence = useRef(0);
  const postingRef = useRef(false);
  const patientIdRef = useRef(patientId);
  const cartRef = useRef(cart);
  const completeSaleRef = useRef<(shouldPrint: boolean) => Promise<void>>(async () => {});
  const billingSearchInput = useRef<HTMLInputElement>(null);
  patientIdRef.current = patientId;
  cartRef.current = cart;

  useEffect(() => {
    const hasUnsavedBill = cart.length > 0
      || Boolean(patientId || prescriberName || notes)
      || (discount.trim() !== '' && discount.trim() !== '0');
    if (!hasUnsavedBill) {
      onDraftChange(null);
      return;
    }
    onDraftChange({
      requestId: requestId.current,
      cart,
      patientId,
      patientQuery,
      recipientName,
      recipientGstin,
      recipientAddress,
      placeOfSupplyStateCode,
      prescriberName,
      prescriberAddress,
      paymentMethod,
      amountReceived,
      discount,
      notes,
    });
  }, [
    amountReceived, cart, discount, notes, onDraftChange, patientId, patientQuery,
    paymentMethod, placeOfSupplyStateCode, prescriberAddress, prescriberName,
    recipientAddress, recipientGstin, recipientName,
  ]);

  useEffect(() => {
    if (!isActive) return undefined;
    const timer = window.setTimeout(() => billingSearchInput.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [isActive, focusSearchSignal]);

  useEffect(() => {
    const sequence = ++cartRefreshSequence.current;
    if (!isActive || cart.length === 0) {
      if (isActive) { setCartRefreshError(''); setCartRefreshing(false); }
      return undefined;
    }
    const cartSnapshot = [...cart];
    const snapshotIds = new Set(cartSnapshot.map((line) => line.batchId));
    setCartRefreshing(true);
    setCartRefreshError('');
    void window.madina.getSaleableBatches(cartSnapshot.map((line) => line.batchId)).then((result) => {
      const freshBatches = unwrap(result);
      const checks = cartSnapshot.map((original) => ({
        original,
        fresh: freshBatches.find((batch) => batch.batchId === original.batchId) ?? null,
      }));
      if (cartRefreshSequence.current !== sequence) return;
      const freshByBatch = new Map(checks.map(({ original, fresh }) => [original.batchId, fresh]));
      const removed = checks.filter(({ fresh }) => !fresh || fresh.billingRestrictedReason).map(({ original }) => original.medicineName);
      const changed = checks.some(({ original, fresh }) => fresh && (
        original.sellingPricePaisePerPack !== fresh.sellingPricePaisePerPack
        || original.mrpPaisePerPack !== fresh.mrpPaisePerPack
        || original.gstBps !== fresh.gstBps
        || original.cessBps !== fresh.cessBps
        || original.gstTaxCategory !== fresh.gstTaxCategory
        || original.unitsPerPack !== fresh.unitsPerPack
        || original.quantityBase > fresh.quantityAvailableBase
      ));
      setCart((current) => current.flatMap((line) => {
        if (!snapshotIds.has(line.batchId)) return [line];
        const fresh = freshByBatch.get(line.batchId);
        if (!fresh || fresh.billingRestrictedReason || fresh.quantityAvailableBase <= 0) return [];
        const clampedQty = Math.min(line.quantityBase, fresh.quantityAvailableBase);
        return [{
          ...fresh,
          quantityBase: clampedQty,
          quantityInput: line.quantityInput !== undefined && line.quantityInput !== ''
            ? String(clampedQty)
            : line.quantityInput,
        }];
      }));
      if (removed.length > 0) {
        setAmountReceived('');
        setError(`${removed.join(', ')} was removed because the batch is no longer saleable. Review the bill before saving.`);
      } else if (changed) {
        setAmountReceived('');
        notify({ kind: 'success', message: 'The bill was refreshed with current stock, price and tax details. Please review the total.' });
      }
    }).catch((cause) => {
      if (cartRefreshSequence.current !== sequence) return;
      const message = `The saved bill draft could not be refreshed: ${(cause as Error).message}`;
      setCartRefreshError(message);
      setError(message);
    }).finally(() => {
      if (cartRefreshSequence.current === sequence) setCartRefreshing(false);
    });
    return () => {
      if (cartRefreshSequence.current === sequence) cartRefreshSequence.current += 1;
    };
  }, [isActive]);

  const loadBillingConfiguration = useCallback(() => {
    let active = true;
    setConfigurationLoading(true);
    setConfigurationError('');
    void Promise.all([
      window.madina.getSettings(),
      window.madina.listGstStates(),
    ]).then(([settingsResult, stateResult]) => {
      if (!active) return;
      try {
        const loadedSettings = unwrap(settingsResult);
        setAppSettings(loadedSettings);
        const configuredPlaceOfSupply = loadedSettings.gstDefaultPlaceOfSupplyCode
          || loadedSettings.gstStateCode;
        setPlaceOfSupplyStateCode((current) => cartRef.current.length === 0
          ? configuredPlaceOfSupply
          : current || configuredPlaceOfSupply);
        setGstStates(unwrap(stateResult));
      } catch (cause) {
        setConfigurationError(`Billing setup could not be loaded: ${(cause as Error).message}`);
      } finally {
        setConfigurationLoading(false);
      }
    }).catch((cause) => {
      if (active) {
        setConfigurationError(`Billing setup could not be loaded: ${(cause as Error).message}`);
        setConfigurationLoading(false);
      }
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!isActive) return undefined;
    return loadBillingConfiguration();
  }, [isActive, loadBillingConfiguration]);

  useEffect(() => {
    if (!isActive) return undefined;
    if (patientId) { setPatientSearching(false); return undefined; }
    const sequence = ++patientSearchSequence.current;
    const timer = window.setTimeout(async () => {
      setPatientSearching(true);
      try {
        const next = unwrap(await window.madina.listPatients(patientQuery.trim()));
        if (patientSearchSequence.current !== sequence) return;
        setPatients((current) => {
          const selected = current.find((patient) => patient.id === Number(patientId));
          return selected && !next.some((patient) => patient.id === selected.id)
            ? [selected, ...next]
            : next;
        });
        setHighlightedPatient(0);
      } catch (cause) {
        if (patientSearchSequence.current === sequence) setError((cause as Error).message);
      } finally {
        if (patientSearchSequence.current === sequence) setPatientSearching(false);
      }
    }, patientQuery.trim() ? 180 : 0);
    return () => {
      window.clearTimeout(timer);
      if (patientSearchSequence.current === sequence) patientSearchSequence.current += 1;
    };
  }, [isActive, patientId, patientQuery]);

  useEffect(() => {
    if (!isActive) return undefined;
    const sequence = ++searchSequence.current;
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setResults([]);
      setResultsQuery('');
      setHighlightedResult(0);
      setSearching(false);
      return;
    }
    const timer = window.setTimeout(async () => {
      setSearching(true);
      try {
        const next = unwrap(await window.madina.searchSaleableBatches(trimmed));
        if (searchSequence.current === sequence) {
          setResults(next);
          setResultsQuery(query);
          const firstBillable = next.findIndex((batch) => !batch.billingRestrictedReason);
          setHighlightedResult(firstBillable >= 0 ? firstBillable : 0);
          setError('');
        }
      }
      catch (cause) { if (searchSequence.current === sequence) setError((cause as Error).message); }
      finally { if (searchSequence.current === sequence) setSearching(false); }
    }, 160);
    return () => { window.clearTimeout(timer); if (searchSequence.current === sequence) searchSequence.current += 1; };
  }, [isActive, query]);

  function addToCart(batch: SaleableBatch) {
    if (batch.billingRestrictedReason) {
      setError(batch.billingRestrictedReason);
      return;
    }
    setCart((current) => {
      const existing = current.find((line) => line.batchId === batch.batchId);
      const defaultQuantity = Math.min(batch.unitsPerPack, batch.quantityAvailableBase);
      if (existing) {
        const nextQty = Math.min(existing.quantityBase + defaultQuantity, existing.quantityAvailableBase);
        return current.map((line) => line.batchId === batch.batchId
          ? { ...line, quantityBase: nextQty, quantityInput: undefined }
          : line);
      }
      return [...current, { ...batch, quantityBase: defaultQuantity }];
    });
    setQuery(''); setResults([]); setResultsQuery(''); setHighlightedResult(0); setError('');
  }

  async function handleBillingSearchEnter() {
    const trimmed = query.trim();
    if (trimmed.length < 2) return;
    const normalized = trimmed.toLowerCase();
    if (resultsQuery === query && results.length > 0) {
      const exactMatch = results.find((batch) => !batch.billingRestrictedReason && (
        batch.barcode.toLowerCase() === normalized
        || batch.medicineCode.toLowerCase() === normalized
      ));
      const target = exactMatch ?? results[highlightedResult];
      if (target && !target.billingRestrictedReason) {
        addToCart(target);
      }
      return;
    }

    const sequence = ++searchSequence.current;
    setSearching(true);
    try {
      const next = unwrap(await window.madina.searchSaleableBatches(trimmed));
      if (searchSequence.current !== sequence) return;
      const billable = next.filter((batch) => !batch.billingRestrictedReason);
      const exactMatch = billable.find((batch) => (
        batch.barcode.toLowerCase() === normalized
        || batch.medicineCode.toLowerCase() === normalized
      ));
      if (exactMatch) {
        addToCart(exactMatch);
        return;
      }
      if (billable.length === 1) {
        addToCart(billable[0]);
        return;
      }
      setResults(next);
      setResultsQuery(query);
      const firstBillable = next.findIndex((batch) => !batch.billingRestrictedReason);
      setHighlightedResult(firstBillable >= 0 ? firstBillable : 0);
      setError('');
    } catch (cause) {
      if (searchSequence.current === sequence) setError((cause as Error).message);
    } finally {
      if (searchSequence.current === sequence) setSearching(false);
    }
  }

  function moveResultHighlight(direction: 1 | -1) {
    const billableIndexes = results
      .map((batch, index) => batch.billingRestrictedReason ? -1 : index)
      .filter((index) => index >= 0);
    if (billableIndexes.length === 0) return;
    const currentPosition = billableIndexes.indexOf(highlightedResult);
    const nextPosition = currentPosition < 0
      ? (direction === 1 ? 0 : billableIndexes.length - 1)
      : (currentPosition + direction + billableIndexes.length) % billableIndexes.length;
    setHighlightedResult(billableIndexes[nextPosition]);
  }

  function updateQuantityInput(batchId: number, raw: string) {
    const digits = raw.replace(/\D/g, '');
    setCart((current) => current.map((line) => {
      if (line.batchId !== batchId) return line;
      if (digits === '') return { ...line, quantityInput: '' };
      const parsed = Math.max(1, Math.min(Math.trunc(Number(digits)), line.quantityAvailableBase));
      return { ...line, quantityBase: parsed, quantityInput: String(parsed) };
    }));
  }

  function commitQuantityInput(batchId: number) {
    setCart((current) => current.map((line) => {
      if (line.batchId !== batchId) return line;
      const safeQty = Math.max(1, Math.min(Math.trunc(line.quantityBase) || 1, line.quantityAvailableBase));
      return { ...line, quantityBase: safeQty, quantityInput: undefined };
    }));
  }

  function stepQuantity(batchId: number, delta: number) {
    setCart((current) => current.map((line) => {
      if (line.batchId !== batchId) return line;
      const nextQty = Math.max(1, Math.min(line.quantityBase + delta, line.quantityAvailableBase));
      return { ...line, quantityBase: nextQty, quantityInput: undefined };
    }));
  }

  const subtotalPaise = cart.reduce((sum, line) => sum + Math.round(
    (line.quantityBase * line.sellingPricePaisePerPack) / line.unitsPerPack,
  ), 0);
  const rawDiscountNum = discount.trim() === '' ? 0 : Number(discount);
  const discountValid = discount.trim() === '' || (Number.isFinite(rawDiscountNum) && rawDiscountNum >= 0);
  const rawDiscountPaise = discountValid ? Math.max(0, paiseFromRupees(discount)) : 0;
  const discountPaise = Math.min(rawDiscountPaise, subtotalPaise);
  const gstEnabled = appSettings?.gstEnabled === true;
  const amountAfterDiscount = subtotalPaise - discountPaise;
  const estimatedTaxPaise = (() => {
    if (!gstEnabled || !appSettings) return 0;
    const effectiveSupply = gstSupplyType(
      appSettings.gstStateCode,
      placeOfSupplyStateCode || appSettings.gstDefaultPlaceOfSupplyCode || appSettings.gstStateCode,
    );
    const supplyType = effectiveSupply === 'NONE' ? 'INTRA_STATE' : effectiveSupply;
    let allocatedDiscount = 0;
    let runningCgst = 0;
    let runningStateOrUtGst = 0;
    return cart.reduce((sum, line, index) => {
      const gross = Math.round((line.quantityBase * line.sellingPricePaisePerPack) / line.unitsPerPack);
      const lineDiscount = index === cart.length - 1
        ? discountPaise - allocatedDiscount
        : Math.floor((discountPaise * gross) / Math.max(subtotalPaise, 1));
      allocatedDiscount += lineDiscount;
      const calc = calculateGstLine({
        grossPaise: gross,
        discountPaise: lineDiscount,
        category: line.gstTaxCategory === 'UNSET' ? 'NON_GST' : line.gstTaxCategory,
        gstBps: line.gstBps,
        cessBps: line.cessBps,
        priceBasis: appSettings.gstPriceBasis,
        supplyType,
        oddSplitPreference: runningCgst <= runningStateOrUtGst ? 'CGST' : 'SGST',
      });
      runningCgst += calc.cgstPaise;
      runningStateOrUtGst += calc.sgstPaise + calc.utgstPaise;
      return sum + calc.taxPaise;
    }, 0);
  })();
  const totalPaise = appSettings?.gstPriceBasis === 'EXCLUSIVE' ? amountAfterDiscount + estimatedTaxPaise : amountAfterDiscount;
  const rawReceivedNum = amountReceived.trim() === '' ? 0 : Number(amountReceived);
  const amountReceivedValid = amountReceived.trim() === '' || (Number.isFinite(rawReceivedNum) && rawReceivedNum >= 0);
  const rawAmountPaidPaise = amountReceivedValid ? Math.max(0, paiseFromRupees(amountReceived)) : 0;
  const amountPaidPaise = paymentMethod === 'CREDIT'
    ? 0
    : amountReceived.trim()
      ? Math.min(rawAmountPaidPaise, totalPaise)
      : totalPaise;
  const balanceDuePaise = Math.max(0, totalPaise - amountPaidPaise);
  const selectedPatient = patients.find((patient) => patient.id === Number(patientId));
  const needsPrescriber = cart.some((line) => line.scheduleCategory === 'H' || line.scheduleCategory === 'H1');
  const needsH1Record = cart.some((line) => line.scheduleCategory === 'H1');

  function choosePatient(patient: Patient | null) {
    setPatientId(patient ? String(patient.id) : '');
    setPatientQuery(patient ? `${patient.fullName}${patient.phone ? ` · ${patient.phone}` : ''}` : '');
    setRecipientName(patient?.fullName ?? '');
    setRecipientAddress(patient?.address ?? '');
    setRecipientGstin('');
    setPatientPickerOpen(false);
    setHighlightedPatient(0);
  }

  async function completeSale(shouldPrint: boolean) {
    if (postingRef.current) return;
    if (cart.length === 0) { setError('Add at least one medicine to the bill.'); return; }
    if (cartRefreshing) { setError('Wait while the saved bill draft is refreshed against current stock and pricing.'); return; }
    if (cartRefreshError) { setError(cartRefreshError); return; }
    if (!appSettings || configurationLoading) {
      setError('Wait for billing controls to finish loading, then try again.');
      return;
    }
    const emptyQuantityLine = cart.find((line) => line.quantityInput === '');
    if (emptyQuantityLine) {
      setError(`Enter a valid quantity for ${emptyQuantityLine.medicineName}.`);
      return;
    }
    if (!discountValid) {
      setError('Discount must be zero or a positive amount.');
      return;
    }
    if (rawDiscountPaise > subtotalPaise) {
      setError('Discount cannot be greater than the bill subtotal.');
      return;
    }
    if (paymentMethod !== 'CREDIT' && amountReceived.trim() !== '') {
      if (!amountReceivedValid) {
        setError('Amount received must be zero or a positive amount.');
        return;
      }
      if (rawAmountPaidPaise > totalPaise) {
        setError('Amount received cannot exceed the invoice total.');
        return;
      }
    }
    if ((needsH1Record || appSettings.patientRequiredForSale || balanceDuePaise > 0) && !selectedPatient) {
      setError('Select or create a saved patient for this bill.');
      setPatientPickerOpen(true);
      return;
    }
    if (needsPrescriber && !prescriberName.trim()) {
      setError('Enter the prescriber name for the Schedule H/H1 medicine.');
      return;
    }
    if (needsH1Record && !prescriberAddress.trim()) {
      setError('Enter the prescriber address for the Schedule H1 medicine.');
      return;
    }
    postingRef.current = true;
    setPosting(true); setError('');
    try {
      const invoice = unwrap(await window.madina.postSale({
        requestId: requestId.current,
        patientId: patientId ? Number(patientId) : null,
        prescriberName,
        prescriberAddress,
        recipientName,
        recipientGstin,
        recipientAddress,
        placeOfSupplyStateCode,
        paymentMethod,
        amountPaidPaise: paymentMethod === 'CREDIT' ? 0 : amountReceived.trim() ? amountPaidPaise : null,
        expectedTotalPaise: totalPaise,
        discountPaise,
        notes,
        lines: cart.map((line) => ({
          medicineId: line.medicineId,
          batchId: line.batchId,
          quantityBase: line.quantityBase,
        })),
      }));
      if (selectedPatient && invoice.balanceDuePaise > 0) {
        setPatients((current) => current.map((patient) => patient.id === selectedPatient.id
          ? { ...patient, outstandingPaise: patient.outstandingPaise + invoice.balanceDuePaise }
          : patient));
      }
      setCart([]); setPatientId(''); setPatientQuery(''); setRecipientName(''); setRecipientGstin(''); setRecipientAddress(''); setPrescriberName(''); setPrescriberAddress('');
      setPaymentMethod('CASH'); setAmountReceived(''); setDiscount('0'); setNotes('');
      setPlaceOfSupplyStateCode(appSettings.gstDefaultPlaceOfSupplyCode || appSettings.gstStateCode);
      requestId.current = crypto.randomUUID();
      onDraftChange(null);
      notify({ kind: 'success', message: `Invoice ${invoice.invoiceNumber} saved.` });
      if (shouldPrint) {
        try {
          const printResult = await window.madina.printInvoice(invoice.id);
          if (!printResult.ok) notify({ kind: 'error', message: `Sale saved, but printing failed: ${printResult.error.message}` });
        } catch (printError) {
          notify({ kind: 'error', message: `Sale saved, but printing failed: ${(printError as Error).message}` });
        }
      }
      setCompleted(invoice);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      postingRef.current = false;
      setPosting(false);
    }
  }

  completeSaleRef.current = completeSale;
  useEffect(() => {
    if (!isActive || showPatientModal || completed) return undefined;
    const handler = (event: KeyboardEvent) => {
      if (event.key === 'F9' || (event.ctrlKey && event.key === 'Enter')) {
        event.preventDefault();
        void completeSaleRef.current(!event.shiftKey);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [isActive, showPatientModal, completed]);

  return (
    <div className="billing-layout" data-navigation-blocked={posting ? 'true' : undefined} data-unsaved-work={cart.length > 0 ? 'true' : undefined}>
      <section className="billing-main">
        <div className="panel product-search-panel">
          <div className="search-box billing-search"><Search size={19} /><input
            ref={billingSearchInput}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={query.trim().length >= 2 || searching}
            aria-controls="billing-medicine-results"
            aria-activedescendant={results[highlightedResult] ? `billing-batch-${results[highlightedResult].batchId}` : undefined}
            maxLength={100}
            value={query}
            onChange={(e) => {
              const nextValue = e.target.value;
              setQuery(nextValue);
              setResults([]);
              setResultsQuery('');
              setHighlightedResult(0);
            }}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown') { event.preventDefault(); moveResultHighlight(1); }
              else if (event.key === 'ArrowUp') { event.preventDefault(); moveResultHighlight(-1); }
              else if (event.key === 'Enter') {
                event.preventDefault();
                void handleBillingSearchEnter();
              } else if (event.key === 'Escape') {
                setQuery(''); setResults([]); setResultsQuery(''); setHighlightedResult(0);
              }
            }}
            placeholder="Type medicine, generic, barcode or code"
            aria-label="Search medicine or batch"
          /><kbd>↑↓ Enter</kbd></div>
          {(query.trim().length >= 2 || searching) && <div className="sale-search-results" id="billing-medicine-results" role="listbox" aria-label="Saleable medicine batches">
            {searching ? <div className="search-message">Searching saleable batches…</div> : results.length === 0 ? <div className="search-message">No unexpired stock found.</div> : results.map((batch) => (
              <button
                id={`billing-batch-${batch.batchId}`}
                key={batch.batchId}
                type="button"
                role="option"
                aria-selected={batch.batchId === results[highlightedResult]?.batchId}
                className={batch.batchId === results[highlightedResult]?.batchId ? 'selected' : ''}
                onClick={() => addToCart(batch)}
                onMouseEnter={() => { if (!batch.billingRestrictedReason) setHighlightedResult(results.indexOf(batch)); }}
                disabled={Boolean(batch.billingRestrictedReason)}
                title={batch.billingRestrictedReason || undefined}
              >
                <div className="medicine-avatar"><Pill size={17} /></div>
                <span><strong>{batch.medicineName} {batch.strength}</strong><small>{batch.genericName || batch.medicineCode} · Batch {batch.batchNumber} · Exp {formatDate(batch.expiryDate)}</small>{batch.billingRestrictedReason && <small className="billing-restricted-reason">Restricted · {batch.billingRestrictedReason}</small>}</span>
                <span className="result-stock"><strong>{formatStock(batch.quantityAvailableBase, batch.unitsPerPack, batch.packLabel, batch.baseUnit)}</strong><small>{rupeesFromPaise(batch.sellingPricePaisePerPack)} / {batch.packLabel.toLowerCase()}</small></span>
                {batch.billingRestrictedReason ? <CircleAlert size={17} /> : <Plus size={17} />}
              </button>
            ))}
          </div>}
        </div>

        <section className="panel cart-panel">
          <div className="table-heading"><div><span className="eyebrow">Current bill</span><h3>{cart.length} line item{cart.length === 1 ? '' : 's'}</h3></div><span className="table-note">FEFO batch and live stock validated again on save</span></div>
          {cart.length === 0 ? <EmptyState icon={ShoppingCart} title="The bill is empty" copy="Search above and choose a batch. A full pack is added by default; loose quantity can be changed." /> : <div className="table-scroll cart-scroll"><table><thead><tr><th>Medicine / batch</th><th>Quantity in base units</th><th>Pack rate</th><th>Line total</th><th /></tr></thead><tbody>{cart.map((line) => {
            const lineTotal = Math.round((line.quantityBase * line.sellingPricePaisePerPack) / line.unitsPerPack);
            const displayQuantity = line.quantityInput !== undefined ? line.quantityInput : String(line.quantityBase);
            return <tr key={line.batchId}><td><div className="medicine-cell"><div className="medicine-avatar"><Pill size={17} /></div><div><strong>{line.medicineName} {line.strength}</strong><small>Batch {line.batchNumber} · Exp {formatDate(line.expiryDate)} · {line.scheduleCategory !== 'GENERAL' ? `Schedule ${line.scheduleCategory}` : 'General'}</small></div></div></td><td><div className="quantity-control"><button type="button" className="qty-step" onClick={() => stepQuantity(line.batchId, -1)} disabled={line.quantityBase <= 1} aria-label={`Decrease quantity for ${line.medicineName}`}>−</button><input type="text" inputMode="numeric" pattern="[0-9]*" value={displayQuantity} onChange={(e) => updateQuantityInput(line.batchId, e.target.value)} onBlur={() => commitQuantityInput(line.batchId)} aria-label={`Quantity in ${line.baseUnit.toLowerCase()}s for ${line.medicineName}`} /><button type="button" className="qty-step" onClick={() => stepQuantity(line.batchId, 1)} disabled={line.quantityBase >= line.quantityAvailableBase} aria-label={`Increase quantity for ${line.medicineName}`}>+</button><span>{line.baseUnit.toLowerCase()}s</span></div><small>{formatStock(line.quantityBase, line.unitsPerPack, line.packLabel, line.baseUnit)}</small></td><td>{rupeesFromPaise(line.sellingPricePaisePerPack)}<small>per {line.packLabel.toLowerCase()}</small></td><td><strong>{rupeesFromPaise(lineTotal)}</strong></td><td><button className="icon-button danger" onClick={() => setCart((current) => current.filter((item) => item.batchId !== line.batchId))} aria-label="Remove item"><Trash2 size={16} /></button></td></tr>;
          })}</tbody></table></div>}
        </section>

        {needsPrescriber && <section className="panel prescription-panel"><div className="panel-heading"><div><span className="eyebrow">Prescription record</span><h3>Prescriber details</h3></div><span className="status-pill low">Required</span></div><p>{needsH1Record ? 'Schedule H1 requires a saved patient plus the prescriber name and address.' : 'Schedule H medicine requires the prescriber name.'}</p><div className="form-grid two"><Field label="Prescriber name *"><input value={prescriberName} onChange={(e) => setPrescriberName(e.target.value)} /></Field><Field label={needsH1Record ? 'Prescriber address *' : 'Prescriber address'}><input value={prescriberAddress} onChange={(e) => setPrescriberAddress(e.target.value)} /></Field></div></section>}
      </section>

      <aside className="panel checkout-panel">
        <div className="checkout-heading"><ReceiptText size={21} /><div><span className="eyebrow">Checkout</span><h3>Bill details</h3></div></div>
        {configurationError && <div className="form-error billing-setup-error"><CircleAlert size={17} /><span>{configurationError}</span><button type="button" className="compact-button" onClick={loadBillingConfiguration} disabled={configurationLoading}>{configurationLoading ? 'Retrying…' : 'Retry'}</button></div>}
        {cartRefreshing && <div className="safety-note"><ShieldCheck size={17} /><span>Refreshing this saved draft against current stock, prices and tax rules…</span></div>}
        {error && <div className="form-error"><CircleAlert size={17} />{error}</div>}
        <div className="checkout-fields">
          <Field label={(needsH1Record || appSettings?.patientRequiredForSale || balanceDuePaise > 0) ? 'Patient *' : 'Patient (optional)'} hint="Search by name or phone; use ↑↓ Enter to choose."><div className="patient-picker" onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setPatientPickerOpen(false); }}><div className="patient-picker-input"><Search size={15} /><input role="combobox" aria-autocomplete="list" aria-expanded={patientPickerOpen} aria-controls="billing-patient-options" aria-activedescendant={patientPickerOpen ? (highlightedPatient === 0 ? 'billing-patient-walkin' : patients[highlightedPatient - 1] ? `billing-patient-${patients[highlightedPatient - 1].id}` : undefined) : undefined} maxLength={100} value={patientQuery} onFocus={() => setPatientPickerOpen(true)} onChange={(event) => { setPatientQuery(event.target.value); setPatientId(''); setRecipientName(''); setRecipientAddress(''); setRecipientGstin(''); setPatientPickerOpen(true); setHighlightedPatient(0); }} onKeyDown={(event) => {
            const totalOptions = 1 + patients.length;
            if (event.key === 'ArrowDown') {
              event.preventDefault();
              setPatientPickerOpen(true);
              setHighlightedPatient((current) => (current + 1) % totalOptions);
            } else if (event.key === 'ArrowUp') {
              event.preventDefault();
              setPatientPickerOpen(true);
              setHighlightedPatient((current) => (current - 1 + totalOptions) % totalOptions);
            } else if (event.key === 'Enter' && patientPickerOpen) {
              event.preventDefault();
              choosePatient(highlightedPatient === 0 ? null : patients[highlightedPatient - 1] ?? null);
            } else if (event.key === 'Escape' && patientPickerOpen) {
              event.preventDefault();
              setPatientPickerOpen(false);
            }
          }} placeholder="Walk-in customer or search patient" />{patientSearching && <span className="mini-spinner" aria-label="Searching patients" />}</div>{patientPickerOpen && <div className="patient-picker-menu" id="billing-patient-options" role="listbox"><button id="billing-patient-walkin" type="button" role="option" aria-selected={highlightedPatient === 0 || !patientId} className={highlightedPatient === 0 || !patientId ? 'selected' : ''} onMouseDown={(event) => event.preventDefault()} onMouseEnter={() => setHighlightedPatient(0)} onClick={() => choosePatient(null)}><strong>Walk-in customer</strong><small>No saved patient record</small></button>{patients.map((patient, index) => <button id={`billing-patient-${patient.id}`} type="button" role="option" aria-selected={highlightedPatient === index + 1 || patient.id === Number(patientId)} key={patient.id} className={highlightedPatient === index + 1 || patient.id === Number(patientId) ? 'selected' : ''} onMouseDown={(event) => event.preventDefault()} onMouseEnter={() => setHighlightedPatient(index + 1)} onClick={() => choosePatient(patient)}><strong>{patient.fullName}</strong><small>{[patient.phone, patient.outstandingPaise > 0 ? `${rupeesFromPaise(patient.outstandingPaise)} due` : 'No balance due'].filter(Boolean).join(' · ')}</small></button>)}{!patientSearching && patients.length === 0 && <div className="patient-picker-empty">No matching saved patients.</div>}</div>}</div></Field>
          {selectedPatient && (selectedPatient.outstandingPaise > 0 || selectedPatient.outstandingReminderEnabled) && <div className="credit-reminder-banner checkout-reminder"><Clock3 size={17} /><span><strong>Previous outstanding: {rupeesFromPaise(selectedPatient.outstandingPaise)}</strong><small>{selectedPatient.outstandingReminderNote || (selectedPatient.outstandingReminderDate ? `Reminder set for ${formatDate(selectedPatient.outstandingReminderDate)}` : 'Review the previous balance with the patient.')}</small></span></div>}
          <button className="text-button patient-link" onClick={() => setShowPatientModal(true)}><Plus size={14} /> Create patient record</button>
          <Field label="Payment label"><select value={paymentMethod} onChange={(e) => {
            const nextMethod = e.target.value;
            setPaymentMethod(nextMethod);
            if (nextMethod === 'CREDIT' || paymentMethod === 'CREDIT') setAmountReceived('');
          }}><option value="CASH">Cash</option><option value="UPI">UPI</option><option value="CARD">Card</option><option value="CREDIT">Credit</option><option value="OTHER">Other</option></select></Field>
          <Field label="Amount received now" hint={paymentMethod === 'CREDIT' ? 'Credit records the full bill as outstanding.' : 'Leave empty when the full amount was received.'}><div className="money-input"><span>₹</span><input type="number" min="0" max={totalPaise / 100} step="0.01" value={paymentMethod === 'CREDIT' ? '0' : amountReceived} disabled={paymentMethod === 'CREDIT'} onChange={(e) => setAmountReceived(e.target.value)} placeholder={(totalPaise / 100).toFixed(2)} /></div></Field>
          <Field label="Discount"><div className="money-input"><span>₹</span><input type="number" min="0" step="0.01" value={discount} onChange={(e) => setDiscount(e.target.value)} /></div></Field>
          <Field label="Bill note"><textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional instruction" /></Field>
          {gstEnabled && <div className="checkout-gst"><div><span className="eyebrow">GST recipient</span><small>GSTIN is optional for walk-in B2C sales.</small></div><Field label="Recipient name"><input value={recipientName} onChange={(e) => setRecipientName(e.target.value)} /></Field><Field label="Recipient GSTIN"><input maxLength={15} value={recipientGstin} onChange={(e) => setRecipientGstin(e.target.value.toUpperCase())} /></Field><Field label="Recipient address"><textarea rows={2} value={recipientAddress} onChange={(e) => setRecipientAddress(e.target.value)} /></Field><Field label="Place of supply"><select value={placeOfSupplyStateCode} onChange={(e) => setPlaceOfSupplyStateCode(e.target.value)}><option value="">Select state</option>{gstStates.map((state) => <option key={state.code} value={state.code}>{state.code} · {state.name}</option>)}</select></Field></div>}
        </div>
        <div className="totals-box"><div><span>Subtotal</span><strong>{rupeesFromPaise(subtotalPaise)}</strong></div>{discountPaise > 0 && <div><span>Discount</span><strong>− {rupeesFromPaise(discountPaise)}</strong></div>}{gstEnabled && <div><span>{appSettings?.gstPriceBasis === 'INCLUSIVE' ? 'GST included' : 'Estimated GST'}</span><strong>{rupeesFromPaise(estimatedTaxPaise)}</strong></div>}<div className="grand-total"><span>Total</span><strong>{rupeesFromPaise(totalPaise)}</strong></div><div><span>Received</span><strong>{rupeesFromPaise(amountPaidPaise)}</strong></div>{balanceDuePaise > 0 && <div className="balance-due"><span>Balance due</span><strong>{rupeesFromPaise(balanceDuePaise)}</strong></div>}<small>{balanceDuePaise > 0 ? 'A saved patient is required for any outstanding balance.' : gstEnabled ? `${appSettings?.gstPriceBasis === 'INCLUSIVE' ? 'GST is included in retail prices' : 'GST is added to selling prices'}; exact paise-level calculation is validated on save.` : 'GST is not charged while GST billing is disabled.'}</small></div>
        <div className="checkout-actions"><button className="primary-button print-sale-button" onClick={() => void completeSale(true)} disabled={posting || configurationLoading || cartRefreshing || Boolean(configurationError) || Boolean(cartRefreshError) || cart.length === 0}><Printer size={18} /> {posting ? 'Saving sale…' : configurationLoading ? 'Loading controls…' : cartRefreshing ? 'Refreshing bill…' : 'Complete & print (F9)'}</button><button className="secondary-button" onClick={() => void completeSale(false)} disabled={posting || configurationLoading || cartRefreshing || Boolean(configurationError) || Boolean(cartRefreshError) || cart.length === 0}>Save without printing</button></div>
      </aside>
      {showPatientModal && <PatientModal onClose={() => setShowPatientModal(false)} onSaved={(patient) => {
        setPatients((current) => [...current.filter((item) => item.id !== patient.id), patient].sort((a, b) => a.fullName.localeCompare(b.fullName)));
        choosePatient(patient);
        setShowPatientModal(false);
        notify({ kind: 'success', message: 'Patient created and selected without clearing this bill.' });
      }} />}
      {completed && <InvoiceCompleteModal invoice={completed} onClose={() => {
        setCompleted(null);
        window.setTimeout(() => billingSearchInput.current?.focus(), 0);
      }} notify={notify} />}
    </div>
  );
}

function SalesPage({ notify }: { notify: (toast: ToastState) => void }) {
  const [sales, setSales] = useState<SaleListItem[]>([]);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [printingId, setPrintingId] = useState<number | null>(null);
  const printingRef = useRef(false);
  const loadSequence = useRef(0);
  const load = useCallback(async () => {
    const sequence = ++loadSequence.current;
    setLoading(true);
    setError('');
    try {
      const next = unwrap(await window.madina.listSales({ query, limit: 250 }));
      if (loadSequence.current === sequence) { setSales(next); setError(''); }
    }
    catch (cause) { if (loadSequence.current === sequence) setError((cause as Error).message); }
    finally { if (loadSequence.current === sequence) setLoading(false); }
  }, [query]);
  useEffect(() => { const timer = window.setTimeout(load, 160); return () => { window.clearTimeout(timer); loadSequence.current += 1; }; }, [load]);
  async function print(invoiceId: number) {
    if (printingRef.current) return;
    printingRef.current = true;
    setPrintingId(invoiceId);
    try { unwrap(await window.madina.printInvoice(invoiceId)); }
    catch (cause) { notify({ kind: 'error', message: (cause as Error).message }); }
    finally { printingRef.current = false; setPrintingId(null); }
  }
  return <div className="page-stack" data-navigation-blocked={printingId !== null ? 'true' : undefined}><section className="page-toolbar"><div className="search-box"><Search size={18} /><input value={query} onChange={(e) => setQuery(e.target.value)} maxLength={100} placeholder="Search invoice, patient or phone" /></div><span className="table-note">Posted invoices are immutable and can be reprinted</span></section><section className="panel table-panel"><div className="table-heading"><div><span className="eyebrow">Invoice register</span><h3>Showing {sales.length} sale{sales.length === 1 ? '' : 's'}</h3></div></div>{error ? <EmptyState icon={CircleAlert} title="Could not load sales" copy={error} /> : loading ? <div className="loading-panel">Loading invoices…</div> : sales.length === 0 ? <EmptyState icon={FileClock} title="No sales yet" copy="Completed bills will appear here for search and reprinting." /> : <div className="table-scroll"><table><thead><tr><th>Invoice</th><th>Date & time</th><th>Patient</th><th>Items</th><th>Payment</th><th>Total</th><th>Balance</th><th /></tr></thead><tbody>{sales.map((sale) => <tr key={sale.id}><td><strong className="code-text">{sale.invoiceNumber}</strong><small><span className={`status-pill ${sale.status === 'POSTED' ? 'in_stock' : 'out'}`}>{sale.status}</span></small></td><td><strong>{new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium' }).format(new Date(sale.createdAtUtc))}</strong><small>{new Intl.DateTimeFormat('en-IN', { timeStyle: 'short' }).format(new Date(sale.createdAtUtc))}</small></td><td><strong>{sale.patientName}</strong><small>{sale.patientPhone || 'No phone'}</small></td><td>{sale.itemCount}</td><td><span className="payment-pill">{sale.paymentMethod}</span></td><td><strong>{rupeesFromPaise(sale.totalPaise)}</strong></td><td><strong className={sale.balanceDuePaise ? 'outstanding-amount' : ''}>{sale.balanceDuePaise ? rupeesFromPaise(sale.balanceDuePaise) : 'Paid'}</strong></td><td><button className="compact-button" onClick={() => void print(sale.id)} disabled={printingId === sale.id}><Printer size={15} />{printingId === sale.id ? 'Opening…' : 'Print'}</button></td></tr>)}</tbody></table></div>}</section></div>;
}

type AdminTab = 'business' | 'billing' | 'gst' | 'operations' | 'security';
type GstProfileForm = Omit<GstTaxProfile, 'id' | 'gstBps' | 'cessBps'> & {
  gstBps: number | '';
  cessBps: number | '';
};
type EditableGstProfile = GstProfileForm & { id: number };
const emptyGstProfile: GstProfileForm = {
  code: '', name: '', taxCategory: 'TAXABLE', gstBps: 0, cessBps: 0, isActive: true, sortOrder: 100,
};

const settingsFieldMessages: Partial<Record<keyof AppSettings, [AdminTab, string]>> = {
  storeName: ['business', 'Enter a store name between 2 and 160 characters.'],
  storeSubtitle: ['business', 'Keep the subtitle to 160 characters or fewer.'],
  storeAddress: ['business', 'Keep the business address to 500 characters or fewer.'],
  storePhone: ['business', 'Keep the phone number to 20 characters or fewer.'],
  drugLicenceNumber: ['business', 'Keep the drug licence reference to 100 characters or fewer.'],
  invoicePrefix: ['business', 'Enter a 1–10 character invoice prefix using letters, numbers or hyphens.'],
  invoiceHeading: ['billing', 'Enter a bill heading between 2 and 80 characters.'],
  invoiceFooter: ['billing', 'Keep the bill footer to 500 characters or fewer.'],
  printerName: ['billing', 'Select an installed printer before enabling direct printing.'],
  gstin: ['gst', 'Enter a 15-character GSTIN or leave it blank until registration.'],
  gstRegisteredName: ['gst', 'Keep the registered name to 160 characters or fewer.'],
  gstStateCode: ['gst', 'Select a GST state from the list.'],
  gstDefaultPlaceOfSupplyCode: ['gst', 'Select a valid place of supply from the list.'],
  backupRetentionCount: ['operations', 'Enter a whole number between 7 and 365 for backup copies retained.'],
  inventoryExpiryWarningDays: ['operations', 'Select an expiry warning period.'],
  idleLockMinutes: ['security', 'Select an auto-lock timeout between 1 and 120 minutes.'],
};

function gstRateDraft(value: string): number | '' {
  return value === '' ? '' : Math.round(Number(value) * 100);
}

function ToggleSetting({ title, copy, checked, onChange, locked = false }: {
  title: string; copy: string; checked: boolean; onChange?: (checked: boolean) => void; locked?: boolean;
}) {
  return <label className={`admin-toggle ${locked ? 'locked' : ''}`}><span><strong>{title}</strong><small>{copy}</small></span><input type="checkbox" checked={checked} disabled={locked} onChange={(event) => onChange?.(event.target.checked)} /><i /></label>;
}

function BillPreview({ settings }: { settings: AppSettings }) {
  const thermal = settings.invoicePaperSize.startsWith('THERMAL');
  const compact = thermal || settings.invoiceLayout === 'COMPACT';
  return <div className={`bill-preview ${thermal ? 'thermal' : ''}`}><div className="bill-preview-paper"><header><strong>{settings.storeName || 'Your pharmacy'}</strong><span>{settings.storeAddress || 'Business address'}</span><span>{[settings.storePhone || 'Phone number', settings.drugLicenceNumber ? `DL ${settings.drugLicenceNumber}` : ''].filter(Boolean).join(' · ')}</span>{settings.gstEnabled && <span>GSTIN {settings.gstin || '—'}</span>}<b>{settings.gstEnabled ? 'TAX INVOICE' : settings.invoiceHeading}</b></header><div className="preview-meta"><span>MM/2026-27/000001</span><span>31 Oct 2026 · 4:30 pm</span></div><div className="preview-customer"><span>{settings.gstEnabled ? 'Recipient' : 'Patient'}</span><strong>Sample patient</strong></div>{settings.invoiceShowPaymentMethod && <div className="preview-customer"><span>Payment</span><strong>Cash</strong></div>}{settings.invoiceShowPatientPhone && <div className="preview-customer"><span>Phone</span><strong>98765 43210</strong></div>}{settings.invoiceShowPatientAddress && <div className="preview-customer"><span>Address</span><strong>Local address</strong></div>}<table><thead><tr><th>#</th><th>Medicine</th>{!compact && settings.gstEnabled && settings.invoiceShowHsn && <th>HSN</th>}{!compact && <th>Qty</th>}{!compact && settings.invoiceShowMrp && <th>Rate</th>}{!compact && settings.gstEnabled && settings.invoiceShowGstBreakup && <th>Tax</th>}<th>Amount</th></tr></thead><tbody><tr><td>1</td><td>Sample medicine<small>{[settings.invoiceShowBatchExpiry ? 'Batch A102 · Exp 08/2027' : '', compact ? '1 strip × ₹120.00' : '', compact && settings.gstEnabled && settings.invoiceShowHsn ? 'HSN 3004' : ''].filter(Boolean).join(' · ')}</small></td>{!compact && settings.gstEnabled && settings.invoiceShowHsn && <td>3004</td>}{!compact && <td>1 strip</td>}{!compact && settings.invoiceShowMrp && <td>₹120</td>}{!compact && settings.gstEnabled && settings.invoiceShowGstBreakup && <td>5%</td>}<td>₹120</td></tr><tr><td>2</td><td>Sample syrup<small>{[settings.invoiceShowBatchExpiry ? 'Batch S204 · Exp 11/2027' : '', compact ? '1 bottle × ₹85.00' : '', compact && settings.gstEnabled && settings.invoiceShowHsn ? 'HSN 3004' : ''].filter(Boolean).join(' · ')}</small></td>{!compact && settings.gstEnabled && settings.invoiceShowHsn && <td>3004</td>}{!compact && <td>1 bottle</td>}{!compact && settings.invoiceShowMrp && <td>₹85</td>}{!compact && settings.gstEnabled && settings.invoiceShowGstBreakup && <td>5%</td>}<td>₹85</td></tr></tbody></table>{settings.gstEnabled && settings.invoiceShowGstBreakup && <div className="preview-tax"><span>Taxable</span><strong>₹195.24</strong><span>CGST / SGST</span><strong>₹4.88</strong></div>}<div className="preview-total"><span>Total</span><strong>₹205.00</strong></div>{settings.invoiceShowPrescriber && <div className="preview-prescriber"><strong>Prescriber:</strong> Dr Sample</div>}<footer>{settings.invoiceFooter || 'Thank you'}<br />Computer-generated {settings.gstEnabled ? 'tax' : 'retail'} invoice.</footer></div></div>;
}

function SettingsPage({ notify, isActive }: { notify: (toast: ToastState) => void; isActive: boolean }) {
  const [tab, setTab] = useState<AdminTab>('business');
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [states, setStates] = useState<GstState[]>([]);
  const [profiles, setProfiles] = useState<EditableGstProfile[]>([]);
  const [printers, setPrinters] = useState<Array<{ name: string; displayName: string; description: string; isDefault?: boolean }>>([]);
  const [backups, setBackups] = useState<BackupItem[]>([]);
  const [legacyBackups, setLegacyBackups] = useState<BackupItem[]>([]);
  const [backupMeta, setBackupMeta] = useState<Pick<BackupListData, 'cloudSyncedWarning' | 'dpapiProtected'>>({
    cloudSyncedWarning: false,
    dpapiProtected: false,
  });
  const [backupHealth, setBackupHealth] = useState<BackupHealthSummary | null>(null);
  const [backupStatusLoaded, setBackupStatusLoaded] = useState(false);
  const [backupError, setBackupError] = useState('');
  const [retentionDraft, setRetentionDraft] = useState('');
  const [directory, setDirectory] = useState('');
  const [saving, setSaving] = useState(false);
  const [savingProfileId, setSavingProfileId] = useState<number | 'new' | null>(null);
  const [newProfile, setNewProfile] = useState<GstProfileForm>(emptyGstProfile);
  const [discardConfirmOpen, setDiscardConfirmOpen] = useState(false);
  const [backingUp, setBackingUp] = useState(false);
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [exportFormat, setExportFormat] = useState<'ENCRYPTED' | 'PLAINTEXT'>('ENCRYPTED');
  const [exportPassphrase, setExportPassphrase] = useState('');
  const [exportConfirmPassphrase, setExportConfirmPassphrase] = useState('');
  const [exportError, setExportError] = useState('');
  const [exporting, setExporting] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [restoreConfirmOpen, setRestoreConfirmOpen] = useState(false);
  const [protectedRestorePrompt, setProtectedRestorePrompt] = useState<{ filePath: string; sourceFileName: string } | null>(null);
  const [restorePassphrase, setRestorePassphrase] = useState('');
  const [restorePassphraseError, setRestorePassphraseError] = useState('');
  const [testingPrinter, setTestingPrinter] = useState(false);
  const [changingPin, setChangingPin] = useState(false);
  const [pinForm, setPinForm] = useState({ currentPin: '', newPin: '', confirmPin: '' });
  const [error, setError] = useState('');
  const savedSettingsRef = useRef<AppSettings | null>(null);
  const savedProfilesRef = useRef<GstTaxProfile[]>([]);
  const settingsSaveRef = useRef(false);
  const profileSaveRef = useRef(false);
  const backupOperationRef = useRef(false);
  const exportOperationRef = useRef(false);
  const restoreOperationRef = useRef(false);
  const printerTestRef = useRef(false);
  const pinChangeRef = useRef(false);
  const loadBackups = useCallback(async () => {
    try {
      const data = unwrap(await window.madina.listBackups());
      setBackups(data.backups);
      setLegacyBackups(data.legacyBackups ?? []);
      setBackupMeta({
        cloudSyncedWarning: Boolean(data.cloudSyncedWarning),
        dpapiProtected: Boolean(data.dpapiProtected),
      });
      setBackupHealth(data.health ?? null);
      setDirectory(data.directory);
      setBackupError('');
    } catch (cause) {
      setBackupError((cause as Error).message);
    } finally {
      setBackupStatusLoaded(true);
    }
  }, []);
  useEffect(() => {
    Promise.all([window.madina.getSettings(), window.madina.listGstStates(), window.madina.listGstProfiles(true)])
      .then(([settingsResult, stateResult, profileResult]) => {
        const loadedSettings = unwrap(settingsResult);
        const loadedProfiles = unwrap(profileResult);
        setStates(unwrap(stateResult));
        savedSettingsRef.current = loadedSettings;
        savedProfilesRef.current = loadedProfiles;
        setSettings(loadedSettings);
        setRetentionDraft(String(loadedSettings.backupRetentionCount));
        setProfiles(loadedProfiles);
      }).catch((cause) => setError((cause as Error).message));
  }, []);
  const refreshPrinters = useCallback(async () => {
    try { setPrinters(unwrap(await window.madina.listPrinters())); }
    catch (cause) { setError((cause as Error).message); }
  }, []);
  useEffect(() => {
    if (!isActive) return;
    void loadBackups();
    if (tab !== 'operations') return;
    const timer = window.setInterval(() => { void loadBackups(); }, 60_000);
    return () => window.clearInterval(timer);
  }, [isActive, loadBackups, tab]);
  useEffect(() => {
    if (isActive && tab === 'billing') void refreshPrinters();
  }, [isActive, refreshPrinters, tab]);
  const update = <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => setSettings((current) => current ? { ...current, [key]: value } : current);
  async function save(event: FormEvent) {
    event.preventDefault();
    if (settingsSaveRef.current || restoreOperationRef.current || !settings) return;
    const parsed = saveSettingsSchema.safeParse({
      ...settings,
      backupRetentionCount: retentionDraft.trim() ? Number(retentionDraft) : NaN,
    });
    if (!parsed.success) {
      const field = parsed.error.issues[0]?.path[0] as keyof AppSettings;
      const issue = settingsFieldMessages[field];
      if (issue) setTab(issue[0]);
      setError(issue?.[1] || 'Review the admin settings and try again.');
      return;
    }
    settingsSaveRef.current = true;
    setSaving(true);
    setError('');
    try {
      const saved = unwrap(await window.madina.saveSettings(parsed.data));
      savedSettingsRef.current = saved;
      setSettings((current) => current === settings ? saved : current);
      setRetentionDraft((current) => current === retentionDraft ? String(saved.backupRetentionCount) : current);
      notify({ kind: 'success', message: 'Admin settings saved.' });
    } catch (cause) {
      if (cause instanceof UiApiError) {
        if (cause.code === 'GST_ADDRESS_REQUIRED') setTab('business');
        else if (/GST|PLACE_OF_SUPPLY/.test(cause.code)) setTab('gst');
        else if (cause.code.startsWith('PRINTER_')) { setTab('billing'); void refreshPrinters(); }
      }
      setError((cause as Error).message);
    } finally {
      settingsSaveRef.current = false;
      setSaving(false);
    }
  }
  async function saveProfile(profile: GstProfileForm, id: number | 'new') {
    if (profileSaveRef.current || restoreOperationRef.current) return;
    const code = profile.code.trim();
    const name = profile.name.trim();
    const gstBps = profile.gstBps === '' ? 0 : profile.gstBps;
    const cessBps = profile.cessBps === '' ? 0 : profile.cessBps;
    if (!/^[A-Z0-9-]{1,30}$/i.test(code) || name.length < 2 || name.length > 100) {
      setError('Enter a profile name and a code of up to 30 letters, numbers or hyphens.');
      return;
    }
    if (![gstBps, cessBps].every((rate) => Number.isInteger(rate) && rate >= 0 && rate <= 10_000)) {
      setError('Enter GST and cess rates between 0% and 100%.');
      return;
    }
    profileSaveRef.current = true;
    setSavingProfileId(id);
    setError('');
    try {
      const saved = unwrap(await window.madina.saveGstProfile({
        profileId: id === 'new' ? undefined : id, code, name,
        taxCategory: profile.taxCategory, gstBps, cessBps,
        isActive: profile.isActive, sortOrder: profile.sortOrder,
      }));
      const replace = <T extends EditableGstProfile>(items: T[]) =>
        id === 'new' ? [...items, saved] : items.map((item) => item.id === id ? saved : item);
      savedProfilesRef.current = replace(savedProfilesRef.current);
      setProfiles(replace);
      if (id === 'new') setNewProfile(emptyGstProfile);
      notify({ kind: 'success', message: 'GST tax profile saved.' });
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      profileSaveRef.current = false;
      setSavingProfileId(null);
    }
  }
  async function createBackup() { if (backupOperationRef.current) return; backupOperationRef.current = true; setBackingUp(true); try { unwrap(await window.madina.createBackup()); await loadBackups(); notify({ kind: 'success', message: 'Verified backup created.' }); } catch (cause) { notify({ kind: 'error', message: (cause as Error).message }); } finally { backupOperationRef.current = false; setBackingUp(false); } }
  async function exportBackupToFolder() {
    if (exportOperationRef.current || restoreOperationRef.current) return;
    if (exportFormat === 'ENCRYPTED') {
      if (exportPassphrase.length < 8) {
        setExportError('Use a backup passphrase of at least 8 characters.');
        return;
      }
      if (exportPassphrase !== exportConfirmPassphrase) {
        setExportError('The backup passphrase confirmation does not match.');
        return;
      }
    }
    exportOperationRef.current = true;
    setExporting(true);
    setExportError('');
    try {
      const result = unwrap(await window.madina.exportBackup({
        format: exportFormat,
        passphrase: exportFormat === 'ENCRYPTED' ? exportPassphrase : '',
      }));
      if (result.cancelled) return;
      setExportModalOpen(false);
      setExportPassphrase('');
      setExportConfirmPassphrase('');
      notify({
        kind: 'success',
        message: result.encrypted
          ? 'Encrypted portable backup exported successfully.'
          : 'SQLite backup exported successfully.',
      });
    } catch (cause) {
      setExportError((cause as Error).message);
    } finally {
      exportOperationRef.current = false;
      setExporting(false);
    }
  }
  async function openBackupDirectory() { try { unwrap(await window.madina.openBackupDirectory()); } catch (cause) { notify({ kind: 'error', message: (cause as Error).message }); } }
  async function testPrinter() {
    if (printerTestRef.current || restoreOperationRef.current || !settings) return;
    printerTestRef.current = true;
    setTestingPrinter(true);
    setError('');
    try {
      const result = unwrap(await window.madina.testPrinter(settings));
      notify({ kind: 'success', message: result.printed ? 'Printer calibration page sent.' : 'Printer test cancelled.' });
    } catch (cause) {
      setError((cause as Error).message);
      if (cause instanceof UiApiError && cause.code.startsWith('PRINTER_')) void refreshPrinters();
    } finally {
      printerTestRef.current = false;
      setTestingPrinter(false);
    }
  }
  async function restoreBackup() {
    if (restoreOperationRef.current || backupOperationRef.current) return;
    if (document.querySelector('[data-unsaved-work="true"]')) {
      setRestoreConfirmOpen(false);
      setError('Save or discard your admin changes and finish any open bill before restoring a backup.');
      return;
    }
    restoreOperationRef.current = true;
    setRestoring(true);
    setError('');
    let restarting = false;
    try {
      const staged = unwrap(await window.madina.chooseAndStageRestore());
      if (staged.cancelled) { setRestoreConfirmOpen(false); return; }
      if (staged.needsPassphrase) {
        setRestoreConfirmOpen(false);
        setProtectedRestorePrompt({ filePath: staged.filePath, sourceFileName: staged.sourceFileName });
        setRestorePassphrase('');
        setRestorePassphraseError('');
        return;
      }
      notify({ kind: 'success', message: `${staged.sourceFileName} verified. Restarting…` });
      unwrap(await window.madina.restartApp());
      restarting = true;
    } catch (cause) {
      setRestoreConfirmOpen(false);
      setError((cause as Error).message);
    } finally {
      if (!restarting) {
        restoreOperationRef.current = false;
        setRestoring(false);
      }
    }
  }
  async function submitProtectedRestore() {
    if (!protectedRestorePrompt || restoreOperationRef.current || backupOperationRef.current) return;
    if (!restorePassphrase) {
      setRestorePassphraseError('Enter the backup export passphrase.');
      return;
    }
    restoreOperationRef.current = true;
    setRestoring(true);
    setRestorePassphraseError('');
    let restarting = false;
    try {
      const staged = unwrap(await window.madina.stageProtectedRestore({
        filePath: protectedRestorePrompt.filePath,
        passphrase: restorePassphrase,
      }));
      setProtectedRestorePrompt(null);
      setRestorePassphrase('');
      notify({ kind: 'success', message: `${staged.sourceFileName} verified. Restarting…` });
      unwrap(await window.madina.restartApp());
      restarting = true;
    } catch (cause) {
      setRestorePassphraseError((cause as Error).message);
    } finally {
      if (!restarting) {
        restoreOperationRef.current = false;
        setRestoring(false);
      }
    }
  }
  async function changePin() {
    if (pinChangeRef.current || restoreOperationRef.current) return;
    if (!/^\d{6,12}$/.test(pinForm.currentPin) || !/^\d{6,12}$/.test(pinForm.newPin)) {
      setError('Current and new PINs must each contain 6 to 12 digits.');
      return;
    }
    if (pinForm.newPin !== pinForm.confirmPin) { setError('The new PIN confirmation does not match.'); return; }
    if (pinForm.currentPin === pinForm.newPin) { setError('The new PIN must differ from your current PIN.'); return; }
    pinChangeRef.current = true;
    setChangingPin(true);
    setError('');
    try {
      unwrap(await window.madina.changeOwnerPin({ currentPin: pinForm.currentPin, newPin: pinForm.newPin }));
      setPinForm({ currentPin: '', newPin: '', confirmPin: '' });
      notify({ kind: 'success', message: 'Owner PIN changed.' });
    } catch (cause) { setError((cause as Error).message); }
    finally { pinChangeRef.current = false; setChangingPin(false); }
  }
  function discardAdminChanges() {
    if (!savedSettingsRef.current) return;
    setSettings(savedSettingsRef.current);
    setRetentionDraft(String(savedSettingsRef.current.backupRetentionCount));
    setProfiles(savedProfilesRef.current);
    setNewProfile(emptyGstProfile);
    setError('');
    setDiscardConfirmOpen(false);
  }
  if (!settings) return error ? <EmptyState icon={CircleAlert} title="Admin panel unavailable" copy={error} /> : <div className="loading-panel">Opening owner controls…</div>;
  const hasCurrentBackup = backups.some((backup) => isCurrentLocalDay(backup.createdAtUtc));
  const settingsDirty = savedSettingsRef.current !== null && (
    JSON.stringify(settings) !== JSON.stringify(savedSettingsRef.current)
    || retentionDraft !== String(savedSettingsRef.current.backupRetentionCount)
  );
  const profilesDirty = JSON.stringify(profiles) !== JSON.stringify(savedProfilesRef.current)
    || JSON.stringify(newProfile) !== JSON.stringify(emptyGstProfile);
  const adminDirty = settingsDirty || profilesDirty;
  const adminBusy = saving || savingProfileId !== null || backingUp || exporting || restoring || testingPrinter || changingPin;
  const savedPrinterUnavailable = Boolean(settings.printerName && !printers.some((printer) => printer.name === settings.printerName));
  const tabs: Array<{ id: AdminTab; label: string; copy: string; icon: typeof Building2 }> = [
    { id: 'business', label: 'Business', copy: 'Identity & numbering', icon: Building2 },
    { id: 'billing', label: 'Bill designer', copy: 'Layout & printing', icon: ReceiptText },
    { id: 'gst', label: 'GST centre', copy: 'Registration & tax rules', icon: BadgeIndianRupee },
    { id: 'operations', label: 'Operations', copy: 'Stock, patients & backup', icon: Boxes },
    { id: 'security', label: 'Security', copy: 'Owner access', icon: ShieldCheck },
  ];
  return <form noValidate onSubmit={save} data-navigation-blocked={adminBusy ? 'true' : undefined} onKeyDown={(event) => { if (event.key === 'Enter' && event.target instanceof HTMLInputElement) event.preventDefault(); }} className="admin-shell" data-unsaved-work={adminDirty ? 'true' : undefined}><aside className="panel admin-nav" role="tablist" aria-label="Admin section"><div className="admin-nav-title"><span className="eyebrow">Owner controls</span><h3>Admin panel</h3><p>Configure the system without touching code.</p></div>{tabs.map(({ id, label, copy, icon: Icon }) => <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? 'active' : ''} onClick={() => { setError(''); setTab(id); }}><Icon size={18} /><span><strong>{label}</strong><small>{copy}</small></span><ChevronRight size={15} /></button>)}<div className="admin-health"><span className="online-dot" /><div><strong>Local database active</strong><small>Review backup status in Operations</small></div></div></aside><main className="admin-content">{error && <div className="form-error" role="alert"><CircleAlert size={17} />{error}</div>}
    {backupStatusLoaded && (backupError || !hasCurrentBackup) && <div className="danger-note backup-status-alert"><CircleAlert size={18} /><div><strong>{backupError ? 'Could not verify backup status' : 'No verified backup exists for today'}</strong><span>{backupError || 'Open Operations and use “Back up now.”'}</span></div></div>}
    {tab === 'business' && <section className="panel admin-section"><div className="admin-section-head"><div><span className="eyebrow">Business identity</span><h2>Pharmacy profile</h2><p>These details appear on bills and are snapshotted when a sale is posted.</p></div></div><div className="form-grid two"><Field label="Store name *"><input required value={settings.storeName} onChange={(e) => update('storeName', e.target.value)} /></Field><Field label="Subtitle"><input value={settings.storeSubtitle} onChange={(e) => update('storeSubtitle', e.target.value)} /></Field><Field label="Phone"><input value={settings.storePhone} onChange={(e) => update('storePhone', e.target.value)} /></Field><Field label="Drug licence number"><input value={settings.drugLicenceNumber} onChange={(e) => update('drugLicenceNumber', e.target.value)} /></Field><Field label="Invoice prefix" hint="Used with financial year and an automatic sequence"><input required value={settings.invoicePrefix} onChange={(e) => update('invoicePrefix', e.target.value.toUpperCase())} /></Field><Field label="Currency"><input value="Indian Rupee (INR)" disabled /></Field><Field label="Business address"><textarea value={settings.storeAddress} onChange={(e) => update('storeAddress', e.target.value)} rows={4} /></Field></div><div className="admin-info"><ShieldCheck size={18} /><span>Invoice numbers remain unique per financial year. Posted transactions and their business details cannot be edited.</span></div></section>}
    {tab === 'billing' && <div className="bill-designer-grid"><section className="panel admin-section"><div className="admin-section-head"><div><span className="eyebrow">Print system</span><h2>Bill designer</h2><p>Choose a stable template that works on the customer’s actual printer.</p></div></div><div className="form-grid two"><Field label="Non-GST bill heading"><input value={settings.invoiceHeading} onChange={(e) => update('invoiceHeading', e.target.value)} /></Field><Field label="Paper size"><select value={settings.invoicePaperSize} onChange={(e) => update('invoicePaperSize', e.target.value as AppSettings['invoicePaperSize'])}><option value="A5">A5 — recommended</option><option value="A4">A4 full page</option><option value="THERMAL_80">80 mm thermal</option><option value="THERMAL_58">58 mm thermal</option></select></Field><Field label="Layout"><select value={settings.invoiceLayout} onChange={(e) => update('invoiceLayout', e.target.value as AppSettings['invoiceLayout'])}><option value="DETAILED">Detailed</option><option value="COMPACT">Compact</option></select></Field><Field label="Copies"><select value={settings.invoiceCopies} onChange={(e) => update('invoiceCopies', Number(e.target.value))}><option value={1}>1 copy</option><option value={2}>2 copies</option><option value={3}>3 copies</option></select></Field><Field label="Print mode"><select value={settings.printerMode} onChange={(e) => update('printerMode', e.target.value as AppSettings['printerMode'])}><option value="SYSTEM_DIALOG">System print dialog — safest</option><option value="DIRECT">Direct print to selected printer</option></select></Field><Field label="Installed printer" hint={settings.printerMode === 'DIRECT' && savedPrinterUnavailable ? 'The saved printer is unavailable. Choose an installed printer or switch to the system dialog.' : printers.length ? 'Printer names come from this computer.' : 'No printers were reported by this computer.'}><select value={settings.printerName} disabled={settings.printerMode !== 'DIRECT'} onChange={(e) => update('printerName', e.target.value)}><option value="">Select printer</option>{savedPrinterUnavailable && <option value={settings.printerName} disabled>{settings.printerName} — unavailable</option>}{printers.map((printer) => <option key={printer.name} value={printer.name}>{printer.displayName || printer.name}{printer.isDefault ? ' — default' : ''}</option>)}</select><button type="button" className="compact-button admin-printer-refresh" onClick={() => { setError(''); void refreshPrinters(); }}>Refresh printers</button></Field><Field label="Footer message"><textarea rows={3} value={settings.invoiceFooter} onChange={(e) => update('invoiceFooter', e.target.value)} /></Field></div><div className="toggle-grid"><ToggleSetting title="Patient phone" copy="Show the saved phone number" checked={settings.invoiceShowPatientPhone} onChange={(value) => update('invoiceShowPatientPhone', value)} /><ToggleSetting title="Patient address" copy="Show address when recorded" checked={settings.invoiceShowPatientAddress} onChange={(value) => update('invoiceShowPatientAddress', value)} /><ToggleSetting title="Prescriber" copy="Show prescription record" checked={settings.invoiceShowPrescriber} onChange={(value) => update('invoiceShowPrescriber', value)} /><ToggleSetting title="Batch & expiry" copy="Useful for traceability" checked={settings.invoiceShowBatchExpiry} onChange={(value) => update('invoiceShowBatchExpiry', value)} /><ToggleSetting title="HSN code" copy="Shown on GST bills" checked={settings.invoiceShowHsn} onChange={(value) => update('invoiceShowHsn', value)} /><ToggleSetting title="Selling rate column" copy="Show the per-pack selling rate" checked={settings.invoiceShowMrp} onChange={(value) => update('invoiceShowMrp', value)} /><ToggleSetting title="GST breakup" copy="CGST, SGST, UTGST or IGST" checked={settings.invoiceShowGstBreakup} onChange={(value) => update('invoiceShowGstBreakup', value)} /><ToggleSetting title="Payment label" copy="Cash, UPI, card or credit" checked={settings.invoiceShowPaymentMethod} onChange={(value) => update('invoiceShowPaymentMethod', value)} /></div></section><section className="panel preview-panel"><div className="panel-heading"><div><span className="eyebrow">Template preview</span><h3>{settings.invoicePaperSize.replace('_', ' ')}</h3></div><Printer size={21} /></div><BillPreview settings={settings} /><button type="button" className="secondary-button printer-test-button" onClick={() => void testPrinter()} disabled={adminBusy || (settings.printerMode === 'DIRECT' && (!settings.printerName || savedPrinterUnavailable))}><Printer size={16} />{testingPrinter ? 'Printing test…' : 'Print calibration test'}</button><p>{settings.printerMode === 'DIRECT' ? 'Bills print directly through the selected Windows printer driver.' : 'The Windows print dialog lets the cashier choose and confirm a printer.'} This preview follows the selected fields; final pagination and margins depend on the actual Windows printer driver.</p></section></div>}
    {tab === 'gst' && <div className="admin-stack"><section className={`panel admin-section gst-control ${settings.gstEnabled ? 'enabled' : ''}`}><div className="admin-section-head"><div><span className="eyebrow">Registration status</span><h2>GST billing</h2><p>Draft details can be prepared now. Taxes are calculated only after the owner explicitly enables GST.</p></div><label className="gst-master-switch"><input type="checkbox" checked={settings.gstEnabled} onChange={(e) => update('gstEnabled', e.target.checked)} /><span>{settings.gstEnabled ? 'GST billing enabled' : 'GST billing off'}</span></label></div><div className="gst-status-note"><ShieldCheck size={18} /><span>{settings.gstEnabled ? 'New invoices will calculate GST and print as TAX INVOICE.' : 'Current safe mode: no GST is charged or printed. Empty draft fields are allowed.'}</span></div><div className="form-grid two"><Field label="GST registered legal name"><input value={settings.gstRegisteredName} onChange={(e) => update('gstRegisteredName', e.target.value)} placeholder="Leave empty until registered" /></Field><Field label="GSTIN"><input maxLength={15} value={settings.gstin} onChange={(e) => update('gstin', e.target.value.toUpperCase())} placeholder="15-character GSTIN" /></Field><Field label="Business registration state"><select value={settings.gstStateCode} onChange={(e) => update('gstStateCode', e.target.value)}><option value="">Not selected</option>{states.map((state) => <option key={state.code} value={state.code}>{state.code} · {state.name}</option>)}</select></Field><Field label="Default place of supply"><select value={settings.gstDefaultPlaceOfSupplyCode} onChange={(e) => update('gstDefaultPlaceOfSupplyCode', e.target.value)}><option value="">Use business state</option>{states.map((state) => <option key={state.code} value={state.code}>{state.code} · {state.name}</option>)}</select></Field><Field label="Medicine prices"><select value={settings.gstPriceBasis} onChange={(e) => update('gstPriceBasis', e.target.value as AppSettings['gstPriceBasis'])}><option value="INCLUSIVE">GST inclusive — recommended for retail / MRP</option><option value="EXCLUSIVE">GST added above selling price</option></select></Field><Field label="Registration type"><input value="Regular" disabled /></Field></div><div className="admin-info"><CircleAlert size={18} /><span>Enabling GST requires a checksum-valid GSTIN, matching state code, registered name and business address. Medicines also require verified HSN and tax profiles.</span></div></section><section className="panel admin-section"><div className="admin-section-head"><div><span className="eyebrow">Calculation rules</span><h2>Editable tax profiles</h2><p>Profiles are seeded as editable defaults. Assign them to medicines only after checking the product’s HSN and applicable rate.</p></div></div><div className="gst-profile-table"><div className="gst-profile-row header"><span>Code & name</span><span>Category</span><span>GST %</span><span>Cess %</span><span>Status</span><span /></div>{profiles.map((profile) => <div className="gst-profile-row" key={profile.id}><div><input aria-label="Profile code" disabled={savingProfileId !== null} value={profile.code} onChange={(e) => setProfiles((current) => current.map((item) => item.id === profile.id ? { ...item, code: e.target.value.toUpperCase() } : item))} /><input aria-label="Profile name" disabled={savingProfileId !== null} value={profile.name} onChange={(e) => setProfiles((current) => current.map((item) => item.id === profile.id ? { ...item, name: e.target.value } : item))} /></div><select aria-label="Profile category" disabled={savingProfileId !== null} value={profile.taxCategory} onChange={(e) => setProfiles((current) => current.map((item) => item.id === profile.id ? { ...item, taxCategory: e.target.value as GstTaxProfile['taxCategory'] } : item))}><option value="TAXABLE">Taxable</option><option value="EXEMPT">Exempt</option><option value="NIL_RATED">Nil-rated</option><option value="NON_GST">Non-GST</option></select><input type="number" min="0" max="100" step="0.01" aria-label="GST %" disabled={savingProfileId !== null} value={profile.gstBps === '' ? '' : profile.gstBps / 100} onChange={(e) => setProfiles((current) => current.map((item) => item.id === profile.id ? { ...item, gstBps: gstRateDraft(e.target.value) } : item))} /><input type="number" min="0" max="100" step="0.01" aria-label="Cess %" disabled={savingProfileId !== null} value={profile.cessBps === '' ? '' : profile.cessBps / 100} onChange={(e) => setProfiles((current) => current.map((item) => item.id === profile.id ? { ...item, cessBps: gstRateDraft(e.target.value) } : item))} /><label className="mini-switch"><input type="checkbox" disabled={savingProfileId !== null} checked={profile.isActive} onChange={(e) => setProfiles((current) => current.map((item) => item.id === profile.id ? { ...item, isActive: e.target.checked } : item))} /><span>{profile.isActive ? 'Active' : 'Hidden'}</span></label><button type="button" className="compact-button" onClick={() => void saveProfile(profile, profile.id)} disabled={adminBusy}>{savingProfileId === profile.id ? 'Saving…' : 'Save'}</button></div>)}<div className="gst-profile-row new"><div><input placeholder="CODE" disabled={savingProfileId !== null} value={newProfile.code} onChange={(e) => setNewProfile((current) => ({ ...current, code: e.target.value.toUpperCase() }))} /><input placeholder="New profile name" disabled={savingProfileId !== null} value={newProfile.name} onChange={(e) => setNewProfile((current) => ({ ...current, name: e.target.value }))} /></div><select aria-label="New profile category" disabled={savingProfileId !== null} value={newProfile.taxCategory} onChange={(e) => setNewProfile((current) => ({ ...current, taxCategory: e.target.value as GstTaxProfile['taxCategory'] }))}><option value="TAXABLE">Taxable</option><option value="EXEMPT">Exempt</option><option value="NIL_RATED">Nil-rated</option><option value="NON_GST">Non-GST</option></select><input type="number" min="0" max="100" step="0.01" aria-label="New profile GST %" disabled={savingProfileId !== null} value={newProfile.gstBps === '' ? '' : newProfile.gstBps / 100} onChange={(e) => setNewProfile((current) => ({ ...current, gstBps: gstRateDraft(e.target.value) }))} /><input type="number" min="0" max="100" step="0.01" aria-label="New profile Cess %" disabled={savingProfileId !== null} value={newProfile.cessBps === '' ? '' : newProfile.cessBps / 100} onChange={(e) => setNewProfile((current) => ({ ...current, cessBps: gstRateDraft(e.target.value) }))} /><span className="status-pill in_stock">New</span><button type="button" className="compact-button" onClick={() => void saveProfile(newProfile, 'new')} disabled={!newProfile.code || !newProfile.name || adminBusy}>{savingProfileId === 'new' ? 'Adding…' : 'Add'}</button></div></div></section></div>}
    {tab === 'operations' && <div className="admin-stack"><section className="panel admin-section"><div className="admin-section-head"><div><span className="eyebrow">Daily workflow</span><h2>Inventory & customer policy</h2><p>Set convenient defaults while keeping critical pharmacy controls locked on.</p></div></div><div className="form-grid two"><Field label="Expiry warning window"><select value={settings.inventoryExpiryWarningDays} onChange={(e) => update('inventoryExpiryWarningDays', Number(e.target.value))}><option value={30}>30 days</option><option value={60}>60 days</option><option value={90}>90 days — recommended</option><option value={180}>180 days</option><option value={365}>365 days</option></select></Field><Field label="Backup copies retained"><input type="number" min="7" max="365" value={retentionDraft} onChange={(e) => setRetentionDraft(e.target.value)} /></Field></div><div className="toggle-grid"><ToggleSetting title="Patient required for every sale" copy="Walk-in billing is disabled when on" checked={settings.patientRequiredForSale} onChange={(value) => update('patientRequiredForSale', value)} /><ToggleSetting title="Block expired sales" copy="Safety control cannot be disabled" checked locked /><ToggleSetting title="Block negative stock" copy="Stock cannot be sold below zero" checked locked /><ToggleSetting title="Immutable posted invoices" copy="Corrections use audited returns" checked locked /></div></section><section className="panel admin-section"><div className="panel-heading"><div><span className="eyebrow">Data safety</span><h3>Verified local backups</h3></div><DatabaseBackup size={24} className="success-icon" /></div><p className="panel-copy">One verified backup is created daily outside cloud-synced folders. {backupMeta.dpapiProtected ? 'New automatic backups are protected at rest using Windows DPAPI (safeStorage).' : 'Verified snapshots are restricted to this local user account.'}</p>{backupMeta.cloudSyncedWarning && <div className="danger-note"><CircleAlert size={17} /><span>This backup folder appears to reside inside a cloud-synced directory (such as OneDrive). Use “Export to USB / folder” with passphrase protection for off-device copies.</span></div>}{backupHealth && <div className="backup-health-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '10px', marginBottom: '12px' }}><div className={backupHealth.localBackupAvailable && !backupHealth.localBackupStale ? 'admin-info' : 'danger-note'}><div><strong>Local backup availability</strong><span>{!backupHealth.localBackupAvailable ? 'No verified local backup found yet. Run “Back up now”.' : backupHealth.localBackupStale ? `Latest local backup is ${Math.floor(backupHealth.localBackupAgeHours ?? 0)}h old (over ${backupHealth.localMaxAgeHours}h threshold). Run “Back up now”.` : `Current local backup verified ${Math.max(0, Math.floor(backupHealth.localBackupAgeHours ?? 0))}h ago.`}</span></div></div><div className={backupHealth.offDeviceExportAvailable && !backupHealth.offDeviceExportStale ? 'admin-info' : 'backup-warning'}><div><strong>Off-device USB backup availability</strong><span>{!backupHealth.offDeviceExportAvailable ? 'No off-device export recorded yet. Local backups alone do not protect against theft or SSD failure.' : backupHealth.offDeviceExportStale ? `Last off-device USB/folder export was ${Math.floor((backupHealth.offDeviceExportAgeHours ?? 0) / 24)}d ago (over ${Math.round(backupHealth.offDeviceMaxAgeHours / 24)}d target). Export a fresh copy.` : `Off-device export recorded ${Math.floor((backupHealth.offDeviceExportAgeHours ?? 0) / 24)}d ago.`}</span></div></div></div>}{backupHealth?.aclReport.supported && <div className="admin-info"><ShieldCheck size={17} /><span>Backup folder access check: {backupHealth.aclReport.inheritanceDisabled && backupHealth.aclReport.unexpectedPrincipals.length === 0 ? 'Restricted to current Windows user, SYSTEM, and Administrators.' : `Inherited or broader Windows principals present (${backupHealth.aclReport.unexpectedPrincipals.join(', ') || 'inherited ACLs'}).`}</span></div>}<div className="backup-actions"><button type="button" className="primary-button" onClick={() => void createBackup()} disabled={adminBusy}><DatabaseBackup size={17} />{backingUp ? 'Creating…' : 'Back up now'}</button><button type="button" className="secondary-button" onClick={() => { setExportError(''); setExportModalOpen(true); }} disabled={adminBusy}><PackagePlus size={17} /> Export to USB / folder</button><button type="button" className="secondary-button" onClick={() => void openBackupDirectory()} disabled={restoring}><FolderOpen size={17} /> Open folder</button><button type="button" className="secondary-button restore-button" onClick={() => setRestoreConfirmOpen(true)} disabled={adminBusy}><RotateCcw size={17} />{restoring ? 'Verifying…' : 'Restore backup'}</button></div><div className="backup-directory"><small>Backup folder</small><span title={directory}>{directory || 'Loading…'}</span></div><div className="backup-list"><h4>Recent verified copies</h4>{backups.length === 0 ? <p>No backups found yet.</p> : backups.slice(0, 5).map((backup) => <div key={backup.filePath}><CheckCircle2 size={16} /><span><strong>{new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(backup.createdAtUtc))}</strong><small>{(backup.sizeBytes / 1024).toFixed(1)} KB · {backup.protectionMode === 'DPAPI' ? 'Encrypted (DPAPI)' : backup.protectionMode === 'PASSPHRASE' ? 'Encrypted (Passphrase)' : 'SQLite snapshot'}{backup.isLegacyLocation ? ' · Legacy folder' : ''}</small></span></div>)}</div>{legacyBackups.length > 0 && <div className="backup-list"><h4>Previous backups in legacy folder (left untouched)</h4>{legacyBackups.slice(0, 5).map((backup) => <div key={backup.filePath}><Clock3 size={16} /><span><strong>{backup.fileName}</strong><small>{new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(backup.createdAtUtc))} · {(backup.sizeBytes / 1024).toFixed(1)} KB</small></span></div>)}</div>}<div className="backup-list"><h4>Recovery checklist</h4><div><ShieldCheck size={16} /><span><strong>On this computer:</strong><small>Select “Restore backup” and pick a verified local copy, or import a portable “.mbak” file with its export passphrase.</small></span></div><div><ShieldCheck size={16} /><span><strong>On a replacement Windows PC:</strong><small>Install Madina Medical, sign in with Owner PIN setup, then restore the passphrase-protected “.mbak” from USB storage.</small></span></div><div><ShieldCheck size={16} /><span><strong>Passphrase custody:</strong><small>Keep the “.mbak” export passphrase separate from the USB drive; lost passphrases cannot be recovered.</small></span></div></div><div className="backup-warning"><CircleAlert size={17} /><span>Same-laptop backups do not protect against theft or disk failure. Regularly export a passphrase-protected backup to removable USB storage.</span></div></section></div>}
    {tab === 'security' && <section className="panel admin-section"><div className="admin-section-head"><div><span className="eyebrow">Local access</span><h2>Owner security</h2><p>The PIN is salted and hashed locally. Auto-lock triggers on inactivity, Windows sleep, or screen lock without discarding open billing drafts.</p></div></div><div className="form-grid two"><Field label="Auto-lock after inactivity" hint="Protects the terminal if left unattended"><select value={settings.idleLockMinutes} onChange={(e) => update('idleLockMinutes', Number(e.target.value))}><option value={2}>2 minutes</option><option value={3}>3 minutes</option><option value={5}>5 minutes</option><option value={10}>10 minutes</option><option value={15}>15 minutes — recommended</option><option value={30}>30 minutes</option><option value={60}>60 minutes</option></select></Field></div><div className="security-card"><div className="form-grid three"><Field label="Current PIN"><input type="password" inputMode="numeric" minLength={6} maxLength={12} value={pinForm.currentPin} onChange={(e) => setPinForm((current) => ({ ...current, currentPin: e.target.value.replace(/\D/g, '') }))} /></Field><Field label="New PIN"><input type="password" inputMode="numeric" minLength={6} maxLength={12} value={pinForm.newPin} onChange={(e) => setPinForm((current) => ({ ...current, newPin: e.target.value.replace(/\D/g, '') }))} /></Field><Field label="Confirm new PIN"><input type="password" inputMode="numeric" minLength={6} maxLength={12} value={pinForm.confirmPin} onChange={(e) => setPinForm((current) => ({ ...current, confirmPin: e.target.value.replace(/\D/g, '') }))} /></Field></div><button type="button" className="secondary-button" disabled={changingPin || !pinForm.currentPin || !pinForm.newPin || !pinForm.confirmPin} onClick={() => void changePin()}><KeyRound size={16} />{changingPin ? 'Changing…' : 'Change owner PIN'}</button></div><div className="admin-info"><ShieldCheck size={18} /><span>Repeated incorrect PIN attempts escalate temporary lockouts up to 15 minutes. Multi-user roles can be added later without changing transaction history.</span></div></section>}
    <div className="admin-savebar">
      <div><CheckCircle2 size={17} /><span><strong>{profilesDirty ? 'Unsaved tax profiles' : settingsDirty ? 'Unsaved admin settings' : 'Admin settings saved'}</strong><small>{profilesDirty ? 'Save each edited profile in GST centre, or discard your edits.' : 'Settings apply to future operations.'}</small></span></div>
      <div className="admin-save-actions">
        {adminDirty && <button type="button" className="secondary-button" disabled={adminBusy} onClick={() => setDiscardConfirmOpen(true)}>Discard changes</button>}
        <button type="submit" className="primary-button" disabled={adminBusy}>{saving ? 'Saving controls…' : 'Save admin settings'}</button>
      </div>
    </div>
    {discardConfirmOpen && <Modal title="Discard unsaved admin changes?" description="The admin panel will return to its last saved values." onClose={() => setDiscardConfirmOpen(false)}>
      <div className="form-actions"><button type="button" className="secondary-button" onClick={() => setDiscardConfirmOpen(false)}>Keep editing</button><button type="button" className="primary-button danger-action" onClick={discardAdminChanges}>Discard admin changes</button></div>
    </Modal>}
    {exportModalOpen && <Modal title="Export portable backup" description="Save a verified backup copy to a USB drive or external folder." onClose={() => { if (!exporting) setExportModalOpen(false); }} busy={exporting}><div className="form-stack">{exportError && <div className="form-error"><CircleAlert size={17} />{exportError}</div>}<Field label="Protection format"><select value={exportFormat} onChange={(e) => { setExportFormat(e.target.value as 'ENCRYPTED' | 'PLAINTEXT'); setExportError(''); }}><option value="ENCRYPTED">Encrypted portable backup (.mbak) — recommended for USB</option><option value="PLAINTEXT">Unencrypted SQLite copy (.sqlite3)</option></select></Field>{exportFormat === 'ENCRYPTED' ? <><div className="safety-note"><ShieldCheck size={17} /><span>Keep this passphrase in a safe offline place. Unlike local DPAPI backups, a passphrase-protected backup can be restored on a replacement laptop.</span></div><Field label="Backup passphrase (min 8 characters)"><input type="password" minLength={8} maxLength={128} value={exportPassphrase} onChange={(e) => setExportPassphrase(e.target.value)} autoFocus /></Field><Field label="Confirm passphrase"><input type="password" minLength={8} maxLength={128} value={exportConfirmPassphrase} onChange={(e) => setExportConfirmPassphrase(e.target.value)} /></Field></> : <div className="danger-note"><CircleAlert size={17} /><span>An unencrypted SQLite copy contains readable patient and financial records. Store it only in a physically secured location.</span></div>}<div className="form-actions"><button type="button" className="secondary-button" disabled={exporting} onClick={() => setExportModalOpen(false)}>Cancel</button><button type="button" className="primary-button" disabled={exporting} onClick={() => void exportBackupToFolder()}><PackagePlus size={16} /> {exporting ? 'Exporting…' : 'Choose destination & export'}</button></div></div></Modal>}
    {protectedRestorePrompt && <Modal title="Unlock protected backup" description={`Enter the export passphrase for ${protectedRestorePrompt.sourceFileName}.`} onClose={() => { if (!restoring) { setProtectedRestorePrompt(null); setRestorePassphrase(''); setRestorePassphraseError(''); } }} busy={restoring}><div className="form-stack">{restorePassphraseError && <div className="form-error"><CircleAlert size={17} />{restorePassphraseError}</div>}<Field label="Backup passphrase"><input type="password" value={restorePassphrase} onChange={(e) => setRestorePassphrase(e.target.value)} autoFocus /></Field><div className="form-actions"><button type="button" className="secondary-button" disabled={restoring} onClick={() => { setProtectedRestorePrompt(null); setRestorePassphrase(''); setRestorePassphraseError(''); }}>Cancel</button><button type="button" className="primary-button danger-action" disabled={restoring} onClick={() => void submitProtectedRestore()}><RotateCcw size={16} /> {restoring ? 'Verifying & staging…' : 'Verify passphrase and restore'}</button></div></div></Modal>}
    {restoreConfirmOpen && <Modal title="Restore a pharmacy backup?" description="Review this carefully before choosing a file." onClose={() => setRestoreConfirmOpen(false)} busy={restoring}><div className="restore-confirm"><div className="danger-note"><CircleAlert size={19} /><div><strong>Current data will be replaced after restart</strong><span>The selected backup is verified first, and a safety copy of the current database is created automatically.</span></div></div><ul><li>Choose only a backup created by Madina Medical.</li><li>Do not switch off the laptop while verification or restart is in progress.</li><li>If you only need an older invoice, cancel and use Sales history instead.</li></ul><div className="form-actions"><button type="button" className="secondary-button" disabled={restoring} onClick={() => setRestoreConfirmOpen(false)}>Cancel</button><button type="button" className="primary-button danger-action" disabled={restoring} onClick={() => void restoreBackup()}><RotateCcw size={16} /> {restoring ? 'Verifying backup…' : 'Choose backup and restore'}</button></div></div></Modal>}</main></form>;
}

function Workspace({
  onLocked,
  billingDraft,
  onBillingDraftChange,
}: {
  onLocked: (status: AuthStatus) => void;
  billingDraft: BillingDraft | null;
  onBillingDraftChange: (draft: BillingDraft | null) => void;
}) {
  const [page, setPage] = useState<PageId>(() => pageFromHash(window.location.hash)); const [toast, setToast] = useState<ToastState>(null); const [storeName, setStoreName] = useState('Madina Medical');
  const [returnsMode, setReturnsMode] = useState<ReturnsMode>(() => returnsModeFromHash(window.location.hash));
  const [medicineFilter, setMedicineFilter] = useState<MedicineFilter>('ALL');
  const [billingFocusSignal, setBillingFocusSignal] = useState(0);
  const medicineNavigation = useRef<string | null>(null);
  const pageRef = useRef(page);
  const returnsModeRef = useRef(returnsMode);
  pageRef.current = page;
  returnsModeRef.current = returnsMode;
  const current = useMemo(() => navItems.find((item) => item.id === page)!, [page]);
  const canLeaveCurrentDialog = useCallback(() => {
    if (document.querySelector('[data-navigation-blocked="true"]')) {
      setToast({ kind: 'error', message: 'The current transaction is still being saved. Wait for it to finish before changing pages.' });
      return false;
    }
    const visibleDialog = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]'))
      .some((dialog) => dialog.getClientRects().length > 0);
    if (!visibleDialog) return true;
    setToast({ kind: 'error', message: 'Finish or close the open dialog before changing pages.' });
    return false;
  }, []);
  const navigate = useCallback((next: PageId) => {
    if (!canLeaveCurrentDialog()) return;
    setPage(next);
    const nextHash = hashForPage(next);
    if (window.location.hash !== nextHash) window.location.hash = nextHash;
  }, [canLeaveCurrentDialog]);
  const navigateReturns = useCallback((mode: ReturnsMode) => {
    if (!canLeaveCurrentDialog()) return;
    setReturnsMode(mode);
    setPage('returns');
    const nextHash = hashForReturnsMode(mode);
    if (window.location.hash !== nextHash) window.location.hash = nextHash;
  }, [canLeaveCurrentDialog]);
  const navigateMedicines = useCallback((filter: MedicineFilter) => {
    if (!canLeaveCurrentDialog()) return;
    setMedicineFilter(filter);
    setPage('medicines');
    const nextHash = hashForPage('medicines');
    if (window.location.hash !== nextHash) {
      medicineNavigation.current = window.location.href;
      window.location.hash = nextHash;
    }
  }, [canLeaveCurrentDialog]);
  useEffect(() => {
    const initial = pageFromHash(window.location.hash);
    const normalizedInitialHash = initial === 'returns'
      ? hashForReturnsMode(returnsModeFromHash(window.location.hash))
      : hashForPage(initial);
    if (window.location.hash !== normalizedInitialHash) window.history.replaceState(null, '', normalizedInitialHash);
    const syncFromHash = (event: HashChangeEvent) => {
      const chosenMedicineFilter = medicineNavigation.current === event.oldURL;
      medicineNavigation.current = null;
      const transactionSaving = Boolean(document.querySelector('[data-navigation-blocked="true"]'));
      const visibleDialog = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]'))
        .some((dialog) => dialog.getClientRects().length > 0);
      if (transactionSaving || visibleDialog) {
        const currentHash = pageRef.current === 'returns'
          ? hashForReturnsMode(returnsModeRef.current)
          : hashForPage(pageRef.current);
        window.history.replaceState(null, '', currentHash);
        setToast({
          kind: 'error',
          message: transactionSaving
            ? 'The current transaction is still being saved. Wait for it to finish before changing pages.'
            : 'Finish or close the open dialog before changing pages.',
        });
        return;
      }
      const nextPage = pageFromHash(window.location.hash);
      if (nextPage === 'medicines' && !chosenMedicineFilter) setMedicineFilter('ALL');
      setPage(nextPage);
      if (nextPage === 'returns') setReturnsMode(returnsModeFromHash(window.location.hash));
    };
    window.addEventListener('hashchange', syncFromHash);
    return () => window.removeEventListener('hashchange', syncFromHash);
  }, []);
  useEffect(() => { window.madina.getSettings().then((result) => { if (result.ok) setStoreName(result.data.storeName); }); }, [page]);
  useEffect(() => { if (!toast) return; const timer = window.setTimeout(() => setToast(null), 3500); return () => window.clearTimeout(timer); }, [toast]);
  useEffect(() => { const handler = (event: KeyboardEvent) => { if (event.key === 'F2') { event.preventDefault(); navigate('billing'); setBillingFocusSignal((count) => count + 1); } }; window.addEventListener('keydown', handler); return () => window.removeEventListener('keydown', handler); }, [navigate]);
  useEffect(() => {
    const protectDrafts = (event: BeforeUnloadEvent) => {
      if (!document.querySelector('[data-unsaved-work="true"], [data-navigation-blocked="true"]')) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', protectDrafts);
    return () => window.removeEventListener('beforeunload', protectDrafts);
  }, []);
  useEffect(() => {
    let lastPingMs = 0;
    const notifyActivity = () => {
      const now = Date.now();
      if (now - lastPingMs < 10_000) return;
      lastPingMs = now;
      void window.madina.touchSession().catch(() => {});
    };
    window.addEventListener('pointerdown', notifyActivity, { passive: true });
    window.addEventListener('keydown', notifyActivity, { passive: true });
    window.addEventListener('input', notifyActivity, { passive: true });
    window.addEventListener('focus', notifyActivity);
    return () => {
      window.removeEventListener('pointerdown', notifyActivity);
      window.removeEventListener('keydown', notifyActivity);
      window.removeEventListener('input', notifyActivity);
      window.removeEventListener('focus', notifyActivity);
    };
  }, []);
  async function lock() {
    if (!canLeaveCurrentDialog()) return;
    if (document.querySelector('[data-unsaved-work="true"]')) {
      setToast({ kind: 'error', message: 'Finish the current bill or save admin changes before locking the app.' });
      return;
    }
    try { onLocked(unwrap(await window.madina.lockApp())); }
    catch (cause) { setToast({ kind: 'error', message: (cause as Error).message }); }
  }

  let pageContent: React.ReactNode = null;
  if (page === 'dashboard') pageContent = <DashboardPage onNavigate={navigate} onOpenMedicines={navigateMedicines} />;
  if (page === 'medicines') pageContent = <MedicinesPage notify={setToast} initialFilter={medicineFilter} />;
  if (page === 'purchases') pageContent = <PurchasesPage notify={setToast} onOpenSuppliers={() => navigate('suppliers')} />;
  if (page === 'suppliers') pageContent = <SuppliersPage notify={setToast} />;
  if (page === 'patients') pageContent = <PatientsPage notify={setToast} />;
  if (page === 'sales') pageContent = <SalesPage notify={setToast} />;
  if (page === 'returns') pageContent = <ReturnsPage notify={setToast} mode={returnsMode} onModeChange={navigateReturns} />;
  if (page === 'expiry') pageContent = <ExpiryPage onOpenCorrections={() => navigateReturns('adjustments')} />;
  if (page === 'reports') pageContent = <ReportsPage />;

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand"><div className="brand-mark"><Pill size={24} /></div><div><strong>{storeName}</strong><span>Offline pharmacy</span></div></div>
        <nav aria-label="Main workspace">
          <span className="nav-label">Workspace</span>
          {navItems.map(({ id, label, icon: Icon, shortcut }) => (
            <button key={id} className={page === id ? 'active' : ''} aria-current={page === id ? 'page' : undefined} onClick={() => { if (id === 'medicines') navigateMedicines('ALL'); else navigate(id); }}>
              <Icon size={19} /><span>{label}</span>{shortcut && <kbd>{shortcut}</kbd>}
            </button>
          ))}
        </nav>
        <div className="offline-card"><span className="online-dot" /><div><strong>Offline & private</strong><small>Data stays on this laptop</small></div></div>
        <div className="foundation-badge"><ShieldCheck size={16} /> Transaction-safe POS</div>
      </aside>
      <main className="workspace">
        <header className="topbar">
          <div><span className="breadcrumb">Madina Medical <ChevronRight size={13} /> {current.label}</span><h1>{current.label}</h1></div>
          <div className="top-status"><span><span className="online-dot" /> Local database ready</span><button className="top-lock-button" onClick={() => void lock()} aria-label="Lock application"><LockKeyhole size={16} /> Lock</button><button className="avatar" onClick={() => navigate('settings')} aria-label="Open settings">MM</button></div>
        </header>
        <div className="content">
      {page !== 'billing' && page !== 'settings' && (
            <PageErrorBoundary key={page} pageName={current.label} onGoHome={() => navigate('dashboard')}>
              {pageContent}
            </PageErrorBoundary>
          )}
          <div className="page-cache" hidden={page !== 'billing'}>
            <PageErrorBoundary pageName="New bill" onGoHome={() => navigate('dashboard')}>
              <BillingPage
                notify={setToast}
                isActive={page === 'billing'}
                focusSearchSignal={billingFocusSignal}
                initialDraft={billingDraft}
                onDraftChange={onBillingDraftChange}
              />
            </PageErrorBoundary>
          </div>
          <div className="page-cache" hidden={page !== 'settings'}>
            <PageErrorBoundary pageName="Settings & backup" onGoHome={() => navigate('dashboard')}>
              <SettingsPage notify={setToast} isActive={page === 'settings'} />
            </PageErrorBoundary>
          </div>
        </div>
      </main>
      {toast && <div className={`toast ${toast.kind}`} role={toast.kind === 'error' ? 'alert' : 'status'} aria-live="polite">{toast.kind === 'success' ? <CheckCircle2 size={18} /> : <CircleAlert size={18} />}{toast.message}</div>}
    </div>
  );
}

function AuthScreen({
  status,
  onAuthenticated,
  hasPausedDraft = false,
}: {
  status: AuthStatus;
  onAuthenticated: (status: AuthStatus) => void;
  hasPausedDraft?: boolean;
}) {
  const [ownerName, setOwnerName] = useState('Store Owner');
  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [lockedUntilMs, setLockedUntilMs] = useState(() => (
    status.lockedUntilUtc ? new Date(status.lockedUntilUtc).getTime() : 0
  ));
  const [nowMs, setNowMs] = useState(() => Date.now());
  const savingRef = useRef(false);

  useEffect(() => {
    setLockedUntilMs(status.lockedUntilUtc ? new Date(status.lockedUntilUtc).getTime() : 0);
    setNowMs(Date.now());
  }, [status.lockedUntilUtc]);

  const lockSecondsRemaining = lockedUntilMs > nowMs
    ? Math.max(0, Math.ceil((lockedUntilMs - nowMs) / 1000))
    : 0;

  useEffect(() => {
    if (lockSecondsRemaining <= 0) return undefined;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [lockSecondsRemaining]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (savingRef.current || lockSecondsRemaining > 0) return;
    if (status.setupRequired && ownerName.trim().length < 2) {
      setError('Enter the owner’s name.');
      return;
    }
    if (!/^\d{6,12}$/.test(pin)) {
      setError('PIN must contain 6 to 12 digits.');
      return;
    }
    if (status.setupRequired && pin !== confirmPin) {
      setError('PIN confirmation does not match.');
      return;
    }
    savingRef.current = true;
    setSaving(true); setError('');
    try {
      const authenticated = status.setupRequired
        ? unwrap(await window.madina.setupOwner({ ownerName: ownerName.trim(), pin }))
        : unwrap(await window.madina.unlockApp(pin));
      onAuthenticated(authenticated);
    } catch (cause) {
      const message = (cause as Error).message;
      setError(message);
      setPin(''); setConfirmPin('');
      const match = /(\d+)\s+seconds?/i.exec(message);
      if (cause instanceof UiApiError && cause.code === 'AUTH_TEMPORARILY_LOCKED' && match) {
        const seconds = Number(match[1]);
        const until = Date.now() + seconds * 1000;
        setLockedUntilMs(until);
        setNowMs(Date.now());
      }
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }
  return <main className="auth-shell"><section className="auth-card"><div className="auth-brand"><div className="brand-mark"><Pill size={28} /></div><div><strong>Madina Medical</strong><span>Offline pharmacy system</span></div></div><div className="auth-icon"><LockKeyhole size={30} /></div><span className="eyebrow">{status.setupRequired ? 'First-time security setup' : 'Owner access'}</span><h1>{status.setupRequired ? 'Protect pharmacy records' : `Welcome back${status.ownerName ? `, ${status.ownerName}` : ''}`}</h1><p>{status.setupRequired ? 'Create the local owner PIN used to open this app. It stays on this laptop and is stored only as a secure hash.' : 'Enter the owner PIN to access billing, inventory, patient records and reports.'}</p>{hasPausedDraft && !status.setupRequired && <div className="safety-note"><ShieldCheck size={17} /><span>An unfinished bill draft is safely paused in memory and will resume once you unlock.</span></div>}<form onSubmit={submit} className="form-stack auth-form">{lockSecondsRemaining > 0 && <div className="form-error" role="alert"><CircleAlert size={17} />Too many incorrect attempts. Try again in {lockSecondsRemaining} seconds.</div>}{error && lockSecondsRemaining <= 0 && <div className="form-error" role="alert"><CircleAlert size={17} />{error}</div>}{status.setupRequired && <Field label="Owner name"><input required minLength={2} maxLength={100} value={ownerName} onChange={(event) => setOwnerName(event.target.value)} autoFocus /></Field>}<Field label={status.setupRequired ? 'Create PIN (6–12 digits)' : 'Owner PIN'}><input required type="password" inputMode="numeric" pattern="[0-9]{6,12}" minLength={6} maxLength={12} value={pin} onChange={(event) => setPin(event.target.value.replace(/\D/g, ''))} autoFocus={!status.setupRequired} /></Field>{status.setupRequired && <Field label="Confirm PIN"><input required type="password" inputMode="numeric" pattern="[0-9]{6,12}" minLength={6} maxLength={12} value={confirmPin} onChange={(event) => setConfirmPin(event.target.value.replace(/\D/g, ''))} /></Field>}<button className="primary-button auth-submit" disabled={saving || lockSecondsRemaining > 0}><KeyRound size={17} />{saving ? 'Checking…' : lockSecondsRemaining > 0 ? `Locked (${lockSecondsRemaining}s)` : status.setupRequired ? 'Create owner access' : 'Unlock Madina Medical'}</button></form><div className="auth-privacy"><ShieldCheck size={16} /><span>No internet or cloud account is required. Restarting the app locks it again.</span></div></section></main>;
}

export default function App() {
  const [auth, setAuth] = useState<AuthStatus | null>(null);
  const [error, setError] = useState('');
  const [pausedBillingDraft, setPausedBillingDraft] = useState<BillingDraft | null>(null);
  const loadAuth = useCallback(() => {
    setError('');
    setAuth(null);
    window.madina.getAuthStatus().then((result) => {
      try { setAuth(unwrap(result)); }
      catch (cause) { setError((cause as Error).message); }
    }).catch((cause) => setError((cause as Error).message));
  }, []);
  useEffect(() => { loadAuth(); }, [loadAuth]);
  useEffect(() => {
    if (!window.madina.onAuthLocked) return undefined;
    return window.madina.onAuthLocked(({ status }) => {
      setAuth(status);
    });
  }, []);
  if (error) return <main className="auth-shell"><section className="auth-card auth-recovery"><div className="auth-icon"><CircleAlert size={30} /></div><span className="eyebrow">Local startup check</span><h1>Madina Medical could not open</h1><div className="form-error"><CircleAlert size={17} />{error}</div><p>Your saved database has not been intentionally changed. Retry once; if this continues, close the app and contact support before restoring a backup.</p><button className="primary-button auth-submit" onClick={loadAuth}><RotateCcw size={17} /> Retry opening</button></section></main>;
  if (!auth) return <main className="auth-shell"><div className="loading-panel">Opening secure local database…</div></main>;
  if (!auth.unlocked) return <AuthScreen status={auth} onAuthenticated={setAuth} hasPausedDraft={Boolean(pausedBillingDraft && pausedBillingDraft.cart.length > 0)} />;
  return <Workspace onLocked={setAuth} billingDraft={pausedBillingDraft} onBillingDraftChange={setPausedBillingDraft} />;
}
