import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { zalozKonto } from '../../../../src/core/bezpieczenstwo/konta.js';
import { zalozKluczApi } from '../../../../src/core/bezpieczenstwo/klucze-api.js';
import {
  NARZEDZIA,
  narzedziaDlaZakresow,
  NieznaneNarzedzie,
  wywolajNarzedzie,
  ZleArgumenty,
} from '../../../../src/moduly/api/mcp/narzedzia.js';
import { openOmsDb } from '../../../../src/oms/db/db.ts';
import { utworzKarte } from '../../../../src/oms/db/magazyn.js';
import { przelaczStany } from '../../../../src/oms/db/stany-magazynowe.js';
import { buildOmsServer } from '../../../pomoc/serwer-testowy-oms.ts';

const znaczniki = [
  'ZNACZNIK-IMIE',
  'znacznik@przyklad.test',
  'ZNACZNIK-TELEFON',
  'ZNACZNIK-ULICA',
  'ZNACZNIK-NIP',
  'ZNACZNIK-UWAGI',
  'ZNACZNIK-SUROWE',
];
const [imie, email, telefon, ulica, nip, uwagi, surowe] = znaczniki;
const kanal = 'sklep-demo+lampy&kinkiety';
const numer = 'Z/1+ćma?#';
const data = '2025-04-01T10:00:00.000Z';
const okres = { od: '2025-04-01', do: '2025-04-01' };
let db, app, req, idProduktu;

beforeEach(async () => {
  db = openOmsDb(':memory:');
  app = buildOmsServer({ db, config: { auth: { user: 'operator', pass: 'x' } } });
  await app.ready();
  const kontoId = zalozKonto(db, { login: 'tester', imie: 'Tester', haslo: 'h', admin: true, rola: 'administrator' });
  const zakresy = ['mcp:odczyt', 'zamowienia:odczyt', 'produkty:odczyt', 'stany:odczyt', 'sprzedaz:odczyt'];
  const { klucz } = zalozKluczApi(db, { nazwa: 'Pracownia Półcień', zakresy, kontoId, teraz: data });
  req = {
    headers: { authorization: `Bearer ${klucz}` },
    ip: '127.0.0.1',
    kluczApi: { zakresy: new Set(zakresy) },
  };
  db.prepare(
    `INSERT INTO zamowienia
     (id, sklep, zrodlo_id, numer, klient_json, dostawa_json, kwota_brutto, utworzone_at, chce_fakture, nip,
      metoda_platnosci, metoda_wysylki, wyslane_at, uwagi, surowe_json)
     VALUES (1, ?, 1, ?, ?, ?, '12.34', ?, 1, ?, 'przelew', 'kurier', ?, ?, ?)`,
  ).run(
    kanal,
    numer,
    JSON.stringify({ first_name: imie, email, phone: telefon }),
    JSON.stringify({ address_1: ulica, phone: telefon }),
    data,
    nip,
    data,
    uwagi,
    JSON.stringify({ customer_note: uwagi, prywatne: surowe }),
  );
  db.prepare('INSERT INTO zamowienia (sklep, zrodlo_id, numer, kwota_brutto, utworzone_at) VALUES (?, 1, ?, ?, ?)').run(
    'drugi-sklep-demo',
    numer,
    '0.29',
    data,
  );
  db.prepare(
    `INSERT INTO pozycje (zamowienie_id, nazwa, sku, ilosc, cena_brutto, vat)
     VALUES (1, 'Lampa ćma', 'CMA-1', 1, '12.34', '23')`,
  ).run();
  idProduktu = utworzKarte(db, { nazwa: 'Lampa ćma', sku: 'CMA-1' });
  przelaczStany(db, { wlacz: true, at: data });
});

afterEach(async () => {
  await app.close();
  db.close();
});

function wywolaj(nazwa, argumenty, zadanie = req) {
  return wywolajNarzedzie({ app, req: zadanie, nazwa, argumenty });
}

function zgodnyZeSchematem(wartosc, schemat) {
  const typ = wartosc === null ? 'null' : Array.isArray(wartosc) ? 'array' : typeof wartosc;
  const typy = [schemat.type].flat();
  expect(typy.includes(typ) || (typy.includes('integer') && Number.isInteger(wartosc))).toBe(true);
  if (schemat.oneOf) {
    const pasujace = schemat.oneOf.filter((wariant) => {
      try {
        zgodnyZeSchematem(wartosc, wariant);
        return true;
      } catch {
        return false;
      }
    });
    expect(pasujace).toHaveLength(1);
  }
  if (typ === 'object' && schemat.properties) {
    for (const pole of schemat.required ?? []) expect(wartosc).toHaveProperty(pole);
    if (schemat.additionalProperties === false) {
      for (const pole of Object.keys(wartosc)) expect(schemat.properties).toHaveProperty(pole);
    }
    for (const pole of Object.keys(wartosc)) zgodnyZeSchematem(wartosc[pole], schemat.properties[pole]);
  }
  if (typ === 'array') for (const element of wartosc) zgodnyZeSchematem(element, schemat.items);
}

function sprawdzWynik(nazwa, odpowiedz, pozycji) {
  const { wynik } = odpowiedz;
  expect(odpowiedz).toMatchObject({ rodzaj: 'OK', pozycji });
  expect(wynik.content).toEqual([{ type: 'text', text: JSON.stringify(wynik.structuredContent) }]);
  zgodnyZeSchematem(wynik.structuredContent, NARZEDZIA.find(({ name }) => name === nazwa).outputSchema);
  return wynik.structuredContent;
}

it('udostępnia siedem opisów tylko do odczytu w kolejności narzędzi', () => {
  expect(narzedziaDlaZakresow(req.kluczApi.zakresy).map(({ name }) => name)).toEqual([
    'zamowienia_lista',
    'zamowienie',
    'statusy',
    'produkty',
    'produkt',
    'stany',
    'sprzedaz',
  ]);
  const [stany] = narzedziaDlaZakresow(new Set(['stany:odczyt']));
  expect(stany).toMatchObject({
    name: 'stany',
    title: expect.any(String),
    description: expect.stringContaining('?'),
    inputSchema: { type: 'object', additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  });
  expect(narzedziaDlaZakresow(new Set(['stany:odczyt']))).toEqual([stany]);
  expect(stany).not.toHaveProperty('zakres');
});

it.each([
  [
    'zamowienia_lista',
    () => ({ kanal, numer, oplacone: 'nie' }),
    1,
    { zamowienia: [expect.objectContaining({ id: 1, suma_gr: 1234, oplacone: false })], nastepny: null },
  ],
  [
    'zamowienie',
    () => ({ id: 1 }),
    1,
    {
      id: 1,
      faktura_chce: true,
      pozycje: [expect.objectContaining({ nazwa: 'Lampa ćma' })],
      wysylka: { wyslane: true, wyslane_at: data, anulowane: false },
    },
  ],
  [
    'statusy',
    () => undefined,
    6,
    { statusy: expect.arrayContaining([{ klucz: 'nowe', nazwa: 'Nowe', wlasny: false }]) },
  ],
  [
    'produkty',
    () => ({ szukaj: 'ĆMA' }),
    1,
    { produkty: [expect.objectContaining({ nazwa: 'Lampa ćma' })], nastepny: null },
  ],
  ['produkt', () => ({ id: idProduktu }), 1, { nazwa: 'Lampa ćma', sku: 'CMA-1', w_sklepach: [] }],
  [
    'stany',
    () => ({ sku: 'CMA-1', ponizej: 1 }),
    1,
    { pozycje: [{ karta_id: 1, sku: 'CMA-1', stan: 0, od: data }], nastepny: null },
  ],
  [
    'sprzedaz',
    () => okres,
    2,
    {
      sumy: [{ waluta: 'PLN', suma_gr: 1263, liczba: 2 }],
      liczba: 2,
      zamowienia: [
        expect.objectContaining({ kwotaBrutto: '12.34', waluta: 'PLN' }),
        expect.objectContaining({ kwotaBrutto: '0.29', waluta: 'PLN' }),
      ],
    },
  ],
])('%s zwraca dane demo zgodne z opisem wyniku', async (nazwa, argumenty, liczba, dane) => {
  expect(sprawdzWynik(nazwa, await wywolaj(nazwa, argumenty()), liczba)).toMatchObject(dane);
});

it('sumuje sprzedaż w każdej walucie osobno i porządkuje sumy według waluty', async () => {
  db.prepare('UPDATE zamowienia SET kwota_brutto = ?').run('100.00');
  db.prepare('UPDATE zamowienia SET surowe_json = ? WHERE id = 2').run(JSON.stringify({ currency: 'EUR' }));

  const wynik = sprawdzWynik('sprzedaz', await wywolaj('sprzedaz', okres), 2);
  expect(wynik).toEqual({
    zamowienia: [
      expect.objectContaining({ kwotaBrutto: '100.00', waluta: 'PLN' }),
      expect.objectContaining({ kwotaBrutto: '100.00', waluta: 'EUR' }),
    ],
    sumy: [
      { waluta: 'EUR', suma_gr: 10000, liczba: 1 },
      { waluta: 'PLN', suma_gr: 10000, liczba: 1 },
    ],
    liczba: 2,
  });
});

it.each([
  ['zamowienia_lista', { kanal }, 1],
  ['zamowienie', { id: 1 }, 1],
  ['zamowienie', { numer, kanal }, 1],
  ['sprzedaz', okres, 2],
])('%s z argumentami %j usuwa dane osobowe z całej odpowiedzi', async (nazwa, argumenty, liczba) => {
  const odpowiedz = await wywolaj(nazwa, argumenty);
  for (const znacznik of znaczniki) expect(JSON.stringify(odpowiedz.wynik)).not.toContain(znacznik);
  const dane = sprawdzWynik(nazwa, odpowiedz, liczba);
  if (nazwa === 'zamowienie') expect(dane).toMatchObject({ id: 1, numer, kanal, wysylka: { wyslane: true } });
});

it('odmawia wywołania narzędzia niewidocznego i nieznanej nazwy w ten sam sposób', async () => {
  const tylkoStany = { ...req, kluczApi: { zakresy: new Set(['stany:odczyt']) } };
  for (const nazwa of ['zamowienia_lista', 'brak']) {
    const odpowiedz = wywolaj(nazwa, {}, tylkoStany);
    await expect(odpowiedz).rejects.toBeInstanceOf(NieznaneNarzedzie);
    await expect(odpowiedz).rejects.toThrow(`Nieznane narzędzie: ${nazwa}`);
  }
});

it.each([
  ['statusy', null, 'argumenty'],
  ['statusy', { dodatkowe: 'wartość testowa' }, 'dodatkowe'],
  ['zamowienia_lista', { ile: 51 }, 'ile'],
  ['zamowienia_lista', { oplacone: true }, 'oplacone'],
  ['zamowienia_lista', { oplacone: 'czasem' }, 'oplacone'],
  ['zamowienie', { id: 1, kanal }, 'id'],
  ['zamowienie', { numer }, 'kanal'],
  ['produkt', { id: 0 }, 'id'],
  ['produkt', {}, 'id'],
  ['produkty', { szukaj: 'ć' }, 'szukaj'],
  ['produkty', { szukaj: 'ć'.repeat(101) }, 'szukaj'],
  ['sprzedaz', { od: '2025-01-01', do: '2025-04-03' }, 'do'],
  ['sprzedaz', { od: '2025-04-02', do: '2025-04-01' }, 'do'],
  ['sprzedaz', { od: '2025-02-30', do: '2025-04-01' }, 'od'],
  ['sprzedaz', { od: '2025/04/01', do: '2025-04-01' }, 'od'],
])('%s odrzuca %j i wskazuje pole %s', async (nazwa, argumenty, pole) => {
  const odpowiedz = wywolaj(nazwa, argumenty);
  await expect(odpowiedz).rejects.toBeInstanceOf(ZleArgumenty);
  await expect(odpowiedz).rejects.toThrow(pole);
  await expect(odpowiedz).rejects.not.toThrow('wartość testowa');
});

it.each([
  ['zamowienia_lista', { ile: 100 }, 'ile', ' — dozwolone 1–50'],
  ['produkt', { id: 0 }, 'id', ' — dozwolona liczba od 1'],
  ['produkty', { wycofane: email }, 'wycofane', ' — dozwolone: tak, nie, wszystkie'],
  ['produkty', { szukaj: 'ć' }, 'szukaj', ' — dozwolone 2–100 znaków'],
  ['produkty', { szukaj: 'ć'.repeat(101) }, 'szukaj', ' — dozwolone 2–100 znaków'],
  ['zamowienia_lista', { od: '2025/04/01' }, 'od', ' — oczekiwany format RRRR-MM-DD'],
  ['sprzedaz', { ...okres, do: '2025/04/01' }, 'do', ' — oczekiwany format RRRR-MM-DD'],
  ['produkty', { zmienione_od: '2025-04-01' }, 'zmienione_od', ''],
  ['zamowienia_lista', { numer: ' ' }, 'numer', ''],
])('%s podaje dozwoloną wartość pola %j zgodnie ze schematem', async (nazwa, argumenty, pole, dopisek) => {
  const odpowiedz = wywolaj(nazwa, argumenty);
  await expect(odpowiedz).rejects.toBeInstanceOf(ZleArgumenty);
  await expect(odpowiedz).rejects.toHaveProperty('message', `Nieprawidłowa wartość pola „${pole}”${dopisek}.`);
});

it('zwraca zakres argumentu w błędzie JSON-RPC', async () => {
  const odpowiedz = await app.inject({
    method: 'POST',
    url: '/api/v1/mcp',
    headers: req.headers,
    payload: {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'zamowienia_lista', arguments: { ile: 100 } },
    },
  });
  expect(odpowiedz.statusCode).toBe(200);
  expect(odpowiedz.json()).toEqual({
    jsonrpc: '2.0',
    id: 1,
    error: { code: -32602, message: 'Nieprawidłowa wartość pola „ile” — dozwolone 1–50.' },
  });
});

it('przyjmuje okres sprzedaży obejmujący dokładnie 92 dni', async () => {
  sprawdzWynik('sprzedaz', await wywolaj('sprzedaz', { od: '2025-01-01', do: '2025-04-02' }), 2);
});

it.each([
  ['zamowienie', { id: 909 }],
  ['zamowienie', { numer, kanal: 'obcy-sklep-demo' }],
  ['produkt', { id: 909 }],
])('%s zwraca null po odpowiedzi 404 dla %j', async (nazwa, argumenty) => {
  expect(sprawdzWynik(nazwa, await wywolaj(nazwa, argumenty), 0)).toEqual({ [nazwa]: null });
});

it('zmniejsza stronę produktów i wskazuje kursor przed pierwszym pominiętym produktem', async () => {
  const dodaj = db.prepare('INSERT INTO karty_produktow (nazwa, utworzony_at, zmieniony_at) VALUES (?, ?, ?)');
  const ids = [idProduktu];
  for (let i = 0; i < 40; i++)
    ids.push(Number(dodaj.run(`Lampa ${i} ${'ą'.repeat(2400)}`, data, data).lastInsertRowid));
  const pierwsza = await wywolaj('produkty', { ile: 50 });
  const { produkty, nastepny } = pierwsza.wynik.structuredContent;
  expect(produkty).toHaveLength(6);
  expect(pierwsza.pozycji).toBe(6);
  expect(JSON.stringify(pierwsza.wynik).length).toBeLessThanOrEqual(40_000);
  expect(nastepny).toBe(ids[5]);
  const druga = await wywolaj('produkty', { po: nastepny });
  expect(druga.wynik.structuredContent.produkty[0].id).toBe(ids[6]);
});

it('kieruje do panelu po zbyt duże szczegóły produktu', async () => {
  db.prepare('UPDATE karty_produktow SET opis = ? WHERE id = ?').run('ą'.repeat(41_000), idProduktu);

  expect(await wywolaj('produkt', { id: idProduktu })).toEqual({
    wynik: {
      isError: true,
      content: [{ type: 'text', text: 'Wynik przekracza limit odpowiedzi. Sprawdź dane w panelu OMS.' }],
    },
    rodzaj: 'ZA_DUZY',
    pozycji: 0,
  });
});

it('zwraca błąd z prośbą o zawężenie zbyt dużego wyniku sprzedaży', async () => {
  const dodaj = db.prepare(
    'INSERT INTO zamowienia (sklep, zrodlo_id, numer, kwota_brutto, utworzone_at) VALUES (?, ?, ?, ?, ?)',
  );
  for (let i = 10; i < 510; i++) dodaj.run(kanal, i, `Z-${i}`, '0.01', data);
  expect(await wywolaj('sprzedaz', okres)).toEqual({
    wynik: { isError: true, content: [{ type: 'text', text: expect.stringContaining('zawęź') }] },
    rodzaj: 'ZA_DUZY',
    pozycji: 0,
  });
});

it('przekazuje powód odmowy z trasy API', async () => {
  przelaczStany(db, { wlacz: false });
  expect(await wywolaj('stany')).toEqual({
    wynik: { isError: true, content: [{ type: 'text', text: 'Stany magazynowe są wyłączone.' }] },
    rodzaj: 'BLAD',
    pozycji: 0,
  });
});

it.each([
  [async () => ({ statusCode: 503, json: () => ({ powod: 'prywatny szczegół' }) }), 'Error'],
  [
    async () => {
      throw new TypeError('prywatny szczegół');
    },
    'TypeError',
  ],
])('zwraca ogólny błąd serwera i loguje wyłącznie klasę %s', async (inject, klasa) => {
  const serwer = { inject: vi.fn(inject), log: { warn: vi.fn() } };
  expect(await wywolajNarzedzie({ app: serwer, req, nazwa: 'produkty', argumenty: { szukaj: 'ć&+' } })).toEqual({
    wynik: { isError: true, content: [{ type: 'text', text: 'Błąd serwera OMS.' }] },
    rodzaj: 'BLAD',
    pozycji: 0,
  });
  expect(serwer.log.warn.mock.calls).toEqual([[klasa]]);
  expect(serwer.inject.mock.calls).toEqual([
    [
      {
        method: 'GET',
        url: '/api/v1/produkty?szukaj=%C4%87%26%2B&ile=20',
        headers: { authorization: req.headers.authorization },
        remoteAddress: req.ip,
      },
    ],
  ]);
});
