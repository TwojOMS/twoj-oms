import { describe, expect, it } from 'vitest';
import {
  KODY_RPC,
  WERSJA_DOMYSLNA,
  WERSJE_MCP,
  acceptDopuszczaJson,
  bladRpc,
  originDozwolony,
  rozbierzWiadomosc,
  wybierzWersje,
  wynikRpc,
} from '../../../../src/moduly/api/mcp/protokol.js';

describe('wersje MCP', () => {
  it('zachowuje obsługiwane wersje, a dla starszej zwraca domyślną', () => {
    const wersje = ['2025-11-25', '2025-06-18', '2025-03-26'];
    expect(WERSJE_MCP).toEqual(wersje);
    expect(WERSJA_DOMYSLNA).toBe('2025-11-25');
    for (const wersja of wersje) expect(wybierzWersje(wersja)).toBe(wersja);
    expect(wybierzWersje('2024-11-05')).toBe(WERSJA_DOMYSLNA);
  });
});

describe('JSON-RPC', () => {
  it('rozróżnia tablicę, powiadomienie i zadanie z pustymi parametrami', () => {
    expect(rozbierzWiadomosc([])).toStrictEqual({ rodzaj: 'tablica' });
    expect(rozbierzWiadomosc({ jsonrpc: '2.0', method: 'notifications/initialized' })).toStrictEqual({
      rodzaj: 'powiadomienie',
      metoda: 'notifications/initialized',
    });
    expect(rozbierzWiadomosc({ jsonrpc: '2.0', method: 'ping', id: 0 })).toStrictEqual({
      rodzaj: 'zadanie',
      id: 0,
      metoda: 'ping',
      params: {},
    });
  });

  it.each([[{}], [null], [12], ['tekst'], [false], [[]]])('przekazuje params bez zmian (%j)', (params) => {
    expect(rozbierzWiadomosc({ jsonrpc: '2.0', method: 'tools/call', id: 'a', params })).toStrictEqual({
      rodzaj: 'zadanie',
      id: 'a',
      metoda: 'tools/call',
      params,
    });
  });

  it.each([
    [null, null],
    [true, null],
    [{ method: 'ping', id: 0 }, 0],
    [{ jsonrpc: '1.0', method: 'ping', id: 'a' }, 'a'],
    [{ jsonrpc: '2.0', id: 2 }, 2],
    [{ jsonrpc: '2.0', method: 1 }, null],
    [{ jsonrpc: '2.0', method: 'ping', id: null }, null],
    [{ jsonrpc: '2.0', method: 'ping', id: {} }, null],
    [{ jsonrpc: '2.0', method: 'ping', id: false }, null],
  ])('odrzuca niepoprawną wiadomość %j z identyfikatorem %j', (body, id) => {
    expect(rozbierzWiadomosc(body)).toStrictEqual({ rodzaj: 'niepoprawne', id });
  });

  it('buduje odpowiedź z wynikiem albo błędem', () => {
    expect(KODY_RPC).toStrictEqual({
      NIEPOPRAWNE_ZADANIE: -32600,
      NIEZNANA_METODA: -32601,
      ZLE_PARAMETRY: -32602,
      BLAD_WEWNETRZNY: -32603,
    });
    expect(wynikRpc(0, {})).toStrictEqual({ jsonrpc: '2.0', id: 0, result: {} });
    expect(bladRpc(null, KODY_RPC.NIEPOPRAWNE_ZADANIE, 'Błędne żądanie')).toStrictEqual({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32600, message: 'Błędne żądanie' },
    });
  });
});

describe('Accept', () => {
  it.each([
    [undefined, true],
    ['application/json', true],
    ['application/*', true],
    ['*/*', true],
    ['text/html, Application/JSON; charset=utf-8; q=0.5', true],
    ['application/json;q=0, application/*;q=0.00, */*;q=0', false],
    ['text/html, application/json;q=0', false],
    ['text/html', false],
    ['application/jsonp', false],
  ])('%j dopuszcza JSON: %s', (naglowek, oczekiwany) => {
    expect(acceptDopuszczaJson(naglowek)).toBe(oczekiwany);
  });
});

describe('Origin', () => {
  it.each([
    [undefined, true],
    ['', true],
    ['https://oms.przyklad.test:3001', true],
    ['https://obcy.przyklad.test:3001', false],
    ['https://oms.przyklad.test', false],
    ['null', false],
    ['nie jest adresem', false],
  ])('%j dla hosta OMS z portem: %s', (origin, oczekiwany) => {
    expect(originDozwolony(origin, 'OMS.przyklad.test:3001')).toBe(oczekiwany);
  });
});
