import { tmpdir } from 'node:os';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { grosze } from '../../../src/domena/kwoty.js';
import { faktyDlaStatusu } from '../../../src/domena/status-reczny.js';
import type { UslugaZamowienZKarty } from '../../../src/moduly/zamowienia/modul.ts';
import { zbudujOms } from '../../../src/oms/bootstrap.ts';
import { dodajWplateReczna } from '../../../src/oms/db/platnosci.js';
import { pobierzZamowienie, zapiszFaktyStatusu } from '../../../src/oms/db/zamowienia.js';

const karta = {
  kartaId: 'IND/0001',
  kosztDostawyBrutto: '12.34',
  pozycje: [{ nazwa: 'Abażur', ilosc: 2, cena_brutto: '45.67' }],
};
const data = '2026-03-06T09:00:00.000Z';
const zlec = vi.fn((_ids: number[], _o: { kto: string }) => null);
const odeslijStatus = vi.fn(async (_id: number) => {});
let oms: Awaited<ReturnType<typeof zbudujOms>>;
let usluga: UslugaZamowienZKarty;
let zegar: Date;

beforeEach(async () => {
  zegar = new Date(data);
  zlec.mockClear();
  odeslijStatus.mockClear();
  oms = await zbudujOms({
    env: {
      OMS_USER: 'operator',
      OMS_PASS: 'atrapa',
      OMS_KANAL_INDYWIDUALNY: '1',
      OMS_PROFORMY_KATALOG: tmpdir(),
      OMS_ETYKIETY_KATALOG: tmpdir(),
    },
    teraz: () => zegar,
    nadpisania: { 'zamowienia.wysylkaStatusow': { zlec }, 'zamowienia.syncSklep': { odeslijStatus } },
  });
  usluga = oms.usluga<UslugaZamowienZKarty>('zamowienia', 'zamowieniaZKarty');
});

afterEach(async () => {
  await oms?.app.close();
  oms?.db.close();
});

function zalozKarte() {
  const wynik = usluga.zaloz(karta);
  expect(wynik).toMatchObject({ rodzaj: 'zalozone', numer: expect.stringMatching(/^R\/2026\/\d+$/) });
  if (wynik.rodzaj !== 'zalozone') throw new Error(wynik.powod);
  return wynik;
}

it('zapisuje ręczne zamówienie z pozycjami i zachowuje cenę oferty co do grosza', () => {
  const { id } = zalozKarte();
  const wiersz = oms.db
    .prepare('SELECT karta_id, sklep, indywidualne, kwota_brutto, koszt_dostawy_brutto FROM zamowienia WHERE id = ?')
    .get(id);
  expect(wiersz).toMatchObject({ karta_id: karta.kartaId, sklep: 'reczne', indywidualne: 1 });
  expect(grosze(wiersz?.kwota_brutto)).toBe(10368);
  expect(grosze(wiersz?.koszt_dostawy_brutto)).toBe(1234);
  const pozycje = oms.db.prepare('SELECT nazwa, ilosc, brutto_linii FROM pozycje WHERE zamowienie_id = ?').all(id);
  expect(pozycje).toMatchObject([{ nazwa: 'Abażur', ilosc: 2 }]);
  expect(grosze(pozycje[0]?.brutto_linii)).toBe(9134);
});

it('odmawia powtórnego założenia karty przed próbą zapisu i zwraca numer pierwszego zamówienia', () => {
  const probaZapisu = vi.fn(() => 0);
  oms.db.function('proba_zapisu_zamowienia', probaZapisu);
  oms.db.exec(`CREATE TEMP TRIGGER proba_zalozenia_karty BEFORE INSERT ON zamowienia
    BEGIN SELECT proba_zapisu_zamowienia(); END`);

  const { id, numer } = zalozKarte();
  expect(probaZapisu).toHaveBeenCalledTimes(1);
  const probaPonowienia = usluga.zaloz(karta);
  expect(probaZapisu).toHaveBeenCalledTimes(1);
  expect(probaPonowienia).toEqual({ rodzaj: 'powtorka', id, numer, powod: 'Zamówienie z tej karty już istnieje.' });
  expect(oms.db.prepare('SELECT id FROM zamowienia WHERE karta_id = ?').all(karta.kartaId)).toEqual([{ id }]);
});

it('zapisuje realizację jednokrotnie, przekazuje status do synchronizacji i rozpoznaje wysłanie', async () => {
  const { id, numer } = zalozKarte();
  expect(usluga.stanWysylki(id)).toEqual({ id, numer, wyslane: false, wyslaneAt: null, anulowane: false });

  const realizacja = await usluga.wRealizacji(id);
  expect(realizacja).toMatchObject({
    rodzaj: 'ustawione',
    id,
    numer,
    status: 'w_realizacji',
    wRealizacjiAt: data,
  });
  const wyslaneAt = '2026-03-07T09:00:00.000Z';
  zegar = new Date(wyslaneAt);
  expect(await usluga.wRealizacji(id)).toEqual(realizacja);
  expect(zlec.mock.calls).toEqual([
    [[id], { kto: 'automat' }],
    [[id], { kto: 'automat' }],
  ]);

  zapiszFaktyStatusu(oms.db, id, faktyDlaStatusu(pobierzZamowienie(oms.db, id), 'wyslane', { teraz: wyslaneAt }));
  expect(usluga.stanWysylki(id)).toEqual({ id, numer, wyslane: true, wyslaneAt, anulowane: false });
  expect(await usluga.wRealizacji(id)).toMatchObject({ rodzaj: 'odmowa', status: 'wyslane' });
  expect(usluga.stanWysylki(id)?.wyslaneAt).toBe(wyslaneAt);
  expect(zlec).toHaveBeenCalledTimes(2);
  // Kanał dostaje status z kolejki w tle, nigdy w trakcie akceptacji.
  expect(odeslijStatus).not.toHaveBeenCalled();
});

it('czyta wpłaty po karcie i po numerze w sklepie oraz wylicza datę pokrycia pełnej kwoty', () => {
  const { id, numer } = zalozKarte();
  expect(usluga.poKarcie(karta.kartaId)).toMatchObject({ id, numer, oplaconeAt: null, platnosci: [] });

  const dataCzesciowej = '2026-03-05';
  const dataPelnej = '2026-03-06';
  dodajWplateReczna(oms.db, id, { kwota: '100.00', data: dataCzesciowej });
  expect(usluga.poKarcie(karta.kartaId)).toMatchObject({ oplaconeAt: null, platnosci: [{ kwota: '100.00' }] });
  dodajWplateReczna(oms.db, id, { kwota: '3.68', data: dataPelnej });

  const poKarcie = usluga.poKarcie(karta.kartaId);
  expect(poKarcie).toMatchObject({
    id,
    numer,
    oplaconeAt: dataPelnej,
    platnosci: [
      { kwota: '100.00', data: dataCzesciowej, zrodlo: 'reczna' },
      { kwota: '3.68', data: dataPelnej, zrodlo: 'reczna' },
    ],
  });
  expect(usluga.poNumerze(numer, 'reczne')).toEqual({ rodzaj: 'znalezione', zamowienie: poKarcie });
  expect(usluga.poNumerze(numer, 'inny-sklep')).toEqual({ rodzaj: 'brak' });
});
