import { expect, it } from 'vitest';
import {
  pozycjaProduktu,
  pozycjaSprzedazy,
  pozycjaStanu,
  pozycjaStatusu,
  pozycjaZamowienia,
  szczegolyProduktu,
  szczegolyZamowienia,
} from '../../../../src/moduly/api/mcp/wyniki.js';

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
const nadmiar = {
  klient: { imie, email, telefon },
  dostawa: { adres: { ulica, telefon }, punkt: ulica, punktOpis: imie },
  faktura: { nip },
  punkt: ulica,
  punktOpis: imie,
  telefon,
  uwagi,
  surowe_json: surowe,
  dodatkowe: znaczniki,
};

const data = '2025-01-10T12:00:00.000Z';
const zamowienie = {
  id: 7,
  numer: 'Z-7',
  kanal: 'sklep-demo',
  status: 'nowe',
  utworzone_at: data,
  suma_gr: 0,
  waluta: 'PLN',
};
const pozycja = { nazwa: 'Lampa ćma', sku: 'L-CMA', ilosc: 2, cena_brutto_gr: 5400, stawka_vat: '23' };
const dostawa = { metoda: 'kurier' };
const platnosc = { metoda: 'przelew', oplacone: false };
const produkt = {
  id: 3,
  sku: 'L-CMA',
  nazwa: 'Lampa ćma',
  ean: null,
  cena_gr: 5400,
  stawka_vat: '23',
  kategoria: 'Oświetlenie',
  wycofana: false,
};
const wymiary = { szerokosc_mm: 250, wysokosc_mm: 300, glebokosc_mm: null };
const oferta = {
  kanal: 'sklep-demo',
  id_w_sklepie: '30',
  nazwa: 'Lampa ćma',
  cena_gr: 5500,
  dostepna_w_sklepie: false,
  zdjecia: ['https://sklep.przyklad.test/lampa.jpg'],
};
const pelnyProdukt = {
  ...produkt,
  opis: 'Lniany abażur',
  wymiary,
  waga_g: 890,
  utworzony_at: data,
  zmieniony_at: data,
  w_sklepach: [oferta],
};
const stan = { karta_id: 3, sku: 'L-CMA', stan: 0, od: data };
const sprzedaz = {
  numer: 'Z-7',
  kanal: 'sklep-demo',
  kwotaBrutto: '108.00',
  waluta: 'EUR',
  dataZlozenia: '2025-01-10 13:00:00',
  dzien: '2025-01-10',
};
const status = { klucz: 'nowe', nazwa: 'Nowe', wlasny: false };

it.each([
  [pozycjaZamowienia, { ...nadmiar, ...zamowienie, oplacone: false }, { ...zamowienie, oplacone: false }],
  [pozycjaProduktu, { ...nadmiar, ...pelnyProdukt }, produkt],
  [
    szczegolyProduktu,
    {
      ...nadmiar,
      ...pelnyProdukt,
      wymiary: { ...nadmiar, ...wymiary },
      w_sklepach: [{ ...nadmiar, ...oferta }],
    },
    pelnyProdukt,
  ],
  [pozycjaStanu, { ...nadmiar, ...stan }, stan],
  [pozycjaSprzedazy, { ...nadmiar, ...sprzedaz }, sprzedaz],
  [pozycjaStatusu, { ...nadmiar, ...status }, status],
])('$0 pomija znaczniki danych osobowych i zachowuje dozwolone pola', (mapuj, wejscie, oczekiwany) => {
  const wynik = mapuj(wejscie);
  const json = JSON.stringify(wynik);
  for (const znacznik of znaczniki) expect(json).not.toContain(znacznik);
  expect(wynik).toStrictEqual(oczekiwany);
});

it('szczegóły zamówienia pomijają znaczniki danych osobowych także w zagnieżdżonych polach', () => {
  const wynik = szczegolyZamowienia(
    {
      ...nadmiar,
      ...zamowienie,
      pozycje: [{ ...nadmiar, ...pozycja }],
      dostawa: { ...nadmiar.dostawa, ...dostawa },
      platnosc: { ...nadmiar, ...platnosc },
      faktura: { ...nadmiar.faktura, chce: true },
    },
    { ...nadmiar, wyslane: true, wyslaneAt: data, anulowane: false },
  );

  const json = JSON.stringify(wynik);
  for (const znacznik of znaczniki) expect(json).not.toContain(znacznik);
  expect(wynik).toStrictEqual({
    ...zamowienie,
    pozycje: [pozycja],
    dostawa,
    platnosc,
    faktura_chce: true,
    wysylka: { wyslane: true, wyslane_at: data, anulowane: false },
  });
});

it.each([
  [pozycjaZamowienia, { ...zamowienie, oplacone: false }],
  [pozycjaProduktu, produkt],
  [pozycjaStanu, stan],
  [pozycjaSprzedazy, sprzedaz],
  [pozycjaStatusu, status],
])('$0 zachowuje klucze z null przy brakujących polach', (mapuj, komplet) => {
  expect(mapuj({})).toStrictEqual(Object.fromEntries(Object.keys(komplet).map((klucz) => [klucz, null])));
});

it('szczegóły zamówienia zachowują klucze brakujących pól i domyślnie zwracają brak wysyłki', () => {
  expect(szczegolyZamowienia({})).toStrictEqual({
    id: null,
    numer: null,
    kanal: null,
    status: null,
    utworzone_at: null,
    suma_gr: null,
    waluta: null,
    pozycje: null,
    dostawa: null,
    platnosc: null,
    faktura_chce: false,
    wysylka: { wyslane: false, wyslane_at: null, anulowane: false },
  });
  expect(szczegolyZamowienia({ pozycje: [{}] }).pozycje).toStrictEqual([
    { nazwa: null, sku: null, ilosc: null, cena_brutto_gr: null, stawka_vat: null },
  ]);
  const zagniezdzone = szczegolyZamowienia({ dostawa: {}, platnosc: {} }, {});
  expect(zagniezdzone.dostawa).toStrictEqual({ metoda: null });
  expect(zagniezdzone.platnosc).toStrictEqual({ metoda: null, oplacone: null });
  expect(zagniezdzone.wysylka).toStrictEqual({ wyslane: null, wyslane_at: null, anulowane: null });
});

it('szczegóły produktu zachowują klucze brakujących pól i odróżniają brak listy ofert od pustej listy', () => {
  expect(szczegolyProduktu({})).toStrictEqual({
    ...Object.fromEntries(Object.keys(produkt).map((klucz) => [klucz, null])),
    opis: null,
    wymiary: null,
    waga_g: null,
    utworzony_at: null,
    zmieniony_at: null,
    w_sklepach: null,
  });
  expect(szczegolyProduktu({ wymiary: {} }).wymiary).toStrictEqual({
    szerokosc_mm: null,
    wysokosc_mm: null,
    glebokosc_mm: null,
  });
  expect(szczegolyProduktu({ w_sklepach: [] }).w_sklepach).toStrictEqual([]);
  expect(szczegolyProduktu({ w_sklepach: [{}] }).w_sklepach).toStrictEqual([
    { kanal: null, id_w_sklepie: null, nazwa: null, cena_gr: null, dostepna_w_sklepie: null, zdjecia: null },
  ]);
});
