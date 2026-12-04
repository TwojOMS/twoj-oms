import { expect, it, vi } from 'vitest';
import { zakresWstawienia } from '../../../src/public/wstawianie-odpowiedzi.js';

it('adres modułu wstawiania dziedziczy wersję zasobów skryptu Wiadomości', async () => {
  vi.stubGlobal('document', { querySelector: () => null });
  try {
    const { adresWstawiania } = await import('../../../src/public/wiadomosci.js');
    expect(adresWstawiania('https://oms.example/public/wiadomosci.js?v=abc')).toBe(
      'https://oms.example/public/wstawianie-odpowiedzi.js?v=abc',
    );
    expect(adresWstawiania('file:///x/src/public/wiadomosci.js')).toBe('file:///x/src/public/wstawianie-odpowiedzi.js');
  } finally {
    vi.unstubAllGlobals();
  }
});

it('dopasowuje wstawienie do końca odtworzonego szkicu bez ustawionego kursora', () => {
  expect(zakresWstawienia('Szkic:', 'OMS-AB', 0, 0, false)).toEqual({ od: 6, do: 6, tekst: 'OMS-AB' });
});

it('dodaje spację po słowie i zastępuje zaznaczenie', () => {
  expect(zakresWstawienia('Numerstary, proszę', 'OMS-AB', 5, 10, true)).toEqual({
    od: 5,
    do: 10,
    tekst: ' OMS-AB',
  });
  expect(zakresWstawienia('Numer: ', 'OMS-AB', 7, 7, true).tekst).toBe('OMS-AB');
});
