// Uzupełnienie przy starcie: zamówienie Allegro zapisane jako opłacone, choć płatność zakończyła się
// bez wpłaty (`payment.finishedAt` jest, `payment.paidAmount` = null). Poller pobiera tylko zamówienia
// zmienione w Allegro, więc taki wiersz sam się nie poprawi — zdejmuje go uzupełnienie: `oplacone_at`
// na NULL, usunięta WYŁĄCZNIE wpłata źródła `sklep`, wpis w logu zamówienia.
// Dane zmyślone („Pracownia Półcień”, example.test).
import { describe, it, expect, beforeEach } from 'vitest';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { zapiszZamowienie } from '../../../src/oms/db/zamowienia.js';
import { dodajWplateReczna } from '../../../src/oms/db/platnosci.js';
import { zdejmijOplaconeAllegroBezWplaty, uzupelnijDaneZamowien } from '../../../src/oms/db/uzupelnienia-zamowien.js';
import { MODULY } from '../../../src/moduly/lista.ts';
import { kolejnoscBudowy } from '../../../src/core/sprawdz-moduly.ts';

const AKCJA = 'uzupelnienie.allegro-bez-wplaty';
const KONIEC = '2026-11-20T10:05:00.000Z';

const surowe = (id, payment) => ({ id, status: 'FILLED_IN', payment });
const BEZ_WPLATY = { type: 'ONLINE', provider: 'AF', finishedAt: KONIEC, paidAmount: null, features: [] };
const Z_WPLATA = { type: 'ONLINE', finishedAt: KONIEC, paidAmount: { amount: '74.90', currency: 'PLN' } };

// Wiersz tak, jak zapisało go mapowanie sprzed reguły „opłacone tylko przy wpłacie”: `oplacone_at`
// z samego `finishedAt`, więc zapis dołożył wpłatę `sklep` na całą kwotę.
const zapiszStare = (db, sklep, id, payment, nad = {}) =>
  zapiszZamowienie(
    db,
    sklep,
    {
      zrodlo_id: id,
      numer: id,
      klient: { email: 'pracownia@example.test', company: 'Pracownia Półcień' },
      dostawa: null,
      metoda_wysylki: 'allegro_dpd',
      pobranie: 0,
      kwota_pobrania: null,
      chce_fakture: 0,
      nip: null,
      kwota_brutto: '74.90',
      status_woo: 'FILLED_IN',
      metoda_platnosci: 'Allegro (płatność online)',
      oplacone_at: KONIEC,
      anulowane: 0,
      utworzone_at: '2026-11-20T10:00:00Z',
      pozycje: [],
      ...nad,
    },
    surowe(id, payment),
  );

const stan = (db, id) => ({
  oplacone_at: db.prepare('SELECT oplacone_at FROM zamowienia WHERE id = ?').get(id).oplacone_at,
  wplaty: db
    .prepare('SELECT zrodlo, kwota FROM platnosci WHERE zamowienie_id = ? ORDER BY zrodlo')
    .all(id)
    .map((w) => `${w.zrodlo}:${w.kwota}`),
});
const wpisy = (db, id) =>
  db.prepare('SELECT akcja, wynik, kto FROM log WHERE zamowienie_id = ? AND akcja = ?').all(id, AKCJA);

let db;
beforeEach(() => {
  db = openOmsDb(':memory:');
});

describe('uzupełnienie: Allegro „opłacone” bez wpłaty', () => {
  it('wiersz z finishedAt bez paidAmount → oplacone_at NULL, wpłata `sklep` usunięta, wpis w logu', () => {
    const id = zapiszStare(db, 'allegro_polcien', 'a-bez-wplaty', BEZ_WPLATY);
    expect(stan(db, id)).toEqual({ oplacone_at: KONIEC, wplaty: ['sklep:74.90'] });

    expect(zdejmijOplaconeAllegroBezWplaty(db)).toBe(1);

    expect(stan(db, id)).toEqual({ oplacone_at: null, wplaty: [] });
    const log = wpisy(db, id);
    expect(log).toHaveLength(1);
    expect(log[0].kto).toBe('automat');
    expect(log[0].wynik).toContain(KONIEC);
  });

  it('wiersz z paidAmount → bez zmian', () => {
    const id = zapiszStare(db, 'allegro_polcien', 'a-z-wplata', Z_WPLATA);
    expect(zdejmijOplaconeAllegroBezWplaty(db)).toBe(0);
    expect(stan(db, id)).toEqual({ oplacone_at: KONIEC, wplaty: ['sklep:74.90'] });
    expect(wpisy(db, id)).toEqual([]);
  });

  it('wpłata ręczna zostaje, znika tylko wpłata `sklep`', () => {
    const id = zapiszStare(db, 'allegro_polcien', 'a-reczna', BEZ_WPLATY);
    dodajWplateReczna(db, id, { kwota: '20.00', data: '2026-11-21T09:00:00Z', metoda: 'Przelew' });
    zdejmijOplaconeAllegroBezWplaty(db);
    expect(stan(db, id)).toEqual({ oplacone_at: null, wplaty: ['reczna:20.00'] });
  });

  it('drugie uruchomienie niczego nie zmienia i nie dopisuje logu', () => {
    const id = zapiszStare(db, 'allegro_polcien', 'a-dwa-razy', BEZ_WPLATY);
    dodajWplateReczna(db, id, { kwota: '20.00', data: '2026-11-21T09:00:00Z', metoda: 'Przelew' });
    expect(zdejmijOplaconeAllegroBezWplaty(db)).toBe(1);
    const po = stan(db, id);
    expect(zdejmijOplaconeAllegroBezWplaty(db)).toBe(0);
    expect(stan(db, id)).toEqual(po);
    expect(wpisy(db, id)).toHaveLength(1);
  });

  it('nie dotyka pobrania ani kanałów spoza Allegro', () => {
    const pobranie = zapiszStare(
      db,
      'allegro_polcien',
      'a-pobranie',
      { ...BEZ_WPLATY, type: 'CASH_ON_DELIVERY' },
      {
        pobranie: 1,
        kwota_pobrania: '74.90',
      },
    );
    const sklep = zapiszStare(db, 'sklep_polcien', 'w-501', BEZ_WPLATY);
    // Klucz podobny do prefiksu, ale bez podkreślnika — to nie jest kanał Allegro.
    const podobny = zapiszStare(db, 'allegrowy', 'p-1', BEZ_WPLATY);
    expect(zdejmijOplaconeAllegroBezWplaty(db)).toBe(0);
    for (const id of [pobranie, sklep, podobny]) expect(stan(db, id).oplacone_at).toBe(KONIEC);
  });

  it('uszkodzony surowe_json nie zatrzymuje uzupełnienia', () => {
    const zly = zapiszStare(db, 'allegro_polcien', 'a-zly', BEZ_WPLATY);
    db.prepare("UPDATE zamowienia SET surowe_json = '{niepoprawny' WHERE id = ?").run(zly);
    const dobry = zapiszStare(db, 'allegro_polcien', 'a-dobry', BEZ_WPLATY);
    expect(zdejmijOplaconeAllegroBezWplaty(db)).toBe(1);
    expect(stan(db, zly).oplacone_at).toBe(KONIEC);
    expect(stan(db, dobry).oplacone_at).toBeNull();
  });

  it('kanał Allegro z rejestru połączeń (klucz bez prefiksu `allegro_`) też jest objęty', () => {
    const pelna = openOmsDb(':memory:', { moduly: kolejnoscBudowy(MODULY) });
    pelna
      .prepare(
        `INSERT INTO kanaly_sprzedazy(klucz,nazwa,srodowisko,zrodlo,raport,autoryzacja,pobieranie,od_utc,wersja,generacja,generacja_importu,utworzono_at,zmieniono_at,aktor_id,aktor_login,typ)
         VALUES (?,'Pracownia Półcień','produkcja','env',?,'polaczone','wlaczone','2026-01-01T00:00:00Z',1,0,0,'2026-01-01','2026-01-01',1,'admin',?)`,
      )
      .run('polcien', 'POLCIEN', 'allegro');
    pelna
      .prepare(
        `INSERT INTO kanaly_sprzedazy(klucz,nazwa,srodowisko,zrodlo,raport,autoryzacja,pobieranie,od_utc,wersja,generacja,generacja_importu,utworzono_at,zmieniono_at,aktor_id,aktor_login,typ)
         VALUES (?,'Rynek Półcień','produkcja','panel',?,'polaczone','wlaczone','2026-01-01T00:00:00Z',1,0,0,'2026-01-01','2026-01-01',1,'admin',?)`,
      )
      .run('rynek', 'RYNEK', 'erli');
    const allegro = zapiszStare(pelna, 'polcien', 'a-rejestr', BEZ_WPLATY);
    const erli = zapiszStare(pelna, 'rynek', 'e-1', BEZ_WPLATY);
    expect(zdejmijOplaconeAllegroBezWplaty(pelna)).toBe(1);
    expect(stan(pelna, allegro)).toEqual({ oplacone_at: null, wplaty: [] });
    expect(stan(pelna, erli).oplacone_at).toBe(KONIEC);
  });

  it('wołane przy starcie: uzupelnijDaneZamowien zdejmuje „opłacone” bez wpłaty', () => {
    const id = zapiszStare(db, 'allegro_polcien', 'a-start', BEZ_WPLATY);
    // Baza otwarta wyżej przeszła już jednorazowy przebieg (pusta); znacznik zdejmujemy, jak w bazie sprzed zmiany.
    db.prepare("DELETE FROM migracje_jednorazowe WHERE nazwa = 'allegro-oplacone-bez-wplaty'").run();
    uzupelnijDaneZamowien(db);
    expect(stan(db, id)).toEqual({ oplacone_at: null, wplaty: [] });
    expect(wpisy(db, id)).toHaveLength(1);
  });
});
