import { describe, expect, it, vi } from 'vitest';
import { MAKS_ZNAKOW, dopasujRozmiar } from '../../../../src/moduly/api/mcp/przycinanie.js';

describe('dopasowanie rozmiaru wyniku', () => {
  const duzyWynik = { tekst: 'ą'.repeat(40_000) };

  it('zmniejsza limit ze 100 przez 50 do 25 i oddaje wynik z ostatnim kursorem', async () => {
    const wynik = { pozycje: ['Lampa ćma'], nastepny: 25 };
    const pobierz = vi.fn(async (ile) => (ile > 25 ? duzyWynik : wynik));

    await expect(dopasujRozmiar({ ile: 100, pobierz })).resolves.toStrictEqual({ wynik, ile: 25 });
    expect(pobierz.mock.calls).toStrictEqual([[100], [50], [25]]);
  });

  it('zaokrągla limit w dół i odrzuca wynik zbyt duży także przy limicie 1', async () => {
    const pobierz = vi.fn(async () => duzyWynik);

    await expect(dopasujRozmiar({ ile: 3, pobierz })).resolves.toStrictEqual({ zaDuzy: true });
    expect(pobierz.mock.calls).toStrictEqual([[3], [1]]);
  });

  it('przy limicie 1 i bez limitu wykonuje po jednej próbie', async () => {
    const pobierz = vi.fn(async () => duzyWynik);

    await expect(dopasujRozmiar({ ile: 1, pobierz })).resolves.toStrictEqual({ zaDuzy: true });
    await expect(dopasujRozmiar({ pobierz })).resolves.toStrictEqual({ zaDuzy: true });
    expect(pobierz.mock.calls).toStrictEqual([[1], [undefined]]);
  });

  it('przyjmuje pełną odpowiedź na granicy limitu i odrzuca przekroczenie o jeden znak', async () => {
    expect(MAKS_ZNAKOW).toBe(40_000);
    const dlugoscOdpowiedzi = (structuredContent) =>
      JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent })
        .length;
    const tekst = 'ą'.repeat((MAKS_ZNAKOW - dlugoscOdpowiedzi({ tekst: '"' })) / 2);
    const wynik = { tekst: `"${tekst}` };
    // Po dwóch serializacjach znak nowej linii zajmuje pięć znaków, a dwa „ą” zajmują cztery.
    const zaDuzyWynik = { tekst: `"\n${tekst.slice(2)}` };
    expect(dlugoscOdpowiedzi(wynik)).toBe(MAKS_ZNAKOW);
    expect(dlugoscOdpowiedzi(zaDuzyWynik)).toBe(MAKS_ZNAKOW + 1);

    await expect(dopasujRozmiar({ pobierz: async () => wynik })).resolves.toStrictEqual({ wynik, ile: undefined });
    await expect(dopasujRozmiar({ pobierz: async () => zaDuzyWynik })).resolves.toHaveProperty('zaDuzy', true);
  });
});
