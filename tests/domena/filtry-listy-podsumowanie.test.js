import { describe, it, expect } from 'vitest';
import { liczbaZamowien, zakresyDat, podsumowanieDat, polaWyboruFiltrow } from '../../src/domena/filtry-listy.js';

// Podpisy tokenów filtrów nad listą zamówień i liczba w podtytule ekranu.

describe('liczbaZamowien — odmiana liczebnika', () => {
  it.each([
    [1, '1 zamówienie'],
    [2, '2 zamówienia'],
    [4, '4 zamówienia'],
    [5, '5 zamówień'],
    [12, '12 zamówień'],
    [13, '13 zamówień'],
    [14, '14 zamówień'],
    [22, '22 zamówienia'],
    [25, '25 zamówień'],
    [112, '112 zamówień'],
    [0, '0 zamówień'],
  ])('%i → %s', (n, napis) => {
    expect(liczbaZamowien(n)).toBe(napis);
  });
});

describe('zakresyDat — skróty tokenu Data', () => {
  it('środek miesiąca', () => {
    expect(zakresyDat('2026-12-15')).toEqual([
      { etykieta: 'Dziś', od: '2026-12-15', do: '2026-12-15' },
      { etykieta: 'Ostatnie 7 dni', od: '2026-12-09', do: '2026-12-15' },
      { etykieta: 'Ten miesiąc', od: '2026-12-01', do: '2026-12-15' },
    ]);
  });

  it('siedem dni przez koniec lutego', () => {
    const [, tydzien, miesiac] = zakresyDat('2026-03-03');
    expect(tydzien).toMatchObject({ od: '2026-02-25', do: '2026-03-03' });
    expect(miesiac).toMatchObject({ od: '2026-03-01', do: '2026-03-03' });
  });

  it('siedem dni przez koniec roku', () => {
    const [dzis, tydzien, miesiac] = zakresyDat('2026-01-01');
    expect(dzis).toMatchObject({ od: '2026-01-01', do: '2026-01-01' });
    expect(tydzien).toMatchObject({ od: '2025-12-26', do: '2026-01-01' });
    expect(miesiac).toMatchObject({ od: '2026-01-01', do: '2026-01-01' });
  });

  it('dzień nie do odczytania → brak skrótów', () => {
    expect(zakresyDat(null)).toEqual([]);
    expect(zakresyDat('15.12.2026')).toEqual([]);
  });
});

describe('podsumowanieDat — napis w tokenie Data', () => {
  const dzis = '2026-12-15';
  it('brak obu dat → pusty napis', () => {
    expect(podsumowanieDat(null, null, dzis)).toBe('');
    expect(podsumowanieDat('', undefined, dzis)).toBe('');
  });
  it('zakres równy skrótowi → nazwa skrótu', () => {
    expect(podsumowanieDat('2026-12-15', '2026-12-15', dzis)).toBe('Dziś');
    expect(podsumowanieDat('2026-12-09', '2026-12-15', dzis)).toBe('Ostatnie 7 dni');
    expect(podsumowanieDat('2026-12-01', '2026-12-15', dzis)).toBe('Ten miesiąc');
  });
  it('zakres o dzień inny niż skrót → daty, nie nazwa skrótu', () => {
    expect(podsumowanieDat('2026-12-08', '2026-12-15', dzis)).toBe('8.12–15.12');
    expect(podsumowanieDat('2026-12-10', '2026-12-15', dzis)).toBe('10.12–15.12');
    expect(podsumowanieDat('2026-12-02', '2026-12-15', dzis)).toBe('2.12–15.12');
  });
  it('jeden dzień inny niż dziś → „D.MM”', () => {
    expect(podsumowanieDat('2026-12-05', '2026-12-05', dzis)).toBe('5.12');
  });
  it('oba końce → „D.MM–D.MM”', () => {
    expect(podsumowanieDat('2026-11-03', '2026-11-20', dzis)).toBe('3.11–20.11');
  });
  it('tylko od / tylko do', () => {
    expect(podsumowanieDat('2026-12-01', null, dzis)).toBe('od 1.12');
    expect(podsumowanieDat(null, '2026-12-14', dzis)).toBe('do 14.12');
  });
  it('data z innego roku niż dziś → z rokiem', () => {
    expect(podsumowanieDat('2025-12-26', '2026-01-01', '2026-01-01')).toBe('Ostatnie 7 dni');
    expect(podsumowanieDat('2025-12-20', '2026-01-02', dzis)).toBe('20.12.2025–2.01');
    expect(podsumowanieDat('2025-07-04', '2025-07-04', dzis)).toBe('4.07.2025');
    expect(podsumowanieDat('2025-07-04', null, dzis)).toBe('od 4.07.2025');
  });
});

describe('polaWyboruFiltrow — krótka nazwa tokenu i podsumowanie', () => {
  const wysylka = [
    { klucz: 'dpd', etykieta: 'DPD' },
    { klucz: 'inpost_paczkomat', etykieta: 'InPost Paczkomat' },
    { klucz: 'odbior_osobisty', etykieta: 'Odbiór osobisty' },
    { klucz: 'poczta', etykieta: 'Poczta Polska' },
    { klucz: 'kurier_x', etykieta: 'Kurier Xyz' },
  ];
  const pola = (filtry) => polaWyboruFiltrow(filtry, { wysylka });
  const wysylkaPole = (filtry) => pola(filtry).find((p) => p.nazwa === 'wysylka');

  it('krótkie nazwy tokenów w stałej kolejności', () => {
    expect(pola({}).map((p) => [p.nazwa, p.krotko])).toEqual([
      ['wysylka', 'Wysyłka'],
      ['platnosc', 'Płatność'],
      ['kanal', 'Kanał'],
      ['faktura', 'Faktura'],
    ]);
  });

  it('brak wyboru → pusty napis', () => {
    expect(wysylkaPole({}).podsumowanie).toBe('');
    expect(wysylkaPole({}).ileWybranych).toBe(0);
  });

  it('jedna wartość → jej nazwa', () => {
    expect(wysylkaPole({ wysylka: ['odbior_osobisty'] }).podsumowanie).toBe('Odbiór osobisty');
    const faktura = pola({ faktura: ['wystawiona'] }).find((p) => p.nazwa === 'faktura');
    expect(faktura.podsumowanie).toBe('Wystawiona');
  });

  it('dwie krótkie → złączone przecinkiem w kolejności opcji', () => {
    // „DPD, InPost Paczkomat” = 21 znaków.
    expect(wysylkaPole({ wysylka: ['inpost_paczkomat', 'dpd'] }).podsumowanie).toBe('DPD, InPost Paczkomat');
    // „Poczta Polska, Kurier Xyz” byłby 25 znaków; „DPD, Kurier Xyz” = 15.
    expect(wysylkaPole({ wysylka: ['dpd', 'kurier_x'] }).podsumowanie).toBe('DPD, Kurier Xyz');
  });

  it('dwie razem dokładnie 22 znaki → złączone; 23 znaki → liczba', () => {
    const opcje = [
      { klucz: 'a', etykieta: 'Abcdefghij' },
      { klucz: 'b', etykieta: 'Klmnopqrst' },
      { klucz: 'c', etykieta: 'Uvwxyzabcde' },
    ];
    const pole = (w) => polaWyboruFiltrow({ wysylka: w }, { wysylka: opcje })[0].podsumowanie;
    expect(pole(['a', 'b'])).toBe('Abcdefghij, Klmnopqrst');
    expect('Abcdefghij, Klmnopqrst').toHaveLength(22);
    expect(pole(['a', 'c'])).toBe('2 wybrane');
  });

  it('trzy → liczba, nawet krótkie', () => {
    const opcje = [
      { klucz: 'a', etykieta: 'A' },
      { klucz: 'b', etykieta: 'B' },
      { klucz: 'c', etykieta: 'C' },
    ];
    expect(polaWyboruFiltrow({ wysylka: ['a', 'b', 'c'] }, { wysylka: opcje })[0].podsumowanie).toBe('3 wybrane');
    expect(wysylkaPole({ wysylka: wysylka.map((o) => o.klucz) }).podsumowanie).toBe('5 wybranych');
  });
});
