import type { Migracja } from '../../../core/kontrakty.ts';

// Kolejka odesłań statusu do kanałów sprzedaży (zapis w tle, odczyt: oms/db/odeslania-statusow.js).
// W bazie, nie w pamięci — zlecenie przeżywa restart aplikacji.
//
// Jeden wiersz „czeka” na zamówienie (indeks częściowy UNIQUE): ponowne zlecenie aktualizuje ten wiersz
// i podbija `zlecen`. Zakończonych (`wyslane`, `pominiete`, `blad`) może być wiele — sprząta je zegar.
// `zlecen` rozstrzyga wyścig: wysyłka kończy wiersz tylko wtedy, gdy w międzyczasie nikt go nie zlecił ponownie.
export const migracjaOdeslanStatusow: Migracja = {
  numer: 6,
  nazwa: 'kolejka odesłań statusu do kanałów',
  wykonaj(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS odeslania_statusow (
        id INTEGER PRIMARY KEY,
        zamowienie_id INTEGER NOT NULL REFERENCES zamowienia(id) ON DELETE CASCADE,
        partia TEXT NULL,
        kto TEXT NULL,
        zlecone_at TEXT NOT NULL,
        nastepna_proba_at TEXT NOT NULL,
        proby INTEGER NOT NULL DEFAULT 0,
        zlecen INTEGER NOT NULL DEFAULT 1,
        stan TEXT NOT NULL DEFAULT 'czeka' CHECK (stan IN ('czeka', 'wyslane', 'pominiete', 'blad')),
        wynik TEXT NULL,
        zakonczone_at TEXT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS odeslania_statusow_czeka ON odeslania_statusow (zamowienie_id) WHERE stan = 'czeka';
      CREATE INDEX IF NOT EXISTS odeslania_statusow_kolejka ON odeslania_statusow (stan, nastepna_proba_at);
      CREATE INDEX IF NOT EXISTS odeslania_statusow_partia ON odeslania_statusow (partia);
    `);
  },
};
