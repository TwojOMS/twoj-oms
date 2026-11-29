import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dopiszDoDziennikaApi, usunKluczApi, zalozKluczApi } from '../../../../src/core/bezpieczenstwo/klucze-api.js';
import { ostatnieWywolaniaMcp, WYNIKI_MCP, zapiszWywolanieMcp } from '../../../../src/moduly/api/mcp/dziennik.js';
import { modulApi } from '../../../../src/moduly/api/modul.ts';
import { modulRdzen } from '../../../../src/moduly/rdzen/modul.ts';
import { openOmsDb } from '../../../../src/oms/db/db.ts';

const TERAZ = new Date('2026-11-29T12:00:00.000Z');
const dniTemu = (dni) => new Date(TERAZ.getTime() - dni * 86_400_000).toISOString();
const wpis = {
  kluczId: null,
  at: dniTemu(0),
  narzedzie: 'zamowienia_lista',
  wynik: 'OK',
  czasMs: 12,
  pozycji: 3,
  parametry: ['numer'],
};

let db;
beforeEach(() => {
  db = openOmsDb(':memory:', { moduly: [modulRdzen, modulApi] });
});
afterEach(() => db.close());

describe('dziennik MCP', () => {
  it('zapisuje metadane i wyłącznie poprawne nazwy parametrów', () => {
    const znacznik = 'ZNACZNIK-ARG';
    zapiszWywolanieMcp(db, {
      ...wpis,
      parametry: ['numer', znacznik, 17, { numer: znacznik }, 'a'.repeat(41), '', 'numer\n', 'pozycja_od'],
      argumenty: { numer: znacznik },
      trescWyniku: znacznik,
    });

    const wiersze = db.prepare('SELECT * FROM mcp_dziennik').all();
    expect(wiersze).toHaveLength(1);
    expect(JSON.stringify(wiersze)).not.toContain(znacznik);
    expect(wiersze[0]).toEqual({
      id: expect.any(Number),
      klucz_id: null,
      at: wpis.at,
      narzedzie: wpis.narzedzie,
      wynik: wpis.wynik,
      czas_ms: wpis.czasMs,
      pozycji: wpis.pozycji,
      parametry: '["numer","pozycja_od"]',
    });
    expect(WYNIKI_MCP).toEqual(['OK', 'BLAD_ARGUMENTU', 'BLAD', 'ZA_DUZY']);
  });

  it('czyta 50 najnowszych wywołań z nazwą klucza, także po jego usunięciu', () => {
    const nazwa = 'Klucz testowy';
    const { id } = zalozKluczApi(db, { nazwa, zakresy: ['druk'], kontoId: null, teraz: dniTemu(52) });
    for (let dni = 0; dni <= 50; dni++) {
      zapiszWywolanieMcp(db, { ...wpis, kluczId: id, at: dniTemu(dni), pozycji: null });
    }

    const ostatnie = ostatnieWywolaniaMcp(db, {});
    expect(ostatnie.map(({ at }) => at)).toEqual(Array.from({ length: 50 }, (_, dni) => dniTemu(dni)));
    expect(ostatnie[0]).toEqual({
      at: wpis.at,
      klucz_nazwa: nazwa,
      narzedzie: wpis.narzedzie,
      wynik: wpis.wynik,
      czas_ms: wpis.czasMs,
      pozycji: null,
    });
    expect(ostatnieWywolaniaMcp(db, { ile: 2 })).toEqual(ostatnie.slice(0, 2));

    expect(usunKluczApi(db, id, wpis.at)).toBe(true);
    expect(ostatnieWywolaniaMcp(db, { ile: 1 })).toEqual([{ ...ostatnie[0], klucz_nazwa: null }]);
  });
});

describe('zegar dzienników API i MCP', () => {
  async function przebiegZegara(log) {
    const { zegary } = modulApi.zbuduj({ db, teraz: () => TERAZ, log });
    await zegary.find(({ nazwa }) => nazwa === 'api-dziennik').przebieg();
  }

  beforeEach(() => {
    for (const dni of [91, 90, 89]) {
      const at = dniTemu(dni);
      zapiszWywolanieMcp(db, { ...wpis, at });
      dopiszDoDziennikaApi(db, { at, metoda: 'GET', sciezka: '/api/v1/ja', status: 401 });
    }
  });

  it('usuwa wpisy starsze niż 90 dni w obu dziennikach', async () => {
    const log = vi.fn();
    await przebiegZegara(log);
    expect(log).not.toHaveBeenCalled();
    expect(db.prepare('SELECT at FROM mcp_dziennik ORDER BY at').all()).toEqual([
      { at: dniTemu(90) },
      { at: dniTemu(89) },
    ]);
    expect(db.prepare('SELECT at FROM klucze_api_dziennik ORDER BY at').all()).toEqual([
      { at: dniTemu(90) },
      { at: dniTemu(89) },
    ]);
  });

  it('sprząta dziennik MCP także po błędzie sprzątania dziennika API', async () => {
    db.exec(`CREATE TRIGGER blad_sprzatania BEFORE DELETE ON klucze_api_dziennik
      BEGIN SELECT RAISE(FAIL, 'błąd testowy'); END`);
    const log = vi.fn();
    await przebiegZegara(log);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('błąd testowy'));
    expect(ostatnieWywolaniaMcp(db, {}).map(({ at }) => at)).toEqual([dniTemu(89), dniTemu(90)]);
  });
});
