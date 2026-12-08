import type { DatabaseSync } from 'node:sqlite';
import type { Migracja } from '../../../core/kontrakty.ts';

// Szablony opisów Allegro. `sekcje_json` ma format opisu karty (`{"sekcje":[…]}`), a zdjęcia w nim to
// wyłącznie sloty `karta:N` albo pusty slot — walidacja w services/szablony-opisow.js.
const TABELA = `CREATE TABLE IF NOT EXISTS szablony_opisow (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nazwa TEXT NOT NULL,
  opis_krotki TEXT NOT NULL DEFAULT '',
  sekcje_json TEXT NOT NULL,
  utworzyl TEXT,
  utworzono_at TEXT NOT NULL,
  zmienil TEXT,
  zmieniono_at TEXT NOT NULL
)`;

export const migracjaSzablonowOpisow: Migracja = {
  numer: 9,
  nazwa: 'szablony opisów Allegro',
  wykonaj: (db: DatabaseSync) => {
    db.exec(TABELA);
  },
};
