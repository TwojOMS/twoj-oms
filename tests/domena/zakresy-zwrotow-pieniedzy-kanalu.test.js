import { describe, it, expect } from 'vitest';
import {
  WYMAGANE_UPRAWNIENIA,
  UPRAWNIENIA_OFERT,
  UPRAWNIENIA_ZWROTOW_PIENIEDZY,
  brakujaceUprawnienia,
  maZgodeNaOferty,
  maZgodeNaZwrotyPieniedzy,
  brakZgodyNaZwrotyPieniedzy,
} from '../../src/domena/uprawnienia-kanalu.js';
import { UPRAWNIENIA_NOWEGO_POLACZENIA } from '../../src/oms/allegro/oauth-code.ts';
import { stanKanalu, stanyKanalowZKolizjami, kanalyWymagajaceUwagi } from '../../src/domena/kanal-stan.js';

// Zakresy zwrotów pieniędzy są opcjonalne, jak zakresy ofert. Konto bez nich działa jak dziś;
// wiązanie otwiera się tylko na żądanie (aplikacja je ma i ktoś kliknął „Chcę zwracać pieniądze”).

const jwt = (scope) => ['naglowek', Buffer.from(JSON.stringify({ scope })).toString('base64url'), 'podpis'].join('.');
const [ODCZYT, ZAPIS] = ['allegro:api:payments:read', 'allegro:api:payments:write'];

describe('zakresy zwrotów pieniędzy', () => {
  it('lista to dokładnie odczyt i zapis płatności, zamrożona', () => {
    expect(UPRAWNIENIA_ZWROTOW_PIENIEDZY).toEqual([ODCZYT, ZAPIS]);
    expect(Object.isFrozen(UPRAWNIENIA_ZWROTOW_PIENIEDZY)).toBe(true);
  });

  it('nie są wymagane ani w nowym połączeniu, nie mieszają się z ofertami', () => {
    for (const u of UPRAWNIENIA_ZWROTOW_PIENIEDZY) {
      expect(WYMAGANE_UPRAWNIENIA).not.toContain(u);
      expect(UPRAWNIENIA_NOWEGO_POLACZENIA).not.toContain(u);
      expect(UPRAWNIENIA_OFERT).not.toContain(u);
    }
    expect(UPRAWNIENIA_NOWEGO_POLACZENIA).toHaveLength(8);
  });

  it('zgoda wymaga OBU zakresów; każdy z osobna to brak zgody', () => {
    expect(maZgodeNaZwrotyPieniedzy(jwt([...WYMAGANE_UPRAWNIENIA, ODCZYT, ZAPIS]))).toBe(true);
    expect(maZgodeNaZwrotyPieniedzy(jwt([...WYMAGANE_UPRAWNIENIA, ODCZYT]))).toBe(false);
    expect(maZgodeNaZwrotyPieniedzy(jwt([...WYMAGANE_UPRAWNIENIA, ZAPIS]))).toBe(false);
    expect(brakZgodyNaZwrotyPieniedzy(jwt([...WYMAGANE_UPRAWNIENIA, ZAPIS]))).toBe(true);
    expect(brakZgodyNaZwrotyPieniedzy(jwt([...WYMAGANE_UPRAWNIENIA, ODCZYT]))).toBe(true);
    expect(brakZgodyNaZwrotyPieniedzy(jwt([...WYMAGANE_UPRAWNIENIA, ODCZYT, ZAPIS]))).toBe(false);
  });

  it('konto bez zakresów zwrotów jest kompletne, a zgoda na oferty ich nie zastępuje', () => {
    const t = jwt([...UPRAWNIENIA_NOWEGO_POLACZENIA, ...UPRAWNIENIA_OFERT]);
    expect(brakujaceUprawnienia(t)).toEqual([]);
    expect(maZgodeNaOferty(t)).toBe(true);
    expect(maZgodeNaZwrotyPieniedzy(t)).toBe(false);
    expect(brakZgodyNaZwrotyPieniedzy(t)).toBe(true);
  });

  it('nieczytelny token: brak zgody, ale nie „wiadomo, że brak” — bez wyjątku', () => {
    for (const t of [null, undefined, 'bez-kropek', jwt('napis')]) {
      expect(maZgodeNaZwrotyPieniedzy(t)).toBe(false);
      expect(brakZgodyNaZwrotyPieniedzy(t)).toBe(false);
    }
  });
});

const zdrowy = (n = {}) => ({
  kanal: 'allegro_polcien',
  polaczony: true,
  zostaloDni: 89,
  refreshWygasaAt: '2027-02-10T06:00:00.000Z',
  ostatniBlad: null,
  brakujaceUprawnienia: [],
  kontoAllegro: '41000001',
  ...n,
});
const komplet = { brakZwrotowPieniedzy: true, aplikacjaMaZwrotyPieniedzy: true, chceZwrotowPieniedzy: true };

describe('ponowna zgoda na zwroty pieniędzy w stanie kanału', () => {
  it('zdrowe konto, aplikacja ma zakresy, kliknięto → wolno wiązać, kanał dalej zdrowy', () => {
    const s = stanKanalu(zdrowy(komplet));
    expect(s.wolnoWiazac).toBe(true);
    expect(s.zgodaZwrotowPieniedzyOtwarta).toBe(true);
    expect(s.zgodaOfertOtwarta).toBe(false);
    expect(s).toMatchObject({ zyje: true, pilne: false, uprzedzenie: false });
    expect(s.powod).toBe('Kanał allegro_polcien: konto działa — ponowna zgoda doda zwroty pieniędzy.');
  });

  it('każdy z trzech warunków osobno jest konieczny', () => {
    for (const brak of Object.keys(komplet)) {
      const s = stanKanalu(zdrowy({ ...komplet, [brak]: false }));
      expect(s.wolnoWiazac, brak).toBe(false);
      expect(s.zgodaZwrotowPieniedzyOtwarta, brak).toBe(false);
      expect(s.powod, brak).toBeNull();
    }
  });

  it('flagi ofert nie otwierają zwrotów i odwrotnie; obie naraz w jednym powodzie', () => {
    const oferty = { brakOfert: true, aplikacjaMaOferty: true, chceOfert: true };
    expect(stanKanalu(zdrowy(oferty)).zgodaZwrotowPieniedzyOtwarta).toBe(false);
    expect(stanKanalu(zdrowy(komplet)).zgodaOfertOtwarta).toBe(false);
    expect(stanKanalu(zdrowy({ ...oferty, ...komplet })).powod).toBe(
      'Kanał allegro_polcien: konto działa — ponowna zgoda doda wystawianie ofert i zwroty pieniędzy.',
    );
  });

  it('termin ma pierwszeństwo w powodzie; pasek spraw nie widzi zgody na żądanie', () => {
    expect(stanKanalu(zdrowy({ ...komplet, zostaloDni: 3 })).powod).toMatch(/wygasa/);
    const lista = stanyKanalowZKolizjami([
      zdrowy(komplet),
      zdrowy({ kanal: 'allegro_drugi', kontoAllegro: '41000002', ...komplet, chceZwrotowPieniedzy: false }),
    ]);
    expect(lista.map((s) => s.wolnoWiazac)).toEqual([true, false]);
    expect(kanalyWymagajaceUwagi(lista)).toEqual([]);
  });
});
