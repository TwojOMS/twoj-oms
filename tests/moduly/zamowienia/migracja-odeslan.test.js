import { afterEach, beforeEach, expect, it } from 'vitest';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { modulRdzen } from '../../../src/moduly/rdzen/modul.ts';
import { createModulZamowienia } from '../../../src/moduly/zamowienia/modul.ts';
import { migracjaOdeslanStatusow } from '../../../src/moduly/zamowienia/migracje/0006-odeslania-statusow.ts';

// Kolejka odesłań statusu: jeden wiersz „czeka” na zamówienie, zakończonych może być dowolnie wiele.

let db;
let zamowienieId;

beforeEach(() => {
  db = openOmsDb(':memory:', {
    moduly: [modulRdzen, { nazwa: 'zamowienia', migracje: createModulZamowienia().migracje }],
  });
  zamowienieId = Number(
    db
      .prepare(
        "INSERT INTO zamowienia (sklep, zrodlo_id, numer, kwota_brutto, utworzone_at) VALUES ('woo_polcien', 501, 'PC-501', '10.00', '2026-12-01T10:00:00Z')",
      )
      .run().lastInsertRowid,
  );
});

afterEach(() => db.close());

const wstaw = (stan, zakonczone = null) =>
  db
    .prepare(
      `INSERT INTO odeslania_statusow (zamowienie_id, zlecone_at, nastepna_proba_at, stan, zakonczone_at)
       VALUES (?, '2026-12-01T10:00:00.000Z', '2026-12-01T10:00:00.000Z', ?, ?)`,
    )
    .run(zamowienieId, stan, zakonczone);

it('migracja ma numer 6 w module zamówień i jest zapisana jako zastosowana', () => {
  expect(migracjaOdeslanStatusow.numer).toBe(6);
  expect(migracjaOdeslanStatusow.nazwa).toBe('kolejka odesłań statusu do kanałów');
  expect(createModulZamowienia().migracje.map((m) => m.numer)).toEqual([1, 2, 3, 4, 5, 6]);
  expect(db.prepare("SELECT 1 FROM migracje WHERE modul = 'zamowienia' AND numer = 6").get()).toBeTruthy();
});

it('tabela i trzy indeksy są', () => {
  expect(
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'odeslania_statusow'").get(),
  ).toBeTruthy();
  const indeksy = db
    .prepare(
      "SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'odeslania_statusow' AND sql IS NOT NULL ORDER BY name",
    )
    .all();
  expect(indeksy.map((i) => i.name)).toEqual([
    'odeslania_statusow_czeka',
    'odeslania_statusow_kolejka',
    'odeslania_statusow_partia',
  ]);
  const czeka = indeksy.find((i) => i.name === 'odeslania_statusow_czeka').sql;
  expect(czeka).toMatch(/^CREATE UNIQUE INDEX/);
  expect(czeka).toMatch(/WHERE stan = 'czeka'/);
});

it('drugi wiersz „czeka” dla tego samego zamówienia → błąd UNIQUE', () => {
  wstaw('czeka');
  expect(() => wstaw('czeka')).toThrow(/UNIQUE/);
});

it('dwa wiersze zakończone dla tego samego zamówienia są dozwolone (obok jednego „czeka”)', () => {
  wstaw('wyslane', '2026-12-01T10:00:01.000Z');
  wstaw('blad', '2026-12-01T10:00:02.000Z');
  wstaw('czeka');
  expect(db.prepare('SELECT COUNT(*) AS n FROM odeslania_statusow WHERE zamowienie_id = ?').get(zamowienieId).n).toBe(
    3,
  );
});

it('ponowne `wykonaj` przechodzi bez błędu i nie rusza wierszy', () => {
  wstaw('czeka');
  expect(() => migracjaOdeslanStatusow.wykonaj(db)).not.toThrow();
  expect(db.prepare('SELECT COUNT(*) AS n FROM odeslania_statusow').get().n).toBe(1);
});

it('CHECK odrzuca nieznany stan', () => {
  expect(() => wstaw('inny')).toThrow(/CHECK/);
});

it('domyślnie: stan „czeka”, proby 0, zlecen 1', () => {
  db.prepare(
    "INSERT INTO odeslania_statusow (zamowienie_id, zlecone_at, nastepna_proba_at) VALUES (?, '2026-12-01T10:00:00.000Z', '2026-12-01T10:00:00.000Z')",
  ).run(zamowienieId);
  expect(db.prepare('SELECT stan, proby, zlecen FROM odeslania_statusow').get()).toEqual({
    stan: 'czeka',
    proby: 0,
    zlecen: 1,
  });
});
