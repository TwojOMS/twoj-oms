import { createHash, createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createPodgladyPodpisane, OdmowaPodgladu } from '../../../src/moduly/magazyn/services/podglad-podpisany.js';

const CZAS_PODGLADU = 30 * 60_000;
const POCZATEK = Date.UTC(2025, 0, 1);
const SEKRET_TESTOWY = Buffer.from('klucz testowy podglądu');
const WIERSZE = [
  { klucz: 'marka', doWyboru: true, zKarty: 'Lumenka' },
  { klucz: 'waga', doWyboru: false },
];

function przygotuj(opcje) {
  let czas = POCZATEK;
  const usluga = createPodgladyPodpisane({ teraz: () => czas, sekret: SEKRET_TESTOWY, ...opcje });
  const podpis = usluga.zapamietaj('anna', WIERSZE, { kartaIds: [1] });
  return { ...usluga, podpis, przesunCzas: (ms) => (czas += ms) };
}

describe('podpisany podgląd', () => {
  it('wiąże podpis z loginem, identyfikatorem, skrótem wierszy i czasem', () => {
    const { podpis, sprawdz } = przygotuj();
    expect(podpis).toMatch(/^[0-9a-f]{32}\.\d+\.[0-9a-f]{64}$/);
    const [id, czas, mac] = podpis.split('.');
    const skrot = createHash('sha256').update(JSON.stringify(WIERSZE)).digest('hex');
    const oczekiwany = createHmac('sha256', SEKRET_TESTOWY)
      .update(JSON.stringify(['anna', id, skrot, POCZATEK]))
      .digest('hex');
    expect(Number(czas)).toBe(POCZATEK);
    expect(mac).toBe(oczekiwany);
    expect(sprawdz('anna', podpis)).toMatchObject({ id, p: { wiersze: WIERSZE, kartaIds: [1] } });
  });

  it('odrzuca podpis wystawiony dla innego loginu', () => {
    const { podpis, sprawdz } = przygotuj();
    expect(() => sprawdz('bartek', podpis)).toThrow(
      expect.objectContaining({ kod: 'podpis', message: 'Niepoprawny podpis podglądu — otwórz go ponownie' }),
    );
  });

  it('odrzuca podrobiony podpis', () => {
    const { podpis, sprawdz } = przygotuj();
    const podrobiony = `${podpis.slice(0, -1)}${podpis.endsWith('0') ? '1' : '0'}`;
    expect(() => sprawdz('anna', podrobiony)).toThrow(OdmowaPodgladu);
    expect(() => sprawdz('anna', podrobiony)).toThrow(expect.objectContaining({ kod: 'podpis' }));
  });

  it('przyjmuje podpis dokładnie po 30 minutach i odrzuca go milisekundę później', () => {
    const { podpis, sprawdz, przesunCzas } = przygotuj();
    przesunCzas(CZAS_PODGLADU);
    expect(sprawdz('anna', podpis).p.wiersze).toEqual(WIERSZE);
    przesunCzas(1);
    expect(() => sprawdz('anna', podpis)).toThrow(
      expect.objectContaining({ kod: 'wygasl', message: 'Podgląd wygasł — otwórz go ponownie' }),
    );
  });

  it('przyjmuje klucze wierszy do wyboru i usuwa powtórzenia', () => {
    const { podpis, sprawdz, wybierz } = przygotuj();
    const { p } = sprawdz('anna', podpis);
    expect(wybierz(p, ['marka', 'marka'])).toEqual([WIERSZE[0]]);
  });

  it.each([
    ['nieznany klucz', ['marka', 'obcy']],
    ['wiersz niedostępny do wyboru', ['marka', 'waga']],
    ['pusty wybór', []],
  ])('odrzuca wybór, gdy zawiera %s', (_opis, klucze) => {
    const { podpis, sprawdz, wybierz } = przygotuj();
    const { p } = sprawdz('anna', podpis);
    expect(() => wybierz(p, klucze)).toThrow(
      expect.objectContaining({ kod: 'wybor', message: 'Zaznacz wiersze z tego podglądu' }),
    );
  });

  it('blokuje równoległe zatwierdzenie tego samego podglądu i zwalnia blokadę po błędzie', async () => {
    const { podpis, sprawdz, naRaz } = przygotuj();
    const { id } = sprawdz('anna', podpis);
    const { promise, reject } = Promise.withResolvers();
    const pierwsze = naRaz(id, () => promise);
    await expect(naRaz(id, async () => 'powtórka')).rejects.toMatchObject({
      kod: 'trwa',
      message: 'Ten podgląd jest już zatwierdzany — poczekaj na wynik',
    });
    await expect(naRaz('inny podgląd', async () => 'ok')).resolves.toBe('ok');
    const sprawdzBlad = expect(pierwsze).rejects.toThrow('błąd zapisu');
    reject(new Error('błąd zapisu'));
    await sprawdzBlad;
    await expect(naRaz(id, async () => 'ok')).resolves.toBe('ok');
  });

  it('usuwa najstarszy podgląd po przekroczeniu limitu maks', () => {
    const { podpis, sprawdz, zapamietaj } = przygotuj({ maks: 2 });
    const drugi = zapamietaj('anna', WIERSZE);
    expect(sprawdz('anna', podpis).p.wiersze).toEqual(WIERSZE);
    const trzeci = zapamietaj('anna', WIERSZE);
    expect(() => sprawdz('anna', podpis)).toThrow(expect.objectContaining({ kod: 'podpis' }));
    expect(sprawdz('anna', drugi).p.wiersze).toEqual(WIERSZE);
    expect(sprawdz('anna', trzeci).p.wiersze).toEqual(WIERSZE);
  });
});
