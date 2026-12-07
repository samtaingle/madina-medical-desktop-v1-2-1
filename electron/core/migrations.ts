import type Database from 'better-sqlite3';
import { medicineStockSeed } from './medicine-stock-seed';

type Migration = {
  version: number;
  name: string;
  sql: string;
  run?: (db: Database.Database) => void;
};

const NOW_UTC = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

export const migrations: Migration[] = [
  {
    version: 1,
    name: 'production_core_schema',
    sql: `
      CREATE TABLE app_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at_utc TEXT NOT NULL DEFAULT (${NOW_UTC})
      );

      CREATE TABLE patients (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        full_name TEXT NOT NULL CHECK (length(trim(full_name)) >= 2),
        phone TEXT,
        age_years INTEGER CHECK (age_years IS NULL OR (age_years >= 0 AND age_years <= 130)),
        sex TEXT CHECK (sex IS NULL OR sex IN ('MALE', 'FEMALE', 'OTHER', 'NOT_STATED')),
        address TEXT,
        notes TEXT,
        is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
        created_at_utc TEXT NOT NULL DEFAULT (${NOW_UTC}),
        updated_at_utc TEXT NOT NULL DEFAULT (${NOW_UTC})
      );

      CREATE INDEX idx_patients_name ON patients(full_name COLLATE NOCASE);
      CREATE INDEX idx_patients_phone ON patients(phone);

      CREATE TABLE prescribers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        full_name TEXT NOT NULL,
        registration_number TEXT,
        address TEXT,
        phone TEXT,
        is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
        created_at_utc TEXT NOT NULL DEFAULT (${NOW_UTC}),
        updated_at_utc TEXT NOT NULL DEFAULT (${NOW_UTC})
      );

      CREATE TABLE suppliers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        drug_licence_number TEXT,
        gstin TEXT,
        phone TEXT,
        email TEXT,
        address TEXT,
        is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
        created_at_utc TEXT NOT NULL DEFAULT (${NOW_UTC}),
        updated_at_utc TEXT NOT NULL DEFAULT (${NOW_UTC})
      );

      CREATE TABLE medicines (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        medicine_code TEXT UNIQUE,
        name TEXT NOT NULL CHECK (length(trim(name)) >= 2),
        generic_name TEXT,
        manufacturer TEXT,
        strength TEXT,
        dosage_form TEXT,
        schedule_category TEXT NOT NULL DEFAULT 'GENERAL'
          CHECK (schedule_category IN ('GENERAL', 'H', 'H1', 'X')),
        base_unit TEXT NOT NULL DEFAULT 'UNIT',
        pack_label TEXT NOT NULL DEFAULT 'Pack',
        units_per_pack INTEGER NOT NULL DEFAULT 1 CHECK (units_per_pack > 0),
        barcode TEXT UNIQUE,
        hsn_code TEXT,
        default_gst_bps INTEGER NOT NULL DEFAULT 0
          CHECK (default_gst_bps >= 0 AND default_gst_bps <= 10000),
        reorder_level_base INTEGER NOT NULL DEFAULT 0 CHECK (reorder_level_base >= 0),
        rack_location TEXT,
        is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
        created_at_utc TEXT NOT NULL DEFAULT (${NOW_UTC}),
        updated_at_utc TEXT NOT NULL DEFAULT (${NOW_UTC})
      );

      CREATE INDEX idx_medicines_name ON medicines(name COLLATE NOCASE);
      CREATE INDEX idx_medicines_generic ON medicines(generic_name COLLATE NOCASE);
      CREATE INDEX idx_medicines_barcode ON medicines(barcode);

      CREATE TABLE medicine_batches (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        medicine_id INTEGER NOT NULL REFERENCES medicines(id) ON DELETE RESTRICT,
        batch_number TEXT NOT NULL CHECK (length(trim(batch_number)) > 0),
        expiry_date TEXT NOT NULL CHECK (expiry_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
        purchase_price_paise_per_pack INTEGER NOT NULL CHECK (purchase_price_paise_per_pack >= 0),
        selling_price_paise_per_pack INTEGER NOT NULL CHECK (selling_price_paise_per_pack >= 0),
        mrp_paise_per_pack INTEGER NOT NULL CHECK (mrp_paise_per_pack >= 0),
        quantity_on_hand_base INTEGER NOT NULL DEFAULT 0 CHECK (quantity_on_hand_base >= 0),
        quarantined_quantity_base INTEGER NOT NULL DEFAULT 0 CHECK (quarantined_quantity_base >= 0),
        status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'QUARANTINED', 'CLOSED')),
        created_at_utc TEXT NOT NULL DEFAULT (${NOW_UTC}),
        updated_at_utc TEXT NOT NULL DEFAULT (${NOW_UTC}),
        UNIQUE (medicine_id, batch_number)
      );

      CREATE INDEX idx_batches_medicine_expiry ON medicine_batches(medicine_id, expiry_date);
      CREATE INDEX idx_batches_expiry_stock ON medicine_batches(expiry_date, quantity_on_hand_base);

      CREATE TABLE stock_movements (
        id TEXT PRIMARY KEY,
        medicine_id INTEGER NOT NULL REFERENCES medicines(id) ON DELETE RESTRICT,
        batch_id INTEGER NOT NULL REFERENCES medicine_batches(id) ON DELETE RESTRICT,
        movement_type TEXT NOT NULL CHECK (movement_type IN (
          'OPENING_STOCK', 'PURCHASE', 'SALE', 'SALE_RETURN', 'PURCHASE_RETURN',
          'DAMAGE', 'EXPIRY', 'ADJUSTMENT_IN', 'ADJUSTMENT_OUT', 'VOID_SALE'
        )),
        quantity_delta_base INTEGER NOT NULL CHECK (quantity_delta_base != 0),
        balance_after_base INTEGER NOT NULL CHECK (balance_after_base >= 0),
        reference_type TEXT,
        reference_id TEXT,
        reason TEXT,
        idempotency_key TEXT UNIQUE,
        occurred_at_utc TEXT NOT NULL DEFAULT (${NOW_UTC})
      );

      CREATE INDEX idx_stock_movements_medicine_time
        ON stock_movements(medicine_id, occurred_at_utc DESC);
      CREATE INDEX idx_stock_movements_batch_time
        ON stock_movements(batch_id, occurred_at_utc DESC);

      CREATE TABLE invoice_sequences (
        financial_year TEXT PRIMARY KEY,
        last_number INTEGER NOT NULL DEFAULT 0 CHECK (last_number >= 0)
      );

      CREATE TABLE sales_invoices (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        invoice_number TEXT NOT NULL UNIQUE,
        patient_id INTEGER REFERENCES patients(id) ON DELETE RESTRICT,
        patient_name_snapshot TEXT,
        patient_phone_snapshot TEXT,
        prescriber_id INTEGER REFERENCES prescribers(id) ON DELETE RESTRICT,
        prescriber_name_snapshot TEXT,
        prescriber_address_snapshot TEXT,
        subtotal_paise INTEGER NOT NULL CHECK (subtotal_paise >= 0),
        discount_paise INTEGER NOT NULL DEFAULT 0 CHECK (discount_paise >= 0),
        tax_paise INTEGER NOT NULL DEFAULT 0 CHECK (tax_paise >= 0),
        total_paise INTEGER NOT NULL CHECK (total_paise >= 0),
        payment_method TEXT NOT NULL CHECK (payment_method IN ('CASH', 'UPI', 'CARD', 'CREDIT', 'OTHER')),
        status TEXT NOT NULL DEFAULT 'POSTED' CHECK (status IN ('POSTED', 'VOID')),
        idempotency_key TEXT NOT NULL UNIQUE,
        created_at_utc TEXT NOT NULL DEFAULT (${NOW_UTC}),
        voided_at_utc TEXT,
        void_reason TEXT
      );

      CREATE INDEX idx_sales_invoices_created ON sales_invoices(created_at_utc DESC);
      CREATE INDEX idx_sales_invoices_patient ON sales_invoices(patient_id, created_at_utc DESC);

      CREATE TABLE sales_invoice_lines (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        invoice_id INTEGER NOT NULL REFERENCES sales_invoices(id) ON DELETE RESTRICT,
        medicine_id INTEGER NOT NULL REFERENCES medicines(id) ON DELETE RESTRICT,
        batch_id INTEGER NOT NULL REFERENCES medicine_batches(id) ON DELETE RESTRICT,
        medicine_name_snapshot TEXT NOT NULL,
        batch_number_snapshot TEXT NOT NULL,
        expiry_date_snapshot TEXT NOT NULL,
        quantity_base INTEGER NOT NULL CHECK (quantity_base > 0),
        unit_price_paise_per_base INTEGER NOT NULL CHECK (unit_price_paise_per_base >= 0),
        line_subtotal_paise INTEGER NOT NULL CHECK (line_subtotal_paise >= 0),
        discount_paise INTEGER NOT NULL DEFAULT 0 CHECK (discount_paise >= 0),
        gst_bps INTEGER NOT NULL DEFAULT 0 CHECK (gst_bps >= 0 AND gst_bps <= 10000),
        tax_paise INTEGER NOT NULL DEFAULT 0 CHECK (tax_paise >= 0),
        line_total_paise INTEGER NOT NULL CHECK (line_total_paise >= 0)
      );

      CREATE INDEX idx_sales_lines_invoice ON sales_invoice_lines(invoice_id);
      CREATE INDEX idx_sales_lines_batch ON sales_invoice_lines(batch_id);

      CREATE TABLE audit_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        event_type TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        entity_id TEXT,
        details_json TEXT NOT NULL DEFAULT '{}',
        created_at_utc TEXT NOT NULL DEFAULT (${NOW_UTC})
      );

      CREATE INDEX idx_audit_entity ON audit_events(entity_type, entity_id, created_at_utc DESC);

      CREATE TABLE backup_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        file_name TEXT NOT NULL,
        file_path TEXT NOT NULL,
        file_size_bytes INTEGER NOT NULL CHECK (file_size_bytes >= 0),
        sha256 TEXT NOT NULL,
        reason TEXT NOT NULL,
        verification_status TEXT NOT NULL CHECK (verification_status IN ('VERIFIED', 'FAILED')),
        created_at_utc TEXT NOT NULL DEFAULT (${NOW_UTC})
      );
    `,
  },
  {
    version: 2,
    name: 'default_application_settings',
    sql: `
      INSERT OR IGNORE INTO app_settings(key, value) VALUES
        ('store_name', 'Madina Medical'),
        ('store_subtitle', 'Pharmacy & Patient Care'),
        ('store_address', ''),
        ('store_phone', ''),
        ('drug_licence_number', ''),
        ('invoice_prefix', 'MM'),
        ('gst_enabled', 'false'),
        ('gstin', ''),
        ('currency', 'INR'),
        ('backup_retention_days', '30');
    `,
  },
  {
    version: 3,
    name: 'immutable_invoice_snapshots',
    sql: `
      ALTER TABLE sales_invoices ADD COLUMN store_name_snapshot TEXT NOT NULL DEFAULT 'Madina Medical';
      ALTER TABLE sales_invoices ADD COLUMN store_address_snapshot TEXT NOT NULL DEFAULT '';
      ALTER TABLE sales_invoices ADD COLUMN store_phone_snapshot TEXT NOT NULL DEFAULT '';
      ALTER TABLE sales_invoices ADD COLUMN drug_licence_snapshot TEXT NOT NULL DEFAULT '';
      ALTER TABLE sales_invoices ADD COLUMN gstin_snapshot TEXT NOT NULL DEFAULT '';
      ALTER TABLE sales_invoices ADD COLUMN notes TEXT NOT NULL DEFAULT '';

      ALTER TABLE sales_invoice_lines ADD COLUMN units_per_pack_snapshot INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE sales_invoice_lines ADD COLUMN base_unit_snapshot TEXT NOT NULL DEFAULT 'Unit';
      ALTER TABLE sales_invoice_lines ADD COLUMN pack_label_snapshot TEXT NOT NULL DEFAULT 'Pack';
      ALTER TABLE sales_invoice_lines ADD COLUMN selling_price_paise_per_pack_snapshot INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    version: 4,
    name: 'seed_imported_medicine_catalogue',
    sql: `
      ALTER TABLE medicines ADD COLUMN source_category TEXT;
      ALTER TABLE medicines ADD COLUMN source_item_name TEXT;
      ALTER TABLE medicines ADD COLUMN source_variant TEXT;
      ALTER TABLE medicines ADD COLUMN catalog_source TEXT;
      ALTER TABLE medicines ADD COLUMN catalog_source_row INTEGER;
      ALTER TABLE medicines ADD COLUMN completion_status TEXT NOT NULL DEFAULT 'COMPLETE'
        CHECK (completion_status IN ('INCOMPLETE', 'COMPLETE'));

      CREATE UNIQUE INDEX idx_medicines_catalog_source_row
        ON medicines(catalog_source, catalog_source_row)
        WHERE catalog_source IS NOT NULL AND catalog_source_row IS NOT NULL;
      CREATE INDEX idx_medicines_completion_status
        ON medicines(completion_status, name COLLATE NOCASE);
    `,
    run: (db) => {
      const insert = db.prepare(`
        INSERT INTO medicines(
          name, source_category, source_item_name, source_variant,
          catalog_source, catalog_source_row, completion_status
        ) VALUES (?, ?, ?, ?, 'Medicine_Stock.xlsx', ?, 'INCOMPLETE')
      `);
      const setCode = db.prepare('UPDATE medicines SET medicine_code = ? WHERE id = ?');

      for (const [sourceRow, category, itemName, variant] of medicineStockSeed) {
        const displayName = itemName.trim().length >= 2
          ? itemName
          : `${itemName} ${variant ?? 'imported item'}`;
        const result = insert.run(displayName, category, itemName, variant, sourceRow);
        const id = Number(result.lastInsertRowid);
        setCode.run(`MED-${String(id).padStart(6, '0')}`, id);
      }

      db.prepare(`
        INSERT INTO audit_events(event_type, entity_type, entity_id, details_json)
        VALUES ('CATALOGUE_IMPORTED', 'MEDICINE_CATALOGUE', 'Medicine_Stock.xlsx', ?)
      `).run(JSON.stringify({ importedRows: medicineStockSeed.length, sheet: 'Medicine Stock' }));
    },
  },
  {
    version: 5,
    name: 'supplier_purchase_workflow',
    sql: `
      CREATE INDEX idx_suppliers_name ON suppliers(name COLLATE NOCASE);

      CREATE TABLE purchase_invoices (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        supplier_id INTEGER NOT NULL REFERENCES suppliers(id) ON DELETE RESTRICT,
        supplier_name_snapshot TEXT NOT NULL,
        supplier_gstin_snapshot TEXT,
        supplier_drug_licence_snapshot TEXT,
        supplier_invoice_number TEXT NOT NULL COLLATE NOCASE
          CHECK (length(trim(supplier_invoice_number)) > 0),
        invoice_date TEXT NOT NULL
          CHECK (invoice_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
        subtotal_paise INTEGER NOT NULL CHECK (subtotal_paise >= 0),
        discount_paise INTEGER NOT NULL DEFAULT 0 CHECK (discount_paise >= 0),
        tax_paise INTEGER NOT NULL DEFAULT 0 CHECK (tax_paise >= 0),
        total_paise INTEGER NOT NULL CHECK (total_paise >= 0),
        notes TEXT,
        status TEXT NOT NULL DEFAULT 'POSTED' CHECK (status IN ('POSTED', 'VOID')),
        idempotency_key TEXT NOT NULL UNIQUE,
        created_at_utc TEXT NOT NULL DEFAULT (${NOW_UTC}),
        voided_at_utc TEXT,
        void_reason TEXT,
        UNIQUE (supplier_id, supplier_invoice_number)
      );

      CREATE INDEX idx_purchase_invoices_date
        ON purchase_invoices(invoice_date DESC, id DESC);
      CREATE INDEX idx_purchase_invoices_supplier
        ON purchase_invoices(supplier_id, invoice_date DESC);

      CREATE TABLE purchase_invoice_lines (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        purchase_invoice_id INTEGER NOT NULL REFERENCES purchase_invoices(id) ON DELETE RESTRICT,
        medicine_id INTEGER NOT NULL REFERENCES medicines(id) ON DELETE RESTRICT,
        batch_id INTEGER NOT NULL REFERENCES medicine_batches(id) ON DELETE RESTRICT,
        medicine_name_snapshot TEXT NOT NULL,
        hsn_code_snapshot TEXT,
        batch_number_snapshot TEXT NOT NULL,
        expiry_date_snapshot TEXT NOT NULL,
        manufacturing_date_snapshot TEXT,
        units_per_pack_snapshot INTEGER NOT NULL CHECK (units_per_pack_snapshot > 0),
        pack_label_snapshot TEXT NOT NULL,
        base_unit_snapshot TEXT NOT NULL,
        purchased_quantity_base INTEGER NOT NULL CHECK (purchased_quantity_base >= 0),
        free_quantity_base INTEGER NOT NULL DEFAULT 0 CHECK (free_quantity_base >= 0),
        received_quantity_base INTEGER NOT NULL CHECK (received_quantity_base > 0),
        purchase_price_paise_per_pack INTEGER NOT NULL CHECK (purchase_price_paise_per_pack >= 0),
        selling_price_paise_per_pack INTEGER NOT NULL CHECK (selling_price_paise_per_pack >= 0),
        mrp_paise_per_pack INTEGER NOT NULL CHECK (mrp_paise_per_pack >= 0),
        line_subtotal_paise INTEGER NOT NULL CHECK (line_subtotal_paise >= 0),
        discount_paise INTEGER NOT NULL DEFAULT 0 CHECK (discount_paise >= 0),
        gst_bps INTEGER NOT NULL DEFAULT 0 CHECK (gst_bps >= 0 AND gst_bps <= 10000),
        tax_paise INTEGER NOT NULL DEFAULT 0 CHECK (tax_paise >= 0),
        line_total_paise INTEGER NOT NULL CHECK (line_total_paise >= 0)
      );

      CREATE INDEX idx_purchase_lines_invoice ON purchase_invoice_lines(purchase_invoice_id);
      CREATE INDEX idx_purchase_lines_medicine ON purchase_invoice_lines(medicine_id);
      CREATE INDEX idx_purchase_lines_batch ON purchase_invoice_lines(batch_id);

      ALTER TABLE medicine_batches ADD COLUMN manufacturing_date TEXT;
      ALTER TABLE medicine_batches ADD COLUMN expiry_precision TEXT NOT NULL DEFAULT 'DAY'
        CHECK (expiry_precision IN ('DAY', 'MONTH'));
      ALTER TABLE medicine_batches ADD COLUMN supplier_id INTEGER
        REFERENCES suppliers(id) ON DELETE RESTRICT;
      ALTER TABLE medicine_batches ADD COLUMN purchase_reference TEXT;
      ALTER TABLE medicine_batches ADD COLUMN received_quantity_base INTEGER NOT NULL DEFAULT 0
        CHECK (received_quantity_base >= 0);
      ALTER TABLE medicine_batches ADD COLUMN free_quantity_received_base INTEGER NOT NULL DEFAULT 0
        CHECK (free_quantity_received_base >= 0);
      ALTER TABLE medicine_batches ADD COLUMN batch_rack_location TEXT;
      ALTER TABLE medicine_batches ADD COLUMN purchase_discount_paise INTEGER NOT NULL DEFAULT 0
        CHECK (purchase_discount_paise >= 0);
      ALTER TABLE medicine_batches ADD COLUMN purchase_gst_bps INTEGER NOT NULL DEFAULT 0
        CHECK (purchase_gst_bps >= 0 AND purchase_gst_bps <= 10000);
    `,
  },
  {
    version: 6,
    name: 'returns_quarantine_and_adjustments',
    sql: `
      DROP INDEX idx_stock_movements_medicine_time;
      DROP INDEX idx_stock_movements_batch_time;
      ALTER TABLE stock_movements RENAME TO stock_movements_before_quarantine;

      CREATE TABLE stock_movements (
        id TEXT PRIMARY KEY,
        medicine_id INTEGER NOT NULL REFERENCES medicines(id) ON DELETE RESTRICT,
        batch_id INTEGER NOT NULL REFERENCES medicine_batches(id) ON DELETE RESTRICT,
        movement_type TEXT NOT NULL CHECK (movement_type IN (
          'OPENING_STOCK', 'PURCHASE', 'SALE', 'SALE_RETURN', 'PURCHASE_RETURN',
          'DAMAGE', 'EXPIRY', 'ADJUSTMENT_IN', 'ADJUSTMENT_OUT', 'VOID_SALE',
          'QUARANTINE_IN', 'QUARANTINE_RELEASE', 'QUARANTINE_DISPOSAL'
        )),
        quantity_delta_base INTEGER NOT NULL DEFAULT 0,
        quarantine_delta_base INTEGER NOT NULL DEFAULT 0,
        balance_after_base INTEGER NOT NULL CHECK (balance_after_base >= 0),
        quarantine_balance_after_base INTEGER NOT NULL DEFAULT 0
          CHECK (quarantine_balance_after_base >= 0),
        reference_type TEXT,
        reference_id TEXT,
        reason TEXT,
        idempotency_key TEXT UNIQUE,
        occurred_at_utc TEXT NOT NULL DEFAULT (${NOW_UTC}),
        CHECK (quantity_delta_base != 0 OR quarantine_delta_base != 0)
      );

      INSERT INTO stock_movements(
        id, medicine_id, batch_id, movement_type, quantity_delta_base,
        quarantine_delta_base, balance_after_base, quarantine_balance_after_base,
        reference_type, reference_id, reason, idempotency_key, occurred_at_utc
      )
      SELECT
        id, medicine_id, batch_id, movement_type, quantity_delta_base,
        0, balance_after_base, 0,
        reference_type, reference_id, reason, idempotency_key, occurred_at_utc
      FROM stock_movements_before_quarantine;

      DROP TABLE stock_movements_before_quarantine;
      CREATE INDEX idx_stock_movements_medicine_time
        ON stock_movements(medicine_id, occurred_at_utc DESC);
      CREATE INDEX idx_stock_movements_batch_time
        ON stock_movements(batch_id, occurred_at_utc DESC);

      CREATE TABLE return_sequences (
        financial_year TEXT PRIMARY KEY,
        last_number INTEGER NOT NULL DEFAULT 0 CHECK (last_number >= 0)
      );

      CREATE TABLE sales_returns (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        return_number TEXT NOT NULL UNIQUE,
        sales_invoice_id INTEGER NOT NULL REFERENCES sales_invoices(id) ON DELETE RESTRICT,
        refund_method TEXT NOT NULL
          CHECK (refund_method IN ('CASH', 'UPI', 'CARD', 'CREDIT', 'OTHER')),
        total_refund_paise INTEGER NOT NULL CHECK (total_refund_paise >= 0),
        reason TEXT NOT NULL CHECK (length(trim(reason)) >= 3),
        status TEXT NOT NULL DEFAULT 'POSTED' CHECK (status IN ('POSTED', 'VOID')),
        idempotency_key TEXT NOT NULL UNIQUE,
        created_at_utc TEXT NOT NULL DEFAULT (${NOW_UTC}),
        voided_at_utc TEXT,
        void_reason TEXT
      );

      CREATE INDEX idx_sales_returns_invoice
        ON sales_returns(sales_invoice_id, created_at_utc DESC);
      CREATE INDEX idx_sales_returns_created
        ON sales_returns(created_at_utc DESC, id DESC);

      CREATE TABLE sales_return_lines (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sales_return_id INTEGER NOT NULL REFERENCES sales_returns(id) ON DELETE RESTRICT,
        sales_invoice_line_id INTEGER NOT NULL REFERENCES sales_invoice_lines(id) ON DELETE RESTRICT,
        medicine_id INTEGER NOT NULL REFERENCES medicines(id) ON DELETE RESTRICT,
        batch_id INTEGER NOT NULL REFERENCES medicine_batches(id) ON DELETE RESTRICT,
        medicine_name_snapshot TEXT NOT NULL,
        batch_number_snapshot TEXT NOT NULL,
        quantity_base INTEGER NOT NULL CHECK (quantity_base > 0),
        disposition TEXT NOT NULL CHECK (disposition IN ('SALEABLE', 'QUARANTINE')),
        refund_paise INTEGER NOT NULL CHECK (refund_paise >= 0),
        reason TEXT
      );

      CREATE INDEX idx_sales_return_lines_return ON sales_return_lines(sales_return_id);
      CREATE INDEX idx_sales_return_lines_sale_line ON sales_return_lines(sales_invoice_line_id);

      CREATE TABLE stock_adjustments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        adjustment_number TEXT NOT NULL UNIQUE,
        medicine_id INTEGER NOT NULL REFERENCES medicines(id) ON DELETE RESTRICT,
        batch_id INTEGER NOT NULL REFERENCES medicine_batches(id) ON DELETE RESTRICT,
        adjustment_type TEXT NOT NULL CHECK (adjustment_type IN (
          'ADD_SALEABLE', 'REMOVE_SALEABLE', 'QUARANTINE',
          'RELEASE_QUARANTINE', 'DISPOSE_QUARANTINE'
        )),
        quantity_base INTEGER NOT NULL CHECK (quantity_base > 0),
        saleable_before_base INTEGER NOT NULL CHECK (saleable_before_base >= 0),
        saleable_after_base INTEGER NOT NULL CHECK (saleable_after_base >= 0),
        quarantine_before_base INTEGER NOT NULL CHECK (quarantine_before_base >= 0),
        quarantine_after_base INTEGER NOT NULL CHECK (quarantine_after_base >= 0),
        reason TEXT NOT NULL CHECK (length(trim(reason)) >= 3),
        idempotency_key TEXT NOT NULL UNIQUE,
        created_at_utc TEXT NOT NULL DEFAULT (${NOW_UTC})
      );

      CREATE INDEX idx_stock_adjustments_batch
        ON stock_adjustments(batch_id, created_at_utc DESC);
    `,
  },
  {
    version: 7,
    name: 'verified_restore_history',
    sql: `
      CREATE TABLE restore_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        source_file_name TEXT NOT NULL,
        source_path TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        pre_restore_backup_path TEXT,
        status TEXT NOT NULL CHECK (status IN ('APPLIED', 'FAILED')),
        details TEXT,
        staged_at_utc TEXT,
        restored_at_utc TEXT NOT NULL DEFAULT (${NOW_UTC})
      );

      CREATE INDEX idx_restore_history_time
        ON restore_history(restored_at_utc DESC, id DESC);
    `,
  },
  {
    version: 8,
    name: 'supplier_purchase_returns',
    sql: `
      CREATE TABLE purchase_return_sequences (
        financial_year TEXT PRIMARY KEY,
        last_number INTEGER NOT NULL DEFAULT 0 CHECK (last_number >= 0)
      );

      CREATE TABLE purchase_returns (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        return_number TEXT NOT NULL UNIQUE,
        purchase_invoice_id INTEGER NOT NULL REFERENCES purchase_invoices(id) ON DELETE RESTRICT,
        supplier_id INTEGER NOT NULL REFERENCES suppliers(id) ON DELETE RESTRICT,
        supplier_name_snapshot TEXT NOT NULL,
        settlement_method TEXT NOT NULL
          CHECK (settlement_method IN ('CREDIT_NOTE', 'CASH', 'BANK', 'OTHER')),
        supplier_credit_note_number TEXT,
        total_return_paise INTEGER NOT NULL CHECK (total_return_paise >= 0),
        reason TEXT NOT NULL CHECK (length(trim(reason)) >= 3),
        status TEXT NOT NULL DEFAULT 'POSTED' CHECK (status IN ('POSTED', 'VOID')),
        idempotency_key TEXT NOT NULL UNIQUE,
        created_at_utc TEXT NOT NULL DEFAULT (${NOW_UTC}),
        voided_at_utc TEXT,
        void_reason TEXT
      );

      CREATE INDEX idx_purchase_returns_purchase
        ON purchase_returns(purchase_invoice_id, created_at_utc DESC);
      CREATE INDEX idx_purchase_returns_supplier
        ON purchase_returns(supplier_id, created_at_utc DESC);
      CREATE INDEX idx_purchase_returns_created
        ON purchase_returns(created_at_utc DESC, id DESC);

      CREATE TABLE purchase_return_lines (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        purchase_return_id INTEGER NOT NULL REFERENCES purchase_returns(id) ON DELETE RESTRICT,
        purchase_invoice_line_id INTEGER NOT NULL REFERENCES purchase_invoice_lines(id) ON DELETE RESTRICT,
        medicine_id INTEGER NOT NULL REFERENCES medicines(id) ON DELETE RESTRICT,
        batch_id INTEGER NOT NULL REFERENCES medicine_batches(id) ON DELETE RESTRICT,
        medicine_name_snapshot TEXT NOT NULL,
        batch_number_snapshot TEXT NOT NULL,
        paid_quantity_base INTEGER NOT NULL DEFAULT 0 CHECK (paid_quantity_base >= 0),
        free_quantity_base INTEGER NOT NULL DEFAULT 0 CHECK (free_quantity_base >= 0),
        stock_source TEXT NOT NULL CHECK (stock_source IN ('SALEABLE', 'QUARANTINE')),
        return_value_paise INTEGER NOT NULL CHECK (return_value_paise >= 0),
        CHECK (paid_quantity_base > 0 OR free_quantity_base > 0)
      );

      CREATE INDEX idx_purchase_return_lines_return
        ON purchase_return_lines(purchase_return_id);
      CREATE INDEX idx_purchase_return_lines_purchase_line
        ON purchase_return_lines(purchase_invoice_line_id);
      CREATE INDEX idx_purchase_return_lines_batch
        ON purchase_return_lines(batch_id);
    `,
  },
  {
    version: 9,
    name: 'single_owner_authentication',
    sql: `
      CREATE TABLE owner_credentials (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        owner_name TEXT NOT NULL CHECK (length(trim(owner_name)) >= 2),
        pin_salt_hex TEXT NOT NULL,
        pin_hash_hex TEXT NOT NULL,
        failed_attempts INTEGER NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
        locked_until_utc TEXT,
        created_at_utc TEXT NOT NULL DEFAULT (${NOW_UTC}),
        updated_at_utc TEXT NOT NULL DEFAULT (${NOW_UTC})
      );
    `,
  },
  {
    version: 10,
    name: 'configurable_indian_gst',
    sql: `
      INSERT OR IGNORE INTO app_settings(key, value) VALUES
        ('gst_registered_name', ''),
        ('gst_state_code', ''),
        ('gst_price_basis', 'INCLUSIVE'),
        ('gst_default_place_of_supply_code', ''),
        ('gst_registration_type', 'REGULAR');

      CREATE TABLE gst_tax_profiles (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        code TEXT NOT NULL UNIQUE COLLATE NOCASE,
        name TEXT NOT NULL,
        tax_category TEXT NOT NULL CHECK (tax_category IN (
          'TAXABLE', 'EXEMPT', 'NIL_RATED', 'NON_GST'
        )),
        gst_bps INTEGER NOT NULL DEFAULT 0 CHECK (gst_bps >= 0 AND gst_bps <= 10000),
        cess_bps INTEGER NOT NULL DEFAULT 0 CHECK (cess_bps >= 0 AND cess_bps <= 10000),
        is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at_utc TEXT NOT NULL DEFAULT (${NOW_UTC}),
        updated_at_utc TEXT NOT NULL DEFAULT (${NOW_UTC})
      );

      INSERT INTO gst_tax_profiles(code, name, tax_category, gst_bps, cess_bps, sort_order) VALUES
        ('GST-0', 'GST 0%', 'TAXABLE', 0, 0, 10),
        ('GST-5', 'GST 5%', 'TAXABLE', 500, 0, 20),
        ('GST-12', 'GST 12%', 'TAXABLE', 1200, 0, 30),
        ('GST-18', 'GST 18%', 'TAXABLE', 1800, 0, 40),
        ('GST-28', 'GST 28%', 'TAXABLE', 2800, 0, 50),
        ('EXEMPT', 'Exempt supply', 'EXEMPT', 0, 0, 60),
        ('NIL-RATED', 'Nil-rated supply', 'NIL_RATED', 0, 0, 70),
        ('NON-GST', 'Non-GST supply', 'NON_GST', 0, 0, 80);

      ALTER TABLE medicines ADD COLUMN gst_tax_category TEXT NOT NULL DEFAULT 'UNSET'
        CHECK (gst_tax_category IN ('UNSET', 'TAXABLE', 'EXEMPT', 'NIL_RATED', 'NON_GST'));
      ALTER TABLE medicines ADD COLUMN gst_cess_bps INTEGER NOT NULL DEFAULT 0
        CHECK (gst_cess_bps >= 0 AND gst_cess_bps <= 10000);
      ALTER TABLE medicines ADD COLUMN gst_tax_profile_id INTEGER
        REFERENCES gst_tax_profiles(id) ON DELETE SET NULL;

      ALTER TABLE sales_invoices ADD COLUMN gst_enabled_snapshot INTEGER NOT NULL DEFAULT 0
        CHECK (gst_enabled_snapshot IN (0, 1));
      ALTER TABLE sales_invoices ADD COLUMN gst_registered_name_snapshot TEXT NOT NULL DEFAULT '';
      ALTER TABLE sales_invoices ADD COLUMN supplier_state_code_snapshot TEXT NOT NULL DEFAULT '';
      ALTER TABLE sales_invoices ADD COLUMN recipient_name_snapshot TEXT NOT NULL DEFAULT '';
      ALTER TABLE sales_invoices ADD COLUMN recipient_gstin_snapshot TEXT NOT NULL DEFAULT '';
      ALTER TABLE sales_invoices ADD COLUMN recipient_address_snapshot TEXT NOT NULL DEFAULT '';
      ALTER TABLE sales_invoices ADD COLUMN place_of_supply_state_code_snapshot TEXT NOT NULL DEFAULT '';
      ALTER TABLE sales_invoices ADD COLUMN place_of_supply_state_name_snapshot TEXT NOT NULL DEFAULT '';
      ALTER TABLE sales_invoices ADD COLUMN gst_supply_type_snapshot TEXT NOT NULL DEFAULT 'NONE'
        CHECK (gst_supply_type_snapshot IN ('NONE', 'INTRA_STATE', 'INTER_STATE', 'INTRA_UT'));
      ALTER TABLE sales_invoices ADD COLUMN gst_price_basis_snapshot TEXT NOT NULL DEFAULT 'INCLUSIVE'
        CHECK (gst_price_basis_snapshot IN ('INCLUSIVE', 'EXCLUSIVE'));
      ALTER TABLE sales_invoices ADD COLUMN taxable_paise INTEGER NOT NULL DEFAULT 0 CHECK (taxable_paise >= 0);
      ALTER TABLE sales_invoices ADD COLUMN cgst_paise INTEGER NOT NULL DEFAULT 0 CHECK (cgst_paise >= 0);
      ALTER TABLE sales_invoices ADD COLUMN sgst_paise INTEGER NOT NULL DEFAULT 0 CHECK (sgst_paise >= 0);
      ALTER TABLE sales_invoices ADD COLUMN utgst_paise INTEGER NOT NULL DEFAULT 0 CHECK (utgst_paise >= 0);
      ALTER TABLE sales_invoices ADD COLUMN igst_paise INTEGER NOT NULL DEFAULT 0 CHECK (igst_paise >= 0);
      ALTER TABLE sales_invoices ADD COLUMN cess_paise INTEGER NOT NULL DEFAULT 0 CHECK (cess_paise >= 0);

      ALTER TABLE sales_invoice_lines ADD COLUMN hsn_code_snapshot TEXT NOT NULL DEFAULT '';
      ALTER TABLE sales_invoice_lines ADD COLUMN gst_tax_category_snapshot TEXT NOT NULL DEFAULT 'UNSET'
        CHECK (gst_tax_category_snapshot IN ('UNSET', 'TAXABLE', 'EXEMPT', 'NIL_RATED', 'NON_GST'));
      ALTER TABLE sales_invoice_lines ADD COLUMN cess_bps INTEGER NOT NULL DEFAULT 0 CHECK (cess_bps >= 0);
      ALTER TABLE sales_invoice_lines ADD COLUMN taxable_paise INTEGER NOT NULL DEFAULT 0 CHECK (taxable_paise >= 0);
      ALTER TABLE sales_invoice_lines ADD COLUMN cgst_paise INTEGER NOT NULL DEFAULT 0 CHECK (cgst_paise >= 0);
      ALTER TABLE sales_invoice_lines ADD COLUMN sgst_paise INTEGER NOT NULL DEFAULT 0 CHECK (sgst_paise >= 0);
      ALTER TABLE sales_invoice_lines ADD COLUMN utgst_paise INTEGER NOT NULL DEFAULT 0 CHECK (utgst_paise >= 0);
      ALTER TABLE sales_invoice_lines ADD COLUMN igst_paise INTEGER NOT NULL DEFAULT 0 CHECK (igst_paise >= 0);
      ALTER TABLE sales_invoice_lines ADD COLUMN cess_paise INTEGER NOT NULL DEFAULT 0 CHECK (cess_paise >= 0);

      ALTER TABLE sales_returns ADD COLUMN taxable_refund_paise INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE sales_returns ADD COLUMN cgst_refund_paise INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE sales_returns ADD COLUMN sgst_refund_paise INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE sales_returns ADD COLUMN utgst_refund_paise INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE sales_returns ADD COLUMN igst_refund_paise INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE sales_returns ADD COLUMN cess_refund_paise INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE sales_return_lines ADD COLUMN taxable_refund_paise INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE sales_return_lines ADD COLUMN cgst_refund_paise INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE sales_return_lines ADD COLUMN sgst_refund_paise INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE sales_return_lines ADD COLUMN utgst_refund_paise INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE sales_return_lines ADD COLUMN igst_refund_paise INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE sales_return_lines ADD COLUMN cess_refund_paise INTEGER NOT NULL DEFAULT 0;

      ALTER TABLE purchase_invoices ADD COLUMN supplier_state_code_snapshot TEXT NOT NULL DEFAULT '';
      ALTER TABLE purchase_invoices ADD COLUMN recipient_state_code_snapshot TEXT NOT NULL DEFAULT '';
      ALTER TABLE purchase_invoices ADD COLUMN gst_supply_type_snapshot TEXT NOT NULL DEFAULT 'NONE';
      ALTER TABLE purchase_invoices ADD COLUMN cgst_paise INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE purchase_invoices ADD COLUMN sgst_paise INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE purchase_invoices ADD COLUMN utgst_paise INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE purchase_invoices ADD COLUMN igst_paise INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE purchase_invoices ADD COLUMN cess_paise INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE purchase_invoice_lines ADD COLUMN cess_bps INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE purchase_invoice_lines ADD COLUMN cgst_paise INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE purchase_invoice_lines ADD COLUMN sgst_paise INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE purchase_invoice_lines ADD COLUMN utgst_paise INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE purchase_invoice_lines ADD COLUMN igst_paise INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE purchase_invoice_lines ADD COLUMN cess_paise INTEGER NOT NULL DEFAULT 0;

      CREATE INDEX idx_gst_profiles_active ON gst_tax_profiles(is_active, sort_order, id);
      CREATE INDEX idx_sales_invoices_gst_period
        ON sales_invoices(gst_enabled_snapshot, created_at_utc DESC);
    `,
  },
  {
    version: 11,
    name: 'owner_admin_and_bill_controls',
    sql: `
      INSERT OR IGNORE INTO app_settings(key, value) VALUES
        ('invoice_heading', 'Retail Invoice'),
        ('invoice_footer', 'Thank you. Please check medicines and expiry before leaving the counter.'),
        ('invoice_paper_size', 'A5'),
        ('invoice_layout', 'DETAILED'),
        ('invoice_show_patient_phone', 'true'),
        ('invoice_show_patient_address', 'true'),
        ('invoice_show_prescriber', 'true'),
        ('invoice_show_batch_expiry', 'true'),
        ('invoice_show_hsn', 'true'),
        ('invoice_show_mrp', 'true'),
        ('invoice_show_gst_breakup', 'true'),
        ('invoice_show_payment_method', 'true'),
        ('invoice_copies', '1'),
        ('inventory_expiry_warning_days', '90'),
        ('inventory_allow_negative_stock', 'false'),
        ('inventory_block_expired_sales', 'true'),
        ('patient_required_for_sale', 'false'),
        ('backup_retention_count', '30');

      ALTER TABLE purchase_returns ADD COLUMN taxable_return_paise INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE purchase_returns ADD COLUMN cgst_return_paise INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE purchase_returns ADD COLUMN sgst_return_paise INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE purchase_returns ADD COLUMN utgst_return_paise INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE purchase_returns ADD COLUMN igst_return_paise INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE purchase_returns ADD COLUMN cess_return_paise INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE purchase_return_lines ADD COLUMN taxable_return_paise INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE purchase_return_lines ADD COLUMN cgst_return_paise INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE purchase_return_lines ADD COLUMN sgst_return_paise INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE purchase_return_lines ADD COLUMN utgst_return_paise INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE purchase_return_lines ADD COLUMN igst_return_paise INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE purchase_return_lines ADD COLUMN cess_return_paise INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    version: 12,
    name: 'patient_credit_reminders_and_printer_selection',
    sql: `
      INSERT OR IGNORE INTO app_settings(key, value) VALUES
        ('printer_mode', 'SYSTEM_DIALOG'),
        ('printer_name', '');

      ALTER TABLE patients ADD COLUMN outstanding_reminder_enabled INTEGER NOT NULL DEFAULT 0
        CHECK (outstanding_reminder_enabled IN (0, 1));
      ALTER TABLE patients ADD COLUMN outstanding_reminder_date TEXT NOT NULL DEFAULT '';
      ALTER TABLE patients ADD COLUMN outstanding_reminder_note TEXT NOT NULL DEFAULT '';

      CREATE TABLE invoice_payments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sales_invoice_id INTEGER NOT NULL REFERENCES sales_invoices(id) ON DELETE RESTRICT,
        patient_id INTEGER REFERENCES patients(id) ON DELETE RESTRICT,
        amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
        payment_method TEXT NOT NULL CHECK (payment_method IN ('CASH', 'UPI', 'CARD', 'CREDIT', 'OTHER')),
        note TEXT NOT NULL DEFAULT '',
        idempotency_key TEXT NOT NULL UNIQUE,
        created_at_utc TEXT NOT NULL DEFAULT (${NOW_UTC})
      );

      CREATE INDEX idx_invoice_payments_invoice
        ON invoice_payments(sales_invoice_id, created_at_utc, id);
      CREATE INDEX idx_invoice_payments_patient
        ON invoice_payments(patient_id, created_at_utc DESC, id DESC);

      INSERT INTO invoice_payments(
        sales_invoice_id, patient_id, amount_paise, payment_method, note, idempotency_key, created_at_utc
      )
      SELECT
        id, patient_id, total_paise, payment_method, 'Opening paid balance from existing invoice',
        'migration-12-invoice-' || id, created_at_utc
      FROM sales_invoices
      WHERE status = 'POSTED' AND total_paise > 0;
    `,
  },
  {
    version: 13,
    name: 'patient_due_payment_receipts',
    sql: `
      CREATE TABLE patient_payment_receipts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        receipt_number TEXT NOT NULL UNIQUE,
        patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
        amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
        payment_method TEXT NOT NULL CHECK (payment_method IN ('CASH', 'UPI', 'CARD', 'OTHER')),
        note TEXT NOT NULL DEFAULT '',
        idempotency_key TEXT NOT NULL UNIQUE,
        created_at_utc TEXT NOT NULL DEFAULT (${NOW_UTC})
      );

      CREATE INDEX idx_patient_payment_receipts_patient
        ON patient_payment_receipts(patient_id, created_at_utc DESC, id DESC);

      ALTER TABLE invoice_payments ADD COLUMN patient_payment_receipt_id INTEGER
        REFERENCES patient_payment_receipts(id) ON DELETE RESTRICT;
      CREATE INDEX idx_invoice_payments_receipt
        ON invoice_payments(patient_payment_receipt_id, id);
    `,
  },
  {
    version: 14,
    name: 'weighted_inventory_cost_and_batch_status_repair',
    sql: `
      ALTER TABLE medicine_batches ADD COLUMN cost_basis_paise_per_pack INTEGER NOT NULL DEFAULT 0
        CHECK (cost_basis_paise_per_pack >= 0);
      ALTER TABLE purchase_invoice_lines ADD COLUMN inventory_cost_paise INTEGER NOT NULL DEFAULT 0
        CHECK (inventory_cost_paise >= 0);

      UPDATE medicine_batches
      SET cost_basis_paise_per_pack = purchase_price_paise_per_pack;
      UPDATE purchase_invoice_lines
      SET inventory_cost_paise = line_total_paise;

      UPDATE medicine_batches
      SET status = CASE
        WHEN quantity_on_hand_base > 0 THEN 'ACTIVE'
        WHEN quarantined_quantity_base > 0 THEN 'QUARANTINED'
        ELSE 'CLOSED'
      END;
    `,
  },
  {
    version: 15,
    name: 'purchase_itc_eligibility_snapshot',
    sql: `
      ALTER TABLE purchase_invoices ADD COLUMN itc_eligible_snapshot INTEGER NOT NULL DEFAULT 0
        CHECK (itc_eligible_snapshot IN (0, 1));

      -- Older purchases did not preserve whether the pharmacy was GST-registered when
      -- the invoice was posted. Keep them ineligible by default instead of silently
      -- treating historical tax as claimable input tax credit.
    `,
  },
  {
    version: 16,
    name: 'correct_historical_credit_invoice_backfill',
    sql: `
      -- Migration 12 treated every older posted invoice as fully paid. A CREDIT label
      -- is recoverable evidence that the older invoice was not paid at the counter, so
      -- remove only the synthetic migration payment. Real receipts and later payments
      -- use different idempotency keys and remain untouched.
      DELETE FROM invoice_payments
      WHERE id IN (
        SELECT ip.id
        FROM invoice_payments ip
        JOIN sales_invoices si ON si.id = ip.sales_invoice_id
        WHERE si.payment_method = 'CREDIT'
          AND ip.idempotency_key = 'migration-12-invoice-' || si.id
          AND ip.note = 'Opening paid balance from existing invoice'
          AND ip.patient_payment_receipt_id IS NULL
      );
    `,
  },
  {
    version: 17,
    name: 'sales_return_settlement_breakdown',
    sql: `
      ALTER TABLE sales_returns ADD COLUMN external_refund_paise INTEGER NOT NULL DEFAULT 0
        CHECK (external_refund_paise >= 0);
      ALTER TABLE sales_returns ADD COLUMN credit_reduction_paise INTEGER NOT NULL DEFAULT 0
        CHECK (credit_reduction_paise >= 0);

      -- Older CREDIT returns represented receivable reductions. Other methods were
      -- recorded as money paid back to the customer.
      UPDATE sales_returns
      SET external_refund_paise = CASE
            WHEN refund_method = 'CREDIT' THEN 0
            ELSE total_refund_paise
          END,
          credit_reduction_paise = CASE
            WHEN refund_method = 'CREDIT' THEN total_refund_paise
            ELSE 0
          END;

      CREATE TRIGGER validate_sales_return_settlement_insert
      BEFORE INSERT ON sales_returns
      WHEN NEW.external_refund_paise + NEW.credit_reduction_paise != NEW.total_refund_paise
      BEGIN
        SELECT RAISE(ABORT, 'sales return settlement must equal total return');
      END;

      CREATE TRIGGER validate_sales_return_settlement_update
      BEFORE UPDATE OF total_refund_paise, external_refund_paise, credit_reduction_paise
      ON sales_returns
      WHEN NEW.external_refund_paise + NEW.credit_reduction_paise != NEW.total_refund_paise
      BEGIN
        SELECT RAISE(ABORT, 'sales return settlement must equal total return');
      END;
    `,
  },
  {
    version: 18,
    name: 'correct_inventory_cost_basis_history',
    sql: `
      -- Migration 14 could only seed the batch basis from the latest recorded
      -- purchase price. Rebuild it from the immutable purchase-line inventory
      -- cost, spreading that cost over every received base unit (paid and free).
      -- Posted supplier returns reverse the same proportional cost allocation.
      WITH posted_return_quantities AS (
        SELECT
          prl.purchase_invoice_line_id,
          SUM(prl.paid_quantity_base + prl.free_quantity_base) AS returned_quantity_base
        FROM purchase_return_lines prl
        JOIN purchase_returns pr ON pr.id = prl.purchase_return_id
        WHERE pr.status = 'POSTED'
        GROUP BY prl.purchase_invoice_line_id
      ),
      remaining_purchase_lines AS (
        SELECT
          pil.batch_id,
          pil.received_quantity_base - MIN(
            pil.received_quantity_base,
            COALESCE(prq.returned_quantity_base, 0)
          ) AS remaining_quantity_base,
          CASE
            WHEN pil.received_quantity_base <= COALESCE(prq.returned_quantity_base, 0) THEN 0
            ELSE pil.inventory_cost_paise - CAST(ROUND(
              pil.inventory_cost_paise
              * COALESCE(prq.returned_quantity_base, 0)
              * 1.0 / pil.received_quantity_base
            ) AS INTEGER)
          END AS remaining_inventory_cost_paise
        FROM purchase_invoice_lines pil
        JOIN purchase_invoices pi ON pi.id = pil.purchase_invoice_id
        LEFT JOIN posted_return_quantities prq ON prq.purchase_invoice_line_id = pil.id
        WHERE pi.status = 'POSTED' AND pil.received_quantity_base > 0
      ),
      batch_purchase_cost AS (
        SELECT
          batch_id,
          SUM(remaining_quantity_base) AS remaining_quantity_base,
          SUM(remaining_inventory_cost_paise) AS remaining_inventory_cost_paise
        FROM remaining_purchase_lines
        GROUP BY batch_id
      )
      UPDATE medicine_batches
      SET cost_basis_paise_per_pack = CASE
        WHEN COALESCE((
          SELECT bpc.remaining_quantity_base
          FROM batch_purchase_cost bpc
          WHERE bpc.batch_id = medicine_batches.id
        ), 0) > 0
        THEN CAST(ROUND(
          (SELECT bpc.remaining_inventory_cost_paise
             FROM batch_purchase_cost bpc
            WHERE bpc.batch_id = medicine_batches.id)
          * (SELECT m.units_per_pack FROM medicines m WHERE m.id = medicine_batches.medicine_id)
          * 1.0
          / (SELECT bpc.remaining_quantity_base
               FROM batch_purchase_cost bpc
              WHERE bpc.batch_id = medicine_batches.id)
        ) AS INTEGER)
        -- Manual receipts and fully returned historical purchase layers do not
        -- retain a line-level cost ledger. Mixed manual/purchase provenance is
        -- also not separable historically, so usable purchase lines are the best
        -- evidence; without them, the recorded purchase price is the only
        -- deterministic fallback.
        ELSE purchase_price_paise_per_pack
      END;
    `,
  },
  {
    version: 19,
    name: 'sale_line_inventory_cost_snapshot',
    sql: `
      ALTER TABLE sales_invoice_lines ADD COLUMN inventory_cost_paise INTEGER NOT NULL DEFAULT 0
        CHECK (inventory_cost_paise >= 0);

      -- Older sales did not retain their posting-time inventory cost. Use the
      -- repaired current batch basis as the best deterministic approximation;
      -- all new sales store the exact posting-time amount.
      UPDATE sales_invoice_lines
      SET inventory_cost_paise = CAST(ROUND(
        quantity_base
        * (SELECT b.cost_basis_paise_per_pack
             FROM medicine_batches b
            WHERE b.id = sales_invoice_lines.batch_id)
        * 1.0
        / (SELECT m.units_per_pack
             FROM medicine_batches b
             JOIN medicines m ON m.id = b.medicine_id
            WHERE b.id = sales_invoice_lines.batch_id)
      ) AS INTEGER);
    `,
  },
  {
    version: 20,
    name: 'synchronize_linked_gst_profiles',
    sql: `
      -- Active profiles are authoritative for every medicine that remains linked.
      UPDATE medicines
      SET gst_tax_category = (
            SELECT p.tax_category FROM gst_tax_profiles p
            WHERE p.id = medicines.gst_tax_profile_id AND p.is_active = 1
          ),
          default_gst_bps = (
            SELECT p.gst_bps FROM gst_tax_profiles p
            WHERE p.id = medicines.gst_tax_profile_id AND p.is_active = 1
          ),
          gst_cess_bps = (
            SELECT p.cess_bps FROM gst_tax_profiles p
            WHERE p.id = medicines.gst_tax_profile_id AND p.is_active = 1
          ),
          updated_at_utc = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE gst_tax_profile_id IN (
        SELECT id FROM gst_tax_profiles WHERE is_active = 1
      );

      -- Older builds allowed a linked profile to be deactivated without defining
      -- the medicine's behavior. Preserve its last copied rates as a custom tax
      -- configuration, but remove the misleading inactive link.
      UPDATE medicines
      SET gst_tax_profile_id = NULL,
          updated_at_utc = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE gst_tax_profile_id IN (
        SELECT id FROM gst_tax_profiles WHERE is_active = 0
      );
    `,
  },
  {
    version: 21,
    name: 'correct_non_taxable_supply_snapshots',
    sql: `
      -- Earlier builds stored exempt, nil-rated and non-GST supply value in the
      -- taxable field. Keep invoice value intact while correcting tax semantics.
      UPDATE sales_invoice_lines
      SET taxable_paise = 0
      WHERE gst_tax_category_snapshot IN ('EXEMPT', 'NIL_RATED', 'NON_GST');

      UPDATE sales_return_lines
      SET taxable_refund_paise = 0
      WHERE sales_invoice_line_id IN (
        SELECT id FROM sales_invoice_lines
        WHERE gst_tax_category_snapshot IN ('EXEMPT', 'NIL_RATED', 'NON_GST')
      );

      UPDATE sales_invoices
      SET taxable_paise = COALESCE((
        SELECT SUM(sil.taxable_paise)
        FROM sales_invoice_lines sil
        WHERE sil.invoice_id = sales_invoices.id
      ), 0);

      UPDATE sales_returns
      SET taxable_refund_paise = COALESCE((
        SELECT SUM(srl.taxable_refund_paise)
        FROM sales_return_lines srl
        WHERE srl.sales_return_id = sales_returns.id
      ), 0);
    `,
  },
  {
    version: 22,
    name: 'canonical_batch_number_identity',
    sql: `
      CREATE TRIGGER validate_batch_number_normalized_insert
      BEFORE INSERT ON medicine_batches
      WHEN NEW.batch_number != UPPER(TRIM(NEW.batch_number))
      BEGIN
        SELECT RAISE(ABORT, 'batch number must be trimmed and uppercase');
      END;

      CREATE TRIGGER validate_batch_number_normalized_update
      BEFORE UPDATE OF batch_number ON medicine_batches
      WHEN NEW.batch_number != UPPER(TRIM(NEW.batch_number))
      BEGIN
        SELECT RAISE(ABORT, 'batch number must be trimmed and uppercase');
      END;
    `,
    run: (db) => {
      const rows = db.prepare(`
        SELECT id, medicine_id, UPPER(TRIM(batch_number)) AS canonical_batch_number
        FROM medicine_batches
        ORDER BY medicine_id, id
      `).all() as Array<{
        id: number;
        medicine_id: number;
        canonical_batch_number: string;
      }>;

      // Move every legacy value out of the way before repairing case-only
      // collisions. Historical transaction snapshots remain untouched.
      db.exec(`
        UPDATE medicine_batches
        SET batch_number = '__MM22_TMP__' || id || '__' || UPPER(HEX(RANDOMBLOB(8)))
      `);
      const update = db.prepare('UPDATE medicine_batches SET batch_number = ? WHERE id = ?');
      const usedByMedicine = new Map<number, Set<string>>();
      for (const row of rows) {
        const used = usedByMedicine.get(row.medicine_id) ?? new Set<string>();
        const base = row.canonical_batch_number;
        let candidate = base;
        let suffix = 1;
        while (used.has(candidate.toUpperCase())) {
          candidate = `${base}-DUP-${row.id}${suffix === 1 ? '' : `-${suffix}`}`;
          suffix += 1;
        }
        update.run(candidate, row.id);
        used.add(candidate.toUpperCase());
        usedByMedicine.set(row.medicine_id, used);
      }
      db.exec(`
        CREATE UNIQUE INDEX idx_batches_medicine_number_nocase
          ON medicine_batches(medicine_id, batch_number COLLATE NOCASE)
      `);
    },
  },
  {
    version: 23,
    name: 'replay_historical_weighted_inventory_cost',
    sql: `
      -- Versions 18 and 19 had no event-time cost ledger available in SQL: they
      -- repaired aggregate purchase cost but could not account for stock sold
      -- between receipts. The replay below uses immutable transaction lines and
      -- stock-movement insertion order to reconstruct moving-average cost.
      SELECT 1;
    `,
    run: (db) => {
      type BatchRow = {
        id: number;
        units_per_pack: number;
        physical_quantity_base: number;
      };
      type MovementRow = {
        sequence: number;
        batch_id: number;
        movement_type: string;
        quantity_delta_base: number;
        quarantine_delta_base: number;
        reference_type: string | null;
        reference_id: string | null;
      };
      type ReplayEvent = {
        sequence: number;
        referenceType: string | null;
        referenceId: string | null;
        physicalDelta: number;
        movementTypes: Set<string>;
      };
      type CostLine = { quantityBase: number; inventoryCostPaise: number };

      const batches = db.prepare(`
        SELECT b.id, m.units_per_pack,
               b.quantity_on_hand_base + b.quarantined_quantity_base AS physical_quantity_base
        FROM medicine_batches b
        JOIN medicines m ON m.id = b.medicine_id
        ORDER BY b.id
      `).all() as BatchRow[];
      const movements = db.prepare(`
        SELECT rowid AS sequence, batch_id, movement_type, quantity_delta_base,
               quarantine_delta_base, reference_type, reference_id
        FROM stock_movements
        ORDER BY rowid
      `).all() as MovementRow[];

      const groupedEvents = new Map<number, Map<string, ReplayEvent>>();
      for (const movement of movements) {
        const batchEvents = groupedEvents.get(movement.batch_id) ?? new Map<string, ReplayEvent>();
        const hasReference = movement.reference_type !== null && movement.reference_id !== null;
        const key = hasReference
          ? `${movement.reference_type}\u0000${movement.reference_id}`
          : `ROW\u0000${movement.sequence}`;
        const event = batchEvents.get(key) ?? {
          sequence: movement.sequence,
          referenceType: movement.reference_type,
          referenceId: movement.reference_id,
          physicalDelta: 0,
          movementTypes: new Set<string>(),
        };
        event.sequence = Math.min(event.sequence, movement.sequence);
        event.physicalDelta += movement.quantity_delta_base + movement.quarantine_delta_base;
        event.movementTypes.add(movement.movement_type);
        batchEvents.set(key, event);
        groupedEvents.set(movement.batch_id, batchEvents);
      }

      const purchaseLines = db.prepare(`
        SELECT pil.id, pil.received_quantity_base, pil.inventory_cost_paise
        FROM purchase_invoice_lines pil
        JOIN purchase_invoices pi ON pi.id = pil.purchase_invoice_id
        WHERE pi.id = ? AND pil.batch_id = ? AND pi.status = 'POSTED'
        ORDER BY pil.id
      `);
      const saleLines = db.prepare(`
        SELECT sil.id, sil.quantity_base
        FROM sales_invoice_lines sil
        JOIN sales_invoices si ON si.id = sil.invoice_id
        WHERE si.id = ? AND sil.batch_id = ? AND si.status = 'POSTED'
        ORDER BY sil.id
      `);
      const salesReturnLines = db.prepare(`
        SELECT srl.id, srl.sales_invoice_line_id, srl.quantity_base
        FROM sales_return_lines srl
        JOIN sales_returns sr ON sr.id = srl.sales_return_id
        WHERE sr.id = ? AND srl.batch_id = ? AND sr.status = 'POSTED'
        ORDER BY srl.id
      `);
      const purchaseReturnLines = db.prepare(`
        SELECT prl.id, prl.purchase_invoice_line_id,
               prl.paid_quantity_base + prl.free_quantity_base AS quantity_base
        FROM purchase_return_lines prl
        JOIN purchase_returns pr ON pr.id = prl.purchase_return_id
        WHERE pr.id = ? AND prl.batch_id = ? AND pr.status = 'POSTED'
        ORDER BY prl.id
      `);
      const stockAdjustment = db.prepare(`
        SELECT adjustment_type, quantity_base
        FROM stock_adjustments
        WHERE id = ? AND batch_id = ?
      `);
      const postedPurchaseLineCount = db.prepare(`
        SELECT COUNT(*)
        FROM purchase_invoice_lines pil
        JOIN purchase_invoices pi ON pi.id = pil.purchase_invoice_id
        WHERE pil.batch_id = ? AND pi.status = 'POSTED'
      `).pluck();
      const postedSaleLineCount = db.prepare(`
        SELECT COUNT(*)
        FROM sales_invoice_lines sil
        JOIN sales_invoices si ON si.id = sil.invoice_id
        WHERE sil.batch_id = ? AND si.status = 'POSTED'
      `).pluck();
      const postedSalesReturnLineCount = db.prepare(`
        SELECT COUNT(*)
        FROM sales_return_lines srl
        JOIN sales_returns sr ON sr.id = srl.sales_return_id
        WHERE srl.batch_id = ? AND sr.status = 'POSTED'
      `).pluck();
      const postedPurchaseReturnLineCount = db.prepare(`
        SELECT COUNT(*)
        FROM purchase_return_lines prl
        JOIN purchase_returns pr ON pr.id = prl.purchase_return_id
        WHERE prl.batch_id = ? AND pr.status = 'POSTED'
      `).pluck();
      const incompatiblePackSnapshotCount = db.prepare(`
        SELECT
          (SELECT COUNT(*)
             FROM purchase_invoice_lines pil
             JOIN purchase_invoices pi ON pi.id = pil.purchase_invoice_id
            WHERE pil.batch_id = ? AND pi.status = 'POSTED'
              AND pil.units_per_pack_snapshot != ?)
          +
          (SELECT COUNT(*)
             FROM sales_invoice_lines sil
             JOIN sales_invoices si ON si.id = sil.invoice_id
            WHERE sil.batch_id = ? AND si.status = 'POSTED'
              AND sil.units_per_pack_snapshot != ?)
      `).pluck();
      const updateSaleCost = db.prepare(`
        UPDATE sales_invoice_lines SET inventory_cost_paise = ? WHERE id = ?
      `);
      const updateBatchBasis = db.prepare(`
        UPDATE medicine_batches
        SET cost_basis_paise_per_pack = ?,
            updated_at_utc = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE id = ?
      `);

      const referenceNumber = (event: ReplayEvent): number | null => {
        if (event.referenceId === null || !/^\d+$/.test(event.referenceId)) return null;
        const value = Number(event.referenceId);
        return Number.isSafeInteger(value) && value > 0 ? value : null;
      };
      const onlyMovementTypes = (event: ReplayEvent, allowed: string[]): boolean => (
        [...event.movementTypes].every((movementType) => allowed.includes(movementType))
      );
      const allocatedThrough = (totalCost: number, totalQuantity: number, quantity: number): number => {
        if (quantity <= 0) return 0;
        if (quantity >= totalQuantity) return totalCost;
        return Math.round((quantity * totalCost) / totalQuantity);
      };

      for (const batch of batches) {
        const events = [...(groupedEvents.get(batch.id)?.values() ?? [])]
          .sort((left, right) => left.sequence - right.sequence);
        if (events.length === 0) continue;

        // Manual receipts and positive adjustments have no immutable cost snapshot.
        // Never guess through them: leave the v18/v19 fallback untouched.
        if (events.some((event) => event.movementTypes.has('OPENING_STOCK')
          || event.movementTypes.has('ADJUSTMENT_IN'))) continue;
        if (!events.some((event) => event.referenceType === 'PURCHASE_INVOICE')) continue;
        if (Number(incompatiblePackSnapshotCount.get(
          batch.id,
          batch.units_per_pack,
          batch.id,
          batch.units_per_pack,
        )) > 0) continue;

        let quantityBase = 0;
        let costBasisPaisePerPack = 0;
        let valid = true;
        const purchaseCostLines = new Map<number, CostLine>();
        const saleCostLines = new Map<number, CostLine>();
        const returnedPurchaseQuantity = new Map<number, number>();
        const returnedSaleQuantity = new Map<number, number>();
        const processedSalesReturns = new Set<number>();
        const processedPurchaseReturns = new Set<number>();
        const pendingSaleCosts: Array<{ id: number; inventoryCostPaise: number }> = [];

        for (const event of events) {
          if (!valid) break;
          const referenceId = referenceNumber(event);

          if (event.referenceType === 'PURCHASE_INVOICE') {
            if (referenceId === null || !onlyMovementTypes(event, ['PURCHASE'])) {
              valid = false;
              break;
            }
            const lines = purchaseLines.all(referenceId, batch.id) as Array<{
              id: number;
              received_quantity_base: number;
              inventory_cost_paise: number;
            }>;
            const eventQuantity = lines.reduce((sum, line) => sum + line.received_quantity_base, 0);
            if (lines.length === 0 || event.physicalDelta !== eventQuantity) {
              valid = false;
              break;
            }
            for (const line of lines) {
              if (purchaseCostLines.has(line.id) || line.received_quantity_base <= 0) {
                valid = false;
                break;
              }
              const incomingBasis = Math.round(
                (line.inventory_cost_paise * batch.units_per_pack) / line.received_quantity_base,
              );
              costBasisPaisePerPack = Math.round((
                (quantityBase * costBasisPaisePerPack)
                + (line.received_quantity_base * incomingBasis)
              ) / (quantityBase + line.received_quantity_base));
              quantityBase += line.received_quantity_base;
              purchaseCostLines.set(line.id, {
                quantityBase: line.received_quantity_base,
                inventoryCostPaise: line.inventory_cost_paise,
              });
            }
            continue;
          }

          if (event.referenceType === 'SALES_INVOICE') {
            if (referenceId === null || !onlyMovementTypes(event, ['SALE'])) {
              valid = false;
              break;
            }
            const lines = saleLines.all(referenceId, batch.id) as Array<{
              id: number;
              quantity_base: number;
            }>;
            const eventQuantity = lines.reduce((sum, line) => sum + line.quantity_base, 0);
            if (lines.length === 0 || event.physicalDelta !== -eventQuantity) {
              valid = false;
              break;
            }
            for (const line of lines) {
              if (saleCostLines.has(line.id) || line.quantity_base <= 0 || line.quantity_base > quantityBase) {
                valid = false;
                break;
              }
              const inventoryCostPaise = Math.round(
                (line.quantity_base * costBasisPaisePerPack) / batch.units_per_pack,
              );
              saleCostLines.set(line.id, { quantityBase: line.quantity_base, inventoryCostPaise });
              pendingSaleCosts.push({ id: line.id, inventoryCostPaise });
              quantityBase -= line.quantity_base;
            }
            continue;
          }

          if (event.referenceType === 'SALES_RETURN') {
            if (referenceId === null || !onlyMovementTypes(event, ['SALE_RETURN', 'QUARANTINE_IN'])) {
              valid = false;
              break;
            }
            const lines = salesReturnLines.all(referenceId, batch.id) as Array<{
              id: number;
              sales_invoice_line_id: number;
              quantity_base: number;
            }>;
            const eventQuantity = lines.reduce((sum, line) => sum + line.quantity_base, 0);
            if (lines.length === 0 || event.physicalDelta !== eventQuantity) {
              valid = false;
              break;
            }
            for (const line of lines) {
              const sold = saleCostLines.get(line.sales_invoice_line_id);
              const alreadyReturned = returnedSaleQuantity.get(line.sales_invoice_line_id) ?? 0;
              if (!sold || processedSalesReturns.has(line.id)
                || alreadyReturned + line.quantity_base > sold.quantityBase) {
                valid = false;
                break;
              }
              const inventoryCostPaise = allocatedThrough(
                sold.inventoryCostPaise,
                sold.quantityBase,
                alreadyReturned + line.quantity_base,
              ) - allocatedThrough(sold.inventoryCostPaise, sold.quantityBase, alreadyReturned);
              const inventoryValueBefore = Math.round(
                (quantityBase * costBasisPaisePerPack) / batch.units_per_pack,
              );
              quantityBase += line.quantity_base;
              costBasisPaisePerPack = Math.round(
                ((inventoryValueBefore + inventoryCostPaise) * batch.units_per_pack) / quantityBase,
              );
              returnedSaleQuantity.set(
                line.sales_invoice_line_id,
                alreadyReturned + line.quantity_base,
              );
              processedSalesReturns.add(line.id);
            }
            continue;
          }

          if (event.referenceType === 'PURCHASE_RETURN') {
            if (referenceId === null || !onlyMovementTypes(event, ['PURCHASE_RETURN'])) {
              valid = false;
              break;
            }
            const lines = purchaseReturnLines.all(referenceId, batch.id) as Array<{
              id: number;
              purchase_invoice_line_id: number;
              quantity_base: number;
            }>;
            const eventQuantity = lines.reduce((sum, line) => sum + line.quantity_base, 0);
            if (lines.length === 0 || event.physicalDelta !== -eventQuantity) {
              valid = false;
              break;
            }
            for (const line of lines) {
              const purchased = purchaseCostLines.get(line.purchase_invoice_line_id);
              const alreadyReturned = returnedPurchaseQuantity.get(line.purchase_invoice_line_id) ?? 0;
              if (!purchased || processedPurchaseReturns.has(line.id)
                || alreadyReturned + line.quantity_base > purchased.quantityBase
                || line.quantity_base > quantityBase) {
                valid = false;
                break;
              }
              quantityBase -= line.quantity_base;
              // Supplier credit remains tied to its immutable purchase line, but
              // physical stock leaves at the batch's current moving-average cost.
              // Removing stock therefore does not change the per-pack basis of
              // the units that remain.
              if (quantityBase === 0) costBasisPaisePerPack = 0;
              returnedPurchaseQuantity.set(
                line.purchase_invoice_line_id,
                alreadyReturned + line.quantity_base,
              );
              processedPurchaseReturns.add(line.id);
            }
            continue;
          }

          if (event.referenceType === 'STOCK_ADJUSTMENT') {
            if (referenceId === null) {
              valid = false;
              break;
            }
            const adjustment = stockAdjustment.get(referenceId, batch.id) as {
              adjustment_type: string;
              quantity_base: number;
            } | undefined;
            if (!adjustment || adjustment.adjustment_type === 'ADD_SALEABLE') {
              valid = false;
              break;
            }
            const expectedDelta = adjustment.adjustment_type === 'REMOVE_SALEABLE'
              || adjustment.adjustment_type === 'DISPOSE_QUARANTINE'
              ? -adjustment.quantity_base
              : 0;
            const expectedMovementType = adjustment.adjustment_type === 'REMOVE_SALEABLE'
              ? 'ADJUSTMENT_OUT'
              : adjustment.adjustment_type === 'QUARANTINE'
                ? 'QUARANTINE_IN'
                : adjustment.adjustment_type === 'RELEASE_QUARANTINE'
                  ? 'QUARANTINE_RELEASE'
                  : 'QUARANTINE_DISPOSAL';
            if (!onlyMovementTypes(event, [expectedMovementType])
              || event.physicalDelta !== expectedDelta
              || quantityBase + expectedDelta < 0) {
              valid = false;
              break;
            }
            quantityBase += expectedDelta;
            continue;
          }

          // Legacy damage/expiry removals and quarantine transfers are recoverable
          // from their movement delta because neither operation changes unit cost.
          const recoverableRemoval = onlyMovementTypes(event, [
            'DAMAGE', 'EXPIRY', 'ADJUSTMENT_OUT', 'QUARANTINE_IN',
            'QUARANTINE_RELEASE', 'QUARANTINE_DISPOSAL',
          ]) && event.physicalDelta <= 0;
          if (!recoverableRemoval || quantityBase + event.physicalDelta < 0) {
            valid = false;
            break;
          }
          quantityBase += event.physicalDelta;
        }

        if (!valid || quantityBase !== batch.physical_quantity_base
          || purchaseCostLines.size !== Number(postedPurchaseLineCount.get(batch.id))
          || saleCostLines.size !== Number(postedSaleLineCount.get(batch.id))
          || processedSalesReturns.size !== Number(postedSalesReturnLineCount.get(batch.id))
          || processedPurchaseReturns.size !== Number(postedPurchaseReturnLineCount.get(batch.id))) {
          continue;
        }

        for (const line of pendingSaleCosts) {
          updateSaleCost.run(line.inventoryCostPaise, line.id);
        }
        updateBatchBasis.run(costBasisPaisePerPack, batch.id);
      }
    },
  },
  {
    version: 24,
    name: 'seed_approved_store_identity_defaults',
    sql: `
      -- These values came from the approved Madina Medical brief. Only fill
      -- empty fields so an existing installation's manager-entered identity is
      -- never overwritten. GST remains intentionally blank and disabled.
      UPDATE app_settings
      SET value = 'ZP Urdu School, Nagar Panchayat Road, Barshitakli, Dist. Akola, Maharashtra - 444401',
          updated_at_utc = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE key = 'store_address' AND length(trim(value)) = 0;

      UPDATE app_settings
      SET value = '20/596857, 21/596858',
          updated_at_utc = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE key = 'drug_licence_number' AND length(trim(value)) = 0;
    `,
  },
  {
    version: 25,
    name: 'repair_supplier_return_and_purchase_metadata',
    sql: `
      -- Re-run the conservative chronological replay after supplier returns were
      -- corrected to remove physical stock at the batch's moving-average cost.
      -- The callback also repairs only provable purchase movement/rate metadata.
      -- Posted invoice, supplier-credit and GST monetary snapshots remain intact.
      SELECT 1;
    `,
    run: (db) => {
      const replay = migrations.find((migration) => migration.version === 23)?.run;
      if (!replay) throw new Error('Inventory cost replay migration is unavailable.');
      replay(db);

      type HistoricalBatch = {
        id: number;
        medicine_id: number;
        quantity_on_hand_base: number;
        quarantined_quantity_base: number;
        purchase_price_paise_per_pack: number;
        received_quantity_base: number;
        free_quantity_received_base: number;
      };
      type HistoricalMovement = {
        sequence: number;
        id: string;
        medicine_id: number;
        batch_id: number;
        movement_type: string;
        quantity_delta_base: number;
        quarantine_delta_base: number;
        balance_after_base: number;
        quarantine_balance_after_base: number;
        reference_type: string | null;
        reference_id: string | null;
      };
      type PurchaseLineEvidence = {
        id: number;
        purchase_invoice_id: number;
        status: string;
        purchased_quantity_base: number;
        free_quantity_base: number;
        received_quantity_base: number;
        purchase_price_paise_per_pack: number;
      };

      const batches = db.prepare(`
        SELECT id, medicine_id, quantity_on_hand_base, quarantined_quantity_base,
               purchase_price_paise_per_pack, received_quantity_base,
               free_quantity_received_base
        FROM medicine_batches
        ORDER BY id
      `).all() as HistoricalBatch[];
      const movements = db.prepare(`
        SELECT rowid AS sequence, id, medicine_id, batch_id, movement_type,
               quantity_delta_base, quarantine_delta_base, balance_after_base,
               quarantine_balance_after_base, reference_type, reference_id
        FROM stock_movements
        ORDER BY rowid
      `).all() as HistoricalMovement[];
      const movementsByBatch = new Map<number, HistoricalMovement[]>();
      for (const movement of movements) {
        const batchMovements = movementsByBatch.get(movement.batch_id) ?? [];
        batchMovements.push(movement);
        movementsByBatch.set(movement.batch_id, batchMovements);
      }

      const reconciledBatches = new Set<number>();
      const updatePurchaseQuarantineSnapshot = db.prepare(`
        UPDATE stock_movements
        SET quarantine_balance_after_base = ?
        WHERE id = ? AND movement_type = 'PURCHASE'
      `);

      for (const batch of batches) {
        const batchMovements = movementsByBatch.get(batch.id) ?? [];
        if (batchMovements.length === 0) continue;
        let saleableBalance = 0;
        let quarantineBalance = 0;
        let valid = true;
        const purchaseSnapshotRepairs: Array<{ id: string; balance: number }> = [];

        for (const movement of batchMovements) {
          saleableBalance += movement.quantity_delta_base;
          quarantineBalance += movement.quarantine_delta_base;
          if (movement.medicine_id !== batch.medicine_id
            || saleableBalance < 0
            || quarantineBalance < 0
            || movement.balance_after_base !== saleableBalance) {
            valid = false;
            break;
          }
          if (movement.movement_type === 'PURCHASE') {
            if (movement.quantity_delta_base <= 0 || movement.quarantine_delta_base !== 0) {
              valid = false;
              break;
            }
            if (movement.quarantine_balance_after_base !== quarantineBalance) {
              purchaseSnapshotRepairs.push({ id: movement.id, balance: quarantineBalance });
            }
          } else if (movement.quarantine_balance_after_base !== quarantineBalance) {
            // Purchase snapshots are the only known faulty writer. If any other
            // snapshot disagrees, the historical chain is not safe to rewrite.
            valid = false;
            break;
          }
        }

        if (!valid
          || saleableBalance !== batch.quantity_on_hand_base
          || quarantineBalance !== batch.quarantined_quantity_base) {
          continue;
        }
        reconciledBatches.add(batch.id);
        for (const repair of purchaseSnapshotRepairs) {
          updatePurchaseQuarantineSnapshot.run(repair.balance, repair.id);
        }
      }

      const purchaseLinesForBatch = db.prepare(`
        SELECT pil.id, pil.purchase_invoice_id, pi.status,
               pil.purchased_quantity_base, pil.free_quantity_base,
               pil.received_quantity_base, pil.purchase_price_paise_per_pack
        FROM purchase_invoice_lines pil
        JOIN purchase_invoices pi ON pi.id = pil.purchase_invoice_id
        WHERE pil.batch_id = ?
        ORDER BY pil.id
      `);
      const updateLastPaidRate = db.prepare(`
        UPDATE medicine_batches
        SET purchase_price_paise_per_pack = ?,
            updated_at_utc = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE id = ? AND purchase_price_paise_per_pack = 0
      `);

      for (const batch of batches) {
        if (batch.purchase_price_paise_per_pack !== 0
          || !reconciledBatches.has(batch.id)) continue;
        const batchMovements = movementsByBatch.get(batch.id) ?? [];
        if (batchMovements.some((movement) => movement.movement_type === 'OPENING_STOCK'
          || movement.movement_type === 'ADJUSTMENT_IN')) continue;

        const purchaseMovements = batchMovements.filter(
          (movement) => movement.movement_type === 'PURCHASE',
        );
        if (purchaseMovements.length === 0) continue;
        const purchaseEvents = new Map<number, HistoricalMovement>();
        let reliable = true;
        for (const movement of purchaseMovements) {
          if (movement.reference_type !== 'PURCHASE_INVOICE'
            || movement.reference_id === null
            || !/^\d+$/.test(movement.reference_id)) {
            reliable = false;
            break;
          }
          const invoiceId = Number(movement.reference_id);
          if (!Number.isSafeInteger(invoiceId) || invoiceId <= 0
            || purchaseEvents.has(invoiceId)) {
            // A normal purchase has exactly one immutable line and movement per
            // batch. Merged or duplicate streams are deliberately left alone.
            reliable = false;
            break;
          }
          purchaseEvents.set(invoiceId, movement);
        }
        if (!reliable) continue;

        const lines = purchaseLinesForBatch.all(batch.id) as PurchaseLineEvidence[];
        if (lines.length !== purchaseEvents.size
          || lines.some((line) => line.status !== 'POSTED'
            || line.received_quantity_base <= 0
            || line.received_quantity_base !== line.purchased_quantity_base + line.free_quantity_base)) {
          continue;
        }
        const linesByInvoice = new Map<number, PurchaseLineEvidence>();
        for (const line of lines) {
          if (linesByInvoice.has(line.purchase_invoice_id)) {
            reliable = false;
            break;
          }
          const movement = purchaseEvents.get(line.purchase_invoice_id);
          if (!movement || movement.quantity_delta_base !== line.received_quantity_base) {
            reliable = false;
            break;
          }
          linesByInvoice.set(line.purchase_invoice_id, line);
        }
        if (!reliable
          || linesByInvoice.size !== purchaseEvents.size
          || lines.reduce((sum, line) => sum + line.received_quantity_base, 0)
            !== batch.received_quantity_base
          || lines.reduce((sum, line) => sum + line.free_quantity_base, 0)
            !== batch.free_quantity_received_base) {
          continue;
        }

        const receipts = [...purchaseEvents.entries()]
          .map(([invoiceId, movement]) => ({
            sequence: movement.sequence,
            line: linesByInvoice.get(invoiceId),
          }))
          .sort((left, right) => left.sequence - right.sequence);
        if (receipts.some((receipt) => !receipt.line)) continue;
        const latest = receipts.at(-1)?.line;
        if (!latest
          || latest.purchased_quantity_base !== 0
          || latest.free_quantity_base <= 0
          || latest.purchase_price_paise_per_pack !== 0) {
          continue;
        }
        const lastPaid = [...receipts]
          .reverse()
          .map((receipt) => receipt.line as PurchaseLineEvidence)
          .find((line) => line.purchased_quantity_base > 0);
        if (!lastPaid || lastPaid.purchase_price_paise_per_pack <= 0) continue;
        updateLastPaidRate.run(lastPaid.purchase_price_paise_per_pack, batch.id);
      }
    },
  },
  {
    version: 26,
    name: 'add_sales_line_mrp_snapshot',
    sql: `
      ALTER TABLE sales_invoice_lines
      ADD COLUMN mrp_paise_per_pack_snapshot INTEGER NOT NULL DEFAULT 0 CHECK (mrp_paise_per_pack_snapshot >= 0);
    `,
  },
];

export function runMigrations(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      applied_at_utc TEXT NOT NULL DEFAULT (${NOW_UTC})
    );
  `);

  const applied = new Set(
    (db.prepare('SELECT version FROM schema_migrations').pluck().all() as number[]),
  );

  const applyMigration = db.transaction((migration: Migration) => {
    db.exec(migration.sql);
    migration.run?.(db);
    db.prepare('INSERT INTO schema_migrations(version, name) VALUES (?, ?)').run(
      migration.version,
      migration.name,
    );
  });

  for (const migration of migrations) {
    if (!applied.has(migration.version)) {
      applyMigration(migration);
    }
  }
}
