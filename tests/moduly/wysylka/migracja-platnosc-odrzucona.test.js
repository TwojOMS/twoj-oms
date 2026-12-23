import { describe, it, expect, afterEach } from 'vitest';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { MODULY } from '../../../src/moduly/lista.ts';
import { kolejnoscBudowy } from '../../../src/core/sprawdz-moduly.ts';
import { migracjaPlatnosciOdrzuconej } from '../../../src/moduly/wysylka/migracje/0001-platnosc-odrzucona.ts';
import { zapiszZamowienie } from '../../../src/oms/db/zamowienia.js';
import { rozpocznijPrzesylke, oznaczTworzonaUKuriera } from '../../../src/moduly/wysylka/db/przesylki.js';

const bazy = [];
afterEach(() => {
  while (bazy.length) bazy.pop().close();
});
const otworz = (opcje) => {
  const db = openOmsDb(':memory:', opcje);
  bazy.push(db);
  return db;
};
const kolumny = (db) =>
  db
    .prepare('PRAGMA table_info(przesylki)')
    .all()
    .map((k) => k.name);

const zamowienie = (db) =>
  zapiszZamowienie(db, 'sklep', {
    zrodlo_id: 1,
    numer: '1',
    klient: { email: 'k@example.invalid' },
    dostawa: {},
    metoda_wysylki: 'inpost',
    kwota_pobrania: null,
    chce_fakture: 0,
    nip: null,
    kwota_brutto: '50.00',
    status_woo: 'processing',
    oplacone_at: null,
    anulowane: 0,
    utworzone_at: '2026-12-10T10:00:00Z',
    pozycje: [],
  });

describe('migracja wysylka/0001 — odrzucona płatność przesyłki', () => {
  it('dokłada dwie kolumny TEXT NULL i zapisuje numer migracji', () => {
    const db = otworz({ moduly: kolejnoscBudowy(MODULY) });
    const info = db.prepare('PRAGMA table_info(przesylki)').all();
    for (const nazwa of ['platnosc_odrzucona', 'platnosc_odrzucona_at']) {
      const k = info.find((x) => x.name === nazwa);
      expect(k, nazwa).toMatchObject({ type: 'TEXT', notnull: 0, dflt_value: null });
    }
    expect(db.prepare("SELECT nazwa FROM migracje WHERE modul = 'wysylka' AND numer = 1").get()?.nazwa).toMatch(
      /płatno/u,
    );
  });

  it('wykonana drugi raz nie rzuca i niczego nie dubluje', () => {
    const db = otworz({ moduly: kolejnoscBudowy(MODULY) });
    const przed = kolumny(db);
    expect(() => migracjaPlatnosciOdrzuconej.wykonaj(db)).not.toThrow();
    expect(kolumny(db)).toEqual(przed);
  });

  it('oznaczTworzonaUKuriera zeruje kolumny odrzuconej płatności i nie rusza reszty zapisu', () => {
    const db = otworz({ moduly: kolejnoscBudowy(MODULY) });
    const p = rozpocznijPrzesylke(db, zamowienie(db), 'inpost', 1);
    db.prepare(
      "UPDATE przesylki SET platnosc_odrzucona = 'debt_collection', platnosc_odrzucona_at = '2026-12-17T12:06:34.419+01:00' WHERE id = ?",
    ).run(p.id);
    oznaczTworzonaUKuriera(db, p.id, { idPrzesylkiKuriera: 3100000001, opis: 'czeka' });
    const w = db.prepare('SELECT * FROM przesylki WHERE id = ?').get(p.id);
    expect(w).toMatchObject({
      status: 'w_trakcie',
      id_przesylki_kuriera: '3100000001',
      blad_opis: 'czeka',
      platnosc_odrzucona: null,
      platnosc_odrzucona_at: null,
    });
  });

  it('baza samym rdzeniem (bez kolumn): oznaczTworzonaUKuriera działa jak dotąd', () => {
    const rdzen = otworz();
    expect(kolumny(rdzen)).not.toContain('platnosc_odrzucona');
    const p = rozpocznijPrzesylke(rdzen, zamowienie(rdzen), 'inpost', 1);
    expect(() => oznaczTworzonaUKuriera(rdzen, p.id, { idPrzesylkiKuriera: 3100000002, opis: null })).not.toThrow();
    expect(rdzen.prepare('SELECT status, id_przesylki_kuriera FROM przesylki WHERE id = ?').get(p.id)).toMatchObject({
      status: 'w_trakcie',
      id_przesylki_kuriera: '3100000002',
    });
  });
});
