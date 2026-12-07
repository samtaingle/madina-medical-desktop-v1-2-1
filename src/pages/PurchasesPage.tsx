import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CircleAlert, Eye, PackagePlus, Plus, ReceiptText, Search, ShieldCheck, Trash2, Truck } from 'lucide-react';
import { Modal } from '../components/Modal';
import { exclusiveTaxPaise, formatDate, formatStock, paiseFromRupees, rupeesFromPaise, unwrap } from '../lib';
import type { Medicine, PurchaseDetail, PurchaseListItem, Supplier } from '../types';
import { isKnownGstStateCode, validateGstin } from '../../electron/core/gst';

type Notify = (toast: { kind: 'success' | 'error'; message: string }) => void;

type DraftLine = {
  localId: string;
  medicineId: number;
  medicineName: string;
  unitsPerPack: number;
  packLabel: string;
  baseUnit: string;
  batchNumber: string;
  expiryDate: string;
  expiryPrecision: 'DAY' | 'MONTH';
  manufacturingDate: string;
  purchasedPacks: number;
  purchasedLooseUnits: number;
  freePacks: number;
  freeLooseUnits: number;
  purchasePricePaisePerPack: number;
  sellingPricePaisePerPack: number;
  mrpPaisePerPack: number;
  discountPaise: number;
  gstBps: number;
  cessBps: number;
  rackLocation: string;
};

function todayLocalIso(): string {
  const now = new Date();
  const offset = now.getTimezoneOffset() * 60_000;
  return new Date(now.getTime() - offset).toISOString().slice(0, 10);
}

function monthEndIso(month: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  if (!match) return '';
  const year = Number(match[1]);
  const monthNumber = Number(match[2]);
  if (monthNumber < 1 || monthNumber > 12) return '';
  const finalDay = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  return `${match[1]}-${match[2]}-${String(finalDay).padStart(2, '0')}`;
}

function lineAmounts(line: DraftLine) {
  const purchasedBase = (line.purchasedPacks * line.unitsPerPack) + line.purchasedLooseUnits;
  const freeBase = (line.freePacks * line.unitsPerPack) + line.freeLooseUnits;
  const subtotalPaise = Math.round((purchasedBase * line.purchasePricePaisePerPack) / line.unitsPerPack);
  const taxablePaise = Math.max(0, subtotalPaise - line.discountPaise);
  const taxPaise = exclusiveTaxPaise(taxablePaise, line.gstBps, line.cessBps);
  return {
    purchasedBase,
    freeBase,
    receivedBase: purchasedBase + freeBase,
    subtotalPaise,
    taxPaise,
    totalPaise: taxablePaise + taxPaise,
  };
}

function PurchaseDetailModal({ purchaseId, onClose }: { purchaseId: number; onClose: () => void }) {
  const [purchase, setPurchase] = useState<PurchaseDetail | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    window.madina.getPurchase(purchaseId).then((result) => {
      try { setPurchase(unwrap(result)); } catch (cause) { setError((cause as Error).message); }
    }).catch((cause) => setError((cause as Error).message));
  }, [purchaseId]);

  return (
    <Modal title="Purchase invoice" description="Immutable supplier invoice and stock-receipt record." onClose={onClose} wide>
      {error ? <div className="form-error"><CircleAlert size={17} />{error}</div> : !purchase ? <div className="loading-panel">Loading purchase…</div> : (
        <div className="purchase-detail">
          <div className="detail-summary-grid">
            <div><small>Supplier</small><strong>{purchase.supplierName}</strong><span>{purchase.supplierGstin || purchase.supplierDrugLicenceNumber || 'No tax/licence reference recorded'}</span></div>
            <div><small>Supplier invoice</small><strong>{purchase.supplierInvoiceNumber}</strong><span>{formatDate(purchase.invoiceDate)}</span></div>
            <div><small>Invoice total</small><strong>{rupeesFromPaise(purchase.totalPaise)}</strong><span>{purchase.lineCount} batch line{purchase.lineCount === 1 ? '' : 's'}</span></div>
          </div>
          <div className="table-scroll purchase-lines-table"><table><thead><tr><th>Medicine / batch</th><th>Purchased</th><th>Free</th><th>Purchase rate</th><th>MRP</th><th>Line total</th></tr></thead><tbody>{purchase.lines.map((line) => (
            <tr key={line.id}>
              <td><strong>{line.medicineName}</strong><small>Batch {line.batchNumber} · Exp {formatDate(line.expiryDate)}</small></td>
              <td><strong>{formatStock(line.purchasedQuantityBase, line.unitsPerPack, line.packLabel, line.baseUnit)}</strong></td>
              <td><strong>{line.freeQuantityBase ? formatStock(line.freeQuantityBase, line.unitsPerPack, line.packLabel, line.baseUnit) : '—'}</strong></td>
              <td><strong>{rupeesFromPaise(line.purchasePricePaisePerPack)}</strong><small>per {line.packLabel.toLowerCase()}</small></td>
              <td><strong>{rupeesFromPaise(line.mrpPaisePerPack)}</strong></td>
              <td><strong>{rupeesFromPaise(line.lineTotalPaise)}</strong>{line.taxPaise > 0 && <small>Includes {rupeesFromPaise(line.taxPaise)} tax</small>}</td>
            </tr>
          ))}</tbody></table></div>
          <div className="purchase-total-strip"><span>Subtotal <strong>{rupeesFromPaise(purchase.subtotalPaise)}</strong></span><span>Discount <strong>− {rupeesFromPaise(purchase.discountPaise)}</strong></span><span>Tax <strong>{rupeesFromPaise(purchase.taxPaise)}</strong></span><span className="grand">Total <strong>{rupeesFromPaise(purchase.totalPaise)}</strong></span></div>
          {purchase.notes && <div className="safety-note"><ReceiptText size={17} /><span>{purchase.notes}</span></div>}
        </div>
      )}
    </Modal>
  );
}

function PurchaseModal({ suppliers, medicines, onClose, onSaved }: {
  suppliers: Supplier[];
  medicines: Medicine[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [header, setHeader] = useState({ supplierId: '', supplierInvoiceNumber: '', invoiceDate: todayLocalIso(), notes: '' });
  const [draft, setDraft] = useState({
    medicineId: '', batchNumber: '', expiryDate: '', expiryPrecision: 'DAY' as 'DAY' | 'MONTH',
    manufacturingDate: '', purchasedPacks: '', purchasedLooseUnits: '0', freePacks: '0',
    freeLooseUnits: '0', purchasePrice: '', sellingPrice: '', mrp: '', discount: '0',
    gstRate: '', cessRate: '', rackLocation: '',
  });
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [supplierQuery, setSupplierQuery] = useState('');
  const [supplierOptions, setSupplierOptions] = useState(suppliers);
  const [selectedSupplier, setSelectedSupplier] = useState<Supplier | null>(null);
  const [supplierSearching, setSupplierSearching] = useState(false);
  const [medicineQuery, setMedicineQuery] = useState('');
  const [medicineOptions, setMedicineOptions] = useState(medicines);
  const [selectedMedicine, setSelectedMedicine] = useState<Medicine | null>(null);
  const [medicineSearching, setMedicineSearching] = useState(false);
  const [businessStateCode, setBusinessStateCode] = useState('');
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const requestId = useRef(crypto.randomUUID());
  const supplierSearchSequence = useRef(0);
  const medicineSearchSequence = useRef(0);
  const savingRef = useRef(false);
  const totals = useMemo(() => lines.reduce((sum, line) => {
    const amounts = lineAmounts(line);
    return {
      subtotalPaise: sum.subtotalPaise + amounts.subtotalPaise,
      discountPaise: sum.discountPaise + line.discountPaise,
      taxPaise: sum.taxPaise + amounts.taxPaise,
      totalPaise: sum.totalPaise + amounts.totalPaise,
    };
  }, { subtotalPaise: 0, discountPaise: 0, taxPaise: 0, totalPaise: 0 }), [lines]);
  const hasDraft = Boolean(
    header.supplierId || header.supplierInvoiceNumber || header.notes || lines.length
    || medicineQuery || draft.medicineId || draft.batchNumber || draft.expiryDate
    || draft.manufacturingDate || draft.purchasedPacks || draft.purchasePrice
    || draft.sellingPrice || draft.mrp || draft.rackLocation || draft.gstRate || draft.cessRate
    || draft.expiryPrecision !== 'DAY' || draft.purchasedLooseUnits !== '0'
    || draft.freePacks !== '0' || draft.freeLooseUnits !== '0' || draft.discount !== '0',
  );

  const updateHeader = (key: keyof typeof header, value: string) => setHeader((current) => ({ ...current, [key]: value }));
  const updateDraft = (key: keyof typeof draft, value: string) => setDraft((current) => ({ ...current, [key]: value }));
  const changeExpiryPrecision = (precision: 'DAY' | 'MONTH') => setDraft((current) => ({
    ...current,
    expiryPrecision: precision,
    expiryDate: precision === 'MONTH' && current.expiryDate
      ? monthEndIso(current.expiryDate.slice(0, 7))
      : current.expiryDate,
  }));

  useEffect(() => {
    let active = true;
    window.madina.getSettings().then((result) => {
      try {
        const settings = unwrap(result);
        if (active) setBusinessStateCode(settings.gstStateCode.trim());
      } catch (cause) {
        if (active) setError((cause as Error).message);
      }
    }).catch((cause) => { if (active) setError((cause as Error).message); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    const sequence = ++supplierSearchSequence.current;
    const timer = window.setTimeout(async () => {
      setSupplierSearching(true);
      try {
        const result = unwrap(await window.madina.listSuppliers(supplierQuery.trim()));
        if (supplierSearchSequence.current !== sequence) return;
        setSupplierOptions(result);
      } catch (cause) {
        if (supplierSearchSequence.current === sequence) setError((cause as Error).message);
      } finally {
        if (supplierSearchSequence.current === sequence) setSupplierSearching(false);
      }
    }, supplierQuery.trim() ? 180 : 0);
    return () => {
      window.clearTimeout(timer);
      if (supplierSearchSequence.current === sequence) supplierSearchSequence.current += 1;
    };
  }, [supplierQuery]);

  useEffect(() => {
    const sequence = ++medicineSearchSequence.current;
    const timer = window.setTimeout(async () => {
      setMedicineSearching(true);
      try {
        const result = unwrap(await window.madina.listMedicines({
          query: medicineQuery.trim(),
          filter: 'ALL',
        }));
        if (medicineSearchSequence.current !== sequence) return;
        const completed = result.filter((medicine) => medicine.completionStatus === 'COMPLETE');
        setMedicineOptions(completed);
      } catch (cause) {
        if (medicineSearchSequence.current === sequence) setError((cause as Error).message);
      } finally {
        if (medicineSearchSequence.current === sequence) setMedicineSearching(false);
      }
    }, medicineQuery.trim() ? 180 : 0);
    return () => {
      window.clearTimeout(timer);
      if (medicineSearchSequence.current === sequence) medicineSearchSequence.current += 1;
    };
  }, [medicineQuery]);

  function selectMedicine(value: string) {
    const medicine = medicineOptions.find((item) => item.id === Number(value)) ?? null;
    setSelectedMedicine(medicine);
    setDraft((current) => ({
      ...current,
      medicineId: value,
      gstRate: medicine?.defaultGstBps ? String(medicine.defaultGstBps / 100) : '',
      cessRate: medicine?.gstCessBps ? String(medicine.gstCessBps / 100) : '',
      rackLocation: medicine?.rackLocation ?? '',
    }));
  }

  function selectSupplier(value: string) {
    const supplier = supplierOptions.find((item) => item.id === Number(value)) ?? null;
    setSelectedSupplier(supplier);
    updateHeader('supplierId', value);
  }

  function changeSupplierQuery(value: string) {
    setSupplierQuery(value);
    if (!selectedSupplier && !header.supplierId) return;
    setSelectedSupplier(null);
    updateHeader('supplierId', '');
  }

  function requestClose() {
    if (savingRef.current) return;
    if (hasDraft) setConfirmDiscard(true);
    else onClose();
  }

  function changeMedicineQuery(value: string) {
    setMedicineQuery(value);
    if (!selectedMedicine && !draft.medicineId) return;
    setSelectedMedicine(null);
    setDraft((current) => ({
      ...current,
      medicineId: '',
      gstRate: '',
      cessRate: '',
      rackLocation: '',
    }));
  }

  function addLine() {
    setError('');
    if (!selectedMedicine || selectedMedicine.unitsPerPack === null) {
      setError('Select a completed medicine.');
      return;
    }
    if (!draft.batchNumber.trim() || !draft.expiryDate) {
      setError('Enter the batch number and expiry date.');
      return;
    }
    const purchasedPacks = Number(draft.purchasedPacks || 0);
    const purchasedLooseUnits = Number(draft.purchasedLooseUnits || 0);
    const freePacks = Number(draft.freePacks || 0);
    const freeLooseUnits = Number(draft.freeLooseUnits || 0);
    if (![purchasedPacks, purchasedLooseUnits, freePacks, freeLooseUnits].every(Number.isInteger)
      || [purchasedPacks, purchasedLooseUnits, freePacks, freeLooseUnits].some((value) => value < 0)) {
      setError('Purchase and free quantities must be non-negative whole numbers.');
      return;
    }
    if (purchasedLooseUnits >= selectedMedicine.unitsPerPack
      || freeLooseUnits >= selectedMedicine.unitsPerPack) {
      setError(`Loose quantities must be below ${selectedMedicine.unitsPerPack} ${selectedMedicine.baseUnit.toLowerCase()}s per ${selectedMedicine.packLabel.toLowerCase()}.`);
      return;
    }
    if (purchasedPacks + purchasedLooseUnits + freePacks + freeLooseUnits <= 0) {
      setError('Enter a purchased or free quantity.');
      return;
    }
    if (!draft.purchasePrice.trim() || !draft.sellingPrice.trim() || !draft.mrp.trim()) {
      setError('Enter purchase price, selling price and MRP.');
      return;
    }
    if (draft.expiryDate <= todayLocalIso()) {
      setError('Expired or expiring-today stock cannot be received as saleable inventory.');
      return;
    }
    if (draft.manufacturingDate && (draft.manufacturingDate > todayLocalIso()
      || draft.manufacturingDate >= draft.expiryDate)) {
      setError('Manufacturing date must be in the past and earlier than expiry.');
      return;
    }
    const purchasedBase = (purchasedPacks * selectedMedicine.unitsPerPack) + purchasedLooseUnits;
    const purchasePriceRupees = Number(draft.purchasePrice);
    const sellingPriceRupees = Number(draft.sellingPrice);
    const mrpRupees = Number(draft.mrp);
    const discountRupees = Number(draft.discount || 0);
    if (![purchasePriceRupees, sellingPriceRupees, mrpRupees, discountRupees]
      .every((value) => Number.isFinite(value) && value >= 0)) {
      setError('Prices and discount must be valid non-negative amounts.');
      return;
    }
    if (purchasedBase > 0 && purchasePriceRupees <= 0) {
      setError(`Enter a purchase price greater than zero for the paid quantity of ${selectedMedicine.name}.`);
      return;
    }
    if (sellingPriceRupees <= 0 || mrpRupees <= 0) {
      setError('Selling price and MRP must be greater than zero.');
      return;
    }
    const purchasePricePaisePerPack = paiseFromRupees(String(purchasePriceRupees));
    const sellingPricePaisePerPack = paiseFromRupees(String(sellingPriceRupees));
    const mrpPaisePerPack = paiseFromRupees(String(mrpRupees));
    const subtotalPaise = Math.round((purchasedBase * purchasePricePaisePerPack) / selectedMedicine.unitsPerPack);
    const discountPaise = paiseFromRupees(String(discountRupees));
    if (sellingPricePaisePerPack > mrpPaisePerPack) {
      setError('Selling price cannot be greater than MRP.');
      return;
    }
    if (discountPaise > subtotalPaise) {
      setError('Line discount cannot be greater than the purchased value.');
      return;
    }
    const gstRate = draft.gstRate ? Number(draft.gstRate) : 0;
    const cessRate = draft.cessRate ? Number(draft.cessRate) : 0;
    if (![gstRate, cessRate].every((rate) => Number.isFinite(rate) && rate >= 0 && rate <= 100)) {
      setError('GST and cess rates must be between 0% and 100%.');
      return;
    }
    const gstBps = Math.round(gstRate * 100);
    const cessBps = Math.round(cessRate * 100);
    const taxablePaise = subtotalPaise - discountPaise;
    const taxPaise = exclusiveTaxPaise(taxablePaise, gstBps, cessBps);
    const supplierGstin = selectedSupplier?.gstin.trim().toUpperCase() ?? '';
    if (taxPaise > 0 && (!validateGstin(supplierGstin).valid || !isKnownGstStateCode(businessStateCode))) {
      setError(`Add a valid supplier GSTIN and the pharmacy business state before recording GST or cess for ${selectedMedicine.name}.`);
      return;
    }
    const duplicate = lines.some((line) => line.medicineId === selectedMedicine.id
      && line.batchNumber.toLowerCase() === draft.batchNumber.trim().toLowerCase());
    if (duplicate) {
      setError('This medicine and batch are already on the invoice.');
      return;
    }

    setLines((current) => [...current, {
      localId: crypto.randomUUID(),
      medicineId: selectedMedicine.id,
      medicineName: [selectedMedicine.name, selectedMedicine.strength].filter(Boolean).join(' '),
      unitsPerPack: selectedMedicine.unitsPerPack ?? 1,
      packLabel: selectedMedicine.packLabel,
      baseUnit: selectedMedicine.baseUnit,
      batchNumber: draft.batchNumber.trim(),
      expiryDate: draft.expiryDate,
      expiryPrecision: draft.expiryPrecision,
      manufacturingDate: draft.manufacturingDate,
      purchasedPacks,
      purchasedLooseUnits,
      freePacks,
      freeLooseUnits,
      purchasePricePaisePerPack,
      sellingPricePaisePerPack,
      mrpPaisePerPack,
      discountPaise,
      gstBps,
      cessBps,
      rackLocation: draft.rackLocation.trim(),
    }]);
    setDraft({
      medicineId: '', batchNumber: '', expiryDate: '', expiryPrecision: 'DAY', manufacturingDate: '',
      purchasedPacks: '', purchasedLooseUnits: '0', freePacks: '0', freeLooseUnits: '0',
      purchasePrice: '', sellingPrice: '', mrp: '', discount: '0', gstRate: '', cessRate: '', rackLocation: '',
    });
    setSelectedMedicine(null);
    setMedicineQuery('');
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (savingRef.current) return;
    setError('');
    if (lines.length === 0) {
      setError('Add at least one batch line before posting the purchase.');
      return;
    }
    const supplierId = Number(header.supplierId);
    const supplierInvoiceNumber = header.supplierInvoiceNumber.trim();
    if (!Number.isInteger(supplierId) || supplierId <= 0) {
      setError('Select a supplier.');
      return;
    }
    if (!supplierInvoiceNumber) {
      setError('Enter the supplier invoice number.');
      return;
    }
    if (!header.invoiceDate || header.invoiceDate > todayLocalIso()) {
      setError('Choose an invoice date that is not in the future.');
      return;
    }
    const taxedLine = lines.find((line) => lineAmounts(line).taxPaise > 0);
    if (taxedLine && (!validateGstin(selectedSupplier?.gstin ?? '').valid || !isKnownGstStateCode(businessStateCode))) {
      setError(`Add a valid supplier GSTIN and the pharmacy business state before recording GST or cess for ${taxedLine.medicineName}.`);
      return;
    }
    savingRef.current = true;
    setSaving(true);
    try {
      unwrap(await window.madina.postPurchase({
        requestId: requestId.current,
        supplierId,
        supplierInvoiceNumber,
        invoiceDate: header.invoiceDate,
        notes: header.notes.trim(),
        lines: lines.map(({ localId: _localId, medicineName: _medicineName, unitsPerPack: _unitsPerPack, packLabel: _packLabel, baseUnit: _baseUnit, ...line }) => line),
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
    <Modal title="Record purchase invoice" description="Posting adds every batch to stock once and creates an immutable purchase ledger." onClose={requestClose} busy={saving} wide>
      <form onSubmit={submit} onKeyDown={(event) => { if (event.key === 'Enter' && event.target instanceof HTMLInputElement) event.preventDefault(); }} className="form-stack purchase-form" data-unsaved-work={hasDraft ? 'true' : undefined} data-navigation-blocked={saving ? 'true' : undefined}>
        {error && <div className="form-error"><CircleAlert size={17} />{error}</div>}
        <div className="form-grid three">
          <label className="field"><span>Supplier *</span><input autoFocus maxLength={100} value={supplierQuery} onChange={(event) => changeSupplierQuery(event.target.value)} placeholder="Search supplier name, phone or GSTIN" /><select required value={header.supplierId} onChange={(event) => selectSupplier(event.target.value)} disabled={supplierSearching}><option value="">{supplierSearching ? 'Searching suppliers…' : supplierOptions.length ? 'Select supplier' : 'No supplier found'}</option>{supplierOptions.map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}</select></label>
          <label className="field"><span>Supplier invoice number *</span><input required maxLength={100} value={header.supplierInvoiceNumber} onChange={(event) => updateHeader('supplierInvoiceNumber', event.target.value)} /></label>
          <label className="field"><span>Invoice date *</span><input required max={todayLocalIso()} type="date" value={header.invoiceDate} onChange={(event) => updateHeader('invoiceDate', event.target.value)} /></label>
        </div>
        <div className="section-divider"><span>Add medicine batch</span></div>
        <div className="form-grid three purchase-line-editor">
          <label className="field purchase-medicine-field"><span>Medicine *</span><input maxLength={100} value={medicineQuery} onChange={(event) => changeMedicineQuery(event.target.value)} placeholder="Search name, generic, barcode or code" aria-label="Search medicines for purchase" /><select value={draft.medicineId} onChange={(event) => selectMedicine(event.target.value)} disabled={medicineSearching}><option value="">{medicineSearching ? 'Searching medicines…' : medicineOptions.length ? 'Select completed medicine' : 'No completed medicine found'}</option>{medicineOptions.map((medicine) => <option key={medicine.id} value={medicine.id}>{medicine.name}{medicine.strength ? ` ${medicine.strength}` : ''} · {medicine.medicineCode}</option>)}</select><small>Type part of the medicine name or code to search the complete catalogue.</small></label>
          <label className="field"><span>Batch number *</span><input maxLength={80} value={draft.batchNumber} onChange={(event) => updateDraft('batchNumber', event.target.value)} /></label>
          <label className="field"><span>{draft.expiryPrecision === 'MONTH' ? 'Expiry month *' : 'Expiry date *'}</span><input type={draft.expiryPrecision === 'MONTH' ? 'month' : 'date'} value={draft.expiryPrecision === 'MONTH' ? draft.expiryDate.slice(0, 7) : draft.expiryDate} onChange={(event) => updateDraft('expiryDate', draft.expiryPrecision === 'MONTH' ? monthEndIso(event.target.value) : event.target.value)} /></label>
          <label className="field"><span>Expiry precision</span><select value={draft.expiryPrecision} onChange={(event) => changeExpiryPrecision(event.target.value as 'DAY' | 'MONTH')}><option value="DAY">Exact date printed</option><option value="MONTH">Month/year printed</option></select><small>{draft.expiryPrecision === 'MONTH' ? 'Stored consistently as the final calendar day of the printed expiry month.' : 'Use only when the package shows a complete date.'}</small></label>
          <label className="field"><span>Manufacturing date</span><input type="date" value={draft.manufacturingDate} onChange={(event) => updateDraft('manufacturingDate', event.target.value)} /></label>
          <label className="field"><span>Batch rack</span><input maxLength={50} value={draft.rackLocation} onChange={(event) => updateDraft('rackLocation', event.target.value)} placeholder="Optional" /></label>
          <label className="field"><span>Purchased packs</span><input min="0" type="number" value={draft.purchasedPacks} onChange={(event) => updateDraft('purchasedPacks', event.target.value)} /></label>
          <label className="field"><span>Purchased loose units</span><input min="0" max={Math.max(0, (selectedMedicine?.unitsPerPack ?? 1) - 1)} type="number" value={draft.purchasedLooseUnits} onChange={(event) => updateDraft('purchasedLooseUnits', event.target.value)} /></label>
          <label className="field"><span>Free packs</span><input min="0" type="number" value={draft.freePacks} onChange={(event) => updateDraft('freePacks', event.target.value)} /></label>
          <label className="field"><span>Free loose units</span><input min="0" max={Math.max(0, (selectedMedicine?.unitsPerPack ?? 1) - 1)} type="number" value={draft.freeLooseUnits} onChange={(event) => updateDraft('freeLooseUnits', event.target.value)} /></label>
          <label className="field"><span>Purchase price / pack *</span><div className="money-input"><span>₹</span><input min="0" step="0.01" type="number" value={draft.purchasePrice} onChange={(event) => updateDraft('purchasePrice', event.target.value)} /></div></label>
          <label className="field"><span>Selling price / pack *</span><div className="money-input"><span>₹</span><input min="0" step="0.01" type="number" value={draft.sellingPrice} onChange={(event) => updateDraft('sellingPrice', event.target.value)} /></div></label>
          <label className="field"><span>MRP / pack *</span><div className="money-input"><span>₹</span><input min="0" step="0.01" type="number" value={draft.mrp} onChange={(event) => updateDraft('mrp', event.target.value)} /></div></label>
          <label className="field"><span>Line discount</span><div className="money-input"><span>₹</span><input min="0" step="0.01" type="number" value={draft.discount} onChange={(event) => updateDraft('discount', event.target.value)} /></div></label>
          <label className="field"><span>Purchase GST rate (%)</span><input min="0" max="100" step="0.01" type="number" value={draft.gstRate} onChange={(event) => updateDraft('gstRate', event.target.value)} placeholder="Leave blank if unavailable" /></label>
          <label className="field"><span>Purchase cess rate (%)</span><input min="0" max="100" step="0.01" type="number" value={draft.cessRate} onChange={(event) => updateDraft('cessRate', event.target.value)} placeholder="Leave blank if none" /></label>
          <div className="purchase-add-line"><button type="button" className="secondary-button" onClick={addLine}><Plus size={16} /> Add batch line</button></div>
        </div>
        {selectedMedicine && <div className="safety-note"><ShieldCheck size={17} /><span>1 {selectedMedicine.packLabel.toLowerCase()} = {selectedMedicine.unitsPerPack} {selectedMedicine.baseUnit.toLowerCase()}{selectedMedicine.unitsPerPack === 1 ? '' : 's'}. Unknown optional values may remain empty.</span></div>}
        {lines.length > 0 && <div className="draft-lines"><table><thead><tr><th>Medicine / batch</th><th>Received</th><th>Purchase rate</th><th>Line total</th><th /></tr></thead><tbody>{lines.map((line) => {
          const amounts = lineAmounts(line);
          return <tr key={line.localId}><td><strong>{line.medicineName}</strong><small>Batch {line.batchNumber} · Exp {formatDate(line.expiryDate)}</small></td><td><strong>{formatStock(amounts.receivedBase, line.unitsPerPack, line.packLabel, line.baseUnit)}</strong>{amounts.freeBase > 0 && <small>{formatStock(amounts.freeBase, line.unitsPerPack, line.packLabel, line.baseUnit)} free</small>}</td><td><strong>{rupeesFromPaise(line.purchasePricePaisePerPack)}</strong></td><td><strong>{rupeesFromPaise(amounts.totalPaise)}</strong></td><td><button type="button" className="icon-button danger" onClick={() => setLines((current) => current.filter((item) => item.localId !== line.localId))} aria-label="Remove purchase line"><Trash2 size={16} /></button></td></tr>;
        })}</tbody></table></div>}
        <label className="field"><span>Purchase note</span><textarea rows={2} maxLength={1000} value={header.notes} onChange={(event) => updateHeader('notes', event.target.value)} placeholder="Optional delivery or invoice note" /></label>
        <div className="purchase-total-strip"><span>Subtotal <strong>{rupeesFromPaise(totals.subtotalPaise)}</strong></span><span>Discount <strong>− {rupeesFromPaise(totals.discountPaise)}</strong></span><span>Tax <strong>{rupeesFromPaise(totals.taxPaise)}</strong></span><span className="grand">Total <strong>{rupeesFromPaise(totals.totalPaise)}</strong></span></div>
        <div className="form-actions"><button type="button" className="secondary-button" onClick={requestClose} disabled={saving}>Cancel</button><button className="primary-button" disabled={saving || lines.length === 0}>{saving ? 'Posting purchase…' : 'Post purchase and receive stock'}</button></div>
      </form>
      {confirmDiscard && <Modal title="Discard this purchase draft?" description="The supplier, batch lines, quantities and prices entered here have not been posted." onClose={() => setConfirmDiscard(false)}><div className="restore-confirm"><div className="danger-note"><CircleAlert size={19} /><div><strong>Unsaved purchase details will be lost</strong><span>Choose “Keep editing” if you still need this invoice.</span></div></div><div className="form-actions"><button type="button" className="secondary-button" onClick={() => setConfirmDiscard(false)}>Keep editing</button><button type="button" className="primary-button danger-action" onClick={onClose}>Discard draft</button></div></div></Modal>}
    </Modal>
  );
}

export function PurchasesPage({ notify, onOpenSuppliers }: { notify: Notify; onOpenSuppliers: () => void }) {
  const [purchases, setPurchases] = useState<PurchaseListItem[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [medicines, setMedicines] = useState<Medicine[]>([]);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showAdd, setShowAdd] = useState(false);
  const [viewingId, setViewingId] = useState<number | null>(null);
  const loadSequence = useRef(0);

  const load = useCallback(async () => {
    const sequence = ++loadSequence.current;
    setLoading(true);
    setError('');
    try {
      const [purchaseResult, supplierResult, medicineResult] = await Promise.all([
        window.madina.listPurchases({ query, limit: 250 }),
        window.madina.listSuppliers(''),
        window.madina.listMedicines({ query: '', filter: 'ALL' }),
      ]);
      if (loadSequence.current === sequence) {
        setPurchases(unwrap(purchaseResult));
        setSuppliers(unwrap(supplierResult));
        setMedicines(unwrap(medicineResult).filter((medicine) => medicine.completionStatus === 'COMPLETE'));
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

  function beginPurchase() {
    if (loading) return;
    if (suppliers.length === 0) {
      notify({ kind: 'error', message: 'Add a supplier before recording a purchase invoice.' });
      onOpenSuppliers();
      return;
    }
    setShowAdd(true);
  }

  return (
    <div className="page-stack">
      <section className="page-toolbar">
        <div className="search-box"><Search size={18} /><input maxLength={100} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search supplier or invoice number" /></div>
        <button className="primary-button" onClick={beginPurchase} disabled={loading}><PackagePlus size={18} /> Record purchase</button>
      </section>
      <section className="panel table-panel">
        <div className="table-heading"><div><span className="eyebrow">Purchase register</span><h3>Showing {purchases.length} purchase invoice{purchases.length === 1 ? '' : 's'}</h3></div><span className="table-note">Search reaches older invoices; posting updates stock atomically</span></div>
        {error ? (
          <div className="empty-state"><div className="empty-icon"><CircleAlert size={28} /></div><h3>Could not load purchases</h3><p>{error}</p></div>
        ) : loading ? (
          <div className="loading-panel">Loading purchases…</div>
        ) : purchases.length === 0 ? (
          <div className="empty-state"><div className="empty-icon"><Truck size={28} /></div><h3>No purchase invoices yet</h3><p>Record supplier invoices here so every received batch has a traceable source.</p><button className="primary-button" onClick={beginPurchase} disabled={loading}><PackagePlus size={18} /> Record first purchase</button></div>
        ) : (
          <div className="table-scroll"><table><thead><tr><th>Supplier invoice</th><th>Supplier</th><th>Invoice date</th><th>Batch lines</th><th>Tax</th><th>Total</th><th /></tr></thead><tbody>{purchases.map((purchase) => (
            <tr key={purchase.id}>
              <td><strong className="code-text">{purchase.supplierInvoiceNumber}</strong><small><span className="status-pill in_stock">{purchase.status}</span></small></td>
              <td><strong>{purchase.supplierName}</strong></td>
              <td><strong>{formatDate(purchase.invoiceDate)}</strong><small>Recorded {formatDate(purchase.createdAtUtc)}</small></td>
              <td><strong>{purchase.lineCount}</strong><small>{purchase.receivedQuantityBase} base units received</small></td>
              <td><strong>{purchase.taxPaise ? rupeesFromPaise(purchase.taxPaise) : '—'}</strong></td>
              <td><strong>{rupeesFromPaise(purchase.totalPaise)}</strong></td>
              <td><button className="compact-button" onClick={() => setViewingId(purchase.id)}><Eye size={15} /> View</button></td>
            </tr>
          ))}</tbody></table></div>
        )}
      </section>
      {showAdd && <PurchaseModal suppliers={suppliers} medicines={medicines} onClose={() => setShowAdd(false)} onSaved={() => { setShowAdd(false); void load(); notify({ kind: 'success', message: 'Purchase posted and stock received.' }); }} />}
      {viewingId !== null && <PurchaseDetailModal purchaseId={viewingId} onClose={() => setViewingId(null)} />}
    </div>
  );
}
