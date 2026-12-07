import type { AppDatabase } from '../core/database';
import { AppError } from '../core/errors';
import { normalizeGstin, validateGstin } from '../core/gst';
import type { CreateSupplierInput, UpdateSupplierInput } from '../ipc/contracts';
import { AuditService } from './audit-service';

export type SupplierListItem = {
  id: number;
  name: string;
  drugLicenceNumber: string;
  gstin: string;
  phone: string;
  email: string;
  address: string;
  isActive: boolean;
  purchaseCount: number;
  totalPurchasesPaise: number;
  createdAtUtc: string;
  updatedAtUtc: string;
};

type SupplierRow = {
  id: number;
  name: string;
  drug_licence_number: string | null;
  gstin: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  is_active: number;
  purchase_count: number;
  total_purchases_paise: number;
  created_at_utc: string;
  updated_at_utc: string;
};

function nullable(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function mapSupplier(row: SupplierRow): SupplierListItem {
  return {
    id: row.id,
    name: row.name,
    drugLicenceNumber: row.drug_licence_number ?? '',
    gstin: row.gstin ?? '',
    phone: row.phone ?? '',
    email: row.email ?? '',
    address: row.address ?? '',
    isActive: row.is_active === 1,
    purchaseCount: row.purchase_count,
    totalPurchasesPaise: row.total_purchases_paise,
    createdAtUtc: row.created_at_utc,
    updatedAtUtc: row.updated_at_utc,
  };
}

export class SupplierService {
  private readonly audit: AuditService;

  constructor(private readonly db: AppDatabase) {
    this.audit = new AuditService(db);
  }

  listSuppliers(query: string): SupplierListItem[] {
    const search = `%${query}%`;
    const rows = this.db.prepare(`
      SELECT
        s.id, s.name, s.drug_licence_number, s.gstin, s.phone, s.email, s.address,
        s.is_active, s.created_at_utc, s.updated_at_utc,
        (SELECT COUNT(*) FROM purchase_invoices pi
          WHERE pi.supplier_id = s.id AND pi.status = 'POSTED') AS purchase_count,
        (SELECT COALESCE(SUM(pi.total_paise), 0) FROM purchase_invoices pi
          WHERE pi.supplier_id = s.id AND pi.status = 'POSTED')
        - (SELECT COALESCE(SUM(pr.total_return_paise), 0) FROM purchase_returns pr
          WHERE pr.supplier_id = s.id AND pr.status = 'POSTED') AS total_purchases_paise
      FROM suppliers s
      WHERE s.is_active = 1
        AND (
          s.name LIKE ? COLLATE NOCASE
          OR COALESCE(s.phone, '') LIKE ? COLLATE NOCASE
          OR COALESCE(s.gstin, '') LIKE ? COLLATE NOCASE
          OR COALESCE(s.drug_licence_number, '') LIKE ? COLLATE NOCASE
        )
      ORDER BY s.name COLLATE NOCASE
      LIMIT 500
    `).all(search, search, search, search) as SupplierRow[];
    return rows.map(mapSupplier);
  }

  createSupplier(input: CreateSupplierInput): SupplierListItem {
    return this.saveSupplier(null, input);
  }

  updateSupplier(input: UpdateSupplierInput): SupplierListItem {
    return this.saveSupplier(input.supplierId, input);
  }

  private saveSupplier(
    supplierId: number | null,
    input: CreateSupplierInput,
  ): SupplierListItem {
    const gstin = normalizeGstin(input.gstin);
    const gstinValidation = gstin ? validateGstin(gstin) : null;
    if (gstinValidation && !gstinValidation.valid) {
      throw new AppError('INVALID_SUPPLIER_GSTIN', gstinValidation.error);
    }

    const duplicate = this.db.prepare(`
      SELECT id FROM suppliers
      WHERE lower(trim(name)) = lower(trim(?)) AND id != COALESCE(?, -1) AND is_active = 1
    `).get(input.name, supplierId) as { id: number } | undefined;
    if (duplicate) {
      throw new AppError('SUPPLIER_EXISTS', 'An active supplier with this name already exists.');
    }

    const save = this.db.transaction(() => {
      if (supplierId === null) {
        const result = this.db.prepare(`
          INSERT INTO suppliers(name, drug_licence_number, gstin, phone, email, address)
          VALUES (?, ?, ?, ?, ?, ?)
        `).run(
          input.name,
          nullable(input.drugLicenceNumber),
          nullable(gstin),
          nullable(input.phone),
          nullable(input.email),
          nullable(input.address),
        );
        const id = Number(result.lastInsertRowid);
        this.audit.record('SUPPLIER_CREATED', 'SUPPLIER', id, { name: input.name });
        return id;
      }

      const changed = this.db.prepare(`
        UPDATE suppliers
        SET name = ?, drug_licence_number = ?, gstin = ?, phone = ?, email = ?, address = ?,
            updated_at_utc = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE id = ? AND is_active = 1
      `).run(
        input.name,
        nullable(input.drugLicenceNumber),
        nullable(gstin),
        nullable(input.phone),
        nullable(input.email),
        nullable(input.address),
        supplierId,
      );
      if (changed.changes !== 1) {
        throw new AppError('SUPPLIER_NOT_FOUND', 'Supplier not found or inactive.');
      }
      this.audit.record('SUPPLIER_UPDATED', 'SUPPLIER', supplierId, { name: input.name });
      return supplierId;
    });

    const id = save();
    const supplier = this.getSupplier(id);
    if (!supplier) throw new AppError('SUPPLIER_NOT_FOUND', 'The saved supplier could not be loaded.');
    return supplier;
  }

  getSupplier(supplierId: number): SupplierListItem | null {
    const row = this.db.prepare(`
      SELECT
        s.id, s.name, s.drug_licence_number, s.gstin, s.phone, s.email, s.address,
        s.is_active, s.created_at_utc, s.updated_at_utc,
        (SELECT COUNT(*) FROM purchase_invoices pi
          WHERE pi.supplier_id = s.id AND pi.status = 'POSTED') AS purchase_count,
        (SELECT COALESCE(SUM(pi.total_paise), 0) FROM purchase_invoices pi
          WHERE pi.supplier_id = s.id AND pi.status = 'POSTED')
        - (SELECT COALESCE(SUM(pr.total_return_paise), 0) FROM purchase_returns pr
          WHERE pr.supplier_id = s.id AND pr.status = 'POSTED') AS total_purchases_paise
      FROM suppliers s
      WHERE s.id = ?
    `).get(supplierId) as SupplierRow | undefined;
    return row ? mapSupplier(row) : null;
  }
}
