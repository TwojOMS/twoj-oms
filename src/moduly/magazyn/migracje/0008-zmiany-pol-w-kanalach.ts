import type { DatabaseSync } from 'node:sqlite';
import type { Migracja } from '../../../core/kontrakty.ts';

// Wpis dziennika ma przeżyć usunięcie karty.
const TABELA = `CREATE TABLE IF NOT EXISTS zmiany_pol_w_kanalach (
  id INTEGER PRIMARY KEY,
  karta_id INTEGER NOT NULL,
  kanal TEXT NOT NULL,
  cel TEXT NOT NULL,
  pole TEXT NOT NULL CHECK (pole IN ('sku', 'marka', 'producent', 'wymiary', 'waga')),
  stara TEXT,
  nowa TEXT,
  kto TEXT NOT NULL,
  at TEXT NOT NULL,
  wynik TEXT NOT NULL CHECK (wynik IN ('ok', 'blad')),
  blad TEXT
)`;

const INDEKS =
  'CREATE INDEX IF NOT EXISTS zmiany_pol_w_kanalach_karta ON zmiany_pol_w_kanalach (karta_id, at)';

export const migracjaZmianPolWKanalach: Migracja = {
  numer: 8,
  nazwa: 'dziennik zmian pól w kanałach',
  wykonaj: (db: DatabaseSync) => {
    db.exec(TABELA);
    db.exec(INDEKS);
  },
};
