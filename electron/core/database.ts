import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { assertDatabaseState } from './database-validation';
import { restrictDirectoryPermissions, restrictFilePermissions } from './file-security';
import { runMigrations } from './migrations';

export type AppDatabase = Database.Database;

export function openDatabase(databasePath: string): AppDatabase {
  restrictDirectoryPermissions(path.dirname(databasePath));

  const db = new Database(databasePath);
  try {
    db.pragma('foreign_keys = ON');
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = FULL');
    db.pragma('busy_timeout = 5000');
    db.pragma('temp_store = MEMORY');

    runMigrations(db);

    assertDatabaseState(db);
    restrictFilePermissions(databasePath);
    for (const suffix of ['-wal', '-shm']) {
      if (fs.existsSync(`${databasePath}${suffix}`)) {
        restrictFilePermissions(`${databasePath}${suffix}`);
      }
    }
    return db;
  } catch (error) {
    if (db.open) db.close();
    throw error;
  }
}
