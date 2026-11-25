import { describe, expect, it, vi } from 'vitest';
import { createWooClient } from '../../../src/oms/woo/client.js';

const baza = 'https://sklep.example.test';
const odpowiedz = (status, dane, naglowki = {}) => ({
  status,
  ok: status >= 200 && status < 300,
  json: async () => dane,
  headers: { get: (nazwa) => naglowki[nazwa.toLowerCase()] ?? null },
});

function klient() {
  const fetchImpl = vi.fn();
  const woo = createWooClient({ baseUrl: baza, ck: 'ck', cs: 'cs', uprawnienia: 'odczyt', fetchImpl });
  return { woo, fetchImpl };
}

describe('odczyt katalogu Woo z uprawnieniami do odczytu', () => {
  it('pobiera produkt po identyfikatorze', async () => {
    const { woo, fetchImpl } = klient();
    const produkt = { id: 31, name: 'Lampa wisząca Orbis', sku: 'LAMPA-31' };
    fetchImpl.mockResolvedValue(odpowiedz(200, produkt));

    await expect(woo.pobierzProdukt(31)).resolves.toEqual(produkt);
    const [[adres, opcje]] = fetchImpl.mock.calls;
    expect(adres).toBe(`${baza}/wp-json/wc/v3/products/31`);
    expect(opcje.method ?? 'GET').toBe('GET');
  });

  it('pobiera wariant z adresu pod produktem', async () => {
    const { woo, fetchImpl } = klient();
    const wariant = { id: 47, sku: 'LAMPA-47' };
    fetchImpl.mockResolvedValue(odpowiedz(200, wariant));

    await expect(woo.pobierzWariant('31', 47)).resolves.toEqual(wariant);
    const [[adres, opcje]] = fetchImpl.mock.calls;
    expect(adres).toBe(`${baza}/wp-json/wc/v3/products/31/variations/47`);
    expect(opcje.method ?? 'GET').toBe('GET');
  });

  it('odrzuca błędny identyfikator produktu przed żądaniem', async () => {
    const { woo, fetchImpl } = klient();

    await expect(woo.pobierzProdukt(0)).rejects.toThrow(/Niepoprawny identyfikator/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('sprawdza oba identyfikatory wariantu przed żądaniem', async () => {
    const { woo, fetchImpl } = klient();

    await expect(woo.pobierzWariant(0, 47)).rejects.toThrow(/Niepoprawny identyfikator/);
    await expect(woo.pobierzWariant(31, '47/../5')).rejects.toThrow(/Niepoprawny identyfikator/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('pobiera wszystkie strony marek i zwraca identyfikatory oraz nazwy', async () => {
    const { woo, fetchImpl } = klient();
    const naglowki = { 'x-wp-totalpages': '2', 'x-wp-total': '2' };
    fetchImpl
      .mockResolvedValueOnce(odpowiedz(200, [{ id: 5, name: 'Lumenka', count: 12 }], naglowki))
      .mockResolvedValueOnce(odpowiedz(200, [{ id: 8, name: 'Półcień', count: 2 }], naglowki));

    await expect(woo.pobierzMarki()).resolves.toEqual([
      { id: 5, name: 'Lumenka' },
      { id: 8, name: 'Półcień' },
    ]);
    expect(fetchImpl.mock.calls.map(([adres, opcje]) => [new URL(adres).pathname, opcje.method ?? 'GET'])).toEqual([
      ['/wp-json/wc/v3/products/brands', 'GET'],
      ['/wp-json/wc/v3/products/brands', 'GET'],
    ]);
    expect(fetchImpl.mock.calls.map(([adres]) => new URL(adres).searchParams.get('page'))).toEqual(['1', '2']);
  });

  it('zwraca null przy 404 rest_no_route', async () => {
    const { woo, fetchImpl } = klient();
    fetchImpl.mockResolvedValue(odpowiedz(404, { code: 'rest_no_route', message: 'Brak trasy' }));

    await expect(woo.pobierzMarki()).resolves.toBeNull();
  });

  it.each([
    [404, 'rest_not_found'],
    [500, 'rest_no_route'],
  ])('przekazuje błąd listy marek HTTP %i z kodem %s', async (status, code) => {
    const { woo, fetchImpl } = klient();
    fetchImpl.mockResolvedValue(odpowiedz(status, { code, message: 'Błąd sklepu' }));

    await expect(woo.pobierzMarki()).rejects.toThrow(`Sklep odpowiedział ${status}: Błąd sklepu`);
  });
});
