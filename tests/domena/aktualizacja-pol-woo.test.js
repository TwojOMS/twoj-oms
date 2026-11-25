import { describe, expect, it } from 'vitest';
import { cialoPut, porownajPolaWoo } from '../../src/domena/aktualizacja-pol-woo.js';

const lumenka = { id: 11, name: 'Lumenka' };
const polcien = { id: 12, name: 'Półcień' };
const karta = {
  sku: 'LAM-030',
  marka: 'Lumenka',
  wysokosc_mm: 450,
  szerokosc_mm: 300,
  glebokosc_mm: 105,
  waga_g: 1200,
};
const produkt = {
  sku: '',
  brands: [polcien],
  dimensions: { length: '35', width: '25', height: '12' },
  weight: '0.85',
};
const jednostki = { wymiary: 'cm', waga: 'kg' };
const porownaj = (opcje) => porownajPolaWoo({ karta, produkt, jednostki, markiSklepu: [lumenka, polcien], ...opcje });
const pole = (nazwa, opcje) => porownaj(opcje).find((w) => w.pole === nazwa);

describe('porównanie pól Woo', () => {
  it('zwraca cztery różnice z wartościami PUT i tekstem do porównania', () => {
    expect(porownaj()).toHaveLength(4);
    expect(pole('sku')).toEqual({
      pole: 'sku',
      cel: 'produkt',
      wKanale: '',
      zKarty: 'LAM-030',
      stan: 'roznica',
      wartosc: { sku: 'LAM-030' },
    });
    expect(pole('marka')).toMatchObject({
      cel: 'produkt',
      wKanale: 'Półcień',
      zKarty: 'Lumenka',
      stan: 'roznica',
      wartosc: { brands: [{ id: 11 }] },
    });
    expect(pole('wymiary')).toMatchObject({
      wKanale: '35 × 25 × 12 cm',
      zKarty: '45 × 30 × 10.5 cm',
      stan: 'roznica',
      wartosc: { dimensions: { length: '45', width: '30', height: '10.5' } },
    });
    expect(pole('waga')).toMatchObject({
      wKanale: '0.85 kg',
      zKarty: '1.2 kg',
      stan: 'roznica',
      wartosc: { weight: '1.2' },
    });
  });

  it('rozpoznaje ten sam SKU bez względu na wielkość liter', () => {
    expect(pole('sku', { produkt: { ...produkt, sku: ' lam-030 ' } })).toMatchObject({ stan: 'bez_zmian' });
  });

  it('wymiary 30 i 30.0 porównuje liczbowo', () => {
    const wiersz = pole('wymiary', {
      produkt: { ...produkt, dimensions: { length: '45', width: '30.0', height: '10.5' } },
    });
    expect(wiersz.stan).toBe('bez_zmian');
    expect(wiersz).not.toHaveProperty('wartosc');
  });

  it('rozpoznaje tę samą wagę zapisaną z końcowym zerem', () => {
    expect(pole('waga', { produkt: { ...produkt, weight: '1.20' } })).toMatchObject({ stan: 'bez_zmian' });
  });

  it('dopasowuje markę bez względu na wielkość liter i spacje brzegowe', () => {
    const wpis = { ...lumenka, name: ' LuMeNkA ' };
    expect(
      pole('marka', {
        karta: { ...karta, marka: '  lumenka  ' },
        produkt: { ...produkt, brands: [wpis] },
        markiSklepu: [wpis],
      }),
    ).toMatchObject({ stan: 'bez_zmian' });
  });

  it('zastępuje wszystkie marki jedną, także gdy ta marka już należy do produktu', () => {
    expect(pole('marka', { produkt: { ...produkt, brands: [lumenka, polcien] } })).toMatchObject({
      stan: 'roznica',
      wartosc: { brands: [{ id: 11 }] },
    });
  });

  it('dla wariantu porównuje marki rodzica, a pozostałe pola czyta z wariantu', () => {
    const wiersze = porownaj({
      produkt: { ...produkt, brands: [lumenka] },
      rodzic: { ...produkt, sku: 'SKU-RODZICA', brands: [polcien], weight: '1.2' },
    });
    expect(wiersze.find((w) => w.pole === 'marka')).toMatchObject({
      cel: 'rodzic',
      wKanale: 'Półcień',
      stan: 'roznica',
      wartosc: { brands: [{ id: 11 }] },
    });
    expect(wiersze.filter((w) => w.pole !== 'marka')).toEqual(porownaj().filter((w) => w.pole !== 'marka'));
  });

  it('wstrzymuje markę wariantu, gdy brakuje odczytu rodzica', () => {
    expect(pole('marka', { produkt: { ...produkt, parent_id: 18 } })).toMatchObject({
      cel: 'rodzic',
      stan: 'wstrzymane',
      powod: expect.stringContaining('rodzica'),
    });
  });

  it.each([
    ['bez pasującej marki', [polcien]],
    ['bez taksonomii', null],
  ])('wstrzymuje markę w sklepie %s', (_opis, markiSklepu) => {
    const wiersz = pole('marka', { markiSklepu });
    expect(wiersz).toMatchObject({
      stan: 'wstrzymane',
      powod: 'sklep nie ma marki »Lumenka« — dodaj ją w WooCommerce',
    });
    expect(wiersz).not.toHaveProperty('wartosc');
  });

  it('pusta waga karty zachowuje wagę sklepu', () => {
    const wiersz = pole('waga', { karta: { ...karta, waga_g: null } });
    expect(wiersz).toMatchObject({
      wKanale: '0.85 kg',
      zKarty: '',
      stan: 'wstrzymane',
      powod: 'karta nie ma wartości',
    });
    expect(wiersz).not.toHaveProperty('wartosc');
    expect(cialoPut([wiersz])).toEqual({});
  });

  it('pusta karta zachowuje wszystkie wartości w sklepie', () => {
    const wiersze = porownaj({ karta: { sku: ' ', marka: ' ' }, produkt: { ...produkt, sku: 'LAM-030' } });
    expect(wiersze).toHaveLength(4);
    for (const wiersz of wiersze) {
      expect(wiersz).toMatchObject({ zKarty: '', stan: 'wstrzymane', powod: 'karta nie ma wartości' });
      expect(wiersz).not.toHaveProperty('wartosc');
    }
    expect(cialoPut(wiersze)).toEqual({});
  });

  it.each([
    ['mm', { length: '450', width: '300', height: '105' }],
    ['cm', { length: '45', width: '30', height: '10.5' }],
    ['m', { length: '0.45', width: '0.3', height: '0.105' }],
  ])('przelicza wymiary na %s', (wymiary, dimensions) => {
    expect(pole('wymiary', { jednostki: { ...jednostki, wymiary } })).toMatchObject({
      stan: 'roznica',
      wartosc: { dimensions },
    });
  });

  it('pozostawia głębokość sklepu, gdy na karcie są tylko szerokość i wysokość', () => {
    const bezGlebokosci = { ...karta, glebokosc_mm: null };
    expect(pole('wymiary', { karta: bezGlebokosci }).wartosc).toEqual({ dimensions: { length: '45', width: '30' } });
    expect(
      pole('wymiary', {
        karta: bezGlebokosci,
        produkt: { ...produkt, dimensions: { length: '45', width: '30', height: '12' } },
      }).stan,
    ).toBe('bez_zmian');
    expect(pole('wymiary', { karta: { ...karta, szerokosc_mm: null } })).toMatchObject({
      stan: 'wstrzymane',
      powod: 'karta nie ma wartości',
    });
  });

  it('wstrzymuje wymiary w jednostce in', () => {
    const wiersz = pole('wymiary', { jednostki: { ...jednostki, wymiary: 'in' } });
    expect(wiersz).toMatchObject({ stan: 'wstrzymane', powod: expect.stringContaining('„in”') });
    expect(wiersz).not.toHaveProperty('wartosc');
  });

  it('nie zakłada jednostek, gdy sklep ich nie podał', () => {
    const wiersze = porownaj({ jednostki: {} }).filter((w) => ['wymiary', 'waga'].includes(w.pole));
    expect(wiersze).toHaveLength(2);
    for (const wiersz of wiersze) {
      expect(wiersz).toMatchObject({ stan: 'wstrzymane', powod: expect.stringContaining('nieznana') });
      expect(wiersz).not.toHaveProperty('wartosc');
    }
  });

  it.each([
    [1200, 'g', '1200'],
    [1000, 'kg', '1'],
    [5, 'kg', '0.005'],
  ])('przelicza %i gramów przy jednostce sklepu %s', (waga_g, waga, weight) => {
    expect(pole('waga', { karta: { ...karta, waga_g }, jednostki: { ...jednostki, waga } })).toMatchObject({
      stan: 'roznica',
      wartosc: { weight },
    });
  });

  it.each(['lbs', 'oz'])('wstrzymuje wagę w jednostce %s', (waga) => {
    const wiersz = pole('waga', { jednostki: { ...jednostki, waga } });
    expect(wiersz).toMatchObject({ stan: 'wstrzymane', powod: expect.stringContaining(`„${waga}”`) });
    expect(wiersz).not.toHaveProperty('wartosc');
  });

  it('cudzy numer odczytany w Woo wstrzymuje cały zapis do produktu', () => {
    const wiersze = porownaj({ produkt: { ...produkt, sku: 'CUDZY-030' } });
    expect(wiersze).toHaveLength(4);
    for (const wiersz of wiersze) {
      expect(wiersz).toMatchObject({ stan: 'wstrzymane', powod: expect.stringContaining('CUDZY-030') });
      expect(wiersz).not.toHaveProperty('wartosc');
    }
    expect(cialoPut(wiersze)).toEqual({});
  });

  it('wstrzymuje wpisanie SKU, które według lustra ma już inny produkt w tym sklepie', () => {
    const wiersze = porownaj({ wlascicielSku: 'Lampa wisząca Orbis' });
    expect(wiersze.find((w) => w.pole === 'sku')).toMatchObject({
      stan: 'wstrzymane',
      powod: expect.stringContaining('Lampa wisząca Orbis'),
    });
    expect(cialoPut(wiersze)).toEqual({
      brands: [{ id: 11 }],
      dimensions: { length: '45', width: '30', height: '10.5' },
      weight: '1.2',
    });
  });

  it('składa PUT tylko z przekazanych różnic', () => {
    const bezZmian = pole('sku', { produkt: { ...produkt, sku: karta.sku } });
    const wstrzymany = pole('marka', { markiSklepu: null });
    expect(cialoPut([pole('marka'), pole('waga'), bezZmian, wstrzymany])).toEqual({
      brands: [{ id: 11 }],
      weight: '1.2',
    });
    expect(cialoPut([])).toEqual({});
  });
});
