import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { zalozKluczApi } from '../../../src/core/bezpieczenstwo/klucze-api.js';
import { utworzLimitApi } from '../../../src/core/bezpieczenstwo/limit-api.js';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { utworzKarte } from '../../../src/oms/db/magazyn.js';
import { przelaczStany } from '../../../src/oms/db/stany-magazynowe.js';
import { buildOmsServer } from '../../pomoc/serwer-testowy-oms.ts';

vi.mock(import('../../../src/core/bezpieczenstwo/limit-api.js'), { spy: true });

const url = '/api/v1/mcp';
const zakresy = ['mcp:odczyt', 'zamowienia:odczyt', 'produkty:odczyt', 'stany:odczyt', 'sprzedaz:odczyt'];
const kanal = 'sklep-demo+lampy&kinkiety';
const numer = 'Z/1+ćma?#';
const dzien = '2025-04-01';
const data = `${dzien}T10:00:00.000Z`;
const sku = 'ZNACZNIK-ARG';
const klient = { first_name: 'ZNACZNIK-IMIE', email: 'znacznik@przyklad.test', phone: 'ZNACZNIK-TELEFON' };
const ulica = 'ZNACZNIK-ULICA';
const nip = 'ZNACZNIK-NIP';
const uwagi = 'ZNACZNIK-UWAGI';
const surowe = 'ZNACZNIK-SUROWE';
const prywatne = [...Object.values(klient), ulica, nip, uwagi, surowe];
let db, app, pelnyKlucz;

function zalozKlucz(zakresyKlucza) {
  return zalozKluczApi(db, { nazwa: 'Pracownia Półcień', zakresy: zakresyKlucza, kontoId: null, teraz: data });
}

function wyslij(method, params, { klucz = pelnyKlucz.klucz, accept = 'application/json' } = {}) {
  return app.inject({
    method: 'POST',
    url,
    headers: { authorization: `Bearer ${klucz}`, accept },
    payload: { jsonrpc: '2.0', id: 1, method, params },
  });
}

function wywolaj(name, args, opcje) {
  return wyslij('tools/call', { name, arguments: args }, opcje);
}

function sprawdzSukces(odpowiedz, dane) {
  expect(odpowiedz.statusCode, odpowiedz.body).toBe(200);
  const komunikat = odpowiedz.json();
  expect(komunikat).toMatchObject({ jsonrpc: '2.0', id: 1, result: { structuredContent: dane } });
  const { result } = komunikat;
  expect(result.isError).not.toBe(true);
  expect(result.content).toEqual([{ type: 'text', text: JSON.stringify(result.structuredContent) }]);
}

beforeEach(async () => {
  db = openOmsDb(':memory:');
  app = buildOmsServer({ db, config: { auth: { user: 'operator', pass: 'fixture' } } });
  await app.ready();
  pelnyKlucz = zalozKlucz(zakresy);
  db.prepare(
    `INSERT INTO zamowienia
     (id, sklep, zrodlo_id, numer, klient_json, dostawa_json, kwota_brutto, utworzone_at, chce_fakture, nip,
      metoda_wysylki, uwagi, surowe_json)
     VALUES (1, ?, 1, ?, ?, ?, '12.34', ?, 1, ?, 'kurier', ?, ?)`,
  ).run(
    kanal,
    numer,
    JSON.stringify(klient),
    JSON.stringify({ address_1: ulica, phone: klient.phone }),
    data,
    nip,
    uwagi,
    JSON.stringify({ customer_note: uwagi, prywatne: surowe }),
  );
  utworzKarte(db, { nazwa: 'Lampa ćma', sku }, { at: data });
  przelaczStany(db, { wlacz: true, at: data });
});

afterEach(async () => {
  await app?.close();
  db?.close();
});

it.each([
  ['lista zamówień', 'zamowienia_lista', { kanal, numer }, { zamowienia: [expect.objectContaining({ id: 1 })] }],
  ['zamówienie po id', 'zamowienie', { id: 1 }, { id: 1, numer }],
  ['zamówienie po numerze i kanale', 'zamowienie', { numer, kanal }, { id: 1, numer }],
  [
    'sprzedaż',
    'sprzedaz',
    { od: dzien, do: dzien },
    {
      zamowienia: [expect.objectContaining({ numer, kanal: 'SKLEP', waluta: 'PLN' })],
      liczba: 1,
      sumy: [{ waluta: 'PLN', suma_gr: 1234, liczba: 1 }],
    },
  ],
])('%s zwraca wynik bez danych osobowych w całym ciele HTTP', async (_opis, narzedzie, argumenty, dane) => {
  const odpowiedz = await wywolaj(narzedzie, argumenty);
  sprawdzSukces(odpowiedz, dane);
  for (const znacznik of prywatne) expect(odpowiedz.body).not.toContain(znacznik);
});

it('odrzuca initialize z kluczem bez zakresu MCP', async () => {
  const { klucz } = zalozKlucz(['stany:odczyt']);
  const odpowiedz = await wyslij('initialize', { protocolVersion: '2025-11-25' }, { klucz });
  expect(odpowiedz.statusCode).toBe(403);
  expect(odpowiedz.json()).toMatchObject({ kod: 'brak_zakresu' });
});

it('pokazuje wyłącznie narzędzia dozwolone dla klucza i odrzuca wywołanie spoza listy', async () => {
  const { klucz } = zalozKlucz(['mcp:odczyt', 'stany:odczyt']);
  const lista = await wyslij('tools/list', undefined, { klucz });
  expect(lista.statusCode, lista.body).toBe(200);
  expect(lista.json().result.tools.map(({ name }) => name)).toEqual(['stany']);

  const odmowa = await wywolaj('zamowienia_lista', {}, { klucz });
  expect(odmowa.statusCode, odmowa.body).toBe(200);
  expect(odmowa.json()).toMatchObject({ jsonrpc: '2.0', id: 1, error: { code: -32602 } });
});

it.each([
  ['stany', 'stany', { sku }, { pozycje: [expect.objectContaining({ sku, stan: 0 })] }, 2],
  ['zamówienie po id', 'zamowienie', { id: 1 }, { id: 1 }, 3],
  ['zamówienie po numerze i kanale', 'zamowienie', { numer, kanal }, { id: 1 }, 4],
])(
  '%s obciąża limit za żądanie MCP i wszystkie wewnętrzne odczyty',
  async (_opis, narzedzie, argumenty, dane, koszt) => {
    // Obserwujemy licznik używany przez strażnika, zachowując jego rzeczywiste naliczanie.
    const limit = vi.mocked(utworzLimitApi).mock.results.at(-1).value;
    const sprawdz = vi.spyOn(limit, 'sprawdz');
    const liczbaWywolan = 3;
    for (let i = 0; i < liczbaWywolan; i++) {
      sprawdzSukces(await wywolaj(narzedzie, argumenty), dane);
    }
    expect(sprawdz.mock.calls.map(([id]) => id)).toEqual(Array(liczbaWywolan * koszt).fill(pelnyKlucz.id));
  },
);

it('zapisuje tylko nazwy argumentów w dzienniku MCP, a w dzienniku API zapisuje odmowę', async () => {
  const dziennikMcp = () => db.prepare('SELECT * FROM mcp_dziennik ORDER BY id').all();
  const dziennikApi = () =>
    db.prepare('SELECT klucz_id, metoda, sciezka, status FROM klucze_api_dziennik ORDER BY id').all();
  expect(dziennikMcp()).toEqual([]);
  expect(dziennikApi()).toEqual([]);

  sprawdzSukces(await wywolaj('stany', { sku }), { pozycje: [expect.objectContaining({ sku })] });
  const wpisyMcp = dziennikMcp();
  expect(wpisyMcp).toHaveLength(1);
  const [wpis] = wpisyMcp;
  expect(JSON.stringify(wpis)).not.toContain(sku);
  expect(wpis).toMatchObject({ klucz_id: pelnyKlucz.id, narzedzie: 'stany', wynik: 'OK', pozycji: 1 });
  expect(JSON.parse(wpis.parametry)).toEqual(['sku']);
  expect(dziennikApi()).toEqual([]);

  const odmowa = await wywolaj('stany', { sku }, { accept: 'text/html' });
  expect(odmowa.statusCode, odmowa.body).toBe(406);
  expect(dziennikMcp()).toEqual(wpisyMcp);
  expect(dziennikApi()).toEqual([{ klucz_id: pelnyKlucz.id, metoda: 'POST', sciezka: url, status: 406 }]);
});

it('pomija nieznajomą nazwę odrzuconego argumentu w dzienniku MCP', async () => {
  const odpowiedz = await wywolaj('stany', { jan_kowalski_ul_polna: 1 });
  expect(odpowiedz.json()).toMatchObject({ jsonrpc: '2.0', id: 1, error: { code: -32602 } });
  expect(db.prepare('SELECT narzedzie, wynik, parametry FROM mcp_dziennik').all()).toEqual([
    { narzedzie: 'stany', wynik: 'BLAD_ARGUMENTU', parametry: '[]' },
  ]);
});
