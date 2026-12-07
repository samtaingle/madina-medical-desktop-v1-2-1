import Database from 'better-sqlite3';
import { migrations } from './migrations';

type ColumnSignature = {
  name: string;
  type: string;
  notnull: number;
  pk: number;
};

type SchemaSignature = {
  tables: Record<string, ColumnSignature[]>;
  indexes: string[];
  triggers: string[];
};

const expectedSchemaCache = new Map<number, SchemaSignature>();

function quoteIdentifier(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

function readSchemaSignature(db: Database.Database): SchemaSignature {
  const tableNames = db.prepare(`
    SELECT name FROM sqlite_master
    WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
    ORDER BY name
  `).pluck().all() as string[];
  const tables: Record<string, ColumnSignature[]> = {};
  for (const tableName of tableNames) {
    tables[tableName] = (db.pragma(`table_info(${quoteIdentifier(tableName)})`) as Array<{
      name: string;
      type: string;
      notnull: number;
      pk: number;
    }>).map((column) => ({
      name: column.name,
      type: column.type.toUpperCase(),
      notnull: column.notnull,
      pk: column.pk,
    }));
  }
  const namedObjects = (type: 'index' | 'trigger') => db.prepare(`
    SELECT name FROM sqlite_master
    WHERE type = ? AND name NOT LIKE 'sqlite_%'
    ORDER BY name
  `).pluck().all(type) as string[];
  return { tables, indexes: namedObjects('index'), triggers: namedObjects('trigger') };
}

function expectedSchema(version: number): SchemaSignature {
  const cached = expectedSchemaCache.get(version);
  if (cached) return cached;
  const expected = new Database(':memory:');
  try {
    expected.pragma('foreign_keys = ON');
    expected.exec(`
      CREATE TABLE schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        applied_at_utc TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );
    `);
    for (const migration of migrations.filter((candidate) => candidate.version <= version)) {
      expected.transaction(() => {
        expected.exec(migration.sql);
        migration.run?.(expected);
        expected.prepare('INSERT INTO schema_migrations(version, name) VALUES (?, ?)')
          .run(migration.version, migration.name);
      })();
    }
    const signature = readSchemaSignature(expected);
    expectedSchemaCache.set(version, signature);
    return signature;
  } finally {
    expected.close();
  }
}

function assertMigrationLedger(db: Database.Database): number {
  const hasLedger = db.prepare(`
    SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'
  `).pluck().get() as number;
  if (hasLedger !== 1) throw new Error('The database has no Madina Medical migration ledger.');
  const applied = db.prepare('SELECT version, name FROM schema_migrations ORDER BY version')
    .all() as Array<{ version: number; name: string }>;
  if (applied.length === 0) throw new Error('The database has no applied Madina Medical schema version.');
  const latestVersion = migrations.at(-1)?.version ?? 0;
  const schemaVersion = applied.at(-1)?.version ?? 0;
  if (!Number.isInteger(schemaVersion) || schemaVersion < 1) {
    throw new Error('The database has no valid schema version.');
  }
  if (schemaVersion > latestVersion) {
    throw new Error('This database was created by a newer version of Madina Medical. Update the app before opening it.');
  }
  const expected = migrations.filter((migration) => migration.version <= schemaVersion);
  if (applied.length !== expected.length
    || applied.some((migration, index) => migration.version !== expected[index]?.version
      || migration.name !== expected[index]?.name)) {
    throw new Error('The database migration history is incomplete or unrecognized.');
  }
  return schemaVersion;
}

function assertSchemaIdentity(db: Database.Database, schemaVersion: number): void {
  const expected = expectedSchema(schemaVersion);
  const actual = readSchemaSignature(db);
  for (const [tableName, expectedColumns] of Object.entries(expected.tables)) {
    const actualColumns = actual.tables[tableName];
    if (!actualColumns || JSON.stringify(actualColumns) !== JSON.stringify(expectedColumns)) {
      throw new Error(`The database schema is missing or has an invalid ${tableName} table.`);
    }
  }
  for (const indexName of expected.indexes) {
    if (!actual.indexes.includes(indexName)) {
      throw new Error(`The database schema is missing the ${indexName} index.`);
    }
  }
  for (const triggerName of expected.triggers) {
    if (!actual.triggers.includes(triggerName)) {
      throw new Error(`The database schema is missing the ${triggerName} trigger.`);
    }
  }
}

export function assertDatabaseState(db: Database.Database): { schemaVersion: number } {
  const integrity = db.pragma('quick_check', { simple: true });
  if (integrity !== 'ok') throw new Error(`SQLite quick_check returned ${String(integrity)}`);
  const foreignKeyViolations = db.pragma('foreign_key_check') as unknown[];
  if (foreignKeyViolations.length > 0) {
    throw new Error(`The database contains ${foreignKeyViolations.length} foreign-key violation(s).`);
  }
  const schemaVersion = assertMigrationLedger(db);
  assertSchemaIdentity(db, schemaVersion);
  return { schemaVersion };
}
