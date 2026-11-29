import { readFileSync } from 'node:fs';
import Fastify from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { wpisDoDziennika } from '../../../src/core/bezpieczenstwo/dziennik-api.js';
import { zalozKluczApi } from '../../../src/core/bezpieczenstwo/klucze-api.js';
import { NieznaneNarzedzie, ZleArgumenty } from '../../../src/moduly/api/mcp/narzedzia.js';
import { modulApi } from '../../../src/moduly/api/modul.ts';
import { trasyMcp } from '../../../src/moduly/api/trasy/mcp.js';
import { modulRdzen } from '../../../src/moduly/rdzen/modul.ts';
import { openOmsDb } from '../../../src/oms/db/db.ts';
import { buildOmsServer } from '../../pomoc/serwer-testowy-oms.ts';

const URL_MCP = '/api/v1/mcp';
const HOST = 'oms.example.test:8080';
const TERAZ = new Date();
const { version } = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'));
const rpc = (method, params) => ({ jsonrpc: '2.0', id: 7, method, params });
const inicjalizacja = (protocolVersion) => rpc('initialize', { protocolVersion, clientInfo: { name: 'test MCP' } });
const wywolanie = (name, args) => rpc('tools/call', { name, arguments: args });

async function wyslij(app, payload, { method = 'POST', headers, status = 200 } = {}) {
  const r = await app.inject({ method, url: URL_MCP, headers: { host: HOST, ...headers }, payload });
  expect(r.statusCode, r.body).toBe(status);
  expect(r.headers['mcp-session-id']).toBeUndefined();
  expect(r.headers['cache-control']).toBe('no-store');
  expect(r.headers['content-type']).toMatch(/^application\/json\b/);
  if (status === 202) {
    expect(r.body).toBe('');
    return r;
  }
  if (status >= 400) {
    expect(r.json()).toEqual({ kod: expect.any(String), powod: expect.any(String) });
  }
  return r;
}

function klucz(db, zakresy) {
  return zalozKluczApi(db, { nazwa: 'Pracownia Półcień', zakresy, kontoId: null, teraz: TERAZ.toISOString() });
}

describe('transport MCP w pełnym składzie', () => {
  let db, app, auth, authBezZakresu;
  beforeAll(async () => {
    db = openOmsDb(':memory:');
    app = buildOmsServer({ db, config: { auth: { user: 'operator', pass: 'fixture' } } });
    await app.ready();
    auth = { authorization: `Bearer ${klucz(db, ['mcp:odczyt']).klucz}` };
    authBezZakresu = { authorization: `Bearer ${klucz(db, ['stany:odczyt']).klucz}` };
  });
  afterAll(async () => {
    await app?.close();
    db?.close();
  });

  it('GET z kluczem bez zakresu MCP zwraca 405 i Allow: POST', async () => {
    const r = await wyslij(app, undefined, { method: 'GET', status: 405, headers: authBezZakresu });
    expect(r.headers.allow).toBe('POST');
    expect(r.json()).toEqual({ kod: 'metoda', powod: 'Serwer MCP przyjmuje tylko POST.' });
  });

  it.each(['POST', 'GET'])('%s bez klucza zwraca 401 z wyzwaniem Bearer', async (method) => {
    const r = await wyslij(app, undefined, { method, status: 401 });
    expect(r.headers['www-authenticate']).toBe('Bearer realm="Twoj OMS"');
  });

  it('wymaga zakresu MCP także przy initialize', async () => {
    const r = await wyslij(app, inicjalizacja('2025-11-25'), { status: 403, headers: authBezZakresu });
    expect(r.json().kod).toBe('brak_zakresu');
  });

  it('odrzuca niedozwolony Accept przed sprawdzeniem Origin i wiadomości', async () => {
    const r = await wyslij(app, [], {
      status: 406,
      headers: { ...auth, accept: 'text/html', origin: 'https://obcy.example.test' },
    });
    expect(r.json().kod).toBe('typ');
  });

  it.each(['https://obcy.example.test', ''])('odrzuca Origin %j przed sprawdzeniem wiadomości', async (origin) => {
    const r = await wyslij(app, [], {
      status: 403,
      headers: { ...auth, origin },
    });
    expect(r.json().kod).toBe('origin');
  });

  it.each([undefined, `https://${HOST}`])('obsługuje ping przy Origin %s', async (origin) => {
    const r = await wyslij(app, rpc('ping'), { headers: origin ? { ...auth, origin } : auth });
    expect(r.json()).toEqual({ jsonrpc: '2.0', id: 7, result: {} });
  });

  it.each([
    ['https://oms.example.test', 'OMS.example.test:443'],
    ['http://localhost', 'localhost:80'],
  ])('uznaje Origin %s i Host %s za ten sam adres', async (origin, host) => {
    const r = await wyslij(app, rpc('ping'), { headers: { ...auth, origin, host } });
    expect(r.json()).toEqual({ jsonrpc: '2.0', id: 7, result: {} });
  });

  it.each([
    ['https://oms.example.test', 'oms.example.test:80'],
    ['http://localhost', 'localhost:443'],
    ['https://obcy.example.test', 'oms.example.test:443'],
  ])('odrzuca Origin %s przy Host %s', async (origin, host) => {
    const r = await wyslij(app, rpc('ping'), { status: 403, headers: { ...auth, origin, host } });
    expect(r.json().kod).toBe('origin');
  });

  it('odrzuca tablicę JSON', async () => {
    const r = await wyslij(app, [rpc('ping')], { status: 400, headers: auth });
    expect(r.json().kod).toBe('zadanie');
  });

  it.each(['notifications/initialized', 'notifications/cancelled'])(
    'przyjmuje %s bez treści odpowiedzi',
    async (method) => {
      await wyslij(app, { jsonrpc: '2.0', method }, { status: 202, headers: auth });
    },
  );

  it.each([{ result: null }, { error: { code: -32601, message: 'Nieznana metoda.' } }])(
    'przyjmuje odpowiedź klienta %j bez treści odpowiedzi HTTP',
    async (odpowiedz) => {
      await wyslij(app, { jsonrpc: '2.0', id: 7, ...odpowiedz }, { status: 202, headers: auth });
    },
  );

  it('zwraca błąd JSON-RPC dla niepoprawnej wiadomości przed sprawdzeniem wersji', async () => {
    const r = await wyslij(app, {}, { headers: { ...auth, 'mcp-protocol-version': '2024-11-05' } });
    expect(r.json()).toMatchObject({ jsonrpc: '2.0', id: null, error: { code: -32600 } });
  });

  it('odrzuca treść przekraczającą 64 KiB', async () => {
    await wyslij(app, rpc('ping', { tekst: 'a'.repeat(65_536) }), { status: 413, headers: auth });
  });

  it.each(['text/html', 'text/plain'])('odrzuca Content-Type %s', async (typ) => {
    const r = await wyslij(app, 'ping', { status: 415, headers: { ...auth, 'content-type': typ } });
    expect(r.json().kod).toBe('typ');
  });

  it('odrzuca nieobsługiwaną wersję z nagłówka przy ping', async () => {
    const r = await wyslij(app, rpc('ping'), {
      status: 400,
      headers: { ...auth, 'mcp-protocol-version': '2024-11-05' },
    });
    expect(r.json()).toEqual({ kod: 'wersja', powod: 'Obsługiwane wersje MCP: 2025-11-25, 2025-06-18, 2025-03-26.' });
  });

  it.each([
    ['2025-11-25', '2025-11-25'],
    ['2025-06-18', '2025-06-18'],
    ['2025-03-26', '2025-03-26'],
    ['2024-11-05', '2025-11-25'],
  ])('initialize dla %s wybiera %s i zwraca instrukcje', async (zadana, oczekiwana) => {
    const r = await wyslij(app, inicjalizacja(zadana), { headers: { ...auth, 'mcp-protocol-version': '2024-11-05' } });
    expect(r.json()).toEqual({
      jsonrpc: '2.0',
      id: 7,
      result: {
        protocolVersion: oczekiwana,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'twoj-oms', title: 'Twój OMS', version },
        instructions: expect.stringContaining('nie zawiera danych osobowych klientów'),
      },
    });
  });

  it('odrzuca nieobsługiwaną metodę JSON-RPC', async () => {
    const r = await wyslij(app, rpc('resources/list'), { headers: auth });
    expect(r.json()).toMatchObject({ jsonrpc: '2.0', id: 7, error: { code: -32601 } });
  });
});

describe('MCP z atrapą narzędzi', () => {
  let db, app;
  afterEach(async () => {
    await app?.close();
    db?.close();
  });

  async function serwer(wykonaj) {
    db = openOmsDb(':memory:', { moduly: [modulRdzen, modulApi] });
    const { id } = klucz(db, ['mcp:odczyt', 'stany:odczyt']);
    const zakresy = new Set(['mcp:odczyt', 'stany:odczyt']);
    const log = vi.fn();
    const ctx = { db, teraz: () => TERAZ, log };
    const narzedzia = {
      narzedziaDlaZakresow: vi.fn((zakresy) => (zakresy.has('stany:odczyt') ? [{ name: 'stany' }] : [])),
      NARZEDZIA: [{ name: 'stany', inputSchema: { properties: { sku: {}, ile: {} } } }],
      wywolajNarzedzie: vi.fn(wykonaj),
    };
    app = Fastify();
    app.register(
      async (api) => {
        api.addHook('onRequest', async (req) => {
          req.kluczApi = { id, zakresy };
        });
        api.addHook('onResponse', wpisDoDziennika(ctx));
        trasyMcp(api, ctx, { narzedzia });
      },
      { prefix: '/api/v1' },
    );
    return { id, zakresy, narzedzia, log };
  }

  const dziennikMcp = () =>
    db
      .prepare('SELECT klucz_id, at, narzedzie, wynik, czas_ms, pozycji, parametry FROM mcp_dziennik ORDER BY id')
      .all();
  const dziennikApi = () =>
    db.prepare('SELECT klucz_id, metoda, sciezka, status FROM klucze_api_dziennik ORDER BY id').all();

  it.each([
    ['Klient\nX', 'KlientX'],
    [`Klient\r\t\u0000\u0085\u2028${'X'.repeat(100)}`, `Klient${'X'.repeat(94)}`],
  ])('zapisuje wersję i oczyszczoną nazwę klienta w jednej linii logu', async (name, oczekiwana) => {
    const { log } = await serwer();
    await wyslij(app, rpc('initialize', { protocolVersion: '2025-06-18', clientInfo: { name } }));
    expect(log.mock.calls).toEqual([[`mcp: initialize wersja=2025-06-18 klient=${oczekiwana}`]]);
  });

  it('przekazuje zakresy klucza do listy narzędzi i nie zapisuje wywołania', async () => {
    const { zakresy, narzedzia } = await serwer();
    const r = await wyslij(app, rpc('tools/list'));
    expect(r.json()).toEqual({ jsonrpc: '2.0', id: 7, result: { tools: [{ name: 'stany' }] } });
    expect(narzedzia.narzedziaDlaZakresow).toHaveBeenCalledWith(zakresy);
    expect(dziennikMcp()).toEqual([]);
    expect(dziennikApi()).toEqual([]);
  });

  it('dziennik MCP przechowuje nazwy argumentów, a dziennik API tylko odmowę', async () => {
    const wynik = { content: [{ type: 'text', text: 'Kinkiet mosiężny Lumenka' }] };
    const argumenty = { sku: 'L-12', ile: 1 };
    const { id, zakresy, narzedzia } = await serwer(async () => ({ wynik, rodzaj: 'OK', pozycji: 1 }));
    const r = await wyslij(app, wywolanie('stany', argumenty));
    expect(r.json()).toEqual({ jsonrpc: '2.0', id: 7, result: wynik });
    expect(narzedzia.wywolajNarzedzie).toHaveBeenCalledWith({
      app: expect.objectContaining({ inject: expect.any(Function) }),
      req: expect.objectContaining({ kluczApi: { id, zakresy } }),
      nazwa: 'stany',
      argumenty,
    });
    expect(dziennikMcp()).toEqual([
      {
        klucz_id: id,
        at: TERAZ.toISOString(),
        narzedzie: 'stany',
        wynik: 'OK',
        czas_ms: expect.any(Number),
        pozycji: 1,
        parametry: '["sku","ile"]',
      },
    ]);
    expect(dziennikApi()).toEqual([]);

    await wyslij(app, wywolanie('stany', {}), { status: 403, headers: { origin: 'https://obcy.example.test' } });
    expect(dziennikMcp()).toHaveLength(1);
    expect(dziennikApi()).toEqual([{ klucz_id: id, metoda: 'POST', sciezka: URL_MCP, status: 403 }]);
  });

  it('zwraca -32602 bez wpisu dla narzędzia spoza zakresu', async () => {
    const message = 'Nieznane narzędzie: zamowienia_lista';
    await serwer(async () => {
      throw new NieznaneNarzedzie(message);
    });
    const r = await wyslij(app, wywolanie('zamowienia_lista', {}));
    expect(r.json()).toMatchObject({ id: 7, error: { code: -32602, message } });
    expect(dziennikMcp()).toEqual([]);
  });

  it.each([null, [], { name: 1, arguments: {} }, { name: 'stany', arguments: [] }, { name: 'stany', arguments: 'x' }])(
    'odrzuca złe params %j przed wywołaniem narzędzia',
    async (params) => {
      const { narzedzia } = await serwer();
      const r = await wyslij(app, rpc('tools/call', params));
      expect(r.json()).toMatchObject({ id: 7, error: { code: -32602 } });
      expect(narzedzia.wywolajNarzedzie).not.toHaveBeenCalled();
      expect(dziennikMcp()).toEqual([]);
    },
  );

  it('wywołuje narzędzie z pustymi argumentami, gdy klient pominął arguments', async () => {
    const wynik = { content: [{ type: 'text', text: 'Brak pozycji.' }] };
    const { narzedzia } = await serwer(async () => ({ wynik, rodzaj: 'OK', pozycji: 0 }));
    const r = await wyslij(app, rpc('tools/call', { name: 'statusy' }));
    expect(r.json()).toMatchObject({ id: 7, result: wynik });
    expect(narzedzia.wywolajNarzedzie).toHaveBeenCalledWith(
      expect.objectContaining({ nazwa: 'statusy', argumenty: {} }),
    );
    expect(dziennikMcp()).toMatchObject([{ narzedzie: 'statusy', wynik: 'OK', parametry: '[]' }]);
  });

  it('zwraca -32602 i zapisuje BLAD_ARGUMENTU dla odrzuconych argumentów znanego narzędzia', async () => {
    const message = 'Wymagany argument sku.';
    await serwer(async () => {
      throw new ZleArgumenty(message);
    });
    const r = await wyslij(app, wywolanie('stany', {}));
    expect(r.json()).toMatchObject({ id: 7, error: { code: -32602, message } });
    expect(dziennikMcp()).toMatchObject([
      { narzedzie: 'stany', wynik: 'BLAD_ARGUMENTU', pozycji: null, parametry: '[]' },
    ]);
  });

  it('zwraca ogólny -32603 i zapisuje BLAD po wyjątku znanego narzędzia', async () => {
    await serwer(async () => {
      throw new TypeError('szczegóły wyjątku');
    });
    const r = await wyslij(app, wywolanie('stany', {}));
    expect(r.json()).toEqual({
      jsonrpc: '2.0',
      id: 7,
      error: { code: -32603, message: 'Błąd wewnętrzny serwera.' },
    });
    expect(dziennikMcp()).toMatchObject([{ narzedzie: 'stany', wynik: 'BLAD', pozycji: null, parametry: '[]' }]);
  });

  it('zwraca wynik narzędzia mimo błędu zapisu dziennika', async () => {
    const wynik = { content: [{ type: 'text', text: 'Brak pozycji.' }] };
    const { log } = await serwer(async () => ({ wynik, rodzaj: 'OK', pozycji: 0 }));
    db.exec("CREATE TRIGGER odrzuc_wpis BEFORE INSERT ON mcp_dziennik BEGIN SELECT RAISE(FAIL, 'test'); END");
    const r = await wyslij(app, wywolanie('stany', {}));
    expect(r.json()).toEqual({ jsonrpc: '2.0', id: 7, result: wynik });
    expect(dziennikMcp()).toEqual([]);
    expect(log.mock.calls).toEqual([['Dziennik MCP nie zapisał wywołania (Error)']]);
  });
});
