import type { DatabaseSync } from 'node:sqlite';
import type { Migracja } from '../../../core/kontrakty.ts';

// Zwroty z kanałów sprzedaży. Wyłącznie nowe tabele — tabela `zwroty` zostaje bez zmian; zgłoszenie z kanału
// łączy się ze zwrotem przez `zwroty_kanalu.zwrot_id`. Kwoty w groszach. Danych osobowych kupującego
// (adres e-mail, rachunek do zwrotu, nadawca paczki) te tabele nie przechowują.
const TABELE = [
  // Zgłoszenie zwrotu w kanale; jedno na (kanał, identyfikator w kanale), kolejne odczyty je aktualizują.
  `CREATE TABLE IF NOT EXISTS zwroty_kanalu (
    id INTEGER PRIMARY KEY,
    kanal TEXT NOT NULL,
    zewnetrzne_id TEXT NOT NULL,
    zamowienie_id INTEGER NULL REFERENCES zamowienia(id) ON DELETE SET NULL,
    zewnetrzne_zamowienie_id TEXT NOT NULL,
    numer_referencyjny TEXT NULL,
    status_kanalu TEXT NOT NULL,
    status TEXT NOT NULL,
    utworzono_w_kanale_at TEXT NOT NULL,
    zmieniono_w_kanale_at TEXT NULL,
    doreczono_at TEXT NULL,
    przewoznik TEXT NULL,
    numer_nadania TEXT NULL,
    powod TEXT NULL,
    komentarz_kupujacego TEXT NULL,
    pozycje_json TEXT NOT NULL,
    zwrot_id INTEGER NULL REFERENCES zwroty(id) ON DELETE SET NULL,
    pobrano_at TEXT NOT NULL,
    aktualizacja_at TEXT NOT NULL,
    UNIQUE (kanal, zewnetrzne_id)
  )`,
  // Kanał oddaje tylko bieżący status, więc historię zmian zbiera OMS.
  `CREATE TABLE IF NOT EXISTS zwroty_kanalu_zdarzenia (
    id INTEGER PRIMARY KEY,
    zwrot_kanalu_id INTEGER NOT NULL REFERENCES zwroty_kanalu(id) ON DELETE CASCADE,
    status_kanalu TEXT NOT NULL,
    zaobserwowano_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS zwroty_kursory (
    kanal TEXT PRIMARY KEY,
    zmienione_od TEXT NULL,
    ostatni_przebieg_at TEXT NULL,
    ostatni_blad TEXT NULL
  )`,
  // Zlecenie zwrotu pieniędzy w kanale. `command_id` = klucz idempotencji kanału, zapisany przed wysłaniem.
  // Klucz do `zwroty` celowo bez ON DELETE: zwrot ze zleceniem pieniędzy nie może zniknąć razem z nim.
  `CREATE TABLE IF NOT EXISTS zwroty_pieniedzy (
    id INTEGER PRIMARY KEY,
    zwrot_id INTEGER NOT NULL REFERENCES zwroty(id),
    kanal TEXT NOT NULL,
    payment_id TEXT NOT NULL,
    order_id TEXT NOT NULL,
    command_id TEXT NOT NULL UNIQUE,
    ladunek_json TEXT NOT NULL,
    kwota_gr INTEGER NOT NULL,
    powod TEXT NOT NULL,
    status TEXT NOT NULL,
    allegro_id TEXT NULL,
    komunikat TEXT NULL,
    zlecono_at TEXT NOT NULL,
    wyslano_at TEXT NULL,
    zakonczono_at TEXT NULL,
    kto TEXT NOT NULL
  )`,
  // Zwrócona prowizja (rabat transakcyjny) odczytana z kanału.
  `CREATE TABLE IF NOT EXISTS zwroty_rabaty (
    id INTEGER PRIMARY KEY,
    kanal TEXT NOT NULL,
    zewnetrzne_id TEXT NOT NULL,
    zamowienie_id INTEGER NULL,
    line_item_id TEXT NOT NULL,
    offer_id TEXT NULL,
    ilosc INTEGER NOT NULL,
    kwota_gr INTEGER NOT NULL,
    status TEXT NOT NULL,
    typ TEXT NOT NULL,
    utworzono_w_kanale_at TEXT NOT NULL,
    UNIQUE (kanal, zewnetrzne_id)
  )`,
  // Przyjęcie zwróconego towaru; `zdarzenie` chroni przed podwójnym przyjęciem tego samego kliknięcia.
  `CREATE TABLE IF NOT EXISTS zwroty_przyjecia (
    id INTEGER PRIMARY KEY,
    zwrot_id INTEGER NOT NULL REFERENCES zwroty(id),
    klucz_pozycji TEXT NOT NULL,
    ilosc INTEGER NOT NULL,
    ocena TEXT NOT NULL,
    ruch_id INTEGER NULL,
    zdarzenie TEXT NOT NULL UNIQUE,
    kto TEXT NOT NULL,
    at TEXT NOT NULL
  )`,
];

const INDEKSY = [
  'CREATE INDEX IF NOT EXISTS zwroty_kanalu_status ON zwroty_kanalu (status)',
  'CREATE INDEX IF NOT EXISTS zwroty_kanalu_zamowienie ON zwroty_kanalu (zamowienie_id)',
  'CREATE INDEX IF NOT EXISTS zwroty_kanalu_zwrot ON zwroty_kanalu (zwrot_id)',
  'CREATE INDEX IF NOT EXISTS zwroty_pieniedzy_zwrot ON zwroty_pieniedzy (zwrot_id)',
  'CREATE INDEX IF NOT EXISTS zwroty_pieniedzy_platnosc ON zwroty_pieniedzy (payment_id, status)',
  'CREATE INDEX IF NOT EXISTS zwroty_rabaty_linia ON zwroty_rabaty (line_item_id)',
];

export const migracjaZwrotowKanalow: Migracja = {
  numer: 1,
  nazwa: 'zwroty z kanałów',
  wykonaj: (db: DatabaseSync) => {
    for (const sql of [...TABELE, ...INDEKSY]) db.exec(sql);
  },
};
