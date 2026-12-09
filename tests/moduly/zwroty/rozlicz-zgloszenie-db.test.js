import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { modulyDla } from '../../../src/moduly/lista.ts';
import { ENV_DEMO } from '../../../scripts/demo-dane.mjs';
import { zapiszZamowienie } from '../../../src/oms/db/zamowienia.js';
import {
  dodajZwrot,
  dodajZwrotBezTransakcji,
  dodajZwrotZeZgloszenia,
  zgloszenieZwrotu,
  zwrotyZamowienia,
} from '../../../src/oms/db/zwroty.js';

// Rozliczenie zgłoszenia zwrotu z kanału: zwrot i powiązanie zgłoszenia z nim powstają w jednej transakcji,
// a jedno zgłoszenie rozlicza najwyżej jeden zwrot.

const zamowienie = (zrodloId) => ({
  zrodlo_id: zrodloId,
  numer: String(zrodloId),
  klient: { email: 'kupujacy@example.test' },
  dostawa: { city: 'Lublin' },
  metoda_wysylki: 'dpd',
  kwota_pobrania: null,
  chce_fakture: 0,
  nip: null,
  kwota_brutto: '320.00',
  koszt_dostawy_brutto: '20.00',
  status_woo: 'processing',
  oplacone_at: null,
  anulowane: 0,
  utworzone_at: '2026-11-20T10:00:00',
  pozycje: [],
});

const POZYCJA = { klucz_pozycji: 'lampa-bursztyn', nazwa: 'Lampa Bursztyn', ilosc: 1, kwota: '150.00' };
const ZWROT = { data: '2026-12-01', kwota: '150.00', kwotaDostawy: null, powod: 'Nie podoba się', pozycje: [POZYCJA] };

let db;
let id;
let obce;
beforeEach(() => {
  db = openOmsDb(':memory:', { moduly: modulyDla(ENV_DEMO) });
  // Kilka zamówień przed właściwym, żeby identyfikatory zamówień, zwrotów i zgłoszeń się nie pokrywały.
  for (let i = 0; i < 3; i += 1) zapiszZamowienie(db, 'pro', zamowienie(7100 + i), {});
  obce = zapiszZamowienie(db, 'pro', zamowienie(7200), {});
  id = zapiszZamowienie(db, 'pro', zamowienie(7300), {});
});
afterEach(() => {
  if (db.isOpen) db.close();
});

function dodajZgloszenie(zamowienieId, { status = 'doreczony', zewnetrzneId = 'zw-1' } = {}) {
  return Number(
    db
      .prepare(
        `INSERT INTO zwroty_kanalu (kanal, zewnetrzne_id, zamowienie_id, zewnetrzne_zamowienie_id, numer_referencyjny,
           status_kanalu, status, utworzono_w_kanale_at, powod, pozycje_json, pobrano_at, aktualizacja_at)
         VALUES ('allegro', ?, ?, 'zam-kanal-1', 'REF-1', 'DELIVERED', ?, '2026-11-28T09:00:00Z', 'Nie podoba się',
           ?, '2026-11-28T09:15:00Z', '2026-11-28T09:15:00Z')`,
      )
      .run(
        zewnetrzneId,
        zamowienieId,
        status,
        JSON.stringify([
          { offerId: '9001', nazwa: 'Lampa Bursztyn', ilosc: 1, cenaGr: 15000, klucz: 'lampa-bursztyn' },
        ]),
      ).lastInsertRowid,
  );
}
const powiazanie = (zgloszenieId) => db.prepare('SELECT zwrot_id FROM zwroty_kanalu WHERE id = ?').get(zgloszenieId);
const liczbaZwrotow = () => db.prepare('SELECT COUNT(*) AS n FROM zwroty').get().n;

describe('zapis zwrotu bez własnej transakcji', () => {
  it('działa wewnątrz transakcji wołającego i cofa się razem z nią', () => {
    db.exec('BEGIN IMMEDIATE');
    const w = dodajZwrotBezTransakcji(db, id, ZWROT);
    expect(w).toMatchObject({ zamowienie_id: id, kwota: '150.00', pozycje: [POZYCJA] });
    db.exec('ROLLBACK');
    expect(liczbaZwrotow()).toBe(0);
  });

  it('ma barierę bliźniaka', () => {
    dodajZwrot(db, id, ZWROT);
    db.exec('BEGIN IMMEDIATE');
    expect(() => dodajZwrotBezTransakcji(db, id, ZWROT)).toThrow('Taki sam zwrot jest już zapisany');
    db.exec('ROLLBACK');
    expect(liczbaZwrotow()).toBe(1);
  });
});

describe('zwrot ze zgłoszenia kanału', () => {
  it('odczytuje zgłoszenie tylko przy jego zamówieniu, z pozycjami', () => {
    const zg = dodajZgloszenie(id);
    expect(zgloszenieZwrotu(db, id, zg)).toMatchObject({
      id: zg,
      zamowienie_id: id,
      powod: 'Nie podoba się',
      zwrot_id: null,
      pozycje: [{ offerId: '9001', nazwa: 'Lampa Bursztyn', ilosc: 1, cenaGr: 15000, klucz: 'lampa-bursztyn' }],
    });
    expect(zgloszenieZwrotu(db, obce, zg)).toBeNull();
    expect(zgloszenieZwrotu(db, id, zg + 100)).toBeNull();
  });

  it('zapisuje zwrot i wiąże z nim zgłoszenie', () => {
    const zg = dodajZgloszenie(id);
    const w = dodajZwrotZeZgloszenia(db, id, zg, ZWROT);
    expect(w).toMatchObject({ zamowienie_id: id, data: '2026-12-01', kwota: '150.00', pieniadze_oddane_at: null });
    expect(powiazanie(zg)).toEqual({ zwrot_id: w.id });
    expect(db.isTransaction).toBe(false);
  });

  it('drugie rozliczenie tego samego zgłoszenia nie tworzy drugiego zwrotu', () => {
    const zg = dodajZgloszenie(id);
    const pierwszy = dodajZwrotZeZgloszenia(db, id, zg, ZWROT);
    const inny = { ...ZWROT, data: '2026-12-02' };
    expect(() => dodajZwrotZeZgloszenia(db, id, zg, inny)).toThrow('Zgłoszenie jest już rozliczone');
    expect(() => dodajZwrotZeZgloszenia(db, id, zg, ZWROT)).toThrow('Zgłoszenie jest już rozliczone');
    expect(zwrotyZamowienia(db, id).map((w) => w.id)).toEqual([pierwszy.id]);
    expect(powiazanie(zg)).toEqual({ zwrot_id: pierwszy.id });
    expect(db.isTransaction).toBe(false);
  });

  it('zgłoszenie innego zamówienia nie zapisuje niczego', () => {
    const zg = dodajZgloszenie(obce);
    expect(() => dodajZwrotZeZgloszenia(db, id, zg, ZWROT)).toThrow('Nie ma takiego zgłoszenia zwrotu');
    expect(liczbaZwrotow()).toBe(0);
    expect(powiazanie(zg)).toEqual({ zwrot_id: null });
  });

  it('odmowa zapisu zwrotu zostawia zgłoszenie nierozliczone', () => {
    dodajZwrot(db, id, ZWROT);
    const zg = dodajZgloszenie(id);
    expect(() => dodajZwrotZeZgloszenia(db, id, zg, ZWROT)).toThrow('Taki sam zwrot jest już zapisany');
    expect(liczbaZwrotow()).toBe(1);
    expect(powiazanie(zg)).toEqual({ zwrot_id: null });
    expect(db.isTransaction).toBe(false);
  });

  it('błąd przy wiązaniu cofa zapisany zwrot', () => {
    const zg = dodajZgloszenie(id);
    db.exec(
      "CREATE TRIGGER odmowa_test BEFORE UPDATE OF zwrot_id ON zwroty_kanalu BEGIN SELECT RAISE(ABORT, 'testowy-blad'); END",
    );
    expect(() => dodajZwrotZeZgloszenia(db, id, zg, ZWROT)).toThrow('testowy-blad');
    expect(liczbaZwrotow()).toBe(0);
    expect(db.isTransaction).toBe(false);
  });

  it('zgłoszenie z pieniędzmi oddanymi w kanale nie oznacza pieniędzy oddanych w zwrocie', () => {
    const zg = dodajZgloszenie(id, { status: 'pieniadze_oddane' });
    const w = dodajZwrotZeZgloszenia(db, id, zg, ZWROT);
    expect(w.pieniadze_oddane_at).toBeNull();
  });
});
