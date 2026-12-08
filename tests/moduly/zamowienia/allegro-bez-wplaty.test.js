// Zamówienie Allegro opłacone, a potem ta sama odpowiedź z `paidAmount: null` (płatność zakończona bez
// wpłaty): synchronizacja zdejmuje wpłatę ze sklepu, wpłata ręczna zostaje, a lista robocza przestaje
// pokazywać zamówienie jako opłacone. Test idzie od mapowania przez zapis pollera do WYRENDEROWANEJ listy.
// Dane zmyślone („Pracownia Półcień”, example.test).
import { describe, it, expect, beforeEach } from 'vitest';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { zapiszZamowienie, pobierzZamowienie } from '../../../src/oms/db/zamowienia.js';
import { dodajWplateReczna } from '../../../src/oms/db/platnosci.js';
import { mapujZamowienieAllegro } from '../../../src/domena/allegro-mapowanie.js';
import { buildOmsServer } from '../../pomoc/serwer-testowy-oms.ts';

const naglowek = { authorization: 'Basic ' + Buffer.from('adam:x').toString('base64'), origin: 'http://localhost' };
const poller = { stan: () => ({ ostatni_przebieg_at: null, ostatni_blad: null }) };
const KANAL = 'allegro_polcien';
const definicje = [{ klucz: KANAL, typ: 'allegro', prefiks: 'ALLEGRO_POLCIEN', etykieta: 'Pracownia Półcień' }];
const NUMER = 'c4d5e6f7-1111-4000-8000-000000000238';
const KONIEC = '2026-11-20T10:05:00.000Z';

const formularz = ({ status, paidAmount }) => ({
  id: NUMER,
  status,
  payment: { type: 'ONLINE', provider: 'P24', finishedAt: KONIEC, paidAmount, reconciliation: null, features: [] },
  buyer: {
    email: 'pracownia@example.test',
    firstName: 'Jan',
    lastName: 'Kowalski',
    address: { street: 'Polna 1', city: 'Warszawa', postCode: '00-950', countryCode: 'PL' },
  },
  delivery: {
    method: { id: 'm-1', name: 'Allegro Kurier DPD' },
    cost: { amount: '0.00', currency: 'PLN' },
    address: {
      firstName: 'Jan',
      lastName: 'Kowalski',
      street: 'Polna 1',
      city: 'Warszawa',
      zipCode: '00-950',
      countryCode: 'PL',
    },
  },
  invoice: { required: false },
  lineItems: [
    {
      id: 'li-1',
      offer: { id: '1000000001', name: 'Szablon Półcień', external: null },
      quantity: 1,
      price: { amount: '74.90', currency: 'PLN' },
      tax: { rate: '23.00' },
      boughtAt: '2026-11-20T10:00:00Z',
    },
  ],
  surcharges: [],
  summary: { totalToPay: { amount: '74.90', currency: 'PLN' } },
});
const m = { metodaZId: () => ({ metoda: 'allegro_dpd', etykieta: 'Allegro Kurier DPD' }) };
const synchronizuj = (surowe) => zapiszZamowienie(db, KANAL, mapujZamowienieAllegro(surowe, m), surowe);
const wplaty = (id) =>
  db.prepare('SELECT zrodlo, kwota FROM platnosci WHERE zamowienie_id = ? ORDER BY zrodlo').all(id);

let db, app;
beforeEach(async () => {
  db = openOmsDb(':memory:');
  app = buildOmsServer({ db, config: { auth: { user: 'adam', pass: 'x' }, definicje }, poller });
  await app.ready();
});

const listaNowych = async () => {
  const r = await app.inject({ method: 'GET', url: '/?status=nowe', headers: naglowek });
  expect(r.statusCode, r.body).toBe(200);
  return r.body;
};
// Fragment wiersza zamówienia o danym numerze (do następnego `</tr>`).
const wiersz = (html, numer) => {
  const od = html.indexOf(`>${numer}</a>`);
  expect(od, `brak wiersza ${numer}`).toBeGreaterThan(-1);
  return html.slice(html.lastIndexOf('<tr', od), html.indexOf('</tr>', od));
};

describe('Allegro: płatność zakończona bez wpłaty po wcześniejszym „opłacone”', () => {
  it('wpłata `sklep` znika, `reczna` zostaje, lista „nowe” nie pokazuje opłaconego', async () => {
    const id = synchronizuj(
      formularz({ status: 'READY_FOR_PROCESSING', paidAmount: { amount: '74.90', currency: 'PLN' } }),
    );
    dodajWplateReczna(db, id, { kwota: '10.00', data: '2026-11-20T11:00:00Z', metoda: 'Przelew' });
    expect(wplaty(id)).toEqual([
      { zrodlo: 'reczna', kwota: '10.00' },
      { zrodlo: 'sklep', kwota: '74.90' },
    ]);
    // Warunek wstępny: przed zmianą lista pokazuje zamówienie jako opłacone.
    expect(wiersz(await listaNowych(), NUMER)).toContain('Płatność: opłacone');

    const id2 = synchronizuj(formularz({ status: 'FILLED_IN', paidAmount: null }));
    expect(id2).toBe(id);
    expect(db.prepare('SELECT oplacone_at FROM zamowienia WHERE id = ?').get(id).oplacone_at).toBeNull();
    expect(wplaty(id)).toEqual([{ zrodlo: 'reczna', kwota: '10.00' }]);
    expect(pobierzZamowienie(db, id).oplacone_at).toBeFalsy();

    const w = wiersz(await listaNowych(), NUMER);
    expect(w).not.toContain('Płatność: opłacone');
    expect(w).toContain('Płatność: nieopłacone.');
  });

  it('pierwsza synchronizacja od razu bez wpłaty → bez wpłaty `sklep`', () => {
    const id = synchronizuj(formularz({ status: 'FILLED_IN', paidAmount: null }));
    expect(wplaty(id)).toEqual([]);
  });
});
