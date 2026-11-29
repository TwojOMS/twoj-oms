import { afterEach, beforeEach, expect, it } from 'vitest';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { buildOmsServer } from '../../pomoc/serwer-testowy-oms.ts';
import { zalozKonto } from '../../../src/core/bezpieczenstwo/konta.js';
import { zalozKluczApi } from '../../../src/core/bezpieczenstwo/klucze-api.js';
import { domyslneStatusy } from '../../../src/domena/statusy-konfiguracja.js';
import { zapiszStatusy } from '../../../src/oms/db/statusy.js';

let db, app, kontoId;
beforeEach(async () => {
  db = openOmsDb(':memory:');
  app = buildOmsServer({ db, config: { auth: { user: 'operator', pass: 'x' } } });
  await app.ready();
  kontoId = zalozKonto(db, { login: 'tester', imie: 'Tester', haslo: 'h', admin: true, rola: 'administrator' });
});
afterEach(async () => {
  await app.close();
  db.close();
});

function pobierz(zakresy) {
  const headers = {};
  if (zakresy) {
    const { klucz } = zalozKluczApi(db, {
      nazwa: 'Pracownia Półcień',
      zakresy,
      kontoId,
      teraz: new Date().toISOString(),
    });
    headers.authorization = `Bearer ${klucz}`;
  }
  return app.inject({ url: '/api/v1/statusy', headers });
}

it('zwraca statusy systemowe i własne z nazwami oraz kolejnością z ustawień', async () => {
  const [nowe, indywidualne, wRealizacji, ...pozostale] = domyslneStatusy();
  zapiszStatusy(db, [
    { ...wRealizacji, etykieta: 'W pracowni' },
    { klucz: 'w_czeka', etykieta: 'Czeka na materiał', kolor: 'oliwkowy', jak: 'nowe' },
    nowe,
    indywidualne,
    ...pozostale,
  ]);
  const r = await pobierz(['zamowienia:odczyt']);
  expect(r.statusCode).toBe(200);
  expect(r.json()).toEqual({
    statusy: [
      { klucz: 'w_realizacji', nazwa: 'W pracowni', wlasny: false },
      { klucz: 'w_czeka', nazwa: 'Czeka na materiał', wlasny: true },
      { klucz: 'nowe', nazwa: 'Nowe', wlasny: false },
      { klucz: 'indywidualne', nazwa: 'Indywidualne', wlasny: false },
      { klucz: 'wyslane', nazwa: 'Wysłane', wlasny: false },
      { klucz: 'zwrot', nazwa: 'Zwrot', wlasny: false },
      { klucz: 'anulowane', nazwa: 'Anulowane', wlasny: false },
    ],
  });
});

it('odmawia dostępu bez zakresu odczytu zamówień', async () => {
  const r = await pobierz(['produkty:odczyt']);
  expect(r.statusCode).toBe(403);
  expect(r.json().kod).toBe('brak_zakresu');
});

it('odmawia dostępu bez klucza API', async () => {
  const r = await pobierz();
  expect(r.statusCode).toBe(401);
  expect(r.json().kod).toBe('klucz');
});
