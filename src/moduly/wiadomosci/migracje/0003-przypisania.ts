import type { Migracja } from '../../../core/kontrakty.ts';

export const migracjaPrzypisan: Migracja = {
  numer: 3,
  nazwa: 'przypisania rozmów do kont',
  wykonaj(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS rozmowy_przypisania (
        kanal TEXT NOT NULL,
        rozmowa_id TEXT NOT NULL,
        konto_id INTEGER,
        przypisal_konto_id INTEGER NOT NULL,
        przypisane_at TEXT NOT NULL,
        PRIMARY KEY (kanal, rozmowa_id)
      );
      CREATE INDEX IF NOT EXISTS rozmowy_przypisania_konto ON rozmowy_przypisania (konto_id);
    `);
  },
};
