import { describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { zbudujOms } from '../../../src/oms/bootstrap.ts';
import { zapiszZamowienie } from '../../../src/oms/db/zamowienia.js';
import { dodajZwrot } from '../../../src/oms/db/zwroty.js';
import { utworzKarte, zapiszProduktSklepowy, powiazProdukt } from '../../../src/oms/db/magazyn.js';
import { przelaczStany } from '../../../src/oms/db/stany-magazynowe.js';

// Przyjęcie zwróconego towaru na stan z ekranu zwrotu: tylko przy włączonych stanach, ilość i ocena na pozycję,
// numer kolejny przyjęcia z renderu (dwuklik nie przyjmuje drugi raz), ruch magazynowy tylko dla towaru do sprzedaży.

const KANAL = 'allegro_polcien';
const OFERTA_Z_KARTA = '9000000101';
const OFERTA_BEZ_KARTY = '9000000102';
const KLUCZ_A = 'sL-101';
const KLUCZ_B = 'sL-102';

const env = {
  OMS_SPRZEDAWCA_NIP: '1234563218',
  OMS_RACHUNEK: '34109010140000000000000000',
  OMS_USER: 'operator',
  OMS_PASS: 'atrapa',
  OMS_PROFORMY_KATALOG: tmpdir(),
  OMS_ETYKIETY_KATALOG: tmpdir(),
};
const basic = 'Basic ' + Buffer.from('operator:atrapa').toString('base64');
const naglowki = {
  authorization: basic,
  origin: 'http://localhost',
  'content-type': 'application/x-www-form-urlencoded',
};

const pozycja = (zrodloId, nazwa, ofertaId, ilosc) => ({
  zrodlo_id: zrodloId,
  nazwa,
  sku: null,
  ilosc,
  cena_brutto: '79.00',
  cena_netto: null,
  brutto_linii: (79 * ilosc).toFixed(2),
  netto_linii: null,
  vat: '23',
  oferta_id: ofertaId,
});

const zamowienie = {
  zrodlo_id: 'pc-zam-11',
  numer: 'PC-1101',
  klient: null,
  dostawa: null,
  metoda_wysylki: 'dpd',
  kwota_pobrania: null,
  chce_fakture: 0,
  nip: null,
  kwota_brutto: '237.00',
  koszt_dostawy_brutto: null,
  status_woo: 'processing',
  oplacone_at: '2026-11-20T10:00:00.000Z',
  anulowane: 0,
  utworzone_at: '2026-11-20T09:00:00.000Z',
  pozycje: [
    pozycja('L-101', 'Abażur lniany 30 cm', OFERTA_Z_KARTA, 2),
    pozycja('L-102', 'Klosz szklany mleczny', OFERTA_BEZ_KARTY, 1),
  ],
};

async function przypadek(praca, { stany = true, pozycjeZwrotu = null } = {}) {
  const katalog = mkdtempSync(join(tmpdir(), 'oms-przyjecie-'));
  const db = openOmsDb(join(katalog, 'oms.sqlite'));
  let aplikacja;
  try {
    aplikacja = await zbudujOms({ db, env });
    const id = zapiszZamowienie(db, KANAL, zamowienie, {});
    const karta = utworzKarte(db, { nazwa: 'Abażur lniany 30 cm', sku: 'PC-ABZ-30' });
    powiazProdukt(
      db,
      zapiszProduktSklepowy(db, {
        kanal: KANAL,
        produkt_id: OFERTA_Z_KARTA,
        wariant_id: '',
        nazwa: 'Abażur lniany 30 cm',
        odczytane_at: '2026-11-01T00:00:00.000Z',
      }),
      karta,
    );
    if (stany) przelaczStany(db, { wlacz: true, konto: { id: 1, login: 'operator' }, at: '2026-11-01T00:00:00.000Z' });
    const w = dodajZwrot(db, id, {
      data: '2026-11-28',
      kwota: '237.00',
      pozycje: pozycjeZwrotu ?? [
        { klucz_pozycji: KLUCZ_A, nazwa: 'Abażur lniany 30 cm', ilosc: 2, kwota: '158.00' },
        { klucz_pozycji: KLUCZ_B, nazwa: 'Klosz szklany mleczny', ilosc: 1, kwota: '79.00' },
      ],
    });
    const pobierz = () =>
      aplikacja.app.inject({ method: 'GET', url: `/zamowienia/${id}/zwrot`, headers: { authorization: basic } });
    const przyjmij = (body) =>
      aplikacja.app.inject({
        method: 'POST',
        url: `/zamowienia/${id}/zwroty/${w.id}/przyjecie`,
        headers: naglowki,
        payload: new URLSearchParams(body).toString(),
      });
    const przyjecia = () => db.prepare('SELECT * FROM zwroty_przyjecia ORDER BY id').all();
    const ruchy = () => db.prepare('SELECT * FROM ruchy_magazynowe ORDER BY id').all();
    await praca({ db, id, zwrotId: w.id, karta, pobierz, przyjmij, przyjecia, ruchy });
  } finally {
    await aplikacja?.app.close();
    db.close();
    rmSync(katalog, { recursive: true, force: true });
  }
}

// Pola formularza przyjęcia z HTML (ukryte, liczba, wybrana ocena), w kolejności dokumentu.
function polaPrzyjecia(html, akcja) {
  const od = html.indexOf(`action="${akcja}"`);
  expect(od).toBeGreaterThan(-1);
  const formularz = html.slice(od, html.indexOf('</form>', od));
  const body = new URLSearchParams();
  for (const m of formularz.matchAll(/<(input|select)\b([^>]*)>/g)) {
    const nazwa = m[2].match(/name="([^"]+)"/)?.[1];
    if (!nazwa) continue;
    if (m[1] === 'input') body.append(nazwa, m[2].match(/value="([^"]*)"/)?.[1] ?? '');
    else body.append(nazwa, 'do_sprzedazy');
  }
  return body;
}

const zdarzenie = (zwrotId, klucz, numer) => `${zwrotId}:${klucz}:${numer}`;

describe('przyjęcie zwróconego towaru — ekran', () => {
  it('stany wyłączone → bez przycisku „Przyjmij towar”, zapis odmówiony', () =>
    przypadek(
      async ({ id, zwrotId, pobierz, przyjmij, przyjecia, ruchy }) => {
        const r = await pobierz();
        expect(r.statusCode).toBe(200);
        expect(r.body).not.toContain('Przyjmij towar');
        expect(r.body).not.toContain(`/zamowienia/${id}/zwroty/${zwrotId}/przyjecie`);
        const p = await przyjmij({ klucz: KLUCZ_A, numer: '1', ilosc: '1', ocena: 'do_sprzedazy' });
        expect(p.statusCode).toBe(400);
        expect(przyjecia()).toEqual([]);
        expect(ruchy()).toEqual([]);
      },
      { stany: false },
    ));

  it('stany włączone → formularz z numerem kolejnym, pozycja bez karty opisana przy wierszu', () =>
    przypadek(async ({ id, zwrotId, pobierz }) => {
      const r = await pobierz();
      expect(r.statusCode).toBe(200);
      expect(r.body).toContain('Przyjmij towar');
      const pola = polaPrzyjecia(r.body, `/zamowienia/${id}/zwroty/${zwrotId}/przyjecie`);
      expect(r.body).toContain(`/zamowienia/${id}/zwroty/${zwrotId}/usun`);
      expect(pola.getAll('klucz')).toEqual([KLUCZ_A]);
      expect(pola.getAll('numer')).toEqual(['1']);
      expect(r.body).toContain('Pozycja bez karty produktu');
      expect(r.body).toContain('<option value="uszkodzone">Uszkodzone</option>');
    }));

  it('zwrot bez pozycji → bez formularza przyjęcia', () =>
    przypadek(
      async ({ pobierz }) => {
        const r = await pobierz();
        expect(r.statusCode).toBe(200);
        expect(r.body).not.toContain('Przyjmij towar');
      },
      { pozycjeZwrotu: [] },
    ));
});

describe('przyjęcie zwróconego towaru — zapis', () => {
  it('do sprzedaży → wiersz przyjęcia z ruchem „przyjecie” o kluczu zdarzenia; następny render ma numer 2', () =>
    przypadek(async ({ id, zwrotId, karta, pobierz, przyjmij, przyjecia, ruchy }) => {
      const pola = polaPrzyjecia((await pobierz()).body, `/zamowienia/${id}/zwroty/${zwrotId}/przyjecie`);
      pola.set('ilosc', '1');
      const r = await przyjmij(pola);
      expect(r.statusCode).toBe(302);
      const [p] = przyjecia();
      expect(p).toMatchObject({
        zwrot_id: zwrotId,
        klucz_pozycji: KLUCZ_A,
        ilosc: 1,
        ocena: 'do_sprzedazy',
        zdarzenie: zdarzenie(zwrotId, KLUCZ_A, 1),
        kto: 'operator',
      });
      const [ruch] = ruchy();
      expect(ruch).toMatchObject({
        karta_id: karta,
        ilosc: 1,
        rodzaj: 'przyjecie',
        klucz: `zwrot:${zdarzenie(zwrotId, KLUCZ_A, 1)}`,
      });
      expect(p.ruch_id).toBe(ruch.id);
      const ekran = (await pobierz()).body;
      const dalej = polaPrzyjecia(ekran, `/zamowienia/${id}/zwroty/${zwrotId}/przyjecie`);
      expect(dalej.getAll('numer')).toEqual(['2']);
      // Zwrotu z przyjętym towarem baza nie skasuje — ekran nie rysuje przycisku.
      expect(ekran).not.toContain(`/zamowienia/${id}/zwroty/${zwrotId}/usun`);
    }));

  it('uszkodzone → wiersz przyjęcia bez ruchu magazynowego', () =>
    przypadek(async ({ zwrotId, przyjmij, przyjecia, ruchy }) => {
      const r = await przyjmij({ klucz: KLUCZ_A, numer: '1', ilosc: '2', ocena: 'uszkodzone' });
      expect(r.statusCode).toBe(302);
      expect(przyjecia()).toMatchObject([{ zwrot_id: zwrotId, ilosc: 2, ocena: 'uszkodzone', ruch_id: null }]);
      expect(ruchy()).toEqual([]);
    }));

  it('dwuklik (ten sam numer z renderu) → drugi zapis odrzucony, jedno przyjęcie i jeden ruch', () =>
    przypadek(async ({ id, zwrotId, pobierz, przyjmij, przyjecia, ruchy }) => {
      const pola = polaPrzyjecia((await pobierz()).body, `/zamowienia/${id}/zwroty/${zwrotId}/przyjecie`);
      pola.set('ilosc', '1');
      expect((await przyjmij(pola)).statusCode).toBe(302);
      const drugi = await przyjmij(pola);
      expect(drugi.statusCode).toBe(400);
      expect(drugi.body).toContain('To przyjęcie jest już zapisane.');
      expect(przyjecia()).toHaveLength(1);
      expect(ruchy()).toHaveLength(1);
    }));

  it('ilość ponad zwrot pomniejszony o wcześniejsze przyjęcia → odmowa bez zapisu', () =>
    przypadek(async ({ przyjmij, przyjecia, ruchy }) => {
      expect((await przyjmij({ klucz: KLUCZ_A, numer: '1', ilosc: '3', ocena: 'do_sprzedazy' })).statusCode).toBe(400);
      expect(przyjecia()).toEqual([]);
      expect((await przyjmij({ klucz: KLUCZ_A, numer: '1', ilosc: '1', ocena: 'uszkodzone' })).statusCode).toBe(302);
      const r = await przyjmij({ klucz: KLUCZ_A, numer: '2', ilosc: '2', ocena: 'do_sprzedazy' });
      expect(r.statusCode).toBe(400);
      expect(przyjecia()).toHaveLength(1);
      expect(ruchy()).toEqual([]);
    }));

  it('ocena spoza listy → odmowa bez zapisu', () =>
    przypadek(async ({ przyjmij, przyjecia }) => {
      expect((await przyjmij({ klucz: KLUCZ_A, numer: '1', ilosc: '1', ocena: 'do_kosza' })).statusCode).toBe(400);
      expect(przyjecia()).toEqual([]);
    }));

  it('pozycja bez karty produktu → odmowa „Pozycja bez karty produktu”, cała partia bez zapisu', () =>
    przypadek(async ({ przyjmij, przyjecia, ruchy }) => {
      const body = new URLSearchParams();
      for (const [klucz, ocena] of [
        [KLUCZ_A, 'do_sprzedazy'],
        [KLUCZ_B, 'do_sprzedazy'],
      ]) {
        body.append('klucz', klucz);
        body.append('numer', '1');
        body.append('ilosc', '1');
        body.append('ocena', ocena);
      }
      const r = await przyjmij(body);
      expect(r.statusCode).toBe(400);
      expect(r.body).toContain('Pozycja bez karty produktu');
      expect(przyjecia()).toEqual([]);
      expect(ruchy()).toEqual([]);
    }));

  it('po przyjęciu zwrotu nie da się skasować', () =>
    przypadek(async ({ id, zwrotId, db, przyjmij }) => {
      expect((await przyjmij({ klucz: KLUCZ_A, numer: '1', ilosc: '1', ocena: 'uszkodzone' })).statusCode).toBe(302);
      const { usunZwrot } = await import('../../../src/oms/db/zwroty.js');
      expect(() => usunZwrot(db, id, zwrotId)).toThrow(/przyjęcie towaru/);
    }));
});
