import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { zapiszZamowienie, pobierzZamowienie } from '../../../src/oms/db/zamowienia.js';
import { buildOmsServer } from '../../pomoc/serwer-testowy-oms.ts';
import { createSyncSklep } from '../../../src/moduly/zamowienia/services/sync-sklep.js';

// Akcja masowa zapisuje status w panelu i tylko ZLECA odesłanie do kanałów (kolejka w tle).
// Odpowiedź nie czeka na sklep: klient sklepu jest tu wstrzymany do ręcznego zwolnienia, a żądanie
// ma wrócić, zanim ktokolwiek go zwolni.

const config = { auth: { user: 'adam', pass: 'x' } };
const naglowek = { authorization: 'Basic ' + Buffer.from('adam:x').toString('base64'), origin: 'http://localhost' };
const poller = { stan: () => ({ ostatni_przebieg_at: null, ostatni_blad: null }) };
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

const zmapowane = (id, nad = {}) => ({
  zrodlo_id: id,
  numer: `N-${id}`,
  klient: { first_name: 'Jan', last_name: 'Testowy', email: 'j@example.invalid' },
  dostawa: {
    first_name: 'Jan',
    last_name: 'Testowy',
    address_1: 'Polna 1',
    postcode: '00-001',
    city: 'Testowo',
    country: 'PL',
  },
  metoda_wysylki: 'dpd',
  kwota_pobrania: null,
  chce_fakture: 0,
  nip: null,
  kwota_brutto: '10.00',
  koszt_dostawy_brutto: '0.00',
  status_woo: 'processing',
  oplacone_at: null,
  anulowane: 0,
  utworzone_at: '2026-10-01T09:00:00',
  pozycje: [{ nazwa: 'Szablon', sku: 'T-1', ilosc: 1, cena_brutto: '10.00', brutto_linii: '10.00', vat: null }],
  ...nad,
});

/** Ściga obietnicę z zegarem: wygrywa żądanie albo napis „zegar”. */
const zdazy = (obietnica, ms = 2000) => {
  let t;
  return Promise.race([obietnica, new Promise((ok) => (t = setTimeout(() => ok('zegar'), ms)))]).finally(() =>
    clearTimeout(t),
  );
};

describe('akcja masowa „Zmień status” — status w panelu od razu, do kanałów kolejką w tle', () => {
  let db, app, woo, zwolnij, rozwiazane;
  beforeEach(async () => {
    db = openOmsDb(':memory:');
    rozwiazane = 0;
    const blokada = new Promise((ok) => {
      zwolnij = ok;
    });
    woo = {
      ustawStatus: vi.fn(async (id, status) => {
        await blokada;
        rozwiazane++;
        return { id, status };
      }),
    };
    app = buildOmsServer({ db, config, poller, syncSklep: createSyncSklep({ db, klienci: { sklep_a: woo } }) });
    await app.ready();
  });
  afterEach(async () => {
    zwolnij();
    await app.close();
  });
  const wyslij = (payload) =>
    app.inject({ method: 'POST', url: '/zamowienia/masowe/status', headers: naglowek, payload });
  const zeSklepu = (n, nad = {}) =>
    Array.from({ length: n }, (_, i) => zapiszZamowienie(db, 'sklep_a', zmapowane(5000 + i, nad), {}));
  const wiersze = () => db.prepare('SELECT zamowienie_id, partia, stan, kto FROM odeslania_statusow').all();
  const przebieg = async () => (await app.usluga('zamowienia', 'wysylkaStatusow')).przebieg();

  it('30 zamówień: 302 z partią, zanim sklep odpowie; po zwolnieniu wszystkie wysłane', async () => {
    const ids = zeSklepu(30);

    const r = await zdazy(wyslij({ id: ids.map(String), status: 'wyslane' }));

    expect(r).not.toBe('zegar');
    expect(woo.ustawStatus.mock.calls.length).toBeLessThanOrEqual(8);
    expect(rozwiazane).toBe(0);
    expect(r.statusCode).toBe(302);
    expect(r.headers.location).toMatch(new RegExp(`^/\\?odeslanie=${UUID}$`));
    const partia = r.headers.location.split('odeslanie=')[1];
    const w = wiersze();
    expect(w).toHaveLength(30);
    expect(w.every((x) => x.partia === partia && x.stan === 'czeka' && x.kto === 'adam')).toBe(true);
    for (const id of ids) expect(pobierzZamowienie(db, id).wyslane_at).toBeTruthy();

    zwolnij();
    await przebieg();
    expect(wiersze().filter((x) => x.stan === 'wyslane')).toHaveLength(30);
    expect(woo.ustawStatus).toHaveBeenCalledTimes(30);
  });

  it('powrót z filtrami dostaje partię po „&”', async () => {
    const ids = zeSklepu(2);
    const r = await zdazy(wyslij({ id: ids.map(String), status: 'wyslane', powrot: '/?strona=2' }));
    expect(r).not.toBe('zegar');
    expect(r.statusCode).toBe(302);
    expect(r.headers.location).toMatch(new RegExp(`^/\\?strona=2&odeslanie=${UUID}$`));
  });

  it('z pominiętymi: ekran wyniku, link „← Zamówienia” prowadzi z partią, zapisane w „Status zmieniony”', async () => {
    const ids = zeSklepu(3);
    const anulowane = zapiszZamowienie(db, 'sklep_a', zmapowane(6000, { anulowane: 1, status_woo: 'cancelled' }), {});

    const r = await zdazy(wyslij({ id: [...ids, anulowane].map(String), status: 'wyslane' }));

    expect(r).not.toBe('zegar');
    expect(r.statusCode).toBe(200);
    expect(r.body).toMatch(new RegExp(`<a href="/\\?odeslanie=${UUID}">← Zamówienia</a>`));
    expect(r.body).toContain('Status zmieniony — 3');
    expect(r.body).toContain('Pominięte — 1');
    expect(r.body).not.toContain('NIE dojechał');
    expect(wiersze()).toHaveLength(3);
  });

  it('nic do odesłania (same pominięte) — powrót bez partii, zero wierszy', async () => {
    const anulowane = zapiszZamowienie(db, 'sklep_a', zmapowane(6001, { anulowane: 1, status_woo: 'cancelled' }), {});
    const r = await wyslij({ id: [String(anulowane)], status: 'wyslane' });
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain('<a href="/">← Zamówienia</a>');
    expect(wiersze()).toHaveLength(0);
  });
});

describe('akcja masowa bez kanałów — powrót bez partii', () => {
  it('kolejka nie przyjmuje zlecenia, więc adres zostaje jak dziś', async () => {
    const db = openOmsDb(':memory:');
    const app = buildOmsServer({
      db,
      config,
      poller,
      syncSklep: createSyncSklep({ db, klienci: {}, czynny: () => false }),
    });
    await app.ready();
    const id = zapiszZamowienie(db, 'sklep_a', zmapowane(7000), {});
    const r = await app.inject({
      method: 'POST',
      url: '/zamowienia/masowe/status',
      headers: naglowek,
      payload: { id: [String(id)], status: 'wyslane' },
    });
    expect(r.statusCode).toBe(302);
    expect(r.headers.location).toBe('/');
    expect(db.prepare('SELECT COUNT(*) AS n FROM odeslania_statusow').get().n).toBe(0);
    await app.close();
  });
});
